/** 设计会话的分析建议：只展示用真实回包通过区块核验的主题，算不出的不承诺。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { comparableCenters, DESKTOP_TOPICS, formatSuggestionsForPrompt, matchDesktopTopics, pickSuggestions, specSegments, type DesktopSuggestions } from '../src/shared/desktopSuggestions.ts';
import { listDesktopWorldOptions, normalizeSpec } from '../server/desktopDesigner.ts';
import { parseInputs, startSuggestion, verifiedSuggestions } from '../server/desktopSuggestions.ts';
import { desktopBlockEngine } from '../src/shared/desktopBlocks.ts';
import type { DesktopWorldOperation, DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const op = (id: string, over: Partial<DesktopWorldOperation> = {}): DesktopWorldOperation =>
  ({ id, label: id, capability: 'x', kind: 'query', status: 'enabled', ...over });
const world = (worldId: string, operations: DesktopWorldOperation[], over: Partial<DesktopWorldOption> = {}): DesktopWorldOption =>
  ({ worldId, label: worldId.toUpperCase(), operations, ...over });
const ids = (worlds: DesktopWorldOption[]) => matchDesktopTopics(worlds).matches.map((m) => `${m.topic.id}:${m.world.worldId}`);

/** 样例起点后第 m 分钟的来源时刻 */
const at = (m: number) => new Date(Date.parse('2026-12-17T15:00:00Z') + m * 60_000).toISOString().replace('.000Z', '-08:00');

/** 假来源：按操作编号和参数给业务数据，并记录调用 */
async function source(operation: Record<string, unknown> | Array<Record<string, unknown>>, answer: (args: Record<string, unknown>, id: string) => Record<string, unknown> | undefined) {
  const calls: Array<Record<string, unknown>> = [];
  const reg = new WorldRegistry();
  reg.register({ worldId: 'mes', label: 'MES', backend: {
    async capabilities() {
      return { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: { cardVersion: '1.2', cardRevision: 'rev1', domain: { id: 'mes', label: '制造' }, identifiers: [],
          source: { system: 'test', label: 'MES', instance: 'line-01', version: '1', mappingVersion: '1' },
          operations: [operation].flat().map((o) => ({ label: '读取', capability: 'production', kind: 'query', status: 'enabled', parameters: [], ...o })) as never } };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) {
      calls.push(req.arguments as Record<string, unknown>);
      const data = answer(req.arguments as Record<string, unknown>, req.operation);
      if (!data) throw new Error('读取失败');
      return { operation: req.operation, truncated: false, data };
    },
    async close() {},
  } });
  return { reg, calls, worlds: await listDesktopWorldOptions(reg) };
}

const VSM = { id: 'vsm', produces: 'lean_value_stream@2', parameters: [
  { name: 'demand_quantity', type: 'integer' }, { name: 'net_available_minutes', type: 'integer' }, { name: 'value_add_stages', type: 'array' }, { name: 'product_family', type: 'string' },
] };
const stream = (args: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  bottleneck: { work_center: 'WC-A' }, processing_minutes: 90, queue_minutes: 30, rework_minutes: 0,
  steps: [{ sequence: 1, work_center: 'WC-A', processing_minutes_per_order: 9, waiting_minutes_per_order: 3, handling_minutes_per_order: 2, wip_order_count: 1, order_count: 10 }],
  product_family: args.product_family ?? null, product_families: [], changeovers: [],
  takt_minutes: args.demand_quantity ? Number(args.net_available_minutes) / Number(args.demand_quantity) : null,
  value_add_ratio: args.value_add_stages ? 0.75 : null, ...over,
});

it('只按产出契约匹配，不认某个系统的操作编号；未接入、被关闭、写入和不可用来源都不算', () => {
  assert.deepEqual(ids([world('mes', [op('vendor.yield', { produces: 'quality_yield@2' })])]), ['defect-focus:mes', 'defect-phenomena:mes']);
  const plan = (over: Partial<DesktopWorldOperation> = {}) => op('vendor.plan', { produces: 'planning_overview@2', ...over });
  assert.deepEqual(ids([world('a', [plan()])]), ['output-trend:a']);
  // 编号像、但来源没有声明契约：不猜
  assert.deepEqual(ids([world('a', [op('mes.planning.read_overview')])]), []);
  for (const w of [world('a', [plan({ status: 'not_connected' })]), world('a', [plan({ disabledByPolicy: true })]),
    world('a', [plan({ kind: 'write' })]), world('a', [plan()], { unavailable: true })]) assert.deepEqual(ids([w]), []);
});

