/**
 * 登录门测试（server/auth.ts）。
 *  1. 单元：密码哈希、凭据读取与启动规则、令牌签发与校验、cookie 解析、登录限速、会话密钥
 *  2. HTTP：用假时钟验证 7 天过期与滑动续期、改密码使旧会话失效、限速返回 429、/api 全部被守住
 *  3. 真实进程：起一个 server.ts 子进程，确认挂载顺序真的把所有 /api 路由盖住，以及"监听非本机却没配登录就拒绝启动"
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import {
  COOKIE_NAME,
  createAuth,
  hashPassword,
  isLoopbackHost,
  loadAuthConfig,
  loadSessionSecret,
  LoginLimiter,
  parseCookies,
  resolveAuthMode,
  resolveListenHost,
  SESSION_TTL_MS,
  verifyPassword,
  type Auth,
  type AuthConfig,
} from '../server/auth.ts';

const PASSWORD = 'correct horse battery staple';
const HASH = hashPassword(PASSWORD);
const CONFIG: AuthConfig = { user: 'admin', passwordHash: HASH };
const SECRET = 'x'.repeat(48);

describe('密码哈希', () => {
  it('正确密码通过、错误密码拒绝、同一密码每次哈希不同（有随机盐）', () => {
    assert.equal(verifyPassword(PASSWORD, HASH), true);
    assert.equal(verifyPassword(PASSWORD + '!', HASH), false);
    assert.equal(verifyPassword('', HASH), false);
    assert.notEqual(hashPassword(PASSWORD), HASH);
    assert.ok(HASH.startsWith('scrypt$'));
  });

  it('哈希格式不合法一律拒绝，不抛异常', () => {
    for (const bad of ['', 'plain', 'scrypt$1$2$3$ab$cd', 'bcrypt$16384$8$1$aabbccddeeff0011$' + 'a'.repeat(32), 'scrypt$3$8$1$' + 'a'.repeat(16) + '$' + 'b'.repeat(32)]) {
      assert.equal(verifyPassword(PASSWORD, bad), false, bad);
    }
  });
});

describe('凭据读取与启动规则', () => {
  it('两项都没有 → 登录关闭；只配一项 → 报错；哈希格式不对 → 报错', () => {
    assert.equal(loadAuthConfig({}), null);
    assert.throws(() => loadAuthConfig({ AGENTPOD_USER: 'a' }), /必须同时设置/);
    assert.throws(() => loadAuthConfig({ AGENTPOD_PASSWORD_HASH: HASH }), /必须同时设置/);
    assert.throws(() => loadAuthConfig({ AGENTPOD_USER: 'a', AGENTPOD_PASSWORD_HASH: 'oops' }), /格式不对/);
    assert.deepEqual(loadAuthConfig({ AGENTPOD_USER: ' admin ', AGENTPOD_PASSWORD_HASH: HASH }), CONFIG);
  });

  it('默认只监听本机回环；回环地址判断', () => {
    assert.equal(resolveListenHost({}), '127.0.0.1');
    assert.equal(resolveListenHost({ AGENTPOD_HOST: ' 0.0.0.0 ' }), '0.0.0.0');
    for (const h of ['127.0.0.1', 'localhost', '::1', '127.1.2.3']) assert.equal(isLoopbackHost(h), true, h);
    for (const h of ['0.0.0.0', '::', '192.168.1.5', '10.0.0.2', '127.example.invalid', '127.400.0.1']) assert.equal(isLoopbackHost(h), false, h);
  });

  it('默认关门：没配凭据 + 非本机地址 → 拒绝启动；其余组合放行', () => {
    assert.throws(() => resolveAuthMode({ AGENTPOD_HOST: '0.0.0.0' }), /没有配置登录/);
    assert.throws(() => resolveAuthMode({ AGENTPOD_HOST: '192.168.1.5' }), /AGENTPOD_USER/);
    assert.throws(() => resolveAuthMode({ AGENTPOD_TRUST_PROXY: 'loopback' }), /没有配置登录/);
    assert.throws(() => resolveAuthMode({ AGENTPOD_COOKIE_SECURE: '1' }), /没有配置登录/);
    assert.deepEqual(resolveAuthMode({}), { host: '127.0.0.1', config: null });
    const withAuth = { AGENTPOD_HOST: '0.0.0.0', AGENTPOD_USER: 'admin', AGENTPOD_PASSWORD_HASH: HASH };
    assert.deepEqual(resolveAuthMode(withAuth), { host: '0.0.0.0', config: CONFIG });
  });
});

describe('cookie 解析', () => {
  it('解析多个字段，忽略坏项', () => {
    assert.deepEqual(parseCookies('a=1; b=two; =bad; c'), { a: '1', b: 'two' });
    assert.deepEqual(parseCookies(undefined), {});
  });
});

describe('登录限速', () => {
  it('连错 5 次锁定 15 分钟；成功清零；锁定期满恢复', () => {
    let t = 1_000_000;
    const lim = new LoginLimiter({ now: () => t });
    for (let i = 0; i < 4; i++) lim.fail('ip');
    assert.equal(lim.retryAfterMs('ip'), 0, '4 次失败还没锁');
    lim.fail('ip');
    assert.equal(lim.retryAfterMs('ip'), 15 * 60 * 1000);
    t += 5 * 60 * 1000;
    assert.equal(lim.retryAfterMs('ip'), 10 * 60 * 1000);
    assert.equal(lim.retryAfterMs('other'), 0, '不同来源互不影响');
    t += 10 * 60 * 1000 + 1;
    assert.equal(lim.retryAfterMs('ip'), 0, '锁定期满恢复');

    const lim2 = new LoginLimiter({ now: () => t });
    for (let i = 0; i < 4; i++) lim2.fail('ip');
    lim2.success('ip');
    for (let i = 0; i < 4; i++) lim2.fail('ip');
    assert.equal(lim2.retryAfterMs('ip'), 0, '成功登录后计数清零');
  });
});

describe('会话密钥', () => {
  it('优先用环境变量；太短报错；否则生成并保存，第二次读到同一个', () => {
    assert.equal(loadSessionSecret({ AGENTPOD_SESSION_SECRET: SECRET }, '/nonexistent/x.json'), SECRET);
    assert.throws(() => loadSessionSecret({ AGENTPOD_SESSION_SECRET: 'short' }, '/nonexistent/x.json'), /至少 32/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-secret-'));
    try {
      const file = path.join(dir, 'auth.json');
      const first = loadSessionSecret({}, file);
      assert.ok(first.length >= 32);
      assert.equal(loadSessionSecret({}, file), first, '重启后密钥不变，已登录用户不掉线');
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      fs.writeFileSync(file, '{坏的');
      assert.notEqual(loadSessionSecret({}, file), first, '文件损坏时重新生成');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ───────────── HTTP 集成（假时钟）─────────────

async function serve(auth: Auth): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', auth.router);
  app.use('/api', auth.guard);
  app.get('/api/secret', (_req, res) => res.json({ secret: 42 }));
  app.post('/api/secret', (_req, res) => res.json({ wrote: true }));
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** 从响应里取出 cookie（name=value 部分）与完整 Set-Cookie 字符串 */
function cookieOf(res: Response): { pair: string; raw: string } | null {
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
  return raw ? { pair: raw.split(';')[0], raw } : null;
}

