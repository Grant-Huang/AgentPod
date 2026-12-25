/**
 * 写作流程对照用的模拟工厂：只读 MCP 世界，三项查询的结构与 MOM-MCP 相同，数据全部为虚构，每次相同。
 * 两个场景：clear 有明确瓶颈；unclear 没有接近满负荷的工作中心，并含一个没有检验的班次。
 * 标准答案由这里的原始数据算出（truth），不手写，避免题目和答案对不上。
 */
import http from 'node:http';

/** 班次行：[日期, 班次, 首检件数, 合格件数]；设备：[编号, 工作中心, 机型, 计划分钟, 运行分钟|null, 首检合格|null, 已检|null, 完工数]；工单：[编号, 等待分钟] */
export const SCENES = {
  clear: {
    minute: 5760,
    shifts: [['2031-03-03', 'QC-A', 240, 228], ['2031-03-03', 'QC-B', 200, 170], ['2031-03-04', 'QC-A', 260, 252], ['2031-03-04', 'QC-B', 180, 144],
      ['2031-03-05', 'QC-A', 250, 245], ['2031-03-05', 'QC-B', 220, 198]],
    orders: [['WO-3107', 3130], ['WO-3121', 2210], ['WO-3126', 1505], ['WO-3140', 1190], ['WO-3152', 340]],
    equipment: [
      ...[1, 2, 3, 4, 5, 6].map((i) => ['MIL-0' + i, 'WC-MILL', 'mill', 2880, 2850 - i * 5, i === 4 ? 66 : 118, 120, 120]),
      ...[1, 2, 3].map((i) => ['TRN-0' + i, 'WC-TURN', 'lathe', 2880, 1980 + i * 20, 98, 100, 100]),
      ['ASY-01', 'WC-ASSY', 'assembly', 2880, 1730, 1237, 1350, 1350], ['INS-01', 'WC-INSP', 'inspection', 2880, 1150, 1237, 1350, 1350],
      ...['GRD-01', 'GRD-02', 'GRD-03', 'HTR-01'].map((id) => [id, id.startsWith('G') ? 'WC-GRIND' : 'WC-HEAT', id.startsWith('G') ? 'grinder' : 'furnace', 2880, null, null, null, 0]),
    ],
  },
  unclear: {
    minute: 4320,
    shifts: [['2031-06-10', 'QC-A', 300, 261], ['2031-06-10', 'QC-B', 150, 141], ['2031-06-11', 'QC-A', 280, 252], ['2031-06-11', 'QC-B', 0, 0],
      ['2031-06-12', 'QC-A', 320, 256], ['2031-06-12', 'QC-B', 170, 161]],
    orders: [['WO-5208', 47]],
    equipment: [
      ...[1, 2, 3, 4].map((i) => ['MIL-0' + i, 'WC-MILL', 'mill', 2160, [1960, 1010, 990, 1020][i - 1], 95, 100, 100]),
      ...[1, 2, 3].map((i) => ['TRN-0' + i, 'WC-TURN', 'lathe', 2160, 1240 + i * 10, 97, 100, 100]),
      ['ASY-01', 'WC-ASSY', 'assembly', 2160, 1250, 1071, 1220, 1220], ['INS-01', 'WC-INSP', 'inspection', 2160, 980, 1071, 1220, 1220],
      ['GRD-01', 'WC-GRIND', 'grinder', 2160, null, null, null, 0], ['GRD-02', 'WC-GRIND', 'grinder', 2160, null, null, null, 0],
    ],
  },
};

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const ratio = (a, b) => (b ? a / b : null);
/** 报告里写作百分数，保留两位 */
export const pct = (v) => (v * 100).toFixed(2);

