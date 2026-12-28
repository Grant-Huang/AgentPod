/** AI 提议的分析：模型只给候选，能不能展示由服务端按真实回包决定（假来源、桩模型）。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { assertSpecReady, listDesignSuggestions, normalizeSpec, listDesktopWorldOptions, proposeDesignSuggestions, runSuggestionTurn } from '../server/desktopDesigner.ts';
import { generateProposals, proposalPrompts, startProposal, storedProposals } from '../server/desktopProposals.ts';
import { reviewDesktopScope } from '../server/desktopDataCheck.ts';
import { pickSuggestions } from '../src/shared/desktopSuggestions.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const SCRAP = { id: 'mes.scrap.read', label: '读报废', produces: 'vendor_scrap@2', parameters: [
  { name: 'view', type: 'string', enum: ['open', 'all'] }, { name: 'line', type: 'string' }, { name: 'from', type: 'string' },
], fields: [{ name: 'items.reason', type: 'string', meaning: '报废原因' }, { name: 'items.qty', type: 'integer', meaning: '数量' }] };
const NEEDS_LOT = { id: 'mes.lot.read', label: '读批次', parameters: [{ name: 'lot', type: 'string', required: true }] };
const WRITE = { id: 'mes.order.close', label: '关闭工单', kind: 'write', capability: 'orders' };

async function source(operations: Array<Record<string, unknown>> = [SCRAP, NEEDS_LOT]) {
  const calls: Array<{ operation: string; arguments?: unknown }> = [];
  const reg = new WorldRegistry();
  const state = { items: [{ reason: '尺寸', qty: 3 }, { reason: '划伤', qty: 1 }] as unknown[], operations, extra: {} as Record<string, unknown> };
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
      return { operation: req.operation, truncated: false, data: { items: state.items, ...state.extra } };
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
    proposal('某条产线的报废', { bindings: [bind({ line: 'LINE-9', from: '2026-03-08T08:05:00+08:00' })] }),
    proposal('条件写成对象', { bindings: [bind({ line: { id: 'LINE-9' } })] }),
    proposal('条件写在区块上', { blocks: [block({ arguments: { line: 'LINE-9' } })] }),
    proposal('枚举只写在区块上', { blocks: [block({ arguments: { view: 'open' } })] }),
    proposal('同一接口两组条件', { bindings: [bind({ view: 'open' }), bind({ view: 'all' })] }),
  ]);
  assert.deepEqual(r.items.map((p) => p.label), ['报废原因']);
  assert.equal((await run(s, [proposal('空值等于没填', { bindings: [bind({ line: '', from: null })] })])).items.length, 1);
  const reason = (label: string) => r.rejected.find((p) => p.label === label)?.reason ?? '';
  assert.match(reason('某条产线的报废'), /line、from/);
  for (const label of ['条件写成对象', '条件写在区块上']) assert.match(reason(label), /没有依据的条件（line）/, label);
  for (const label of ['枚举只写在区块上', '同一接口两组条件']) assert.match(reason(label), /不同的条件/, label);
  assert.deepEqual([...new Set(s.calls.map((c) => JSON.stringify(c.arguments)))].sort(), ['{"view":"open"}', '{}']);
});

it('条件换一种写法也不能漏过：写法不认识、对不上接口的一律不列，编的编号不会发给来源', async () => {
  const s = await source();
  const spaced = ` ${SCRAP.id} `;
  const bad: Array<[Record<string, unknown>, RegExp]> = [
    [{ bindings: [{ ...bind(), arguments: '{"line":"LINE-9"}' }] }, /格式不正确/],
    [{ bindings: [{ ...bind(), arguments: ['LINE-9'] }] }, /格式不正确/],
    [{ blocks: [block({ operationId: `${SCRAP.id} `, arguments: { line: 'LINE-9' } })] }, /没有依据的条件（line）/],
    [{ bindings: [{ ...bind({ line: 'LINE-9' }), operationId: spaced }] }, /没有依据的条件（line）/],
    [{ bindings: [bind(), { ...bind({ line: 'LINE-9' }), operationId: 'mes.none.read' }] }, /不在读取范围内/],
    [{ bindings: [{ ...bind(), params: { line: 'LINE-9' } }] }, /不认识的字段（params）/],
    [{ blocks: [block({ filters: { line: 'LINE-9' } })] }, /不认识的字段（filters）/],
    [{ bindings: [{ ...bind(), line: 'LINE-9' }] }, /不认识的字段（line）/],
    // 键名列不完，只认已知字段；嵌在汇总、图表、列里的，写在整条提议上的也一样
    ...['query', 'condition', 'input', 'time_range', 'options', 'Params', 'Line'].map((k): [Record<string, unknown>, RegExp] => [{ bindings: [{ ...bind(), [k]: { line: 'LINE-9' } }] }, new RegExp(`不认识的字段（${k}）`)]),
    [{ blocks: [block({ derived: { agg: 'count', filter: { line: 'LINE-9' } } })] }, /（filter）/],
    [{ blocks: [block({ columns: undefined, chart: { kind: 'pareto', label: 'reason', where: 'line=LINE-9' } })] }, /（where）/],
    [{ blocks: [block({ columns: [{ key: 'qty', filter: 'LINE-9' }] })] }, /（filter）/],
    [{ filters: { line: 'LINE-9' } }, /（filters）/],
    // 说明字段里放对象，仍可能是条件；排序、取前几名会改变结果含义
    [{ bindings: [{ ...bind(), note: { line: 'LINE-9' } }] }, /（note）/],
    [{ blocks: [block({ mode: [{ line: 'LINE-9' }] })] }, /（mode）/],
    [{ blocks: [block({ top: 5 })] }, /（top）/],
  ];
  // 每次最多核验 6 项
  for (let i = 0; i < bad.length; i += 6) {
    const part = bad.slice(i, i + 6);
    const r = await run(s, part.map(([over], n) => proposal(`写法${i + n}`, over)));
    assert.deepEqual(r.items, []);
    part.forEach(([, why], n) => assert.match(r.rejected.find((p) => p.label === `写法${i + n}`)!.reason, why));
  }
  assert.equal(s.calls.length, 0);
  // 没有带条件时，多余的空格不影响；翻页参数不是业务条件，忽略即可
  const ok = await run(s, [proposal('带空格', { bindings: [{ ...bind(), operationId: spaced }] }), proposal('带翻页', { bindings: [bind({ limit: 50 })] }),
    proposal('空对象写成文字', { bindings: [{ ...bind(), arguments: '{}' }] }),
    proposal('带展示字段', { rationale: '常用', tags: ['质量'], blocks: [block({ width: 6, required: true, columns: [{ key: 'qty', label: '数量', align: 'right' }], chart: { kind: 'pareto', label: 'reason', value: 'qty', type: 'bar' } })] }),
    proposal('带说明字段', { description: '说明', bindings: [{ ...bind(), title: '报废', params: {} }], blocks: [block({ description: '明细', kind: 'query', filters: [] })] })]);
  assert.equal(ok.items.length, 5, JSON.stringify(ok.rejected));
  assert.ok(s.calls.every((c) => JSON.stringify(c.arguments) === '{}'));
});

it('接口超过数量上限时，被截掉的接口带着条件也不列', async () => {
  const ops = Array.from({ length: 10 }, (_, i) => ({ ...SCRAP, id: `mes.scrap${i}.read` }));
  const s = await source(ops);
  const r = await run(s, [proposal('接口很多', { bindings: ops.map((o, i) => ({ ...bind(i === 8 ? { line: 'LINE-9' } : undefined), operationId: o.id })), blocks: [block({ operationId: ops[0].id })] })]);
  assert.match(r.rejected[0]?.reason ?? '', /不在读取范围内/);
});

it('模型写的用途不会出现在“试读成功”下面；读取条件每次按当前参数重写，改了条件也不会过时', async () => {
  const s = await source();
  const claim = 'LINE-9 最近 24 小时的报废，报废率 12%';
  const made = await proposeDesignSuggestions(s.reg, ENDPOINT, (async () => ({ finishReason: 'stop', text: JSON.stringify({ proposals: [
    proposal('报废原因', { bindings: [{ ...bind(), reason: claim }] })] }) })) as never);
  const turn = await runSuggestionTurn(s.reg, { id: made.proposals.items[0].id }, 0);
  assert.ok(!JSON.stringify(turn).includes('24 小时'));
  assert.equal(turn.readiness.checks?.[0].conditions, '没有限定；未限定 view、line、from，按来源默认范围读取');
  // 用户补条件后，规划模型照抄原来的假设：条件说明仍跟着实际参数走
  const worlds = await listDesktopWorldOptions(s.reg);
  const next = normalizeSpec({ ...turn.spec, bindings: turn.spec.bindings.map((b) => ({ ...b, arguments: { line: 'L1' } })) }, worlds);
  const review = await reviewDesktopScope(next, worlds, s.reg);
  assert.equal(review.checks?.[0].conditions, 'line=L1；未限定 view、from，按来源默认范围读取');
  assert.ok(!JSON.stringify(next).includes('没有限定'));
  // 说明不进入签名：确认后仍通过生成前预检
  await assertSpecReady({ ...next, reviewId: review.scope }, s.reg);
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
    proposal('1 班与 2 班谁的报废多'),
  ]);
  assert.match(second.rejected.find((p) => p.label === '目标带范围')!.reason, /本周/);
  assert.deepEqual(second.items.map((p) => p.label), ['前三大报废原因', '三班报废差在哪', '5M1E 哪类报废多', '1 班与 2 班谁的报废多']);
  assert.match(second.rejected.find((p) => p.label === '区块带范围')!.reason, /24 小时/);
  for (const words of [['近24h报废', '上个月报废', '这周报废', '本季度报废', '当月报废', '当日报废'], ['2026-12-01 报废', '过去８小时报废', '报废率１２％', '最近 2 班报废']]) {
    assert.deepEqual((await run(s, words.map((label) => proposal(label)))).items, []);
  }
  assert.equal((await run(s, [proposal('本周期报废原因'), proposal('3 月龄库存报废'), proposal('本班组报废'), proposal('目前三班产量差在哪'), proposal('线下周转箱够不够')])).items.length, 5);
  assert.equal((await run(s, [proposal('以上月份对比'), proposal('当前三班报废'), proposal('上下周转箱够不够')])).items.length, 3);
  assert.deepEqual((await run(s, ['以上月报废为基准', '以上周数据对比', '本周转运量', '下周转产计划', '目前三天报废', '当前两周报废'].map((l) => proposal(l)))).items, []);
});

it('列标题和折线名里的时间范围，只有卡片的字段含义也这么写才放行', async () => {
  const s = await source([{ ...SCRAP, fields: [SCRAP.fields[0], { name: 'items.qty', type: 'integer', meaning: '本月累计报废数，最近 24 小时更新' }] }]);
  const titled = (label: string) => ({ blocks: [block({ columns: [{ key: 'qty', label }] })] });
  const r = await run(s, [proposal('有依据', titled('本月累计')), proposal('没有依据', titled('近 8 小时')),
    proposal('只差空格', titled('本月 累计')), proposal('数字不同', titled('4 小时数量')), proposal('折线名', { blocks: [block({ chart: { kind: 'trend', label: 'reason', series: [{ key: 'qty', label: '近 8 小时金额' }] } })] })]);
  assert.deepEqual(r.items.map((p) => p.label), ['有依据', '只差空格']);
  for (const [label, hit] of [['数字不同', /4 小时/], ['没有依据', /8 小时/], ['折线名', /8 小时/]] as const) assert.match(r.rejected.find((p) => p.label === label)!.reason, hit);
});

it('模型写的时间范围、粒度、异常状态不采用，单位只取卡片；确认时写明实际读取条件', async () => {
  const fields = [...Array.from({ length: 13 }, (_, i) => ({ name: `items.f${i}`, type: 'integer', meaning: '其他' })), { name: 'items.reason', type: 'string', meaning: '原因' }, { name: 'items.qty', type: 'integer', meaning: '数量', unit: '件' }];
  const parameters = [{ name: 'view', type: 'string', enum: ['open', 'all'] }, { name: 'line', type: 'string', description: '产线编号，不填为全部' }, { name: 'from', type: 'string', description: '带时区偏移的 RFC 3339 时刻，含' }, { name: 'cursor', type: 'string' }];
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
  const conditions = 'view=open；未限定 line（产线编号）、from（带时区偏移的 RFC 3339 时刻），按来源默认范围读取';
  assert.equal(turn.readiness.checks?.[0].conditions, conditions);
  assert.ok(turn.reply.includes(`读取条件（读报废）：${conditions}`));
  // 说明只在试读结果里，不写进规格
  assert.equal(turn.spec.assumptions.length, 1);
  // 第 12 个之后的字段换了单位，旧提议也要失效
  Object.assign(fields[fields.length - 1], { unit: '箱' });
  assert.equal((await listDesignSuggestions(s.reg)).proposals, undefined);
});

it('价值流图的加工、等待、搬运、节拍单位不一致时不写单位', async () => {
  const rows = (moveUnit: string, taktUnit: string) => source([{ ...SCRAP, fields: [
    { name: 'items.step', type: 'string', meaning: '工序' }, ...[['process', '分钟'], ['wait', '分钟'], ['move', moveUnit]].map(([n, unit]) => ({ name: `items.${n}`, type: 'number', meaning: n, unit })),
    { name: 'takt', type: 'number', meaning: '节拍', unit: taktUnit }] }]);
  const vsm = proposal('价值流', { blocks: [block({ columns: undefined, chart: { kind: 'vsm', label: 'step', process: 'process', wait: 'wait', move: 'move', takt: 'data.takt' } })] });
  for (const [moveUnit, taktUnit, want] of [['分钟', '分钟', '分钟'], ['元', '分钟', undefined], ['分钟', '秒', undefined]] as const) {
    const s = await rows(moveUnit, taktUnit);
    s.state.items = [{ step: '冲压', process: 5, wait: 3, move: 1 }];
    s.state.extra = { takt: 2 };
    const made = await proposeDesignSuggestions(s.reg, ENDPOINT, (async () => ({ finishReason: 'stop', text: JSON.stringify({ proposals: [vsm] }) })) as never);
    assert.equal(made.proposals.items.length, 1, JSON.stringify(made.proposals.rejected));
    const turn = await runSuggestionTurn(s.reg, { id: made.proposals.items[0].id }, 0);
    assert.equal(turn.spec.blocks[0].chart?.unit, want);
  }
});

it('由上游接口自动带入的参数写明来自哪里，不说成没有限定', async () => {
  const RUN = { id: 'mes.run.read', label: '读运行', fields: [{ name: 'items.run', type: 'string', meaning: '运行' }] };
  const BY_RUN = { ...SCRAP, id: 'mes.byrun.read', label: '按运行读', parameters: [{ name: 'run', type: 'string', required: true, from: { operation: RUN.id, field: 'items.run' } }] };
  const s = await source([RUN, BY_RUN]);
  s.state.items = [{ run: 'R1', reason: '尺寸', qty: 3 }];
  const worlds = await listDesktopWorldOptions(s.reg);
  const spec = normalizeSpec({ ...proposal('按运行'), bindings: [RUN, BY_RUN].map((o) => ({ ...bind(), operationId: o.id })), blocks: [block({ operationId: BY_RUN.id })] }, worlds);
  const review = await reviewDesktopScope(spec, worlds, s.reg);
  assert.deepEqual(review.checks?.map((c) => c.conditions), ['没有限定', 'run=R1（由 mes.run.read 自动带入，每次读取重新取值）'], JSON.stringify(review.blockers));
});

it('写入接口不给模型看，模型硬写也不通过；与预设主题同名的不重复列', async () => {
  const s = await source([SCRAP, WRITE, { id: 'q', label: '良率', produces: 'quality_yield@2' }]);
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
