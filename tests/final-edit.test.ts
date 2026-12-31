/**
 * 在定稿上局部修改：识别规则、替换与图文核对，以及经真实入口 handleUserMessage 走完“更正 → 换格式 → 与资料冲突时不改”。
 * 模型是本地假服务；会议内容是虚构的。不验证真实模型找得全不全。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { ModelEndpointConfig, StreamEvent } from '../src/shared/types.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finaledit-'));
process.chdir(dir);
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
process.env.AGENTPOD_TASKS_FILE = '';

const { asksAboutProduct, asksFix, asksRevision, confirmsFix, finalText, HELD_MARK, loadFinal, saveFinal } = await import('../server/exec/finalDraft.ts');
const { statedDocument } = await import('../server/exec/statedFacts.ts');
const { applyEdits, around, leftovers, provenFacts } = await import('../server/exec/finalEdit.ts');
const { factNote } = await import('../server/exec/factCheck.ts');
const { buildDocumentsPrompt } = await import('../server/harness/prompts.ts');
const { createManualDocumentContext, getDocumentContexts } = await import('../server/docParser.ts');
const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
const { getStoredArtifact } = await import('../server/artifacts.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const upload = (name: string, text: string) => getDocumentContexts([createManualDocumentContext(name, text).docId])[0];
/** 先提议、再确认、最后用半句话改口；前后垫上带时间戳的无关发言，和真实记录一样长 */
const filler = (h: number, n: number) => Array.from({ length: n }, (_, i) =>
  h + ':' + String(i % 60).padStart(2, '0') + ':40\n这里讨论标签打印和追溯的安排，车间和仓库分别确认流程细节，暂时没有新的要求。');
const MEETING = [...filler(0, 60), ...filler(1, 60), ...filler(1, 60),
  '1:12:05\n最早报的是注册用户60并发是40，我们想调到注册用户四十，并发值二十五。',
  '1:13:20\n另外要安排两场操作演练，' + '演练的时候一起讲，'.repeat(60),
  '1:14:10\n再对一遍，注册用户和并发值要不要照这个数来算？',
  '1:14:32\n采购六位，仓储四位，账号可以轮流用，那就先定40、18吧，相差不多，好。',
  '1:15:01\n这一条我散会以后再更新。', ...filler(3, 60), ...filler(3, 60)].join('\n\n');
const FIX = '把上一份 HTML 报告中受影响的图表数据同步更正并重新导出';

const compare = (n: string) => ({ after: 1, spec: { type: 'compare', title: '用户口径', subtitle: '', columns: ['原规划', '定案'], rows: [{ title: '并发', cells: ['40', n] }, { title: '注册', cells: ['60', '40'] }], highlight: '' } });
const saved = () => ({
  title: '平台报告', plan: { format: 'html', visual: true, maxChapters: 2, extras: [] }, structure: 'report', cards: [], reviewed: ['第 1 章按审核意见重写一次', 's0'], doubts: [],
  outline: ['结论', '范围'].map((heading) => ({ heading, focus: 'f', doc: 1, line: 1, cards: [] })),
  sections: [
    { paragraphs: ['原规划注册60、并发40，最终定为注册40、并发18。', '其余要求不变。'], flow: [], takeaway: '按并发18做容量设计', figures: [compare('18')] },
    // 没画过图：局部修改时不应顺手补画
    { paragraphs: ['标签按现有流程打印。'], flow: ['下单', '打印'], takeaway: '范围不变' },
  ],
});

