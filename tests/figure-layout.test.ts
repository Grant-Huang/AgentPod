/**
 * 多图型排版（src/shared/figureLayout.ts）：校验规则，以及“框不重叠、不出画布”的几何不变量。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { figureHtml, stepsHtml, figureRequest, parseChapterFigure, parseChapterFigures, repeatedFigure, settleAfter } from '../server/exec/chapterFigure.ts';
import { DIAGRAM_SCHEMA } from '../server/gateway.ts';
import { SVG_INLINE_BRIEF } from '../server/svgRules.ts';
import { checkMarkdownSvgs } from '../server/svgSanitize.ts';
import { createArtifactFile } from '../server/artifacts.ts';
import { BODY, CANVAS_W, SIZE, textWidth, wrap } from '../src/shared/diagramLayout.ts';
import { COMMON_FIGURES, figureToSvg, figureType, parseFigureSpec } from '../src/shared/figureLayout.ts';
import { sanitizeSvg, SvgRejectedError } from '../src/shared/svgSanitize.ts';

const long = (n: number) => '把每次评审得到的结论沉淀为可以复用的规则并且持续校验它是否仍然有效直到下一次更新为止'.repeat(2).slice(0, n);
const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
/** 每种图型按给定数量生成；full 时所有文字写到上限 */
const makers: Record<string, { min: number; max: number; make: (n: number, full: boolean) => Record<string, unknown> }> = {
  timeline: { min: 2, max: 6, make: (n, full) => ({ stages: times(n, (i) => ({ title: full ? long(16) : '阶段', time: full ? long(16) : '', points: full ? times(4, () => long(60)) : [], gate: full || i === 0 ? long(60) : '' })) }) },
  compare: { min: 2, max: 7, make: (n, full) => ({ columns: full ? times(4, (i) => i + long(15)) : ['甲', '乙'], rows: times(n, () => ({ title: full ? long(12) : '维度', cells: times(full ? 4 : 2, () => (full ? long(60) : '值')) })), highlight: full ? '' : '乙' }) },
  checks: { min: 2, max: 8, make: (n, full) => ({ checks: times(n, () => ({ title: long(full ? 20 : 4), detail: full ? long(60) : '', fail: long(full ? 60 : 4) })), result: long(full ? 60 : 4) }) },
  cycle: { min: 3, max: 6, make: (n, full) => ({ steps: times(n, () => ({ title: long(full ? 14 : 4), detail: full ? long(60) : '' })), center: full ? long(24) : '' }) },
  parallel: { min: 2, max: 4, make: (n, full) => ({ lanes: times(n, (i) => ({ title: long(full ? 12 : 2), bars: full ? times(4, (k) => ({ from: k * 2 + 1, to: k * 2 + 1 + (i % 2), text: long(20) })) : [{ from: i + 1, to: i + 2, text: '做' }] })) }) },
  layers: { min: 2, max: 6, make: (n, full) => ({ layers: times(n, () => ({ title: long(full ? 16 : 3), detail: full ? long(60) : '' })) }) },
  bypass: { min: 3, max: 7, make: (n, full) => ({ route: times(n, () => ({ title: long(full ? 16 : 3), detail: full ? long(30) : '' })), detour: { from: 1, to: n, title: long(full ? 24 : 4), detail: full ? long(60) : '' } }) },
  tree: { min: 2, max: 6, make: (n, full) => ({ root: long(full ? 16 : 3), branches: times(n, () => ({ title: long(full ? 16 : 3), items: full ? times(5, () => long(24)) : [] })) }) },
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
        // 图名比内容宽时画布向两侧等量加宽，所以左边界不固定
        const [, left, w, h] = svg.match(/viewBox="([-\d.]+) -28 ([\d.]+) ([\d.]+)"/)!.map(Number);
        const boxes = [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" rx/g)].map((r) => r.slice(1).map(Number));
        boxes.forEach(([x, y, bw, bh], i) => {
          assert.ok(x >= 0 && y >= 0 && x + bw <= left + w - 28 + 0.2 && y + bh <= h - 56 + 1, `${type} ${n} 出画布`);
          for (const [a, b, c, d] of boxes.slice(i + 1)) {
            assert.ok(x + bw <= a + 0.2 || a + c <= x + 0.2 || y + bh <= b + 0.2 || b + d <= y + 0.2, `${type} ${n} 框重叠`);
          }
        });
      }
    });
  }

  /** 取出圆角为 8 的内容框：[x, y, 宽, 高] */
  const contentBoxes = (svg: string): number[][] =>
    [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="8"/g)].map((m) => m.slice(1).map(Number));
  const canvasWidth = (svg: string): number => Number(svg.match(/viewBox="\S+ \S+ ([\d.]+)/)![1]);

  it('宽度随文字收缩：短文字的图明显变窄，长文字也不超过上限', () => {
    for (const [type, m] of Object.entries(makers)) {
      // 时间线的短样例带一句 60 字的过关条件，这里去掉，只看短文字
      const brief = type === 'timeline' ? { stages: times(3, () => ({ title: '阶段', points: ['要点'], gate: '通过' })) } : m.make(3, false);
      const short = canvasWidth(figureToSvg({ type, title: '图名', ...brief }));
      const full = canvasWidth(figureToSvg({ type, title: '图名', ...m.make(3, true) }));
      assert.ok(short <= 580, `${type} 短文字时画布宽 ${short}`);
      assert.ok(short < full && full <= CANVAS_W, `${type} ${short} ${full}`);
    }
  });

  it('同类的框始终等宽：文字长短不一时，按其中最长的一行统一', () => {
    const mixed = ['短', '稍微长一点', '这一项的文字明显比其他几项要长'];
    /** 按左边界分组，同一列里只能有一种宽度 */
    const columnWidths = (svg: string): number[][] => {
      const byX = new Map<number, Set<number>>();
      for (const [x, , w] of contentBoxes(svg)) byX.set(x, (byX.get(x) ?? new Set()).add(w));
      return [...byX.values()].map((set) => [...set]);
    };
    const checks = columnWidths(figureToSvg({ type: 'checks', title: '', checks: mixed.map((t) => ({ title: t, fail: t })), result: '完成' }));
    assert.equal(checks.length, 2);
    assert.ok(checks.every((widths) => widths.length === 1), JSON.stringify(checks));
    // 其余图型的框横向排开，全图只有一种宽度
    const others = [
      { type: 'timeline', title: '', stages: mixed.map((t) => ({ title: '阶段', points: [t], gate: t })) },
      { type: 'cycle', title: '', steps: mixed.map((t) => ({ title: '环节', detail: t })) },
      { type: 'relation', title: '', zones: mixed.map((t, i) => ({ id: 'z' + i, title: t, nodes: [{ id: 'n' + i, title: t }] })), edges: [] },
    ];
    for (const spec of others) assert.equal(new Set(contentBoxes(figureToSvg(spec)).map((b) => b[2])).size, 1, spec.type);
  });

  it('循环图：环节数为奇数时，底部的弧线也在画布内', () => {
    const svg = figureToSvg({ type: 'cycle', title: '', ...makers.cycle.make(3, false) });
    const height = Number(svg.match(/viewBox="\S+ \S+ \S+ ([\d.]+)"/)![1]);
    const ys = [...svg.matchAll(/<path d="(M[^"]+)" fill="none"/g)].flatMap((m) => [...m[1].matchAll(/[ML][-\d.]+ ([-\d.]+)/g)].map((c) => Number(c[1])));
    assert.ok(Math.max(...ys) <= height - 56 + 1);
  });

  it('不写 type 按关系图处理；问题一次列全；未知图型列出可用的', () => {
    const relation = { title: '', zones: [{ id: 'z', title: '', nodes: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] }], edges: [{ from: 'a', to: 'b' }] };
    assert.equal(figureType(parseFigureSpec(relation)), 'relation');
    assert.equal(figureToSvg({ type: 'relation', ...relation }), figureToSvg(relation));
    assert.match(errorsOf({ type: 'pie' }), /不支持的图型「pie」.*timeline/);
    assert.match(errorsOf({ type: 'compare', columns: ['甲', '乙'], rows: [{ title: '一', cells: ['1'] }, { title: '', cells: ['1', '2'] }] }), /第 1 行有 1 个单元格[\s\S]*第 2 行的 title不能为空/);
    assert.match(errorsOf({ type: 'cycle', steps: [{ title: '甲' }] }), /3–6 个，现在是 1 个/);
  });

  it('对照表：无效的突出列、误算进列名的“维度”、重复写进第一格的行名由代码改好；拿不准的仍退回', () => {
    const base = { type: 'compare', title: '对照', columns: ['甲', '乙'], rows: [{ title: '成本', cells: ['高', '低'] }, { title: '周期', cells: ['长', '短'] }] };
    const good = parseFigureSpec(base);
    assert.deepEqual(parseFigureSpec({ ...base, highlight: '丙' }), good);
    assert.deepEqual(parseFigureSpec({ ...base, columns: ['维度', '甲', '乙'] }), good);
    assert.deepEqual(parseFigureSpec({ ...base, rows: base.rows.map((r) => ({ ...r, cells: [r.title, ...r.cells] })) }), good);
    assert.match(errorsOf({ ...base, columns: ['丙', '甲', '乙'] }), /第 1 行有 2 个单元格/);
  });

  it('末行不留孤字：从上一行匀一个字，不丢字、不超宽；关系图的框有余量时先加宽', () => {
    for (const s of ['元认知与表达控制', '按需管理上下文', '一二三四五六七八九十甲乙丙', '调用 API 前先核对，再写。'])
      for (let w = 60; w <= 200; w += 7) {
        const lines = wrap(s, SIZE.main, w);
        assert.equal(lines.join('').replace(/\s/g, ''), s.replace(/\s/g, ''));
        assert.ok(lines.length < 2 || lines.at(-1)!.replace(/[^\p{L}\p{N}]/gu, '').length > 1, `${s} ${w}：${lines.join('/')}`);
        assert.ok(lines.every((l) => textWidth(l.replace(/[，。]$/, ''), SIZE.main) <= Math.max(w, textWidth('API', SIZE.main))));
      }
    // 十个字按平常的上限会剩下一个字，栏宽有余量：加宽后一行放下
    const name = '元认知与表达控制能力';
    const svg = figureToSvg({ zones: [{ id: 'z', title: '', nodes: [{ id: 'a', title: name }, { id: 'b', title: '乙' }] }], edges: [{ from: 'a', to: 'b' }] });
    assert.ok(svg.includes(`>${name}<`));
  });

  it('内联到页面时字号按正文比例显示：疏密各图的同级文字一样大，都不超过正文栏宽', () => {
    // 疏、密两端各取一张，加上两种步骤图；宽窄屏都不缩放，所以 SVG 里的字号就是读者看到的字号
    const dense = { type: 'relation', title: '密', zones: times(3, (z) => ({ id: 'z' + z, title: long(10), nodes: times(5, (i) => ({ id: 'n' + z + i, title: long(12), detail: long(30) })) })), edges: times(5, (i) => ({ from: 'n0' + i, to: 'n1' + (4 - i), label: '传递' })) };
    const sparse = { type: 'relation', title: '疏', zones: [{ id: 'z', title: '', nodes: [{ id: 'a', title: '甲' }, { id: 'b', title: '乙' }] }], edges: [{ from: 'a', to: 'b' }] };
    const specs = [dense, sparse, ...Object.entries(makers).flatMap(([type, m]) => [{ type, title: '图名', ...m.make(m.min, false) }, { type, title: '图名', ...m.make(m.max, true) }])];
    const pages = [...specs.map((x) => figureHtml(parseFigureSpec(x), '1')), stepsHtml(['提问', '作答'], '2'), stepsHtml([long(60), long(50)], '3', true)];
    for (const [i, html] of pages.entries()) {
      const [, max, min] = html.match(/max-width:([\d.]+)em;min-width:([\d.]+)em/)!;
      assert.equal(max, min, '不缩放');
      const width = Number(max) * BODY;
      assert.ok(width <= CANVAS_W + 0.1, `第 ${i + 1} 张宽 ${width}`);
      assert.ok(Math.abs(Number(html.match(/viewBox="\S+ \S+ ([\d.]+)/)![1]) - width) < 0.1, '图里的 1 单位等于正文的 1/18');
      const sizes = [...html.matchAll(/<text [^>]*font-size="([\d.]+)"/g)].map((m) => Number(m[1]));
      assert.ok(sizes.length && sizes.every((x) => Object.values(SIZE).includes(x)), `第 ${i + 1} 张字号 ${[...new Set(sizes)]}`);
    }
    // 主体文字比正文略小；说明再小一级但不低于 14；图标题不压过正文；最大最小同级差不超过 1.25 倍
    assert.ok(SIZE.main >= BODY * 0.85 && SIZE.main <= BODY * 0.95, '主体 ' + SIZE.main);
    assert.ok(SIZE.note < SIZE.main && SIZE.small >= 14 && SIZE.main / SIZE.small <= 1.25 && SIZE.title <= BODY * 1.1);
    // 对照表的单元格、两种步骤图的文字都是主体文字
    const cells = figureHtml(parseFigureSpec({ type: 'compare', title: '图名', columns: ['甲', '乙'], rows: [{ title: '成本', cells: ['单元格', '低'] }, { title: '周期', cells: ['长', '短'] }] }), '1');
    for (const [html, word] of [[cells, '单元格'], [stepsHtml(['提问', '作答'], '2'), '提问'], [stepsHtml(['短语', '另一条'], '3', true), '短语']])
      assert.match(html, new RegExp(`font-size="${SIZE.main}"[^>]*>${word}<`));
  });

  it('聊天与产物：参数覆盖每种图型的全部字段；提示里的 JSON 示例结构可用；代码块和 svg 产物都能画', async () => {
    const props = DIAGRAM_SCHEMA.properties as Record<string, any>;
    assert.deepEqual(props.type.enum, COMMON_FIGURES);
    for (const [type, m] of Object.entries(makers)) {
      const spec = { type, title: '图名', ...m.make(3, true) };
      // 只在整篇写作里用的图型不进对话和产物的参数
      if (!COMMON_FIGURES.includes(type as any)) continue;
      for (const [key, value] of Object.entries(spec)) {
        assert.ok(props[key], `${type}.${key}`);
        const first = Array.isArray(value) ? value[0] : null;
        if (first && typeof first === 'object') for (const k of Object.keys(first)) assert.ok(props[key].items.properties[k], `${type}.${key}.${k}`);
      }
      assert.deepEqual(checkMarkdownSvgs('```diagram\n' + JSON.stringify(spec) + '\n```'), []);
      assert.match((await createArtifactFile({ format: 'svg', title: '图', diagram: spec })).previewContent!, /^<svg/);
    }
    const untitled = await createArtifactFile({ format: 'svg', title: '产物标题', diagram: { type: 'cycle', ...makers.cycle.make(3, false) } });
    assert.ok(untitled.previewContent!.includes('产物标题'));
    // 提示里的示例：补上文字和数量后应能通过校验，防止字段名与代码脱节
    const examples = [...SVG_INLINE_BRIEF.matchAll(/\{"type":"(\w+)".*?\}(?=；|，分区)/g)];
    assert.deepEqual(examples.map((x) => x[1]), ['timeline', 'checks', 'cycle', 'relation']);
    for (const [json, type] of examples) {
      const example = JSON.parse(json);
      const main = { timeline: 'stages', checks: 'checks', cycle: 'steps' }[type];
      if (main) example[main] = times(3, () => ({ ...example[main][0], title: '项' }));
      else { example.zones[0].nodes[0].title = '甲'; example.zones[0].nodes.push({ id: 'n2', title: '乙' }); }
      if (type === 'checks') example.result = '通过';
      assert.equal(figureType(parseFigureSpec(example)), type);
    }
  });

  it('各图型里的数字都要出自正文', () => {
    const spec = { type: 'timeline', title: '推进', stages: [{ title: '试点', time: '46周' }, { title: '推广', gate: '拦截率 90%' }] };
    assert.throws(() => parseChapterFigure(spec, '试点 46 周'), /找不到：90%/);
    assert.ok(parseChapterFigure(spec, '试点 46 周，拦截率 90%'));
  });

  it('图名说有几条就要画几条：少画的退回，序号、产线和别的数量不算', () => {
    const checks = (title: string, n: number) => ({ type: 'checks', title, ...makers.checks.make(n, false) });
    // 真实出现过：正文七条，图里只画了六条
    assert.throws(() => parseChapterFigure(checks('七条失败模式的防御', 6), ''), /图名写的是「七条」，图里只有 6 项/);
    assert.ok(parseChapterFigure(checks('七条失败模式的防御', 7), ''));
    assert.throws(() => parseChapterFigure({ type: 'cycle', title: '闭环靠5个环节', ...makers.cycle.make(4, false) }, ''), /5个环节/);
    for (const title of ['第七条失败模式', '5 条产线分批上线', '四步回溯定位三类根因', '进一步检查', '四周内建成'])
      assert.ok(parseChapterFigure(checks(title, 4), ''), title);
  });

  it('请求里带上前面各章的图型和图名；连续第三张同图型才要求重选', () => {
    const spec = parseFigureSpec({ type: 'cycle', title: '闭环', ...makers.cycle.make(3, false) });
    const other = parseFigureSpec({ type: 'checks', title: '过关', ...makers.checks.make(2, false) });
    assert.match(figureRequest(2, '标题', ['正文'], '', [], [{ chapter: 1, spec }]), /已经画过：第 1 章 cycle「闭环」/);
    assert.equal(repeatedFigure([{ after: 1, spec }], [{ chapter: 1, spec }]), '');
    assert.equal(repeatedFigure([{ after: 1, spec }], [{ chapter: 1, spec }, { chapter: 2, spec: other }]), '');
    assert.match(repeatedFigure([{ after: 1, spec }], [{ chapter: 1, spec }, { chapter: 2, spec }]), /连续三张都是循环图/);
    // 同一章的两张图也算在内
    assert.match(repeatedFigure([{ after: 1, spec }, { after: 3, spec }], [{ chapter: 1, spec }]), /连续三张/);
  });

  it('图的位置：不隔开小标题、引出语和列表', () => {
    const ps = ['开头', '### 小节', '分三步：', '1. 甲', '2. 乙', '收尾', '#### 末节\n正文'];
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((n) => settleAfter(n, ps)), [0, 1, 5, 5, 5, 5, 6, 7]);
    assert.deepEqual([1, 2, 3].map((n) => settleAfter(n, ['分两段：', '### 总览', '**阶段一**', '正文'])), [1, 2, 4]);
  });

  it('一章多图：位置不对、挨在一起、超过两张先退回；改过一次后保住能用的', () => {
    const back = '做完之后回到开头，形成循环。';
    const ps = [back, '### 小节', '乙段', '丙段'];
    const diagram = { type: 'cycle', title: '闭环', back, ...makers.cycle.make(3, false) };
    const parse = (figures: unknown[], final = false) => parseChapterFigures({ figures }, ps, '', final).map((x) => x.after);
    assert.deepEqual(parse([{ after: 3, diagram }, { after: '0', diagram }]), [0, 3]);
    assert.deepEqual(parse([]), []);
    // 漏写 type、字段放在外层、多包一层图型名，都认
    const { type, ...bare } = diagram;
    assert.deepEqual(parse([{ after: 1, diagram: bare }, { after: 3, ...diagram }]), [1, 3]);
    assert.deepEqual(parse([{ after: 1, diagram: { [type]: bare } }]), [1]);
    assert.throws(() => parse([{ after: 9, diagram }]), /第 1 张图：after 应为 0–4/);
    // 段号照抄了提示里的方括号
    assert.deepEqual(parse([{ after: '[2]', diagram }]), parse([{ after: 2, diagram }]));
    assert.throws(() => parse([{ after: '第2段', diagram }]), /after 应为/);
    assert.throws(() => parse([{ diagram }]), /after 应为/);
    assert.throws(() => parse([{ after: 3, diagram }, { after: 2, diagram }]), /挨在一起/);
    assert.throws(() => parse([1, 2, 3].map(() => ({ after: 1, diagram }))), /最多 2 张/);
    assert.deepEqual(parse([{ after: 9, diagram }], true), [4]);
    assert.deepEqual(parse([{ after: 1, diagram }, { after: 3, diagram: { type: 'pie' } }], true), [1]);
    assert.throws(() => parse([{ after: 1, diagram: {} }], true), /第 1 张图/);
  });
});

it('聊天显示：文字超长时截断并照常画出；默认仍报错，让模型缩短', () => {
  const words = '说明'.repeat(60);
  const checks = { type: 'checks', title: '检查', checks: [{ title: '一', detail: words, fail: '退回' }, { title: '二', detail: '', fail: '停线' }], result: '放行' };
  const relation = { type: 'relation', title: '关系', zones: [{ id: 'z', title: '区', nodes: [{ id: 'a', title: '甲', detail: words }, { id: 'b', title: '乙' }] }], edges: [{ from: 'a', to: 'b' }] };
  for (const spec of [checks, relation]) {
    assert.throws(() => figureToSvg(spec), /请缩短/);
    assert.match(figureToSvg(spec, '', true), /…/);
  }
});

it('逐项检查：个别步骤可以不写不通过去向，全都不写时拒绝', () => {
  const spec = (fails: string[]) => ({ type: 'checks', title: '退货', checks: fails.map((fail, i) => ({ title: `第${i}步`, fail })), result: '归档' });
  const svg = figureToSvg(parseFigureSpec(spec(['驳回', ''])));
  assert.equal(svg.match(/不通过/g)?.length, 1);
  assert.throws(() => parseFigureSpec(spec(['', ''])), /./);
});

it('逐项检查：把待办清单画成关卡、用“无”填空的退回，提示换图型', () => {
  const spec = (fails: string[]) => ({ type: 'checks', title: '收尾', checks: fails.map((fail, i) => ({ title: `第${i}项`, fail })), result: '归档' });
  // 真实出现过：七项里三项写“无”，图上画成“不通过 → 无”
  assert.throws(() => parseFigureSpec(spec(['无', '无', '无', '补材料', '找部门确认', '留到下阶段', '下周再办'])), /只有 4 项写了 fail.*compare/);
  assert.throws(() => parseFigureSpec(spec(['无', '不适用', '—'])), /至少要有一项/);
  assert.equal(figureToSvg(parseFigureSpec(spec(['退回', '无', '停线', '报警']))).match(/不通过/g)?.length, 3);
});

it('新图型的输入检查：横道自相重叠、旁路中间没有隔步的退回；横道图固定注明只是示意', () => {
  assert.match(errorsOf({ type: 'parallel', lanes: [{ title: '甲', bars: [{ from: 1, to: 3 }, { from: 2, to: 4 }] }, { title: '乙', bars: [{ from: 1, to: 9 }] }] }), /互相重叠[^]*1–8 的整数/);
  const route = [{ title: '班组' }, { title: '车间' }, { title: '厂部' }];
  assert.match(errorsOf({ type: 'bypass', route, detour: { from: 1, to: 2, title: '直报' } }), /中间至少隔一步/);
  assert.match(figureToSvg({ type: 'parallel', lanes: [{ title: '甲', bars: [{ from: 1, to: 2 }] }, { title: '乙', bars: [{ from: 2, to: 3 }] }] }), /不代表实际时长/);
  // 旁路的线从起点框右边出去、到终点框右边进来，不碰中间的框
  const svg = figureToSvg({ type: 'bypass', title: '图', route: [...route, { title: '总部' }], detour: { from: 1, to: 4, title: '直报' } });
  const [, x1, y1, x2, y2] = /d="M([\d.]+) ([\d.]+)L([\d.]+) [\d.]+L[\d.]+ ([\d.]+)L[\d.]+ [\d.]+" fill="none" stroke="#2563eb"/.exec(svg)!.map(Number);
  const boxes = contentBoxesOf(svg);
  assert.ok(x2 > x1 && y1 < boxes[1][1] && y2 > boxes[2][1] + boxes[2][3]);
});
const contentBoxesOf = (svg: string): number[][] => [...svg.matchAll(/<rect x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="8"/g)].map((m) => m.slice(1).map(Number));
