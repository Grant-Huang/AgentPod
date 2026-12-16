/**
 * 外部世界的「连接 / 断开」（只写策略文件，可逆）。
 *
 * 要守住的几条：
 *  - 断开立刻生效：模型的 world_list 里看不到、调用被拒（与「不存在」同一种报错）、后端被关闭、不再被探测；
 *  - 同业务域的另一个世界立刻恢复，不用等缓存过期或手动刷新（业务域声明在断开时就清掉）；
 *  - 状态记在策略文件里，重启后仍然断开，且断开的世界不会被握手；
 *  - 连接时同业务域已有权威来源：没确认就什么都不改；确认后「断一个、连一个」一次落盘；
 *  - 连不上的世界不会被标成已连接；落盘失败不留下界面和文件不一致的状态；
 *  - 世界在握手途中被断开，这份握手结果不能再把业务域声明登记回去。
 * 注册表层用内存里的假后端（可数调用次数、可手动放行握手）；接口层用真实 express 与真实 stdio 假世界服务。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import { FileWorldPolicy, getWorldRegistry, runWorldTool, WorldError, WorldRegistry, type WorldBackend, type WorldCapabilities } from '../server/world/index.ts';
import { hasConfiguredWorlds, resetWorldRegistryForTests } from '../server/world/config.ts';
import { worldRouter } from '../server/world/routes.ts';
import { summarizeDomainAuthorities, summarizeMultiRoleSystems } from '../src/shared/worldDomains.ts';

const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;
const CAPS: WorldCapabilities = { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [] };

/** 内存里的假后端：数握手 / 关闭次数；fail 时握手失败；gate 非空时握手卡住直到手动放行。 */
function mem(opts: { fail?: boolean; gate?: Promise<void> } = {}) {
  const calls = { caps: 0, closed: 0 };
  const backend: WorldBackend = {
    async capabilities() {
      calls.caps += 1;
      if (opts.gate) await opts.gate;
      if (opts.fail) throw new WorldError('WORLD_UNAVAILABLE', '进程已退出');
      return CAPS;
    },
    async observe() {
      return { asOf: '2026-12-11T00:00:00Z', consistency: 'consistent', cursor: null, objects: [] };
    },
    async close() {
      calls.closed += 1;
    },
  };
  return { backend, calls };
}

/** 数 setConnections 调用次数：切换权威来源必须是一次落盘。 */
class CountingPolicy extends FileWorldPolicy {
  saves = 0;
  override setConnections(...a: Parameters<FileWorldPolicy['setConnections']>): void {
    this.saves += 1;
    super.setConnections(...a);
  }
}