let llm: Server;
let endpoint: ModelEndpointConfig;
let asked: string[] = [];
let answers: string[] = [];
before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    asked.push((JSON.parse(raw).messages as { content: string }[]).map((m) => m.content).join('\n'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answers.shift() ?? '普通回答' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  const port = await new Promise<number>((r) => llm.listen(0, '127.0.0.1', () => r((llm.address() as { port: number }).port)));
  endpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + port + '/v1', contextWindow: 128_000 };
});
after(() => {
  llm.closeAllConnections();
  llm.close();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 会话里已经交付过一份定稿；之后产出的文件按真实规则接续。said 是写作时用户自己说明的情况 */
function chat(said?: string) {
  const doc = upload('会议记录', MEETING);
  const first = '写一份报告，html格式' + (said ? '。' + said : '');
  const draft = { ...saved(), ...(said ? { gist: '并发18', relations: ['[7](L1) 并列 [8](L2)', '[8](L2) 并列 [9](L3)'], cards: [{ id: 7, doc: 2, line: 1, claim: said, quote: said, caveat: '' }] } : {}) };
  const stated = said ? { prompt: first, doc: statedDocument([said]) } : undefined;
  const id = saveFinal({ prompt: first, checkpoint: { docs: [doc], stated, draft: 'chapters-v1\n' + JSON.stringify(draft) } } as never)!;
  const conversationId = 'c' + Math.random();
  const original = taskManager.latestFinal.bind(taskManager);
  const history: { role: 'user' | 'assistant'; content: string }[] = [{ role: 'user', content: '写一份报告，html格式' }, { role: 'assistant', content: '已生成《平台报告》' }];
  let n = 0;
  return async (prompt: string, ...replies: string[]) => {
    const events: StreamEvent[] = [];
    asked = [];
    answers = replies;
    taskManager.latestFinal = (c) => original(c) ?? { id, prompt: '写一份报告，html格式', final: loadFinal(id) };
    try {
      await handleUserMessage({ conversationId, messageId: 'm' + n++, prompt, history: [...history], docIds: [doc.docId], detach: false,
        settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint, native: undefined }, emit: (e) => events.push(e) });
    } finally { taskManager.latestFinal = original; }
    const said = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
    history.push({ role: 'user', content: prompt }, { role: 'assistant', content: said });
    const files = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []));
    return { said, files, calls: asked, events, conversationId, text: () => getStoredArtifact(files[0].artifactId)!.buffer.toString('utf8') };
  };
}
const reply = (o: object) => JSON.stringify({ edits: [], note: '', ...o });
/** 核实结论：默认资料里没谈到 */
const facts = (...list: object[]) => JSON.stringify({ facts: list });
const FINAL = '那就先定40、18吧，相差不多';

it('识别：更正和替换走局部修改；改结构、写新文稿、询问和看板不走', () => {
  for (const yes of [FIX, '修正上一份报告中的数字', '把报告第6章的并发数改成25', '把上一份报告里的40/18替换成40/25', '报告里有错别字，纠正一下'])
    assert.ok(asksFix(yes), yes);
  for (const no of ['加一章案例', '精简一下第二章', '把结论改短一点', '更正数字并重写第二章', '写一份纠正措施报告', '再写一份更正说明', '报告里的数字怎么更正', '把看板里的图替换成柱状图', '备件替换周期是多少', '把第二章改成2000字'])
    assert.ok(!asksFix(no), no);
  assert.ok(asksRevision('加一章案例'));
  assert.ok(asksAboutProduct('为什么你的图里是40/18？审核为什么没有发现？'));
  assert.ok(!asksAboutProduct('再写一份储能行业的报告，需要时配图'));
  assert.ok(confirmsFix('仍按我的要求修改', HELD_MARK + '：……') && !confirmsFix('仍按我的要求修改', '普通回答') && !confirmsFix('那就不改了', HELD_MARK));
});

