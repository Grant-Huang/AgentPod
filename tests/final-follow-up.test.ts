/**
 * 后续追问沿用定稿：识别规则，以及经真实入口 handleUserMessage 走完“写作 → 换格式 → 改内容 → 提问”。
 * 模型是本地假服务，工作簿是真实 sql.js；不验证真实模型改稿的质量。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import type { ModelEndpointConfig, StreamEvent } from '../src/shared/types.ts';
import { groundingReply } from './grounding-fake.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finalfollow-'));
process.chdir(dir);
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
process.env.AGENTPOD_TASKS_FILE = '';

const { asksInFinal, asksRevision, confirmsFix, continuesFinal, continuesFix, exportFormats, followsFinal, LEFT_MARK, loadFinal, onlyAddsChapter, refersToFinal, saveFinal } = await import('../server/exec/finalDraft.ts');
const { reusableDraft } = await import('../server/exec/reuse.ts');
const { initAttachmentStore } = await import('../server/attachmentStore.ts');
const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
const { getStoredArtifact } = await import('../server/artifacts.ts');
const { createSampleWorkbook } = await import('../server/excelToSql.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const book = await createSampleWorkbook('ecommerce');
const table = book.tables[0].tableName;
const FIRST = '根据表格写一份深度报告，约2000字，html格式';
let llm: Server;
let endpoint: ModelEndpointConfig;
let asked: string[] = [];
before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const messages = JSON.parse(raw).messages as { content: string }[];
    const text = messages.at(-1)!.content ?? '';
    asked.push(messages.map((m) => m.content).join('\n'));
    // 编号写成字符串、行号写成范围、标题带“大纲”，都是真实模型的写法
    const chapter = (heading: string, extra = '') => '{"heading":"' + heading + '","focus":"f","claim":"c' + heading + '","because":"b","doc":1,"line":"1-12","cards":[1]' + extra + '}';
    const clauses = text.includes('"kind":"fact|ask|write"') ? [...text.matchAll(/^\[(\d+)\] (.*)$/gm)] : undefined;
    const content = clauses ? JSON.stringify({ items: clauses.map(([, n, s]) => ({ n: Number(n), kind: /退了/.test(s) ? 'fact' : 'write' })) }) :
      groundingReply(text) ?? (text.includes('{"queries":[{"purpose"') ? JSON.stringify({ queries: [{ purpose: '各区域订单', sql: 'SELECT region AS 区域, COUNT(*) AS 订单数 FROM "' + table + '" GROUP BY region' }] })
      : text.includes('压缩成演示页') ? '{"pages":[{"title":"要点","points":["现状有数"]}]}'
      : text.includes('"alternatives"') ? '{"audience":"管理层","purpose":"决策","thesis":"主线","thread":"","alternatives":[]}'
      : text.includes('通读以上全文') ? '{"gist":"主线"}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '来源说明', quote: text.split('\n').find((l) => l.startsWith('来源：'))?.slice(0, 40) ?? '', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('{"problems"') ? '{"problems":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}'
      : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('只列大纲') ? '{"title":"订单报告大纲","outline":[' + (text.includes('只规划新加的这一章') ? [chapter('案例' + (text.match(/^旧章 \d/gm)!.length - 1 || ''))] : text.includes('加一章案例')
        ? [chapter('现状', ',"reuse":"1"'), chapter('要求', ',"reuse":"2"'), chapter('案例')] : [chapter('现状'), chapter('要求')]).join(',') + ']}'
      : /只写第 \d 章/.test(text) ? (text.includes('只写第 1 章') ? '初稿现状正文' : text.includes('只写第 2 章') ? '初稿要求正文' : '新增案例正文' + (/只写第 ([4-9]) 章/.exec(text)?.[1] ?? '')) + '[资料1]。\n\n> 结论：如此[资料1]。'
      : text.startsWith('那就这样处理') || text.startsWith('帮我把它弄好') ? '报告已经改好并重新导出，共改 3 处。（后台执行中，你可以继续提问）' : '普通回答');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  const port = await new Promise<number>((r) => llm.listen(0, '127.0.0.1', () => r((llm.address() as { port: number }).port)));
  endpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + port + '/v1' };
});
after(() => {
  llm.closeAllConnections();
  llm.close();
  initAttachmentStore('');
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { asked = []; });

/** 一个会话：依次发消息，历史按真实客户端的样子累积 */
function chat() {
  const conversationId = 'c' + Math.random();
  const history: { role: 'user' | 'assistant'; content: string }[] = [];
  let n = 0;
  return async (prompt: string, over: { enterpriseAssets?: 'none' } = {}) => {
    const events: StreamEvent[] = [];
    asked = [];
    await handleUserMessage({ conversationId, messageId: 'm' + n++, prompt, history: [...history], workbookId: book.workbookId, docIds: [], detach: false,
      settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint, native: undefined }, emit: (e) => events.push(e), ...over });
    const said = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
    history.push({ role: 'user', content: prompt }, { role: 'assistant', content: said || '（文件）' });
    const files = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []));
    return { events, said, files, calls: asked, text: (i = 0) => getStoredArtifact(files[i].artifactId)!.buffer.toString('utf8') };
  };
}

