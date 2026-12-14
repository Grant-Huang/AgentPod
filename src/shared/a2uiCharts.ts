/**
 * A2UI 制造业可视化图表计算与归一化纯函数。
 * 前后端共用（Vite + Node 22 strip-types），保持纯函数无宿主环境依赖。
 */
import type { A2UIChartSeries, A2UIChartThresholds, A2UIChartType } from './types';

export const A2UI_CHART_TYPE_ALIASES: Record<string, A2UIChartType> = {
  bar: 'bar',
  column: 'bar',
  line: 'line',
  area: 'area',
  pie: 'pie',
  donut: 'pie',
  doughnut: 'pie',
  horizontal_bar: 'horizontal_bar',
  hbar: 'horizontal_bar',
  scatter: 'scatter',
  bubble: 'scatter',
  combo: 'combo',
  composed: 'combo',
  dual_axis: 'combo',
  bar_line: 'combo',
  stacked_bar: 'stacked_bar',
  stacked: 'stacked_bar',
  radar: 'radar',
  funnel: 'funnel',
  pareto: 'pareto',
  pareto_chart: 'pareto',
  '80_20': 'pareto',
  waterfall: 'waterfall',
  oee_waterfall: 'waterfall',
  bridge: 'waterfall',
  spc_control: 'spc_control',
  spc: 'spc_control',
  control: 'spc_control',
  control_chart: 'spc_control',
  xbar: 'spc_control',
  imr: 'spc_control',
  heatmap: 'heatmap',
  heat_map: 'heatmap',
  matrix: 'heatmap',
  gauge: 'gauge',
  bullet: 'gauge',
  dial: 'gauge',
  meter: 'gauge',
  yamazumi: 'yamazumi',
  line_balance: 'yamazumi',
  balance: 'yamazumi',
  takt: 'yamazumi',
  histogram: 'histogram',
  hist: 'histogram',
  dist: 'histogram',
  distribution: 'histogram',
  cpk: 'histogram',
  dumbbell: 'dumbbell',
  before_after: 'dumbbell',
  slope: 'dumbbell',
  kaizen: 'dumbbell',
  boxplot: 'boxplot',
  box_plot: 'boxplot',
  box: 'boxplot',
  whisker: 'boxplot',
  quadrant: 'quadrant',
  '2x2': 'quadrant',
  four_quadrant: 'quadrant',
  gantt: 'gantt',
  timeline: 'gantt',
  schedule: 'gantt',
  aps: 'gantt',
  treemap: 'treemap',
  tree_map: 'treemap',
  hierarchy: 'treemap',
  tornado: 'tornado',
  butterfly: 'tornado',
  sensitivity: 'tornado',
  diverging: 'tornado',
  vsm: 'vsm',
  value_stream: 'vsm',
  value_stream_map: 'vsm',
  lead_time: 'vsm',
  andon: 'andon',
  status_grid: 'andon',
  status_board: 'andon',
  machine_status: 'andon',
  sankey: 'sankey',
  flow: 'sankey',
  material_flow: 'sankey',
  energy_flow: 'sankey',
};

export function normalizeA2UIChartType(raw: unknown): A2UIChartType {
  const key = String(raw || 'bar').trim().toLowerCase();
  return A2UI_CHART_TYPE_ALIASES[key] || 'bar';
}

function toFiniteNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw === 'string' && raw.trim()) {
    const cleaned = raw.replace(/[,%￥$\s]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export function parseA2UIChartThresholds(raw: unknown): A2UIChartThresholds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const target = toFiniteNumber(obj.target);
  const xTarget = toFiniteNumber(obj.xTarget);
  const yTarget = toFiniteNumber(obj.yTarget);
  const ucl = toFiniteNumber(obj.ucl);
  const lcl = toFiniteNumber(obj.lcl);
  const min = toFiniteNumber(obj.min);
  const max = toFiniteNumber(obj.max);
  const unit = typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : undefined;

  if (
    target === undefined &&
    xTarget === undefined &&
    yTarget === undefined &&
    ucl === undefined &&
    lcl === undefined &&
    min === undefined &&
    max === undefined &&
    unit === undefined
  ) {
    return undefined;
  }
  return {
    ...(target !== undefined ? { target } : {}),
    ...(xTarget !== undefined ? { xTarget } : {}),
    ...(yTarget !== undefined ? { yTarget } : {}),
    ...(ucl !== undefined ? { ucl } : {}),
    ...(lcl !== undefined ? { lcl } : {}),
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(unit !== undefined ? { unit } : {}),
  };
}

export interface ParetoRow {
  label: string;
  value: number;
  sharePct: number;
  cumPct: number;
  rawRow: Record<string, string | number>;
}

/** 帕累托（80/20）：降序排序并计算单步占比与累计占比（0~100） */
export function buildParetoRows(
  data: Record<string, string | number>[],
  xKey: string,
  valueKey: string,
): ParetoRow[] {
  const sorted = [...data]
    .map((row) => ({
      label: String(row[xKey] ?? '-'),
      value: Math.max(0, Number(row[valueKey]) || 0),
      rawRow: row,
    }))
    .sort((a, b) => b.value - a.value);

  const total = sorted.reduce((acc, r) => acc + r.value, 0);
  let running = 0;
  return sorted.map((item) => {
    running += item.value;
    const sharePct = total > 0 ? Number(((item.value / total) * 100).toFixed(1)) : 0;
    const cumPct = total > 0 ? Number(Math.min(100, (running / total) * 100).toFixed(1)) : 0;
    return {
      label: item.label,
      value: item.value,
      sharePct,
      cumPct,
      rawRow: item.rawRow,
    };
  });
}

export type WaterfallKind = 'start' | 'positive' | 'negative' | 'total';

export interface WaterfallRow {
  label: string;
  delta: number;
  /** Recharts 透明基座高度 */
  base: number;
  /** Recharts 可见柱段高度（非负） */
  magnitude: number;
  runningTotal: number;
  kind: WaterfallKind;
  rawRow: Record<string, string | number>;
}

const TOTAL_LABEL_RE = /^(净|总计|合计|汇总|实际|最终|net|total|effective|actual)/i;

/** 瀑布图（如 OEE 损耗拆解）：首项为起点，中间项按正负增减堆叠，末尾汇总项自动对齐零基线 */
export function buildWaterfallRows(
  data: Record<string, string | number>[],
  xKey: string,
  valueKey: string,
): { rows: WaterfallRow[]; netTotal: number } {
  let running = 0;
  const rows: WaterfallRow[] = data.map((row, idx) => {
    const label = String(row[xKey] ?? `阶段 ${idx + 1}`);
    const val = Number(row[valueKey]) || 0;

    if (idx === 0) {
      running = val;
      return {
        label,
        delta: val,
        base: val >= 0 ? 0 : val,
        magnitude: Math.abs(val),
        runningTotal: running,
        kind: 'start',
        rawRow: row,
      };
    }

    const isLastSummary =
      idx === data.length - 1 &&
      TOTAL_LABEL_RE.test(label.trim()) &&
      val >= 0 &&
      Math.abs(val - running) <= Math.max(1e-6, Math.abs(running) * 0.05);

    if (isLastSummary) {
      running = val;
      return {
        label,
        delta: val,
        base: 0,
        magnitude: val,
        runningTotal: val,
        kind: 'total',
        rawRow: row,
      };
    }

    const next = running + val;
    const base = Math.min(running, next);
    const magnitude = Math.abs(val);
    running = next;

    return {
      label,
      delta: val,
      base,
      magnitude,
      runningTotal: running,
      kind: val >= 0 ? 'positive' : 'negative',
      rawRow: row,
    };
  });

  return { rows, netTotal: Number(running.toFixed(2)) };
}

export interface SpcPoint {
  label: string;
  value: number;
  outOfControl: boolean;
  runRule7: boolean;
  rawRow: Record<string, string | number>;
}

export interface SpcAnalysis {
  points: SpcPoint[];
  cl: number;
  ucl: number;
  lcl: number;
  sigma: number;
  outOfControlCount: number;
  runRule7Count: number;
}

/** SPC 控制图计算：计算中心线 CL、上下控制限 UCL/LCL（支持显式阈值覆盖），标注超限与连续7点同侧规则 */
export function analyzeSpcSeries(
  data: Record<string, string | number>[],
  xKey: string,
  valueKey: string,
  thresholds?: A2UIChartThresholds,
): SpcAnalysis {
  const values = data.map((row) => Number(row[valueKey]) || 0);
  const n = values.length;
  const mean = n > 0 ? values.reduce((a, b) => a + b, 0) / n : 0;
  const cl = thresholds?.target ?? mean;

  let sigma = 0;
  if (n >= 2) {
    const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1);
    sigma = Math.sqrt(variance);
  }
  const effectiveSigma = sigma > 0 ? sigma : Math.max(Math.abs(cl) * 0.01, 0.5);
  const ucl = thresholds?.ucl ?? cl + 3 * effectiveSigma;
  const lcl = thresholds?.lcl ?? cl - 3 * effectiveSigma;

  // Nelson / Western Electric Rule 2: 连续 7 点落在中心线同一侧
  const runRuleFlags = new Array<boolean>(n).fill(false);
  let streakSign = 0;
  let streakStart = 0;
  for (let i = 0; i < n; i++) {
    const diff = values[i] - cl;
    const sign = diff > 1e-9 ? 1 : diff < -1e-9 ? -1 : 0;
    if (sign !== 0 && sign === streakSign) {
      if (i - streakStart + 1 >= 7) {
        for (let k = streakStart; k <= i; k++) runRuleFlags[k] = true;
      }
    } else {
      streakSign = sign;
      streakStart = i;
    }
  }

  let outOfControlCount = 0;
  let runRule7Count = 0;
  const points: SpcPoint[] = data.map((row, idx) => {
    const val = values[idx];
    const outOfControl = val > ucl || val < lcl;
    const runRule7 = !outOfControl && runRuleFlags[idx];
    if (outOfControl) outOfControlCount++;
    if (runRule7) runRule7Count++;
    return {
      label: String(row[xKey] ?? idx + 1),
      value: val,
      outOfControl,
      runRule7,
      rawRow: row,
    };
  });

  return {
    points,
    cl: Number(cl.toFixed(3)),
    ucl: Number(ucl.toFixed(3)),
    lcl: Number(lcl.toFixed(3)),
    sigma: Number(effectiveSigma.toFixed(3)),
    outOfControlCount,
    runRule7Count,
  };
}

