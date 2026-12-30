/**
 * FMEA 现场证据核对：把 FMEA 条目的频度评分（O）和现场实际发生次数对照。
 * 全部是确定性计算，不调用模型：靠“现场代码”精确对应，对不上就列出来，不猜。
 * 严重度（S）和探测度（D）现场数据给不出依据，只照抄，不评分，也不计算措施优先级。
 * 前端和 Node 共用，不能引用环境变量或 Node 内置模块。
 */

/** 现场证据的两类。口径不同：缺陷按首检次数算，故障按运行小时算 */
export type FmeaFieldKind = 'phenomenon' | 'fault';

export const FMEA_KIND_LABEL: Record<FmeaFieldKind, string> = { phenomenon: '缺陷现象', fault: '设备故障' };
export const FMEA_BASIS_LABEL: Record<FmeaFieldKind, string> = { phenomenon: '每千次首检', fault: '每千运行小时' };

export interface FmeaRow {
  id: string;
  process: string;
  mode: string;
  effect: string;
  cause: string;
  severity: number | null;
  occurrence: number | null;
  detection: number | null;
  /** null 表示表里没填现场类型 */
  kind: FmeaFieldKind | null;
  code: string;
  /** 产品编码（缺陷现象）或设备编码（设备故障）；空表示不限 */
  scope: string;
}

/** 企业自己的频度评分表。upper 是该等级的频率上限（含），null 表示不封顶 */
export interface FmeaBand {
  grade: number;
  kind: FmeaFieldKind;
  upper: number | null;
}

export interface ControlPlanRow {
  fmeaId: string;
  method: string;
  frequency: string;
  reaction: string;
}

export interface FmeaWorkbook {
  /** 文件带有“模拟数据”标记：样例下载后再上传，仍要提示不能用于实际决策 */
  sample: boolean;
  rows: FmeaRow[];
  bands: FmeaBand[];
  /** null 表示文件里没有控制计划表，与“有表但没有条目”不同 */
  controls: ControlPlanRow[] | null;
  /** 文件里读不懂、已按空处理的内容 */
  warnings: string[];
}

/** 现场实际发生过的一项，按范围（产品或设备）给出次数 */
export interface FieldEvent {
  kind: FmeaFieldKind;
  code: string;
  name: string;
  byScope: Record<string, number>;
}

/** 一类现场证据。reason 有值表示这类数据没读到，不能当作“没有发生” */
export interface FieldEvidence {
  reason: string | null;
  /** 按范围的分母：首检次数，或运行小时 */
  exposure: Record<string, number>;
  events: FieldEvent[];
  from: string | null;
  to: string | null;
}

export type FmeaVerdict = 'higher' | 'uncertain' | 'lower' | 'consistent' | 'not_seen' | 'unmatched' | 'no_rating' | 'no_evidence';

export const FMEA_VERDICT_LABEL: Record<FmeaVerdict, string> = {
  higher: '现场比评分更频繁',
  uncertain: '次数太少，分不清',
  lower: '现场比评分更少',
  consistent: '未见不符',
  not_seen: '这段时间没有记录',
  unmatched: '没对上现场代码',
  no_rating: '缺频度评分',
  no_evidence: '没读到现场数据',
};

export interface FmeaRowResult extends FmeaRow {
  verdict: FmeaVerdict;
  note: string;
  matchedName: string | null;
  count: number | null;
  exposure: number | null;
  /** 每千单位的频率及其 95% 区间 */
  rate: number | null;
  low: number | null;
  high: number | null;
  /** 评分对应的频率档：下限不含，上限含 */
  band: { lower: number; upper: number | null } | null;
}

export interface FmeaUncovered {
  kind: FmeaFieldKind;
  code: string;
  name: string;
  count: number;
  scopes: string[];
}

