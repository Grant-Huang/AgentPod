/** 整篇写作：定分工、列要点、审核跑题、整篇写、不够就整篇重写、只核对一轮。模型用本地假服务代替，不验证写作质量 */
import { reviewTalk } from '../server/exec/factCheck.ts';
import { figureObject } from '../server/exec/modelOutput.ts';
import { applyMends } from '../server/exec/polish.ts';
import { cutSentence, dropArrangements, withoutArrangement, wrongRows } from '../server/exec/finalSweep.ts';
import { applyFinalCheck, checkHints, endOfTopic, foreignWords, parseFinalCheck, parseFresh, relocate } from '../server/exec/finalCheck.ts';
import { applyHeadings, lacksHeadings, MAX_PARAGRAPH, parseHeadings, splitLong, tidyStars } from '../server/exec/readable.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { getStoredArtifact } from '../server/artifacts.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { writeChapters } from '../server/exec/chapterWriter.ts';
import { pieceRequest, askedWords, auditRequest, betterDraft, mergeSame, parseAudit, parsePoints, parseSplit, shareWords, pieceLacks, wordsIn, splitPiece, splitRequest, type PiecePlan } from '../server/exec/pieceWriter.ts';
import { copiedPassages, relisted, reassignLists, repeatedInside, saidAgain, similarPoints } from '../server/exec/overlap.ts';
import { matchSourceWriting, stagesFromDag } from '../server/exec/sourceDag.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent } from '../src/shared/types.ts';
import { honestHeading, type SourceDoubt } from '../server/exec/sourceDoubts.ts';
import { pieceBudget, sourceTokens, spendKind } from '../server/exec/pieceBudget.ts';
import { figureReply, groundingReply, isFigureCheck, readingReply } from './grounding-fake.ts';
import { normalizeQuote } from '../server/exec/sourceFidelity.ts';
import { withRedraw, withRework } from '../server/exec/rework.ts';

const pieces = { count: 2, name: '讲座', words: 2000, chapters: 2 };
const chapter = (heading: string, points = ['要点']) => ({ heading, ask: heading + '怎么看', points });
/** 要点的纯文本格式；parts 是 [第几篇, 各章] */
const pointsText = (...parts: [number, ReturnType<typeof chapter>[]][]) => parts.map(([n, list]) => ['# 讲座' + n, ...list.flatMap((c) => ['## ' + c.heading + ' | ' + c.ask, ...c.points.map((x) => '- ' + x)])].join('\n')).join('\n\n');
type FixText = { chapter: number; from: number; to: number; type: string; why: string; evidence: string; text: string; bad?: string };
/** 定稿核对的分块格式 */
const fixesText = (list: FixText[]) => ['【核对】第 1 章｜论断｜原句', ...list.map((x) => '【改写】第 ' + x.chapter + ' 章｜' + (x.from ? '第 ' + x.from + (x.to > x.from ? '-' + x.to : '') + ' 段' : '结论') + '｜' + x.type + '\n问题：' + x.why + (x.bad ? '\n问题句：' + x.bad : '') + '\n依据：' + (x.evidence || '无') + '\n新稿：\n' + x.text), '【完】'].join('\n');
const own = (heading: string, points: string[] = [], must: string[] = []) => ({ heading, points, must });
const section = (...paragraphs: string[]) => ({ paragraphs, takeaway: '' });

it('分工的篇数由代码核对，说明实际返回了几项', () => {
  const part = (title: string) => ({ title, question: '为什么', covers: ['甲'], leaves: '' });
  assert.equal(parseSplit({ title: '两讲', parts: [part('一'), part('二')] }, pieces).parts.length, 2);
  assert.throws(() => parseSplit({ title: '两讲', parts: [part('一')] }, pieces), /正好 2 项，实际 1 项/);
  assert.throws(() => parseSplit({ title: '两讲', parts: [part('一'), part('一')] }, pieces), /标题有重复/);
  assert.match(splitRequest('原文', pieces, false), /分几场、起什么名/);
  assert.doesNotMatch(splitRequest('原文', pieces, true), /分几场、起什么名/, '要的就是策划方案时照常写');
});

it('要点逐篇判断：合格的收下，只重列不合格的', () => {
  const got = parsePoints(pointsText([1, [chapter('甲'), chapter('乙')]], [2, [chapter('丙')]]), [0, 1], pieces);
  assert.deepEqual([...got.plans.keys()], [0]);
  assert.deepEqual(got.wrong, ['讲座2要 2 到 3 章，实际 1 章']);
  assert.deepEqual(got.shapes, ['# ## -'], '只记结构，不记文字');
});

it('要点纯文本容忍编号、加粗、围栏、开场白、前缀和分级；内容要求不放松', () => {
  const parse = (raw: string, only = [0, 1]) => parsePoints(raw, only, pieces);
  const loose = parse('好的，讲座1和讲座2的要点如下：\n```\n**讲座 1《选方案》**\n\n### 1. 方案 ｜ 怎么选？\n* 甲方案说"先听完"，见 {图}\n  - 延迟较高\n1. 提升 1.5 倍\n### 讲座1：延迟 | 为什么慢\n- 3 种原因\n# 第二讲：做检验\n## 2.1 检验\n本章回答的问题：怎么验\n- 甲\n## 第二章：数据\n- 乙\n```');
  assert.deepEqual(loose.wrong, []);
  assert.deepEqual(loose.plans.get(0), [{ heading: '方案', ask: '怎么选？', points: ['甲方案说"先听完"，见 {图}；延迟较高', '提升 1.5 倍'] }, { heading: '延迟', ask: '为什么慢', points: ['3 种原因'] }]);
  assert.deepEqual(loose.plans.get(1), [{ heading: '检验', ask: '怎么验', points: ['甲'] }, { heading: '数据', ask: '', points: ['乙'] }]);
  assert.equal(parse('## 甲 | 问\n- 一\n## 乙 | 问\n- 二', [1]).plans.get(1)?.length, 2, '只要一篇时可以不写篇名');
  assert.deepEqual(parse(pointsText([1, [chapter('甲'), chapter('甲')]], [2, [chapter('乙'), chapter('丙', [])]])).wrong, ['讲座1章名重复', '讲座2第 2 章没有要点']);
  // 上次试跑三次作废的都是嵌套 JSON：现在不认，也不会把它当成要点
  const json = JSON.stringify({ parts: [{ part: 1, chapters: [chapter('甲'), chapter('乙')] }] });
  for (const bad of [json.replace('要点', '说"要点"'), json + ']}', json.slice(0, -2), '']) assert.deepEqual(parse(bad).wrong, ['缺少讲座1', '缺少讲座2']);
});

it('审核意见里不存在的章不采用', () => {
  const plans: PiecePlan[] = [{ title: '一', question: '', covers: [], leaves: '', chapters: [chapter('甲')] }];
  assert.deepEqual(parseAudit({ drop: [{ part: 1, chapter: 1, why: '讲怎么分场' }, { part: 3, chapter: 1 }] }, plans).drop, [{ part: 0, chapter: 0, points: [], why: '讲怎么分场' }]);
  const two: PiecePlan[] = [{ ...plans[0], chapters: [chapter('甲', ['核心结论', '第三场改名'])] }];
  const audit = (points: unknown[], why = '改名', heading = '甲') => parseAudit({ drop: [{ part: 1, chapter: 1, heading, points, why }] }, two);
  const [one, both] = [{ id: '1.1.2', text: '第三场改名' }, { id: '1.1.1', text: '核心结论' }];
  assert.deepEqual(audit([one, { id: '1.1.9', text: '没有' }]).drop[0].points, [1], '只去掉点名的要点');
  assert.match(audit([one, { id: '1.1.9', text: '没有' }]).wrong[0], /有 1 条要点/);
  assert.deepEqual(audit([one, both]).drop[0].points, [], '全部点名等于去掉整章');
  // 编号、文字、理由说的不是同一条时，一条也不去掉
  for (const [got, reason] of [[audit([{ id: '1.1.1', text: '第三场改名' }]), /文字对不上/], [audit([9]), /文字对不上/], [audit([one], '1.1.1 与别处重复'), /理由说的不是/], [audit([], '改名', '乙章'), /章名与编号/]] as const) {
    assert.deepEqual(got.drop, []);
    assert.match(got.wrong[0], reason);
  }
  assert.equal(audit([one], '1.1.2 与 3.1.1 重复').drop.length, 1);
  assert.doesNotMatch(auditRequest(two, pieces, false), /甲怎么看/, '不给审核看大纲自拟的问题');
});

it('整篇稿子按章名切开，多写的总标题和代码块里的井号不算章', () => {
  const chapters = [chapter('起点'), chapter('转折')];
  assert.deepEqual(splitPiece('## 讲座一\n\n## 起点\n甲。\n### 小节\n```\n## 注释\n```\n## 转折\n乙。', chapters), ['甲。\n### 小节\n```\n## 注释\n```', '乙。']);
  assert.throws(() => splitPiece('## 起点\n甲。', chapters), /大纲有 2 章/);
});

it('两稿取较好的：合格就换，没变长或丢了必讲项就留原稿', () => {
  const old = [section('甲方案先听完再回答。')];
  assert.deepEqual(pieceLacks(old, 0, ['甲方案', '丙方案']), { words: 0, missing: ['丙方案'] });
  assert.equal(pieceLacks(old, 0, ['甲方案']), undefined);
  assert.equal(betterDraft(old, [section('甲方案、丙方案。')], 0, ['甲方案', '丙方案']), true, '补上了漏项，短一点也合格');
  assert.equal(betterDraft(old, [section('甲方案先听完再回答，所以延迟较高。')], 5000, ['甲方案']), true, '仍不够但更长');
  assert.equal(betterDraft(old, [section('甲方案。')], 5000, ['甲方案']), false, '更短');
  assert.equal(betterDraft(old, [section('另一种办法先听完再回答，所以延迟较高。')], 5000, ['甲方案']), false, '丢了必讲项');
});

it('篇幅按要点分到各章，总数比下限多要六成', () => {
  assert.equal(askedWords(5000, 5000), 8000);
  // 已过下限的不重写；不够的按多 6% 补
  const s = section(filler('甲', 60));
  const have = wordsIn([s]);
  assert.equal(pieceLacks([s], have, []), undefined);
  assert.equal(pieceLacks([s], have + 1, [])!.words, Math.ceil((have + 1) * 1.06) - have);
  const each = shareWords([chapter('甲', ['1', '2', '3', '4', '5', '6', '7']), chapter('乙', ['1', '2', '3'])], 6400);
  assert.deepEqual(each, [4000, 2400]);
});

const source = getDocumentContexts([createManualDocumentContext('论文讨论', '甲方案先听完再回答，延迟较高。\n乙方案边听边想，把思考藏在后台进行。\n两种方案都要用独立数据来检验效果。').docId])[0];
const prompt = '根据附件整理2个讲座，每个讲座不少于2000字，html格式';
/** 够长又互不重复的正文，避免被去重；句子中间夹着 tag 和编号字，任何两句之间都没有连续 12 字相同；不带数字，资料里没有的数字会被删 */
const mark = (i: number) => String.fromCharCode(0x4e00 + i * 7) + String.fromCharCode(0x5200 + i * 11);
const filler = (tag: string, n: number) => Array.from({ length: n }, (_, i) => tag + mark(i) + '说明：甲方案先听，' + mark(i + 400) + tag + '再回答，' + mark(i + 600) + '较慢，叫作' + mark(i + 200) + '。').join('');

/** 假服务报的用量，测预算时改 */
let usageOf: (text: string) => number = () => 20;
async function run(t: { after: (fn: () => void) => void }, own: (text: string) => string | undefined, draft?: string, ask = prompt, byModel: (model: string, text: string) => string | undefined = () => undefined, material = source) {
  const calls: { model: string; text: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const { model, messages } = JSON.parse(raw);
    const text = messages.at(-1).content as string;
    calls.push({ model, text });
    const names = [['方案', '延迟'], ['检验', '数据']];
    const replyTo = (text: string): string => byModel(model, text) ?? own(text) ?? groundingReply(text) ?? (text.includes('检查资料本身') ? '{"doubts":[]}'
      : text.includes('确定分工：') ? JSON.stringify({ title: '两讲', parts: [{ title: '选方案', question: '怎么选', covers: ['两种方案'], leaves: '检验' }, { title: '做检验', question: '怎么验', covers: ['独立数据'], leaves: '' }] })
      : text.includes('列出要点：') ? pointsText(...names.map((x, i): [number, ReturnType<typeof chapter>[]] => [i + 1, x.map((h) => chapter(h))]))
      : text.includes('审核下面的大纲') ? '{"drop":[]}'
      : text.includes('定稿核对') || text.includes('按意见返修') ? fixesText([])
      : text.includes('现在一次写完') ? names[Number(/现在一次写完整个讲座(\d)/.exec(text)![1]) - 1].map((h) => '## ' + h + '\n' + filler(h, 60) + '\n\n> 结论：' + h + '很重要。').join('\n\n')
      : '{}');
    const reply = readingReply(text, replyTo) ?? replyTo(text);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: reply.endsWith('（截断）') ? 'length' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: usageOf(text) } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' });
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt: ask, docs: [material], tables: 0 })!;
  const events: StreamEvent[] = [];
  const saves: string[] = [];
  let error: unknown;
  await writeChapters({
    plan: match.plan, prompt: ask, docs: [material], settings, stages: stagesFromDag(match.dag, settings, endpoint('light')), draft,
    context: '', emit: (e) => events.push(e), save: (s) => saves.push(s), record: () => {}, remaining: () => 1_000_000,
  }).catch((e) => { error = e; });
  const file = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []))[0];
  return {
    calls, saves, error, html: file && getStoredArtifact(file.artifactId)!.buffer.toString('utf8'),
    text: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), saved: saves.length ? JSON.parse(saves.at(-1)!.slice('chapters-v1\n'.length)) : undefined,
  };
}
const count = (calls: { text: string }[], part: string) => calls.filter((c) => c.text.includes(part)).length;

