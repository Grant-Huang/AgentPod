/** 交付前验收：查出缺口后补写再验。模型用本地假服务代替，不验证写作质量 */
import { normalizeQuote } from '../server/exec/sourceFidelity.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { getStoredArtifact } from '../server/artifacts.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { absentItems, figureItems, keepKnown, linesAbout, orderProblems, parseFigureCheck, parseGaps, parseRepairs, repairOutcome, replaceBlocks } from '../server/exec/acceptance.ts';
import { markdownChapter, passages, writeChapters } from '../server/exec/chapterWriter.ts';
import { chapterContractText, contractProblems, fitWords, labelPieces, parseChapterContract, pieceGroups, thinPieces } from '../server/exec/outlineContract.ts';
import { bareName, rowName } from '../server/exec/overlap.ts';
import { assignConcepts, assignExtras, assignLists, missingItems, belongsElsewhere, inventoryRequest, isArrangement, parseInventory, sourceLists, unclaimed } from '../server/exec/inventory.ts';
import { applySentences, isItem, nearestLines, parseTrims, quotesSource, sentenceUnits } from '../server/exec/grounding.ts';
import { frameNames, parseSourceDoubts, sourceDoubtRequest } from '../server/exec/sourceDoubts.ts';
import { dropBackrefs, dropRepeats, parseVoice, tidyStructure, voiced } from '../server/exec/polish.ts';
import { parseReader, stillThere, takeSkipped, wantsProcess } from '../server/exec/readerCheck.ts';
import { matchSourceWriting, stagesFromDag } from '../server/exec/sourceDag.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent } from '../src/shared/types.ts';
import { figureReply, draftSentences, groundingReply } from './grounding-fake.ts';

const doc = (text: string) => getDocumentContexts([createManualDocumentContext('论文讨论', text).docId])[0];
const source = doc('甲方案先听完再回答，延迟较高。\n乙方案边听边想，把思考藏在后台进行。\n两种方案都要用独立数据来检验效果。');

it('每篇章数不够由代码报出；仍不够时放宽单章上限', () => {
  const pieces = { count: 2, name: '讲座', words: 5000, chapters: 2 };
  const item = (heading: string, words = 3000) => ({ heading, focus: '', cards: [1], claim: 'x', because: 'x', words });
  const outline = [item('讲座一：甲'), item('讲座一：乙'), item('讲座二：丙')];
  assert.match(thinPieces(outline, pieces), /^讲座2只有 1 章/);
  assert.match(contractProblems({ outline }, pieces).join(), /讲座2只有 1 章/);
  assert.equal(thinPieces([...outline, item('讲座二：丁')], pieces), '');
  const plan = { words: 10_000, chapterWords: 3000, wordRange: [1, 1.25] as const, pieces };
  assert.deepEqual(fitWords(outline, plan).map((c) => c.words), [3000, 3000, 5500]);
});

it('必讲清单只留资料里有的名称，写进本章要求；没出现的由代码查出', () => {
  assert.deepEqual(parseChapterContract({ must: ['甲方案', '甲方案', ' 乙方案 ', 3] }).must, ['甲方案', '乙方案']);
  assert.deepEqual(keepKnown(['甲方案', '丙方案'], [source]), ['甲方案']);
  const outline = [{ heading: '两种方案', focus: '', cards: [], must: ['甲方案', '乙方案'] }];
  assert.match(chapterContractText({ outline }, 0), /必须逐项讲到.*甲方案、乙方案/);
  const gaps = absentItems(outline, [{ paragraphs: ['甲方案先听完再回答。'], takeaway: '' }]);
  assert.deepEqual(gaps.map((g) => [g.chapter, g.names]), [[0, ['乙方案']]]);
});

it('验收意见先核实：原句对不上的病句、说不出名称的缺项不采用', () => {
  const sections = [{ paragraphs: ['共有两种方案，先看甲方案。'], takeaway: '' }, { paragraphs: ['前面讲过的乙方案更快。'], takeaway: '' }];
  const gap = (x: object) => parseGaps({ gaps: [{ chapter: 1, kind: 'missing', text: '共有两种方案', need: '缺乙方案', names: ['乙方案'], ...x }] }, sections).length;
  assert.equal(gap({}), 1);
  assert.equal(gap({ names: [] }), 0);
  assert.equal(gap({ chapter: 9 }), 0);
  assert.equal(gap({ kind: 'broken', text: '稿件里没有这句话' }), 0);
  assert.equal(gap({ kind: 'undefined', text: '前面讲过的乙方案更快' }), 1, '原句可以在别章');
  assert.throws(() => parseGaps({}, sections));
  assert.deepEqual(linesAbout([source], ['乙方案', '没有的']), [{ doc: 1, line: 2 }]);
  assert.deepEqual(parseFigureCheck({ problems: [{ type: 'minor', text: '“或”写成并列' }, { type: 'opposite', text: '意思反了' }] }), { wrong: [{ id: 0, figure: -1, text: '意思反了' }], minor: '“或”写成并列', hedges: [] });
  const minor = (text: string) => parseFigureCheck({ problems: [{ type: 'minor', text }] }).wrong.length > 0;
  assert.ok(minor('正文是可能提升，图里画成确定上升'), '标成措辞出入也不放行');
  assert.ok(minor('嘴巴的延伸连到了大脑的延伸，正文是表达'));
  assert.equal(minor('“可能提升效率”缩写成“可能提效”'), false);
  assert.equal(parseFigureCheck({ problems: [{ type: 'owner', text: '第三行与正文一致，无误，仅记录' }] }).wrong.length, 0, '审核自己说没错的不算');
  assert.equal(parseFigureCheck({ problems: [{ type: 'owner', text: '第三行与正文不一致' }] }).wrong.length, 1);
  assert.ok(parseFigureCheck({ problems: [{ type: 'link', text: '方向反了' }] }).wrong.length);
  assert.throws(() => parseFigureCheck({}));
});

it('改写按整节替换；越界、重叠和明显变短的不用', () => {
  const section = { paragraphs: ['先看甲方案的做法。', '乙方案一句话带过。', '再说检验办法。'], takeaway: '' };
  const { blocks } = parseRepairs({ blocks: [{ from: 2, to: 2, text: '乙方案边听边想，把思考藏在后台。' }, { from: 2, to: 3, text: '重叠的一节，写得足够长也不采用。' }, { from: 1, to: 1, text: '短' }, { from: 3, to: 9, text: '越界' }] }, section);
  assert.deepEqual(blocks.map((b) => [b.from, b.to]), [[1, 1]]);
  assert.deepEqual(replaceBlocks(section.paragraphs, [{ from: 0, to: 0, paragraphs: ['甲一', '甲二'] }, { from: 2, to: 2, paragraphs: ['丙'] }]), ['甲一', '甲二', '乙方案一句话带过。', '丙']);
});

