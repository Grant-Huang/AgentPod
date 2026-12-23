/** Read-only equipment snapshot for a single bound World. No model or cross-source lookup. */
export const overviewId = 'mes.equipment.read_overview';
export const intervalsId = 'mes.equipment.read_state_intervals';

type Row = Record<string, unknown>;
type Query = (operation: string, args: Row, purpose: string) => Promise<Row>;
type Snapshot = { rows: Row[]; minute: number; source: string; unverified: boolean };
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

class ReadFailure extends Error {}
const mismatch = '设备数据的运行或时间水位不一致，未合并。请在来源稳定后重试。';
const incomplete = '设备明细不完整，无法核对当前状态。请检查来源的分页和返回字段。';

type RunParameter = { required?: boolean; enum?: unknown[]; from_operation?: string };
type RunScope = { id?: string; overview: boolean; intervals: boolean };

export function equipmentRunScope(args: string[], overview?: RunParameter, intervals?: RunParameter): RunScope | null {
  const params = [overview, intervals].filter((p): p is RunParameter => !!p);
  const scope = { overview: !!overview, intervals: !!intervals };
  if (!params.length) return scope;
  const candidates: unknown[] = [];
  for (const [i, arg] of args.entries()) {
    if (arg === '--world-run') candidates.push(args[i + 1]);
    if (arg.startsWith('--world-run=')) candidates.push(arg.slice('--world-run='.length));
  }
  for (const param of params) {
    if (param.from_operation) return null;
    if (param.enum?.length === 1) candidates.push(param.enum[0]);
  }
  if (!candidates.length && !params.some(p => p.required)) return scope;
  const id = candidates[0];
  if (!text(id) || id.startsWith('-') || id.trim() !== id || candidates.some(v => v !== id) ||
      params.some(p => p.enum && !p.enum.includes(id))) return null;
  return { ...scope, id };
}

export async function readEquipmentSnapshot(query: Query, scope?: RunScope): Promise<Snapshot | { error: string }> {
  let stamp: string | undefined;
  let minute = 0;
  let source = '';
  let unverified = false;

  async function pages(operation: string, from: number, purpose: string) {
    const rows: Row[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    // Bound both the number of reads and the table size. Never publish a partial page.
    for (let page = 0; page < 20; page++) {
      const result = await query(operation, {
        ...(scope?.id && (operation === overviewId ? scope.overview : scope.intervals) ? { run_id: scope.id } : {}),
        from_minute: from, limit: operation === overviewId ? 5 : 50, ...(cursor ? { cursor } : {}),
      }, purpose);
      if (!result.ok) throw new ReadFailure(
        result.code === 'ACCESS_DENIED' || result.code === 'NOT_VISIBLE'
          ? '当前来源不可见或无读取权限，请核对只读权限。'
          : '设备查询未完成，请检查来源连接和时间范围后重试。');
      const data = result.data;
      if (result.truncated || !object(data) || data.ok === false || !Array.isArray(data.items) ||
          !text(data.run_id) || !integer(data.committed_minute) || !integer(data.event_cursor) ||
          data.from_minute !== from || data.to_minute !== data.committed_minute + 1 ||
          (data.time_base !== undefined && data.time_base !== 'run_virtual_minute')) throw new ReadFailure(incomplete);
      if (scope?.id && data.run_id !== scope.id) throw new ReadFailure(mismatch);
      const ctx = object(result.time_context) ? result.time_context : undefined;
      const coverage = object(ctx?.coverage) ? ctx.coverage : undefined;
      if (result.source_changed || (ctx && (ctx.committed_minute !== data.committed_minute ||
          !text(ctx.timeline_version) || !text(coverage?.consistency_token) || ctx.latest_commit))) {
        throw new ReadFailure(mismatch);
      }
      const current = JSON.stringify([result.source_fingerprint, data.run_id, data.committed_minute,
        data.event_cursor, ctx?.timeline_version, coverage?.consistency_token]);
      if (stamp !== undefined && stamp !== current) throw new ReadFailure(mismatch);
      stamp = current;
      minute = data.committed_minute;
      if (text(result.source)) source = result.source;
      unverified ||= !!result.maturity;
      for (const row of data.items) {
        if (!object(row) || !text(row.equipment_id)) throw new ReadFailure(incomplete);
        rows.push(row);
      }
      if (data.next_cursor === null) return rows;
      if (!text(data.next_cursor) || seen.has(data.next_cursor)) throw new ReadFailure(incomplete);
      cursor = data.next_cursor;
      seen.add(cursor);
    }
    throw new ReadFailure('设备查询超过分页上限，未展示不完整的列表。请缩小数据范围。');
  }

  try {
    const devices = await pages(overviewId, 0, '读取设备总览');
    const ids = new Set(devices.map(d => d.equipment_id));
    if (ids.size !== devices.length) throw new ReadFailure('设备编号重复，无法唯一关联当前状态。');
    const states = new Map<unknown, string>();
    if (devices.length) {
      // A segment ending at the cutoff is historical. Never infer current state from duration totals.
      const intervals = await pages(intervalsId, Math.max(0, minute - 1), '读取设备状态区间');
      for (const row of intervals) {
        if (!ids.has(row.equipment_id)) throw new ReadFailure(mismatch);
        if (row.ongoing !== true) continue;
        if (row.end_minute !== null || !integer(row.start_minute) || row.start_minute > minute ||
            !text(row.state) || row.gap_reason || states.has(row.equipment_id)) throw new ReadFailure(incomplete);
        states.set(row.equipment_id, row.state);
      }
    }
    return { minute, source, unverified, rows: devices.map(d => ({
      equipment_id: d.equipment_id, equipment_name: d.equipment_name, device_name: d.device_name,
      name: d.name, line_id: d.line_id, line_name: d.line_name, current_state: states.get(d.equipment_id),
    })) };
  } catch (error) {
    if (error instanceof ReadFailure) return { error: error.message };
    throw error;
  }
}
