/**
 * 单用户登录门（不做注册、角色、权限管理）。
 *
 * 目标：把 AgentPod 发到公网（例如经 Cloudflare Tunnel）时，/api 下的所有接口都必须先登录。
 * 设计要点：
 *  - 只有一组凭据，来自环境变量：AGENTPOD_USER + AGENTPOD_PASSWORD_HASH（scrypt 哈希，明文不落盘）。
 *  - 会话用签名 cookie（无状态）：服务重启不掉线；改密码、改用户名会让旧会话一起失效。
 *  - 一个中间件守住整个 /api，只放行 /api/health 与 /api/auth/*；静态页面保持公开（不含密钥）。
 *  - 默认关门：没配凭据时，只允许监听本机回环地址；监听非回环地址却没配凭据，直接拒绝启动。
 *  - 登录失败有递增限速，避免暴力破解。
 *
 * 这是一道很薄的门：登录后可改模型密钥、装技能、跑沙箱代码，所以密码请用 `npm run auth:hash` 生成的长随机串。
 */
import { isIPv4 } from 'node:net';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express from 'express';

// ───────────── 常量 ─────────────

/** 登录有效期：7 天（滑动：每次使用且距上次签发超过 1 小时，就顺延） */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_AFTER_MS = 60 * 60 * 1000;
export const COOKIE_NAME = 'agentpod_session';

/** scrypt 参数（N=16384, r=8, p=1 约占 16MB 内存、数十毫秒） */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const MAX_FIELD_LEN = 256;

// ───────────── 密码哈希 ─────────────

/** 哈希格式：scrypt$N$r$p$盐(hex)$哈希(hex)。参数写进字符串里，以后调参不影响旧哈希。 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

interface ParsedHash { N: number; r: number; p: number; salt: Buffer; hash: Buffer }

function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  // 参数必须是合理的正整数，N 须为 2 的幂（scrypt 要求）；上限防止错误配置把进程拖死
  const okInt = (v: number, max: number) => Number.isInteger(v) && v > 0 && v <= max;
  if (!okInt(N, 1 << 20) || (N & (N - 1)) !== 0 || !okInt(r, 32) || !okInt(p, 16)) return null;
  if (!/^[0-9a-f]+$/i.test(parts[4]) || !/^[0-9a-f]+$/i.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], 'hex');
  const hash = Buffer.from(parts[5], 'hex');
  if (salt.length < 8 || hash.length < 16) return null;
  return { N, r, p, salt, hash };
}

/** 校验密码；哈希格式不合法一律返回 false（启动时已校验过格式，这里只是兜底）。 */
export function verifyPassword(password: string, stored: string): boolean {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  try {
    const actual = crypto.scryptSync(password, parsed.salt, parsed.hash.length, {
      N: parsed.N, r: parsed.r, p: parsed.p, maxmem: SCRYPT_MAXMEM,
    });
    return crypto.timingSafeEqual(actual, parsed.hash);
  } catch {
    return false;
  }
}

// ───────────── 配置与启动规则 ─────────────

export interface AuthConfig {
  user: string;
  passwordHash: string;
}

/** 从环境变量读取凭据。两项都没有 → null（登录关闭）；只配了一项 → 抛错，避免半配置被当成"没配"。 */
export function loadAuthConfig(env: NodeJS.ProcessEnv): AuthConfig | null {
  const user = env.AGENTPOD_USER?.trim() ?? '';
  const passwordHash = env.AGENTPOD_PASSWORD_HASH?.trim() ?? '';
  if (!user && !passwordHash) return null;
  if (!user || !passwordHash) {
    throw new Error('AGENTPOD_USER 与 AGENTPOD_PASSWORD_HASH 必须同时设置（运行 `npm run auth:hash` 生成）');
  }
  if (user.length > MAX_FIELD_LEN) throw new Error('AGENTPOD_USER 过长');
  if (!parseHash(passwordHash)) {
    throw new Error('AGENTPOD_PASSWORD_HASH 格式不对：应为 scrypt$N$r$p$盐$哈希（运行 `npm run auth:hash` 生成）');
  }
  return { user, passwordHash };
}

/** 监听地址：默认只监听本机回环。需要对外时显式设置 AGENTPOD_HOST（例如 0.0.0.0）。 */
export function resolveListenHost(env: NodeJS.ProcessEnv): string {
  return env.AGENTPOD_HOST?.trim() || '127.0.0.1';
}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || (isIPv4(h) && h.startsWith('127.'));
}

/** Anonymous mode is for direct local HTTP only. A local peer alone can be a tunnel. */
export const requireDirectLocal: express.RequestHandler = (req, res, next) => {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/i, '') ?? '';
  const host = req.headers.host?.toLowerCase() ?? '';
  const authority = /^(localhost|127(?:[.]\d{1,3}){3}|\[::1\])(?::(\d{1,5}))?$/.exec(host);
  const forwarded = Object.keys(req.headers).some(name =>
    name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'via' ||
    name === 'x-real-ip' || name === 'cf-connecting-ip' || name === 'cf-ray');
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  if (!isLoopbackHost(peer) || !authority || !isLoopbackHost(authority[1]) ||
      Number(authority[2] ?? 80) !== req.socket.localPort || forwarded ||
      (origin !== undefined && origin !== 'http://' + host) ||
      (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    res.set('Cache-Control', 'no-store').status(403).json({ error: '仅允许本机直连，共享访问请先配置登录。' });
    return;
  }
  next();
};

