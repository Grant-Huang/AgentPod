import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeclarativeDesktopView } from '../src/components/DeclarativeDesktopView.tsx';
import { deriveLayoutManifestFromDesktopManifest } from '../src/shared/desktopLayoutManifest.ts';
import type { DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';

const block: DesktopRequiredBlock = {
  id:'defects', label:'缺陷分布', worldId:'mes', operationId:'quality', type:'list', path:'data.items',
  columns:[{key:'code',label:'缺陷'},{key:'n',label:'次数'}],
};

function render(spec: DesktopRequiredBlock, items: unknown[]) {
  const layout = deriveLayoutManifestFromDesktopManifest({
    worldIds:['mes'], intents:[], acceptsParams:[], blocks:[spec],
    operations:[{ id:'quality', label:'质检', worldId:'mes', operationId:'quality', mode:'query', access:'read' }],
  });
  return renderToStaticMarkup(createElement(DeclarativeDesktopView, {
    layout, sourcePayloads: { [layout.sources[0].id]: { ok:true, data:{ items } } },
  }));
}

test('声明式图表从真实字段计算帕累托图，来源标签按文本转义', () => {
  const html = render({ ...block, chart:{kind:'pareto',label:'code',value:'n'} }, [
    {code:'<img src=x onerror=alert(1)>',n:3}, {code:'划痕',n:1},
  ]);
  assert.match(html, /75(?:\.0+)?%/);
  assert.match(html, /&lt;img/);
  assert.match(html, /划痕/);
  assert.doesNotMatch(html, /<(?:img|script|iframe)\b/);
});

test('声明式明细按列键读取，保留零值，缺路径不伪造业务数字', () => {
  const html = render(block, [{code:'零缺陷',n:0}]);
  assert.match(html, /<table/);
  assert.match(html, /次数/);
  assert.match(html, /零缺陷/);
  assert.match(html, />0</);
  const missing = render({...block, path:'data.unknown'}, [{code:'不能显示',n:42}]);
  assert.match(missing, /路径缺失/);
  assert.doesNotMatch(missing, /不能显示|<table/);
});

/** 多个区块共用一次读取：按各自的声明显示 */
function renderAll(blocks: DesktopRequiredBlock[], data: Record<string, unknown>) {
  const layout = deriveLayoutManifestFromDesktopManifest({
    worldIds:['mes'], intents:[], acceptsParams:[], blocks,
    operations:[{ id:'quality', label:'质检', worldId:'mes', operationId:'quality', mode:'query', access:'read' }],
  });
  assert.equal(layout.sources.length, 1);
  return renderToStaticMarkup(createElement(DeclarativeDesktopView, { layout, sourcePayloads: { [layout.sources[0].id]: { ok:true, data } } }));
}
const base = { worldId:'mes', operationId:'quality' };

test('同一接口的多个指标各读各的路径，不会都显示成第一个的值', () => {
  const html = renderAll([
    { ...base, id:'oee', label:'OEE', type:'number', path:'data.measured.oee' },
    { ...base, id:'quality', label:'合格率', type:'number', path:'data.measured.quality' },
  ], { measured:{ oee:0.41, quality:0.93 } });
  assert.match(html, />0\.41</);
  assert.match(html, />0\.93</);
});

test('展开嵌套明细后，统计值、图和明细都显示，来源代码换成说明文字', () => {
  const cause = 'causes.items';
  const html = renderAll([{ ...base, id:'causes', label:'原因', type:'list', path:'data.items', expand:cause,
    derived:{ agg:'sum', field:cause + '.minutes', unit:'分钟' } as DesktopRequiredBlock['derived'],
    columns:[{ key:'id', label:'设备' }, { key:cause + '.state', label:'状态', values:{ idle:'待机' } }, { key:cause + '.minutes', label:'损失分钟' }],
    chart:{ kind:'pareto', label:cause + '.state', value:cause + '.minutes' } }],
  { items:[{ id:'M-1', causes:{ items:[{ state:'idle', minutes:8 }, { state:'fault', minutes:5 }] } }] });
  assert.doesNotMatch(html, /路径缺失/);
  assert.match(html, />13</);
  assert.match(html, /61\.5%/);
  assert.match(html, /<table[\s\S]*M-1[\s\S]*待机/);
});

test('分量比值按声明计算，不把对象当成数值', () => {
  const html = renderAll([{ ...base, id:'rate', label:'返工成功率', type:'number', path:'data.outcomes',
    derived:{ agg:'sum_ratio', parts:['passed'], whole:['passed','failed'], scale:100, unit:'%' } as DesktopRequiredBlock['derived'] }],
  { outcomes:{ passed:3, failed:1 } });
  assert.match(html, />75</);
});

test('明细不截掉后面的行；超过内核的显示上限时写明总行数', () => {
  const rows = (length: number) => Array.from({ length }, (_, i) => ({ code:'C' + i, n:i }));
  assert.match(render(block, rows(26)), />C25</);
  assert.match(render(block, rows(205)), /先列 200 行，共 205 行/);
});