it('强模型看着全文一篇写一次，不走分章、逐句核对和反复改写；后一篇看得到前一篇', async (t) => {
  const { calls, html, text, error } = await run(t, () => undefined);
  assert.equal(error, undefined);
  const writes = calls.filter((c) => c.text.includes('现在一次写完'));
  assert.equal(writes.length, 2);
  assert.ok(writes.every((c) => c.model === 'strong' && c.text.includes('乙方案边听边想')));
  assert.match(writes[1].text, /前面已经写好的内容[^]*方案一刀说明/);
  for (const old of ['通读下面这一段原文', '只写第', '交付前验收：', '读者验收：', '逐句核对下面稿件', '现在重写整个', '返回单个 JSON 对象 {"edits"', '检查剩下的正文有没有断开']) assert.equal(count(calls, old), 0, old);
  assert.equal(count(calls, '定稿核对'), 2, '每篇对照全文核对一次');
  assert.match(html, /讲座一：方案[^]*讲座二：数据/);
  assert.doesNotMatch(text, /未达标/);
});

it('字数或必讲项不够就整篇重写一次，后一篇看到重写稿；重写稿不行就留原稿，标成未达标', async (t) => {
  const own = (redo: string) => (x: string) =>
    x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"方案","items":["甲方案","乙方案"]}]}'
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n甲方案先听完再回答。\n\n> 结论：要选。\n\n## 延迟\n甲方案延迟较高。\n\n> 结论：要等。'
    : x.includes('现在重写整个讲座1') ? redo : undefined;
  const good = await run(t, own('## 方案\n乙方案边听边想。' + filler('重写', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'));
  assert.equal(good.error, undefined);
  assert.equal(count(good.calls, '现在重写整个'), 1, '只重写不合格的那一篇，只重写一次');
  const asked = good.calls.findIndex((c) => c.text.includes('现在重写整个讲座1'));
  assert.equal(good.calls[asked].model, 'strong');
  assert.match(good.calls[asked].text, /原稿，不合格[^]*甲方案延迟较高[^]*还差约 \d+ 字；没有讲到乙方案[^]*（原稿 \d+ 字，偏短）/);
  assert.match(good.calls[asked].text, /以下是资料全文[^]*乙方案边听边想/, '重写时看得到资料全文');
  const second = good.calls.findIndex((c) => c.text.includes('现在一次写完整个讲座2'));
  const check = good.calls.findIndex((c) => c.text.includes('定稿核对'));
  assert.ok(asked < second && second < check, '先定下两篇，再核对');
  assert.match(good.calls[second].text, /重写一刀说明/, '后一篇看到的是重写稿');
  assert.match(good.calls[check].text, /重写一刀说明/, '核对的是重写稿');
  assert.match(good.calls[check].text, /错别字、多字漏字、同一样东西前后叫法不一/, '没有单独的校对，错字在这里查');
  assert.ok(good.saved.reviewed.some((x: string) => /讲座1 整篇重写（原稿字数不够，原稿没讲到乙方案）：原稿 \d+ 字，重写稿 \d+ 字.*采用重写稿/.test(x)));
  assert.doesNotMatch(good.text, /未达标/);
  // 章数不对、比原稿短：都不再请求第二遍，保留原稿
  for (const [redo, note] of [['## 方案\n只有一章。', '重写稿不可用（章节数量不对：大纲有 2 章，稿件里以“## ”开头的有 1 个），保留原稿'], ['## 方案\n甲方案。\n\n## 延迟\n较高。', '更短或丢了必讲内容，保留原稿']]) {
    const bad = await run(t, own(redo));
    assert.equal(bad.error, undefined);
    assert.equal(count(bad.calls, '现在重写整个'), 1, note);
    assert.ok(bad.saved.reviewed.some((x: string) => x.includes(note)), note);
    assert.match(bad.html!, /甲方案先听完再回答/);
    assert.match(bad.text, /^\*\*未达标\*\*[^]*没有讲到：乙方案[^]*讲座1约 \d+ 字，要求不少于 2000 字/);
    assert.equal(count(bad.calls, '交付前验收：'), 0, '不会走分章流程的补写');
  }
});

it('大纲格式不对只重列那一篇；审核出的跑题章去掉后重列', async (t) => {
  let lists = 0;
  const { calls, saved, error } = await run(t, (x) => {
    if (x.includes('审核下面的大纲')) return '{"drop":[{"part":2,"chapter":2,"why":"介绍怎么分场"}]}';
    if (!x.includes('列出要点：')) return;
    lists++;
    if (lists === 1) return pointsText([1, [chapter('方案'), chapter('延迟')]], [2, [chapter('检验')]]);
    return pointsText([2, [chapter('检验'), chapter(lists === 2 ? '分场' : '数据')]]);
  });
  assert.equal(error, undefined);
  const asks = calls.filter((c) => c.text.includes('列出要点：')).map((c) => c.text);
  assert.equal(asks.length, 3);
  assert.match(asks[1], /为讲座2各列[^]*讲座2要 2 到 3 章，实际 1 章/);
  assert.match(asks[2], /不要再列这些章：「分场」（介绍怎么分场）/);
  assert.deepEqual(saved.outline.map((c: { heading: string }) => c.heading), ['讲座一：方案', '讲座一：延迟', '讲座二：检验', '讲座二：数据']);
});

it('要点一直列不全就停；重试时只列剩下的那篇，分工、存疑检查和清单都不重做', async (t) => {
  const half = pointsText([1, [chapter('方案'), chapter('延迟')]]);
  const first = await run(t, (x) => (x.includes('列出要点：') ? half : undefined));
  assert.match(String(first.error), /第 2 篇的要点连续三次不可用/);
  const asks = first.calls.filter((c) => c.text.includes('列出要点：')).map((c) => c.text);
  assert.equal(asks.length, 3);
  assert.ok(asks.slice(1).every((x) => x.includes('为讲座2各列') && x.includes('讲座1：方案（要点）')), '收下的不再重列');
  assert.ok(first.saved.reviewed.some((x: string) => /要点第 1 次不合格：缺少讲座2（结构：# ## - ## -）/.test(x)));
  const again = await run(t, () => undefined, first.saves.at(-1));
  assert.equal(again.error, undefined);
  for (const done of ['确定分工：', '检查资料本身', '必讲清单：从头到尾找出']) assert.equal(count(again.calls, done), 0, done);
  assert.equal(count(again.calls, '列出要点：'), 1);
  assert.match(again.calls.find((c) => c.text.includes('列出要点：'))!.text, /为讲座2各列/);
});

it('正文已核对过的断点，清空核对记录后只重做核对，不重写', async (t) => {
  const first = await run(t, () => undefined);
  const again = await run(t, () => undefined, 'chapters-v1\n' + JSON.stringify({ ...first.saved, checked: [] }));
  assert.equal(again.error, undefined);
  assert.equal(count(again.calls, '现在一次写完'), 0);
  assert.equal(count(again.calls, '以下是待核对的成稿'), 2);
});

it('输出被截断时收下前面完整的篇，最后一篇不当成写完', async (t) => {
  let lists = 0;
  const { calls, error } = await run(t, (x) => (x.includes('列出要点：') && ++lists === 1 ? pointsText([1, [chapter('方案'), chapter('延迟')]], [2, [chapter('检验'), chapter('数据')]]) + '（截断）' : undefined));
  assert.equal(error, undefined);
  const asks = calls.filter((c) => c.text.includes('列出要点：')).map((c) => c.text);
  assert.equal(asks.length, 2);
  assert.match(asks[1], /为讲座2各列/);
});

it('分工连续三次不合格就停，不凭空往下写', async (t) => {
  const { calls, error } = await run(t, (x) => (x.includes('确定分工：') ? '{"title":"两讲","parts":[]}' : undefined));
  assert.match(String(error), /确定各篇分工连续三次不可用/);
  assert.equal(count(calls, '确定分工：'), 3);
  assert.equal(count(calls, '现在一次写完'), 0);
});

it('中断后接着写：已写完的篇和大纲不重做', async (t) => {
  const first = await run(t, (x) => { if (x.includes('现在一次写完整个讲座2')) return '没有章名的稿子'; });
  assert.ok(first.error);
  const again = await run(t, () => undefined, first.saves.at(-1));
  assert.equal(again.error, undefined);
  assert.equal(count(again.calls, '确定分工：'), 0);
  assert.equal(count(again.calls, '现在一次写完'), 1);
  assert.match(again.calls.find((c) => c.text.includes('现在一次写完'))!.text, /2\.1 检验（检验怎么看）：要点/, '续写时要点还在');
});

const compare = (title: string) => JSON.stringify({ figures: [{ after: 1, diagram: { type: 'compare', title, columns: ['甲方案', '说明'], rows: [{ title: '方式', cells: ['先听', '再回答'] }, { title: '延迟', cells: ['较慢', '叫作'] }] } }] });

it('整篇写作请强模型画图，不用轻量模型；格式不合的由核对的模型给出改好的图，不重画', async (t) => {
  const { calls, saved, error, text } = await run(t, (x) => (x.includes('配图，只返回') ? '不是 JSON' : undefined), undefined, prompt + '，要有svg配图', (model, x) =>
    x.includes('配图，只返回') && model === 'strong' ? (/为讲座2配图/.test(x) ? '{"figures":[{"after":1,"diagram":{"type":"没有这种","title":"甲"}}]}' : compare('两种方案'))
    : isFigureCheck(x) ? figureReply(x, (raw) => (raw.type === 'compare' ? undefined : { verdict: 'fixed', problems: [{ text: '图型不对' }], diagram: JSON.parse(compare('两种方案')).figures[0].diagram })) : undefined);
  assert.equal(error, undefined);
  assert.deepEqual(saved.sections.map((s: { figures: unknown[] }) => s.figures.length), [1, 0, 1, 0], '每讲挑一处，不要求章章有图');
  const asked = calls.filter((c) => c.text.includes('配图，只返回'));
  assert.deepEqual(asked.map((c) => [c.model, /为讲座(\d)配图/.exec(c.text)![1]].join('')), ['strong1', 'strong2']);
  assert.ok(asked.every((c) => !c.text.includes('用户要求每章配图') && c.text.includes('不要为了凑数画第二张')));
  assert.match(calls.filter((c) => isFigureCheck(c.text))[1].text, /代码查到：/);
  assert.match(saved.reviewed.join('\n'), /讲座2第 1 张图：[^\n]*核对指出：图型不对/);
  assert.doesNotMatch(text, /简单步骤图/);
});

it('定稿只核对一轮：整段换掉；不能用的带原因重写一次，仍不行列为未达标，不删句子', async (t) => {
  const opening = '这场讲座的讲者说甲方案先听完再回答，延迟共分两类。';
  const other = '第二段说明甲方案的延迟为什么会比较高，读者需要先看清楚这一点。';
  const own = (retry: string) => (x: string) =>
    x.includes('现在一次写完整个讲座1') ? '## 方案\n' + opening + '\n\n' + other + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('上次的改写稿不能用') ? '【第 1 处】\n' + retry + '\n【完】'
    : x.includes('定稿核对') && x.includes('待核对的成稿') && x.slice(x.indexOf('待核对的成稿')).includes(other) ? fixesText([1, 2].flatMap((n) => {
      const at = Number(new RegExp('\\[(\\d+)\\] ' + (n === 1 ? opening : other)).exec(x)![1]);
      return [{ chapter: 1, from: at, to: at, type: n === 1 ? 'voice' : 'fact', why: n === 1 ? '提到讲座' : '说得不准', evidence: '', text: n === 1 ? '甲方案先听完再回答，因此开口之前总要多等一会儿。' : '第二段说明甲方案的延迟高出 85%，读者需要先看清楚这一点。' }];
    })) : undefined;
  const good = '甲方案要等整句话听完才开始组织回答，所以延迟较高，读者先看清这一点。';
  const { calls, saved, error, text } = await run(t, own(good));
  assert.equal(error, undefined);
  const body = saved.sections[0].paragraphs.join('\n');
  assert.ok(body.includes('甲方案先听完再回答，因此开口之前') && body.includes(good) && !body.includes('讲者'));
  assert.match(calls.find((c) => c.text.includes('待核对的成稿'))!.text, /像在谈稿子、讲座或资料本身/);
  assert.match(calls.find((c) => c.text.includes('上次的改写稿不能用'))!.text, /带进了资料里没有的数字/);
  assert.equal(count(calls, '以下是待核对的成稿'), 2, '每篇一次');
  assert.doesNotMatch(text, /未达标/);
  const bad = await run(t, own('仍然高出 85%，读者需要先看清楚这一点，不然后面会读不懂。'));
  assert.ok(bad.saved.sections[0].paragraphs.join('\n').includes(other), '改不好也不删');
  assert.match(bad.text, /^\*\*未达标\*\*[^]*「第二段说明甲方案的延迟[^]*说得不准（没能改好）/);
  // 用户要的就是策划方案时，不查这一类
  const plan = await run(t, () => undefined, undefined, '根据附件整理2个讲座的策划方案，每个讲座不少于2000字，html格式');
  const checks = plan.calls.filter((c) => c.text.includes('以下是待核对的成稿'));
  assert.ok(checks.length && checks.every((c) => !c.text.includes('- voice')));
});

it('改写稿由代码把关：数字、依据、长度、照抄、重叠；一章几处从后往前换，编号不错位', () => {
  const make = () => [section('### 起点\n第一段讲甲方案先听完再回答，所以要等。', '第二段讲乙方案边听边想，不必等。', '第三段讲两种方案都要检验效果。'), section('别的章里写过的一句完整的话在这里。')];
  const fix = (x: object) => ({ chapter: 1, from: 2, to: 2, type: 'language', why: '', evidence: '', text: '第二段改成乙方案一边听一边想，不用等。', ...x });
  const go = (list: FixText[], allowed = () => '') => { const s = make(); return { s, ...applyFinalCheck(parseFinalCheck(fixesText(list), s, [0]).fixes, s, [source], prompt, allowed) }; };
  const both = go([fix({ from: 1, to: 1, text: '第一段改成甲方案要先听完，所以得等。\n\n再补一小段说明。' }), fix({})]);
  assert.deepEqual(both.s[0].paragraphs, ['### 起点\n第一段改成甲方案要先听完，所以得等。', '再补一小段说明。', '第二段改成乙方案一边听一边想，不用等。', '第三段讲两种方案都要检验效果。']);
  const why = (x: object, allowed?: () => string) => go([fix(x)], allowed).rejected[0]?.reason ?? '';
  assert.match(why({ text: '第二段改成乙方案快 85%，不用等。' }), /没有的数字/);
  assert.match(why({ type: 'fact', evidence: '资料里根本没有写过这样一句话' }), /找不到/);
  assert.equal(why({ type: 'fact', evidence: '乙方案边听边想，把思考藏在后台进行' }), '');
  assert.match(why({ text: '太短。' }), /长度/);
  assert.equal(why({ type: 'repeat', text: '见前文。' }), '', '去重时可以只留一句');
  assert.equal(why({ type: 'repeat', text: '见前文。' }, () => '字数不足'), '字数不足', '全篇字数仍要守住');
  assert.match(why({ text: '别的章里写过的一句完整的话在这里。' }), /已经写过/);
  // 口吻：新带进来的不收，原稿就有的不拦别的改动；病句不收
  const talk = (text: string, x: object = {}, old = '第二段讲乙方案边听边想，不必等。') => { const s = make(); s[0].paragraphs[1] = old; return applyFinalCheck(parseFinalCheck(fixesText([fix({ text, ...x })]), s, [0]).fixes, s, [source], prompt, () => '', '讲座').rejected[0]?.reason ?? ''; };
  assert.match(talk('资料里有一处提到，乙方案一边听一边想。'), /又谈到了/);
  assert.match(talk('这个框架为讲座提出，乙方案边听边想。'), /又谈到了/);
  assert.equal(talk('本章要讲乙方案，它一边听一边想，不用等。', {}, '本章要讲乙方案，它边听边想边想，不必等。'), '');
  assert.match(talk('本章要讲乙方案，它一边听一边想，不用等。', { type: 'voice' }, '本章要讲乙方案，它边听边想，不必等。'), /还在谈/);
  assert.match(talk('第二段确实是乙方案确实快，不用等。'), /说了两遍/);
  const kept = make();
  kept[0].paragraphs[1] = '别的章里写过的一句完整的话在这里。第二段有错别子。';
  assert.equal(applyFinalCheck(parseFinalCheck(fixesText([fix({ text: '别的章里写过的一句完整的话在这里。第二段有错别字。' })]), kept, [0]).fixes, kept, [source], prompt, () => '').done.length, 1, '原稿里就有的句子不拦');
  // 小标题单独成段时，新稿自带的同一个小标题要去掉
  const titled = [section('### 起点', '第一段讲甲方案先听完再回答，所以要等。', '### 转折', '第二段讲乙方案。')];
  applyFinalCheck(parseFinalCheck(fixesText([fix({ text: '### 起点\n第一段改成甲方案要先听完，所以得等。' })]), titled, [0]).fixes, titled, [source], prompt, () => '');
  assert.deepEqual(titled[0].paragraphs, ['### 起点', '第一段改成甲方案要先听完，所以得等。', '### 转折', '第二段讲乙方案。']);
  assert.match(why({ text: '' }), /没有给出/);
  assert.equal(why({}, () => '字数不足'), '字数不足');
  assert.equal(go([fix({}), fix({ from: 2, to: 3 })]).rejected[0].reason, '与另一处改写重叠');
  assert.deepEqual(parseFinalCheck(fixesText([fix({}), fix({ from: 9, to: 9, why: '越界' }), fix({ chapter: 2, why: '别的篇' })]), make(), [0]).lost, ['越界', '别的篇'], '越界和别篇的不收，但说明是什么问题');
  assert.throws(() => parseFinalCheck(fixesText([fix({ from: 9, to: 9 })]), make(), [0]), /没有写对/);
  assert.throws(() => parseFinalCheck('没有问题。', make(), [0]), /没有“【核对】”/);
  assert.deepEqual(parseFinalCheck(fixesText([]), make(), [0]), { fixes: [], lost: [], titles: [] });
  // 位置没写或写错时，用抄下的原文找；编号和原文都对不上任何一段的才算没说清
  const at = (head: string, quote: string) => { const [x] = parseFinalCheck('【改写】' + head + '\n原文：' + quote + '\n问题：错\n新稿：\n新的', make(), [0]).fixes; return [x.chapter, x.from, x.to]; };
  assert.deepEqual(at('repeat', '第二段讲乙方案边听边想'), [0, 2, 2]);
  assert.deepEqual(at('第 1 章｜第 3 段｜repeat', '第二段讲乙方案边听边想'), [0, 2, 2], '数错了段，以原文为准');
  assert.deepEqual(at('第 1 章｜第 2 段｜repeat', '记错了的一句原文内容'), [0, 2, 2], '原文抄错但编号有效，按编号');
  const [quoted] = parseFinalCheck(fixesText([fix({ from: 1, to: 2, text: '### 起点\n他说"先听"，见 {图}。\n\n第二段。' }), fix({ from: 0, to: 0 })]), make(), [0]).fixes;
  assert.deepEqual([quoted.from, quoted.to, quoted.text], [1, 2, '### 起点\n他说"先听"，见 {图}。\n\n第二段。'], '正文里的英文引号和括号不影响解析');
  const moved = both.s[0];
  assert.deepEqual([relocate(parseFinalCheck(fixesText([fix({ from: 3, to: 3 })]), make(), [0]).fixes[0], '第三段讲两种方案都要检验效果。', moved)?.from], [4]);
  assert.match(checkHints([section('同一段完整的话在两章里都出现过，先讲为什么会慢下来，再讲怎样才能变快一些。'), section('同一段完整的话在两章里都出现过，先讲为什么会慢下来，再讲怎样才能变快一些。')], [1], '讲座', [], false, [own('甲'), own('乙')])[0], /第 2 章第 1 段有 \d+ 字与第 1 章「甲」第 1 段相同/);
  assert.match(checkHints([section('### 五项研究\n其中有五项值得说明。')], [0], '讲座', [], false, [own('甲')])[0], /小标题后开头就说「其中/);
});

it('改过的句子：只动它前后一段；与它重复的句子可以删；核对用语不写进正文', () => {
  const make = () => [{ paragraphs: ['开头一段说的是背景。', '模型先听完整句话，再开始组织回答内容。', '模型先听完整句话，然后组织回答的内容。', '中间隔开的一段。', '共有两种常见做法。'], takeaway: '' }];
  const revised = [{ chapter: 0, text: '模型先听完整句话，再开始组织回答内容。' }];
  const mend = (old: string, next: string) => { const s = make(); return [applyMends({ edits: [{ n: 1, old, new: next }] }, s, [], revised), s[0].paragraphs]; };
  assert.equal(mend('模型先听完整句话，然后组织回答的内容。', '')[0], 1);
  assert.equal(mend('开头一段说的是背景。', '')[0], 0, '不重复的不删');
  assert.equal(mend('共有两种常见做法。', '常见做法有好几种。')[0], 0, '离得远的不改');
  assert.ok(reviewTalk({ text: '甲对应乙。', next: '甲对应乙，原文未逐项对应。' }));
  assert.ok(!reviewTalk({ text: '翻译要忠于原文。', next: '翻译应当忠于原文。' }), '原句里就有的不算');
});

it('配图的 JSON 只漏括号时补上，不改文字；截断的、停在引号里的不补', () => {
  const full = '{"figures":[{"after":1,"diagram":{"type":"cycle","steps":[{"title":"甲"},{"title":"乙"}]}}]}';
  const want = JSON.parse(full);
  assert.deepEqual(figureObject(full.slice(0, -2), 'stop'), want, '漏了收尾');
  assert.deepEqual(figureObject(full.replace('"乙"}]}}]}', '"乙"}}}]}'), 'stop'), want, '漏了中间的方括号');
  assert.throws(() => figureObject(full.slice(0, -2), 'length'));
  assert.throws(() => figureObject('{"figures":[{"after":1,"diagram":{"title":"半句', 'stop'));
  assert.throws(() => figureObject('没有图', 'stop'));
});

it('大纲里讲同一内容的要点只留一处展开，别处改成一句带过；每章至少留两条', () => {
  const plans: PiecePlan[] = [
    { title: '一', question: '', covers: [], leaves: '', chapters: [chapter('写板书', ['写字慢下来', '五种原因', '边写边想'])] },
    { title: '二', question: '', covers: [], leaves: '', chapters: [chapter('少写板书', ['五个理由', '拍照代替', '成本低', '写字能放慢']), chapter('短章', ['五条缘由', '其他'])] },
  ];
  assert.match(auditRequest(plans, pieces, false), /\[2\.1\.4\] 写字能放慢/);
  const got = mergeSame({ same: [{ keep: '1.1.2', repeat: ['[2.1.1]', '2.2.1', '9.9.9'], what: '原因' }, { keep: '1.1.1', repeat: ['2.1.4'], what: '放慢' }] }, plans);
  assert.deepEqual(got.plans[1].chapters[0], { ...plans[1].chapters[0], points: ['拍照代替', '成本低'], brief: ['原因', '放慢'] });
  assert.deepEqual(got.plans[1].chapters[1], plans[1].chapters[1], '只剩一条的章不动');
  assert.deepEqual(got.plans[0], plans[0]);
  assert.equal(got.merged.length, 2);
  assert.deepEqual(mergeSame({}, plans).merged, [], '模型没给时不改');
  // 该去掉的那条所在的章只剩两条：改去另一处；两边都少时写明没归并，不悄悄放过
  const swap = mergeSame({ same: [{ keep: '1.1.2', repeat: ['2.2.1'], what: '原因' }] }, plans);
  assert.deepEqual([swap.plans[0].chapters[0].points, swap.plans[1].chapters[1].points, swap.kept], [['写字慢下来', '边写边想'], ['五条缘由', '其他'], []]);
  const thin: PiecePlan[] = plans.map((x) => ({ ...x, chapters: [chapter(x.title, ['甲事', '乙事'])] }));
  assert.match(mergeSame({ same: [{ keep: '1.1.1', repeat: ['2.1.1'] }] }, thin).kept[0], /两章要点都太少/);
});

it('跨章重复由代码找：改不归它的那一章，哪怕它先写；清单重列、相近要点也找得出', () => {
  const same = '写作可以摆脱实时限制，所以口头一般的人书面完全可能很强，这两种能力要分开来看';
  const sections = [section('开头。', '先说结论：' + same + '。', '复述练的是抓重点，限时陈述练的是组织速度，追问练的是临场反应。'), section('训练分几步。', same + '，这一点常被忽略。', '复述每天做一遍，限时陈述隔天做一次，追问放在周末找人配合来做。')];
  const owned = [own('为什么说得慢', ['口头表达的实时限制']), own('怎么训练', ['写作摆脱实时限制，口头一般的人书面可以很强'], ['复述', '限时陈述', '追问'])];
  const [hit, ...more] = copiedPassages(sections, owned);
  assert.deepEqual([hit.chapter, hit.paragraph, hit.owner, hit.at, more.length], [0, 2, 1, 2, 0], '内容归第 2 章，改第 1 章');
  assert.equal(copiedPassages(sections, [own('甲'), own('乙')])[0].chapter, 1, '大纲看不出归谁时留先出现的');
  assert.deepEqual(copiedPassages([section('见《一篇名字特别特别长的论文标题》。'), section('读《一篇名字特别特别长的论文标题》。')], [own('甲'), own('乙')]), [], '同引一篇论文不算');
  assert.deepEqual(relisted(sections, owned), [{ chapter: 0, owner: 1, items: ['复述', '限时陈述', '追问'], paragraphs: [3] }]);
  assert.deepEqual(similarPoints([{ id: '1.3.1', chapter: 'a', text: '区分受缺陷启发和因自身缺陷而研究' }, { id: '2.3.2', chapter: 'b', text: '受缺陷启发与因自身缺陷而研究不是一回事' }, { id: '2.3.3', chapter: 'b', text: '睡眠对记忆巩固的作用' }]), ['[1.3.1] 与 [2.3.2]']);
});

it('成组内容写法不同也能互比；一句话呼应、术语和论文名放过', () => {
  const none = [own('甲'), own('乙')];
  const names = ['复述', '限时陈述', '追问练习', '写后再说'];
  const sentence = section('可以练' + names.join('、') + '，每天一次。');
  const table = section('| 训练 | 做法 |\n|---|---|\n' + names.map((x) => '| ' + x + ' | 说明 |').join('\n'));
  const listed = section(...names.map((x) => '- **' + x + '**：说明。'));
  // 只用顿号点一遍名称是一句话带过，不算
  for (const x of [table, listed]) assert.deepEqual(relisted([sentence, x], none), []);
  for (const [a, b] of [[table, listed]]) assert.deepEqual(relisted([a, b], none).map((x) => [x.chapter, x.owner, x.items.length]), [[1, 0, 4]]);
  assert.deepEqual(relisted([section('复述能帮人抓住重点；限时陈述提升的是组织速度；追问练习练的是临场反应。'), table], [own('复述、限时陈述、追问练习'), own('乙', ['复述、限时陈述、追问练习、写后再说'])]).map((x) => x.chapter), [], '名称就是本章主题');
  assert.equal(relisted([listed, table], [own('甲'), own('怎么练', ['复述、限时陈述、追问练习、写后再说各怎么练'])])[0].chapter, 0, '归大纲写明的那一章');
  // 用分号隔开的分句、散在一段里的说明，也要认得出
  const clauses = section('先说背景。', '复述能帮人抓住重点；限时陈述提升的是组织速度；追问练习练的是临场反应；写后再说减少停顿。');
  const byTable = [own('甲'), own('怎么练', ['复述、限时陈述、追问练习、写后再说各怎么练'])];
  assert.deepEqual(relisted([clauses, table], byTable), [{ chapter: 0, owner: 1, items: names, paragraphs: [2] }]);
  assert.deepEqual(relisted([clauses, listed], byTable).map((x) => [x.chapter, x.paragraphs]), [[0, [2]]]);
  assert.deepEqual(relisted([section('可以先练复述训练。', '也有人用限时陈述。', '还有一种是追问练习，以后再讲。'), table], none), [], '分散在几段里各提一次，不算又列一遍');
  assert.deepEqual(relisted([section('先看原因，再看做法，最后看例子。'), section('- 原因：甲', '- 做法：乙', '- 例子：丙')], none), [], '通用名称');
  assert.deepEqual(relisted([sentence, section('前面说过复述和追问练习，这里不再展开。')], none), []);
  assert.deepEqual(relisted([sentence, section('可以准备纸笔、录音、计时器、复述，提前放好。')], none), [], '只有一项相同');
  const phrase = '里最值得注意的是最后一行';
  const long = '真正重复的内容会连着写一大段，讲同一个研究、同一个例子，也得出同一个结论来';
  assert.deepEqual(copiedPassages([section('表' + phrase + '甲。', long), section(long + '。', '图' + phrase + '乙。')], none).map((x) => x.paragraph), [1], '真重复旁边的通用句式不报');
  assert.deepEqual(checkHints([section('演讲时听众会走神，讲者要放慢。')], [0], '讲座', [], false, none), [], '单说听众不算谈讲座本身');
  assert.equal(checkHints([section('这场讲座的听众会走神。')], [0], '讲座', [], false, none).length, 1);
  const echo = '说得慢不等于想得慢，这一点要分清楚';
  assert.deepEqual(copiedPassages([section('先讲原因。' + echo + '。'), section(echo + '。再讲做法。')], none), [], '一句话的呼应');
  assert.deepEqual(copiedPassages([section('它用 retrieval augmented generation with long context 实现。'), section('另一种 retrieval augmented generation with long context 更快。')], none), [], '术语');
});

it('改写不许把邻段的话写进来；同一章前后段重复也查得出', () => {
  const make = () => [section('第一段讲背景，说明问题从哪里来。', '第二段讲原因，但是没说清楚是谁。', '这种感觉其实是一种新的学习方式，值得认真对待。后面再讲做法。', '第四段讲做法，分成几步来练习。')];
  const go = (text: string) => { const s = make(); const r = applyFinalCheck([{ chapter: 0, from: 2, to: 2, type: 'unclear', why: '', evidence: '', text }], s, [source], prompt, () => ''); return [r.rejected[0]?.reason ?? '', s[0].paragraphs[1]]; };
  assert.match(go('第二段讲原因，说清楚了是写作者。这种感觉其实也是一种新的学习方式，值得认真地对待。')[0], /前后段已经说过/);
  assert.equal(go('第二段讲原因，这里说清楚了是写作者本人。')[0], '');
  assert.equal(saidAgain('第一段讲背景，说明问题从哪里来。', ['第一段讲背景，说明问题从哪里来。'], '第一段讲背景，说明问题从哪里来。'), undefined, '原稿里就有的不算');
  // 小标题、表格、列表和旁边的解说用词相近是正常写法
  const intro = '下面比较甲方案和乙方案的延迟高低';
  for (const x of ['### ' + intro, '| ' + intro + ' | 说明 |', '- ' + intro]) assert.equal(saidAgain(intro + '。', [x]), undefined);
  assert.ok(saidAgain(intro + '。', [intro + '，先看表格。']));
  // 去跨章重复时，原稿里本来就与邻段相近的句子不拦；专门去同章重复的要拦
  const echo = (inside?: true) => { const s = [section('甲方案要先听完整句话才开始回答。', '所以甲方案要先听完整句话才能开始回答。这里还有一句多余的重复内容要去掉。')]; return applyFinalCheck([{ chapter: 0, from: 2, to: 2, type: 'repeat', why: '', evidence: '', text: '所以甲方案要先听完整句话才能开始回答。', ...(inside ? { inside } : {}) }], s, [source], prompt, () => '').done.length; };
  assert.deepEqual([echo(), echo(true)], [1, 0]);
  const twice = '企业需要保留原始记录，才能随时回去对照当时的判断';
  assert.deepEqual(repeatedInside([section(twice + '。', '中间。', '所以说，' + twice + '。'), section('| ' + twice + ' |', twice)]).map((x) => [x.chapter, x.paragraph, x.owner, x.at]), [[0, 3, 0, 1]], '表格里的不算');
  assert.match(checkHints([section(twice + '。', twice + '。')], [0], '讲座', [], false, [own('甲')])[0], /与本章第 1 段相同/);
});

it('中文里夹的英文普通词查得出；术语、论文名、代码和资料里的用法放过', () => {
  assert.deepEqual(foreignWords('这是 underlying 的原因，也有多种profile。', []), ['underlying', 'profile']);
  assert.deepEqual(foreignWords('用 token 计费，见 Think Aloud 和《a study of mind》，变量 `count` 与 retrieval augmented generation（简称 rag）。', []), []);
  assert.deepEqual(foreignWords('这是 scaffold 的作用。', ['资料说 scaffold 指脚手架。']), []);
  assert.deepEqual(foreignWords('这是 underlying 的原因。', ['The underlying cause is slow retrieval.']), ['underlying'], '只在英文原句里出现过的不算术语');
  const s = [section('第二段讲原因，但是没说清楚。')];
  assert.match(applyFinalCheck([{ chapter: 0, from: 1, to: 1, type: 'unclear', why: '', evidence: '', text: '第二段讲 underlying 的原因，说清楚了。' }], s, [source], prompt, () => '').rejected[0].reason, /夹了英文词/);
});

it('资料给不出内容的提法不进章名；核对时可以改章名', async (t) => {
  const doubt = (quotes: string[], name?: string): SourceDoubt => ({ type: 'count', doc: 1, line: 1, quotes, issue: '名单不全', name });
  assert.equal(honestHeading('五个方向与五个层次', [doubt(['分成五个层次'], '五个层次')], []), '五个方向');
  assert.equal(honestHeading('五个方向与五个层次', [doubt(['从五个方向看，分成五个层次'])], ['研究的五个方向']), '五个方向', '清单里列得全的保留');
  // 章名省了修饰词、数字写法不同也认得出；修饰词不同、数目不同、序数的不算
  const lost = [doubt(['发展分五个层次'], '五个发展层次')];
  assert.deepEqual(['五个方向与五个层次', '五个发展层次：由浅入深', '智能的 5 个层次', '五个能力层次', '四个层次的智能', '第五个层次'].map((x) => honestHeading(x, lost, ['研究的五个方向'])),
    ['五个方向', '由浅入深', '智能', '五个能力层次', '四个层次的智能', '第五个层次']);
  assert.equal(honestHeading('四个层次的智能', [doubt([], '四个发展层次')], ['智能的四个层次']), '四个层次的智能', '别处列得全的保留');
  assert.equal(honestHeading('五个发展方向', [doubt(['共五个发展层次。'])], []), '五个发展方向', '没有名称时不把半个词当提法');
  assert.equal(honestHeading('为什么说得慢', [doubt(['分成五个层次'])], []), '为什么说得慢');
  const { saved, html, error } = await run(t, (x) => (!x.includes('定稿核对') || !x.includes('第 1 章 ') || x.includes('第 3 章 讲座二') ? undefined
    : '【核对】第 1 章｜论断｜原句\n【改写】第 1 章｜章名｜unclear\n原文：方案\n问题：正文没有逐项讲\n依据：无\n新稿：\n两种方案怎么选\n【完】'));
  assert.equal(error, undefined);
  assert.equal(saved.outline[0].heading, '讲座一：两种方案怎么选');
  assert.match(html!, /讲座一：两种方案怎么选/);
});

it('归别的讲的内容在写稿请求里单独列成不要写；仍然重复的由核对改，改不掉就由代码删掉', async (t) => {
  const copied = '乙方案把思考藏在后台进行，所以听起来几乎没有停顿，用户也察觉不到它在想';
  const { calls, saved, text, error } = await run(t, (x) => {
    const n = /现在一次写完整个讲座(\d)/.exec(x)?.[1];
    if (!n) return;
    return (n === '1' ? ['方案', '延迟'] : ['检验', '数据']).map((h, i) => '## ' + h + '\n' + (i ? '' : copied + '。\n\n') + filler(h, 60) + '\n\n> 结论：' + h + '很重要。').join('\n\n');
  });
  assert.equal(error, undefined);
  const write = calls.find((c) => c.text.includes('现在一次写完整个讲座1'))!.text;
  assert.match(write, /本篇大纲[^]*1\.1 方案[^]*由别的讲座讲[^]*- 讲座2「检验」：要点/);
  assert.doesNotMatch(write, /2\.1 检验/, '别的讲不再混在本篇大纲里');
  const checks = calls.filter((c) => c.text.includes('以下是待核对的成稿')).map((c) => c.text);
  assert.ok(!/字与第/.test(checks[0]) && /第 3 章第 \d+ 段有 \d+ 字与第 1 章「讲座一：方案」第 \d+ 段相同/.test(checks[1]));
  assert.ok(!saved.sections[2].paragraphs.join('').includes(copied) && saved.sections[0].paragraphs.join('').includes(copied), '只删不归它的那一章');
  assert.ok(saved.reviewed.some((x: string) => /最后一遍检查删改 1 处[^]*第 3 章「乙方案[^]*与第 1 章重复/.test(x)));
  assert.match(checks[1], /本篇现有约 \d+ 字，改完不能少于 2100 字[^]*本篇要点\n- 第 3 章：要点/);
  assert.doesNotMatch(text, /未达标/);
});

it('过长的段落在句末拆开，一字不改；引号里不断开，列表和代码不动', () => {
  const long = Array.from({ length: 12 }, (_, i) => '第' + '甲乙丙丁戊己庚辛壬癸子丑'[i] + '句说明一个独立的意思，长度大约三十个字，用来凑够篇幅。').join('') + '他说：“先听。再答。”';
  const s = section('### 小节\n' + long, '- ' + long, '```\n' + long + '\n```', '短段。');
  assert.equal(splitLong(s), 1);
  assert.ok(s.paragraphs[0].startsWith('### 小节\n第甲句'));
  assert.ok(s.paragraphs.slice(0, -3).every((p) => p.replace(/^###.*\n/, '').length <= MAX_PARAGRAPH && /[。”]$/.test(p)));
  assert.equal(s.paragraphs.slice(0, -3).join(''), '### 小节\n' + long);
  assert.equal(s.paragraphs.at(-3), '- ' + long);
});

it('小标题只插不改正文；位置不合适、带新数字的不要', () => {
  const s = [section('第一段。', '分三点：', '- 甲', '第四段。', '第五段。')];
  assert.deepEqual(lacksHeadings(s), [0]);
  const heads = parseHeadings({ heads: [{ chapter: 1, before: 1, title: '### 起因' }, { chapter: 1, before: 3, title: '列表前' }, { chapter: 1, before: 4, title: '占 40%' }, { chapter: 1, before: 5, title: '做法。' }, { chapter: 2, before: 1, title: '越界' }] }, s, [0]);
  applyHeadings(s[0], heads.get(0)!);
  assert.deepEqual(s[0].paragraphs, ['### 起因', '第一段。', '分三点：', '- 甲', '第四段。', '### 做法', '第五段。']);
  assert.deepEqual(lacksHeadings(s), []);
});

it('落单和错位的星号去掉，成对的加粗、代码和乘号保留', () => {
  const tidy = (x: string) => { const s = section(x); tidyStars(s); return s.paragraphs[0]; };
  assert.equal(tidy('**要点**：说明。'), '**要点**：说明。');
  assert.equal(tidy('**要点：说明。'), '要点：说明。');
  assert.equal(tidy('甲** 乙 **丙'), '甲 乙 丙');
  assert.equal(tidy('这是*强调*的话'), '这是强调的话');
  assert.equal(tidy('* 列表项'), '* 列表项');
  assert.equal(tidy('算 2*3*4，见 `a**b`'), '算 2*3*4，见 `a**b`');
});

it('整篇流程：长段拆开、小标题补齐之后才核对', async (t) => {
  const { calls, saved, error, text } = await run(t, (x) =>
    x.includes('给下面各章加小标题') ? JSON.stringify({ heads: [1, 2, 3, 4].flatMap((c) => [{ chapter: c, before: 2, title: '先看做法' }, { chapter: c, before: 4, title: '再看原因' }]) }) : undefined);
  assert.equal(error, undefined);
  const heads = calls.findIndex((c) => c.text.includes('给下面各章加小标题'));
  assert.ok(heads >= 0 && heads < calls.findIndex((c) => c.text.includes('以下是待核对的成稿')));
  for (const s of saved.sections) {
    assert.equal(s.paragraphs.filter((p: string) => p.startsWith('### ')).length, 2);
    assert.ok(s.paragraphs.every((p: string) => p.length <= MAX_PARAGRAPH));
  }
  assert.doesNotMatch(text, /小标题不足/);
});

it('按章返修：只改点到的章，复查、重画、写明改了哪几章；没改动的意见列为未达标', async (t) => {
  const first = await run(t, () => undefined);
  assert.equal(first.error, undefined);
  const base = first.saved;
  const draft = withRework(first.saves.at(-1), [{ chapter: 3, paragraph: 1, type: '漏讲', issue: '没说检验要用独立数据' }, { chapter: 2, issue: '读不通' }]);
  const added = '检验时必须换一批没见过的独立数据，否则看不出真实效果。';
  const second = await run(t, (x) => (x.includes('按意见返修') && x.includes('没说检验要用独立数据')
    ? fixesText([{ chapter: 3, from: 1, to: 1, type: 'gap', why: '漏讲', evidence: '', text: base.sections[2].paragraphs[0] + added }]) : undefined), draft);
  assert.equal(second.error, undefined);
  assert.equal(count(second.calls, '现在一次写完'), 0, '不重写');
  const notes = second.calls.filter((c) => c.text.includes('按意见返修'));
  assert.equal(notes.length, 2, '只有涉及的篇');
  assert.equal(second.calls.filter((c) => c.text.includes('读者提过的意见')).length, 2, '改完各复查一遍');
  for (const i of [0, 1, 3]) assert.deepEqual(second.saved.sections[i], base.sections[i], '没改的章连同图原样保留');
  assert.ok(second.saved.sections[2].paragraphs.join('').includes(added));
  assert.equal(second.calls.filter((c) => c.text.includes('只写第')).length, 0);
  assert.equal(second.saved.rework, undefined);
  assert.match(second.text, /这次按意见改了第 3 章，其余章节没动/);
  assert.match(second.text, /第 2 章返修意见没有改动正文：读不通/);
  assert.match(second.html!, /没见过的独立数据/);
});

it('返修中断后接着做，不重复已做完的步骤', async (t) => {
  const first = await run(t, () => undefined);
  const draft = withRework(first.saves.at(-1), [{ chapter: 1, issue: '读不通' }]);
  const cut = await run(t, () => undefined, draft);
  const middle = cut.saves.find((x) => JSON.parse(x.slice(12)).rework?.done.length === 1)!;
  const rest = await run(t, () => undefined, middle);
  assert.equal(rest.error, undefined);
  assert.equal(count(rest.calls, '按意见返修'), 0);
  assert.equal(count(rest.calls, '读者提过的意见'), 1);
});

it('大纲没提到的清单请模型指定归哪章，不让第一篇因此整篇重写', async (t) => {
  const { calls, saved, error } = await run(t, (x) => x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"检验材料","items":["独立数据","检验效果"]}]}'
    : x.includes('没有写明归哪一章') ? '{"places":[{"id":1,"chapter":3}]}' : undefined);
  assert.equal(error, undefined);
  assert.equal(count(calls, '没有写明归哪一章'), 1);
  assert.equal(count(calls, '现在重写整个讲座1'), 0);
  assert.ok(!saved.outline[0].must?.length && saved.outline[2].must.includes('独立数据'));
});

const faults = [['漏油', '更换轴端密封圈并补足油量'], ['异响', '停机检查轴承间隙大小'], ['过热', '清理散热片上积存的灰尘'], ['抖动', '重新校准主轴的动平衡'], ['卡滞', '拆开导轨清洗并重新润滑'], ['失压', '逐段排查管路接头是否松脱'], ['跳闸', '测量绕组绝缘后再送电'], ['偏移', '按基准块重新标定原点']];
const manual = getDocumentContexts([createManualDocumentContext('设备手册', source.fullText + '\n\n## 设备故障对策\n\n| 故障 | 对策 |\n|---|---|\n' + faults.map((x) => '| ' + x.join(' | ') + ' |').join('\n') + '\n').docId])[0];
const answer = (more = '') => fixesText([]) + '\n【意见】第 1 条｜' + (more ? '没落实｜' + more : '已落实');
const short = '常见故障有八种。漏油要更换轴端密封圈并补足油量，异响要停机检查轴承间隙大小，过热要清理散热片上积存的灰尘。';
/** 第 3 章插一段只讲了三行的稿子，再按意见返修 */
const reworkFaults = async (t: { after: (fn: () => void) => void }, own: (text: string) => string | undefined) => {
  const first = await run(t, (x) => (x.includes('没有写明归哪一章') ? '{"places":[{"id":1,"chapter":1}]}' : undefined), undefined, prompt, undefined, manual);
  assert.equal(first.error, undefined);
  const base = first.saved;
  base.sections[2].paragraphs.splice(1, 0, short);
  const draft = withRework('chapters-v1\n' + JSON.stringify(base), [{ chapter: 3, paragraph: 2, type: '缺内容', issue: '设备故障对策有八行，只讲了三行，补全其余五行' }]);
  return run(t, own, draft, prompt, undefined, manual);
};
const fullTable = '常见故障有八种，各有对策：\n| 故障 | 对策 |\n|---|---|\n' + faults.map((x) => '| ' + x.join(' | ') + ' |').join('\n') + '\n先看现象，再按表里的办法处理，处理完要试运行一段时间，确认现象消失后才能重新投入使用。处理前要停机断电并挂好警示牌，处理中不要同时改动几个地方，免得分不清是哪一步起了作用；同一种现象反复出现时，应当把每次的时间和做法记下来，再找共同的原因。';

it('返修补全表格：模型标成 count、比原稿长得多也采用，行都补上后没有未达标', async (t) => {
  const { saved, text, html, error } = await reworkFaults(t, (x) => (x.includes('按意见返修') ? fixesText([{ chapter: 3, from: 2, to: 2, type: 'count', why: '说八种只列三种', evidence: '', text: fullTable }]) : x.includes('读者提过的意见') ? answer() : undefined));
  assert.equal(error, undefined);
  const size = (x: string) => normalizeQuote(x).length;
  assert.ok(size(fullTable) > size(short) * 1.7 + 80, '超出普通改写的长度上限');
  assert.equal(saved.sections[2].paragraphs[1], fullTable, '表格留在段落里，没有拆坏');
  assert.match(html!, /<td>偏移<\/td>/);
  assert.doesNotMatch(text, /未达标/);
  assert.ok(saved.outline[2].must.includes('偏移'), '清单改归这一章');
});

it('返修补不全：缺的行写进未达标，不因为这一章改动过就算改好；讲到的行变少的不采用', async (t) => {
  const fewer = '常见故障有八种。漏油要更换轴端密封圈并补足油量，异响要停机检查轴承间隙大小，其余几种也要及时处理，不能拖延。';
  const { saved, text } = await reworkFaults(t, (x) => (x.includes('按意见返修') ? fixesText([{ chapter: 3, from: 2, to: 2, type: 'count', why: '缺', evidence: '', text: fewer }])
    : x.includes('上次的改写稿不能用') ? '【第 1 处】\n' + short + '抖动要重新校准主轴的动平衡。\n【完】' : x.includes('读者提过的意见') ? answer('还缺四行') : undefined));
  assert.match(saved.sections[2].paragraphs[1], /^常见.*过热.*动平衡。$/, '退回后重写的那一稿行数变多，采用');
  assert.match(text, /未达标[^]*返修意见没有落实/);
  assert.match(text, /返修后「设备故障对策」仍缺：[^\n]*卡滞[^\n]*偏移/);
});

it('按意见删掉没有依据的内容：标成 fact 也能删短；要求去掉的说法还在就写进未达标', async (t) => {
  const first = await run(t, () => undefined);
  const base = first.saved;
  const keep = '检验要用独立数据，两种方案都一样：先把没用过的那批材料单独留出来，等方案定下来以后再拿它检验，中途不能拿来调整，否则结果会偏好。';
  const long = keep + Array.from('甲乙丙丁戊己庚辛', (c, i) => c + '类人员更看重' + '水电油气声光热力'[i] + '方面的细节，讲的时候要多给例子。').join('');
  base.sections[2].paragraphs.splice(1, 0, long);
  const draft = withRework('chapters-v1\n' + JSON.stringify(base), [{ chapter: 3, paragraph: 2, issue: '各类人员看重什么没有依据，删掉「甲类人员更看重水方面的细节」等说法' }]);
  const fixed = await run(t, (x) => (x.includes('按意见返修') ? fixesText([{ chapter: 3, from: 2, to: 2, type: 'fact', why: '没有依据', evidence: '', text: keep }]) : x.includes('读者提过的意见') ? answer() : undefined), draft);
  assert.equal(fixed.error, undefined);
  assert.equal(fixed.saved.sections[2].paragraphs[1], keep);
  assert.doesNotMatch(fixed.text, /未达标/);
  const kept = await run(t, (x) => (x.includes('读者提过的意见') ? answer() : undefined), draft);
  assert.match(kept.text, /未达标[^]*要求去掉的「甲类人员更看重水方面的细节」还在/);
});

const drawPrompt = prompt + '，要有svg配图';
const drawing = (x: string) => x.includes('配图，只返回');
it('只重画指定的图：正文和其他图逐字不变，除画图和核对外不调用模型；意见交给画图和核对', async (t) => {
  const base = await run(t, (x) => (drawing(x) ? compare('两种方案') : undefined), undefined, drawPrompt);
  assert.equal(base.error, undefined);
  const saved = JSON.parse(base.saves.at(-1)!.slice(12));
  const old = (after: number, title: string) => ({ after, spec: { ...saved.sections[0].figures[0].spec, title } });
  saved.sections.forEach((x: any, i: number) => { x.figures = i === 3 ? [old(0, '导读图'), old(1, '两种方案')] : [old(1, '两种方案')]; });
  const first = { saved, saves: ['chapters-v1\n' + JSON.stringify(saved)] };
  const draft = withRedraw(first.saves.at(-1), [{ chapter: 4, figure: 1, note: '不写听众关注什么' }, { chapter: 2 }]);
  const again = await run(t, (x) => (drawing(x) ? compare('重画的图').replace('"after":1', '"after":0') : undefined), draft, drawPrompt);
  assert.equal(again.error, undefined);
  assert.ok(again.calls.every((c) => drawing(c.text) || isFigureCheck(c.text)), '没有别的调用');
  const strip = (d: any) => d.sections.map((s: any) => ({ ...s, figures: undefined, parallel: undefined }));
  assert.deepEqual(strip(again.saved), strip(first.saved), '正文不变');
  assert.deepEqual(again.saved.outline, first.saved.outline);
  for (const i of [0, 2]) assert.deepEqual(again.saved.sections[i], first.saved.sections[i]);
  const names = again.saved.sections[3].figures.map((x: any) => x.spec.title);
  assert.deepEqual(names, ['重画的图', '两种方案'], '只换第 1 张');
  assert.equal(again.calls.filter((c) => c.text.includes('不写听众关注什么')).length, 2, '画图和核对都看得到意见');
  assert.match(again.text, /这次只重画了第 2、4 章的图，正文没有改动/);
  assert.throws(() => withRedraw(first.saves.at(-1), [{ chapter: 1, figure: 2 }]), /figure 要是 1 到 1/);
  assert.throws(() => withRedraw(first.saves.at(-1), [{ chapter: 1 }, { chapter: 1 }]), /同一章只写一条/);
  // 重画过之后再返修：改过的章照样重新配图
  const next = JSON.parse(withRework(again.saves.at(-1), [{ chapter: 1, issue: '读不通' }]).slice(12));
  assert.equal(next.redrawn, undefined);
});

it('一讲始终画不成、小节标题又长又多：不放抄正文的方框，成品照样生成，别的讲不受影响', async (t) => {
  const long = Array.from({ length: 9 }, (_, i) => '### ' + mark(i) + '这一小节的标题写得特别长，用来说明第' + '一二三四五六七八九'[i] + '类情形\n\n' + filler(mark(i + 30), 8)).join('\n\n');
  const { saved, error, html, text } = await run(t, (x) => (
    x.includes('现在一次写完整个讲座1') ? '## 方案\n' + long + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : drawing(x) ? (/为讲座1配图/.test(x) ? '不是 JSON' : compare('两种方案')) : undefined), undefined, drawPrompt);
  assert.equal(error, undefined);
  assert.ok(html, '成品生成了');
  assert.deepEqual(saved.sections.map((s: any) => s.figures?.length ?? 0), [0, 0, 1, 0]);
  assert.equal((html!.match(/<figure class="diagram">/g) ?? []).length, 1);
  assert.match(text, /讲座1一张合格的图都没有/);
  assert.doesNotMatch(text, /第 [24] 章[^\n]*图/, '没有图的章不算未达标');
});

it('断点里有一张排不出来的图，装配时只去掉这一张，不调用模型', async (t) => {
  const first = await run(t, (x) => (drawing(x) ? compare('两种方案') : undefined), undefined, drawPrompt);
  const broken = JSON.parse(first.saves.at(-1)!.slice(12));
  broken.sections[0].figures[0].spec.rows = null;
  const again = await run(t, () => undefined, 'chapters-v1\n' + JSON.stringify(broken), drawPrompt);
  assert.equal(again.error, undefined);
  assert.equal(again.calls.length, 0);
  assert.equal((again.html!.match(/<figure class="diagram">/g) ?? []).length, 1);
  assert.match(again.text, /第 1 章有一张图排版出错，已去掉/);
});

const invented = '工程师听的时候最看重接口延迟的毫秒级指标。';
/** 第 1 章的核对改写里混进一句资料没有的话；own 决定后面怎么回答 */
const withInvented = (own: (x: string) => string | undefined) => (x: string) => own(x) ?? (x.includes('定稿核对') && /待核对的成稿[^]*第 1 章/.test(x)
  ? fixesText([{ chapter: 1, from: 1, to: 1, type: 'language', why: '不通', evidence: '', text: /\[1\] ([^\n]+)/.exec(x.slice(x.indexOf('待核对的成稿')))![1] + invented }]) : undefined);
const verdicts = (x: string, bad: string) => [...x.matchAll(/^第 (\d+) 句 (.*)$/gm)].map((m) => '【依据】第 ' + m[1] + ' 句｜' + (m[2].includes(bad) ? '无' : '过渡')).join('\n') + '\n【完】';

it('从头写也核对改稿时新写的句子：没有依据的由代码删掉，不再请模型改写', async (t) => {
  const { calls, saved, text, error } = await run(t, withInvented((x) => (x.includes('新句子查依据') ? verdicts(x, invented) : undefined)));
  assert.equal(error, undefined);
  const looked = calls.filter((c) => c.text.includes('新句子查依据'));
  assert.equal(looked.length, 2, '各篇合成一次；先看相关段落，说没有的再对照全文确认');
  assert.equal((looked[1].text.match(/^第 \d+ 句/gm) ?? []).length, 1, '只确认没找到的那句');
  assert.ok(looked[1].text.includes(source.fullText.trim().split('\n').at(-1)!));
  assert.equal(count(calls, '上次的改写稿不能用'), 0);
  assert.ok(!saved.sections[0].paragraphs.join('').includes(invented));
  assert.doesNotMatch(text, /未达标/);
  assert.equal(saved.origin, undefined);
});

it('收尾时中断：重试接着收尾，不重做各篇核对', async (t) => {
  const first = await run(t, withInvented((x) => (x.includes('新句子查依据') ? verdicts(x, invented) : undefined)));
  const middle = first.saves.find((x) => JSON.parse(x.slice(12)).finishing)!;
  const rest = await run(t, (x) => (x.includes('新句子查依据') ? verdicts(x, invented) : undefined), middle);
  assert.equal(rest.error, undefined);
  assert.equal(count(rest.calls, '以下是待核对的成稿'), 0);
  assert.equal(count(rest.calls, '新句子查依据'), 2);
});

it('从头写时表格没讲全：核对前先补一次，补完再核对；仍缺的写进未达标', async (t) => {
  const thin = '常见故障有八种：' + faults.map((x) => x[0]).join('、') + '。';
  const own = (reply: string) => (x: string) => x.includes('没有写明归哪一章') ? '{"places":[{"id":1,"chapter":1}]}'
    : x.includes('现在一次写完整个讲座1') || x.includes('现在重写整个讲座1') ? '## 方案\n' + thin + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('上次的改写稿不能用') && x.includes('没有讲到对应的内容') ? '【第 1 处】\n' + reply + '\n【完】' : undefined;
  const full = await run(t, own(fullTable), undefined, prompt, undefined, manual);
  assert.equal(full.error, undefined);
  assert.match(full.html!, /按基准块重新标定原点/);
  assert.doesNotMatch(full.text, /可能仍缺/);
  const part = await run(t, own(thin.slice(0, -1) + '。漏油要更换轴端密封圈并补足油量。'), undefined, prompt, undefined, manual);
  assert.match(part.text, /未达标[^]*第 1 章「设备故障对策」可能仍缺：(?!漏油)[^\n]*偏移/);
  const same = await run(t, own(thin), undefined, prompt, undefined, manual);
  assert.doesNotMatch(same.text, /未达标/);
  assert.match(same.text, /核对时认为这几行已换了说法讲到[^\n]*可能仍缺/);
});

it('重画不成的章只在未达标里说一次', async (t) => {
  const first = await run(t, (x) => (drawing(x) ? compare('两种方案') : undefined), undefined, drawPrompt);
  const again = await run(t, (x) => (drawing(x) ? '不是 JSON' : undefined), withRedraw(first.saves.at(-1), [{ chapter: 2 }]), drawPrompt);
  assert.equal(again.error, undefined);
  assert.equal((again.text.match(/^- 第 2 章/gm) ?? []).length, 1, again.text);
});

it('前一讲一直画不成，后一讲不受影响；JSON 没写完整的只补一次，抄正文的备用图不放', async (t) => {
  const tried: Record<string, number> = {};
  const { calls, saved, html, error } = await run(t, () => undefined, undefined, drawPrompt, (_, x) => {
    if (!drawing(x)) return undefined;
    const n = /为讲座(\d)配图/.exec(x)![1];
    tried[n] = (tried[n] ?? 0) + 1;
    return n === '2' && tried[n] > 1 ? compare('两种方案') : '{"figures":[{"after":1,"diagram":{"title":"半';
  });
  assert.equal(error, undefined);
  assert.equal(saved.sections[2].figures?.length, 1, '后一讲补一次画成');
  assert.equal(calls.filter((c) => drawing(c.text)).length, 4);
  assert.equal((html!.match(/<figure class="diagram">/g) ?? []).length, 1);
});

it('核对给出改好的图就直接用，不重画、不再核对；改稿仍丢限定的不放', async (t) => {
  const fact = '甲方案理论上能更快回答。';
  const draft = (x: string) => (x.includes('现在一次写完整个讲座1') ? '## 方案\n' + fact + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。' : undefined);
  const quick = compare('两种方案').replace('先听', '能更快回答');
  const go = (cell: string) => run(t, (x) => draft(x) ?? (drawing(x) ? (/为讲座1配图/.test(x) ? quick : compare('两种方案'))
    : isFigureCheck(x) ? figureReply(x, (raw) => (JSON.stringify(raw).includes('能更快回答') ? { verdict: 'fixed', problems: [{ text: '丢了理论上', source: fact }], diagram: { ...raw, rows: raw.rows.map((y: any, k: number) => (k ? y : { ...y, cells: [cell, y.cells[1]], sources: [fact, ''] })) } } : undefined)) : undefined), undefined, drawPrompt);
  const good = await go('理论上能更快回答');
  assert.equal(good.error, undefined);
  assert.equal(good.calls.filter((c) => /为讲座1配图，只返回/.test(c.text)).length, 1);
  assert.equal(good.calls.filter((c) => isFigureCheck(c.text)).length, 2, '每讲核对一次');
  assert.match(JSON.stringify(good.saved.sections[0].figures), /理论上能更快回答/);
  assert.match(good.saved.reviewed.join('\n'), /核对指出：丢了理论上[^\n]*写上「理论上能更快回答」/);
  const bad = await go('能更快地回答');
  assert.deepEqual(bad.saved.sections[0].figures, []);
  assert.match(bad.saved.reviewed.join('\n'), /不放这张图：[^\n]*丢了“理论上”/);
});

it('清单派错章：归属章没讲、只有别章讲了的不算重复，归属改过去；两章都讲的照报；都没讲的仍算漏', async (t) => {
  const items = ['记忆有限', '计算有限', '感知有限', '注意力有限'];
  const list = [{ title: '几种局限', items }];
  const tell = '记忆有限，所以要靠笔记来保存；计算有限，所以要用算盘来帮忙；感知有限，所以要造仪器来延伸；注意力有限，所以要把事情分开来做。';
  const again = '先看记忆有限怎么用本子补救，再看计算有限怎么用机器补救，再看感知有限怎么用镜片补救，最后看注意力有限怎么用清单补救。';
  const names = '前面说到' + items.join('、') + '，这里只提一句。';
  const outline = () => [own('甲'), own('乙', [], [...items]), own('丙')];
  const go = (...texts: string[]) => {
    const sections = texts.map((x) => section('开头一段。', x));
    const o = outline();
    const before = relisted(sections, o);
    return { before, moved: reassignLists(sections, o, list), after: relisted(sections, o), must: o.map((c) => c.must.length) };
  };
  assert.deepEqual(go(tell, '讲别的内容。', '无关。'), { before: [], moved: [{ title: '几种局限', from: 1, to: 0 }], after: [], must: [4, 0, 0] });
  assert.deepEqual(go(tell, names, '无关。').must, [4, 0, 0], '归属章只点了一遍名称，不算讲过');
  const both = go(tell, again, '无关。');
  assert.deepEqual([both.before.map((x) => [x.chapter, x.owner]), both.moved, both.must], [[[0, 1]], [], [0, 4, 0]], '真重复照报，归属不动');
  assert.deepEqual(go('无关。', '讲别的内容。', '无关。').must, [0, 4, 0], '都没讲的不改归属');
  const two = go(tell, '讲别的内容。', again);
  assert.deepEqual(two.moved, [], '归属章没讲、另外两章都讲了：不猜归谁');
  // 分散在几段里各讲一项的，也算归属章讲过
  const spread = [section('开头。', tell), { paragraphs: items.map((x) => '说到' + x + '，要用别的办法来弥补。'), takeaway: '' }];
  assert.equal(relisted(spread, outline().slice(0, 2)).length, 1);
  spread[1].paragraphs.unshift(names);
  assert.equal(relisted(spread, outline().slice(0, 2)).length, 1, '开头先点一遍名称也一样');

  // 整条流程：派给第 4 章、只在第 3 章讲了，交付时没有未达标；哪一章都没讲的仍写进未达标
  const reply = (body: string) => (x: string) => x.includes('必讲清单：从头到尾找出') ? JSON.stringify({ lists: list })
    : x.includes('没有写明归哪一章') ? '{"places":[{"id":1,"chapter":4}]}'
    : /现在(?:一次写完|重写)整个讲座2/.test(x) ? '## 检验\n' + body + '\n\n' + filler('检验', 60) + '\n\n> 结论：要验。\n\n## 数据\n' + filler('数据', 60) + '\n\n> 结论：要留。' : undefined;
  const material = getDocumentContexts([createManualDocumentContext('局限', source.fullText + '\n' + tell).docId])[0];
  const ok = await run(t, reply(tell), undefined, prompt, undefined, material);
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.saved.outline.map((c: { must?: string[] }) => c.must?.length ?? 0), [0, 0, 4, 0]);
  assert.doesNotMatch(ok.text, /未达标|又列了一遍/);
  assert.ok(ok.calls.every((c) => !c.text.includes('又列了一遍')), '也不让核对去压缩它');
  const none = await run(t, reply('讲别的内容。'), undefined, prompt, undefined, material);
  assert.match(none.text, /未达标[^]*第 4 章「几种局限」可能仍缺：记忆有限/);
});

const bodyOf = (saved: { sections: { paragraphs: string[] }[] }, i: number) => saved.sections[i].paragraphs.join('\n');
/** 讲座 1 第 1 章开头换成这几段，其余照常 */
const opening = (...paragraphs: string[]) => (x: string) => (x.includes('现在一次写完整个讲座1')
  ? '## 方案\n' + paragraphs.join('\n\n') + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。' : undefined);

it('改写稿两次都被退回：删掉核对点名的那句，不留原来的错误；必讲项不删，写进未达标', async (t) => {
  const fake = '例如小王听完只觉得有趣，小李当场就决定改方案。';
  const lead = '甲方案要先听完整句话，延迟自然较高。';
  const reply = (bad: string, more: (x: string) => string | undefined = () => undefined) => (x: string) => more(x) ?? opening(lead + fake + '因此选方案前要先想清楚能不能等。')(x)
    ?? (x.includes('上次的改写稿不能用') ? '【第 1 处】\n延迟高出 85%，这一点要先看清楚，选方案前要先想清楚能不能等。\n【完】'
    : x.includes('定稿核对') && x.slice(x.indexOf('待核对的成稿')).includes(fake) ? fixesText([{ chapter: 1, from: 1, to: 1, type: 'fact', why: '自拟的例子，资料里没有', bad, evidence: '', text: '延迟高出 85%，这一点要先看清楚，选方案前要先想清楚能不能等。' }]) : undefined);
  const { calls, saved, text, error } = await run(t, reply(fake));
  assert.equal(error, undefined);
  assert.equal(count(calls, '上次的改写稿不能用'), 1);
  assert.ok(bodyOf(saved, 0).includes(lead + '选方案前要先想清楚能不能等。'), '删掉之后前后接得上，不留悬空的“因此”');
  assert.ok(!bodyOf(saved, 0).includes('小王'));
  assert.doesNotMatch(text, /未达标/);
  assert.ok(saved.reviewed.some((x: string) => x.includes('改写稿不能用，删掉第 1 章：「' + fake)));
  // 全篇只有这一句讲到必讲的乙方案
  const only = '例如小王用乙方案听完只觉得有趣，小李当场就决定改主意。';
  const must = await run(t, (x) => (x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"方案","items":["甲方案","乙方案"]}]}' : opening(lead + only + '选方案前要先想清楚能不能等。')(x)
    ?? (x.includes('上次的改写稿不能用') ? '【第 1 处】\n延迟高出 85%，选方案前要先想清楚能不能等。\n【完】'
    : x.includes('定稿核对') && x.slice(x.indexOf('待核对的成稿')).includes(only) ? fixesText([{ chapter: 1, from: 1, to: 1, type: 'fact', why: '自拟的例子，资料里没有', bad: only, evidence: '', text: '延迟高出 85%。' }]) : undefined)));
  assert.ok(bodyOf(must.saved, 0).includes(only));
  assert.match(must.text, /未达标[^]*自拟的例子/);
});

it('最后一遍由代码查整稿：谈安排的话、第几行、长段落、重复都在画图前改掉，不多用模型', async (t) => {
  const table = '| 训练 | 作用 |\n|---|---|\n| 控制语速 | 听得清 |\n| 适当停顿 | 有时间想 |\n| 使用图表 | 看得见 |';
  const twice = '让模型针对同一个问题分别生成文字和图形，再比较哪一种更容易看懂。';
  const { calls, saved, text, error } = await run(t, opening(
    '甲方案的延迟来自听完再答，这里暂不展开。乙方案把思考放到后台，这是下一部分的内容。这正是后文要回答的问题。',
    table, '最后一行「适当停顿」最容易被忽略，读者可以先从它练起。', twice + '两种结果放在一起看更清楚。',
    '听懂一句话靠的是上下文，展开讨论之前先把问题写成三个部分。', '做法很简单：' + twice,
  ));
  assert.equal(error, undefined);
  const body = bodyOf(saved, 0);
  assert.ok(body.includes('甲方案的延迟来自听完再答。乙方案把思考放到后台。'));
  assert.doesNotMatch(body, /展开。|下一部分|后文/);
  assert.ok(body.includes('听懂一句话靠的是上下文，展开讨论之前先把问题写成三个部分。'), '正常说法不动');
  assert.ok(body.includes('「适当停顿」最容易被忽略') && !body.includes('最后一行'));
  assert.equal(body.split('分别生成文字和图形').length, 2, '同一章只留一处');
  assert.ok(saved.sections.every((s: { paragraphs: string[] }) => s.paragraphs.every((p) => p.startsWith('|') || p.length <= 300)));
  assert.doesNotMatch(text, /未达标/);
  assert.equal(count(calls, '上次的改写稿不能用'), 0);
  assert.equal(count(calls, '以下是待核对的成稿'), 2);
});

it('删句：表格行、引出列表的句子、后一句接着说的都不删；连接词跟着去掉', () => {
  const s = (p: string, takeaway = '要点。') => ({ paragraphs: ['开头先说一句背景，后面再讲别的。', p], takeaway });
  const cut = (p: string, q: string) => { const r = cutSentence(s(p), q); return typeof r === 'string' ? r : r.paragraphs[1] ?? ''; };
  assert.equal(cut('甲方案比较慢一些。编造的例子放在这里。所以要先想清楚。', '编造的例子放在这里。'), '甲方案比较慢一些。要先想清楚。');
  assert.equal(cut('编造的例子放在这里。这说明它不可靠。后面照常写。', '编造的例子放在这里。'), '后面照常写。');
  assert.match(cut('编造的例子放在这里。这说明在很多不同的场合里，听的人都会因为来不及想而跟不上说话人的节奏，最后什么也没有记住。', '编造的例子放在这里。'), /不知所指/);
  assert.match(cut('下面几种办法都可以试试看：\n- 甲办法', '下面几种办法都可以试试看：'), /引出/);
  assert.match(cut('| 甲 | 编造的内容写在表里 |\n|---|---|\n| 乙 | 编造的内容写在表里面 |', '乙 编造的内容写在表里面'), /表格/);
  assert.match(cutSentence(s('正文。', '唯一的一句结论放在这里。'), '唯一的一句结论放在这里。') as string, /唯一的结论/);
  assert.equal(withoutArrangement('虽然训练机制同样重要而且复杂，但这里暂不展开。'), '训练机制同样重要而且复杂。');
  for (const x of ['模型不展开推理过程时回答更快。', '上下文里会给出线索。', '把任务分成三个部分来做。', '进入下一阶段前先检查。', '以上文字都要核对。']) assert.equal(withoutArrangement(x), x);
  for (const x of ['具体做法不在此展开。', '这需要另行展开。', '后文会回答。', '用于讲座说明的例子。']) assert.equal(withoutArrangement(x), '', x);
});

it('第几行与表格对照：说对的不动，表里没有的整句删；没有表格的不管', () => {
  const table = '| 名称 | 作用 |\n|---|---|\n| 甲法 | 一 |\n| 乙法 | 二 |';
  const go = (x: string) => wrongRows({ paragraphs: [table, x], takeaway: '' }).map((y) => y.next);
  assert.deepEqual(go('最后一行「乙法」最常用。'), []);
  assert.deepEqual(go('第一行「乙法」最常用。'), ['「乙法」最常用。']);
  assert.deepEqual(go('最后一行「丙法」最常用。'), ['']);
  assert.deepEqual(go('前五行讲的是输入。'), ['']);
  assert.deepEqual(go('前两行讲的是输入。'), []);
  assert.deepEqual(wrongRows({ paragraphs: ['代码的最后一行「丙法」要删。'], takeaway: '' }), []);
});

it('去掉谈安排的话之后每句仍完整：能去定语的只去定语，会留下残句的整句保留', () => {
  for (const [x, y] of [
    ['必须注明，用于讲座说明的简化计算模型，并非实测规律。', '必须注明，简化计算模型，并非实测规律。'],
    ['前文讨论的六种误差都会出现。', '六种误差都会出现。'],
    ['上一节讨论的关系丢失，在这里同样存在。', '关系丢失，在这里同样存在。'],
    ['前一章的五个方向，最终都汇聚到这一点上。', '五个方向，最终都汇聚到这一点上。'],
    ['决定系统表现好坏的，正是下一部分要展开的调度问题。', '决定系统表现好坏的，正是调度问题。'],
    ['具体机制属于另一个话题，本文只点出它的存在。', ''], ['具体机制在此不展开，这里只需知道它存在。', ''], ['这里只需知道它存在。', ''], ['本文只点出它的存在，具体做法不在此展开。', ''], ['这正是后文要回答的问题。', ''],
  ]) assert.equal(withoutArrangement(x), y, x);
  assert.notEqual(withoutArrangement('左边一列对应上一节讨论的情况。'), '左边一列对应情况。', '定语前面是动词时不去');
  // 去掉就只剩半句，或会丢掉内容和限定的，原样保留
  for (const x of ['真正决定系统表现好坏的，这是下一部分的内容。', '知识沉淀不仅是为了防止遗忘，这正是第一部分那个问题的答案。', '知识沉淀不仅仅是为了防止遗忘，后文会讲。', '不同方向的研究用了很多办法，后文会讲，最终都汇聚到这一点上。']) assert.equal(withoutArrangement(x), undefined, x);
  assert.equal(withoutArrangement('这是一个简化的计算模型，不代表实测结果，这里暂不展开。'), '这是一个简化的计算模型，不代表实测结果。', '限定留着');
  const kept = [{ paragraphs: ['先说背景。真正决定系统表现好坏的，这是下一部分的内容。'], takeaway: '要点。' }];
  const before = JSON.stringify(kept);
  assert.equal(dropArrangements(kept, [0], () => '').kept.length, 1);
  assert.equal(JSON.stringify(kept), before);
});

it('一张不合格不影响另一张；没做成核对时照代码检查放图，并提示用户', async (t) => {
  const at = (x: string, heading: string) => Number(new RegExp('—— [^\\n]*' + heading + '[^\\n]* ——\\n\\[(\\d+)\\]').exec(x)![1]);
  const one = (title: string) => JSON.parse(compare(title)).figures[0].diagram;
  const pair = (x: string) => JSON.stringify({ figures: [{ after: at(x, '方案'), diagram: one('标错的图') }, { after: at(x, '延迟') + 1, diagram: one('画对的图') }] });
  const go = (check: (x: string) => string | undefined) => run(t, (x) => (drawing(x) ? (/为讲座1配图/.test(x) ? pair(x) : compare('两种方案')) : isFigureCheck(x) ? check(x) : undefined), undefined, drawPrompt);
  const mixed = await go((x) => figureReply(x, (raw) => (raw.title === '标错的图' ? { verdict: 'drop', problems: [{ text: '整张标反了' }] } : undefined)));
  assert.equal(mixed.error, undefined);
  assert.deepEqual(mixed.saved.sections.slice(0, 2).map((s: any) => s.figures.map((x: any) => x.spec.title)), [[], ['画对的图']]);
  assert.doesNotMatch(mixed.text, /一张合格的图都没有/);
  const silent = await go(() => '不是 JSON');
  assert.equal(silent.saved.sections[0].figures[0].spec.title, '标错的图');
  assert.match(silent.text, /讲座1的图没能核对内容/);
  assert.equal(silent.calls.filter((c) => isFigureCheck(c.text)).length, 4, '每讲补一次');
});

it('一篇一张合格的图都没有时写进未达标，不重画；重画之后重新算', async (t) => {
  const none = await run(t, (x) => (drawing(x) ? compare('两种方案') : isFigureCheck(x) ? figureReply(x, () => ({ verdict: 'drop', problems: [{ text: '整张图标反了' }] })) : undefined), undefined, drawPrompt);
  assert.match(none.text, /未达标[^]*讲座1一张合格的图都没有/);
  assert.equal(none.calls.filter((c) => drawing(c.text)).length, 2);
  const redrawn = await run(t, (x) => (drawing(x) ? compare('两种方案') : undefined), withRedraw(none.saves.at(-1), [1, 2, 3, 4].map((chapter) => ({ chapter }))), drawPrompt);
  assert.doesNotMatch(redrawn.text, /一张合格的图都没有/, '全部重画之后重新算');
  assert.deepEqual(redrawn.saved.sections.map((s: { paragraphs: string[] }) => s.paragraphs), none.saved.sections.map((s: { paragraphs: string[] }) => s.paragraphs));
  assert.ok(redrawn.calls.every((c) => drawing(c.text) || isFigureCheck(c.text)), '除画图和核对外不调用模型');
});

it('清单放不下的一组整组没讲时，核对前先补一段；仍没有的写进未达标', async (t) => {
  const word = (n: number) => mark(n) + '件';
  const tables = Array.from({ length: 17 }, (_, k) => '## 清单' + mark(k + 700) + '\n\n| 名称 | 级别 |\n|---|---|\n' + [0, 1, 2].map((r) => '| ' + (k === 16 ? ['红灯告警', '黄灯提示', '绿灯放行'][r] : word(k * 3 + r)) + ' | 高 |').join('\n')).join('\n\n');
  const doc = getDocumentContexts([createManualDocumentContext('多表手册', source.fullText + '\n\n' + tables + '\n').docId])[0];
  const listed = '涉及' + Array.from({ length: 48 }, (_, n) => word(n)).join('、') + '。';
  const go = (add: string) => run(t, (x) => x.includes('必讲清单：从头到尾找出') ? JSON.stringify({ lists: [], found: Array.from({ length: 17 }, (_, k) => ({ n: k + 1, must: true })) })
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n' + listed + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('这一组整组没有讲') ? '【第 1 处】\n' + x.split('\n原稿：')[1].split('\n\n以下是资料里相关的段落')[0] + add + '\n【完】' : undefined, undefined, prompt, undefined, doc);
  const filled = await go('\n\n告警分三级：\n- 红灯告警，马上停机。\n- 黄灯提示，留意变化。\n- 绿灯放行，照常运行。');
  assert.equal(filled.error, undefined);
  assert.ok(filled.saved.extras.some((x: { items: string[] }) => x.items.includes('红灯告警')));
  assert.match(filled.html!, /黄灯提示/);
  assert.doesNotMatch(filled.text, /基本没有讲到/);
  const missed = await go('');
  assert.match(missed.text, /未达标[^]*共 3 项，基本没有讲到：红灯告警/);
});

it('归别的章、那一章已经讲到的表格行，本章重复的可以删；归属章没讲到的不许删', async (t) => {
  const rows = '| 故障 | 对策 |\n|---|---|\n' + faults.map((x) => '| ' + x.join(' | ') + ' |').join('\n');
  const again = '这里把八种故障再列一遍：' + faults.map((x) => x.join('时要')).join('；') + '。';
  const go = (first: string) => run(t, (x) => x.includes('没有写明归哪一章') ? '{"places":[{"id":1,"chapter":1}]}'
    : x.includes('现在一次写完整个讲座1') || x.includes('现在重写整个讲座1') ? '## 方案\n' + first + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('现在一次写完整个讲座2') ? '## 检验\n' + again + '\n\n' + filler('检验', 60) + '\n\n> 结论：要验。\n\n## 数据\n' + filler('数据', 60) + '\n\n> 结论：要数据。'
    : x.includes('定稿核对') && x.includes('这里把八种故障再列一遍') ? fixesText([{ chapter: 3, from: 1, to: 1, type: 'repeat', why: '与第 1 章重复', evidence: '', text: '故障的处理办法前面讲过，检验时直接按那张表逐项核对结果。' }]) : undefined, undefined, prompt, undefined, manual);
  const kept = await go(rows);
  assert.equal(kept.error, undefined);
  assert.doesNotMatch(JSON.stringify(kept.saved.sections[2].paragraphs), /再列一遍/);
  const only = await go('常见故障后面再说。');
  assert.match(only.html!, /按基准块重新标定原点/, '别处没讲到，删了就全文都没有');
});


it('关系图的连线核对时给不出正文原句：去掉，不为此重画', async (t) => {
  const graph = JSON.stringify({ figures: [{ after: 1, diagram: { type: 'relation', title: '两种方案', zones: [{ id: 'a', title: '前', nodes: [{ id: 'n1', title: '甲方案' }] }, { id: 'b', title: '后', nodes: [{ id: 'n2', title: '乙方案' }] }], edges: [{ from: 'n1', to: 'n2', label: '', kind: 'main' }] } }] });
  const go = (links?: unknown[]) => run(t, (x) => (drawing(x) ? (/为讲座1配图/.test(x) ? graph : compare('两种方案')) : isFigureCheck(x) ? figureReply(x, () => (links ? { links } : undefined)) : undefined), undefined, drawPrompt);
  const good = await go();
  assert.equal(good.error, undefined);
  assert.equal(good.saved.sections[0].figures[0].spec.edges.length, 1);
  const bad = await go([]);
  assert.equal(bad.calls.filter((c) => /为讲座1配图/.test(c.text)).length, 1);
  assert.deepEqual(bad.saved.sections[0].figures, []);
  assert.match(bad.saved.reviewed.join('\n'), /不放这张图：[^\n]*没有一条连线有正文依据/);
});

it('按讲挑图：先写挑哪几处和理由，段落连续编号，画好后放回所在的章；整讲都要重画时同样按讲', async (t) => {
  /** 找出某一章第一段在整讲里的编号 */
  const at = (x: string, heading: string) => Number(new RegExp('—— [^\\n]*' + heading + '[^\\n]* ——\\n\\[(\\d+)\\]').exec(x)![1]);
  const answer = (x: string) => {
    const one = JSON.parse(compare('两种方案')).figures[0].diagram;
    const plan = [{ what: '两种方案的差别', quote: '叫作甲方案', type: 'compare', why: '逐项对照' }];
    return x.includes('为讲座1配图')
      ? JSON.stringify({ plan, figures: [{ after: at(x, '方案'), diagram: one }, { after: at(x, '延迟') + 1, diagram: { ...one, title: '再看一遍' } }] })
      : JSON.stringify({ plan, figures: [{ after: at(x, '数据'), diagram: one }] });
  };
  const { saved, calls, error, saves } = await run(t, (x) => (drawing(x) ? answer(x) : undefined), undefined, drawPrompt);
  assert.equal(error, undefined);
  const asked = calls.filter((c) => drawing(c.text));
  assert.equal(asked.length, 2, '每讲一次请求');
  assert.deepEqual(saved.sections.map((s: any) => s.figures.map((x: any) => x.after)), [[1], [2], [], [1]]);
  assert.match(saved.reviewed.join('\n'), /讲座1挑图：两种方案的差别（compare）；理由：逐项对照；原句：「叫作甲方案」/);
  const all = withRedraw(saves.at(-1), [1, 2, 3, 4].map((chapter) => ({ chapter, note: chapter === 4 ? '数据那张要更清楚' : undefined })));
  const again = await run(t, (x) => (drawing(x) ? answer(x) : undefined), all, drawPrompt);
  assert.equal(again.calls.filter((c) => drawing(c.text)).length, 2);
  assert.ok(again.calls.some((c) => c.text.includes('为讲座2配图') && c.text.includes('第 4 章：数据那张要更清楚')));
  assert.deepEqual(again.saved.sections.map((s: any) => s.figures.length), [1, 1, 0, 1]);
  // 只点一章的仍按章画，别的章不动
  const single = await run(t, (x) => (drawing(x) ? compare('单独重画') : undefined), withRedraw(saves.at(-1), [{ chapter: 2 }]), drawPrompt);
  assert.match(single.calls.find((c) => drawing(c.text))!.text, /为第 2 章/);
  assert.deepEqual(single.saved.sections[0].figures, saved.sections[0].figures);
});

it('动笔前三件事合成一次通读；有一件不可用只补那一件', async (t) => {
  const good = await run(t, () => undefined);
  assert.equal(good.calls.filter((c) => /检查资料本身|必讲清单：从头到尾找出|确定分工：/.test(c.text)).length, 1);
  assert.equal(good.calls.filter((c) => c.text.includes('以下是资料全文') && !/现在一次写完|定稿核对/.test(c.text)).length, 2, '另一次是列要点');
  let n = 0;
  const part = await run(t, (x) => (x.includes('确定分工：') && !n++ ? '不是 JSON' : undefined));
  assert.equal(part.error, undefined);
  assert.equal(count(part.calls, '确定分工：'), 2);
  assert.equal(count(part.calls, '检查资料本身'), 1);
  assert.match(part.saved.reviewed.join('\n'), /单独补做：split（[^\n]*响应 \d+ 字/, '明细留下是哪一段坏了');
});

it('软预算和硬上限按篇数、篇幅、资料量算：四讲、约 2 万 Token 附件为 40 万和 80 万', () => {
  const four = { source: 21_000, words: 20_000, pieces: 4, visual: true };
  assert.deepEqual(pieceBudget(four), { soft: 400_000, hard: 800_000 });
  for (const less of [{ pieces: 2, words: 10_000 }, { source: 5_000 }, { visual: false }, { words: 8_000 }]) assert.ok(pieceBudget({ ...four, ...less }).soft < 400_000);
  assert.equal(spendKind('撰写讲座1'), '写正文');
  assert.equal(spendKind('通读资料：存疑、必讲清单和分工'), '读资料和定大纲');
  assert.equal(spendKind('重写没采用的改法：讲座1'), '核对和改稿');
  assert.equal(spendKind('核对讲座1图示'), '画图');
});

it('资料用量按汉字和其他字符分别估：同样长度，夹英文越多越少', () => {
  assert.equal(sourceTokens('听完再回答，'), 4);
  assert.equal(sourceTokens('latency 20'), 3);
  assert.equal(sourceTokens('先听完 latency'), 5);
  // 自编的中英混排资料，约 4.3 万字符：按每字符 0.7 会估到 3 万
  const mixed = '甲方案先听完再回答，延迟较高；streaming response 可以边听边答，' .repeat(1050);
  const source = sourceTokens(mixed);
  assert.ok(mixed.length > 42_000 && source < mixed.length * 0.55, mixed.length + ' ' + source);
  assert.ok(pieceBudget({ source, words: 20_000, pieces: 4, visual: true }).hard <= 800_000, String(source));
});

it('预计超软预算时停可选步骤：每讲只画一张，正文、核对和每讲一张图照做；交付说明写用量和原因', async (t) => {
  t.after(() => { usageOf = () => 20; });
  usageOf = (x) => (x.includes('现在一次写完') ? 45_000 : 100);
  const { calls, text, saved, error } = await run(t, (x) => (drawing(x) ? compare('两种方案') : undefined), undefined, drawPrompt);
  assert.equal(error, undefined);
  assert.equal(count(calls, '以下是待核对的成稿'), 2);
  assert.deepEqual(saved.sections.map((s: any) => s.figures.length), [1, 0, 1, 0]);
  assert.match(text, /本次用量约 9(?:\.\d)? 万 Token（写正文 9 万/);
  assert.match(text, /为控制用量没有做：[^\n]*讲座1的第二张图/);
  assert.equal(pieceBudget({ source: 1000, words: 4000, pieces: 2, visual: true }).hard > 90_000, true);
});

it('到硬上限停下：交付写完的几讲，写明哪几讲没写；一讲都没写完才算失败', async (t) => {
  t.after(() => { usageOf = () => 20; });
  usageOf = (x) => (x.includes('现在一次写完') ? 400_000 : 100);
  const { calls, text, saved, html, error } = await run(t, () => undefined);
  assert.equal(error, undefined);
  assert.equal(count(calls, '现在一次写完'), 1);
  assert.equal(saved.outline.length, 2);
  assert.match(html!, /讲座一/);
  assert.match(text, /未达标[^]*之后没有写：讲座2《做检验》，用量到了硬上限/);
  assert.match(text, /到硬上限 [\d.]+ 万 停下，超出软预算/);
  assert.match(text, /没有对照全文核对/);
  assert.doesNotMatch(text, /审核连续失败/);
  usageOf = () => 400_000;
  const none = await run(t, () => undefined);
  assert.match(String(none.error), /硬上限/);
});

it('字数够、只缺几项时不整篇重写，只在相关段落补', async (t) => {
  const { calls, html, text, error } = await run(t, (x) => x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"方案","items":["甲方案","乙方案"]}]}'
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n甲方案先听完再回答，延迟较高。\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('里这几项没有讲到对应的内容') ? '【第 1 处】\n甲方案先听完再回答，延迟较高；乙方案边听边想，开口更早。\n【完】' : undefined);
  assert.equal(error, undefined);
  assert.equal(count(calls, '现在重写整个'), 0);
  assert.match(html!, /乙方案边听边想，开口更早/);
  assert.doesNotMatch(text, /没有讲到：乙方案/);
});

