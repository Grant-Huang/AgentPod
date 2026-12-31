/** 章节配图的代码把关：行列对调、连线太乱、重画正文的表、编出来的内容、核对结论的分级。只测判断，不涉及画图质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { figureCheckRequest, parseFigureCheck } from '../server/exec/acceptance.ts';
import { addHedges, figureRequest, figureSvg, parseChapterFigures, stepsHtml, unfamiliar } from '../server/exec/chapterFigure.ts';
import { visualLength, wrap } from '../src/shared/diagramLayout.ts';
import { layoutFigure, parseFigureSpec } from '../src/shared/figureLayout.ts';

const table = (columns: string[], rows: [string, string[]][]) => ({ type: 'compare', title: '图名', columns, rows: rows.map(([title, cells]) => ({ title, cells })) });
const place = (diagram: unknown, paragraphs: string[]) => parseChapterFigures({ figures: [{ after: 1, diagram }] }, paragraphs, '');

it('比较对象有 5 个时行列对调，内容一字不改；格数不齐的仍报错', () => {
  const names = ['甲泵', '乙泵', '丙泵', '丁泵', '戊泵'];
  const spec: any = parseFigureSpec(table(names, [['特点', ['一', '二', '三', '四', '五']], ['前提', ['六', '七', '八', '九', '十']]]));
  assert.deepEqual(spec.columns, ['特点', '前提']);
  assert.deepEqual(spec.rows[4], { title: '戊泵', cells: ['五', '十'] });
  assert.ok(figureSvg(spec, 'x-').includes('戊泵'));
  assert.throws(() => parseFigureSpec(table(names, [['特点', ['一']], ['前提', ['六', '七', '八', '九', '十']]])), /columns/);
});

it('一个起点分到五项再汇到一处的关系图退回，请改用对照表；三项的照常', () => {
  const fan = (n: number) => {
    const mid = Array.from({ length: n }, (_, i) => ({ id: 'm' + i, title: '方向' + '甲乙丙丁戊'[i], detail: '' }));
    return { type: 'relation', title: '几个方向', zones: [{ id: 'a', title: '起点', nodes: [{ id: 's', title: '线性表达' }] }, { id: 'b', title: '方向', nodes: mid }, { id: 'c', title: '终点', nodes: [{ id: 'e', title: '形成思想' }] }],
      edges: mid.flatMap((m) => [{ from: 's', to: m.id }, { from: m.id, to: 'e' }]) };
  };
  const text = ['线性表达有方向甲、方向乙、方向丙、方向丁、方向戊，最后形成思想。'];
  assert.throws(() => place(fan(5), text), /改用 compare/);
  assert.equal(place(fan(3), text).length, 1);
});

it('正文已有的表不再画一遍；换了内容的对照照常', () => {
  const text = ['| 部件 | 处理 |\n|---|---|\n| 密封圈 | 更换 |\n| 轴承 | 检查 |\n| 散热片 | 清灰 |', '定期保养先看油位再看温度，临时保养先停机再查声音。'];
  assert.throws(() => place(table(['部件', '处理'], [['密封圈', ['密封圈', '更换']], ['轴承', ['轴承', '检查']], ['散热片', ['散热片', '清灰']]]), text), /已经有这张表/);
  assert.equal(place(table(['定期保养', '临时保养'], [['先做', ['先看油位', '先停机']], ['再做', ['再看温度', '再查声音']]]), text).length, 1);
});

it('正文只说应当不同，图里逐格编出来的退回；个别找不到的交给核对', () => {
  const text = ['面对不同听众，信息的选择、组织结构、术语和呈现方式都应当不同。'];
  const made = table(['工程师', '管理者'], [['信息选择', ['接口性能指标', '成本收益周期']], ['术语', ['保留缩写代码', '换成日常比喻']], ['呈现方式', ['架构图加日志', '一页结论摘要']]]);
  assert.throws(() => place(made, text), /正文里找不到/);
  const spec = parseFigureSpec(made);
  const ask = figureCheckRequest([spec], text, '', { note: '不写各类听众关注什么', strange: unfamiliar(spec, text[0]) });
  assert.match(ask, /接口性能指标/);
  assert.match(ask, /不写各类听众关注什么/);
  assert.match(figureRequest(7, '听众', text, '', [], [], '', { note: '不写各类听众关注什么', most: 1 }), /必须照做[^\n]*：不写各类听众关注什么/);
});

it('核对说正文没有写、或把“理论上”画成确定的，标成 minor 也按不合格算；措辞出入仍可用', () => {
  const check = (type: string, text: string) => parseFigureCheck({ problems: [{ type, text }] });
  assert.ok(check('invented', '图里多了例子').wrong);
  assert.ok(check('minor', '图里写工程师看接口，正文没有提到').wrong);
  assert.ok(check('minor', '正文是理论上可行，图里写成确定可行').wrong);
  assert.ok(check('minor', '图名用词正文没有写').minor);
  assert.ok(check('minor', '「先听完」缩写成「听完」').minor);
});

it('步骤图的说明文字再长也能净化通过，框里的字不截', () => {
  const items = Array.from({ length: 9 }, (_, i) => '第' + '一二三四五六七八九'[i] + '项' + '说明文字很长'.repeat(14));
  const html = stepsHtml(items, '1', true);
  assert.ok(/aria-label="([^"]*)"/.exec(html)![1].length <= 201);
  assert.ok(html.includes('第九项'));
});

const papers = ['Think Before You Speak', 'Mind-Paced Speaking', 'Can Models Think While Speaking', 'Thinking While Listening', 'Latent Speech Reasoning'];
it('五篇英文论文名做行名放得下：字数按显示宽度算，文字不出画布、首列不压到单元格', () => {
  assert.equal(visualLength('Think Before You Speak'), 11);
  assert.equal(visualLength('先想后说'), 4);
  const cells = ['先生成完整思考再开口', '边说边想，按节奏穿插'];
  const svg = figureSvg(parseFigureSpec(table(['做法', '代价'], papers.map((x) => [x, cells]))), 'p-');
  const width = Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)![1]);
  assert.ok(width <= 864, '图宽 ' + width);
  // 每行文字按估算宽度不越过下一列的起点
  const texts = [...svg.matchAll(/<text\b([^>]*)>(.*?)<\/text>/g)].filter((m) => !m[1].includes('middle')).flatMap((m) => [...m[2].matchAll(/<tspan\b([^>]*)>([^<]*)/g)].map((t) => ({ x: Number(/\bx="([-\d.]+)"/.exec(t[1] + m[1])![1]), text: t[2] })).concat(/<tspan/.test(m[2]) ? [] : [{ x: Number(/\bx="([-\d.]+)"/.exec(m[1])![1]), text: m[2] }]));
  const starts = [...new Set(texts.map((t) => t.x))].sort((a, b) => a - b);
  for (const t of texts) {
    const next = starts.find((x) => x > t.x + 40) ?? width;
    assert.ok(t.x + visualLength(t.text) * 16 * 1.06 <= next + 8, t.text + ' 越界');
  }
  // 五个对象写成列也行，自动对调
  assert.equal((parseFigureSpec(table(papers, [['做法', papers.map(() => cells[0])], ['代价', papers.map(() => cells[1])]])) as any).rows.length, 5);
});

it('名称仍然太长时，把正文小标题里的短说法告诉模型', () => {
  const text = ['### 一、先想后说（Think Before You Speak）\n先生成思考。', '### 二、边想边说：按节奏穿插\n边说边想。'];
  assert.throws(() => place(table(['做法', '代价'], [['一篇名字特别长长到无论怎么折行都放不进首列的论文全名', ['先生成思考', '慢']], ['乙', ['边说边想', '快']]]), text), /请缩短。可以换成[^]*先想后说、边想边说/);
});

it('图里谈稿子或资料的话退回；同样字眼的真内容不误伤', () => {
  const text = ['先看油位，再看温度。资料中心负责归档，正文字号用十八，保养要按本章程办理。'];
  const say = (column: string) => place(table([column, '做法'], [['先', ['先看油位', '先看油位']], ['后', ['再看温度', '再看温度']]]), text);
  for (const bad of ['正文举的例子', '正文里的例子', '本章内容', '资料中的说法']) assert.throws(() => say(bad), /谈稿子或资料/, bad);
  for (const good of ['正文字号', '资料中心', '本章程']) assert.equal(say(good).length, 1, good);
});

it('多给一张时取前两张合格的；两行内容几乎一样的退回', () => {
  const text = ['定期保养先看油位再看温度。', '临时保养先停机再查声音。', '大修要拆开主轴逐件测量。', '大修之后还要试运行一天。'];
  const one = (a: string, b: string) => table(['先做', '再做'], [['甲类', [a, b]], ['乙类', ['先停机', '再查声音']]]);
  const three = { figures: [{ after: 1, diagram: one('先看油位', '再看温度') }, { after: 2, diagram: { type: '不存在' } }, { after: 3, diagram: one('拆开主轴', '逐件测量') }] };
  assert.equal(parseChapterFigures(three, text, '').length, 2);
  assert.throws(() => parseChapterFigures({ figures: three.figures.slice(0, 2) }, text, ''), /第 2 张图/);
  const twin = table(['定期', '临时'], [['风险', ['先看油位再看温度', '先停机再查声音']], ['后果', ['先看油位再看温度', '先停机再查声音']]]);
  assert.throws(() => place(twin, text), /几乎一样/);
});

it('只丢了限定的由代码补上；借机改内容、正文没有的限定、对不上位置的不收', () => {
  const chapter = '边说边想理论上能缩短等待，先停机再查声音一共 3 步，换油能延长寿命。';
  const figures = [{ after: 1, spec: parseFigureSpec(table(['做法', '结果'], [['甲', ['边说边想', '能缩短等待']], ['乙', ['先停机', '再查声音']]])) }];
  const go = (old: string, next: string) => addHedges(figures, [{ old, next, text: '丢了限定' }], chapter);
  const ok = go('能缩短等待', '理论上能缩短等待');
  assert.equal(ok.failed.length, 0);
  assert.ok(JSON.stringify(ok.figures).includes('理论上能缩短等待'));
  assert.ok(!JSON.stringify(figures).includes('理论上'), '不改原来的图');
  for (const [old, next] of [['能缩短等待', '可能缩短等待'], ['能缩短等待', '理论上换油延长寿命'], ['没有这一格', '理论上没有这一格'], ['能缩短等待', '能缩短等待吧']]) assert.equal(go(old, next).failed.length, 1, next);
  const parsed = parseFigureCheck({ problems: [{ type: 'certainty', text: '丢了限定', old: '能缩短等待', new: '理论上能缩短等待' }, { type: 'certainty', text: '推测画成确定' }] });
  assert.equal(parsed.hedges.length, 1);
  assert.equal(parsed.wrong, '推测画成确定', '没给改法的仍要重画');
});

it('空格子先退回，最后一次由代码去掉那一行；阶段图的假条件、重名，不回流的反馈线都不放', () => {
  const text = ['先收集再整理，整理完成后才能进入评审。早期靠口头传递，后来靠文字保存。评审结果退回整理。', '甲法快，乙法稳，丙法省。'];
  const blank = table(['快慢', '稳定'], [['甲法', ['快', '一般']], ['乙法', ['慢', '稳']], ['丙法', ['省', '']]]);
  assert.throws(() => place(blank, text), /空格子/);
  const last = parseChapterFigures({ figures: [{ after: 1, diagram: blank }] }, text, '', true);
  assert.deepEqual((last[0].spec as { rows: { title: string }[] }).rows.map((r) => r.title), ['甲法', '乙法']);
  const stages = (...list: [string, string, string][]) => ({ type: 'timeline', title: '推进', stages: list.map(([title, time, gate]) => ({ title, time, points: ['说明'], gate })) });
  const [ok] = place(stages(['收集', '', '整理完成后才能评审'], ['整理', '', '让内容更清楚好懂'], ['评审', '', '整理完成后才能评审']), text);
  assert.deepEqual((ok.spec as { stages: { gate: string }[] }).stages.map((s) => s.gate), ['整理完成后才能评审', '', ''], '写效果的、最后一个阶段的都去掉');
  assert.throws(() => place(stages(['口头', '早期', ''], ['文字', '早期', '']), text), /都写「早期」/);
  const flow = (edges: [string, string, string][]) => ({ type: 'relation', title: '关系', zones: [{ id: 'a', title: '前', nodes: [{ id: 'n1', title: '收集' }, { id: 'n2', title: '整理' }] }, { id: 'b', title: '后', nodes: [{ id: 'n3', title: '评审' }] }], edges: edges.map(([from, to, kind]) => ({ from, to, label: '', kind })) });
  assert.throws(() => place(flow([['n1', 'n2', 'main'], ['n3', 'n1', 'feedback']]), text), /不是结果回到前面的环节/);
  const loop: [string, string, string][] = [['n1', 'n2', 'main'], ['n2', 'n3', 'main'], ['n3', 'n2', 'feedback']];
  assert.equal(place(flow(loop), text).length, 1);
  const contrast = flow(loop);
  contrast.edges[2].label = '机制完全不同';
  assert.throws(() => place(contrast, text), /不是结果回到前面的环节/, '绕得回去但说的是差别');
});

it('英文行名不从单词中间断开，短括号不拆成两行', () => {
  const svg = layoutFigure(parseFigureSpec(table(['做法', '结果'], [['Asynchronous', ['边听边想', '更快']], ['Think Aloud', ['先说出来', '更稳']]])));
  assert.match(svg, />Asynchronous</);
  assert.deepEqual(wrap('古老基础设施（慢系统）', 14, 130), ['古老基础设施', '（慢系统）']);
});
