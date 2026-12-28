/**
 * world_query 在主循环里的接线（v1.2 步骤 D）：假模型（脚本化的 OpenAI 兼容端点）驱动真实的
 * runHarnessSession，世界用真实的 stdio 假世界服务（CARD=on QUERY=on）。验证：
 *  - 模型拿到 world_query 声明，提示词里有「引用不得编造 / 说明观测时间 / NOT_VISIBLE」规则；
 *  - 两步查询在一次分析里走通，结果（as_of、来源、快照提醒）真的回到了模型手里；
 *  - 引用记录只在**一次分析内**有效：编造的引用被拒，上一次分析拿到的引用不能带到下一次；
 *  - NOT_VISIBLE 之后记可用性缺口 → 被拒（它不是证据），账本为空；
 *  - 对照实验里 world_query 放行（只读）。
 * 不访问网络；所有文件写在临时目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const FIND = 'mes.work_order.find';
const DELAY = 'mes.work_order.read_delay';

// 各模块按 cwd 固定文件位置，所以先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queryharness-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', SERIES_TEST: 'on', INSTANCE: 'plant-a' } }] }),
);
const { runHarnessSession } = await import('../server/harness.ts');
const { withSharedRun } = await import('../server/sharedResults.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { getGapLedger, setGapLedgerForTests, GapLedger } = await import('../server/world/gaps.ts');

type Call = { name: string; args: Record<string, unknown> };
/** 脚本化的假模型：第 n 次请求依次返回一个工具调用，脚本用完后返回最终回答。 */
async function scriptedModel(script: Call[], billed: number[] = []) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const step = bodies.length - 1;
      res.setHeader('content-type', 'application/json');
      const total = billed[step] ?? 15;
      const usage = { prompt_tokens: total - 5, completion_tokens: 5, total_tokens: total };
      if (step < script.length) {
        const c = script[step];
        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `call_${step}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] } }], usage }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '已按现有数据回答。' } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

const run = (url: string, events: StreamEvent[], prompt = '工单 WO-1 为什么迟交？', maxSteps = 8, tokenLimit?: number, autoEscalate = false) =>
  runHarnessSession({
    prompt, tokenLimit,
    history: [],
    settings: {
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: url },
      escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: url },
      maxSteps,
      sqlErrorThreshold: 2,
      autoEscalate,
    },
    emit: (e) => events.push(e),
  });

const queryResults = (events: StreamEvent[]) => events.filter((e): e is Extract<StreamEvent, { type: 'tool_result' }> => e.type === 'tool_result' && e.tool === 'world_query');
const find = (n: string): Call => ({ name: 'world_query', args: { world_id: 'mes', operation: FIND, arguments_json: JSON.stringify({ order_number: n }) } });
const delay = (reference: string): Call => ({ name: 'world_query', args: { world_id: 'mes', operation: DELAY, arguments_json: JSON.stringify({ reference }) } });

async function one(script: Call[], wrap?: (f: () => Promise<unknown>) => Promise<unknown>) {
  const ep = await scriptedModel(script);
  const events: StreamEvent[] = [];
  try {
    await (wrap ? wrap(() => run(ep.url, events)) : run(ep.url, events));
  } finally {
    ep.close();
  }
  return { events, bodies: ep.bodies };
}

describe('world_query 在主循环里的接线', () => {
  before(() => setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json'))));
  afterEach(() => {
    fs.rmSync(path.join(dir, '.agentpod_gaps.json'), { force: true });
    setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json')));
  });
  after(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('普通问答：中文过滤值经本地字典和空结果选项解析，双图对应不同编码', async () => {
    const previous = process.env.AGENTPOD_QUERY_DICTIONARY_FILE;
    const file = path.join(dir,'test-dictionary.json');
    fs.writeFileSync(file,JSON.stringify([{world:'mes',system:'openmes',instance:'plant-a',revision:'r-1',
      operation:'mes.work_order.read_summary',parameter:'dimension',label:'宽度',code:'width'}]));
    process.env.AGENTPOD_QUERY_DICTIONARY_FILE = file;
    try {
      const ep = await scriptedModel(['宽度','直径'].map(dimension=>({name:'world_query',
        args:{world_id:'mes',operation:'mes.work_order.read_summary',arguments_json:JSON.stringify({dimension})}})));
      const events:StreamEvent[]=[];
      try {
        await run(ep.url,events,'按宽度/直径特性拉 SPC 控制图与 Cpk，判断是均值漂移还是波动变大',4,80000,true);
        const reads=queryResults(events);
        assert.deepEqual(reads.map(e=>e.queryAudit?.empty),[false,false]);
        const finalRequest = JSON.stringify(ep.bodies.at(-1).messages);
        assert.match(finalRequest,/禁止补算或估算受限指标/);
        assert.match(finalRequest,/禁止用不兼容样本/);
        assert.match(finalRequest,/不把未检出异常说成已证明稳定/);
        assert.deepEqual(reads.map(e=>e.queryAudit?.mapped),[1,0]);
        assert.deepEqual(reads.map(e=>e.queryAudit?.corrections),[0,1]);
        const charts=events.filter(e=>e.type==='a2ui_surface').flatMap(e=>e.surface.components);
        assert.equal(charts.length,2);
        assert.match(charts[0].title ?? '',/width/);
        assert.match(charts[1].title ?? '',/diameter/);
        assert.ok(charts.every(c=>c.kind==='chart' && c.data.length===53));
      } finally {ep.close();}
    } finally {
      if (previous===undefined) delete process.env.AGENTPOD_QUERY_DICTIONARY_FILE;
      else process.env.AGENTPOD_QUERY_DICTIONARY_FILE=previous;
    }
  });

  it('SPC 空查超出水位时回传来源窗口，模型可按业务截止复查', async () => {
    const query = (from: string, to: string) => ({ name: 'world_query', args: {
      world_id: 'mes', operation: 'mes.work_order.read_summary',
      arguments_json: JSON.stringify({dimension:'width', from, to}),
    } });
    const ep = await scriptedModel([
      query('2026-12-28T00:00:00Z','2026-12-29T00:00:00Z'),
      query('2026-12-26T09:00:00-08:00','2026-12-27T09:00:00-08:00'),
    ]);
    try {
      const events: StreamEvent[] = [];
      await run(ep.url, events, '查 MES 最近 24 小时宽度 SPC 控制图');
      const reads = queryResults(events);
      assert.ok(reads[0].ok, reads[0].error);
      assert.deepEqual(reads.map(e => e.queryAudit?.empty), [true, false]);
      assert.equal(reads[0].queryAudit?.verified, false);
      const feedback = JSON.stringify(ep.bodies[1].messages);
      assert.match(feedback, /查询窗口超出来源业务截止 2026-12-27T09:00:00-08:00/);
      assert.match(feedback, /2026-12-26T09:00:00-08:00/);
      assert.match(feedback, /绝对范围不得平移/);
    } finally { ep.close(); }
  });

  it('未知筛选值没有匹配候选时不纠错，阻止重复空查和误报缺口', async () => {
    const operation = 'mes.work_order.read_summary';
    const query = {name:'world_query',args:{world_id:'mes',operation,arguments_json:JSON.stringify({dimension:'未知特性'})}};
    const {events,bodies} = await one([query,query,{name:'record_gap',args:{
      kind:'availability',world_id:'mes',closest_operation_id:operation,need:'特性数据不足',question:'未知特性的控制图如何？'
    }}]);
    const reads = queryResults(events);
    assert.equal(reads.length,2);
    assert.deepEqual(reads[0].queryAudit,{mapped:0,corrections:0,empty:true,verified:false});
    assert.match(JSON.stringify(bodies[1].messages),/筛选条件未核实/);
    assert.match(String(reads[1].error),/相同条件已返回空结果/);
    assert.ok(events.some(e=>e.type==='tool_result' && e.tool==='record_gap' && !e.ok));
    assert.equal(getGapLedger().list().length,0);
  });

  it('原题双序列：超长嵌套数据裁剪前取证，真实工具循环发出两张完整图', async () => {
    const ep = await scriptedModel(['summary','full'].map(detail=>({name:'world_query',
      args:{world_id:'mes',operation:'mes.work_order.read_summary',arguments_json:JSON.stringify({detail})}})),
      [7647,10646,13601]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url,events,'按宽度/直径特性拉 SPC 控制图与 Cpk，判断是均值漂移还是波动变大',4,80000,true);
      const charts = events.filter(e=>e.type==='a2ui_surface').flatMap(e=>e.surface.components);
      assert.equal(charts.length,2);
      for(const chart of charts) {
        assert.ok(chart.kind==='chart' && chart.chartType==='spc_control');
        assert.equal(chart.data.length,53);
        assert.equal(chart.data[19].value,chart.thresholds!.target!+30);
      }
      const results = ep.bodies.at(-1).messages.filter((m:any)=>m.role==='tool').map((m:any)=>JSON.parse(m.content));
      assert.equal(results.length,2);
      for(const result of results) {
        assert.deepEqual(result.data.chart.points.sourceFlagIndices,[20]);
        assert.equal(result.data.capability.cpk,null);
        assert.ok(!JSON.stringify(result).includes('xxxxx'));
      }
      assert.ok(events.some(e=>e.type==='step_done' && e.contextEstimate?.tools));
    } finally { ep.close(); }
  });

  it('能力发现不提前触发强模型，80K 内第五步仍可直接回答', async () => {
    const ep = await scriptedModel([
      {name: 'world_list', args: {}},
      {name: 'world_describe', args: {world_id: 'mes'}},
      find('WO-1'), delay('ref-WO-1'),
    ], [6622, 6735, 12351, 13075]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events, '工单 WO-1 为什么迟交？', 4, 80000, true);
      assert.equal(ep.bodies.length, 5);
      assert.ok(ep.bodies[4].tools?.length);
      assert.ok(events.some(e => e.type === 'done'));
      assert.ok(!events.some(e => e.type === 'escalation'));
    } finally { ep.close(); }
  });

  it('Native 接近 80K 时收回工具并用剩余额度总结，保留工具配对', async () => {
    const ep = await scriptedModel([find('WO-1')], [70000]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events, '工单 WO-1 为什么迟交？', 4, 80000);
      assert.equal(ep.bodies.length, 2);
      const [first, final] = ep.bodies;
      assert.ok(first.tools.length);
      assert.ok(!final.tools?.length);
      assert.ok(final.max_tokens > 0 && final.max_tokens < 10000);
      assert.ok(final.messages.some((m: any) => m.tool_call_id === 'call_0'));
      assert.ok(events.some(e => e.type === 'done'));
    } finally { ep.close(); }
  });

  it('桌面专属会话未连接来源，跳过模型且不生成设备表', async () => {
    const reg = getWorldRegistry();
    const original = reg.activeSize;
    const ep = await scriptedModel([]);
    const events: StreamEvent[] = [];
    try {
      reg.activeSize = () => 0;
      await runHarnessSession({
        prompt: '新增一个设备列表', history: [],
        contextConfig: { desktopWorldIds: ['factory'], customInstructions: '【当前制造运营工作桌面上下文】', historyWindow: 6, tableNotes: {}, disabledTables: [] },
        settings: {
          lightweight: { provider: 'local', modelId: 'light-m', baseUrl: ep.url },
          escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: ep.url },
          maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false,
        },
        emit: e => events.push(e),
      });
      assert.equal(ep.bodies.length, 0);
      assert.equal(events.some(e => e.type === 'a2ui_surface'), false);
      assert.match(events.map(e => e.type === 'text_delta' ? e.delta : '').join(''), /只读设备服务/);
    } finally { reg.activeSize = original; ep.close(); }
  });

  for (const mode of ['canonical', 'live', 'external', 'long', 'disabled', 'required']) it(mode + ' C2 按契约读总览全部分页，保留编号、真实名称与缺口，草稿重开可撤销，零模型', async () => {
    const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
    const { decodeDescribe } = await import('../server/world/wire.ts');
    const { reduceMessageWithStreamEvent } = await import('../src/shared/chatStreamReducer.ts');
    // external：契约相同、编号完全不同的来源；live：同一契约的实时来源，没有运行编号和提交标记
    const overviewId = mode === 'external' ? 'plant_b.device_summary' : 'mes.equipment.read_overview';
    const padding = mode === 'long' ? Array.from({ length: 90 }, (_, i) => 'extra.' + i) : [];
    const ep = await scriptedModel([]);
    const events: StreamEvent[] = [];
    const calls: string[] = [];
    const caps = decodeDescribe({ ok: true, protocol_version: 1, capabilities: {
      access_mode: 'read_only', object_types: [], event_kinds: [], snapshot_consistency: 'per_source', actions: [],
      card_version: '1.2', card_revision: 'r1', domain: { id: 'lab', label: '测试' },
      source: { system: 'source', label: 'MES', version: '1', mapping_version: '1' },
      identifiers: [], operations: [...padding, overviewId].map(id => ({
        id, label: id, capability: 'equipment', kind: 'query',
        ...(id === overviewId ? { produces: 'equipment_overview@2' } : {}),
        status: mode === 'disabled' && id === overviewId ? 'not_connected' : 'enabled',
        tool: id === overviewId ? 'read_equipment_overview' : id,
        parameters: [{ name: 'from', type: 'string', ...(mode === 'required' ? { required: true } : {}) },
          { name: 'limit', type: 'integer' }, { name: 'cursor', type: 'string' }],
      })),
    } });
    getWorldRegistry().register({ worldId: 'factory', domain: 'lab', label: '设备', backend: {
      async capabilities() { return caps; },
      async observe() { throw Error('unexpected'); },
      async query({ operation, arguments: args }) {
        calls.push(operation);
        assert.equal(args.from, undefined); // 时间窗由来源取默认值
        const items = args.cursor
          ? [{ equipment_id: 'E2', equipment_name: '钻床', work_center_id: 'WC', current_state: null }]
          : [{ equipment_id: 'E1', equipment_type: '车床', line_id: 'L1', current_state: 'idle' }];
        return { operation, truncated: false, timeBase: 'rfc3339', timeContext: mode === 'live'
          ? { kind: 'live_source', capturedAt: '2026-12-24T23:00:05Z' }
          : { kind: 'run', timelineVersion: 'v1', committedMinute: 60, coverage: { consistency_token: 'v1:7:1:60' } },
          data: { snapshot_time: '2026-12-24T15:00:00-08:00', event_cursor: 7,
            from: '2026-12-24T00:00:00-08:00', to: '2026-12-24T15:01:00-08:00', items, next_cursor: args.cursor ? null : 'next' } };
      },
      async close() {},
    } });
    try {
      await handleUserMessage({
        conversationId: 'join-c2', messageId: 'm1', detach: true, history: [],
        prompt: '帮我创建一个设备监控桌面，只需要一个设备列表，展示设备名称、当前状态和所属产线。使用真实数据，不要模拟数据。',
        contextConfig: { desktopWorldIds: ['factory'], customInstructions: '', historyWindow: 6, tableNotes: {}, disabledTables: [] },
        settings: {
          lightweight: { provider: 'local', modelId: 'light-m', baseUrl: ep.url },
          escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: ep.url },
          maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false,
        },
        emit: (e: StreamEvent) => events.push(e),
      });
      if (mode === 'disabled' || mode === 'required') {
        assert.match(JSON.stringify(events), /未提供可直接读取的设备清单或设备总览/);
        assert.deepEqual(calls, []);
        assert.equal(ep.bodies.length, 0);
        assert.ok(!events.some(e => e.type === 'a2ui_surface'));
        return;
      }
      assert.deepEqual(calls, [overviewId, overviewId], JSON.stringify(events));
      const message = events.reduce<import('../src/shared/types.ts').ChatMessage>(
        (m,e) => reduceMessageWithStreamEvent(m,e), { id: 'answer', role: 'assistant', content: '', createdAt: new Date().toISOString() });
      // 时刻写法相同，仿真必须写明；实时来源不加标注
      assert.ok(message.content.includes('数据时间：2026-12-24 15:00 -08:00' + (mode === 'live' ? '。' : '（仿真）。')), message.content);
      const table = message.surfaces?.[0].components[0];
      assert.ok(table?.kind === 'table', JSON.stringify(events));
      assert.deepEqual(table.rows, [
        { 设备编号: 'E1', 设备名称: '未提供', 当前状态: 'idle', 所属产线: 'L1' },
        { 设备编号: 'E2', 设备名称: '钻床', 当前状态: '未提供', 所属产线: '未提供' },
      ]);
      assert.deepEqual(message.traces?.map(t => t.kind), ['route', ...Array(mode === 'long' ? 4 : 3).fill('world')]);
      assert.equal(ep.bodies.length, 0);
      const { DraftStore } = await import('../server/componentDraft.ts');
      const file = path.join(dir, mode + '-joined.json');
      const draft = new DraftStore(file).change('desktop', 'v1', 0, [
        { component: table, messageId: message.id, sessionId: 'join-c2', object: '', grain: '', window: '' },
      ])!;
      assert.deepEqual(draft.items[0].snapshot, table);
      assert.equal(new DraftStore(file).change('desktop', 'v1', draft.revision, undefined, [draft.items[0].id])?.items.length, 0);
    } finally { ep.close(); resetWorldRegistryForTests(); }
  });

  for (const broken of [false, true]) it((broken ? '总览读不完整时退回设备清单，状态留空' : '同时有清单与总览时优先给出当前状态') + '（按契约匹配）', async () => {
    const { desktopDeviceList } = await import('../server/desktopDeviceList.ts');
    const { decodeDescribe } = await import('../server/world/wire.ts');
    const events: StreamEvent[] = [];
    const op = (id: string, produces: string) => ({ id, label: id, capability: 'equipment', kind: 'query',
      status: 'enabled', tool: id, produces, parameters: [{ name: 'from', type: 'string' },
        { name: 'limit', type: 'integer' }, { name: 'cursor', type: 'string' }] });
    const caps = decodeDescribe({ ok: true, protocol_version: 1, capabilities: {
      access_mode: 'read_only', object_types: [], event_kinds: [], snapshot_consistency: 'per_source', actions: [],
      card_version: '1.2', card_revision: 'r1', domain: { id: 'lab', label: '测试' },
      source: { system: 'source', label: 'MES', version: '1', mapping_version: '1' }, identifiers: [],
      operations: [op('b.devices', 'equipment_list@2'), op('b.summary', 'equipment_overview@2')],
    } });
    getWorldRegistry().register({ worldId: 'factory', domain: 'lab', label: '设备', backend: {
      async capabilities() { return caps; },
      async observe() { throw Error('unexpected'); },
      async query({ operation, arguments: args }) {
        if (operation === 'b.devices') return { operation, truncated: false, data: { equipment: [{ equipment_id: 'E1' }] } };
        assert.equal(args.from, undefined);
        return { operation, truncated: broken, data: { snapshot_time: '2026-12-24T15:00:00-08:00', event_cursor: 7,
          from: '2026-12-24T00:00:00-08:00', to: '2026-12-24T15:00:00-08:00',
          items: [{ equipment_id: 'E1', current_state: 'running' }], next_cursor: null } };
      },
      async close() {},
    } });
    try {
      await desktopDeviceList({ prompt: '生成设备列表', contextConfig: { desktopWorldIds: ['factory'] } as never,
        settings: { lightweight: { provider: 'local', modelId: 'm' } } as never, emit: e => events.push(e) });
      const table = events.flatMap(e => e.type === 'a2ui_surface' ? e.surface.components : [])[0] as { rows: Record<string, string>[] };
      assert.equal(table?.rows.length, 1, JSON.stringify(events));
      assert.equal(table.rows[0].当前状态, broken ? '未提供' : 'running');
      const said = events.map(e => e.type === 'text_delta' ? e.delta : '').join('');
      assert.equal(said.includes('当前状态未能读取：'), broken, said);
    } finally { resetWorldRegistryForTests(); }
  });

  it('桌面首问经真实入口按契约只读调用设备清单，保留缺失字段和轨迹', async () => {
    const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
    const { decodeDescribe } = await import('../server/world/wire.ts');
    const { reduceMessageWithStreamEvent } = await import('../src/shared/chatStreamReducer.ts');
    const ep = await scriptedModel([]);
    const events: StreamEvent[] = [];
    const calls: string[] = [];
    const caps = decodeDescribe({ ok: true, protocol_version: 1, capabilities: {
      access_mode: 'read_only', object_types: [], event_kinds: [], snapshot_consistency: 'per_source', actions: [],
      card_version: '1.2', card_revision: 'r1', domain: { id: 'lab', label: '测试' },
      source: { system: 'source', label: 'MES', version: '1', mapping_version: '1' },
      identifiers: [], operations: [{ id: 'plant_b.devices', label: '设备清单', capability: 'equipment',
        kind: 'query', produces: 'equipment_list@2', status: 'enabled', tool: 't', parameters: [] }],
    } });
    getWorldRegistry().register({ worldId: 'factory', domain: 'lab', label: '设备', backend: {
      async capabilities() { return caps; },
      async observe() { throw Error('unexpected'); },
      async query({ operation }) {
        calls.push(operation);
        return { operation, truncated: false, data: { equipment: [
          { equipment_id: 'E1', name: '机床', status: '运行', line: 'L1' },
          { equipment_id: 'E2', work_center_id: '工位2' },
        ] } };
      },
      async close() {},
    } });
    try {
      const input = {
        conversationId: 'desktop-c2', messageId: 'm1', detach: true,
        prompt: '帮我创建一个设备监控桌面，只需要一个设备列表，展示设备名称、当前状态和所属产线。使用真实数据，不要模拟数据。',
        history: [], contextConfig: { desktopWorldIds: ['factory'], customInstructions: '【当前会话上下文规则】', historyWindow: 6, tableNotes: {}, disabledTables: [] },
        settings: {
          lightweight: { provider: 'local' as const, modelId: 'light-m', baseUrl: ep.url },
          escalation: { provider: 'local' as const, modelId: 'heavy-m', baseUrl: ep.url },
          maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false,
        },
        emit: (e: StreamEvent) => events.push(e),
      };
      await handleUserMessage(input);
      assert.deepEqual(calls, ['plant_b.devices'], JSON.stringify(events));
      const message = events.reduce<import('../src/shared/types.ts').ChatMessage>(
        (m,e) => reduceMessageWithStreamEvent(m,e), { id: 'answer', role: 'assistant', content: '', createdAt: new Date().toISOString() });
      const table = message.surfaces?.[0].components[0];
      assert.ok(table?.kind === 'table');
      assert.deepEqual(table.rows[0], { 设备编号: 'E1', 设备名称: '机床', 当前状态: '运行', 所属产线: 'L1' });
      assert.equal(table.rows[1].所属产线, '未提供');
      const { DraftStore } = await import('../server/componentDraft.ts');
      const store = new DraftStore(path.join(dir, 'c2.json'));
      const draft = store.change('desktop', 'v1', 0, [
        { component: table, messageId: message.id, sessionId: 'desktop-c2', object: '', grain: '', window: '' },
      ])!;
      assert.deepEqual(draft.items[0].snapshot, table);
      assert.equal(store.change('desktop', 'v1', draft.revision, undefined, [draft.items[0].id])?.items.length, 0);
      assert.deepEqual(message.traces?.map(t => t.kind), ['route','world','world']);
      events.length = 0;
      await handleUserMessage({ ...input, messageId: 'm2', contextConfig: { ...input.contextConfig, desktopWorldIds: [] } });
      assert.equal(events.some(e => e.type === 'a2ui_surface' || e.type === 'tool_call'), false);
      assert.equal(ep.bodies.length, 0);
    } finally { ep.close(); resetWorldRegistryForTests(); }
  });

  it('设备监控桌面请求走只读查询和可收集组件，不携带文件生成工具', async () => {
    const prompt = '帮我创建一个设备监控桌面，只需要一个设备列表，展示设备名称、当前状态和所属产线。使用真实数据，不要模拟数据。';
    const row = { name: 'fixture-1', status: 'idle', line: 'L1' };
    const reg = getWorldRegistry();
    reg.register({ worldId: 'factory', domain: 'lab', label: '测试设备', backend: {
      async capabilities() { return { accessMode: 'read_only', objectTypes: ['device'], eventKinds: [], actions: [], snapshotConsistency: 'consistent' }; },
      async observe() { return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1',
        objects: [{ ref: { type: 'device', id: '1' }, state: row, observedAt: '2026-12-11T10:00:00Z' }] }; },
      async close() {},
    } });
    const ep = await scriptedModel([
      { name: 'world_list', args: {} },
      { name: 'world_describe', args: { world_id: 'factory' } },
      { name: 'world_observe', args: { world_id: 'factory', object_type: 'device' } },
      { name: 'emit_report_ui', args: { components: [{ id: 'devices', kind: 'table', title: '设备', columns: Object.keys(row), rows: [row] }] } },
    ]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events, prompt, 4);
      assert.ok(ep.bodies.every(b => b.tools?.length));
      assert.equal(ep.bodies.length, 4);
      const names = ep.bodies.map(b => b.tools.map((t: any) => t.function.name));
      assert.deepEqual(names[0], ['world_list']);
      assert.deepEqual(names[1], ['world_describe']);
      assert.ok(names[2].includes('world_observe'));
      assert.ok(!names[2].includes('emit_report_ui'));
      assert.ok(names[3].includes('emit_report_ui'));
      assert.ok(!names.flat().includes('create_artifact'));
      assert.match(JSON.stringify(ep.bodies[3].messages), /fixture-1/);
      assert.ok(events.some(e => e.type === 'a2ui_surface'));
    } finally {
      ep.close();
      resetWorldRegistryForTests();
    }
  });

  it('设备清单未读取到来源时，拒绝提前提交表格，不伪造结果', async () => {
    const ep = await scriptedModel([{ name: 'emit_report_ui', args: { components: [
      { id: 'invalid', kind: 'table', columns: ['name'], rows: [{ name: 'unsupported' }] },
    ] } }]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events, '请创建一个设备监控桌面，展示设备清单');
      assert.equal(events.some(e => e.type === 'a2ui_surface'), false);
      assert.match(JSON.stringify(ep.bodies[1].messages), /当前步骤不支持/);
    } finally { ep.close(); }
  });

  it('明确要求导出 HTML 文件时仍保留文件工具', async () => {
    const ep = await scriptedModel([]);
    try {
      await run(ep.url, [], '请创建一个设备监控桌面列表，导出 HTML 文件');
      assert.ok(ep.bodies.some(b => b.tools?.some((t: any) => t.function.name === 'create_artifact')));
    } finally { ep.close(); }
  });

  it('模型拿到 world_query 声明；提示词里有引用、观测时间、NOT_VISIBLE 三条规则', async () => {
    const { bodies } = await one([]);
    const first = JSON.stringify(bodies[0]);
    assert.ok(first.includes('"name":"world_query"'), 'world_query 应在工具清单里');
    assert.match(first, /arguments_json/);
    assert.match(first, /引用型参数/);
    assert.match(first, /来源时间，口径未声明/);
    assert.match(first, /NOT_VISIBLE/);
    assert.match(first, /不得把用户给的工单号当引用/);
  });

  it('一次分析里两步查询走通；as_of、来源和"快照不是实时"真的回到模型手里；追踪事件是 world_query 自己的', async () => {
    const { events, bodies } = await one([{ name: 'world_describe', args: { world_id: 'mes' } }, find('WO-1'), delay('ref-WO-1')]);
    const r = queryResults(events);
    assert.deepEqual(r.map((e) => e.ok), [true, true]);
    assert.match(String(r[0].detail), /来源时间 2026-12-11.*口径未声明/);
    assert.ok(events.some((e) => e.type === 'tool_call' && e.tool === 'world_query' && /查询外部系统/.test(String((e as any).purpose))));
    // 最后一次发给模型的请求里带着第二步的结果
    const last = JSON.stringify(bodies[bodies.length - 1]);
    assert.match(last, /2026-12-11T00:00:00Z/);
    assert.match(last, /不是实时数据/);
    assert.match(last, /plant-a/);
    assert.match(last, /late_seconds/);
  });

  it('编造引用：没经过 find 直接用 ref-WO-1 → 被拒；错误回给了模型', async () => {
    const { events, bodies } = await one([delay('ref-WO-1')]);
    const r = queryResults(events);
    assert.equal(r.length, 1);
    assert.equal(r[0].ok, false);
    assert.match(String(r[0].error), /INVALID_ARGUMENT/);
    assert.match(JSON.stringify(bodies[1]), /INVALID_ARGUMENT/);
  });

  it('引用记录只在一次分析内有效：上一次分析拿到的引用，下一次分析不能直接用', async () => {
    const first = await one([find('WO-1')]);
    assert.equal(queryResults(first.events)[0].ok, true);
    const second = await one([delay('ref-WO-1')]);
    assert.equal(queryResults(second.events)[0].ok, false, '新的分析从空引用记录开始');
  });

  it('NOT_VISIBLE 之后记可用性缺口：被拒绝（它不是证据），账本为空', async () => {
    const gap = { kind: 'availability', world_id: 'mes', need: '工单迟交证据读不到', question: '工单 WO-X 为什么迟交？' };
    const { events } = await one([{ name: 'world_describe', args: { world_id: 'mes' } }, find('WO-NOPE'), { name: 'record_gap', args: gap }]);
    const q = queryResults(events);
    assert.equal(q[0].ok, false);
    assert.match(String(q[0].error), /NOT_VISIBLE/);
    const g = events.filter((e): e is Extract<StreamEvent, { type: 'tool_result' }> => e.type === 'tool_result' && e.tool === 'record_gap');
    assert.equal(g.length, 1);
    assert.equal(g[0].ok, false);
    assert.match(String(g[0].error), /不构成数据缺口的证据/);
    assert.equal(getGapLedger().list().length, 0);
  });

  it('对照实验里 world_query 放行（只读，不被当成写操作拦截）', async () => {
    const { events } = await one([find('WO-1')], (f) => withSharedRun('run-compare', f));
    const r = queryResults(events);
    assert.equal(r.length, 1);
    assert.equal(r[0].ok, true);
    assert.equal((r[0] as any).blockedWrite, undefined);
  });
});

describe('会话组件动态绑定', () => {
  it('真实工具链签发凭据，首页和已授权桌面重读，拒绝篡改、截断、换源和撤权', async (t) => {
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-components-'));
    process.chdir(root);
    const { decodeDescribe } = await import('../server/world/wire.ts');
    const { componentDraftRouter } = await import('../server/componentDraft.ts');
    const { HOME_ID } = await import('../src/shared/componentDraft.ts');
    const { default: express } = await import('express');
    const registry = getWorldRegistry();
    const oldCalendar = process.env.AGENTPOD_SITE_CALENDAR_FILE;
    const { resetDesktopThrottleForTests } = await import('../server/desktopThrottle.ts');
    let now = Date.now();
    resetDesktopThrottleForTests(() => now);
    const calendarFile = path.join(root, 'calendar.json');
    process.env.AGENTPOD_SITE_CALENDAR_FILE = calendarFile;
    fs.writeFileSync(
      calendarFile,
      JSON.stringify({
        sites: [
          {
            siteId: 'plant',
            offset: '+08:00',
            worldIds: ['line'],
            productionDayStart: '06:00',
            shifts: [{ id: 'night', label: '夜班', start: '22:00', end: '06:00' }],
            workCalendar: { weekdays: [1, 2, 3, 4, 5], holidays: ['2024-02-29'] },
          },
        ],
      })
    );
    const op = 'line.current';
    const caps = decodeDescribe({
      ok: true,
      protocol_version: 1,
      capabilities: {
        access_mode: 'read_only',
        object_types: [],
        event_kinds: [],
        snapshot_consistency: 'per_source',
        actions: [],
        card_version: '1.2',
        card_revision: 'r1',
        domain: { id: 'fixtureline', label: '工厂' },
        source: { system: 'source', label: 'MES', version: '1', mapping_version: '1', instance: 'test-1' },
        identifiers: [],
        operations: [
          {
            id: op,
            label: '产量',
            capability: 'line',
            kind: 'query',
            status: 'enabled',
            tool: 'read_line',
            parameters: [{ name: 'date', type: 'string' }],
          },
        ],
      },
    });
    let day = '2024-02-29';
    let queried: unknown;
    let qty: number | string = 12,
      calls = 0,
      truncated = false;
    registry.register({
      worldId: 'line',
      domain: 'fixtureline',
      label: '工厂',
      backend: {
        async capabilities() {
          return caps;
        },
        async observe() {
          throw Error('unexpected');
        },
        async query({ operation, arguments: args }) {
          queried = args.date;
          calls++;
          return {
            operation,
            truncated,
            timeContext: {
              businessAsOf: day + 'T03:00:00+08:00',
              siteTime: { siteLocal: day + 'T03:00:00+08:00' },
            },
            data: { qty, items: [{ line: 'A', qty }] },
          };
        },
        async close() {},
      },
    });
    const manifest = {
      worldIds: ['line'],
      intents: [],
      acceptsParams: [],
      operations: [{ id: 'readQty', mode: 'query', access: 'read', worldId: 'line', operationId: op }],
      blocks: [
        {
          id: 'stat',
          arguments: { date: '2024-02-10' },
          worldId: 'line',
          operationId: op,
          type: 'number',
          label: '总量',
          path: 'data.qty',
        },
        {
          id: 'detail',
          worldId: 'line',
          operationId: op,
          type: 'list',
          label: '明细',
          path: 'data.items',
          columns: [{ key: 'qty' }],
        },
      ],
    };

    const { DesktopStore } = await import('../server/desktops.ts');
    const desktopFile = path.join(root, 'desktops.json');
    const existingFile = path.join(root, 'existing.json');
    let store = new DesktopStore(desktopFile);
    const createOriginal = () => store.createActive({
      name: '集成测试',
      description: '',
      category: 'custom',
      html: '<main><div data-ap-block="stat"></div><section data-ap-block="detail"></section></main>',
      manifest: manifest as unknown as import('../src/shared/desktopTypes.ts').DesktopManifest,
      summary: '',
      prompt: '',
    });
    const app = express();
    app.get('/browser', (_req, res) => res.send('<!doctype html><main></main>'));
    app.get('/desktop/:id', (req, res) => res.json(store.get(req.params.id)));
    app.use(
      '/api/desktops/component-draft',
      express.json(),
      componentDraftRouter(
        () => store,
        () => registry
      )
    );
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const post = async (target: string, body: unknown) => {
      const res = await fetch(
        'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/api/desktops/component-draft?target=' + target,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      );
      return { status: res.status, ...(await res.json()) };
    };
    try {
      const { events } = await one([
        {
          name: 'world_query',
          args: { world_id: 'line', operation: op, arguments_json: JSON.stringify({ date: '2024-02-10' }) },
        },
        {
          name: 'emit_report_ui',
          args: {
            components: [
              { id: 'a', kind: 'table', title: '产量', columns: ['line', 'qty'], rows: [{ line: 'A', qty: 12 }] },
              {
                id: 'b',
                kind: 'chart',
                chartType: 'bar',
                title: '产量',
                xKey: 'line',
                series: [{ dataKey: 'qty', name: '数量' }],
                data: [{ line: 'A', qty: 12 }],
              },
              { id: 'bad', kind: 'table', title: '错误', columns: ['qty'], rows: [{ qty: 88 }] },
              { id: 'metric', kind: 'metric_grid', title: '当前产量', items: [{ label: 'qty', value: '12' }] },
            ],
          },
        },
      ]);
      const surface = events.find((e) => e.type === 'a2ui_surface')?.surface;
      assert.ok(surface?.bindings?.[0] && surface.bindings[1], JSON.stringify(events).slice(-1800));
      assert.equal(surface.bindings[2], undefined);
      assert.ok(surface.bindings[3]);
      assert.equal(surface.dateWindows?.[0], 'single');
      assert.ok(surface.factoryWindows?.[0].includes('workday'));
      assert.ok(!surface.factoryWindows?.[0].includes('currentShift'));
      const add = [0, 1, 3].map((index) => ({
        component: surface.components[index],
        binding: surface.bindings![index],
        sessionId: 's',
        messageId: 'm',
        object: '',
        window: '',
        grain: '',
      }));
      await t.test('零桌面首次固化：验证不写入，名称、来源和草稿修订绑定，重载可刷新', async () => {
        const { arrange, specs } = await import('../src/shared/componentLayout.ts');
        const snapshot = { ...add[0], binding: undefined };
        const draft = await post('', { revision: 0, base: null, add: [add[0], snapshot] });
        assert.equal(draft.status, 200);
        const layout = { name: '单线产量', columns: 12, tiles: arrange(specs([draft.items[0]]), 12),
          revision: draft.revision, base: null, layoutAction: 'verify' };
        const checked = await post('', layout);
        assert.ok(checked.proof, JSON.stringify(checked));
        const publish = { ...layout, proof: checked.proof, layoutAction: 'publish' };
        assert.equal((await post('', { ...publish, name: '改名' })).status, 400);
        truncated = true;
        assert.equal((await post('', publish)).status, 400);
        truncated = false;
        assert.equal(store.list().length, 0);
        const saved = await post('', publish);
        assert.equal(saved.status, 200, JSON.stringify(saved));
        assert.equal((await post('', publish)).status, 409);
        const remaining = await post('', { refresh: true });
        assert.equal(remaining.items.length, 1);
        assert.equal(remaining.items[0].binding, undefined);
        assert.equal((await post('', { ...layout, revision: remaining.revision })).status, 400);
        store = new DesktopStore(desktopFile);
        assert.equal(store.list().length, 1);
        const desk = store.get(saved.desktopId)!;
        assert.equal(desk.name, layout.name);
        assert.equal(desk.activeVersionId, saved.version);
        assert.equal(desk.versions[0].versionNumber, 1);
        assert.deepEqual(desk.versions[0].manifest.operations, []);
        assert.deepEqual(desk.versions[0].composition?.tiles, layout.tiles);
        qty = 17;
        const refreshed = await post(desk.id, { refresh: true, version: saved.version });
        assert.equal(refreshed.items[0].live.snapshot.rows[0].qty, 17);
        const next = await post(desk.id, { refresh: true });
        const edit = { ...layout, base: saved.version, revision: next.revision };
        const verify = await post(desk.id, edit);
        assert.ok(verify.proof);
        const updated = await post(desk.id, { ...edit, layoutAction: 'publish', proof: verify.proof });
        assert.equal(updated.status, 200);
        assert.equal(store.listArchived().length, 1);
        qty = 12;
      });

      await t.test('Chromium 零桌面从会话选取、绑定、验证、首次固化到打开运行版', async (browserTest) => {
        const { createRequire } = await import('node:module');
        const require = createRequire(import.meta.url);
        try { require.resolve('playwright'); } catch { return browserTest.skip('未安装 Playwright'); }
        const { chromium } = require('playwright');
        const executablePath = [chromium.executablePath(), '/usr/bin/chromium'].find(fs.existsSync);
        if (!executablePath) return browserTest.skip('未安装 Chromium');
        store = new DesktopStore(path.join(root, 'browser.json'));
        const browser = await chromium.launch({ executablePath });
        browserTest.after(() => browser.close());
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        const { build } = await import('esbuild');
        const bundle = await build({
          stdin: { loader: 'tsx', resolveDir: origCwd, contents: `
            import { createRoot } from 'react-dom/client';
            import { ComponentActions, Picker, useComponentDraft } from './src/components/ComponentDraft';
            import { LayoutPreview, RuntimeGrid } from './src/components/LayoutPreview';
            const root = createRoot(document.querySelector('main'));
            const noop = () => {};
            const desk = { desktopDetails: {}, refreshDesktops: noop, loadDesktopDetail: noop };
            function Live({desktop}) {
              const state = useComponentDraft(desktop.id, true, true, desktop.activeVersionId);
              return <RuntimeGrid state={state} version={desktop.versions[0]}>不应出现原页</RuntimeGrid>;
            }
            function App({surface}) {
              const draft = useComponentDraft('', false);
              const actions = { homeState: {}, layout: async () => {
                const data = await draft.reload();
                root.render(<LayoutPreview desk={desk} draft={data} manage={noop} close={async id => {
                  const desktop = await (await fetch('/desktop/' + id)).json();
                  root.render(<Live desktop={desktop}/>);
                }}/>);
              }};
              return <ComponentActions.Provider value={actions}>
                <Picker desktops={[]} messages={[{id:'m',role:'assistant',surfaces:[surface]}]}
                  messageId="m" sessionId="s" close={noop}/>
              </ComponentActions.Provider>;
            }
            window.start = surface => root.render(<App surface={surface}/>);
          ` },
          bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
        });
        await page.goto('http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/browser');
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        await page.evaluate((data: unknown) => (window as any).start(data),
          { ...surface, components: [surface!.components[0]] });
        await page.getByLabel('目标桌面').selectOption('');
        await page.getByLabel(/验证并绑定只读查询/).check();
        await page.getByRole('button', { name: /验证并加入/ }).click();
        await page.getByText('自动布局并创建桌面').click();
        await page.getByLabel('桌面名称').fill('浏览器首版');
        await page.getByText('验证当前布局').click();
        await page.getByText('创建并固化桌面').waitFor();
        assert.equal(store.list().length, 0);
        await page.getByLabel('桌面名称').fill('新名称');
        await page.getByText('验证当前布局').click();
        qty = 27;
        await page.getByText('创建并固化桌面').click();
        await page.getByText('立即刷新').waitFor();
        await page.getByText('27', { exact: true }).first().waitFor();
        assert.equal(store.list().length, 1);
        assert.equal(store.list()[0].name, '新名称');
        assert.equal(await page.getByText('不应出现原页').count(), 0);
        qty = 12;
      });
      store = new DesktopStore(existingFile);
      const original = createOriginal();
      const before = calls;
      assert.equal(
        (await post(HOME_ID, { revision: 0, base: null, add: [{ ...add[0], binding: 'bad' }] })).status,
        400
      );
      assert.equal(
        (await post(HOME_ID, { revision: 0, base: null, add: [{ ...add[0], component: surface.components[2] }] }))
          .status,
        400
      );
      assert.equal(calls, before);
      qty = 13;
      const first = await post(HOME_ID, { revision: 0, base: null, add });
      assert.equal(first.status, 200, JSON.stringify(first));
      assert.equal(first.items[0].live.snapshot.rows[0].qty, 13);
      assert.equal(calls, before + 1);
      const second = await post(original.id, {
        revision: 0,
        base: original.activeVersionId,
        add: add.map((i) => ({ ...i, rolling: 'productionDay' })),
      });
      assert.equal(second.status, 200, JSON.stringify(second));
      qty = 19;
      assert.equal(queried, '2024-02-28');
      day = '2024-03-01';
      for (const target of [HOME_ID, original.id]) {
        const data = await post(target, { refresh: true });
        assert.equal(data.items[1].live.snapshot.data[0].qty, 19);
        assert.equal(data.items[2].live.snapshot.items[0].value, '19');
        assert.equal(data.revision, 1);
        assert.equal(queried, target === HOME_ID ? '2024-02-10' : '2024-02-29');
      }
      const blocked = async (target: string) => {
        const data = await post(target, { refresh: true });
        for (const i of data.items) {
          assert.ok(i.issue);
          assert.ok(!i.snapshot && !i.live);
        }
      };
      truncated = true;
      await blocked(HOME_ID);
      truncated = false;
      qty = '19';
      await blocked(original.id);
      qty = 20;
      const recovered = await post(original.id, { refresh: true });
      assert.equal(recovered.items[0].live.snapshot.rows[0].qty, 20);
      assert.equal(recovered.revision, 1);
      const { arrange, compositionSpecs } = await import('../src/shared/componentLayout.ts');
      const { businessTiles } = await import('../server/componentDraft.ts');
      assert.equal(second.blocks.length, 2);
      assert.deepEqual(businessTiles({ ...original.versions[0], html: '<main>原页面</main>' }), []);
      assert.deepEqual(
        businessTiles({ ...original.versions[0], html: '<div data-ap-block="stat"></div>'.repeat(2) }),
        []
      );
      const tiles = arrange(compositionSpecs(second.items, second.blocks), 12);
      const payload = {
        split: true,
        windows: { 'block:stat': 'workday' },
        columns: 12,
        tiles,
        base: original.activeVersionId,
        revision: 1,
      };
      const verify = () => post(original.id, { ...payload, layoutAction: 'verify' });
      const expiring = await verify();
      assert.ok(expiring.proof);
      const beforeExpiry = calls;
      const later = Date.now() + 300_001;
      const clock = t.mock.method(Date, 'now', () => later);
      try {
        const expired = await post(original.id, { ...payload, layoutAction: 'publish', proof: expiring.proof });
        assert.equal(expired.status, 400);
        assert.match(expired.error, /五分钟/);
        assert.equal(calls, beforeExpiry);
        assert.equal(store.get(original.id)?.activeVersionId, original.activeVersionId);
      } finally {
        clock.mock.restore();
      }
      const checked = await verify();
      assert.ok(checked.proof, JSON.stringify(checked));
      assert.match(checked.blocks[0].windowLabel, /2024-02-28T06:00/);
      assert.equal(checked.blocks[0].result.visible[0], '20');
      assert.equal(checked.blocks[1].result.shown[0].qty, 20);
      const publish = { ...payload, layoutAction: 'publish', proof: checked.proof };
      assert.equal(
        (await post(original.id, { ...publish, tiles: tiles.map((t) => ({ ...t, fixed: true })) })).status,
        400
      );
      truncated = true;
      assert.equal((await post(original.id, publish)).status, 400);
      assert.equal(store.get(original.id)?.activeVersionId, original.activeVersionId);
      truncated = false;
      assert.equal((await post(original.id, { ...publish, windows: {} })).status, 400);
      const saved = await post(original.id, publish);
      assert.equal(saved.status, 200, JSON.stringify(saved));
      assert.equal((await post(original.id, publish)).status, 409);
      const active = store.get(original.id)!.versions[0];
      assert.equal(active.html, original.versions[0].html);
      assert.deepEqual(active.composition?.tiles, tiles);
      assert.equal(active.composition?.items[0].live, undefined);
      // A tab opened before publication still has the same revision but an obsolete base.
      const staleRemoval = await post(original.id, {
        revision: 1, base: original.activeVersionId, remove: [second.items[0].id],
      });
      assert.equal(staleRemoval.status, 409);
      store = new DesktopStore(existingFile);
      assert.deepEqual(store.get(original.id)?.versions[0].composition?.tiles, tiles);
      const change = await post(original.id, { revision: 1, base: saved.version, remove: [second.items[0].id] });
      assert.equal(change.items.length, 2);
      qty = 42;
      now += 60_000; // 下一轮定时刷新，越过跨页面共享读取的时间窗。
      const beforeRefresh = calls;
      const runtime = await post(original.id, { refresh: true, version: saved.version });
      // 区块原查询、工作日、明细各一次，三个会话组件共享原查询和生产日两次读取。
      assert.equal(calls - beforeRefresh, 5);
      assert.equal(runtime.items.length, 3);
      assert.equal(runtime.blocks.length, 2);
      assert.ok(runtime.blocks[0].result.ok);
      assert.equal(runtime.blocks[0].result.visible[0], '42');
      assert.equal(runtime.items[0].live.snapshot.rows[0].qty, 42);
      const whole = {
        base: saved.version, revision: change.revision, split: false, columns: 12,
        tiles: arrange(compositionSpecs(change.items), 12),
      };
      const preview = await post(original.id, { ...whole, layoutAction: 'verify' });
      assert.ok(preview.proof, JSON.stringify(preview));
      const restored = await post(original.id, { ...whole, layoutAction: 'publish', proof: preview.proof });
      assert.equal(restored.status, 200, JSON.stringify(restored));
      store = new DesktopStore(existingFile);
      const page = store.get(original.id)!.versions[0];
      assert.equal(page.html, active.html);
      assert.equal(page.composition?.split, false);
      assert.equal(page.composition?.items.length, 2);
      const archive = store.listArchived().find((d) => store.get(d.id)?.versions[0].composition?.split)!;
      const history = store.restoreDesktop(archive.id);
      assert.deepEqual(history.versions[0].composition?.windows, payload.windows);
      assert.deepEqual(history.versions[0].composition?.tiles, tiles);
      const historyRefresh = { refresh: true, version: history.activeVersionId };
      const historical = await post(history.id, historyRefresh);
      assert.equal(historical.items.length, 3);
      assert.equal(historical.blocks[0].result.visible[0], '42');
      assert.equal(store.get(original.id)?.activeVersionId, restored.version);
      fs.writeFileSync(calendarFile, '{"sites":[]}');
      const stopped = await post(history.id, historyRefresh);
      assert.ok(stopped.blocks[0].issue && !stopped.blocks[0].result);
      assert.ok(stopped.blocks[1].result.ok);
      assert.ok(stopped.items.every((i: { issue?: string }) => i.issue));
      const count = calls;
      manifest.operations = [];
      store.replaceActive(original.id, {
        manifest: manifest as unknown as import('../src/shared/desktopTypes.ts').DesktopManifest,
        html: active.html,
        prompt: '',
        summary: '',
      });
      assert.equal((await post(original.id, { refresh: true, version: saved.version })).status, 409);
      await blocked(original.id);
      const denied = store.createActive({
        name: '撤权',
        description: '',
        category: 'custom',
        html: '',
        manifest: manifest as unknown as import('../src/shared/desktopTypes.ts').DesktopManifest,
        summary: '',
        prompt: '',
      });
      assert.equal((await post(denied.id, { revision: 0, base: denied.activeVersionId, add })).status, 400);
      caps.card!.cardRevision = 'r2';
      await registry.refresh('line');
      await blocked(HOME_ID);
      assert.equal(calls, count);
    } finally {
      resetDesktopThrottleForTests();
      if(oldCalendar===undefined)delete process.env.AGENTPOD_SITE_CALENDAR_FILE;
      else process.env.AGENTPOD_SITE_CALENDAR_FILE=oldCalendar;
      server.closeAllConnections();
      server.close();
      await registry.close();
      resetWorldRegistryForTests();
      process.chdir(cwd);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

it('滚动日期跨年、跨闰日，不改写无关参数或猜测范围', async () => {
  const { rollDates } = await import('../server/componentBinding.ts');
  const req = { operation: 'yield', arguments: { line: 'A', start_date: '2024-01-01', end_date: '2024-02-01' } };
  assert.deepEqual(rollDates(req, '7d', '2025-01-02').request.arguments, {
    line: 'A',
    start_date: '2024-12-27',
    end_date: '2025-01-02',
  });
  assert.equal(rollDates(req, '30d', '2024-03-01').label, '2024-02-01 至 2024-03-01');
  assert.equal(req.arguments.start_date, '2024-01-01');
  assert.throws(() => rollDates({ ...req, arguments: { date: '2024-01-01' } }, '7d', '2024-03-01'));
  assert.throws(() => rollDates(req, 'today', '2025-02-29'));
});
