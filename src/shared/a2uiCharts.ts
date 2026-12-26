/**
 * A2UI 专业制造运营与精益分析图表数据计算层（Typed Wrapper）。
 *
 * 所有计算委托自 `src/shared/a2uiStatsCore.js`，与 G-UI 沙箱运行态
 * （`src/shared/desktopWidgetRuntime.ts`）共享同一份确定性统计引擎，杜绝口径漂移。
 */
import type {
  A2UIChartAnalysis,
  A2UIChartMeta,
  A2UIChartSeries,
  A2UIChartThresholds,
  A2UIChartType,
  A2UIManufacturingPreset,
} from './types.ts';
import { createA2UIStatsEngine } from './a2uiStatsCore.js';

const engine = createA2UIStatsEngine();

export const A2UI_STATS_METHOD_VERSION: string = engine.METHOD_VERSION;

export const A2UI_CHART_TYPE_ALIASES: Record<string, A2UIChartType> =
  engine.CHART_TYPE_ALIASES as Record<string, A2UIChartType>;

export interface ResolvedChartSpec {
  chartType: A2UIChartType;
  preset?: A2UIManufacturingPreset | string;
  presetStatus?: 'ok' | 'unknown_preset';
  presetWarning?: string;
}

export function toFiniteNumber(raw: unknown): number | null {
  return engine.toFiniteNumber(raw) as number | null;
}

/** 工具和正文走同一套字段选择。横条只画一列，不能按列序猜测时长或次数。 */
export function chartFields(raw: Record<string, unknown>, data: Record<string, unknown>[],
  spec: ResolvedChartSpec, palette: readonly string[]) {
  const keys = Object.keys(data[0]);
  const timeline = spec.chartType === 'gantt' || spec.preset === 'state_timeline';
  const sample = data.slice(0, 20);
  const value = (k: string) => sample.find(r => r[k] != null && r[k] !== '')?.[k];
  const numeric = (k: string) => toFiniteNumber(value(k)) !== null || (timeline && isGanttTimeString(value(k)));
  const simple = !spec.preset && (spec.chartType === 'line' || spec.chartType === 'horizontal_bar');
  const dimensions = simple && !raw.xKey ? keys.filter(k => typeof value(k) === 'string' && !numeric(k)) : [];
  const xKey = typeof raw.xKey === 'string' && keys.includes(raw.xKey)
    ? raw.xKey : dimensions.length === 1 ? dimensions[0] : keys[0];
  const supplied = Array.isArray(raw.series) ? raw.series.filter(s => s && typeof s === 'object' && s.dataKey) : [];
  const fields = supplied.length ? supplied : keys.filter(k => k !== xKey && numeric(k)).slice(0, 6).map(dataKey => ({ dataKey }));
  const series = fields.map((s, i) => ({
    dataKey: String(s.dataKey), name: String(s.name || s.dataKey),
    color: typeof s.color === 'string' ? s.color : palette[i % palette.length],
  }));
  let problem = '';
  if (simple && ((raw.xKey && raw.xKey !== xKey) || dimensions.length > 1 || series.some(s => !keys.includes(s.dataKey)))) {
    problem = '请核对横轴和指标是否对应数据列。';
  } else if (spec.chartType === 'horizontal_bar' && !supplied.length && series.length > 1) {
    problem = '请选择横条图要比较的指标：' + series.map(s => s.name).join('、');
  }
  return { xKey, series, isTimelineChart: timeline, problem };
}

export function normalizeA2UIChartType(raw: unknown): A2UIChartType {
  return engine.normalizeA2UIChartType(raw) as A2UIChartType;
}

export function resolveA2UIChartSpec(raw: unknown): ResolvedChartSpec {
  return engine.resolveA2UIChartSpec(raw) as ResolvedChartSpec;
}

export function parseA2UIChartThresholds(raw: unknown): A2UIChartThresholds | undefined {
  return engine.parseA2UIChartThresholds(raw) as A2UIChartThresholds | undefined;
}

