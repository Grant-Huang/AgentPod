/**
 * 数据的代码合计（docs/EVIDENCE_PACK.md §7），业务系统与表格查询共用：计数、分组、排名、时长、按合计重算的比率
 * 和“哪些没有记录”由代码按读回的全部行算好，写作和核对时直接引用，不让模型自己数；明细压缩成一行一条，十几台设备也放得下。
 *
 * 只看数据本身的结构：一列的取值是否重复、是不是数字或时刻、有没有空值，哪一列等于另外两列相除，哪一行等于其余各行之和。
 * 不认识也不列举任何业务字段，所以换行业、换系统、换提问都用同一套规则。不判断原因，不推算缺失的值；空值不是一种取值，单独列出，不参加排名。
 */
type Row = Record<string, unknown>;

/** 分组列最多有这么多种取值；再多就是编号或说明文字，逐条列出没有意义 */
const MAX_GROUPS = 40;
const MAX_CATEGORIES = 10;
const MAX_CROSS = 4;
/** 一行里最多点名几个 */
const MAX_NAMES = 12;
const MAX_RANKED = 5;
/** 合计的分钟列最多几列 */
const MAX_SUMS = 4;
/** 排名的数字列最多几列 */
const MAX_RANKS = 5;
/** 来源写明单位是比率的列才换算成百分数：只看取值在 0～1 之间，会把单件 0.45 度电写成 45% */
const RATIO = /^(?:ratio|fraction|比率|比例)$/i;
/** 写明了单位也不能相加的：比率、百分比、温度、“每件 / 每天”这类复合单位；小时和天数多是周期或距今多久，也不加 */
const NOT_ADDITIVE = /^(?:ratio|fraction|比率|比例|h|hr|hrs|hours?|d|days?|小时|天|日)$|[%％℃℉°/每]|\bper\b/i;
/** 时间点和“每单位多少”的通用写法：due_day、first_minute、shots_per_day；相加没有意义 */
const POINT = /(?:^|[_.])(?:day|hour|minute|time|date|at|week|month|year|age)$|(?:^|[_.])(?:age|per)_|_per(?:_|$)/i;
/** 逐行写单位的列 */
const UNIT_COLUMN = /(?:^|[_.])(?:unit|uom)$|^(?:计量)?单位$/i;
const MINUTES = /^(?:min|minutes?|分钟?)$/i;
const NUMERIC = /^[+-]?\d+(?:\.\d+)?$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}|$)/;

const isRow = (v: unknown): v is Row => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const blank = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) || (isRow(v) && !Object.keys(v).length);
/** 除不尽的长小数留四位；短的嵌套清单照原样，长的只写条数 */
const show = (v: unknown): string => (blank(v) ? '空值'
  : typeof v === 'number' ? ((String(v).split('.')[1] ?? '').length > 6 ? String(Number(v.toFixed(4))) : String(v))
  : typeof v !== 'object' ? String(v)
  : Array.isArray(v) && v.some(isRow) && JSON.stringify(v).length > 300 ? v.length + ' 条明细（未展开）' : JSON.stringify(v)).replace(/\s+/g, ' ');
const numeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && NUMERIC.test(v.trim()));
/** 按十进制四舍五入。302÷320=0.94375 在二进制里略小于一半，toFixed 会舍掉，所以先收到 15 位有效数字 */
const round = (n: number, digits = 3) => (Number.isInteger(n) ? String(n)
  : String(Math.sign(n) * Math.round(Number((Math.abs(n) * 10 ** digits).toPrecision(15))) / 10 ** digits));
const percent = (n: number) => round(n * 100, 2) + '%';

/** 嵌套对象按“父.子”展开成一层；数组原样保留 */
function flatten(row: Row, prefix = ''): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (isRow(v) && Object.keys(v).length) Object.assign(out, flatten(v, prefix + k + '.'));
    else out[prefix + k] = v;
  }
  return out;
}

