/**
 * 关系图自动排版（src/shared/diagramLayout.ts）。
 *
 * 要守住的是几何不变量，而不是某张图的具体坐标：框不重叠、线不穿框、标签不互相盖住也不盖住框。
 * 用固定种子的随机图大量检验；坐标从输出的 SVG 里读，不依赖排版内部状态。
 */
import { parseDiagramSpec, prepareDiagram } from '../src/shared/diagramLayout.ts';
import { toFigureComponent } from '../src/shared/a2uiFigure.ts';

import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { parseChapterFigure } from '../server/exec/chapterFigure.ts';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createArtifactFile } from '../server/artifacts.ts';
import { checkMarkdownSvgs, parseInlineSvgsArg } from '../server/svgSanitize.ts';
import { figureToSvg } from '../src/shared/figureLayout.ts';
import { sanitizeSvg, SvgRejectedError } from '../src/shared/svgSanitize.ts';

interface Rect { x: number; y: number; w: number; h: number }

/** 从 SVG 里取出节点框（rx=8）、标签（rx=10）、分区（rx=12）和连线折点 */
function geometry(svg: string) {
  const rects = (rx: number): Rect[] =>
    [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="(\d+)"/g)]
      .filter((m) => Number(m[5]) === rx)
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }));
  const lines = [...svg.matchAll(/<path d="(M[^"]+)" fill="none"/g)].map((m) => {
    const pts: Array<[number, number]> = [];
    // 圆角的控制点就是原来的折点；直线端点照取，相邻点仍在同一条水平或竖直线上
    for (const c of m[1].matchAll(/([MLQ])([-\d.]+) ([-\d.]+)(?: ([-\d.]+) ([-\d.]+))?/g)) {
      pts.push([Number(c[2]), Number(c[3])]);
      if (c[4] !== undefined) pts.push([Number(c[4]), Number(c[5])]);
    }
    return pts;
  });
  return { nodes: rects(8), labels: rects(10), zones: rects(12), lines };
}

const overlap = (a: Rect, b: Rect, gap = 0): boolean =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** 线段（水平或竖直）是否进入框内部；贴着边框的端点不算 */
const enters = (p: [number, number], q: [number, number], r: Rect): boolean =>
  Math.max(p[0], q[0]) > r.x + 1 && Math.min(p[0], q[0]) < r.x + r.w - 1 && Math.max(p[1], q[1]) > r.y + 1 && Math.min(p[1], q[1]) < r.y + r.h - 1;

function check(svg: string, name: string): void {
  const g = geometry(svg);
  const pairs = (list: Rect[], what: string): void => list.forEach((a, i) => list.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), `${name}：${what}重叠`)));
  pairs(g.nodes, '节点');
  pairs(g.zones, '分区');
  pairs(g.labels, '标签');
  for (const l of g.labels) for (const n of g.nodes) assert.ok(!overlap(l, n), `${name}：标签盖住节点`);
  for (const pts of g.lines) for (let i = 1; i < pts.length; i++) {
    for (const n of g.nodes) assert.ok(!enters(pts[i - 1], pts[i], n), `${name}：线穿过节点 ${JSON.stringify([pts[i - 1], pts[i], n])}`);
  }
}

/** 固定种子的伪随机数，失败可复现 */
function rng(seed: number): () => number {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

function randomSpec(seed: number) {
  const r = rng(seed);
  const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
  const zones = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, i) => ({
    id: `z${i}`, title: '分区标题文字'.slice(0, 2 + Math.floor(r() * 5)), beside: i % 3 !== 0 && r() < 0.35,
    nodes: Array.from({ length: 1 + Math.floor(r() * 5) }, (__, j) => ({ id: `n${i}_${j}`, title: '节点标题'.repeat(1 + Math.floor(r() * 3)), detail: r() < 0.5 ? '一行说明文字 with API' : '' })),
  }));
  const ids = zones.flatMap((z) => z.nodes.map((n) => n.id));
  const all = [...ids, ...zones.map((z) => z.id)];
  const edges = Array.from({ length: Math.floor(r() * 18) }, () => ({
    from: pick(ids), to: pick(r() < 0.85 ? ids : all), label: r() < 0.4 ? '传递内容'.slice(0, 2 + Math.floor(r() * 3)) : '', kind: pick(['main', 'main', 'optional', 'feedback', 'support']),
  })).filter((e) => e.from !== e.to && !e.from.startsWith(e.to.replace('z', 'n') + '_'));
  return { title: '随机图', zones, edges };
}