export function parseA2UIChartMeta(raw: unknown): A2UIChartMeta | undefined {
  return engine.parseA2UIChartMeta(raw) as A2UIChartMeta | undefined;
}

// ─────────────────────────── 1. Pareto ───────────────────────────
export interface ParetoRow {
  label: string;
  value: number;
  sharePct: number;
  cumPct: number;
  rawRow: Record<string, unknown>;
}

export function buildParetoRows(
  data: Record<string, unknown>[],
  labelKey: string,
  valueKey: string
): ParetoRow[] {
  return engine.buildParetoRows(data, labelKey, valueKey) as ParetoRow[];
}

// ─────────────────────────── 2. Waterfall ───────────────────────────
export type WaterfallKind = 'start' | 'positive' | 'negative' | 'total';

export interface WaterfallRow {
  label: string;
  base: number;
  magnitude: number;
  delta: number;
  runningTotal: number;
  kind: WaterfallKind;
  rawRow: Record<string, unknown>;
}

export function buildWaterfallRows(
  data: Record<string, unknown>[],
  labelKey: string,
  valueKey: string
): { rows: WaterfallRow[]; netTotal: number } {
  return engine.buildWaterfallRows(data, labelKey, valueKey) as {
    rows: WaterfallRow[];
    netTotal: number;
  };
}

// ─────────────────────────── 3. SPC Control ───────────────────────────
export interface SpcPoint {
  label: string;
  value: number;
  sourceIndex?: number;
  outOfControl: boolean;
  runRule7: boolean;
  rawRow: Record<string, unknown>;
}

export interface SpcAnalysis {
  cl: number;
  ucl: number;
  lcl: number;
  mean: number | null;
  sigma: number;
  zeroVariance: boolean;
  outOfControlCount: number;
  runRule7Count: number;
  totalCount: number;
  validCount: number;
  excludedCount: number;
  displayedCount: number;
  truncatedForDisplay: boolean;
  limitSource: 'explicit_control' | 'auto_3sigma' | 'none';
  enabledRules: string[];
  status: 'ok' | 'insufficient_data' | 'zero_variance' | 'empty';
  notes: string[];
  methodVersion: string;
  points: SpcPoint[];
}

export function analyzeSpcSeries(
  data: Record<string, unknown>[],
  labelKey: string,
  valueKey: string,
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta,
  precomputed?: A2UIChartAnalysis
): SpcAnalysis {
  return engine.analyzeSpcSeries(
    data,
    labelKey,
    valueKey,
    thresholds,
    meta,
    precomputed
  ) as SpcAnalysis;
}

export function downsampleSpcDataForDisplay(
  rawData: Record<string, unknown>[],
  labelKey: string,
  valueKey: string,
  spcAnalysis?: SpcAnalysis,
  maxDisplayRows = 200
): Record<string, unknown>[] {
  return engine.downsampleSpcDataForDisplay(
    rawData,
    labelKey,
    valueKey,
    spcAnalysis,
    maxDisplayRows
  ) as Record<string, unknown>[];
}

// ─────────────────────────── 4. Heatmap ───────────────────────────
export interface HeatmapMatrix {
  rowLabels: string[];
  colLabels: string[];
  cells: (number | null)[][];
  min: number;
  max: number;
  rowField: string;
  colField: string;
  isCorrelation?: boolean;
}

export function buildHeatmapMatrix(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[]
): HeatmapMatrix {
  return engine.buildHeatmapMatrix(data, xKey, labelKey, series) as HeatmapMatrix;
}

// ─────────────────────────── 5. Gauge / Bullet ───────────────────────────
export interface GaugeItem {
  label: string;
  value: number;
  target?: number;
  min: number;
  max: number;
  unit?: string;
  pct: number;
  targetPct?: number;
  status: 'good' | 'warn' | 'critical';
  rawRow: Record<string, unknown>;
}

