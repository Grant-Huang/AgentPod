/**
 * 联网取材写报告：识别、取材、两道审核、引用与失败处理。
 * 模型和 Tavily 都用本地假服务，不验证真实写作质量和真实检索结果。
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, it } from 'node:test';
import { citationIndex, normalizeCitations, referencesHtml, referencesMarkdown } from '../server/exec/citations.ts';
import { documentOutput, wantsWebSources, MATERIAL_CAPS, writingPlan } from '../server/exec/documentPlan.ts';
import { normalizeQuote } from '../server/exec/sourceFidelity.ts';
import { renderChapters } from '../server/exec/chapterWriter.ts';
import { reusableDraft } from '../server/exec/reuse.ts';
import { buildAck } from '../server/exec/router.ts';
import { NativeRunner } from '../server/exec/runners.ts';
import { matchSourceWriting, SOURCE_WRITING_DAG_ID } from '../server/exec/sourceDag.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { cleanPage } from '../server/exec/webMaterials.ts';
import { reusableMaterials } from '../server/exec/materials.ts';
import { createManualDocumentContext } from '../server/docParser.ts';
import { getStoredArtifact } from '../server/artifacts.ts';
import { selectToolsForWorkflow } from '../server/harness.ts';
import { FOLLOW_UP_MARK } from '../src/shared/followUpMerge.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent, type UploadedDocumentContext } from '../src/shared/types.ts';

const prompt = '在网上搜集固态电池的材料，汇集到素材源，然后写一份报告，html格式，约2000字';

let llm: Server;
let tavily: Server;
let calls: { model: string; text: string }[] = [];
let searches: Record<string, unknown>[] = [];
/** ok：正常；empty：零结果；down：接口报错；partial：第一个检索词报错 */
let mode: 'ok' | 'empty' | 'down' | 'partial' = 'ok';
let endpoint: (id: string) => ModelEndpointConfig;
const saved = { key: process.env.TAVILY_API_KEY, url: process.env.TAVILY_BASE_URL };

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)));
const readBody = async (req: AsyncIterable<unknown>) => { let raw = ''; for await (const c of req) raw += c; return JSON.parse(raw); };

before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    const body = await readBody(req);
    const text = body.messages.at(-1).content as string;
    calls.push({ model: body.model, text });
    const chapter = /只写第 (\d+) 章/.exec(text)?.[1];
    const reply =
      text.includes('{"queries"') ? '{"queries":["固态电池 量产 进展","固态电池 成本 争议"]}'
      : text.includes('"alternatives"') ? '{"audience":"管理层","purpose":"决策","thesis":"量产取决于成本","thread":"","alternatives":[]}'
      : text.includes('通读以上全文') ? '{"gist":"量产取决于成本"}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '量产时间', quote: '试产线已经启动', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('{"problems"') ? '{"problems":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}'
      : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('这一章实际得出的结论') ? '{"chapters":[{"n":1,"claim":"a","from":"无","points":["x"]},{"n":2,"claim":"b","from":"无","points":["y"]}]}'
      : text.includes('只列大纲') ? '{"title":"固态电池报告","outline":[{"heading":"进展","focus":"到哪一步","claim":"已试产","doc":1,"line":1,"cards":[1]},{"heading":"成本","focus":"贵在哪","claim":"成本是关键","because":"已试产","doc":2,"line":1,"cards":[2]}]}'
      : chapter === '1' ? '试产线在去年启动【资料 2】，另有说法不可考[资料99]。\n\n> 结论：已经试产。'
      : '成本仍然偏高[资料1、资料2]。\n\n> 结论：成本是关键[资料1]。';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  tavily = createServer(async (req, res) => {
    const body = await readBody(req);
    searches.push(body);
    if (mode === 'down' || (mode === 'partial' && String(body.query).includes('量产'))) { res.writeHead(400); res.end('bad'); return; }
    const page = (id: string, extra = {}) => ({ title: '网页' + id, url: 'https://site-' + id + '.com/p?utm_source=x', content: '片段', raw_content: '![图](http://i.png)\n- [导航](http://n)\n试产线已经启动，来源' + id, score: 0.9, published_date: '2026-11-0' + id, ...extra });
    const results = mode === 'empty' ? [] : String(body.query).includes('成本')
      ? [page('1'), page('3', { raw_content: null, content: '试产线已经启动，只有片段' }), page('4', { url: 'javascript:alert(1)' })]
      : [page('1'), page('2')];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results }));
  });
  const [a, b] = await Promise.all([listen(llm), listen(tavily)]);
  endpoint = (modelId) => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + a + '/v1' });
  process.env.TAVILY_API_KEY = 'tvly-test';
  process.env.TAVILY_BASE_URL = 'http://127.0.0.1:' + b;
});
after(() => {
  for (const s of [llm, tavily]) { s.closeAllConnections(); s.close(); }
  for (const [k, v] of [['TAVILY_API_KEY', saved.key], ['TAVILY_BASE_URL', saved.url]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
beforeEach(() => { calls = []; searches = []; mode = 'ok'; });

async function run(text: string, docIds: string[] = [], history: { role: 'user' | 'assistant'; content: string }[] = []) {
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong') };
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({
    conversationId: 'web' + Math.random(), messageId: 'm', tier: 'native', prompt: text,
    input: { prompt: text, settings, docIds, history },
  });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  const artifact = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []))[0];
  return {
    task, events, manager,
    file: artifact ? getStoredArtifact(artifact.artifactId)!.buffer.toString('utf8') : '',
    said: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    steps: events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : [])),
  };
}

