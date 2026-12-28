/**
 * 数据的代码汇总（docs/EVIDENCE_PACK.md §7）：计数、分组、排名、时长合计和“哪些没有记录”由代码按读回的全部行算好，
 * 写作和核对时直接引用，不让模型自己数。
 *
 * 只看数据本身的结构：一列的取值是否重复、是不是数字或时刻、有没有空值。不认识也不列举任何业务字段，
 * 所以换行业、换系统、换提问都用同一套规则。不判断原因，不推算缺失的值；空值不是一种取值，单独列出，不参加排名。
 */
type Row = Record<string, unknown>;

/** 分组列最多有这么多种取值；再多就是编号或说明文字，逐条列出没有意义 */
const MAX_GROUPS = 40;
const MAX_CATEGORIES = 10;
const MAX_CROSS = 4;
/** 一行里最多点名几个 */
const MAX_NAMES = 12;
const MAX_RANKED = 5;
/** 排名的数字列最多几列 */
const MAX_RANKS = 5;
const MINUTES = /^(?:min|minutes?|分钟?)$/i;
const NUMERIC = /^[+-]?\d+(?:\.\d+)?$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}|$)/;

const isRow = (v: unknown): v is Row => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '空值' : typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\s+/g, ' ');
const blank = (v: unknown) => v === null || v === undefined || v === '';
const numeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && NUMERIC.test(v.trim()));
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

/** 区间的两列按通用的成对写法认：只差“开始 / 结束”，其余相同，如 start_at 与 end_at、开始时间与结束时间 */
const ENDS = [['start', 'end'], ['started', 'ended'], ['begin', 'end'], ['from', 'to'], ['开始', '结束'], ['起始', '结束']] as const;
/** 查询窗口的写法由外部世界协议规定 */
const WINDOWS = [['from_minute', 'to_minute'], ['from', 'to']] as const;

export function interval(columns: string[]): readonly [string, string] | undefined {
  const capital = (s: string) => s[0].toUpperCase() + s.slice(1);
  for (const [x, y] of ENDS) for (const [from, to] of [[x, y], [capital(x), capital(y)]]) {
    // 只认完整的词：start_at、startAt、shiftStart 都算，restart、startup 不算
    const word = /[一-龥]/.test(x) ? new RegExp(from) : new RegExp((from === x ? '(?<![A-Za-z])' : '') + from + '(?![a-z])');
    const start = columns.find((c) => word.test(c) && columns.includes(c.replace(word, to)));
    if (start) return [start, start.replace(word, to)];
  }
}

