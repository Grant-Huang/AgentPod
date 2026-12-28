/**
 * 追问合并重做：旧任务查询结果（搜索 / SQL / 外部世界）的沿用与丢弃。
 * 世界用真实的 stdio 假服务；模型是脚本化的假端点。不访问外网，文件写在临时目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent } from '../src/shared/types.ts';
import type { QueryRecord } from '../server/exec/queryReuse.ts';
import type { AgentRunner } from '../server/exec/runner.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const FIND = 'mes.work_order.find';
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queryreuse-'));
process.chdir(dir);
// sql.js 按 cwd 找 wasm 文件
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a' } }] }));
const { prepareReuse, recordQuery, worldRecord, SEARCH_REUSE_MS, WORLD_REUSE_MS } = await import('../server/exec/queryReuse.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { createSampleWorkbook } = await import('../server/excelToSql.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { TaskManager } = await import('../server/exec/tasks.ts');
const { mergeFollowUp, FOLLOW_UP_MARK } = await import('../src/shared/followUpMerge.ts');

after(async () => {
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const search = (query: string, from: number, at = Date.now()): QueryRecord => ({
  kind: 'search', at, query, summary: `${query}摘要 [${from}]`,
  sources: [from, from + 1].map((index) => ({ title: `来源${index}`, url: `https://s.example/${index}`, index })),
});
const ask = (followUp: string) => `查一下最新行情\n${FOLLOW_UP_MARK}${followUp}`;

describe('搜索结果', () => {
  it('有效期内整组沿用，来源编号不变', async () => {
    const r = await prepareReuse([search('甲', 1), search('乙', 3)], { prompt: ask('写短一点'), world: false });
    assert.deepEqual(r.sources.map((s) => s.index), [1, 2, 3, 4]);
    assert.match(r.block, /甲摘要 \[1\][\s\S]*乙摘要 \[3\]/);
  });
  it('有一条过期就整组放弃，避免编号断开', async () => {
    const r = await prepareReuse([search('甲', 1, Date.now() - SEARCH_REUSE_MS - 1), search('乙', 3)], { prompt: ask('写短一点'), world: false });
    assert.equal(r.block, '');
    assert.deepEqual(r.sources, []);
  });
  it('追问要求最新数据时不沿用；只有原问题说“最新”时照常沿用', async () => {
    assert.equal((await prepareReuse([search('甲', 1)], { prompt: ask('重新搜一下'), world: false })).block, '');
    assert.notEqual((await prepareReuse([search('甲', 1)], { prompt: ask('语气正式一些'), world: false })).block, '');
  });
  it('相同查询只记最近一次', () => {
    const log: QueryRecord[] = [];
    recordQuery(log, search('甲', 1));
    recordQuery(log, search('甲', 5));
    assert.equal(log.length, 1);
  });
});

describe('SQL', () => {
  it('在当前工作簿上重跑；换了工作簿或表被停用则不沿用', async () => {
    const book = await createSampleWorkbook('ecommerce');
    const table = book.tables[0].tableName;
    const rec: QueryRecord = { kind: 'sql', at: 0, workbookId: book.workbookId, sql: `SELECT COUNT(*) AS n FROM "${table}"`, purpose: '计数' };
    const r = await prepareReuse([rec], { prompt: 'x', workbookId: book.workbookId, world: false });
    assert.equal(r.sql?.rows.length, 1);
    assert.match(r.block, /"rowCount":1/);
    assert.equal((await prepareReuse([rec], { prompt: 'x', workbookId: 'other', world: false })).block, '');
    assert.equal((await prepareReuse([rec], { prompt: 'x', workbookId: book.workbookId, disabledTables: [table], world: false })).block, '');
  });
});

/** 脚本化假模型：先按顺序返回工具调用，用完后给最终回答 */
async function model(script: { name: string; args: Record<string, unknown> }[]) {
  const bodies: any[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const c = script[bodies.push(JSON.parse(raw)) - 1];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: c
      ? { content: '', tool_calls: [{ id: `c${bodies.length}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] }
      : { content: '已按现有数据回答。' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
  const settings: GatewaySettings = { lightweight: endpoint, escalation: { ...endpoint, modelId: 'big' }, maxSteps: 8, sqlErrorThreshold: 2, autoEscalate: false };
  return { bodies, settings, close: () => { server.closeAllConnections(); server.close(); } };
}

describe('外部世界', () => {
  const prompt = '工单 WO-1 为什么迟交？';
  let record: Extract<QueryRecord, { kind: 'world' }>;

  it('查询结果进入下一轮，新任务不必再读；界面显示沿用了什么', async () => {
    const first = await model([{ name: 'world_query', args: { world_id: 'mes', operation: FIND, arguments_json: '{"order_number":"WO-1"}' } }]);
    const log: QueryRecord[] = [];
    await runHarnessSession({ prompt, history: [], settings: first.settings, emit: () => {}, queryLog: log }).finally(first.close);
    assert.equal(log.length, 1);
    record = log[0] as typeof record;
    assert.ok(!('relative_window' in record.result));

    const second = await model([]);
    const events: StreamEvent[] = [];
    const next: QueryRecord[] = [];
    await runHarnessSession({ prompt: `${prompt}\n${FOLLOW_UP_MARK}写短一点`, history: [], settings: second.settings, emit: (e) => events.push(e), reusedQueries: log, queryLog: next }).finally(second.close);
    const sent = JSON.stringify(second.bodies.at(-1).messages);
    assert.match(sent, /上一版任务已查到的数据/);
    assert.match(sent, /不得说成刚读到的或实时的/);
    assert.ok(!events.some((e) => e.type === 'tool_call'));
    assert.ok(events.some((e) => e.type === 'step_done' && e.detail === '外部系统读取 1 次'));
    // 再次追问仍能带走，读取时间保持最初那次
    assert.equal(next[0].at, record.at);
  });

  it('隔离模式不带', async () => {
    const ep = await model([]);
    await runHarnessSession({ prompt, history: [], settings: ep.settings, emit: () => {}, reusedQueries: [record], enterpriseAssets: 'none' }).finally(ep.close);
    assert.doesNotMatch(JSON.stringify(ep.bodies), /上一版任务已查到的数据/);
  });

  it('过期、换源、操作被关或来源无法证明时丢弃', async () => {
    const block = async (r: QueryRecord, now = Date.now()) => (await prepareReuse([r], { prompt, world: true, now })).block;
    assert.notEqual(await block(record), '');
    assert.equal(await block(record, record.at + WORLD_REUSE_MS + 1), '');
    assert.equal(await block({ ...record, result: { ...record.result, source_fingerprint: { ...(record.result.source_fingerprint as object), instance: 'plant-b' } } }), '');
    assert.equal(await block({ ...record, result: { ...record.result, source_fingerprint: null } }), '');
    assert.equal(await block({ ...record, args: { ...record.args, world_id: 'gone' } }), '');
    const reg = getWorldRegistry();
    const original = reg.visibleOperations.bind(reg);
    reg.visibleOperations = async (id) => {
      const v = await original(id);
      return { ...v, operations: v.operations.filter((o) => o.id !== FIND) };
    };
    try { assert.equal(await block(record), ''); } finally { reg.visibleOperations = original; }
  });

  it('试算快照、事件和失败结果不留', () => {
    assert.equal(worldRecord('world_query', {}, { ok: true, snapshot_registered: true }), undefined);
    assert.equal(worldRecord('world_poll', {}, { ok: true }), undefined);
    assert.equal(worldRecord('world_query', {}, { ok: false }), undefined);
  });
});

describe('任务之间传递', () => {
  it('从消息入口：追问停掉旧任务，新任务带着旧任务读到的世界数据回答', async () => {
    const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
    const ep = await model([{ name: 'world_query', args: { world_id: 'mes', operation: FIND, arguments_json: '{"order_number":"WO-1"}' } }]);
    const prompt = '查一下工单 WO-1 的情况';
    const send = async (messageId: string, text: string, supersedes?: string[]) => {
      const events: StreamEvent[] = [];
      await handleUserMessage({ conversationId: 'e2e', messageId, prompt: text, history: [], settings: ep.settings, detach: true, supersedes, emit: (e) => events.push(e) });
      return (events.find((e) => e.type === 'task_created') as Extract<StreamEvent, { type: 'task_created' }>).task.taskId;
    };
    try {
      const old = await send('m1', prompt);
      // 查询一记下来就追问；此时旧任务仍在等模型的下一轮
      while (!taskManager.reuseMaterial(old).queries.length) await new Promise((r) => setTimeout(r, 1));
      const next = await send('m2', `${prompt}\n${FOLLOW_UP_MARK}写短一点`, [old]);
      await taskManager.follow(next, { emit: () => {} });
      assert.equal(taskManager.get(old)!.state, 'cancelled');
      assert.equal(taskManager.get(next)!.state, 'completed');
      const answerRequest = JSON.stringify(ep.bodies.at(-2).messages);
      assert.match(answerRequest, /上一版任务已查到的数据/);
      assert.match(answerRequest, /写短一点/);
      assert.match(JSON.stringify(ep.bodies.at(-1).messages), /写短一点/);
      assert.ok(!taskManager.getEvents(next).some((e) => e.event.type === 'tool_call'));
      taskManager.persistNow();
    } finally { ep.close(); }
  });
  it('旧任务的记录交给新任务；新任务没开始就被取代时原样传下去；不写进任务文件', async () => {
    const file = path.join(dir, 'tasks.json');
    const seen: (QueryRecord[] | undefined)[] = [];
    const runner: AgentRunner = {
      tier: 'native', isAvailable: () => true,
      run: async (ctx) => {
        seen.push(ctx.reusedQueries);
        if (seen.length === 1) recordQuery(ctx.queryLog, search('机密检索', 1));
        return { outcome: 'completed' };
      },
    };
    const manager = new TaskManager({ file, getRunner: () => runner });
    const create = (messageId: string, reusedQueries?: QueryRecord[]) => manager.create({
      conversationId: 'c', messageId, tier: 'native', prompt: 'p', reusedQueries,
      input: { prompt: 'p', settings: {} as GatewaySettings, docIds: [], history: [] },
    }).task;
    const a = create('1');
    await manager.follow(a.taskId, { emit: () => {} });
    const b = create('2', manager.reuseMaterial(a.taskId).queries);
    await manager.follow(b.taskId, { emit: () => {} });
    assert.equal(seen[1]?.length, 1);
    assert.equal(manager.reuseMaterial(b.taskId).queries.length, 1);
    manager.persistNow();
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /机密检索/);
  });
  it('合并后的提问含有服务端用来识别追问的标记', () => {
    const merged = mergeFollowUp([
      { id: 'u', role: 'user', content: '原问题', createdAt: '' },
      { id: 'a', role: 'assistant', content: '', createdAt: '', isStreaming: true },
    ], '追问');
    assert.ok(merged.includes(FOLLOW_UP_MARK + '追问'));
  });
});
