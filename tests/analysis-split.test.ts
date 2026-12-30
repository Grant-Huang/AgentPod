/**
 * 取数与分析分段：什么时候分、分析那次调用看到什么、停下问人、数字核对、默认不变。
 * 世界是真实的 stdio 假服务，工作簿是真实 sql.js，模型是本地假服务。不验证真实模型的分析质量。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import type { ModelEndpointConfig, SessionContextConfig, StreamEvent } from '../src/shared/types.ts';

const SUMMARY = 'mes.work_order.read_summary';
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analysissplit-'));
process.chdir(dir);
// sql.js 按 cwd 找 wasm 文件
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
const PLAN = path.join(dir, 'plan.json');
const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE],
  env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', EVIDENCE: 'on', EVIDENCE_PLAN: PLAN } }] }));

const { analysisBackground, analysisSources, asksAnalysis } = await import('../server/exec/analysisSplit.ts');
const { normalizeCitations } = await import('../server/exec/citations.ts');
const { CONTINUE, expandContinue } = await import('../server/exec/heldMaterials.ts');
const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { createSampleWorkbook } = await import('../server/excelToSql.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { withDesktopContext } = await import('../src/app/desktopChat.ts');
const { sessionRules } = await import('../src/shared/desktopReadLog.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const book = await createSampleWorkbook('ecommerce');
const table = book.tables[0].tableName;

type Call = { system: string; text: string; tools: number; messages: number };
let llm: Server;
let endpoint: (id: string) => ModelEndpointConfig;
let calls: Call[] = [];
let answers: string[] = [];
let worldIdle = false;
const plan = (value: object) => fs.writeFileSync(PLAN, JSON.stringify(value));
/** 写分析的那几次调用 */
const analyses = () => calls.filter((c) => c.system.includes('你是制造运营分析助手'));