export interface AuthMode {
  host: string;
  config: AuthConfig | null;
}

/**
 * 启动规则（默认关门）：
 *  - 配了凭据 → 登录开启，监听地址随意；
 *  - 没配凭据 + 监听回环地址（本机开发）→ 登录关闭；
 *  - 没配凭据 + 监听非回环地址 → 抛错，拒绝启动，避免不小心裸奔上线。
 */
export function resolveAuthMode(env: NodeJS.ProcessEnv): AuthMode {
  const host = resolveListenHost(env);
  const config = loadAuthConfig(env);
  if (!config && (env.AGENTPOD_TRUST_PROXY?.trim() || env.AGENTPOD_COOKIE_SECURE === '1')) {
    throw new Error('已配置代理或安全 Cookie，但没有配置登录。请设置 AGENTPOD_USER 与 AGENTPOD_PASSWORD_HASH。');
  }
  if (!config && !isLoopbackHost(host)) {
    throw new Error(
      `服务将监听在 ${host}（非本机地址），但没有配置登录。请设置 AGENTPOD_USER 与 AGENTPOD_PASSWORD_HASH（运行 \`npm run auth:hash\` 生成），` +
        '或把 AGENTPOD_HOST 改回 127.0.0.1。',
    );
  }
  return { host, config };
}

// ───────────── 会话密钥与令牌 ─────────────

const AUTH_FILE = () => path.resolve(process.cwd(), '.agentpod_auth.json');

/**
 * 会话签名密钥：优先 AGENTPOD_SESSION_SECRET；否则读取（首次则生成并保存）.agentpod_auth.json（权限 600，已 gitignore）。
 * 文件写不了（只读文件系统）时退回进程内随机密钥——重启后需要重新登录，并打印警告。
 */
export function loadSessionSecret(env: NodeJS.ProcessEnv, file: string = AUTH_FILE()): string {
  const fromEnv = env.AGENTPOD_SESSION_SECRET?.trim();
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('AGENTPOD_SESSION_SECRET 至少 32 个字符');
    return fromEnv;
  }
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))?.sessionSecret;
      if (typeof saved === 'string' && saved.length >= 32) return saved;
    }
  } catch {
    // 文件损坏：重新生成
  }
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.writeFileSync(file, JSON.stringify({ sessionSecret: secret }, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch {
    console.warn('[auth] 无法保存会话密钥文件，重启后需要重新登录');
  }
  return secret;
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

/** 签名密钥再绑定密码哈希：改密码后，旧会话立刻失效。 */
function deriveKey(secret: string, passwordHash: string): Buffer {
  return crypto.createHmac('sha256', secret).update(`session|${passwordHash}`).digest();
}

interface SessionPayload { u: string; iat: number; exp: number }

export function signSession(key: Buffer, user: string, now: number): string {
  const payload: SessionPayload = { u: user, iat: now, exp: now + SESSION_TTL_MS };
  const body = b64url(JSON.stringify(payload));
  const sig = b64url(crypto.createHmac('sha256', key).update(body).digest());
  return `${body}.${sig}`;
}

/** 校验令牌：签名、过期、用户名都要对；任何一项不对返回 null。 */
export function verifySession(key: Buffer, token: string, expectedUser: string, now: number): SessionPayload | null {
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', key).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (typeof p.u !== 'string' || typeof p.iat !== 'number' || typeof p.exp !== 'number') return null;
    if (p.u !== expectedUser || p.exp <= now || p.iat > now + 60_000) return null;
    return p as SessionPayload;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue; // 名字为空（例如 " =x"）的项直接忽略
    out[name] = part.slice(eq + 1).trim();
  }
  return out;
}

// ───────────── 登录限速 ─────────────

export interface LimiterOptions {
  maxFails?: number;
  lockMs?: number;
  now?: () => number;
}

/** 按来源计数：窗口内连续失败达到上限就锁定一段时间；成功登录清零。 */
export class LoginLimiter {
  private readonly maxFails: number;
  private readonly lockMs: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { fails: number; firstAt: number; lockedUntil: number }>();

  constructor(opts: LimiterOptions = {}) {
    this.maxFails = opts.maxFails ?? 5;
    this.lockMs = opts.lockMs ?? 15 * 60 * 1000;
    this.now = opts.now ?? Date.now;
  }

  /** 被锁定则返回还需等待的毫秒数，否则返回 0 */
  retryAfterMs(key: string): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    const t = this.now();
    if (e.lockedUntil > t) return e.lockedUntil - t;
    if (t - e.firstAt > this.lockMs) this.entries.delete(key);
    return 0;
  }

  fail(key: string): void {
    const t = this.now();
    let e = this.entries.get(key);
    if (!e || t - e.firstAt > this.lockMs) e = { fails: 0, firstAt: t, lockedUntil: 0 };
    e.fails += 1;
    if (e.fails >= this.maxFails) e.lockedUntil = t + this.lockMs;
    this.entries.set(key, e);
    if (this.entries.size > 10_000) this.prune(t);
  }

  success(key: string): void {
    this.entries.delete(key);
  }

  private prune(t: number): void {
    for (const [k, e] of this.entries) {
      if (e.lockedUntil <= t && t - e.firstAt > this.lockMs) this.entries.delete(k);
    }
  }
}

