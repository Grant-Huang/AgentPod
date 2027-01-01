/** 章节配图的代码把关：行列对调、连线太乱、重画正文的表、编出来的内容、核对结论的分级。只测判断，不涉及画图质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { danglingCell, tidyCell, countProblem } from '../server/exec/figureRepair.ts';
import { lostHedge, UNSAID } from '../server/exec/figureEvidence.ts';
import { figureRequest, figureSvg, parseChapterFigures, stepsHtml } from '../server/exec/chapterFigure.ts';
import { crowded, longTexts, parseShorter, parseVerdicts, plainRaw, reviewRequest, settleFigure, takeDrafts, withShorter, type FigureVerdict } from '../server/exec/figureReview.ts';
import { visualLength, wrap } from '../src/shared/diagramLayout.ts';
import { countMismatches } from '../server/exec/sourceFidelity.ts';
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
  const ask = reviewRequest('第 7 章', [{ after: 1, raw: made }], text, '', '不写各类听众关注什么');
  assert.match(ask, /接口性能指标/);
  assert.match(ask, /不写各类听众关注什么/);
  assert.match(figureRequest(7, '听众', text, '', [], [], '', { note: '不写各类听众关注什么', most: 1 }), /必须照做[^\n]*：不写各类听众关注什么/);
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

it('阶段图的假条件、重名，不回流的反馈线都不放', () => {
  const text = ['先收集再整理，整理完成后才能进入评审。早期靠口头传递，后来靠文字保存。评审结果退回整理。', '甲法快，乙法稳，丙法省。'];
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

it('对照表里正文没说的格子写“正文未说明”；空得多的行和列去掉，撑不起一张表的退回；副标题不再说“每个都有”', () => {
  const text = ['甲法快但不稳，乙法稳但慢，丙法省钱，适合小厂。甲法适合急件，乙法适合大厂。'];
  const go = (rows: [string, string[]][], subtitle = '') => (place({ ...table(['快慢', '适合谁', '边界'], rows), subtitle }, text)[0].spec as { columns: string[]; rows: { title: string; cells: string[] }[]; subtitle: string });
  const kept = go([['甲法', ['快但不稳', '适合急件', '不稳']], ['乙法', ['稳但慢', '适合大厂', '正文未提及']], ['丙法', ['', '适合小厂', '省钱']]], '每个做法都有适用条件');
  assert.deepEqual(kept.rows.map((r) => r.cells), [['快但不稳', '适合急件', '不稳'], ['稳但慢', '适合大厂', UNSAID], [UNSAID, '适合小厂', '省钱']]);
  assert.equal(kept.subtitle, '');
  const cut = go([['甲法', ['快但不稳', '适合急件', '—']], ['乙法', ['稳但慢', '适合大厂', '']], ['丙法', ['', '适合小厂', '']]]);
  assert.deepEqual([cut.columns, cut.rows.map((r) => r.title)], [['快慢', '适合谁'], ['甲法', '乙法']], '丙法空了大半，边界整列没说');
  assert.throws(() => go([['甲法', ['快但不稳', '', '']], ['乙法', ['稳但慢', '', '']]]), /撑不起一张表/);
  assert.equal(go([['甲法', ['快但不稳', '适合急件', '无']], ['乙法', ['稳但慢', '适合大厂', '没有']]]).rows[0].cells[2], '无', '“无”可能是真内容');
});

it('循环图要抄出正文里回到第一步的原句；并列的两种情形画成循环的退回', () => {
  const cycle = (back?: string) => ({ type: 'cycle', title: '改进', steps: [{ title: '记录问题' }, { title: '分析原因' }, { title: '调整做法' }], ...(back === undefined ? {} : { back }) });
  const loop = ['先记录问题，再分析原因，然后调整做法。调整之后重新记录问题，看看有没有变好。'];
  assert.equal(place(cycle('调整之后重新记录问题，看看有没有变好。'), loop).length, 1);
  assert.throws(() => place(cycle(), loop), /现在没有写/);
  assert.throws(() => place(cycle('调整之后又回到记录问题，周而复始。'), loop), /在正文里找不到/, '编的原句');
  const either = ['卡住时先记录问题，再分析原因。需要安静时调整做法，不再说话，回到自己的房间。'];
  assert.throws(() => place(cycle('需要安静时调整做法，不再说话，回到自己的房间。'), either), /没有说回到「记录问题」/);
});

it('图名说“每个都有”时，表里有没说的格子就退回；普通图名不查', () => {
  const text = ['甲法快但不稳，乙法稳但慢，丙法省钱。甲法适合急件，乙法适合大厂。'];
  const spec = (title: string, last: string) => ({ ...table(['快慢', '适合谁'], [['甲法', ['快但不稳', '适合急件']], ['乙法', ['稳但慢', '适合大厂']], ['丙法', ['省钱', last]]]), title });
  assert.throws(() => place(spec('每种做法都有适合的人', ''), text), /图名说「每种做法都有适合的人」/);
  assert.equal(place(spec('三种做法对照', ''), text).length, 1);
});

it('“第五个方向”“第五类”是序号，不与后面的表格行数比；真的总数不符照报', () => {
  const list = '\n\n| 名称 | 说明 |\n|---|---|\n' + ['一', '二', '三'].map((x) => '| ' + x + ' | 说明 |').join('\n');
  assert.deepEqual(countMismatches('下面看第五个方向，它的做法见表：' + list), []);
  assert.deepEqual(countMismatches('第五类做法见下表：' + list), []);
  assert.equal(countMismatches('以下五种做法见表：' + list).length, 1);
});

it('引出表格的是最后一句；段中“分成两个阶段”说的是别的事，不与表格行数比', () => {
  const list = '\n\n| 名称 | 说明 |\n|---|---|\n' + ['一', '二', '三'].map((x) => '| ' + x + ' | 说明 |').join('\n');
  assert.deepEqual(countMismatches('第五个方向需要分成两个阶段：先准备，然后生成。两种做法的区别见下表：'.replace('两种做法的', '') + list), []);
  assert.equal(countMismatches('先说背景。以下五种做法见表：' + list).length, 1);
});

it('有空格子的行去掉后仍撑得起时，成品里不写“正文未说明”；各格几乎一样的行也去掉', () => {
  const text = ['甲快，乙慢，甲不稳，乙稳定，甲费用高，乙费用低，两种做法都要专人值守。'];
  const spec = place(table(['甲', '乙'], [['快慢', ['快', '慢']], ['稳定', ['不稳', '稳定']], ['费用', ['费用高', '费用低']], ['边界', ['', '慢']], ['值守', ['都要专人值守', '都要专人值守']]]), text)[0].spec as any;
  assert.deepEqual(spec.rows.map((r: any) => r.title), ['快慢', '稳定', '费用']);
});

it('图名的数量说的是列时，去掉有空格子的行不算数量不对；说的是行时不能去', () => {
  const body = ['论文甲研究提速，用双流办法。', '论文乙研究纠错，用回看办法。', '论文丙研究省电，用裁剪办法，规模较小。'];
  const table = (title: string, columns: string[], rows: [string, string[]][]) => ({ type: 'compare', title, columns, rows: rows.map(([t, cells]) => ({ title: t, cells, sources: cells.map((_, i) => body[i] ?? '') })) });
  const draw = (d: any) => parseChapterFigures({ figures: [{ after: 1, diagram: d }] }, body, '')[0].spec as any;
  const out = draw(table('三项研究各解决什么', ['论文甲', '论文乙', '论文丙'], [['目标', ['提速', '纠错', '省电']], ['办法', ['双流办法', '回看办法', '裁剪办法']], ['规模', ['正文未说明', '正文未说明', '规模较小']]]));
  assert.deepEqual(out.rows.map((r: any) => r.title), ['目标', '办法']);
  assert.doesNotMatch(JSON.stringify(out), /正文未说明/);
  // 三说的是行：少了一种泵就对不上，也不把空格子露出来
  const pumps = { type: 'compare', title: '三种泵怎么选', columns: ['用途', '功率', '噪声'], rows: [['甲泵', ['输水', '大', '高']], ['乙泵', ['输油', '小', '低']], ['丙泵', ['正文未说明', '正文未说明', '正文未说明']]].map(([title, cells]) => ({ title, cells })) };
  assert.throws(() => parseChapterFigures({ figures: [{ after: 1, diagram: pumps }] }, ['甲泵输水，功率大，噪声高。乙泵输油，功率小，噪声低。丙泵停产。'], ''), /正文没说|撑不起/);
});

const cellBody = ['甲方案先听完再回答。它适合正式场合。', '乙方案边听边想。旧的联想可能干扰当前的判断。'];

it('漏了“可能”由代码逐格比对，抄原句时漏掉的也查得出；限定的是别的分句时不算', () => {
  assert.equal(lostHedge('联想干扰当前判断', '旧的联想干扰当前的判断', cellBody)?.word, '可能');
  assert.equal(lostHedge('联想可能干扰判断', '旧的联想可能干扰当前的判断', cellBody), undefined);
  assert.equal(lostHedge('边听边想', '乙方案边听边想', ['乙方案边听边想，听的人可能走神']), undefined);
  assert.equal(lostHedge('两者同时成立', '两者不可能同时成立', ['两者不可能同时成立']), undefined);
});

it('指代不清、半句话的格子挑得出来；“这类”“其他”“它山之石”“又快又准”不误拦', () => {
  for (const x of ['它与前者不同', '又沿着线索往下', '但开口较慢', '先听完，']) assert.ok(danglingCell(x), x);
  for (const x of ['这类做法较慢', '其他场合', '它山之石', '又快又准', '并行处理', '先听完再回答']) assert.ok(!danglingCell(x), x);
  assert.equal(tidyCell('这解释了延迟的来源'), '解释了延迟的来源');
  assert.equal(tidyCell('它与前者不同'), '它与前者不同');
});

const flowBody = ['质检结果先交给计划员。计划员再调整排产计划。排产计划约束采购数量。', '采购数量影响库存水位。它也决定仓库要不要加班。'];
const flow = (edges: any[], over = {}) => ({ type: 'relation', title: '质检结果怎样传到库存', zones: [{ id: 'a', title: '前', nodes: [{ id: 'q', title: '质检结果' }, { id: 'p', title: '排产计划' }] }, { id: 'b', title: '后', nodes: [{ id: 'c', title: '采购数量' }, { id: 's', title: '库存水位' }] }], edges, ...over });
const link = (from: string, to: string, source: string) => ({ from, to, label: '', kind: 'main', source, means: '前者影响后者' });
const good = [link('q', 'p', '质检结果先交给计划员……计划员再调整排产计划'), link('p', 'c', '排产计划约束采购数量'), link('c', 's', '采购数量影响库存水位')];
const verdict = (over: Partial<FigureVerdict> = {}): FigureVerdict => ({ verdict: 'ok', problems: [], links: good, back: '', ...over });

it('核对请求带上代码查到的问题、用户意见和段落编号；关系图要交每条连线的原句', () => {
  const raw = flow(good, { title: '五个环节' });
  const ask = reviewRequest('讲座1', [{ after: 2, raw }], flowBody, '', '线不要绕');
  assert.match(ask, /代码查到：「五个」和图里的数量对不上/);
  assert.match(ask, /用户对图的意见，没照做的要改：线不要绕/);
  assert.match(ask, /\[2\] 采购数量影响库存水位/);
  assert.match(ask, /每条连线各一条/);
  assert.doesNotMatch(ask, /框内说明/);
  assert.match(ask, /正文说每一处都有的，图里只标在其中一处/);
  assert.match(ask, /连线文字 16/, '改图时要知道字数上限');
  const wrong = flow([link('q', 's', '排产计划约束采购数量')]);
  assert.match(reviewRequest('讲座1', [{ after: 2, raw: wrong }], flowBody, ''), /「质检结果」→「库存水位」附的原句没有提到/);
});

it('核对结论：说了有错却没给改好的图、漏了某一张的，都不放；没写 figures 的重来', () => {
  const one = (x: object) => parseVerdicts({ figures: [{ figure: 1, ...x }] }, 1)[0].verdict;
  assert.equal(one({ verdict: 'ok', problems: [] }), 'ok');
  assert.equal(one({ verdict: 'ok', problems: [{ text: '标反了', source: '甲先' }] }), 'drop');
  assert.equal(one({ verdict: 'fixed' }), 'drop');
  assert.equal(one({ verdict: 'fixed', problems: [], diagram: flow(good) }), 'fixed');
  assert.deepEqual(parseVerdicts({ figures: [{ figure: 2, verdict: 'ok' }] }, 2).map((x) => x.verdict), ['drop', 'ok']);
  assert.throws(() => parseVerdicts({}, 1), /figures/);
  assert.equal(takeDrafts({ figures: [{ after: '[1]', diagram: flow(good) }, { diagram: flow(good) }, { diagram: flow(good) }] }, 2, flowBody).map((x) => x.after).join(), '1,2');
});

it('连线没有正文原句的去掉，剩下孤立的框就不放；用“它”指代的原句照认', () => {
  const go = (links: any[], raw = flow(good)) => settleFigure({ after: 1, raw }, verdict({ links }), flowBody, '');
  assert.equal((go(good).figure!.spec as any).edges.length, 3);
  assert.ok(go([...good.slice(0, 2), link('c', 's', '它也决定仓库要不要加班')]).figure, '说不说得清由核对判断，代码只查原句在不在');
  const lost = go(good.slice(0, 2));
  assert.equal(lost.figure, undefined);
  assert.match(lost.why, /「库存水位」没有任何连线/);
  assert.match(lost.notes.join(), /去掉连线「采购数量」→「库存水位」：没有给出正文原句/);
  const vague = go([...good.slice(0, 2), { ...good[2], means: '' }]);
  assert.match(vague.notes.join(), /核对说不出原句怎样支持它/);
  const extra = [...good, link('q', 's', '质检结果直接决定库存水位')];
  const cut = go(extra, flow(extra));
  assert.equal((cut.figure!.spec as any).edges.length, 3, '多画的一条去掉，其余照用');
  assert.match(cut.notes.join(), /给的原句正文里没有/);
});

it('核对改好的图照用，并写明改了什么；改稿带进新数字、丢了限定的不放', () => {
  const body = ['甲方案先听完再回答，可能错过插话时机。乙方案边听边想，开口更早。'];
  const compare = (cell: string) => ({ type: 'compare', title: '两种方案的差别', columns: ['甲方案', '乙方案'], rows: [{ title: '做法', cells: ['先听完再回答', '边听边想'] }, { title: '结果', cells: [cell, '开口更早'], sources: ['甲方案先听完再回答，可能错过插话时机', '乙方案边听边想，开口更早'] }] });
  const go = (cell: string) => settleFigure({ after: 1, raw: compare('开口更早') }, verdict({ verdict: 'fixed', problems: ['结果标反了'], raw: compare(cell) }), body, '');
  const ok = go('可能错过插话时机');
  assert.ok(ok.figure);
  assert.match(ok.notes.join(), /核对指出：结果标反了/);
  assert.match(ok.notes.join(), /写上「可能错过插话时机」/);
  assert.match(go('错过插话时机').why, /丢了“可能”/);
  assert.match(go('错过 35 次').why, /35/);
  assert.match(go('但可能错过插话时机').why, /半句话/);
  assert.match(settleFigure({ after: 1, raw: compare('可能错过插话时机') }, verdict({ verdict: 'drop', problems: ['正文撑不起'] }), body, '').why, /不能用/);
});

it('图名说几个就要有几个，正文也这么说不算理由；副标题对不上只去掉副标题', () => {
  const spec = parseFigureSpec(flow(good));
  assert.equal(countProblem('四个环节', spec), '');
  assert.match(countProblem('五个方向', spec), /五个/);
  const body = [...flowBody, '一共有五个环节。'];
  assert.match(settleFigure({ after: 1, raw: flow(good, { title: '五个环节怎样衔接' }) }, verdict(), body, '').why, /五个/);
  const plain = settleFigure({ after: 1, raw: flow(good, { subtitle: '五个环节逐级传递' }) }, verdict(), body, '');
  assert.equal(plain.figure!.spec.subtitle, '');
});

it('循环图要有回到开头的正文原句；没有核对时用画图附的原句', () => {
  const loop = ['先记录问题，再分析原因，然后调整做法。调整之后重新记录问题。'];
  const raw = { type: 'cycle', title: '改进的循环', steps: [{ title: '记录问题' }, { title: '分析原因' }, { title: '调整做法' }] };
  assert.match(settleFigure({ after: 1, raw }, verdict({ links: [] }), loop, '').why, /回到开头/);
  assert.ok(settleFigure({ after: 1, raw }, verdict({ links: [], back: '调整之后重新记录问题' }), loop, '').figure);
  assert.ok(settleFigure({ after: 1, raw: flow(good) }, undefined, flowBody, '').figure, '关系图用自带的 source');
  assert.ok(crowded(1, [{ after: 1, spec: parseFigureSpec(raw) }], ['一', '二']));
  assert.ok(!crowded(2, [{ after: 1, spec: parseFigureSpec(raw) }], ['一', '二']));
});

it('文稿配图：一条链横着放不下文字时改成竖排直连，不从框底绕；共用排版不变', () => {
  const nodes = ['来料检验', '工序加工', '成品装配', '发货交付'].map((title, i) => ({ id: 'n' + i, title }));
  const spec = parseFigureSpec({ type: 'relation', title: '生产链条', zones: [{ id: 'z', title: '生产链条', nodes }], edges: ['合格以后送入', '逐批传递给它', '装箱以后移交'].map((label, i) => ({ from: 'n' + i, to: 'n' + (i + 1), label, kind: 'main' })) });
  const lines = (svg: string) => [...svg.matchAll(/<path d="(M[^"]*)" fill="none"/g)].map((m) => m[1]);
  /** 路径上各点的横坐标都相同 */
  const upright = (x: string) => new Set([...x.matchAll(/([\d.]+) [\d.]+/g)].map((m) => m[1])).size === 1;
  assert.ok(lines(figureSvg(spec, 'c-')).slice(0, 3).every(upright), '三条竖直线');
  assert.ok(lines(layoutFigure(spec)).some((x) => !upright(x)));
});

