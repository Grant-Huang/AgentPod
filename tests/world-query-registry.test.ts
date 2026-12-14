/**
 * v1.2 步骤 C：Registry 的 query 调用路径（docs/WORLD_CARD_V1_2.md §4.3、§5）。
 * 重点证明两件事：被拒绝的调用**不碰后端**（计数为零）；引用型参数只认本会话真正返回过的值。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  FileWorldPolicy, McpStdioCaller, McpWorldClient, MAX_REFERENCES_PER_FIELD, QUERY_RESULT_MAX_CHARS,
  ReferenceLedger, WorldError, WorldRegistry,
  type QueryRequest, type WorldBackend, type WorldCapabilities,
} from '../server/world/index.ts';
import { pickStrings, recordReferences, validateQueryArguments } from '../server/world/queryGuard.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const FIND = 'mes.work_order.find';
const DELAY = 'mes.work_order.read_delay';
const SUMMARY = 'mes.work_order.read_summary';

const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;
const open: WorldRegistry[] = [];
afterEach(async () => {
  // 关掉假世界子进程，否则测试进程不会退出
  await Promise.all(open.splice(0).map((r) => r.close()));
});
const track = (r: WorldRegistry) => (open.push(r), r);

/** 包一层：数后端 query / capabilities 的调用次数；patch.fn 可改写能力声明（模拟来源变化）。 */
async function world(env: Record<string, string> = {}) {
  const caller = await McpStdioCaller.spawn(process.execPath, [FAKE], { env: { CARD: 'on', QUERY: 'on', ...env } });
  const inner = new McpWorldClient(caller);
  const calls = { query: 0 };
  const patch: { fn: (c: WorldCapabilities) => WorldCapabilities } = { fn: (c) => c };
  const backend: WorldBackend = {
    capabilities: async () => patch.fn(await inner.capabilities()),
    observe: (r) => inner.observe(r),
    query: (r: QueryRequest) => ((calls.query += 1), inner.query(r)),
    close: () => inner.close(),
  };
  return { backend, calls, patch };
}
const registry = (backend: WorldBackend, policy?: FileWorldPolicy, id = 'w') => {
  const reg = track(new WorldRegistry(policy));
  reg.register({ worldId: id, label: id.toUpperCase(), backend });
  return reg;
};

describe('Registry.query：两步查询与引用记录', () => {
  it('find 返回的引用才能用于 read_delay；结果带 as_of；后端各被调用一次', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const refs = new ReferenceLedger();
    const found = await reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs });
    assert.equal(found.data.reference, 'ref-WO-1');
    assert.equal(found.asOf, '2026-12-11T00:00:00Z');
    const delay = await reg.query('w', { operation: DELAY, arguments: { reference: String(found.data.reference), detail: 'full' } }, { refs });
    assert.deepEqual(delay.data, { evidence: { late_seconds: 3600, root_cause: null } });
    assert.equal(w.calls.query, 2);
  });

  it('自己编造的引用被拒绝，后端调用数为零（哪怕它恰好是服务端认识的值）', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const refs = new ReferenceLedger();
    // 'ref-WO-1' 是服务端真实认识的引用，但本会话没有通过 find 拿到过
    await assert.rejects(reg.query('w', { operation: DELAY, arguments: { reference: 'ref-WO-1' } }, { refs }), code('INVALID_ARGUMENT'));
    assert.equal(w.calls.query, 0);
  });

  it('把工单号当引用传：同样被拒绝', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const refs = new ReferenceLedger();
    await reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs });
    const before = w.calls.query;
    await assert.rejects(reg.query('w', { operation: DELAY, arguments: { reference: 'WO-1' } }, { refs }), code('INVALID_ARGUMENT'));
    assert.equal(w.calls.query, before);
  });

  it('引用只在本会话内有效：换一份记录就不能复用', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const mine = new ReferenceLedger();
    const other = new ReferenceLedger();
    await reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs: mine });
    await assert.rejects(reg.query('w', { operation: DELAY, arguments: { reference: 'ref-WO-1' } }, { refs: other }), code('INVALID_ARGUMENT'));
    // 原会话仍可用
    await reg.query('w', { operation: DELAY, arguments: { reference: 'ref-WO-1' } }, { refs: mine });
  });

  it('来源系统换了（OpenMES → Carbon）：旧引用失效，后端调用数为零', async () => {
    const w = await world();
    const refs = new ReferenceLedger();
    await registry(w.backend).query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs });
    // 换一个新 registry 绕开 60 秒能力缓存，同时把来源改成 carbon
    w.patch.fn = (c) => ({ ...c, card: { ...c.card!, source: { ...c.card!.source, system: 'carbon', label: 'Carbon' } } });
    const r2 = registry(w.backend);
    const before = w.calls.query;
    await assert.rejects(r2.query('w', { operation: DELAY, arguments: { reference: 'ref-WO-1' } }, { refs }), code('INVALID_ARGUMENT'));
    assert.equal(w.calls.query, before);
  });

  it('端到端：find 的引用进记录，read_delay / read_summary 的返回值不进记录', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const refs = new ReferenceLedger();
    await reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs });
    assert.equal(refs.size(), 1);
    await reg.query('w', { operation: DELAY, arguments: { reference: 'ref-WO-1' } }, { refs });
    await reg.query('w', { operation: SUMMARY, arguments: {} }, { refs });
    assert.equal(refs.size(), 1, '没有被引用的字段不应进记录');
  });

  it('服务端 NOT_VISIBLE 原样透传（只有错误码，不带服务端文案）；失败的查询不登记引用', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const refs = new ReferenceLedger();
    await assert.rejects(
      reg.query('w', { operation: FIND, arguments: { order_number: 'WO-NOPE' } }, { refs }),
      (e: unknown) => e instanceof WorldError && e.code === 'NOT_VISIBLE' && !e.message.includes('SECRET'),
    );
    assert.equal(refs.size(), 0);
  });
});

