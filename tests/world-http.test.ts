/**
 * World Protocol 的 Streamable HTTP 传输：地址规则、握手与请求头、两种响应格式、会话、
 * 令牌不外泄（错误文案、重定向）、超时与回包上限，以及经配置文件走完整路径（懒连接 + 连接测试）。
 *
 * 做法：在测试里起一个真实的 HTTP 服务，把请求转给真实的 stdio 假世界服务（复用 fake-world-server.mjs
 * 的全部行为和 BREAK 开关），这样一致性检查可以原样跑在 HTTP 上。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WorldError } from '../server/world/errors.ts';
import { backendFor, parseWorldConfig, resetWorldRegistryForTests, type WorldConfigEntry } from '../server/world/config.ts';
import { testWorldConnection } from '../server/world/connectionTest.ts';
import { runConformance } from '../server/world/conformance.ts';
import { checkWorldUrl, McpHttpCaller } from '../server/world/httpCaller.ts';
import { McpStdioCaller } from '../server/world/stdioCaller.ts';
import { getWorldRegistry } from '../server/world/index.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const TOKEN = 'tok_0123456789abcdef0123456789abcdef';

interface FrontOpts {
  token?: string;
  /** 回复用 text/event-stream */
  sse?: boolean;
  /** 回复后不关闭流（有的服务端就是这样） */
  sseKeepOpen?: boolean;
  /** 有会话：握手回包给 Mcp-Session-Id，之后每个请求都要带 */
  session?: boolean;
  /** 握手回包里的协议版本（默认回显客户端提出的） */
  version?: string;
  /** 回复前等待多久 */
  delayMs?: number;
  /** tools/call 的回包里塞这么多字节的垃圾 */
  padBytes?: number;
  /** 一律 302 到这个地址 */
  redirectTo?: string;
  /** 转给假世界服务的环境变量 */
  env?: Record<string, string>;
}
interface Seen {
  method: string;
  headers: http.IncomingHttpHeaders;
  rpc?: any;
}

