/**
 * 按操作收窄与来源变化（docs/WORLD_CARD_V1_1.md §5）：
 * AgentPod 只能关掉世界提供的操作，不能拓宽；来源系统换了，旧游标作废。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { FileWorldPolicy, McpStdioCaller, McpWorldClient, WorldError, WorldRegistry, fingerprintOf } from '../server/world/index.ts';
import type { WorldBackend, WorldCapabilities } from '../server/world/index.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const start = (env: Record<string, string> = {}) => McpStdioCaller.spawn(process.execPath, [FAKE], { env: { CARD: 'on', ...env } });
const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;

/** 包装后端：数调用次数，并允许在 describe 结果上做改动（模拟来源变化）。 */
async function world(patch: { fn: (c: WorldCapabilities) => WorldCapabilities } = { fn: (c) => c }) {
  const raw = track(new McpWorldClient(await start({})));
  const calls = { observe: 0, subscribe: 0 };
  const backend: WorldBackend = {
    capabilities: async () => patch.fn(await raw.capabilities()),
    observe: (r) => ((calls.observe += 1), raw.observe(r)),
    subscribe: (r) => ((calls.subscribe += 1), raw.subscribe(r)),
    close: () => raw.close(),
  };
  return { backend, calls, patch };
}

/**
 * 断言失败时也必须关掉子进程：否则假世界服务一直活着，测试进程不退出，失败会表现为"卡死"而不是红灯。
 * 所有 registry / 后端都登记在这里，afterEach 统一关闭。
 */
const toClose: Array<{ close(): Promise<void> }> = [];
const track = <T extends { close(): Promise<void> }>(x: T): T => (toClose.push(x), x);
afterEach(async () => {
  await Promise.allSettled(toClose.splice(0).map((x) => x.close()));
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-policy-'));

describe('按操作收窄', () => {
  it('关掉 get：单个读取被拒（ACCESS_DENIED）且后端调用数为零；list 不受影响；重新打开后恢复', async () => {
    const w = await world();
    const policy = new FileWorldPolicy(null);
    const reg = track(new WorldRegistry(policy));
    reg.register({ worldId: 'w', label: 'W', backend: w.backend });
    try {
      policy.setOpEnabled('w', 'mes.work_order.read_status', false);
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } }), code('ACCESS_DENIED'));
      assert.equal(w.calls.observe, 0);
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
      policy.setOpEnabled('w', 'mes.work_order.read_status', true);
      assert.equal((await reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } })).objects.length, 1);
    } finally {
      await reg.close();
    }
  });

  it('关掉订阅操作：事件读取被拒，后端调用数为零', async () => {
    const w = await world();
    const policy = new FileWorldPolicy(null);
    const reg = track(new WorldRegistry(policy));
    reg.register({ worldId: 'w', label: 'W', backend: w.backend });
    try {
      const o = await reg.observe('w', { selection: { type: 'work_order' } });
      policy.setOpEnabled('w', 'mes.events.subscribe', false);
      await assert.rejects(reg.subscribe('w', { cursor: o.cursor! }), code('ACCESS_DENIED'));
      assert.equal(w.calls.subscribe, 0);
    } finally {
      await reg.close();
    }
  });

  it('不能拓宽：策略里写不存在的操作没有效果；not_connected 的操作无法被"打开"', async () => {
    const w = await world();
    const policy = new FileWorldPolicy(null);
    const reg = track(new WorldRegistry(policy));
    reg.register({ worldId: 'w', label: 'W', backend: w.backend });
    try {
      policy.setOpEnabled('w', 'no.such.op', false);
      policy.setOpEnabled('w', 'mes.downtime.read', true); // "打开"只是撤销自己的关闭
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
      // not_connected 的 downtime 本来就不在 object_types；换成"卡片里把 list 标为 not_connected"来验证
      w.patch.fn = (c) => ({ ...c, card: { ...c.card!, operations: c.card!.operations.map((o) => (o.mode === 'list' && o.objectType === 'work_order' ? { ...o, status: 'not_connected' as const } : o)) } });
      await new Promise((r) => setTimeout(r, 0));
      const reg2 = track(new WorldRegistry(policy));
      reg2.register({ worldId: 'w', label: 'W', backend: w.backend });
      await assert.rejects(reg2.observe('w', { selection: { type: 'work_order' } }), code('UNSUPPORTED_CAPABILITY'));
      await reg2.close();
    } finally {
      await reg.close();
    }
  });

  it('基础卡片（旧世界）也能按推出的操作收窄', async () => {
    const raw = track(new McpWorldClient(await start({ CARD: 'off' })));
    const policy = new FileWorldPolicy(null);
    const reg = track(new WorldRegistry(policy));
    reg.register({ worldId: 'w', label: 'W', domain: 'mes', backend: raw });
    try {
      policy.setOpEnabled('w', 'work_order.get', false);
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } }), code('ACCESS_DENIED'));
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
    } finally {
      await reg.close();
    }
  });
});