const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const login = (url: string, username = 'admin', password = PASSWORD) => fetch(`${url}/api/auth/login`, json({ username, password }));

describe('HTTP：登录未启用（本机开发）', () => {
  let h: { url: string; close: () => Promise<void> };
  before(async () => { h = await serve(createAuth({ config: null, secret: '' })); });
  after(async () => h.close());

  it('所有接口直接放行；/me 说明无需登录；login 明确拒绝', async () => {
    assert.equal((await fetch(`${h.url}/api/secret`)).status, 200);
    assert.deepEqual(await (await fetch(`${h.url}/api/auth/me`)).json(), { authRequired: false, authenticated: true, user: null });
    assert.equal((await login(h.url)).status, 400);
  });
});

describe('HTTP：登录已启用', () => {
  let now = 1_700_000_000_000;
  let h: { url: string; close: () => Promise<void> };
  let limiter: LoginLimiter;
  before(async () => {
    limiter = new LoginLimiter({ now: () => now });
    h = await serve(createAuth({ config: CONFIG, secret: SECRET, now: () => now, limiter, failDelayMs: 0 }));
  });
  after(async () => h.close());

  it('未登录：/api 下所有接口（含不存在的、含写操作）一律 401，只有 health 和 auth 放行', async () => {
    assert.equal((await fetch(`${h.url}/api/health`)).status, 200);
    const r = await fetch(`${h.url}/api/secret`);
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'UNAUTHENTICATED');
    assert.equal((await fetch(`${h.url}/api/does-not-exist`)).status, 401);
    assert.equal((await fetch(`${h.url}/api/secret`, json({}))).status, 401);
    assert.deepEqual(await (await fetch(`${h.url}/api/auth/me`)).json(), { authRequired: true, authenticated: false, user: null });
  });

  it('错误的用户名或密码 → 401 且文案相同（不泄露用户名是否存在）；格式不对 → 400', async () => {
    const wrongPw = await login(h.url, 'admin', 'nope');
    const wrongUser = await login(h.url, 'someone', PASSWORD);
    assert.equal(wrongPw.status, 401);
    assert.equal(wrongUser.status, 401);
    assert.deepEqual(await wrongPw.json(), await wrongUser.json());
    assert.equal(cookieOf(wrongPw), null, '失败时不下发 cookie');
    assert.equal((await fetch(`${h.url}/api/auth/login`, json({ username: 'admin' }))).status, 400);
    assert.equal((await fetch(`${h.url}/api/auth/login`, json({ username: 1, password: 2 }))).status, 400);
    assert.equal((await fetch(`${h.url}/api/auth/login`, json({ username: 'a'.repeat(300), password: 'x' }))).status, 400);
    limiter.success('127.0.0.1'); // 这个用例故意失败了几次，清掉计数，不影响后面
    limiter.success('::ffff:127.0.0.1');
  });

  it('登录成功：cookie 为 HttpOnly + SameSite=Lax + 7 天；带 cookie 可访问并看到用户；退出登录清除 cookie', async () => {
    const res = await login(h.url);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, user: 'admin' });
    const c = cookieOf(res)!;
    assert.ok(c, '应下发会话 cookie');
    assert.match(c.raw, /HttpOnly/);
    assert.match(c.raw, /SameSite=Lax/);
    assert.match(c.raw, /Path=\//);
    assert.match(c.raw, new RegExp(`Max-Age=${SESSION_TTL_MS / 1000}`));
    assert.doesNotMatch(c.raw, /Secure/, '明文 HTTP 请求不加 Secure，否则浏览器不回传');

    const ok = await fetch(`${h.url}/api/secret`, { headers: { Cookie: c.pair } });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { secret: 42 });
    assert.equal((await fetch(`${h.url}/api/secret`, { ...json({}), headers: { 'Content-Type': 'application/json', Cookie: c.pair } })).status, 200);
    assert.deepEqual(await (await fetch(`${h.url}/api/auth/me`, { headers: { Cookie: c.pair } })).json(), { authRequired: true, authenticated: true, user: 'admin' });

    const out = await fetch(`${h.url}/api/auth/logout`, { method: 'POST', headers: { Cookie: c.pair } });
    assert.equal(out.status, 200);
    assert.match(cookieOf(out)!.raw, /Max-Age=0/);
  });

  it('篡改令牌、乱写令牌 → 401', async () => {
    const c = cookieOf(await login(h.url))!;
    const [body, sig] = c.pair.slice(COOKIE_NAME.length + 1).split('.');
    const forgedBody = Buffer.from(JSON.stringify({ u: 'admin', iat: now, exp: now + 10 * SESSION_TTL_MS })).toString('base64url');
    for (const bad of [`${forgedBody}.${sig}`, `${body}.AAAA`, `${body}.`, '.', 'garbage', `${body}x.${sig}`]) {
      const r = await fetch(`${h.url}/api/secret`, { headers: { Cookie: `${COOKIE_NAME}=${bad}` } });
      assert.equal(r.status, 401, bad);
    }
  });

  it('7 天过期；滑动续期：1 小时内不重发 cookie，超过后重发并顺延', async () => {
    const t0 = now;
    const c = cookieOf(await login(h.url))!;

    now = t0 + 30 * 60 * 1000;
    const early = await fetch(`${h.url}/api/secret`, { headers: { Cookie: c.pair } });
    assert.equal(early.status, 200);
    assert.equal(cookieOf(early), null, '30 分钟内不重复下发');

    now = t0 + 2 * 60 * 60 * 1000;
    const renewed = await fetch(`${h.url}/api/secret`, { headers: { Cookie: c.pair } });
    assert.equal(renewed.status, 200);
    const c2 = cookieOf(renewed)!;
    assert.ok(c2, '超过 1 小时应重新签发');
    assert.notEqual(c2.pair, c.pair);

    // 旧令牌按原始签发时间算，7 天到点就失效；续期后的新令牌还能用
    now = t0 + SESSION_TTL_MS + 1;
    assert.equal((await fetch(`${h.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 401);
    assert.equal((await fetch(`${h.url}/api/secret`, { headers: { Cookie: c2.pair } })).status, 200);
    now = t0;
  });

  it('连续输错 5 次被锁定：之后即使密码正确也返回 429 + Retry-After；15 分钟后恢复', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await login(h.url, 'admin', 'bad' + i)).status, 401);
    const locked = await login(h.url);
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get('retry-after'), String(15 * 60));
    assert.equal((await locked.json()).retryAfterSec, 15 * 60);
    assert.equal(cookieOf(locked), null);

    now += 15 * 60 * 1000 + 1;
    assert.equal((await login(h.url)).status, 200);
  });
});

describe('HTTP：令牌与凭据绑定', () => {
  it('改密码或改用户名后，旧会话立刻失效；Secure 开关生效', async () => {
    const a = await serve(createAuth({ config: CONFIG, secret: SECRET, failDelayMs: 0, forceSecureCookie: true }));
    const changedPw = await serve(createAuth({ config: { user: 'admin', passwordHash: hashPassword('another password') }, secret: SECRET, failDelayMs: 0 }));
    const changedUser = await serve(createAuth({ config: { user: 'zhang', passwordHash: HASH }, secret: SECRET, failDelayMs: 0 }));
    try {
      const res = await login(a.url);
      const c = cookieOf(res)!;
      assert.match(c.raw, /Secure/, 'forceSecureCookie 应加 Secure');
      assert.equal((await fetch(`${a.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 200);
      assert.equal((await fetch(`${changedPw.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 401, '改密码后旧会话失效');
      assert.equal((await fetch(`${changedUser.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 401, '改用户名后旧会话失效');
    } finally {
      await Promise.all([a.close(), changedPw.close(), changedUser.close()]);
    }
  });
});

describe('HTTP：托管预览首次初始化与 iframe Cookie', () => {
  it('未设环境变量时允许一次性认领并锁定；env 凭据优先；写请求校验 Origin', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-setup-'));
    const authFile = path.join(dir, 'auth.json');
    const a = await serve(createAuth({
      config: null,
      secret: SECRET,
      failDelayMs: 0,
      setupEnabled: true,
      crossSiteIframeCookie: true,
      authFile,
    }));
    try {
      // 未初始化：/me 提示 needsSetup，受保护路由仍 401
      assert.deepEqual(
        await (await fetch(`${a.url}/api/auth/me`)).json(),
        { authRequired: true, needsSetup: true, authenticated: false, user: null },
      );
      assert.equal((await fetch(`${a.url}/api/secret`)).status, 401);

      // 密码太短拒绝
      assert.equal(
        (await fetch(`${a.url}/api/auth/setup`, json({ username: 'admin', password: 'short' }))).status,
        400,
      );

      // 跨站 Origin 写请求被拒绝
      assert.equal(
        (await fetch(`${a.url}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.invalid' },
          body: JSON.stringify({ username: 'admin', password: PASSWORD }),
        })).status,
        403,
      );

      // 首次认领成功并下发 Partitioned SameSite=None Secure cookie
      const setupRes = await fetch(`${a.url}/api/auth/setup`, json({ username: 'admin', password: PASSWORD }));
      assert.equal(setupRes.status, 200);
      const c = cookieOf(setupRes)!;
      assert.match(c.raw, /HttpOnly/);
      assert.match(c.raw, /SameSite=None/);
      assert.match(c.raw, /Secure/);
      assert.match(c.raw, /Partitioned/);

      // 落盘仅含哈希，无明文
      const saved = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      assert.equal(saved.user, 'admin');
      assert.ok(String(saved.passwordHash).startsWith('scrypt$'));
      assert.ok(!JSON.stringify(saved).includes(PASSWORD));

      // 再次调用 /setup 被锁定（409）
      assert.equal(
        (await fetch(`${a.url}/api/auth/setup`, json({ username: 'hacker', password: 'another-long-password' }))).status,
        409,
      );

      // 带 cookie 正常访问；跨站 Origin 写操作被拒；同源 Origin 允许
      assert.equal((await fetch(`${a.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 200);
      assert.equal(
        (await fetch(`${a.url}/api/secret`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: c.pair, Origin: 'https://evil.invalid' },
          body: '{}',
        })).status,
        403,
      );
      assert.equal(
        (await fetch(`${a.url}/api/secret`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: c.pair, Origin: a.url },
          body: '{}',
        })).status,
        200,
      );

      // 环境变量配置始终覆盖已认领的本地文件
      const override = await serve(createAuth({
        config: { user: 'envadmin', passwordHash: hashPassword('env-override-password') },
        secret: SECRET,
        failDelayMs: 0,
        setupEnabled: true,
        authFile,
      }));
      try {
        assert.equal((await fetch(`${override.url}/api/secret`, { headers: { Cookie: c.pair } })).status, 401);
        assert.equal((await login(override.url, 'admin', PASSWORD)).status, 401);
        assert.equal((await login(override.url, 'envadmin', 'env-override-password')).status, 200);
      } finally {
        await override.close();
      }
    } finally {
      await a.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ───────────── 真实 server.ts 子进程 ─────────────

const ROOT = path.resolve(import.meta.dirname, '..');
const TSX = path.join(ROOT, 'node_modules', '.bin', 'tsx');

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function startServer(cwd: string, env: Record<string, string>): { child: ChildProcess; out: () => string } {
  const child = spawn(TSX, [path.join(ROOT, 'server.ts')], {
    cwd,
    // 不继承宿主环境，避免测试机上的 API Key / 现有登录配置串进来
    env: { PATH: process.env.PATH ?? '', HOME: cwd, NODE_ENV: 'production', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    // 独立进程组：tsx 是包装进程，真正的服务是它的子进程，收尾时必须整组一起杀，否则孤儿进程会让测试挂住
    detached: true,
  });
  let buf = '';
  child.stdout!.on('data', (d) => (buf += d));
  child.stderr!.on('data', (d) => (buf += d));
  return { child, out: () => buf };
}

/** 整组杀掉并释放管道 */
function stop(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
}

async function waitFor(fn: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('等待超时');
}

describe('真实 server.ts 进程', () => {
  let dir = '';
  const children: ChildProcess[] = [];
  before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-e2e-')); });
  after(() => {
    for (const c of children) stop(c);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('监听非本机地址却没配登录 → 退出码 1 并说明原因', async () => {
    const { child, out } = startServer(dir, { PORT: String(await freePort()), AGENTPOD_HOST: '0.0.0.0' });
    children.push(child);
    const code = await new Promise<number | null>((r) => child.on('exit', r));
    assert.equal(code, 1);
    assert.match(out(), /没有配置登录/);
  });

  it('配了登录：真实路由全部被守住，登录后可访问，会话密钥落盘且权限 600', async () => {
    const port = await freePort();
    const { child, out } = startServer(dir, {
      PORT: String(port), AGENTPOD_HOST: '127.0.0.1', AGENTPOD_USER: 'admin', AGENTPOD_PASSWORD_HASH: HASH,
      AGENTPOD_TRUST_PROXY: 'loopback',
    });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => (await fetch(`${base}/api/health`)).ok);
    assert.match(out(), /登录已启用/);
    assert.equal((await fetch(base + '/api/skills', { headers: { 'X-Forwarded-Proto': 'https' } })).status, 401);
    const plainHealth = await fetch(`${base}/api/health`);
    assert.deepEqual(await plainHealth.json(), { ok: true });
    const healthWithTiers = await fetch(`${base}/api/health?tiers=1`);
    assert.equal(healthWithTiers.status, 200);
    assert.equal(healthWithTiers.headers.get('cache-control'), 'no-store');
    const tierSummary = await healthWithTiers.json();
    assert.deepEqual(Object.keys(tierSummary).sort(), ['localDefaults', 'ok']);
    assert.deepEqual(Object.keys(tierSummary.localDefaults).sort(), ['escalation', 'lightweight']);
    assert.equal(typeof tierSummary.localDefaults.lightweight, 'boolean');
    assert.equal(typeof tierSummary.localDefaults.escalation, 'boolean');

    // 抽查 server.ts 里真实存在的几类路由：读、写、流式、设置密钥——都必须先登录
    for (const [method, p] of [
      ['GET', '/api/skills'], ['GET', '/api/tools'], ['GET', '/api/dags'], ['GET', '/api/cognition'],
      ['GET', '/api/tasks'], ['GET', '/api/tasks/x/stream'], ['GET', '/api/gateway/providers'],
      ['POST', '/api/gateway/keys'], ['POST', '/api/skills/install'], ['DELETE', '/api/skills/x'],
      ['GET', '/api/world/overview'], ['GET', '/api/world/model-view'], ['POST', '/api/world/refresh'], ['POST', '/api/world/w/refresh'], ['POST', '/api/world/connect'], ['POST', '/api/world/mcp/discover'], ['PUT', '/api/world/w/operations/x'], ['POST', '/api/world/w/test'], ['POST', '/api/world/w/acknowledge-source'],
      ['GET', '/api/gaps'], ['GET', '/api/gaps/export'], ['PATCH', '/api/gaps/x'],
    ] as const) {
      const r = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      assert.equal(r.status, 401, `${method} ${p} 应要求登录`);
    }

    const res = await login(base);
    assert.equal(res.status, 200);
    const c = cookieOf(res)!;
    const gateway = await fetch(`${base}/api/gateway/providers`, { headers: { Cookie: c.pair } });
    assert.equal(gateway.status, 200);
    const { defaults } = await gateway.json();
    assert.deepEqual(tierSummary, {
      ok: true,
      localDefaults: {
        lightweight: defaults.lightweight.provider === 'local',
        escalation: defaults.escalation.provider === 'local',
      },
    });
    const authed = await fetch(`${base}/api/skills`, { headers: { Cookie: c.pair, 'X-Forwarded-Proto': 'https' } });
    assert.equal(authed.status, 200, '登录后真实接口可用');

    const authFile = path.join(dir, '.agentpod_auth.json');
    assert.ok(fs.existsSync(authFile), '会话密钥应保存下来，重启不掉线');
    if (process.platform !== 'win32') assert.equal(fs.statSync(authFile).mode & 0o777, 0o600);
  });

  it('没配登录 + 本机地址：不要求登录（本机开发体验不变），并提示未启用', async () => {
    const port = await freePort();
    const { child, out } = startServer(dir, { PORT: String(port) });
    children.push(child);
    const base = `http://127.0.0.1:${port}`;
    await waitFor(async () => (await fetch(`${base}/api/health`)).ok);
    assert.equal((await fetch(`${base}/api/skills`)).status, 200);
    assert.match(out(), /登录未启用/);
    assert.equal((await fetch(base + '/api/skills', { headers: { Origin: base } })).status, 200);
    for (const [name, value] of Object.entries({
      Forwarded: 'proto=https', 'X-Forwarded-For': '192.0.2.1', 'X-Forwarded-Proto': 'https',
      'CF-Connecting-IP': '192.0.2.2', 'CF-Ray': 'test', Via: '1.1 test',
      Origin: 'https://shared.invalid', 'Sec-Fetch-Site': 'cross-site',
    })) {
      const res = await fetch(base + '/api/skills', { headers: { [name]: value } });
      assert.equal(res.status, 403, name);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
    for (const host of ['shared.invalid', '127.example.invalid', 'localhost:1']) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        http.get(base + '/', { headers: { Host: host } }, res => {
          res.resume();
          resolve(res.statusCode);
        }).on('error', reject);
      });
      assert.equal(status, 403, host);
    }
  });
});
