/**
 * 工作簿、业务系统、知识库作为写作素材：识别、取材、混合来源、限制说明与沿用。
 * 世界用真实的 stdio 假服务，工作簿是真实 sql.js；模型和 Tavily 是本地假服务。不验证真实 MOM-MCP 和写作质量。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import type { KnowledgeRule } from '../src/shared/knowledgeRules.ts';
import type { ModelEndpointConfig, StreamEvent } from '../src/shared/types.ts';
import { groundingReply } from './grounding-fake.ts';

const FIND = 'mes.work_order.find';
const DELAY = 'mes.work_order.read_delay';
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'datamaterials-'));
process.chdir(dir);
// sql.js 按 cwd 找 wasm 文件
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a' } }] }));
const saved = { key: process.env.TAVILY_API_KEY, url: process.env.TAVILY_BASE_URL, knowledge: process.env.AGENTPOD_KNOWLEDGE_FILE };
process.env.AGENTPOD_KNOWLEDGE_FILE = path.join(dir, 'knowledge.json');

const { documentOutput, wantedSources, writingPlan } = await import('../server/exec/documentPlan.ts');
const { knowledgeMaterial, dataLines } = await import('../server/exec/dataMaterials.ts');
const { matchSourceWriting } = await import('../server/exec/sourceDag.ts');
const { NativeRunner } = await import('../server/exec/runners.ts');
const { TaskManager } = await import('../server/exec/tasks.ts');
const { createSampleWorkbook } = await import('../server/excelToSql.ts');
const { getStoredArtifact } = await import('../server/artifacts.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { parseAnswerCheck } = await import('../server/exec/directAnswer.ts');
const { normalizeCitations } = await import('../server/exec/citations.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const book = await createSampleWorkbook('ecommerce');
const table = book.tables[0].tableName;
const rule = (id: string, extra: Partial<KnowledgeRule> = {}): KnowledgeRule => ({
  id, version: 1, clause: '条款' + id, sourceFragment: '原文' + id, effectiveFrom: '2020-01-01', effectiveTo: null, appliesTo: 'A线', status: 'approved',
  metric: '停机时长', unit: '分钟', threshold: 30, boundary: 'inclusive', approvedBy: '本人', ...extra,
});
const saveRules = (rules: KnowledgeRule[]) => fs.writeFileSync(process.env.AGENTPOD_KNOWLEDGE_FILE!, JSON.stringify({ rules }));

type Message = { role: string; content: string };
let llm: Server;
let tavily: Server;
let calls: { text: string; system: string; messages: Message[] }[] = [];
let searches: string[] = [];
let sql: string[] = [];
let failAt = '';
/** 模型写出的直接回答，以及对它的核对 */
let answer = '';
let answerCheck = '';
/** 提问里含有这段文字的分句，假模型判为事实；'坏' 表示返回不合格的内容 */
let stated = '';
let endpoint: (id: string) => ModelEndpointConfig;
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as { port: number }).port)));
const readBody = async (req: AsyncIterable<unknown>) => { let raw = ''; for await (const c of req) raw += c; return JSON.parse(raw); };

