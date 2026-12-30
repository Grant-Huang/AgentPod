import { describeEvidence } from '../src/shared/worldEvidence.ts';
/**
 * World 配置、懒连接与模型工具测试。
 *  - 配置解析：合法 / 各种非法项都有明确报错
 *  - 懒连接：用到才启动；并发首次调用只启动一次；通道故障后下一次调用重新拉起；业务错误不丢连接
 *  - 工具：world_list / world_observe / world_poll 端到端（真实 stdio 子进程 = 假世界服务，说 World Protocol）；
 *          未配置世界时不暴露；错误统一为 ok:false + 错误码
 */
import { invokeManifestOperation } from '../server/desktops.ts';
import { extractTimeBasis, type DesktopManifest } from '../src/shared/desktopTypes.ts';
import { reloadWorldRegistry } from '../server/world/config.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  getWorldRegistry,
  hasConfiguredWorlds,
  LazyWorldBackend,
  parseWorldConfig,
  runWorldTool,
  WorldError,
  type WorldBackend,
  type WorldConfigEntry,
} from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { ReferenceLedger } from '../server/world/queryGuard.ts';
import { listAllTools } from '../server/skills.ts';

const FAKE_WORLD = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const entry = (over: Partial<WorldConfigEntry> = {}): WorldConfigEntry => ({
  id: 'w', label: 'W', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], ...over,
});

describe('parseWorldConfig', () => {
  it('合法配置通过', () => {
    assert.equal(parseWorldConfig({ worlds: [entry()] }).length, 1);
  });
  it('非法项报出第几项与原因', () => {
    assert.throws(() => parseWorldConfig({}), /缺少 worlds/);
    assert.throws(() => parseWorldConfig({ worlds: [entry({ id: 'bad id!' })] }), /第 1 项.*id/);
    assert.throws(() => parseWorldConfig({ worlds: [entry(), entry()] }), /第 2 项.*重复/);
    assert.throws(() => parseWorldConfig({ worlds: [entry({ type: 'x' as any })] }), /type/);
    // 运行/世界由服务端启动参数决定，配置里没有 runId 这个概念
    assert.equal(parseWorldConfig({ worlds: [entry()] }).length, 1);
    assert.throws(() => parseWorldConfig({ worlds: [entry({ args: [1] as any })] }), /args/);
  });
});

describe('LazyWorldBackend', () => {
  const CAPS = {
    accessMode: 'evented', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'per_source', actions: [],
  } as any;
  /** 桩后端：dead=true 时每次调用都报通道失效；否则 observe 正常、subscribe 报游标过期（业务错误） */
  const stub = (dead: boolean): WorldBackend => ({
    async capabilities() {
      if (dead) throw new WorldError('WORLD_UNAVAILABLE', 'gone');
      return CAPS;
    },
    async observe() {
      if (dead) throw new WorldError('WORLD_UNAVAILABLE', 'gone');
      return { objects: [{ ref: { type: 'work_order', id: 'WO-1' }, state: {}, observedAt: 'T' }], asOf: 'T', cursor: '0', consistency: 'per_source' } as any;
    },
    async subscribe() {
      throw new WorldError('CURSOR_EXPIRED', 'old');
    },
    async close() {},
  });
  /** 记录启动次数的假启动函数 */
  function counted(behavior: (n: number) => 'ok' | 'dead') {
    let launches = 0;
    const launch = async () => stub(behavior(++launches) === 'dead');
    return { launch, count: () => launches };
  }
  const req = { selection: { type: 'work_order' } };

  it('构造时不启动；并发首次调用只启动一次', async () => {
    const c = counted(() => 'ok');
    const b = new LazyWorldBackend(c.launch);
    assert.equal(c.count(), 0, '只是创建不启动子进程');
    await Promise.all([b.observe(req), b.observe(req)]);
    assert.equal(c.count(), 1);
  });

  it('通道故障后：当次报 WORLD_UNAVAILABLE，下一次调用重新拉起', async () => {
    const c = counted((n) => (n === 1 ? 'dead' : 'ok'));
    const b = new LazyWorldBackend(c.launch);
    await assert.rejects(b.observe(req), { code: 'WORLD_UNAVAILABLE' });
    assert.equal(c.count(), 1, '同一次调用内不自动重试');
    const r = await b.observe(req);
    assert.equal(r.objects.length, 1);
    assert.equal(c.count(), 2);
  });

  it('业务错误（游标过期）不丢连接', async () => {
    const c = counted(() => 'ok');
    const b = new LazyWorldBackend(c.launch);
    await assert.rejects(b.subscribe({ cursor: '1' }), { code: 'CURSOR_EXPIRED' });
    await assert.rejects(b.subscribe({ cursor: '1' }), { code: 'CURSOR_EXPIRED' });
    assert.equal(c.count(), 1);
  });

  it('启动失败也是 WORLD_UNAVAILABLE，且下次可重试', async () => {
    let n = 0;
    const b = new LazyWorldBackend(async () => {
      if (++n === 1) throw new WorldError('WORLD_UNAVAILABLE', '起不来');
      return stub(false);
    });
    await assert.rejects(b.observe(req), { code: 'WORLD_UNAVAILABLE' });
    assert.equal((await b.observe(req)).objects.length, 1);
  });
});