/** 同一上级的字段写在一起：efficiency.a=1；efficiency.b=2 写成 efficiency{a=1；b=2}。上级名不能省，否则 rework.quantity 会被当成总数量 */
function nest(columns: string[], write: (column: string, leaf: string) => string, separator: string): string {
  const groups = new Map<string, string[]>();
  const out: (string | [string, string[]])[] = [];
  for (const c of columns) {
    const at = c.lastIndexOf('.');
    if (at < 0) { out.push(write(c, c)); continue; }
    const parent = c.slice(0, at);
    let items = groups.get(parent);
    if (!items) { groups.set(parent, items = []); out.push([parent, items]); }
    items.push(write(c, c.slice(at + 1)));
  }
  return out.map((x) => (typeof x === 'string' ? x : x[0] + '{' + x[1].join(separator) + '}')).join(separator);
}
const fields = (columns: string[]) => nest(columns, (_, leaf) => leaf, '、');

/** 时刻换成分钟：虚拟分钟是整数，其余是带时区的文字 */
function minuteOf(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const ms = typeof v === 'string' && MOMENT.test(v) ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? undefined : ms / 60_000;
}

/** 区间的两列按通用的成对写法认：只差“开始 / 结束”，其余相同，如 start_at 与 end_at、开始时间与结束时间 */
const ENDS = [['start', 'end'], ['started', 'ended'], ['begin', 'end'], ['from', 'to'], ['开始', '结束'], ['起始', '结束']] as const;
/** 查询窗口的写法由外部世界协议规定 */
const WINDOWS = [['from_minute', 'to_minute'], ['from', 'to']] as const;

function interval(columns: string[]): readonly [string, string] | undefined {
  const capital = (s: string) => s[0].toUpperCase() + s.slice(1);
  for (const [x, y] of ENDS) for (const [from, to] of [[x, y], [capital(x), capital(y)]]) {
    // 只认完整的词：start_at、startAt、shiftStart 都算，restart、startup 不算
    const word = /[一-龥]/.test(x) ? new RegExp(from) : new RegExp((from === x ? '(?<![A-Za-z])' : '') + from + '(?![a-z])');
    const start = columns.find((c) => word.test(c) && columns.includes(c.replace(word, to)));
    if (start) return [start, start.replace(word, to)];
  }
}

/** 行是区间时，算出每行落在查询窗口内的分钟数；没有结束时刻的算到窗口终点。有一行算不出就整体不算 */
function durations(rows: Row[], data: Row, pair: readonly [string, string] | undefined): number[] | undefined {
  if (!pair) return;
  const kind = typeof rows[0][pair[0]];
  if (rows.some(r => pair.some(k => !blank(r[k]) && typeof r[k] !== kind))) return;
  const window = WINDOWS.map(([a, b]) => [minuteOf(data[a]), minuteOf(data[b])] as const).find(([a, b]) => a !== undefined && b !== undefined);
  if (window && WINDOWS.some(keys => keys.every(k => minuteOf(data[k]) !== undefined) && keys.some(k => typeof data[k] !== kind))) return;
  const [from, to] = (window ?? [-Infinity, Infinity]) as readonly [number, number];
  if (to < from) return;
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
function ranking(items: { name: string; value: number }[], write = (n: number) => round(n), keep = MAX_RANKED, ascending = false): string {
  const tiers = new Map<number, string[]>();
  for (const x of [...items].sort((a, b) => (ascending ? a.value - b.value : b.value - a.value))) tiers.set(x.value, [...(tiers.get(x.value) ?? []), x.name]);
  const top = [...tiers].slice(0, keep);
  const rest = items.length - top.reduce((s, [, own]) => s + own.length, 0);
  return top.map(([v, own]) => names(own) + (own.length > 1 ? ' 并列 ' : ' ') + write(v)).join('；') + (rest ? '；其余 ' + rest + ' 个更' + (ascending ? '大' : '小') : '');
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
    else if (known.every((v) => typeof v === 'string' ? !MOMENT.test(v) : typeof v === 'boolean')) texts.push(c);
  }
  return { texts, numbers, empty };
}

/** 能唯一指认一行的列：每行都有值且互不相同，取第一列 */
const identifier = (rows: Row[], columns: string[]) =>
  columns.find((c) => rows.every((r) => typeof r[c] === 'string' && r[c] !== '') && new Set(rows.map((r) => r[c])).size === rows.length);

/**
 * 找出更高层级的汇总行：某个编号列在这些行里是空值，其余各行编号互不相同，
 * 而且至少有两个数量列，其中一行正好等于其余各行之和。认不准就当普通明细，不求和。
 */
