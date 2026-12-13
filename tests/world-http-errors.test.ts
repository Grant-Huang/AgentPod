/**
 * HTTP 传输连接失败时的原因提示：把 fetch 的底层错误归成固定文案。
 *
 * 背景：Node 的 fetch 只抛 `TypeError: fetch failed`，原因藏在 cause 里。部署时选了被 Fetch 规范
 * 禁用的端口（如 4190），以前只显示"无法连接 MCP 服务"，很难排查。
 *
 * 两条硬约束：
 * 1. 文案是固定的，**绝不含**原始错误信息、地址、主机名、端口或令牌；
 * 2. 能给出的原因要真给出（被禁端口、拒绝连接、域名解析、证书、重定向、超时）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { testWorldConnection } from '../server/world/connectionTest.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { WorldError } from '../server/world/errors.ts';
import { describeConnectFailure, McpHttpCaller } from '../server/world/httpCaller.ts';

/** 造一个和 Node fetch 抛出形态一致的错误：TypeError('fetch failed') 带 cause */
function fetchFailed(cause: { code?: string; message?: string }): TypeError {
  const e = new TypeError('fetch failed');
  (e as { cause?: unknown }).cause = Object.assign(new Error(cause.message ?? ''), cause);
  return e;
}

/** 取一个当前没人监听、且不在 Fetch 禁用名单里的本机端口 */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

