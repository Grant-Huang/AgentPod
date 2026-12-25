/**
 * AgentPod 与真实 MOM-MCP `world-adapter`（五域模拟运行，Streamable HTTP）的双端联调（可选）。
 * 对应 #207 的 T0、T1、T2 与 MOM-MCP#412 至 #414、#306 的 C2 设备列表。没设置变量时整组跳过，CI 不受影响。
 *
 *   cd <mom-mcp 仓库> && cargo build --locked --bin mom-mcp
 *   python3 -B scripts/run_five_domain_template.py verify --output <空目录>
 *   cd <agentpod 仓库> && MOM_MCP_ADAPTER_BIN=<mom-mcp>/target/debug/mom-mcp \
 *     MOM_MCP_ADAPTER_FIXTURE=<空目录>/positive npx tsx --test tests/world-adapter-real.test.ts
 *
 * 只操作样本的临时副本，监听回环随机端口。这是隔离环境的结果，不能代替现场部署、HTTPS 代理和真实工厂数据的验收。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { desktopDeviceList } from '../server/desktopDeviceList.ts';
import { DEFAULT_GATEWAY_SETTINGS, type StreamEvent } from '../src/shared/types.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { runConformance } from '../server/world/conformance.ts';
import { McpHttpCaller } from '../server/world/httpCaller.ts';
import { WorldRegistry } from '../server/world/registry.ts';
import { McpWorldClient } from '../server/world/index.ts';
import { listDesktopWorldOptions, normalizeSpec } from '../server/desktopDesigner.ts';
import { verifiedSuggestions } from '../server/desktopSuggestions.ts';
import { getWorldRegistry, McpStdioCaller, ReferenceLedger, WorldError } from '../server/world/index.ts';

const BIN = process.env.MOM_MCP_ADAPTER_BIN;
const FIXTURE = process.env.MOM_MCP_ADAPTER_FIXTURE;
const WORLD = 'mes';
const TOKEN_ENV = 'AGENTPOD_TEST_ADAPTER_TOKEN';
type Json = Record<string, any>;

describe('真实 MOM-MCP world-adapter 双端联调', { skip: BIN && FIXTURE ? false : '未设置 MOM_MCP_ADAPTER_BIN / MOM_MCP_ADAPTER_FIXTURE' }, () => {
  const token = randomBytes(32).toString('hex');
  const cwd = process.cwd();
  let dir = '';
  let source: { port: string; stop: () => Promise<void> };
  let direct: McpHttpCaller;
  let refs: ReferenceLedger;

  /** 启动一个来源；指定端口时用来模拟“同一地址换了来源”。 */
  async function serve(binding: string, port = '0') {
    const child = spawn(BIN!, ['world-adapter', '--binding', path.join(dir, binding),
      '--http-listen', '127.0.0.1:' + port, '--http-token-file', path.join(dir, 'token')], { stdio: ['ignore', 'ignore', 'pipe'] });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const actual = await new Promise<string>((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('来源 15 秒内没有就绪：' + log)); }, 15_000);
      child.stderr.on('data', (chunk) => {
        log = (log + String(chunk)).slice(-4096);
        const m = /MCP listening on 127\.0\.0\.1:(\d+)/.exec(log);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
    });
    return { port: actual, stop: async () => { child.kill(); await closed; } };
  }
  const url = () => `http://127.0.0.1:${source.port}/mcp`;
  const binding = (name: string): Json => JSON.parse(readFileSync(path.join(dir, name), 'utf8')).mes;

  /** 经受信执行通道把一个运行推进若干分钟，产生真实事件。 */
  async function advance(name: string, minutes: number) {
    const b = binding(name);
    const c = await McpStdioCaller.spawn(BIN!, ['stdio', '--db', b.db, '--world-execute', '--production-site', b.site,
      '--production-settings-db', b.settings, '--production-start', '2026-03-08T08:00:00Z']);
    try {
      const { clock } = await c.callTool('get_run', { run_id: b.run }) as Json;
      for (let m = 1; m <= minutes; m++) {
        const r = await c.callTool('advance_to', { run_id: b.run, target_minute: clock + m }) as Json;
        assert.equal(r.ok, true, JSON.stringify(r));
      }
    } finally {
      await c.close();
    }
  }
  const viaDirect = async (operation: string, args: Json) => await direct.callTool('world.query', { operation, arguments: args }) as Json;
  const viaAgentPod = (operation: string, args: Json) => getWorldRegistry().query(WORLD, { operation, arguments: args }, { refs });

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'adapter-real-'));
    cpSync(FIXTURE!, dir, { recursive: true });
    for (const name of ['binding.json', 'restored.json']) {
      const b = binding(name);
      writeFileSync(path.join(dir, name), JSON.stringify({ mes: { ...b, db: path.join(dir, path.basename(b.db)), settings: path.join(dir, path.basename(b.settings)) } }));
    }
    writeFileSync(path.join(dir, 'token'), token + '\n', { mode: 0o600 });
    process.env[TOKEN_ENV] = token;
    source = await serve('binding.json');
    writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [{ id: WORLD, label: 'MOM', type: 'mcp-world', url: url(), tokenEnv: TOKEN_ENV }] }));
    process.chdir(dir);
    resetWorldRegistryForTests();
    direct = await McpHttpCaller.connect(url(), { token });
    refs = new ReferenceLedger();
  });

  after(async () => {
    await direct?.close().catch(() => {});
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    await source?.stop();
    delete process.env[TOKEN_ENV];
    process.chdir(cwd);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('T0 令牌、来源、路径与协议一致性', async () => {
    const post = (headers: Record<string, string>, p = '/mcp') => fetch(`http://127.0.0.1:${source.port}${p}`, {
      method: 'POST', body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    }).then((r) => r.status);
    const auth = { authorization: 'Bearer ' + token };
    assert.equal(await post({}), 401);
    assert.equal(await post({ authorization: 'Bearer ' + '0'.repeat(64) }), 401);
    assert.equal(await post({ ...auth, origin: 'https://evil.example' }), 403);
    assert.equal(await post(auth, '/admin'), 404);
    const report = await runConformance(direct);
    assert.deepEqual(report.checks.filter((c) => c.status === 'fail'), []);
  });

  it('T1 五域 18 项：同一水位下直查与 AgentPod 读到的业务数据一致', async () => {
    const wip = await viaDirect('mes.planning.read_orders', { view: 'work_in_process' });
    const work_order = wip.data.items[0].work_order;
    // 起点取来源自己的锚点；窗口参数是带偏移的时刻，不是运行分钟
    const from = wip.time_context.anchor.start_utc;
    const reads: Array<[string, Json]> = [
      ['mes.equipment.read_overview', { from }], ['mes.equipment.read_state_intervals', { limit: 20 }],
      ['mes.quality.read_overview', { from }], ['mes.quality.read_cohort', { from }],
      ['mes.quality.read_disposition_queue', {}], ['mes.quality.read_observation', { work_order }], ['mes.quality.read_batch_impact', {}],
      ['mes.warehouse.read_overview', {}], ['mes.warehouse.read_stock_position', {}], ['mes.warehouse.read_inventory_window', {}],
      ['mes.warehouse.read_material_readiness', { work_order }], ['mes.warehouse.read_inventory_cycle_count', {}],
      ['mes.planning.read_overview', {}], ['mes.planning.read_orders', { view: 'work_in_process' }], ['mes.planning.read_changes', { work_order }],
      ['mes.production.read_trend', { after: from }],
      ['mes.lean.read_overview', {}], ['mes.lean.read_work_order_flow', { work_order }],
    ];
    assert.equal(reads.length, 18);
    const failures: string[] = [];
    for (const [op, args] of reads) {
      try {
        const [a, b] = [await viaDirect(op, args), await viaAgentPod(op, args)];
        assert.equal(a.ok, true, JSON.stringify(a));
        assert.deepEqual(b.data, a.data);
        assert.equal(b.asOf, a.as_of);
        // 业务截止由来源给出，不用本机时间代替
        assert.equal(b.timeContext?.businessAsOf, a.time_context.business_as_of);
      } catch (e) {
        failures.push(op + '：' + (e as Error).message.slice(0, 300));
      }
    }
    assert.deepEqual(failures, []);
  });

  it('#193 工单号缺失、空白、null 或类型不对：AgentPod 在本地拒绝', async () => {
    for (const args of [{}, { work_order: '' }, { work_order: '  ' }, { work_order: null }, { work_order: 5 }]) {
      await assert.rejects(viaAgentPod('mes.lean.read_work_order_flow', args),
        (e: unknown) => e instanceof WorldError && e.code === 'INVALID_ARGUMENT', JSON.stringify(args));
    }
  });

  it('MOM-MCP#413 过滤后的日历过账是未知，不显示成 0', async () => {
    assert.equal(typeof (await viaAgentPod('mes.warehouse.read_overview', {})).data.calendar_postings, 'object');
    for (const args of [{ item_id: 'FRAME' }, { location: 'FG' }, { item_id: 'FRAME', location: 'FG' },
      // 有库存行的物料：空集会跳过字段核对，必须用非空结果才能验到
      { item_id: 'WA-RAW' }, { item_id: 'WA-RAW', location: 'RAW-01' }]) {
      const { data } = await viaAgentPod('mes.warehouse.read_overview', args);
      assert.ok('calendar_postings' in data && data.calendar_postings === null, JSON.stringify(args));
    }
  });

  it('MOM-MCP#414 小页遍历与同水位大页一致，无重复无遗漏', async () => {
    const whole = (await viaAgentPod('mes.planning.read_orders', { view: 'all', limit: 100 })).data as Json;
    // 续页必须带上首页的水位，否则来源拒绝，避免把两个时刻的数据拼在一起
    const at = { at_business_cursor: whole.business_cursor, at_snapshot_time: whole.snapshot_time };
    const read = (limit: number, offset: number) => viaAgentPod('mes.planning.read_orders', { view: 'all', limit, ...(offset ? { offset, ...at } : {}) });
    await assert.rejects(viaAgentPod('mes.planning.read_orders', { view: 'all', limit: 3, offset: 3 }),
      (e: unknown) => e instanceof WorldError && e.code === 'INVALID_CURSOR');
    assert.equal(whole.next_offset, null, '大页要能一次装下全部样本');
    const rows: unknown[] = [];
    let pages = 0;
    for (let offset: number | null = 0; offset !== null; pages++) {
      const page = (await read(3, offset)).data as Json;
      assert.equal(page.business_cursor, whole.business_cursor);
      rows.push(...page.items);
      offset = page.next_offset;
    }
    assert.ok(pages >= 3, '样本不足以验证多页');
    assert.deepEqual(rows, whole.items);
    assert.deepEqual(((await read(3, whole.items.length)).data as Json).items, []); // 末页之后是空页
  });

  it('C2 设备列表：标准绑定不需要 run_id，直接出真实清单', async () => {
    const events: StreamEvent[] = [];
    const handled = await desktopDeviceList({ prompt: '生成设备列表', contextConfig: { desktopWorldIds: [WORLD] } as never,
      emit: (e) => events.push(e), settings: DEFAULT_GATEWAY_SETTINGS });
    assert.equal(handled, true);
    const expected = (await viaDirect('mes.equipment.list', {})).data.equipment.length;
    const table = events.flatMap((e) => (e.type === 'a2ui_surface' ? e.surface.components : []))[0] as Json;
    assert.equal(table?.rows?.length, expected, JSON.stringify(events));
  });

  it('桌面主题：同一份真实回包分别声明为仿真和实时来源，试读结论一致', async () => {
    const read = async (live: boolean) => {
      const reg = new WorldRegistry();
      const backend = new McpWorldClient(await McpHttpCaller.connect(url(), { token }));
      if (live) {
        // 只改信封：去掉时间线、提交标记和业务截止，业务数据一字不动
        const query = backend.query.bind(backend);
        backend.query = async (...args) => {
          const result = await query(...args);
          return { ...result, timeContext: { kind: 'live_source', capturedAt: String(result.data.snapshot_time ?? result.asOf) } };
        };
      }
      reg.register({ worldId: WORLD, label: 'MOM', backend });
      try {
        const { ready } = await verifiedSuggestions(reg, await listDesktopWorldOptions(reg), normalizeSpec);
        return ready.map((r) => [r.id, r.status, r.reason ?? '']);
      } finally { await reg.close(); }
    };
    const simulated = await read(false);
    assert.ok(simulated.filter(([, status]) => status === 'verified').length >= 4, JSON.stringify(simulated));
    assert.deepEqual(await read(true), simulated);
  });

  it('T2 连续订阅：空页可续读，推进后读到新事件，至少四轮不重复', async () => {
    const reg = getWorldRegistry();
    let cursor = (await reg.observe(WORLD, { selection: { type: 'work_order' }, limit: 1 })).cursor!;
    const seen: string[] = [];
    const counts: number[] = [];
    for (let round = 0; round < 5; round++) {
      if (round === 2) await advance('binding.json', 3); // 前两轮是空页，第三轮起有事件
      const page = await reg.subscribe(WORLD, { cursor, limit: 5 });
      counts.push(page.events.length);
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
    }
    assert.deepEqual(counts.slice(0, 2), [0, 0]);
    assert.ok(counts[2] > 0, '推进后应读到事件');
    assert.equal(new Set(seen).size, seen.length);
  });

  it('MOM-MCP#412 同一地址换了来源：旧游标作废，重新读取后可续', async () => {
    const reg = getWorldRegistry();
    const observe = { selection: { type: 'work_order' }, limit: 1 };
    const raw = (await direct.callTool('world.observe', observe) as Json).cursor;
    const wrapped = (await reg.observe(WORLD, observe)).cursor!;
    // 同一来源重连：仍可续读
    await reg.refresh(WORLD);
    assert.ok(Array.isArray((await reg.subscribe(WORLD, { cursor: wrapped })).events));

    const { port } = source;
    await source.stop();
    await advance('restored.json', 5); // B 比 A 有更多事件
    source = await serve('restored.json', port);
    await direct.close().catch(() => {});
    direct = await McpHttpCaller.connect(url(), { token });
    assert.equal((await direct.callTool('world.subscribe', { cursor: raw }) as Json).code, 'CURSOR_EXPIRED');
    await reg.refresh(WORLD);
    await assert.rejects(reg.subscribe(WORLD, { cursor: wrapped }), (e: unknown) => e instanceof WorldError && e.code === 'CURSOR_EXPIRED');
    const fresh = await reg.observe(WORLD, observe);
    assert.deepEqual((await reg.subscribe(WORLD, { cursor: fresh.cursor! })).events, []);
  });
});
