/**
 * 工作流取业务系统数据：用同一套取数和检查，材料不够时停下问人，成稿引用编号并回查证据包。
 * 世界是真实的 stdio 假服务，模型是本地假服务。不验证真实模型的规划和写作质量。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import type { DagNodeSpec, DagWorkflowDefinition, ModelEndpointConfig, StreamEvent, UploadedDocumentContext } from '../src/shared/types.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dagmaterials-'));
process.chdir(dir);
const PLAN = path.join(dir, 'plan.json');
const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE],
  env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', EVIDENCE: 'on', EVIDENCE_PLAN: PLAN } }] }));

const { nodeSources } = await import('../server/exec/dagMaterials.ts');
const { CONTINUE, expandContinue } = await import('../server/exec/heldMaterials.ts');
const { executeDagWorkflow, matchDagForPrompt } = await import('../server/dagEngine.ts');
const { getStoredArtifact } = await import('../server/artifacts.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

let llm: Server;
let endpoint: ModelEndpointConfig;
let calls: { system: string; text: string; tools: string[] }[] = [];
let final: object = {};
let runs = 0;
const plan = (value: object) => fs.writeFileSync(PLAN, JSON.stringify(value));
const finals = () => calls.filter((c) => c.system.includes('你是终稿输出节点'));

before(async () => {
  llm = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    const system = String(body.messages?.[0].content ?? '');
    const text = String(body.messages?.at(-1).content ?? '');
    calls.push({ system, text, tools: (body.tools ?? []).map((t: { function: { name: string } }) => t.function.name) });
    const message = system.includes('从已连接的业务系统取证')
      ? text.startsWith('写作要求')
        ? { tool_calls: [{ id: 'c' + calls.length, type: 'function', function: { name: 'world_query',
            arguments: JSON.stringify({ world_id: 'mes', operation: 'mes.work_order.read_summary', arguments_json: JSON.stringify({ detail: 'summary' }) }) } }] }
        : { content: '{"required":["R1"]}' }
      : system.includes('你是终稿输出节点') ? final
        // 每次规划都不同：继续写时仍要能找到上次停下时的材料
        : { content: '规划' + ++runs };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason: 'stop' }] }));
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  endpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + (llm.address() as AddressInfo).port + '/v1' };
});
after(async () => {
  llm.closeAllConnections(); llm.close();
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { calls = []; final = { content: '工单较多[资料1]。' }; plan({}); });

const read = (events: StreamEvent[]) => ({
  said: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
  suggestions: events.flatMap((e) => (e.type === 'suggestions' ? e.items : [])),
  manifest: events.flatMap((e) => (e.type === 'evidence_manifest' ? [e.manifest] : [])).at(-1),
  artifact: events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : [])).at(-1),
  errors: events.flatMap((e) => (e.type === 'error' ? [e.message] : [])),
});
const settings = () => ({ ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint });
/** 从对话入口走，覆盖路由到工作流 */
async function chat(prompt: string, history: { role: 'user' | 'assistant'; content: string }[] = []) {
  const events: StreamEvent[] = [];
  await runHarnessSession({ prompt, history, settings: settings(), emit: (e) => events.push(e) });
  return read(events);
}
/** 直接跑一个自定义工作流 */
async function workflow(prompt: string, nodes: Partial<DagNodeSpec>[], docs: UploadedDocumentContext[] = []) {
  const events: StreamEvent[] = [];
  const dag = { id: 'custom', name: '自定义', description: '', triggers: [], builtIn: false, enabled: true, updatedAt: '',
    nodes: nodes.map((n, i) => ({ id: 'n' + i, name: 'n' + i, description: '', tier: 'lightweight', promptTemplate: '要求' + i, dependsOn: i ? ['n' + (i - 1)] : [], ...n })) } as DagWorkflowDefinition;
  await executeDagWorkflow({ dag, prompt, tables: [], docs, history: [], settings: settings(), emit: (e) => events.push(e) });
  return read(events);
}
const attachment: UploadedDocumentContext = { docId: 'a', fileName: '班报.txt', fileType: 'txt', sizeBytes: 9, charCount: 9, excerpt: '', fullText: '夜班交接正常', uploadedAt: '2026-12-25T00:00:00Z' };

