/**
 * 把业务系统返回的记录写成精简的一行一条，并由代码算好合计、比率、排序和缺数据的对象。
 *
 * 为什么需要：逐条写全部字段时，十几台设备就会超出单份素材的篇幅，模型只看得到前几台；
 * 让模型自己求和、做除法又容易算错。这里只做纯计算，不按阈值下判断，也不替模型得出结论。
 *
 * 每行仍写“字段=值”，不用表头：写作和审核按行引用，单独拿出一行也要看得懂。
 */
type Row = Record<string, unknown>;
const isObject = (v: unknown): v is Row => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** rated_ 是额定值，不是比率。按字段名认百分比：只看取值在 0～1 之间会把“单件 0.45 度电”误写成 45% */
const RATE = /rate(?!d)|ratio|percent|availab|utili[sz]|yield|quality$|performance$|oee/i;
/** 可以相加的数量。等待时长、剩余天数、序号这类相加没有意义，不在此列 */
const ADDITIVE = /quantity|qty|count|pieces|units|amount|kwh|energy|minutes|hours|件数|数量|工时/i;
const NOT_ADDITIVE = /age|wait|elapsed|remain|left|overdue|late|lead|per_|rate|ratio|avg|mean|mtbf|mttr|share|max|min_|limit|offset|threshold|target|safety|since|until|committed|_at$/i;
/** 时长和能耗可以跨对象相加；件数不一定，见 mixes */
const MEASURE = /minutes|hours|kwh|energy|工时/i;
const MINUTES = /^(?:min|minutes?|分钟?)$/i;
/** 这些列在一组里有多种取值时，件数不相加：不同物料、单位的数相加没有意义，同一批件过几道工序会被重复数 */
const MIXED = /(?:^|[._])(?:material|sku|product|part|item|component|unit|uom|operation|process|station|work_?center)(?:_(?:id|code|no|number|name|type))?$|物料|产品|单位|工序|工位|工作中心/i;
/** 说明“是什么状态、什么原因”的列，用来给每个对象分类 */
const TELLING = /(?:state|status|outcome|cause|reason|stage|kind|type|状态|原因|类型|类别)$/i;
/** 分组太多时合计没有阅读价值，只会占篇幅；取值最多的那一列多半是设备、班次这类对象，放宽到能列全 */
const MAX_GROUPS = 9;
const MAX_OBJECTS = 40;

/** 时刻换成分钟：虚拟分钟是整数，其余是带时区的文字 */
function minuteOf(v: unknown): number | undefined {
  if (isNumber(v)) return v;
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? undefined : ms / 60_000;
}
const INTERVALS = [['start_minute', 'end_minute'], ['start_at', 'end_at']] as const;
const WINDOWS = [['from_minute', 'to_minute'], ['from', 'to']] as const;
/** 行是区间时，算出每行落在查询窗口内的分钟数；没有结束时刻的算到窗口终点。有一行算不出就整体不算 */
function durations(rows: Row[], around: Row): Map<Row, number> | undefined {
  const pair = INTERVALS.find(([a, b]) => rows.every((r) => a in r) && rows.some((r) => b in r));
  const window = WINDOWS.map(([a, b]) => [minuteOf(around[a]), minuteOf(around[b])] as const).find(([a, b]) => a !== undefined && b !== undefined);
  if (!pair || !window) return;
  const [from, to] = window as readonly [number, number];
  const out = new Map<Row, number>();
  for (const r of rows) {
    const start = minuteOf(r[pair[0]]);
    const end = isEmpty(r[pair[1]]) ? to : minuteOf(r[pair[1]]);
    if (start === undefined || end === undefined || end < start) return;
    out.set(r, Math.max(0, Math.min(end, to) - Math.max(start, from)));
  }
  return out;
}

/** 去掉浮点误差，不改变精度 */
const tidy = (n: number) => String(Number(n.toFixed(6)));
const percent = (n: number) => tidy(Number((n * 100).toFixed(2))) + '%';
/** 除不尽的长小数留四位，其余照原样 */
const short = (n: number) => ((String(n).split('.')[1] ?? '').length > 6 ? String(Number(n.toFixed(4))) : String(n));
/** 比率保留来源原值，并附上换算好的百分数 */
const show = (column: string, v: unknown): string =>
  isEmpty(v) ? '空值'
    : isNumber(v) && RATE.test(column) && v >= 0 && v <= 1 ? short(v) + '（' + percent(v) + '）'
    : isNumber(v) ? short(v)
    : Array.isArray(v) && v.some(isObject) && JSON.stringify(v).length > 300 ? v.length + ' 条明细（未展开）'
    : (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\s+/g, ' ');