it('序号断开和连着两句引出语由代码查出；正常的序号不报', () => {
  const count = (...paragraphs: string[]) => orderProblems({ paragraphs, takeaway: '' }, 0).length;
  assert.equal(count('第一个方向是甲。', '第二个方向是乙。', '### 下一节', '第一类是丙。'), 0);
  assert.equal(count('第二个方向是乙。', '第一个方向是甲。'), 1);
  assert.equal(count('第一，先看甲。', '第三，再看丙。'), 1);
  assert.equal(count('五个方向以下逐项展开。', '以下逐项展开说明：'), 1);
  assert.equal(count('先说第一种做法。', '第二种做法更快。', '第二天再看结果。'), 0);
});

it('一章漏写前缀或多一章结语，不影响其余各篇的检查', () => {
  const pieces = { count: 2, name: '讲座', words: 5000, chapters: 2 };
  const h = (heading: string, piece?: number) => ({ heading, piece });
  // 掉了前缀的按前后章归属，前缀由代码补上
  assert.deepEqual(labelPieces([h('讲座一：甲'), h('乙'), h('讲座一：丙'), h('丁', 2), h('讲座 2：戊')], pieces).map((c) => c.heading), ['讲座一：甲', '讲座一：乙', '讲座一：丙', '讲座二：丁', '讲座二：戊']);
  const withEnd = [h('讲座一：甲'), h('讲座一：乙'), h('讲座二：丙'), h('结语')];
  assert.deepEqual(pieceGroups(pieces, withEnd), [[0, 1], [2]]);
  assert.match(thinPieces(withEnd, pieces), /^讲座2只有 1 章/);
  assert.match(thinPieces([h('讲座一：甲'), h('讲座一：乙')], pieces), /^讲座2只有 0 章/);
});

it('资料里的表格和编号列表由代码列出，模型只判断要不要讲；漏答的表格照讲', () => {
  const text = ['## 缺陷与研究方向', '| 序号 | 缺陷 | 研究方向 |', '|---|---|---|', '| 1 | 冲动作答 | 先想再说 |', '| 2 | **顾此失彼** | 分工 |', '| 3 | 记不住 | 外部记忆 |', '',
    '常见做法：', '1. 分段说：先说结论', '   说明一行', '2. 画草图：边画边想', '3. 找人复述：检查理解', '', '1. 这一项是一整句很长的话根本不是名称不能当清单', '2. 另一项也是一整句很长的话根本不是名称不能当清单', '3. 甲', '',
    '```', '1. 代码甲', '2. 代码乙', '3. 代码丙', '```', '后来又列了一次', '| 缺陷 | 例子 |', '|---|---|', '| 冲动作答 | 一 |', '| 顾此失彼 | 二 |', '| 记不住 | 三 |'].join('\n');
  const doc = { ...source, fullText: text };
  const found = sourceLists([doc]);
  assert.deepEqual(found[0].rows?.[normalizeQuote('顾此失彼')], [{ name: '研究方向', text: '分工' }], '保留整行');
  assert.deepEqual(found.map(({ title, items, table }) => ({ title, items, table })), [{ title: '缺陷与研究方向', items: ['冲动作答', '顾此失彼', '记不住'], table: true }, { title: '常见做法', items: ['分段说', '画草图', '找人复述'], table: false }]);
  assert.match(inventoryRequest(text, '写讲座', found), /\[1\] 表格「缺陷与研究方向」：冲动作答、顾此失彼、记不住/);
  const judged = (list: object[]) => parseInventory({ lists: [{ title: '同一组', items: ['冲动作答', '记不住'] }], found: list }, [doc], found);
  assert.deepEqual(judged([{ n: 1, must: false, why: '随口举例' }, { n: 2, must: true }]).lists.map((x) => x.title), ['常见做法', '同一组']);
  assert.deepEqual(judged([{ n: 1, must: false, why: '随口举例' }, { n: 2, must: true }]).skipped, ['「缺陷与研究方向」（随口举例）']);
  assert.deepEqual(judged([]).lists.map((x) => [x.id, x.title]), [[1, '缺陷与研究方向']], '没答到的：表格照讲，编号列表不讲；重复的不再收');
  assert.throws(() => parseInventory({ lists: [] }, [doc], found), /缺少 found/);
  // 超出上限的不丢：归内容最相近的一章，由它核对缺哪几项
  const many = Array.from({ length: 18 }, (_, i) => ({ title: '组' + i, items: ['项' + i + '甲', '项' + i + '乙'], table: true }));
  const full = parseInventory({ lists: [], found: [] }, [doc], many);
  assert.deepEqual([full.lists.length, full.extra.map((x) => x.title)], [16, ['组16', '组17']]);
  assert.deepEqual(assignExtras([{ heading: '甲章' }, { heading: '乙章', points: ['讲项17甲'] }], full.extra).map((x) => x.map((y) => y.title)), [[], ['组17']]);
  assert.deepEqual(missingItems(full.extra[1], '这里讲了项 17 甲。'), ['项17乙']);
  assert.deepEqual(missingItems({ id: 1, title: '甲', items: ['边听边说 / 边想边说', '只听 / 不说'] }, '边想边说与边听边说不同，也有人只听。'), ['只听 / 不说']);
  // 小标题：前文写明有几个、实际也正好有几个才收；转义编号去掉，网页残留的“# %”不打断，整句正文不当组名
  const listsOf = (...lines: string[]) => sourceLists([{ ...source, fullText: lines.join('\n') }]).map(({ title, items, table }) => ({ title, items, table }));
  const groups = listsOf('# 资料', '## 三个方向', '### 1\\. 记忆外置', '说明。', '#### 细节', '### 2\\. **分工协作**：各做一段', '# %', '### 3. 先想再说', '## 演讲逻辑', '这里可以讲几个自己观察到的现象。', '| 环节 | 说明 |', '|---|---|', '| 1\\. 开场设问 | 一 |', '| 2\\. 中段展开 | 二 |', '| 3\\. 收尾回扣 | 三 |');
  assert.deepEqual(groups, [{ title: '演讲逻辑', items: ['开场设问', '中段展开', '收尾回扣'], table: true }, { title: '三个方向', items: ['记忆外置', '分工协作', '先想再说'], table: false }]);
  assert.deepEqual(listsOf('## 相关研究', '有三项研究值得看。', '**1\\. 甲研究（2020）**', '说明。', '**2\\. 乙研究（2021）**', '说明。', '**3\\. 丙研究（2022）**', '说明。', '## 用法', '常见的有四种模式：', '**先听后说**', '一。', '**边听边说**', '二。', '**只听不说**', '三。', '**只说不听**', '四。').map((x) => [x.title, x.items]),
    [['相关研究', ['甲研究', '乙研究', '丙研究']], ['用法', ['先听后说', '边听边说', '只听不说', '只说不听']]], '整行加粗也算');
  assert.deepEqual(listsOf('# 文章', '## 一、概念介绍', '甲。', '### 1. 来历', '### 2. 含义', '### 3. 区别', '## 二、天生还是后天', '有两种看法。', '## 三、与智商的关系', '丙。'), [], '章节目录不是清单');
  assert.deepEqual(listsOf('## 近年研究', '**1\\. 甲研究（2020）**', '说明。', '**2\\. 乙研究**', '**3\\. 丙研究**').map((x) => x.items), [['甲研究', '乙研究', '丙研究']], '整行加粗又从一起连续编号的，没写数目也收');
  assert.deepEqual(listsOf('## 近年研究', '**2. 甲研究**', '**3. 乙研究**', '**5. 丙研究**', '## 其他', '**甲说法**', '**乙说法**', '**丙说法**'), [], '断号的、没编号也没写数目的不收');
  assert.deepEqual(listsOf('## 三种机制', '### 机制一：检索失败', '### 机制二：组织太慢', '### 机制三：自我监控').map((x) => x.items), [['检索失败', '组织太慢', '自我监控']], '名称在“机制一”后面');
  assert.deepEqual(['第一层：听懂', '方法 2：复述', '1. 步骤一：设问', '统一：口径', '机制一'].map(bareName), ['听懂', '复述', '设问', '统一：口径', '机制一']);
  assert.equal(rowName('| 机制一 | 检索失败 | 说明 |'), '检索失败');
  assert.deepEqual(listsOf('## 五个方向', '### 1. 甲方向', '### 2. 乙方向', '### 3. 丙方向'), [], '数目对不上的不收，免得列成残缺清单');
  assert.ok(isArrangement({ id: 1, ...groups[0] }, '讲座', []) && !isArrangement({ id: 2, ...groups[1] }, '讲座', []), '讲稿怎么安排的表不算必讲');
  const listed = (title: string) => isArrangement({ id: 4, title, items: ['延伸思考', '延伸表达'], listed: true }, '讲座', []);
  assert.deepEqual(['对整个系列讲座的补充', '工具的四种作用', '两种机制的差异', '四场讲座的差异化定位', '建议的演讲逻辑'].map(listed), [false, false, false, true, true]);
  const under = { id: 3, title: '讲座一：为什么说得慢', items: ['甲', '乙'] };
  assert.ok(isArrangement(under, '讲座', []) && !isArrangement({ ...under, listed: true }, '讲座', []), '组名只是所在的小标题时，不因为提到讲座就去掉');
});