it('有表格时，提到现场对象、点名业务系统或在桌面会话里才读业务系统', () => {
  const tools = ['run_sql', 'world_query'] as const;
  const of = (prompt: string, tables: number, desktop = false) => nodeSources({ tools, prompt, tables, desktop });
  assert.deepEqual(of('销售数据故事', 1), ['sql']);
  assert.deepEqual(of('3号线停机的数据故事', 1), ['sql', 'world']);
  assert.deepEqual(of('销售数据故事', 1, true), ['sql', 'world']);
  assert.deepEqual(of('销售数据故事', 0), ['world']);
  assert.deepEqual(nodeSources({ tools: ['web_search'], prompt: '3号线停机', tables: 1, desktop: true }), []);
});

it('没有表格也能用业务系统跑数据故事：成稿引用编号，证据包按编号回查', async () => {
  assert.equal(matchDagForPrompt('做一个工单的数据故事', [], [])?.id, 'dag-data-story-pipeline');
  const r = await chat('做一个工单的数据故事');
  const [only, ...rest] = finals();
  assert.equal(rest.length, 0);
  assert.match(only.text, /【资料 1 业务系统：读工单汇总[\s\S]*来源：/);
  assert.doesNotMatch(only.text, /listed/);
  assert.match(r.said, /工单较多\[1\]。[\s\S]*## 参考来源\n\n1\. 业务系统：读工单汇总/);
  const [item] = r.manifest!.items;
  assert.deepEqual([item.ref, item.recheck, item.pack?.worldId], [1, 'match', 'mes']);
});

it('口径没有核对：停下来问，不写；同意后用原来的材料接着写', async () => {
  plan({ alignment: [{ field: 'items.qty', status: 'unconfirmed' }] });
  const prompt = '做一个工单拖期的数据故事';
  const held = await chat(prompt);
  assert.equal(finals().length, 0);
  assert.match(held.said, /报告还没有开始写[\s\S]*items\.qty 的口径没有核对过/);
  assert.deepEqual(held.suggestions, [CONTINUE]);
  const history = [{ role: 'user' as const, content: prompt }, { role: 'assistant' as const, content: held.said }];
  calls = [];
  const next = await chat(expandContinue(CONTINUE, history), history);
  assert.equal(finals().length, 1);
  assert.ok(!calls.some((c) => c.system.includes('取证')), '不重新取数');
  assert.doesNotMatch(finals()[0].text.split('用户需求：')[1], new RegExp('^[^#]*' + CONTINUE));
  assert.match(next.said, /数据说明[\s\S]*口径需要确认/);
});

it('必需数据取不到：停下说明，不写报告', async () => {
  plan({ fail: Array(4).fill('WORLD_UNAVAILABLE') });
  const r = await chat('做一个工单积压的数据故事');
  assert.equal(finals().length, 0);
  assert.match(r.said, /没有生成报告[\s\S]*缺少必需数据：读工单汇总/);
  assert.deepEqual(r.errors, []);
});

it('分节写作也看得到材料；附件一起编号；写进文件的正文同样换编号并附来源', async () => {
  final = { tool_calls: [{ id: 'x', type: 'function', function: { name: 'create_artifact',
    arguments: JSON.stringify({ format: 'markdown', title: '工单', content: '夜班正常[资料1]，"工单"较多[资料2]，占 73.5%。' }) } }] };
  const r = await workflow('写工单小结', [
    { role: 'researcher', tools: ['world_query'] }, { role: 'planner' }, { role: 'section_writer', loopOver: 'outline_sections' }, { role: 'reviewer', tools: ['create_artifact'] },
  ], [attachment]);
  const section = calls.find((c) => c.system.includes('SectionWriter'))!;
  assert.match(section.text, /【资料 1 班报\.txt】内容见“参考文档摘录”[\s\S]*【资料 2 业务系统：/);
  const file = getStoredArtifact(r.artifact!.artifactId)!.buffer.toString('utf8');
  assert.match(file, /夜班正常\[1\]，"工单"较多\[2\][\s\S]*## 参考来源\n\n1\. 班报\.txt[^\n]*\n2\. 业务系统/);
  assert.match(r.said, /没有在材料里直接找到[^\n]*73\.5%/);
  assert.deepEqual(r.manifest!.items.map((x) => x.ref), [1, 2, undefined]);
});

it('没有取数工具的研究员照旧，不产生材料和证据清单', async () => {
  const r = await workflow('随便写写', [{ role: 'researcher' }, { role: 'reviewer' }]);
  assert.equal(r.manifest, undefined);
  assert.equal(r.said, '工单较多[资料1]。');
  assert.match(finals()[0].system, /字数与品味核验/);
});