it('文稿配图：并排的框能直连就直连，没有名字的分区不画底色和边框；桌面蓝图的画法不变', () => {
  const spec = (title: string) => parseFigureSpec({ type: 'relation', title: '交接', zones: [{ id: 'a', title, nodes: [{ id: 'x', title: '质检' }] }, { id: 'b', title, beside: true, nodes: [{ id: 'y', title: '排产' }] }], edges: [{ from: 'x', to: 'y', label: '先交结果', kind: 'main' }] });
  const paths = (svg: string) => [...svg.matchAll(/<path d="(M[^"]*)" fill="none"/g)].map((m) => m[1]);
  const plain = figureSvg(spec(''), 'a-');
  assert.match(paths(plain)[0], /^M\S+ (\S+)L\S+ \1$/, '一条水平直线');
  assert.equal((plain.match(/rx="12"/g) ?? []).length, 0);
  assert.equal(new Set([...plain.matchAll(/rx="8"[^>]*stroke="(#\w+)"/g)].map((m) => m[1])).size, 1, '框线同一种颜色');
  assert.equal((figureSvg(spec('组'), 'b-').match(/rx="12"/g) ?? []).length, 2, '有名字的照画');
  assert.equal((layoutFigure(spec('')).match(/rx="12"/g) ?? []).length, 2, '共用排版不受影响');
});

