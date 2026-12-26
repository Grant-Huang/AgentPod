import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHarnessSystemPrompt } from '../server/harness/prompts.ts';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';
import { A2UIRichMessageBody } from '../src/components/A2UISurfaceRenderer.tsx';
import { parseDiagramSpec, prepareDiagram } from '../src/shared/diagramLayout.ts';
import { sanitizeSvg } from '../src/shared/svgSanitize.ts';
import { downtime, production, rework } from './fixtures/operations-taste.ts';

function board(input: readonly unknown[], request: string) {
  const components = normalizeA2UIComponents([...input], [], []);
  return renderToStaticMarkup(React.createElement(A2UIRichMessageBody, {
    request, content: '', surfaces: [{ surfaceId: 'demo', components }],
  }));
}

it('白班对照保留相同六个时段，单小时差额与累计差额分开，核账时常显', () => {
  const { question, baseline, visual } = production;
  const hours = baseline[1].rows;
  const gap = hours.map(r => r.计划 - r.实际);
  assert.deepEqual(visual[0].data, hours);
  assert.equal(hours.length, 6);
  assert.equal(visual[0].title, hours[gap.indexOf(Math.max(...gap))].时段 + '比计划少 ' + Math.max(...gap) + ' 件');
  const html = board(visual, question);
  assert.match(html, /data-primary="true"[\s\S]*recharts-responsive-container/);
  const first = html.split('<details')[0];
  assert.match(first, /白班未结束/);
  const actual = hours.reduce((sum, r) => sum + r.实际, 0);
  const planned = hours.reduce((sum, r) => sum + r.计划, 0);
  assert.ok(first.includes(`计划 ${planned} 件，实际 ${actual} 件，累计少 ${planned - actual} 件`));
  assert.match(html, /<details[\s\S]*分时产量（件）[\s\S]*6 行/);
  for (const result of [board(baseline, question), board(visual, '请逐行核对分时产量')]) {
    assert.match(result, /<table/);
    assert.doesNotMatch(result, /<details/);
  }
});

it('停机按分钟排序，不改变类别、单位和总量，不重复附表', () => {
  const { baseline, visual, question } = downtime;
  const rows = baseline[0].rows;
  assert.deepEqual(visual[0].data, [...rows].sort((a, b) => b.分钟 - a.分钟));
  const html = board(visual, question);
  assert.ok(html.includes('合计 ' + rows.reduce((sum, r) => sum + r.分钟, 0) + ' 分钟'));
  const top = visual[0].data[0];
  assert.ok(html.includes(`${top.类别}占时最长，${top.分钟} 分钟`));
  assert.match(html, /设备故障[\s\S]*换型[\s\S]*缺料[\s\S]*待检/);
  assert.doesNotMatch(html, /<table/);
  assert.match(board(baseline, question), /<table/);
});

it('返工图保持路线和画布，复检合格才放行，静态版保留说明', () => {
  const base = parseDiagramSpec(rework.baseline);
  const spec = parseDiagramSpec(rework.visual);
  assert.deepEqual(spec.edges, base.edges);
  assert.deepEqual(spec.zones, base.zones);
  const draw = prepareDiagram(spec);
  assert.equal(draw(), prepareDiagram(base)());
  assert.deepEqual(spec.views?.map(v => v.focusEdges.map(i => spec.edges[i].to)), [['work'], ['check', 'pack']]);
  const overview = sanitizeSvg(draw()).svg;
  for (const step of spec.views!) {
    const svg = sanitizeSvg(draw(step)).svg;
    assert.notEqual(svg, overview);
    assert.equal(svg.match(/viewBox="[^"]+"/)?.[0], overview.match(/viewBox="[^"]+"/)?.[0]);
  }
  assert.match(sanitizeSvg(prepareDiagram(spec, true)()).svg, /再次送检，合格才能包装/);
});

it('横条不丢第 13 或 121 项，保留工序顺序并按完整样本计算占比', () => {
  for (const size of [13, 121]) {
    const data = Array.from({ length: size }, (_, i) => ({
      类别: i === size - 1 ? '主轴故障' : '工序' + (i + 1), 分钟: i === size - 1 ? size - 1 : 1,
    }));
    const input = [{ ...downtime.visual[0], title: '按工序查看', data }];
    const [chart] = normalizeA2UIComponents(input, [], []);
    assert.ok(chart.kind === 'chart');
    assert.deepEqual(chart.data, data);
    for (const html of [board(input, '按工序顺序画横条'), renderToStaticMarkup(React.createElement(A2UIRichMessageBody, {
      content: '```a2ui\n' + JSON.stringify({ components: input }) + '\n```',
    }))]) {
      assert.match(html, /最大项[\s\S]*主轴故障/);
      assert.match(html, /title="工序1"[\s\S]*title="工序12"[\s\S]*title="主轴故障"[\s\S]*50\.0%/);
    }
  }
});