describe('world 工具（真实 stdio 子进程）', () => {
  const origCwd = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtools-'));
    process.chdir(dir);
  });
  afterEach(() => {
    resetWorldRegistryForTests();
    fs.rmSync(path.join(dir, '.agentpod_worlds.json'), { force: true });
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeCfg = (worlds: unknown[]) => fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds }));

  it('未配置世界：不暴露工具；工具调用返回空清单', async () => {
    assert.equal(hasConfiguredWorlds(), false);
    assert.deepEqual(await runWorldTool('world_list', {}), { ok: true, worlds: [] });
  });

  it('漏填 world_id：说明缺少参数，不说成无权访问', async () => {
    const r = await runWorldTool('world_describe', {});
    assert.equal(r.code, 'INVALID_ARGUMENT');
    assert.match(String(r.error), /缺少 world_id/);
  });
  it('配置有误：不拖垮服务，按"没有世界"处理', async () => {
    writeCfg([{ id: 'x' }]);
    assert.equal(hasConfiguredWorlds(), false);
  });

  it('工具中心登记了三个 world 工具', () => {
    const ids = listAllTools().map((t) => t.id);
    for (const id of ['world_list', 'world_observe', 'world_poll']) assert.ok(ids.includes(id as any), id);
  });

  it('站点、未验证产线、隐藏运行号、时间窗经卡片、模型与实时桌面一致，换实例后重新取数', async () => {
    const configure = (instance: string) => writeCfg([entry({ env: { CARD: 'on', INSTANCE: instance, TEST_PLANT: instance } })]);
    configure('A');
    const manifest: DesktopManifest = {
      worldIds: ['w'], intents: [], acceptsParams: [],
      operations: [{ id: 'order', label: '工单', access: 'read', worldId: 'w', operationId: 'work_order:get', mode: 'observe_get' }],
    };
    const read = async (session: string) => (await invokeManifestOperation(manifest, getWorldRegistry(), {
      mode: 'runtime', bindingId: 'order', params: { object_id: 'WO-1', limit: 1 }, runSessionId: session,
    })).body;
    const details: any = await runWorldTool('world_describe', { world_id: 'w', operation_id: 'mes.work_order.read_status' });
    const observed: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order', object_id: 'WO-1', limit: 1 });
    const a = await read('first');
    assert.equal(a.ok, true);
    assert.deepEqual(a.scope, details.operations[0].scope);
    assert.deepEqual(observed.scope, a.scope);
    assert.doesNotMatch(JSON.stringify([details, observed, a]), /internal-123|private|secret/);
    assert.match(describeEvidence(a), /SITE-A.*未验证.*run=未公开.*08:00-12:00.*本页最多 1 条.*不代表全厂/);
    assert.match(describeEvidence({ truncated: true, scope: null }), /范围未声明.*时间窗未声明.*结果已截断/);
    configure('B');
    await reloadWorldRegistry();
    const b = await read('after');
    assert.equal(b.sourceChanged, true);
    assert.equal(a.sourceFingerprint?.instance, 'A');
    assert.equal(b.sourceFingerprint?.instance, 'B');
    assert.notEqual(b.readSession, a.readSession);
    assert.notDeepEqual(a.objects, b.objects);
    const poll: any = await runWorldTool('world_poll', { world_id: 'w', cursor: observed.cursor });
    assert.equal(poll.code, 'CURSOR_EXPIRED');
    await getWorldRegistry().setOperationEnabled('w', 'mes.work_order.read_status', false);
    assert.equal((await read('revoked')).code, 'ACCESS_DENIED');
  });

  it('基础卡片缺域时拒绝模型与桌面，补齐并重载后透传观测和事件时间基', async () => {
    const world = entry({ env: { TIME_BASE: 'on', FAKE_START: '0' } });
    writeCfg([world]);
    const manifest: DesktopManifest = {
      worldIds: ['w'], intents: [], acceptsParams: [],
      operations: [
        { id: 'orders', label: '工单', access: 'read', worldId: 'w', operationId: 'work_order:list', mode: 'observe_list' },
        { id: 'events', label: '事件', access: 'read', worldId: 'w', operationId: 'events', mode: 'subscribe' },
      ],
    };
    const desktop = async (bindingId: string, params = {}, scope = 'valid') =>
      (await invokeManifestOperation(manifest, getWorldRegistry(), { mode: 'runtime', bindingId, params }, scope)).body;
    const observe = async (): Promise<any> => runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order' });
    assert.equal((await observe()).code, 'ACCESS_DENIED');
    assert.equal((await desktop('orders', {}, 'missing')).code, 'ACCESS_DENIED');
    writeCfg([{ ...world, domain: 'mes' }]);
    await reloadWorldRegistry();
    const snap = await observe();
    const page: any = await runWorldTool('world_poll', { world_id: 'w', cursor: snap.cursor });
    const empty: any = await runWorldTool('world_poll', { world_id: 'w', cursor: page.next_cursor });
    assert.deepEqual(empty.events, []);
    const orders = await desktop('orders');
    const events = await desktop('events', { cursor: orders.nextCursor });
    for (const result of [snap, page, empty, orders, events]) {
      assert.equal(extractTimeBasis(result)?.timeBase, 'rfc3339');
    }
    assert.equal(snap.clock, 120);
    assert.equal(orders.clock, 120);
    assert.equal(orders.as_of, '2026-12-11T00:00:00Z');
    assert.equal(page.events[0].clock, 45);
    assert.equal((events.events![0] as any).clock, 45);
    assert.equal(page.events[0].occurred_at, undefined);
  });

  it('list → observe → poll 全链路：游标续读、去重用事件 id、错误统一为 ok:false 且不转发服务端 message', async () => {
    // FAKE_START=2：observe 的游标落在第 2 个事件之后，续读应收到 ev-3 起的事件
    writeCfg([{ id: 'w', label: 'W', domain: 'mes', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env: { FAKE_START: '2' } }]);
    assert.equal(hasConfiguredWorlds(), true);

    const list: any = await runWorldTool('world_list', {});
    assert.deepEqual(list.worlds, [{ world_id: 'w', label: 'W', access_mode: 'evented', domain: 'MES/MOM' }]);

    const obs: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order', limit: 3 });
    assert.equal(obs.ok, true);
    assert.equal(obs.count, 3);
    assert.equal(obs.objects[0].id, 'WO-1');
    assert.equal(obs.objects[1].state.reason, 'material', 'state 内容原样透传');
    assert.ok(obs.cursor);

    const poll: any = await runWorldTool('world_poll', { world_id: 'w', cursor: obs.cursor, limit: 2 });
    assert.equal(poll.ok, true);
    assert.deepEqual(poll.events.map((e: any) => e.id), ['ev-3', 'ev-4']);
    assert.equal(poll.events[0].payload.some_key, 'kept-as-is', 'payload 键名不被改写');
    const poll2: any = await runWorldTool('world_poll', { world_id: 'w', cursor: poll.next_cursor });
    assert.deepEqual(poll2.events.map((e: any) => e.id), ['ev-5']);
    const poll3: any = await runWorldTool('world_poll', { world_id: 'w', cursor: poll2.next_cursor });
    assert.equal(poll3.count, 0);
    assert.ok(poll3.next_cursor, '空页也返回游标');

    // 错误：未注册世界 / 瞎编游标 / 不支持的对象类型，全部 ok:false + 错误码，不抛异常
    const noWorld: any = await runWorldTool('world_observe', { world_id: 'nope', object_type: 'work_order' });
    assert.deepEqual([noWorld.ok, noWorld.code], [false, 'ACCESS_DENIED']);
    // 漏填 world_id 是参数问题，不能报成“无权访问”，否则模型会让用户去查授权（#271 第 4 项）
    for (const tool of ['world_describe', 'world_observe', 'world_poll', 'world_query'] as const) {
      const missing: any = await runWorldTool(tool, { operation: 'x', object_type: 'work_order', cursor: 'c' });
      assert.deepEqual([missing.ok, missing.code], [false, 'INVALID_ARGUMENT'], tool);
      assert.match(missing.error, /world_id/);
    }
    const fake: any = await runWorldTool('world_poll', { world_id: 'w', cursor: '3' });
    assert.deepEqual([fake.ok, fake.code], [false, 'ACCESS_DENIED'], '不是本世界发出的游标被拒');
    const badType: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'secret' });
    assert.deepEqual([badType.ok, badType.code], [false, 'UNSUPPORTED_CAPABILITY']);
    assert.ok(!JSON.stringify(badType).includes('SECRET'), '服务端 message 不得转发给模型');
    await getWorldRegistry().close();
  });

  it('来源登记了班次状态时，同一份回包不再说当班和上一班不可用（否则模型会照抄“不可用”）', async () => {
    writeCfg([{ id: 'mes', label: 'MES', domain: 'mes', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', ATTAINMENT: 'on', SHIFTS: 'on' } }]);
    const shifts: any = await runWorldTool('world_query', { world_id: 'mes', operation: 'mes.production.shifts', arguments_json: '{}' }, { refs: new ReferenceLedger() });
    assert.equal(shifts.ok, true, JSON.stringify(shifts));
    assert.deepEqual([shifts.registered_shifts.lines[0].previous_shift.shift, shifts.registered_shifts.lines[0].previous_shift.local_date], ['B', '2026-12-26']);
    assert.ok(!('previous_shift' in shifts.relative_window) && !('current_shift' in shifts.relative_window));
    // 其他查询没有班次清单，写明去哪里查，而不是只说不可用
    const order: any = await runWorldTool('world_query', { world_id: 'mes', operation: 'mes.work_order.find', arguments_json: '{"order_number":"WO-1"}' }, { refs: new ReferenceLedger() });
    assert.match(order.relative_window.previous_shift.reason, /mes\.production\.shifts.*registered_shifts/);
    assert.equal(order.relative_window.previous_shift.kind, 'unavailable', JSON.stringify(order));
    await getWorldRegistry().close();
  });

  it('同一次分析读取两个世界时，服务端给出相对日期和对账结论', async () => {
    writeCfg([
      { id: 'mes', label: 'MES', domain: 'mes', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env: { CARD: 'on', BINDING: 'on', TIME_CONTEXT: 'on', TIME_BASE: 'on' } },
      { id: 'erp', label: 'ERP', domain: 'erp', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env: { CARD: 'on', DOMAIN: 'erp', BINDING: 'per_request', TIME_CONTEXT: 'on' } },
    ]);
    const { TimeSliceLedger } = await import('../server/world/timeSliceLedger.ts');
    const timeSlices = new TimeSliceLedger();
    const mes: any = await runWorldTool('world_observe', { world_id: 'mes', object_type: 'work_order', limit: 1 }, { timeSlices });
    assert.equal(mes.ok, true);
    assert.equal(mes.relative_window.today.date, '2026-01-15');
    assert.equal(mes.relative_window.previous_shift.kind, 'unavailable');
    assert.equal(mes.reconcile, undefined);
    const erp: any = await runWorldTool('world_observe', { world_id: 'erp', object_type: 'work_order', limit: 1 }, { timeSlices });
    assert.equal(erp.ok, true);
    assert.equal(erp.reconcile.status, 'incomparable');
    assert.match(erp.reconcile.reason, /不可精确对账|覆盖/);
    await getWorldRegistry().close();
  });

  it('子进程起不来：world_list 标记不可用，observe 返回 WORLD_UNAVAILABLE', async () => {
    writeCfg([{ id: 'dead', label: 'Dead', type: 'mcp-world', command: '/no/such/bin', args: [] }]);
    const list: any = await runWorldTool('world_list', {});
    assert.deepEqual(list.worlds, [{ world_id: 'dead', label: 'Dead', unavailable: true }]);
    const obs: any = await runWorldTool('world_observe', { world_id: 'dead', object_type: 'work_order' });
    assert.deepEqual([obs.ok, obs.code], [false, 'WORLD_UNAVAILABLE']);
  });
});