it('标签超长只删字缩短，其余不动；换字、丢了否定或限定的不收', () => {
  const text = '采购的数量可能会直接影响到仓库里库存的水位高低';
  const raw = flow([good[0], good[1], { ...good[2], label: text }]);
  const long = longTexts(raw);
  assert.deepEqual(long, [{ text, max: 16 }]);
  assert.match(settleFigure({ after: 1, raw }, verdict(), flowBody, '').why, /超过 16 个字/);
  const reply = (x: string) => parseShorter({ items: [{ n: 1, new: x }] }, long).get(text);
  assert.equal(reply('可能直接影响库存水位'), '可能直接影响库存水位');
  for (const x of ['直接影响库存水位', '可能牵动库存', '', text]) assert.equal(reply(x), undefined, x);
  const next = withShorter(raw, new Map([[text, '影响库存水位']]));
  assert.equal(next.edges[2].label, '影响库存水位');
  assert.equal(raw.edges[2].label, text, '原图不动');
  assert.ok(settleFigure({ after: 1, raw: next }, verdict(), flowBody, '').figure);
});

it('关系图的框只留名称；连线文字要照抄原句连同限定，抄不全只留线，落下否定的去掉；没有依据的可选线按普通线画', () => {
  const body = ['质检结果可以调整排产计划。排产计划约束采购数量。', '采购数量不决定库存水位。'];
  const raw = flow([{ ...link('q', 'p', '质检结果可以调整排产计划'), label: '调整' }, { ...link('p', 'c', '排产计划约束采购数量'), label: '约束', kind: 'optional' }, { ...link('c', 's', '采购数量不决定库存水位'), label: '不决定' }]);
  (raw.zones[0].nodes[0] as any).detail = '每天出一次';
  assert.equal(takeDrafts({ figures: [{ after: 1, diagram: raw }] }, 1, body)[0].raw.zones[0].nodes[0].detail, undefined);
  const go = (edges: any[]) => settleFigure({ after: 1, raw: { ...raw, edges } }, verdict({ links: edges }), body, '');
  const done = go(raw.edges);
  const spec = done.figure!.spec as any;
  assert.deepEqual(spec.edges.map((e: any) => [e.label, e.kind]), [['', 'main'], ['约束', 'main'], ['不决定', 'main']]);
  assert.equal(spec.zones[0].nodes[0].detail, '');
  assert.match(done.notes.join('\n'), /不写文字：「调整」[^]*按普通线画/);
  assert.match(done.notes.join('\n'), /的依据：前者影响后者/);
  assert.deepEqual((go([{ ...raw.edges[0], label: '可以调整' }, ...raw.edges.slice(1)]).figure!.spec as any).edges[0].label, '可以调整');
  const reversed = go([...raw.edges.slice(0, 2), { ...raw.edges[2], label: '决定' }]);
  assert.match(reversed.notes.join('\n'), /落下了原句里的否定/);
  assert.match(reversed.why, /没有任何连线/);
});