describe('Registry.query：参数校验在发出前完成', () => {
  const bad: Array<[string, string, unknown]> = [
    ['缺必填参数', FIND, {}],
    ['带了未声明的参数', FIND, { order_number: 'WO-1', extra: 'x' }],
    ['类型不对（数字当字符串）', FIND, { order_number: 7 }],
    ['超长', FIND, { order_number: 'x'.repeat(33) }],
    ['枚举之外', SUMMARY, { detail: 'everything' }],
    ['arguments 是数组', FIND, ['WO-1']],
    ['arguments 是 null', FIND, null],
    ['arguments 是字符串', FIND, 'WO-1'],
    ['用 __proto__ 夹带', FIND, JSON.parse('{"order_number":"WO-1","__proto__":{"x":1}}')],
  ];
  for (const [title, operation, args] of bad) {
    it(`拒绝：${title}，后端调用数为零`, async () => {
      const w = await world();
      const reg = registry(w.backend);
      await assert.rejects(reg.query('w', { operation, arguments: args as any }, { refs: new ReferenceLedger() }), code('INVALID_ARGUMENT'));
      assert.equal(w.calls.query, 0);
    });
  }

  it('报错不回显模型传来的值', async () => {
    const w = await world();
    const reg = registry(w.backend);
    const secret = 'sk-THIS-MUST-NOT-LEAK';
    await assert.rejects(
      reg.query('w', { operation: FIND, arguments: { order_number: secret + 'x'.repeat(40) } }, { refs: new ReferenceLedger() }),
      (e: unknown) => e instanceof WorldError && !e.message.includes('sk-THIS'),
    );
    // 未声明的键名也来自模型：不回显，只列出这项操作接受的参数名
    await assert.rejects(
      reg.query('w', { operation: FIND, arguments: { [secret]: 1 } as any }, { refs: new ReferenceLedger() }),
      (e: unknown) => e instanceof WorldError && !e.message.includes('sk-THIS') && e.message.includes('order_number'),
    );
  });
});

