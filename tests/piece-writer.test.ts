/** 整篇写作：定分工、列要点、审核跑题、整篇写、只补一次。模型用本地假服务代替，不验证写作质量 */
import { reviewTalk } from '../server/exec/factCheck.ts';
import { figureObject } from '../server/exec/modelOutput.ts';
import { applyMends } from '../server/exec/polish.ts';
import { applyFinalRead, applyHeadings, echoedPhrase, lacksHeadings, MAX_PARAGRAPH, parseFinalRead, parseHeadings, splitLong, tidyStars } from '../server/exec/finalRead.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { getStoredArtifact } from '../server/artifacts.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { writeChapters } from '../server/exec/chapterWriter.ts';
import { auditRequest, insertAdditions, mergeSame, parseAudit, parsePoints, parseSplit, parseTopUp, pieceLacks, splitPiece, splitRequest, type PiecePlan } from '../server/exec/pieceWriter.ts';
import { matchSourceWriting, stagesFromDag } from '../server/exec/sourceDag.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent } from '../src/shared/types.ts';
import { draftSentences, groundingReply } from './grounding-fake.ts';

const pieces = { count: 2, name: '讲座', words: 2000, chapters: 2 };
const chapter = (heading: string, points = ['要点']) => ({ heading, ask: heading + '怎么看', points });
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
  const got = parsePoints({ parts: [{ part: 1, chapters: [chapter('甲'), chapter('乙')] }, { part: 2, chapters: [chapter('丙')] }] }, [0, 1], pieces);
  assert.deepEqual([...got.plans.keys()], [0]);
  assert.deepEqual(got.wrong, ['讲座2要 2 到 3 章，实际 1 章']);
});

it('审核意见里不存在的章不采用', () => {
  const plans: PiecePlan[] = [{ title: '一', question: '', covers: [], leaves: '', chapters: [chapter('甲')] }];
  assert.deepEqual(parseAudit({ drop: [{ part: 1, chapter: 1, why: '讲怎么分场' }, { part: 3, chapter: 1 }] }, plans), [{ part: 0, chapter: 0, points: [], why: '讲怎么分场' }]);
  const two: PiecePlan[] = [{ ...plans[0], chapters: [chapter('甲', ['核心结论', '第三场改名'])] }];
  assert.deepEqual(parseAudit({ drop: [{ part: 1, chapter: 1, points: [2, 9], why: '改名' }] }, two)[0].points, [1], '只去掉点名的要点');
  assert.deepEqual(parseAudit({ drop: [{ part: 1, chapter: 1, points: [1, 2] }] }, two)[0].points, [], '全部点名等于去掉整章');
  assert.doesNotMatch(auditRequest(two, pieces, false), /甲怎么看/, '不给审核看大纲自拟的问题');
});

it('整篇稿子按章名切开，多写的总标题和代码块里的井号不算章', () => {
  const chapters = [chapter('起点'), chapter('转折')];
  assert.deepEqual(splitPiece('## 讲座一\n\n## 起点\n甲。\n### 小节\n```\n## 注释\n```\n## 转折\n乙。', chapters), ['甲。\n### 小节\n```\n## 注释\n```', '乙。']);
  assert.throws(() => splitPiece('## 起点\n甲。', chapters), /大纲有 2 章/);
});

it('补写只插入段落，原稿一段不动；位置不对和照抄原稿的不要', () => {
  const own = [section('甲方案先听完再回答。', '所以延迟高。'), section('乙方案边听边想。')];
  const adds = parseTopUp({ add: [{ chapter: 1, after: 1, text: '新的一段。' }, { chapter: 9, after: 0, text: '越界。' }, { chapter: 2, after: 5, text: '越界。' }, { chapter: 2, after: 0, text: '甲方案先听完再回答。' }] }, own);
  assert.deepEqual(adds, [{ chapter: 0, after: 1, text: '新的一段。' }]);
  assert.deepEqual(insertAdditions(own, [{ chapter: 0, after: 1, paragraphs: ['新的一段。'] }]).map((s) => s.paragraphs),
    [['甲方案先听完再回答。', '新的一段。', '所以延迟高。'], ['乙方案边听边想。']]);
  assert.deepEqual(pieceLacks(own, 0, ['乙方案', '丙方案']), { words: 0, missing: ['丙方案'] });
  assert.equal(pieceLacks(own, 0, ['乙方案']), undefined);
});