it('阶段图去掉实验数字，工艺参数照留；时间先后颠倒的不放', () => {
  const body = ['论文甲在 2024 年提出，在测试任务中延迟降到 200 毫秒。论文乙在 2025 年发表。', '保温 30 秒后出炉。'];
  const stages = (times: string[]) => ({ type: 'timeline', title: '两篇的先后', stages: times.map((time, i) => ({ title: '论文' + '甲乙丙'[i], time, points: i ? ['保温 30 秒'] : ['延迟降到 200 毫秒', '先提出'] })) });
  assert.deepEqual(plainRaw(stages(['2024', '2025']), body).stages.map((x: any) => x.points), [['先提出'], ['保温 30 秒']]);
  const go = (times: string[]) => settleFigure({ after: 1, raw: stages(times) }, verdict({ links: [] }), [...body, '2026 年 3 月、2025 年 5 月、2025–2026'], '').why;
  assert.equal(go(['2024', '2025']), '');
  assert.equal(go(['2025', '2025–2026']), '');
  assert.equal(go(['第一周', '第二周']), '');
  assert.match(go(['2025', '2024']), /先后颠倒/);
  assert.match(go(['2024', '2025–2026', '2025']), /先后颠倒/);
  assert.match(go(['2025年5月', '2025年3月']), /先后颠倒/);
});

