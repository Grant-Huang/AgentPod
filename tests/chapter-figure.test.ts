/** 章节配图的代码把关：行列对调、连线太乱、重画正文的表、编出来的内容、核对结论的分级。只测判断，不涉及画图质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { figureCheckRequest, parseFigureCheck } from '../server/exec/acceptance.ts';
import { applyCells, cellRequest } from '../server/exec/figureCells.ts';
import { danglingCell, droppedParts, fitSubtitle, tidyCell } from '../server/exec/figureRepair.ts';
import { lostHedge } from '../server/exec/figureEvidence.ts';
import { addHedges, placeHedge, figureRequest, figureSvg, withTitle, mendFigures, parseChapterFigures, stepsHtml, unfamiliar } from '../server/exec/chapterFigure.ts';
import { visualLength, wrap } from '../src/shared/diagramLayout.ts';
import { claimReason, evidenceRequest, figureClaims, inChapter, judgeClaims, parseEvidence, UNSAID } from '../server/exec/figureEvidence.ts';
import { addSuspects, applyEdges, edgeRequest } from '../server/exec/figureEdges.ts';
import { countProblem, countsIn, repairFigure } from '../server/exec/figureRepair.ts';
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
  const spec = parseFigureSpec(made);
  const ask = figureCheckRequest([spec], text, '', { note: '不写各类听众关注什么', strange: unfamiliar(spec, text[0]) });
  assert.match(ask, /接口性能指标/);
  assert.match(ask, /不写各类听众关注什么/);
  assert.match(figureRequest(7, '听众', text, '', [], [], '', { note: '不写各类听众关注什么', most: 1 }), /必须照做[^\n]*：不写各类听众关注什么/);
});

it('核对说正文没有写、或把“理论上”画成确定的，标成 minor 也按不合格算；措辞出入仍可用', () => {
  const check = (type: string, text: string) => parseFigureCheck({ problems: [{ type, text }] });
  assert.ok(check('invented', '图里多了例子').wrong.length);
  assert.ok(check('minor', '图里写工程师看接口，正文没有提到').wrong.length);
  assert.ok(check('minor', '正文是理论上可行，图里写成确定可行').wrong.length);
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
  assert.deepEqual(parsed.wrong.map((x) => x.text), ['推测画成确定'], '没给改法的仍要重画');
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

it('核对图时逐格、逐条连线要正文依据，由代码查依据在不在正文里', () => {
  const chapter = ['甲方案先听完再回答，延迟较高。', '乙方案把思考放到后台，边说边想。'];
  const relation = parseFigureSpec({ type: 'relation', title: '关系', subtitle: '两种方案', zones: [{ id: 'a', title: '前', nodes: [{ id: 'n1', title: '听完', detail: '延迟较高' }] }, { id: 'b', title: '后', nodes: [{ id: 'n2', title: '回答' }] }], edges: [{ from: 'n1', to: 'n2', label: '然后', kind: 'main' }] });
  const claims = figureClaims([parseFigureSpec(table(['甲', '乙'], [['延迟', ['较高', UNSAID]], ['边界', ['先听完再回答', '边说边想']]])), relation]);
  assert.deepEqual(claims.map((x) => [x.figure, x.kind, x.text]), [
    [0, 'text', '「延迟」×「甲」这一格：较高'], [0, 'blank', '「延迟」×「乙」这一格：' + UNSAID], [0, 'text', '「边界」×「甲」这一格：先听完再回答'], [0, 'text', '「边界」×「乙」这一格：边说边想'],
    [1, 'subtitle', '副标题：两种方案'], [1, 'text', '「听完」：延迟较高'], [1, 'text', '连线「听完」→「回答」'], [1, 'text', '连线「听完」→「回答」上的说明：然后'],
  ]);
  assert.match(figureCheckRequest([relation], chapter, ''), /3\. 图 1 连线「听完」→「回答」/);
  const given = parseEvidence({ checks: [
    { id: 1, source: '甲方案先听完再回答，延迟较高', verdict: 'yes' }, { id: 2, source: '', verdict: 'yes' },
    { id: 3, source: '甲方案先听完再回答', verdict: 'no' }, { id: 4, source: '乙方案明确写了适用边界', verdict: 'yes' },
    { id: 5, source: '甲方案先听完再回答……乙方案把思考放到后台', verdict: 'yes' }, { id: 6, source: '甲方案先听完再回答，延迟较高。', verdict: 'yes' },
  ] })!;
  const { wrong, unsure } = judgeClaims(claims, given, chapter);
  assert.deepEqual(wrong.map((x) => x.id), [3], '原句是真的，但说的不是边界');
  assert.deepEqual(unsure.map((x) => x.id), [4, 7, 8], '依据是编的，或没有回答');
  assert.match(claimReason(wrong), /「边界」×「甲」/);
  assert.match(evidenceRequest(unsure, chapter, ''), /^4\. [^]*^7\. /m);
  assert.equal(parseEvidence({ problems: [] }), undefined);
  assert.equal(inChapter('。', chapter), false);
  const steps = parseFigureSpec({ type: 'cycle', title: '循环', steps: [{ title: '记录' }, { title: '分析' }, { title: '调整' }] });
  assert.ok(figureClaims([steps]).some((x) => x.text === '「调整」之后又回到「记录」'));
  assert.ok(figureClaims([{ steps: ['先听', '再答'] }]).some((x) => x.text === '「先听」之后是「再答」'));
});

it('图名说“每个都有”时要逐项成立：表里有没说的格子就退回，没有空格子的也要找依据；普通图名不查', () => {
  const text = ['甲法快但不稳，乙法稳但慢，丙法省钱。甲法适合急件，乙法适合大厂。'];
  const spec = (title: string, last: string) => ({ ...table(['快慢', '适合谁'], [['甲法', ['快但不稳', '适合急件']], ['乙法', ['稳但慢', '适合大厂']], ['丙法', ['省钱', last]]]), title });
  assert.throws(() => place(spec('每种做法都有适合的人', ''), text), /图名说「每种做法都有适合的人」/);
  assert.equal(place(spec('三种做法对照', ''), text).length, 1);
  const named = (title: string) => figureClaims([parseFigureSpec(spec(title, '适合小厂'))]).some((x) => x.text.startsWith('图名'));
  assert.deepEqual([named('每种做法都有适合的人'), named('三种做法对照'), named('首都与均衡负载')], [true, false, false]);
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

/** 按图里的文字找到要改的那几处 */
const spots = (spec: Parameters<typeof repairFigure>[0], ...parts: string[]) => figureClaims([spec]).filter((x) => parts.some((y) => x.text.includes(y)));