const spec = {
  title: '输出会成为下一轮输入',
  zones: [
    { id: 'in', title: '输入', nodes: [{ id: 'a', title: '提问' }] },
    { id: 'fast', title: '快思考', nodes: [{ id: 'b', title: '直觉' }] },
    { id: 'deep', title: '深度思考', beside: true, nodes: [{ id: 'c', title: '推理' }] },
    { id: 'out', title: '输出', nodes: [{ id: 'd', title: '说话' }, { id: 'e', title: '写作 & 调用' }] },
  ],
  edges: [
    { from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'e', label: '结论' },
    { from: 'out', to: 'in', label: '回流', kind: 'feedback' },
  ],
};

describe('排版不变量', () => {
  it('300 张随机图：框不重叠、线不穿框、标签不互相盖住，且都能通过净化、没有版面警告', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const svg = figureToSvg(randomSpec(seed));
      check(svg, `种子 ${seed}`);
      assert.deepEqual(sanitizeSvg(svg).warnings, [], `种子 ${seed}`);
    }
  });

  it('同样的输入得到同样的输出；并排的分区在同一高度，其余往下排', () => {
    const svg = figureToSvg(spec);
    assert.equal(figureToSvg(JSON.stringify(spec)), svg);
    const { zones, lines } = geometry(svg);
    assert.equal(zones[1].y, zones[2].y);
    assert.ok(zones[0].y < zones[1].y && zones[2].y < zones[3].y);
    // 5 条关系，另有主路径与反馈两条图例
    assert.equal(lines.length, 7);
    assert.ok(svg.includes('写作 &amp; 调用') && svg.includes('>回流<'));
  });
});

describe('输入校验', () => {
  it('问题一次列全：不存在的 id、重复 id、缺标题、自连、连到自己的分区', () => {
    const bad = {
      zones: [{ id: 'z', title: '区', nodes: [{ id: 'a', title: '甲' }, { id: 'a', title: '乙' }, { id: 'c' }] }],
      edges: [{ from: 'a', to: 'ghost' }, { from: 'c', to: 'c' }, { from: 'c', to: 'z' }],
    };
    assert.throws(() => figureToSvg(bad), (err: unknown) => {
      assert.ok(err instanceof SvgRejectedError);
      for (const part of ['重复', '缺少 title', 'ghost', '起点和终点相同', '自己的节点']) assert.ok(err.message.includes(part), part);
      return true;
    });
    assert.throws(() => figureToSvg('{'), /合法的 JSON/);
    assert.throws(() => figureToSvg({}), /zones 为空/);
  });

  it('文字里的标签会被转义，不会变成元素', () => {
    const svg = figureToSvg({ title: '<script>', zones: [{ id: 'z', title: '区', nodes: [{ id: 'a', title: '<b>"x"' }] }], edges: [] });
    assert.ok(!svg.includes('<script') && !svg.includes('<b>'));
    sanitizeSvg(svg);
  });
});

describe('接入产物', () => {
  it('svg 格式可以只给 diagram；html 的 svgs 可以混用 diagram 和源码；错误指明是哪张图', async () => {
    const svg = await createArtifactFile({ format: 'svg', title: '图', diagram: spec });
    assert.ok(svg.previewContent?.includes('快思考'));
    const svgs = parseInlineSvgsArg([{ id: 'd1', diagram: spec }, { id: 's1', content: '<svg viewBox="0 0 90 90"/>' }]);
    const html = '<!doctype html><html><body><!--svg:d1--><!--svg:s1--></body></html>';
    const page = await createArtifactFile({ format: 'html', title: '页', content: html, svgs });
    assert.ok(page.previewContent?.includes('id="d1-arrow-main"') && page.previewContent.includes('url(#d1-arrow-main)'));
    await assert.rejects(createArtifactFile({ format: 'html', title: '页', content: html, svgs: [{ id: 'd1', content: '', diagram: { zones: [] } }, { id: 's1', content: '<svg viewBox="0 0 90 90"/>' }] }), /id=d1/);
  });

  it('Markdown 里的 ```diagram 代码块：能画的不报警告，画不出来的给出原因', () => {
    assert.deepEqual(checkMarkdownSvgs('```diagram\n' + JSON.stringify(spec) + '\n```'), []);
    assert.match(checkMarkdownSvgs('```diagram\n{"zones":[]}\n```')[0], /第 1 个图示代码块（diagram）：zones 为空/);
  });
});

const story = {
  ...spec,
  edges: [...spec.edges, spec.edges[0], { from: 'a', to: 'b', kind: 'optional', label: '复核' }],
  views: [
    { title: '输入', focusNodes: ['a'], focusEdges: [0] },
    { title: '重复边', focusEdges: [5] },
    { title: '复核', focusEdges: [6], note: '比较可选分支。' },
    { title: '反馈', focusEdges: [4], note: '结果重新进入下一次判断。' },
  ],
};