function totalRows(rows: Row[], columns: string[]): Set<number> {
  for (const id of columns) {
    const empty = rows.flatMap((r, i) => (blank(r[id]) ? [i] : []));
    const named = rows.filter((r) => typeof r[id] === 'string' && !blank(r[id]));
    if (!empty.length || named.length < 2 || empty.length + named.length !== rows.length) continue;
    const adds = (i: number) => columns.filter((c) => numeric(rows[i][c]) && Number(rows[i][c]) > 0 && named.every((r) => numeric(r[c])) &&
      Math.abs(named.reduce((n, r) => n + Number(r[c]), 0) - Number(rows[i][c])) < 1e-6).length >= 2;
    if (new Set(named.map((r) => r[id])).size !== named.length) continue;
    const totals = empty.filter(adds);
    if (totals.length) return new Set(totals);
  }
  return new Set();
}

/** 找出“比率列 = 数量列 a ÷ 数量列 b”，分组后才能按合计重算比率，而不是平均各行的比率 */
function ratioOf(rows: Row[], ratio: string, numbers: string[]): [string, string] | undefined {
  const known = rows.filter((r) => numeric(r[ratio]));
  // 全是整数的列，碰巧等于两列之商的可能性太大
  if (known.length < 2 || known.every((r) => Number.isInteger(Number(r[ratio])))) return;
  const fits = (r: Row, a: string, b: string) => {
    const digits = (String(r[ratio]).split('.')[1] ?? '').length;
    // 来源可能只保留了几位小数，按它自己的位数比
    return numeric(r[a]) && numeric(r[b]) && Number(r[b]) > 0 &&
      Math.abs(Number(r[a]) / Number(r[b]) - Number(r[ratio])) <= (digits ? 0.5 * 10 ** -Math.min(digits, 9) : 0) + 1e-9;
  };
  // 至少有一行带两位以上小数，才足以认定是这两列相除
  if (!known.some((r) => (String(r[ratio]).split('.')[1] ?? '').length >= 2)) return;
  // 有几列数值恰好相同时，优先选与比率写在同一层的，算式才不会张冠李戴
  const level = (c: string) => c.slice(0, c.lastIndexOf('.') + 1);
  const near = numbers.filter((c) => c !== ratio).sort((a, b) => Number(level(b) === level(ratio)) - Number(level(a) === level(ratio)));
  for (const b of near) for (const a of near)
    if (a !== b && known.every((r) => fits(r, a, b))) return [a, b];
}

/** 除空值外至少有两种取值，而且不全是 0 和 1 */
const varied = (known: number[]) => new Set(known).size > 1 && known.some((v) => v !== 0 && v !== 1);