it('识别：只换格式、改内容、接着做、提到文稿；另有话题或在询问的不算', () => {
  const exports: [string, string][] = [
    ['再给我一份 PPT', 'pptx'], ['把刚才的报告导出成 Word 和 Excel', 'docx,xlsx'], ['能转成 markdown 吗？', 'markdown'], ['也来一份word版，谢谢', 'docx'], ['换成 PPT', 'pptx'],
    ['再做一份10页的PPT', ''], ['PPT 和 Word 有什么区别', ''], ['不要 PPT', ''], ['把表格导出成 Excel', ''], ['把附件转成 word', ''], ['再写一份储能行业的报告，html格式', ''],
  ];
  for (const [prompt, want] of exports) assert.equal(exportFormats(prompt).join(','), want, prompt);
  for (const yes of ['加一章案例', '第二章太长，精简一下第二章', '把结论改短一点']) assert.ok(asksRevision(yes), yes);
  for (const no of ['第二章讲了什么', '第二章需要修改吗', '这份报告怎么修改', '把第二章扩写到2000字', '各区域销售额']) assert.ok(!asksRevision(no), no);
  assert.ok(continuesFinal('再做一份10页的PPT'));
  assert.ok(!continuesFinal('再做一份关于储能的PPT'));
  assert.ok(refersToFinal('第二章讲了什么') && !refersToFinal('各区域销售额是多少'));
});

it('只说“报告里”也指刚交付的那份；说的是别的报告、写新报告或贴来的内容不算', () => {
  const title = '批次 T-9 影响范围报告';
  for (const yes of ['把报告里每个批次的在库件数列成一张表，直接在这里回答', '报告里 T-31 用了多少件', '报告中的结论是什么', '报告说先隔离多少', '请按报告的数据算一下占比', '根据报告，哪些客户要通知？',
    '影响范围报告里有几个批次', '为什么文章里说要先盘点', '你写的报告提到几家客户', '报告结论是什么', '报告有没有写风险', '《批次 T-9 影响范围报告》里有几个批次'])
    assert.ok(asksInFinal(yes, title), yes);
  for (const no of ['上个月的质量报告里写了什么', '供应商的检测报告中合格率是多少', '写一份周报，报告里要有产量', '各批次在库多少', '报告怎么写才好', '今天要报告几次', '审计报告的格式是什么', '看下面的内容，报告里 ' + '长'.repeat(400)])
    assert.ok(!asksInFinal(no, title), no);
  assert.ok(followsFinal(FIRST, [FIRST, '报告里现状有几单']), '问完报告内容仍接着同一份');
});