export function buildGaugeItems(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): GaugeItem[] {
  return engine.buildGaugeItems(data, xKey, labelKey, series, thresholds) as GaugeItem[];
}

// ─────────────────────────── 6. Yamazumi ───────────────────────────
export interface YamazumiAnalysis {
  stations: { label: string; total: number; overTakt: boolean }[];
  bottleneckStation: string;
  bottleneckValue: number;
  lineBalanceRate: number;
  taktTime?: number;
  overTaktCount: number;
}

export function buildYamazumiData(
  data: Record<string, unknown>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): YamazumiAnalysis {
  return engine.buildYamazumiData(data, xKey, series, thresholds) as YamazumiAnalysis;
}

// ─────────────────────────── 7. Histogram & Process Capability ───────────────────────────
export interface HistogramBin {
  label: string;
  lower: number;
  upper: number;
  midpoint: number;
  count: number;
  outOfSpec: boolean;
}

export interface HistogramAnalysis {
  isPreBinned: boolean;
  bins: HistogramBin[];
  sampleCount: number;
  totalCount: number;
  validCount: number;
  excludedCount: number;
  displayedCount: number;
  mean?: number;
  sigma?: number;
  cp?: number;
  cpk?: number;
  cpu?: number;
  cpl?: number;
  lsl?: number;
  usl?: number;
  lcl?: number;
  ucl?: number;
  target?: number;
  limitSource: 'explicit_spec' | 'none';
  capabilityStatus:
    | 'two_sided'
    | 'one_sided_upper'
    | 'one_sided_lower'
    | 'invalid_spec'
    | 'unavailable_pre_binned'
    | 'unavailable_missing_spec'
    | 'unavailable_zero_variance'
    | 'unavailable_insufficient_samples'
    | 'unavailable_empty';
  status: 'ok' | 'insufficient_data' | 'zero_variance' | 'empty';
  notes: string[];
  methodVersion: string;
  lslBinLabel?: string;
  uslBinLabel?: string;
  targetBinLabel?: string;
  valueLabel: string;
}

export function buildHistogramAnalysis(
  data: Record<string, unknown>[],
  xKey: string,
  valueKey: string,
  seriesName: string,
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta,
  precomputed?: A2UIChartAnalysis
): HistogramAnalysis {
  return engine.buildHistogramAnalysis(
    data,
    xKey,
    valueKey,
    seriesName,
    thresholds,
    meta,
    precomputed
  ) as HistogramAnalysis;
}

// ─────────────────────────── 8. Dumbbell ───────────────────────────
export interface DumbbellRow {
  label: string;
  before: number;
  after: number;
  delta: number;
  deltaPct: number | null;
  beforePct: number;
  afterPct: number;
  rawRow: Record<string, unknown>;
}

export function buildDumbbellRows(
  data: Record<string, unknown>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): {
  rows: DumbbellRow[];
  min: number;
  max: number;
  beforeName: string;
  afterName: string;
  unit?: string;
} {
  return engine.buildDumbbellRows(data, xKey, series, thresholds) as {
    rows: DumbbellRow[];
    min: number;
    max: number;
    beforeName: string;
    afterName: string;
    unit?: string;
  };
}

// ─────────────────────────── 9. Boxplot ───────────────────────────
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
  rawRow: Record<string, unknown>;
}

export function buildBoxplotGroups(
  data: Record<string, unknown>[],
  xKey: string,
  series: A2UIChartSeries[],
  precomputed?: A2UIChartAnalysis
): {
  groups: BoxplotGroup[];
  globalMin: number;
  globalMax: number;
  totalCount: number;
  validCount: number;
  excludedCount: number;
} {
  return engine.buildBoxplotGroups(data, xKey, series, precomputed) as {
    groups: BoxplotGroup[];
    globalMin: number;
    globalMax: number;
    totalCount: number;
    validCount: number;
    excludedCount: number;
  };
}