export interface FmeaCheckResult {
  rows: FmeaRowResult[];
  /** 现场发生过、FMEA 里没有对应条目的失效 */
  uncovered: FmeaUncovered[];
  /** 控制计划缺口；null 表示文件里没有控制计划表 */
  controlGaps: string[] | null;
  /** 现场出现过的代码，供用户回填“现场代码”列 */
  fieldCodes: Array<{ kind: FmeaFieldKind; code: string; name: string }>;
}

export interface FmeaCheckReport extends FmeaCheckResult {
  /** 同 FmeaWorkbook.sample */
  sample: boolean;
  fileName: string;
  source: string;
  warnings: string[];
  windows: Record<FmeaFieldKind, { from: string | null; to: string | null; reason: string | null }>;
}

/** 泊松分布累积概率 P(X ≤ k)。逐项用对数累加，次数大时也不会溢出 */
function poissonCdf(k: number, mean: number): number {
  if (mean <= 0) return 1;
  let logTerm = -mean;
  let sum = Math.exp(logTerm);
  for (let i = 1; i <= k; i++) {
    logTerm += Math.log(mean / i);
    sum += Math.exp(logTerm);
  }
  return Math.min(1, sum);
}

/** 在单调递减函数上二分，求 f(mean) = target 的 mean */
function solve(f: (mean: number) => number, target: number, max: number): number {
  let low = 0;
  let high = max;
  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    if (f(mid) > target) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** 发生次数的 95% 精确泊松区间（Garwood）：次数很少时，单看频率会把偶然当成规律 */
export function countInterval(count: number): { low: number; high: number } {
  const max = count + 10 * Math.sqrt(count + 1) + 10;
  return {
    low: count === 0 ? 0 : solve((mean) => poissonCdf(count - 1, mean), 0.975, max),
    high: solve((mean) => poissonCdf(count, mean), 0.025, max),
  };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const total = (values: Record<string, number>) => Object.values(values).reduce((sum, value) => sum + value, 0);
const scopeKey = (values: Record<string, number>, scope: string) => Object.keys(values).find((key) => same(key, scope));

/** 某等级的频率档：下限取同口径里低一档的上限 */
function bandOf(bands: FmeaBand[], kind: FmeaFieldKind, grade: number): FmeaRowResult['band'] {
  const ordered = bands.filter((band) => band.kind === kind).sort((a, b) => a.grade - b.grade);
  const index = ordered.findIndex((band) => band.grade === grade);
  if (index < 0) return null;
  return { lower: index === 0 ? 0 : ordered[index - 1].upper ?? 0, upper: ordered[index].upper };
}

/** 找条目对应的现场失效：有代码只按代码；没代码时只认名称完全相同 */
function findEvent(row: FmeaRow, events: FieldEvent[]): FieldEvent | undefined {
  const pool = events.filter((event) => !row.kind || event.kind === row.kind);
  return row.code ? pool.find((event) => same(event.code, row.code)) : pool.find((event) => same(event.name, row.mode));
}

function checkRow(row: FmeaRow, bands: FmeaBand[], evidence: Record<FmeaFieldKind, FieldEvidence>): FmeaRowResult {
  const base: FmeaRowResult = {
    ...row, verdict: 'unmatched', note: '', matchedName: null,
    count: null, exposure: null, rate: null, low: null, high: null, band: null,
  };
  const event = findEvent(row, [...evidence.phenomenon.events, ...evidence.fault.events]);
  const kind = event?.kind ?? row.kind;
  if (kind && evidence[kind].reason) return { ...base, verdict: 'no_evidence', note: evidence[kind].reason ?? '' };
  if (!kind || (!event && !row.code)) {
    return { ...base, note: '请在表里填写现场类型和现场代码' };
  }
  const { exposure: exposures } = evidence[kind];
  const scope = row.scope ? scopeKey(exposures, row.scope) : null;
  if (scope === undefined) return { ...base, note: `适用范围「${row.scope}」在现场数据里没有记录` };
  const exposure = scope ? exposures[scope] : total(exposures);
  if (!exposure) return { ...base, verdict: 'no_evidence', note: `这段时间没有可用的${kind === 'fault' ? '运行时间' : '首检'}记录` };
  const count = event ? (scope ? event.byScope[scope] ?? 0 : total(event.byScope)) : 0;
  const interval = countInterval(count);
  const per = (value: number) => (value / exposure) * 1000;
  const measured: FmeaRowResult = {
    ...base, matchedName: event?.name ?? null, count, exposure, rate: per(count), low: per(interval.low), high: per(interval.high),
  };
  // 来源不提供代码清单，查不到时分不清是“没发生”还是“代码写错”，所以不拿它评判评分
  if (!event) return { ...measured, verdict: 'not_seen', note: '可能确实没发生，也可能代码写错，请核对代码' };
  if (row.occurrence === null) return { ...measured, verdict: 'no_rating', note: '条目没有有效的 O（1 到 10 的整数）' };
  const band = bandOf(bands, kind, row.occurrence);
  if (!band) return { ...measured, verdict: 'no_rating', note: `频度评分表里没有 O=${row.occurrence}（${FMEA_BASIS_LABEL[kind]}）` };
  const rated = { ...measured, band };
  // 只有整个区间都落在评分档之外，才算不符
  if (band.upper !== null && rated.low! > band.upper) return { ...rated, verdict: 'higher', note: '建议复核 O' };
  if (rated.high! <= band.lower) return { ...rated, verdict: 'lower', note: '只看这一段，不足以单独作为下调依据' };
  const inside = rated.rate! > band.lower && (band.upper === null || rated.rate! <= band.upper);
  return inside
    ? { ...rated, verdict: 'consistent', note: '' }
    : { ...rated, verdict: 'uncertain', note: '频率在评分档外，但次数少，可能是偶然' };
}

/** 现场发生过、但没有条目覆盖的失效。条目限定了产品或设备时，只覆盖那个范围 */
function findUncovered(rows: FmeaRow[], events: FieldEvent[]): FmeaUncovered[] {
  return events.flatMap((event) => {
    const covering = rows.filter((row) => findEvent(row, [event]));
    const scopes = Object.keys(event.byScope).filter((scope) =>
      event.byScope[scope] > 0 && !covering.some((row) => !row.scope || same(row.scope, scope)));
    if (scopes.length === 0) return [];
    const count = scopes.reduce((sum, scope) => sum + event.byScope[scope], 0);
    return [{ kind: event.kind, code: event.code, name: event.name, count, scopes }];
  }).sort((a, b) => b.count - a.count);
}

function findControlGaps(rows: FmeaRow[], controls: ControlPlanRow[]): string[] {
  const gaps: string[] = [];
  for (const row of rows) {
    if (!controls.some((control) => same(control.fmeaId, row.id))) gaps.push(`${row.id}「${row.mode}」在控制计划里没有对应条目`);
  }
  for (const control of controls) {
    if (!rows.some((row) => same(row.id, control.fmeaId))) gaps.push(`控制计划引用了 FMEA 里没有的编号 ${control.fmeaId}`);
    const missing = [!control.method && '控制方法', !control.frequency && '频次', !control.reaction && '反应计划'].filter(Boolean);
    if (missing.length > 0) gaps.push(`${control.fmeaId} 的控制计划没填${missing.join('、')}`);
  }
  return gaps;
}

/** 需要处理的排前面 */
const ORDER: FmeaVerdict[] = ['higher', 'unmatched', 'no_rating', 'uncertain', 'not_seen', 'lower', 'no_evidence', 'consistent'];

export function checkFmea(book: FmeaWorkbook, evidence: Record<FmeaFieldKind, FieldEvidence>): FmeaCheckResult {
  const events = [...evidence.phenomenon.events, ...evidence.fault.events];
  return {
    rows: book.rows.map((row) => checkRow(row, book.bands, evidence))
      .sort((a, b) => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict)),
    uncovered: findUncovered(book.rows, events),
    controlGaps: book.controls && findControlGaps(book.rows, book.controls),
    fieldCodes: events.map(({ kind, code, name }) => ({ kind, code, name })),
  };
}
