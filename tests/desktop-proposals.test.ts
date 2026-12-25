/** AI 提议的分析：模型只给候选，能不能展示由服务端按真实回包决定（假来源、桩模型）。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { listDesignSuggestions, normalizeSpec, listDesktopWorldOptions, proposeDesignSuggestions, runSuggestionTurn } from '../server/desktopDesigner.ts';
import { generateProposals, proposalPrompts, startProposal, storedProposals } from '../server/desktopProposals.ts';
import { pickSuggestions } from '../src/shared/desktopSuggestions.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const SCRAP = { id: 'mes.scrap.read', label: '读报废', produces: 'vendor_scrap@1', parameters: [
  { name: 'view', type: 'string', enum: ['open', 'all'] }, { name: 'line', type: 'string' }, { name: 'from_minute', type: 'integer' },
], fields: [{ name: 'items.reason', type: 'string', meaning: '报废原因' }, { name: 'items.qty', type: 'integer', meaning: '数量' }] };
const NEEDS_LOT = { id: 'mes.lot.read', label: '读批次', parameters: [{ name: 'lot', type: 'string', required: true }] };
const WRITE = { id: 'mes.order.close', label: '关闭工单', kind: 'write', capability: 'orders' };

async function source(operations: Array<Record<string, unknown>> = [SCRAP, NEEDS_LOT]) {
  const calls: Array<{ operation: string; arguments?: unknown }> = [];
  const reg = new WorldRegistry();
  const state = { items: [{ reason: '尺寸', qty: 3 }, { reason: '划伤', qty: 1 }] as unknown[], operations };
  reg.register({ worldId: 'mes', label: 'MES', backend: {
    async capabilities() {
      return { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: { cardVersion: '1.2', cardRevision: 'r1', domain: { id: 'mes', label: '制造' }, identifiers: [],
          source: { system: 'test', label: 'MES', instance: 'a', version: '1', mappingVersion: '1' },
          operations: state.operations.map((o) => ({ capability: 'production', kind: 'query', status: 'enabled', parameters: [], ...o })) as never } };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) {
      calls.push({ operation: req.operation, arguments: req.arguments });
      return { operation: req.operation, truncated: false, data: { items: state.items } };
    },
    async close() {},
  } });
  return { reg, calls, state };
}

const block = (over = {}) => ({ id: 'rows', label: '报废明细', worldId: 'mes', operationId: SCRAP.id, type: 'list', path: 'data.items',
  columns: [{ key: 'reason', label: '原因' }, { key: 'qty', label: '数量' }], ...over });
const proposal = (label: string, over: Record<string, unknown> = {}) => ({ label, goal: '质量主管决定先处理哪类报废',
  bindings: [{ worldId: 'mes', operationId: SCRAP.id, reason: '报废' }], blocks: [block()], ...over });
const ENDPOINT = { provider: 'zhipu', modelId: 'glm-5.2', thinking: 'high' } as never;
const run = async (s: Awaited<ReturnType<typeof source>>, proposals: unknown[]) =>
  generateProposals(s.reg, await listDesktopWorldOptions(s.reg), normalizeSpec, async () => ({ proposals }));

it('通过试读的才列出；读错字段、缺必填参数的写明原因，不列为可用', async () => {
  const s = await source();
  const r = await run(s, [
    proposal('报废集中在哪类原因'),
    proposal('报废金额多少', { blocks: [block({ columns: [{ key: 'cost', label: '金额' }] })] }),
    proposal('批次去哪了', { bindings: [{ worldId: 'mes', operationId: NEEDS_LOT.id, reason: '批次' }], blocks: [block({ operationId: NEEDS_LOT.id })] }),
    proposal('批次卡在哪', { bindings: [{ worldId: 'mes', operationId: NEEDS_LOT.id, reason: '批次', arguments: { lot: 'LOT-1' } }], blocks: [block({ operationId: NEEDS_LOT.id })] }),
  ]);
  assert.deepEqual(r.items.map((p) => p.label), ['报废集中在哪类原因']);
  assert.deepEqual(new Set(r.rejected.map((p) => p.label)), new Set(['报废金额多少', '批次去哪了', '批次卡在哪']));
  for (const label of ['批次去哪了', '批次卡在哪']) assert.match(r.rejected.find((p) => p.label === label)!.reason, /lot/);
  // 模型编的批次号没有发给来源
  assert.ok(!s.calls.some((c) => c.operation === NEEDS_LOT.id));
});

const bind = (args?: Record<string, unknown>) => ({ worldId: 'mes', operationId: SCRAP.id, reason: '报废', ...(args ? { arguments: args } : {}) });

it('条件不能生效就整条不列，不能去掉条件却保留名称；枚举条件照常使用', async () => {
  const s = await source();
  const r = await run(s, [
    proposal('报废原因', { bindings: [bind({ view: 'open' })] }),
    // 可选参数：去掉后仍能读到来源默认范围的数据，以前会被当成已核验
    proposal('某条产线的报废', { bindings: [bind({ line: 'LINE-9', from_minute: 1440 })] }),
    proposal('条件写成对象', { bindings: [bind({ line: { id: 'LINE-9' } })] }),
    proposal('条件写在区块上', { blocks: [block({ arguments: { line: 'LINE-9' } })] }),
    proposal('枚举只写在区块上', { blocks: [block({ arguments: { view: 'open' } })] }),
    proposal('同一接口两组条件', { bindings: [bind({ view: 'open' }), bind({ view: 'all' })] }),
  ]);
  assert.deepEqual(r.items.map((p) => p.label), ['报废原因']);
  assert.equal((await run(s, [proposal('空值等于没填', { bindings: [bind({ line: '', from_minute: null })] })])).items.length, 1);
  const reason = (label: string) => r.rejected.find((p) => p.label === label)?.reason ?? '';
  assert.match(reason('某条产线的报废'), /line、from_minute/);
  for (const label of ['条件写成对象', '条件写在区块上']) assert.match(reason(label), /没有依据的条件（line）/, label);
  for (const label of ['枚举只写在区块上', '同一接口两组条件']) assert.match(reason(label), /不同的条件/, label);
  assert.deepEqual([...new Set(s.calls.map((c) => JSON.stringify(c.arguments)))].sort(), ['{"view":"open"}', '{}']);
});

it('不能替用户同意空区块', async () => {
  const s = await source();
  s.state.items = [];
  const empty = await run(s, [proposal('空的也行', { blocks: [block({ allowEmpty: { confirmed: true, reason: '可以为空' } })] })]);
  assert.equal(empty.items.length, 0);
});

it('名称、目标和区块名里的时间范围、百分比没有依据，不列；正常名称和列标题不受影响', async () => {
  const s = await source();
  const bad = ['最近24小时报废', '近三天报废', '今日报废', '报废率已达 12%'];
  // 每次最多核验 6 项，分两批
  const first = await run(s, bad.map((label) => proposal(label)));
  assert.deepEqual([first.items.length, first.rejected.length], [0, bad.length]);
  const second = await run(s, [
    proposal('目标带范围', { goal: '主管看本周先处理哪类' }),
    proposal('区块带范围', { blocks: [block({ label: '近 24 小时报废' })] }),
    proposal('前三大报废原因'), proposal('三班报废差在哪'), proposal('5M1E 哪类报废多'),
    proposal('列标题是字段含义', { blocks: [block({ columns: [{ key: 'qty', label: '本月累计' }] })] }),
  ]);
  assert.deepEqual(second.items.map((p) => p.label), ['前三大报废原因', '三班报废差在哪', '5M1E 哪类报废多', '列标题是字段含义']);
  assert.match(second.rejected.find((p) => p.label === '区块带范围')!.reason, /24 小时/);
});

it('模型写的时间范围、粒度、异常状态不采用，单位只取卡片；确认时写明实际读取条件', async () => {
  const fields = [...Array.from({ length: 13 }, (_, i) => ({ name: `items.f${i}`, type: 'integer', meaning: '其他' })), { name: 'items.reason', type: 'string', meaning: '原因' }, { name: 'items.qty', type: 'integer', meaning: '数量', unit: '件' }];
  const parameters = [{ name: 'view', type: 'string', enum: ['open', 'all'] }, { name: 'line', type: 'string', description: '产线编号，不填为全部' }, { name: 'from_minute', type: 'integer' }, { name: 'cursor', type: 'string' }];
  const s = await source([{ ...SCRAP, fields, parameters }]);
  const claims = { unit: '万元', window: '最近 7 天', grain: '仅 A 线' };
  const model = (async () => ({ text: JSON.stringify({ proposals: [proposal('报废原因', { bindings: [bind({ view: 'open' })], blocks: [
    block({ id: 'sum', derived: { agg: 'sum', field: 'qty', ...claims } }),
    block({ id: 'rows_count', columns: undefined, derived: { agg: 'count', ...claims } }),
    block({ id: 'wall', columns: undefined, chart: { kind: 'andon', label: 'reason', state: 'reason', alert: ['尺寸'], unit: '万元' } }),
    block({ id: 'top', columns: undefined, chart: { kind: 'pareto', label: 'reason', value: 'qty', unit: '万元' } }),
  ] })] }), finishReason: 'stop' })) as never;
  const { proposals } = await proposeDesignSuggestions(s.reg, ENDPOINT, model);
  assert.equal(proposals.items.length, 1, JSON.stringify(proposals.rejected));
  const turn = await runSuggestionTurn(s.reg, { id: proposals.items[0].id }, 0);
  // 单位字段排在第 12 个之后，也要取得到
  assert.deepEqual(turn.spec.blocks.map((b) => b.derived ?? b.chart), [
    { agg: 'sum', field: 'qty', unit: '件' }, { agg: 'count' },
    { kind: 'andon', label: 'reason', state: 'reason' }, { kind: 'pareto', label: 'reason', value: 'qty', unit: '件' }]);
  const conditions = '读取条件（读报废）：view=open；未限定 line（产线编号）、from_minute，按来源默认范围读取';
  assert.deepEqual([turn.spec.assumptions[1], turn.reply.includes(conditions)], [conditions, true]);
  // 前端带回后重新规整，说明不丢
  assert.equal(normalizeSpec(JSON.parse(JSON.stringify(turn.spec)), await listDesktopWorldOptions(s.reg)).assumptions[1], conditions);
});

it('写入接口不给模型看，模型硬写也不通过；与预设主题同名的不重复列', async () => {
  const s = await source([SCRAP, WRITE, { id: 'q', label: '良率', produces: 'quality_yield@1' }]);
  const [prompt] = proposalPrompts(await listDesktopWorldOptions(s.reg));
  assert.ok(!prompt.includes(WRITE.id));
  assert.match(prompt, /不良集中在哪/);
  const r = await run(s, [
    proposal('关单', { bindings: [{ worldId: 'mes', operationId: WRITE.id, reason: 'x' }], blocks: [block({ operationId: WRITE.id })] }),
    proposal('不良集中在哪？'),
  ]);
  assert.equal(r.items.length, 0);
  assert.deepEqual(r.rejected.map((p) => p.label), ['关单']);
});

it('生成后清单带回同一份，点开重新试读且不调用模型；来源变化后失效', async () => {
  const s = await source();
  let asked = 0;
  const model = (async () => { asked++; return { text: JSON.stringify({ proposals: [proposal('报废原因')] }), finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } }; }) as never;
  assert.equal((await listDesignSuggestions(s.reg)).proposals, undefined);
  const made = await proposeDesignSuggestions(s.reg, ENDPOINT, model);
  assert.equal(made.usage?.totalTokens, 3);
  const list = await listDesignSuggestions(s.reg);
  assert.deepEqual(list.proposals, made.proposals);
  const id = made.proposals.items[0].id;
  const before = s.calls.length;
  const turn = await runSuggestionTurn(s.reg, { id }, 0);
  assert.equal(turn.readiness.state, 'ready');
  assert.ok(s.calls.length > before);
  assert.match(turn.spec.assumptions[0], /AI/);
  assert.equal(asked, 1);
  // 同一来源的接口说明变了：清单不再带回旧提议，旧编号也打不开
  const changed = (await listDesktopWorldOptions(s.reg)).map((w) => ({ ...w, operations: w.operations.map((o) => ({ ...o, disabledByPolicy: true })) }));
  assert.equal(storedProposals(s.reg, changed), undefined);
  await assert.rejects(startProposal(s.reg, changed, id), /已失效/);
});

it('同时点两次只调用一次模型；输出截断时说明原因并保留上一份', async () => {
  const s = await source();
  const worlds = await listDesktopWorldOptions(s.reg);
  let asked = 0;
  const ask = async () => { asked++; await new Promise((r) => setTimeout(r, 5)); return { proposals: [proposal('报废原因')] }; };
  const [a, b] = await Promise.all([generateProposals(s.reg, worlds, normalizeSpec, ask), generateProposals(s.reg, worlds, normalizeSpec, ask)]);
  assert.equal(asked, 1);
  assert.equal(a, b);
  await assert.rejects(proposeDesignSuggestions(s.reg, ENDPOINT, (async () => ({ text: '{"proposals":[{', finishReason: 'length' })) as never), /截断/);
  assert.equal((await listDesignSuggestions(s.reg)).proposals, a);
});

it('入口清单：预设主题在前，AI 提议补剩余位置并计入总数', () => {
  const list = { ready: [{ id: 'r', group: '生产' as const, label: '交期', goal: 'g', worldId: 'mes', worldLabel: 'M', domain: 'mes', status: 'verified' as const }], missing: [],
    proposals: { generatedAt: '', rejected: [], items: ['一', '二'].map((label) => ({ id: label, label, goal: 'g', worldId: 'mes', worldLabel: 'M', domain: 'mes' })) } };
  const home = pickSuggestions(list, { limit: 2 });
  assert.deepEqual([home.usable.length, home.proposals.map((p) => p.label), home.total], [1, ['一'], 3]);
  assert.equal(pickSuggestions(list, { domain: 'wms' }).total, 0);
});

it('几十个操作的来源也放得进默认 32K 窗口；必填参数模型填不了的操作不给模型看', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ ...SCRAP, id: `mes.area${i}.read_records`, fields: Array.from({ length: 12 }, (_, f) => ({ name: `items.field_${f}`, type: 'integer', unit: '分钟', meaning: '该字段的业务含义说明，来源通常会写得比较长，包括口径、缺值和取数时间' })) }));
  const s = await source([...many, NEEDS_LOT]);
  const seen: Array<{ size: number; max: number; text: string }> = [];
  const model = (async (p: { messages: Array<{ text: string }>; systemInstruction: string; maxOutputTokens: number }) => {
    seen.push({ size: Buffer.byteLength(p.systemInstruction + p.messages[0].text), max: p.maxOutputTokens, text: p.messages[0].text });
    return { text: '{"proposals":[]}', finishReason: 'stop' };
  }) as never;
  await proposeDesignSuggestions(s.reg, ENDPOINT, model);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].size + seen[0].max < 32768);
  assert.match(seen[0].text, /mes\.area39\.read_records/);
  assert.ok(!seen[0].text.includes(NEEDS_LOT.id));
});

it('窗口够用时给全字段：排在第 12 个之后的明细字段也能看到', async () => {
  const fields = Array.from({ length: 20 }, (_, i) => ({ name: `items.f${i}`, type: 'integer', meaning: '说明' }));
  const s = await source([{ ...SCRAP, fields }]);
  let text = '';
  await proposeDesignSuggestions(s.reg, ENDPOINT, (async (p: { messages: Array<{ text: string }> }) => {
    text = p.messages[0].text;
    return { text: '{"proposals":[]}', finishReason: 'stop' };
  }) as never);
  assert.match(text, /items\.f19:integer 说明/);
});

it('模型超时给出能看懂的中文说明，之后可以重新生成', async () => {
  const s = await source();
  await assert.rejects(proposeDesignSuggestions(s.reg, ENDPOINT, (async () => { throw new DOMException('aborted', 'TimeoutError'); }) as never), /15 分钟内没有完成/);
  const again = await proposeDesignSuggestions(s.reg, ENDPOINT, (async () => ({ text: JSON.stringify({ proposals: [proposal('报废原因')] }), finishReason: 'stop' })) as never);
  assert.equal(again.proposals.items.length, 1);
});

it('汇总区块写成 number 时按 list 处理；路径不是数组的仍通不过', async () => {
  const s = await source();
  const sum = (path: string) => ({ blocks: [block({ id: 'total', label: '报废合计', type: 'number', columns: undefined, path, derived: { agg: 'sum', field: 'qty' } })] });
  const r = await run(s, [proposal('报废有多少', sum('data.items')), proposal('路径写错', sum('data.items.qty'))]);
  assert.deepEqual(r.items.map((p) => p.label), ['报废有多少']);
  assert.deepEqual(r.rejected.map((p) => p.label), ['路径写错']);
});