it('工具样本达到上限时明确最大项和占比的适用范围', () => {
  const data = Array.from({ length: 5001 }, (_, i) => ({ 类别: String(i), 分钟: i }));
  const [chart] = normalizeA2UIComponents([{ ...downtime.visual[0], data }], [], []);
  assert.ok(chart.kind === 'chart');
  assert.equal(chart.data.length, 5000);
  assert.match(chart.meta?.notes?.join(' ') ?? '', /5001 行.*仅基于前 5000 行/);
});

it('选图示例不绑定白班字段或包装工序，步骤仍对应原边序', () => {
  const prompt = buildHarnessSystemPrompt({ tools: [], tables: [], docs: [], queryText: production.question,
    workflow: 'general_qa', matchedSkills: [] });
  assert.match(prompt, /找落后时段.*"chartType":"line"/);
  assert.match(prompt, /找最长停机.*"chartType":"horizontal_bar"/);
  assert.doesNotMatch(prompt, /"dataKey":"分钟"|"xKey":"时段"|合格才能包装/);
  const route = JSON.parse(prompt.match(/\{"type":"relation".*?\}(?=，分区)/)![0]);
  const views = JSON.parse(prompt.match(/views，例如 (\[.*?\}\])/)![1]);
  const spec = parseDiagramSpec({ ...route, views });
  assert.deepEqual(spec.views?.map(v => v.focusEdges), [[2], [0, 1]]);
  assert.doesNotMatch(prepareDiagram(spec)(), /包装/);
  assert.doesNotMatch(prompt, /设备故障占时最长，24 分钟|11时比计划少 40 件/);
});

it('返修路线不能静默丢弃嵌在工序里的试压节点或分区里的返回边', () => {
  const zone = rework.baseline.zones[0];
  const nested = { ...zone, nodes: [{ ...zone.nodes[0], nodes: zone.nodes.slice(1) }] };
  assert.throws(() => parseDiagramSpec({ zones: [nested] }), /子节点/);
  assert.throws(() => parseDiagramSpec({ zones: [{ ...zone, edges: rework.baseline.edges }] }), /edges 应与 zones 同级/);
});

it('双线缺口按单项求差，未报不补零，不按图例臆测计划列', () => {
  const chart = { ...production.visual[0], title: '分时对比', meta: { unit: '件' } };
  assert.match(board([chart], ''), /11时少于计划 40件/);
  const data = [{ 时段: '早班', 实际: null, 计划: 100 }, { 时段: '中班', 实际: 0, 计划: 8 }, { 时段: '晚班', 实际: 2, 计划: 10 }];
  assert.match(board([{ ...chart, data }], ''), /已报数据中，.*并列.*8件/);
  assert.doesNotMatch(board([{ ...chart, series: [{ dataKey: 'a', name: '实际' }, { dataKey: 'b', name: '计划' }] }], ''), /最大缺口/);
});

it('离线回放依据工序名和有向边检查路线，能画出来也可能绕过试压', () => {
  const dir = mkdtempSync(join(tmpdir(), 'night-route-'));
  try {
    const file = join(dir, 'cases.json');
    const route = { ...rework.visual, zones: [{ id: 'z', title: '工序', nodes: [
      { id: 'work', title: '焊接' }, { id: 'check', title: '试压' }, { id: 'pack', title: '入库' },
    ] }] };
    const bypass = { ...route, edges: [...route.edges, { from: 'work', to: 'pack', label: '直送' }] };
    const outputs = [route, bypass].map(r => ({ id: 'svg', text: JSON.stringify(r) }));
    writeFileSync(file, JSON.stringify({ outputs }));
    const log = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/operations-eval.ts', '--replay', file], { encoding: 'utf8' });
    const answers = log.split('\n').filter(line => line.startsWith('svg {')).map(line => JSON.parse(line.slice(4)));
    assert.deepEqual(answers.map(r => r.svg), [true, true]);
    assert.deepEqual(answers[0].problems, []);
    assert.match(answers[1].problems.join(), /路线与工艺不符/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('停机横条的工具与正文都不按列序猜测时长或次数', () => {
  for (const row of [{ 原因: '换模', 时长: 36, 次数: 2 }, { 次数: 2, 时长: 36, 原因: '换模' }]) {
    const chart = { kind: 'chart', chartType: 'horizontal_bar', data: [row] };
    const content = '```chart\n' + JSON.stringify(chart) + '\n```';
    for (const html of [board([chart], '停机排名'), renderToStaticMarkup(React.createElement(A2UIRichMessageBody, { content }))]) {
      assert.match(html, /横条图要比较的指标/);
      assert.doesNotMatch(html, /100\.0%/);
    }
    assert.match(board([{ ...chart, series: [{ dataKey: '时长' }] }], ''), /换模[\s\S]*36/);
  }
});