it('必讲清单由代码落到章节：没人认领的归内容最相近的一章', () => {
  const [list] = parseInventory({ lists: [{ title: '方案', items: ['甲方案', '乙方案', '丙方案'] }, { title: '单项', items: ['甲方案'] }] }, [source]).lists;
  assert.deepEqual(list.items, ['甲方案', '乙方案'], '资料里没有的去掉');
  const outline = [{ heading: '检验', focus: '怎么检验', cards: [2] }, { heading: '方案', focus: '有哪些方案', cards: [1] }];
  const cards = [{ id: 1, claim: '甲方案延迟高', quote: '甲方案先听完再回答' }, { id: 2, claim: '要检验', quote: '独立数据' }];
  assert.equal(unclaimed([list], outline).length, 1);
  assert.deepEqual(assignLists(outline, [list], cards).map((c) => (c as { must?: string[] }).must), [undefined, ['甲方案', '乙方案']]);
});

/** 跑一遍完整流程；fill 为补写的正文，supported 为补写内容是否有依据 */
async function run(t: { after: (fn: () => void) => void }, fill: string, supported: boolean, prompt = '根据附件整理一篇团队分享讲稿，html格式，约2000字', own: (text: string) => string | undefined = () => undefined, docs = [source], window = 0) {
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(window ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'strong', max_model_len: window }] }));
      return;
    }
    let raw = '';
    for await (const c of req) raw += c;
    const text = JSON.parse(raw).messages.at(-1).content as string;
    calls.push(text);
    const reply = own(text) ?? (text.includes('交付前验收：') ? (/边听边想/.test(text) ? '{"gaps":[]}'
        : '{"gaps":[{"chapter":1,"kind":"missing","text":"一共有两种方案。","need":"缺乙方案","names":["乙方案"]}]}')
      : text.includes('没讲全或断开的地方。返回') ? JSON.stringify({ blocks: [{ from: 1, to: 1, text: '一共有两种方案。甲方案先听完再回答。\n\n' + fill }] })
      : text.includes('逐句核对下面稿件') ? JSON.stringify({ sentences: draftSentences(text).map((x) => ({ n: x.n, kind: supported || !fill.startsWith(x.text) ? 'fact' : 'none', quote: '乙方案边听边想，把思考藏在后台进行' })) })
      : groundingReply(text) ?? (text.includes('"alternatives"') ? '{"audience":"团队","purpose":"","thesis":"要检验","thread":"","alternatives":[]}'
      : text.includes('检查资料本身') ? '{"doubts":[]}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '甲方案延迟高', quote: '甲方案先听完再回答', caveat: '' }, { claim: '要用独立数据检验', quote: '两种方案都要用独立数据来检验效果', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('对照原文检查大纲') ? '{"problems":[]}'
      : text.includes('定稿核对') ? '{"issues":[],"cleared":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}' : text.includes('{"edits"') ? '{"edits":[]}' : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('只列大纲') ? '{"title":"两种方案","outline":[{"heading":"方案","focus":"有哪些","claim":"有两种方案","must":["乙方案"],"doc":1,"line":1,"cards":[1]},{"heading":"检验","focus":"怎么检验","claim":"要用独立数据","because":"有两种方案","doc":1,"line":3,"cards":[2]}]}'
      : text.includes('只写第 1 章') ? '一共有两种方案。甲方案先听完再回答。\n\n> 结论：方案有两种。'
      : '两种方案都要用独立数据检验。\n\n> 结论：要用独立数据。'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' });
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt, docs, tables: 0 })!;
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await writeChapters({
    plan: match.plan, prompt, docs, settings, stages: stagesFromDag(match.dag, settings, endpoint('light')),
    context: '', emit: (e) => events.push(e), save: (s) => (checkpoint = s), record: () => {}, remaining: () => 1_000_000,
  });
  const file = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []))[0];
  const html = getStoredArtifact(file.artifactId)!.buffer.toString('utf8');
  return { calls, html, text: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), saved: JSON.parse(checkpoint.slice('chapters-v1\n'.length)) };
}
const accepts = (calls: string[]) => calls.filter((c) => c.includes('交付前验收：')).length;