before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const system = String(body.messages[0].content ?? '');
    const text = String(body.messages.at(-1).content ?? '');
    calls.push({ system, text, tools: body.tools?.length ?? 0, messages: body.messages.length });
    const send = (message: object) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
    };
    if (system.includes('从已连接的业务系统取证')) {
      send(!worldIdle && text.startsWith('写作要求') ? { tool_calls: [{ id: 'c' + calls.length, type: 'function', function: { name: 'world_query',
        arguments: JSON.stringify({ world_id: 'mes', operation: SUMMARY, arguments_json: JSON.stringify({ detail: 'summary' }) }) } }] }
        : { content: worldIdle ? '完成' : '{"required":["R1"]}' });
    } else if (system.includes('规划表格查询')) {
      send({ content: JSON.stringify({ queries: [{ purpose: '行数', sql: 'SELECT COUNT(*) AS 行数 FROM "' + table + '"' }] }) });
    } else if (system.includes('你是制造运营分析助手')) send({ content: answers.shift() ?? '停机较多[资料1]。' });
    else send({ content: '原流程的回答' });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  endpoint = (modelId) => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (llm.address() as AddressInfo).port + '/v1' });
});
after(async () => {
  llm.closeAllConnections(); llm.close();
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { calls = []; answers = []; worldIdle = false; plan({}); });

const DESKTOP: SessionContextConfig = { customInstructions: '只用中文', disabledTables: [], tableNotes: {}, historyWindow: 6, desktopWorldIds: ['mes'] };
async function run(prompt: string, extra: { split?: boolean; config?: SessionContextConfig; workbookId?: string; history?: { role: 'user' | 'assistant'; content: string }[] } = {}) {
  const events: StreamEvent[] = [];
  await runHarnessSession({ prompt, history: extra.history ?? [], workbookId: extra.workbookId, contextConfig: extra.config ?? DESKTOP,
    settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong'), splitAnalysis: extra.split ?? true },
    emit: (e) => events.push(e) });
  return {
    said: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    suggestions: events.flatMap((e) => (e.type === 'suggestions' ? e.items : [])),
    manifest: events.flatMap((e) => (e.type === 'evidence_manifest' ? [e.manifest] : [])).at(-1),
    surfaces: events.filter((e) => e.type === 'a2ui_surface').length,
    done: events.filter((e) => e.type === 'done').length,
    errors: events.filter((e) => e.type === 'error').length,
  };
}
const UNCONFIRMED = [{ field: 'items.qty', status: 'unconfirmed' }];

it('只有要求分析原因、给建议、写短报告才分段', () => {
  for (const yes of ['3号线昨天为什么停机这么多', '分析停机原因', '给出改善建议', '写一份停机小结', '怎么提升3号线产能'])
    assert.equal(asksAnalysis(yes), true, yes);
  for (const no of ['3号线现在几台停机', '列出停机记录，不用分析原因', '停机原因代码有哪些', '用柱状图分析停机原因', '各产线产量是多少', '试算加一个人后的产能，给建议'])
    assert.equal(asksAnalysis(no), false, no);
  assert.deepEqual(analysisSources({ prompt: '分析原因', tables: 0, worlds: true, desktop: true }), ['world']);
  assert.deepEqual(analysisSources({ prompt: '俄乌战争的原因', tables: 0, worlds: true, desktop: false }), []);
  assert.deepEqual(analysisSources({ prompt: '分析A产线停机原因', tables: 1, worlds: true, desktop: false }), ['sql', 'world']);
  // 不良率、产量达成在上传的表格里也常见：有表时不能单凭它们去查外部系统
  assert.deepEqual(analysisSources({ prompt: '这张表里的不良率为什么上升', tables: 1, worlds: true, desktop: false }), ['sql']);
  assert.deepEqual(analysisSources({ prompt: '附件里的不良率为什么上升', tables: 0, docs: 1, worlds: true, desktop: false }), []);
  assert.deepEqual(analysisSources({ prompt: '不良率为什么上升', tables: 0, worlds: true, desktop: false }), ['world']);
  assert.deepEqual(analysisSources({ prompt: '联网搜索资料，分析停机原因', tables: 1, worlds: false, desktop: false }), []);
});

it('分析是全新的一次调用：没有工具和取数对话，只有检查过的材料；带引用和证据清单', async () => {
  const history = [{ role: 'user' as const, content: '先看3号线' }, { role: 'assistant' as const, content: '好的' }];
  const r = await run('为什么工单拖期这么多', { history, config: { ...DESKTOP, desktopCanvas: '画布读到 WO-9' } });
  const [only, ...rest] = analyses();
  assert.equal(rest.length, 0);
  assert.deepEqual([only.tools, only.messages], [0, 2]);
  assert.match(only.text, /【资料 1 桌面画布最近读取的数据[^】]*】\n限制：画布上的数据只带了节选[^\n]*\n画布读到 WO-9/);
  assert.match(only.text, /【资料 2 业务系统：/);
  assert.match(only.text, /用户：先看3号线/);
  assert.doesNotMatch(only.text, /listed/);
  // 画布数据只作为材料出现一次，不再混在会话规则里
  assert.match(only.system, /只用中文/);
  assert.doesNotMatch(only.system, /WO-9/);
  assert.match(calls.find((c) => c.system.includes('取证'))!.text, /此前对话[^\n]*\n用户：先看3号线/);
  assert.match(r.said, /停机较多\[1\]。[\s\S]*## 参考来源\n\n1\. 桌面画布/);
  assert.equal(r.manifest?.status, 'delivered');
  assert.deepEqual(r.manifest?.items.map((x) => [x.id, x.ref]), [['desktop_canvas', 1], ['world_1', undefined], ['prompt', undefined]]);
  assert.deepEqual([r.done, r.errors], [1, 0]);
});

it('默认关闭，关闭时走原流程，画布数据仍在会话规则里', async () => {
  const r = await run('为什么工单拖期这么多', { split: false, config: { ...DESKTOP, desktopCanvas: '画布读到 WO-9' } });
  assert.equal(DEFAULT_GATEWAY_SETTINGS.splitAnalysis, undefined);
  assert.equal(analyses().length, 0);
  assert.match(r.said, /原流程的回答/);
  assert.ok(calls.some((c) => c.tools > 0 && c.system.includes('WO-9')));
});

it('开启后，简单查询仍走原流程', async () => {
  await run('现在有几张工单');
  assert.equal(analyses().length, 0);
});

it('关键口径没有核对：停下来问；同意后接着分析，并写明问题', async () => {
  plan({ alignment: UNCONFIRMED });
  const held = await run('分析工单拖期原因');
  assert.equal(analyses().length, 0);
  assert.match(held.said, /分析还没有开始写[\s\S]*items\.qty 的口径没有核对过/);
  assert.deepEqual(held.suggestions, [CONTINUE]);
  const history = [{ role: 'user' as const, content: '分析工单拖期原因' }, { role: 'assistant' as const, content: held.said }];
  const next = await run(expandContinue(CONTINUE, history), { history });
  assert.equal(analyses().length, 1);
  assert.doesNotMatch(analyses()[0].text, /先停下来请您决定|按现有数据继续写/);
  assert.match(next.said, /数据说明[\s\S]*口径需要确认/);
});

it('必需数据取不到：说明原因，不写分析，也不假装完成', async () => {
  plan({ fail: Array(4).fill('WORLD_UNAVAILABLE') });
  const r = await run('分析工单积压原因');
  assert.equal(analyses().length, 0);
  assert.match(r.said, /这次没有做分析[\s\S]*缺少必需数据：读工单汇总/);
  assert.equal(r.done, 1);
});

it('没有相关数据可读：交回原流程', async () => {
  worldIdle = true;
  const r = await run('为什么天空是蓝色的');
  assert.equal(analyses().length, 0);
  assert.match(r.said, /原流程的回答/);
});

it('数字找不到出处：返工一次；仍有就写明', async () => {
  answers = ['拖期率 43.7%[资料1]。', '拖期较多[资料1]。'];
  const fixed = await run('分析工单拖期的影响因素');
  assert.equal(analyses().length, 2);
  assert.match(analyses()[1].text, /找不到：.*43\.7%/);
  // 只拦编造的 43.7；接收时刻的秒数可能碰巧是 43.7xx（如 21:43.730），不能算残留
  assert.doesNotMatch(fixed.said, /43\.7(?!\d)|没有在材料里直接找到/);
  answers = ['拖期率 43.7%[资料1]。', '拖期率 43.7%[资料1]。'];
  assert.match((await run('分析工单拖期的影响因素')).said, /没有在材料里直接找到[^\n]*43\.7%/);
});

it('引用写成范围时展开；照抄查询时间不算没有出处', async () => {
  assert.equal(normalizeCitations('缺少成本[资料1-3]。', 2), '缺少成本[资料1][资料2]。');
  answers = ['查询于 2026 年[资料1-2]。'];
  assert.match((await run('分析工单拖期的影响因素')).said, /查询于 2026 年\[1\]。/);
});

it('路由：开启后，要读数据的分析不交给没有取数工具的 Direct；关闭时不变', async () => {
  process.env.AGENTPOD_PI_ENABLED = '0';
  const route = async (splitAnalysis: boolean) => {
    const events: StreamEvent[] = [];
    await handleUserMessage({ conversationId: 'route' + splitAnalysis, messageId: 'm' + splitAnalysis, detach: false, prompt: '为什么3号线停机这么多', docIds: [], history: [], contextConfig: DESKTOP,
      settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong'), splitAnalysis }, emit: (e: StreamEvent) => events.push(e) });
    return events.flatMap((e) => (e.type === 'direct_route' ? [e.target] : []))[0];
  };
  assert.equal(await route(true), 'native');
  assert.equal(await route(false), 'complete');
});

it('表格：先查询再分析，查询结果照旧附在回答下面', async () => {
  const r = await run('分析销售下滑原因', { workbookId: book.workbookId, config: { ...DESKTOP, desktopWorldIds: undefined } });
  assert.equal(analyses().length, 1);
  assert.match(analyses()[0].text, /表格查询：行数/);
  assert.equal(r.surfaces, 1);
  assert.equal(r.manifest?.items[0].kind, 'sql');
});

it('桌面会话把画布数据单独带上，其他流程看到的会话规则不变', () => {
  const desktop = { name: '停机看板', category: 'x', versions: [], activeVersionId: '' } as never;
  const config = withDesktopContext(desktop, { contextConfig: { ...DESKTOP } } as never, '画布数据').contextConfig!;
  assert.equal(config.desktopCanvas, '画布数据');
  assert.doesNotMatch(config.customInstructions, /画布数据/);
  assert.match(sessionRules(config), /^画布数据\n\n【当前制造运营工作桌面上下文】[\s\S]*只用中文$/);
  assert.equal(sessionRules(undefined), '');
});

it('此前对话不含停下问人的那一轮', () => {
  const h = [{ role: 'user', content: '看3号线' }, { role: 'assistant', content: '好' }, { role: 'user', content: '为什么' }, { role: 'assistant', content: '先停下来' }];
  assert.equal(analysisBackground(h, '为什么'), '用户：看3号线\n助手：好');
});
