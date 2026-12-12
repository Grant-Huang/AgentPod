/**
 * 真实 MOM-MCP 外部只读端点（/MCP，Streamable HTTP）的传输层验证（可选）：
 * 设置 MOM_MCP_HTTP_BIN（已构建的 analysis_snapshot 示例）和 MOM_MCP_HTTP_SNAPSHOT（授权快照）才运行，
 * 否则整组跳过（CI 与没有 Rust 工具链的环境不受影响）。
 *   cd <mom-mcp 仓库> && cargo build --locked --example analysis_snapshot
 *   MOM_MCP_HTTP_BIN=<mom-mcp>/target/debug/examples/analysis_snapshot \
 *   MOM_MCP_HTTP_SNAPSHOT=<mom-mcp>/fixtures/work-order-delay-demo.json \
 *   npx tsx --test tests/world-http-real.test.ts
 *
 * 目的：用真实服务验证我们的 HTTP 传输（握手、请求头、令牌、两条路径、工具调用与结果解析），
 * 而不是只对着自己写的假服务。
 *
 * 注意：这个端点目前只开放两个具体工具（find_work_order / read_work_order_delay），
 * **还没有 world.describe / observe / subscribe**，所以一致性检查在 C01 失败是当前的预期结果。
 * 等 MOM-MCP 在 /MCP 上补齐 World Protocol 后，把最后一条测试改为期望通过。
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runConformance } from '../server/world/conformance.ts';
import { WorldError } from '../server/world/errors.ts';
import { McpHttpCaller } from '../server/world/httpCaller.ts';

const BIN = process.env.MOM_MCP_HTTP_BIN;
const SNAPSHOT = process.env.MOM_MCP_HTTP_SNAPSHOT;

/** 启动真实端点（监听回环随机端口），返回地址与停止函数；只停我们自己启动的这个进程。 */
async function startEndpoint() {
  const dir = mkdtempSync(path.join(tmpdir(), 'momhttp-'));
  const token = randomBytes(32).toString('hex'); // 服务端要求 64 位十六进制
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, token + '\n', { mode: 0o600 });
  const child: ChildProcess = spawn(BIN!, [SNAPSHOT!, '--http-listen', '127.0.0.1:0', '--http-token-file', tokenFile], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const address = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('端点 10 秒内没有就绪')), 10_000);
    child.stderr!.on('data', (chunk) => {
      const m = /MCP listening on (127\.0\.0\.1:\d+)\/MCP/.exec(String(chunk));
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.on('exit', () => reject(new Error('端点启动后立即退出')));
  });
  return {
    token,
    url: (p = '/MCP') => `http://${address}${p}`,
    async stop() {
      child.kill();
      await new Promise((r) => child.once('exit', r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('真实 MOM-MCP /MCP 端点', { skip: BIN && SNAPSHOT ? false : '未设置 MOM_MCP_HTTP_BIN / MOM_MCP_HTTP_SNAPSHOT' }, () => {
  it('握手、发现工具、两步读取（查找 → 迟交证据），大小写两条路径都可用', async () => {
    const ep = await startEndpoint();
    try {
      for (const p of ['/MCP', '/mcp']) {
        const caller = await McpHttpCaller.connect(ep.url(p), { token: ep.token });
        assert.deepEqual((await caller.listTools!()).sort(), ['find_work_order', 'read_work_order_delay']);
        const found: any = await caller.callTool('find_work_order', { order_number: 'WO-123' });
        assert.equal(typeof found.reference, 'string');
        const delay: any = await caller.callTool('read_work_order_delay', { reference: found.reference });
        assert.equal(delay.evidence.late_seconds, 1800);
        assert.equal(delay.evidence.root_cause, 'not_established'); // 停工只是线索，不等于根因
        await caller.close();
      }
    } finally {
      await ep.stop();
    }
  });

  it('不可见：不存在的工单不是协议错误，而是 NOT_VISIBLE 结果（越权与不存在刻意不区分）', async () => {
    const ep = await startEndpoint();
    try {
      const caller = await McpHttpCaller.connect(ep.url(), { token: ep.token });
      const miss: any = await caller.callTool('find_work_order', { order_number: 'WO-999' });
      assert.equal(miss.code, 'NOT_VISIBLE');
      const forged: any = await caller.callTool('read_work_order_delay', { reference: 'ORDER-999' });
      assert.equal(forged.code, 'NOT_VISIBLE');
      await caller.close();
    } finally {
      await ep.stop();
    }
  });

  it('令牌错误：WORLD_UNAVAILABLE，文案不含令牌', async () => {
    const ep = await startEndpoint();
    try {
      const wrong = '0'.repeat(64);
      await assert.rejects(McpHttpCaller.connect(ep.url(), { token: wrong }), (e: WorldError) => {
        assert.equal(e.code, 'WORLD_UNAVAILABLE');
        assert.ok(!e.message.includes(wrong) && !e.message.includes(ep.token));
        return true;
      });
      await assert.rejects(McpHttpCaller.connect(ep.url()), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE'); // 不带令牌
    } finally {
      await ep.stop();
    }
  });

  it('尚未提供 World Protocol：调用 world.describe 失败，一致性检查在 C01 失败（当前预期）', async () => {
    const ep = await startEndpoint();
    try {
      const caller = await McpHttpCaller.connect(ep.url(), { token: ep.token });
      await assert.rejects(caller.callTool('world.describe', {}), (e: WorldError) => e.code === 'WORLD_UNAVAILABLE');
      const report = await runConformance(caller);
      assert.equal(report.ok, false);
      assert.equal(report.checks.find((c) => c.id === 'C01')?.status, 'fail');
      await caller.close();
    } finally {
      await ep.stop();
    }
  });
});