it('没改成的修改、确认和追问之后仍接着同一份文稿；换过话题就不接', () => {
  const chain = [FIRST, '把报告里的 7 件改成 9 件', '仍按我的要求修改', '好的，谢谢'];
  for (let n = 1; n <= chain.length; n++) assert.ok(followsFinal(FIRST, chain.slice(0, n)), String(n));
  assert.ok(followsFinal('原提问\n补充：加一章案例', [FIRST, '加一章案例', '第二章讲了什么']));
  assert.ok(!followsFinal(FIRST, [FIRST, '各区域有多少订单']));
  assert.ok(!followsFinal(FIRST, [FIRST, '各区域有多少订单', '把报告里的 7 件改成 9 件']));
  assert.ok(!followsFinal(FIRST, []));
  // 改完提示别处还有旧数字：说把剩下的也改掉，就接着改；但不算看过冲突原文后的确认，仍要核对
  const left = '已修改 2 处。' + LEFT_MARK + '，请看是不是同一件事：封面「7」。';
  for (const x of ['剩下的也改掉', '那几处一起改', '仍按我的要求修改']) assert.ok(continuesFix(x, left) && !confirmsFix(x, left), x);
  assert.ok(!continuesFix('其余的不用改', left) && !continuesFix('剩下的也改掉', '普通回答'));
});

it('加一章并补充新事实：旧章节照搬，不重新通读，新说明列进资料', async () => {
  const send = chat();
  await send(FIRST);
  const next = await send('加一章案例，东区昨天退了 3 单。');
  assert.match(next.text(), /初稿现状正文[\s\S]*初稿要求正文[\s\S]*新增案例正文/);
  assert.ok(!next.calls.some((c) => /只写第 [12] 章/.test(c)), '旧章节不重写');
  assert.ok(!next.calls.some((c) => c.includes('通读下面这一段原文')), '不重新通读');
  assert.ok(!next.calls.some((c) => c.includes('这是按追问重新规划') || c.includes('按审核意见修改大纲')), '旧章节由代码照搬，不让模型重列大纲');
  assert.match(next.said, /一字未改/);
  assert.ok(next.calls.some((c) => c.includes('只列大纲') && c.includes('东区昨天退了 3 单')), '新说明成为要点');
});

it('连着加几章，超过原定章数后仍能换格式', async () => {
  const send = chat();
  await send(FIRST);
  for (let n = 3; n <= 6; n++) assert.match((await send('加一章案例' + n)).said, new RegExp('共 ' + n + ' 章'));
  const word = await send('再给我一份 Word');
  assert.equal(word.files.length, 1, word.said);
});

it('只加一章才固定旧章节；同时要改别处、加几章或在询问时不固定', () => {
  for (const x of ['加一章案例', '加一章讲退货：客户昨天退了 3 单。', '在报告最后补充一章风险', '新增章节：设备停机', '再写一章总结']) assert.ok(onlyAddsChapter(x), x);
  for (const x of ['加一章案例，把第一章改短', '加两章案例', '重写第二章', '要不要加一章？', '不要加章节', '补充一下第二节的数据']) assert.ok(!onlyAddsChapter(x), x);
  // 旧稿没写完时，照搬会漏掉没写的章
  const at = (sections: unknown[]) => JSON.parse(reusableDraft({ docs: [], draft: 'chapters-v1\n' + JSON.stringify({ outline: [{}, {}], sections }) }, { docs: [] })!.slice(12)).previous;
  assert.equal(at([{}, {}]).complete, true);
  assert.equal(at([{}]).complete, false);
});

it('没有执行却说改好了、后台执行中：这些话不会到用户面前', async () => {
  const send = chat();
  // 经 Direct 和 Native：模型两次都这么说，没有任何文件
  const fake = await send('帮我把它弄好，改一改');
  assert.equal(fake.files.length, 0);
  assert.doesNotMatch(fake.said, /已经改好|重新导出，共/);
  assert.match(fake.said, /没有生成或修改任何文件/);
});

