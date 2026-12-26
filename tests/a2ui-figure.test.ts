/** 组合看板里的图示组件：归一化、只有图示时退回、画不出来时的提示、渲染，以及不进入工作桌面 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { A2UIComponent } from '../src/shared/types.ts';

const cwd = process.cwd();
process.chdir(mkdtempSync(path.join(tmpdir(), 'a2ui-figure-')));
const { hasInlineVisual, normalizeA2UIComponents } = await import('../server/harness/a2ui.ts');
const { DraftStore } = await import('../server/componentDraft.ts');
const { A2UISurfaceRenderer, InlineVisualCodeBlock } = await import('../src/components/A2UISurfaceRenderer.tsx');
process.chdir(cwd);

const cycle = { type: 'cycle', title: 'PDCA', steps: [{ title: '计划' }, { title: '执行' }, { title: '检查' }] };
const kpi = { id: 'k', kind: 'metric_grid', items: [{ label: '良率', value: '98%' }] };
const figure = { id: 'f', kind: 'figure', figure: cycle };
const board = (children: unknown[]) => ({ id: 'b', kind: 'composite', title: '停机分析', childrenJson: JSON.stringify(children) });
function normalize(components: unknown[]) {
  const rejections: string[] = [];
  return { out: normalizeA2UIComponents(components, [], [], undefined, { rejections }), rejections };
}
const render = (components: A2UIComponent[]) => renderToStaticMarkup(React.createElement(A2UISurfaceRenderer, { surface: { surfaceId: 's', components } }));

it('与数据搭配的图示能进看板并画出来，固定标注为示意', () => {
  const { out, rejections } = normalize([board([kpi, figure])]);
  assert.deepEqual(rejections, []);
  assert.deepEqual((out[0] as any).children.map((c: A2UIComponent) => c.kind), ['metric_grid', 'figure']);
  const html = render(out);
  assert.match(html, /data-testid="svg-block"/);
  assert.match(html, /示意图：由模型归纳/);
});

it('只有图示的看板退回，并告诉模型改写 diagram；面板里只有图示但旁边有数据时保留', () => {
  for (const components of [[figure], [board([figure])]]) {
    const { out, rejections } = normalize(components);
    assert.deepEqual(out, []);
    assert.match(rejections[0], /```diagram/);
  }
  const { out, rejections } = normalize([kpi, board([figure])]);
  assert.deepEqual(out.map((c) => c.kind), ['metric_grid', 'figure']);
  assert.deepEqual(rejections, []);
});

it('写法有出入也能认；超长截断；画不出来时换成提示卡，其他组件照常', () => {
  const flat = { id: 'x', kind: 'diagram', ...cycle };
  const long = { id: 'y', kind: 'figure', title: '外层标题', figure: { ...cycle, title: '', steps: cycle.steps.map((s) => ({ ...s, detail: '说明'.repeat(60) })) } };
  const { out } = normalize([kpi, flat, long, { id: 'z', kind: 'figure', figure: { type: 'mindmap', title: '坏图' } }]);
  assert.deepEqual(out.map((c) => c.kind), ['metric_grid', 'figure', 'figure', 'insight']);
  assert.equal((out[2] as any).title, '外层标题');
  assert.match((out[3] as any).summary, /没有画出来：.*mindmap/);
});

it('正文里的 composite 代码块同样支持', () => {
  const html = renderToStaticMarkup(React.createElement(InlineVisualCodeBlock, { lang: 'composite', code: JSON.stringify({ title: '看板', children: [kpi, figure] }) }));
  assert.match(html, /data-testid="a2ui-figure"/);
});

it('收集到工作桌面时去掉图示，数据组件保留', () => {
  const store = new DraftStore(path.join(mkdtempSync(path.join(tmpdir(), 'draft-')), 'd.json'));
  const component = normalize([board([kpi, figure])]).out[0];
  const draft = store.change('d', null, 0, [{ component, sessionId: 's', messageId: 'm', object: '', window: '', grain: '' }]);
  assert.deepEqual((draft!.items[0].snapshot as any).children.map((c: A2UIComponent) => c.kind), ['metric_grid']);
});

it('正文已画了 diagram 或 svg 时，不再自动补查询结果的图表', () => {
  for (const lang of ['diagram', 'svg', 'chart']) assert.ok(hasInlineVisual('说明\n```' + lang + '\n{}\n```'), lang);
  assert.ok(!hasInlineVisual('只有文字\n```sql\nselect 1\n```'));
});

// 取自一次真实模型输出：键名带冒号和空格，同一张图写了两遍
it('键名多了冒号或空格时仍认得，重复的图只留有标题的那张', () => {
  const rows = [{ region: '华东', revenue: 210270.2 }, { region: '华南', revenue: 150128 }];
  const rounded = JSON.stringify([{ region: '华东', revenue: 210270 }, { region: '华南', revenue: 150128 }]);
  const run = (components: unknown[]) => normalizeA2UIComponents(components, rows, ['region', 'revenue']) as any[];
  const messy = { 'chartType:': 'bar', id: 'a', kind: 'chart', 'title : ': '地区销售额对比', 'xKey:': 'region' };
  const copy = { 'chartType:': 'bar', id: 'a', kind: 'chart', dataJson: rounded };
  for (const list of [[messy, copy], [copy, messy]]) {
    const out = run(list);
    assert.deepEqual(out.map((c) => c.title), ['地区销售额对比']);
    assert.equal(out[0].xKey, 'region');
  }
  // 数值不同的不是重复；各有标题的也都保留
  const other = { ...copy, dataJson: JSON.stringify([{ region: '华东', revenue: 5 }, { region: '华南', revenue: 9 }]) };
  assert.equal(run([messy, other]).length, 2);
  assert.equal(run([messy, { ...copy, title: '另一张' }]).length, 2);
});

const { A2UIRichMessageBody } = await import('../src/components/A2UISurfaceRenderer.tsx');
const main = { id: 'a', kind: 'insight', role: 'primary', title: '班次判断', summary: '完成计划' };
const detail = { id: 'b', kind: 'table', role: 'detail', title: '工单记录', columns: ['订单'], rows: [{ 订单: 'WO-1' }] };
function renderBoard(input: unknown[], inline = false, request = '分析进度') {
  const components = normalizeA2UIComponents(input, [], []);
  return renderToStaticMarkup(React.createElement(A2UIRichMessageBody, {
    request,
    content: inline ? '```a2ui\n' + JSON.stringify({ components: input }) + '\n```' : '',
    surfaces: inline ? [] : [{ surfaceId: 's', components }],
  }));
}

for (const inline of [false, true]) {
  const pathName = inline ? '正文' : '工具';
  it(pathName + '：主项在前，普通表按需查看，明确要明细或无提问上下文时常显', () => {
    const html = renderBoard([detail, main], inline);
    assert.match(renderBoard([main, detail], inline, '不需要明细，给概览'), /<details/);
    assert.match(html, /data-primary="true"/);
    assert.match(html, /text-base sm:text-lg">班次判断/);
    assert.match(html, /班次判断[\s\S]*<details[\s\S]*查看工单记录（1 行）[\s\S]*WO-1/);
    for (const request of ['', '请逐条列出', '核对每张订单', '不要图表，只看每一张订单', '同时附上明细', 'show all rows', '给出原始数据']) {
      assert.doesNotMatch(renderBoard([main, detail], inline, request), /<details/);
    }
  });

  it(pathName + '：异常、限制、未完整数据与联动表不能被 detail 隐藏', () => {
    for (const patch of [
      ...['班次未结束', '归属不明', '未归属'].map(备注 => ({ columns: ['备注'], rows: [{ 备注 }] })),
      { rows: [...detail.rows, { 订单: '停机故障' }] }, { title: '风险工单' }, { rows: [{ 订单: null }] },
      { severity: 'critical' }, { linked: true }, { totalRows: 45 }, { partialNote: '只读取首批' }, { meta: { coverage: 'partial' } },
    ]) assert.doesNotMatch(renderBoard([main, { ...detail, ...patch }], inline), /<details/, JSON.stringify(patch));
    const html = renderBoard([main, { ...detail, partialNote: '只读取首批' }, { ...main, id: 'c', role: 'detail', tone: 'warning', summary: '尚未结束' }], inline);
    assert.match(html, /只读取首批/);
    assert.match(html, /尚未结束/);
    assert.doesNotMatch(html, /<details/);
  });

  it(pathName + '：主项缺失、冲突及嵌套联动布局保持可见', () => {
    for (const group of [[detail], [detail, main, { ...main, id: 'x' }],
      [{ kind: 'composite', layout: 'master_detail', linkField: '订单', children: [main, detail] }]]) {
      const html = renderBoard(group, inline);
      assert.match(html, /WO-1/);
      assert.doesNotMatch(html, /<details/);
    }
  });
}
it('主图被去重时不折叠，主图保留时独占整行', () => {
  const chart = { kind: 'chart', xKey: 'x', chartType: 'bar', layout: 'half', data: [{ x: 'A', y: 2 }] };
  const removed = renderBoard([{ ...chart, title: '已有图' }, { ...chart, role: 'primary' }, detail]);
  assert.doesNotMatch(removed, /<details/);
  const kept = renderBoard([{ ...chart, role: 'primary' }, { ...chart, title: '另一图', data: [{ x: 'B', y: 4 }] }, detail]);
  assert.match(kept, /md:col-span-12" data-primary="true"/);
  assert.match(kept, /height:300px/);
  assert.equal(kept.match(/height:300px/g)?.length, 1);
});

it('超过展示上限的表格不折叠，标明已展示行数和真实返回行数', () => {
  const html = renderBoard([main, { ...detail, rows: Array.from({ length: 51 }, (_, 订单) => ({ 订单 })) }]);
  assert.doesNotMatch(html, /<details/);
  assert.match(html, /仅展示前 50 \/ 51 行/);
});

it('组合内部同样保留附表的关键限制，逐单核对请求保持可见', () => {
  for (const inline of [false, true]) {
    const html = renderBoard([{ kind: 'composite', children: [main, { ...detail, meta: { error: '来源受限', truncated: true } }] }], inline);
    assert.match(html, /来源受限 · 数据已截断/);
    assert.doesNotMatch(html, /<details/);
    assert.doesNotMatch(renderBoard([main, detail], inline, '展示每张工单'), /<details/);
  }
});

it('正文和看板复用同一张全貌；无效步骤、未完成 JSON 与原始 SVG 不生成步骤控件', () => {
  const figure = { zones: [{ id: 'line', title: '工序', nodes: [{ id: 'a', title: '加工' }, { id: 'b', title: '检测' }] }],
    edges: [{ from: 'a', to: 'b' }], views: [{ title: '先看加工', focusEdges: [0], note: '尚未确认原因' }] };
  const render = (code: string, lang = 'diagram', isStreaming = false) =>
    renderToStaticMarkup(React.createElement(InlineVisualCodeBlock, { lang, code, isStreaming }));
  const chat = render(JSON.stringify(figure));
  const card = renderBoard([main, { kind: 'figure', figure }]);
  assert.match(card, /先看加工/);
  assert.match(chat, /全貌/);
  assert.equal(chat.match(/src="(data:image[^"]+)/)?.[1], card.match(/src="(data:image[^"]+)/)?.[1]);
  assert.doesNotMatch(render(JSON.stringify({ ...figure, views: [{ title: 'bad', focusEdges: [42] }] })), /图示阅读步骤/);
  assert.match(render('{"zones":[', 'diagram', true), /正在绘制/);
  const bad = render('<svg viewBox="0 0 20 20"><script>alert(1)</script></svg>', 'svg');
  assert.match(bad, /svg-failed-hint/);
  assert.doesNotMatch(bad, /图示阅读步骤|<script>/);
});