it('缺项补写并核对后放进正文，复验合格才算通过', async (t) => {
  const { calls, text, saved } = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true);
  assert.deepEqual(saved.sections[0].paragraphs.slice(0, 2), ['一共有两种方案。甲方案先听完再回答。', '乙方案边听边想，把思考藏在后台进行。']);
  assert.equal(accepts(calls), 2, '补完再验一次');
  assert.match(calls.find((c) => c.includes('没讲全或断开的地方。返回'))!, /L2 乙方案边听边想/);
  assert.doesNotMatch(text, /未达标/);
  assert.equal(saved.accepted, true);
});

it('补写没有依据的不放进正文，交付说明最前面标明未达标', async (t) => {
  const { text, saved } = await run(t, '乙方案市场反响热烈。', false);
  assert.ok(!JSON.stringify(saved.sections).includes('反响热烈'));
  assert.match(text, /^\*\*未达标\*\*：补写后仍有 1 处不合格[^]*第 1 章「一共有两种方案。」缺乙方案/);
});

it('图示与正文不一致时带着原因重画，画对了才用', async (t) => {
  const figure = (title: string) => JSON.stringify({ figures: [{ after: 1, diagram: { type: 'compare', title, subtitle: '', columns: ['甲方案', '乙方案'], rows: [{ title: '方式', cells: ['先听完', '边听边想'] }, { title: '延迟', cells: ['较高', '较低'] }], highlight: '' } }] });
  const { calls, saved } = await run(t, '乙方案边听边想，把思考藏在后台进行。', true, '根据附件整理一篇团队分享讲稿，html格式，约2000字，要有svg配图', (text) =>
    text.includes('配图，只返回') ? figure(text.includes('图与正文不一致：') ? '改对的图' : '标混的图')
    : text.includes('核对图示与正文是否一致') ? figureReply(text, text.includes('标混的图') ? ['图里把乙方案的做法写在甲方案下'] : []) : undefined);
  assert.equal(saved.sections[0].figures[0].spec.title, '改对的图');
  assert.ok(calls.some((c) => c.includes('配图，只返回') && c.includes('图与正文不一致：图里把乙方案的做法写在甲方案下')));
});

it('关系图一直画不成时，由代码画 SVG 步骤图', async (t) => {
  const { html } = await run(t, '乙方案边听边想，把思考藏在后台进行。', true, '根据附件整理一篇团队分享讲稿，html格式，约2000字，要有svg配图', (text) =>
    text.includes('配图，只返回') ? '不是 JSON'
    : text.includes('只写第') ? '### 先听\n\n甲方案先听完再回答。\n\n### 再答\n\n' + (text.includes('只写第 1 章') ? '一共有两种方案。' : '两种方案都要用独立数据检验。') + '乙方案边听边想。\n\n> 结论：要检验。' : undefined);
  assert.equal(html.match(/<section id/g)?.length, 2);
  assert.equal(html.match(/<svg/g)?.length, 2, '每章都有 SVG');
  assert.ok(html.includes('先听') && !html.includes('<ol class="flow">'));
});

it('连续几章画图失败后，后面每章仍请强模型画、能改一次，总次数不超过章数的三倍，缺图的章节由代码画', async (t) => {
  const heads = ['甲', '乙', '丙', '丁'];
  const { html, calls } = await run(t, '乙方案边听边想。', true, '根据附件写一份深度报告，html格式，约8000字，要有svg配图', (text) =>
    text.includes('配图，只返回') ? '不是 JSON'
    : text.includes('只列大纲') ? JSON.stringify({ title: '两种方案', structure: 'report', outline: heads.map((x) => ({ heading: x + '章', focus: x + '章讲什么', claim: x + '方案要检验', because: '实测', words: 2000, cards: [1, 2] })) })
    : text.includes('只写第') ? '这是' + /只写第 (\d)/.exec(text)![1] + '号章节的内容，一共有两种方案。\n\n> 结论：要检验。' : undefined);
  const chapters = html.match(/<section id/g)!.length;
  assert.ok(chapters >= 3);
  assert.equal(html.match(/<svg/g)?.length, chapters);
  const asked = calls.filter((c) => c.includes('配图，只返回'));
  assert.ok(asked.length <= chapters * 3, '画图请求 ' + asked.length);
  for (let i = 1; i <= chapters; i++) assert.ok(asked.some((c) => c.includes('为第 ' + i + ' 章')), '第 ' + i + ' 章没有试过');
});

it('没有关系图时，图里写的是各项的说明，不是把小标题列一遍', () => {
  const body = ['### 先听后答', '模型听完整句再回答，延迟较高。', '### 边听边想', '思考放在后台进行，用户感觉不到等待。'];
  assert.deepEqual(figureItems(body), ['先听后答：模型听完整句再回答，延迟较高。', '边听边想：思考放在后台进行，用户感觉不到等待。']);
  assert.deepEqual(figureItems(['甲方案先听完再回答，延迟较高。乙方案把思考藏在后台进行。'], [['甲方案', '乙方案']]), ['甲方案先听完再回答，延迟较高。', '乙方案把思考藏在后台进行。'], '名称不写两遍');
  // 两组清单不混在一张图里，也不截断
  const mixed = ['- **论文一**：讲先听后答的做法。', '- **论文二**：讲边听边想的做法。', '- **论文三**：讲双流并行的做法。', '再看模块。', '- **模块甲**：负责听懂用户的话。', '- **模块乙**：负责把话说出来。'];
  assert.deepEqual(figureItems([mixed.join('\n')]).map((x) => x.slice(0, 3)), ['论文一', '论文二', '论文三']);
  assert.deepEqual(figureItems(['甲方案先听完再回答，延迟较高。'], [['甲方案', '乙方案']]), [], '组内缺一项就不画');
  assert.deepEqual(figureItems(['### 只有标题', '### 也只有标题']), [], '光有小标题不算');
});

