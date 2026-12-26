/**
 * 关系图自动排版（src/shared/diagramLayout.ts）。
 *
 * 要守住的是几何不变量，而不是某张图的具体坐标：框不重叠、线不穿框、标签不互相盖住也不盖住框。
 * 用固定种子的随机图大量检验；坐标从输出的 SVG 里读，不依赖排版内部状态。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createArtifactFile } from '../server/artifacts.ts';
import { checkMarkdownSvgs, parseInlineSvgsArg } from '../server/svgSanitize.ts';
import { layoutDiagram, parseDiagramSpec, prepareDiagram } from '../src/shared/diagramLayout.ts';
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

describe('高亮连线', () => {
  it('只改变线和框的深浅粗细，不移动、不增减任何工序和关系', () => {
    const parsed = parseDiagramSpec(spec);
    const draw = prepareDiagram(parsed);
    const overview = draw();
    assert.equal(overview, layoutDiagram(parsed));
    parsed.edges.forEach((edge, i) => {
      const svg = draw([i]);
      assert.deepEqual(geometry(svg), geometry(overview));
      assert.deepEqual(sanitizeSvg(svg).warnings, []);
      // 被高亮的正是第 i 条：没有淡化，其余都淡化
      const lines = [...svg.matchAll(/(<g opacity="0\.32">)?<path d="M[^"]+" fill="none"[^>]+marker-end="url\(#arrow-([^)]*)\)"/g)]
        .slice(0, parsed.edges.length); // 后面的是图例线样
      assert.deepEqual(lines.map((m) => !m[1]), parsed.edges.map((_, j) => j === i));
      assert.equal(lines[i][2], edge.kind);
    });
    assert.equal(draw(), overview);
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
