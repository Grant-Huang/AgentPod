/** 整篇写作：定分工、列要点、审核跑题、整篇写、只补一次。模型用本地假服务代替，不验证写作质量 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { getStoredArtifact } from '../server/artifacts.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { writeChapters } from '../server/exec/chapterWriter.ts';
import { auditRequest, insertAdditions, parseAudit, parsePoints, parseSplit, parseTopUp, pieceLacks, splitPiece, splitRequest, type PiecePlan } from '../server/exec/pieceWriter.ts';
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

async function run(t: { after: (fn: () => void) => void }, own: (text: string) => string | undefined, draft?: string) {
  const calls: { model: string; text: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const { model, messages } = JSON.parse(raw);
    const text = messages.at(-1).content as string;
    calls.push({ model, text });
    const names = [['方案', '延迟'], ['检验', '数据']];
    const reply = own(text) ?? groundingReply(text) ?? (text.includes('检查资料本身') ? '{"doubts":[]}'
      : text.includes('确定分工：') ? JSON.stringify({ title: '两讲', parts: [{ title: '选方案', question: '怎么选', covers: ['两种方案'], leaves: '检验' }, { title: '做检验', question: '怎么验', covers: ['独立数据'], leaves: '' }] })
      : text.includes('列出要点：') ? JSON.stringify({ parts: names.map((x, i) => ({ part: i + 1, chapters: x.map((h) => chapter(h)) })) })
      : text.includes('审核下面的大纲') ? '{"drop":[]}'
      : text.includes('定稿核对') ? '{"issues":[],"cleared":[]}'
      : text.includes('现在一次写完') ? names[Number(/现在一次写完整个讲座(\d)/.exec(text)![1]) - 1].map((h) => '## ' + h + '\n' + filler(h, 60) + '\n\n> 结论：' + h + '很重要。').join('\n\n')
      : '{}');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' });
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt, docs: [source], tables: 0 })!;
  const events: StreamEvent[] = [];
  const saves: string[] = [];
  let error: unknown;
  await writeChapters({
    plan: match.plan, prompt, docs: [source], settings, stages: stagesFromDag(match.dag, settings, endpoint('light')), draft,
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