it('局部修补对照表：错一格去掉那一行或那一列，留下的最多；图名数量对不上、撑不起一张表的说明原因', () => {
  const make = (title: string, rows = 3) => parseFigureSpec({ ...table(['甲', '乙'], ([['快慢', ['快', '慢']], ['稳定', ['差', '好']], ['费用', ['高', '低']]] as [string, string[]][]).slice(0, rows)), title }) as any;
  const fixed = repairFigure(make('两种做法'), spots(make('两种做法'), '「稳定」×「甲」')) as any;
  assert.deepEqual([fixed.columns, fixed.rows.map((r: any) => r.title)], [['甲', '乙'], ['快慢', '费用']]);
  assert.match(repairFigure(make('三个维度的对照'), spots(make('三个维度的对照'), '「稳定」×「甲」')) as string, /数量对不上/);
  assert.match(repairFigure(make('两种做法', 2), spots(make('两种做法', 2), '「稳定」×「甲」')) as string, /撑不起/);
  const wide = parseFigureSpec(table(['甲', '乙', '丙'], [['快慢', ['快', '慢', '中']], ['稳定', ['差', '好', '中']], ['费用', ['高', '低', '中']], ['维护', ['难', '易', '中']]])) as any;
  assert.deepEqual((repairFigure(wide, spots(wide, '「快慢」×「丙」', '「稳定」×「丙」', '「费用」×「丙」')) as any).columns, ['甲', '乙'], '一列错得多就去掉那一列');
  assert.deepEqual(countsIn('第三讲：两种做法、12 项检查'), [2, 12]);
});

it('局部修补关系图：去掉不对的连线和因此孤立的节点；图会断开或图名数量不对时不硬修', () => {
  const graph = (title: string, edges: [string, string][]) => parseFigureSpec({ type: 'relation', title, zones: [{ id: 'a', title: '前', nodes: ['收集', '整理'].map((x, i) => ({ id: 'n' + i, title: x })) }, { id: 'b', title: '后', nodes: ['评审', '归档'].map((x, i) => ({ id: 'm' + i, title: x })) }], edges: edges.map(([from, to]) => ({ from, to, label: '', kind: 'main' })) });
  const chain = graph('推进', [['n0', 'n1'], ['n1', 'm0'], ['m0', 'm1']]);
  const cut = repairFigure(chain, spots(chain, '「评审」→「归档」')) as any;
  assert.deepEqual([cut.edges.length, cut.zones[1].nodes.map((n: any) => n.title)], [2, ['评审']]);
  assert.match(repairFigure(chain, spots(chain, '「整理」→「评审」')) as string, /断成了几块/);
  const four = graph('四个环节', [['n0', 'n1'], ['n1', 'm0'], ['m0', 'm1']]);
  assert.match(repairFigure(four, spots(four, '「评审」→「归档」')) as string, /数量对不上/);
});

it('核对结果分三种：漏了限定的补字，没有依据的去掉，另一张图原样留下；只说副标题的去掉副标题', () => {
  const text = '甲方案理论上能更快回答，不稳，费用高。乙方案较慢，稳定，费用低。';
  const one = { after: 1, spec: parseFigureSpec({ ...table(['甲', '乙'], [['快慢', ['能更快回答', '较慢']], ['稳定', ['不稳', '稳定']], ['费用', ['高', '编的']]]), subtitle: '两个都慢' }) };
  const two = { after: 2, spec: parseFigureSpec(table(['甲', '乙'], [['稳定', ['不稳', '稳定']], ['费用', ['高', '低']]])) };
  const claims = figureClaims([one.spec, two.spec]);
  const find = (part: string) => claims.find((x) => x.figure === 0 && x.text.includes(part))!;
  const given = parseEvidence({ checks: claims.map((x) => ({ id: x.id, source: text, verdict: x === find('「快慢」×「甲」') ? 'hedge' : x === find('「费用」×「乙」') ? 'no' : 'yes', new: '' })) })!;
  const { wrong, unsure, hedged } = judgeClaims(claims, given, [text]);
  assert.deepEqual([wrong.length, unsure.length, hedged.length], [1, 0, 1]);
  const review = { checked: true, claims, bad: wrong, hedged, stray: [{ id: 0, figure: 0, text: '副标题说两个都慢，与表里矛盾' }], hedges: [], minor: '' };
  const done = mendFigures([one, two], review, text);
  const spec = done.figures[0].spec as any;
  assert.deepEqual([spec.rows.map((r: any) => r.title), spec.rows[0].cells[0], spec.subtitle], [['快慢', '稳定'], '理论上能更快回答', '']);
  assert.deepEqual(done.figures[1], two);
  assert.deepEqual(done.failed, []);
  const mixed = mendFigures([one, two], { ...review, bad: [], hedged: [], stray: [{ id: 0, figure: 1, text: '把甲的费用标在乙名下' }] }, text);
  assert.deepEqual([mixed.figures.length, mixed.failed.length], [1, 1], '一张错了不连累另一张');
});

