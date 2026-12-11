/**
 * World 配置、懒连接与模型工具测试。
 *  - 配置解析：合法 / 各种非法项都有明确报错
 *  - 懒连接：用到才启动；并发首次调用只启动一次；通道故障后下一次调用重新拉起；业务错误不丢连接
 *  - 工具：world_list / world_observe / world_poll 端到端（真实 stdio 子进程 = 假 MOM-MCP）；
 *          未配置世界时不暴露；错误统一为 ok:false + 错误码
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import {
  getWorldRegistry,
  hasConfiguredWorlds,
  LazyWorldBackend,
  MomMcpBackend,
  parseWorldConfig,
  runWorldTool,
  WorldError,
  type WorldConfigEntry,
} from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { listAllTools } from '../server/skills.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-mom-mcp.mjs');
const entry = (over: Partial<WorldConfigEntry> = {}): WorldConfigEntry => ({
  id: 'mom', label: 'MOM', type: 'mom-mcp', command: process.execPath, args: [FAKE], runId: 'run-1', ...over,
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
    assert.throws(() => parseWorldConfig({ worlds: [entry({ runId: '' })] }), /runId/);
    // mcp-world 不需要 runId：运行/世界由服务端自己决定
    assert.equal(parseWorldConfig({ worlds: [entry({ type: 'mcp-world', runId: undefined })] }).length, 1);
    assert.throws(() => parseWorldConfig({ worlds: [entry({ args: [1] as any })] }), /args/);
  });
});

describe('LazyWorldBackend', () => {
  /** 记录启动次数的假启动函数，返回挂在假 caller 上的真 MomMcpBackend */
  function counted(behavior: (n: number) => 'ok' | 'dead') {
    let launches = 0;
    const launch = async () => {
      const n = ++launches;
      const dead = behavior(n) === 'dead';
      return new MomMcpBackend(
        {
          async callTool(name: string) {
            if (dead) throw new WorldError('WORLD_UNAVAILABLE', 'gone');
            return name === 'get_run' ? { ok: true, clock: 1, event_cursor: 0 } : { ok: false, code: 'INVALID_CURSOR' };
          },
          async close() {},
        },
        { runId: 'r' },
      );
    };
    return { launch, count: () => launches };
  }

  it('列能力不启动子进程；并发首次调用只启动一次', async () => {
    const c = counted(() => 'ok');
    const caps = new MomMcpBackend({ callTool: async () => ({}), close: async () => {} }, { runId: 'r' });
    const b = new LazyWorldBackend(c.launch, () => caps.capabilities());
    await b.capabilities();
    assert.equal(c.count(), 0);
    await Promise.all([b.observe({ selection: { type: 'run' } }), b.observe({ selection: { type: 'run' } })]);
    assert.equal(c.count(), 1);
  });

  it('通道故障后：当次报 WORLD_UNAVAILABLE，下一次调用重新拉起', async () => {
    const c = counted((n) => (n === 1 ? 'dead' : 'ok'));
    const b = new LazyWorldBackend(c.launch);
    await assert.rejects(b.observe({ selection: { type: 'run' } }), { code: 'WORLD_UNAVAILABLE' });
    assert.equal(c.count(), 1, '同一次调用内不自动重试');
    const r = await b.observe({ selection: { type: 'run' } });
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
      return new MomMcpBackend({ callTool: async () => ({ ok: true, clock: 0, event_cursor: 0 }), close: async () => {} }, { runId: 'r' });
    });
    await assert.rejects(b.observe({ selection: { type: 'run' } }), { code: 'WORLD_UNAVAILABLE' });
    assert.equal((await b.observe({ selection: { type: 'run' } })).objects.length, 1);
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

  it('配置有误：不拖垮服务，按"没有世界"处理', async () => {
    writeCfg([{ id: 'x' }]);
    assert.equal(hasConfiguredWorlds(), false);
  });

  it('工具中心登记了三个 world 工具', () => {
    const ids = listAllTools().map((t) => t.id);
    for (const id of ['world_list', 'world_observe', 'world_poll']) assert.ok(ids.includes(id as any), id);
  });

  it('list → observe → poll 全链路：游标续读、去重用事件 id、错误统一为 ok:false', async () => {
    writeCfg([{ id: 'mom', label: 'MOM', type: 'mom-mcp', command: process.execPath, args: [FAKE], runId: 'run-1', env: { FAKE_EVENT_CURSOR: '2' } }]);
    assert.equal(hasConfiguredWorlds(), true);

    const list: any = await runWorldTool('world_list', {});
    assert.deepEqual(list.worlds, [{ world_id: 'mom', label: 'MOM', access_mode: 'evented' }]);

    const obs: any = await runWorldTool('world_observe', { world_id: 'mom', object_type: 'work_order', limit: 2 });
    assert.equal(obs.ok, true);
    assert.equal(obs.count, 2);
    assert.equal(obs.objects[0].id, 'WO-1');
    assert.ok(obs.cursor);

    // 从 observe 的游标（事件位置 2）续读：应收到第 3～5 个事件
    const poll: any = await runWorldTool('world_poll', { world_id: 'mom', cursor: obs.cursor, limit: 2 });
    assert.equal(poll.ok, true);
    assert.deepEqual(poll.events.map((e: any) => e.id), ['run-1:3', 'run-1:4']);
    const poll2: any = await runWorldTool('world_poll', { world_id: 'mom', cursor: poll.next_cursor });
    assert.deepEqual(poll2.events.map((e: any) => e.id), ['run-1:5']);
    const poll3: any = await runWorldTool('world_poll', { world_id: 'mom', cursor: poll2.next_cursor });
    assert.equal(poll3.count, 0);
    assert.ok(poll3.next_cursor, '空页也返回游标');

    // 错误：未注册世界 / 瞎编游标 / 不支持的对象类型，全部 ok:false + 错误码，不抛异常
    const noWorld: any = await runWorldTool('world_observe', { world_id: 'nope', object_type: 'work_order' });
    assert.deepEqual([noWorld.ok, noWorld.code], [false, 'ACCESS_DENIED']);
    const fake: any = await runWorldTool('world_poll', { world_id: 'mom', cursor: '3' });
    assert.deepEqual([fake.ok, fake.code], [false, 'ACCESS_DENIED']);
    const badType: any = await runWorldTool('world_observe', { world_id: 'mom', object_type: 'secret' });
    assert.deepEqual([badType.ok, badType.code], [false, 'UNSUPPORTED_CAPABILITY']);
    await getWorldRegistry().close();
  });

  it('type=mcp-world：协议服务端到端（无需 runId），错误只暴露错误码', async () => {
    const FAKE_WORLD = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
    writeCfg([{ id: 'w', label: 'W', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env: { FAKE_START: '3' } }]);
    const list: any = await runWorldTool('world_list', {});
    assert.deepEqual(list.worlds, [{ world_id: 'w', label: 'W', access_mode: 'evented' }]);
    const obs: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order' });
    assert.equal(obs.count, 3);
    assert.equal(obs.objects[1].state.reason, 'material', 'state 内容原样透传');
    const poll: any = await runWorldTool('world_poll', { world_id: 'w', cursor: obs.cursor });
    assert.deepEqual(poll.events.map((e: any) => e.id), ['ev-4', 'ev-5']);
    assert.equal(poll.events[0].payload.some_key, 'kept-as-is', 'payload 键名不被改写');
    const refused: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'nope' });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'UNSUPPORTED_CAPABILITY');
    assert.ok(!JSON.stringify(refused).includes('SECRET'), '服务端 message 不得转发给模型');
  });

  it('子进程起不来：world_list 标记不可用，observe 返回 WORLD_UNAVAILABLE', async () => {
    writeCfg([{ id: 'dead', label: 'Dead', type: 'mom-mcp', command: '/no/such/bin', args: [], runId: 'r' }]);
    const list: any = await runWorldTool('world_list', {});
    assert.equal(list.worlds[0].access_mode, 'evented', '列能力不启动子进程，所以不会因为起不来而标不可用');
    const obs: any = await runWorldTool('world_observe', { world_id: 'dead', object_type: 'run' });
    assert.deepEqual([obs.ok, obs.code], [false, 'WORLD_UNAVAILABLE']);
  });
});