before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    const body = await readBody(req);
    const messages = body.messages as Message[];
    const text = messages.at(-1)!.content ?? '';
    const system = messages[0].content;
    calls.push({ text, system, messages });
    const send = (message: object) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
    };
    if (system.includes('从已连接的业务系统取证')) {
      // 先查引用，再用真实返回的引用读证据；中间夹一次编造的引用
      const step = messages.filter((m) => m.role === 'assistant').length;
      const query = (operation: string, args: object) => ({ name: 'world_query', arguments: JSON.stringify({ world_id: 'mes', operation, arguments_json: JSON.stringify(args) }) });
      const fn = [query(FIND, { order_number: 'WO-1' }), query(DELAY, { reference: 'ref-编造' }), query(DELAY, { reference: 'ref-WO-1' })][step];
      send(fn ? { tool_calls: [{ id: 'c' + step, type: 'function', function: fn }] } : { content: '完成' });
      return;
    }
    if (failAt && text.includes(failAt)) { res.writeHead(400); res.end('bad'); return; }
    // 引文取自本段“来源”行，四种素材都能对上原文
    const line = text.split('\n').find((l) => l.startsWith('来源：'))?.slice(0, 50) ?? '网页正文一句';
    send({ content:
      text.includes('把提问拆成一个个小问题') ? answer : text.includes('下面几句是对提问的直接回答') ? answerCheck : groundingReply(text) ?? (text.includes('{"queries":[{"purpose"') ? JSON.stringify({ queries: (text.includes('执行失败') ? sql.slice(-1) : sql).map((q, i) => ({ purpose: '汇总' + i, sql: q })) })
      : text.includes('已拆成编号的分句') ? (stated === '坏' ? '不是 JSON'
        : JSON.stringify({ items: [...text.matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), kind: m[2].includes(stated) ? 'fact' : 'write' })) }))
      : text.includes('{"queries"') ? '{"queries":["行业停机水平"]}'
      : text.includes('"alternatives"') ? '{"audience":"管理层","purpose":"决策","thesis":"先治停机","thread":"","alternatives":[]}'
      : text.includes('通读以上全文') ? '{"gist":"先治停机"}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '来源说明', quote: line, caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('{"problems"') ? '{"problems":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}'
      : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('只列大纲') ? '{"title":"停机报告","outline":[{"heading":"现状","focus":"数据","claim":"已停机","doc":1,"line":1,"cards":[1]},{"heading":"要求","focus":"条款","claim":"有要求","because":"已停机","doc":1,"line":1,"cards":[1]}]}'
      : (text.includes('只写第 1 章') ? '现状' : '要求') + '数据如此[资料1][资料2][资料3][资料4][资料5]。\n\n> 结论：如此[资料1]。') });
  });
  tavily = createServer(async (req, res) => {
    const body = await readBody(req);
    searches.push(String(body.query));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results: [{ title: '行业网页', url: 'https://site.com/a', content: '片段', raw_content: '网页正文一句', score: 0.9 }] }));
  });
  const [a, b] = await Promise.all([listen(llm), listen(tavily)]);
  endpoint = (modelId) => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + a + '/v1' });
  process.env.TAVILY_API_KEY = 'tvly-test';
  process.env.TAVILY_BASE_URL = 'http://127.0.0.1:' + b;
});
after(async () => {
  for (const s of [llm, tavily]) { s.closeAllConnections(); s.close(); }
  for (const [k, v] of [['TAVILY_API_KEY', saved.key], ['TAVILY_BASE_URL', saved.url], ['AGENTPOD_KNOWLEDGE_FILE', saved.knowledge]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  calls = []; searches = []; failAt = ''; answer = '{"answer":[],"cannot":"没有停机数据"}'; answerCheck = '{}'; stated = '无';
  sql = ['SELECT COUNT(*) AS 条数 FROM "' + table + '"'];
  saveRules([rule('R1')]);
});

async function run(prompt: string, extra: { workbookId?: string; enterpriseAssets?: 'none'; disabledTables?: string[]; file?: string } = {}) {
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong') };
  const manager = new TaskManager({ file: extra.file ?? null, getRunner: () => new NativeRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({
    conversationId: 'data' + Math.random(), messageId: 'm', tier: 'native', prompt,
    input: { prompt, settings, docIds: [], history: [], workbookId: extra.workbookId, enterpriseAssets: extra.enterpriseAssets,
      contextConfig: { customInstructions: '', disabledTables: extra.disabledTables ?? [], tableNotes: {}, historyWindow: 6 } },
  });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  const artifact = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []))[0];
  return {
    task, events, manager,
    file: artifact ? getStoredArtifact(artifact.artifactId)!.buffer.toString('utf8') : '',
    said: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    steps: events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : [])),
    readings: () => calls.filter((c) => c.text.includes('通读下面这一段原文')).map((c) => c.text),
  };
}