// ─────────────────────────── 10. Quadrant ───────────────────────────
export interface QuadrantPoint {
  x: number;
  y: number;
  label: string;
  quadrant: 'q1' | 'q2' | 'q3' | 'q4';
  quadrantName: string;
  rawRow: Record<string, unknown>;
}

export interface QuadrantAnalysis {
  xMid: number;
  yMid: number;
  points: QuadrantPoint[];
  counts: { q1: number; q2: number; q3: number; q4: number };
  excludedCount: number;
}

export function analyzeQuadrantData(
  data: Record<string, unknown>[],
  xKey: string,
  yKey: string,
  labelKey?: string,
  thresholds?: A2UIChartThresholds
): QuadrantAnalysis {
  return engine.analyzeQuadrantData(data, xKey, yKey, labelKey, thresholds) as QuadrantAnalysis;
}

// ─────────────────────────── 11. Gantt ───────────────────────────
export interface GanttBar {
  label: string;
  group?: string;
  startVal: number;
  endVal: number;
  startPct: number;
  widthPct: number;
  startDisplay: string;
  endDisplay: string;
  durationDisplay: string;
  rawRow: Record<string, unknown>;
}

export interface GanttAnalysis {
  mode: 'number' | 'time';
  minVal: number;
  maxVal: number;
  minDisplay: string;
  maxDisplay: string;
  targetPct?: number;
  targetDisplay?: string;
  bars: GanttBar[];
}

export function isGanttTimeString(raw: unknown): boolean {
  return Boolean(engine.isGanttTimeString(raw));
}

export function buildGanttBars(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): GanttAnalysis {
  return engine.buildGanttBars(data, xKey, labelKey, series, thresholds) as GanttAnalysis;
}

// ─────────────────────────── 12. Treemap ───────────────────────────
export interface TreemapLeaf {
  name: string;
  value: number;
  group?: string;
  sharePct: number;
  [key: string]: unknown;
}

export interface TreemapGroupNode {
  name: string;
  value: number;
  sharePct: number;
  children?: TreemapLeaf[];
  [key: string]: unknown;
}

export interface TreemapAnalysis {
  grouped: boolean;
  total: number;
  topLabel: string;
  topSharePct: number;
  nodes: TreemapGroupNode[];
}

export function buildTreemapNodes(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  valueKey: string
): TreemapAnalysis {
  return engine.buildTreemapNodes(data, xKey, labelKey, valueKey) as TreemapAnalysis;
}

// ─────────────────────────── 13. Tornado ───────────────────────────
export interface TornadoRow {
  label: string;
  low: number;
  high: number;
  swing: number;
  leftPct: number;
  leftWidthPct: number;
  rightWidthPct: number;
  rawRow: Record<string, unknown>;
}

export interface TornadoAnalysis {
  baseline: number;
  baselinePct: number;
  min: number;
  max: number;
  lowName: string;
  highName: string;
  unit?: string;
  rows: TornadoRow[];
}

export function buildTornadoRows(
  data: Record<string, unknown>[],
  labelKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): TornadoAnalysis {
  return engine.buildTornadoRows(data, labelKey, series, thresholds) as TornadoAnalysis;
}

// ─────────────────────────── 14. VSM ───────────────────────────
export interface VsmStep {
  label: string;
  owner?: string;
  va: number;
  nva: number;
  wip?: number;
  leadTime: number;
  pcePct: number;
  rawRow: Record<string, unknown>;
}

export interface VsmAnalysis {
  totalVa: number;
  totalNva: number;
  totalLeadTime: number;
  totalWip: number;
  pcePct: number;
  bottleneckStep: string;
  unit: string;
  steps: VsmStep[];
}

export function buildVsmAnalysis(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): VsmAnalysis {
  return engine.buildVsmAnalysis(data, xKey, labelKey, series, thresholds) as VsmAnalysis;
}

// ─────────────────────────── 15. Andon ───────────────────────────
export type AndonStatus = 'good' | 'warn' | 'critical' | 'idle';