describe('Registry.query：操作与世界的拦截', () => {
  const one = async (over: Record<string, string> = {}) => {
    const w = await world(over);
    return { w, reg: registry(w.backend), refs: new ReferenceLedger() };
  };

  it('卡片里没有的操作 → INVALID_ARGUMENT；observe 类的操作 id 也不能当 query 调', async () => {
    const { w, reg, refs } = await one();
    await assert.rejects(reg.query('w', { operation: 'mes.no.such', arguments: {} }, { refs }), code('INVALID_ARGUMENT'));
    await assert.rejects(reg.query('w', { operation: 'mes.work_order.read_status', arguments: {} }, { refs }), code('INVALID_ARGUMENT'));
    assert.equal(w.calls.query, 0);
  });

  it('not_connected 的 query 操作 → UNSUPPORTED_CAPABILITY，后端调用数为零', async () => {
    const { w, reg, refs } = await one();
    await assert.rejects(reg.query('w', { operation: 'mes.work_order.read_cost', arguments: {} }, { refs }), code('UNSUPPORTED_CAPABILITY'));
    assert.equal(w.calls.query, 0);
  });

  it('没有 query 能力的世界（只有 v1.1 卡片）→ UNSUPPORTED_CAPABILITY', async () => {
    const { w, reg, refs } = await one({ QUERY: 'off' });
    await assert.rejects(reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs }), code('UNSUPPORTED_CAPABILITY'));
    assert.equal(w.calls.query, 0);
  });

  it('未注册的世界 → ACCESS_DENIED（不泄露是否存在）', async () => {
    const { reg, refs } = await one();
    await assert.rejects(reg.query('nope', { operation: FIND, arguments: {} }, { refs }), code('ACCESS_DENIED'));
  });

  it('operation 缺失 → INVALID_ARGUMENT', async () => {
    const { reg, refs } = await one();
    await assert.rejects(reg.query('w', { operation: '', arguments: {} }, { refs }), code('INVALID_ARGUMENT'));
    await assert.rejects(reg.query('w', {} as any, { refs }), code('INVALID_ARGUMENT'));
  });

  it('策略按操作 id 关闭：被关的那项 ACCESS_DENIED 且不碰后端；同一世界里别的 query 不受影响', async () => {
    const w = await world();
    const policy = new FileWorldPolicy(null);
    policy.setOpEnabled('w', FIND, false);
    const reg = registry(w.backend, policy);
    const refs = new ReferenceLedger();
    await assert.rejects(reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs }), code('ACCESS_DENIED'));
    assert.equal(w.calls.query, 0);
    assert.equal((await reg.query('w', { operation: SUMMARY, arguments: {} }, { refs })).data.total, 3);
    // 重新打开后恢复
    policy.setOpEnabled('w', FIND, true);
    assert.equal((await reg.query('w', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs })).data.reference, 'ref-WO-1');
  });

  it('两个权威世界声明同一个域，query 在首次业务读取前拒绝两边', async () => {
    const a = await world();
    const b = await world();
    const reg = track(new WorldRegistry());
    reg.register({ worldId: 'a', label: 'A', backend: a.backend });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend });
    const refs = new ReferenceLedger();
    await assert.rejects(reg.query('a', { operation: SUMMARY, arguments: {} }, { refs }), code('ACCESS_DENIED'));
    await assert.rejects(reg.query('b', { operation: SUMMARY, arguments: {} }, { refs }), code('ACCESS_DENIED'));
    assert.equal(a.calls.query + b.calls.query, 0);
  });

  it('显式桌面对照与权威源各自读回，引用隔离，额外的权威冲突拦截对照源', async () => {
    const authority = await world({ INSTANCE: 'snapshot' });
    const comparison = await world({ INSTANCE: 'sim' });
    const reg = track(new WorldRegistry());
    reg.register({ worldId: 'a', label: '快照', backend: authority.backend });
    reg.register({ worldId: 'b', label: '仿真', backend: comparison.backend, comparisonOf: 'a' });
    const refs = new ReferenceLedger();
    assert.deepEqual((await reg.list()).map((w) => w.worldId), ['a']);
    await assert.rejects(reg.query('b', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs }), code('ACCESS_DENIED'));
    assert.equal(comparison.calls.query, 0);
    assert.ok((await reg.overview()).every((w) => w.status === 'ok'));
    const a = await reg.query('a', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs, scope: 'desktop' });
    const reference = a.data.reference;
    assert.ok(typeof reference === 'string');
    await assert.rejects(reg.query('b', { operation: DELAY, arguments: { reference } }, { refs, scope: 'desktop' }), code('INVALID_ARGUMENT'));
    assert.equal(comparison.calls.query, 0);
    const b = await reg.query('b', { operation: FIND, arguments: { order_number: 'WO-1' } }, { refs, scope: 'desktop' });
    assert.equal(b.data.reference, 'ref-WO-1');
    assert.equal(authority.calls.query, 1);
    assert.equal(comparison.calls.query, 1);
    await assert.rejects(reg.subscribe('b', { cursor: Buffer.from(JSON.stringify({ w: 'b', c: '1' })).toString('base64url') }), code('ACCESS_DENIED'));
    const secondAuthority = await world();
    reg.register({ worldId: 'c', label: '另一权威源', backend: secondAuthority.backend });
    for (const id of ['a', 'b', 'c']) {
      await assert.rejects(reg.query(id, { operation: SUMMARY, arguments: {} }, { refs, scope: 'desktop' }), code('ACCESS_DENIED'));
    }
    assert.deepEqual([authority.calls.query, comparison.calls.query, secondAuthority.calls.query], [1, 1, 0]);
  });

  it('对照源卡片与指定权威源的域不匹配时拒绝桌面读取', async () => {
    const authority = await world({ DOMAIN: 'erp' });
    const comparison = await world({ DOMAIN: 'mes' });
    const reg = registry(authority.backend, undefined, 'a');
    reg.register({ worldId: 'b', label: '异域', backend: comparison.backend, comparisonOf: 'a' });
    await assert.rejects(reg.query('b', { operation: SUMMARY, arguments: {} }, { refs: new ReferenceLedger(), scope: 'desktop' }), code('ACCESS_DENIED'));
    assert.equal(comparison.calls.query, 0);
  });
});