describe('关系图分步阅读', () => {
  it('平行边按原数组索引定位，重复边丢弃，A2UI 往返后目标稳定', () => {
    const parsed = parseDiagramSpec(story);
    assert.deepEqual(parsed.views?.map(v => v.focusEdges), [[0], [5], [4]]);
    const card = toFigureComponent({ figure: story }, 'demo');
    assert.equal(card.kind, 'figure');
    assert.deepEqual(parseDiagramSpec(JSON.stringify(card.figure)), parsed);
    const paint = prepareDiagram(parsed);
    const overview = paint();
    for (const view of parsed.views!) {
      const svg = paint(view);
      assert.deepEqual(geometry(svg), geometry(overview));
      assert.equal(svg.match(/viewBox="[^"]+"/)?.[0], overview.match(/viewBox="[^"]+"/)?.[0]);
      assert.deepEqual(sanitizeSvg(svg).warnings, []);
      const lines = [...svg.matchAll(/<path d="M[^"]+" fill="none"[^>]+marker-end="url\(#arrow-([^)]*)\)"/g)];
      const selected = lines[view.focusEdges[0]];
      assert.equal(selected[1], parsed.edges[view.focusEdges[0]].kind);
      assert.match(selected[0], /stroke-width="3/);
      assert.match(svg, /opacity="0.32"/);
    }
    assert.equal(paint(), overview);
  });

  it('无效引用、空焦点和重复步骤降级，图本身仍执行严格校验', () => {
    const invalid = [{ title: '坏', focusNodes: ['missing'] }, { title: '越界', focusEdges: [99] },
      { title: '空' }, { title: '串', focusEdges: ['0'] }, { title: '混合', focusNodes: ['a'], focusEdges: [-1] }];
    assert.equal(figureToSvg({ ...spec, views: invalid }), figureToSvg(spec));
    assert.throws(() => parseDiagramSpec({ ...story, zones: [...spec.zones, spec.zones[0]] }), SvgRejectedError);
    assert.equal(parseDiagramSpec({ ...spec, views: [story.views[0], story.views[0]] }).views?.length, 1);
    const long = parseDiagramSpec({ ...spec, views: Array.from({ length: 9 }, (_, i) =>
      ({ title: i + '工序'.repeat(24), note: '这是很长的中文注释'.repeat(30), focusNodes: ['a'] })) });
    assert.equal(long.views?.length, 6);
    assert.equal(long.views?.[0].title.length, 20);
    assert.equal(long.views?.[0].note.length, 100);
    assert.deepEqual(sanitizeSvg(figureToSvg(long)).warnings, []);
  });

  it('静态交付保留全图和经过转义的说明，步骤不可注入脚本', () => {
    const input = { ...spec, views: [{ title: '说明', note: '<script>danger()</script>', focusNodes: ['b'] }] };
    const svg = sanitizeSvg(figureToSvg(input)).svg;
    assert.match(svg, /说明/);
    assert.doesNotMatch(svg, /<script|opacity="0.32"/);
    assert.deepEqual(geometry(svg), geometry(sanitizeSvg(figureToSvg(spec)).svg));
  });
});

it('分步说明也必须通过章节数字核对', () => {
  const diagram = { ...spec, views: [{ title: '输入', focusNodes: ['a'], note: '投入 123 件' }] };
  assert.throws(() => parseChapterFigure(diagram, '本章只讲流程'), /123/);
  assert.doesNotThrow(() => parseChapterFigure(diagram, '本章投入 123 件'));
});

it('窄屏键盘切换、恢复全貌与新图重置（Chromium）', async t => {
  let browser;
  try {
    browser = await createRequire(import.meta.url)('playwright').chromium.launch();
  } catch {
    return t.skip('缺少 Playwright 或 Chromium');
  }
  try {
    const bundle = await build({
      bundle: true, write: false, define: { 'process.env.NODE_ENV': '"production"' },
      stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { SvgBlock } from './src/components/SvgBlock';
        const root = createRoot(document.getElementById('root'));
        const spec = ${JSON.stringify(story)};
        window.draw = title => root.render(<SvgBlock lang="diagram" code={JSON.stringify({...spec, title})}/>);
        window.draw(spec.title);
      ` },
    });
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    page.setDefaultTimeout(5000);
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const button = (name: string) => page.getByRole('button', { name });
    const image = page.locator('img');
    const before = await image.getAttribute('src');
    await button('复核').press('Enter');
    await page.getByText('比较可选分支。').waitFor();
    assert.notEqual(await image.getAttribute('src'), before);
    await button('原始尺寸').click();
    await button('全貌').press('Space');
    assert.equal(await image.getAttribute('src'), before);
    await button('反馈').click();
    await page.evaluate('window.draw("新图")');
    await button('原始尺寸').waitFor();
    assert.equal(await button('全貌').getAttribute('aria-pressed'), 'true');
  } finally { await browser.close(); }
});