it('识别联网取材：否定说法和“搜索引擎”这类主题不算', () => {
  for (const yes of [prompt, '联网搜索固态电池，写一份报告', '请搜索相关资料后写综述', '去网上找些案例写文章', '上网查一下再写报告', '搜索固态电池最新进展并生成报告', '分别在网上找正反两方的资料'])
    assert.ok(wantsWebSources(yes), yes);
  for (const no of ['不要联网搜索，写一份报告', '不需要上网查资料', '写一份搜索引擎市场的报告', '写一份设备联网改造报告', '根据附件整理讲稿', '不用去网上找资料', '写一份互联网信息安全报告', '写一份研究互联网行业的报告', '别上网查'])
    assert.ok(!wantsWebSources(no), no);
});

it('没写格式的联网报告按 Markdown 交付；只问问题的不算', () => {
  assert.equal(documentOutput('在网上搜集材料，然后写一份行业报告'), 'markdown');
  assert.equal(documentOutput('在网上搜集材料，然后写一份行业报告，word格式'), 'word');
  assert.equal(documentOutput('联网搜索固态电池的最新进展'), undefined);
  assert.equal(documentOutput('联网搜索资料，先不写报告'), undefined);
  assert.equal(documentOutput('写一份行业报告'), undefined);
});

it('没有附件的联网报告也进入带两道审核的流程，很短的不进', () => {
  const match = matchSourceWriting({ prompt, docs: [], tables: 0 });
  assert.equal(match?.dag.id, SOURCE_WRITING_DAG_ID);
  assert.equal(match?.plan.audit, MATERIAL_CAPS.web.chars);
  assert.equal(writingPlan('联网搜索固态电池，写一份500字报告，html格式', [], 0), undefined);
  // 不走分章写作时仍要有搜索工具
  assert.ok(selectToolsForWorkflow('artifact_creation', [], false, '联网搜索固态电池，写一份500字报告，html格式').includes('web_search'));
  assert.ok(!selectToolsForWorkflow('artifact_creation', [], false, '写一份报告，html格式').includes('web_search'));
  assert.match(buildAck('native', prompt, false, undefined, { docs: [], tables: 0, sourceWriting: true }), /从网上搜集资料，梳理报告大纲/);
});