export interface AndonTile {
  label: string;
  status: AndonStatus;
  statusText: string;
  value: number;
  secondaryValue?: number;
  unit?: string;
  rawRow: Record<string, unknown>;
}

export interface AndonSummary {
  tiles: AndonTile[];
  counts: { good: number; warn: number; critical: number; idle: number };
  metricName: string;
  secondaryName?: string;
}

export function buildAndonTiles(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds
): AndonSummary {
  return engine.buildAndonTiles(data, xKey, labelKey, series, thresholds) as AndonSummary;
}

// ─────────────────────────── 16. Sankey ───────────────────────────
export interface SankeyNodeLayout {
  id: string;
  layer: number;
  x: number;
  y: number;
  height: number;
  value: number;
  color: string;
}

export interface SankeyLinkLayout {
  source: string;
  target: string;
  value: number;
  shareOfTotalPct: number;
  sx: number;
  tx: number;
  sy0: number;
  sy1: number;
  ty0: number;
  ty1: number;
  color: string;
}

export interface SankeyGraph {
  nodes: SankeyNodeLayout[];
  links: SankeyLinkLayout[];
  totalFlow: number;
  layerCount: number;
  width: number;
  height: number;
  nodeWidth: number;
}

export function buildSankeyGraph(
  data: Record<string, unknown>[],
  sourceKey: string,
  targetKey: string | undefined,
  valueKey: string
): SankeyGraph {
  return engine.buildSankeyGraph(data, sourceKey, targetKey, valueKey) as SankeyGraph;
}

// ═══════════════════════════════════════════════════════════════════════════
// 5 大制造语义分析预设（Issue #102）
// ═══════════════════════════════════════════════════════════════════════════

export interface EnergyFlowAnalysis {
  preset: 'energy_flow';
  methodVersion: string;
  unit: string;
  energyType?: string;
  energyBasis: string;
  conversionBasis?: string;
  source?: string;
  coverage?: string;
  totalInput: number;
  allocatedOutput: number;
  explicitLoss: number;
  unbalancedResidual: number;
  unbalancedPct: number;
  mixedUnits: boolean;
  flags: string[];
  notes: string[];
  graph: SankeyGraph;
  excludedCount: number;
}

export function analyzeEnergyFlow(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta
): EnergyFlowAnalysis {
  return engine.analyzeEnergyFlow(data, xKey, labelKey, series, thresholds, meta) as EnergyFlowAnalysis;
}

export const productionPair: (keys: string[]) => string[] | null = engine.productionPair;
export const productionGap: (rows: Record<string, unknown>[], xKey: string, keys: string[], unit?: string) => string = engine.productionGap;

export interface ProductionAttainmentPoint {
  bucket: string;
  plan: number | null;
  actual: number | null;
  cumPlan: number;
  cumActual: number | null;
  variance: number | null;
  cumVariance: number | null;
  attainmentPct: number | null;
  cumAttainmentPct: number | null;
  isObserved: boolean;
  isConfirmedZero: boolean;
  isUnreported: boolean;
  isAfterCutoff: boolean;
  shift?: string;
  planVersion?: string;
}

export interface ProductionAttainmentAnalysis {
  preset: 'production_attainment';
  methodVersion: string;
  unit: string;
  planName: string;
  actualName: string;
  planVersion?: string;
  actualBasis: string;
  timezone?: string;
  source?: string;
  coverage?: string;
  asOf?: string;
  latestObservedBucket?: string;
  latestObservedIndex: number;
  observedPlanTotal: number;
  observedActualTotal: number;
  fullWindowPlanTotal: number;
  variance: number | null;
  attainmentPct: number | null;
  planZeroUnavailable: boolean;
  unreportedCount: number;
  confirmedZeroCount: number;
  points: ProductionAttainmentPoint[];
  notes: string[];
}

