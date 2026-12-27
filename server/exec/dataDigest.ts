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

/** 按字段名认百分比：只看取值在 0～1 之间会把“单件 0.45 度电”误写成 45% */
const RATE = /rate|ratio|percent|availab|utili[sz]|yield|quality$|performance$|oee/i;
/** 可以相加的数量。等待时长、剩余天数、序号这类相加没有意义，不在此列 */
const ADDITIVE = /quantity|qty|count|pieces|units|amount|kwh|energy|minutes|hours|件数|数量|工时/i;
const NOT_ADDITIVE = /age|wait|elapsed|remain|left|overdue|late|lead|per_|rate|ratio|avg|mean|mtbf|mttr|share|max|min_|limit|offset|threshold|target|safety|since|until|committed|_at$/i;
/** 分组太多时合计没有阅读价值，只会占篇幅 */
const MAX_GROUPS = 9;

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
function table(name: string, source: Row[], partial: boolean): { facts: string[]; lines: string[] } {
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
  const head = '代码合计 ' + name + (partial ? '（只算本次返回的 ' + detail.length + ' 行，不是全部）' : '') + '：';
  const numbers = [...columns, ...fixed].filter((c) => detail.every((r) => isEmpty(r[c]) || isNumber(r[c])) && detail.some((r) => isNumber(r[c])));
  const pairs = new Map(numbers.flatMap((c) => { const p = ratioOf(detail, c, numbers); return p ? [[c, p] as const] : []; }));
  const sums = numbers.filter((c) => !pairs.has(c) && (ADDITIVE.test(c) && !NOT_ADDITIVE.test(c) || [...pairs.values()].some((p) => p.includes(c))));

  const seen = new Set<string>();
  for (const g of columns) {
    if (g === id || unique.includes(g) || !detail.every((r) => typeof r[g] === 'string' || isEmpty(r[g]))) continue;
    const keys = [...new Set(detail.map((r) => (isEmpty(r[g]) ? '' : r[g] as string)))];
    // 编号和名称两列分出来的组一样，只算一次
    const shape = JSON.stringify(detail.map((r) => keys.indexOf(isEmpty(r[g]) ? '' : r[g] as string)));
    if (keys.filter(Boolean).length < 2 || keys.length > MAX_GROUPS || keys.length === detail.length || seen.has(shape)) continue;
    seen.add(shape);
    for (const key of keys) {
      const part = detail.filter((r) => (isEmpty(r[g]) ? '' : r[g]) === key);
      // 只有一行的组就是那行明细本身
      if (part.length < 2) continue;
      // 有空值的列只加有数据的行，并写明少了几行，不把空值当 0
      const add = (c: string, only = part) => only.reduce((n, r) => n + (isNumber(r[c]) ? r[c] as number : 0), 0);
      const parts: string[] = [];
      const none: string[] = [];
      const zero: string[] = [];
      for (const c of sums) {
        const missing = part.filter((r) => isEmpty(r[c])).length;
        if (missing === part.length) none.push(c);
        else if (!missing && add(c) === 0) zero.push(c);
        else parts.push(c + ' 合计 ' + tidy(add(c)) + (missing ? '（另有 ' + missing + ' 行没有数据）' : ''));
      }
      for (const [c, [a, b]] of pairs) {
        const both = part.filter((r) => isNumber(r[a]) && isNumber(r[b]));
        const below = add(b, both);
        if (!below) continue;
        const value = add(a, both) / below;
        parts.push(c + '=' + tidy(add(a, both)) + '÷' + tidy(below) + '=' + tidy(Number(value.toFixed(4))) + (RATE.test(c) && value <= 1 ? '（' + percent(value) + '）' : ''));
      }
      if (zero.length) parts.push('合计为 0 的有 ' + names(zero));
      if (none.length) parts.push('没有数据的有 ' + names(none));
      if (parts.length) facts.push(head + g + '=' + (key || '（空值）') + ' 共 ' + part.length + ' 行，' + parts.join('，'));
    }
  }
  if (!id) return { facts, lines };
  // 几个字段往往缺在同一批对象上，合并成一条
  const gaps = new Map<string, string[]>();
  for (const c of columns) {
    const missing = detail.filter((r) => isEmpty(r[c]));
    if (!missing.length || missing.length === detail.length) continue;
    const who = missing.length + ' 个（' + missing.map((r) => r[id]).join('、') + '）';
    gaps.set(who, [...(gaps.get(who) ?? []), c]);
  }
  for (const [who, cols] of gaps) facts.push(head + '没有数据（空值，不是 0）的有 ' + who + '，缺 ' + names(cols));
  for (const c of numbers) {
    if (!RATE.test(c) && !pairs.has(c)) continue;
    const known = detail.filter((r) => isNumber(r[c])).sort((a, b) => (b[c] as number) - (a[c] as number));
    if (known.length > 1) facts.push(head + c + ' 从高到低 ' + known.map((r) => r[id] + ' ' + (RATE.test(c) && (r[c] as number) <= 1 ? percent(r[c] as number) : tidy(r[c] as number))).join('，'));
  }
  return { facts, lines };
}

/** partial：来源分页或截断过，合计要写明不是全部 */
export function digestLines(value: unknown, partial = false): string[] {
  const facts: string[] = [];
  const walk = (v: unknown, name: string): string[] => {
    if (Array.isArray(v)) {
      if (!v.length) return [name + '：无记录'];
      if (!v.every(isObject)) return v.map((x, i) => name + ' 第' + (i + 1) + '条：' + show(name, x));
      const t = table(name, v, partial);
      facts.push(...t.facts);
      return t.lines;
    }
    if (isObject(v)) return Object.entries(v).flatMap(([k, x]) => walk(x, name === '数据' ? k : name + '.' + k));
    return [name + '：' + show(name, v)];
  };
  const lines = walk(value, '数据');
  // 合计放在明细前面：篇幅不够从后面截时，合计仍然完整
  return [...facts, ...lines];
}