it('读取分散在两个来源时不拼成一条，不认识的来源不列无关缺项', () => {
  const split = matchDesktopTopics([world('a', [op('w', { produces: 'inventory_window@2' })]), world('b', [op('c', { produces: 'inventory_cycle_count@2' })])]);
  assert.equal(split.matches.length, 0);
  assert.ok(split.missing.some((m) => m.id === 'stock-accuracy'));
  assert.deepEqual(matchDesktopTopics([world('crm', [op('lead_list')])]), { matches: [], missing: [] });
});

it('主题自洽：编号唯一，区块和补充信息只引用已声明的读取，且每项输入都有示例', () => {
  assert.equal(new Set(DESKTOP_TOPICS.map((t) => t.id)).size, DESKTOP_TOPICS.length);
  for (const t of DESKTOP_TOPICS) {
    const reads = Object.keys(t.reads);
    // 设计宪章第 11 条：主题只引用“名字@版本”的契约，不写具体系统的操作编号
    for (const r of [...reads, ...[t.required, ...(t.unlocks ?? [])].flatMap((g) => g?.inputs.map((i) => i.optionsFrom?.read) ?? [])]) if (r) assert.match(r, /^[a-z0-9_]+@\d+$/, t.id);
    const blocks = [...t.blocks, ...(t.unlocks ?? []).flatMap((u) => u.blocks)];
    assert.equal(new Set(blocks.map((b) => b.id)).size, blocks.length, t.id);
    for (const b of blocks) assert.ok(reads.includes(b.read), `${t.id}.${b.id}`);
    for (const r of reads) assert.ok(blocks.some((b) => b.read === r), `${t.id} 读了 ${r} 却没有用`);
    for (const g of [t.required, ...(t.unlocks ?? [])]) {
      if (!g) continue;
      assert.ok(reads.includes(g.read));
      for (const i of g.inputs) assert.ok(i.example.trim() && i.label.trim(), `${t.id}.${i.name}`);
    }
  }
});

it('只有通过真实试读的才算可分析；引导项用示例值真实算过才展示', async () => {
  const s = await source(VSM, (args) => stream(args));
  const { ready } = await verifiedSuggestions(s.reg, s.worlds, normalizeSpec);
  assert.deepEqual(ready.map((r) => [r.id, r.status, r.unlocks?.map((u) => u.id)]), [
    ['value-stream:mes', 'verified', ['takt', 'value-add', 'family']],
    // 来源没有登记产品或换型时，这两条不承诺能做
    ['family-compare:mes', 'no_data', undefined], ['quick-changeover:mes', 'no_data', undefined],
  ]);
  assert.ok(s.calls.some((c) => c.demand_quantity === 400 && c.net_available_minutes === 900));
  // 短缓存：再次读取清单不重复试读
  const before = s.calls.length;
  await verifiedSuggestions(s.reg, s.worlds, normalizeSpec);
  assert.equal(s.calls.length, before);

  // 来源收了参数却算不出节拍：不能再说“如果你能提供…我还能算节拍”
  const noTakt = await source(VSM, (args) => stream(args, { takt_minutes: null }));
  assert.deepEqual((await verifiedSuggestions(noTakt.reg, noTakt.worlds, normalizeSpec)).ready[0].unlocks?.map((u) => u.id), ['value-add', 'family']);

  // 明细为空或读取失败：列为现在做不了并给原因，也不进给模型的可做清单
  for (const bad of [await source(VSM, (args) => stream(args, { steps: [] })), await source(VSM, () => undefined)]) {
    const result = await verifiedSuggestions(bad.reg, bad.worlds, normalizeSpec);
    assert.equal(result.ready[0].status, 'no_data');
    assert.ok(result.ready[0].reason);
    assert.equal(formatSuggestionsForPrompt(result), '');
  }
});

