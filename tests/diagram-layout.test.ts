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
import { CANVAS_W } from '../src/shared/diagramLayout.ts';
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
    const wide: number[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const svg = figureToSvg(randomSpec(seed));
      check(svg, `种子 ${seed}`);
      assert.deepEqual(sanitizeSvg(svg).warnings, [], `种子 ${seed}`);
      if (Number(/viewBox="\S+ \S+ ([\d.]+)/.exec(svg)![1]) > CANVAS_W) wide.push(seed);
    }
    assert.deepEqual(wide, [], '超过正文栏宽');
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

/** 数最终画出的连线在多少个点上交叉：一横一竖、交点在两条线段内部才算 */
function crossings(svg: string): number {
  const { lines } = geometry(svg);
  const points = new Set<string>();
  lines.forEach((a, i) => lines.forEach((b, j) => {
    if (i === j) return;
    for (let k = 1; k < a.length; k++) for (let l = 1; l < b.length; l++) {
      const [p, q, r, s] = [a[k - 1], a[k], b[l - 1], b[l]];
      if (Math.abs(p[1] - q[1]) > 0.3 || Math.abs(r[0] - s[0]) > 0.3) continue;
      if (r[0] > Math.min(p[0], q[0]) + 1 && r[0] < Math.max(p[0], q[0]) - 1 && p[1] > Math.min(r[1], s[1]) + 1 && p[1] < Math.max(r[1], s[1]) - 1)
        points.add(Math.round(r[0]) + ',' + Math.round(p[1]));
    }
  }));
  return points.size;
}

describe('不必要的交叉', () => {
  const list = (id: string, n: number, title = '项目') => Array.from({ length: n }, (_, i) => ({ id: id + i, title: title + '甲乙丙丁戊己庚辛'[i] }));
  const pairs = (n: number, step = 1, label = '') => Array.from({ length: n }, (_, i) => ({ from: 'a' + i, to: 'b' + ((i * step) % n), label }));
  /** 某段文字的纵坐标 */
  const at = (svg: string, text: string, axis: 'x' | 'y') => Number(new RegExp(`${axis}="([-\\d.]+)"[^>]*>${text}<`).exec(svg)![1]);

  it('8 组一一对应：每组一行直连，没有交叉，也不绕路；打乱、带文字也一样', () => {
    for (const edges of [pairs(8), pairs(8, 3), pairs(8, 3, '对应关系')]) {
      const svg = figureToSvg({ zones: [{ id: 'a', title: '认知缺陷', nodes: list('a', 8, '缺陷') }, { id: 'b', title: '研究方向', nodes: list('b', 8, '方向') }], edges });
      check(svg, '一一对应');
      assert.equal(crossings(svg), 0);
      assert.ok(geometry(svg).lines.every((l) => l.length === 2), '都是直线');
      assert.ok(at(svg, '缺陷甲', 'y') < at(svg, '缺陷乙', 'y'), '第一个分区保持原顺序');
      assert.deepEqual(sanitizeSvg(svg).warnings, []);
    }
  });

  it('一一对应之外还有整个分区之间的连线：对应关系仍是直线，分区连线从外侧走，不穿过分区', () => {
    for (const n of [5, 8]) for (const back of [{ from: 'b', to: 'a', label: '反哺', kind: 'feedback' }, { from: 'a', to: 'b', label: '' }]) {
      const svg = figureToSvg({ zones: [{ id: 'a', title: '认知缺陷', nodes: list('a', n, '缺陷') }, { id: 'b', title: '研究方向', nodes: list('b', n, '方向') }], edges: [...pairs(n), back] });
      check(svg, '一一对应加分区连线');
      assert.equal(crossings(svg), 0);
      const { lines: all, zones } = geometry(svg);
      // 图例里的线段在所有分区下面
      const floor = Math.max(...zones.map((z) => z.y + z.h));
      const lines = all.filter((l) => l.length > 2 || l[0][1] < floor);
      const bent = lines.filter((l) => l.length > 2);
      assert.ok(lines.length === n + 1 && bent.length <= 1, '最多只有分区那条拐弯：' + bent.length);
      for (const l of bent) for (let i = 1; i < l.length; i++) for (const z of zones) assert.ok(!enters(l[i - 1], l[i], z), '分区连线不进入分区');
    }
  });

  it('调整同一分区里的节点顺序能消除交叉时就调整', () => {
    const svg = figureToSvg({ zones: [{ id: 'a', title: '来源', nodes: list('a', 3, '来源') }, { id: 'b', title: '去向', nodes: list('b', 3, '去向') }],
      edges: [{ from: 'a0', to: 'b2' }, { from: 'a1', to: 'b1' }, { from: 'a1', to: 'b2' }, { from: 'a2', to: 'b0' }] });
    check(svg, '调整顺序');
    assert.equal(crossings(svg), 0);
  });

  it('有先后含义的顺序不打乱：写了序号，或节点之间有先后连线', () => {
    const edges = pairs(3).map((e, i) => ({ ...e, to: 'b' + (2 - i) }));
    const svg = figureToSvg({ zones: [{ id: 'a', title: '做法', nodes: ['1. 采集', '2. 分析', '3. 交付'].map((title, i) => ({ id: 'a' + i, title })) }, { id: 'b', title: '产物', nodes: list('b', 3, '产物') }], edges });
    assert.equal(crossings(svg), 0);
    assert.ok(at(svg, '1. 采集', 'x') < at(svg, '2. 分析', 'x') && at(svg, '2. 分析', 'x') < at(svg, '3. 交付', 'x'), '调整的是另一个分区');
    const both = figureToSvg({ zones: [{ id: 'a', title: '甲', nodes: list('a', 3, '前') }, { id: 'b', title: '乙', nodes: list('b', 3, '后') }],
      edges: [...edges, { from: 'a0', to: 'a1' }, { from: 'a1', to: 'a2' }, { from: 'b0', to: 'b1' }, { from: 'b1', to: 'b2' }] });
    // 从上到下、从左到右读，先后不变
    const read = (text: string) => at(both, text, 'y') * 1000 + at(both, text, 'x');
    for (const t of ['前', '后']) assert.ok(read(t + '甲') < read(t + '乙') && read(t + '乙') < read(t + '丙'), '两边都有先后时宁可交叉');
  });

  it('旁支节点排在末尾造成交叉时，挪到它该在的先后位置；主线的先后不变', () => {
    const svg = figureToSvg({ zones: [{ id: 'z', title: '传递', nodes: ['源头', '中层', '下层', '末端', '存档'].map((title, i) => ({ id: 'n' + i, title })) }],
      edges: [...[0, 1, 2].map((i) => ({ from: 'n' + i, to: 'n' + (i + 1), label: '逐级往下传递内容' })), { from: 'n0', to: 'n4', label: '留底备查', kind: 'support' }, { from: 'n4', to: 'n3', label: '核对依据', kind: 'support' }] });
    check(svg, '旁支');
    assert.equal(crossings(svg), 0);
  });

  it('换行数、把并排的分区改成上下排，能消除交叉就用；主线仍然从上往下', () => {
    const svg = figureToSvg({ zones: [{ id: 'a', title: '用法', nodes: [{ id: 'a1', title: '想' }, { id: 'a2', title: '说' }] }, { id: 'b', title: '概念', beside: true, nodes: list('b', 3, '概念') }, { id: 'c', title: '结果', nodes: [{ id: 'c1', title: '延伸' }] }],
      edges: [{ from: 'a2', to: 'c1', label: '表达' }, { from: 'a1', to: 'b0' }, { from: 'a1', to: 'b1' }, ...[0, 1, 2].map((i) => ({ from: 'b' + i, to: 'c1', kind: 'support', label: i === 2 ? '观点' : '' }))] });
    check(svg, '改摆法');
    assert.equal(crossings(svg), 0);
    assert.ok(at(svg, '想', 'y') < at(svg, '延伸', 'y') && at(svg, '说', 'y') < at(svg, '延伸', 'y'));
  });

  it('绕行的长线从哪边来就接在哪边，不在终点前多交叉一次', () => {
    const more = { detail: '一句补充说明' };
    const svg = figureToSvg({ zones: [{ id: 'u', title: '上游', nodes: [{ id: 'u1', title: '原文', ...more }, { id: 'u2', title: '数据', ...more }] }, { id: 'm', title: '中游', nodes: list('m', 3, '环节') }, { id: 'd', title: '下游', nodes: [{ id: 'd1', title: '目标', ...more }] }],
      edges: [...['u1', 'u2'].map((from) => ({ from, to: 'd1', label: '直达' })), ...[0, 1, 2].map((i) => ({ from: 'm' + i, to: 'd1', label: '经过' }))] });
    check(svg, '绕行');
    assert.equal(crossings(svg), 0);
    assert.ok(at(svg, '上游', 'y') < at(svg, '中游', 'y') && at(svg, '中游', 'y') < at(svg, '下游', 'y'), '上下游的次序不动');
  });

  it('关系本身避不开的交叉照样画，一条不删；没有交叉的图不改顺序', () => {
    // 三对三全连，平面上必有交叉；线型各不相同，避免合成一束
    const edges = pairs(3).flatMap((e, i) => [0, 1, 2].map((j) => ({ from: e.from, to: 'b' + j, label: '关系' + i + j })));
    const svg = figureToSvg({ zones: [{ id: 'a', title: '甲', nodes: list('a', 3, '前') }, { id: 'b', title: '乙', nodes: list('b', 3, '后') }], edges });
    assert.equal(geometry(svg).lines.length, 9);
    assert.ok(crossings(svg) > 0);
    const plain = figureToSvg({ zones: [{ id: 'a', title: '甲', nodes: list('a', 3, '前') }, { id: 'b', title: '乙', nodes: list('b', 3, '后') }], edges: pairs(3) });
    assert.ok(at(plain, '前甲', 'x') < at(plain, '前乙', 'x') && at(plain, '前甲', 'y') < at(plain, '后甲', 'y'));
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
