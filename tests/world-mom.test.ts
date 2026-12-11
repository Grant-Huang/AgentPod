/**
 * MOM-MCP 后端 + stdio 传输测试。
 * 用 tests/fixtures/fake-mom-mcp.mjs 这个假 MCP 子进程（回包形状取自 MOM-MCP 源码），
 * 走真实的"子进程 + JSON-RPC 行协议"，覆盖：
 *  - 端到端 Observe → Subscribe 续读（分页、空页游标不回退、事件 ID 稳定）
 *  - 对方业务失败码映射（INVALID_CURSOR → CURSOR_EXPIRED，查无此单 → 空）
 *  - 故障：子进程退出、请求超时 → WORLD_UNAVAILABLE，且之后不再尝试
 *  - 安全：不继承 AgentPod 环境变量；stderr 内容不泄露；只调用只读工具
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  McpStdioCaller,
  MomMcpBackend,
  WorldError,
  WorldRegistry,
  type McpToolCaller,
} from '../server/world/index.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-mom-mcp.mjs');
const spawnFake = (opts = {}) => McpStdioCaller.spawn(process.execPath, [FAKE], opts);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof WorldError, `应抛 WorldError，实际 ${e}`);
    return e.code;
  }
  return 'NO_ERROR';
}

describe('MomMcpBackend over stdio', () => {
  const callers: McpToolCaller[] = [];
  after(async () => {
    await Promise.all(callers.map((c) => c.close()));
  });

  async function world() {
    const caller = await spawnFake();
    callers.push(caller);
    const reg = new WorldRegistry();
    reg.register({ worldId: 'mom', label: 'MOM', backend: new MomMcpBackend(caller, { runId: 'run-1' }) });
    return reg;
  }

  it('Observe 工单 → Subscribe 分页续读 → 空页游标不回退', async () => {
    const reg = await world();
    const [summary] = await reg.list();
    assert.deepEqual(summary, { worldId: 'mom', label: 'MOM', accessMode: 'evented' });

    const snap = await reg.observe('mom', { selection: { type: 'work_order' } });
    assert.deepEqual(snap.objects.map((o) => o.ref.id), ['WO-1', 'WO-2', 'WO-3']);
    assert.equal(snap.objects[1].state.status, 'blocked');
    assert.ok(!('ok' in snap.objects[0].state), '网关的 ok 标记不应进入 state');
    assert.equal(snap.clock, 14);
    assert.ok(snap.cursor);

    // 从"事件游标 5"（全部已读）起续读：空页，游标不回退
    const empty = await reg.subscribe('mom', { cursor: snap.cursor!, limit: 2 });
    assert.equal(empty.events.length, 0);
    assert.ok(empty.nextCursor);

    // 从头分页：游标由 Registry 绑定，这里借 observe 之外的路径构造"起点"——直接用后端
    const backend = new MomMcpBackend(await spawnFake().then((c) => (callers.push(c), c)), { runId: 'run-1' });
    const p1 = await backend.subscribe({ cursor: '0', limit: 2 });
    assert.deepEqual(p1.events.map((e) => e.id), ['run-1:1', 'run-1:2']);
    assert.equal(p1.nextCursor, '2');
    const p2 = await backend.subscribe({ cursor: p1.nextCursor, limit: 10 });
    assert.deepEqual(p2.events.map((e) => e.id), ['run-1:3', 'run-1:4', 'run-1:5']);
    assert.equal(p2.events[0].kind, 'cnc_equipment_stopped');
    assert.equal(p2.events[0].clock, 12, '对方的虚拟分钟放进 clock');
    assert.equal(p2.events[0].occurredAt, undefined, '不伪造 UTC 时间');
    const p3 = await backend.subscribe({ cursor: p2.nextCursor });
    assert.equal(p3.events.length, 0);
    assert.equal(p3.nextCursor, '5', '空页游标不回退');
  });

  it('单个工单：命中返回，查无此单返回空（不泄露存在性）', async () => {
    const reg = await world();
    const hit = await reg.observe('mom', { selection: { type: 'work_order', id: 'WO-2' } });
    assert.equal(hit.objects.length, 1);
    assert.equal(hit.objects[0].ref.id, 'WO-2');
    const miss = await reg.observe('mom', { selection: { type: 'work_order', id: 'WO-404' } });
    assert.deepEqual(miss.objects, []);
  });

  it('limit 生效；run 对象只含公开元数据', async () => {
    const reg = await world();
    const two = await reg.observe('mom', { selection: { type: 'work_order' }, limit: 2 });
    assert.equal(two.objects.length, 2);
    const run = await reg.observe('mom', { selection: { type: 'run' } });
    assert.deepEqual(Object.keys(run.objects[0].state).sort(), ['clock', 'closed', 'scenario_id', 'version']);
  });

  it('游标超过对方事件总数 → CURSOR_EXPIRED；非数字游标同样', async () => {
    const caller = await spawnFake();
    callers.push(caller);
    const backend = new MomMcpBackend(caller, { runId: 'run-1' });
    assert.equal(await code(backend.subscribe({ cursor: '999' })), 'CURSOR_EXPIRED');
    assert.equal(await code(backend.subscribe({ cursor: 'abc' })), 'CURSOR_EXPIRED');
  });

  it('只调用只读工具', async () => {
    const seen: string[] = [];
    const inner = await spawnFake();
    callers.push(inner);
    const spy: McpToolCaller = {
      callTool(name, args) {
        seen.push(name === 'call_tool' ? `call_tool:${args.name}` : name);
        return inner.callTool(name, args);
      },
      close: () => inner.close(),
    };
    const backend = new MomMcpBackend(spy, { runId: 'run-1' });
    await backend.observe({ selection: { type: 'work_order' } });
    await backend.observe({ selection: { type: 'work_order', id: 'WO-1' } });
    await backend.observe({ selection: { type: 'run' } });
    await backend.subscribe({ cursor: '0' });
    const allowed = new Set(['get_run', 'call_tool:list_work_orders', 'call_tool:get_work_order', 'read_events']);
    assert.ok(seen.length > 0 && seen.every((n) => allowed.has(n)), `出现了不该调用的工具：${seen}`);
  });
});

describe('McpStdioCaller 故障与安全', () => {
  it('子进程退出 → WORLD_UNAVAILABLE，之后的请求立即失败', async () => {
    const caller = await spawnFake();
    assert.equal(await code(caller.callTool('crash_now', {})), 'WORLD_UNAVAILABLE');
    const t0 = Date.now();
    assert.equal(await code(caller.callTool('get_run', { run_id: 'x' })), 'WORLD_UNAVAILABLE');
    assert.ok(Date.now() - t0 < 500, '通道已失效，应立即失败而不是等超时');
    await caller.close();
  });

  it('请求超时 → WORLD_UNAVAILABLE', async () => {
    const caller = await spawnFake({ requestTimeoutMs: 200 });
    assert.equal(await code(caller.callTool('hang', {})), 'WORLD_UNAVAILABLE');
    await caller.close();
  });

  it('不继承 AgentPod 的环境变量；显式传入的才生效', async () => {
    process.env.AGENTPOD_TEST_SECRET = 'should-not-leak';
    const caller = await spawnFake();
    const r: any = await caller.callTool('env_probe', {});
    assert.equal(r.leaked, false);
    await caller.close();
    const caller2 = await spawnFake({ env: { AGENTPOD_TEST_SECRET: 'explicit' } });
    assert.equal(((await caller2.callTool('env_probe', {})) as any).leaked, true);
    await caller2.close();
    delete process.env.AGENTPOD_TEST_SECRET;
  });

  it('对方未知工具（协议级错误）→ WORLD_UNAVAILABLE，文案不含 stderr 内容', async () => {
    const caller = await spawnFake();
    try {
      await caller.callTool('no_such_tool', {});
      assert.fail('应抛错');
    } catch (e) {
      assert.ok(e instanceof WorldError);
      assert.equal(e.code, 'WORLD_UNAVAILABLE');
      assert.ok(!e.message.includes('SECRET'));
    }
    await caller.close();
  });

  it('无法启动的程序 → WORLD_UNAVAILABLE', async () => {
    assert.equal(await code(McpStdioCaller.spawn('/no/such/binary', [])), 'WORLD_UNAVAILABLE');
  });
});