export interface HeatmapMatrix {
  rowLabels: string[];
  colLabels: string[];
  rowField: string;
  colField: string;
  /** rowIdx -> colIdx -> number | null */
  cells: Array<Array<number | null>>;
  min: number;
  max: number;
}

/** 二维热力矩阵：同时支持长表 (xKey + labelKey + series[0]) 与宽透视表 (xKey + 多列 series) */
export function buildHeatmapMatrix(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
): HeatmapMatrix {
  if (labelKey) {
    const valueKey = series[0]?.dataKey ?? '';
    const rowSet: string[] = [];
    const colSet: string[] = [];
    const lookup = new Map<string, number>();

    for (const row of data) {
      const rLabel = String(row[labelKey] ?? '-');
      const cLabel = String(row[xKey] ?? '-');
      if (!rowSet.includes(rLabel)) rowSet.push(rLabel);
      if (!colSet.includes(cLabel)) colSet.push(cLabel);
      const val = Number(row[valueKey]);
      if (Number.isFinite(val)) lookup.set(`${rLabel}\u0000${cLabel}`, val);
    }

    let min = Infinity;
    let max = -Infinity;
    const cells = rowSet.map((r) =>
      colSet.map((c) => {
        const v = lookup.get(`${r}\u0000${c}`);
        if (v === undefined) return null;
        if (v < min) min = v;
        if (v > max) max = v;
        return v;
      }),
    );

    return {
      rowLabels: rowSet,
      colLabels: colSet,
      rowField: labelKey,
      colField: xKey,
      cells,
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 0,
    };
  }

  // 宽表模式：xKey 为行维度，各 series 为列维度
  const rowSet: string[] = [];
  const colSet = series.map((s) => s.name || s.dataKey);
  const byRow = new Map<string, Record<string, string | number>>();

  for (const row of data) {
    const rLabel = String(row[xKey] ?? '-');
    if (!rowSet.includes(rLabel)) rowSet.push(rLabel);
    byRow.set(rLabel, row);
  }

  let min = Infinity;
  let max = -Infinity;
  const cells = rowSet.map((r) => {
    const row = byRow.get(r);
    return series.map((s) => {
      if (!row) return null;
      const v = Number(row[s.dataKey]);
      if (!Number.isFinite(v)) return null;
      if (v < min) min = v;
      if (v > max) max = v;
      return v;
    });
  });

  return {
    rowLabels: rowSet,
    colLabels: colSet,
    rowField: xKey,
    colField: xKey,
    cells,
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 0,
  };
}

export interface GaugeItem {
  label: string;
  value: number;
  min: number;
  max: number;
  target?: number;
  unit?: string;
  pct: number;
  targetPct?: number;
  status: 'good' | 'warn' | 'critical';
  rawRow: Record<string, string | number>;
}

/** 仪表盘 / 子弹图：单行渲染半圆仪表盘，多行渲染对比子弹图 */
export function buildGaugeItems(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): GaugeItem[] {
  const valueKey = series[0]?.dataKey ?? '';
  const targetSeriesKey = series.length > 1 ? series[1].dataKey : undefined;
  const displayKey = labelKey || xKey;

  const allVals = data.map((r) => Number(r[valueKey]) || 0);
  const maxSeen = Math.max(...allVals, thresholds?.target ?? 0, 0);

  return data.map((row) => {
    const value = Number(row[valueKey]) || 0;
    const rowTarget = targetSeriesKey ? toFiniteNumber(row[targetSeriesKey]) : undefined;
    const target = rowTarget ?? thresholds?.target;

    const min = thresholds?.min ?? 0;
    const defaultMax =
      thresholds?.max ??
      (maxSeen <= 100 && (thresholds?.unit === '%' || String(valueKey).includes('率') || maxSeen > 1)
        ? Math.max(100, Math.ceil(Math.max(value, target ?? 0) * 1.1))
        : Math.max(100, Math.ceil(Math.max(maxSeen, target ?? 0, value) * 1.2)));
    const max = defaultMax > min ? defaultMax : min + 100;

    const clampPct = (v: number) => Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
    const pct = Number(clampPct(value).toFixed(1));
    const targetPct = target !== undefined ? Number(clampPct(target).toFixed(1)) : undefined;

    let status: GaugeItem['status'] = 'good';
    if (target !== undefined && target > 0) {
      if (value < target * 0.85) status = 'critical';
      else if (value < target) status = 'warn';
      else status = 'good';
    } else if (pct < 60) {
      status = 'critical';
    } else if (pct < 80) {
      status = 'warn';
    }

    return {
      label: String(row[displayKey] ?? series[0]?.name ?? '指标'),
      value,
      min,
      max,
      target,
      unit: thresholds?.unit,
      pct,
      targetPct,
      status,
      rawRow: row,
    };
  });
}