it('替换：只动点名的文字；找不到、有歧义、图文不一致都报出来', () => {
  const source = saved() as unknown as Extract<Parameters<typeof applyEdits>[0], { sections: unknown }>;
  const both = applyEdits(source, [
    { id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '18', new: '25' }, { id: 'c1.g1.7', old: '18', new: '25' },
  ]);
  assert.deepEqual(both.problems, []);
  assert.equal(both.applied.length, 3);
  assert.deepEqual((both.draft.sections[1]), (saved().sections[1]), '没点名的章节不变');
  assert.equal(source.sections[0].takeaway, '按并发18做容量设计', '不改动原稿');
  // 只改正文、忘了改图：图里的 18 在正文里已经没有了
  assert.match(applyEdits(source, [{ id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '18', new: '25' }]).problems.join(), /第 1 章的图没有和正文改成一致.*18/);
  assert.match(applyEdits(source, [{ id: 'c1.p1', old: '40', new: '45' }]).problems.join(), /有多处/);
  assert.match(applyEdits(source, [{ id: 'c1.p1', old: '并发99', new: '并发1' }]).problems.join(), /找不到/);
  assert.equal(applyEdits(source, [{ id: 'c1.g1.type', old: 'compare', new: 'cycle' }]).applied.length, 0, '图的结构字段不能改');
  const part = applyEdits(source, [{ id: 'c1.end', old: '并发18', new: '并发25' }]);
  assert.deepEqual(leftovers(part.draft, part.applied).map((x) => [x.unit.id, x.old]), [['c1.p1', '18'], ['c1.g1.7', '18']]);
  assert.equal(provenFacts([{ agrees: false, final: '资料里没有这样的一句话' }], [upload('x', MEETING)]).length, 0);
  // 数字是否相符由代码比对，不只听模型的判断
  const judged = (request: string, agrees: boolean) => provenFacts([{ final: FINAL, value: '注册40，并发18', request, agrees }], [upload('x', MEETING)])[0].agrees;
  assert.equal(judged('注册40，并发25', true), false);
  assert.equal(judged('18', false), true);
  assert.equal(provenFacts([{ final: FINAL, value: '18', draft: '并发25', request: '25 更正为 18', agrees: false }], [upload('x', MEETING)])[0].agrees, true);
  // 定论后面只有应答、没有新内容时不算改口
  assert.equal(provenFacts([{ final: FINAL, quotes: [FINAL, '这一条我散会以后再更新'] }], [upload('x', MEETING)]).length, 1);
  assert.equal(provenFacts([{ final: '这一条我散会以后再更新', value: '注册40，并发18', quotes: [FINAL] }], [upload('x', MEETING)])[0].quote, FINAL);
  // 提醒没改的地方时带上前后文字，相同数字说的是哪件事一看就知道
  assert.deepEqual(around('在库 45 套，另有 145 套和 45.5 套；同时须核实领走的这 45 套去了哪里，结论见后面的说明', '45'), ['在库 45 套，另有 145…', '…5 套；同时须核实领走的这 45 套去了哪里，结论见…']);
  // 系统数据的行没有先后：依据取自前面的合计行，也照样算数，不能把模型的反对丢掉
  const table = '合计 on_hand 从大到小：T-31 40；T-32 15\nitems 第1条：lot=T-32；on_hand=15';
  const clash = { quotes: table.split('\n').reverse(), final: table.split('\n')[0], value: 'T-32 在库 15 套', draft: '在库 15 套', request: '把 15 套改成 18 套', agrees: false };
  const world = { ...upload('在库', table), data: { kind: 'world' } } as never;
  assert.deepEqual(provenFacts([clash], [world]).map((x) => x.agrees), [false]);
  // 拿较早的提议来反对，而它自己列出的原句里还有更晚的答复：不采用
  const early = { agrees: false, quotes: ['并发值二十五', '那就先定40、18吧，相差不多'], final: '我们想调到注册用户四十，并发值二十五' };
  assert.equal(provenFacts([early], [upload('x', MEETING)]).length, 0);
});