it('识别来源：可以多选；主题词、否定说法不算；检索知识库不会发到网上', () => {
  const cases: [string, string[]][] = [
    ['从MES读取停机记录，写一份报告', ['world']],
    ['查一下MOM里的工单，写报告', ['world']],
    ['结合知识库写一份报告', ['knowledge']],
    ['检索知识库里的资料，写一份报告', ['knowledge']],
    ['从MES、知识库和网上搜集资料，写一份报告', ['web', 'world', 'knowledge']],
    ['搜索MES市场的资料，写一份报告', ['web']],
    ['写一份MES选型报告', []],
    ['写一份知识库建设方案报告', []],
    ['写一篇从MES到智能制造的文章', []],
    ['不要查MES，写一份报告', []],
    ['不用参考知识库，写一份报告', []],
  ];
  for (const [prompt, kinds] of cases) assert.deepEqual(wantedSources(prompt), kinds, prompt);
  assert.equal(documentOutput('从MES读取停机记录，写一份报告'), 'markdown');
  assert.equal(documentOutput('从MES读取停机记录'), undefined);
});

it('有表格时：长文、深度或混合来源进评审流程；普通短报告、看板和图表仍走原流程', () => {
  assert.deepEqual(writingPlan('写一份深度报告，html格式', [], 1)?.gather, ['sql']);
  assert.deepEqual(writingPlan('结合知识库写一份报告，html格式', [], 1)?.gather, ['sql', 'knowledge']);
  for (const no of ['写一份报告，html格式', '写一份带图表的深度报告，html格式', '生成深度分析看板，html格式'])
    assert.equal(writingPlan(no, [], 1), undefined, no);
  assert.ok(matchSourceWriting({ prompt: '从MES读取停机记录，写一份报告', docs: [], tables: 0 }));
});

