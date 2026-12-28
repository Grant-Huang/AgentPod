/**
 * #255 必需业务区块：读错字段、空明细、静态占位等不能固化为“无数据桌面”。
 *
 * 覆盖：核验内核（0/false 合法、各类不合法状态）、区块声明规整、范围核对逐块指出路径、
 * 宿主核验判定、服务端预览证据（签发/过期/篡改/跨候选复用）、verify-preview 与 solidify-round 路由。
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { describeBlockChart, layoutBlocks, desktopBlockEngine, judgeBlockCheck, normalizeBlocks, missingBlockPlaceholders, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import { formatInstant } from '../src/shared/instant.ts';
import { reviewDesktopScope } from '../server/desktopDataCheck.ts';
import { assertSpecReady, formatPlanForPrompt, listDesktopWorldOptions, normalizeSpec, runDesignTurn } from '../server/desktopDesigner.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { checkPreviewEvidence, issuePreviewEvidence, PREVIEW_EVIDENCE_TTL_MS, PreviewEvidenceError } from '../server/desktopEvidence.ts';
import { DesktopStore } from '../server/desktops.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const root = (data: unknown) => desktopBlockEngine.buildRoot({ data });
const num = (path: string, extra: Partial<DesktopRequiredBlock> = {}): DesktopRequiredBlock =>
  ({ id: 'm', label: '指标', worldId: 'w', operationId: 'op', type: 'number', path, ...extra });
const list = (path: string, columns: string[], extra: Partial<DesktopRequiredBlock> = {}): DesktopRequiredBlock =>
  ({ id: 't', label: '明细', worldId: 'w', operationId: 'op', type: 'list', path, columns: columns.map((key) => ({ key })), ...extra });

describe('区块核验内核', () => {
  it('合法的 0 和 false 通过，且按原值显示', () => {
    assert.equal(desktopBlockEngine.evaluateBlock(num('data.qty'), root({ qty: 0 })).ok, true);
    assert.deepEqual(desktopBlockEngine.evaluateBlock(num('data.qty'), root({ qty: 0 })).visible, ['0']);
    const bool = desktopBlockEngine.evaluateBlock({ ...num('data.flag'), type: 'boolean' }, root({ flag: false }));
    assert.equal(bool.ok, true);
    assert.deepEqual(bool.visible, ['false']);
  });

  it('读错路径：items 写成 rows，明确指出区块与路径（#255 复现）', () => {
    const r = desktopBlockEngine.evaluateBlock(list('data.rows', ['order_no']), root({ items: [{ order_no: 'A' }] }));
    assert.equal(r.ok, false);
    assert.equal(r.state, 'missing_path');
    assert.match(r.reason ?? '', /data\.rows/);
  });

  it('空明细、全空值、仅元数据、类型错误、列不存在、分母为 0 都不通过', () => {
    const cases: Array<[DesktopRequiredBlock, unknown, string]> = [
      [list('data.items', ['a']), { items: [] }, 'empty'],
      [list('data.items', ['a']), { items: [{ a: null }, { a: '  ' }] }, 'all_null'],
      [num('data.truncated'), { truncated: false }, 'metadata_only'],
      [num('data.qty'), { qty: '3' }, 'type_error'],
      [num('data.qty'), { qty: null }, 'all_null'],
      [list('data.items', ['ghost']), { items: [{ a: 1 }] }, 'no_column'],
      [list('data.items', [], { derived: { agg: 'ratio', field: 'good', denominator: 'total' } }), { items: [{ good: 0, total: 0 }] }, 'zero_denominator'],
    ];
    for (const [block, data, state] of cases) {
      const r = desktopBlockEngine.evaluateBlock(block, root(data));
      assert.equal(r.ok, false, state);
      assert.equal(r.state, state);
    }
  });

  it('嵌套的同名明细数组是业务数据：按工序分层不当成信封里的操作编号（#271 第 3 项）', () => {
    const data = { operation: 'x.read', layers: { operation: [{ key: 'inspection', defective_quantity: 5 }] } };
    const layered = desktopBlockEngine.evaluateBlock(list('data.layers.operation', ['key', 'defective_quantity']), root(data));
    assert.equal(layered.ok, true, layered.reason);
    // 路径停在上一层时，提示里给出下面的明细路径
    const upper = desktopBlockEngine.evaluateBlock(list('data.layers', ['key']), root(data));
    assert.equal(upper.state, 'type_error');
    assert.match(upper.reason ?? '', /可用明细：data\.layers\.operation/);
    // 信封里的标量，以及顶层同名字段，仍然不能当业务数据
    assert.equal(desktopBlockEngine.evaluateBlock(num('data.operation'), root(data)).state, 'metadata_only');
    assert.equal(desktopBlockEngine.evaluateBlock(list('data.source', ['a']), root({ source: [{ a: 1 }] })).state, 'metadata_only');
    assert.equal(desktopBlockEngine.evaluateBlock(num('data.page.limit'), root({ page: { limit: 5 } })).state, 'metadata_only');
  });

  it('比率缺分母字段时指出分母，不怪到分子头上（#271 第 3 项）', () => {
    const r = desktopBlockEngine.evaluateBlock(list('data.items', [], { derived: { agg: 'ratio', field: 'bad', denominator: 'shipped' } }), root({ items: [{ bad: 3 }] }));
    assert.equal(r.state, 'missing_path');
    assert.match(r.reason ?? '', /分母字段「shipped」在回包里不存在（可用列：bad）/);
    const empty = desktopBlockEngine.evaluateBlock(list('data.items', [], { derived: { agg: 'ratio', field: 'bad', denominator: 'n' } }), root({ items: [{ bad: 3, n: null }] }));
    assert.equal(empty.state, 'all_null');
  });

  it('列部分缺失也不放行：不能只有一列读对', () => {
    const r = desktopBlockEngine.evaluateBlock(list('data.items', ['a', 'ghost']), root({ items: [{ a: 1 }] }));
    assert.equal(r.ok, false);
    assert.match(r.reason ?? '', /ghost/);
    // 原因里带真实列名，规划下一轮不用再猜；只有名称，没有数值
    const wrong = desktopBlockEngine.evaluateBlock(list('data.items', ['operation']), root({ items: [{ key: 'SECRET-1', qty: 5 }] }));
    assert.match(wrong.reason ?? '', /可用列：key、qty/);
    assert.doesNotMatch(wrong.reason ?? '', /SECRET-1/);
    // 嵌套字段给出能直接用的点号路径；读错的列很多时也不挤掉可用列名
    const nested = desktopBlockEngine.evaluateBlock(list('data.items', Array.from({ length: 12 }, (_, i) => 'ghost.' + 'x'.repeat(30) + i)), root({ items: [{ metrics: { qty: 1 }, tags: ['a'], key: 'k' }] })).reason ?? '';
    assert.match(nested, /等 12 列.*（可用列：metrics\.qty、key）$/);
    // 列很多时在完整列名处收住，不留残缺列名
    const wide = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['long_column_name_' + String(i).padStart(2, '0'), 1]));
    const long = desktopBlockEngine.evaluateBlock(list('data.items', ['ghost']), root({ items: [wide] })).reason ?? '';
    assert.ok(long.length < 330, String(long.length));
    assert.match(long, /long_column_name_\d\d 等）$/);
  });

  it('用户确认过的可选区块允许空状态，且必须写明原因；没确认就不行', () => {
    const allowed = list('data.items', ['a'], { allowEmpty: { confirmed: true, reason: '夜班无工单' } });
    const r = desktopBlockEngine.evaluateBlock(allowed, root({ items: [] }));
    assert.equal(r.ok, true);
    assert.equal(r.allowedEmpty, true);
    assert.equal(normalizeBlocks([{ ...list('data.items', ['a']), allowEmpty: { confirmed: true } }]).blocks[0].allowEmpty, undefined);
  });

  it('派生指标：求和、均值、比率按声明计算，写出算法与单位，缺值行被排除并计数', () => {
    const data = { items: [{ good: 8, total: 10 }, { good: 1, total: 10 }, { good: null, total: 5 }] };
    const sum = desktopBlockEngine.evaluateBlock(list('data.items', [], { derived: { agg: 'sum', field: 'good', unit: '件' } }), root(data));
    assert.equal(sum.value, 9);
    assert.match(sum.caption ?? '', /sum\(good\).*单位：件.*排除缺值行 1/);
    const ratio = desktopBlockEngine.evaluateBlock(list('data.items', [], { derived: { agg: 'ratio', field: 'good', denominator: 'total', window: '本班' } }), root(data));
    assert.equal(ratio.value, 9 / 20);
    assert.match(ratio.caption ?? '', /Σgood ÷ Σtotal.*时间范围：本班/);
    assert.equal(desktopBlockEngine.evaluateBlock(list('data.items', [], { derived: { agg: 'count' } }), root(data)).value, 3);
  });

  it('展开嵌套数组：每项一行并保留父行字段，图表与明细同源；没有子项的行不出现', () => {
    const items = [
      { id: 'M1', pm: { backlog: [{ task: 'A', late: 30 }, { task: 'B', late: 10 }] } },
      { id: 'M2', pm: { backlog: [] } },
      { id: 'M3', pm: { backlog: [{ task: 'C', late: 5 }] } },
    ];
    const b = list('data.items', ['id', 'pm.backlog.task'], { expand: 'pm.backlog', chart: { kind: 'pareto', label: 'id', value: 'pm.backlog.late' } });
    const before = JSON.stringify(items);
    const r = desktopBlockEngine.evaluateBlock(b, root({ items }));
    assert.deepEqual(r.shown, [{ id: 'M1', 'pm.backlog.task': 'A' }, { id: 'M1', 'pm.backlog.task': 'B' }, { id: 'M3', 'pm.backlog.task': 'C' }]);
    assert.deepEqual((r.chart as { items?: Array<{ label: string; text: string }> }).items?.map((t) => [t.label, t.text]), [['M1', '40'], ['M3', '5']]);
    assert.equal(JSON.stringify(items), before, '不改动来源回包');
    assert.equal(desktopBlockEngine.evaluateBlock(b, root({ items: [items[1]] })).state, 'empty', '全都没有子项就是空明细');
    assert.equal(desktopBlockEngine.evaluateBlock(b, root({ items: [{ id: 'M1' }] })).state, 'missing_path', '字段不存在是读错路径，不能当成空');
    assert.equal(normalizeBlocks([b]).blocks[0].expand, 'pm.backlog');
    assert.equal(normalizeBlocks([num('data.x', { expand: 'a' })]).problems.length, 1);
  });

  it('标准差之比：按方差分量算 %GRR 与可区分类别数；缺分量或分母为 0 不给数', () => {
    const v = { ev: 3, av: 1, pv: 96 };
    const grr = num('data.v', { derived: { agg: 'sd_ratio', parts: ['ev', 'av'], whole: ['ev', 'av', 'pv'], scale: 100, unit: '%' } });
    const ndc = num('data.v', { derived: { agg: 'sd_ratio', parts: ['pv'], whole: ['ev', 'av'], scale: 1.41, floor: true } });
    const at = (b: DesktopRequiredBlock, data: unknown) => desktopBlockEngine.evaluateBlock(normalizeBlocks([b]).blocks[0], root(data));
    assert.equal(at(grr, { v }).value, 20); // √(4 ÷ 100) × 100
    assert.equal(at(ndc, { v }).value, 6); // √(96 ÷ 4) × 1.41 = 6.907
    assert.match(at(ndc, { v }).caption ?? '', /√\(\(pv\) ÷ \(ev \+ av\)\) × 1\.41，向下取整/);
    assert.equal(at(ndc, { v: { ev: 0, av: 0, pv: 1 } }).state, 'zero_denominator');
    assert.equal(at(grr, { v: { ev: 3, pv: 96 } }).ok, false, '缺的分量不能当成 0');
    assert.equal(at(grr, { v: null }).state, 'all_null');
    assert.equal(normalizeBlocks([num('data.v', { derived: { agg: 'sd_ratio', parts: ['ev'] } })]).problems.length, 1);
  });

  it('分量求和之比：返工成功率 = 通过 ÷ (通过 + 未通过)，待复检不计；没有返工时不给 0%', () => {
    const rate = normalizeBlocks([num('data.v', { derived: { agg: 'sum_ratio', parts: ['passed'], whole: ['passed', 'failed'], scale: 100, unit: '%' } })]).blocks[0];
    const at = (v: unknown) => desktopBlockEngine.evaluateBlock(rate, root({ v }));
    assert.equal(at({ passed: 3, failed: 1, pending: 6 }).value, 75);
    assert.match(at({ passed: 3, failed: 1 }).caption ?? '', /算法：\(passed\) ÷ \(passed \+ failed\) × 100/);
    assert.equal(at({ passed: 0, failed: 0 }).state, 'zero_denominator');
    assert.equal(at({ passed: 3, failed: null }).ok, false, '缺的分量不能当成 0');
  });

  it('来源代码换成说明文字，帕累托按“状态 · 原因”分类；没登记的代码照原样，没有原因的只写状态', () => {
    const b = normalizeBlocks([{ ...num('data.items'), type: 'list',
      columns: [{ key: 'state', label: '状态', values: { idle: '待机', fault: '故障' } }, { key: 'why', label: '原因', values: { no_order: '没有工单', bad: '' } }, { key: 'min' }],
      chart: { kind: 'pareto', label: '状态', detail: '原因', value: 'min' } }]).blocks[0];
    assert.deepEqual([b.chart?.label, b.chart?.detail, b.columns?.[1].values], ['state', 'why', { no_order: '没有工单' }], '列标题换回字段名，空说明去掉');
    const r = desktopBlockEngine.evaluateBlock(b, root({ items: [
      { state: 'idle', why: 'no_order', min: 9 }, { state: 'idle', why: 'no_order', min: 1 }, { state: 'idle', why: null, min: 5 },
      { state: 'fault', why: null, min: 3 }, { state: 'idle', why: 'toString', min: 2 }] }));
    assert.deepEqual((r.chart as { items?: Array<{ label: string; text: string }> }).items?.map((t) => [t.label, t.text]),
      [['待机 · 没有工单', '10'], ['待机', '5'], ['故障', '3'], ['待机 · toString', '2']]);
    assert.deepEqual(r.shown?.[0], { state: '待机', why: '没有工单', min: 9 });
    assert.equal(r.shown?.[4].why, 'toString');
  });

  it('同一区块既有统计又有展示列：两者都给出，缺列照样判为不合格', () => {
    const data = { items: [{ no: 'WO-1', status: 'released' }, { no: 'WO-2', status: 'blocked' }] };
    const both = desktopBlockEngine.evaluateBlock(list('data.items', ['no', 'status'], { derived: { agg: 'count' } }), root(data));
    assert.equal(both.value, 2);
    assert.deepEqual(both.shown, data.items);
    assert.deepEqual(both.visible, ['2', 'WO-1', 'released'], '宿主核验同时比对统计值和明细');
    assert.equal(both.signature, 'ok|derived|count|ok|list|no,status');
    const bad = desktopBlockEngine.evaluateBlock(list('data.items', ['ghost'], { derived: { agg: 'count' } }), root(data));
    assert.equal(bad.ok, false, '声明的列不存在时不能因为行数算得出就放行');
  });

  it('结构签名不含数值：数据变化但结构不变，签名不变', () => {
    const a = desktopBlockEngine.evaluateBlock(list('data.items', ['a']), root({ items: [{ a: 1 }] }));
    const b = desktopBlockEngine.evaluateBlock(list('data.items', ['a']), root({ items: [{ a: 99 }, { a: 100 }] }));
    assert.equal(a.signature, b.signature);
  });
});

describe('区块声明规整与页面占位', () => {
  it('形状有误的区块不静默丢弃：作为问题返回', () => {
    const { blocks, problems } = normalizeBlocks([
      { id: 'ok1', label: 'A', worldId: 'w', operationId: 'op', type: 'number', path: 'data.qty' },
      { id: '1bad', label: 'B', worldId: 'w', operationId: 'op', type: 'number', path: 'data.qty' },
      { id: 'dup', label: 'C', worldId: 'w', operationId: 'op', type: 'list', path: 'data.items' },
      { id: 'ok1', label: 'D', worldId: 'w', operationId: 'op', type: 'number', path: 'data.q' },
    ]);
    assert.deepEqual(blocks.map((b) => b.id), ['ok1']);
    assert.equal(problems.length, 3);
  });

  it('缺少占位的区块被指出；占位只认 data-ap-block 属性', () => {
    const blocks = [num('data.qty', { id: 'a' }), num('data.qty', { id: 'b' })];
    assert.deepEqual(missingBlockPlaceholders('<div data-ap-block="a"></div><div id="b"></div>', blocks).map((b) => b.id), ['b']);
  });
});

describe('宿主绘制的图表', () => {
  const chart = (c: DesktopRequiredBlock['chart'], extra: Partial<DesktopRequiredBlock> = {}) => list('data.items', [], { columns: undefined, chart: c, ...extra });
  const run = (b: DesktopRequiredBlock, items: unknown[], more: object = {}) => desktopBlockEngine.evaluateBlock(b, root({ items, ...more }));
  /** 样例第 m 分钟的来源时刻，以及界面上的写法 */
  const at = (m: number) => new Date(Date.parse('2026-03-08T08:00:00Z') + m * 60_000).toISOString().replace('.000Z', '+08:00');
  const shown = (m: number) => formatInstant(at(m));
  const tl = chart({ kind: 'timeline', label: 'eq', state: 'st', start: 's', end: 'e', alert: ['down'] });

  it('时间轴：异常时间最长的排最前，持续中画到来源的截面时刻，没给状态的单列', () => {
    const r = run(tl, [
      { eq: 'A', st: 'running', s: at(0), e: at(60) }, { eq: 'A', st: null, s: at(60), e: at(100) },
      { eq: 'B', st: 'down', s: at(20), e: null }, { eq: 'C', st: 'running', s: at(5), e: at(1) },
    ], { snapshot_time: at(120) });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(r.chart!.lanes.map((l: any) => l.label), ['B', 'A']);
    assert.deepEqual(r.chart!.axis, [shown(0), shown(120)]);
    assert.deepEqual(r.chart!.legend.map((l: any) => [l.text, l.alert]), [['running 60 分钟', false], ['未给出状态 40 分钟', false], ['down 100 分钟', true]]);
    assert.match(r.chart!.notes.join(), /1 行未画出.*异常状态：down/);
  });
  it('时间轴：来源报了读取窗口时，窗口外的部分不画也不计时长', () => {
    const b = chart({ kind: 'timeline', label: 'eq', state: 'st', start: 'start_at', end: 'end_at', alert: ['down'] });
    const items = [
      { eq: 'A', st: 'down', start_at: at(10), end_at: at(150) }, { eq: 'B', st: 'running', start_at: at(120), end_at: null },
      { eq: 'C', st: 'running', start_at: at(5), end_at: at(90) },
    ];
    const r = run(b, items, { from: at(100), to: at(201), snapshot_time: at(200) });
    assert.deepEqual(r.chart!.axis, [shown(100), shown(200)]);
    assert.deepEqual(r.chart!.legend.map((l: any) => l.text), ['down 50 分钟', 'running 80 分钟']);
    assert.deepEqual(r.chart!.lanes.map((l: any) => l.label), ['A', 'B']);
    assert.match(r.chart!.notes.join(), /窗口内的部分，窗口从 2026-03-08 09:40 \+08:00 开始/);
    // 没报窗口时按原样画全部区间
    assert.deepEqual(run(b, items, { snapshot_time: at(200) }).chart!.axis, [shown(5), shown(200)]);
    assert.match(run(b, [items[2]], { from: at(100), to: at(201) }).reason ?? '', /窗口内/);
  });
  it('时间轴：时间文本保留来源偏移，不换算；数值与时间文本混用不画', () => {
    const t = run(tl, [{ eq: 'A', st: 'x', s: '2026-03-08T08:00:00+08:00', e: '2026-03-08T09:30:00+08:00' }]);
    assert.deepEqual(t.chart!.axis, ['2026-03-08 08:00 +08:00', '2026-03-08 09:30 +08:00']);
    assert.equal(t.chart!.legend[0].text, 'x 90 分钟');
    assert.equal(run(tl, [{ eq: 'A', st: 'x', s: 0, e: 1 }, { eq: 'A', st: 'x', s: '2026-03-08', e: null }]).state, 'type_error');
  });
  it('安灯墙：取最新一条，异常在前；多条记录没声明排序字段则拒绝', () => {
    const rows = [{ eq: 'A', st: 'down', t: 1 }, { eq: 'A', st: 'ok', t: 9 }, { eq: 'B', st: 'down', t: 3 }, { eq: 'C', st: null, t: 2 }];
    const r = run(chart({ kind: 'andon', label: 'eq', state: 'st', order: 't', alert: ['down'] }), rows);
    assert.deepEqual(r.chart!.tiles.map((t: any) => t.label + t.text), ['Bdown', 'C未给出状态', 'Aok']);
    assert.equal(r.chart!.summary, '异常 1 · 其他 1 · 未给出状态 1');
    assert.match(run(chart({ kind: 'andon', label: 'eq', state: 'st' }), rows).reason ?? '', /order/);
    // 还有下一页时，读到的最新一条未必是现状
    assert.match(run(chart({ kind: 'andon', label: 'eq', state: 'st', order: 't' }), rows, { next_cursor: 'k' }).reason ?? '', /最新状态/);
  });
  it('帕累托：从大到小并给累计占比；合计为 0 照实显示，负数不画', () => {
    const p = chart({ kind: 'pareto', label: 'c', value: 'q', unit: '件' });
    const r = run(p, [{ c: 'x', q: 1 }, { c: 'y', q: 6 }, { c: 'x', q: 2 }, { c: null, q: 1 }, { c: 'z', q: null }]);
    assert.deepEqual(r.chart!.items.map((t: any) => [t.label, t.text, t.cumText]), [['y', '6 件', '60.0%'], ['x', '3 件', '90.0%'], ['未给出', '1 件', '100.0%']]);
    // 没有缺料、没有停机都是真实结果：显示 0，占比留空，不报错
    const zero = run(p, [{ c: 'x', q: 0 }]);
    assert.equal(zero.ok, true);
    assert.deepEqual(zero.chart!.items.map((t: any) => [t.label, t.text, t.cumText, t.h]), [['x', '0 件', '—', 0]]);
    assert.match(zero.chart!.notes.join(''), /各类都是 0/);
    assert.equal(run(p, [{ c: 'x', q: -1 }]).state, 'type_error');
  });
  it('趋势：按时间排序，缺值断开不补 0；同一横轴多条记录拒绝', () => {
    const t = chart({ kind: 'trend', label: 'm', series: [{ key: 'q', label: '产量' }] });
    const r = run(t, [{ m: 20, q: 5 }, { m: 0, q: 0 }, { m: 10, q: null }]);
    assert.deepEqual(r.chart!.series[0].points.map((p: any) => p && [p.x, p.y]), [[0, 0], null, [1, 1]]);
    assert.equal(r.chart!.series[0].text, '产量 最新 5');
    assert.equal(run(t, [{ m: 0, q: 1 }, { m: 0, q: 2 }]).state, 'type_error');
    assert.match(run(t, [{ m: 'WO-1', q: 1 }, { m: 'WO-2', q: 2 }]).reason ?? '', /必须是时间/);
    assert.equal(run(t, [{ m: '2026-03-08 白班', q: 1 }, { m: '2026-03-08 夜班', q: 2 }]).ok, true);
  });
  describe('价值流图', () => {
    const v = chart({ kind: 'vsm', label: 'wc', process: 'p', wait: 'w', wip: 'n', count: 'c', order: 's', takt: 'data.takt', unit: '分钟' });
    const steps = [{ wc: 'QA', p: 0, w: 20, n: 1, c: 8, s: 3 }, { wc: 'MILL', p: 60, w: 5, n: null, c: 9, s: 1 }, { wc: 'ASM', p: 15, w: 0, n: 4, c: 9, s: 2 }];

    it('按流经顺序排，合计由宿主算；没有的写未提供，记录为 0 的照实显示并说明', () => {
      const r = run(v, steps, { takt: null });
      assert.equal(r.ok, true, r.reason);
      assert.deepEqual(r.chart!.steps.map((x: any) => [x.label, x.process, x.wait, x.wip, x.longest]),
        [['MILL', '60 分钟', '5 分钟', '未提供', false], ['ASM', '15 分钟', '0 分钟', '4', false], ['QA', '0 分钟', '20 分钟', '1', true]]);
      assert.deepEqual(r.chart!.summary, ['合计 100 分钟', '加工 75 分钟（75.0%）', '等待 25 分钟', '等待最长 QA']);
      assert.equal(r.chart!.takt, '节拍 未提供');
      assert.match(r.chart!.notes.join(), /QA 的加工时间为 0.*不等于实际周期.*不含工序换型和搬运/);
      assert.equal(run(v, steps, { takt: 2.25 }).chart!.takt, '节拍 2.25 分钟');
      // 数值变化不影响签名，声明变化要能看出来
      assert.equal(r.signature, run(v, steps.slice(0, 2), { takt: 1 }).signature);
      assert.notEqual(r.signature, run({ ...v, chart: { ...v.chart!, takt: undefined } }, steps).signature);
    });
    it('来源给了搬运就计入合计并单列；全为空写明不含，只缺一道则不算占比', () => {
      const m = { ...v, chart: { ...v.chart!, move: 'm' } };
      const moved = (values: Array<number | null>) => run(m, steps.map((s, i) => ({ ...s, m: values[i] })), { takt: null });
      const r = moved([4, 0, 12]);
      assert.deepEqual(r.chart!.steps.map((x: any) => x.move), ['0 分钟', '12 分钟', '4 分钟']);
      assert.deepEqual(r.chart!.summary, ['合计 116 分钟', '加工 75 分钟（64.7%）', '等待 25 分钟', '搬运 16 分钟', '等待最长 QA']);
      assert.match(r.chart!.notes.join(), /图中不含工序换型时间$/);
      const none = moved([null, null, null]);
      assert.equal(none.chart!.summary[0], '合计 100 分钟');
      assert.match(none.chart!.notes.join(), /不含工序换型和搬运时间/);
      const part = moved([null, 0, 12]);
      assert.equal(part.chart!.summary[1], '加工 75 分钟');
      assert.match(part.chart!.notes[0], /1 道工序缺少加工、等待或搬运时间/);
      assert.equal(run(m, steps, { takt: null }).ok, false, '声明了却没有这个字段');
      assert.match(moved([-1, 0, 0]).reason ?? '', /不能为负/);
    });
    it('缺时间时不算占比；没有等待就不说谁最长', () => {
      const r = run(v, [{ ...steps[0], p: null }, steps[1]], { takt: 1 });
      assert.deepEqual(r.chart!.summary.slice(0, 2), ['合计 85 分钟', '加工 60 分钟']);
      assert.equal(r.chart!.steps[1].process, '未提供');
      assert.match(r.chart!.notes[0], /1 道工序缺少.*不计算占比/);
      assert.equal(run(v, [{ ...steps[1], w: 0 }], { takt: 1 }).chart!.summary.length, 3);
    });
    it('流向或数据不可靠时拒绝，不画出误导的图', () => {
      const why = (items: unknown[], more: object = { takt: 1 }) => { const r = run(v, items, more); assert.equal(r.ok, false); return r.reason ?? ''; };
      assert.match(why(steps, { takt: 1, next_cursor: 'k' }), /未读取的工序/);
      assert.match(why([steps[0], { ...steps[1], s: 3 }]), /顺序相同/);
      assert.match(why([{ ...steps[0], s: null }, steps[1]]), /顺序不是数值/);
      assert.match(why([{ ...steps[0], wc: null }, steps[1]]), /没有工序名称/);
      assert.match(why([{ ...steps[0], w: -1 }]), /不能为负/);
      assert.match(why([{ ...steps[0], p: null, w: null }]), /都为空/);
      assert.match(why(steps, {}), /节拍路径/);
      assert.match(why(steps, { takt: 'x' }), /不是数值/);
    });
    it('声明规整：字段齐全才收，节拍必须是回包路径；确认说明列出全部字段', () => {
      const { blocks, problems } = normalizeBlocks([v, { ...v, id: 'b', chart: { ...v.chart, takt: 'takt_minutes' } }, { ...v, id: 'c', chart: { kind: 'vsm', label: 'wc' } }]);
      assert.deepEqual(blocks.map((b) => b.chart), [v.chart]);
      assert.match(problems.join(), /takt 要写回包路径.*process、wait/);
      assert.equal(describeBlockChart(v.chart!), '价值流图（wc、s、p、w、n、c、data.takt）');
    });
  });
  it('字段不存在、声明不完整都指出具体字段；来源还有下一页时如实说明', () => {
    assert.match(run(chart({ kind: 'pareto', label: 'ghost' }), [{ c: 1 }]).reason ?? '', /ghost/);
    const bad = normalizeBlocks([{ ...tl, chart: { kind: 'timeline', label: 'eq' } }, { ...tl, id: 'p', chart: { kind: 'pie', label: 'eq' } }]);
    assert.equal(bad.blocks.length, 0);
    assert.match(bad.problems.join(), /state、start、end.*图表类型必须是/);
    assert.match(run(chart({ kind: 'pareto', label: 'c' }), [{ c: 'x' }], { next_cursor: 'k' }).chart!.notes.join(), /未读取的记录.*1 行/);
  });
  it('规格规整保留图表声明；生成提示与确认说明写明字段和异常状态', () => {
    const { blocks } = normalizeBlocks([{ ...tl, chart: { ...tl.chart, unit: '分钟', extra: 'x' } }]);
    assert.deepEqual(blocks[0].chart, { kind: 'timeline', label: 'eq', state: 'st', start: 's', end: 'e', alert: ['down'], unit: '分钟' });
    assert.equal(describeBlockChart(blocks[0].chart!), '状态时间轴（eq、st、s、e）；异常状态 down');
    const prompt = formatPlanForPrompt({ understanding: '', layout: [], metrics: [], bindings: [], assumptions: [] } as never, blocks);
    assert.match(prompt, /宿主绘制状态时间轴.*异常状态 down/);
  });
  it('图与明细并存：任何一部分不合格都不通过；签名不含数值', () => {
    const both = { ...tl, columns: [{ key: 'eq' }] };
    const a = run(both, [{ eq: 'A', st: 'x', s: 0, e: 1 }]);
    assert.ok(a.chart && a.shown);
    assert.equal(a.signature, run(both, [{ eq: 'Z', st: 'y', s: 5, e: 9 }]).signature);
    assert.equal(run({ ...tl, columns: [{ key: 'ghost' }] }, [{ eq: 'A', st: 'x', s: 0, e: 1 }]).ok, false);
  });
});

