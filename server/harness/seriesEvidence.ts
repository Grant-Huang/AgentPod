import type { A2UIComponent } from '../../src/shared/types.ts';

type Row = Record<string, unknown>;
const record = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round = (n: number) => Number(n.toPrecision(8));

function stats(values: number[]) {
  const n = values.length;
  const mean = values.reduce((a,b) => a + b, 0) / n;
  const variance = values.reduce((sum,v) => sum + (v - mean) ** 2, 0) / (n - 1);
  return { n, mean: round(mean), sampleSD: round(Math.sqrt(variance)) };
}

// All indices are one-based in source order. These are descriptive statistics, not tests of significance.
function describeSeries(rows: Row[], limits: Row) {
  const values = rows.map(p => Number(p.value));
  const midpoint = (values.length-1)/2;
  const slope = values.reduce((sum,v,i) => sum + (i-midpoint)*v,0) /
    values.reduce((sum,_,i) => sum + (i-midpoint)**2,0);
  const middle = Math.floor(values.length / 2);
  const center = limits.center, upper = limits.ucl, lower = limits.lcl;
  let min = 0, max = 0, sameSide = 0, longest = 0;
  const flagged: number[] = [];
  const outside: number[] = [];
  for (const [i,v] of values.entries()) {
    if (v < values[min]) min = i;
    if (v > values[max]) max = i;
    if (rows[i].beyond_limit === true || rows[i].anomaly === true) flagged.push(i+1);
    if ((finite(upper) && v > upper) || (finite(lower) && v < lower)) outside.push(i+1);
    if (finite(center)) {
      const side = Math.sign(v - center);
      sameSide = side === Math.sign(sameSide) ? sameSide + side : side;
      longest = Math.max(longest, Math.abs(sameSide));
    }
  }
  const point = (i:number) => ({ index:i+1, value:values[i] });
  const split = (xs:number[]) => ({firstHalf:stats(xs.slice(0,middle)), secondHalf:stats(xs.slice(middle))});
  const spread = ['range','stddev','moving_range'].find(k => rows.every(p => finite(p[k])));
  return { total: rows.length, slopePerIndex:round(slope), ...split(values), min:point(min), max:point(max),
    longestSideRun:finite(center) ? longest : undefined,
    sourceFlagCount:flagged.length, sourceFlagIndices:flagged.slice(0,16),
    outsideCount:outside.length, outsideIndices:outside.slice(0,16),
    spread: spread ? {field:spread,...split(rows.map(p => Number(p[spread])))} : undefined,
    samples:Array.from({length:5},(_,i) => point(Math.round(i*(rows.length-1)/4))) };
}

export const evidenceGuide = '系列摘要按源顺序全列计算，索引从1起，异常位置最多列前16项。比较前后半均值和样本标准差，核对极值、异常和同侧连续点；不是显著性检验。子组均值的离散不代表组内波动，缺分组离散证据时明确说明。仅对已观测序列和窗口下结论，不把未检出异常说成已证明稳定。规格或口径冲突、样本不可比或来源明确禁算时，说明原因，禁止补算或估算受限指标，即使注明非认证也不例外。按已声明的过滤维度及用户范围拆分，范围不明先询问。autoChart=true 的系列由系统呈现，勿按样本补图。';

// Owned by one HarnessRun. No cross-turn lookup, model-provided IDs or external fetch.
export class SeriesEvidence {
  private entries = new Map<string, { raw: Row; component?: A2UIComponent }>();
  private size = 0;
  private sequence = 0;
  lastRead?: {ref:string; points:number; autoChart:boolean};

  project(raw: Row, args: Row, source: string, draw: boolean): Row {
    this.lastRead = undefined;
    const chart = record(raw.chart) ? raw.chart : raw;
    const rows = chart.points;
    if (!Array.isArray(rows) || rows.length < 5 || rows.length > 5000 ||
        !rows.every(p => record(p) && finite(p.value)) || chart.truncated || raw.truncated) return raw;
    const bytes = Buffer.byteLength(JSON.stringify(raw));
    if (this.size + bytes > 4_000_000 || this.entries.size >= 12) return raw;
    const x = ['subgroup','minute','time','timestamp','date','index','x'].find(k =>
      rows.every(p => finite(p[k]) || (typeof p[k] === 'string' && p[k].length <= 100)));
    if (!x) return raw;
    const key = JSON.stringify([source,Object.entries(args).sort(([a],[b]) => a.localeCompare(b))]);
    const ref = 'series_' + ++this.sequence;
    const label = Object.entries(args).filter(([k,v]) => typeof v === 'string' && !/token|secret|reference|password|key|cursor/i.test(k))
      .map(([k,v]) => k+'='+String(v)).join(' ').slice(0,120);
    const {center,ucl,lcl} = chart;
    const controlled = finite(center) && finite(ucl) && finite(lcl) && lcl <= center && center <= ucl;
    const title = [label || source, typeof chart.chart === 'string' ? chart.chart : '序列', ref].join(' · ');
    const component: A2UIComponent | undefined = draw ? {
      id:ref, kind:'chart', chartType:controlled ? 'spc_control' : 'line', title, layout:'full',
      subtitle:source+' · '+rows.length+' 点 · '+x+' · 来源顺序',
      xKey:x, series:[{dataKey:'value',name:'value'}],
      data:[],
      ...(controlled ? {thresholds:{target:center,ucl,lcl}} : {}),
      meta:{source,totalRows:rows.length,displayedRows:rows.length,
        ...(controlled ? {limitSource:'explicit_control'} : {})}
    } : undefined;
    this.size += bytes;
    // Replace an earlier read with identical scope; never combine distinct filters.
    this.entries.set(key,{raw,component});
    this.lastRead = {ref,points:rows.length,autoChart:!!component};
    const projected = {...chart,points:{ref,axis:x,autoChart:!!component,...describeSeries(rows,chart)}};
    return chart === raw ? projected : {...raw,chart:projected};
  }

  get active() { return this.entries.size > 0; }

  get hasCharts() {
    return [...this.entries.values()].some(e => !!e.component);
  }

  charts(): A2UIComponent[] {
    return [...this.entries.values()].flatMap(({component,raw}) => {
      if (component?.kind !== 'chart') return [];
      const x = component.xKey;
      const points = (record(raw.chart) ? raw.chart.points : raw.points) as Row[];
      return [{...component, data:points.map(p => ({[x]:p[x] as string | number,value:p.value as number}))}];
    });
  }
}
