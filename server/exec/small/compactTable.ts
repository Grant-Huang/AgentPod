/**
 * 小模型版：把业务记录写成紧凑表格，并由代码先算好容易算错的内容。
 *
 * 为什么需要：逐条写“字段=值”会让一份 40 行的设备数据超过 3 万字符，按上限截断后模型只看到前几行；
 * 小模型又容易把合计行与明细重复相加、把空值当成 0、在心里做除法出错。
 * 合计、比率、排序和缺数据是纯计算；利用率、同组偏离和等待时长另按下面的阈值给出“线索”，只作提示，不是结论。
 */
/** 线索的阈值：都是经验默认值，没有经过业务方确认，所以写进线索原文，读者能看到是按什么划的线 */
const FULL_LOAD = 0.8;
const NEAR_TIE = 0.03;
const PEER_GAP = 0.1;
const LONG_WAIT_HOURS = 24;
const LOAD_COLUMN = /availab|utili[sz]/i;
type Row = Record<string, unknown>;
const isObject = (v: unknown): v is Row => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const percent = (v: number) => (v * 100).toFixed(2).replace(/\.?0+$/, '') + '%';

/** 嵌套对象按“父.子”展开成一层；数组原样保留 */
function flatten(o: Row, prefix = ''): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(o)) {
    if (isObject(v) && Object.keys(v).length) Object.assign(out, flatten(v, prefix + k + '.'));
    else out[prefix + k] = v;
  }
  return out;
}

const show = (v: unknown, ratio = false): string =>
  isEmpty(v) ? '空值'
    : ratio && typeof v === 'number' ? percent(v)
    : typeof v === 'object' ? JSON.stringify(v)
    : String(v).replace(/[\s|]+/g, ' ');

/** 0～1 之间且出现过小数的列按百分比显示 */
const isRatio = (values: unknown[]) => {
  const n = values.filter((v): v is number => typeof v === 'number');
  return n.length > 0 && n.every((v) => v >= 0 && v <= 1) && n.some((v) => !Number.isInteger(v));
};

/** 合计行：某个标识列只有它是空值，且它的整数列等于其余各行之和（至少两列相符） */
function totalRow(rows: Row[], columns: string[]): number {
  if (rows.length < 3) return -1;
  for (const id of columns) {
    const empty = rows.flatMap((r, i) => (isEmpty(r[id]) ? [i] : []));
    if (empty.length !== 1 || !rows.every((r, i) => i === empty[0] || typeof r[id] === 'string')) continue;
    const at = empty[0];
    const same = columns.filter((c) => isInt(rows[at][c]) && (rows[at][c] as number) > 0 &&
      rows.every((r) => isInt(r[c])) && rows.reduce((n, r, i) => n + (i === at ? 0 : (r[c] as number)), 0) === rows[at][c]);
    if (same.length >= 2) return at;
  }
  return -1;
}

/** 站点、产线、工作中心写在同一张表时，找出高于明细一级的那几行 */
function upperRows(rows: Row[], columns: string[]): Set<number> {
  for (const id of columns) {
    const empty = rows.flatMap((r, i) => (isEmpty(r[id]) ? [i] : []));
    const named = rows.filter((r) => typeof r[id] === 'string');
    if (empty.length < 2 || named.length < 3 || empty.length + named.length !== rows.length || new Set(named.map((r) => r[id])).size !== named.length) continue;
    const top = empty.some((i) => columns.filter((c) => isInt(rows[i][c]) && (rows[i][c] as number) > 0 &&
      named.every((r) => isInt(r[c])) && named.reduce((n, r) => n + (r[c] as number), 0) === rows[i][c]).length >= 2);
    if (top) return new Set(empty);
  }
  return new Set();
}