describe('Registry.query：对结果的检查', () => {
  const run = async (env: Record<string, string>) => {
    const w = await world(env);
    return registry(w.backend).query('w', { operation: SUMMARY, arguments: {} }, { refs: new ReferenceLedger() });
  };

  it('快照类结果缺 as_of → INVALID_SOURCE_RESPONSE（不让模型把旧数据当实时）', async () => {
    await assert.rejects(run({ BREAK: 'query_no_as_of' }), code('INVALID_SOURCE_RESPONSE'));
  });

  it('data 不是对象 → INVALID_SOURCE_RESPONSE', async () => {
    await assert.rejects(run({ BREAK: 'query_data_not_object' }), code('INVALID_SOURCE_RESPONSE'));
  });

  it('结果超过大小上限 → INVALID_SOURCE_RESPONSE，不静默截断', async () => {
    assert.ok(300_000 > QUERY_RESULT_MAX_CHARS);
    await assert.rejects(run({ BREAK: 'query_huge' }), code('INVALID_SOURCE_RESPONSE'));
    assert.equal((await run({})).data.total, 3); // 正常大小照常
  });

  it('服务端把协议错误当成功返回：后端不合规时也不会被放行（后端 query 抛出非 WorldError → WORLD_UNAVAILABLE）', async () => {
    const w = await world();
    w.backend.query = async () => {
      throw new Error('SECRET-INTERNAL boom');
    };
    await assert.rejects(
      registry(w.backend).query('w', { operation: SUMMARY, arguments: {} }, { refs: new ReferenceLedger() }),
      (e: unknown) => e instanceof WorldError && e.code === 'WORLD_UNAVAILABLE' && !e.message.includes('SECRET'),
    );
  });
});