describe('连接 / 断开：注册表', () => {
  let dir = '';
  let file = '';
  const open: WorldRegistry[] = [];
  const make = (policy?: FileWorldPolicy) => {
    const reg = new WorldRegistry(policy);
    open.push(reg);
    return reg;
  };
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldconn-'));
  });
  afterEach(async () => {
    await Promise.all(open.splice(0).map((r) => r.close()));
    fs.rmSync(path.join(dir, 'policy.json'), { force: true });
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const policy = () => {
    file = path.join(dir, 'policy.json');
    return new CountingPolicy(file);
  };
  const observe = (reg: WorldRegistry, id: string) => reg.observe(id, { selection: { type: 'work_order' } });

  it('断开：world_list 里没有、调用被拒（ACCESS_DENIED）、总览标为 disconnected 并保留业务域、后端被关闭一次', async () => {
    const reg = make(policy());
    const a = mem();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend, domain: 'erp' });
    assert.equal(((await reg.list()) as any[]).length, 1);
    await reg.disconnect('a');
    assert.deepEqual(await reg.list(), [], '模型视野里没有它');
    await assert.rejects(() => observe(reg, 'a'), code('ACCESS_DENIED'));
    await assert.rejects(() => reg.capabilities('a'), code('ACCESS_DENIED'));
    const [ov] = await reg.overview();
    assert.equal(ov.status, 'disconnected');
    assert.deepEqual(ov.operations, []);
    assert.equal(ov.domain?.id, 'erp', '业务域保留，设置页才能把它归到备用');
    assert.match(String(ov.reason), /已断开/);
    assert.equal(a.calls.closed, 1);
    const capsBefore = a.calls.caps;
    await reg.list();
    await reg.overview();
    assert.equal(a.calls.caps, capsBefore, '断开后不再握手');
    assert.equal(reg.activeSize(), 0);
    assert.equal(reg.size(), 1);
  });

  it('同业务域的另一个世界立刻恢复，不用等缓存过期或刷新', async () => {
    const reg = make(policy());
    reg.register({ worldId: 'a', label: 'A', backend: mem().backend, domain: 'mes' });
    reg.register({ worldId: 'b', label: 'B', backend: mem().backend, domain: 'mes' });
    const before = await reg.overview();
    assert.deepEqual(before.map((w) => w.status), ['conflict', 'conflict'], '同域两个都在线：一起被拒绝');
    await reg.disconnect('a');
    const after = await reg.overview();
    assert.deepEqual(after.map((w) => [w.worldId, w.status]), [['a', 'disconnected'], ['b', 'ok']]);
    assert.equal(((await reg.list()) as any[]).map((w) => w.worldId).join(), 'b');
  });

  it('状态记在策略文件里：新的注册表读同一个文件仍是断开，且断开的世界不会被握手', async () => {
    const p = policy();
    const r1 = make(p);
    r1.register({ worldId: 'a', label: 'A', backend: mem().backend, domain: 'crm' });
    await r1.disconnect('a');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk.disconnected.a.domain, 'crm');
    const m = mem();
    const r2 = make(new FileWorldPolicy(file));
    r2.register({ worldId: 'a', label: 'A', backend: m.backend, domain: 'crm' });
    assert.equal(r2.isDisconnected('a'), true);
    assert.deepEqual(await r2.list(), []);
    assert.equal((await r2.overview())[0].status, 'disconnected');
    assert.equal(m.calls.caps, 0, '重启后断开的世界不被握手');
  });

  it('旧策略文件（没有 disconnected 字段）照常读取；记录里的坏条目被忽略', () => {
    const f = path.join(dir, 'old.json');
    fs.writeFileSync(f, JSON.stringify({ version: 1, disabledOps: { w: ['op1'] }, baseline: {} }));
    const old = new FileWorldPolicy(f);
    assert.equal(old.disconnected('w'), undefined);
    assert.deepEqual([...old.disabledOps('w')], ['op1']);
    fs.writeFileSync(f, JSON.stringify({ version: 1, disabledOps: {}, baseline: {}, disconnected: { good: { at: 't', domain: 'erp' }, bad1: 5, bad2: { domain: 'erp' }, bad3: null } }));
    const p = new FileWorldPolicy(f);
    assert.deepEqual(p.disconnected('good'), { at: 't', domain: 'erp' });
    for (const k of ['bad1', 'bad2', 'bad3']) assert.equal(p.disconnected(k), undefined, k);
    fs.rmSync(f, { force: true });
  });

  it('重新连接：握手一次后恢复可用；对已连接的世界是幂等的', async () => {
    const reg = make(policy());
    const m = mem();
    reg.register({ worldId: 'a', label: 'A', backend: m.backend, domain: 'wms' });
    assert.deepEqual(await reg.connect('a'), { ok: true, replaced: [] }, '本来就连着：什么都不做');
    await reg.disconnect('a');
    await reg.disconnect('a'); // 幂等
    assert.equal(m.calls.closed, 1);
    assert.deepEqual(await reg.connect('a'), { ok: true, replaced: [] });
    assert.equal(reg.isDisconnected('a'), false);
    assert.equal(((await reg.list()) as any[])[0].worldId, 'a');
    await observe(reg, 'a');
  });

  it('连接时同业务域已有权威来源：没确认什么都不改；确认后断一个连一个，只落盘一次', async () => {
    const p = policy();
    const reg = make(p);
    const a = mem();
    const b = mem();
    reg.register({ worldId: 'a', label: '旧 ERP', backend: a.backend, domain: 'erp' });
    reg.register({ worldId: 'b', label: '新 ERP', backend: b.backend, domain: 'erp' });
    await reg.disconnect('b');
    p.saves = 0;
    const text = fs.readFileSync(file, 'utf8');

    const ask = await reg.connect('b');
    assert.deepEqual(ask, { ok: false, needsReplace: true, domain: { id: 'erp', label: 'ERP' }, conflictWorlds: [{ worldId: 'a', label: '旧 ERP' }] });
    assert.equal(p.saves, 0, '没确认：不落盘');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.equal(reg.isDisconnected('a'), false);
    assert.equal(reg.isDisconnected('b'), true);
    assert.equal(a.calls.closed, 0);

    const done = await reg.connect('b', { replace: true });
    assert.deepEqual(done, { ok: true, replaced: [{ worldId: 'a', label: '旧 ERP' }] });
    assert.equal(p.saves, 1, '切换是一次落盘');
    assert.equal(reg.isDisconnected('a'), true);
    assert.equal(reg.isDisconnected('b'), false);
    assert.equal(a.calls.closed, 1, '被替换的世界后端被关闭');
    assert.equal(((await reg.list()) as any[]).map((w) => w.worldId).join(), 'b');
    await assert.rejects(() => observe(reg, 'a'), code('ACCESS_DENIED'));
    await observe(reg, 'b');
  });

  it('其他业务域的世界不受影响；other 业务域不参加互斥所以直接连上', async () => {
    const reg = make(policy());
    reg.register({ worldId: 'e', label: 'E', backend: mem().backend, domain: 'erp' });
    reg.register({ worldId: 'm', label: 'M', backend: mem().backend, domain: 'mes' });
    reg.register({ worldId: 'o1', label: 'O1', backend: mem().backend, domain: 'other' });
    reg.register({ worldId: 'o2', label: 'O2', backend: mem().backend, domain: 'other' });
    await reg.disconnect('m');
    assert.deepEqual(await reg.connect('m'), { ok: true, replaced: [] }, 'mes 域没有别人，erp 在线不挡路');
    await reg.disconnect('o1');
    assert.deepEqual(await reg.connect('o1'), { ok: true, replaced: [] }, 'other 不互斥');
    assert.equal(reg.isDisconnected('e'), false);
  });

  it('连不上的世界：连接失败、保持断开、原因是固定短语；不碰别的世界', async () => {
    const reg = make(policy());
    const a = mem();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend, domain: 'erp' });
    reg.register({ worldId: 'b', label: 'B', backend: mem({ fail: true }).backend, domain: 'erp' });
    await reg.disconnect('b');
    await assert.rejects(() => reg.connect('b', { replace: true }), code('WORLD_UNAVAILABLE'));
    assert.equal(reg.isDisconnected('b'), true, '没握手成功就不算连上');
    assert.equal(reg.isDisconnected('a'), false, '握手失败时不能先把原来的权威断了');
  });

  it('握手进行中被断开：这份结果作废，不能把业务域声明登记回去（否则同域的另一个世界被误判冲突）', async () => {
    const reg = make(policy());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    reg.register({ worldId: 'a', label: 'A', backend: mem({ gate }).backend, domain: 'mes' });
    reg.register({ worldId: 'b', label: 'B', backend: mem().backend, domain: 'mes' });
    const pending = reg.capabilities('a'); // a 的握手卡住
    await new Promise((r) => setImmediate(r));
    await reg.disconnect('a');
    release();
    await assert.rejects(() => pending, code('ACCESS_DENIED'));
    const ov = await reg.overview();
    assert.equal(ov.find((w) => w.worldId === 'b')!.status, 'ok', 'b 不能因为 a 的陈旧声明而冲突');
  });

  it('对照源：权威世界断开后对照源一并不可用，重新连接后恢复', async () => {
    const reg = make(policy());
    reg.register({ worldId: 'auth', label: '权威', backend: mem().backend, domain: 'mes' });
    reg.register({ worldId: 'cmp', label: '对照', backend: mem().backend, domain: 'mes', comparisonOf: 'auth' });
    assert.equal((await reg.overview()).find((w) => w.worldId === 'cmp')!.status, 'ok');
    await reg.disconnect('auth');
    const cmp = (await reg.overview()).find((w) => w.worldId === 'cmp')!;
    assert.equal(cmp.status, 'unavailable');
    assert.match(String(cmp.reason), /权威世界不可用/);
    await assert.rejects(() => reg.capabilities('cmp', 'desktop'), code('ACCESS_DENIED'));
    await reg.connect('auth');
    assert.equal((await reg.overview()).find((w) => w.worldId === 'cmp')!.status, 'ok');
  });

  it('没有策略存储：断开 / 连接都明确报错，不假装成功', async () => {
    const reg = make();
    reg.register({ worldId: 'a', label: 'A', backend: mem().backend });
    await assert.rejects(() => reg.disconnect('a'), code('UNSUPPORTED_CAPABILITY'));
    await assert.rejects(() => reg.connect('a'), code('UNSUPPORTED_CAPABILITY'));
  });

  it('不存在的世界与无权同一种报错', async () => {
    const reg = make(policy());
    await assert.rejects(() => reg.disconnect('nope'), code('ACCESS_DENIED'));
    await assert.rejects(() => reg.connect('nope'), code('ACCESS_DENIED'));
  });

  it('落盘失败：报错，且内存里的状态撤回（不会界面显示已断开、重启后又连上）', async () => {
    const sub = path.join(dir, 'gone-soon');
    fs.mkdirSync(sub);
    const f = path.join(sub, 'policy.json');
    const p = new FileWorldPolicy(f);
    const reg = make(p);
    const m = mem();
    reg.register({ worldId: 'a', label: 'A', backend: m.backend });
    fs.rmSync(sub, { recursive: true, force: true }); // 目录没了，写文件必然失败
    await assert.rejects(() => reg.disconnect('a'));
    assert.equal(reg.isDisconnected('a'), false, '内存状态撤回');
    assert.equal(m.calls.closed, 0, '没落盘就不关后端');
    assert.equal(((await reg.list()) as any[]).length, 1, '世界照常可用');
  });
});