/** 找出“比率列 = 整数列 a / 整数列 b”，这样分组后能按合计重新算比率，而不是平均比率 */
function ratioOf(rows: Row[], ratio: string, ints: string[]): [string, string] | undefined {
  const used = rows.filter((r) => typeof r[ratio] === 'number');
  if (used.length < 2) return;
  for (const b of ints) for (const a of ints) {
    if (a !== b && used.every((r) => (r[b] as number) > 0 && Math.abs((r[a] as number) / (r[b] as number) - (r[ratio] as number)) < 1e-9)) return [a, b];
  }
  return;
}

/** 一组记录：公共值提到表头，全空的列只列名字，其余写成一行一条 */
export function compactTable(name: string, source: Row[]): string[] {
  const rows = source.map((r) => flatten(r));
  const all = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const blank = all.filter((c) => rows.every((r) => isEmpty(r[c])));
  const fixed = rows.length > 1 ? all.filter((c) => !blank.includes(c) && rows.every((r) => JSON.stringify(r[c]) === JSON.stringify(rows[0][c]))) : [];
  const total = totalRow(rows, all);
  // 多层汇总：标识列有几行是空值，其余各行编号互不相同、且加起来等于其中一行，这几行都是更高层级的汇总
  const upper = total >= 0 ? new Set<number>() : upperRows(rows, all);
  const detail = rows.filter((_, i) => i !== total && !upper.has(i));
  // 名称、编号、日期等文字列排在前面，一眼能看出这一行说的是谁
  const wordy = (c: string) => (detail.every((r) => typeof r[c] === 'string') ? 0 : 1);
  const columns = all.filter((c) => !blank.includes(c) && !fixed.includes(c)).sort((a, b) => wordy(a) - wordy(b));
  const ratios = new Set([...columns, ...fixed].filter((c) => isRatio(rows.map((r) => r[c]))));
  // 分钟数较大时附上小时，避免模型自己换算
  const hours = columns.filter((c) => /minutes?$/i.test(c) && /age|wait|elapsed|duration/i.test(c) && rows.some((r) => Number(r[c]) >= 600));
  const line = (r: Row) => [...columns.map((c) => show(r[c], ratios.has(c))), ...hours.map((c) => (typeof r[c] === 'number' ? (r[c] / 60).toFixed(1) : '空值'))].join(' | ');
  const out = ['【' + name + '】共 ' + detail.length + ' 行明细' + (total >= 0 || upper.size ? '，另有 ' + (upper.size || 1) + ' 行合计' : '') + '，已全部列出'];
  if (fixed.length) out.push('各行都相同：' + fixed.map((c) => c + '=' + show(rows[0][c], ratios.has(c))).join('；'));
  if (blank.length) out.push('各行都没有数据（空值，不是 0）：' + blank.join('、'));
  if (columns.length) {
    out.push('列：' + [...columns, ...hours.map((c) => c + '（换算成小时）')].join(' | '));
    detail.forEach((r) => out.push(line(r)));
    if (total >= 0) out.push('合计行（已包含上面各行，不能再与它们相加）：' + line(rows[total]));
    for (const i of upper) out.push('合计行（更高层级的汇总，已包含上面的行，不能再相加）：' + line(rows[i]));
  }
  // —— 代码算好的汇总 ——
  const facts: string[] = [];
  const id = columns.find((c) => detail.length > 1 && detail.every((r) => typeof r[c] === 'string') && new Set(detail.map((r) => r[c])).size === detail.length);
  const ints = columns.filter((c) => detail.every((r) => isInt(r[c])));
  const groups = columns.filter((c) => {
    const kinds = new Set(detail.map((r) => r[c]));
    return c !== id && detail.every((r) => typeof r[c] === 'string' || isEmpty(r[c])) && [...kinds].filter((k) => !isEmpty(k)).length >= 2 && kinds.size <= 9 && kinds.size < detail.length;
  });
  for (const g of groups) {
    for (const key of [...new Set(detail.map((r) => r[g]))]) {
      const part = detail.filter((r) => r[g] === key);
      const sum = (c: string) => part.reduce((n, r) => n + (r[c] as number), 0);
      const rates = [...ratios].flatMap((c) => {
        const pair = ratioOf(detail, c, ints);
        return pair && sum(pair[1]) ? [c + '=' + sum(pair[0]) + '/' + sum(pair[1]) + '=' + percent(sum(pair[0]) / sum(pair[1]))] : [];
      });
      facts.push(g + '=' + (isEmpty(key) ? '（空值）' : key) + '：' + [part.length + ' 行', ...ints.slice(0, 12).map((c) => c + ' 合计 ' + sum(c)), ...rates].join('，'));
    }
  }
  if (id) {
    // 多个列往往缺在同一批记录上，合并成一行
    const gaps = new Map<string, string[]>();
    for (const c of columns) {
      const missing = detail.filter((r) => isEmpty(r[c]));
      if (!missing.length || missing.length === detail.length) continue;
      const who = missing.length + ' 个：' + missing.map((r) => r[id]).join('、');
      gaps.set(who, [...(gaps.get(who) ?? []), c]);
    }
    for (const [who, cols] of gaps) facts.push('没有数据（不是 0）的有 ' + who + '。缺的是 ' + cols.join('、'));
    for (const c of ratios) {
      const known = detail.filter((r) => typeof r[c] === 'number').sort((a, b) => (b[c] as number) - (a[c] as number));
      if (known.length > 1) facts.push(c + ' 从高到低：' + known.map((r) => r[id] + ' ' + percent(r[c] as number)).join('，'));
      // 可用率、利用率：只说谁高谁低、有没有接近满负荷。它不等于瓶颈，瓶颈还要看积压、产能和需求，由模型结合其他数据判断
      const top = known[0]?.[c] as number;
      const low = known.at(-1)?.[c] as number;
      if (LOAD_COLUMN.test(c) && known.length > 1 && top < FULL_LOAD) {
        const close = known.filter((r) => top - (r[c] as number) < NEAR_TIE).map((r) => r[id] + ' ' + percent(r[c] as number));
        facts.push('线索（按 ' + c + '，' + id + ' 一级，' + percent(FULL_LOAD) + ' 以上算接近满负荷）：没有一个接近满负荷，单凭这个指标认定不了瓶颈，最高的是 ' + close.join('、') + (close.length > 1 ? '，彼此相差不到 3 个百分点，几乎并列' : '') +
          '；最低的是 ' + known.at(-1)![id] + ' ' + percent(low) + '。没有数据的不参与判断');
      } else if (LOAD_COLUMN.test(c) && known.length > 1 && top - low > PEER_GAP) {
        const full = known.filter((r) => top - (r[c] as number) < 0.01);
        facts.push('线索（按 ' + c + '，' + id + ' 一级，' + percent(FULL_LOAD) + ' 以上算接近满负荷）：最接近满负荷的是 ' + full.map((r) => r[id] + ' ' + percent(r[c] as number)).join('、') +
          '；' + known.filter((r) => (r[c] as number) - low < 1e-9).map((r) => r[id]).join('、') + ' ' + percent(low) + ' 最低。利用率高不等于瓶颈，还要看积压、产能和需求；没有这些数据时只能说“按利用率看最像”');
      }
      // 同一组里明显偏离其余成员的个体
      for (const g of groups) for (const key of new Set(known.map((r) => r[g]))) {
        const part = known.filter((r) => r[g] === key);
        if (part.length < 4) continue;
        const mid = part[Math.floor(part.length / 2)][c] as number;
        const odd = part.filter((r) => Math.abs((r[c] as number) - mid) > PEER_GAP);
        if (odd.length && odd.length <= part.length / 4) facts.push('线索（同组比较，偏离中位数超过 ' + PEER_GAP * 100 + ' 个百分点）：' + g + '=' + key + ' 里 ' + odd.map((r) => r[id] + ' 的 ' + c + ' 为 ' + percent(r[c] as number)).join('、') +
          '，同组其余 ' + (part.length - odd.length) + ' 个在 ' + percent(mid) + ' 左右');
      }
    }
    for (const c of hours) {
      const over = detail.filter((r) => Number(r[c]) > LONG_WAIT_HOURS * 60);
      facts.push('线索（按 ' + LONG_WAIT_HOURS + ' 小时划线）：' + c + ' 超过 ' + LONG_WAIT_HOURS + ' 小时的有 ' + over.length + ' 个：' + over.map((r) => r[id]).join('、') + '；其余 ' + (detail.length - over.length) + ' 个未超过');
    }
  }
  if (facts.length) out.push('代码汇总（已核算，可直接引用）：', ...facts);
  return out;
}