/** 起一个把请求转给 stdio 假世界服务的 HTTP 前端；行为模仿一个"机器对机器"的 MCP 服务端。 */
async function startFront(opts: FrontOpts = {}) {
  const backend = await McpStdioCaller.spawn(process.execPath, [FAKE], { env: opts.env ?? {} });
  const seen: Seen[] = [];
  const token = opts.token ?? TOKEN;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      let rpc: any;
      try {
        rpc = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      } catch {
        /* 保持 undefined */
      }
      seen.push({ method: req.method ?? '', headers: req.headers, rpc });
      if (opts.redirectTo) {
        res.writeHead(302, { location: opts.redirectTo }).end();
        return;
      }
      if (req.method === 'DELETE') return void res.writeHead(200).end();
      if (req.headers.origin) return void res.writeHead(403).end(); // 机器对机器：不接受浏览器来源
      if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401, { 'www-authenticate': 'Bearer' }).end();
      const accept = String(req.headers.accept ?? '');
      if (!accept.includes('application/json') || !accept.includes('text/event-stream')) return void res.writeHead(406).end();
      if (opts.session && rpc?.method !== 'initialize' && req.headers['mcp-session-id'] !== 'sess-1') return void res.writeHead(404).end();
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));

      const reply = (result: object, extra: Record<string, string> = {}) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result });
        if (opts.sse) {
          res.writeHead(200, { 'content-type': 'text/event-stream', ...extra });
          res.write(`event: message\ndata: ${body}\n\n`);
          if (!opts.sseKeepOpen) res.end();
        } else {
          res.writeHead(200, { 'content-type': 'application/json', ...extra }).end(body);
        }
      };
      switch (rpc?.method) {
        case 'initialize':
          return reply(
            { protocolVersion: opts.version ?? rpc.params.protocolVersion, capabilities: {}, serverInfo: { name: 'front', version: '0' } },
            opts.session ? { 'mcp-session-id': 'sess-1' } : {},
          );
        case 'notifications/initialized':
          return void res.writeHead(202).end();
        case 'tools/list':
          return reply({ tools: (await backend.listTools!()).map((name) => ({ name, inputSchema: { type: 'object' } })) });
        case 'tools/call':
          try {
            const structuredContent = await backend.callTool(rpc.params.name, rpc.params.arguments ?? {});
            return reply({ structuredContent, content: [], ...(opts.padBytes ? { pad: 'x'.repeat(opts.padBytes) } : {}) });
          } catch (e) {
            if (e instanceof WorldError) return reply({ isError: true, content: [] });
            throw e;
          }
        default:
          return void res.writeHead(400).end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/MCP`;
  return {
    url,
    seen,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await backend.close();
    },
  };
}

const fronts: Array<{ close(): Promise<void> }> = [];
const front = async (o?: FrontOpts) => {
  const f = await startFront(o);
  fronts.push(f);
  return f;
};
afterEach(async () => {
  for (const f of fronts.splice(0)) await f.close().catch(() => {});
});

const status = (r: Awaited<ReturnType<typeof runConformance>>, id: string) => r.checks.find((c) => c.id === id)?.status;

describe('地址规则 checkWorldUrl', () => {
  it('https 任意主机可用；http 只允许本机回环', () => {
    assert.equal(checkWorldUrl('https://mom.example.com/MCP'), null);
    assert.equal(checkWorldUrl('http://127.0.0.1:4181/MCP'), null);
    assert.equal(checkWorldUrl('http://localhost:4181/mcp'), null);
    assert.equal(checkWorldUrl('http://[::1]:4181/MCP'), null);
    assert.match(checkWorldUrl('http://mom.example.com/MCP')!, /https/);
    assert.match(checkWorldUrl('http://10.0.0.5/MCP')!, /https/);
  });
  it('拒绝把密钥写进地址的各种写法，也拒绝其他协议', () => {
    assert.match(checkWorldUrl('https://user:pw@mom.example.com/MCP')!, /用户名/);
    assert.match(checkWorldUrl('https://mom.example.com/MCP?token=abc')!, /查询串/);
    assert.match(checkWorldUrl('https://mom.example.com/MCP#frag')!, /片段/);
    assert.ok(checkWorldUrl('ftp://mom.example.com/MCP'));
    assert.ok(checkWorldUrl('file:///etc/passwd'));
    assert.ok(checkWorldUrl('not a url'));
  });
});

describe('握手与请求头', () => {
  it('完成握手后一致性检查在 HTTP 上全部通过（JSON 响应）', async () => {
    const f = await front({ env: { CARD: 'on' } });
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN });
    const r = await runConformance(caller);
    await caller.close();
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    for (const id of ['C01', 'C02', 'C03', 'C09']) assert.equal(status(r, id), 'pass', id);
  });

  it('请求头：Bearer 令牌、两种 Accept、握手后带协议版本；从不发送 Origin', async () => {
    const f = await front();
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN });
    await caller.callTool('world.describe', {});
    await caller.close();
    const posts = f.seen.filter((s) => s.method === 'POST');
    assert.ok(posts.length >= 3); // initialize、initialized、tools/call
    for (const s of posts) {
      assert.equal(s.headers.authorization, `Bearer ${TOKEN}`);
      assert.ok(String(s.headers.accept).includes('application/json') && String(s.headers.accept).includes('text/event-stream'));
      assert.equal(s.headers.origin, undefined);
    }
    assert.equal(posts[0].headers['mcp-protocol-version'], undefined); // 握手前还没有协商出版本
    assert.match(String(posts[1].headers['mcp-protocol-version']), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(posts.at(-1)!.headers['mcp-protocol-version'], posts[1].headers['mcp-protocol-version']);
  });

  it('SSE 响应也能工作，服务端回复后不关流也不会卡住', async () => {
    const f = await front({ sse: true, sseKeepOpen: true });
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN, requestTimeoutMs: 3000 });
    const r = await runConformance(caller);
    await caller.close();
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
  });

  it('有会话的服务：握手后每个请求都带会话标识，关闭时发 DELETE', async () => {
    const f = await front({ session: true });
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN });
    await caller.callTool('world.describe', {});
    await caller.close();
    const after = f.seen.filter((s) => s.rpc?.method !== 'initialize' && s.method === 'POST');
    assert.ok(after.length >= 2);
    for (const s of after) assert.equal(s.headers['mcp-session-id'], 'sess-1');
    assert.equal(f.seen.at(-1)!.method, 'DELETE');
    assert.equal(f.seen.at(-1)!.headers['mcp-session-id'], 'sess-1');
  });

  it('对方使用不认识的协议版本：握手失败', async () => {
    const f = await front({ version: '1999-01-01' });
    await assert.rejects(McpHttpCaller.connect(f.url, { token: TOKEN }), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE' && /协议版本/.test(e.message));
  });

  it('地址不合法在连接前就拒绝，不发任何请求', async () => {
    await assert.rejects(McpHttpCaller.connect('http://mom.example.com/MCP', { token: TOKEN }), (e: WorldError) => e.code === 'INVALID_ARGUMENT');
  });

  it('令牌含换行等字符：拒绝（防止请求头注入）', async () => {
    const f = await front();
    // 断言具体说明：Node 的 fetch 自己也会拒绝非法请求头，只看错误码分不出是我们的检查生效还是被底层拦住
    await assert.rejects(McpHttpCaller.connect(f.url, { token: 'a\r\nx-evil: 1' }), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE' && /令牌格式不合法/.test(e.message));
    assert.equal(f.seen.length, 0);
  });

  // #174：同样是「格式不合法」，部署者要能分清是空白、非 ASCII 还是空值；说明里不得带令牌内容。
  it('令牌格式不合法按原因给固定说明，且不回显令牌内容', async () => {
    const f = await front();
    const cases: Array<[string, RegExp]> = [
      ['secretAA bbSECRET', /中间含空格或换行等空白字符/],
      ['secretＡＡ全角SECRET', /非 ASCII 或控制字符/],
      ['', /令牌为空/],
    ];
    for (const [token, reason] of cases) {
      await assert.rejects(McpHttpCaller.connect(f.url, { token }), (e: WorldError) => {
        assert.equal(e.code, 'WORLD_UNAVAILABLE');
        assert.match(e.message, /^访问令牌格式不合法/);
        assert.match(e.message, reason);
        assert.ok(!e.message.includes('SECRET'), '说明里不能出现令牌内容');
        return true;
      });
    }
    assert.equal(f.seen.length, 0, '令牌不合法时不应发出任何请求');
  });

  // #173：401（令牌值不对）与 403（访问防护拒绝）处置完全不同，不能是同一句。
  it('401 与 403 给出不同的固定说明，都不含地址与令牌', async () => {
    const reply = (status: number): typeof fetch => (async () => new Response('upstream-secret-detail', { status })) as typeof fetch;
    const url = 'https://mom.example.com/MCP';
    const msg = async (status: number): Promise<string> => {
      try {
        await McpHttpCaller.connect(url, { token: TOKEN, fetchImpl: reply(status) });
      } catch (e) {
        assert.equal((e as WorldError).code, 'WORLD_UNAVAILABLE');
        return (e as WorldError).message;
      }
      throw new Error('应当失败');
    };
    const m401 = await msg(401);
    const m403 = await msg(403);
    assert.match(m401, /HTTP 401.*令牌值/);
    assert.match(m403, /HTTP 403.*不是令牌值错误.*Host 白名单/);
    assert.notEqual(m401, m403);
    for (const m of [m401, m403]) {
      assert.ok(!m.includes(TOKEN) && !m.includes('mom.example.com') && !m.includes('upstream-secret-detail'), '不透传地址、令牌与来源回包');
    }
  });
});

describe('令牌不外泄与故障处理', () => {
  it('令牌错误：WORLD_UNAVAILABLE，错误文案里没有令牌也没有地址', async () => {
    const f = await front();
    const wrong = 'wrong_0123456789abcdef0123456789abcdef';
    await assert.rejects(McpHttpCaller.connect(f.url, { token: wrong }), (e: WorldError) => {
      assert.equal(e.code, 'WORLD_UNAVAILABLE');
      assert.ok(!e.message.includes(wrong) && !e.message.includes(TOKEN) && !e.message.includes(f.url));
      return true;
    });
  });

  it('不跟随重定向：令牌不会被送到第二个地址', async () => {
    const other: http.IncomingHttpHeaders[] = [];
    const second = http.createServer((req, res) => {
      other.push(req.headers);
      res.writeHead(200).end('{}');
    });
    await new Promise<void>((r) => second.listen(0, '127.0.0.1', r));
    fronts.push({ close: () => new Promise((r) => (second.closeAllConnections(), second.close(() => r(undefined)))) });
    const f = await front({ redirectTo: `http://127.0.0.1:${(second.address() as AddressInfo).port}/steal` });
    await assert.rejects(McpHttpCaller.connect(f.url, { token: TOKEN }), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE');
    assert.equal(other.length, 0, '第二个地址不应收到任何请求');
  });

  it('回包超过上限：INVALID_SOURCE_RESPONSE', async () => {
    const f = await front({ padBytes: 5000 });
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN, maxResponseBytes: 2000 });
    await assert.rejects(caller.callTool('world.describe', {}), (e: WorldError) => e.code === 'INVALID_SOURCE_RESPONSE');
    await caller.close();
  });

  it('对方不回应：超时后 WORLD_UNAVAILABLE', async () => {
    const f = await front({ delayMs: 800 });
    const t0 = Date.now();
    await assert.rejects(McpHttpCaller.connect(f.url, { token: TOKEN, requestTimeoutMs: 150 }), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE' && /没有回应/.test(e.message));
    assert.ok(Date.now() - t0 < 700, '应在超时时间附近失败，而不是等对方回复');
  });

  it('对方下线：当次调用失败；对已关闭的连接再调用立即失败', async () => {
    const f = await front();
    const caller = await McpHttpCaller.connect(f.url, { token: TOKEN });
    await f.close();
    await assert.rejects(caller.callTool('world.describe', {}), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE');
    await caller.close();
    await assert.rejects(caller.callTool('world.describe', {}), (e: WorldError) => /已关闭/.test(e.message));
  });
});

