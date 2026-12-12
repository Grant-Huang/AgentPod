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
//     DOMAIN / SYSTEM / INSTANCE / REVISION：卡片里的业务域、来源系统、实例别名、revision（默认 mes / openmes / 无 / r-1）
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
const EVENTS = Array.from({ length: 5 }, (_, i) => ({
  id: BREAK === 'dup_ids' && i === 3 ? 'ev-2' : `ev-${i + 1}`,
  kind: i === 2 ? 'equipment_stopped' : 'equipment_alarm',
  clock: 10 + i,
  payload: { equipment: 'CNC-1', n: i, some_key: 'kept-as-is' },
}));

const CARD = process.env.CARD ?? 'off';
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
      scope: { limits: [{ dimension: 'site', value: 'WA', enforcement: 'binding' }, { dimension: 'line', enforcement: 'unverified' }] },
      freshness: { mode: 'live' },
    },
    { id: BREAK === 'card_dup_ids' ? `${domain}.work_order.read_status` : `${domain}.work_order.read_list`, label: '读工单列表', capability: 'work_order', kind: 'observe', object_type: 'work_order', mode: 'list', status: 'enabled' },
    { id: `${domain}.downtime.read`, label: '读停机记录', capability: 'equipment', kind: 'observe', object_type: 'downtime', mode: 'list', status: BREAK === 'card_types_mismatch' ? 'enabled' : 'not_connected', reason: 'source_lacks_capability' },
  ];
  if (BREAK === 'card_unknown_kind') ops.push({ id: `${domain}.teleport.run`, label: '将来才有的操作类型', capability: 'work_order', kind: 'teleport', status: 'enabled' });
  if (MODE === 'evented') ops.push({ id: `${domain}.events.subscribe`, label: '订阅事件', capability: 'events', kind: 'subscribe', event_kinds: ['equipment_stopped', 'equipment_alarm'], status: 'enabled' });
  return {
    card_version: '1.1',
    card_revision: BREAK === 'card_revision_flaps' ? `r-${describeCalls}` : (process.env.REVISION ?? 'r-1'),
    domain: { id: domain, label: domain.toUpperCase() },
    source: { system: process.env.SYSTEM ?? 'openmes', label: process.env.SYSTEM_LABEL ?? 'OpenMES', ...(process.env.INSTANCE ? { instance: process.env.INSTANCE } : {}), version: 'v1', mapping_version: '0.1' },
    identifiers: [{ kind: 'work_order_no', label: '工单号', object_types: ['work_order'], field: 'order_no' }],
    operations: ops,
  };
};

const err = (code) => ({ ok: false, code, message: 'SECRET-DETAIL' });
const caps = () => ({
  ok: true, protocol_version: V,
  capabilities: {
    ...(CARD === 'on' ? card() : {}),
    access_mode: MODE, object_types: ['work_order'],
    event_kinds: MODE === 'evented' ? ['equipment_stopped', 'equipment_alarm'] : [],
    snapshot_consistency: 'per_source', actions: [],
  },
});

function call(name, a) {
  switch (name) {
    case 'world.describe': return caps();
    case 'world.observe': {
      if (a.selection?.type === 'downtime' && BREAK === 'card_serves_not_connected') {
        return { ok: true, protocol_version: V, objects: [], as_of: '2026-12-11T00:00:00Z', cursor: null, consistency: 'per_source' };
      }
      if (a.selection?.type !== 'work_order') return err('UNSUPPORTED_CAPABILITY');
      let rows = a.selection.id ? ORDERS.filter((o) => o.id === a.selection.id) : ORDERS;
      rows = rows.slice(0, a.limit ?? 50);
      const toObj = (o) => BREAK === 'camel_case'
        ? { ref: { type: BREAK === 'wrong_type' ? 'x' : 'work_order', id: o.id }, state: o.state, observedAt: 'T' }
        : { ref: { type: BREAK === 'wrong_type' ? 'x' : 'work_order', id: o.id }, state: o.state, observed_at: '2026-12-11T00:00:00Z' };
      return {
        ok: true, protocol_version: V, objects: rows.map(toObj), as_of: '2026-12-11T00:00:00Z',
        cursor: MODE === 'evented' ? String(START) : null, consistency: 'per_source', clock: 14,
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
      const page = { ok: true, protocol_version: V, events: events.map((e) => ({ ...e, occurred_at: undefined })), next_cursor: String(next) };
      if (BREAK === 'empty_page_no_cursor' && events.length === 0) delete page.next_cursor;
      return page;
    }
    default: return null;
  }
}

const TOOLS = ['world.describe', 'world.observe', 'world.subscribe', ...(BREAK === 'expose_write' ? ['world.execute'] : [])];

createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  if (msg.method === 'initialize') reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake-world', version: '0' } });
  else if (msg.method === 'tools/list') reply({ tools: TOOLS.map((name) => ({ name, inputSchema: { type: 'object' } })) });
  else if (msg.method === 'tools/call') {
    if (msg.params.name === 'crash_now') process.exit(1);
    const r = call(msg.params.name, msg.params.arguments ?? {});
    reply(r === null ? { isError: true, content: [] } : { structuredContent: r, content: [] });
  }
});