/** 任意结构：单值放一起，记录数组各成一张表 */
export function compactLines(value: unknown, name = '数据'): string[] {
  if (Array.isArray(value)) {
    if (!value.length) return ['【' + name + '】无记录'];
    return value.every(isObject) ? compactTable(name, value as Row[]) : [name + '：' + value.map((v) => show(v)).join('、')];
  }
  if (!isObject(value)) return [name + '：' + show(value)];
  const flat = flatten(value);
  const single = Object.entries(flat).filter(([, v]) => !(Array.isArray(v) && v.some(isObject)));
  const empty = single.filter(([, v]) => isEmpty(v)).map(([k]) => k);
  const known = single.filter(([, v]) => !isEmpty(v));
  return settleClues([
    ...known.map(([k, v]) => k + '=' + show(v) + (isRatio([v]) ? '（即 ' + percent(v as number) + '）' : '')),
    ...(empty.length ? ['没有数据（空值，不是 0）：' + empty.join('、')] : []),
    ...Object.entries(flat).filter(([, v]) => Array.isArray(v) && v.some(isObject)).flatMap(([k, v]) => compactLines(v, k)),
  ]);
}

/**
 * 工作中心与设备各有一条线索：工作中心一级没有接近满负荷的，某台设备忙只说明它自己忙。
 * 两条并列时，模型会一边说认定不了、一边称那台设备“最像瓶颈”，这里把后一条写清楚。
 */