export interface YamazumiAnalysis {
  totals: Array<{ label: string; total: number; exceedsTakt: boolean }>;
  taktTime?: number;
  bottleneckStation: string;
  bottleneckValue: number;
  lineBalanceRate: number;
  overTaktCount: number;
}

/** 山积图（产线平衡）：汇总各工位周期，计算线平衡率（LOB）与瓶颈工位 */
export function buildYamazumiData(
  data: Record<string, string | number>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): YamazumiAnalysis {
  const taktTime = thresholds?.target && thresholds.target > 0 ? thresholds.target : undefined;
  let bottleneckStation = '-';
  let bottleneckValue = 0;
  let sumAll = 0;
  let overTaktCount = 0;

  const totals = data.map((row) => {
    const label = String(row[xKey] ?? '-');
    const total = series.reduce((acc, s) => acc + Math.max(0, Number(row[s.dataKey]) || 0), 0);
    sumAll += total;
    if (total > bottleneckValue) {
      bottleneckValue = total;
      bottleneckStation = label;
    }
    const exceedsTakt = taktTime !== undefined && total > taktTime;
    if (exceedsTakt) overTaktCount++;
    return {
      label,
      total: Number(total.toFixed(2)),
      exceedsTakt,
    };
  });

  const lineBalanceRate =
    data.length > 0 && bottleneckValue > 0
      ? Number(((sumAll / (data.length * bottleneckValue)) * 100).toFixed(1))
      : 0;

  return {
    totals,
    taktTime,
    bottleneckStation,
    bottleneckValue: Number(bottleneckValue.toFixed(2)),
    lineBalanceRate,
    overTaktCount,
  };
}

export interface HistogramBin {
  label: string;
  count: number;
  start?: number;
  end?: number;
  outOfSpec: boolean;
}

export interface HistogramAnalysis {
  bins: HistogramBin[];
  isPreBinned: boolean;
  sampleCount: number;
  mean?: number;
  sigma?: number;
  cp?: number;
  cpk?: number;
  lsl?: number;
  ucl?: number;
  target?: number;
  lslBinLabel?: string;
  uslBinLabel?: string;
  targetBinLabel?: string;
}

const BIN_LABEL_RE =
  /^\s*[\[(]?\s*-?\d+(?:\.\d+)?\s*[-~～,]\s*-?\d+(?:\.\d+)?\s*[\])]?\s*$|以下|以上|[<>≤≥]/;

/** 过程能力直方图：兼容已分箱频数表与原始连续观测值，计算均值、σ 与 Cp/Cpk */
export function buildHistogramAnalysis(
  data: Record<string, string | number>[],
  xKey: string,
  valueKey: string,
  seriesName: string,
  thresholds?: A2UIChartThresholds,
): HistogramAnalysis {
  const lsl = thresholds?.lcl;
  const usl = thresholds?.ucl;
  const target = thresholds?.target;

  const allRangeLike =
    data.length > 0 && data.every((r) => BIN_LABEL_RE.test(String(r[xKey] ?? '')));
  const countLikeKey = /(count|freq|频次|频数|数量|件数|人数|笔数)/i.test(
    `${valueKey} ${seriesName}`,
  );
  const isPreBinned = allRangeLike || (data.length <= 15 && countLikeKey);

  if (isPreBinned) {
    const bins: HistogramBin[] = data.map((r) => ({
      label: String(r[xKey] ?? '-'),
      count: Math.max(0, Number(r[valueKey]) || 0),
      outOfSpec: false,
    }));
    const sampleCount = bins.reduce((a, b) => a + b.count, 0);
    return {
      bins,
      isPreBinned: true,
      sampleCount,
      lsl,
      ucl: usl,
      target,
    };
  }

  const values = data
    .map((r) => Number(r[valueKey]))
    .filter((v) => Number.isFinite(v));
  const n = values.length;
  if (n === 0) {
    return { bins: [], isPreBinned: false, sampleCount: 0, lsl, ucl: usl, target };
  }

  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sigma =
    n >= 2 ? Math.sqrt(values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1)) : 0;

  let cp: number | undefined;
  let cpk: number | undefined;
  if (sigma > 0) {
    if (lsl !== undefined && usl !== undefined && usl > lsl) {
      cp = Number(((usl - lsl) / (6 * sigma)).toFixed(2));
      const cpl = (mean - lsl) / (3 * sigma);
      const cpu = (usl - mean) / (3 * sigma);
      cpk = Number(Math.min(cpl, cpu).toFixed(2));
    } else if (usl !== undefined) {
      cpk = Number(((usl - mean) / (3 * sigma)).toFixed(2));
    } else if (lsl !== undefined) {
      cpk = Number(((mean - lsl) / (3 * sigma)).toFixed(2));
    }
  }

  const binCount = maxVal === minVal ? 1 : Math.min(12, Math.max(5, Math.ceil(1 + Math.log2(n))));
  const rawSpan = maxVal - minVal || 1;
  const width = rawSpan / binCount;
  const decimals = width >= 10 ? 0 : width >= 1 ? 1 : 2;
  const fmtEdge = (v: number) => v.toFixed(decimals);

  const counts = new Array<number>(binCount).fill(0);
  for (const v of values) {
    const idx =
      maxVal === minVal ? 0 : Math.min(binCount - 1, Math.floor((v - minVal) / width));
    counts[idx]++;
  }

  const bins: HistogramBin[] = counts.map((count, i) => {
    const start = minVal + i * width;
    const end = i === binCount - 1 ? maxVal : minVal + (i + 1) * width;
    const mid = (start + end) / 2;
    const outOfSpec =
      (lsl !== undefined && mid < lsl) || (usl !== undefined && mid > usl);
    return {
      label: maxVal === minVal ? fmtEdge(minVal) : `${fmtEdge(start)}~${fmtEdge(end)}`,
      count,
      start,
      end,
      outOfSpec,
    };
  });

  const findBinForValue = (val: number | undefined): string | undefined => {
    if (val === undefined || bins.length === 0) return undefined;
    if (val <= (bins[0].start ?? minVal)) return bins[0].label;
    if (val >= (bins[bins.length - 1].end ?? maxVal)) return bins[bins.length - 1].label;
    const match = bins.find(
      (b) => b.start !== undefined && b.end !== undefined && val >= b.start && val <= b.end,
    );
    return match?.label;
  };

  return {
    bins,
    isPreBinned: false,
    sampleCount: n,
    mean: Number(mean.toFixed(3)),
    sigma: Number(sigma.toFixed(3)),
    cp,
    cpk,
    lsl,
    ucl: usl,
    target,
    lslBinLabel: findBinForValue(lsl),
    uslBinLabel: findBinForValue(usl),
    targetBinLabel: findBinForValue(target),
  };
}