describe('宿主核验判定：页面自报不被采信', () => {
  const host = desktopBlockEngine.evaluateBlock(list('data.items', ['a']), root({ items: [{ a: 'X' }] }));
  it('宿主算出可显示、页面报告已渲染、签名与可见文本一致才通过', () => {
    assert.equal(judgeBlockCheck(host, { rendered: true, signature: host.signature, visible: ['X'] }).ok, true);
  });
  it('未读取、读错、未渲染、被隐藏、内容不一致都不通过', () => {
    assert.equal(judgeBlockCheck(undefined, undefined).state, 'unread');
    const bad = desktopBlockEngine.evaluateBlock(list('data.rows', ['a']), root({ items: [{ a: 1 }] }));
    assert.equal(judgeBlockCheck(bad, { rendered: true, signature: host.signature, visible: ['X'] }).ok, false, '页面自称渲染成功也不行');
    assert.equal(judgeBlockCheck(host, undefined).state, 'not_rendered');
    assert.match(judgeBlockCheck(host, { rendered: false, reason: 'not_visible' }).reason ?? '', /隐藏或清除/);
    assert.match(judgeBlockCheck(host, { rendered: false, reason: 'missing_placeholder' }).reason ?? '', /占位/);
    assert.equal(judgeBlockCheck(host, { rendered: true, signature: host.signature, visible: ['静态替代值'] }).state, 'mismatch');
  });
});

