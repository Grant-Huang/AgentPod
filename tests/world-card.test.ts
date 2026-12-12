/**
 * 能力卡片 v1.1（docs/WORLD_CARD_V1_1.md）：解码与校验、基础卡片兜底、一致性检查 C10–C14、
 * Registry 按操作预拦截、每个业务域只有一个世界。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decodeDescribe,
  deriveBasicOperations,
  McpStdioCaller,
  McpWorldClient,
  WorldError,
  WorldRegistry,
  type WorldBackend,
} from '../server/world/index.ts';
import { runConformance, type ConformanceReport } from '../server/world/conformance.ts';
import { CARD_LIMITS, cardWarnings, parseCard } from '../server/world/validate.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const start = (env: Record<string, string> = {}) => McpStdioCaller.spawn(process.execPath, [FAKE], { env: { CARD: 'on', ...env } });
const status = (r: ConformanceReport, id: string) => r.checks.find((c) => c.id === id)?.status;

async function conformance(env: Record<string, string>): Promise<ConformanceReport> {
  const caller = await start(env);
  try {
    return await runConformance(caller);
  } finally {
    await caller.close();
  }
}

/** 最小合规的线上卡片（snake_case），按需改动。 */
const wireCard = (over: Record<string, unknown> = {}) => ({
  ok: true,
  protocol_version: 1,
  capabilities: {
    access_mode: 'read_only',
    object_types: ['work_order'],
    event_kinds: [],
    snapshot_consistency: 'per_source',
    actions: [],
    card_version: '1.1',
    card_revision: 'r1',
    domain: { id: 'mes', label: 'MES' },
    source: { system: 'openmes', label: 'OpenMES', version: 'v1', mapping_version: '0.1' },
    identifiers: [],
    operations: [{ id: 'mes.work_order.read_list', label: '读工单列表', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled' }],
    ...over,
  },
});

const rejects = (raw: unknown) =>
  assert.throws(() => decodeDescribe(raw), (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE');

describe('卡片解码与校验', () => {
  it('snake_case → camelCase，字段与范围都转换到位', () => {
    const c = decodeDescribe({
      ...wireCard(),
      capabilities: {
        ...wireCard().capabilities,
        source: { system: 'odoo', label: 'Odoo', instance: 'plant-a', version: '19.0', mapping_version: '0.2' },
        identifiers: [{ kind: 'work_order_no', label: '工单号', object_types: ['work_order'], field: 'order_no' }],
        operations: [
          {
            id: 'mes.work_order.read_status', label: 'x', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'get', status: 'enabled',
            fields: [{ name: 'order_no', type: 'string', meaning: '工单号', identifier_kind: 'work_order_no', nullable: true, null_means: '缺证据' }],
            scope: { limits: [{ dimension: 'line', enforcement: 'unverified' }], note: 'n' },
            freshness: { mode: 'periodic', max_age_seconds: 60 },
          },
        ],
      },
    }).card!;
    assert.equal(c.source.mappingVersion, '0.2');
    assert.equal(c.source.instance, 'plant-a');
    assert.equal(c.operations[0].objectType, 'work_order');
    assert.equal(c.operations[0].fields![0].identifierKind, 'work_order_no');
    assert.equal(c.operations[0].fields![0].nullMeans, '缺证据');
    assert.equal(c.operations[0].freshness!.maxAgeSeconds, 60);
    assert.equal(c.cardRevision, 'r1');
  });

  it('没有 card_version → 基础卡片；将来的 card_version → 忽略新卡片，向前兼容', () => {
    const basic = wireCard();
    delete (basic.capabilities as any).card_version;
    assert.equal(decodeDescribe(basic).card, undefined);
    // 1.2 现在是认识的版本（见 world-query.test.ts）；将来的 1.3 仍按基础卡片处理
    assert.equal(decodeDescribe(wireCard({ card_version: '1.3' })).card, undefined);
  });

  it('基础卡片兜底：由 object_types / event_kinds 推出最简操作', () => {
    const ops = deriveBasicOperations({ accessMode: 'evented', objectTypes: ['work_order'], eventKinds: ['k'], snapshotConsistency: 'per_source', actions: [] });
    assert.deepEqual(ops.map((o) => `${o.kind}:${o.objectType ?? ''}:${o.mode ?? ''}`), ['observe:work_order:list', 'observe:work_order:get', 'subscribe::']);
    assert.ok(ops.every((o) => o.status === 'enabled'));
    // object_types 为空 = 不限定，推不出具体操作
    assert.deepEqual(deriveBasicOperations({ accessMode: 'read_only', objectTypes: [], eventKinds: [], snapshotConsistency: 'per_source', actions: [] }), []);
  });

  const op = (extra: Record<string, unknown>) => ({ id: 'mes.a.b', label: 'x', capability: 'c', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled', ...extra });
  const bad: Array<[string, Record<string, unknown>]> = [
    ['缺 card_revision', { card_revision: '' }],
    ['缺 domain', { domain: undefined }],
    ['来源缺 mapping_version', { source: { system: 's', label: 'l', version: 'v' } }],
    ['操作标识重复', { operations: [op({}), op({})] }],
    ['操作标识含非法字符', { operations: [op({ id: 'a b' })] }],
    ['未知的操作状态', { operations: [op({ status: 'half_open' })] }],
    ['操作类型缺失', { operations: [op({ kind: undefined })] }],
    ['操作类型不是字符串', { operations: [op({ kind: 7 })] }],
    ['被忽略的未知类型操作标识也不能重复', { operations: [op({ kind: 'teleport' }), op({ kind: 'teleport' })] }],
    ['被忽略的未知类型操作也要有 label', { operations: [op({ kind: 'teleport', label: '' })] }],
    ['observe 缺取法', { operations: [op({ mode: undefined })] }],
    ['observe 取法非法', { operations: [op({ mode: 'scan' })] }],
    ['observe 缺对象类型', { operations: [op({ object_type: undefined })] }],
    ['subscribe 缺事件种类', { operations: [op({ kind: 'subscribe', object_type: undefined, mode: undefined, event_kinds: [] })] }],
    ['字段引用了不存在的标识符类型', { operations: [op({ fields: [{ name: 'a', type: 'string', meaning: 'm', identifier_kind: 'nope' }] })] }],
    ['字段缺 meaning', { operations: [op({ fields: [{ name: 'a', type: 'string' }] })] }],
    ['范围限制的 enforcement 非法', { operations: [op({ scope: { limits: [{ dimension: 'line', enforcement: 'trust_me' }] } })] }],
    ['标识符 kind 重复', { identifiers: [{ kind: 'k', label: 'l', object_types: [], field: 'f' }, { kind: 'k', label: 'l', object_types: [], field: 'f' }] }],
    ['操作数量超限', { operations: Array.from({ length: CARD_LIMITS.operations + 1 }, (_, i) => op({ id: `mes.a.b${i}` })) }],
    ['字段数量超限', { operations: [op({ fields: Array.from({ length: CARD_LIMITS.fieldsPerOperation + 1 }, (_, i) => ({ name: `f${i}`, type: 'string', meaning: 'm' })) })] }],
    ['体积超限', { operations: [op({ label: 'x'.repeat(CARD_LIMITS.chars) })] }],
  ];
  for (const [title, over] of bad) {
    it(`拒收：${title}`, () => rejects(wireCard(over)));
  }

  it('前向兼容：未知类型的操作被忽略并记警告，其余操作照常可用', () => {
    const c = decodeDescribe(wireCard({ operations: [op({}), op({ id: 'mes.a.future', kind: 'teleport', status: 'half_open' })] })).card!;
    // 未知类型不进 operations（所以不能被开关、也不会被调用），只记在 ignoredOperations
    assert.deepEqual(c.operations.map((o) => o.id), ['mes.a.b']);
    assert.deepEqual(c.ignoredOperations, [{ id: 'mes.a.future', kind: 'teleport' }]);
    // 该类型自己的 status 约定客户端不认识，不因此拒收
    assert.deepEqual(cardWarnings(c), ['忽略了 1 项无法使用的操作：mes.a.future（teleport）']);
    // 不认识的类型从不出现时，没有 ignoredOperations 字段
    assert.equal(decodeDescribe(wireCard({})).card!.ignoredOperations, undefined);
  });

  it('前向兼容：警告里的类型字符串来自服务端，被截短', () => {
    const c = decodeDescribe(wireCard({ operations: [op({ kind: 'x'.repeat(500) })] })).card!;
    assert.ok(cardWarnings(c)[0].length < 120, cardWarnings(c)[0].length + '');
  });

  it('操作标识不以业务域开头只是警告，不拒收', () => {
    const c = decodeDescribe(wireCard({ operations: [op({ id: 'other.a.b' })] })).card!;
    assert.deepEqual(cardWarnings(c), ['操作「other.a.b」的标识不以业务域「mes」开头']);
    assert.doesNotThrow(() => parseCard(c));
  });
});

describe('一致性检查 C10–C14', () => {
  it('合规的 v1.1 世界：C01–C14 全部通过（evented）', async () => {
    const r = await conformance({});
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    for (const id of ['C10', 'C11', 'C12', 'C13', 'C14']) assert.equal(status(r, id), 'pass', id);
  });

  it('只给基础卡片的世界不受影响：C10 跳过，C11–C14 不出现', async () => {
    const r = await conformance({ CARD: 'off' });
    assert.equal(r.ok, true);
    assert.equal(status(r, 'C10'), 'skip');
    assert.equal(status(r, 'C11'), undefined);
  });

  it('前向兼容：卡片里有未知类型的操作 → C10 警告而不是失败，整体仍通过，其余检查照常', async () => {
    const r = await conformance({ BREAK: 'card_unknown_kind' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    assert.equal(status(r, 'C10'), 'warn');
    for (const id of ['C11', 'C12', 'C13', 'C14']) assert.equal(status(r, id), 'pass', id);
  });

  it('前向兼容：被忽略的操作不进 Registry 的能力概览，也不能被调用', async () => {
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: new McpWorldClient(await start({ BREAK: 'card_unknown_kind' })) });
    try {
      const [w] = await reg.overview();
      // 可开关、可调用的清单里没有未知类型的操作；它只作为"被忽略"的记录留在卡片里供展示警告
      const ids = w.operations.map((o) => o.id);
      assert.ok(!ids.includes('mes.teleport.run'), ids.join(','));
      assert.ok(ids.includes('mes.work_order.read_status'), '其余操作仍在：' + ids.join(','));
      assert.deepEqual(w.caps?.card?.ignoredOperations, [{ id: 'mes.teleport.run', kind: 'teleport' }]);
    } finally {
      await reg.close(); // 关掉假世界子进程，否则测试进程不会退出
    }
  });

  const broken: Array<[string, Record<string, string>, string]> = [
    ['操作标识重复', { BREAK: 'card_dup_ids' }, 'C10'],
    ['字段引用了不存在的标识符类型', { BREAK: 'card_bad_identifier_ref' }, 'C10'],
    ['未知的操作状态', { BREAK: 'card_bad_status' }, 'C10'],
    ['card_revision 每次都变', { BREAK: 'card_revision_flaps' }, 'C13'],
    ['声明 not_connected 却读取成功', { BREAK: 'card_serves_not_connected' }, 'C12'],
    ['object_types 与操作清单不一致', { BREAK: 'card_types_mismatch' }, 'C11'],
  ];
  for (const [title, env, id] of broken) {
    it(`抓住不合规：${title}（${id}）`, async () => {
      const r = await conformance(env);
      assert.equal(r.ok, false);
      assert.equal(status(r, id), 'fail');
      // 卡片坏了不能连带把基础检查也标成失败：C02 起照常跑
      assert.equal(status(r, 'C02'), 'pass');
    });
  }
});

/** 记录后端调用次数的包装：用来证明"被拦截的调用没有到达后端"。 */
function counting(inner: WorldBackend): { backend: WorldBackend; calls: { observe: number; subscribe: number } } {
  const calls = { observe: 0, subscribe: 0 };
  return {
    calls,
    backend: {
      capabilities: () => inner.capabilities(),
      observe: (r) => ((calls.observe += 1), inner.observe(r)),
      subscribe: (r) => ((calls.subscribe += 1), inner.subscribe!(r)),
      close: () => inner.close(),
    },
  };
}

describe('Registry：按卡片预拦截', () => {
  it('not_connected 的操作在客户端被拦，后端调用数为零；enabled 的 get / list 分别放行', async () => {
    const c = counting(new McpWorldClient(await start({})));
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: c.backend });
    try {
      await assert.rejects(reg.observe('w', { selection: { type: 'downtime' } }), (e: unknown) => e instanceof WorldError && e.code === 'UNSUPPORTED_CAPABILITY');
      assert.equal(c.calls.observe, 0);
      // downtime 不在 object_types 里，更早就被拦；换成 object_types 里有、但只有 list 的类型来验证 mode
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3); // list 放行
      assert.equal((await reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } })).objects.length, 1); // get 放行
      assert.equal(c.calls.observe, 2);
    } finally {
      await reg.close();
    }
  });

  it('卡片里没有该取法的操作：拦截，不碰后端', async () => {
    // 只保留 list 操作：用包装后端改写 describe 的结果来造这种世界
    const raw = new McpWorldClient(await start({}));
    const c = counting({
      capabilities: async () => {
        const caps = await raw.capabilities();
        return { ...caps, card: { ...caps.card!, operations: caps.card!.operations.filter((o) => o.mode !== 'get') } };
      },
      observe: (r) => raw.observe(r),
      subscribe: (r) => raw.subscribe(r),
      close: () => raw.close(),
    });
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: c.backend });
    try {
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } }), (e: unknown) => e instanceof WorldError && e.code === 'UNSUPPORTED_CAPABILITY');
      assert.equal(c.calls.observe, 0);
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
    } finally {
      await reg.close();
    }
  });

  it('操作被标为 not_connected（对象类型仍在 object_types 里）：客户端拦截，后端调用数为零', async () => {
    const raw = new McpWorldClient(await start({}));
    const c = counting({
      capabilities: async () => {
        const caps = await raw.capabilities();
        const ops = caps.card!.operations.map((o) => (o.objectType === 'work_order' && o.mode === 'list' ? { ...o, status: 'not_connected' as const, reason: 'not_adapted' } : o));
        return { ...caps, card: { ...caps.card!, operations: ops } };
      },
      observe: (r) => raw.observe(r),
      subscribe: (r) => raw.subscribe(r),
      close: () => raw.close(),
    });
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: c.backend });
    try {
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }), (e: unknown) => e instanceof WorldError && e.code === 'UNSUPPORTED_CAPABILITY');
      assert.equal(c.calls.observe, 0);
      assert.equal((await reg.observe('w', { selection: { type: 'work_order', id: 'WO-1' } })).objects.length, 1); // get 不受影响
    } finally {
      await reg.close();
    }
  });

  it('source_unavailable 不预拦截：照常发给服务端，由服务端实时判断', async () => {
    const raw = new McpWorldClient(await start({}));
    const c = counting({
      capabilities: async () => {
        const caps = await raw.capabilities();
        return { ...caps, card: { ...caps.card!, operations: caps.card!.operations.map((o) => (o.objectType === 'work_order' ? { ...o, status: 'source_unavailable' as const, reason: 'source_down' } : o)) } };
      },
      observe: (r) => raw.observe(r),
      subscribe: (r) => raw.subscribe(r),
      close: () => raw.close(),
    });
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: c.backend });
    try {
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
      assert.equal(c.calls.observe, 1);
    } finally {
      await reg.close();
    }
  });

  it('卡片里没有可用的 subscribe 操作：订阅被拦，后端调用数为零', async () => {
    const raw = new McpWorldClient(await start({}));
    const c = counting({
      capabilities: async () => {
        const caps = await raw.capabilities();
        return { ...caps, card: { ...caps.card!, operations: caps.card!.operations.map((o) => (o.kind === 'subscribe' ? { ...o, status: 'not_connected' as const } : o)) } };
      },
      observe: (r) => raw.observe(r),
      subscribe: (r) => raw.subscribe(r),
      close: () => raw.close(),
    });
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: c.backend });
    try {
      const o = await reg.observe('w', { selection: { type: 'work_order' } });
      await assert.rejects(reg.subscribe('w', { cursor: o.cursor! }), (e: unknown) => e instanceof WorldError && e.code === 'UNSUPPORTED_CAPABILITY');
      assert.equal(c.calls.subscribe, 0);
    } finally {
      await reg.close();
    }
  });

  it('基础卡片（旧世界服务）行为不变', async () => {
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: new McpWorldClient(await start({ CARD: 'off' })) });
    try {
      assert.equal((await reg.observe('w', { selection: { type: 'work_order' } })).objects.length, 3);
      assert.equal(await reg.card('w'), undefined);
      const [w] = await reg.list();
      assert.ok(!('unavailable' in w) && w.domain === undefined);
    } finally {
      await reg.close();
    }
  });
});