export interface DumbbellRow {
  label: string;
  before: number;
  after: number;
  delta: number;
  deltaPct: number | null;
  beforePct: number;
  afterPct: number;
  rawRow: Record<string, string | number>;
}

/** 改善前后对比哑铃图（如 SMED 换模前后 / Kaizen 改善成效） */
export function buildDumbbellRows(
  data: Record<string, string | number>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): {
  rows: DumbbellRow[];
  beforeName: string;
  afterName: string;
  min: number;
  max: number;
  unit?: string;
} {
  const beforeKey = series[0]?.dataKey ?? '';
  const afterKey = series[1]?.dataKey;
  const beforeName = series[0]?.name || '改善前';
  const afterName = series[1]?.name || (thresholds?.target !== undefined ? '目标值' : '改善后');

  const rawItems = data.map((row) => {
    const before = Number(row[beforeKey]) || 0;
    const after = afterKey
      ? Number(row[afterKey]) || 0
      : thresholds?.target ?? before;
    return {
      label: String(row[xKey] ?? '-'),
      before,
      after,
      rawRow: row,
    };
  });

  const allVals = rawItems.flatMap((r) => [r.before, r.after]);
  const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 100;
  const min = thresholds?.min ?? (rawMin >= 0 ? 0 : rawMin);
  const max =
    thresholds?.max ?? (rawMax > min ? rawMax * 1.08 : min + 100);
  const span = max - min || 1;
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - min) / span) * 100));

  const rows: DumbbellRow[] = rawItems.map((item) => {
    const delta = Number((item.after - item.before).toFixed(2));
    const deltaPct =
      item.before !== 0 ? Number(((delta / Math.abs(item.before)) * 100).toFixed(1)) : null;
    return {
      label: item.label,
      before: item.before,
      after: item.after,
      delta,
      deltaPct,
      beforePct: Number(toPct(item.before).toFixed(1)),
      afterPct: Number(toPct(item.after).toFixed(1)),
      rawRow: item.rawRow,
    };
  });

  return { rows, beforeName, afterName, min, max, unit: thresholds?.unit };
}

