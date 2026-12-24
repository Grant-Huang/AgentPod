/** 按列写的图表数据能转成逐行数组；转不了时给提示。写法取自真实模型输出 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InlineVisualCodeBlock } from '../src/components/A2UISurfaceRenderer.tsx';
import { columnsToRows } from '../src/shared/chartRows.ts';

const labels = ['西南', '华北'];
const rows = (chart: Record<string, unknown>) => columnsToRows(chart).data;

it('认得 labels / values 的几种写法', () => {
  const want = [{ label: '西南', 退货单数: 1 }, { label: '华北', 退货单数: 2 }];
  assert.deepEqual(rows({ yLabel: '退货单数', xKey: 'labels', data: { labels, values: [1, 2] } }), want);
  assert.deepEqual(rows({ data: { labels, series: [{ name: '退货单数', values: [1, 2] }] } }), want);
  assert.deepEqual(rows({ dataJson: JSON.stringify({ labels, datasets: [{ label: '退货单数', data: [1, 2] }] }) }), want);
  assert.deepEqual(rows({ data: { xKey: 'region', series: [{ name: '退货单数', values: [{ label: '西南', value: 1 }, { label: '华北', value: 2 }] }] } }), want);
  // 内容整个包在 chart 字段里
  const nested = columnsToRows({ kind: 'chart', chart: { title: '各地区', data: [{ x: '华北', y: 1 }] } });
  assert.deepEqual([nested.title, nested.data], ['各地区', [{ x: '华北', y: 1 }]]);
  const two = columnsToRows({ data: { labels, series: [{ name: '单数', values: [1, 1] }, { name: '金额', values: [5, 6] }] } });
  assert.equal(two.xKey, 'label');
  assert.deepEqual((two.series as { dataKey: string }[]).map((s) => s.dataKey), ['单数', '金额']);
});

it('约定写法不动，对不上的不猜', () => {
  for (const chart of [
    { data: [{ region: '华东', n: 1 }], series: [{ dataKey: 'n' }] },
    { dataJson: '[{"region":"华东","n":1}]' },
    { data: { labels, values: [1] } },
    { data: { labels, series: [{ name: 'a', values: [1, 2] }, { name: 'a', values: [3, 4] }] } },
    { data: '{坏' },
    { title: '没有数据' },
  ]) assert.equal(columnsToRows(chart), chart);
});

const render = (code: unknown) =>
  renderToStaticMarkup(React.createElement(InlineVisualCodeBlock, { lang: 'composite', code: JSON.stringify(code) }));

it('正文组合看板：按列写的图表能画出来，画不出来的给提示', () => {
  const ok = { kind: 'chart', title: '各地区退货', chartType: 'horizontal_bar', yLabel: '退货单数', data: { labels, values: [1, 2] } };
  const bad = { kind: 'chart', title: '坏图', data: { labels, values: [1] } };
  for (const key of ['components', 'children']) {
    const html = render({ title: '退货分析', [key]: [ok, bad] });
    assert.match(html, /各地区退货/);
    assert.match(html, /坏图[\s\S]*没有画出来/);
    assert.equal(html.match(/没有画出来/g)?.length, 1);
  }
});