// ───────────────────────── 服务端：范围核对、证据与路由 ─────────────────────────

const OP = 'mes.planning.read_orders';
let current: Record<string, unknown> = {};
function registry(extraOperations: object[] = [], parameters: object[] = []) {
  const reg = new WorldRegistry();
  reg.register({ worldId: 'mes', label: 'MES', backend: {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: [], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1', domain: { id: 'mes', label: '制造' },
          source: { system: 'test', label: 'MES', instance: 'line-01', version: '1', mappingVersion: '1' },
          identifiers: [], operations: [{ id: OP, label: '工单', capability: 'planning', kind: 'query', status: 'enabled', parameters }, ...extraOperations],
        } as never,
      };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) { return { operation: req.operation, truncated: false, data: current }; },
    async close() {},
  } });
  return reg;
}
const orders = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ order_no: 'WO-' + i, qty: i })) });
const block = (path: string, extra: Record<string, unknown> = {}) => ({
  id: 'wip', label: '在制工单', worldId: 'mes', operationId: OP, type: 'list', path, columns: [{ key: 'order_no', label: '工单号' }], ...extra,
});
const rawSpec = (blocks: unknown[]) => ({
  goal: '看在制工单', sections: ['工单'], metrics: ['工单数'], bindings: [{ worldId: 'mes', operationId: OP, arguments: {} }], blocks,
});
const PAGE = '<html><body><div data-ap-block="wip"></div></body></html>';
const MANIFEST = { worldIds: ['mes'], operations: [{ id: 'orders', worldId: 'mes', operationId: OP, label: '工单', mode: 'query', access: 'read' }], intents: [], acceptsParams: [] };