it('有空格子的行去掉后仍撑得起时，成品里不写“正文未说明”；各格几乎一样的行也去掉', () => {
  const text = ['甲快，乙慢，甲不稳，乙稳定，甲费用高，乙费用低，两种做法都要专人值守。'];
  const spec = place(table(['甲', '乙'], [['快慢', ['快', '慢']], ['稳定', ['不稳', '稳定']], ['费用', ['费用高', '费用低']], ['边界', ['', '慢']], ['值守', ['都要专人值守', '都要专人值守']]]), text)[0].spec as any;
  assert.deepEqual(spec.rows.map((r: any) => r.title), ['快慢', '稳定', '费用']);
});

it('同一处漏限定在两栏里各写一遍时只补一次，不退整张；对不上位置的只提示', () => {
  const text = '甲方案理论上能更快回答，不稳。乙方案较慢，稳定。甲方案可能省钱，乙方案费用低。';
  const fig = { after: 1, spec: parseFigureSpec(table(['甲', '乙'], [['快慢', ['能更快回答', '较慢']], ['稳定', ['不稳', '稳定']], ['费用', ['比较省钱', '费用低']]])) };
  const claims = figureClaims([fig.spec]);
  const at = (part: string) => claims.find((x) => x.text.includes(part))!;
  const parsed = (text: string, id = 0) => parseFigureCheck({ problems: [{ type: 'certainty', figure: 1, id, text }] }).wrong;
  const go = (stray: ReturnType<typeof parsed>, hedged = [{ claim: at('「快慢」×「甲」'), next: '理论上能更快回答', source: text }]) => mendFigures([fig], { checked: true, claims, bad: [], hedged, stray, hedges: [], minor: '' }, text);
  const cell = (r: ReturnType<typeof go>, row: number) => (r.figures[0].spec as any).rows[row].cells[0];
  const twice = go(parsed('图里写「能更快回答」，正文是理论上'));
  assert.deepEqual([twice.failed, twice.doubts, cell(twice, 0)], [[], [], '理论上能更快回答']);
  assert.equal(go(parsed('整体把推测画成确定')).figures.length, 1, '没写是哪一处也不退整张');
  const other = go(parsed('图里写「比较省钱」，正文是可能省钱'), []);
  assert.deepEqual([other.failed, cell(other, 2)], [[], '可能比较省钱'], '对得上具体一处的补那一处');
  assert.equal(go(parsed('漏了限定', at('「费用」×「甲」').id), []).figures[0].spec.title, '图名');
  const vague = go(parsed('整体把推测画成确定'), []);
  assert.deepEqual([vague.figures.length, vague.doubts.length], [1, 1]);
  assert.equal(go(parseFigureCheck({ problems: [{ type: 'owner', figure: 1, text: '两列标反了' }] }).wrong).failed.length, 1, '标错对象的仍不能用');
});

it('次要连线只是说明没有依据时清空说明、保留连线，主干连线算修不成；主干去掉一半以上、图名说的节点没了都算修不成，重画改用对照表', () => {
  const chain = (title: string) => parseFigureSpec({ type: 'relation', title, zones: [{ id: 'a', title: '上', nodes: [{ id: 'n1', title: '董事长' }, { id: 'n2', title: '高管' }] }, { id: 'b', title: '下', nodes: [{ id: 'n3', title: '部门负责人' }, { id: 'n4', title: '执行人员' }] }], edges: [['n1', 'n2'], ['n2', 'n3'], ['n3', 'n4']].map(([from, to]) => ({ from, to, label: '六种误差', kind: 'main' })) }) as any;
  const spec = chain('误差逐级累积');
  const claims = figureClaims([spec]);
  assert.equal(claims.length, 6, '连线和说明分开问');
  const side = { ...spec, edges: spec.edges.map((e: any) => ({ ...e, kind: 'support' })) };
  const plain = repairFigure(side, claims.filter((x) => x.at[0] === 'label')) as any;
  assert.match(repairFigure(spec, claims.filter((x) => x.at[0] === 'label')) as string, /只剩箭头/, '主干连线没了说明看不懂');
  assert.deepEqual([plain.edges.length, plain.edges.map((e: any) => e.label), plain.zones[0].nodes.length], [3, ['', '', ''], 2]);
  const edges = claims.filter((x) => x.at[0] === 'edge');
  const steady = chain('信息怎样往下走');
  assert.match(repairFigure(steady, figureClaims([steady]).filter((x) => x.at[0] === 'edge').slice(0, 2)) as string, /一半以上/);
  const boss = chain('董事长的话怎样走样');
  assert.match(repairFigure(boss, figureClaims([boss]).filter((x) => x.at[0] === 'edge').slice(0, 1)) as string, /「董事长」不在图里/);
  const failed = mendFigures([{ after: 1, spec }], { checked: true, claims, bad: edges, hedged: [], stray: [], hedges: [], minor: '' }, '').failed;
  assert.match(failed[0], /这次用 compare/);
  const wide = parseFigureSpec({ ...table(['甲', '乙', '丙'], [['快慢', ['快', '慢', '中']], ['稳定', ['差', '好', '中']]]), title: '丙为什么折中' });
  assert.match(repairFigure(wide, spots(wide, '「快慢」×「丙」')) as string, /撑不起/, '图名点到的列不能去掉');
});