it('资料里只剩名字的提法：不进要点和大纲，正文提到也会去掉，只在交付说明里列', async (t) => {
  const { calls, saved, text } = await run(t, '乙方案边听边想，把思考藏在后台进行。', true, undefined, (x) =>
    x.includes('检查资料本身有没有问题') ? JSON.stringify({ doubts: [], counts: [{ quote: '认知四象限示意图', name: '四象限', n: 4, items: [], listed: false }] })
    : x.includes('改写第 2 章') ? JSON.stringify({ blocks: [{ from: 1, to: 1, text: '四象限标出了两类方案的位置。两种方案都要用独立数据来检验效果。' }] })
    : x.includes('只写第 2 章') ? '四象限说明了两类方案的位置。两种方案都要用独立数据检验。\n\n> 结论：要检验。' : undefined,
    [doc(source.fullText + '\n认知四象限示意图')]);
  assert.equal(saved.sourceDoubts[0].name, '四象限');
  assert.match(calls.find((c) => c.includes('只列大纲'))!, /正文、章名和图里都不要提「四象限」/);
  assert.ok(!JSON.stringify(saved.sections).includes('四象限'));
  assert.match(text, /名单缺失.*四象限/);
  assert.doesNotMatch(text, /第 2 章[^\n]*四象限/, '已删掉的不再算未达标');
});

it('改写后按问题逐个比较：原稿里就有、复验才点名的不算新添', () => {
  const gap = (names: string[], text = '', kind: 'missing' | 'broken' = 'missing') => ({ chapter: 0, kind, text, need: '缺', names });
  const before = { paragraphs: ['一共四种作用。这一句原来就不通。'], takeaway: '' };
  const was = [gap(['延伸理解能力']), gap(['压缩信息'])];
  assert.deepEqual(repairOutcome(was, [gap(['压缩信息']), gap([], '这一句原来就不通。', 'broken')], before), { fixed: 1, added: 0 });
  assert.deepEqual(repairOutcome(was, [...was, gap([], '改写后新写坏的一句。', 'broken')], before), { fixed: 0, added: 1 });
});

it('清单条目后半句没有依据时只去掉那一部分，不整条删', () => {
  const items = ['- **甲方案**：先听完再回答，延迟较高，例如某公司的客服。'];
  assert.ok(isItem(items[0]) && !isItem('这是一句普通的叙述。') && isItem('甲方案很慢。', ['甲方案']));
  const trim = (x: object) => parseTrims({ edits: [{ n: 1, quote: '甲方案先听完再回答，延迟较高', new: '- **甲方案**：先听完再回答，延迟较高。', ...x }] }, items, [source], '').get(0);
  assert.equal(trim({}), '- **甲方案**：先听完再回答，延迟较高。');
  assert.equal(trim({ quote: '资料里没有的一句话' }), undefined, '抄不出依据的不收');
  assert.equal(trim({ new: items[0] + '再补一句。' }), undefined, '变长的不收');
});

it('流程里：清单条目被判没有依据时先去掉无据部分，名称留在成稿', async (t) => {
  const { html, calls } = await run(t, '乙方案边听边想。', true, undefined, (text) =>
    text.includes('只写第 1 章') ? '一共有两种方案。\n\n- **甲方案**：先听完再回答，例如某公司的客服。\n- **乙方案**：边听边想，把思考藏在后台进行。\n\n> 结论：方案有两种。'
    : text.includes('原本要整条删掉') ? '{"edits":[{"n":1,"quote":"甲方案先听完再回答，延迟较高","new":"- **甲方案**：先听完再回答。"}]}'
    : text.includes('逐句核对下面稿件') ? JSON.stringify({ sentences: draftSentences(text).map((x) => ({ n: x.n, kind: x.text.includes('某公司') ? 'none' : 'fact', quote: '乙方案边听边想，把思考藏在后台进行' })) }) : undefined);
  assert.equal(calls.filter((c) => c.includes('原本要整条删掉')).length, 1);
  assert.match(html, /甲方案<\/strong>：先听完再回答。/);
  assert.doesNotMatch(html, /某公司/);
});

it('只剩图注的“四象限”由代码找出来，模型漏报也算名单缺失', () => {
  const only = doc('为便于理解而构建的四象限模型，横轴是快慢，纵轴是深浅、难易、远近、高低。');
  assert.deepEqual(frameNames(only.fullText), ['四象限']);
  assert.match(sourceDoubtRequest(only.fullText), /必须逐个写进 counts.*四象限/);
  assert.equal(parseSourceDoubts({ doubts: [], counts: [] }, [only])[0]?.name, '四象限');
  assert.equal(parseSourceDoubts({ doubts: [], counts: [] }, [doc('四象限模型：第一象限是快而浅，第二象限是慢而深。')]).length, 0);
});

it('整理口吻由代码找出来，只收没有改动事实的改法', () => {
  const items = voiced('资料直接给出了这一判断：延迟可能来自先听后答。提问者关心 3 件事。资料没有写原因。用户感觉到停顿。');
  assert.deepEqual(items, ['资料直接给出了这一判断：延迟可能来自先听后答。', '提问者关心 3 件事。']);
  const got = (text: string, n = 1) => parseVoice({ edits: [{ n, new: text }] }, items).get(n - 1);
  assert.equal(got('延迟可能来自先听后答。'), '延迟可能来自先听后答。');
  assert.equal(got('延迟来自先听后答。'), undefined, '丢了限定词');
  assert.equal(got('关心 4 件事。', 2), undefined, '改了数字');
  assert.equal(got('', 2), undefined, '带数字的句子不能整句去掉');
  assert.equal(got('可能应当换一套全新的硬件架构方案。'), undefined, '带进新内容');
  assert.equal(dropBackrefs('上一章末尾提到，延迟有两个来源。如前文所述，它可以藏起来。'), '延迟有两个来源。如前文所述，它可以藏起来。');
});

