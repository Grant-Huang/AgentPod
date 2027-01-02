// 假的"世界服务"（测试夹具）：按 World Protocol v1 用 stdio 说 MCP。
// 环境变量控制行为，用来既测正常路径，也造出各种不合规的服务让一致性检查去抓：
//   WORLD_MODE   read_only | evented（默认 evented）
//   FAKE_START   observe 返回的事件游标起点（默认 0，即能读到全部 5 个事件）
//   BREAK        none（默认）| empty_page_no_cursor | expose_write | wrong_version
//                | accept_bad_cursor | wrong_type | dup_ids | camel_case | no_subscribe_guard
//   CARD         off（默认，只给基础能力）| on（v1.1 详细卡片）
//     卡片相关 BREAK：card_dup_ids | card_bad_identifier_ref | card_revision_flaps | card_serves_not_connected
//                | card_types_mismatch | card_bad_status
//     前向兼容（不算不合规）：card_unknown_kind —— 卡片里多一项客户端不认识的操作类型，应被忽略并警告
//   QUERY        off（默认）| on（需要 CARD=on：卡片升到 1.2，带 query 操作，提供 world.query 和对应的普通只读工具）
//     query 相关 BREAK：query_bad_from（引用了不存在的操作）| query_no_tool（声明的工具没提供）
//                | query_not_readonly（工具缺 readOnlyHint）| query_extra_tool（多出未声明的工具）
//                | query_no_validation（完全不校验参数）| query_accepts_extra_arg（只放过多余参数）
//                | query_no_as_of（快照结果缺 as_of）| query_serves_not_connected | query_unknown_op_ok
//                | query_data_not_object | query_card_1_1（卡片仍写 1.1 却带 query）| query_huge（read_summary 返回超大结果）
//     前向兼容（不算不合规）：query_only_required —— 卡片里每个可调用的 query 都有必填参数（一致性检查没有安全样例可用）
//     DOMAIN / SYSTEM / INSTANCE / REVISION：卡片里的业务域、来源系统、实例别名、revision（默认 mes / openmes / 无 / r-1）
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const MODE = process.env.WORLD_MODE ?? 'evented';
const BREAK = process.env.BREAK ?? 'none';
const START = Number(process.env.FAKE_START ?? 0);
const V = BREAK === 'wrong_version' ? 2 : 1;

const ORDERS = [
  { id: 'WO-1', state: { status: 'released', qty: 10 } },
  { id: 'WO-2', state: { status: 'blocked', reason: 'material' } },
  { id: 'WO-3', state: { status: 'done' } },
];
// TIME_BASE=on：复现 #201 的观测和事件时钟，Query 同时在 data 声明时间基。
const TIME_BASE = process.env.TIME_BASE ?? 'off';
const EVENTS = Array.from({ length: 5 }, (_, i) => ({
  id: BREAK === 'dup_ids' && i === 3 ? 'ev-2' : `ev-${i + 1}`,
  kind: i === 2 ? 'equipment_stopped' : 'equipment_alarm',
  clock: (TIME_BASE === 'on' ? 45 : 10) + i,
  payload: { equipment: 'CNC-1', n: i, some_key: 'kept-as-is' },
}));

const CARD = process.env.CARD ?? 'off';
const QUERY = process.env.QUERY ?? 'off';
// SNAPSHOT=on（需要 CARD=on QUERY=on）：再多一项「产出试算快照」的命名查询，返回 SNAPSHOT_JSON 里的整份快照
// （默认关闭，不影响其他用例；用于 docs/SCENARIO_SNAPSHOT_CONTRACT.md 的集成测试）
const SNAPSHOT = process.env.SNAPSHOT ?? 'off';