export function truth(name) {
  const s = SCENES[name];
  const by = (i) => [...new Set(s.shifts.map((x) => x[i]))].map((key) => {
    const part = s.shifts.filter((x) => x[i] === key);
    return { key, first: sum(part, (x) => x[2]), passed: sum(part, (x) => x[3]), rate: ratio(sum(part, (x) => x[3]), sum(part, (x) => x[2])) };
  });
  const centers = [...new Set(s.equipment.map((e) => e[1]))].map((key) => {
    const known = s.equipment.filter((e) => e[1] === key && e[4] !== null);
    return { key, load: known.length ? ratio(sum(known, (e) => e[4]), sum(known, (e) => e[3])) : null };
  }).filter((c) => c.load !== null).sort((a, b) => b.load - a.load);
  return {
    rate: ratio(sum(s.shifts, (x) => x[3]), sum(s.shifts, (x) => x[2])), days: by(0), shifts: by(1),
    orders: s.orders.map(([id, age]) => ({ id, age })), centers,
    bottleneck: centers[0].load >= 0.8 ? centers[0].key : null,
    noData: s.equipment.filter((e) => e[4] === null).map((e) => e[0]),
    odd: s.equipment.filter((e) => e[6] && e[5] / e[6] < 0.7).map((e) => ({ id: e[0], rate: e[5] / e[6] })),
    busiest: s.equipment.filter((e) => e[4] !== null && e[4] / e[3] > 0.9).map((e) => e[0]),
  };
}

const quality = (first, passed) => ({
  observations: first / 10, quantity_with_evidence: first, unknown_quantity_observations: 0, first_passed_quantity: passed, first_known_quantity: first, first_missing_quantity: 0,
  first_pass_yield: ratio(passed, first), first_result_coverage: first ? 1 : null, closed_passed_quantity: passed, closed_known_quantity: passed, scrapped_quantity: 0,
});
const efficiency = (list) => {
  const known = list.filter((e) => e[4] !== null);
  const all = known.length === list.length;
  const run = all ? sum(known, (e) => e[4]) : null, checked = all ? sum(known, (e) => e[6]) : null, good = all ? sum(known, (e) => e[5]) : null;
  const planned = sum(list, (e) => e[3]);
  return { availability: all ? run / planned : null, performance: null, quality: all ? ratio(good, checked) : null, oee: null, planned_minutes: planned, operating_minutes: run, inspected_quantity: checked, first_pass_quantity: good };
};

export function answers(name) {
  const s = SCENES[name];
  const base = { time_base: 'run_virtual_minute', committed_minute: s.minute, site_id: 'SITE-X', event_cursor: 1 };
  const total = quality(sum(s.shifts, (x) => x[2]), sum(s.shifts, (x) => x[3]));
  const group = (list, id) => ({ work_center_id: id, equipment_count: list.length, completed_quantity: sum(list, (e) => e[7]), fault_minutes: 0, efficiency: efficiency(list) });
  return {
    'mes.quality.read_overview': { ...base, from_minute: 0, to_minute: s.minute + 1, outstanding_orders: s.orders.length, by_stage: { final_inspection: total }, quality: total, next_offset: null,
      items: s.shifts.map(([local_date, shift_id, first, passed]) => ({ local_date, shift_id, stage: 'final_inspection', equipment_id: 'INS-01', quality: quality(first, passed) })) },
    'mes.quality.read_disposition_queue': { ...base, next_offset: null,
      items: s.orders.map(([work_order, age_minutes]) => ({ work_order, age_minutes, first_minute: s.minute - age_minutes, first_result: 'fail', open_status: 'awaiting_disposition', stage: 'final_inspection',
        equipment_id: 'INS-01', work_center: 'WC-INSP', quantity: 10, inspection_id: null, final_result: null, blocks_work_order: true })) },
    'mes.equipment.read_overview': { ...base, from_minute: 0, to_minute: s.minute + 1, next_cursor: null,
      groups: [group(s.equipment, null), ...[...new Set(s.equipment.map((e) => e[1]))].map((id) => group(s.equipment.filter((e) => e[1] === id), id))],
      items: s.equipment.map((e) => ({ equipment_id: e[0], work_center_id: e[1], equipment_type: e[2], line_id: null, efficiency: efficiency([e]), output: { completed_quantity: e[7] },
        states: { unobserved_minutes: e[4] === null ? s.minute : 0, minutes: { running: e[4] ?? 0, fault: 0, idle: e[4] === null ? 0 : e[3] - e[4] } } })) },
  };
}

