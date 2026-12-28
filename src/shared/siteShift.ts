/**
 * 站点班次窗口（#262）。
 * 只用维护者配置的固定偏移和来源站点时刻字符串，不用浏览器时区，也不经本机 IANA 规则重投影。
 */

export interface SiteShiftRule {
  id: string;
  label: string;
  /** HH:MM，站点本地钟面 */
  start: string;
  /** HH:MM，半开区间终点 */
  end: string;
}

export interface SiteCalendar {
  siteId: string;
  worldIds: string[];
  /** 固定偏移，如 -08:00。缺省时不能把服务端时刻投到站点钟面 */
  offset: string;
  /** 生产日起点 HH:MM。早于该钟面的时刻属于前一生产日 */
  productionDayStart: string;
  shifts: SiteShiftRule[];
  workCalendar?: { weekdays: number[]; holidays: string[]; makeupDays: string[] };
}

export interface ResolvedShiftWindow {
  kind: 'resolved';
  siteId: string;
  shiftId: string;
  label: string;
  /** 开班所在的站点日期。夜班凌晨归开班日 */
  shiftDate: string;
  productionDate: string;
  startLocal: string;
  endLocal: string;
  siteLocal: string;
  basis: 'source_site_projection' | 'configured_offset';
}

export interface UnavailableShiftWindow {
  kind: 'unavailable';
  reason: string;
}

export type ShiftWindow = ResolvedShiftWindow | UnavailableShiftWindow;

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const OFFSET = /^[+-](?:[01]\d|2[0-3]):[0-5]\d$/;
const SITE_LOCAL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?:\.\d+)?([+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export function parseSiteCalendar(raw: unknown): SiteCalendar | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.siteId !== 'string' || !row.siteId.trim()) return null;
  if (typeof row.offset !== 'string' || !OFFSET.test(row.offset)) return null;
  if (typeof row.productionDayStart !== 'string' || !HM.test(row.productionDayStart)) return null;
  if (!Array.isArray(row.worldIds) || row.worldIds.some((id) => typeof id !== 'string' || !id)) return null;
  if (!Array.isArray(row.shifts) || row.shifts.length === 0) return null;
  const shifts: SiteShiftRule[] = [];
  for (const item of row.shifts) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const shift = item as Record<string, unknown>;
    if (typeof shift.id !== 'string' || typeof shift.label !== 'string') return null;
    if (typeof shift.start !== 'string' || typeof shift.end !== 'string' || !HM.test(shift.start) || !HM.test(shift.end)) return null;
    const start = hmToMinutes(shift.start);
    const end = hmToMinutes(shift.end);
    if (!shift.id.trim() || start === end || shifts.some((other) =>
      other.id === shift.id || contains(start, hmToMinutes(other.start), hmToMinutes(other.end))
      || contains(hmToMinutes(other.start), start, end))) return null;
    shifts.push({ id: shift.id, label: shift.label, start: shift.start, end: shift.end });
  }
  let workCalendar: SiteCalendar['workCalendar'];
  if (row.workCalendar !== undefined) {
    const config = row.workCalendar as Record<string, unknown>;
    if (!config || typeof config !== 'object') return null;
    const { weekdays, holidays = [], makeupDays = [] } = config;
    const dates = (a: unknown): a is string[] =>
      Array.isArray(a) &&
      a.every(
        (d) =>
          typeof d === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(d) &&
          Number.isFinite(Date.parse(d)) &&
          addDays(d, 0) === d
      );
    if (
      !Array.isArray(weekdays) ||
      !weekdays.length ||
      !weekdays.every((n) => Number.isInteger(n) && n >= 1 && n <= 7) ||
      !dates(holidays) ||
      !dates(makeupDays) ||
      holidays.some((d) => makeupDays.includes(d))
    )
      return null;
    workCalendar = { weekdays, holidays, makeupDays };
  }
  return {
    ...(workCalendar?{workCalendar}:{}),
    siteId: row.siteId.trim(),
    worldIds: row.worldIds as string[],
    offset: row.offset,
    productionDayStart: row.productionDayStart,
    shifts,
  };
}

function hmToMinutes(hm: string): number {
  return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day + days);
  const next = new Date(utc);
  const yyyy = String(next.getUTCFullYear()).padStart(4, '0');
  const mm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(next.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** 把 UTC 时刻按固定偏移写成站点本地字符串。偏移不合法或时刻无法解析时返回 null。 */
export function siteLocalFromUtc(utcIso: string, offset: string): string | null {
  if (!OFFSET.test(offset)) return null;
  const ms = Date.parse(utcIso);
  if (!Number.isFinite(ms)) return null;
  const sign = offset.startsWith('-') ? -1 : 1;
  const delta = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  const shifted = new Date(ms + delta * 60_000);
  const date = `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
  const time = `${String(shifted.getUTCHours()).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')}:${String(shifted.getUTCSeconds()).padStart(2, '0')}`;
  return `${date}T${time}${offset}`;
}

function contains(clock: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return clock >= start && clock < end;
  return clock >= start || clock < end;
}

/**
 * 按站点本地时刻解析当前班次。01:00 落在 22:00–06:00 时，开班日是前一天。
 * 站点时刻必须自带偏移；调用方不得改用浏览器时区补偏移。
 */
export function resolveShiftWindow(siteLocal: string, calendar: SiteCalendar, basis: ResolvedShiftWindow['basis']): ShiftWindow {
  const match = siteLocal.match(SITE_LOCAL);
  if (!match) return { kind: 'unavailable', reason: '站点时刻缺少可核对的日期、钟面或偏移' };
  if (match[4] !== calendar.offset) return { kind: 'unavailable', reason: '站点时刻偏移与配置不一致，已停止班次判断' };
  const date = match[1];
  const clock = Number(match[2]) * 60 + Number(match[3]);
  const shift = calendar.shifts.find((item) => contains(clock, hmToMinutes(item.start), hmToMinutes(item.end)));
  if (!shift) return { kind: 'unavailable', reason: '当前站点钟面不在已配置班次内' };
  const start = hmToMinutes(shift.start);
  const end = hmToMinutes(shift.end);
  const overnight = start > end;
  const shiftDate = overnight && clock < end ? addDays(date, -1) : date;
  const endDate = overnight ? addDays(shiftDate, 1) : shiftDate;
  const productionDate = clock < hmToMinutes(calendar.productionDayStart) ? addDays(date, -1) : date;
  return {
    kind: 'resolved',
    siteId: calendar.siteId,
    shiftId: shift.id,
    label: shift.label,
    shiftDate,
    productionDate,
    startLocal: `${shiftDate}T${shift.start}:00${calendar.offset}`,
    endLocal: `${endDate}T${shift.end}:00${calendar.offset}`,
    siteLocal,
    basis,
  };
}

export function previousShiftWindow(current: ResolvedShiftWindow, calendar: SiteCalendar): ShiftWindow {
  const ordered = [...calendar.shifts].sort((a, b) => hmToMinutes(a.start) - hmToMinutes(b.start));
  const index = ordered.findIndex((item) => item.id === current.shiftId);
  if (index < 0) return { kind: 'unavailable', reason: '当前班次不在配置里' };
  const previous = ordered[(index + ordered.length - 1) % ordered.length];
  const date = index === 0 ? addDays(current.shiftDate, -1) : current.shiftDate;
  const window = resolveShiftWindow(`${date}T${previous.start}:00${calendar.offset}`, calendar, current.basis);
  return window.kind === 'resolved' ? { ...window, siteLocal: current.siteLocal } : window;
}