it('没放进大纲的表格只讲了一半：核对前补；补不上写进未达标', async (t) => {
  const word = (n: number) => mark(n) + '件';
  // 前 16 组把必讲清单占满，故障对策表只能放进 extras
  const others = Array.from({ length: 16 }, (_, k) => '## 清单' + mark(k + 700) + '\n\n| 名称 | 级别 |\n|---|---|\n' + [0, 1, 2].map((r) => '| ' + word(k * 3 + r) + ' | 高 |').join('\n')).join('\n\n');
  const six = faults.slice(0, 6);
  const doc = getDocumentContexts([createManualDocumentContext('多表手册二', source.fullText + '\n\n' + others + '\n\n## 设备故障对策\n\n| 故障 | 对策 |\n|---|---|\n' + six.map((x) => '| ' + x.join(' | ') + ' |').join('\n') + '\n').docId])[0];
  const listed = '涉及' + Array.from({ length: 48 }, (_, n) => word(n)).join('、') + '。';
  const half = '故障至少有四种：' + six.slice(0, 4).map((x) => x.join('要')).join('；') + '。';
  const all = '故障有六种：' + six.map((x) => x.join('要')).join('；') + '。';
  const go = (reply: string) => run(t, (x) => x.includes('必讲清单：从头到尾找出') ? JSON.stringify({ lists: [], found: Array.from({ length: 17 }, (_, k) => ({ n: k + 1, must: true })) })
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n' + listed + '\n\n' + half + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('里这几项没有讲到对应的内容') ? '【第 1 处】\n' + reply + '\n【完】' : undefined, undefined, prompt, undefined, doc);
  const good = await go(all);
  assert.equal(good.error, undefined);
  assert.ok(good.saved.extras.some((x: { items: string[] }) => x.items.includes('过热')), '这张表确实没放进清单');
  assert.match(good.html!, /逐段排查管路接头是否松脱/);
  assert.doesNotMatch(good.text, /可能仍缺/);
  const bad = await go('故障要看。');
  assert.match(bad.text, /未达标[^]*「[^」]*故障对策[^」]*」可能仍缺：[^\n]*卡滞[^\n]*失压/);
});

it('补写接在说明和它的表格之后；改写稿不能在说明和表之间插一张新表', () => {
  const paragraphs = ['### 三维框架', '框架有三个维度：', '| 维度 | 含义 |\n|---|---|\n| 时间 | 快慢 |', '下一处内容。'];
  assert.equal(endOfTopic(paragraphs, 0), 2);
  assert.equal(endOfTopic(paragraphs, 1), 2);
  assert.equal(endOfTopic(paragraphs, 3), 3);
  const s = [{ paragraphs: ['框架有三个维度，下面逐个对照说明。', '| 维度 | 含义 |\n|---|---|\n| 时间 | 快慢 |'], takeaway: '' }];
  const fix = { chapter: 0, from: 1, to: 1, type: 'gap' as const, why: '', evidence: '', text: '框架有三个维度，下面逐个对照说明。\n\n| 方向 | 做法 |\n|---|---|\n| 记录 | 写下 |' };
  assert.match(applyFinalCheck([fix], s, [source], '', () => '').rejected[0].reason, /不要插在中间/);
});

it('新写的句子没核对成：再试一次，仍不成就如实写没有核对，不写成 0 句没有依据', async (t) => {
  const { calls, saved, text, error } = await run(t, withInvented((x) => (x.includes('新句子查依据') ? '都有依据。' : undefined)));
  assert.equal(error, undefined);
  assert.equal(count(calls, '新句子查依据'), 2);
  assert.match(saved.reviewed.join('\n'), /改稿时新写了 \d+ 句，\d+ 句没有核对成；是否有依据都不清楚/);
  assert.match(text, /没能确认依据/);
  // 夹带章号的写法也认；一行写对了就不算格式不对
  assert.deepEqual(parseFresh('- 【依据】第 1 句（第 2 章）｜无\n【完】', 1, ['资料']).baseless, [0]);
  assert.throws(() => parseFresh('都有依据。', 1, ['资料']), /首行结构 …依据…/);
});

it('归给某章的成组内容写进请求并写明必讲；补写格式不对时真的重试一次', async (t) => {
  const plans = [{ title: '甲', question: '', covers: [], leaves: '', chapters: [{ heading: '故障', ask: '', points: ['说明故障'], also: ['故障对策：过热（停机）、偏移（标定）'] }] }];
  const ask = pieceRequest({ source: 'x', plans, pieces: { name: '讲座', count: 1, words: 1000 } as any, index: 0, words: 1000, must: [], written: '', cautions: '', visual: false, process: false });
  assert.match(ask, /「故障」必须把下面每一组都讲到，一组也不能漏[^]*- 故障对策：过热（停机）、偏移（标定）/);
  let n = 0;
  const { calls, html, error } = await run(t, (x) => x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"方案","items":["甲方案","乙方案"]}]}'
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n甲方案先听完再回答，延迟较高。\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('里这几项没有讲到对应的内容') ? (n++ ? '甲方案先听完再回答，延迟较高；乙方案边听边想，开口更早。\n【完】' : '【改写】没有写对') : undefined);
  assert.equal(error, undefined);
  assert.equal(count(calls, '里这几项没有讲到对应的内容'), 2);
  assert.match(html!, /乙方案边听边想，开口更早/);
});