describe('策略文件', () => {
  it('保存后重新加载仍然生效；写入后不留临时文件', () => {
    const dir = tmp();
    const file = path.join(dir, 'p.json');
    const a = new FileWorldPolicy(file);
    a.setOpEnabled('w', 'x.y.z', false);
    a.setOpEnabled('w', 'a.b.c', false);
    assert.deepEqual([...new FileWorldPolicy(file).disabledOps('w')].sort(), ['a.b.c', 'x.y.z']);
    a.setOpEnabled('w', 'x.y.z', true);
    assert.deepEqual([...new FileWorldPolicy(file).disabledOps('w')], ['a.b.c']);
    assert.deepEqual(fs.readdirSync(dir), ['p.json']);
  });

  it('文件损坏：所有世界停用、不碰后端、拒绝写入并保留原件；修好后恢复', async () => {
    for (const bad of ['{ not json', '[]', '{"disabledOps":{"w":"op1"}}', '{"disconnected":[]}']) {
      const file = path.join(tmp(), 'p.json');
      fs.writeFileSync(file, bad);
      const p = new FileWorldPolicy(file);
      assert.match(p.problem()!, /世界策略文件/);
      assert.equal(p.problem()!.includes(file), false, '说明里不带路径');
      const w = await world();
      const reg = track(new WorldRegistry(p));
      reg.register({ worldId: 'w', label: 'W', backend: w.backend });
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }), code('ACCESS_DENIED'));
      assert.equal(reg.activeSize(), 0);
      const [item] = await reg.overview();
      assert.equal(item.status, 'disconnected');
      assert.match(item.reason!, /世界策略文件/);
      assert.throws(() => p.setOpEnabled('w', 'op1', true), /世界策略文件/);
      assert.throws(() => p.setConnections({ w: null }), /世界策略文件/);
      assert.throws(() => new FileWorldPolicy(file, true), /世界策略文件/, '切换来源时也不能用空策略替换原件');
      assert.equal(fs.readFileSync(file, 'utf8'), bad);

      fs.writeFileSync(file, '{"version":1,"disabledOps":{"w":["op1"]}}');
      const fixed = new FileWorldPolicy(file);
      assert.equal(fixed.problem(), null);
      assert.deepEqual([...fixed.disabledOps('w')], ['op1']);
    }
  });

  it('落盘失败：操作开关报错并撤回；自动登记基线不影响读取', () => {
    const dir = tmp();
    const p = new FileWorldPolicy(path.join(dir, 'p.json'));
    p.setOpEnabled('w', 'op1', false);
    fs.rmSync(dir, { recursive: true });
    assert.throws(() => p.setOpEnabled('w', 'op1', true), /保存失败/);
    assert.deepEqual([...p.disabledOps('w')], ['op1']);
    const fp = { system: 's', instance: 'i', version: '1', mappingVersion: '1', revision: '1' };
    p.setBaselineIfAbsent('w', fp);
    assert.deepEqual(p.baseline('w'), fp);
    assert.throws(() => p.acknowledge('w', { ...fp, version: '2' }), /保存失败/);
    assert.deepEqual(p.baseline('w'), fp);
  });

  it('文件里的非法项被忽略', () => {
    const dir = tmp();
    const file = path.join(dir, 'p.json');
    fs.writeFileSync(file, JSON.stringify({ disabledOps: { w: ['ok', 3, null] }, baseline: { w: { system: 1 } } }));
    const p = new FileWorldPolicy(file);
    assert.deepEqual([...p.disabledOps('w')], ['ok']);
    assert.equal(p.baseline('w'), undefined);
  });
});