it('漏限定写成别的类别也按补字处理；还说了别的错的不算。连线去掉后不留空框，图名说逐级传递的不硬修', () => {
  const kind = (type: string, text: string) => parseFigureCheck({ problems: [{ type, text }] }).wrong[0].certainty;
  assert.equal(kind('invented', '正文说可能更快，图里写成确定更快'), true);
  assert.equal(kind('opposite', '「更快」漏了“理论上”'), true);
  assert.equal(kind('owner', '甲的可能更快标错到乙名下，写成确定'), undefined);
  const graph = (title: string) => parseFigureSpec({ type: 'relation', title, zones: [{ id: 'a', title: '前', nodes: [{ id: 'n1', title: '收集' }, { id: 'n2', title: '整理' }, { id: 'n3', title: '抽查' }] }, { id: 'b', title: '后', nodes: [{ id: 'm1', title: '评审' }] }],
    edges: [['n1', 'n2'], ['n2', 'm1'], ['a', 'm1'], ['n2', 'n3']].map(([from, to]) => ({ from, to, label: '', kind: 'main' })) }) as any;
  const last = (spec: any) => figureClaims([spec]).filter((x) => x.at[0] === 'edge').slice(3);
  const cut = repairFigure(graph('推进'), last(graph('推进'))) as any;
  assert.deepEqual(cut.zones[0].nodes.map((n: any) => n.title), ['收集', '整理'], '抽查没有线也没有说明，不留空框');
  assert.match(repairFigure(graph('误差逐级累积'), last(graph('误差逐级累积'))) as string, /逐级传下去/);
});

it('收图前逐处比对正文原句：对照表对不上的格子去掉所在行列，关系图有一条不过就不收', () => {
  const body = ['甲方案先听完再回答，延迟较高。', '乙方案边听边想，延迟较低。', '甲方案适合正式场合；乙方案适合闲聊。', '质检结果决定排产计划，排产计划约束采购数量。', '别处测得 85 分。'];
  const draw = (diagram: any, rules: any[] = ['compare', 'timeline', 'relation']) => parseChapterFigures({ figures: [{ after: 1, diagram }] }, body, '', false, [], rules)[0].spec as any;
  const row = (title: string, cells: string[], sources: string[]) => ({ title, cells, sources });
  const table = (rows: unknown[]) => ({ type: 'compare', title: '两种方案对照', columns: ['甲方案', '乙方案'], rows });
  const good = [row('方式', ['先听完再回答', '边听边想'], [body[0], body[1]]), row('延迟', ['较高', '较低'], [body[0], body[1]])];
  assert.equal(draw(table(good)).rows.length, 2);
  assert.equal(draw(table([...good, row('现状', ['成熟常用', '适合闲聊'], [body[2], body[2]])])).rows.length, 2, '原句里没有这一格的意思');
  assert.equal(draw(table([...good, row('场合', ['适合正式场合', '适合闲聊'], ['', ''])])).rows.length, 3, '漏抄原句但正文确有其句的留下');
  assert.throws(() => draw(table([good[0], row('现状', ['成熟常用', '刚刚起步'], [body[2], '编的一句原文'])])), /原句对不上[^]*成熟常用/);
  const graph = (edges: any[], extra: any[] = []) => ({ type: 'relation', title: '三项怎样衔接', zones: [{ id: 'a', title: '前', nodes: [{ id: 'q', title: '质检结果' }, { id: 'p', title: '排产计划' }] }, { id: 'b', title: '后', nodes: [{ id: 'c', title: '采购数量' }, ...extra] }], edges });
  const first = { from: 'q', to: 'p', label: '决定', kind: 'main', source: '质检结果决定排产计划' };
  const second = { from: 'p', to: 'c', label: '约束', kind: 'main', source: '排产计划约束采购数量' };
  assert.equal(draw(graph([first, second])).edges.length, 2);
  assert.throws(() => draw(graph([first, { ...second, source: '' }])), /没有抄出正文原句[^]*这次用 compare/);
  assert.throws(() => draw(graph([first, { ...second, source: '质检结果决定排产计划' }])), /没有同时提到两端/);
  assert.throws(() => draw(graph([first, { ...second, label: '' }])), /没有说明/);
  assert.throws(() => draw(graph([first, { ...second, label: '取代' }])), /不在原句里/);
  assert.throws(() => draw(graph([first, { ...second, kind: 'feedback' }])), /画成了反馈/);
  assert.throws(() => draw(graph([first, second], [{ id: 'x', title: '反馈验证' }])), /没有任何连线/);
  assert.throws(() => draw(graph([first, second]), ['compare']), /仍画成了 relation/);
  assert.equal(draw(table([...good, row('场合', ['适合闲聊', '适合闲聊聊天'], ['乙方案适合闲聊', '乙方案适合闲聊'])])).rows.length, 2, '原句说的是另一列的对象');
  assert.equal(draw(table([...good, row('用时', ['较高 85', '较低'], [body[0], body[1]])])).rows.length, 2, '数字不在原句里');
  // 只给允许的图型；都给时先判断内容在讲什么
  const ask = (types: any[]) => figureRequest(1, '标题', body, '', [], [], '', { types });
  assert.doesNotMatch(ask(['compare']), /"type":"(?:relation|timeline|cycle|checks)"/);
  assert.doesNotMatch(ask(['compare']), /选图型前先判断/);
  assert.match(ask(['compare', 'timeline', 'relation']), /relation：谁影响谁[^]*共 4–7 个节点[^]*选图型前先判断[^]*彼此又没有写明关系的，用 compare/);
});