it('文稿配图：一条直链不管怎么分区都竖排直连；名字留着；有分叉的不受影响', () => {
  const chain = (title: string, extra: any[] = []) => parseFigureSpec({ type: 'relation', title: '两次转换', zones: [['a', 'b'], ['c'], ['d', 'e']].map((ids, z) => ({ id: 'z' + z, title: title && title + z, beside: z === 1, nodes: ids.map((id) => ({ id, title: '环节' + id })) })),
    edges: [...['ab', 'bc', 'cd', 'de'].map((x) => ({ from: x[0], to: x[1], label: '转换成', kind: 'main' })), ...extra] });
  const paths = (svg: string) => [...svg.matchAll(/<path d="(M[^"]*)" fill="none"/g)].map((m) => m[1]).slice(0, 4);
  const upright = (x: string) => new Set([...x.matchAll(/([\d.]+) [\d.]+/g)].map((m) => m[1])).size === 1;
  for (const title of ['', '组']) assert.ok(paths(figureSvg(chain(title), 'k-')).every(upright), title);
  assert.match(figureSvg(chain('组'), 'k-'), /组1/);
  assert.ok(figureSvg(chain('', [{ from: 'a', to: 'e', label: '', kind: 'main' }]), 'k-'));
});

it('表示不等于的连线不留没有字的箭头：换成原句写法，图上没写的补上，原句没说的整条线去掉', () => {
  const body = ['实际顺序并不等于逻辑关系，也不等于讲述顺序。讲述顺序决定听众感受。', '不是天气，而是保养决定了寿命。'];
  const [first, second] = ['实际顺序并不等于逻辑关系', '实际顺序……也不等于讲述顺序'];
  const zones = [{ id: 'z', title: '', nodes: [['a', '实际顺序'], ['b', '逻辑关系'], ['c', '讲述顺序'], ['d', '听众感受']].map(([id, title]) => ({ id, title })) }];
  const go = (label: string, quote = second) => {
    const edges = [{ ...link('a', 'b', first), label: '并不等于' }, { ...link('a', 'c', quote), label }, { ...link('c', 'd', '讲述顺序决定听众感受'), label: '决定' }];
    return settleFigure({ after: 1, raw: { type: 'relation', title: '几种顺序', zones, edges } }, verdict({ links: edges }), body, '');
  };
  const labels = (x: ReturnType<typeof go>) => (x.figure!.spec as any).edges.map((e: any) => e.label);
  assert.deepEqual(labels(go('并不等于')), ['并不等于', '也不等于', '决定']);
  assert.deepEqual(labels(go('')), ['并不等于', '也不等于', '决定'], '原句否定了终点，图上没写');
  const gone = go('并非', '讲述顺序决定听众感受');
  assert.match(gone.notes.join('\n'), /「并非」表示否定，原句里没有这样说/);
  assert.deepEqual(labels(gone), ['并不等于', '决定']);
  // “不是甲，而是乙”里的否定说的不是终点，不补
  const wear = [{ id: 'z', title: '', nodes: [{ id: 'p', title: '保养' }, { id: 'q', title: '寿命' }] }];
  const edges = [{ ...link('p', 'q', body[1]), label: '' }];
  const plain = settleFigure({ after: 2, raw: { type: 'relation', title: '寿命由什么决定', zones: wear, edges } }, verdict({ links: edges }), body, '');
  assert.equal(labels(plain)[0], '');
});

it('连线文字只差“和”“前述”这类字的保留，落下“可能”的仍清空', () => {
  const body = ['质检结果经过理解、加工和重新表达才到排产计划。排产计划可能引入前述六种误差到采购数量。', '采购数量影响库存水位。'];
  const go = (label: string) => {
    const edges = [{ ...link('q', 'p', '质检结果经过理解、加工和重新表达才到排产计划'), label: '理解、加工、重新表达' }, { ...link('p', 'c', '排产计划可能引入前述六种误差到采购数量'), label }, { ...good[2], label: '影响' }];
    return (settleFigure({ after: 1, raw: flow(edges) }, verdict({ links: edges }), body, '').figure!.spec as any).edges.map((e: any) => e.label);
  };
  assert.deepEqual(go('可能引入六种误差'), ['理解、加工、重新表达', '可能引入六种误差', '影响']);
  assert.equal(go('引入六种误差')[1], '');
});