const source = getDocumentContexts([createManualDocumentContext('论文讨论', '甲方案先听完再回答，延迟较高。\n乙方案边听边想，把思考藏在后台进行。\n两种方案都要用独立数据来检验效果。').docId])[0];
const prompt = '根据附件整理2个讲座，每个讲座不少于2000字，html格式';
/** 够长又互不重复的正文，避免被去重；不带数字，资料里没有的数字会被删 */
const mark = (i: number) => String.fromCharCode(0x4e00 + i * 7) + String.fromCharCode(0x5200 + i * 11);
const filler = (tag: string, n: number) => Array.from({ length: n }, (_, i) => tag + mark(i) + '说明：甲方案先听完再回答，延迟较高，叫作' + mark(i + 200) + '。').join('');

async function run(t: { after: (fn: () => void) => void }, own: (text: string) => string | undefined, draft?: string, ask = prompt, byModel: (model: string, text: string) => string | undefined = () => undefined) {
  const calls: { model: string; text: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const { model, messages } = JSON.parse(raw);
    const text = messages.at(-1).content as string;
    calls.push({ model, text });
    const names = [['方案', '延迟'], ['检验', '数据']];
    const reply = byModel(model, text) ?? own(text) ?? groundingReply(text) ?? (text.includes('检查资料本身') ? '{"doubts":[]}'
      : text.includes('确定分工：') ? JSON.stringify({ title: '两讲', parts: [{ title: '选方案', question: '怎么选', covers: ['两种方案'], leaves: '检验' }, { title: '做检验', question: '怎么验', covers: ['独立数据'], leaves: '' }] })
      : text.includes('列出要点：') ? JSON.stringify({ parts: names.map((x, i) => ({ part: i + 1, chapters: x.map((h) => chapter(h)) })) })
      : text.includes('审核下面的大纲') ? '{"drop":[]}'
      : text.includes('定稿核对') ? '{"issues":[],"cleared":[]}'
      : text.includes('通读成稿，') ? '{"repeats":[],"edits":[]}'
      : text.includes('现在一次写完') ? names[Number(/现在一次写完整个讲座(\d)/.exec(text)![1]) - 1].map((h) => '## ' + h + '\n' + filler(h, 60) + '\n\n> 结论：' + h + '很重要。').join('\n\n')
      : '{}');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' });
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt: ask, docs: [source], tables: 0 })!;
  const events: StreamEvent[] = [];
  const saves: string[] = [];
  let error: unknown;
  await writeChapters({
    plan: match.plan, prompt: ask, docs: [source], settings, stages: stagesFromDag(match.dag, settings, endpoint('light')), draft,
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
  for (const old of ['通读下面这一段原文', '只写第', '交付前验收：', '读者验收：', '逐句核对下面稿件', '补写：']) assert.equal(count(calls, old), 0, old);
  assert.equal(count(calls, '定稿核对'), 2, '每篇对照全文核对一次');
  assert.match(html, /讲座一：方案[^]*讲座二：数据/);
  assert.doesNotMatch(text, /未达标/);
});

it('字数和漏项各篇只补一次：补写核对后插入，仍不够的标成未达标', async (t) => {
  const own = (enough: boolean) => (x: string) =>
    x.includes('必讲清单：从头到尾找出') ? '{"lists":[{"title":"方案","items":["甲方案","乙方案"]}]}'
    : x.includes('现在一次写完整个讲座1') ? '## 方案\n甲方案先听完再回答。\n\n> 结论：要选。\n\n## 延迟\n甲方案延迟较高。\n\n> 结论：要等。'
    : x.includes('补写：') ? JSON.stringify({ add: [{ chapter: 1, after: 1, text: enough ? '乙方案边听边想。' + filler('补写', 100) : '乙方案市场反响热烈。' }] })
    : x.includes('逐句核对下面稿件') && !enough ? JSON.stringify({ sentences: draftSentences(x).map((s) => ({ n: s.n, kind: 'none', quote: '' })) }) : undefined;
  const good = await run(t, own(true));
  assert.equal(good.error, undefined);
  assert.equal(count(good.calls, '补写：'), 1, '只补缺的那一篇，只补一次');
  assert.match(good.calls.find((c) => c.text.includes('补写：'))!.text, /还差约 \d+ 字[^]*逐项补上名称和说明：乙方案/);
  assert.equal(good.saved.sections[0].paragraphs[0], '甲方案先听完再回答。', '原稿不动');
  assert.match(good.saved.sections[0].paragraphs[1], /^乙方案边听边想。/);
  assert.doesNotMatch(good.text, /未达标/);
  const bad = await run(t, own(false));
  assert.ok(!bad.html.includes('反响热烈'), '没有依据的补写不放进正文');
  assert.equal(count(bad.calls, '补写：'), 1);
  assert.match(bad.text, /^\*\*未达标\*\*[^]*没有讲到：乙方案[^]*讲座1约 \d+ 字，要求不少于 2000 字/);
});