it('两步选图：大纲标的关系筛出候选；候选都不合适时按模型写明的关系补一种，只补一次', async (t) => {
  const detour = JSON.stringify({ figures: [{ after: 1, diagram: { type: 'bypass', title: '直接开口', back: '甲方案先听完再回答，延迟较高', route: [{ title: '听' }, { title: '等' }, { title: '回答' }], detour: { from: 1, to: 3, title: '跳过等待', detail: '' } } }] });
  const none = '{"plan":[],"figures":[],"need":"绕过"}';
  const { calls, saved, error } = await run(t, (x) => (drawing(x) ? (/为讲座1配图/.test(x) ? (x.includes('- bypass：') ? detour : none) : none) : undefined), undefined, drawPrompt);
  assert.equal(error, undefined);
  assert.equal(count(calls, '为讲座1配图，只返回'), 2);
  assert.equal(count(calls, '为讲座2配图，只返回'), 2, '补过一次仍不画的不再请求');
  const notes = saved.reviewed.join('\n');
  assert.match(notes, /讲座1大纲标的关系：[^\n]*候选图型：对照表、关系图/);
  assert.match(notes, /讲座1候选图型都不合适，要表达的是「绕过」，补上旁路图/);
  assert.match(saved.unmet.map((x: any) => x.text).join(), /讲座2一张合格的图都没有/);
});