describe('来源变化', () => {
  const withSource = (over: Partial<{ system: string; instance: string; version: string; mappingVersion: string; revision: string }>) => (c: WorldCapabilities): WorldCapabilities => ({
    ...c,
    card: {
      ...c.card!,
      cardRevision: over.revision ?? c.card!.cardRevision,
      source: { ...c.card!.source, ...(over.system ? { system: over.system, label: over.system } : {}), ...(over.instance ? { instance: over.instance } : {}), ...(over.version ? { version: over.version } : {}), ...(over.mappingVersion ? { mappingVersion: over.mappingVersion } : {}) },
    },
  });
  /** 让 registry 重新取一次能力（绕开 60 秒缓存）：换一个新 registry 共用同一份策略。 */
  const fresh = (policy: FileWorldPolicy, backend: WorldBackend) => {
    const reg = track(new WorldRegistry(policy));
    reg.register({ worldId: 'w', label: 'W', backend });
    return reg;
  };

  it('实例未公开时只允许同一连接续读，重启不得沿用旧游标', async () => {
    const file = path.join(tmp(), 'policy.json');
    const w = await world();
    const first = fresh(new FileWorldPolicy(file), w.backend);
    const snap = await first.observe('w', { selection: { type: 'work_order' } });
    assert.ok((await first.subscribe('w', { cursor: snap.cursor! })).events.length);
    const restarted = fresh(new FileWorldPolicy(file), w.backend);
    await assert.rejects(restarted.subscribe('w', { cursor: snap.cursor! }), code('CURSOR_EXPIRED'));
    assert.equal(w.calls.subscribe, 1);
  });

  it('第一次见到登记基线；版本变了只提示，旧游标仍可用', async () => {
    const w = await world({ fn: withSource({ instance: 'A' }) });
    const policy = new FileWorldPolicy(null);
    const r1 = fresh(policy, w.backend);
    const o = await r1.observe('w', { selection: { type: 'work_order' } });
    assert.deepEqual(r1.sourceChanges(), []);
    assert.equal(policy.baseline('w')?.system, 'openmes');

    w.patch.fn = withSource({ instance: 'A', version: 'v2', mappingVersion: '0.2' });
    const r2 = fresh(policy, w.backend);
    await r2.observe('w', { selection: { type: 'work_order' } });
    const [ch] = r2.sourceChanges();
    assert.deepEqual(ch.changed.sort(), ['mappingVersion', 'version']);
    assert.equal(ch.cursorsInvalidated, false);
    // 旧游标（r1 发出的）在 r2 里仍然有效：同一来源
    assert.ok((await r2.subscribe('w', { cursor: o.cursor! })).events.length > 0);
    await r1.close();
    await r2.close();
  });

  it('同一来源的时间线变更会使已交付游标作废', async () => {
    const w = await world({ fn: withSource({ instance: 'A' }) });
    let timeline = 'run-a';
    const backend: WorldBackend = {
      ...w.backend,
      observe: async (request) => ({
        ...await w.backend.observe(request), timeContext: { timelineVersion: timeline },
      }),
      subscribe: async (request) => ({
        ...await w.backend.subscribe!(request), timeContext: { timelineVersion: timeline },
      }),
    };
    const r = fresh(new FileWorldPolicy(null), backend);
    const request = { selection: { type: 'work_order' } };
    const before = await r.observe('w', request);
    timeline = 'run-b';
    await assert.rejects(r.subscribe('w', { cursor: before.cursor! }), code('CURSOR_EXPIRED'));
    const after = await r.observe('w', request);
    assert.notEqual(after.readSession, before.readSession);
    assert.notEqual(after.cursor, before.cursor);
    const count = w.calls.subscribe;
    await assert.rejects(r.subscribe('w', { cursor: before.cursor! }), code('CURSOR_EXPIRED'));
    assert.equal(w.calls.subscribe, count);
    await r.subscribe('w', { cursor: after.cursor! });
    assert.equal(w.calls.subscribe, count + 1);
    await r.close();
  });

  it('带时间线的来源：重连或重启后同一时间线可续读，时间线变了或缺失才作废', async () => {
    const w = await world({ fn: withSource({ instance: 'A' }) });
    let timeline: string | undefined = 'run-a';
    const stamp = () => (timeline ? { timeContext: { timelineVersion: timeline } } : {});
    const backend: WorldBackend = {
      ...w.backend,
      observe: async (request) => ({ ...await w.backend.observe(request), ...stamp() }),
      subscribe: async (request) => ({ ...await w.backend.subscribe!(request), ...stamp() }),
    };
    const request = { selection: { type: 'work_order' } };
    const first = fresh(new FileWorldPolicy(null), backend);
    const { cursor } = await first.observe('w', request);
    const page = await first.subscribe('w', { cursor: cursor!, limit: 1 });
    // 重启后第一次调用就是续读：不必先 observe，也不丢中间的事件
    const restarted = fresh(new FileWorldPolicy(null), backend);
    const next = await restarted.subscribe('w', { cursor: page.nextCursor, limit: 1 });
    assert.notDeepEqual(next.events.map((e) => e.id), page.events.map((e) => e.id));
    await restarted.subscribe('w', { cursor: next.nextCursor });
    for (const changed of ['run-b', undefined]) {
      timeline = changed;
      await assert.rejects(fresh(new FileWorldPolicy(null), backend).subscribe('w', { cursor: page.nextCursor }), code('CURSOR_EXPIRED'));
    }
    // 来源实例换了：不碰后端就拒绝
    timeline = 'run-a';
    w.patch.fn = withSource({ instance: 'B' });
    const count = w.calls.subscribe;
    await assert.rejects(fresh(new FileWorldPolicy(null), backend).subscribe('w', { cursor: page.nextCursor }), code('CURSOR_EXPIRED'));
    assert.equal(w.calls.subscribe, count);
  });

  it('只有 card_revision 变了：提示，不作废游标', async () => {
    const w = await world({ fn: withSource({ instance: 'A' }) });
    const policy = new FileWorldPolicy(null);
    await fresh(policy, w.backend).observe('w', { selection: { type: 'work_order' } });
    w.patch.fn = withSource({ instance: 'A', revision: 'r-2' });
    const r = fresh(policy, w.backend);
    await r.observe('w', { selection: { type: 'work_order' } });
    assert.deepEqual(r.sourceChanges().map((c) => [c.changed, c.cursorsInvalidated]), [[['revision'], false]]);
    await r.close();
  });

  it('来源系统换了（OpenMES → Carbon）：旧游标作废，后端调用数为零；确认后提示消失', async () => {
    const w = await world();
    const policy = new FileWorldPolicy(null);
    const r1 = fresh(policy, w.backend);
    const o = await r1.observe('w', { selection: { type: 'work_order' } });
    w.patch.fn = withSource({ system: 'carbon', version: 'c1' });
    const r2 = fresh(policy, w.backend);
    await r2.observe('w', { selection: { type: 'work_order' } });
    const [ch] = r2.sourceChanges();
    assert.equal(ch.cursorsInvalidated, true);
    assert.ok(ch.changed.includes('system'));
    const before = w.calls.subscribe;
    await assert.rejects(r2.subscribe('w', { cursor: o.cursor! }), code('CURSOR_EXPIRED'));
    assert.equal(w.calls.subscribe, before);
    // 重新 observe 得到新游标可用
    const o2 = await r2.observe('w', { selection: { type: 'work_order' } });
    assert.ok((await r2.subscribe('w', { cursor: o2.cursor! })).events.length > 0);
    // 确认后基线更新、提示消失
    await r2.acknowledgeSource('w');
    assert.deepEqual(r2.sourceChanges(), []);
    assert.equal(policy.baseline('w')?.system, 'carbon');
    await r1.close();
    await r2.close();
  });

  it('同一系统换了实例（两套 Odoo）也算来源变化，游标作废', async () => {
    const w = await world(); // 基线：无实例别名
    const policy = new FileWorldPolicy(null);
    const r1 = fresh(policy, w.backend);
    const o = await r1.observe('w', { selection: { type: 'work_order' } });
    w.patch.fn = withSource({ instance: 'plant-b' });
    const r2 = fresh(policy, w.backend);
    await r2.observe('w', { selection: { type: 'work_order' } });
    assert.ok(r2.sourceChanges()[0].changed.includes('instance'));
    await assert.rejects(r2.subscribe('w', { cursor: o.cursor! }), code('CURSOR_EXPIRED'));
    await r1.close();
    await r2.close();
  });

  it('没有策略（未配置）时不做来源跟踪，也不报错', async () => {
    const w = await world();
    const reg = track(new WorldRegistry());
    reg.register({ worldId: 'w', label: 'W', backend: w.backend });
    await reg.observe('w', { selection: { type: 'work_order' } });
    assert.deepEqual(reg.sourceChanges(), []);
    await reg.close();
  });

  it('指纹只含用于比较的项，不含连接信息', () => {
    const fp = fingerprintOf({ system: 's', label: 'L', version: 'v', mappingVersion: 'm' }, 'r');
    assert.deepEqual(fp, { system: 's', instance: '', version: 'v', mappingVersion: 'm', revision: 'r' });
  });
});