describe('Registry：每个业务域只有一个世界', () => {
  const two = async (a: Record<string, string>, b: Record<string, string>) => {
    const reg = new WorldRegistry();
    reg.register({ worldId: 'a', label: 'A', backend: new McpWorldClient(await start(a)) });
    reg.register({ worldId: 'b', label: 'B', backend: new McpWorldClient(await start(b)) });
    return reg;
  };

  it('两个世界声明同一个域：全部拒绝使用，并说明冲突，不替用户挑一个', async () => {
    const reg = await two({ DOMAIN: 'mes', SYSTEM: 'openmes', SYSTEM_LABEL: 'OpenMES' }, { DOMAIN: 'mes', SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo' });
    try {
      const list = await reg.list();
      assert.ok(list.every((w) => 'unavailable' in w && w.reason?.includes('业务域「mes」')), JSON.stringify(list));
      // list 之后，缓存命中的读取也被拒
      for (const id of ['a', 'b']) {
        await assert.rejects(reg.observe(id, { selection: { type: 'work_order' } }), (e: unknown) => e instanceof WorldError && e.code === 'ACCESS_DENIED');
      }
    } finally {
      await reg.close();
    }
  });

  it('冲突在 list 之前就被另一个世界稍后暴露：先被用过的那个，下一次调用也被拒', async () => {
    const reg = await two({ DOMAIN: 'mes' }, { DOMAIN: 'mes' });
    try {
      assert.equal((await reg.observe('a', { selection: { type: 'work_order' } })).objects.length, 3); // b 还没被看到，a 暂时没冲突
      await reg.capabilities('b').catch(() => {}); // b 的域被登记 → 冲突成立
      await assert.rejects(reg.observe('a', { selection: { type: 'work_order' } }), (e: unknown) => e instanceof WorldError && e.code === 'ACCESS_DENIED');
    } finally {
      await reg.close();
    }
  });

  it('不同的域互不影响；列表带业务域和来源标签', async () => {
    const reg = await two({ DOMAIN: 'mes', SYSTEM: 'openmes', SYSTEM_LABEL: 'OpenMES' }, { DOMAIN: 'erp', SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', INSTANCE: 'plant-a' });
    try {
      const list = await reg.list();
      assert.deepEqual(
        list.map((w) => ('unavailable' in w ? 'x' : `${w.domain!.id}:${w.source!.label}:${w.source!.instance ?? ''}`)),
        ['mes:OpenMES:', 'erp:Odoo:plant-a'],
      );
      assert.equal((await reg.observe('a', { selection: { type: 'work_order' } })).objects.length, 3);
    } finally {
      await reg.close();
    }
  });
});