/** query 操作（v1.2）。两步查询：find 拿到引用，read_delay 用引用读迟交证据；read_summary 无必填参数（供一致性检查安全地发一次真实调用）。 */
const queryOps = (domain) => [
  {
    id: `${domain}.work_order.find`, label: '按工单号找工单', capability: 'work_order', kind: 'query',
    tool: BREAK === 'query_no_tool' ? 'find_work_order_missing' : 'find_work_order',
    parameters: [{ name: 'order_number', type: 'string', required: true, max_length: 32, description: '工单号' }],
    fields: [{ name: 'reference', type: 'string', meaning: '不透明引用，只能原样用于 read_delay' }],
    status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
  },
  {
    id: `${domain}.work_order.read_delay`, label: '读工单迟交证据', capability: 'work_order', kind: 'query',
    tool: 'read_work_order_delay',
    parameters: [
      { name: 'reference', type: 'string', required: true, max_length: 64, from: { operation: BREAK === 'query_bad_from' ? `${domain}.no.such_op` : `${domain}.work_order.find`, field: 'reference' } },
      { name: 'detail', type: 'string', enum: ['summary', 'full'] },
    ],
    fields: [
      { name: 'evidence.late_seconds', type: 'integer', unit: '秒', meaning: '迟交秒数', nullable: true, null_means: '缺少证据，不表示零' },
      ...(TIME_BASE === 'on' ? [{ name: 'time_base', type: 'string', meaning: '时间基；时刻都带站点时区偏移，固定为 rfc3339' }] : []),
    ],
    status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
  },
  {
    id: `${domain}.work_order.read_summary`, label: '读工单汇总', capability: 'work_order', kind: 'query',
    tool: 'read_work_order_summary',
    parameters: [
      { name: 'detail', type: 'string', enum: ['summary', 'full'] },
      ...(process.env.SERIES_TEST === 'on' ? ['dimension','from','to'].map(name=>({name,type:'string'})) : []),
      // BOUNDS=on：带数值边界的整数参数（#142），服务端按边界拒绝；BREAK=query_ignores_bounds 时服务端不查边界（卡片在说谎）
      ...(process.env.BOUNDS === 'on' ? [{ name: 'limit', type: 'integer', min_value: 1, max_value: 100 }] : []),
    ],
    fields: [{ name: 'total', type: 'integer', meaning: '工单总数' },
      ...(process.env.SERIES_TEST === 'on' ? [{name:'options',type:'object',meaning:'候选值',nullable:true,null_means:'无选项'}] : [])],
    status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
  },
  // KNOWLEDGE=<JSON 文件>：发布已确认的业务知识，内容取自该文件的 items；文件不存在时读取失败
  ...(process.env.KNOWLEDGE
    ? [{
        id: `${domain}.knowledge.read_confirmed`, label: '读取已确认的业务知识', capability: 'knowledge', kind: 'query', produces: 'confirmed_knowledge@1',
        parameters: [], fields: [{ name: 'items.content', type: 'string', meaning: '内容' }], status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
      }]
    : []),
  ...(process.env.ROUTE_JSON ? [{
    id: `${domain}.route.read`, label: '已批准工艺路线', capability: 'route', kind: 'query',
    tool: 'read_route', produces: process.env.SIM_ROUTE ? 'simulated_process_route@2' : 'approved_process_route@1',
    parameters: ['route_id', 'revision'].map(name => ({ name, type: 'string', required: true })),
    fields: [{ name: 'edges', type: 'array', meaning: '工序关系' }],
    status: 'enabled', maturity: process.env.SIM_ROUTE ? 'prototype' : 'verified', freshness: { mode: 'snapshot' },
  }] : []),
  ...(SNAPSHOT === 'on'
    ? [{
        id: `${domain}.shift_capacity.snapshot`, label: '读班次产能试算快照', capability: 'shift_capacity', kind: 'query',
        tool: 'read_shift_capacity_snapshot', produces: 'shift_capacity_snapshot@2',
        parameters: process.env.SCOPED_SNAPSHOT === 'on'
          ? ['line', 'shift', 'local_date'].map((name) => ({ name, type: 'string', required: true }))
          : [],
        fields: [{ name: 'processes', type: 'array', meaning: '工序及标准工时' }],
        status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
      }]
    : []),
  // ATTAINMENT=on（需要 CARD=on QUERY=on）：班次达成及同窗设备损失、质量良率三项读取（docs/SHIFT_ATTAINMENT_SCENARIO.md）。
  // 数据取自 ATTAINMENT_JSON / LOSSES_JSON / QUALITY_JSON；LOSSES=off、QUALITY=off 可分别去掉补充读取
  ...(process.env.ATTAINMENT === 'on'
    ? [
        {
          id: `${domain}.production.attainment`, label: '读班次达成', capability: 'production', kind: 'query',
          tool: 'read_shift_attainment', produces: 'shift_attainment@2',
          parameters: [
            ...['line', 'shift', 'local_date'].map((name) => ({ name, type: 'string', required: true })),
            { name: 'limit', type: 'integer', min_value: 1, max_value: 50 },
            { name: 'offset', type: 'integer', min_value: 0, max_value: 10000 },
          ],
          fields: [{ name: 'plan_quantity', type: 'number', meaning: '计划量' }],
          status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
        },
        // SHIFT_HISTORY=on：再加 2025-11-30 至 12-31 每天两班，分页返回
        // SHIFTS=on：列出班次，明细里含读达成所需的产线、班次、日期
        ...(process.env.SHIFTS === 'on' ? [{
          id: `${domain}.production.shifts`, label: '列出班次', capability: 'production', kind: 'query', tool: 'list_shifts', produces: 'shift_plans@1', parameters: process.env.SHIFT_HISTORY === 'on' ? [{ name: 'offset', type: 'integer', min_value: 0 }] : [],
          fields: ['line', 'shift', 'local_date'].map((name) => ({ name: `items[].${name}`, type: 'string', meaning: name })),
          status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
        }] : []),
        ...(process.env.LOSSES === 'off' ? [] : [{
          id: `${domain}.equipment.losses`, label: '读设备损失', capability: 'equipment', kind: 'query',
          tool: 'read_equipment_losses', produces: 'equipment_losses@2',
          parameters: ['from', 'to'].map((name) => ({ name, type: 'string', max_length: 40 })),
          fields: [{ name: 'items', type: 'array', meaning: '设备' }],
          status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
        }]),
        ...(process.env.QUALITY === 'off' ? [] : [{
          id: `${domain}.quality.yield`, label: '读质量良率', capability: 'quality', kind: 'query',
          tool: 'read_quality_yield', produces: 'quality_yield@2',
          parameters: ['from', 'to'].map((name) => ({ name, type: 'string', max_length: 40 })),
          fields: [{ name: 'inspected_quantity', type: 'integer', meaning: '受检件数' }],
          status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
        }]),
      ]
    : []),
  // EQUIPMENT_PAGES（JSON 数组，每项一页）：设备总览，用 cursor 翻页，回包带上收到的 from 供测试核对窗口
  ...(process.env.EQUIPMENT_PAGES ? [{
    id: `${domain}.equipment.overview`, label: '读设备总览', capability: 'equipment', kind: 'query',
    tool: 'read_equipment_overview', produces: 'equipment_overview@2',
    parameters: ['from', 'cursor'].map((name) => ({ name, type: 'string', max_length: 40 })),
    fields: [{ name: 'items', type: 'array', meaning: '设备' }],
    status: 'enabled', maturity: 'prototype', freshness: { mode: 'snapshot' },
  }] : []),
  // 来源没有这项能力：没有 tool，world.query 必须拒绝
  { id: `${domain}.work_order.read_cost`, label: '读工单成本', capability: 'work_order', kind: 'query', parameters: [], status: 'not_connected', reason: 'not_in_source' },
].filter((o) => !(BREAK === 'query_only_required' && o.id.endsWith('.read_summary')));
let describeCalls = 0;
const card = () => {
  describeCalls += 1;
  const domain = process.env.DOMAIN ?? 'mes';
  const ops = [
    {
      id: `${domain}.work_order.read_status`, label: '读工单状态', capability: 'work_order', kind: 'observe',
      object_type: 'work_order', mode: 'get', status: BREAK === 'card_bad_status' ? 'half_open' : 'enabled', maturity: 'verified',
      fields: [
        { name: 'order_no', type: 'string', meaning: '工单号', identifier_kind: BREAK === 'card_bad_identifier_ref' ? 'no_such_kind' : 'work_order_no' },
        { name: 'status', type: 'string', meaning: '来源系统原始状态，未改写' },
        { name: 'completed_qty', type: 'integer', unit: '件', meaning: '车间报工累计完成数量，不代表财务已过账', nullable: true, null_means: '缺少报工证据' },
      ],
      scope: { limits: [
        { dimension: 'site', value: 'SITE-A', enforcement: 'binding' },
        { dimension: 'line', enforcement: 'unverified' },
        { dimension: 'run', value: 'internal-123', enforcement: 'binding' },
        { dimension: 'time_window', value: '08:00-12:00', enforcement: 'source' },
      ], note: '/private/secret' },
      freshness: { mode: 'live' },
    },
    { id: BREAK === 'card_dup_ids' ? `${domain}.work_order.read_status` : `${domain}.work_order.read_list`, label: '读工单列表', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled' },
    { id: `${domain}.downtime.read`, label: '读停机记录', capability: 'equipment', kind: 'observe', object_type: 'downtime', mode: 'list', status: BREAK === 'card_types_mismatch' ? 'enabled' : 'not_connected', reason: 'source_lacks_capability' },
  ];
  if (BREAK === 'card_unknown_kind') ops.push({ id: `${domain}.teleport.run`, label: '将来才有的操作类型', capability: 'work_order', kind: 'teleport', status: 'enabled' });
  if (QUERY === 'on') ops.push(...queryOps(domain));
  if (MODE === 'evented') ops.push({ id: `${domain}.events.subscribe`, label: '订阅事件', capability: 'events', kind: 'subscribe', event_kinds: ['equipment_stopped', 'equipment_alarm'], status: 'enabled' });
  return {
    card_version: QUERY === 'on' && BREAK !== 'query_card_1_1' ? '1.2' : '1.1',
    card_revision: BREAK === 'card_revision_flaps' ? `r-${describeCalls}` : (process.env.REVISION ?? 'r-1'),
    domain: { id: domain, label: domain.toUpperCase() },
    source: { system: process.env.SYSTEM ?? 'openmes', label: process.env.SYSTEM_LABEL ?? 'OpenMES', ...(process.env.INSTANCE ? { instance: process.env.INSTANCE } : {}), version: 'v1', mapping_version: '0.1' },
    identifiers: [{ kind: 'work_order_no', label: '工单号', object_types: ['work_order'], field: 'order_no' }],
    operations: ops,
    // EVIDENCE=on：声明证据包。BREAK=evidence_undeclared 时有工具却不声明
    ...(process.env.EVIDENCE === 'on' && BREAK !== 'evidence_undeclared' ? { evidence: {
      contract: 'evidence_pack@1', ttl_seconds: 3600, max_items: 12, max_page_rows: 500,
      operations: [BREAK === 'evidence_bad_operation' ? `${domain}.no.such_op` : `${domain}.work_order.read_summary`],
    } } : {}),
  };
};

const err = (code) => ({ ok: false, code, message: 'SECRET-DETAIL' });
// BINDING=on|run_virtual_minute|per_request|snapshot：复现 #244 的 capabilities.binding.time_basis
const BINDING = process.env.BINDING ?? 'off';
const bindingBlock = () => {
  if (BINDING === 'off') return {};
  const mode = BINDING === 'on' || BINDING === 'run_virtual_minute' ? 'run_virtual_minute'
    : BINDING === 'per_request' ? 'per_request'
    : BINDING === 'snapshot' ? 'snapshot'
    : null;
  if (!mode) return {};
  return {
    binding: {
      id: process.env.BINDING_ID ?? 'plant-a',
      access: 'read_only',
      time_basis: mode === 'snapshot'
        ? { mode, as_of: process.env.BINDING_AS_OF ?? '2026-01-15T16:20:00Z' }
        : { mode },
    },
  };
};

// TIME_CONTEXT=on：observe/query 带回分列 time_context（业务截止 vs 采集）
const TIME_CONTEXT = process.env.TIME_CONTEXT ?? 'off';
const timeContextBlock = () => {
  if (TIME_CONTEXT !== 'on') return {};
  return {
    time_context: {
      ...(TIME_KIND ? { kind: TIME_KIND } : {}),
      timeline_version: process.env.TIMELINE_VERSION ?? 'run-1',
      committed_minute: Number(process.env.COMMITTED_MINUTE ?? 20),
      business_as_of: process.env.BUSINESS_AS_OF ?? '2026-01-15T16:20:00Z',
      captured_at: process.env.CAPTURED_AT ?? '2026-12-18T20:18:11Z',
      site_time: {
        site_local: process.env.SITE_LOCAL ?? '2026-01-15T08:20:00-08:00',
        offset: process.env.SITE_OFFSET ?? '-08:00',
        time_zone: process.env.SITE_TZ ?? 'America/Vancouver',
        rule_version: process.env.SITE_RULE ?? '2025b',
      },
    },
  };
};

/** 样例运行的第 m 分钟对应的时刻；查询只收发带时区偏移的时刻，分钟只留在 time_context 里 */
const at = (m) => new Date(Date.parse('2026-03-08T08:00:00Z') + m * 60_000).toISOString().replace('.000Z', '+08:00');
const committed = Number(process.env.COMMITTED_MINUTE ?? 20);
// TIME_KIND=run|live_source：这份数据是仿真运行还是实时来源
const TIME_KIND = process.env.TIME_KIND;

const caps = () => ({
  ok: true, protocol_version: V,
  capabilities: {
    ...(CARD === 'on' ? card() : {}),
    access_mode: MODE, object_types: ['work_order'],
    event_kinds: MODE === 'evented' ? ['equipment_stopped', 'equipment_alarm'] : [],
    snapshot_consistency: 'per_source', actions: [],
    ...bindingBlock(),
  },
});

function call(name, a) {
  switch (name) {
    case 'world.describe': return caps();
    case 'world.prepare_evidence': return prepareEvidence(a);
    case 'world.read_evidence': return packs.has(a.pack_id) && !evidencePlan().expired ? readEvidence(a) : err(BREAK === 'evidence_leaks_unknown' ? 'NOT_VISIBLE' : 'EVIDENCE_EXPIRED');
    case 'world.observe': {
      if (a.selection?.type === 'downtime' && BREAK === 'card_serves_not_connected') {
        return { ok: true, protocol_version: V, objects: [], as_of: '2026-12-11T00:00:00Z', cursor: null, consistency: 'per_source' };
      }
      if (a.selection?.type !== 'work_order') return err('UNSUPPORTED_CAPABILITY');
      let rows = a.selection.id ? ORDERS.filter((o) => o.id === a.selection.id) : ORDERS;
      rows = rows.slice(0, a.limit ?? 50);
      const toObj = (o) => BREAK === 'camel_case'
        ? { ref: { type: BREAK === 'wrong_type' ? 'x' : 'work_order', id: o.id }, state: o.state, observedAt: 'T' }
        : { ref: { type: BREAK === 'wrong_type' ? 'x' : 'work_order', id: o.id }, state: process.env.TEST_PLANT ? { ...o.state, plant: process.env.TEST_PLANT } : o.state, observed_at: '2026-12-11T00:00:00Z' };
      return {
        ok: true, protocol_version: V, objects: rows.map(toObj),
        as_of: TIME_CONTEXT === 'on' ? (process.env.CAPTURED_AT ?? '2026-12-18T20:18:11Z') : '2026-12-11T00:00:00Z',
        cursor: MODE === 'evented' ? String(START) : null, consistency: 'per_source',
        ...(TIME_BASE === 'on' ? { time_base: 'rfc3339', clock: TIME_CONTEXT === 'on' ? Number(process.env.COMMITTED_MINUTE ?? 20) : 120 } : { clock: 14 }),
        ...timeContextBlock(),
      };
    }
    case 'world.subscribe': {
      if (MODE !== 'evented' && BREAK !== 'no_subscribe_guard') return err('UNSUPPORTED_CAPABILITY');
      const after = Number(a.cursor);
      if (!Number.isInteger(after) || after < 0 || after > EVENTS.length) {
        return BREAK === 'accept_bad_cursor' ? { ok: true, protocol_version: V, events: [], next_cursor: '0' } : err('CURSOR_EXPIRED');
      }
      const events = EVENTS.slice(after, after + (a.limit ?? 100));
      const next = after + events.length;
      const page = { ok: true, protocol_version: V, ...(TIME_BASE === 'on' ? { time_base: 'rfc3339' } : {}), events: events.map((e) => ({ ...e, occurred_at: undefined })), next_cursor: String(next) };
      if (BREAK === 'empty_page_no_cursor' && events.length === 0) delete page.next_cursor;
      return page;
    }
    case 'world.query':
      if (process.env.KNOWLEDGE && a.operation?.endsWith('.knowledge.read_confirmed')) {
        return fs.existsSync(process.env.KNOWLEDGE)
          ? { ok: true, protocol_version: V, operation: a.operation, as_of: '2026-12-25T01:00:00Z', truncated: false, data: { items: JSON.parse(fs.readFileSync(process.env.KNOWLEDGE, 'utf8')) } }
          : err('WORLD_UNAVAILABLE');
      }
      return query(a);
    default: return null;
  }
}

// EVIDENCE_PLAN=<JSON 文件>：控制证据包，每次调用都重读，测试可以中途改。
//   fail：依次用在每次 prepare 上的错误码，用完即成功；field：失败项点名的参数；usable / checks / alignment：照抄进证据；expired：所有编号都失效
const evidencePlan = () => (process.env.EVIDENCE_PLAN ? JSON.parse(fs.readFileSync(process.env.EVIDENCE_PLAN, 'utf8')) : {});
/** 600 行：比一次读回的 500 行多，用来测分页和成稿后的回查 */
const PACK_ROWS = Array.from({ length: 600 }, (_, i) => ({ order: `WO-${i + 1}`, qty: 70_000 + i }));
const packs = new Set();
function prepareEvidence(a) {
  const plan = evidencePlan();
  const code = plan.fail?.shift();
  if (code) fs.writeFileSync(process.env.EVIDENCE_PLAN, JSON.stringify(plan));
  const id = `pack-${packs.size + 1}`;
  packs.add(id);
  return {
    ok: true, protocol_version: V, pack_id: id, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    items: a.items.map((x, i) => (code ? { key: x.key, usable: 'no', code, ...(plan.field ? { field: plan.field } : {}) } : {
      key: x.key, evidence_id: `E${i + 1}`, operation: x.operation, usable: plan.usable ?? 'yes', as_of: '2026-12-11T00:00:00Z',
      collections: [{ path: 'items', count: PACK_ROWS.length }], cleaning: [], mapping: { version: '0.1', unmapped: [] },
      alignment: plan.alignment ?? [], checks: plan.checks ?? [], digest: 'sha256:fixture',
    })),
  };
}
function readEvidence(a) {
  const head = { ok: true, protocol_version: V, evidence_id: a.evidence_id, digest: 'sha256:fixture' };
  if (a.path === undefined) return { ...head, data: { total: PACK_ROWS.length } };
  const rows = PACK_ROWS.slice(a.offset, a.offset + a.limit);
  const end = a.offset + rows.length;
  return { ...head, path: a.path, rows, total: PACK_ROWS.length, next_offset: end < PACK_ROWS.length ? end : null };
}

/** world.query：按卡片里声明的参数严格校验，然后返回固定的样例数据。 */
function query(a) {
  const domain = process.env.DOMAIN ?? 'mes';
  const op = queryOps(domain).find((o) => o.id === a.operation);
  const reply = (data) => ({
    ok: true, protocol_version: V, operation: a.operation,
    data: BREAK === 'query_data_not_object' ? [data] : data,
    ...(BREAK === 'query_no_as_of' ? {} : {
      as_of: TIME_CONTEXT === 'on'
        ? (process.env.BUSINESS_AS_OF ?? '2026-01-15T16:20:00Z')
        : '2026-12-11T00:00:00Z',
    }),
    truncated: false,
    ...timeContextBlock(),
  });
  if (!op) return BREAK === 'query_unknown_op_ok' ? reply({}) : err('INVALID_ARGUMENT');
  if (op.status === 'not_connected') return BREAK === 'query_serves_not_connected' ? reply({}) : err('UNSUPPORTED_CAPABILITY');
  const args = a.arguments ?? {};
  if (BREAK !== 'query_no_validation') {
    for (const p of op.parameters) {
      const v = args[p.name];
      if (v === undefined) { if (p.required) return err('INVALID_ARGUMENT'); continue; }
      // integer 在 JS 里是 number：按类型名直接比较会把所有整数参数都当成类型错误（#142 之前没有整数参数，所以没暴露）
      if (typeof v !== (p.type === 'integer' ? 'number' : p.type) || (p.type === 'integer' && !Number.isInteger(v))) return err('INVALID_ARGUMENT');
      if (p.type === 'string' && v.length > (p.max_length ?? 64)) return err('INVALID_ARGUMENT');
      if (p.enum && !p.enum.includes(v)) return err('INVALID_ARGUMENT');
      if (BREAK !== 'query_ignores_bounds' && typeof v === 'number' && ((p.max_value !== undefined && v > p.max_value) || (p.min_value !== undefined && v < p.min_value))) return err('INVALID_ARGUMENT');
    }
    if (BREAK !== 'query_accepts_extra_arg') {
      for (const k of Object.keys(args)) if (!op.parameters.some((p) => p.name === k)) return err('INVALID_ARGUMENT');
    }
  }
  if (op.id.endsWith('.production.attainment')) {
    const base = JSON.parse(process.env.ATTAINMENT_JSON ?? '{}');
    const all = base.orders ?? [];
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 20;
    const page = all.slice(offset, offset + limit);
    const next = offset + page.length < all.length ? offset + page.length : undefined;
    return reply({ ...base, orders: page, ...(next === undefined ? {} : { next_offset: next }) });
  }
  // WINDOWS=on：设备损失默认统计近 1 天，质量良率默认近 7 天；起点早于 7 天前的拒绝，回包写明实际起止
  if (process.env.WINDOWS === 'on' && /\.(equipment\.losses|quality\.yield)$/.test(op.id)) {
    const to = Date.parse('2026-12-27T17:01:00Z');
    const day = 24 * 3600_000;
    const from = args.from ? Date.parse(args.from) : to - (op.id.endsWith('.losses') ? 1 : 7) * day;
    if (!(from >= to - 7 * day)) return err('INVALID_ARGUMENT');
    const week = from === to - 7 * day;
    return reply({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), items: [{ id: 'M1', good: week ? 100 : 10, seen: week ? 120 : 20 }, { id: 'M2', good: week ? 281 : 39, seen: week ? 390 : 60 }] });
  }
  if (op.id.endsWith('.equipment.losses')) {
    // 仿真按整分钟提交，截面那一分钟已经完整；实时来源只到截面时刻
    if (Date.parse(args.to) > Date.parse(at(committed + (TIME_KIND === 'run' ? 1 : 0)))) return err('INVALID_ARGUMENT');
    return reply({ ...JSON.parse(process.env.LOSSES_JSON ?? '{"items":[]}'), snapshot_time: at(Number(process.env.LOSSES_COMMITTED ?? committed)) });
  }
  if (op.id.endsWith('.equipment.overview')) {
    const pages = JSON.parse(process.env.EQUIPMENT_PAGES);
    const page = Number(args.cursor ?? 0);
    return reply({ items: pages[page], from: args.from ?? null, to: null, next_cursor: page + 1 < pages.length ? String(page + 1) : null, snapshot_time: at(committed) });
  }
  if (op.id.endsWith('.quality.yield')) {
    return reply({ ...JSON.parse(process.env.QUALITY_JSON ?? '{}'), snapshot_time: at(committed) });
  }
  if (op.id.endsWith('.route.read')) return reply(JSON.parse(process.env.ROUTE_JSON));
  if (op.id.endsWith('.shift_capacity.snapshot')) return reply(JSON.parse(process.env.SNAPSHOT_JSON ?? '{}'));
  if (op.id.endsWith('.find')) {
    return ORDERS.some((o) => o.id === args.order_number) ? reply({ reference: `ref-${args.order_number}` }) : err('NOT_VISIBLE');
  }
  if (op.id.endsWith('.production.shifts')) {
    const row = (shift, local_date, from, to, status) => ({ line: 'LINE-A', shift, local_date, start_at: `${local_date}T${from}:00-08:00`, end_at: `${local_date}T${to}:00-08:00`, status });
    const items = [row('A', '2026-12-27', '06:00', '14:00', 'in_progress'), row('B', '2026-12-26', '14:00', '22:00', 'ended')];
    if (process.env.SHIFT_HISTORY !== 'on') return reply({ items, total: 2, next_offset: null });
    for (let d = 31; d >= 0; d--) for (const s of ['B', 'A']) items.push(row(s, d ? `2025-12-${String(d).padStart(2, '0')}` : '2025-11-30', s === 'A' ? '06:00' : '14:00', s === 'A' ? '14:00' : '22:00', 'ended'));
    const from = args.offset ?? 0;
    return reply({ items: items.slice(from, from + 25), total: items.length, next_offset: from + 25 < items.length ? from + 25 : null });
  }
  if (op.id.endsWith('.read_delay')) {
    return ORDERS.some((o) => `ref-${o.id}` === args.reference) ? reply({ ...(TIME_BASE === 'on' ? { time_base: 'rfc3339' } : {}), evidence: { late_seconds: 3600, root_cause: null } }) : err('NOT_VISIBLE');
  }
  if (process.env.SERIES_TEST === 'on' && args.dimension && Date.parse(args.from) > Date.parse('2026-12-27T09:00:00-08:00')) {
    return { ...reply({total:0,measurement_count:0, gaps:['no_measurement_in_window']}),
      time_context:{kind:'run', business_as_of:'2026-12-27T09:00:00-08:00', captured_at:'2026-12-29T00:00:00Z'} };
  }
  if (process.env.SERIES_TEST === 'on' && args.dimension && !['width','diameter'].includes(args.dimension))
    return reply({total:0,options:{dimension:[{label:'直径',code:'diameter'}]}});
  if (process.env.SERIES_TEST === 'on' && (args.detail || args.dimension)) {
    const center = args.detail === 'summary' || args.dimension === 'width' ? 9998.61 : 10002.70;
    return reply({total:53,chart:{chart:'Xbar-R',center,ucl:center+20,lcl:center-20,
      points:Array.from({length:53},(_,i)=>({subgroup:i+1,value:center+(i===19?30:i%2),n:5,
        beyond_limit:i===19,pad:'x'.repeat(440)}))},
      capability:{cpk:null,limitations:['mixed_specifications']}});
  }
  if (BREAK === 'query_huge') return reply({ total: ORDERS.length, blob: 'x'.repeat(300_000) });
  return reply({ total: ORDERS.length });
}

