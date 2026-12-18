import { decodeQuery } from '../server/world/wire.ts';
/**
 * World Protocol：线上格式解码 + 协议客户端 + 一致性检查。
 * 一致性检查本身也要被测：既要放行合规服务，也要抓得住各种不合规的服务（用 BREAK 开关造出来）。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decodeDescribe,
  decodeObserve,
  decodeSubscribe,
  McpStdioCaller,
  McpWorldClient,
  WorldError,
  WorldRegistry,
} from '../server/world/index.ts';
import { runConformance, type ConformanceReport } from '../server/world/conformance.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const start = (env: Record<string, string> = {}) => McpStdioCaller.spawn(process.execPath, [FAKE], { env });

async function conformance(env: Record<string, string>): Promise<ConformanceReport> {
  const caller = await start(env);
  try {
    return await runConformance(caller);
  } finally {
    await caller.close();
  }
}
const status = (r: ConformanceReport, id: string) => r.checks.find((c) => c.id === id)?.status;

describe('wire 解码', () => {
  const okEnv = { ok: true, protocol_version: 1 };
  it('时间基不猜测，拒绝冲突、控制字符与非有限时钟', () => {
    const obs = { ...okEnv, as_of: '2026-01-01T00:00:00Z', objects: [], consistency: 'consistent', clock: 0 };
    assert.equal(decodeObserve(obs).timeBase, undefined);
    assert.equal(decodeObserve({ ...obs, time_base: 'UTC' }).timeBase, 'UTC');
    assert.throws(() => decodeObserve({ ...obs, clock: Infinity }));
    assert.throws(() => decodeSubscribe({ ...okEnv, events: [], next_cursor: 'c', time_base: 'x\ny' }));
    const query = { ...okEnv, operation: 'test', data: { time_base: 'UTC' } };
    assert.equal(decodeQuery(query, 'test').timeBase, 'UTC');
    assert.throws(() => decodeQuery({ ...query, time_base: 'run_virtual_minute' }, 'test'));
  });


  it('snake_case → camelCase，业务内容（state / payload）键名原样保留', () => {
    const r = decodeObserve({
      ...okEnv,
      objects: [{ ref: { type: 't', id: '1' }, state: { some_key: 1, camelKey: 2 }, observed_at: 'T', object_version: 'v1' }],
      as_of: 'T', cursor: 'c', consistency: 'consistent', clock: 7,
    });
    assert.equal(r.asOf, 'T');
    assert.equal(r.objects[0].objectVersion, 'v1');
    assert.deepEqual(r.objects[0].state, { some_key: 1, camelKey: 2 });
    const s = decodeSubscribe({ ...okEnv, events: [{ id: 'e', kind: 'k', clock: 3, payload: { a_b: 1 } }], next_cursor: 'n' });
    assert.equal(s.nextCursor, 'n');
    assert.deepEqual(s.events[0].payload, { a_b: 1 });
  });

  it('describe：actions 的 JSON Schema 原样透传', () => {
    const c = decodeDescribe({
      ...okEnv,
      capabilities: {
        access_mode: 'writable', object_types: ['a'], event_kinds: [], snapshot_consistency: 'consistent',
        actions: [{ action_type: 'x', target_types: ['a'], parameters_schema: { type: 'object', required: ['some_field'] }, confirmation: '回查' }],
      },
    });
    assert.deepEqual(c.actions[0].parametersSchema, { type: 'object', required: ['some_field'] });
  });

  it('不符合协议一律拒收：版本不对 / 缺 ok / 缺字段 / 驼峰字段', () => {
    const code = (f: () => unknown) => {
      try { f(); } catch (e) { return (e as WorldError).code; }
      return 'NO_ERROR';
    };
    assert.equal(code(() => decodeObserve({ ok: true, protocol_version: 2, objects: [], as_of: 'T', consistency: 'consistent' })), 'INVALID_SOURCE_RESPONSE');
    assert.equal(code(() => decodeObserve({ protocol_version: 1, objects: [] })), 'INVALID_SOURCE_RESPONSE');
    assert.equal(code(() => decodeSubscribe({ ...okEnv, events: [] })), 'INVALID_SOURCE_RESPONSE'); // 缺 next_cursor
    assert.equal(code(() => decodeObserve({ ...okEnv, objects: [{ ref: { type: 't', id: '1' }, state: {}, observedAt: 'T' }], asOf: 'T', consistency: 'consistent' })), 'INVALID_SOURCE_RESPONSE');
  });

  it('错误回包：映射错误码，不转发 message，未知码拒收', () => {
    try {
      decodeObserve({ ok: false, code: 'CURSOR_EXPIRED', message: 'SECRET-DETAIL' });
      assert.fail();
    } catch (e) {
      assert.ok(e instanceof WorldError);
      assert.equal(e.code, 'CURSOR_EXPIRED');
      assert.ok(!e.message.includes('SECRET'));
    }
    assert.throws(() => decodeObserve({ ok: false, code: 'WHATEVER' }), { code: 'INVALID_SOURCE_RESPONSE' });
  });
});

describe('McpWorldClient（真实 stdio 子进程）', () => {
  it('经 Registry：describe → observe → subscribe，游标绑定世界', async () => {
    const caller = await start();
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', domain: 'mes', backend: new McpWorldClient(caller) });
    const snap = await reg.observe('w', { selection: { type: 'work_order' } });
    assert.equal(snap.objects.length, 3);
    const p1 = await reg.subscribe('w', { cursor: snap.cursor!, limit: 3 });
    assert.deepEqual(p1.events.map((e) => e.id), ['ev-1', 'ev-2', 'ev-3']);
    const p2 = await reg.subscribe('w', { cursor: p1.nextCursor });
    assert.deepEqual(p2.events.map((e) => e.id), ['ev-4', 'ev-5']);
    await reg.close();
  });

  it('只读服务：Registry 在客户端侧就拦截订阅', async () => {
    const caller = await start({ WORLD_MODE: 'read_only' });
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', domain: 'mes', backend: new McpWorldClient(caller) });
    const snap = await reg.observe('w', { selection: { type: 'work_order' } });
    assert.equal(snap.cursor, null);
    await assert.rejects(reg.subscribe('w', { cursor: 'x' }), { code: 'ACCESS_DENIED' }); // 游标不属于该世界（null 游标无从构造）
    await reg.close();
  });
});

describe('一致性检查', () => {
  it('合规的 evented 服务：全部通过', async () => {
    const r = await conformance({});
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    for (const id of ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C09']) assert.equal(status(r, id), 'pass', id);
  });

  it('合规的只读服务：通过，且检查订阅被拒', async () => {
    const r = await conformance({ WORLD_MODE: 'read_only' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    assert.equal(status(r, 'C08'), 'pass');
    assert.equal(status(r, 'C09'), 'pass');
  });

  it('从快照游标起没有后续事件：给出提醒而不是误报通过', async () => {
    const r = await conformance({ FAKE_START: '5' });
    assert.equal(r.ok, true);
    assert.equal(status(r, 'C05'), 'warn');
  });

  // 每种不合规实现必须被对应检查抓住
  const broken: Array<[string, Record<string, string>, string]> = [
    ['空页不返回 next_cursor', { BREAK: 'empty_page_no_cursor' }, 'C05'],
    ['事件 id 重复', { BREAK: 'dup_ids' }, 'C05'],
    ['返回其他类型的对象', { BREAK: 'wrong_type' }, 'C02'],
    ['回包用驼峰字段', { BREAK: 'camel_case' }, 'C02'],
    ['接受无效游标', { BREAK: 'accept_bad_cursor' }, 'C07'],
    ['未声明 writable 却暴露 world.execute', { BREAK: 'expose_write' }, 'C09'],
    ['协议版本不受支持', { BREAK: 'wrong_version' }, 'C01'],
    ['只读世界接受订阅', { WORLD_MODE: 'read_only', BREAK: 'no_subscribe_guard' }, 'C08'],
  ];
  for (const [title, env, id] of broken) {
    it(`抓住不合规：${title}（${id}）`, async () => {
      const r = await conformance(env);
      assert.equal(r.ok, false);
      assert.equal(status(r, id), 'fail');
    });
  }
});