export interface BoxplotGroup {
  label: string;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  whiskerLow: number;
  whiskerHigh: number;
  outliers: number[];
  count: number;
  rawRow: Record<string, string | number>;
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

/** 波动箱线图：同时支持预聚合五数概括（min/q1/median/q3/max）与按 xKey 分组的原始明细数值 */
export function buildBoxplotGroups(
  data: Record<string, string | number>[],
  xKey: string,
  series: A2UIChartSeries[],
): { groups: BoxplotGroup[]; globalMin: number; globalMax: number } {
  if (data.length === 0) {
    return { groups: [], globalMin: 0, globalMax: 100 };
  }

  const keys = Object.keys(data[0]);
  const findCol = (re: RegExp) =>
    keys.find((k) => re.test(k)) ??
    series.find((s) => re.test(s.dataKey) || re.test(s.name))?.dataKey;

  const minCol = findCol(/^(min|最小|p0)$/i);
  const q1Col = findCol(/^(q1|p25|下四分位)$/i);
  const medCol = findCol(/^(median|med|p50|中位)$/i);
  const q3Col = findCol(/^(q3|p75|上四分位)$/i);
  const maxCol = findCol(/^(max|最大|p100)$/i);

  const hasPreAggregated = Boolean(minCol && q1Col && medCol && q3Col && maxCol);
  let groups: BoxplotGroup[];

  if (hasPreAggregated && minCol && q1Col && medCol && q3Col && maxCol) {
    groups = data.map((row) => {
      const min = Number(row[minCol]) || 0;
      const q1 = Number(row[q1Col]) || min;
      const median = Number(row[medCol]) || q1;
      const q3 = Number(row[q3Col]) || median;
      const max = Number(row[maxCol]) || q3;
      return {
        label: String(row[xKey] ?? '-'),
        min,
        q1,
        median,
        q3,
        max,
        whiskerLow: min,
        whiskerHigh: max,
        outliers: [],
        count: 1,
        rawRow: row,
      };
    });
  } else {
    const valKey = series[0]?.dataKey ?? '';
    const byGroup = new Map<string, { vals: number[]; firstRow: Record<string, string | number> }>();
    for (const row of data) {
      const label = String(row[xKey] ?? '-');
      const v = Number(row[valKey]);
      if (!Number.isFinite(v)) continue;
      const cur = byGroup.get(label);
      if (cur) cur.vals.push(v);
      else byGroup.set(label, { vals: [v], firstRow: row });
    }

    groups = Array.from(byGroup.entries()).map(([label, { vals, firstRow }]) => {
      const sorted = [...vals].sort((a, b) => a - b);
      const q1 = quantile(sorted, 0.25);
      const median = quantile(sorted, 0.5);
      const q3 = quantile(sorted, 0.75);
      const iqr = q3 - q1;
      const lowFence = q1 - 1.5 * iqr;
      const highFence = q3 + 1.5 * iqr;
      const inliers = sorted.filter((v) => v >= lowFence && v <= highFence);
      const outliers = sorted.filter((v) => v < lowFence || v > highFence);
      const whiskerLow = inliers.length > 0 ? inliers[0] : sorted[0];
      const whiskerHigh = inliers.length > 0 ? inliers[inliers.length - 1] : sorted[sorted.length - 1];

      return {
        label,
        min: sorted[0],
        q1: Number(q1.toFixed(2)),
        median: Number(median.toFixed(2)),
        q3: Number(q3.toFixed(2)),
        max: sorted[sorted.length - 1],
        whiskerLow: Number(whiskerLow.toFixed(2)),
        whiskerHigh: Number(whiskerHigh.toFixed(2)),
        outliers,
        count: sorted.length,
        rawRow: firstRow,
      };
    });
  }

  const allVals = groups.flatMap((g) => [g.min, g.max]);
  const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 100;
  const pad = (rawMax - rawMin) * 0.08 || 1;
  return {
    groups,
    globalMin: Number((rawMin - pad).toFixed(2)),
    globalMax: Number((rawMax + pad).toFixed(2)),
  };
}

export interface QuadrantPoint {
  x: number;
  y: number;
  label: string;
  quadrant: 'q1' | 'q2' | 'q3' | 'q4';
  quadrantName: string;
  rawRow: Record<string, string | number>;
}

export interface QuadrantAnalysis {
  points: QuadrantPoint[];
  xMid: number;
  yMid: number;
  counts: { q1: number; q2: number; q3: number; q4: number };
}

/** 四象限诊断图：自动按均值或显式 xTarget/yTarget 划出十字象限并统计各象限点数 */
export function analyzeQuadrantData(
  data: Record<string, string | number>[],
  xKey: string,
  yKey: string,
  labelKey: string | undefined,
  thresholds?: A2UIChartThresholds,
): QuadrantAnalysis {
  const pts = data.map((row, idx) => ({
    x: Number(row[xKey]) || 0,
    y: Number(row[yKey]) || 0,
    label: labelKey ? String(row[labelKey] ?? `#${idx + 1}`) : `#${idx + 1}`,
    rawRow: row,
  }));

  const n = pts.length || 1;
  const meanX = pts.reduce((a, p) => a + p.x, 0) / n;
  const meanY = pts.reduce((a, p) => a + p.y, 0) / n;

  const xMid = Number((thresholds?.xTarget ?? meanX).toFixed(2));
  const yMid = Number((thresholds?.yTarget ?? thresholds?.target ?? meanY).toFixed(2));

  const counts = { q1: 0, q2: 0, q3: 0, q4: 0 };
  const points: QuadrantPoint[] = pts.map((p) => {
    const highX = p.x >= xMid;
    const highY = p.y >= yMid;
    const quadrant: QuadrantPoint['quadrant'] =
      highX && highY ? 'q1' : !highX && highY ? 'q2' : !highX && !highY ? 'q3' : 'q4';
    counts[quadrant]++;
    const quadrantName =
      quadrant === 'q1'
        ? '右上（双高）'
        : quadrant === 'q2'
          ? '左上（低X高Y）'
          : quadrant === 'q3'
            ? '左下（双低）'
            : '右下（高X低Y）';
    return {
      ...p,
      quadrant,
      quadrantName,
    };
  });

  return { points, xMid, yMid, counts };
}

// ────────────────── 第二类（二档）制造运营 & 精益分析图表 ──────────────────

export interface GanttBar {
  label: string;
  group?: string;
  start: number;
  end: number;
  duration: number;
  startDisplay: string;
  endDisplay: string;
  durationDisplay: string;
  startPct: number;
  widthPct: number;
  rawRow: Record<string, string | number>;
}

export interface GanttAnalysis {
  bars: GanttBar[];
  minStart: number;
  maxEnd: number;
  minDisplay: string;
  maxDisplay: string;
  targetPct?: number;
  targetDisplay?: string;
  mode: 'number' | 'time' | 'datetime';
}

type ParsedGanttCoord = {
  value: number;
  kind: 'number' | 'time' | 'datetime';
};

export function isGanttTimeString(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(s)) return true;
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?)?/.test(s)) {
    return Number.isFinite(Date.parse(s.replace(/\//g, '-')));
  }
  return false;
}

function parseGanttCoord(raw: unknown): ParsedGanttCoord | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { value: raw, kind: 'number' };
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return null;
    const num = toFiniteNumber(s);
    if (num !== undefined && !s.includes(':') && !/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) {
      return { value: num, kind: 'number' };
    }
    const hhmm = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (hhmm) {
      const h = Number(hhmm[1]);
      const m = Number(hhmm[2]);
      const sec = Number(hhmm[3] || 0);
      return { value: h * 60 + m + sec / 60, kind: 'time' };
    }
    const ts = Date.parse(s.replace(/\//g, '-'));
    if (Number.isFinite(ts)) {
      return { value: ts, kind: 'datetime' };
    }
  }
  return null;
}

function formatGanttValue(val: number, mode: 'number' | 'time' | 'datetime', unit?: string): string {
  if (mode === 'time') {
    const totalMin = Math.max(0, Math.round(val));
    const hh = String(Math.floor(totalMin / 60) % 24).padStart(2, '0');
    const mm = String(totalMin % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  if (mode === 'datetime') {
    const d = new Date(val);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return hh === '00' && min === '00' ? `${mm}-${dd}` : `${mm}-${dd} ${hh}:${min}`;
  }
  return `${Number(val.toFixed(2))}${unit || ''}`;
}

/** 排程甘特图：支持数值起止、时刻起止（HH:mm / ISO日期）以及 start + duration 两种表结构 */
export function buildGanttBars(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): GanttAnalysis {
  if (data.length === 0 || series.length === 0) {
    return {
      bars: [],
      minStart: 0,
      maxEnd: 100,
      minDisplay: '0',
      maxDisplay: '100',
      mode: 'number',
    };
  }

  const startKey = series[0].dataKey;
  const secondKey = series[1]?.dataKey;
  const secondMeta = `${secondKey || ''} ${series[1]?.name || ''}`;
  const explicitDuration = Boolean(
    secondKey && /(duration|dur|span|len|耗时|时长|工期|分钟|小时)/i.test(secondMeta),
  );
  const hourDuration = Boolean(secondKey && /(hour|hr|小时)/i.test(secondMeta));

  let mode: 'number' | 'time' | 'datetime' = 'number';
  const parsedItems = data.map((row, idx) => {
    const label = String(row[xKey] ?? `任务 ${idx + 1}`);
    const group = labelKey ? String(row[labelKey] ?? '') : undefined;
    const pStart = parseGanttCoord(row[startKey]) ?? { value: 0, kind: 'number' as const };
    if (pStart.kind !== 'number') mode = pStart.kind;
    const pSecond = secondKey ? parseGanttCoord(row[secondKey]) : null;

    let startVal = pStart.value;
    let endVal = startVal;
    if (pSecond) {
      if (explicitDuration) {
        const dur =
          mode === 'datetime'
            ? pSecond.value * (hourDuration ? 3600000 : 60000)
            : mode === 'time' && hourDuration
              ? pSecond.value * 60
              : pSecond.value;
        endVal = startVal + Math.max(0, dur);
      } else if (mode !== 'number' && pSecond.kind === 'number') {
        const dur =
          mode === 'datetime'
            ? pSecond.value * (hourDuration ? 3600000 : 60000)
            : pSecond.value;
        endVal = startVal + Math.max(0, dur);
      } else {
        endVal = pSecond.value >= startVal ? pSecond.value : startVal + Math.max(0, pSecond.value);
      }
    } else {
      startVal = 0;
      endVal = Math.max(0, pStart.value);
    }

    return {
      label,
      group,
      start: startVal,
      end: endVal,
      duration: Math.max(0, endVal - startVal),
      rawRow: row,
    };
  });

  const minStart = Math.min(...parsedItems.map((i) => i.start));
  const rawMaxEnd = Math.max(...parsedItems.map((i) => i.end));
  const maxEnd = rawMaxEnd > minStart ? rawMaxEnd : minStart + 1;
  const span = maxEnd - minStart;

  const formatDuration = (dur: number) => {
    if (mode === 'datetime') {
      const mins = Math.round(dur / 60000);
      if (mins >= 1440) return `${Number((mins / 1440).toFixed(1))}天`;
      if (mins >= 60) return `${Number((mins / 60).toFixed(1))}h`;
      return `${mins}m`;
    }
    if (mode === 'time') {
      const mins = Math.round(dur);
      return mins >= 60 ? `${Number((mins / 60).toFixed(1))}h` : `${mins}m`;
    }
    return `${Number(dur.toFixed(2))}${thresholds?.unit || ''}`;
  };

  const bars: GanttBar[] = parsedItems.map((item) => {
    const startPct = Number((((item.start - minStart) / span) * 100).toFixed(2));
    const widthPct = Number(
      Math.max(1.5, ((item.end - item.start) / span) * 100).toFixed(2),
    );
    return {
      ...item,
      startDisplay: formatGanttValue(item.start, mode, thresholds?.unit),
      endDisplay: formatGanttValue(item.end, mode, thresholds?.unit),
      durationDisplay: formatDuration(item.duration),
      startPct,
      widthPct,
    };
  });

  let targetPct: number | undefined;
  let targetDisplay: string | undefined;
  if (thresholds?.target !== undefined) {
    const tVal = thresholds.target;
    if (tVal >= minStart && tVal <= maxEnd) {
      targetPct = Number((((tVal - minStart) / span) * 100).toFixed(2));
      targetDisplay = formatGanttValue(tVal, mode, thresholds.unit);
    }
  }

  return {
    bars,
    minStart,
    maxEnd,
    minDisplay: formatGanttValue(minStart, mode, thresholds?.unit),
    maxDisplay: formatGanttValue(maxEnd, mode, thresholds?.unit),
    targetPct,
    targetDisplay,
    mode,
  };
}

export interface TreemapLeaf {
  name: string;
  value: number;
  group?: string;
  sharePct: number;
  rawRow: Record<string, string | number>;
  [key: string]: unknown;
}

export interface TreemapGroupNode {
  name: string;
  value?: number;
  children?: TreemapLeaf[];
  group?: string;
  sharePct?: number;
  rawRow?: Record<string, string | number>;
  [key: string]: unknown;
}

export interface TreemapAnalysis {
  nodes: TreemapGroupNode[];
  total: number;
  grouped: boolean;
  topLabel: string;
  topSharePct: number;
}

/** 矩形树图：支持扁平叶节点或按 labelKey 二级分组的 WIP/成本/停机占比结构 */
export function buildTreemapNodes(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  valueKey: string,
): TreemapAnalysis {
  const cleanLeaves = data
    .map((row) => ({
      name: String(row[xKey] ?? '-'),
      group: labelKey ? String(row[labelKey] ?? '未分组') : undefined,
      value: Math.max(0, Number(row[valueKey]) || 0),
      rawRow: row,
    }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);

  const total = cleanLeaves.reduce((acc, item) => acc + item.value, 0);
  const topItem = cleanLeaves[0];
  const topLabel = topItem ? topItem.name : '-';
  const topSharePct =
    topItem && total > 0 ? Number(((topItem.value / total) * 100).toFixed(1)) : 0;

  const leavesWithShare: TreemapLeaf[] = cleanLeaves.map((item) => ({
    ...item,
    sharePct: total > 0 ? Number(((item.value / total) * 100).toFixed(1)) : 0,
  }));

  const distinctGroups = labelKey
    ? new Set(leavesWithShare.map((l) => l.group).filter(Boolean)).size
    : 0;
  const shouldGroup = Boolean(labelKey && distinctGroups > 1 && distinctGroups < leavesWithShare.length);

  if (shouldGroup) {
    const groupMap = new Map<string, TreemapLeaf[]>();
    for (const leaf of leavesWithShare) {
      const g = leaf.group || '其他';
      const arr = groupMap.get(g);
      if (arr) arr.push(leaf);
      else groupMap.set(g, [leaf]);
    }
    const nodes: TreemapGroupNode[] = Array.from(groupMap.entries())
      .map(([groupName, children]) => ({
        name: groupName,
        children,
      }))
      .sort((a, b) => {
        const sumA = (a.children || []).reduce((s, c) => s + c.value, 0);
        const sumB = (b.children || []).reduce((s, c) => s + c.value, 0);
        return sumB - sumA;
      });
    return { nodes, total: Number(total.toFixed(2)), grouped: true, topLabel, topSharePct };
  }

  return {
    nodes: leavesWithShare,
    total: Number(total.toFixed(2)),
    grouped: false,
    topLabel,
    topSharePct,
  };
}

export interface TornadoRow {
  label: string;
  low: number;
  high: number;
  swing: number;
  leftPct: number;
  leftWidthPct: number;
  rightWidthPct: number;
  rawRow: Record<string, string | number>;
}

export interface TornadoAnalysis {
  rows: TornadoRow[];
  baseline: number;
  baselinePct: number;
  min: number;
  max: number;
  lowName: string;
  highName: string;
  unit?: string;
}

/** 龙卷风敏感性/正反偏差图：按总波动幅度降序排列，围绕基准线左右双向展开 */
export function buildTornadoRows(
  data: Record<string, string | number>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): TornadoAnalysis {
  if (data.length === 0 || series.length === 0) {
    return {
      rows: [],
      baseline: 0,
      baselinePct: 50,
      min: -10,
      max: 10,
      lowName: '负向/低位',
      highName: '正向/高位',
      unit: thresholds?.unit,
    };
  }

  const firstKey = series[0].dataKey;
  const secondKey = series[1]?.dataKey;
  const rawPairs = data.map((row) => {
    const v1 = Number(row[firstKey]) || 0;
    const v2 = secondKey ? Number(row[secondKey]) || 0 : undefined;
    return {
      label: String(row[xKey] ?? '-'),
      v1,
      v2,
      rawRow: row,
    };
  });

  let baseline = thresholds?.target;
  if (baseline === undefined) {
    if (secondKey) {
      const allNums = rawPairs.flatMap((p) => [p.v1, p.v2 ?? 0]);
      const hasNeg = allNums.some((v) => v < 0);
      const hasPos = allNums.some((v) => v > 0);
      if (hasNeg && hasPos) {
        baseline = 0;
      } else {
        const mids = rawPairs.map((p) => (p.v1 + (p.v2 ?? p.v1)) / 2);
        baseline = mids.reduce((a, b) => a + b, 0) / (mids.length || 1);
      }
    } else {
      baseline = 0;
    }
  }
  baseline = Number(baseline.toFixed(2));

  const items = rawPairs
    .map((p) => {
      const low = p.v2 !== undefined ? Math.min(p.v1, p.v2) : Math.min(baseline, p.v1);
      const high = p.v2 !== undefined ? Math.max(p.v1, p.v2) : Math.max(baseline, p.v1);
      const swing = Number(
        Math.max(high - low, Math.abs(high - baseline), Math.abs(baseline - low)).toFixed(2),
      );
      return {
        label: p.label,
        low,
        high,
        swing,
        rawRow: p.rawRow,
      };
    })
    .sort((a, b) => b.swing - a.swing);

  const allVals = items.flatMap((i) => [i.low, i.high, baseline]);
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const pad = (rawMax - rawMin) * 0.08 || 1;
  const min = thresholds?.min ?? Number((rawMin - pad).toFixed(2));
  const max = thresholds?.max ?? Number((rawMax + pad).toFixed(2));
  const span = max - min || 1;
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - min) / span) * 100));
  const baselinePct = Number(toPct(baseline).toFixed(2));

  const rows: TornadoRow[] = items.map((item) => {
    const lowPct = toPct(Math.min(item.low, baseline));
    const highPct = toPct(Math.max(item.high, baseline));
    return {
      ...item,
      leftPct: Number(lowPct.toFixed(2)),
      leftWidthPct: Number(Math.max(0, baselinePct - lowPct).toFixed(2)),
      rightWidthPct: Number(Math.max(0, highPct - baselinePct).toFixed(2)),
    };
  });

  return {
    rows,
    baseline,
    baselinePct,
    min,
    max,
    lowName: secondKey ? series[0].name : '负向影响',
    highName: secondKey ? series[1].name : '正向影响',
    unit: thresholds?.unit,
  };
}

export interface VsmStep {
  label: string;
  owner?: string;
  va: number;
  nva: number;
  wip?: number;
  leadTime: number;
  pcePct: number;
  rawRow: Record<string, string | number>;
}

export interface VsmAnalysis {
  steps: VsmStep[];
  totalVa: number;
  totalNva: number;
  totalLeadTime: number;
  totalWip: number;
  pcePct: number;
  bottleneckStep: string;
  bottleneckNva: number;
  unit: string;
}

/** 精益价值流（VSM）：计算工序增值时间 VA、非增值等待 NVA、WIP 与流程周期效率 PCE */
export function buildVsmAnalysis(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): VsmAnalysis {
  const vaKey = series[0]?.dataKey ?? '';
  const nvaKey = series[1]?.dataKey;
  const wipKey = series[2]?.dataKey;
  const unit = thresholds?.unit || '';

  let totalVa = 0;
  let totalNva = 0;
  let totalWip = 0;
  let bottleneckStep = '-';
  let bottleneckMaxWait = -1;

  const steps: VsmStep[] = data.map((row, idx) => {
    const va = Math.max(0, Number(row[vaKey]) || 0);
    const nva = nvaKey ? Math.max(0, Number(row[nvaKey]) || 0) : 0;
    const wip = wipKey ? Math.max(0, Number(row[wipKey]) || 0) : undefined;
    const leadTime = Number((va + nva).toFixed(2));
    const pcePct = leadTime > 0 ? Number(((va / leadTime) * 100).toFixed(1)) : 0;
    const label = String(row[xKey] ?? `工序 ${idx + 1}`);

    totalVa += va;
    totalNva += nva;
    if (wip !== undefined) totalWip += wip;

    const waitScore = nvaKey ? nva : leadTime;
    if (waitScore > bottleneckMaxWait) {
      bottleneckMaxWait = waitScore;
      bottleneckStep = label;
    }

    return {
      label,
      owner: labelKey && row[labelKey] !== undefined ? String(row[labelKey]) : undefined,
      va: Number(va.toFixed(2)),
      nva: Number(nva.toFixed(2)),
      wip,
      leadTime,
      pcePct,
      rawRow: row,
    };
  });

  const totalLeadTime = Number((totalVa + totalNva).toFixed(2));
  const pcePct = totalLeadTime > 0 ? Number(((totalVa / totalLeadTime) * 100).toFixed(1)) : 0;

  return {
    steps,
    totalVa: Number(totalVa.toFixed(2)),
    totalNva: Number(totalNva.toFixed(2)),
    totalLeadTime,
    totalWip: Number(totalWip.toFixed(2)),
    pcePct,
    bottleneckStep,
    bottleneckNva: bottleneckMaxWait >= 0 ? Number(bottleneckMaxWait.toFixed(2)) : 0,
    unit,
  };
}

export type AndonStatus = 'good' | 'warn' | 'critical' | 'idle';

export interface AndonTile {
  label: string;
  statusText: string;
  status: AndonStatus;
  value: number;
  secondaryValue?: number;
  unit?: string;
  rawRow: Record<string, string | number>;
}

export interface AndonSummary {
  tiles: AndonTile[];
  counts: Record<AndonStatus, number>;
  metricName: string;
  secondaryName?: string;
}

const ANDON_CRITICAL_RE = /(停机|故障|报警|异常|红|超时|延误|缺料|停线|down|stop|error|fault|fail|critical|red|alert)/i;
const ANDON_WARN_RE = /(预警|换型|调试|待料|点检|黄|偏低|关注|慢|warn|setup|changeover|hold|amber|yellow|slow)/i;
const ANDON_GOOD_RE = /(运行|正常|生产|达标|绿|通过|良好|在制|run|running|ok|good|normal|pass|green|active)/i;
const ANDON_IDLE_RE = /(计划|休班|待机|离线|灰|闲置|空闲|idle|off|offline|standby|gray|grey|plan)/i;

/** 安灯/设备状态矩阵：优先按文本状态归类，缺失时按阈值对比数值自动判定状态 */
export function buildAndonTiles(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
): AndonSummary {
  const valKey = series[0]?.dataKey ?? '';
  const secKey = series[1]?.dataKey;
  const counts: Record<AndonStatus, number> = { good: 0, warn: 0, critical: 0, idle: 0 };

  const tiles: AndonTile[] = data.map((row, idx) => {
    const label = String(row[xKey] ?? `机台 ${idx + 1}`);
    const value = Number(row[valKey]) || 0;
    const secondaryValue = secKey ? Number(row[secKey]) || 0 : undefined;
    const rawText = labelKey && row[labelKey] !== undefined ? String(row[labelKey]).trim() : '';

    let status: AndonStatus = 'good';
    let statusText = rawText;

    if (rawText) {
      if (ANDON_CRITICAL_RE.test(rawText)) status = 'critical';
      else if (ANDON_WARN_RE.test(rawText)) status = 'warn';
      else if (ANDON_IDLE_RE.test(rawText)) status = 'idle';
      else if (ANDON_GOOD_RE.test(rawText)) status = 'good';
      else if (thresholds?.target !== undefined && thresholds.target > 0) {
        status =
          value >= thresholds.target
            ? 'good'
            : value >= thresholds.target * 0.85
              ? 'warn'
              : 'critical';
      }
    } else if (thresholds?.target !== undefined && thresholds.target > 0) {
      if (value >= thresholds.target) {
        status = 'good';
        statusText = '达标';
      } else if (value >= thresholds.target * 0.85) {
        status = 'warn';
        statusText = '预警';
      } else {
        status = 'critical';
        statusText = '偏低异常';
      }
    } else {
      statusText = '正常';
    }

    counts[status]++;
    return {
      label,
      statusText: statusText || (status === 'good' ? '正常' : status === 'warn' ? '预警' : '异常'),
      status,
      value,
      secondaryValue,
      unit: thresholds?.unit,
      rawRow: row,
    };
  });

  return {
    tiles,
    counts,
    metricName: series[0]?.name || valKey || '指标',
    secondaryName: series[1]?.name,
  };
}

export interface SankeyNodeLayout {
  id: string;
  layer: number;
  value: number;
  x: number;
  y: number;
  height: number;
  color: string;
}

export interface SankeyLinkLayout {
  source: string;
  target: string;
  value: number;
  shareOfTotalPct: number;
  sy0: number;
  sy1: number;
  ty0: number;
  ty1: number;
  sx: number;
  tx: number;
  color: string;
  rawRow: Record<string, string | number>;
}

export interface SankeyGraph {
  nodes: SankeyNodeLayout[];
  links: SankeyLinkLayout[];
  width: number;
  height: number;
  nodeWidth: number;
  totalFlow: number;
  layerCount: number;
}

const SANKEY_NODE_COLORS = ['#2563EB', '#0EA5E9', '#16A34A', '#D97706', '#6366F1', '#0D9488'];

/** 桑基图：基于平铺边表 (xKey=源节点, labelKey=目标节点, series[0]=流量) 自动分层并生成 SVG 拓扑坐标 */
export function buildSankeyGraph(
  data: Record<string, string | number>[],
  xKey: string,
  labelKey: string | undefined,
  valueKey: string,
): SankeyGraph {
  const width = 760;
  const height = 310;
  const nodeWidth = 16;
  const padX = 24;
  const padY = 18;

  if (data.length === 0 || !valueKey) {
    return { nodes: [], links: [], width, height, nodeWidth, totalFlow: 0, layerCount: 0 };
  }

  const sampleKeys = Object.keys(data[0]);
  const targetKey =
    labelKey ||
    sampleKeys.find((k) => k !== xKey && k !== valueKey && /(target|to|dest|去向|目标|下级)/i.test(k)) ||
    sampleKeys.find((k) => k !== xKey && k !== valueKey && typeof data[0][k] === 'string');

  if (!targetKey) {
    return { nodes: [], links: [], width, height, nodeWidth, totalFlow: 0, layerCount: 0 };
  }

  const mergedEdges = new Map<
    string,
    { source: string; target: string; value: number; rawRow: Record<string, string | number> }
  >();
  const nodeIds: string[] = [];
  const addNode = (id: string) => {
    if (!nodeIds.includes(id)) nodeIds.push(id);
  };

  for (const row of data) {
    const source = String(row[xKey] ?? '').trim();
    const target = String(row[targetKey] ?? '').trim();
    const val = Number(row[valueKey]) || 0;
    if (!source || !target || source === target || val <= 0) continue;
    addNode(source);
    addNode(target);
    const edgeKey = `${source}\u0000${target}`;
    const existing = mergedEdges.get(edgeKey);
    if (existing) existing.value += val;
    else mergedEdges.set(edgeKey, { source, target, value: val, rawRow: row });
  }

  const edges = Array.from(mergedEdges.values());
  if (edges.length === 0) {
    return { nodes: [], links: [], width, height, nodeWidth, totalFlow: 0, layerCount: 0 };
  }

  // 计算拓扑层级（通过限定最大迭代次数防止偶然环路死循环）
  const layerMap = new Map<string, number>();
  for (const id of nodeIds) layerMap.set(id, 0);
  const maxIter = nodeIds.length;
  for (let iter = 0; iter < maxIter; iter++) {
    let changed = false;
    for (const e of edges) {
      const sLayer = layerMap.get(e.source) ?? 0;
      const tLayer = layerMap.get(e.target) ?? 0;
      if (tLayer <= sLayer && sLayer + 1 < nodeIds.length) {
        layerMap.set(e.target, sLayer + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const inSum = new Map<string, number>();
  const outSum = new Map<string, number>();
  for (const e of edges) {
    outSum.set(e.source, (outSum.get(e.source) ?? 0) + e.value);
    inSum.set(e.target, (inSum.get(e.target) ?? 0) + e.value);
  }
  const nodeValue = (id: string) => Math.max(inSum.get(id) ?? 0, outSum.get(id) ?? 0);

  const layersMap = new Map<number, string[]>();
  for (const id of nodeIds) {
    const l = layerMap.get(id) ?? 0;
    const arr = layersMap.get(l);
    if (arr) arr.push(id);
    else layersMap.set(l, [id]);
  }
  const sortedLayerNums = Array.from(layersMap.keys()).sort((a, b) => a - b);
  const layerCount = sortedLayerNums.length;

  // 计算每个节点的总入/出流量并确定全局纵向比例尺
  let maxLayerVal = 0;
  let maxLayerNodes = 1;
  for (const l of sortedLayerNums) {
    const ids = layersMap.get(l) || [];
    ids.sort((a, b) => nodeValue(b) - nodeValue(a));
    const sum = ids.reduce((acc, id) => acc + nodeValue(id), 0);
    if (sum > maxLayerVal) maxLayerVal = sum;
    if (ids.length > maxLayerNodes) maxLayerNodes = ids.length;
  }

  const nodeGap = 14;
  const usableH = Math.max(80, height - padY * 2 - Math.max(0, maxLayerNodes - 1) * nodeGap);
  const scaleY = maxLayerVal > 0 ? usableH / maxLayerVal : 1;

  const nodeLayoutMap = new Map<string, SankeyNodeLayout>();
  const xSpan = Math.max(1, width - padX * 2 - nodeWidth);

  sortedLayerNums.forEach((lNum, lIdx) => {
    const ids = layersMap.get(lNum) || [];
    const x = layerCount <= 1 ? padX : padX + (lIdx / (layerCount - 1)) * xSpan;
    const totalLayerH =
      ids.reduce((acc, id) => acc + Math.max(8, nodeValue(id) * scaleY), 0) +
      Math.max(0, ids.length - 1) * nodeGap;
    let curY = Math.max(padY, (height - totalLayerH) / 2);

    ids.forEach((id, nIdx) => {
      const val = nodeValue(id);
      const h = Math.max(8, val * scaleY);
      const isRisk = /(废品|报废|损耗|异常|返工|scrap|waste|loss|defect|reject)/i.test(id);
      const color = isRisk
        ? '#DC2626'
        : SANKEY_NODE_COLORS[(lIdx * 2 + nIdx) % SANKEY_NODE_COLORS.length];
      nodeLayoutMap.set(id, {
        id,
        layer: lIdx,
        value: Number(val.toFixed(2)),
        x: Number(x.toFixed(1)),
        y: Number(curY.toFixed(1)),
        height: Number(h.toFixed(1)),
        color,
      });
      curY += h + nodeGap;
    });
  });

  // 按源/目标节点当前堆叠偏移量分配贝塞尔带起点与终点
  const srcOffsets = new Map<string, number>();
  const tgtOffsets = new Map<string, number>();
  const totalFlow = sortedLayerNums[0] !== undefined
    ? (layersMap.get(sortedLayerNums[0]) || []).reduce((acc, id) => acc + (outSum.get(id) ?? 0), 0)
    : edges.reduce((acc, e) => acc + e.value, 0);

  const sortedEdges = [...edges].sort((a, b) => {
    const ay = nodeLayoutMap.get(a.source)?.y ?? 0;
    const by = nodeLayoutMap.get(b.source)?.y ?? 0;
    if (ay !== by) return ay - by;
    return (nodeLayoutMap.get(a.target)?.y ?? 0) - (nodeLayoutMap.get(b.target)?.y ?? 0);
  });

  const links: SankeyLinkLayout[] = [];
  for (const e of sortedEdges) {
    const sNode = nodeLayoutMap.get(e.source);
    const tNode = nodeLayoutMap.get(e.target);
    if (!sNode || !tNode) continue;
    const sTotal = outSum.get(e.source) || sNode.value || 1;
    const tTotal = inSum.get(e.target) || tNode.value || 1;
    const sBand = (e.value / sTotal) * sNode.height;
    const tBand = (e.value / tTotal) * tNode.height;

    const sOff = srcOffsets.get(e.source) ?? 0;
    const tOff = tgtOffsets.get(e.target) ?? 0;
    srcOffsets.set(e.source, sOff + sBand);
    tgtOffsets.set(e.target, tOff + tBand);

    links.push({
      source: e.source,
      target: e.target,
      value: Number(e.value.toFixed(2)),
      shareOfTotalPct: totalFlow > 0 ? Number(((e.value / totalFlow) * 100).toFixed(1)) : 0,
      sy0: Number((sNode.y + sOff).toFixed(1)),
      sy1: Number((sNode.y + sOff + sBand).toFixed(1)),
      ty0: Number((tNode.y + tOff).toFixed(1)),
      ty1: Number((tNode.y + tOff + tBand).toFixed(1)),
      sx: Number((sNode.x + nodeWidth).toFixed(1)),
      tx: Number(tNode.x.toFixed(1)),
      color: tNode.color === '#DC2626' ? '#DC2626' : sNode.color,
      rawRow: e.rawRow,
    });
  }

  return {
    nodes: Array.from(nodeLayoutMap.values()),
    links,
    width,
    height,
    nodeWidth,
    totalFlow: Number(totalFlow.toFixed(2)),
    layerCount,
  };
}