export function analyzeProductionAttainment(
  data: Record<string, unknown>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta
): ProductionAttainmentAnalysis {
  return engine.analyzeProductionAttainment(data, xKey, series, thresholds, meta) as ProductionAttainmentAnalysis;
}

export interface ResourceLoadBucket {
  label: string;
  load: number | null;
  capacity: number | null;
  overload: number;
  utilizationPct: number | null;
  status: 'normal' | 'overloaded' | 'zero_capacity' | 'missing_capacity' | 'planned_downtime';
  isPlannedDowntime: boolean;
  chartRow: Record<string, string | number | null>;
}

export interface ResourceLoadAnalysis {
  preset: 'resource_load';
  methodVersion: string;
  unit: string;
  source?: string;
  coverage?: string;
  capacityBasis?: string;
  loadSeries: A2UIChartSeries[];
  capacityKey: string;
  totalLoad: number;
  totalCapacity: number;
  overallUtilizationPct: number | null;
  totalOverload: number;
  overloadedBuckets: number;
  zeroCapacityBuckets: number;
  missingCapacityBuckets: number;
  plannedDowntimeBuckets: number;
  yMax: number;
  buckets: ResourceLoadBucket[];
  chartData: Record<string, string | number | null>[];
  notes: string[];
}

export function analyzeResourceLoad(
  data: Record<string, unknown>[],
  xKey: string,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta
): ResourceLoadAnalysis {
  return engine.analyzeResourceLoad(data, xKey, series, thresholds, meta) as ResourceLoadAnalysis;
}

export interface StateTimelineSegment {
  state: string;
  category: 'running' | 'setup' | 'downtime' | 'planned_downtime' | 'unknown';
  color: string;
  isGap: boolean;
  startVal: number;
  endVal: number;
  startPct: number;
  widthPct: number;
  startDisplay: string;
  endDisplay: string;
  durationDisplay: string;
}

export interface StateTimelineTrack {
  equipment: string;
  segments: StateTimelineSegment[];
  stateTotals: Record<string, number>;
  runningSharePct: number;
}

export interface StateTimelineAnalysis {
  preset: 'state_timeline';
  methodVersion: string;
  mode: 'number' | 'time';
  source?: string;
  timezone?: string;
  asOf?: string;
  asOfDisplay?: string;
  asOfPct?: number;
  windowStart: number;
  windowEnd: number;
  windowStartDisplay: string;
  windowEndDisplay: string;
  tracks: StateTimelineTrack[];
  overlapResolvedCount: number;
  openIntervalsClosedCount: number;
  notes: string[];
}

export function buildStateTimeline(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta
): StateTimelineAnalysis {
  return engine.buildStateTimeline(data, xKey, labelKey, series, thresholds, meta) as StateTimelineAnalysis;
}

export interface CorrelationMatrixAnalysis {
  preset: 'correlation_matrix';
  methodVersion: string;
  method: string;
  missingStrategy: string;
  source?: string;
  coverage?: string;
  totalObservations: number;
  rowLabels: string[];
  colLabels: string[];
  cells: (number | null)[][];
  counts: (number | null)[][];
  statuses: ('ok' | 'zero_variance' | 'insufficient_pairs' | 'unavailable')[][];
  min: number;
  max: number;
  rowField: string;
  colField: string;
  isCorrelation: true;
  notes: string[];
}

export function buildCorrelationMatrix(
  data: Record<string, unknown>[],
  xKey: string,
  labelKey: string | undefined,
  series: A2UIChartSeries[],
  thresholds?: A2UIChartThresholds,
  meta?: A2UIChartMeta
): CorrelationMatrixAnalysis {
  return engine.buildCorrelationMatrix(
    data,
    xKey,
    labelKey,
    series,
    thresholds,
    meta
  ) as CorrelationMatrixAnalysis;
}

export function buildChartAnalysisSnapshot(spec: Record<string, unknown>): A2UIChartAnalysis | undefined {
  return engine.buildChartAnalysisSnapshot(spec) as A2UIChartAnalysis | undefined;
}