it('放到句首会读不通的词不自动补', () => {
  const spec = parseFigureSpec({ type: 'compare', title: '对照', columns: ['甲', '乙'], rows: [{ title: '一', cells: ['保得住概念', '保不住关联'] }, { title: '二', cells: ['快', '慢'] }] }) as any;
  const [claim] = figureClaims([spec]).filter((x) => x.value === '保得住概念');
  const judged = judgeClaims([claim], [{ id: claim.id, source: '如果线性表达保得住概念', verdict: 'hedge', next: '' }], ['如果线性表达保得住概念，也保不住关联。']);
  assert.ok(!judged.hedged.some((x) => x.next.startsWith('如果')));
});

it('正文已有同样的表：整张照抄的不收，只取两三个维度提炼的可以', () => {
  const text = ['| 设备 | 用途 | 功率 | 价格 | 噪声 |\n|---|---|---|---|---|\n| 甲泵 | 输水 | 大 | 贵 | 高 |\n| 乙泵 | 输油 | 小 | 便宜 | 低 |\n| 丙泵 | 输气 | 中 | 适中 | 中 |'];
  const draw = (dims: string[], cells: string[][]) => parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'compare', title: '三种泵', columns: dims, rows: ['甲泵', '乙泵', '丙泵'].map((title, i) => ({ title, cells: cells[i], sources: cells[i].map(() => text[0].split('\n')[i + 2]) })) } }] }, text, '', false, [], ['compare']);
  assert.equal(draw(['用途', '功率'], [['输水', '大'], ['输油', '小'], ['输气', '中']]).length, 1);
  assert.throws(() => draw(['用途', '功率', '价格', '噪声'], [['输水', '大', '贵', '高'], ['输油', '小', '便宜', '低'], ['输气', '中', '适中', '中']]), /已经有这张表/);
});

it('图名的数量说的是列时，去掉有空格子的行不算数量不对；说的是行时不能去', () => {
  const body = ['论文甲研究提速，用双流办法。', '论文乙研究纠错，用回看办法。', '论文丙研究省电，用裁剪办法，规模较小。'];
  const table = (title: string, columns: string[], rows: [string, string[]][]) => ({ type: 'compare', title, columns, rows: rows.map(([t, cells]) => ({ title: t, cells, sources: cells.map((_, i) => body[i] ?? '') })) });
  const draw = (d: any) => parseChapterFigures({ figures: [{ after: 1, diagram: d }] }, body, '', false, [], ['compare'])[0].spec as any;
  const out = draw(table('三项研究各解决什么', ['论文甲', '论文乙', '论文丙'], [['目标', ['提速', '纠错', '省电']], ['办法', ['双流办法', '回看办法', '裁剪办法']], ['规模', ['正文未说明', '正文未说明', '规模较小']]]));
  assert.deepEqual(out.rows.map((r: any) => r.title), ['目标', '办法']);
  assert.doesNotMatch(JSON.stringify(out), /正文未说明/);
  // 三说的是行：少了一种泵就对不上，也不把空格子露出来
  const pumps = { type: 'compare', title: '三种泵怎么选', columns: ['用途', '功率', '噪声'], rows: [['甲泵', ['输水', '大', '高']], ['乙泵', ['输油', '小', '低']], ['丙泵', ['正文未说明', '正文未说明', '正文未说明']]].map(([title, cells]) => ({ title, cells })) };
  assert.throws(() => parseChapterFigures({ figures: [{ after: 1, diagram: pumps }] }, ['甲泵输水，功率大，噪声高。乙泵输油，功率小，噪声低。丙泵停产。'], '', false, [], ['compare']), /正文没说|撑不起/);
});

it('整列只是重复行名的由代码去掉；去掉后撑不起一张表的退回，要求换有内容的维度', () => {
  const body = ['主动打断要判断时机，难在时机难定。', '情绪回应要听出语气，难在语气多变。'];
  const row = (title: string, cells: string[], text: string) => ({ title, cells, sources: cells.map(() => text) });
  const draw = (columns: string[], a: string[], b: string[]) => parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'compare', title: '新方向难在哪', columns, rows: [row('主动打断', a, body[0]), row('情绪回应', b, body[1])] } }] }, body, '', false, [], ['compare'])[0].spec as any;
  assert.deepEqual(draw(['做法', '要做什么', '难点'], ['主动打断', '判断时机', '时机难定'], ['情绪的回应', '听出语气', '语气多变']).columns, ['要做什么', '难点']);
  assert.throws(() => draw(['做法', '难点'], ['主动打断', '时机难定'], ['情绪回应', '语气多变']), /「做法」只是把行名或列名又说了一遍/);
  assert.equal(draw(['难点', '要做什么'], ['主动打断的时机难定', '判断时机'], ['语气多变', '听出语气']).columns.length, 2, '比行名多说了内容的不算');
});