describe('引用记录与取值的单元行为', () => {
  it('引用记录有上限：超出时丢最早的，最近的仍在', () => {
    const l = new ReferenceLedger();
    const k = ReferenceLedger.key('w', '', 'op', 'f');
    for (let i = 0; i < MAX_REFERENCES_PER_FIELD + 5; i++) l.add(k, `r${i}`);
    assert.equal(l.size(), MAX_REFERENCES_PER_FIELD);
    assert.equal(l.has(k, 'r0'), false);
    assert.equal(l.has(k, `r${MAX_REFERENCES_PER_FIELD + 4}`), true);
  });

  it('不同的（世界、来源、操作、字段）互不串：同一个值在别处登记过不算数', () => {
    const l = new ReferenceLedger();
    l.add(ReferenceLedger.key('w', 'a', 'op', 'f'), 'v');
    for (const k of [ReferenceLedger.key('x', 'a', 'op', 'f'), ReferenceLedger.key('w', 'b', 'op', 'f'), ReferenceLedger.key('w', 'a', 'op2', 'f'), ReferenceLedger.key('w', 'a', 'op', 'g')]) {
      assert.equal(l.has(k, 'v'), false);
    }
  });

  it('pickStrings：点号路径、途中的数组逐个展开、终点是字符串数组；忽略非字符串和过长的值', () => {
    assert.deepEqual(pickStrings({ a: { b: 'x' } }, 'a.b'), ['x']);
    assert.deepEqual(pickStrings({ items: [{ ref: 'r1' }, { ref: 'r2' }, { ref: 3 }] }, 'items.ref'), ['r1', 'r2']);
    assert.deepEqual(pickStrings({ refs: ['a', 'b', 1, ''] }, 'refs'), ['a', 'b']);
    assert.deepEqual(pickStrings({ a: 'x' }, 'a.b'), []);
    assert.deepEqual(pickStrings({ a: 'x'.repeat(5000) }, 'a'), []);
    // 不沿原型链取值
    assert.deepEqual(pickStrings({}, 'constructor'), []);
  });

  it('recordReferences：只登记被别的操作用 from 引用的字段，同一结果里没被引用的字符串字段不进记录', () => {
    // 合成卡片：find 返回 ref（被 read 引用）和 note（没人引用，同样是字符串）
    const find = { id: 'mes.find', label: 'f', capability: 'c', kind: 'query', status: 'enabled', parameters: [], fields: [{ name: 'ref', type: 'string', meaning: 'm' }, { name: 'note', type: 'string', meaning: 'm' }] };
    const read = { id: 'mes.read', label: 'r', capability: 'c', kind: 'query', status: 'enabled', parameters: [{ name: 'ref', type: 'string', required: true, from: { operation: 'mes.find', field: 'ref' } }] };
    const card = { operations: [find, read] } as any;
    const refs = new ReferenceLedger();
    recordReferences(card, find as any, { ref: 'R-1', note: 'N-1' }, { worldId: 'w', epoch: 'e', refs });
    assert.equal(refs.size(), 1);
    assert.equal(refs.has(ReferenceLedger.key('w', 'e', 'mes.find', 'ref'), 'R-1'), true);
    assert.equal(refs.has(ReferenceLedger.key('w', 'e', 'mes.find', 'note'), 'N-1'), false);
    // 没有被引用的操作（read）返回什么都不登记
    recordReferences(card, read as any, { ref: 'R-2' }, { worldId: 'w', epoch: 'e', refs });
    assert.equal(refs.size(), 1);
  });

  it('validateQueryArguments：只返回声明过的参数的副本，不改动调用方传入的对象', () => {
    const op = { id: 'o', label: 'o', capability: 'c', kind: 'query', status: 'enabled', parameters: [{ name: 'a', type: 'integer', required: true }, { name: 'b', type: 'boolean' }] } as any;
    const given = { a: 3 };
    const out = validateQueryArguments(op, given, { worldId: 'w', epoch: '', refs: new ReferenceLedger() });
    assert.deepEqual(out, { a: 3 });
    assert.notEqual(out, given);
    assert.throws(() => validateQueryArguments(op, { a: 3.5 }, { worldId: 'w', epoch: '', refs: new ReferenceLedger() }), code('INVALID_ARGUMENT'));
    assert.throws(() => validateQueryArguments(op, { a: 2 ** 60 }, { worldId: 'w', epoch: '', refs: new ReferenceLedger() }), code('INVALID_ARGUMENT'));
    assert.throws(() => validateQueryArguments(op, { a: 1, b: 'true' }, { worldId: 'w', epoch: '', refs: new ReferenceLedger() }), code('INVALID_ARGUMENT'));
  });
});
