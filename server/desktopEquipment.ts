/** 单一绑定来源的只读设备快照。不调用模型，也不跨来源查找。仿真与实时来源走同一条路径。 */
// 只认来源在卡片上声明的产出契约，不认操作编号（设计宪章第 11 条）
export const EQUIPMENT_LIST = 'equipment_list@2';
export const EQUIPMENT_OVERVIEW = 'equipment_overview@2';

type Row = Record<string, unknown>;
type Query = (args: Row) => Promise<Row>;
type Snapshot = { rows: Row[]; time: string; simulated: boolean; source: string; unverified: boolean };
const object = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
/** 必须带时区偏移：没有偏移的时间无法确定是哪一刻 */
const instant = (v: unknown): v is string =>
  text(v) && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(v) && Number.isFinite(Date.parse(v));

class ReadFailure extends Error {}
const mismatch = '设备数据的时间水位不一致，未合并。请在来源稳定后重试。';
// 换源后要先由用户确认，确认前不把新旧来源的状态拼在一起
const changed = '来源已变化，尚未确认。请打开「资产与能力 → 接入管理 → 外部世界与业务域管理」，核对后点「我已知晓，确认」后重试。';
const incomplete = '设备明细不完整，无法核对当前状态。请检查来源的分页和返回字段。';

/**
 * 读完设备总览的所有页。当前状态由总览的 current_state 直接给出，不从时长合计倒推；为空就是来源没有证据。
 * 不传时间窗，由来源取自己的默认窗口：来源对单次窗口有上限，从起点读起会被拒。
 */
export async function readEquipmentSnapshot(query: Query): Promise<Snapshot | { error: string }> {
  const rows: Row[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  let cursor: string | undefined;
  let stamp: string | undefined;

  try {
    // 同时限制读取次数和表格大小；读不完就不展示半张表
    for (let page = 0; page < 20; page++) {
      const result = await query({ limit: 5, ...(cursor ? { cursor } : {}) });
      if (!result.ok) throw new ReadFailure(
        result.code === 'ACCESS_DENIED' || result.code === 'NOT_VISIBLE'
          ? '当前来源不可见或无读取权限，请核对只读权限。'
          : '设备查询未完成，请检查来源连接和时间范围后重试。');
      if (result.source_changed) throw new ReadFailure(changed);
      const data = result.data;
      if (result.truncated || !object(data) || data.ok === false || !Array.isArray(data.items) ||
          !instant(data.snapshot_time)) throw new ReadFailure(incomplete);
      const ctx = object(result.time_context) ? result.time_context : undefined;
      const token = object(ctx?.coverage) ? ctx.coverage.consistency_token : undefined;
      // 仿真运行能证明各页属于同一次提交，缺了证据就不合并。实时来源没有提交，用同一个截面时刻核对
      if (ctx?.kind === 'run' && (!text(ctx.timeline_version) || !text(token) || ctx.latest_commit)) throw new ReadFailure(mismatch);
      const current = JSON.stringify([result.source_fingerprint, ctx?.kind, data.snapshot_time, data.from, data.to,
        data.event_cursor, ctx?.timeline_version, token]);
      if (stamp !== undefined && stamp !== current) throw new ReadFailure(mismatch);
      stamp = current;
      for (const row of data.items) {
        // current_state 必须出现：缺字段说明来源不是这一版契约，空值才表示没有证据
        if (!object(row) || !text(row.equipment_id) || !(row.current_state === null || text(row.current_state))) {
          throw new ReadFailure(incomplete);
        }
        if (ids.has(row.equipment_id)) throw new ReadFailure('设备编号重复，无法唯一确定当前状态。');
        ids.add(row.equipment_id);
        rows.push(row);
      }
      if (data.next_cursor === null) return {
        rows, time: data.snapshot_time, simulated: ctx?.kind === 'run',
        source: text(result.source) ? result.source : '', unverified: !!result.maturity,
      };
      if (!text(data.next_cursor) || seen.has(data.next_cursor)) throw new ReadFailure(incomplete);
      cursor = data.next_cursor;
      seen.add(cursor);
    }
    throw new ReadFailure('设备查询超过分页上限，未展示不完整的列表。请缩小数据范围。');
  } catch (error) {
    if (error instanceof ReadFailure) return { error: error.message };
    throw error;
  }
}
