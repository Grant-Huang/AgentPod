/**
 * v1.2 命名查询（docs/WORLD_CARD_V1_2.md）步骤 B：
 * query 操作的解码与校验、world.query 的编解码、listTools 注解、一致性检查 C15–C19，
 * 以及"query 还没有对模型的入口"这条临时边界（步骤 D 前不暴露）。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { McpStdioCaller, McpWorldClient, WorldError, WorldRegistry, decodeDescribe } from '../server/world/index.ts';
import { runConformance, type ConformanceReport } from '../server/world/conformance.ts';
import { cardWarnings, CARD_LIMITS } from '../server/world/validate.ts';
import { decodeQuery } from '../server/world/wire.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const start = (env: Record<string, string> = {}) =>
  McpStdioCaller.spawn(process.execPath, [FAKE], { env: { CARD: 'on', QUERY: 'on', ...env } });
const status = (r: ConformanceReport, id: string) => r.checks.find((c) => c.id === id)?.status;
const detail = (r: ConformanceReport, id: string) => r.checks.find((c) => c.id === id)?.detail ?? '';

async function conformance(env: Record<string, string>): Promise<ConformanceReport> {
  const caller = await start(env);
  try {
    return await runConformance(caller);
  } finally {
    await caller.close();
  }
}

// ───────────────── 线上卡片（snake_case）的最小构造 ─────────────────

const findOp = (extra: Record<string, unknown> = {}) => ({
  id: 'mes.work_order.find', label: '找工单', capability: 'work_order', kind: 'query', tool: 'find_work_order',
  parameters: [{ name: 'order_number', type: 'string', required: true, max_length: 32 }],
  fields: [{ name: 'reference', type: 'string', meaning: '不透明引用' }],
  status: 'enabled', freshness: { mode: 'snapshot' }, ...extra,
});
const delayOp = (extra: Record<string, unknown> = {}) => ({
  id: 'mes.work_order.read_delay', label: '读迟交', capability: 'work_order', kind: 'query', tool: 'read_work_order_delay',
  parameters: [{ name: 'reference', type: 'string', required: true, from: { operation: 'mes.work_order.find', field: 'reference' } }],
  fields: [{ name: 'evidence.late_seconds', type: 'integer', meaning: '迟交秒数', nullable: true }],
  status: 'enabled', freshness: { mode: 'snapshot' }, ...extra,
});
const wire = (ops: unknown[], over: Record<string, unknown> = {}) => ({
  ok: true, protocol_version: 1,
  capabilities: {
    access_mode: 'read_only', object_types: [], event_kinds: [], snapshot_consistency: 'per_source', actions: [],
    card_version: '1.2', card_revision: 'r1',
    domain: { id: 'mes', label: 'MES' },
    source: { system: 'openmes', label: 'OpenMES', version: 'v1', mapping_version: '0.1' },
    identifiers: [], operations: ops, ...over,
  },
});
const ids = (raw: unknown) => decodeDescribe(raw).card!.operations.map((o) => o.id);
const ignored = (raw: unknown) => decodeDescribe(raw).card!.ignoredOperations ?? [];

describe('query 操作的解码', () => {
  it('snake_case → camelCase：tool、参数（max_length、from、enum）都转换到位，业务字段名原样', () => {
    const card = decodeDescribe(wire([findOp(), delayOp({ parameters: [{ name: 'reference', type: 'string', required: true, max_length: 64, from: { operation: 'mes.work_order.find', field: 'reference' } }, { name: 'detail', type: 'string', enum: ['summary', 'full'], description: '详细程度' }] })])).card!;
    assert.equal(card.cardVersion, '1.2');
    const find = card.operations[0];
    assert.equal(find.kind, 'query');
    assert.equal(find.tool, 'find_work_order');
    assert.deepEqual(find.parameters, [{ name: 'order_number', type: 'string', required: true, maxLength: 32 }]);
    const delay = card.operations[1];
    assert.deepEqual(delay.parameters![0].from, { operation: 'mes.work_order.find', field: 'reference' });
    assert.equal(delay.parameters![0].maxLength, 64);
    assert.deepEqual(delay.parameters![1].enum, ['summary', 'full']);
    // 字段名里的点号表示嵌套路径，原样保留
    assert.equal(delay.fields![0].name, 'evidence.late_seconds');
    assert.equal(card.ignoredOperations, undefined);
    assert.deepEqual(cardWarnings(card), []);
  });

  it('同一张卡片里 observe 和 query 并存，observe 的行为不变', () => {
    const raw = wire([{ id: 'mes.work_order.read_list', label: '读列表', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled' }, findOp()]);
    assert.deepEqual(ids(raw), ['mes.work_order.read_list', 'mes.work_order.find']);
  });

  it('card_version 仍写 1.1 却带 query：当作未知类型，忽略并警告（query 是 1.2 才有的）', () => {
    const raw = wire([findOp()], { card_version: '1.1' });
    assert.deepEqual(ids(raw), []);
    assert.deepEqual(ignored(raw), [{ id: 'mes.work_order.find', kind: 'query' }]);
  });
});

describe('query 操作的结构校验：不合格的只丢这一项，不连累整张卡片', () => {
  // [说明, 对 find 的改动, 期望的原因片段]
  const bad: Array<[string, Record<string, unknown>, string]> = [
    ['缺 parameters', { parameters: undefined }, '缺少 parameters'],
    ['参数名不合法', { parameters: [{ name: 'a b', type: 'string' }] }, '参数名不合法'],
    ['参数名重复', { parameters: [{ name: 'a', type: 'string' }, { name: 'a', type: 'string' }] }, '参数名重复'],
    ['参数类型不支持（不允许嵌套对象）', { parameters: [{ name: 'a', type: 'object' }] }, '参数类型不支持'],
    ['max_length 太大', { parameters: [{ name: 'a', type: 'string', max_length: 4097 }] }, 'max_length 超出范围'],
    ['max_length 为 0', { parameters: [{ name: 'a', type: 'string', max_length: 0 }] }, 'max_length 超出范围'],
    ['非 string 参数设了 max_length', { parameters: [{ name: 'a', type: 'integer', max_length: 8 }] }, '只有 string'],
    ['enum 为空', { parameters: [{ name: 'a', type: 'string', enum: [] }] }, 'enum 不合法'],
    ['enum 取值类型和参数不符', { parameters: [{ name: 'a', type: 'integer', enum: ['x'] }] }, 'enum 取值与参数类型不符'],
    ['string 枚举值超过长度上限', { parameters: [{ name: 'a', type: 'string', max_length: 3, enum: ['abcd'] }] }, 'enum 取值与参数类型不符'],
    ['引用型参数不是 string', { parameters: [{ name: 'a', type: 'integer', from: { operation: 'x', field: 'y' } }] }, '引用型参数必须是 string'],
    ['参数数量超限', { parameters: Array.from({ length: CARD_LIMITS.parametersPerOperation + 1 }, (_, i) => ({ name: `p${i}`, type: 'string' })) }, '参数过多'],
    ['tool 占用协议工具名', { tool: 'world.observe' }, 'tool 不能占用协议工具名'],
    ['tool 含非法字符', { tool: 'a b' }, 'tool 不合法'],
  ];
  for (const [title, over, why] of bad) {
    it(`丢弃：${title}`, () => {
      const raw = wire([findOp(over), { id: 'mes.work_order.read_list', label: '读列表', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled' }]);
      // 另一项操作照常保留；不合格的这项记入 ignoredOperations，并带固定短句原因
      assert.deepEqual(ids(raw), ['mes.work_order.read_list']);
      const [g] = ignored(raw);
      assert.equal(g.id, 'mes.work_order.find');
      assert.equal(g.kind, 'query');
      assert.ok(g.reason?.includes(why), `${g.reason}`);
      assert.match(cardWarnings(decodeDescribe(raw).card!)[0], /忽略了 1 项无法使用的操作/);
    });
  }

  it('tool 在卡片内重复：后出现的被丢弃', () => {
    const raw = wire([findOp(), delayOp({ tool: 'find_work_order' })]);
    assert.deepEqual(ids(raw), ['mes.work_order.find']);
    assert.equal(ignored(raw)[0].reason, 'tool 与其他操作重复');
  });

  it('from 引用不存在的操作 / 引用自己 / 引用的字段不在 fields 里：丢弃引用方', () => {
    const noOp = wire([findOp(), delayOp({ parameters: [{ name: 'reference', type: 'string', from: { operation: 'mes.no.such', field: 'reference' } }] })]);
    assert.deepEqual(ids(noOp), ['mes.work_order.find']);
    const self = wire([findOp({ parameters: [{ name: 'r', type: 'string', from: { operation: 'mes.work_order.find', field: 'reference' } }] })]);
    assert.deepEqual(ids(self), []);
    const noField = wire([findOp(), delayOp({ parameters: [{ name: 'reference', type: 'string', from: { operation: 'mes.work_order.find', field: 'nope' } }] })]);
    assert.deepEqual(ids(noField), ['mes.work_order.find']);
  });

  it('from 指向的操作被丢弃后，引用它的操作也会失效（反复检查直到稳定）', () => {
    // find 因为 tool 非法被丢 → read_delay 的引用随之失效
    const raw = wire([findOp({ tool: 'a b' }), delayOp()]);
    assert.deepEqual(ids(raw), []);
    assert.deepEqual(ignored(raw).map((g) => g.id).sort(), ['mes.work_order.find', 'mes.work_order.read_delay']);
  });

  it('from 引用成环：环上的操作都被丢弃', () => {
    const a = findOp({ fields: [{ name: 'ref', type: 'string', meaning: 'm' }], parameters: [{ name: 'x', type: 'string', from: { operation: 'mes.b', field: 'ref' } }], tool: undefined, id: 'mes.a' });
    const b = findOp({ fields: [{ name: 'ref', type: 'string', meaning: 'm' }], parameters: [{ name: 'x', type: 'string', from: { operation: 'mes.a', field: 'ref' } }], tool: undefined, id: 'mes.b' });
    const raw = wire([a, b]);
    assert.deepEqual(ids(raw), []);
    assert.ok(ignored(raw).every((g) => g.reason?.includes('成环') || g.reason?.includes('引用')), JSON.stringify(ignored(raw)));
  });

  it('通用字段（status 等）不合格仍然拒收整张卡片——query 自己的结构才是"只丢一项"', () => {
    assert.throws(() => decodeDescribe(wire([findOp({ status: 'half_open' })])), (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE');
    assert.throws(() => decodeDescribe(wire([findOp(), findOp()])), (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE');
  });

  it('没有 from 的普通操作链：A 引用 B、B 不引用别人，不被误判成环', () => {
    assert.deepEqual(ids(wire([findOp(), delayOp()])), ['mes.work_order.find', 'mes.work_order.read_delay']);
  });
});

describe('world.query 的编解码', () => {
  const ok = (over: Record<string, unknown> = {}) => ({ ok: true, protocol_version: 1, operation: 'op', data: { a: 1 }, as_of: '2026-12-12T00:00:00Z', truncated: false, ...over });
  const refuses = (raw: unknown) => assert.throws(() => decodeQuery(raw, 'op'), (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE');

  it('成功：data 的键名原样透传；as_of → asOf；truncated 缺省为 false', () => {
    const r = decodeQuery(ok({ data: { late_seconds: 3, nested: { Some_Key: 1 } }, truncated: undefined }), 'op');
    assert.deepEqual(r.data, { late_seconds: 3, nested: { Some_Key: 1 } });
    assert.equal(r.asOf, '2026-12-12T00:00:00Z');
    assert.equal(r.truncated, false);
    // as_of 可省（live 类操作）
    assert.equal(decodeQuery(ok({ as_of: undefined }), 'op').asOf, undefined);
  });

  it('拒收：data 不是对象 / 操作与请求不一致 / as_of 类型错 / truncated 类型错 / 缺 ok', () => {
    refuses(ok({ data: [1] }));
    refuses(ok({ data: 'x' }));
    refuses(ok({ operation: 'other' }));
    refuses(ok({ as_of: 5 }));
    refuses(ok({ truncated: 'no' }));
    refuses({ protocol_version: 1, operation: 'op', data: {} });
  });

  it('NOT_VISIBLE 是认识的错误码；服务端的 message 不会被转发', () => {
    assert.throws(
      () => decodeQuery({ ok: false, code: 'NOT_VISIBLE', message: 'SECRET-DETAIL' }, 'op'),
      (e: unknown) => e instanceof WorldError && e.code === 'NOT_VISIBLE' && !e.message.includes('SECRET'),
    );
    // 未知错误码仍然按不合规处理
    refuses({ ok: false, code: 'SOMETHING_NEW', message: 'x' });
  });
});

describe('一致性检查 C15–C19', () => {
  it('合规的 v1.2 世界：C01–C19 全部通过（C18 用无必填参数的操作真的调用了一次）', async () => {
    const r = await conformance({});
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    for (const id of ['C15', 'C16', 'C17', 'C18', 'C19']) assert.equal(status(r, id), 'pass', `${id} ${detail(r, id)}`);
  });

  it('只给 v1.1 卡片的世界不受影响：C15–C19 不出现', async () => {
    const r = await conformance({ QUERY: 'off' });
    assert.equal(r.ok, true);
    for (const id of ['C15', 'C16', 'C17', 'C18', 'C19']) assert.equal(status(r, id), undefined, id);
  });

  const broken: Array<[string, string, string, RegExp]> = [
    ['from 引用了不存在的操作', 'query_bad_from', 'C15', /no\.such_op|引用/],
    ['对未知操作返回成功', 'query_unknown_op_ok', 'C16', /未知操作/],
    ['声明 not_connected 却返回成功', 'query_serves_not_connected', 'C16', /not_connected/],
    ['完全不校验参数', 'query_no_validation', 'C17', /缺必填|未声明|超长|枚举/],
    ['只放过多余参数', 'query_accepts_extra_arg', 'C17', /未声明的参数/],
    ['快照结果缺 as_of', 'query_no_as_of', 'C18', /as_of/],
    ['data 不是对象', 'query_data_not_object', 'C18', /read_summary.*查询结果不符合契约/],
    ['声明的工具没提供', 'query_no_tool', 'C19', /不在工具清单/],
    ['声明的工具缺 readOnlyHint', 'query_not_readonly', 'C19', /readOnlyHint/],
    ['多出未声明的工具', 'query_extra_tool', 'C19', /drop_everything/],
  ];
  for (const [title, brk, id, re] of broken) {
    it(`抓住不合规：${title}（${id}）`, async () => {
      const r = await conformance({ BREAK: brk });
      assert.equal(r.ok, false);
      assert.equal(status(r, id), 'fail', JSON.stringify(r.checks.filter((c) => c.status !== 'pass')));
      assert.match(detail(r, id), re);
      // 查询的问题不能连带把基础检查标成失败
      assert.equal(status(r, 'C02'), 'pass');
    });
  }

  it('证据包：声明后允许多出两个工具，C19、C20、C23 通过；没有声明的世界不出现 C20', async () => {
    const r = await conformance({ EVIDENCE: 'on', INSTANCE: 'plant-a' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    for (const id of ['C19', 'C20', 'C23']) assert.equal(status(r, id), 'pass', `${id} ${detail(r, id)}`);
    assert.equal(status(await conformance({}), 'C20'), undefined);
  });

  const brokenEvidence: Array<[string, Record<string, string>, string, RegExp]> = [
    ['有工具却没有声明', { INSTANCE: 'plant-a', BREAK: 'evidence_undeclared' }, 'C19', /prepare_evidence/],
    ['缺来源实例标识', {}, 'C20', /source\.instance/],
    ['列出未开放的操作', { INSTANCE: 'plant-a', BREAK: 'evidence_bad_operation' }, 'C20', /no\.such_op/],
    ['未知编号返回别的错误码', { INSTANCE: 'plant-a', BREAK: 'evidence_leaks_unknown' }, 'C23', /EVIDENCE_EXPIRED/],
  ];
  for (const [title, env, id, re] of brokenEvidence) {
    it(`抓住不合规的证据包：${title}（${id}）`, async () => {
      const r = await conformance({ EVIDENCE: 'on', ...env });
      assert.equal(status(r, id), 'fail', JSON.stringify(r.checks.filter((c) => c.status !== 'pass')));
      assert.match(detail(r, id), re);
    });
  }

  it('数值边界（#142）：卡片声明了 min_value / max_value 且来源真的拒绝越界值，C17 通过', async () => {
    const r = await conformance({ BOUNDS: 'on' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    assert.equal(status(r, 'C17'), 'pass', detail(r, 'C17'));
  });

  it('数值边界（#142）：卡片声明了边界，来源却放过越界值（卡片在说谎），C17 失败并点名上限', async () => {
    const r = await conformance({ BOUNDS: 'on', BREAK: 'query_ignores_bounds' });
    assert.equal(r.ok, false);
    assert.equal(status(r, 'C17'), 'fail', JSON.stringify(r.checks.filter((c) => c.status !== 'pass')));
    assert.match(detail(r, 'C17'), /参数 limit 超出上限/);
    assert.equal(status(r, 'C02'), 'pass'); // 查询的问题不能连带把基础检查标成失败
  });

  it('C18 只发无必填参数的调用；没有这样的操作时跳过，不去猜业务值', async () => {
    const r = await conformance({ BREAK: 'query_only_required' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    assert.equal(status(r, 'C18'), 'skip');
    assert.match(detail(r, 'C18'), /无必填参数/);
    // 其余检查照常
    for (const id of ['C15', 'C16', 'C17', 'C19']) assert.equal(status(r, id), 'pass', `${id} ${detail(r, id)}`);
  });

  it('1.2 卡片里的 query 被忽略（卡片写 1.1）：C15 跳过，C10 为 warn，整体仍通过', async () => {
    const r = await conformance({ BREAK: 'query_card_1_1' });
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    assert.equal(status(r, 'C10'), 'warn');
    assert.equal(status(r, 'C15'), undefined);
  });
});

describe('listTools 注解', () => {
  it('listToolInfos 返回 readOnlyHint；没给注解的工具没有这个字段；原来的 listTools 不变', async () => {
    const caller = await start({});
    try {
      const infos = await caller.listToolInfos();
      const by = new Map(infos.map((t) => [t.name, t]));
      assert.equal(by.get('find_work_order')!.readOnlyHint, true);
      assert.ok(!('readOnlyHint' in by.get('world.describe')!), '协议工具没有注解');
      assert.deepEqual((await caller.listTools()).sort(), infos.map((t) => t.name).sort());
    } finally {
      await caller.close();
    }
  });
});

describe('query 操作：管理界面和模型视图都看得到（步骤 D 起对模型开放）', () => {
  it('overview（设置页）与 visibleOperations（模型视图）都含 query；被策略关掉的才从模型视图消失', async () => {
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend: new McpWorldClient(await start({})) });
    try {
      const [w] = await reg.overview();
      const q = w.operations.filter((o) => o.kind === 'query').map((o) => o.id);
      assert.ok(q.includes('mes.work_order.find') && q.includes('mes.work_order.read_delay'), q.join(','));
      const { operations } = await reg.visibleOperations('w');
      const visible = operations.filter((o) => o.kind === 'query').map((o) => o.id);
      assert.deepEqual(visible.sort(), q.slice().sort(), '模型视图里应有同样的 query 操作');
      assert.ok(operations.some((o) => o.kind === 'observe'), '其余操作仍在');
    } finally {
      await reg.close(); // 关掉假世界子进程，否则测试进程不会退出
    }
  });

  it('world.query 经客户端真实走通：两步查询、NOT_VISIBLE、参数校验', async () => {
    const client = new McpWorldClient(await start({}));
    try {
      const found = await client.query({ operation: 'mes.work_order.find', arguments: { order_number: 'WO-1' } });
      assert.equal(found.data.reference, 'ref-WO-1');
      assert.equal(found.asOf, '2026-12-11T00:00:00Z');
      const delay = await client.query({ operation: 'mes.work_order.read_delay', arguments: { reference: String(found.data.reference) } });
      assert.deepEqual(delay.data, { evidence: { late_seconds: 3600, root_cause: null } });
      await assert.rejects(client.query({ operation: 'mes.work_order.find', arguments: { order_number: 'WO-NOPE' } }), (e: unknown) => e instanceof WorldError && e.code === 'NOT_VISIBLE');
      await assert.rejects(client.query({ operation: 'mes.work_order.find', arguments: {} }), (e: unknown) => e instanceof WorldError && e.code === 'INVALID_ARGUMENT');
    } finally {
      await client.close();
    }
  });
});
