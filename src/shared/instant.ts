/**
 * 时刻文本的显示。来源给出带时区偏移的时刻，这里只重排文字，不换算时区。
 * 前后端共用：不能引用环境变量或 Node 内置模块。
 */

/** `2026-12-24T15:00:00-08:00` → `2026-12-24 15:00 -08:00`。保留偏移：夏令时结束时同一钟点会出现两次。 */
export function formatInstant(value: string): string {
  return value.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::00(?:\.0+)?|(:\d{2}(?:\.\d+)?))(Z|[+-]\d{2}:\d{2})$/i,
    (_all, date, time, seconds, offset) => `${date} ${time}${seconds ?? ''} ${offset === 'Z' || offset === 'z' ? 'UTC' : offset}`);
}
