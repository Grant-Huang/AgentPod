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

const inline = (lang: string, value: unknown) => renderToStaticMarkup(React.createElement(InlineVisualCodeBlock, { lang, code: JSON.stringify(value) }));

it('洞察代码块写成 bullets 要点列表时照常画成卡片，不露出 JSON', () => {
  const html = inline('insight', { title: 'SPC 判定', bullets: ['各 53 子组，0 超限点', '后半样本 SD 略降'] });
  assert.match(html, /<li>各 53 子组，0 超限点<\/li>/);
  assert.doesNotMatch(html, /bullets|<pre/);
});

it('图表代码块画不出来时给出提示并收起源码；json 代码块仍直接显示', () => {
  const bad = { type: 'xbar_r', title: '子组均值对比', data: { width: { center: 10002.7 } } };
  const html = inline('chart', bad);
  assert.match(html, /^<details(?![^>]*open)[^>]*><summary[^>]*>「子组均值对比」没有画出来/);
  assert.match(html, /xbar_r/);
  assert.match(inline('json', bad), /^<pre/);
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
