/**
 * 一个坏世界不能拖慢其他世界，同时不能放松「一个业务域只有一个来源」的检查。
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { WorldError, WorldRegistry, type WorldBackend, type WorldCapabilities } from '../server/world/index.ts';

const CAPS: WorldCapabilities = { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 可手动控制握手结果的假后端 */
function fake() {
  const state = { probes: 0, handshake: async (): Promise<WorldCapabilities> => CAPS };
  const backend: WorldBackend = {
    capabilities: () => {
      state.probes += 1;
      return state.handshake();
    },
    observe: async () => ({ asOf: '2026-12-11T00:00:00Z', consistency: 'consistent', cursor: null, objects: [] }),
    close: async () => {},
  };
  return { state, backend };
}
const down = async (): Promise<WorldCapabilities> => { throw new WorldError('WORLD_UNAVAILABLE', '超时'); };
const never = () => new Promise<WorldCapabilities>(() => {});

describe('世界探测互不拖累', () => {
  afterEach(() => mock.timers.reset());

  it('首次探测并行：一个世界还没回应时，其余世界已经开始握手', async () => {
    const reg = new WorldRegistry();
    const slow = fake();
    const good = fake();
    let release!: () => void;
    slow.state.handshake = () => new Promise((_, reject) => { release = () => reject(new WorldError('WORLD_UNAVAILABLE', '超时')); });
    reg.register({ worldId: 'slow', label: 'slow', domain: 'erp', backend: slow.backend });
    reg.register({ worldId: 'good', label: 'good', domain: 'mes', backend: good.backend });
    const read = reg.observe('good', { selection: { type: 'work_order' } });
    await flush();
    assert.equal(good.state.probes, 1);
    release();
    await read;
    await reg.close();
  });

  it('坏世界失败过一次后，健康世界不再等它；到期只在后台重试', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const reg = new WorldRegistry();
    const bad = fake();
    const good = fake();
    bad.state.handshake = down;
    reg.register({ worldId: 'bad', label: 'bad', domain: 'erp', backend: bad.backend });
    reg.register({ worldId: 'good', label: 'good', domain: 'mes', backend: good.backend });
    const read = () => reg.observe('good', { selection: { type: 'work_order' } });
    await read();
    assert.equal(bad.state.probes, 1);

    // 从这里起坏世界的握手永不返回；若健康世界仍要等它，下面的读取会一直卡住
    bad.state.handshake = never;
    await read();
    assert.equal(bad.state.probes, 1);
    mock.timers.tick(10_000);
    await read();
    await read();
    assert.equal(bad.state.probes, 2, '到期后只在后台重试一次，进行中的不重复发起');
    await reg.close();
  });

  it('直接读坏世界会当场重连，恢复后立即可用', async () => {
    const reg = new WorldRegistry();
    const w = fake();
    w.state.handshake = down;
    reg.register({ worldId: 'w', label: 'w', domain: 'mes', backend: w.backend });
    await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }));
    w.state.handshake = async () => CAPS;
    assert.deepEqual((await reg.observe('w', { selection: { type: 'work_order' } })).objects, []);
    await reg.close();
  });

  it('同业务域的坏世界恢复后，后台探测会重新触发冲突拒绝', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const reg = new WorldRegistry();
    const a = fake();
    const b = fake();
    a.state.handshake = down;
    reg.register({ worldId: 'a', label: 'a', domain: 'mes', backend: a.backend });
    reg.register({ worldId: 'b', label: 'b', domain: 'mes', backend: b.backend });
    const read = () => reg.observe('b', { selection: { type: 'work_order' } });
    await read();
    a.state.handshake = async () => CAPS;
    mock.timers.tick(10_000);
    await read().catch(() => {}); // 触发后台探测；握手很快时，这一次就可能已按冲突拒绝
    await flush();
    await assert.rejects(read(), (e: unknown) => e instanceof WorldError && e.code === 'ACCESS_DENIED' && e.message.includes('a、b'));
    await reg.close();
  });
});