it('更正后重新导出同一份文件：图文同步，其余不动，不重写章节；之后换格式用改过的版本', async () => {
  const send = chat();
  const done = await send(FIX, facts({ fact: '并发', final: FINAL, value: '25', draftOk: false }), reply({ edits: [
    { id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '并发18', new: '并发25' }] }),
  // 第一次漏了图，代码要求补上
  reply({ edits: [{ id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '并发18', new: '并发25' }, { id: 'c1.g1.7', old: '18', new: '25' }] }));
  assert.equal(done.calls.length, 3, '只有核实、列修改和补改，没有路由、规划和写作');
  assert.match(done.calls[2], /图没有和正文改成一致/);
  assert.ok(done.calls[0].includes('那就先定40、18吧') && done.calls[0].includes('[c1.g1.7] 18'), '核实时带上资料全文和图里的文字');
  assert.ok(!done.calls[1].includes('标签打印') && done.calls[1].includes('核实结论'), '列修改时只给核实结论，不再带资料');
  assert.deepEqual(done.files.map((f) => [f.format, f.title]), [['html', '平台报告']]);
  assert.match(done.text(), /最终定为注册40、并发25[\s\S]*标签按现有流程打印[\s\S]*<text[^>]*>下单<\/text>/);
  assert.doesNotMatch(done.text(), />18<|并发18/);
  assert.match(done.said, /直接修改 3 处，其余内容没有动[\s\S]*第 1 章的图：「18」→「25」/);
  const md = await send('把刚才的报告导出 markdown');
  // 换格式会照旧补画没画过的图，但不重写正文
  assert.ok(md.calls.every((c) => c.includes('章「范围」配图')), md.calls.join());
  assert.match(md.text(), /并发25/);
});

it('资料与要求相反时不改，给出原句；用户确认后照改并注明', async () => {
  const send = chat();
  const held = await send('把上一份报告里的并发18更正为25', facts({ fact: '并发', quotes: ['我们想调到注册用户四十，并发值二十五', FINAL], final: FINAL, value: '18', draftOk: true, request: '25', agrees: false }));
  assert.equal(held.files.length, 0);
  assert.equal(held.calls.length, 1, '核实不通过就不再列修改');
  assert.match(held.said, /这份文稿没有改动[\s\S]*那就先定40、18吧/);
  assert.ok(!held.events.some((e) => e.type === 'error'), '没有出文件不算失败');
  const forced = await send('仍按我的要求修改', reply({ edits: [
    { id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '并发18', new: '并发25' }, { id: 'c1.g1.7', old: '18', new: '25' }] }));
  assert.equal(forced.calls.length, 1);
  assert.ok(forced.calls[0].includes('把上一份报告里的并发18更正为25'), '带上之前的要求');
  assert.match(forced.text(), /并发25/);
  assert.match(forced.said, /之前提示过的不一致仍然存在/);
});

it('更正自己说过的情况：直接照改，说明、原提问和要点一起更新；改系统或文件里的数仍先拦下', async () => {
  const said = '客户口头说并发是18';
  const edits = reply({ edits: [{ id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '并发18', new: '并发25' }, { id: 'c1.g1.7', old: '18', new: '25' }] });
  const send = chat(said);
  // 核实仍拿文件和用户旧话来反对，也不拦
  const done = await send('我之前说错了，把报告里的并发18改成25', JSON.stringify({ changes: [{ n: 1, new: '客户口头说并发是25' }] }),
    facts({ fact: '并发', final: FINAL, value: '18', request: '25', draftOk: true, agrees: false }), edits);
  assert.equal(done.files.length, 1, done.said);
  assert.match(done.said, /你自己先前说明的情况，已按更正更新[\s\S]*客户口头说并发是25/);
  assert.ok(!done.calls[0].includes('[c1.p1]') && done.calls[1].includes('客户口头说并发是25'));
  const final = taskManager.latestFinal(done.conversationId)!.final!;
  assert.equal(final.prompt, '写一份报告，html格式。客户口头说并发是25');
  assert.deepEqual([final.checkpoint.stated!.doc!.fullText, final.checkpoint.stated!.prompt], ['客户口头说并发是25', final.prompt]);
  const notes = JSON.parse(final.checkpoint.draft.slice(12));
  assert.deepEqual([notes.cards[0].quote, notes.gist, notes.relations], ['客户口头说并发是25', undefined, ['[8](L2) 并列 [9](L3)']]);
  // 同时要改文件里的数：整次都不改，说明哪处没问题；确认后两处都改，并保留不一致的提醒
  const mix = chat(said);
  const both = await mix('我之前说错了，并发18改成25；另外注册的40改成45', JSON.stringify({ changes: [{ n: 1, new: '客户口头说并发是25' }] }),
    facts({ fact: '注册', final: FINAL, value: '40', request: '45', draftOk: true, agrees: false }));
  assert.equal(both.files.length, 0);
  assert.match(both.said, /更正没有问题，这次也还没有改：「客户口头说并发是25」/);
  assert.equal(taskManager.latestFinal(both.conversationId)?.final?.checkpoint.stated?.doc?.fullText ?? said, said, '没有出文件就不更新说明');
  const forced = await mix('仍按我的要求修改', JSON.stringify({ changes: [{ n: 1, new: '客户口头说并发是25' }] }), edits);
  assert.equal(forced.files.length, 1, forced.said);
  assert.match(forced.said, /之前提示过的不一致仍然存在/);
  // 模型没认定是更正：与文件相反的照旧拦
  const held = await chat(said)('把上一份报告里的并发18更正为25', '{"changes":[]}', facts({ fact: '并发', final: FINAL, value: '18', request: '25', draftOk: true, agrees: false }));
  assert.equal(held.files.length, 0);
  assert.match(held.said, /这份文稿没有改动/);
  assert.ok(asksFix('我说错了，并发是25，不是18'));
});