// ───────────── 中间件与路由 ─────────────

export interface AuthOptions {
  config: AuthConfig | null;
  secret: string;
  now?: () => number;
  limiter?: LoginLimiter;
  /** 登录失败后的固定延迟（毫秒），默认 300；测试里可设为 0 */
  failDelayMs?: number;
  /** 强制给 cookie 加 Secure（默认只在请求本身是 HTTPS 时加） */
  forceSecureCookie?: boolean;
}

export interface Auth {
  /** 是否启用登录 */
  enabled: boolean;
  /** 挂在 /api/auth 下：login / me / logout */
  router: express.Router;
  /** 挂在 /api 下：未登录一律 401 */
  guard: express.RequestHandler;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createAuth(opts: AuthOptions): Auth {
  const { config } = opts;
  const now = opts.now ?? Date.now;
  const limiter = opts.limiter ?? new LoginLimiter({ now });
  const failDelayMs = opts.failDelayMs ?? 300;
  const key = config ? deriveKey(opts.secret, config.passwordHash) : null;

  const cookieAttrs = (req: express.Request, maxAgeSec: number) =>
    `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` +
    (opts.forceSecureCookie || req.secure ? '; Secure' : '');
  const setSession = (req: express.Request, res: express.Response, token: string) =>
    res.append('Set-Cookie', `${COOKIE_NAME}=${token}; ${cookieAttrs(req, Math.floor(SESSION_TTL_MS / 1000))}`);
  const clearSession = (req: express.Request, res: express.Response) =>
    res.append('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttrs(req, 0)}`);

  /** 读取并校验请求里的会话；有效则返回载荷 */
  const readSession = (req: express.Request) => {
    if (!config || !key) return null;
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    return token ? verifySession(key, token, config.user, now()) : null;
  };

  const router = express.Router();

  router.get('/me', (req, res) => {
    if (!config) {
      res.json({ authRequired: false, authenticated: true, user: null });
      return;
    }
    const s = readSession(req);
    res.json({ authRequired: true, authenticated: !!s, user: s ? s.u : null });
  });

  router.post('/login', async (req, res) => {
    if (!config || !key) {
      res.status(400).json({ error: '服务端未启用登录' });
      return;
    }
    const { username, password } = (req.body ?? {}) as { username?: unknown; password?: unknown };
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password ||
        username.length > MAX_FIELD_LEN || password.length > MAX_FIELD_LEN) {
      res.status(400).json({ error: '请输入用户名和密码' });
      return;
    }
    const source = req.ip || 'unknown';
    const wait = limiter.retryAfterMs(source);
    if (wait > 0) {
      const retryAfterSec = Math.ceil(wait / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: '尝试次数过多，请稍后再试', retryAfterSec });
      return;
    }
    // 不论用户名是否正确，都完整校验一次密码，避免从耗时差异探测用户名
    const pwOk = verifyPassword(password, config.passwordHash);
    const a = Buffer.from(username);
    const b = Buffer.from(config.user);
    const userOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!(pwOk && userOk)) {
      limiter.fail(source);
      if (failDelayMs > 0) await sleep(failDelayMs);
      res.status(401).json({ error: '用户名或密码错误' });
      return;
    }
    limiter.success(source);
    setSession(req, res, signSession(key, config.user, now()));
    res.json({ ok: true, user: config.user });
  });

  router.post('/logout', (req, res) => {
    clearSession(req, res);
    res.json({ ok: true });
  });

  const guard: express.RequestHandler = (req, res, next) => {
    if (!config || !key) {
      next();
      return;
    }
    // guard 挂在 /api 下，这里的 path 是相对路径。健康检查放行；/auth/* 由独立的 router 处理，不经过这里
    if (req.path === '/health') {
      next();
      return;
    }
    const s = readSession(req);
    if (!s) {
      res.status(401).json({ error: 'UNAUTHENTICATED', message: '请先登录' });
      return;
    }
    // 滑动续期：距上次签发超过 1 小时才重新签发，避免每个请求都写 cookie
    if (now() - s.iat > REFRESH_AFTER_MS) setSession(req, res, signSession(key, config.user, now()));
    next();
  };

  return { enabled: !!config, router, guard };
}