/** 行是区间时，算出每行落在查询窗口内的分钟数；没有结束时刻的算到窗口终点。有一行算不出就整体不算 */
export function durations(rows: Row[], data: Row, pair: readonly [string, string] | undefined): number[] | undefined {
  const window = WINDOWS.map(([a, b]) => [minuteOf(data[a]), minuteOf(data[b])] as const).find(([a, b]) => a !== undefined && b !== undefined);
  if (!pair) return;
  const [from, to] = (window ?? [-Infinity, Infinity]) as readonly [number, number];
  const values = rows.map((r) => {
    const start = minuteOf(r[pair[0]]);
    const end = blank(r[pair[1]]) ? to : minuteOf(r[pair[1]]);
    return start === undefined || end === undefined || end < start || !Number.isFinite(end) ? NaN : Math.max(0, Math.min(end, to) - Math.max(start, from));
  });
  return values.some(Number.isNaN) ? undefined : values;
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

const names = (list: string[]) => list.slice(0, MAX_NAMES).join('、') + (list.length > MAX_NAMES ? ' 等 ' + list.length + ' 个' : '');

/** 从大到小（或从小到大）排好；数值相同的并列在一起，不让先后顺序造成“最多”的错觉 */
function ranking(items: { name: string; value: number }[], unit = '', keep = MAX_RANKED, ascending = false): string {
  const tiers = new Map<number, string[]>();
  for (const x of [...items].sort((a, b) => (ascending ? a.value - b.value : b.value - a.value))) tiers.set(x.value, [...(tiers.get(x.value) ?? []), x.name]);
  const top = [...tiers].slice(0, keep);
  const rest = items.length - top.reduce((s, [, own]) => s + own.length, 0);
  return top.map(([v, own]) => names(own) + (own.length > 1 ? ' 并列 ' : ' ') + round(v) + unit).join('；') + (rest ? '；其余 ' + rest + ' 个更' + (ascending ? '大' : '小') : '');
}

/** 每列是什么：全空、固定、时刻、数字、可分组的文字，还是别的（长清单、说明文字） */
function shape(rows: Row[], columns: string[]) {
  const texts: string[] = [];
  const numbers: string[] = [];
  const empty: string[] = [];
  for (const c of columns) {
    const known = rows.map((r) => r[c]).filter((v) => !blank(v));
    if (!known.length) empty.push(c);
    else if (known.every(numeric)) numbers.push(c);
    else if (known.every((v) => typeof v === 'string' ? !MOMENT.test(v) && !/ 条明细$/.test(v) : typeof v === 'boolean')) texts.push(c);
  }
  return { texts, numbers, empty };
}

/** 能唯一指认一行的列：每行都有值且互不相同，取第一列 */
const identifier = (rows: Row[], columns: string[]) =>
  columns.find((c) => rows.every((r) => typeof r[c] === 'string' && r[c] !== '') && new Set(rows.map((r) => r[c])).size === rows.length);

/** 一张清单的汇总行。传入业务标题时由 worldDigest 负责数值合计，这里只统计条数、时长和排名 */
export function summarize(name: string, rows: Row[], data: Row, units: Record<string, string>, worldTitle?: string): string[] {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const { texts, numbers, empty } = shape(rows, columns);
  const pair = interval(columns);
  const spans = durations(rows, data, pair);
  const title = worldTitle ?? '代码汇总 ' + (name || '清单');
  const minutes = (c: string) => MINUTES.test(units[(name ? name + '.' : '') + c] ?? '') || /(?:_min(?:utes)?|分钟|[（(]min[）)])$/i.test(c);
  const weight = (at: number[]) => (spans ? at.reduce((s, i) => s + spans[i], 0) : at.length);
  const groups = texts.map((c) => ({ column: c, by: group(rows, c), known: rows.some((r) => typeof r[c] === 'boolean') ? 'flag' : 'text' }))
    .filter(({ by }) => by.size > 1 && by.size <= MAX_GROUPS && by.size < rows.length);
  const id = identifier(rows, texts);
  // 没有唯一编号时，重复出现、取值最多的文字列就是被反复记录的对象（设备、客户、班次）
  const entity = id ? undefined : groups.filter((g) => g.known === 'text').reduce<(typeof groups)[number] | undefined>((a, b) => (!a || b.by.size > a.by.size ? b : a), undefined);
  // 只合计单位是分钟的列：别的数量可能单位不同，相加没有意义；年龄是时点值，也不相加
  // 对象列有空值的，那几行可能是小计或总计，再相加会重复，也不合计
  const rollup = !spans && Boolean(entity?.by.has('空值'));
  const sums = worldTitle || rollup ? [] : numbers.filter((c) => minutes(c) && !/(?:^|_)age(?:_|$)/i.test(c) && !pair?.includes(c)).slice(0, 3);
  const measure = (at: number[]) => {
    const parts = [at.length + ' 条'];
    if (spans) parts.push('共 ' + round(at.reduce((s, i) => s + spans[i], 0)) + ' 分钟');
    for (const c of sums) {
      const known = at.filter((i) => !blank(rows[i][c]));
      if (known.length) parts.push(c + ' 合计 ' + round(known.reduce((s, i) => s + Number(rows[i][c]), 0)) + (known.length < at.length ? '（' + (at.length - known.length) + ' 条为空，未计）' : ''));
    }
    return parts.join('，');
  };
  // 同一个对象身上会变的列（状态）比对象的固有属性（型号）更值得分组；是或否的标记排在最后
  const varies = (g: (typeof groups)[number]) => Boolean(entity) && [...entity!.by].some(([k, at]) => k !== '空值' && new Set(at.map((i) => show(rows[i][g.column]))).size > 1);
  const categories = groups.filter((g) => g !== entity && g.by.size <= MAX_CATEGORIES)
    .sort((a, b) => Number(a.known === 'flag') - Number(b.known === 'flag') || Number(varies(b)) - Number(varies(a)) || b.by.size - a.by.size).slice(0, MAX_CROSS);
  const sorted = (by: Map<string, number[]>) => [...by].filter(([k]) => k !== '空值').sort((a, b) => weight(b[1]) - weight(a[1]));
  const label = (i: number) => (id ? String(rows[i][id]) : (entity && !blank(rows[i][entity.column]) ? show(rows[i][entity.column]) + ' ' : '') + '第' + (i + 1) + '条' + (pair && !blank(rows[i][pair[0]]) ? '（' + show(rows[i][pair[0]]) + ' 起）' : ''));

  const lines = [title + '：共 ' + measure(rows.map((_, i) => i)) + (spans ? '（时长只算查询窗口内的部分，没有结束时刻的算到窗口终点）' : '') +
    (rollup ? '。有 ' + entity!.by.get('空值')!.length + ' 条没有 ' + entity!.column + '，可能是小计或总计，比较时不要与其他行混在一起' : '')];
  for (const { column, by } of [...categories, ...(categories.length ? [] : groups.filter((g) => g !== entity))]) {
    const missing = by.get('空值');
    lines.push(title + ' 按 ' + column + '：' + sorted(by).map(([k, at]) => k + ' ' + measure(at) + (id ? '（' + names(at.map((i) => String(rows[i][id]))) + '）' : '')).join('；') +
      (missing ? '。另有空值 ' + measure(missing) + '，不是一种取值，不参加比较' : ''));
  }
  if (entity) {
    // 逐个取值给出对象排名；一个对象也没有记录的单独点名
    const split = categories.find(varies);
    const list = sorted(entity.by);
    if (split) {
      for (const [value] of sorted(split.by).slice(0, MAX_CATEGORIES)) {
        const items = list.map(([k, at]) => ({ name: k, value: weight(at.filter((i) => show(rows[i][split.column]) === value)) })).filter((x) => x.value > 0);
        if (items.length) lines.push(title + ' ' + split.column + '=' + value + ' 的 ' + entity.column + ' 排名：' + ranking(items, spans ? ' 分钟' : ' 条'));
      }
      const none = list.filter(([, at]) => at.every((i) => blank(rows[i][split.column]))).map(([k]) => k);
      if (none.length) lines.push(title + ' 没有任何 ' + split.column + ' 记录的 ' + entity.column + '（' + none.length + ' 个，情况未知，不参加排名）：' + none.join('、'));
    } else lines.push(title + ' ' + entity.column + ' 排名：' + ranking(list.map(([k, at]) => ({ name: k, value: weight(at) })), spans ? ' 分钟' : ' 条'));
    for (const [k, at] of list) {
      const own = split ? group(rows, split.column, at) : undefined;
      if (own && own.size === 1 && own.has('空值')) continue;
      lines.push(title + ' ' + entity.column + '=' + k + '：' + (own ? [...sorted(own).map(([v, x]) => split!.column + '=' + v + ' ' + measure(x)), ...(own.has('空值') ? ['空值 ' + measure(own.get('空值')!)] : [])].join('；') : measure(at)));
    }
  }
  // 数字列各自排名，取值越分散越靠前；有负数的另列最小的几个
  const spread = (c: string) => new Set(rows.map((r) => show(r[c]))).size;
  for (const c of numbers.filter((x) => spread(x) > 1 && !pair?.includes(x)).sort((a, b) => spread(b) - spread(a)).slice(0, MAX_RANKS)) {
    const items = rows.flatMap((r, i) => (blank(r[c]) ? [] : [{ name: label(i), value: Number(r[c]) }]));
    const low = items.some((x) => x.value < 0) ? '；从小到大：' + ranking(items, '', 3, true) : '';
    lines.push(title + ' ' + c + ' 从大到小：' + ranking(items) + low + (items.length < rows.length ? '。另有 ' + (rows.length - items.length) + ' 条空值，不参加排名' : ''));
  }
  if (empty.length && empty.length < columns.length) lines.push(title + ' 全部为空的列（没有记录，不等于 0）：' + empty.join('、'));
  return lines;
}

/** 找出数据里的清单；其余单个值照原样列出 */
function listsOf(value: unknown) {
  const single: string[] = [];
  const lists: { name: string; rows: Row[] }[] = [];
  const walk = (v: unknown, name: string) => {
    if (Array.isArray(v) && v.length && v.every(isRow)) lists.push({ name, rows: v.map((r) => flatten(r)) });
    else if (isRow(v)) for (const [k, x] of Object.entries(v)) walk(x, name ? name + '.' + k : k);
    else single.push(name + '：' + (Array.isArray(v) && !v.length ? '无记录' : show(v)));
  };
  const data = isRow(value) ? value : { items: value };
  walk(data, '');
  return { data, single, lists };
}

/** 汇总行（最多 limit 字）和压缩后的明细行。units 是卡片写明的字段单位。没有清单时返回 undefined */
export function digestData(value: unknown, limit: number, units: Record<string, string> = {}): { summary: string[]; rows: string[] } | undefined {
  const { data, single, lists } = listsOf(value);
  if (!lists.length) return;
  const summary: string[] = [];
  let size = 0;
  // 清单以外的合计值排在明细前面，不会被截掉
  const rows = [...single];
  for (const list of lists) {
    const lines = list.rows.length > 1 ? summarize(list.name, list.rows, data, units) : [];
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

/** 参加比对的一份数据；cut 表示没有取全 */
export type Compared = { title: string; source: string; value: unknown; cut: boolean };
const MAX_ABSENT = 20;

/**
 * 别的数据里出现过、这一份里却没有记录的对象。只比对两份数据同名、且取值有重合的列，每对只看取值最多的一列。
 * 缺了记录时，模型容易替它补一个 0；由代码写明，核对时也有依据。
 */
export function absentObjects(target: Compared, others: Compared[]): string | undefined {
  if (target.cut) return;
  const values = (x: Compared) => {
    const out = new Map<string, Set<string>>();
    for (const { rows } of listsOf(x.value).lists) for (const c of shape(rows, [...new Set(rows.flatMap((r) => Object.keys(r)))]).texts) {
      const leaf = c.split('.').at(-1)!;
      const own = out.get(leaf) ?? new Set<string>();
      for (const r of rows) if (typeof r[c] === 'string' && r[c]) own.add(r[c] as string);
      out.set(leaf, own);
    }
    return out;
  };
  const here = values(target);
  let best: { column: string; list: string[]; title: string } | undefined;
  // 同一项查询换了条件，本来就会少一些对象，不比
  for (const other of others.filter((x) => x.source !== target.source)) {
    const shared = [...values(other)].filter(([c, v]) => [...(here.get(c) ?? [])].some((x) => v.has(x))).sort((a, b) => b[1].size - a[1].size)[0];
    if (!shared) continue;
    const list = [...shared[1]].filter((x) => !here.get(shared[0])!.has(x));
    if (list.length && list.length <= MAX_ABSENT && list.length > (best?.list.length ?? 0)) best = { column: shared[0], list, title: other.title };
  }
  return best && '代码比对 ' + best.column + '：' + best.list.join('、') + ' 在「' + best.title + '」里有，这里没有它们的记录。可能没有发生、没有采集或查询条件不同，不能写成 0，也不能写成没有差异';
}