// 工具清单：[名字, 是否带 readOnlyHint]。query 世界还要提供 world.query 和各 query 操作声明的普通工具（双入口）
const TOOLS = [
  ['world.describe', undefined], ['world.observe', undefined], ['world.subscribe', undefined],
  ...(QUERY === 'on' ? [['world.query', undefined], ['find_work_order', true], ...(process.env.ROUTE_JSON ? [['read_route', true]] : []), ...(SNAPSHOT === 'on' ? [['read_shift_capacity_snapshot', true]] : []), ...(process.env.EQUIPMENT_PAGES ? [['read_equipment_overview', true]] : []), ...(process.env.ATTAINMENT === 'on' ? [['read_shift_attainment', true], ...(process.env.LOSSES === 'off' ? [] : [['read_equipment_losses', true]]), ...(process.env.QUALITY === 'off' ? [] : [['read_quality_yield', true]])] : []), ['read_work_order_delay', BREAK === 'query_not_readonly' ? undefined : true], ...(BREAK === 'query_only_required' ? [] : [['read_work_order_summary', true]])] : []),
  ...(process.env.EVIDENCE === 'on' ? [['world.prepare_evidence', true], ['world.read_evidence', true]] : []),
  ...(BREAK === 'query_extra_tool' ? [['drop_everything', true]] : []),
  ...(BREAK === 'expose_write' ? [['world.execute', undefined]] : []),
].filter(([n]) => !(BREAK === 'query_no_tool' && n === 'find_work_order'));

createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  if (msg.method === 'initialize') reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake-world', version: '0' } });
  else if (msg.method === 'tools/list') reply({ tools: TOOLS.map(([name, ro]) => ({ name, inputSchema: { type: 'object' }, ...(ro === undefined ? {} : { annotations: { readOnlyHint: ro } }) })) });
  else if (msg.method === 'tools/call') {
    if (msg.params.name === 'crash_now') process.exit(1);
    const r = call(msg.params.name, msg.params.arguments ?? {});
    reply(r === null ? { isError: true, content: [] } : { structuredContent: r, content: [] });
  }
});
