/**
 * 运行时日期工具。
 *
 * 模型没有"今天"的概念：不注入日期时，它会按训练时的印象编造年月（例如把 2026-12 写成"2026年3月"），
 * 联网检索词也会因此带上错误的时间。这里集中提供「服务端当前日期」，供系统提示与检索摘要使用。
 */

export interface LocalDateInfo {
  /** YYYY-MM-DD */
  isoDate: string;
  year: number;
  month: number;
  day: number;
  /** 例如「星期五」 */
  weekday: string;
  timeZone: string;
}

/** 解析可用的 IANA 时区：优先环境变量 AGENTPOD_TIMEZONE，其次服务器本地时区，最后 UTC。 */
function resolveTimeZone(explicit?: string): string {
  const candidates = [explicit, process.env.AGENTPOD_TIMEZONE, Intl.DateTimeFormat().resolvedOptions().timeZone, 'UTC'];
  for (const tz of candidates) {
    if (!tz) continue;
    try {
      // 非法时区会抛 RangeError，此时尝试下一个候选
      new Intl.DateTimeFormat('en-CA', { timeZone: tz });
      return tz;
    } catch {
      /* try next */
    }
  }
  return 'UTC';
}

export function localDateInfo(now: Date = new Date(), timeZone?: string): LocalDateInfo {
  const tz = resolveTimeZone(timeZone);
  // en-CA 的短日期格式恰好是 YYYY-MM-DD
  const isoDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const [year, month, day] = isoDate.split('-').map((n) => Number(n));
  const weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, weekday: 'long' }).format(now);
  return { isoDate, year, month, day, weekday, timeZone: tz };
}

/** 注入系统提示的一行日期说明。 */
export function describeToday(now: Date = new Date(), timeZone?: string): string {
  const d = localDateInfo(now, timeZone);
  return `当前日期：${d.isoDate}（${d.weekday}，时区 ${d.timeZone}）。涉及"今天/最近/最新"时一律以此日期为准，不要凭记忆推断年月。`;
}
