/**
 * v1.2 步骤 D：给模型的 world_query 工具（docs/WORLD_CARD_V1_2.md §5）。
 * 世界用真实的 stdio 假世界服务（CARD=on QUERY=on）。重点：
 *  - 模型看到 query 操作的参数（含"引用型"标记），看不到来源侧工具名；
 *  - 两步查询走通，结果带来源、as_of、成熟度和"快照不是实时"的提醒；
 *  - 引用型参数不能编造、不能拿用户给的编号顶替；NOT_VISIBLE 不回显输入；
 *  - arguments_json 不合法一律固定文案拒绝；超大结果被裁剪而不是撑爆上下文；
 *  - 被管理员关掉的 query 操作：模型视图里消失、调用被拒。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { COMPARE_SAFE_TOOLS } from '../server/compareGuard.ts';
import { getWorldRegistry, ReferenceLedger, runWorldTool, WORLD_TOOL_NAMES } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { capQueryData } from '../server/world/tools.ts';
import { listAllTools } from '../server/skills.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const FIND = 'mes.work_order.find';
const DELAY = 'mes.work_order.read_delay';

describe('world_query 工具（真实 stdio 假世界）', () => {
  const origCwd = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldquery-'));
    process.chdir(dir);
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    fs.rmSync(path.join(dir, '.agentpod_worlds.json'), { force: true });
    fs.rmSync(path.join(dir, '.agentpod_world_policy.json'), { force: true });
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = (env: Record<string, string> = {}) =>
    fs.writeFileSync(
      path.join(dir, '.agentpod_worlds.json'),
      JSON.stringify({ worlds: [{ id: 'w', label: 'W', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', ...env } }] }),
    );
  const q = (args: Record<string, unknown>, refs = new ReferenceLedger()) => runWorldTool('world_query', { world_id: 'w', ...args }, { refs });

  it('登记：工具名清单、工具中心、对照放行名单都有 world_query', () => {
    assert.ok(WORLD_TOOL_NAMES.includes('world_query'));
    assert.ok(listAllTools().some((t) => t.id === 'world_query'));
    assert.ok(COMPARE_SAFE_TOOLS.has('world_query'), '只读查询，对照实验里放行');
  });

  it('world_describe：query 操作带参数清单和引用标记；不暴露来源侧工具名', async () => {
    open();
    const d: any = await runWorldTool('world_describe', { world_id: 'w' });
    assert.equal(d.ok, true);
    const find = d.operations.find((o: any) => o.id === FIND);
    const delay = d.operations.find((o: any) => o.id === DELAY);
    assert.ok(find && delay, 'query 操作在模型视图里');
    assert.equal(find.kind, 'query');
    assert.equal(find.maturity, 'prototype');
    assert.deepEqual(find.parameters, [{ name: 'order_number', type: 'string', required: true, max_length: 32, description: '工单号' }]);
    const ref = delay.parameters.find((p: any) => p.name === 'reference');
    assert.deepEqual([ref.from_operation, ref.from_field], [FIND, 'reference'], '引用型参数标明来源操作和字段');
    assert.ok(!JSON.stringify(d).includes('find_work_order'), '来源侧工具名不给模型：只能经 world_query 调用');
    assert.ok(!JSON.stringify(d).includes('read_work_order_delay'));
  });

  it('数值边界（#142）：world_describe 把 min_value / max_value 给模型；world_query 超限在本地被拦下，说明点名参数和上限，不发给来源', async () => {
    open({ BOUNDS: 'on' });
    const d: any = await runWorldTool('world_describe', { world_id: 'w' });
    const summary = d.operations.find((o: any) => o.id === 'mes.work_order.read_summary');
    const limit = summary.parameters.find((p: any) => p.name === 'limit');
    assert.deepEqual([limit.type, limit.min_value, limit.max_value], ['integer', 1, 100], '模型能看到边界，才能自己写对');
    const ok: any = await q({ operation: 'mes.work_order.read_summary', arguments_json: JSON.stringify({ limit: 100 }) });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const over: any = await q({ operation: 'mes.work_order.read_summary', arguments_json: JSON.stringify({ limit: 200 }) });
    assert.deepEqual([over.ok, over.code], [false, 'INVALID_ARGUMENT']);
    assert.match(String(over.message ?? over.error ?? JSON.stringify(over)), /参数「limit」超出上限 100/);
  });

  it('两步查询走通：结果带来源、as_of、成熟度提醒和"快照不是实时"', async () => {
    open();
    const refs = new ReferenceLedger();
    const a: any = await q({ operation: FIND, arguments_json: JSON.stringify({ order_number: 'WO-1' }) }, refs);
    assert.equal(a.ok, true);
    assert.deepEqual(a.data, { reference: 'ref-WO-1' });
    assert.equal(a.as_of, '2026-12-11T00:00:00Z');
    assert.equal(a.freshness, 'snapshot');
    assert.match(a.freshness_note, /不是实时/);
    assert.equal(a.maturity, 'prototype');
    assert.match(a.maturity_note, /未经验证/);
    assert.match(a.source, /plant-a/, '来源标签带实例名');
    const b: any = await q({ operation: DELAY, arguments_json: JSON.stringify({ reference: a.data.reference, detail: 'full' }) }, refs);
    assert.equal(b.ok, true);
    assert.deepEqual(b.data, { evidence: { late_seconds: 3600, root_cause: null } });
  });

  it('兼容：模型直接给 arguments 对象也行；没有参数的操作可省略 arguments_json', async () => {
    open();
    const a: any = await q({ operation: FIND, arguments: { order_number: 'WO-2' } });
    assert.equal(a.ok, true);
    assert.equal(a.data.reference, 'ref-WO-2');
    const s: any = await q({ operation: 'mes.work_order.read_summary' });
    assert.equal(s.ok, true);
    assert.equal(typeof s.data.total, 'number');
  });

  it('引用不能编造：没经过 find 直接用 ref-WO-1、或拿用户给的工单号顶替，都被拒绝', async () => {
    open();
    const refs = new ReferenceLedger();
    const forged: any = await q({ operation: DELAY, arguments_json: JSON.stringify({ reference: 'ref-WO-1' }) }, refs);
    assert.deepEqual([forged.ok, forged.code], [false, 'INVALID_ARGUMENT']);
    const typed: any = await q({ operation: DELAY, arguments_json: JSON.stringify({ reference: 'WO-1' }) }, refs);
    assert.deepEqual([typed.ok, typed.code], [false, 'INVALID_ARGUMENT']);
    // 引用记录是按会话隔离的：另一份记录里登记过的引用，在这一份里不认
    const other = new ReferenceLedger();
    const found: any = await q({ operation: FIND, arguments_json: JSON.stringify({ order_number: 'WO-1' }) }, other);
    assert.equal(found.ok, true);
    const crossed: any = await q({ operation: DELAY, arguments_json: JSON.stringify({ reference: found.data.reference }) }, refs);
    assert.equal(crossed.ok, false, '别的分析里拿到的引用不能带过来');
  });

  it('NOT_VISIBLE：原样给错误码，不回显模型输入和服务端文案', async () => {
    open();
    const r: any = await q({ operation: FIND, arguments_json: JSON.stringify({ order_number: 'SECRET-NOPE' }) });
    assert.deepEqual([r.ok, r.code], [false, 'NOT_VISIBLE']);
    assert.ok(!JSON.stringify(r).includes('SECRET-NOPE'), '不回显输入');
  });

  it('arguments_json 不合法：固定文案拒绝，不回显内容', async () => {
    open();
    for (const bad of ['{not json', '[1,2]', '"str"', 'null-ish', JSON.stringify({ x: 'y'.repeat(9000) })]) {
      const r: any = await q({ operation: FIND, arguments_json: bad });
      assert.deepEqual([r.ok, r.code], [false, 'INVALID_ARGUMENT'], bad.slice(0, 20));
      assert.match(r.error, /arguments_json/);
      assert.ok(!r.error.includes('not json') && !r.error.includes('yyyy'));
    }
    // 参数名、类型、枚举不对：走 Registry 的校验，同样是 INVALID_ARGUMENT
    const extra: any = await q({ operation: FIND, arguments_json: JSON.stringify({ order_number: 'WO-1', hack: 1 }) });
    assert.deepEqual([extra.ok, extra.code], [false, 'INVALID_ARGUMENT']);
    const num: any = await q({ operation: FIND, arguments_json: JSON.stringify({ order_number: 7 }) });
    assert.deepEqual([num.ok, num.code], [false, 'INVALID_ARGUMENT']);
  });

  it('没有会话上下文就不放行（拿不到引用记录，无法核对）；未知世界、未知操作、not_connected 都是错误码', async () => {
    open();
    const noCtx: any = await runWorldTool('world_query', { world_id: 'w', operation: FIND, arguments_json: '{"order_number":"WO-1"}' });
    assert.deepEqual([noCtx.ok, noCtx.code], [false, 'INVALID_ARGUMENT']);
    const noWorld: any = await q({ world_id: 'nope', operation: FIND });
    assert.deepEqual([noWorld.ok, noWorld.code], [false, 'ACCESS_DENIED']);
    const noOp: any = await q({ operation: 'mes.no.such' });
    assert.deepEqual([noOp.ok, noOp.code], [false, 'INVALID_ARGUMENT']);
    const nc: any = await q({ operation: 'mes.work_order.read_cost' });
    assert.deepEqual([nc.ok, nc.code], [false, 'UNSUPPORTED_CAPABILITY']);
  });

  it('管理员关掉的 query 操作：模型视图里消失，调用被拒（ACCESS_DENIED）；重新打开后恢复', async () => {
    open();
    const reg = getWorldRegistry();
    await reg.list();
    await reg.setOperationEnabled('w', FIND, false);
    const d: any = await runWorldTool('world_describe', { world_id: 'w' });
    assert.ok(!d.operations.some((o: any) => o.id === FIND), '关掉的操作不给模型');
    const r: any = await q({ operation: FIND, arguments_json: '{"order_number":"WO-1"}' });
    assert.deepEqual([r.ok, r.code], [false, 'ACCESS_DENIED']);
    await reg.setOperationEnabled('w', FIND, true);
    const again: any = await q({ operation: FIND, arguments_json: '{"order_number":"WO-1"}' });
    assert.equal(again.ok, true);
  });

  it('1.1 卡片的世界（没有 query）：world_query 报 UNSUPPORTED_CAPABILITY，不碰后端', async () => {
    open({ QUERY: 'off' });
    const r: any = await q({ operation: FIND, arguments_json: '{"order_number":"WO-1"}' });
    assert.deepEqual([r.ok, r.code], [false, 'UNSUPPORTED_CAPABILITY']);
  });
});

describe('capQueryData：给模型的结果裁剪', () => {
  it('不超预算原样返回；超了就反复砍最大数组的后一半，直到放得下', () => {
    const small = { a: 1, rows: [1, 2, 3] };
    assert.deepEqual(capQueryData(small, 1000), { data: small, truncated: false, omitted: false });

    const big = { total: 1000, rows: Array.from({ length: 1000 }, (_, i) => ({ i, pad: 'x'.repeat(50) })), other: [1, 2] };
    const r = capQueryData(big, 5_000);
    assert.equal(r.truncated, true);
    assert.equal(r.omitted, false);
    assert.ok(JSON.stringify(r.data).length <= 5_000);
    assert.equal(r.data.total, 1000, '标量字段保留');
    const rows = r.data.rows as Array<{ i: number }>;
    assert.ok(rows.length > 0 && rows.length < 1000);
    assert.deepEqual(rows.map((x) => x.i), rows.map((_, i) => i), '保留的是前面一段，顺序不变');
    assert.deepEqual(r.data.other, [1, 2], '小数组不动');
    assert.equal(big.rows.length, 1000, '不改原对象');
  });

  it('嵌套大序列超限时保留统计、短数组和原始数据', () => {
    const input = { chart: { points: Array.from({length: 8000}, (_,i) => i), limits: [1, 2] }, summary: {mean: 42} };
    const r = capQueryData(input);
    assert.equal(r.truncated, true);
    assert.equal(r.omitted, false);
    assert.deepEqual(r.data.summary, input.summary);
    assert.deepEqual((r.data.chart as typeof input.chart).limits, [1, 2]);
    assert.ok(JSON.stringify(r.data).length <= 20000);
    assert.equal(input.chart.points.length, 8000);
  });

  it('没有数组可砍（一个巨大的字符串）：整个 data 不给，标明 omitted', () => {
    const r = capQueryData({ blob: 'x'.repeat(30_000) }, 20_000);
    assert.deepEqual(r, { data: {}, truncated: true, omitted: true });
  });
});