it('四种来源混用：同一套两道审核，素材写明出处、时间和范围', async () => {
  const r = await run('从MES、知识库和网上搜集资料，结合表格写一份报告，html格式，约2000字', { workbookId: book.workbookId });
  assert.equal(r.task.state, 'completed', r.task.error);
  for (const name of ['审核大纲', '核对大纲依据', '核对第 1 章依据']) assert.ok(r.steps.some((s) => s.startsWith(name)), '缺少：' + name);
  assert.match(r.said, /依据 1 份网页素材、1 份表格查询结果、2 份业务系统数据和 1 份知识库条款整理/);
  // 编造的引用被拒，如实写进交付说明
  assert.match(r.said, /业务系统有 1 次读取失败/);
  const read = r.readings();
  const world = read.find((t) => t.includes('late_seconds'))!;
  assert.match(world, /来源：.*plant-a.*只读读取/);
  assert.match(world, /公开范围：/);
  assert.match(world, /时间：.*本机接收/);
  assert.match(world, /不得推断全厂覆盖/);
  assert.match(world, /root_cause：空值/);
  assert.match(read.find((t) => t.includes('只读 SQL 查询'))!, /条数=\d+/);
  assert.match(read.find((t) => t.includes('本机知识库'))!, /条款 R1 第1版/);
  const chapter = calls.find((c) => c.text.includes('只写第 1 章'))!;
  assert.match(chapter.system, /不得说成全部、全厂或总数/);
  assert.match(calls.find((c) => c.text.includes('逐句核对下面稿件'))!.text, /没有现场数据却下合规结论/);
  // 内部来源没有链接，只写出处
  assert.match(r.file, /<li id="ref-1"><a href="https:\/\/site\.com/);
  assert.match(r.file, /表格查询：汇总0 · 工作簿「/);
  assert.match(r.file, /知识库 · 已审核且有效的条款 1 条/);
  // 证据清单：写作前先发一份，成稿后换成带引用编号的；只记出处与指纹
  const manifests = r.events.flatMap((e) => (e.type === 'evidence_manifest' ? [e.manifest] : []));
  assert.deepEqual(manifests.map((m) => m.status), ['drafting', 'delivered']);
  const items = manifests[1].items;
  assert.deepEqual(items.map((x) => x.kind), ['web', 'sql', 'world', 'world', 'knowledge', 'prompt']);
  assert.deepEqual(items.map((x) => x.ref), [1, 2, 3, 4, 5, undefined]);
  const late = items[3];
  assert.match(late.source, /实例 plant-a/);
  assert.match(late.params!, /ref-WO-1/);
  assert.ok(late.times.some((t) => t.startsWith('本机接收')));
  assert.ok(late.checks.some((x) => x.includes('root_cause')), late.checks.join());
  assert.equal(late.preparedBy, 'client');
  assert.ok(late.mappingVersion);
  assert.match(items[1].params!, /^SELECT COUNT/);
  assert.equal(items[5].source, '用户提供，未核对');
  assert.ok(items.every((x) => /^sha256:[0-9a-f]{64}$/.test(x.digest)));
  // 不带业务数据原文
  assert.doesNotMatch(JSON.stringify(manifests), /late_seconds|"rows"|"tables"|fullText/);
  // 任务产出里只留最后一份
  assert.deepEqual(r.task.outputs.filter((o) => o.kind === 'data' && o.name === 'evidence_manifest').length, 1);
  // 内部数据不进检索词规划和搜索
  const planning = calls.find((c) => c.text.includes('{"queries":["检索词"]}'))!.text;
  assert.doesNotMatch(planning + searches.join(), /条款R1|late_seconds|条数/);
});

it('直接回答：核对过的答案写在第一章开头，确认矛盾的句子才去掉，答不了的写在交付说明；没有提问时不做', async () => {
  const ask = '从MES读取工单，写一份报告，html格式，约2000字。';
  answer = JSON.stringify({
    answer: ['工单 WO-1 的停机原因没有记录[资料1]', '共 987654 张工单[资料1]', '工单 WO-404 停机最久[资料1]', '工单 WO-1 停机最久[资料1]'],
    conflicts: [{ n: 2, text: '要求数据如此' }, { n: 2, text: '成稿里没有的一句话' }], cannot: '没有停机时长',
  });
  answerCheck = JSON.stringify({ checks: [{ n: 1, result: 'ok' }, { n: 2, result: 'none' }], contradicted: ['A'] });
  const r = await run(ask + '哪些工单停机最久？');
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.match(r.file, /直接回答：工单 WO-1 的停机原因没有记录/);
  assert.doesNotMatch(r.file, /987654|WO-404/, '资料里没有的数字和编号不采用');
  assert.doesNotMatch(r.file, /停机最久/, '核对没有依据的不采用');
  assert.match(r.said, /使用前请核对\*\*\n- 回答提问[^\n]*提问只回答了一部分：没有停机时长/);

  // 没有一句通过核对：不补，如实说明
  answerCheck = JSON.stringify({ checks: [{ n: 1, result: 'none' }, { n: 2, result: 'none' }] });
  const none = await run(ask + '哪些工单停机最久？');
  assert.doesNotMatch(none.file, /直接回答：/);
  assert.match(none.said, /这份报告没有直接回答提问：没有停机时长/);

  const plain = await run(ask);
  assert.ok(!plain.steps.some((s) => s.startsWith('写出直接回答')));
});

it('直接回答的核对：改正后的句子同样查数字和编号，只去掉确认矛盾的原句', () => {
  const docs = [{ fileName: 'a', fullText: '工单 WO-1 停机 30 分钟' }] as any;
  const found = { sentences: ['WO-1 停机 20 分钟', 'WO-1 停机 30 分钟', 'WO-1 有记录'], conflicts: [{ chapter: 0, text: '甲' }, { chapter: 1, text: '乙' }], cannot: '' };
  const r = parseAnswerCheck({ checks: [{ n: 1, result: 'wrong', new: '「WO-1 停机 30 分钟」' }, { n: 2, result: 'ok' }, { n: 3, result: 'wrong', new: 'WO-9 有记录' }], contradicted: ['成稿B'] }, found, docs);
  assert.deepEqual(r.sentences, ['WO-1 停机 30 分钟。', 'WO-1 停机 30 分钟。']);
  assert.deepEqual(r.conflicts, [{ chapter: 1, text: '乙' }]);
  assert.equal(normalizeCitations('甲[资料1 L5]乙[资料1资料]丙[资料2 L5-7、L9]丁[资料1、资料2]', 2), '甲[资料1]乙[资料1]丙[资料2]丁[资料1][资料2]');
  // 花括号标记写散了：行号去掉，资料编号留下；普通花括号和后面的正文不动
  assert.equal(normalizeCitations('甲{资料1}L3{资料2}L5-7、L9。乙{[资料1]}，2032 年丙{资料1、资料2}L4。{x}L3', 2), '甲[资料1][资料2]。乙[资料1]，2032 年丙[资料1][资料2]。{x}L3');
  // 几个行号只用空格隔开，或连“资料”二字一起抄
  assert.equal(normalizeCitations('甲[资料1资料L4 L5]乙[资料2 L4 L5]丙{资料1}L4 L5。丁[资料1、资料2]', 2), '甲[资料1]乙[资料2]丙[资料1]。丁[资料1][资料2]');
  assert.equal(normalizeCitations('甲[资料2][资料2][资料1]', 2), '甲[资料2][资料1]');
});

it('SQL：写错的语句修一次；停用的表和写语句都不执行', async () => {
  sql = ['SELECT 不存在的列 FROM "' + table + '"', 'SELECT COUNT(*) AS n FROM "' + table + '"'];
  const r = await run('写一份深度报告，html格式，约2000字', { workbookId: book.workbookId });
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.ok(r.steps.includes('修正查询语句'));
  assert.doesNotMatch(r.said, /执行失败/);

  sql = ['DELETE FROM "' + table + '"'];
  const bad = await run('写一份深度报告，html格式，约2000字', { workbookId: book.workbookId });
  assert.equal(bad.task.state, 'failed');
  assert.match(bad.task.error ?? '', /没有材料可写/);

  const other = book.tables[1];
  if (other) {
    sql = ['SELECT * FROM "' + other.tableName + '"', 'SELECT name FROM sqlite_master'];
    const hidden = await run('写一份深度报告，html格式，约2000字', { workbookId: book.workbookId, disabledTables: [other.tableName] });
    assert.equal(hidden.task.state, 'failed');
    assert.ok(hidden.events.some((e) => e.type === 'tool_result' && /已停用的表或系统表/.test(e.error ?? '')));
  }
});

it('知识库只取已审核且有效的条款，冲突时写明', () => {
  saveRules([rule('有效'), rule('候选', { status: 'candidate' }), rule('撤回', { status: 'withdrawn' }), rule('过期', { effectiveTo: '2021-01-01' }), rule('未生效', { effectiveFrom: '2999-01-01' })]);
  const text = knowledgeMaterial()!.fullText;
  assert.match(text, /条款有效/);
  assert.doesNotMatch(text, /候选|撤回|过期|未生效|冲突，不能据此/);
  saveRules([rule('甲'), rule('乙', { threshold: 60 })]);
  assert.match(knowledgeMaterial()!.fullText, /条款 甲 .*与条款 乙 第1版 冲突，不能据此判定/);
  saveRules([rule('候选', { status: 'candidate' })]);
  assert.equal(knowledgeMaterial(), undefined);
});

it('隔离模式不读内部来源；没有别的材料就停止', async () => {
  const r = await run('从MES读取停机记录并结合知识库，写一份报告，html格式，约2000字', { enterpriseAssets: 'none' });
  assert.equal(r.task.state, 'failed');
  assert.match(r.task.error ?? '', /不使用企业资产/);
  assert.ok(!r.events.some((e) => e.type === 'tool_call'));
  assert.ok(!calls.some((c) => c.text.includes('原文R1')));
});

it('某个来源取不到时继续写，并说明没有用到它', async () => {
  saveRules([]);
  const r = await run('从MES读取工单数据并结合知识库，写一份报告，html格式，约2000字', {});
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.match(r.said, /知识库取材失败，本文没有用到这个来源/);
});

it('重试沿用素材；条款撤回后重新取材；业务系统数据不写进任务文件', async () => {
  const file = path.join(dir, 'tasks.json');
  failAt = '只列大纲';
  const r = await run('从MES读取工单数据并结合知识库，写一份报告，html格式，约2000字', { file });
  assert.equal(r.task.state, 'failed');
  r.manager.persistNow();
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).entries[0].input.checkpoint;
  assert.deepEqual(Object.keys(stored), ['docs']);

  const worldCalls = () => calls.filter((c) => c.system.includes('从已连接的业务系统取证')).length;
  const retry = async () => {
    calls = [];
    r.manager.retry(r.task.taskId);
    await r.manager.follow(r.task.taskId, { emit: () => {} });
  };
  await retry();
  assert.equal(worldCalls(), 0);
  saveRules([rule('R1', { status: 'withdrawn' }), rule('R2')]);
  failAt = '';
  await retry();
  assert.equal(r.manager.get(r.task.taskId)!.state, 'completed');
  assert.ok(worldCalls() > 0);
  assert.ok(calls.some((c) => c.text.includes('原文R2')) && !calls.some((c) => c.text.includes('原文R1')));
});