it('要求说得含糊、文稿本来就与资料一致时不改，给出依据', async () => {
  const right = await chat()(FIX, facts({ fact: '并发', final: FINAL, value: '18', draftOk: true }));
  assert.equal(right.files.length, 0);
  assert.equal(right.calls.length, 1);
  assert.match(right.said, /没有需要更正的地方[\s\S]*那就先定40、18吧/);
});

it('没找到要改的内容时如实说明，不另写一份文件', async () => {
  const none = await chat()('更正上一份报告里的交付日期', facts(), reply({ note: '文稿里没有交付日期' }));
  assert.equal(none.files.length, 0);
  assert.match(none.said, /没有找到可以直接替换的内容。文稿里没有交付日期/);
});

it('改完后图和正文仍对不上时不交付文件', async () => {
  const text = reply({ edits: [{ id: 'c1.p1', old: '并发18', new: '并发25' }, { id: 'c1.end', old: '并发18', new: '并发25' }] });
  const bad = await chat()(FIX, facts(), text, text);
  assert.equal(bad.files.length, 0);
  assert.match(bad.said, /这份文稿没有改动：改完后图和正文对不上/);
});

it('问答取材：放得下就给全文；只能摘录时，答复连同前面的问题一起给', () => {
  const doc = upload('会议记录', MEETING);
  assert.ok(MEETING.length > 14_000);
  for (const q of ['AI用户和并发用户是多少？有几个口径', '为什么你的图里是40/18？审核为什么没有发现？']) {
    const excerpt = buildDocumentsPrompt([doc], q, 'document_qa');
    assert.match(excerpt, /按相关性提取/);
    for (const part of ['并发值二十五', '要不要照这个数来算', '先定40、18吧']) assert.ok(excerpt.includes(part), q + ' 缺少 ' + part);
    assert.doesNotMatch(buildDocumentsPrompt([doc], q, 'document_qa', 60_000), /按相关性提取/);
  }
});

it('追问成品时带上图里的文字和审核记录；交付说明写出真正的问题', async () => {
  const send = chat();
  const asked1 = await send('为什么你的图里是40/18？审核为什么没有发现？');
  assert.ok(asked1.calls.some((c) => c.includes('本章的图：用户口径') && c.includes('第 1 章按审核意见重写一次') && c.includes('不要顺着质疑编造')));
  assert.doesNotMatch(finalText(loadFinal(saveFinal({ prompt: 'p', checkpoint: { docs: [], draft: 'chapters-v1\n' + JSON.stringify(saved()) } } as never)!)!), /审核记录/);
  const note = factNote({ chapter: 5, type: 'conflict', evidence: '', next: '', fix: '数据库选型没有前后不一致', text: '凡是最终版与中间口头版本不一致的（尤其平台用户规模以注册40/并发18为准、数据库选型），一律以最终版为准' });
  assert.match(note, /数据库选型），一律以最终版为准」（问题在于：数据库选型没有前后不一致）/);
});