function settleClues(lines: string[]): string[] {
  if (!lines.some((l) => l.startsWith('线索（') && l.includes('认定不了瓶颈'))) return lines;
  return lines.map((l) => (l.startsWith('线索（') && l.includes('：最接近满负荷的是 ')
    ? l.replace('最接近满负荷的是 ', '单个对象里最接近满负荷的是 ').replace('；', '，这只说明它自己忙；').replace(/。利用率高不等于瓶颈.*$/, '') : l));
}

/** 从紧凑素材里直接取要点：汇总行、合计行、缺数据说明和小表的每一行。不经模型，不会抄错或漏掉 */
export function tableCards(fullText: string): { line: number; claim: string; quote: string }[] {
  const out: { line: number; claim: string; quote: string }[] = [];
  let header: string[] = [];
  let small = false;
  let facts = false;
  fullText.split('\n').forEach((raw, i) => {
    const add = (claim: string) => out.push({ line: i + 1, claim: claim.slice(0, 260), quote: raw.slice(0, 100) });
    const title = /^【(.+?)】(?:共 (\d+) 行)?/.exec(raw);
    if (title) { small = Number(title[2]) <= 10; header = []; facts = false; add(raw); return; }
    if (raw.startsWith('代码汇总')) { facts = true; return; }
    if (facts) { add(raw); return; }
    if (raw.startsWith('列：')) { header = raw.slice(2).split(' | '); return; }
    if (/^(?:各行都|没有数据|合计行)/.test(raw)) { add(raw); return; }
    if (header.length && small) { const v = raw.split(' | '); add(header.map((h, k) => h + '=' + (v[k] ?? '')).join('，')); return; }
    if (!header.length && /（即 /.test(raw)) add(raw);
  });
  const key = (x: { claim: string }) => (/^线索/.test(x.claim) ? 0 : 1);
  return out.sort((a, b) => key(a) - key(b)).slice(0, 40);
}