/** 一张清单的合计行；每行都能单独引用。total 是已剔除的来源汇总行数，partial 表示来源分页或截断过 */
function summarize(name: string, rows: Row[], around: Row, units: Record<string, string>, meanings: Record<string, string>, totals: Set<number>, partial: boolean, lead: Set<string>): string[] {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const { texts, numbers, empty } = shape(rows, columns);
  const pair = interval(columns);
  const spans = durations(rows, around, pair);
  const title = '合计 ' + (name || '清单') + (partial ? '（只算本次返回的 ' + rows.length + ' 行，不是全部）' : '');
  const unitOf = (c: string) => units[(name ? name + '.' : '') + c] ?? '';
  // 排名行常常就是提问的答案，但字段名多是英文，说明又在别处：把来源写的含义直接跟在字段名后面
  const named = (c: string) => { const m = meanings[(name ? name + '.' : '') + c]; return m ? c + '（' + m + '）' : c; };
  const minutes = (c: string) => MINUTES.test(unitOf(c)) || /(?:_min(?:utes)?|分钟|[（(]min[）)])$/i.test(c);
  const ratios = new Map(numbers.filter((c) => !unitOf(c) || RATIO.test(unitOf(c)) || /[/每]|\bper\b/i.test(unitOf(c))).flatMap((c) => { const p = ratioOf(rows, c, numbers); return p ? [[c, p] as const] : []; }));
  /** 占比类的数字写成百分数：来源写明是比率，或由单位相同的两列相除 */
  const share = (c: string) => {
    const [a, b] = ratios.get(c) ?? [];
    return RATIO.test(unitOf(c)) || (a !== undefined && b !== undefined && ((minutes(a) && minutes(b)) || (unitOf(a) !== '' && unitOf(a) === unitOf(b))));
  };
  const write = (c: string) => (share(c) ? percent : (n: number) => round(n));
  const weight = (at: number[]) => (spans ? at.reduce((s, i) => s + spans[i], 0) : at.length);
  // 只写到日的日期也能分组（按天合计），带时刻的不行；分出来的组完全相同的几列（编号与名称）只留第一列
  const days = columns.filter((c) => rows.every((r) => blank(r[c]) || (typeof r[c] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r[c] as string))) && !empty.includes(c));
  const seen = new Set<string>();
  const groups = [...texts, ...days].map((c) => ({ column: c, by: group(rows, c), known: days.includes(c) ? 'day' : rows.some((r) => typeof r[c] === 'boolean') ? 'flag' : 'text' }))
    .filter(({ by }) => {
      const same = JSON.stringify([...by.values()]);
      return by.size > 1 && by.size <= MAX_GROUPS && by.size < rows.length && !seen.has(same) && seen.add(same);
    });
  const id = identifier(rows, texts);
  // 没有唯一编号时，重复出现、取值最多的文字列就是被反复记录的对象（设备、客户、班次）
  const entity = id ? undefined : groups.filter((g) => g.known === 'text').reduce<(typeof groups)[number] | undefined>((a, b) => (!a || b.by.size > a.by.size ? b : a), undefined);
  // 单位不同的数相加没有意义。来源写明了单位的列，整张清单和各分组都合计；没写单位的整数列只在同一对象、同一批次内合计：
  // 单位可能写在字段说明的文字里，代码认不准，不断言“来源没有写单位”，由模型对照说明判断。
  // 没写单位又带小数的多是比率或目标值，各行相同的多是标准值，只有 0 和 1 的可能是覆盖率，都不合计
  // 对象列有空值的，那几行可能是小计或总计，再相加会重复，也不合计
  const rollup = !spans && Boolean(entity?.by.has('空值'));
  const sums = rollup ? [] : numbers.filter((c) => minutes(c) && !POINT.test(c) && !pair?.includes(c) && !ratios.has(c)).slice(0, MAX_SUMS);
  const inputs = new Set([...ratios.values()].flat()); // 比率的算式里已经写了它们的合计
  const rowUnits = columns.filter((c) => UNIT_COLUMN.test(c) && !numbers.includes(c));
  const sameUnits = (at: number[]) => rowUnits.every((key) => {
    const unit = rows[at[0]][key];
    return typeof unit === 'string' && unit.trim() !== '' && at.every((i) => rows[i][key] === unit);
  });
  const countable = rollup ? [] : numbers.filter((c) => !minutes(c) && !POINT.test(c) && !pair?.includes(c) && !ratios.has(c) && !inputs.has(c));
  const declared = countable.filter((c) => unitOf(c) && !NOT_ADDITIVE.test(unitOf(c))).slice(0, MAX_SUMS);
  const unlabeled = countable.filter((c) => !unitOf(c) && !UNIT_COLUMN.test(c) && rows.every((r) => blank(r[c]) || Number.isInteger(Number(r[c]))) &&
    varied(rows.flatMap((r) => (blank(r[c]) ? [] : [Number(r[c])])))).slice(0, MAX_SUMS);
  /** own：这些行属于同一个对象或批次；note 紧跟在条数后面，放到句末会被看漏 */
  const measure = (at: number[], own = false, note = '') => {
    const parts = [at.length + ' 条' + note];
    if (spans) parts.push('共 ' + round(at.reduce((s, i) => s + spans[i], 0)) + ' 分钟');
    // 逐行写了单位的，单位一致才相加
    if (!sameUnits(at)) return parts.join('，') + '（单位混杂或缺失，不合计数值）';
    const loose = rowUnits.length || own ? unlabeled : [];
    for (const c of [...sums, ...declared, ...loose]) {
      const known = at.filter((i) => !blank(rows[i][c]));
      if (known.length) parts.push(c + ' 合计 ' + round(known.reduce((s, i) => s + Number(rows[i][c]), 0)) + (known.length < at.length ? '（' + (at.length - known.length) + ' 条为空，未计）' : ''));
    }
    // 比率按合计重算，不取各行平均；被除数和除数的合计写在算式里
    for (const [c, [a, b]] of rollup ? [] : ratios) {
      const known = at.filter((i) => numeric(rows[i][c]) && numeric(rows[i][a]) && numeric(rows[i][b]));
      const [above, below] = [a, b].map((x) => known.reduce((s, i) => s + Number(rows[i][x]), 0));
      if (below) parts.push(c + '（' + a.split('.').at(-1) + '÷' + b.split('.').at(-1) + '）=' + round(above) + '÷' + round(below) + '=' + write(c)(above / below) + (known.length < at.length ? '（' + (at.length - known.length) + ' 条为空，未计）' : ''));
    }
    return parts.join('，');
  };
  // 同一个对象身上会变的列（状态）比对象的固有属性（型号）更值得分组；是或否的标记排在最后
  const varies = (g: (typeof groups)[number]) => g.known !== 'day' && Boolean(entity) && [...entity!.by].some(([k, at]) => k !== '空值' && new Set(at.map((i) => show(rows[i][g.column]))).size > 1);
  const categories = groups.filter((g) => g !== entity && g.by.size <= (g.known === 'day' ? MAX_GROUPS : MAX_CATEGORIES))
    .sort((a, b) => Number(a.known === 'flag') - Number(b.known === 'flag') || Number(varies(b)) - Number(varies(a)) || b.by.size - a.by.size).slice(0, MAX_CROSS);
  const sorted = (by: Map<string, number[]>) => [...by].filter(([k]) => k !== '空值').sort((a, b) => weight(b[1]) - weight(a[1]));
  const total = totals.size;
  const positions = Array.from({ length: rows.length + total }, (_, i) => i).filter(i => !totals.has(i));
  const label = (i: number) => (id ? String(rows[i][id]) : (entity && !blank(rows[i][entity.column]) ? show(rows[i][entity.column]) + ' ' : '') + '第' + (positions[i] + 1) + '条' + (pair && !blank(rows[i][pair[0]]) ? '（' + show(rows[i][pair[0]]) + ' 起）' : ''));

  const lines = [title + '：共 ' + measure(rows.map((_, i) => i), false, total ? '（不含 ' + total + ' 条来源汇总行，明细编号把它也排在内）' : '') + (spans ? '（时长只算查询窗口内的部分，没有结束时刻的算到窗口终点）' : '') +
    (rollup ? '。有 ' + entity!.by.get('空值')!.length + ' 条没有 ' + entity!.column + '，可能是小计或总计，比较时不要与其他行混在一起' : '')];
  for (const { column, by } of [...categories, ...(categories.length ? [] : groups.filter((g) => g !== entity))]) {
    const missing = by.get('空值');
    const own = !days.includes(column);
    lines.push(title + ' 按 ' + column + '：' + sorted(by).map(([k, at]) => k + ' ' + measure(at, own) + (id ? '（' + names(at.map((i) => String(rows[i][id]))) + '）' : '')).join('；') +
      (missing ? '。另有空值 ' + measure(missing) + '，不是一种取值，不参加比较' : ''));
  }
  if (entity) {
    // 逐个取值给出对象排名；一个对象也没有记录的单独点名
    const split = categories.find(varies);
    const list = sorted(entity.by);
    if (split) {
      for (const [value] of sorted(split.by).slice(0, MAX_CATEGORIES)) {
        const items = list.map(([k, at]) => ({ name: k, value: weight(at.filter((i) => show(rows[i][split.column]) === value)) })).filter((x) => x.value > 0);
        if (items.length) lines.push(title + ' ' + split.column + '=' + value + ' 的 ' + entity.column + ' 排名：' + ranking(items, (n) => round(n) + (spans ? ' 分钟' : ' 条')));
      }
      const none = list.filter(([, at]) => at.every((i) => blank(rows[i][split.column]))).map(([k]) => k);
      if (none.length) lines.push(title + ' 没有任何 ' + split.column + ' 记录的 ' + entity.column + '（' + none.length + ' 个，情况未知，不参加排名）：' + none.join('、'));
    } else lines.push(title + ' ' + entity.column + ' 排名：' + ranking(list.map(([k, at]) => ({ name: k, value: weight(at) })), (n) => round(n) + (spans ? ' 分钟' : ' 条')));
    for (const [k, at] of list) {
      const own = split ? group(rows, split.column, at) : undefined;
      if (own && own.size === 1 && own.has('空值')) continue;
      lines.push(title + ' ' + entity.column + '=' + k + '：' + (own ? [...(at.length > 1 && (declared.length || unlabeled.length) ? ['共 ' + measure(at, true)] : []), ...sorted(own).map(([v, x]) => split!.column + '=' + v + ' ' + measure(x)), ...(own.has('空值') ? ['空值 ' + measure(own.get('空值')!)] : [])].join('；') : measure(at, true)));
    }
  }
  if (id) {
    // 几个字段往往缺在同一批对象上，合并成一条
    const gaps = new Map<string, string[]>();
    for (const c of columns.filter((x) => !empty.includes(x))) {
      const who = rows.filter((r) => blank(r[c])).map((r) => String(r[id]));
      if (who.length) gaps.set(who.length + ' 个（' + who.join('、') + '）', [...(gaps.get(who.length + ' 个（' + who.join('、') + '）') ?? []), c]);
    }
    for (const [who, own] of gaps) lines.push(title + ' 没有数据（空值，不是 0）的有 ' + who + '，缺 ' + fields(own));
  }
  // 数字列各自排名：比率排在前面且列全，其余按取值分散的程度取前几列；有负数的另列最小的几个
  const spread = (c: string) => new Set(rows.map((r) => show(r[c]))).size;
  const isRatio = (c: string) => ratios.has(c) || share(c);
  for (const c of numbers.filter((x) => spread(x) > 1 && !pair?.includes(x)).sort((a, b) => Number(isRatio(b)) - Number(isRatio(a)) || spread(b) - spread(a)).slice(0, MAX_RANKS)) {
    const parts = ratios.get(c);
    // 比率后面附上分子分母：10÷20 和 1000÷2000 都是 50%，只写百分数看不出样本有多小
    const counts = (r: Row) => (parts && parts.every((x) => numeric(r[x])) ? '（' + parts.map((x) => round(Number(r[x]))).join('÷') + '）' : '');
    const items = rows.flatMap((r, i) => (blank(r[c]) ? [] : [{ name: label(i) + counts(r), value: Number(r[c]) }]));
    const low = items.some((x) => x.value < 0) ? '；从小到大：' + ranking(items, write(c), 3, true) : '';
    const line = title + ' ' + named(c) + ' 从大到小：' + ranking(items, write(c), isRatio(c) ? MAX_GROUPS : MAX_RANKED) + low + (items.length < rows.length ? '。另有 ' + (rows.length - items.length) + ' 条空值，不参加排名' : '') +
      (parts ? '。括号里是 ' + parts.map(named).join('÷') + '，写某一个的比率时一并写出' : '');
    lines.push(line);
    if (id && isRatio(c)) lead.add(line);
  }
  // 只给一部分合计时，模型会以为题目要的都在这里，不再自己算其余的，所以写明哪些列没有合计
  const comparable = sameUnits(rows.map((_, i) => i));
  const summed = new Set(comparable ? [...sums, ...declared, ...(rowUnits.length ? unlabeled : []), ...(rollup ? [] : [...ratios.values()].flat())] : []);
  const rest = numbers.filter((c) => !summed.has(c) && !isRatio(c) && !pair?.includes(c));
  if (comparable && rest.length) lines.splice(1, 0, title + ' 以下数字列代码没有算总计：' + fields(rest) + '。报告需要它们的总计、各行的比率或差额时，按下面的明细计算；等待时长、目标值这类相加没有意义的除外');
  if (empty.length && empty.length < columns.length) lines.push(title + ' 全部为空的列（没有记录，不等于 0）：' + fields(empty));
  return lines;
}