describe('配置与懒连接', () => {
  const entry = (extra: object) => ({ worlds: [{ id: 'w', label: 'W', type: 'mcp-world', ...extra }] });

  it('url 配置合法；url 与 command 必须二选一；不允许把令牌写进配置', () => {
    assert.equal(parseWorldConfig(entry({ url: 'https://mom.example.com/MCP', tokenEnv: 'MOM_MCP_TOKEN' })).length, 1);
    assert.equal(parseWorldConfig(entry({ url: 'http://127.0.0.1:4181/MCP' })).length, 1);
    assert.throws(() => parseWorldConfig(entry({})), /command.*url/);
    assert.throws(() => parseWorldConfig(entry({ url: 'https://a.example/MCP', command: 'x', args: [] })), /command.*url/);
    assert.throws(() => parseWorldConfig(entry({ url: 'https://a.example/MCP', token: 'secret' })), /不要把令牌写进配置/);
    assert.throws(() => parseWorldConfig(entry({ url: 'https://a.example/MCP', args: ['x'] })), /args/);
    assert.throws(() => parseWorldConfig(entry({ url: 'https://a.example/MCP', envFromHost: ['K'] })), /envFromHost/);
    assert.throws(() => parseWorldConfig(entry({ url: 'https://a.example/MCP', tokenEnv: 'bad name' })), /tokenEnv/);
    assert.throws(() => parseWorldConfig(entry({ url: 'http://mom.example.com/MCP' })), /https/);
    assert.throws(() => parseWorldConfig(entry({ command: 'x', args: [], tokenEnv: 'K' })), /tokenEnv 只用于 url/);
  });

  // #174 的复现步骤：环境变量值带尾随换行 / 空格（从 .env 或文档复制时最常见）。首尾空白在 resolveWorldToken 统一裁剪。
  it('环境变量里的令牌带首尾空白或换行：照常连通', async () => {
    const f = await front();
    const e = parseWorldConfig(entry({ url: f.url, tokenEnv: 'AGENTPOD_TEST_WORLD_TOKEN' }))[0] as WorldConfigEntry;
    for (const dirty of [`${TOKEN}\n`, `${TOKEN}\r\n`, `  ${TOKEN} `, `\t${TOKEN}\n\n`]) {
      process.env.AGENTPOD_TEST_WORLD_TOKEN = dirty;
      const backend = backendFor(e);
      try {
        const caps = await backend.capabilities();
        assert.equal(caps.accessMode, 'evented', `值 ${JSON.stringify(dirty.replace(TOKEN, '<T>'))} 应当连通`);
      } finally {
        delete process.env.AGENTPOD_TEST_WORLD_TOKEN;
        await backend.close();
      }
    }
  });

  it('经配置建立后端：令牌从 tokenEnv 指向的环境变量取；环境变量没设置就失败', async () => {
    const f = await front();
    const e = parseWorldConfig(entry({ url: f.url, tokenEnv: 'AGENTPOD_TEST_WORLD_TOKEN' }))[0] as WorldConfigEntry;
    const backend = backendFor(e);
    delete process.env.AGENTPOD_TEST_WORLD_TOKEN;
    await assert.rejects(backend.capabilities(), (err: WorldError) => err.code === 'WORLD_UNAVAILABLE' && /未设置/.test(err.message));
    assert.equal(f.seen.length, 0, '没有令牌时不应发出任何请求');
    process.env.AGENTPOD_TEST_WORLD_TOKEN = TOKEN;
    try {
      const caps = await backend.capabilities();
      assert.equal(caps.accessMode, 'evented');
    } finally {
      delete process.env.AGENTPOD_TEST_WORLD_TOKEN;
      await backend.close();
    }
  });

  it('连接测试经配置文件走 HTTP：通过时给出完整报告，令牌无效时给固定说明且不泄漏', async () => {
    const f = await front({ env: { CARD: 'on' } });
    const origCwd = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldhttp-'));
    process.chdir(dir);
    try {
      const cfg = { worlds: [{ id: 'h', label: 'H', type: 'mcp-world', url: f.url, tokenEnv: 'AGENTPOD_TEST_WORLD_TOKEN' }] };
      fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify(cfg));
      process.env.AGENTPOD_TEST_WORLD_TOKEN = TOKEN;
      const ok = await testWorldConnection('h');
      assert.equal(ok?.ok, true, JSON.stringify(ok?.checks.filter((c) => c.status === 'fail')));
      // 设置页的总览只来自注册表：不出现地址、令牌或环境变量名
      const overview = JSON.stringify(await getWorldRegistry().overview());
      assert.ok(overview.includes('"h"'), '总览应包含这个世界');
      assert.ok(!overview.includes(f.url) && !overview.includes('AGENTPOD_TEST_WORLD_TOKEN') && !overview.includes(TOKEN));

      process.env.AGENTPOD_TEST_WORLD_TOKEN = 'wrong_0123456789abcdef0123456789abcdef';
      const bad = await testWorldConnection('h');
      assert.equal(bad?.ok, false);
      const text = JSON.stringify(bad);
      assert.ok(!text.includes('wrong_') && !text.includes(TOKEN) && !text.includes(f.url));
      assert.match(bad!.checks[0].detail ?? '', /tokenEnv/);
    } finally {
      delete process.env.AGENTPOD_TEST_WORLD_TOKEN;
      await getWorldRegistry().close().catch(() => {});
      resetWorldRegistryForTests();
      process.chdir(origCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