it('任意结构展开成一行一条，空列表写明无记录', () => {
  assert.deepEqual(dataLines({ a: { b: 1 }, rows: [{ x: null, y: 2 }], none: [] }), ['a.b：1', 'rows 第1条：x=空值；y=2', 'none：无记录']);
});

it('资料行号只清理引用内或同行紧随的标记，保留下行产线及业务数字', () => {
  assert.equal(normalizeCitations('甲{资料1 L3、L5}，乙｛资料2 L4｝。', 2), '甲[资料1]，乙[资料2]。');
  assert.equal(normalizeCitations('{资料1}L3，2024 年\n{[资料2]}\nL3 产线', 2), '[资料1]，2024 年\n[资料2]\nL3 产线');
  assert.equal(normalizeCitations('甲{资料9}L5乙{[资料8]}L7。', 2), '甲乙。');
});

it('提问里说明的情况单独列为一份资料：能引用、能核对，写明用户提供；没有说明时不多问模型', async () => {
  stated = '换了主轴';
  const r = await run('从MES读取停机记录，写一份报告，html格式，约2000字。A线上周换了主轴，停机多久？');
  assert.equal(r.task.state, 'completed', r.task.error);
  // 原话由代码直接列成要点，不经模型转述；大纲能看到
  assert.ok(!r.readings().some((x) => x.includes('提问里说明的情况')));
  const outline = calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(outline, /A线上周换了主轴（限定：用户提供，未核对）/);
  // 写作规则随系统指令下发，文末来源写明没有核对过
  assert.ok(calls.some((c) => c.system.includes('据用户说明')));
  assert.match(r.file, /提问里说明的情况 · 用户提供，未核对/);
  assert.match(r.said, /1 份提问里说明的情况（未核对）/);
  const manifest = r.events.flatMap((e) => (e.type === 'evidence_manifest' ? [e.manifest] : [])).at(-1)!;
  assert.deepEqual(manifest.items.filter((x) => x.kind === 'prompt').map((x) => [x.title, x.ref]), [['提问里说明的情况', 3]]);

  calls = [];
  const plain = await run('从MES读取停机记录，写一份报告，html格式，约2000字');
  assert.equal(plain.task.state, 'completed', plain.task.error);
  assert.ok(!calls.some((c) => c.text.includes('已拆成编号的分句') || c.system.includes('据用户说明')));
});

it('提问里说明的情况没能识别时照常写完，并在交付说明里写明', async () => {
  stated = '坏';
  const r = await run('从MES读取停机记录，写一份报告，html格式，约2000字。A线上周换了主轴。');
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.match(r.said, /没能识别提问里说明的情况/);
});
