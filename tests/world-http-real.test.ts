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
 * 端点现在同时开放两个业务工具（find_work_order / read_work_order_delay）和 World Protocol 工具
 * （world.describe / observe / subscribe / query）。MOM-MCP 合入 default-world-card-v12（MOM-MCP#289）后，
 * 默认启动就带 World Protocol，所以一致性检查应当通过；最后两条测试验证这一点，并经 AgentPod 自己的
 * 工具面（runWorldTool）走完 world_query 两步查询。
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { runConformance } from '../server/world/conformance.ts';
import { WorldError } from '../server/world/errors.ts';
import { McpHttpCaller } from '../server/world/httpCaller.ts';
import { getWorldRegistry, ReferenceLedger, runWorldTool } from '../server/world/index.ts';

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
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
  const stop = async () => {
    child.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  };
  let address: string;
  try {
    address = await new Promise<string>((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('端点 15 秒内没有就绪')), 15_000);
      child.stderr!.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-8192);
        const match = /MCP listening on (127\.0\.0\.1:\d+)\/MCP/.exec(stderr);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once('close', () => {
        clearTimeout(timer);
        reject(new Error('端点未就绪即退出'));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    token,
    url: (p = '/MCP') => `http://${address}${p}`,
    stop,
  };
}

describe('真实 MOM-MCP /MCP 端点', { skip: BIN && SNAPSHOT ? false : '未设置 MOM_MCP_HTTP_BIN / MOM_MCP_HTTP_SNAPSHOT' }, () => {
  it('握手、发现工具、两步读取（查找 → 迟交证据），大小写两条路径都可用', async () => {
    const ep = await startEndpoint();
    try {
      for (const p of ['/MCP', '/mcp']) {
        const caller = await McpHttpCaller.connect(ep.url(p), { token: ep.token });
        // 包含式：业务工具和协议工具都在。端点以后增减别的工具，不应让这条测试失败
        const tools = await caller.listTools!();
        for (const t of ['find_work_order', 'read_work_order_delay', 'world.describe', 'world.observe', 'world.subscribe', 'world.query']) {
          assert.ok(tools.includes(t), `缺少工具 ${t}；实际：${tools.join('、')}`);
        }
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

  it('World Protocol 已提供：world.describe 成功，一致性检查通过（含 v1.2 的 query 项）', async () => {
    const ep = await startEndpoint();
    try {
      const caller = await McpHttpCaller.connect(ep.url(), { token: ep.token });
      await caller.callTool('world.describe', {}); // 不再失败
      const report = await runConformance(caller);
      assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.status === 'fail')));
      assert.equal(report.checks.find((c) => c.id === 'C01')?.status, 'pass');
      assert.equal(report.checks.filter((c) => c.status === 'fail').length, 0);
      await caller.close();
    } finally {
      await ep.stop();
    }
  });

  it('经 AgentPod 工具面：world_query 两步查询走通，编造的引用在本地被拦下（不出网）', async () => {
    const ep = await startEndpoint();
    const origCwd = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'momreal-'));
    process.chdir(dir);
    process.env.AGENTPOD_TEST_MOM_REAL_TOKEN = ep.token;
    try {
      writeFileSync(
        path.join(dir, '.agentpod_worlds.json'),
        JSON.stringify({ worlds: [{ id: 'mom', label: 'MOM', type: 'mcp-world', url: ep.url(), tokenEnv: 'AGENTPOD_TEST_MOM_REAL_TOKEN' }] }),
      );
      const d: any = await runWorldTool('world_describe', { world_id: 'mom' });
      assert.equal(d.ok, true, JSON.stringify(d));
      const ops: string[] = d.operations.map((o: any) => o.id);
      assert.ok(ops.includes('mes.work_order.find') && ops.includes('mes.work_order.read_delay'), ops.join('、'));

      const refs = new ReferenceLedger();
      const found: any = await runWorldTool(
        'world_query',
        { world_id: 'mom', operation: 'mes.work_order.find', arguments_json: JSON.stringify({ order_number: 'WO-123' }) },
        { refs },
      );
      assert.equal(found.ok, true, JSON.stringify(found));
      assert.equal(typeof found.data.reference, 'string');
      const delay: any = await runWorldTool(
        'world_query',
        { world_id: 'mom', operation: 'mes.work_order.read_delay', arguments_json: JSON.stringify({ reference: found.data.reference }) },
        { refs },
      );
      assert.equal(delay.ok, true, JSON.stringify(delay));
      assert.equal(delay.data.evidence.late_seconds, 1800);
      assert.equal(delay.data.evidence.root_cause, 'not_established'); // 停工只是线索，不等于根因
      assert.equal(delay.freshness, 'snapshot'); // 快照不是实时，必须如实告知

      // 编造的引用（没经过 find）：AgentPod 在本地就拒绝，不会发给对方
      const forged: any = await runWorldTool(
        'world_query',
        { world_id: 'mom', operation: 'mes.work_order.read_delay', arguments_json: JSON.stringify({ reference: 'ORDER-999' }) },
        { refs },
      );
      assert.deepEqual([forged.ok, forged.code], [false, 'INVALID_ARGUMENT']);
    } finally {
      delete process.env.AGENTPOD_TEST_MOM_REAL_TOKEN;
      await getWorldRegistry().close().catch(() => {});
      resetWorldRegistryForTests();
      process.chdir(origCwd);
      rmSync(dir, { recursive: true, force: true });
      await ep.stop();
    }
  });
});
