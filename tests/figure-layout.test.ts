/**
 * 多图型排版（src/shared/figureLayout.ts）：校验规则，以及“框不重叠、不出画布”的几何不变量。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { repeatedFigure, figureHtml, figureRequest, parseChapterFigure } from '../server/exec/chapterFigure.ts';
import { figureToSvg, figureType, parseFigureSpec } from '../src/shared/figureLayout.ts';
import { sanitizeSvg, SvgRejectedError } from '../src/shared/svgSanitize.ts';

const long = (n: number) => '把每次评审得到的结论沉淀为可以复用的规则并且持续校验它是否仍然有效直到下一次更新为止'.slice(0, n);
const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
/** 每种图型按给定数量生成；full 时所有文字写到上限 */
const makers: Record<string, { min: number; max: number; make: (n: number, full: boolean) => Record<string, unknown> }> = {
  timeline: { min: 2, max: 6, make: (n, full) => ({ stages: times(n, (i) => ({ title: full ? long(16) : '阶段', time: full ? long(16) : '', points: full ? times(4, () => long(30)) : [], gate: full || i === 0 ? long(30) : '' })) }) },
  compare: { min: 2, max: 7, make: (n, full) => ({ columns: full ? times(4, (i) => i + long(15)) : ['甲', '乙'], rows: times(n, () => ({ title: full ? long(12) : '维度', cells: times(full ? 4 : 2, () => (full ? long(40) : '值')) })), highlight: full ? '' : '乙' }) },
  checks: { min: 2, max: 6, make: (n, full) => ({ checks: times(n, () => ({ title: long(full ? 20 : 4), detail: full ? long(36) : '', fail: long(full ? 36 : 4) })), result: long(full ? 36 : 4) }) },
  cycle: { min: 3, max: 6, make: (n, full) => ({ steps: times(n, () => ({ title: long(full ? 14 : 4), detail: full ? long(30) : '' })), center: full ? long(24) : '' }) },
};
const errorsOf = (raw: unknown): string => {
  try { parseFigureSpec(raw); } catch (e) { assert.ok(e instanceof SvgRejectedError); return e.errors.join('\n'); }
  return '';
};

describe('多图型排版', () => {
  for (const [type, m] of Object.entries(makers)) {
    it(`${type}：从最少到最多、文字从短到长都不重叠、不出画布，净化无警告，序列化后可还原`, () => {
      for (let n = m.min; n <= m.max; n++) for (const full of [false, true]) {
        const spec = parseFigureSpec({ type, title: '图名', ...m.make(n, full) });
        const svg = figureToSvg(JSON.stringify(spec));
        assert.deepEqual(parseFigureSpec(JSON.stringify(spec)), spec);
        assert.deepEqual(sanitizeSvg(svg).warnings, [], `${type} ${n} ${full}`);
        const [, w, h] = svg.match(/viewBox="-28 -28 ([\d.]+) ([\d.]+)"/)!.map(Number);
        const boxes = [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" rx/g)].map((r) => r.slice(1).map(Number));
        boxes.forEach(([x, y, bw, bh], i) => {
          assert.ok(x >= 0 && y >= 0 && x + bw <= w - 56 + 0.2 && y + bh <= h - 56 + 1, `${type} ${n} 出画布`);
          for (const [a, b, c, d] of boxes.slice(i + 1)) {
            assert.ok(x + bw <= a + 0.2 || a + c <= x + 0.2 || y + bh <= b + 0.2 || b + d <= y + 0.2, `${type} ${n} 框重叠`);
          }
        });
      }
    });
  }

  it('不写 type 按关系图处理；问题一次列全；未知图型列出可用的', () => {
    const relation = { title: '', zones: [{ id: 'z', title: '', nodes: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] }], edges: [{ from: 'a', to: 'b' }] };
    assert.equal(figureType(parseFigureSpec(relation)), 'relation');
    assert.equal(figureToSvg({ type: 'relation', ...relation }), figureToSvg(relation));
    assert.match(errorsOf({ type: 'pie' }), /不支持的图型「pie」.*timeline/);
    assert.match(errorsOf({ type: 'compare', columns: ['甲', '乙'], rows: [{ title: '一', cells: ['1'] }, { title: '', cells: ['1', '2'] }], highlight: '丙' }), /highlight「丙」[\s\S]*第 1 行有 1 个单元格[\s\S]*第 2 行的 title不能为空/);
    assert.match(errorsOf({ type: 'cycle', steps: [{ title: '甲' }] }), /3–6 个，现在是 1 个/);
  });

  it('内联到页面时：宽图最小 680px，窄图不被放大', () => {
    const narrow = parseFigureSpec({ title: '', zones: [{ id: 'z', title: '', nodes: [{ id: 'a', title: '甲' }] }], edges: [] });
    const [, max, min] = figureHtml(narrow, 1).match(/max-width:(\d+)px;min-width:(\d+)px/)!;
    assert.ok(Number(max) < 680 && min === max);
    assert.match(figureHtml(parseFigureSpec({ type: 'cycle', title: '', ...makers.cycle.make(3, false) }), 1), /max-width:1016px;min-width:680px/);
  });

  it('各图型里的数字都要出自正文', () => {
    const spec = { type: 'timeline', title: '推进', stages: [{ title: '试点', time: '46周' }, { title: '推广', gate: '拦截率 90%' }] };
    assert.throws(() => parseChapterFigure(spec, '试点 46 周'), /找不到：90%/);
    assert.ok(parseChapterFigure(spec, '试点 46 周，拦截率 90%'));
  });

  it('请求里带上前面各章的图型和图名；连续第三张同图型才要求重选', () => {
    const spec = parseFigureSpec({ type: 'cycle', title: '闭环', ...makers.cycle.make(3, false) });
    const other = parseFigureSpec({ type: 'checks', title: '过关', ...makers.checks.make(2, false) });
    assert.match(figureRequest(2, '标题', '正文', [], [{ chapter: 1, spec }]), /已经画过：第 1 章 cycle「闭环」/);
    assert.equal(repeatedFigure(spec, [{ chapter: 1, spec }]), '');
    assert.equal(repeatedFigure(spec, [{ chapter: 1, spec }, { chapter: 2, spec: other }]), '');
    assert.match(repeatedFigure(spec, [{ chapter: 1, spec }, { chapter: 2, spec }]), /连续三张都是循环图/);
  });
});