const field = (name, meaning, type = 'integer', extra = {}) => ({ name, meaning, type, nullable: Boolean(extra.null_means), ...extra });
const LIMIT = { name: 'limit', type: 'integer', required: false, min_value: 1, max_value: 100 };
const WINDOW = ['from_minute', 'to_minute'].map((name) => ({ name, type: 'integer', required: false, min_value: 0, max_value: 1_000_000 }));
const QUALITY = [field('items', '业务明细', 'array'), field('items.local_date', '当地日期', 'string'), field('items.shift_id', '班次编号', 'string'), field('items.quality.first_known_quantity', '已知首检结果件数'),
  field('items.quality.first_passed_quantity', '首检合格件数'), field('items.quality.first_pass_yield', '首过率', 'number', { unit: 'ratio', null_means: '没有首检结果' })];
const QUEUE = [field('items', '业务明细', 'array'), field('items.work_order', '工单编号', 'string'), field('items.quantity', '检验件数'), field('items.age_minutes', '在队列中等待的时长', 'integer', { unit: 'min' }), field('items.open_status', '未结处置状态', 'string')];
const EQUIPMENT = [field('groups', '站点或工位汇总', 'array'), field('groups.work_center_id', '工位编号', 'string', { null_means: '全站汇总' }), field('items', '设备明细', 'array'), field('items.equipment_id', '设备编号', 'string'),
  field('items.efficiency.availability', '可用率，运行时间除以计划生产时间', 'number', { unit: 'ratio', null_means: '缺少计算证据' }), field('items.efficiency.quality', '质量率', 'number', { unit: 'ratio', null_means: '缺少计算证据' }),
  field('items.states.unobserved_minutes', '没有状态数据的分钟数', 'integer', { unit: 'min' })];
const operation = (id, label, parameters, fields, capability) => ({ id, kind: 'query', label, status: 'enabled', capability, freshness: { mode: 'live' }, parameters, fields,
  scope: { limits: [{ dimension: 'site', enforcement: 'binding', value: 'SITE-X' }] } });
const CARD = { ok: true, protocol_version: 1, capabilities: {
  card_version: '1.2', card_revision: 'synthetic-1', access_mode: 'evented', actions: [], object_types: [], event_kinds: [], identifiers: [], snapshot_consistency: 'per_source',
  domain: { id: 'mes', label: '制造执行' }, source: { system: 'synthetic', label: '模拟工厂', instance: 'synthetic', version: '1', mapping_version: 'synthetic-v1' },
  operations: [operation('mes.quality.read_overview', '读取质量总览', [LIMIT, ...WINDOW], QUALITY, 'quality'),
    operation('mes.quality.read_disposition_queue', '读取质量待处置工单', [LIMIT], QUEUE, 'quality'),
    operation('mes.equipment.read_overview', '读取设备总览', [LIMIT, ...WINDOW], EQUIPMENT, 'equipment')] } };
const TOOLS = ['describe', 'observe', 'subscribe', 'query'].map((x) => ({ name: 'world.' + x, description: x, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false } }));

/** 只监听本机，返回 { url, close } */
export async function startWorld(scene) {
  const data = answers(scene);
  // 业务截止时间随场景固定，不取当前时间
  const asOf = new Date(Date.parse(SCENES[scene].shifts.at(-1)[0] + 'T18:00:00Z')).toISOString();
  const reply = (body) => ({ content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, isError: false });
  const handle = (method, p) => {
    if (method === 'initialize') return { protocolVersion: p.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'synthetic-factory', version: '1' } };
    if (method === 'tools/list') return { tools: TOOLS };
    if (method !== 'tools/call') return {};
    if (p.name === 'world.describe') return reply(CARD);
    const found = p.name === 'world.query' && data[p.arguments?.operation];
    return reply(found ? { ok: true, protocol_version: 1, operation: p.arguments.operation, as_of: asOf, time_base: 'run_virtual_minute', truncated: false, data: found }
      : { ok: false, protocol_version: 1, code: 'UNSUPPORTED_CAPABILITY', message: 'not available' });
  };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const m = JSON.parse(raw);
    if (m.id === undefined) { res.writeHead(202).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: handle(m.method, m.params ?? {}) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + server.address().port + '/mcp', close: () => { server.closeAllConnections(); server.close(); } };
}