describe('必需区块：范围核对、证据与固化路由', () => {
  let server: import('node:http').Server;
  let baseUrl = '';
  let store: DesktopStore;
  let reg: WorldRegistry;
  before(async () => {
    reg = registry();
    store = new DesktopStore(null);
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/desktops', desktopRouter({ store, registry: reg }));
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => { await new Promise<void>((r) => server.close(() => r())); });
  beforeEach(() => { current = orders(3); for (const d of store.list()) store.deleteDesktop(d.id); });

  const post = async (url: string, body: unknown) => {
    const r = await fetch(baseUrl + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  it('命名查询的路径漏写 data. 时由服务端补全；字段本身不存在仍被拦下', async () => {
    const worlds = await listDesktopWorldOptions(reg);
    const spec = (path: string) => normalizeSpec(rawSpec([{ id: 'wip', label: '工单', worldId: 'mes', operationId: OP, type: 'list', path, columns: ['order_no'] }]), worlds);
    assert.equal(spec('items').blocks[0].path, 'data.items');
    assert.equal(spec('data.items').blocks[0].path, 'data.items');
    assert.equal((await reviewDesktopScope(spec('ghost'), worlds, reg)).state, 'blocked');
  });

  /** 用户“确认范围”：服务端试读后给出范围凭证；读错路径时没有凭证（返回 blockers） */
  async function confirm(blocks: unknown[]) {
    const worlds = await listDesktopWorldOptions(reg);
    const spec = normalizeSpec(rawSpec(blocks), worlds);
    const readiness = await reviewDesktopScope(spec, worlds, reg);
    return { spec: { ...spec, reviewId: readiness.scope ?? 'none' }, readiness };
  }
  const checksOf = (readiness: { blocks?: Array<{ id: string; ok: boolean; signature: string }> }) =>
    Object.fromEntries((readiness.blocks ?? []).map((b) => [b.id, { ok: b.ok, signature: b.signature }]));
  async function verified(blocks = [block('data.items')], html = PAGE) {
    const { spec, readiness } = await confirm(blocks);
    const manifest = { ...MANIFEST, blocks: spec.blocks };
    const v = await post('/api/desktops/verify-preview', { spec, html, manifest, blockChecks: checksOf(readiness) });
    return { spec, manifest, html, v };
  }
  const solidify = (extra: Record<string, unknown>) => post('/api/desktops/solidify-round', { name: '工单看板', prompt: 'p', ...extra });

  it('范围核对：读错字段（rows）逐块指出区块与路径，没有范围凭证', async () => {
    const { readiness } = await confirm([block('data.rows')]);
    assert.equal(readiness.state, 'blocked');
    assert.equal(readiness.scope, undefined);
    assert.ok(readiness.blockers.some((b) => b.includes('在制工单') && b.includes('data.rows')), readiness.blockers.join('|'));
    assert.equal(readiness.blocks?.[0].ok, false);
  });

  it('读了却没有区块的接口点名交用户确认；真正带入必填参数的上游查询除外（#271 第 3 项）', async () => {
    const extra = (id: string) => ({ id, label: id, capability: 'planning', kind: 'query', status: 'enabled', parameters: [], fields: [{ name: 'items.order_no', type: 'string', meaning: '编号' }] });
    let notes: string[] = [];
    const review = async (r: WorldRegistry, other: string, args: object = {}) => {
      const worlds = await listDesktopWorldOptions(r);
      const raw = rawSpec([block('data.items')]) as { bindings: object[] };
      const spec = normalizeSpec({ ...raw, bindings: [{ worldId: 'mes', operationId: other, reason: 'r' }, ...raw.bindings.map((b) => ({ ...b, arguments: args }))] }, worlds);
      const result = await reviewDesktopScope(spec, worlds, r);
      notes = spec.scopeNotes ?? [];
      return result;
    };
    const lone = await review(registry([extra('mes.planning.read_yield')]), 'mes.planning.read_yield');
    assert.equal(lone.state, 'ready', '只供页面筛选的读取是支持的用法，不能一律拦下');
    assert.match(notes[0], /^有 1 项读取没有可核验的区块.*read_yield/);
    const from = { operation: 'mes.planning.list_lines', field: 'items.order_no' };
    current = orders(1);
    const chained = registry([extra('mes.planning.list_lines')], [{ name: 'line', type: 'string', required: true, from }]);
    const fed = await review(chained, 'mes.planning.list_lines');
    assert.equal(fed.state, 'ready', fed.blockers.join('|'));
    assert.deepEqual(notes, []);
    await review(chained, 'mes.planning.list_lines', { line: 'L1' });
    assert.match(notes[0] ?? '', /list_lines/, '参数已由用户填好，上游结果没被用上，不能豁免');
  });

  it('规划没有给出可用结果时，规格和修订号都不变', async () => {
    const reg = registry([{ id: 'mes.planning.read_yield', label: '良率', capability: 'planning', kind: 'query', status: 'enabled', parameters: [] }]);
    const worlds = await listDesktopWorldOptions(reg);
    const raw = rawSpec([block('data.items')]) as { bindings: object[] };
    const prev = normalizeSpec({ ...raw, bindings: [...raw.bindings, { worldId: 'mes', operationId: 'mes.planning.read_yield', reason: 'r' }] }, worlds);
    const turn = await runDesignTurn({
      reg, spec: prev, specRevision: 3, endpoint: { provider: 'local', modelId: 'qwen3.8-9b', thinking: 'off' },
      messages: [{ role: 'user', text: '换个颜色' }], invokeModel: async () => ({ text: '不是 JSON', toolCalls: [] }),
    });
    assert.equal(turn.specRevision, 3);
    assert.equal(turn.spec.scopeNotes, undefined);
  });

  it('错写的 operation 路径报“没有路径”并给出最近一层的字段', () => {
    const r = desktopBlockEngine.evaluateBlock(list('data.layer.operation', ['key']), root({ layers: { operation: [{ key: 'A' }] } }));
    assert.equal(r.state, 'missing_path');
    assert.match(r.reason ?? '', /「data」下有：layers/);
  });

  it('范围提示随接口更新：旧提示不残留，截断处有空格也不影响确认', async () => {
    const label = 'Yield Summary '.repeat(20);
    const reg = registry([{ id: 'mes.planning.read_yield', label, capability: 'planning', kind: 'query', status: 'enabled', parameters: [] }]);
    const worlds = await listDesktopWorldOptions(reg);
    const raw = rawSpec([block('data.items')]) as { bindings: object[] };
    const old = '有 2 项读取没有可核验的区块，页面不保证显示，要显示请补上区块：A、B';
    const own = Array.from({ length: 8 }, (_, i) => '说明' + i);
    const clean = normalizeSpec({ ...raw, scopeNotes: [old] }, worlds);
    await reviewDesktopScope(clean, worlds, reg);
    assert.equal(clean.scopeNotes, undefined);
    const spec = normalizeSpec({ ...raw, scopeNotes: [old, ...own], bindings: [...raw.bindings, { worldId: 'mes', operationId: 'mes.planning.read_yield', reason: 'r' }] }, worlds);
    const first = await reviewDesktopScope(spec, worlds, reg);
    assert.equal(spec.scopeNotes?.length, 9, '生成的提示不挤掉已有的 8 条说明');
    // 下一轮模型照抄全部 9 条，也不能因此被拦
    const next = await runDesignTurn({
      reg, spec, specRevision: 1, endpoint: { provider: 'local', modelId: 'qwen3.8-9b', thinking: 'off' }, messages: [{ role: 'user', text: '标题改短' }],
      invokeModel: async (req) => {
        if (req.systemInstruction?.startsWith('你只做一件事')) return { text: '{"answers":[],"intents":[]}', toolCalls: [] };
        let targets: string[] | undefined;
        try { targets = JSON.parse(req.messages[0].text!).targets; } catch { /* 规划调用的输入不是 JSON */ }
        return { text: JSON.stringify(targets ? { verdicts: targets.map(() => 'ok'), notes: [] } : { spec: { ...spec, dataGaps: spec.scopeNotes } }), toolCalls: [] };
      },
    });
    assert.equal(next.readiness.state, 'ready', next.readiness.blockers.join('|'));
    await assertSpecReady({ ...spec, reviewId: first.scope, acceptedScopeNotes: true }, reg);
  });

  it('漏写区块时，规划结果带一条要用户确认的范围提示；没确认不能生成', async () => {
    const reg = registry([{ id: 'mes.planning.read_yield', label: '良率', capability: 'planning', kind: 'query', status: 'enabled', parameters: [] }]);
    const raw = rawSpec([block('data.items')]) as { bindings: object[] };
    const plan = { ...raw, bindings: [...raw.bindings, { worldId: 'mes', operationId: 'mes.planning.read_yield', reason: 'r' }] };
    const turn = await runDesignTurn({
      reg, endpoint: { provider: 'local' as const, modelId: 'qwen3.8-9b', thinking: 'off' as const }, messages: [{ role: 'user', text: '看工单和良率' }],
      invokeModel: async (req) => {
        // 依次是：判断去掉 / 恢复意图、规划、字段复核；只有复核的输入是带 targets 的 JSON
        if (req.systemInstruction?.startsWith('你只做一件事')) return { text: '{"answers":[],"intents":[]}', toolCalls: [] };
        let targets: string[] | undefined;
        try { targets = JSON.parse(req.messages[0].text!).targets; } catch { /* 规划调用的输入不是 JSON */ }
        if (!targets) return { text: JSON.stringify({ spec: plan }), toolCalls: [] };
        return { text: JSON.stringify({ verdicts: targets.map(() => 'ok'), notes: [] }), toolCalls: [] };
      },
    });
    assert.equal(turn.readiness.state, 'ready', turn.readiness.blockers.join('|'));
    assert.match(turn.spec.scopeNotes?.[0] ?? '', /没有可核验的区块/);
    const reviewed = { ...turn.spec, reviewId: turn.readiness.scope };
    await assert.rejects(assertSpecReady(reviewed, reg), /请知晓/);
    await assert.rejects(assertSpecReady({ ...reviewed, scopeNotes: [] }, reg), /请知晓/, '删掉提示，服务端会补回并继续要求确认');
    await assertSpecReady({ ...reviewed, acceptedScopeNotes: true }, reg);
  });

  it('读错字段的候选：verify-preview 与直接提交固化都返回 409，桌面数不变（#255 复现）', async () => {
    const { spec } = await confirm([block('data.rows')]);
    const manifest = { ...MANIFEST, blocks: spec.blocks };
    const v = await post('/api/desktops/verify-preview', { spec, html: PAGE, manifest, blockChecks: {} });
    assert.equal(v.status, 409);
    assert.match(JSON.stringify(v.body), /data\.rows/);
    const before = store.list().length;
    const s = await solidify({ spec, html: PAGE, manifest });
    assert.equal(s.status, 409);
    assert.equal(store.list().length, before);
  });

  it('正确映射：没有证据不能固化；有证据后仅新增一次', async () => {
    const { spec, manifest, html, v } = await verified();
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const noEvidence = await solidify({ spec, html, manifest });
    assert.equal(noEvidence.status, 409);
    assert.equal(noEvidence.body.code, 'PREVIEW_EVIDENCE_REQUIRED');
    assert.equal(store.list().length, 0);
    const ok = await solidify({ spec, html, manifest, previewEvidence: v.body.previewEvidence });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(store.list().length, 1);
    assert.deepEqual(ok.body.version.manifest.blocks.map((b: { id: string }) => b.id), ['wip']);
  });

  it('覆盖已有桌面同样要证据；被拒绝时旧版本和桌面数不变', async () => {
    const first = await verified();
    const created = await solidify({ spec: first.spec, html: first.html, manifest: first.manifest, previewEvidence: first.v.body.previewEvidence });
    const id = created.body.desktop.id as string;
    const activeBefore = created.body.desktop.activeVersionId as string;
    const replace = await solidify({ spec: first.spec, html: first.html + '<!-- v2 -->', manifest: first.manifest, targetDesktopId: id, previewEvidence: first.v.body.previewEvidence });
    assert.equal(replace.status, 409, '证据绑定的是上一版页面内容');
    assert.equal(store.get(id)?.activeVersionId, activeBefore);
    assert.equal(store.list().length, 1);
  });

  it('证据不能伪造、跨候选复用或在映射变化后复用', async () => {
    const a = await verified();
    const token = a.v.body.previewEvidence as string;
    const forged = await solidify({ spec: a.spec, html: a.html, manifest: a.manifest, previewEvidence: token.slice(0, -2) + 'xx' });
    assert.equal(forged.status, 409);
    // 换了映射（多一列）：规格重新确认后证据对不上
    const b = await confirm([block('data.items', { columns: [{ key: 'order_no' }, { key: 'qty' }] })]);
    const moved = await solidify({ spec: b.spec, html: a.html, manifest: { ...MANIFEST, blocks: b.spec.blocks }, previewEvidence: token });
    assert.equal(moved.status, 409);
    assert.equal(store.list().length, 0);
  });

  it('页面缺少区块占位：明确指出区块，不签发也不固化', async () => {
    const { spec, readiness } = await confirm([block('data.items')]);
    const manifest = { ...MANIFEST, blocks: spec.blocks };
    const v = await post('/api/desktops/verify-preview', { spec, html: '<html><body>暂无数据</body></html>', manifest, blockChecks: checksOf(readiness) });
    assert.equal(v.status, 409);
    assert.equal(v.body.code, 'BLOCK_PLACEHOLDER_MISSING');
    assert.deepEqual(v.body.blockIds, ['wip']);
  });

  it('Manifest 里的区块映射被改动：拒绝', async () => {
    const { spec, readiness } = await confirm([block('data.items')]);
    const tampered = { ...MANIFEST, blocks: [{ ...spec.blocks[0], path: 'data.rows' }] };
    const v = await post('/api/desktops/verify-preview', { spec, html: PAGE, manifest: tampered, blockChecks: checksOf(readiness) });
    assert.equal(v.status, 409);
    assert.equal(v.body.code, 'BLOCKS_CHANGED');
  });

  it('前端核验未通过或与服务端结构不符：不签发', async () => {
    const { spec, readiness } = await confirm([block('data.items')]);
    const manifest = { ...MANIFEST, blocks: spec.blocks };
    const notOk = await post('/api/desktops/verify-preview', { spec, html: PAGE, manifest, blockChecks: { wip: { ok: false, signature: 'x' } } });
    assert.equal(notOk.body.code, 'PREVIEW_BLOCK_UNVERIFIED');
    const wrong = await post('/api/desktops/verify-preview', { spec, html: PAGE, manifest, blockChecks: { wip: { ok: true, signature: 'ok|list|other' } } });
    assert.equal(wrong.body.code, 'PREVIEW_BLOCK_UNVERIFIED');
    assert.equal((await post('/api/desktops/verify-preview', { spec, html: PAGE, manifest, blockChecks: checksOf(readiness) })).status, 200);
  });

  it('核验后数据变为空：固化被拒，数据恢复并重新核验后才新增，且只新增一次', async () => {
    const { spec, manifest, html, v } = await verified();
    current = orders(0);
    const emptied = await solidify({ spec, html, manifest, previewEvidence: v.body.previewEvidence });
    assert.equal(emptied.status, 409);
    assert.match(JSON.stringify(emptied.body), /为空/);
    assert.equal(store.list().length, 0);
    current = orders(2);
    const again = await verified();
    assert.equal((await solidify({ spec: again.spec, html, manifest: again.manifest, previewEvidence: again.v.body.previewEvidence })).status, 200);
    assert.equal(store.list().length, 1);
  });

  it('正常水位推进（数值变化、结构不变）不使证据失效，也不必重复确认', async () => {
    const { spec, manifest, html, v } = await verified();
    current = orders(9);
    const ok = await solidify({ spec, html, manifest, previewEvidence: v.body.previewEvidence });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it('用户确认可为空的区块：空明细可核验固化', async () => {
    current = { ...orders(0), total: 0 }; // 同一回包里还有别的业务值（合计 0），接口本身读得到业务数据
    const { spec, manifest, html, v } = await verified([block('data.items', { allowEmpty: { confirmed: true, reason: '夜班无在制工单' } })]);
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal((await solidify({ spec, html, manifest, previewEvidence: v.body.previewEvidence })).status, 200);
  });

  it('证据有效期：过期后拒绝', async () => {
    const { spec, readiness } = await confirm([block('data.items')]);
    const manifest = { ...MANIFEST, blocks: spec.blocks } as any;
    const { token } = issuePreviewEvidence({ html: PAGE, spec, manifest, readiness, clientChecks: checksOf(readiness), now: 1_000 });
    assert.doesNotThrow(() => checkPreviewEvidence(token, { html: PAGE, spec, manifest, readiness, now: 1_000 + PREVIEW_EVIDENCE_TTL_MS - 1 }));
    assert.throws(() => checkPreviewEvidence(token, { html: PAGE, spec, manifest, readiness, now: 1_000 + PREVIEW_EVIDENCE_TTL_MS + 1 }), PreviewEvidenceError);
  });
});

describe('页面生成提示：读取归属不自相矛盾', () => {
  const bind = (operationId: string, args: Record<string, unknown> = {}) => ({ worldId: 'mes', operationId, label: operationId, reason: '', arguments: args });
  const prompt = (bindings: unknown[], blocks: unknown[]) =>
    formatPlanForPrompt({ understanding: '', layout: [], metrics: [], bindings, gaps: [], assumptions: [] } as never, blocks as never);
  const covered = { id: 'a', label: 'A', worldId: 'mes', operationId: 'read_a', type: 'list', path: 'data.items', arguments: { from: 0, to: 9 } };

  it('读取全部由区块覆盖：不再要求页面调用，并限定页面只写布局', () => {
    const text = prompt([bind('read_a', { to: 9, from: 0 })], [covered]);
    assert.doesNotMatch(text, /页面实际调用/);
    assert.match(text, /读取全部由必需区块完成/);
    assert.match(text, /本页的工作范围/);
  });
  it('部分覆盖或参数不同：只点名仍需页面调用的操作', () => {
    const text = prompt([bind('read_a', { from: 0, to: 9 }), bind('read_b')], [covered]);
    assert.match(text, /页面只调用这些读取：mes\.read_b，/);
    assert.doesNotMatch(text, /本页的工作范围/);
    assert.match(prompt([bind('read_a', { from: 5 })], [covered]), /页面只调用这些读取：mes\.read_a，/);
  });
  it('没有必需区块：仍要求页面调用读取', () => {
    assert.match(prompt([bind('read_a')], []), /页面实际调用对应读取/);
  });
});

describe('区块排布：分行与宽度由服务端算好', () => {
  const stat = (id: string) => ({ id, label: id, worldId: 'm', operationId: 'o', type: 'list', path: 'data.items', derived: { agg: 'count' } });
  const fig = (id: string, kind: string, extra = {}) => ({ id, label: id, worldId: 'm', operationId: 'o', type: 'list', path: 'data.items', chart: { kind, label: 'x' }, ...extra });
  const table = (id: string) => ({ id, label: id, worldId: 'm', operationId: 'o', type: 'list', path: 'data.items', columns: [{ key: 'a' }] });
  const shape = (blocks: unknown[]) => layoutBlocks(blocks as never).map((row) => row.map((b) => b.id + ':' + b.width.slice(3)).join(' '));

  it('指标成行、主图与分类图并排、安灯和明细占整行，顺序不变', () => {
    assert.deepEqual(shape([stat('a'), stat('b'), fig('t', 'trend'), fig('p', 'pareto'), fig('n', 'andon'), fig('v', 'vsm'), table('d')]),
      ['a:stat b:stat', 't:w8 p:w4', 'n:w12', 'v:w12', 'd:w12']);
  });
  it('每行都填满：指标均分，落单或成对的图平分', () => {
    assert.deepEqual(shape(['a', 'b', 'c', 'd', 'e'].map(stat)), ['a:stat b:stat c:stat', 'd:stat e:stat']);
    assert.deepEqual(shape([fig('t', 'trend'), fig('u', 'timeline')]), ['t:w6 u:w6']);
    assert.deepEqual(shape([fig('p', 'pareto'), fig('q', 'pareto'), fig('t', 'trend')]), ['p:w6 q:w6', 't:w12']);
    assert.deepEqual(shape([fig('p', 'pareto'), stat('a'), fig('q', 'pareto', { columns: [{ key: 'a' }] })]), ['p:w12', 'a:stat', 'q:w12']);
    assert.deepEqual(shape([]), []);
  });
  it('生成提示带可照抄的骨架，每个区块恰好一个占位', () => {
    const blocks = [stat('a'), fig('t', 'trend'), fig('p', 'pareto')];
    const text = formatPlanForPrompt({ understanding: '', layout: [], metrics: [], bindings: [], assumptions: [] } as never, blocks as never);
    assert.match(text, /<div class="ap-row"><div class="ap-w8" data-ap-block="t"><\/div><div class="ap-w4" data-ap-block="p"><\/div><\/div>/);
    assert.match(text, /<div class="ap-page">\n<div class="ap-head">[\s\S]*data-ap-block="p"><\/div><\/div>\n<\/div>/, '全部区块都在带留白的容器里');
    for (const b of blocks) assert.equal(text.split(`data-ap-block="${b.id}"`).length, 2);
  });
});

it('图表字段写成列标题时，只在能唯一对上时换回字段名', () => {
  const make = (columns: Array<{ key: string; label: string }>, chart: object) => normalizeBlocks([
    { id: 'b1', label: '工序', worldId: 'mes', operationId: 'op', type: 'list', path: 'data.steps', columns, chart },
  ]).blocks[0]?.chart;
  const cols = [{ key: 'work_center', label: '工作中心' }, { key: 'waiting_minutes', label: '等待分钟' }];
  assert.deepEqual(make(cols, { kind: 'pareto', label: '工作中心', value: '等待分钟' }), { kind: 'pareto', label: 'work_center', value: 'waiting_minutes' });
  // 两列同名时不猜
  assert.equal(make([...cols, { key: 'center2', label: '工作中心' }], { kind: 'pareto', label: '工作中心', value: 'waiting_minutes' })?.label, '工作中心');
  // 标题恰好等于另一列的字段名时，以字段名为准
  assert.equal(make([{ key: 'name', label: 'code' }, { key: 'code', label: '编码' }], { kind: 'pareto', label: 'code', value: 'code' })?.label, 'code');
});

it('帕累托图注用列标题，不露出来源字段名', () => {
  const r = desktopBlockEngine.evaluateBlock({ id: 'p', label: '缺陷', worldId: 'w', operationId: 'q', type: 'list', path: 'data.items',
    columns: [{ key: 'code', label: '缺陷' }, { key: 'n', label: '次数' }], chart: { kind: 'pareto', label: 'code', value: 'n' } } as never,
  desktopBlockEngine.buildRoot({ ok: true, data: { items: [{ code: 'a', n: 2 }] } }));
  assert.match(JSON.stringify(r), /按「次数」合计/);
});