it('一格概括了几句正文的，几句原句合起来比对；有一句是编的、说的是别的对象，或句数太多，仍不算', () => {
  const body = ['甲方案先听完再回答。它适合正式场合。它的代价是开口慢，听的人容易走神。', '乙方案边听边想。它适合闲聊。它的代价是容易抢话，说到一半还要改口。'];
  const row = (title: string, cells: string[], sources: unknown[]) => ({ title, cells, sources });
  const draw = (sources: unknown[], cells = ['开口慢，听者走神', '易抢话，会改口']) => parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'compare', title: '两种方案对照', columns: ['甲方案', '乙方案'], rows: [row('做法与场合', ['先听完，适合正式场合', '边听边想，适合闲聊'], [['甲方案先听完再回答', '它适合正式场合'], '乙方案边听边想……它适合闲聊']), row('代价', cells, sources)] } }] }, body, '', false, [], ['compare'])[0].spec as any;
  const [a, b] = [['甲方案先听完再回答', '它的代价是开口慢，听的人容易走神'], ['乙方案边听边想', '它的代价是容易抢话，说到一半还要改口']];
  assert.equal(draw([a, b]).rows.length, 2, '不相邻的几句也可以');
  assert.throws(() => draw([[...a, '甲方案在各地都已经普及'], b]), /代价」×「甲方案」[^]*正文里没有「甲方案在各地/);
  assert.throws(() => draw([[...a, '乙方案边听边想'], b]), /「乙方案边听边想」说的是别的对象/);
  assert.throws(() => draw([[...a, ...a, '它适合正式场合'], b]), /原句超过 4 句/);
  assert.throws(() => draw([a, b], ['成熟稳妥可靠', '易抢话，会改口']), /用词对不上/);
  assert.throws(() => draw([[], b], ['成熟稳妥可靠', '易抢话，会改口']), /没有抄原句/);
});

it('副标题谈稿子时只去掉副标题；图名或格子谈稿子的仍退回', () => {
  const body = ['甲方案先听完再回答，延迟较高。', '乙方案边听边想，延迟较低。'];
  const draw = (over: object, cell = '较高') => parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'compare', title: '两种方案对照', columns: ['甲方案', '乙方案'], rows: [{ title: '方式', cells: ['先听完再回答', '边听边想'], sources: body }, { title: '延迟', cells: [cell, '较低'], sources: body }], ...over } }] }, body, '', false, [], ['compare'])[0].spec as any;
  assert.equal(draw({ subtitle: '正文写明的两个方面' }).subtitle, '');
  assert.equal(draw({ subtitle: '方式不同，延迟也不同' }).subtitle, '方式不同，延迟也不同');
  assert.throws(() => draw({ title: '正文写明的两种方案' }), /在谈稿子/);
  assert.throws(() => draw({}, '正文说延迟较高'), /在谈稿子/);
});

it('补“可能”时按原句放回原来的位置，找不到位置的不补；别的限定放在最前面', () => {
  assert.equal(placeHedge('联想干扰当前判断', '可能', ['旧的联想可能会干扰当前的判断']), '联想可能干扰当前判断');
  assert.equal(placeHedge('更快回答', '可能', ['甲方案可能更快回答']), '可能更快回答');
  assert.equal(placeHedge('联想干扰当前判断', '可能', ['结果可能不同']), '');
  assert.equal(placeHedge('更快回答', '理论上', []), '理论上更快回答');
  const spec = parseFigureSpec({ ...table(['甲', '乙'], [['风险', ['联想干扰当前判断', '没有风险']], ['速度', ['快', '慢']]]) });
  const claims = figureClaims([spec]);
  const claim = claims.find((x) => x.value === '联想干扰当前判断')!;
  const source = '旧的联想可能干扰当前的判断';
  const out = mendFigures([{ after: 1, spec }], { checked: true, claims, bad: [], hedged: [{ claim, next: '可能联想干扰当前判断', source }], stray: [], hedges: [], minor: '' }, source + '。');
  assert.match(JSON.stringify(out.figures), /联想可能干扰当前判断/);
});

const cellBody = ['甲方案先听完再回答。它适合正式场合。', '乙方案边听边想。旧的联想可能干扰当前的判断。'];
const cellTable = (cells: [string, string][] = [['先听完再回答', '边听边想'], ['适合正式场合', '开口更早更热闹']], over = {}) => parseFigureSpec({ ...table(['甲方案', '乙方案'], [['做法', cells[0]], ['场合', cells[1]]]), ...over }) as any;
const faultAt = (spec: any, at: string, why = '说的是别的方面') => ({ claim: figureClaims([spec]).find((x) => String(x.at) === at)!, why });

it('只改点名的格子：别的格子原样，编的原句、半句话、漏限定的不收', () => {
  const spec = cellTable();
  const fault = faultAt(spec, 'cell,1,1');
  const go = (text: string, sources: string[]) => applyCells(spec, [fault], { cells: [{ id: 1, text, sources }] }, cellBody, '');
  const ok = go('联想干扰当前判断', ['旧的联想可能干扰当前的判断']);
  assert.deepEqual([ok.left.length, ok.spec.rows[1].cells], [0, ['适合正式场合', '联想可能干扰当前判断']]);
  assert.deepEqual(ok.spec.rows[0], spec.rows[0]);
  assert.match(go('联想可能干扰判断', ['乙方案在各地都已普及']).left[0].why, /正文里没有/);
  assert.match(go('但联想可能干扰判断', ['旧的联想可能干扰当前的判断']).left[0].why, /半句话/);
  assert.match(go('', []).left[0].why, /正文没说/);
  assert.match(cellRequest(spec, [fault], cellBody, ''), /「场合」×「乙方案」，现在写的是「开口更早更热闹」。问题：说的是别的方面。同一行其他格子：「甲方案」适合正式场合[^]*旧的联想可能干扰/);
});