describe('连接 / 断开：业务域汇总', () => {
  const w = (worldId: string, status: 'ok' | 'disconnected' | 'conflict', extra: Record<string, unknown> = {}) => ({ worldId, label: worldId.toUpperCase(), status, domain: { id: 'erp', label: 'ERP', from: 'config' as const }, ...extra });
  const erp = (list: Parameters<typeof summarizeDomainAuthorities>[0]) => summarizeDomainAuthorities(list).find((d) => d.domainId === 'erp')!;

  it('一个在线 + 一个已断开：状态是 assigned，断开的进备用，不算冲突', () => {
    const d = erp([w('a', 'ok'), w('b', 'disconnected')]);
    assert.equal(d.state, 'assigned');
    assert.deepEqual(d.worlds.map((x) => x.worldId), ['a']);
    assert.deepEqual(d.standby, [{ worldId: 'b', label: 'B' }]);
  });

  it('两个在线才是冲突；全部断开是 unassigned，备用都在', () => {
    assert.equal(erp([w('a', 'ok'), w('b', 'ok')]).state, 'conflict');
    const none = erp([w('a', 'disconnected'), w('b', 'disconnected')]);
    assert.equal(none.state, 'unassigned');
    assert.equal(none.standby.length, 2);
  });

  it('多角色汇总忽略已断开的世界：同一系统的两个身份，断开一个后不再算多角色', () => {
    const src = { system: 'odoo', label: 'Odoo' };
    const as = (status: 'ok' | 'disconnected') => [
      w('a', 'ok', { source: src }),
      w('b', status, { source: src, domain: { id: 'mes', label: 'MES/MOM', from: 'config' as const } }),
    ];
    const both = summarizeMultiRoleSystems(as('ok'));
    assert.equal(both.length, 1);
    assert.deepEqual(both[0].roles.map((x) => x.worldId).sort(), ['a', 'b']);
    assert.deepEqual(summarizeMultiRoleSystems(as('disconnected')), []);
  });
});