it('带引号的原话在资料里找得到时，模型说没有依据也不删', () => {
  const section = { paragraphs: ['有人说：“把思考藏在后台进行。”这是编的一句话。'], takeaway: '' };
  const units = sentenceUnits(section);
  const out = applySentences(section, units, units.map((u) => ({ n: u.n, kind: 'none', next: '' })), [source], '', { whole: true, strict: true });
  assert.match(out.section.paragraphs.join(), /把思考藏在后台进行/);
  assert.doesNotMatch(out.section.paragraphs.join(), /编的一句/);
  // 引文里有两句时不切开，否则引号只剩一半
  const two = sentenceUnits({ paragraphs: ['客户的原话是：「甲方案先听完再回答，延迟较高。乙方案边听边想，把思考藏在后台进行。」后面是说明。'], takeaway: '' });
  assert.deepEqual(two.map((u) => u.text.length > 30), [true, false]);
  assert.ok(quotesSource(two[0].text, [source]) && quotesSource('客户说：「甲方案先听完再回答，延迟较高。', [source]));
  assert.equal(sentenceUnits({ paragraphs: ['他说：「没有写完的引号。后面一句。再一句。'], takeaway: '' }).length, 3, '引号没配上时照旧按句切');
});

it('写后面的章节时附上前面各章已讲清的内容', async (t) => {
  const { calls } = await run(t, '乙方案边听边想。', true);
  assert.match(calls.find((c) => c.includes('只写第 2 章'))!, /前面各章已经讲清的内容[^]*第 1 章：[^]*甲方案延迟高/);
  assert.doesNotMatch(calls.find((c) => c.includes('只写第 1 章'))!, /前面各章已经讲清的内容/);
});

it('论文图要有做法：序号不当名称，只有年份的不算说明', () => {
  assert.deepEqual(figureItems(['### 第一篇：双流模型\n2024 年。\n### 第二篇：后台思考\n2025 年。']), []);
  assert.deepEqual(figureItems(['### 第一篇：双流模型\n一路说话、一路思考。\n### 第二篇：后台思考\n把思考放到后台进行。']), ['双流模型：一路说话、一路思考。', '后台思考：把思考放到后台进行。']);
});

it('一个概念只归一章主讲：讲它的要点移过去，别章拿不到它的原文', () => {
  const docs = [doc('双流模型一边说话一边思考。\n双流模型需要单独训练。\n后台思考把推理藏起来。')];
  const card = (id: number, claim: string) => ({ id, claim, quote: claim });
  const cards = [card(1, '双流模型一边说话一边思考'), card(2, '双流模型需要单独训练'), card(3, '后台思考把推理藏起来'), card(4, '检验要用独立数据')];
  const chapter = (heading: string, list: number[], defines: string[]) => ({ heading, focus: '', cards: list, defines, must: ['双流模型'] });
  const out = assignConcepts([chapter('一', [1], ['双流模型']), chapter('二', [2, 3, 4], ['双流模型', '后台思考'])], cards, docs);
  assert.deepEqual(out.map((c) => c.cards), [[1, 2], [3, 4]]);
  assert.deepEqual(out.map((c) => c.defines), [['双流模型'], ['后台思考']]);
  assert.deepEqual(out.map((c) => c.must), [['双流模型'], []], '必讲项也只留给主讲章');
  const skip = belongsElsewhere(out, 1);
  assert.deepEqual([skip('双流模型需要单独训练。'), skip('后台思考和双流模型不同。'), skip('无关的话。')], [true, false, false]);
  assert.doesNotMatch(passages(docs, [{ doc: 1, line: 3 }], 2000, skip), /双流模型/);
  // 只有一条要点的章不能搬空；报告第一章是结论，不动
  assert.deepEqual(assignConcepts([chapter('一', [1], ['双流模型']), chapter('二', [2], [])], cards, docs)[1].cards, [2]);
  assert.deepEqual(assignConcepts([chapter('一', [1, 3], ['双流模型']), chapter('二', [2], ['双流模型'])], cards, docs, 1)[0].cards, [1, 3]);
});

it('说稿子怎么策划的要点只给大纲，不进各章依据', async (t) => {
  const text = source.fullText + '\n第三场可以改名叫后台思考之谜。\n建议时长四十分钟。';
  const { calls, saved } = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true, undefined, (x) => x.includes('通读下面这一段原文') ? JSON.stringify({ cards: [
    { claim: '甲方案延迟高', quote: '甲方案先听完再回答', caveat: '' }, { claim: '要用独立数据检验', quote: '两种方案都要用独立数据来检验效果', caveat: '' }, { claim: '乙方案边听边想', quote: '乙方案边听边想', caveat: '' },
    { claim: '第三场改名', quote: '第三场可以改名叫后台思考之谜', caveat: '', plan: true }] }) : undefined, [doc(text)]);
  assert.match(calls.find((c) => c.includes('只列大纲'))!, /关于稿子本身的安排[^]*第三场改名/);
  assert.ok(!saved.cards.some((c: { plan?: boolean }) => c.plan));
  assert.equal(saved.planNotes.length, 1);
});

it('“这句话”前面没有话，算断开；改写带进来的第二段结论去掉', () => {
  const sec = (...paragraphs: string[]) => ({ paragraphs, takeaway: '' });
  assert.equal(orderProblems(sec('### 核心', '这句话是本章的核心，说明了两件事。'), 0).length, 1);
  assert.equal(orderProblems(sec('他说：「先想后说。」', '这句话是本章的核心。'), 0).length, 0);
  const got = parseRepairs({ blocks: [{ from: 1, to: 1, text: '甲方案先听完再回答，延迟较高。\n\n结论：方案有两种。' }] }, sec('甲方案先听完再回答，延迟较高。'));
  assert.equal(got.blocks[0].text, '甲方案先听完再回答，延迟较高。');
});

it('论文图的真实形态：篇名带年份、后面只有“某某参与”，都不算说明', () => {
  const paper = (n: string, name: string, line: string) => '### 第' + n + '篇：' + name + '（2024）\n' + line;
  assert.deepEqual(figureItems([paper('一', '双流模型', '某某大学参与。'), paper('二', '后台思考', '2025 年，某某参与。')]), []);
  assert.deepEqual(figureItems(['第一篇：双流模型（2024），某某参与。第二篇：后台思考（2025）。'], [['双流模型', '后台思考']]), []);
  assert.deepEqual(figureItems([paper('一', '双流模型', '某某大学参与。它一路说话、一路思考。'), paper('二', '后台思考', '把思考放到后台进行。')]).map((x) => /一路说话|放到后台/.test(x)), [true, true]);
});