it('少数格子不对的表先交出来逐格改；只是读不通的，去不掉就保留', () => {
  const spec = cellTable();
  const fault = faultAt(spec, 'cell,1,1');
  const review = { checked: true, claims: figureClaims([spec]), bad: [fault.claim], hedged: [], stray: [], hedges: [], minor: '', why: new Map([[fault.claim.id, '填错了对象']]) };
  const first = mendFigures([{ after: 1, spec }], review, cellBody.join('\n'), true);
  assert.deepEqual([first.failed, first.pending[0].faults[0].why, first.pending[0].figure === first.figures[0]], [[], '填错了对象', true]);
  assert.equal(mendFigures([{ after: 1, spec }], review, '').failed.length, 1, '改不成又去不掉的仍退回');
  const soft = mendFigures([{ after: 1, spec }], { ...review, soft: new Set([fault.claim.id]) }, '');
  assert.deepEqual([soft.failed, soft.figures.length], [[], 1]);
  assert.match(soft.notes.join(), /仍保留/);
});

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

it('副标题的数量或点到的维度和表对不上时去掉，并留下记录', () => {
  const fit = (subtitle: string) => fitSubtitle({ ...cellTable(), subtitle } as any) as any;
  assert.equal(fit('从做法、场合两方面对照').subtitle, '从做法、场合两方面对照');
  assert.equal(fit('从做法、场合、费用对照').subtitle, '');
  assert.equal(fit('按三项对照').subtitle, '');
  assert.equal(fit('先听与先想的取舍').subtitle, '先听与先想的取舍');
  const spec = cellTable();
  assert.equal(droppedParts({ ...spec, subtitle: '旧' }, { ...spec, rows: spec.rows.slice(1), subtitle: '' }), '去掉行「做法」，去掉副标题「旧」');
});

const flowBody = ['质检结果先交给计划员。计划员再调整排产计划。排产计划约束采购数量。', '采购数量影响库存水位。库存水位由仓库每天盘点。'];
const flow = (edges: any[]) => ({ type: 'relation', title: '四项怎样衔接', zones: [{ id: 'a', title: '前', nodes: [{ id: 'q', title: '质检结果' }, { id: 'p', title: '排产计划' }] }, { id: 'b', title: '后', nodes: [{ id: 'c', title: '采购数量' }, { id: 's', title: '库存水位' }] }], edges });
const qp = { from: 'q', to: 'p', label: '调整', kind: 'main', source: ['质检结果先交给计划员', '计划员再调整排产计划'] };
const pc = { from: 'p', to: 'c', label: '约束', kind: 'main', source: '排产计划约束采购数量' };
const cs = { from: 'c', to: 's', label: '影响', kind: 'main', source: '采购数量影响库存水位' };
const allTypes: any[] = ['relation', 'timeline', 'compare', 'checks', 'cycle'];

it('关系的两端可以出自相邻两句；隔远的几句不算；少数连线对不上时记下来，不整张退回', () => {
  const draw = (edges: any[]) => { const suspects = new Map(); const [x] = parseChapterFigures({ figures: [{ after: 1, diagram: flow(edges) }] }, flowBody, '', false, [], allTypes, [], suspects); return { ...x, suspects: [...(suspects.get(x.spec)?.values() ?? [])] as string[] }; };
  assert.deepEqual(draw([qp, pc, cs]).suspects, []);
  assert.match(draw([{ ...qp, source: ['质检结果先交给计划员', '排产计划约束采购数量'] }, pc, cs]).suspects[0], /不相邻/);
  assert.match(draw([qp, pc, { ...cs, source: '' }]).suspects[0], /没有抄出正文原句/);
  assert.throws(() => draw([qp, { ...pc, source: '' }, { ...cs, source: '' }]), /这次用 compare/);
  const wide = flow([qp, pc, cs]);
  wide.zones[0].nodes.push(...['甲', '乙', '丙', '丁', '戊'].map((x) => ({ id: x, title: x + '方' })));
  assert.throws(() => parseChapterFigures({ figures: [{ after: 1, diagram: wide }] }, flowBody, '', false, [], allTypes), /最多 8 个节点/);
});

it('阶段图要抄出写明先后的原句', () => {
  const draw = (basis?: unknown) => parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'timeline', title: '从质检到排产', stages: [{ title: '质检结果' }, { title: '排产计划' }], basis } }] }, flowBody, '', false, [], allTypes)[0].spec;
  assert.equal((draw(['质检结果先交给计划员', '计划员再调整排产计划']) as any).stages.length, 2);
  assert.throws(() => draw(), /basis/);
  assert.throws(() => draw('质检以后才能开始发货'), /basis/);
});

it('只改点名的连线：别的连线原样；没写明的、连到图外的、方向绕不回去的反馈不收', () => {
  const spec = parseFigureSpec(flow([{ ...qp, from: 'p', to: 'q' }, pc, cs])) as any;
  const claim = figureClaims([spec]).find((x) => String(x.at) === 'edge,0')!;
  const go = (edge: any) => applyEdges(spec, [{ claim, why: '方向反了' }], { edges: [{ id: 1, ...edge }] }, flowBody, '');
  const ok = go({ ...qp, sources: qp.source });
  assert.deepEqual([ok.left.length, ok.spec.edges[0].from, ok.spec.edges[0].to], [0, 'q', 'p']);
  assert.deepEqual(ok.spec.edges.slice(1), spec.edges.slice(1));
  assert.match(go({ from: '', to: '' }).left[0].why, /没写明/);
  assert.match(go({ ...qp, to: 'zz', sources: qp.source }).left[0].why, /没有的框/);
  assert.match(go({ ...pc, sources: [pc.source] }).left[0].why, /重复/);
  assert.match(go({ ...qp, sources: ['仓库每天给质检结果排名'] }).left[0].why, /没有抄出/);
  assert.match(edgeRequest(spec, [{ claim, why: '方向反了' }], flowBody, ''), /1\. 连线「排产计划」→「质检结果」，说明「调整」。问题：方向反了/);
});

