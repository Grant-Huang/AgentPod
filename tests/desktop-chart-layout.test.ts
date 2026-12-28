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