it('小标题写成二级标题也能显示，不露出井号', () => {
  const got = markdownChapter('## 1. 界面不稳定\n接触后会反应。\n\n## 2. 导电率不足\n\n室温下偏低。\n\n> 本章结论：有两个难点。') as { paragraphs: string[]; takeaway: string };
  assert.deepEqual(got.paragraphs, ['### 1. 界面不稳定\n接触后会反应。', '### 2. 导电率不足', '室温下偏低。']);
  assert.equal(got.takeaway, '有两个难点。');
});

it('读者验收的意见由代码核实原句；要的就是策划方案时不报没用', () => {
  const outline = [{ heading: '方案', focus: '有哪些', ask: '两种方案怎么选' }];
  const sections = [{ paragraphs: ['这一讲建议时长四十分钟。甲方案先听完再回答。'], takeaway: '' }];
  const data = { gaps: [{ chapter: 1, kind: 'useless', text: '这一讲建议时长四十分钟。', need: '在说安排' }, { chapter: 1, kind: 'unclear', text: '稿件里没有的句子', need: '看不懂' }, { chapter: 1, kind: 'unanswered', text: '方案', need: '没说怎么选' }] };
  const got = parseReader(data, outline, sections, false);
  assert.deepEqual(got.map((g) => g.kind), ['useless', 'unanswered']);
  assert.match(got[1].need, /两种方案怎么选/);
  assert.deepEqual(parseReader(data, outline, sections, true).map((g) => g.kind), ['unanswered']);
  assert.deepEqual(stillThere(got, sections, () => false).length, 2);
  assert.deepEqual(stillThere(got, [{ paragraphs: ['甲方案先听完再回答。'], takeaway: '' }], () => true), []);
  assert.deepEqual(['整理成讲座策划方案', '写一份会议纪要', '梳理这次讨论的过程', '讲讲两种方案怎么选', '整理4个讲座的内容'].map(wantsProcess), [true, true, true, false, false]);
  const cut = takeSkipped({ paragraphs: ['正文。', '舍弃：L12 与问题无关'], takeaway: '结论句。\n舍弃：无' });
  assert.deepEqual(cut, { section: { paragraphs: ['正文。'], takeaway: '结论句。' }, skipped: 'L12 与问题无关' });
});

const useless = (text: string, line: string) => text.includes('读者验收：') ? JSON.stringify({ gaps: text.includes(line) ? [{ chapter: 2, kind: 'useless', text: line, need: '在说讲座安排，应讲怎么检验' }] : [] }) : undefined;
it('跑题的段落改写并复验；读者验收看不到附件，至多两次请求', async (t) => {
  const line = '这一讲建议时长四十分钟。';
  const { calls, saved, text } = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true, undefined, (x) => useless(x, line)
    ?? (x.includes('改写第 2 章') ? JSON.stringify({ blocks: [{ from: 1, to: 1, text: '两种方案都要用独立数据检验{L3}。' }] }) : undefined)
    ?? (x.includes('只写第 2 章') ? '两种方案都要用独立数据检验。' + line + '\n\n> 结论：要用独立数据。\n\n舍弃：L1 与检验无关' : undefined));
  const read = calls.filter((c) => c.includes('读者验收：'));
  assert.equal(read.length, 2);
  assert.match(read[0], /用户的要求：根据附件整理一篇团队分享讲稿[^]*目标读者：团队[^]*读者问题：/);
  assert.doesNotMatch(read[0], /L\d+ |论文讨论/, '不给附件');
  assert.ok(!JSON.stringify(saved.sections).includes('四十分钟'));
  assert.ok(!JSON.stringify(saved.sections.map((s: { paragraphs: string[] }) => s.paragraphs)).includes('舍弃'));
  assert.ok(saved.reviewed.some((x: string) => /第 2 章没有采用的要点：L1 与检验无关/.test(x)));
  assert.doesNotMatch(text, /未达标/);
});

it('改不掉的跑题单句去掉，没回答读者问题的写进未达标；要的就是策划方案时，安排照样保留', async (t) => {
  const line = '这一讲建议时长四十分钟。';
  const own = (x: string) => useless(x, line) ?? (x.includes('改写第 2 章') ? '{"blocks":[]}' : x.includes('只写第 2 章') ? '两种方案都要用独立数据检验。' + line + '\n\n> 结论：要用独立数据。' : undefined);
  const bad = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true, undefined, own);
  assert.doesNotMatch(JSON.stringify(bad.saved.sections), /四十分钟/);
  assert.ok(bad.saved.reviewed.some((x: string) => /第 2 章删去改不好的一句：.*四十分钟/.test(x)));
  const open = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true, undefined, (x) => x.includes('读者验收：') ? '{"gaps":[{"chapter":2,"kind":"unanswered","text":"检验","need":"没说用什么数据"}]}' : own(x));
  assert.match(open.text, /^\*\*未达标\*\*[^]*没说用什么数据/);
  const plan = await run(t, '乙方案边听边想，把思考藏在后台进行{L2}。', true, '根据附件写一份讲座策划方案，html格式，约2000字', own);
  assert.doesNotMatch(plan.text, /未达标/);
  assert.match(JSON.stringify(plan.saved.sections), /四十分钟/);
  assert.doesNotMatch(plan.calls.find((c) => c.includes('只写第 2 章'))!, /不介绍这份稿子/);
});

