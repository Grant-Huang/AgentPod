/**
 * 长数据的汇总（docs/EVIDENCE_PACK.md §7）：素材篇幅放不下全部行时，由代码先按全部行算好条数、合计和时长，
 * 再列明细。只做分组计数、时长合计，不判断原因，不推算缺失的值。数量不合计：不同物料、单位的数相加没有意义。
 */
type Row = Record<string, unknown>;

/** 分组列最多有这么多种取值；再多就是编号或说明文字，逐条列出没有意义 */
const MAX_GROUPS = 40;
const MAX_CATEGORIES = 10;
const MAX_CROSS = 3;
/** 说明“是什么状态、什么原因”的列优先用来分类，是或否的标记排在最后 */
const TELLING = /(?:state|status|outcome|cause|reason|stage|kind|type|状态|原因|类型|类别)$/i;
const MINUTES = /^(?:min|minutes?|分钟?)$/i;

const isRow = (v: unknown): v is Row => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown): string => (v === null || v === undefined ? '空值' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\s+/g, ' ');
const round = (n: number) => String(Math.round(n * 1000) / 1000);

/** 嵌套对象展开成“a.b”，嵌套清单只留条数 */
function flatten(row: Row, prefix = ''): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (isRow(v)) Object.assign(out, flatten(v, prefix + k + '.'));
    else out[prefix + k] = Array.isArray(v) && v.some(isRow) ? v.length + ' 条明细' : v;
  }
  return out;
}

/** 时刻换成分钟：虚拟分钟是整数，其余是带时区的文字 */
function minuteOf(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? undefined : ms / 60_000;
}

const INTERVALS = [['start_minute', 'end_minute'], ['start_at', 'end_at']] as const;
const WINDOWS = [['from_minute', 'to_minute'], ['from', 'to']] as const;

/** 行是区间时，算出每行落在查询窗口内的分钟数；没有结束时刻的算到窗口终点。有一行算不出就整体不算 */
function durations(rows: Row[], data: Row): { values: number[]; note: string } | undefined {
  const pair = INTERVALS.find(([a, b]) => rows.every((r) => a in r) && rows.some((r) => b in r));
  const window = WINDOWS.map(([a, b]) => [minuteOf(data[a]), minuteOf(data[b])] as const).find(([a, b]) => a !== undefined && b !== undefined);
  if (!pair || !window) return;
  const [from, to] = window as readonly [number, number];
  const values = rows.map((r) => {
    const start = minuteOf(r[pair[0]]);
    const end = r[pair[1]] === null || r[pair[1]] === undefined ? to : minuteOf(r[pair[1]]);
    return start === undefined || end === undefined || end < start ? NaN : Math.max(0, Math.min(end, to) - Math.max(start, from));
  });
  return values.some(Number.isNaN) ? undefined : { values, note: '时长只算查询窗口内的部分，没有结束时刻的算到窗口终点' };
}

/** 按一列的取值分组，记下行号；at 只看其中几行 */
function group(rows: Row[], column: string, at = rows.map((_, i) => i)): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const i of at) {
    const key = show(rows[i][column]);
    const found = out.get(key);
    if (found) found.push(i);
    else out.set(key, [i]);
  }
  return out;
}