it('换格式直接用定稿：不重新取材和写作，可以连续换，隔了别的提问要点明', async () => {
  const send = chat();
  const first = await send(FIRST);
  assert.match(first.text(), /初稿现状正文/);
  const ppt = await send('再给我一份 PPT 和 Excel');
  assert.deepEqual(ppt.files.map((f) => [f.format, f.title]), [['pptx', '订单报告'], ['xlsx', '订单报告']]);
  assert.match(ppt.said, /我会用刚才《订单报告》的定稿生成 PPT、Excel 版[\s\S]*正文没有改动/);
  // 只为演示页调用模型，没有路由、取材、写作和审核
  assert.ok(ppt.calls.length === 2 && ppt.calls.every((c) => c.includes('压缩成演示页')), String(ppt.calls.length));
  const md = await send('再来一份 markdown');
  assert.match(md.text(), /初稿现状正文\[1\][\s\S]*初稿要求正文[\s\S]*## 参考来源/);
  assert.equal(md.calls.length, 0);
  await send('各区域有多少订单');
  assert.equal((await send('导出 word')).files.some((f) => f.title === '订单报告'), false);
  assert.equal((await send('把刚才的报告导出 word')).files[0]?.format, 'docx');
});

it('改内容时没动到的章节原样沿用，之后换格式用改过的版本', async () => {
  const send = chat();
  await send(FIRST);
  const next = await send('加一章案例');
  assert.match(next.text(), /初稿现状正文[\s\S]*初稿要求正文[\s\S]*新增案例正文/);
  assert.match(next.said, /第 1、2 章沿用上一版原文/);
  assert.ok(!next.calls.some((c) => /只写第 [12] 章/.test(c)), '旧章节不重写');
  assert.ok(!next.calls.some((c) => c.includes('{"queries":[{"purpose"')), '不重新取数');
  assert.match((await send('再给我一份 markdown')).text(), /新增案例正文/);
});

it('问到文稿内容时带上定稿全文；换主线接回原提问；不使用企业资产时不沿用', async () => {
  const send = chat();
  await send(FIRST);
  assert.ok((await send('第二章讲了什么')).calls.some((c) => c.includes('初稿要求正文')));
  // 没说“刚才的”，中间还换过话题：仍要把报告给模型，不能让它凭空写数字
  await send('各区域有多少订单');
  assert.ok((await send('把报告里各章的要点列成一张表，直接在这里回答')).calls.some((c) => c.includes('初稿要求正文')));
  await send('再给我一份 markdown');
  const isolated = await send('再给我一份 PPT', { enterpriseAssets: 'none' });
  assert.equal(isolated.files.some((f) => f.title === '订单报告'), false);
  await send('把刚才的报告导出 markdown');
  assert.equal((await send('换主线：面向一线')).files[0]?.format, 'html');
});

it('定稿存盘后重启可用；含业务系统数据的不存盘，失效时说明', async () => {
  initAttachmentStore(path.join(dir, 'store'));
  const draft = 'chapters-v1\n' + JSON.stringify({ title: 'T', plan: {}, outline: [{ heading: 'a' }], sections: [{ paragraphs: ['x'], takeaway: '' }] });
  const input = (kind?: 'world') => ({ prompt: 'p', checkpoint: { docs: [], draft, ...(kind ? { materials: { docs: [{ data: { kind, about: '' } }] } } : {}) } }) as never;
  const kept = saveFinal(input())!;
  const secret = saveFinal(input('world'))!;
  const files = fs.readdirSync(path.join(dir, 'store'));
  assert.ok(files.includes(kept + '.final.json') && !files.includes(secret + '.final.json'));
  assert.equal(saveFinal({ prompt: 'p', checkpoint: { docs: [], draft: draft.replace('"sections":[{', '"sections":[{},{') } } as never), undefined);
  // 挤出内存缓存，相当于重启
  for (let i = 0; i < 20; i++) saveFinal(input('world'));
  assert.equal(loadFinal(kept)?.title, 'T');
  assert.equal(loadFinal(secret), undefined);

  const send = chat();
  await send(FIRST);
  const original = taskManager.latestFinal.bind(taskManager);
  taskManager.latestFinal = (id) => { const x = original(id); return x && { ...x, final: undefined }; };
  try {
    const gone = await send('再给我一份 PPT');
    assert.equal(gone.files.length, 0);
    assert.match(gone.said, /定稿已经失效/);
    const lost = await send('报告里现状有几单');
    assert.match(lost.said, /定稿已经失效/);
    assert.doesNotMatch((await send('上面那台设备停了多久')).said, /定稿已经失效/, '没提到报告的照常回答');
    assert.equal(lost.calls.length, 0, '报告不在了就如实说，不让模型猜');
  } finally {
    taskManager.latestFinal = original;
  }
});
