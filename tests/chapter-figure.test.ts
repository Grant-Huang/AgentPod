/** 章节配图的代码把关：行列对调、连线太乱、重画正文的表、编出来的内容、核对结论的分级。只测判断，不涉及画图质量 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { figureCheckRequest, parseFigureCheck } from '../server/exec/acceptance.ts';
import { addHedges, figureRequest, figureSvg, parseChapterFigures, stepsHtml, unfamiliar } from '../server/exec/chapterFigure.ts';
import { visualLength, wrap } from '../src/shared/diagramLayout.ts';
import { claimReason, evidenceRequest, figureClaims, inChapter, judgeClaims, parseEvidence, UNSAID } from '../server/exec/figureEvidence.ts';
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
    [1, 'subtitle', '副标题：两种方案'], [1, 'text', '「听完」：延迟较高'], [1, 'text', '连线「听完」→「回答」，说明是「然后」'],
  ]);
  assert.match(figureCheckRequest([relation], chapter, ''), /3\. 图 1 连线「听完」→「回答」/);
  const given = parseEvidence({ checks: [
    { id: 1, source: '甲方案先听完再回答，延迟较高', fits: true }, { id: 2, source: '', fits: true },
    { id: 3, source: '甲方案先听完再回答', fits: false }, { id: 4, source: '乙方案明确写了适用边界', fits: true },
    { id: 5, source: '甲方案先听完再回答……乙方案把思考放到后台', fits: true }, { id: 6, source: '甲方案先听完再回答，延迟较高。', fits: true },
  ] })!;
  const { wrong, unsure } = judgeClaims(claims, given, chapter);
  assert.deepEqual(wrong.map((x) => x.id), [3], '原句是真的，但说的不是边界');
  assert.deepEqual(unsure.map((x) => x.id), [4, 7], '依据是编的，或没有回答');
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