/** 一张清单的汇总行；每行都能单独引用 */
function summarize(name: string, rows: Row[], data: Row, units: Record<string, string>): string[] {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const spans = durations(rows, data);
  // 只合计卡片写明单位是分钟的列；年龄类是时点值，不相加
  const sums = columns.filter((c) => (MINUTES.test(units[name + '.' + c] ?? '') || /_minutes$/.test(c)) && !/age/i.test(c) &&
    rows.some((r) => typeof r[c] === 'number') && rows.every((r) => r[c] === null || r[c] === undefined || typeof r[c] === 'number'));
  const measure = (at: number[]) => {
    const parts = [at.length + ' 条'];
    if (spans) parts.push('共 ' + round(at.reduce((s, i) => s + spans.values[i], 0)) + ' 分钟');
    for (const c of sums.slice(0, 3)) {
      const known = at.filter((i) => rows[i][c] !== null && rows[i][c] !== undefined);
      if (known.length) parts.push(c + ' 合计 ' + round(known.reduce((s, i) => s + Number(rows[i][c]), 0)) + (known.length < at.length ? '（' + (at.length - known.length) + ' 条为空，未计）' : ''));
    }
    return parts.join('，');
  };
  const groups = columns.filter((c) => !rows.some((r) => typeof r[c] === 'number' || (typeof r[c] === 'string' && r[c].trim() !== '' && Number.isFinite(Number(r[c]))) || Array.isArray(r[c]) || / 条明细$/.test(String(r[c]))) && !INTERVALS.flat().includes(c as never))
    .map((c) => ({ column: c, by: group(rows, c) }))
    .filter(({ by }) => by.size > 1 && by.size <= MAX_GROUPS && by.size < rows.length);
  const lines = ['代码汇总 ' + name + '：共 ' + measure(rows.map((_, i) => i)) + (spans ? '（' + spans.note + '）' : '')];
  // 除状态、原因和是否标记外，取值最多的一列当作对象（设备、班次）；其余取值少的列当作分类
  const flag = (column: string) => rows.some((r) => typeof r[column] === 'boolean');
  const named = groups.filter((g) => !TELLING.test(g.column) && !flag(g.column));
  const entity = groups.length > 1 && named.length ? named.reduce((a, b) => (b.by.size > a.by.size ? b : a)) : undefined;
  const categories = groups.filter((g) => g !== entity && g.by.size <= MAX_CATEGORIES)
    .sort((a, b) => Number(flag(a.column)) - Number(flag(b.column)) || Number(TELLING.test(b.column)) - Number(TELLING.test(a.column)) || b.by.size - a.by.size).slice(0, MAX_CROSS);
  const weight = (at: number[]) => (spans ? at.reduce((s, i) => s + spans.values[i], 0) : at.length);
  const sorted = (by: Map<string, number[]>) => [...by].sort((a, b) => weight(b[1]) - weight(a[1]));
  for (const { column, by } of categories) lines.push('代码汇总 ' + name + ' 按 ' + column + '：' + sorted(by).map(([k, at]) => k + ' ' + measure(at)).join('；'));
  if (entity) {
    // 每个对象一行，按分类列开，便于比较哪个对象最多
    const split = categories[0];
    for (const [k, at] of sorted(entity.by)) {
      const parts = split
        ? sorted(group(rows, split.column, at)).map(([v, own]) => split.column + '=' + v + ' ' + measure(own))
        : [measure(at)];
      lines.push('代码汇总 ' + name + ' ' + entity.column + '=' + k + '：' + parts.join('；'));
    }
  } else for (const { column, by } of groups.filter((g) => !categories.includes(g))) lines.push('代码汇总 ' + name + ' 按 ' + column + '：' + sorted(by).map(([k, at]) => k + ' ' + measure(at)).join('；'));
  return lines;
}

/** 汇总行（最多 limit 字）和压缩后的明细行。units 是卡片写明的字段单位。没有清单时返回 undefined */
export function digestData(value: unknown, limit: number, units: Record<string, string> = {}): { summary: string[]; rows: string[] } | undefined {
  const data = isRow(value) ? value : { items: value };
  const single: string[] = [];
  const lists: { name: string; rows: Row[] }[] = [];
  const walk = (v: unknown, name: string) => {
    if (Array.isArray(v) && v.length && v.every(isRow)) lists.push({ name, rows: v.map((r) => flatten(r)) });
    else if (isRow(v)) for (const [k, x] of Object.entries(v)) walk(x, name ? name + '.' + k : k);
    else single.push(name + '：' + (Array.isArray(v) && !v.length ? '无记录' : show(v)));
  };
  walk(data, '');
  if (!lists.length) return;
  const summary: string[] = [];
  let size = 0;
  // 清单以外的合计值排在明细前面，不会被截掉
  const rows = [...single];
  for (const list of lists) {
    const lines = summarize(list.name, list.rows, data, units);
    let left = 0;
    for (const line of lines) {
      if (size + line.length > limit) { left++; continue; }
      size += line.length;
      summary.push(line);
    }
    if (left) summary.push('代码汇总 ' + list.name + '：另有 ' + left + ' 行汇总因篇幅没有列出');
    const columns = [...new Set(list.rows.flatMap((r) => Object.keys(r)))];
    const same = list.rows.length > 1 ? columns.filter((c) => list.rows.every((r) => show(r[c]) === show(list.rows[0][c]))) : [];
    if (same.length) rows.push(list.name + ' 每条都相同：' + same.map((c) => c + '=' + show(list.rows[0][c])).join('；'));
    list.rows.forEach((r, i) => rows.push(list.name + ' 第' + (i + 1) + '条：' + columns.filter((c) => !same.includes(c)).map((c) => c + '=' + show(r[c])).join('；')));
  }
  return { summary, rows };
}