it('从任务入口：取材 → 大纲审核 → 分章审核 → 带来源的成稿', async () => {
  const r = await run(prompt);
  assert.equal(r.task.state, 'completed', r.task.error);
  // 取正文和发布日期；两个检索方向各一次
  assert.equal(searches.length, 2);
  assert.ok(searches.every((s) => s.include_raw_content === 'markdown' && s.include_published_date === true));
  // 去重、丢掉非 http 链接，正文缺失时用片段
  const sources = r.events.flatMap((e) => (e.type === 'sources' ? [e.items] : [])).at(-1)!;
  assert.deepEqual(sources.map((s) => [s.index, s.domain]), [[1, 'site-1.com'], [2, 'site-2.com'], [3, 'site-3.com']]);
  for (const name of ['规划检索方向', '规划创作大纲', '审核大纲', '撰写第 1 章', '审核第 1 章', '审核全篇衔接'])
    assert.ok(r.steps.some((s) => s.startsWith(name)), '缺少：' + name + '\n' + r.steps.join('\n'));
  assert.ok(calls.some((c) => c.model === 'strong' && c.text.includes('对照原文检查大纲')));
  assert.match(calls.find((c) => c.text.includes('通读下面这一段原文'))!.text, /外文不要翻译/);
  const review = calls.find((c) => c.text.includes('对照原文检查这一章'))!.text;
  assert.match(review, /核对 \[资料N\] 标注/);
  assert.match(review, /资料 1 网页1（网页，site-1\.com，发布 2026-11-01）/);
  // 编号按首次出现重排，不存在的编号去掉，链接指向原网页
  assert.match(r.file, /去年启动<a class="cite" href="#ref-1">\[1\]<\/a>，另有说法不可考。/);
  assert.match(r.file, /偏高<a class="cite" href="#ref-2">\[2\]<\/a><a class="cite" href="#ref-1">\[1\]<\/a>/);
  assert.match(r.file, /<li id="ref-1"><a href="https:\/\/site-2\.com/);
  assert.doesNotMatch(r.file, /资料\s*\d|javascript:|site-3\.com/);
  assert.match(r.said, /依据 3 份网页素材整理/);
});

it('附件与网页混用：附件在前，正文不发给检索词规划', async () => {
  const doc = createManualDocumentContext('内部纪要', '机密产能数字八千。试产线已经启动');
  const r = await run('根据附件并联网搜集资料，写一份报告，html格式，约2000字', [doc.docId]);
  assert.equal(r.task.state, 'completed', r.task.error);
  const planning = calls.find((c) => c.text.includes('{"queries"'))!.text;
  assert.match(planning, /内部纪要/);
  assert.doesNotMatch(planning, /机密产能/);
  assert.match(r.said, /3 份网页素材和 1 份附件/);
  assert.match(r.file, /· 上传的附件/);
});

it('一份材料都没搜到就停止，不凭空写；有附件时改为只依据附件并说明', async () => {
  for (const m of ['empty', 'down'] as const) {
    mode = m;
    calls = [];
    const r = await run(prompt);
    assert.equal(r.task.state, 'failed');
    assert.match(r.task.error ?? '', /没有材料可写/);
    assert.ok(!calls.some((c) => c.text.includes('只列大纲')));
  }
  mode = 'down';
  const doc = createManualDocumentContext('纪要', '试产线已经启动\n试产线已经启动，第二条');
  const r = await run('根据附件并联网搜集资料，写一份深度报告，html格式，约2000字', [doc.docId]);
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.match(r.said, /联网取材失败，本文只依据附件/);
});

it('部分检索失败时继续，并写进交付说明', async () => {
  mode = 'partial';
  const r = await run(prompt);
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.match(r.said, /1\/2 个检索方向失败/);
});

it('换主线沿用上次的素材，不重新搜索', async () => {
  await run(prompt);
  searches = [];
  const r = await run(prompt + '\n换主线：面向投资人');
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.equal(searches.length, 0);
});

it('追问重做：沿用未过期的素材；要求新资料或再搜时重新取材', () => {
  const page = { docId: 'web_1', fullText: 'a', uploadedAt: new Date().toISOString(), web: { url: 'https://a.com' } } as UploadedDocumentContext;
  const web = { docs: [page], notes: [], kinds: ['web' as const], scope: '', reads: [] };
  const ask = (s: string) => prompt + '\n' + FOLLOW_UP_MARK + s;
  assert.equal(reusableMaterials(web, ask('听众是工程师')), web);
  assert.equal(reusableMaterials(web, ask('再搜一下国外的')), undefined);
  assert.equal(reusableMaterials(web, ask('联网搜索补充成本数据')), undefined);
  assert.equal(reusableMaterials(web, ask('听众是工程师'), Date.now() + 3_600_000), undefined);
  // 素材变了，旧要点不能沿用
  const draft = 'chapters-v1\n{"cards":[]}';
  assert.ok(reusableDraft({ docs: [], materials: web, draft }, { docs: [], materials: web }));
  assert.equal(reusableDraft({ docs: [], materials: web, draft }, { docs: [] }), undefined);
});

it('连字符写法不同仍能对上原句', () => {
  assert.equal(normalizeQuote('solid\u2011state – 2020—2024'), normalizeQuote('solid-state - 2020-2024'));
});

it('引用写法统一，来源列表转义', () => {
  assert.equal(normalizeCitations('甲（资料1，3）乙【资料 2】丙[资料9]丁[2]', 3), '甲[资料1][资料3]乙[资料2]丙丁[2]');
  assert.equal(normalizeCitations('正如资料 2所述，收集资料3份，见资料8', 3), '正如[资料2]所述，收集资料3份，见资料8');
  assert.equal(cleanPage('![a](b)\n* [首页](/)\n正文 [链接](x)\n\n\n\n尾'), '正文 [链接](x)\n\n尾');
  const doc = { fileName: '<b>[标题]', uploadedAt: '2026-12-23T00:00:00Z', web: { url: 'https://a.com/x_(y)?q="1"', domain: 'a.com' } } as UploadedDocumentContext;
  assert.doesNotMatch(referencesHtml([doc]), /<b>|q="1"/);
  assert.match(referencesMarkdown([doc]), /x_%28y%29/);
  const cites = citationIndex([doc]);
  assert.equal(cites.renumber('a[资料1]b[资料7]', (k) => '[' + k + ']'), 'a[1]b');
  const md = renderChapters(
    { title: 'T', cards: [], outline: [{ heading: 'H', focus: '', doc: 1, line: 1, cards: [] }], sections: [{ paragraphs: ['正文[资料1]'], flow: [], takeaway: '' }] } as never,
    { format: 'markdown' } as never, [doc]);
  assert.match(md, /正文\[1\][\s\S]*## 参考来源\n\n1\. /);
});