it('改写留下的重复段落、同名或空小标题、跳号由代码修好', () => {
  const long = '甲方案先听完再回答，所以延迟较高；它的好处是回答完整，适合对准确性要求高的场合，也更容易检验。';
  const s = { paragraphs: ['### 一、甲方案\n' + long, long.replace('所以', ''), '### 三、乙方案', '### 三、乙方案\n边听边想。', '#### 1. 做法\n后台思考。', '#### 3. 效果\n延迟低。', '### 五、空的'], takeaway: '' };
  assert.equal(tidyStructure(s), 5);
  assert.deepEqual(s.paragraphs, ['### 一、甲方案\n' + long, '### 二、乙方案\n边听边想。', '#### 1. 做法\n后台思考。', '#### 2. 效果\n延迟低。']);
  const fine = { paragraphs: ['### 一、甲\n内容。', '### 二、乙\n内容。', '```\n### 三\n```'], takeaway: '' };
  assert.equal(tidyStructure(fine), 0);
  // 标题以小数或多级编号开头时，点号前的数字不是小节编号，原样保留；真正的编号照常接着排
  const decimals = { paragraphs: ['### 87.79% 是怎么算的\n内容甲。', '### 87.79% 只覆盖终检\n内容乙。', '### **3.5** 小时停机\n内容丙。', '#### 1.1 起点\n内容丁。', '#### 1.2 经过\n内容戊。'], takeaway: '' };
  assert.equal(tidyStructure(decimals), 0);
  const mixed = { paragraphs: ['### 1. 起点\n内容甲。', '### 2.5 倍的差距\n内容乙。', '### 3．经过\n内容丙。', '### 4.结尾\n内容丁。'], takeaway: '' };
  tidyStructure(mixed);
  assert.deepEqual(mixed.paragraphs.map((x) => x.split('\n')[0]), ['### 1. 起点', '### 2.5 倍的差距', '### 2．经过', '### 3.结尾']);
  const only = { paragraphs: ['### 只有标题'], takeaway: '' };
  tidyStructure(only);
  assert.deepEqual(only.paragraphs, ['### 只有标题'], '不删空');
});

it('讲座怎么分场的清单不算必讲；说有三句话只引出一句要报', () => {
  const list = (title: string, items: string[]) => ({ id: 1, title, items });
  assert.ok(isArrangement(list('系列的四场讲座', ['甲', '乙']), '讲座', []));
  assert.ok(isArrangement(list('四个部分', ['思考之谜', '双流之争']), undefined, ['第三场叫思考之谜', '第四场叫双流之争']));
  assert.ok(!isArrangement(list('五篇论文', ['双流模型', '后台思考']), '讲座', ['第三场改名']));
  const three = (...rest: string[]) => orderProblems({ paragraphs: ['客户说得很清楚，有三句话特别值得记住。', ...rest], takeaway: '' }, 0);
  assert.match(three('「先想后说。」')[0].need, /只引出 1 句/);
  assert.equal(three('「先想后说。」「边想边说。」「说完再想。」').length, 0);
});

it('编号的小节标题和总起句不当成图里的项目；书稿式说法和整理口吻能找出来', () => {
  assert.deepEqual(figureItems(['### 一、起点\n先听完整个问题再开始思考。\n### 二、转折\n把思考放到后台去进行。']), []);
  assert.deepEqual(figureItems(['- **快速系统**：它分为以下几个部分来理解。\n- **慢速系统**：把思考放到后台去进行。']), []);
  assert.equal(voiced('第6章已经讲过这个区别。讨论中一直强调延迟。原文所倾向的是后者。资料对这个问题没有定论。普通的一句。').length, 4);
  assert.equal(parseVoice({ edits: [{ n: 1, new: '这个区别在于延迟。' }] }, ['第6章已经讲过，这个区别在于延迟。']).get(0), '这个区别在于延迟。');
  assert.equal(dropBackrefs('第6章已经讲过，延迟有两个来源。'), '延迟有两个来源。');
});

it('核对时按句子去找用词最接近的原文', () => {
  const far = doc([...Array(60)].map((_, i) => '第' + i + '段闲聊天气和午饭的安排。').join('\n') + '\n思考藏在后台时，用户感觉不到停顿。');
  assert.match(nearestLines([far], ['把思考放到后台，用户就感觉不到停顿。'], 300), /L61 思考藏在后台时/);
});

it('下一章开头照搬上一章结论的句子去掉', () => {
  const seen = new Set<string>();
  dropRepeats({ paragraphs: ['先看延迟从哪里来。'], takeaway: '延迟主要来自先听完再思考。' }, seen);
  const next = { paragraphs: ['延迟主要来自先听完再思考。那么怎样把它藏起来？'], takeaway: '' };
  assert.equal(dropRepeats(next, seen), 1);
  assert.deepEqual(next.paragraphs, ['那么怎样把它藏起来？']);
  const same = { paragraphs: ['延迟主要来自先听完再思考。'], takeaway: '' };
  assert.equal(dropRepeats(same, seen), 0, '整章都重复时不删空');
  assert.equal(same.paragraphs.length, 1);
});

it('大纲漏了一份必讲清单时要求改大纲，仍没认领就由代码派给一章', async (t) => {
  const { calls, saved } = await run(t, '乙方案边听边想，把思考藏在后台进行。', true, undefined, (text) =>
    text.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"两种方案","items":["甲方案","乙方案"]}]}' : undefined);
  assert.ok(calls.some((c) => c.includes('\n原大纲 ') && c.includes('这份必讲清单没有一章负责')));
  assert.deepEqual(saved.outline[0].must, ['乙方案', '甲方案']);
  assert.match(calls.find((c) => c.includes('只写第 1 章'))!, /必须逐项讲到.*乙方案、甲方案/);
});

it('强模型一次读不下时仍按原流程分章写：某一篇字数不够时补写到达标，仍不够标为未达标', async (t) => {
  const plan = JSON.stringify({ title: '两讲', outline: ['讲座一：方案', '讲座一：延迟', '讲座二：检验', '讲座二：数据'].map((heading, i) => ({ heading, focus: heading + '怎么看', claim: heading + '的结论', because: '承接上一章', doc: 1, line: i < 2 ? 1 : 3, cards: [i < 2 ? 1 : 2] })) });
  const lecture = (enough: boolean) => run(t, '', true, '根据附件整理2个讲座，每个讲座不少于2000字，html格式', (text) =>
    text.includes('只列大纲') ? plan
    : text.includes('交付前验收：') ? '{"gaps":[]}'
    : text.includes('没讲全或断开的地方。返回') ? JSON.stringify({ blocks: enough ? [{ from: 1, to: 1, text: '第' + /改写第 (\d) 章/.exec(text)![1] + '章展开：' + '两种方案都要检验效果，'.repeat(190) + '用独立数据。' }] : [] })
    : text.includes('只写第') ? '两种方案都要用独立数据来检验，这是第' + /只写第 (\d)/.exec(text)![1] + '章。\n\n> 结论：要检验。' : undefined, [source], 16_000);
  const good = await lecture(true);
  assert.ok(good.calls.some((c) => /讲座1正文还差约 \d+ 字/.test(c)));
  assert.doesNotMatch(good.text, /未达标/);
  assert.match((await lecture(false)).text, /^\*\*未达标\*\*[^]*讲座1约 \d+ 字，要求不少于 2000 字/);
});