it('大纲格式不对只重列那一篇；审核出的跑题章去掉后重列', async (t) => {
  let lists = 0;
  const { calls, saved, error } = await run(t, (x) => {
    if (x.includes('审核下面的大纲')) return '{"drop":[{"part":2,"chapter":2,"why":"介绍怎么分场"}]}';
    if (!x.includes('列出要点：')) return;
    lists++;
    if (lists === 1) return JSON.stringify({ parts: [{ part: 1, chapters: [chapter('方案'), chapter('延迟')] }, { part: 2, chapters: [chapter('检验')] }] });
    return JSON.stringify({ parts: [{ part: 2, chapters: [chapter('检验'), chapter(lists === 2 ? '分场' : '数据')] }] });
  });
  assert.equal(error, undefined);
  const asks = calls.filter((c) => c.text.includes('列出要点：')).map((c) => c.text);
  assert.equal(asks.length, 3);
  assert.match(asks[1], /为讲座2各列[^]*讲座2要 2 到 3 章，实际 1 章/);
  assert.match(asks[2], /不要再列这些章：「分场」（介绍怎么分场）/);
  assert.deepEqual(saved.outline.map((c: { heading: string }) => c.heading), ['讲座一：方案', '讲座一：延迟', '讲座二：检验', '讲座二：数据']);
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

const compare = (title: string) => JSON.stringify({ figures: [{ after: 1, diagram: { type: 'compare', title, columns: ['甲方案', '乙方案'], rows: [{ title: '方式', cells: ['先听完', '边听边想'] }, { title: '延迟', cells: ['较高', '藏在后台'] }] } }] });

it('一章画图失败不影响其他章：轻量模型不行就请强模型画，后面各章照样有图', async (t) => {
  const { calls, saved, error, text } = await run(t, (x) => (x.includes('配图，只返回') ? '不是 JSON' : undefined), undefined, prompt + '，要有svg配图', (model, x) =>
    x.includes('配图，只返回') && model === 'strong' ? compare('两种方案') : undefined);
  assert.equal(error, undefined);
  assert.ok(saved.sections.length === 4 && saved.sections.every((s: { figures?: unknown[] }) => s.figures?.length === 1), '四章都有图');
  const asked = calls.filter((c) => c.text.includes('配图，只返回'));
  assert.ok(asked.length <= 8, '总次数不超过章数的两倍：' + asked.length);
  assert.deepEqual(asked.filter((c) => c.model === 'light').map((c) => /为第 (\d)/.exec(c.text)![1]), ['1', '1', '2', '2'], '连续两章画不成后不再用轻量模型');
  assert.doesNotMatch(text, /简单步骤图/);
});

it('全文核对一并查策划口吻和没交代的名称；改过的句子再检查前后有没有矛盾、重复', async (t) => {
  const opening = '甲方案先听完再回答。延迟共分两类。这个安排适合放进第一场做开头。';
  const own = (x: string) =>
    x.includes('现在一次写完整个讲座1') ? '## 方案\n' + opening + '\n\n' + filler('方案', 60) + '\n\n> 结论：要选。\n\n## 延迟\n' + filler('延迟', 60) + '\n\n> 结论：要等。'
    : x.includes('定稿核对') && x.includes(opening) ? JSON.stringify({ issues: [
      { chapter: 1, type: 'conflict', text: '甲方案先听完再回答。', evidence: '乙方案边听边想，把思考藏在后台进行', fix: '漏了另一类', new: '两种方案的区别在于思考放在哪里，共分三类。' },
      { chapter: 1, type: 'aside', text: '这个安排适合放进第一场做开头。', evidence: '', fix: '谈的是怎么安排', new: '' },
    ], cleared: [] })
    : x.includes('检查剩下的正文有没有断开') ? JSON.stringify({ edits: [{ n: 1, old: '延迟共分两类。', new: '延迟也按这三类来看。' }] }) : undefined;
  const { calls, saved, error } = await run(t, own);
  assert.equal(error, undefined);
  assert.equal(saved.sections[0].paragraphs[0], '两种方案的区别在于思考放在哪里，共分三类。延迟也按这三类来看。');
  const mend = calls.find((c) => c.text.includes('检查剩下的正文有没有断开'))!.text;
  assert.match(mend, /刚改过：「两种方案的区别[^]*已删掉：「这个安排/);
  assert.match(calls.find((c) => c.text.includes('定稿核对'))!.text, /aside 是谈稿子或讲座本身怎么安排的话/);
  // 用户要的就是策划方案时，不查这一类
  const plan = await run(t, () => undefined, undefined, '根据附件整理2个讲座的策划方案，每个讲座不少于2000字，html格式');
  const checks = plan.calls.filter((c) => c.text.includes('定稿核对'));
  assert.ok(checks.length && checks.every((c) => !c.text.includes('aside')));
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
});

it('成稿通读：真重复的几段换成一句话；讲别的事、带新数字、会丢必讲内容的不换；病句只改那一句', () => {
  const make = () => [
    section('写板书会让讲课慢下来，听的人因此有时间跟着思考。', '第二段讲别的。'),
    section('开头一段。', '写板书让讲课的节奏慢下来，听众因此有时间跟着一起思考。', '根据目标和环境和调整做法。', '结尾一段。'),
  ];
  const repeat = { chapter: 2, from: 2, to: 2, first: 1, brief: '板书带来的慢，在这里同样有用。' };
  const parse = (x: object) => parseFinalRead({ repeats: [{ ...repeat, ...x }], edits: [] }, make()).repeats.length;
  assert.equal(parse({}), 1);
  assert.equal(parse({ from: 3, to: 3 }), 0, '没有共同内容');
  assert.equal(parse({ brief: '慢了 30% 也有用。' }), 0, '带新数字');
  assert.equal(parse({ first: 2 }), 0);
  assert.equal(parse({ from: 1, to: 4 }), 0, '不把整章换成一句');
  const s = make();
  const found = parseFinalRead({ repeats: [repeat], edits: [{ chapter: 2, old: '根据目标和环境和调整做法。', new: '根据目标和环境调整做法。' }, { chapter: 2, old: '结尾一段。', new: '结尾共 9 段。' }] }, s);
  const done = applyFinalRead(found, s, () => true);
  assert.deepEqual([done.edited, done.cut.length], [1, 1]);
  assert.deepEqual(s[1].paragraphs, ['开头一段。', repeat.brief, '根据目标和环境调整做法。', '结尾一段。']);
  const kept = make();
  assert.equal(applyFinalRead(parseFinalRead({ repeats: [repeat], edits: [] }, kept), kept, () => false).left.length, 1);
  assert.deepEqual(kept, make());
});

it('改正句把旁边的话又说了一遍时能查出来', () => {
  const s = section('它只解释了其中一部分现象，其余还不清楚。另外两项研究也只解释了其中一部分现象。');
  assert.equal(echoedPhrase(s, '另外两项研究只是三分之一。', '另外两项研究也只解释了其中一部分现象。'), '只解释了其中一部分现象');
  assert.equal(echoedPhrase(s, '甲。', '完全不同的说法，没有重复。'), '');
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

it('整篇流程：重复的换成一句，差的字数由补写补上；长段拆开、小标题补齐', async (t) => {
  const { calls, saved, error, text } = await run(t, (x) =>
    x.includes('通读成稿，') ? JSON.stringify({ repeats: [{ chapter: 3, from: 1, to: 1, first: 1, brief: '两种方案的差别，这里只取结论。' }], edits: [] })
    : x.includes('现在一次写完整个讲座2') ? '## 检验\n' + filler('方案', 20) + '\n\n' + filler('检验', 50) + '\n\n> 结论：要验。\n\n## 数据\n' + filler('数据', 50) + '\n\n> 结论：要数据。'
    : x.includes('给下面各章加小标题') ? JSON.stringify({ heads: [1, 2, 3, 4].flatMap((c) => [{ chapter: c, before: 2, title: '先看做法' }, { chapter: c, before: 4, title: '再看原因' }]) }) : undefined);
  assert.equal(error, undefined);
  assert.equal(count(calls, '通读成稿，'), 1);
  assert.equal(count(calls, '给下面各章加小标题'), 1);
  assert.equal(saved.sections[2].paragraphs[0], '两种方案的差别，这里只取结论。');
  for (const s of saved.sections) {
    assert.equal(s.paragraphs.filter((p: string) => p.startsWith('### ')).length, 2);
    assert.ok(s.paragraphs.every((p: string) => p.length <= MAX_PARAGRAPH));
  }
  assert.doesNotMatch(text, /小标题不足/);
});