/** 嵌套对象按“父.子”展开成一层；数组原样保留 */
function flatten(o: Row, prefix = ''): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(o)) {
    if (isObject(v) && Object.keys(v).length) Object.assign(out, flatten(v, prefix + k + '.'));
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
const names = (columns: string[]) => nest(columns, (_, leaf) => leaf, '、');

/**
 * 找出更高层级的汇总行：某个编号列在这些行里是空值，其余各行编号互不相同，
 * 而且至少有两个数量列，其中一行正好等于其余各行之和。认不准就当普通明细，不求和。
 */
function totalRows(rows: Row[], columns: string[]): Set<number> {
  for (const id of columns) {
    const empty = rows.flatMap((r, i) => (isEmpty(r[id]) ? [i] : []));
    const named = rows.filter((r) => typeof r[id] === 'string');
    if (!empty.length || named.length < 2 || empty.length + named.length !== rows.length) continue;
    const adds = (i: number) => columns.filter((c) => isNumber(rows[i][c]) && (rows[i][c] as number) > 0 && named.every((r) => isNumber(r[c])) &&
      Math.abs(named.reduce((n, r) => n + (r[c] as number), 0) - (rows[i][c] as number)) < 1e-6).length >= 2;
    if (empty.some(adds) && (empty.length === 1 || new Set(named.map((r) => r[id])).size === named.length)) return new Set(empty);
  }
  return new Set();
}

/** 找出“比率列 = 数量列 a ÷ 数量列 b”，分组后才能按合计重算比率，而不是平均各行的比率 */
function ratioOf(rows: Row[], ratio: string, numbers: string[]): [string, string] | undefined {
  const known = rows.filter((r) => isNumber(r[ratio]));
  // 全是整数的列，碰巧等于两列之商的可能性太大
  if (known.length < 2 || known.every((r) => Number.isInteger(r[ratio]))) return;
  const fits = (r: Row, a: string, b: string) => {
    const digits = (String(r[ratio]).split('.')[1] ?? '').length;
    // 来源可能只保留了几位小数，按它自己的位数比
    return isNumber(r[a]) && isNumber(r[b]) && (r[b] as number) > 0 &&
      Math.abs((r[a] as number) / (r[b] as number) - (r[ratio] as number)) <= 0.5 * 10 ** -Math.min(digits, 9) + 1e-9;
  };
  // 至少有一行带两位以上小数，才足以认定是这两列相除
  if (!known.some((r) => (String(r[ratio]).split('.')[1] ?? '').length >= 2)) return;
  for (const b of numbers) for (const a of numbers)
    if (a !== b && known.every((r) => fits(r, a, b))) return [a, b];
}

/** 一组记录：facts 是代码算好的内容，lines 是各行 */
function table(name: string, source: Row[], around: Row, partial: boolean, units: Record<string, string>): { facts: string[]; lines: string[] } {
  const rows = source.map((r) => flatten(r));
  const all = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const blank = all.filter((c) => rows.every((r) => isEmpty(r[c])));
  const fixed = rows.length > 1 ? all.filter((c) => !blank.includes(c) && rows.every((r) => JSON.stringify(r[c]) === JSON.stringify(rows[0][c]))) : [];
  const totals = totalRows(rows, all);
  const detail = rows.filter((_, i) => !totals.has(i));
  const varying = all.filter((c) => !blank.includes(c) && !fixed.includes(c));
  const unique = varying.filter((c) => detail.length > 1 && detail.every((r) => typeof r[c] === 'string') && new Set(detail.map((r) => r[c])).size === detail.length);
  const id = unique.find((c) => /(?:id|code|no|number|name|编号|名称)$/i.test(c)) ?? unique[0];
  // 编号排在最前面，一眼看得出这一行说的是谁
  const columns = id ? [id, ...varying.filter((c) => c !== id)] : varying;

  const lines: string[] = [];
  if (fixed.length) lines.push(name + ' 各行都相同：' + nest(fixed, (c, leaf) => leaf + '=' + show(c, rows[0][c]), '；'));
  if (blank.length) lines.push(name + ' 各行都没有数据（空值，不是 0）：' + names(blank));
  rows.forEach((r, i) => {
    const known = columns.filter((c) => !isEmpty(r[c]));
    const none = columns.filter((c) => isEmpty(r[c]));
    lines.push(name + ' 第' + (i + 1) + '条' + (totals.has(i) ? '（汇总行，已包含其他行，不能再相加）' : '') + '：' +
      nest(known, (c, leaf) => leaf + '=' + show(c, r[c]), '；') +
      // 缺哪些字段已按对象汇总在“没有数据”一条里，逐行再列一遍会占掉大半篇幅
      (none.length ? '；' + (id && !totals.has(i) ? '其余 ' + none.length + ' 个字段没有数据' : '空值：' + names(none)) : ''));
  });

  const facts: string[] = [];
  if (detail.length < 2) return { facts, lines };
  // 来源分页或截断时，合计只覆盖手上这些行
  const head = '合计 ' + name + (partial ? '（只算本次返回的 ' + detail.length + ' 行，不是全部）' : '') + '：';
  const numbers = [...columns, ...fixed].filter((c) => detail.every((r) => isEmpty(r[c]) || isNumber(r[c])) && detail.some((r) => isNumber(r[c])));
  const pairs = new Map(numbers.flatMap((c) => { const p = ratioOf(detail, c, numbers); return p ? [[c, p] as const] : []; }));
  const sums = numbers.filter((c) => !pairs.has(c) && ((ADDITIVE.test(c) || MINUTES.test(units[name + '.' + c] ?? '')) && !NOT_ADDITIVE.test(c) || [...pairs.values()].some((p) => p.includes(c))));

  const spans = durations(detail, around);
  const mixing = all.filter((c) => MIXED.test(c) && rows.every((r) => isEmpty(r[c]) || typeof r[c] === 'string'));
  const keyOf = (r: Row, c: string) => (isEmpty(r[c]) ? '' : r[c] as string);
  /** 一批行的行数、时长、合计和按合计重算的比率 */
  const measure = (part: Row[]): string[] => {
    const mixes = mixing.some((c) => new Set(part.map((r) => r[c]).filter((v) => !isEmpty(v))).size > 1);
    const barred = (c: string) => mixes && !MEASURE.test(c) && !MINUTES.test(units[name + '.' + c] ?? '');
    // 有空值的列只加有数据的行，并写明少了几行，不把空值当 0
    const add = (c: string, only = part) => only.reduce((n, r) => n + (isNumber(r[c]) ? r[c] as number : 0), 0);
    const parts: string[] = spans ? ['时长 ' + tidy(part.reduce((n, r) => n + spans.get(r)!, 0)) + ' 分钟'] : [];
    const none: string[] = [];
    const zero: string[] = [];
    for (const c of sums) {
      if (barred(c)) continue;
      const missing = part.filter((r) => isEmpty(r[c])).length;
      if (missing === part.length) none.push(c);
      else if (!missing && add(c) === 0) zero.push(c);
      else parts.push(c + ' 合计 ' + tidy(add(c)) + (missing ? '（另有 ' + missing + ' 行没有数据）' : ''));
    }
    for (const [c, [a, b]] of pairs) {
      if (barred(a) || barred(b)) continue;
      const both = part.filter((r) => isNumber(r[a]) && isNumber(r[b]));
      const below = add(b, both);
      if (!below) continue;
      const value = add(a, both) / below;
      parts.push(c + '=' + tidy(add(a, both)) + '÷' + tidy(below) + '=' + tidy(Number(value.toFixed(4))) + (RATE.test(c) && value <= 1 ? '（' + percent(value) + '）' : ''));
    }
    if (zero.length) parts.push('合计为 0 的有 ' + names(zero));
    if (none.length) parts.push('没有数据的有 ' + names(none));
    return parts;
  };

  const whole = measure(detail);
  const counted = ' 行' + (totals.size ? '（不含 ' + totals.size + ' 行汇总行）' : '') + '，';
  if (whole.length) facts.push(head + '共 ' + detail.length + counted + whole.join('，') + (spans ? '（时长只算查询窗口内的部分，没有结束时刻的算到窗口终点）' : ''));

  /**
   * 只给一部分合计时，模型会以为题目要的都在这里，不再自己算其余的。所以写明哪些数字列没有合计，
   * 紧跟在总计后面。比率列本来就不该相加，不列；一条合计也没有时不必说。
   */
  const mixed = mixing.some((c) => new Set(detail.map((r) => r[c]).filter((v) => !isEmpty(v))).size > 1);
  const rest = numbers.filter((c) => !pairs.has(c) && !RATE.test(c) && (!sums.includes(c) || mixed && !MEASURE.test(c) && !MINUTES.test(units[name + '.' + c] ?? '')));
  const withRest = () => ((whole.length || byGroup.length) && rest.length
    ? [...facts.slice(0, whole.length ? 1 : 0), head + '以下数字列代码没有算总计：' + names(rest) + '。报告需要它们的总计、各行的比率或差额时，按下面的明细计算；等待时长、目标值这类相加没有意义的除外', ...facts.slice(whole.length ? 1 : 0)]
    : facts);

  const seen = new Set<string>();
  const groups = columns.flatMap((g) => {
    if (g === id || unique.includes(g) || INTERVALS.flat().includes(g as never) || !detail.every((r) => typeof r[g] === 'string' || isEmpty(r[g]))) return [];
    const by = new Map<string, Row[]>();
    for (const r of detail) by.set(keyOf(r, g), [...(by.get(keyOf(r, g)) ?? []), r]);
    // 编号和名称两列分出来的组一样，只算一次
    const shape = JSON.stringify(detail.map((r) => [...by.keys()].indexOf(keyOf(r, g))));
    if ([...by.keys()].filter(Boolean).length < 2 || by.size > MAX_OBJECTS || by.size === detail.length || seen.has(shape)) return [];
    seen.add(shape);
    return [{ column: g, by }];
  });
  const object = groups.filter((g) => !TELLING.test(g.column)).sort((a, b) => b.by.size - a.by.size)[0];
  const shown = groups.filter((g) => g === object || g.by.size <= MAX_GROUPS);
  const byGroup: string[] = [];
  for (const { column, by } of shown) for (const [key, part] of by) {
    // 只有一行的组就是那行明细本身；区间的时长是算出来的，明细里没有
    if (part.length < 2 && !spans) continue;
    const parts = measure(part);
    if (parts.length || TELLING.test(column)) byGroup.push(head + column + '=' + (key || '（空值）') + ' 共 ' + part.length + ' 行' + parts.map((x) => '，' + x).join(''));
  }
  // 每个对象按状态或原因列开，便于看出是哪台设备、因为什么
  const split = shown.find((g) => g !== object && TELLING.test(g.column));
  if (object && split && [...object.by.values()].some((part) => new Set(part.map((r) => keyOf(r, split.column))).size > 1))
    for (const [key, part] of object.by) byGroup.push(head + object.column + '=' + (key || '（空值）') + ' 按 ' + split.column + ' 分：' +
      [...split.by.keys()].flatMap((v) => {
        const own = part.filter((r) => keyOf(r, split.column) === v);
        return own.length ? [(v || '（空值）') + ' ' + [own.length + ' 行', ...measure(own).slice(0, 2)].join('，')] : [];
      }).join('；'));
  if (!id) { facts.push(...byGroup); return { facts: withRest(), lines }; }
  // 几个字段往往缺在同一批对象上，合并成一条
  const gaps = new Map<string, string[]>();
  for (const c of columns) {
    const missing = detail.filter((r) => isEmpty(r[c]));
    if (!missing.length || missing.length === detail.length) continue;
    const who = missing.length + ' 个（' + missing.map((r) => r[id]).join('、') + '）';
    gaps.set(who, [...(gaps.get(who) ?? []), c]);
  }
  for (const [who, cols] of gaps) facts.push(head + '没有数据（空值，不是 0）的有 ' + who + '，缺 ' + names(cols));
  facts.push(...byGroup);
  for (const c of numbers) {
    if (!RATE.test(c) && !pairs.has(c)) continue;
    const known = detail.filter((r) => isNumber(r[c])).sort((a, b) => (b[c] as number) - (a[c] as number));
    if (known.length > 1) facts.push(head + c + ' 从高到低 ' + known.map((r) => r[id] + ' ' + (RATE.test(c) && (r[c] as number) <= 1 ? percent(r[c] as number) : tidy(r[c] as number))).join('，'));
  }
  return { facts: withRest(), lines };
}

/**
 * facts 是代码算好的合计，lines 是清单以外的值和逐行明细。
 * partial：来源分页或截断过，合计要写明不是全部。units：来源写明的字段单位，键是“清单名.字段名”。
 */
export function digestData(value: unknown, { partial = false, units = {} }: { partial?: boolean; units?: Record<string, string> } = {}): { facts: string[]; lines: string[] } {
  const facts: string[] = [];
  const single: string[] = [];
  const lines: string[] = [];
  const walk = (v: unknown, name: string, around: Row) => {
    if (Array.isArray(v) && v.length) {
      if (!v.every(isObject)) { v.forEach((x, i) => lines.push(name + ' 第' + (i + 1) + '条：' + show(name, x))); return; }
      const t = table(name, v, around, partial, units);
      facts.push(...t.facts);
      lines.push(...t.lines);
    } else if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, name === '数据' ? k : name + '.' + k, v);
    else single.push(name + '：' + (Array.isArray(v) ? '无记录' : show(name, v)));
  };
  walk(value, '数据', {});
  // 清单以外的值（多是来源自己给的总数）排在明细前面，不会被截掉
  return { facts, lines: [...single, ...lines] };
}

/** 合计最多占 limit 字，放不下的写明还有几行，给明细留位置 */
export function fitFacts(facts: string[], limit: number): string[] {
  let size = 0;
  const kept = facts.filter((x) => (size += x.length + 1) <= limit);
  return kept.length === facts.length ? facts : [...kept, '合计：另有 ' + (facts.length - kept.length) + ' 行因篇幅没有列出'];
}
