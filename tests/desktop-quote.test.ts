/**
 * F-DSK-15 第二步：划选文字 / 组件引用 / 筛选控件值（src/shared/desktopQuote.ts）。
 * 覆盖：800 字上限按字符截断且如实标注、控制字符与不可见字符清理、非法输入丢弃、
 * 控件条数与长度上限、组件声明的绑定操作只有在宿主读取记录里出现过才写"已确认"、
 * 页面自报内容一律标注"未验证"。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_CONTROLS,
  MAX_CONTROLS_TOTAL_CHARS,
  QUOTE_MAX_CHARS,
  clampChars,
  describeBlockResult,
  formatInteractionContext,
  sanitizeControls,
  sanitizeQuote,
} from '../src/shared/desktopQuote.ts';
import { desktopBlockEngine, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import { buildReadRecord } from '../src/shared/desktopReadLog.ts';

describe('clampChars', () => {
  it('按字符（码点）截断，不劈开代理对', () => {
    const r = clampChars('😀'.repeat(10), 4);
    assert.equal(r.text, '😀😀😀😀');
    assert.equal(r.truncated, true);
    assert.equal(r.originalLength, 10);
  });
});

describe('sanitizeQuote', () => {
  it('划选文字：标签固定，空白折叠，控制字符与方向控制符被清除', () => {
    const q = sanitizeQuote({ kind: 'selection', label: '页面乱写', text: '  首过率\u0000  (FPY)\u202e\n\n\n\n95.1%  ' });
    assert.ok(q);
    assert.equal(q.label, '划选文字');
    assert.equal(q.text, '首过率 (FPY)\n\n95.1%');
    assert.equal(q.truncated, false);
  });

  it('超过 800 字：截到 800，并带出原文长度与截断标记', () => {
    const q = sanitizeQuote({ kind: 'selection', text: '字'.repeat(1500) });
    assert.ok(q);
    assert.equal(Array.from(q.text).length, QUOTE_MAX_CHARS);
    assert.equal(q.truncated, true);
    assert.equal(q.originalLength, 1500);
  });

  it('页面只发了前 2000 字但声明总长更大：以较大者为准，界面不会少报', () => {
    const q = sanitizeQuote({ kind: 'selection', text: '字'.repeat(2000), length: 9000 });
    assert.equal(q?.originalLength, 9000);
  });

  it('刚好 800 字不算截断', () => {
    const q = sanitizeQuote({ kind: 'selection', text: '字'.repeat(800) });
    assert.equal(q?.truncated, false);
  });

  it('组件引用：标签单行化并限长；bindingId 只认安全字符', () => {
    const q = sanitizeQuote({ kind: 'component', label: '质量\n总览' + 'x'.repeat(100), text: '内容', bindingId: 'mes_quality_read_overview' });
    assert.ok(q);
    assert.ok(Array.from(q.label).length <= 60);
    assert.ok(!q.label.includes('\n'));
    assert.equal(q.bindingId, 'mes_quality_read_overview');
    assert.equal(sanitizeQuote({ kind: 'component', label: 'a', text: 'b', bindingId: 'bad id; drop' })?.bindingId, undefined);
  });

  it('组件没有标题时给占位名；划选文字不带 bindingId', () => {
    assert.equal(sanitizeQuote({ kind: 'component', text: 'x' })?.label, '未命名组件');
    assert.equal(sanitizeQuote({ kind: 'selection', text: 'x', bindingId: 'abc' })?.bindingId, undefined);
  });

  it('非法输入返回 null：非对象、未知种类、无正文、纯空白', () => {
    for (const bad of [null, undefined, 'x', [], {}, { kind: 'other', text: 'x' }, { kind: 'selection' }, { kind: 'selection', text: 5 }, { kind: 'selection', text: ' \n\t ' }]) {
      assert.equal(sanitizeQuote(bad), null);
    }
  });
});

describe('sanitizeControls', () => {
  it('整理标签与值；空值、缺字段、重复项丢弃', () => {
    const out = sanitizeControls([
      { label: ' 设备编号\n(equipment_id) ', value: ' QA-BENCH-01 ' },
      { label: '工序', value: '' },
      { label: '', value: 'x' },
      { label: 5, value: 'x' },
      null,
      { label: '设备编号 (equipment_id)', value: 'QA-BENCH-01' },
    ]);
    assert.deepEqual(out, [{ label: '设备编号 (equipment_id)', value: 'QA-BENCH-01' }]);
  });

  it('不是数组返回空数组', () => {
    assert.deepEqual(sanitizeControls('x'), []);
    assert.deepEqual(sanitizeControls({}), []);
  });

  it('条数上限与单项长度上限', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ label: `c${i}`, value: `v${i}` }));
    assert.equal(sanitizeControls(many).length, MAX_CONTROLS);
    const long = sanitizeControls([{ label: 'l'.repeat(200), value: 'v'.repeat(500) }]);
    assert.equal(Array.from(long[0].label).length, 40);
    assert.equal(Array.from(long[0].value).length, 120);
  });

  it('总长度上限：超出后不再收', () => {
    const items = Array.from({ length: MAX_CONTROLS }, (_, i) => ({ label: `L${i}`.padEnd(40, 'a'), value: 'v'.repeat(120) }));
    const out = sanitizeControls(items);
    const total = out.reduce((n, c) => n + c.label.length + c.value.length, 0);
    assert.ok(total <= MAX_CONTROLS_TOTAL_CHARS);
    assert.ok(out.length < MAX_CONTROLS);
  });
});

describe('formatInteractionContext', () => {
  const NOW = new Date('2026-12-18T00:00:00Z');
  const log = [buildReadRecord('mes_quality_read_overview', {}, { ok: true, data: [{ fpy: 0.951 }] }, NOW)];

  it('什么都没有返回空串', () => {
    assert.equal(formatInteractionContext({}), '');
    assert.equal(formatInteractionContext({ quote: null, controls: [], hostParams: {} }), '');
  });

  it('控件值标注"页面自报，未验证"，并提示以读取记录参数为准', () => {
    const t = formatInteractionContext({ controls: [{ label: '设备编号', value: 'QA-BENCH-01' }] });
    assert.match(t, /页面自报，未验证/);
    assert.match(t, /以"最近读取的数据"里记录的实际调用参数为准/);
    assert.match(t, /- 设备编号：QA-BENCH-01/);
  });

  it('联动参数标注为宿主记录，与页面自报分开', () => {
    const t = formatInteractionContext({ hostParams: { line_id: 'L1', n: 3 } });
    assert.match(t, /桌面外壳记录/);
    assert.match(t, /line_id = L1/);
    assert.ok(!/页面自报/.test(t));
  });

  it('划选文字：写明是页面显示的内容、未验证', () => {
    const q = sanitizeQuote({ kind: 'selection', text: '首过率 (FPY) 95.1%' })!;
    const t = formatInteractionContext({ quote: q });
    assert.match(t, /用户在桌面上划选的文字（页面显示的内容，未验证）/);
    assert.match(t, /首过率 \(FPY\) 95\.1%/);
  });

  it('组件声明的绑定操作：宿主读取记录里有才写"确认"，没有就说明无法核实', () => {
    const ok = sanitizeQuote({ kind: 'component', label: '首过率', text: '95.1%', bindingId: 'mes_quality_read_overview' })!;
    assert.match(formatInteractionContext({ quote: ok, readLog: log }), /外壳确认该操作有读取记录/);
    const fake = sanitizeQuote({ kind: 'component', label: '首过率', text: '95.1%', bindingId: 'made_up_op' })!;
    const t = formatInteractionContext({ quote: fake, readLog: log });
    assert.match(t, /没有这个操作的读取记录，该声明无法核实/);
    assert.ok(!/外壳确认/.test(t));
    const none = sanitizeQuote({ kind: 'component', label: '首过率', text: '95.1%' })!;
    assert.match(formatInteractionContext({ quote: none, readLog: log }), /没有声明数据来源操作/);
  });

  it('被截断的引用如实写明总字数与只带入前 800 字', () => {
    const q = sanitizeQuote({ kind: 'selection', text: '字'.repeat(1200) })!;
    const t = formatInteractionContext({ quote: q });
    assert.match(t, /共 1200 字，仅带入前 800 字/);
  });
});

describe('describeBlockResult：组件引用的正文取宿主算好的结果', () => {
  const block = (extra: Partial<DesktopRequiredBlock>): DesktopRequiredBlock =>
    ({ id: 'b', label: '区块', worldId: 'w', operationId: 'op', type: 'list', path: 'data.items', ...extra });
  const text = (b: DesktopRequiredBlock, data: unknown) =>
    describeBlockResult(desktopBlockEngine.evaluateBlock(b, desktopBlockEngine.buildRoot({ data })));

  it('单值、统计值带口径、失败和空状态如实写', () => {
    assert.equal(text(block({ type: 'number', path: 'data.qty' }), { qty: 0 }), '0');
    assert.match(text(block({ derived: { agg: 'sum', field: 'q' } }), { items: [{ q: 2 }, { q: 3 }] }), /^5，/);
    assert.match(text(block({ type: 'number', path: 'data.nope' }), { qty: 1 }), /^状态：.*data\.nope/);
  });

  it('大表给总行数、列名和首尾行，写明省略几行，整段不超过引用上限', () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ order: `WO-${i + 1}`, qty: i, line: null }));
    const t = text(block({ columns: [{ key: 'order', label: '工单' }, { key: 'qty', label: '数量' }, { key: 'line', label: '产线' }].slice(0, 2) }), { items });
    assert.match(t, /^共 80 行/);
    assert.match(t, /工单 WO-1，数量 0/);
    assert.match(t, /中间省略 \d+ 行/);
    assert.ok(t.length <= QUOTE_MAX_CHARS, String(t.length));
    assert.equal(sanitizeQuote({ kind: 'component', label: 'x', text: t })!.truncated, false);
  });

  it('九种图都能列出图上的点，不输出 undefined 或 NaN', () => {
    const items = [
      { n: 'A', s: '停机', from: '2026-01-01T08:00:00+08:00', to: '2026-01-01T09:00:00+08:00', o: 1, v: 5, w: 9 },
      { n: 'B', s: '运行', from: '2026-01-01T08:30:00+08:00', to: '2026-01-01T10:00:00+08:00', o: 2, v: 3, w: 4 },
      { n: 'C', s: '运行', from: '2026-01-01T09:00:00+08:00', to: '2026-01-01T11:00:00+08:00', o: 3, v: 8, w: 6 },
    ];
    const charts: Array<[NonNullable<DesktopRequiredBlock['chart']>, RegExp]> = [
      [{ kind: 'timeline', label: 'n', state: 's', start: 'from', end: 'to', alert: ['停机'] }, /A：停机 .+ 至 /],
      [{ kind: 'andon', label: 'n', state: 's', order: 'o', alert: ['停机'] }, /A：停机（异常）/],
      [{ kind: 'pareto', label: 'n', value: 'v' }, /C：8，累计 50\.0%/],
      [{ kind: 'trend', label: 'to', series: [{ key: 'v', label: '产量' }] }, /产量 最新 8[\s\S]*：3/],
      [{ kind: 'vsm', label: 'n', process: 'v', wait: 'w', order: 'o' }, /A：加工 5.*，等待 9/],
      [{ kind: 'spc_control', label: 'n', value: 'v', ucl: 'w' }, /B：3/],
      [{ kind: 'histogram', label: 'n', value: 'v' }, /：1 个/],
      [{ kind: 'scatter', label: 'n', x: 'v', y: 'w' }, /A · /],
      [{ kind: 'combo', label: 'n', value: 'v', line: 'w' }, /A：.* 5[\s\S]*C：6/],
    ];
    for (const [chart, expected] of charts) {
      const t = text(block({ chart }), { items });
      assert.match(t, expected, chart.kind + '\n' + t);
      assert.doesNotMatch(t, /undefined|NaN|\[object|^状态/, chart.kind + '\n' + t);
    }
  });
});