it('必填信息：来源有候选值就用真实值试读；没有就标为待用户提供，不拿示例冒充', async () => {
  const lots = { id: 'lots', produces: 'lot_genealogy@2', parameters: [{ name: 'lot_id', type: 'string' }] };
  const s = await source(lots, () => ({ edges: [{ work_order: 'WO-1', kind: 'receipt', status: 'active' }], lots: [{ lot_id: 'LOT-7', quantity: '1', impact: 'potential', held: false, rejected: '0' }] }));
  const [trace] = (await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready;
  assert.equal(trace.status, 'verified');
  assert.deepEqual([trace.required?.[0].example, trace.required?.[0].options], ['LOT-7', ['LOT-7']]);
  assert.ok(s.calls.some((c) => c.lot_id === 'LOT-7'));

  const none = await source({ id: 'shift', produces: 'shift_attainment@2' }, () => ({}));
  const [gap] = (await verifiedSuggestions(none.reg, none.worlds, normalizeSpec)).ready;
  assert.equal(gap.status, 'needs_input');
  assert.equal(none.calls.length, 0);
});

it('班次达成：来源能列出班次时，示例取最近一条真实班次并试读通过', async () => {
  const text = (name: string) => ({ name, type: 'string', required: true });
  const plans = [
    { line: 'LINE-B', shift: 'B-NIGHT', local_date: '2026-12-23' }, { line: 'LINE-A', shift: 'A-DAY', local_date: '2026-12-22' },
  ];
  const s = await source([
    { id: 'attainment', produces: 'shift_attainment@2', parameters: [text('line'), text('shift'), text('local_date')] },
    { id: 'plans', produces: 'shift_plans@2' },
  ], (args, id) => id === 'plans' ? { items: plans } : {
    attainment_rate: 0.8, gap_quantity: 20,
    buckets: [{ start_at: '2026-12-23T20:00:00-08:00', end_at: '2026-12-23T21:00:00-08:00', qualified_quantity: 8, available_minutes: 60 }], echo: args.line,
  });
  const gap = (await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready.find((r) => r.id === 'shift-gap:mes')!;
  assert.equal(gap.status, 'verified');
  // 三项示例来自同一条班次，照填就能算出结果
  assert.deepEqual(gap.required?.map((i) => i.example), ['LINE-B', 'B-NIGHT', '2026-12-23']);
  assert.ok(s.calls.some((c) => c.line === 'LINE-B' && c.shift === 'B-NIGHT' && c.local_date === '2026-12-23'));
});

it('补货点与已监控 OEE：来源没有登记依据时不承诺；OEE 总是连同覆盖台数', async () => {
  const levels = { item_id: 'M1', available: 90, safety_stock: 18, reorder_point: 58, days_of_cover: 5, below_reorder_point: false, daily_demand: 10, service_level: 0.95 };
  const stock = (policy: unknown) => source({ id: 'stock', produces: 'inventory_operations@2' }, () => ({ stock_policy: policy }));
  const find = async (s: Awaited<ReturnType<typeof source>>, id: string) =>
    (await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready.find((r) => r.id === `${id}:mes`)!;
  assert.equal((await find(await stock({ items: [levels] }), 'replenish-point')).status, 'verified');
  assert.equal((await find(await stock(null), 'replenish-point')).status, 'no_data');

  const device = (id: string, oee: number | null) => ({ equipment_id: id, oee, availability: { value: oee }, performance: { value: oee }, quality: { value: oee } });
  const losses = (measured: unknown) => source({ id: 'losses', produces: 'equipment_losses@2' }, () => ({ measured, items: [device('A', 0.5), device('B', null)] }));
  const measured = { oee: 0.4, availability: 0.6, performance: 0.8, quality: 0.9, equipment_count: 1, total_equipment_count: 2 };
  assert.equal((await find(await losses(measured), 'measured-oee')).status, 'verified');
  assert.equal((await find(await losses(undefined), 'measured-oee')).status, 'no_data');
  const blocks = DESKTOP_TOPICS.find((t) => t.id === 'measured-oee')!.blocks.map((b) => b.path);
  assert.ok(blocks.includes('data.measured.equipment_count') && blocks.includes('data.measured.total_equipment_count'));
});

it('点开建议：用户给的值直接进读取参数，界面和生成拿到的是同一份已核验规格', async () => {
  const s = await source(VSM, (args) => stream(args));
  const r = await startSuggestion(s.reg, s.worlds, normalizeSpec, { id: 'value-stream:mes', unlocks: ['takt'], inputs: { demand_quantity: '1,200', net_available_minutes: '900' } });
  assert.equal(r.readiness.state, 'ready');
  assert.equal(s.calls.at(-1)?.demand_quantity, 1200);
  assert.ok(r.spec.blocks.some((b) => b.id === 'takt'));
  assert.match(r.spec.assumptions.join(), /客户需求量（件） 1200/);
  await assert.rejects(startSuggestion(s.reg, s.worlds, normalizeSpec, { id: 'value-stream:gone' }), /重新选择/);
  await assert.rejects(startSuggestion(s.reg, s.worlds, normalizeSpec, { id: 'value-stream:mes', unlocks: ['takt'], inputs: {} }), /请填写客户需求量.*例如 400/);
});

it('填错时说清楚怎么填', () => {
  const n = [{ name: 'q', label: '需求量', kind: 'number' as const, example: '400' }];
  assert.throws(() => parseInputs(n, { q: '很多' }), /大于 0 的数字，例如 400/);
  assert.throws(() => parseInputs(n, { q: '0' }), /大于 0/);
  assert.deepEqual(parseInputs([{ name: 's', label: '阶段', kind: 'list', example: 'processing' }], { s: 'processing、rework' }), { s: ['processing', 'rework'] });
});

it('入口清单：没有数据的不算可用，已试读的排前面，截断时报出总数，筛选同时作用于缺项', () => {
  const row = (id: string, status: 'verified' | 'needs_input' | 'no_data', over = {}) =>
    ({ id, group: '生产' as const, label: id, goal: '判断', worldId: 'w', worldLabel: 'W', domain: 'mes', status, ...over });
  const list: DesktopSuggestions = {
    ready: [row('先问班次', 'needs_input'), row('空的', 'no_data', { reason: '没有记录' }), row('交期', 'verified'), row('盘点', 'verified', { domain: 'wms' })],
    missing: [{ id: 'm', group: '质量', label: '不良集中', needs: ['质量良率'] }],
  };
  const all = pickSuggestions(list);
  assert.deepEqual(all.usable.map((s) => s.id), ['交期', '盘点', '先问班次']);
  assert.deepEqual(all.blocked.map((b) => b.reason), ['没有记录', '来源还没接入 质量良率']);
  const home = pickSuggestions(list, { limit: 1 });
  assert.deepEqual([home.usable.map((s) => s.id), home.total], [['交期'], 3]);
  const wms = pickSuggestions(list, { domain: 'wms' });
  assert.deepEqual([wms.usable.map((s) => s.id), wms.blocked.length], [['盘点'], 0]);
  const text = pickSuggestions(list, { text: '不良', domain: 'all' });
  assert.deepEqual([text.total, text.blocked.map((b) => b.id)], [0, ['m']]);
});

it('建议带业务域编号，与分析目录的筛选口径一致', async () => {
  const { reg, worlds } = await source(VSM, (args) => stream(args));
  const list = await verifiedSuggestions(reg, worlds, normalizeSpec);
  assert.ok(list.ready.length > 0);
  assert.ok(list.ready.every((s) => s.domain === 'mes'));
});

it('过程能力：按规格版本分段逐个试算，只列算得出的；换算时间窗，不影响不良率控制图', async () => {
  const params = ['characteristic', 'from', 'to'].map((name) => ({ name, type: 'string' }));
  const specs = [
    { characteristic: 'width', spec_revision: 1, lower: 9980, upper: 10020, unit: 'um', from: at(211), to: at(2950), count: 80 },
    { characteristic: 'width', spec_revision: 2, lower: 9980, upper: 10018, unit: 'um', from: at(2982), to: at(9000), count: 199 },
  ];
  const answer = (args: Record<string, unknown>, id: string) => {
    if (id === 'measure') return { specs };
    // 与真实来源一致：结束时刻不含当刻，少取一条就凑不齐子组；混了规格版本或缺量具研究也不给结果
    const ok = args.characteristic === 'width' && args.from === at(211) && args.to === at(2951);
    return { capability: { cpk: ok ? 0.75 : null, ppk: ok ? 0.65 : null, mean: ok ? 10003 : null }, control_limits: { lcl: ok ? 9990 : null, ucl: ok ? 10016 : null },
      chart: { points: ok ? [{ subgroup: 1, value: 10002, n: 5, beyond_limit: false }, { subgroup: 2, value: 10004, n: 5, beyond_limit: false }] : [] },
      attributes: { p: { points: [{ at: at(211), work_order: 'WO-1', value: 0, ucl: 0.5, beyond_limit: false }, { at: at(257), work_order: 'WO-2', value: 0.1, ucl: 0.5, beyond_limit: false }] } } };
  };
  const s = await source([{ id: 'spc', produces: 'quality_spc@2', parameters: params }, { id: 'measure', produces: 'quality_measurements@2' }], answer);
  const list = await verifiedSuggestions(s.reg, s.worlds, normalizeSpec);
  const item = list.ready.find((r) => r.id === 'process-capability:mes')!;
  const label = 'width · 规格版本 1 · 9980～10020 um';
  assert.deepEqual([item.status, item.required?.[0].options], ['verified', [label]]);
  assert.match(item.note ?? '', /规格版本 2/);
  // 给模型的说明写真实参数，不写表单字段名
  const prompt = formatSuggestionsForPrompt(list);
  assert.ok(prompt.includes(JSON.stringify({ from: at(211), to: at(2951) }).slice(1, -1)), prompt);
  assert.doesNotMatch(prompt, /spec_segment/);

  const started = await startSuggestion(s.reg, s.worlds, normalizeSpec, { id: item.id, inputs: { spec_segment: label } });
  assert.equal(started.readiness.state, 'ready');
  assert.deepEqual(started.spec.bindings.map((b) => b.arguments), [{ characteristic: 'width', from: at(211), to: at(2951) }]);
  assert.match(started.spec.assumptions.join(), /规格版本 1/);
  await assert.rejects(startSuggestion(s.reg, s.worlds, normalizeSpec, { id: item.id, inputs: { spec_segment: 'width' } }), /从列出的选项里选/);

  const control = await startSuggestion(s.reg, s.worlds, normalizeSpec, { id: 'process-control:mes' });
  assert.ok(control.spec.bindings.every((b) => !Object.keys(b.arguments ?? {}).length));

  // 一段都算不出：列为现在做不了，不留一个选了必然失败的入口
  const none = await source([{ id: 'spc', produces: 'quality_spc@2', parameters: params }, { id: 'measure', produces: 'quality_measurements@2' }],
    (args, id) => answer({ ...args, characteristic: 'x' }, id));
  assert.equal((await verifiedSuggestions(none.reg, none.worlds, normalizeSpec)).ready.find((r) => r.id === 'process-capability:mes')?.status, 'no_data');
});

it('规格分段：最新一段不写结束时刻以便滚动，旧段不越过下一版起点', () => {
  const row = (spec_revision: number, from: number, to: number) => ({ characteristic: 'd', spec_revision, from: at(from), to: at(to), lower: null, upper: 5 });
  assert.deepEqual(specSegments([row(1, 0, 10), row(2, 10, 30)]).map((o) => [o.label, o.args]), [
    ['d · 规格版本 2 · 无下限～5', { characteristic: 'd', from: at(10) }],
    ['d · 规格版本 1 · 无下限～5', { characteristic: 'd', from: at(0), to: at(10) }],
  ]);
});

it('不良跟着哪台机床：只列同一工作中心里能互相比较的，候选在后面几页也能找到，并能放宽时段', async () => {
  const machine = (equipment_id: string, work_center_id: string, inspected_quantity: number | null, first_pass_quantity: number | null) =>
    ({ equipment_id, work_center_id, efficiency: { inspected_quantity, first_pass_quantity, quality: inspected_quantity ? first_pass_quantity! / inspected_quantity : null } });
  // 检验台经手全部工件，单独一台没有可比对象；车床没有首检记录
  const rows = [machine('QA-1', 'QA', 200, 160), machine('T-1', 'TURN', null, null), machine('T-2', 'TURN', null, null), machine('M-1', 'MILL', 100, 90), machine('M-2', 'MILL', 100, 70)];
  assert.deepEqual(comparableCenters(rows), [{ label: 'MILL', args: { work_center_id: 'MILL' } }]);

  const parameters = [{ name: 'work_center_id', type: 'string' }, { name: 'from', type: 'string' }, { name: 'cursor', type: 'string' }];
  const { reg, calls, worlds } = await source({ id: 'overview', produces: 'equipment_overview@2', parameters }, (args) => {
    const hit = rows.filter((r) => !args.work_center_id || r.work_center_id === args.work_center_id);
    return args.work_center_id ? { from: at(0), items: hit, next_cursor: null } : args.cursor ? { items: hit.slice(3), next_cursor: null } : { from: at(0), items: hit.slice(0, 3), next_cursor: 'p2' };
  });
  const item = (await verifiedSuggestions(reg, worlds, normalizeSpec)).ready.find((r) => r.id === 'defect-machine:mes')!;
  assert.deepEqual([item.status, item.required?.[0].options, item.unlocks?.map((u) => u.id)], ['verified', ['MILL'], ['since']]);
  // 示例是来源当前窗口的起点，不当成候选；不写时区偏移就不猜
  assert.deepEqual([item.unlocks?.[0].inputs[0].example, item.unlocks?.[0].inputs[0].options], ['2026-12-17 15:00 -08:00', undefined]);
  await assert.rejects(startSuggestion(reg, worlds, normalizeSpec, { id: item.id, inputs: { center: 'MILL', from: '2026-12-16 06:00' }, unlocks: ['since'] }), /日期、钟点和时区偏移/);
  const started = await startSuggestion(reg, worlds, normalizeSpec, { id: item.id, inputs: { center: 'MILL', from: '2026-12-16 06:00 -08:00' }, unlocks: ['since'] });
  assert.equal(started.readiness.state, 'ready');
  assert.deepEqual(started.spec.bindings[0].arguments, { work_center_id: 'MILL', from: '2026-12-16T06:00:00-08:00' });
  assert.deepEqual(calls.at(-1), { work_center_id: 'MILL', from: '2026-12-16T06:00:00-08:00' });
});

it('停机损失：按状态和待机原因汇总；没有状态记录的设备不出现在原因里', async () => {
  const device = (id: string, by_cause: unknown) => ({ equipment_id: id, availability_loss_minutes: by_cause ? 12 : null, oee: null,
    losses: { fault_minutes: 1, repair_minutes: 0, changeover_minutes: 0, unallocated_minutes: 11, speed_loss_minutes: 0, by_cause } });
  const data = { items: [
    device('M-1', { items: [{ state: 'idle', idle_reason: 'no_dispatchable_order', minutes: 8 }, { state: 'idle', idle_reason: null, minutes: 3 }, { state: 'fault', idle_reason: null, minutes: 1 }], unrecorded_minutes: 0 }),
    device('M-2', null)] };
  const s = await source({ id: 'losses', produces: 'equipment_losses@2' }, () => data);
  const id = 'downtime-loss:mes';
  assert.equal((await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready.find((r) => r.id === id)?.status, 'verified');
  const { spec } = await startSuggestion(s.reg, s.worlds, normalizeSpec, { id });
  const block = spec.blocks.find((b) => b.id === 'causes')!;
  const res = desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot({ data }));
  assert.deepEqual((res.chart as { items?: Array<{ label: string }> }).items?.map((t) => t.label), ['待机 · 没有可派工单', '待机', '故障']);
});

it('小停机：时长上限由用户填，作为来源参数下发；没填时不显示这一块', async () => {
  const parameters = [{ name: 'micro_stop_threshold_minutes', type: 'integer', minValue: 1 }];
  const { reg, worlds, calls } = await source({ id: 'losses', produces: 'equipment_losses@2', parameters }, (args) => {
    const limit = (args.micro_stop_threshold_minutes as number) ?? null;
    return { items: [{ equipment_id: 'M-1', availability_loss_minutes: 9, oee: null,
      losses: { fault_minutes: 1, repair_minutes: 0, changeover_minutes: 0, unallocated_minutes: 8, speed_loss_minutes: 0,
        by_cause: { items: [{ state: 'idle', idle_reason: null, minutes: 8 }], unrecorded_minutes: 0 },
        micro_stop: { starts: limit && 2, minutes: limit && 6, threshold_minutes: limit } } }] };
  });
  const id = 'downtime-loss:mes';
  const item = (await verifiedSuggestions(reg, worlds, normalizeSpec)).ready.find((r) => r.id === id)!;
  assert.deepEqual([item.status, item.unlocks?.map((u) => u.id)], ['verified', ['micro-stop']]);
  const started = await startSuggestion(reg, worlds, normalizeSpec, { id, inputs: { micro_stop_threshold_minutes: '3' }, unlocks: ['micro-stop'] });
  assert.equal(started.readiness.state, 'ready');
  assert.equal(started.spec.blocks[0].id, 'micro_stops');
  assert.deepEqual(calls.at(-1), { micro_stop_threshold_minutes: 3 });
  assert.match(started.spec.assumptions.join(), /小停机时长上限（整数分钟） 3/);
  assert.ok(!(await startSuggestion(reg, worlds, normalizeSpec, { id })).spec.blocks.some((b) => b.id === 'micro_stops'));
});

it('返工成功率按返工记录算；没有返工时说明分母为 0，不显示 0%', async () => {
  const run = async (passed: number, failed: number) => {
    const s = await source([{ id: 'overview', produces: 'quality_overview@2' }, { id: 'yield', produces: 'quality_yield@2' }, { id: 'stream', produces: 'lean_value_stream@2' }], (_, id) =>
      id === 'overview' ? { rework: { outcomes: { passed, failed, pending: 4 } } }
        : id === 'yield' ? { funnel: { first_inspected_quantity: 9, first_passed_quantity: 6, rework_quantity: 3, final_passed_quantity: 8, scrap_quantity: 1 } }
          : { rework_minutes: 5, product_families: [{ family: 'A', order_count: 1, rework_minutes: 5 }] });
    return (await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready.find((r) => r.id === 'rework-loss:mes')!;
  };
  assert.equal((await run(3, 1)).status, 'verified');
  const none = await run(0, 0);
  assert.equal(none.status, 'no_data');
  assert.match(none.reason ?? '', /合计为 0/);
});

it('缺陷现象单独成一条：来源没有登记现象时，尺寸排行仍可用', async () => {
  const row = { phenomenon_code: 'SCRATCH', phenomenon_name: '划伤', defect_count: 2, share: 1 };
  const layer = [{ key: 'P', first_inspections: 5, pareto: [row] }];
  const run = async (phenomena: unknown) => {
    const s = await source({ id: 'yield', produces: 'quality_yield@2' }, () => ({ inspected_quantity: 50, defective_quantity: 1, defective_rate: 0.02, phenomena,
      pareto: [{ defect_code: 'width', defect_count: 1, share: 1 }], layers: { shift: [{ key: 'A', inspected_quantity: 50, defective_quantity: 1 }] } }));
    const { ready } = await verifiedSuggestions(s.reg, s.worlds, normalizeSpec);
    return ['defect-focus:mes', 'defect-phenomena:mes'].map((id) => ready.find((r) => r.id === id)?.status);
  };
  assert.deepEqual(await run({ first_inspections: 5, pareto: [row], layers: { product: layer, shift: layer } }), ['verified', 'verified']);
  assert.deepEqual(await run({ first_inspections: 5, pareto: null, layers: { product: null, shift: null } }), ['verified', 'no_data']);
});

it('保养逾期：展开每台设备的待办；没有逾期时说明没有记录，不当成读错字段', async () => {
  const device = (backlog: unknown[]) => ({ equipment_id: 'M-1', maintenance: { preventive_backlog: backlog }, reliability: { faults: [{ component_id: 'SP', fault_type: 'wear', start_at: at(5), end_at: at(9) }] } });
  const run = async (backlog: unknown[]) => {
    const s = await source([{ id: 'overview', produces: 'equipment_overview@2', parameters: [{ name: 'from', type: 'string' }] }, { id: 'losses', produces: 'equipment_losses@2' }],
      (_, id) => (id === 'overview' ? { from: at(0), items: [device(backlog)] } : { items: [{ equipment_id: 'M-1', fault_starts: 1, mtbf_minutes: null, mttr_minutes: 4, losses: { repair_minutes: 4 } }] }));
    return (await verifiedSuggestions(s.reg, s.worlds, normalizeSpec)).ready.find((r) => r.id === 'maintenance-overdue:mes')!;
  };
  const late = await run([{ task_id: 'PM-1', due_at: at(1), overdue_minutes: 8 }]);
  assert.deepEqual([late.status, late.unlocks?.map((u) => u.id)], ['verified', ['faults']]);
  const clear = await run([]);
  assert.equal(clear.status, 'no_data');
  assert.match(clear.reason ?? '', /都没有记录/);
});