it('存疑的连线：核对另抄出合格原句的放行，其余交给逐条修改；少数连线不对不整张退回', () => {
  const spec = parseFigureSpec(flow([qp, pc, cs]));
  const claims = figureClaims([spec]);
  const edge = claims.find((x) => String(x.at) === 'edge,2')!;
  const review = { checked: true, claims, bad: [], hedged: [], stray: [], hedges: [], minor: '' };
  const suspects = new Map([[spec, new Map([[2, '没有抄出正文原句']])]]);
  const add = (quote: string) => addSuspects({ ...review, sources: new Map([[edge.id, quote]]) }, [{ after: 1, spec }], suspects, flowBody);
  assert.deepEqual(add('采购数量影响库存水位').bad, []);
  const kept = add('库存水位由仓库每天盘点');
  assert.deepEqual(kept.bad, [edge]);
  const out = mendFigures([{ after: 1, spec }], kept, flowBody.join('\n'), true);
  assert.deepEqual([out.failed, out.pending[0].faults[0].why], [[], '没有抄出正文原句']);
});

it('删掉空列之后图名的数量也要对得上：以前只在一种删法里查，漏过了“四个层次”只剩三列', () => {
  const body = ['识别层负责听清输入，判断层负责选出方案，执行层负责动手操作。识别层出错会听错内容，判断层出错会选错方案，执行层出错会做错动作。'];
  const table = (title: string) => ({ figures: [{ after: 1, diagram: { type: 'compare', title, columns: ['识别层', '判断层', '执行层', '复盘层'], rows: [
    { title: '负责什么', cells: ['听清输入', '选出方案', '动手操作', '正文未说明'], sources: ['识别层负责听清输入', '判断层负责选出方案', '执行层负责动手操作', ''] },
    { title: '出错后果', cells: ['听错内容', '选错方案', '做错动作', '正文未说明'], sources: ['识别层出错会听错内容', '判断层出错会选错方案', '执行层出错会做错动作', ''] }] } }] });
  // 分章写作：退回，由模型改
  assert.throws(() => parseChapterFigures(table('四个层次各管一段'), body, ''), /四个层次各管一段」说的数量对不上/);
  // 整篇写作：图留下，标出来单独改图名
  const [figure] = parseChapterFigures(table('四个层次各管一段'), body, '', false, [], ['compare']);
  assert.equal((figure.spec as any).columns.length, 3);
  assert.match(figure.retitle!, /四个层次/);
  assert.equal(withTitle(figure.spec, { title: '识别判断执行分工' }, body[0]).title, '识别判断执行分工');
  for (const title of ['', '四个层次分工', '每层都有分工', '完全另外编造新鲜故事']) assert.throws(() => withTitle(figure.spec, { title }, body[0]), title);
  assert.equal(parseChapterFigures(table('三个层次各管一段'), body, '', false, [], ['compare'])[0].retitle, undefined);
});

it('图名、副标题的数量：和图里对得上，或正文就这么说；“三级”只认正文的说法', () => {
  const spec = parseFigureSpec({ type: 'compare', title: '对照', columns: ['甲', '乙', '丙'], rows: [{ title: '一', cells: ['a', 'b', 'c'] }, { title: '二', cells: ['d', 'e', 'f'] }] });
  assert.equal(countProblem('三种做法的差别', spec, ''), '');
  assert.match(countProblem('经三级加工', spec, '先由高管加工，再由部门负责人加工。'), /三级加工/);
  assert.equal(countProblem('经三级加工', spec, '信息要经过三级加工才到一线。'), '');
  assert.equal(countProblem('五条产线的做法', spec, '五条产线都在用。'), '');
  assert.match(countProblem('五条产线的做法', spec, '五条建议都在用。'), /五条产线/);
  const less = { ...spec, columns: ['甲', '乙'] } as typeof spec;
  assert.match(countProblem('三种做法', less, '共有三种做法。', spec), /之前的数量/);
});

it('被退的格子把当时抄的原句写进检查明细', () => {
  const notes: string[] = [];
  const row = (title: string, cells: string[], sources: string[]) => ({ title, cells, sources });
  const body = ['甲法先称重再装箱，速度快。乙法先装箱再称重，速度慢。甲法要两个人。乙法要一个人。'];
  parseChapterFigures({ figures: [{ after: 1, diagram: { type: 'compare', title: '两法对照', columns: ['甲法', '乙法'], rows: [row('顺序', ['先称重再装箱', '先装箱再称重'], ['甲法先称重再装箱', '乙法先装箱再称重']), row('速度', ['速度快', '速度慢'], ['甲法先称重再装箱，速度快', '乙法先装箱再称重，速度慢']), row('人手', ['随便几位都行', '要一个人'], ['甲法人手不限制', '乙法要一个人'])] } }] }, body, '', false, [], ['compare'], notes);
  assert.match(notes.join('\n'), /「人手」×「甲法」随便几位都行，没收：[^\n]*抄的原句：「甲法人手不限制」/);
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