describe('连接 / 断开：/api/world 接口（真实 express + 真实 stdio 假世界）', () => {
  const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldconnroutes-'));
    process.chdir(dir);
    const app = express();
    app.use('/api/world', worldRouter());
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    for (const f of ['.agentpod_worlds.json', '.agentpod_world_policy.json']) fs.rmSync(path.join(dir, f), { force: true });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeCfg = (worlds: Array<{ id: string; env?: Record<string, string> }>) =>
    fs.writeFileSync(
      path.join(dir, '.agentpod_worlds.json'),
      JSON.stringify({ worlds: worlds.map((x) => ({ id: x.id, label: x.id.toUpperCase(), type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', ...(x.env ?? {}) } })) }),
    );
  const send = async (method: string, p: string, body?: unknown) =>
    fetch(url + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const statuses = async () => Object.fromEntries(((await send('GET', '/api/world/overview')).body.worlds as any[]).map((x) => [x.worldId, x.status]));

  it('请求体不合法 → 400；不存在的世界 → 404', async () => {
    writeCfg([{ id: 'w' }]);
    assert.equal((await send('PUT', '/api/world/w/connection', {})).status, 400);
    assert.equal((await send('PUT', '/api/world/w/connection', { connected: 'no' })).status, 400);
    assert.equal((await send('PUT', '/api/world/w/connection', { connected: true, replace: 'yes' })).status, 400);
    assert.equal((await send('PUT', '/api/world/nope/connection', { connected: false })).status, 404);
  });

  it('断开 → 总览 disconnected、模型的 world_list 里没有、工具面里没有 world 工具；重新连接恢复', async () => {
    writeCfg([{ id: 'w' }]);
    assert.equal(hasConfiguredWorlds(), true);
    assert.equal(((await runWorldTool('world_list', {})) as any).worlds.length, 1);
    const off = await send('PUT', '/api/world/w/connection', { connected: false });
    assert.deepEqual(off.body, { ok: true, connected: false });
    assert.deepEqual(await statuses(), { w: 'disconnected' });
    assert.equal(((await runWorldTool('world_list', {})) as any).worlds.length, 0, '模型看不到它');
    assert.equal(hasConfiguredWorlds(), false, '全部断开等于没有世界：world 工具不再出现在模型工具面里');
    const on = await send('PUT', '/api/world/w/connection', { connected: true });
    assert.deepEqual(on.body, { ok: true, connected: true, replaced: [] });
    assert.deepEqual(await statuses(), { w: 'ok' });
    assert.equal(hasConfiguredWorlds(), true);
  });

  it('同业务域已有权威来源：409 + 要不要切换；不确认不改任何状态；确认后一次切换', async () => {
    writeCfg([{ id: 'a', env: { INSTANCE: 'plant-a' } }, { id: 'b', env: { INSTANCE: 'plant-b' } }]);
    assert.deepEqual(await statuses(), { a: 'conflict', b: 'conflict' }, '两个 mes 世界同时在线：互相拒绝（现有规则不变）');
    await send('PUT', '/api/world/b/connection', { connected: false });
    assert.deepEqual(await statuses(), { a: 'ok', b: 'disconnected' }, 'b 一断开，a 立刻恢复');

    const ask = await send('PUT', '/api/world/b/connection', { connected: true });
    assert.equal(ask.status, 409);
    assert.equal(ask.body.needsReplace, true);
    assert.deepEqual(ask.body.conflictWorlds, [{ worldId: 'a', label: 'A' }]);
    assert.deepEqual(ask.body.domain, { id: 'mes', label: 'MES/MOM' });
    assert.deepEqual(await statuses(), { a: 'ok', b: 'disconnected' }, '没确认：状态不变');

    const done = await send('PUT', '/api/world/b/connection', { connected: true, replace: true });
    assert.equal(done.status, 200);
    assert.deepEqual(done.body.replaced, [{ worldId: 'a', label: 'A' }]);
    assert.deepEqual(await statuses(), { a: 'disconnected', b: 'ok' });
    assert.deepEqual(((await runWorldTool('world_list', {})) as any).worlds.map((x: any) => x.world_id), ['b']);
  });

  it('响应里没有任何连接信息（命令、参数、环境变量）', async () => {
    writeCfg([{ id: 'a' }, { id: 'b' }]);
    await send('PUT', '/api/world/b/connection', { connected: false });
    const texts = [JSON.stringify((await send('PUT', '/api/world/b/connection', { connected: true })).body), JSON.stringify((await send('GET', '/api/world/overview')).body)];
    for (const text of texts) for (const leaked of [process.execPath, 'fake-world-server', 'envFromHost', '"command"', '"args"']) assert.ok(!text.includes(leaked), `不应泄露 ${leaked}`);
  });
});