describe('describeConnectFailure：底层错误 → 固定原因', () => {
  const cases: Array<[string, { code?: string; message?: string }, RegExp]> = [
    ['被禁端口（只有 message，没有 code）', { message: 'bad port' }, /端口被 Fetch 规范禁用/],
    ['重定向', { message: 'unexpected redirect' }, /重定向/],
    ['拒绝连接', { code: 'ECONNREFUSED' }, /连接被拒绝/],
    ['域名解析失败', { code: 'ENOTFOUND' }, /域名解析失败/],
    ['域名解析临时失败', { code: 'EAI_AGAIN' }, /域名解析失败/],
    ['网络不可达', { code: 'ENETUNREACH' }, /网络不可达/],
    ['主机不可达', { code: 'EHOSTUNREACH' }, /网络不可达/],
    ['连接被中断', { code: 'ECONNRESET' }, /中断/],
    ['连接超时', { code: 'UND_ERR_CONNECT_TIMEOUT' }, /连接超时/],
    ['证书：自签名', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, /证书/],
    ['证书：过期', { code: 'CERT_HAS_EXPIRED' }, /证书/],
    ['证书：无法校验链', { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, /证书/],
    ['证书：主机名不符', { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }, /证书/],
  ];
  for (const [title, cause, re] of cases) {
    it(title, () => assert.match(describeConnectFailure(fetchFailed(cause)), re));
  }

  it('认不出的原因：只说"原因未知"，不回显原始信息', () => {
    const msg = describeConnectFailure(fetchFailed({ code: 'EWEIRD', message: 'secret-host.internal:9999 token=abc' }));
    assert.equal(msg, '原因未知');
  });

  it('没有 cause、或 cause 形态异常也不抛', () => {
    assert.equal(describeConnectFailure(new Error('x')), '原因未知');
    assert.equal(describeConnectFailure(null), '原因未知');
    assert.equal(describeConnectFailure({ cause: 'oops' }), '原因未知');
    assert.equal(describeConnectFailure({ cause: { code: 123 } }), '原因未知');
  });

  it('任何输出都不含地址、端口或令牌（固定文案，不拼入输入）', () => {
    const hostile = fetchFailed({
      code: 'ECONNREFUSED',
      message: 'connect ECONNREFUSED 10.1.2.3:4190 Bearer tok_0123456789abcdef',
    });
    const msg = describeConnectFailure(hostile);
    assert.ok(!/10\.1\.2\.3|tok_|Bearer/.test(msg), msg);
    // 被禁端口的说明里出现的 4190 是文案里的举例，不是从输入里取的
    const banned = describeConnectFailure(fetchFailed({ message: 'bad port' }));
    assert.equal(banned, describeConnectFailure(fetchFailed({ message: 'bad port' })));
  });
});

describe('McpHttpCaller 真实网络：连接失败的原因', () => {
  it('被 Fetch 规范禁用的端口（4190）：说清楚原因，不带地址', async () => {
    // 4190 在禁用名单里，请求在本机就被拒，不会真的连出去
    const url = 'http://127.0.0.1:4190/mcp';
    await assert.rejects(McpHttpCaller.connect(url, { token: 'tok_0123456789abcdef0123456789abcdef' }), (e: WorldError) => {
      assert.equal(e.code, 'WORLD_UNAVAILABLE');
      assert.match(e.message, /端口被 Fetch 规范禁用/);
      assert.ok(!e.message.includes('127.0.0.1') && !e.message.includes('tok_'), e.message);
      return true;
    });
  });

  it('没人监听的端口：连接被拒绝', async () => {
    const port = await freePort();
    await assert.rejects(McpHttpCaller.connect(`http://127.0.0.1:${port}/mcp`), (e: WorldError) => {
      assert.match(e.message, /连接被拒绝/);
      assert.ok(!e.message.includes(String(port)), '不回显端口');
      return true;
    });
  });

  it('服务返回重定向：说明已拒绝跟随，令牌不会转发', async () => {
    const srv = http.createServer((_req, res) => res.writeHead(302, { location: 'http://127.0.0.1:9/x' }).end());
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const { port } = srv.address() as net.AddressInfo;
      await assert.rejects(McpHttpCaller.connect(`http://127.0.0.1:${port}/mcp`), (e: WorldError) => {
        assert.match(e.message, /重定向/);
        return true;
      });
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe('HTTP 状态码提示：连上了但不是 MCP 监听端口', () => {
  /** 起一个对所有请求都返回固定状态码的服务（模拟指到了工作台端口等非 MCP 服务） */
  async function withStatus(status: number, fn: (url: string) => Promise<void>) {
    const srv = http.createServer((_req, res) => res.writeHead(status).end());
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const { port } = srv.address() as net.AddressInfo;
      await fn(`http://127.0.0.1:${port}/mcp`);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  it('404/405：提示"可能不是 MCP 监听端口"，且不含地址与端口', async () => {
    for (const status of [404, 405]) {
      await withStatus(status, async (url) => {
        await assert.rejects(McpHttpCaller.connect(url), (e: WorldError) => {
          assert.equal(e.code, 'WORLD_UNAVAILABLE');
          assert.match(e.message, new RegExp(`HTTP ${status}`));
          assert.match(e.message, /可能不是 MCP 监听端口/);
          assert.ok(!e.message.includes('127.0.0.1') && !/\d{4,5}/.test(e.message.replace(String(status), '')), e.message);
          return true;
        });
      });
    }
  });

  it('500 等其他状态码：只报状态码，不乱给"端口"提示', async () => {
    await withStatus(500, async (url) => {
      await assert.rejects(McpHttpCaller.connect(url), (e: WorldError) => {
        assert.match(e.message, /HTTP 500/);
        assert.ok(!/监听端口/.test(e.message), e.message);
        return true;
      });
    });
  });
});

describe('连接测试：把原因带给设置页', () => {
  async function runWith(url: string, tokenEnv = 'AGENTPOD_TEST_ERR_TOKEN') {
    const origCwd = process.cwd();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worlderr-'));
    process.chdir(dir);
    try {
      const cfg = { worlds: [{ id: 'e', label: 'E', type: 'mcp-world', url, tokenEnv }] };
      fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify(cfg));
      process.env[tokenEnv] = 'tok_0123456789abcdef0123456789abcdef';
      return await testWorldConnection('e');
    } finally {
      delete process.env[tokenEnv];
      resetWorldRegistryForTests();
      process.chdir(origCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('被禁端口：设置页的说明里有具体原因，且不含地址与令牌', async () => {
    const report = await runWith('http://127.0.0.1:4190/mcp');
    assert.equal(report?.ok, false);
    const detail = report!.checks[0].detail ?? '';
    assert.match(detail, /端口被 Fetch 规范禁用/);
    assert.match(detail, /tokenEnv/, '原有的排查提示保留');
    const text = JSON.stringify(report);
    assert.ok(!text.includes('127.0.0.1') && !text.includes('4190/mcp') && !text.includes('tok_'), text);
  });

  it('拒绝连接：同样给出原因', async () => {
    const port = await freePort();
    const report = await runWith(`http://127.0.0.1:${port}/mcp`);
    assert.match(report!.checks[0].detail ?? '', /连接被拒绝/);
    assert.ok(!JSON.stringify(report).includes(String(port)));
  });
});