/** 压缩后的明细：各行相同或全空的列只写一次，编号排在最前面 */
function detailLines(name: string, rows: Row[], totals: Set<number>): string[] {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const many = rows.length > 1;
  const empty = many ? columns.filter((c) => rows.every((r) => blank(r[c]))) : [];
  const same = many ? columns.filter((c) => !empty.includes(c) && rows.every((r) => show(r[c]) === show(rows[0][c]))) : [];
  const detail = rows.filter((_, i) => !totals.has(i));
  const id = detail.length > 1 ? identifier(detail, columns) : undefined;
  const own = columns.filter((c) => !empty.includes(c) && !same.includes(c)).sort((a, b) => Number(b === id) - Number(a === id));
  const write = (r: Row, list: string[]) => nest(list, (c, leaf) => leaf + '=' + show(r[c]), '；');
  return [
    ...(same.length ? [name + ' 各行都相同：' + write(rows[0], same)] : []),
    ...(empty.length ? [name + ' 各行都没有数据（空值，不是 0）：' + fields(empty)] : []),
    ...rows.map((r, i) => {
      const none = own.filter((c) => blank(r[c]));
      // 缺哪些字段已按对象写在“没有数据”一条里，逐行再列一遍会占掉大半篇幅
      return name + ' 第' + (i + 1) + '条' + (totals.has(i) ? '（汇总行，已包含其他行，不能再相加）' : '') + '：' + write(r, own.filter((c) => !blank(r[c]))) +
        (none.length ? '；' + (id && !totals.has(i) ? '其余 ' + none.length + ' 个字段没有数据' : '空值：' + fields(none)) : '');
    }),
  ];
}

/** 找出数据里的清单；其余单个值照原样列出。around 是清单所在的那一层，查询窗口写在那里 */
function listsOf(value: unknown) {
  const single: string[] = [];
  const lists: { name: string; rows: Row[]; around: Row }[] = [];
  const walk = (v: unknown, name: string, around: Row) => {
    if (Array.isArray(v) && v.length && v.every(isRow)) lists.push({ name, rows: v.map((r) => flatten(r)), around });
    else if (isRow(v)) for (const [k, x] of Object.entries(v)) walk(x, name ? name + '.' + k : k, v);
    else single.push(name + '：' + (Array.isArray(v) && !v.length ? '无记录' : show(v)));
  };
  walk(isRow(value) ? value : { items: value }, '', {});
  return { single, lists };
}

/**
 * facts 是代码算好的合计，lines 是清单以外的值和逐行明细。没有清单时 facts 为空。
 * partial：来源分页或截断过，合计要写明不是全部。units：来源写明的字段单位，键是“清单名.字段名”；meanings 同样取键，是来源写明的含义，跟在排名行的字段名后面。
 * 返回的 lead 是逐个对象的比率排名，篇幅不够时先留：问“哪个最差”时它就是答案，汇总行代替不了。
 */
export function digestData(value: unknown, { partial = false, units = {}, meanings = {} }: { partial?: boolean; units?: Record<string, string>; meanings?: Record<string, string> } = {}): { facts: string[]; lines: string[]; lead: Set<string> } {
  const { single, lists } = listsOf(value);
  const facts: string[] = [];
  const lead = new Set<string>();
  // 清单以外的值（多是来源自己给的总数）排在明细前面，不会被截掉
  const lines = [...single];
  for (const { name, rows, around } of lists) {
    const totals = totalRows(rows, [...new Set(rows.flatMap((r) => Object.keys(r)))]);
    const detail = rows.filter((_, i) => !totals.has(i));
    if (detail.length > 1) facts.push(...summarize(name, detail, around, units, meanings, totals, partial, lead));
    lines.push(...detailLines(name, rows, totals));
  }
  return { facts, lines, lead };
}

/** 合计最多占 limit 字，放不下的跳过，给明细留位置。写明略去的是汇总而不是记录，否则模型会以为数据缺了几条 */
export function fitFacts(facts: string[], limit: number, lead: ReadonlySet<string> = new Set()): string[] {
  let size = 0;
  const fits = (x: string) => size + x.length < limit && Boolean(size += x.length + 1);
  const first = new Set(facts.filter((x) => lead.has(x) && fits(x)));
  const kept = facts.filter((x) => first.has(x) || (!lead.has(x) && fits(x)));
  return kept.length === facts.length ? facts : [...kept, '合计：篇幅有限，另有 ' + (facts.length - kept.length) + ' 条分组或排名没有写出。这不表示数据缺了记录，需要时按明细计算'];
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
