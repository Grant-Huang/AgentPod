import { ScenarioCard, type ScenarioViews } from './ScenarioCard';
import React, { createContext, useContext, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  Treemap,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  Check,
  CheckCircle2,
  Code2,
  CornerDownLeft,
  Download,
  Filter,
  ImageDown,
  Info,
  Layers,
  X,
} from 'lucide-react';
import type { A2UIComponent, A2UISurface } from '../shared/types';
import {
  analyzeEnergyFlow,
  analyzeProductionAttainment,
  analyzeQuadrantData,
  analyzeResourceLoad,
  analyzeSpcSeries,
  buildAndonTiles,
  buildBoxplotGroups,
  buildChartAnalysisSnapshot,
  buildCorrelationMatrix,
  buildDumbbellRows,
  buildGanttBars,
  buildGaugeItems,
  buildHeatmapMatrix,
  buildHistogramAnalysis,
  buildParetoRows,
  buildSankeyGraph,
  buildStateTimeline,
  buildTornadoRows,
  buildTreemapNodes,
  buildVsmAnalysis,
  buildWaterfallRows,
  buildYamazumiData,
  downsampleSpcDataForDisplay,
  isGanttTimeString,
  parseA2UIChartMeta,
  parseA2UIChartThresholds,
  resolveA2UIChartSpec,
  toFiniteNumber,
  type CorrelationMatrixAnalysis,
  type EnergyFlowAnalysis,
  type ProductionAttainmentAnalysis,
  type ResourceLoadAnalysis,
  type SpcAnalysis,
  type StateTimelineAnalysis,
} from '../shared/a2uiCharts';
import {
  A2UI_AXIS_LINE,
  A2UI_AXIS_TICK,
  A2UI_FONTS,
  A2UI_GRID_PROPS,
  A2UI_LEGEND_STYLE,
  A2UI_MONO_AXIS_TICK,
  A2UI_SERIES_COLORS,
  A2UI_STATUS_COLORS,
  A2UI_SURFACE,
  A2UI_TOOLTIP_ITEM_STYLE,
  A2UI_TOOLTIP_LABEL_STYLE,
  A2UI_TOOLTIP_STYLE,
  a2uiRefLabel,
  a2uiRightAxisTick,
} from '../shared/a2uiTheme';
import {
  axisNumberFormatter,
  buildChartMetaSummary,
  controlLimitFormatter,
  formatAxisNumber,
  formatShortAxisLabel,
  getAdaptiveTickMaxLen,
  sanitizeExportFilename,
} from '../shared/a2uiFormat';
import { exportChartSvgToPng } from './a2uiChartPng';
import { MermaidBlock } from './MermaidBlock';
import { SvgBlock } from './SvgBlock';
import { toFigureComponent } from '../shared/a2uiFigure';
import { columnsToRows, rowsToObjects } from '../shared/chartRows';

const SERIES_COLORS = A2UI_SERIES_COLORS;
const HTML_ONLY_CHART_TYPES = new Set([
  'horizontal_bar',
  'funnel',
  'heatmap',
  'dumbbell',
  'boxplot',
  'gantt',
  'tornado',
  'vsm',
  'andon',
]);

export interface ActiveLinkFilter {
  field: string;
  value: string;
  sourceTitle?: string;
}

interface SurfaceLinkContextValue {
  activeFilter: ActiveLinkFilter | null;
  toggleFilter: (field: string, value: string, sourceTitle?: string) => void;
  clearFilter: () => void;
  onDrillDown?: (prompt: string) => void;
}

const SurfaceLinkContext = createContext<SurfaceLinkContextValue>({
  activeFilter: null,
  toggleFilter: () => {},
  clearFilter: () => {},
});

export function SurfaceLinkProvider({
  children,
  onDrillDown,
}: {
  children: React.ReactNode;
  onDrillDown?: (prompt: string) => void;
}) {
  const [activeFilter, setActiveFilter] = useState<ActiveLinkFilter | null>(null);

  const toggleFilter = (field: string, value: string, sourceTitle?: string) => {
    const cleanVal = value.trim();
    if (!cleanVal) return;
    setActiveFilter((prev) =>
      prev && prev.value === cleanVal && prev.field === field
        ? null
        : { field, value: cleanVal, sourceTitle }
    );
  };

  const clearFilter = () => setActiveFilter(null);

  return (
    <SurfaceLinkContext.Provider
      value={{ activeFilter, toggleFilter, clearFilter, onDrillDown }}
    >
      {children}
    </SurfaceLinkContext.Provider>
  );
}

export function LinkedFilterBanner() {
  const { activeFilter, clearFilter, onDrillDown } = useContext(SurfaceLinkContext);
  if (!activeFilter) return null;

  return (
    <div className="my-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2 text-xs">
      <div className="flex items-center gap-2 text-blue-900 min-w-0">
        <Filter className="w-3.5 h-3.5 text-blue-600 shrink-0" />
        <span className="font-medium truncate">
          已联动筛选：{activeFilter.field} ={' '}
          <strong className="font-semibold">{activeFilter.value}</strong>
        </span>
        {activeFilter.sourceTitle && (
          <span className="text-blue-700/70 hidden sm:inline truncate">
            （来自 {activeFilter.sourceTitle}）
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {onDrillDown && (
          <button
            type="button"
            onClick={() =>
              onDrillDown(
                `请针对「${activeFilter.field} = ${activeFilter.value}」做深入交叉下钻分析，拆解明细构成、同比差异与潜在风险点`
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 text-white font-medium hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            <span>下钻追问此项</span>
            <CornerDownLeft className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={clearFilter}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-blue-200 bg-white text-slate-700 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
        >
          <X className="w-3 h-3" />
          <span>清除联动</span>
        </button>
      </div>
    </div>
  );
}

function exportCsv(filename: string, columns: string[], rows: Record<string, unknown>[]) {
  const escape = (val: unknown) => {
    const s = val === null || val === undefined ? '' : String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    columns.map(escape).join(','),
    ...rows.map((r) => columns.map((c) => escape(r[c])).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeExportFilename(filename, 'csv');
  a.click();
  URL.revokeObjectURL(url);
}

function HorizontalBarList({
  data,
  xKey,
  valueKey,
  seriesName,
  color,
  title,
  linkingEnabled = false,
}: {
  data: Record<string, string | number | null>[];
  xKey: string;
  valueKey: string;
  seriesName: string;
  color: string;
  title: string;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const values = data.map((d) => {
    const n = toFiniteNumber(d[valueKey]);
    return n !== null ? Math.max(0, n) : 0;
  });
  const maxVal = Math.max(...values, 1);
  const totalVal = values.reduce((a, b) => a + b, 0) || 1;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
        <span>{linkingEnabled ? '点击行可联动筛选' : xKey}</span>
        <span>{seriesName} · 占比</span>
      </div>
      <div className="space-y-1.5">
        {data.slice(0, 12).map((row, idx) => {
          const parsedVal = toFiniteNumber(row[valueKey]);
          const val = parsedVal !== null ? parsedVal : 0;
          const widthPct = parsedVal !== null ? Math.max(2, Math.min(100, (Math.max(0, val) / maxVal) * 100)) : 0;
          const sharePct = ((Math.max(0, val) / totalVal) * 100).toFixed(1);
          const label = String(row[xKey] ?? '-');
          const isSelected = linkingEnabled && activeFilter?.value === label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

          return (
            <div
              key={idx}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={linkingEnabled ? () => toggleFilter(xKey, label, title) : undefined}
              onKeyDown={
                linkingEnabled
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleFilter(xKey, label, title);
                      }
                    }
                  : undefined
              }
              className={`w-full text-left rounded-md px-2 py-1.5 transition-all ${
                linkingEnabled ? 'cursor-pointer' : ''
              } ${
                isSelected
                  ? 'bg-blue-50/80 ring-1 ring-blue-300'
                  : linkingEnabled
                    ? 'hover:bg-slate-50'
                    : ''
              } ${isDimmed ? 'opacity-40 hover:opacity-80' : 'opacity-100'}`}
            >
              <div className="flex items-center justify-between gap-3 text-xs mb-1">
                <span className="text-slate-800 font-medium truncate" title={label}>
                  {label}
                </span>
                <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                  <span className="text-slate-900 font-semibold">
                    {val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-[11px] text-slate-400 w-11 text-right">
                    {sharePct}%
                  </span>
                </div>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${widthPct}%`,
                    backgroundColor: isSelected ? A2UI_SERIES_COLORS[0] : color,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FunnelChartList({
  data,
  xKey,
  valueKey,
  seriesName,
  color,
  title,
  linkingEnabled = false,
}: {
  data: Record<string, string | number | null>[];
  xKey: string;
  valueKey: string;
  seriesName: string;
  color: string;
  title: string;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const values = data.map((d) => {
    const n = toFiniteNumber(d[valueKey]);
    return n !== null ? Math.max(0, n) : 0;
  });
  const topVal = Math.max(values[0] || 0, ...values, 1);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
        <span>{linkingEnabled ? '阶段漏斗（点击阶段可联动）' : `${xKey} 阶段`}</span>
        <span>{seriesName} · 整体/上步转化率</span>
      </div>
      <div className="space-y-2">
        {data.slice(0, 8).map((row, idx) => {
          const parsedVal = toFiniteNumber(row[valueKey]);
          const val = parsedVal !== null ? Math.max(0, parsedVal) : 0;
          const prevParsed = idx > 0 ? toFiniteNumber(data[idx - 1][valueKey]) : val;
          const prevVal = prevParsed !== null ? Math.max(0, prevParsed) : 0;
          const widthPct = Math.max(12, Math.min(100, (val / topVal) * 100));
          const overallRate = ((val / topVal) * 100).toFixed(1);
          const stepRate = idx > 0 && prevVal > 0 ? ((val / prevVal) * 100).toFixed(1) : '100.0';
          const label = String(row[xKey] ?? `阶段 ${idx + 1}`);
          const isSelected = linkingEnabled && activeFilter?.value === label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

          return (
            <div
              key={idx}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={linkingEnabled ? () => toggleFilter(xKey, label, title) : undefined}
              className={`rounded-md px-2 py-1 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="flex items-center justify-between text-xs mb-1 gap-2">
                <span className="font-medium text-slate-800 truncate">{label}</span>
                <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                  <span className="font-semibold text-slate-900">
                    {val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {idx === 0 ? `${overallRate}%` : `总 ${overallRate}% · 步 ${stepRate}%`}
                  </span>
                </div>
              </div>
              <div className="h-5 w-full rounded bg-slate-100/80 flex items-center justify-center overflow-hidden">
                <div
                  className="h-full rounded transition-all duration-300"
                  style={{
                    width: `${widthPct}%`,
                    backgroundColor: isSelected ? '#1D4ED8' : color,
                    opacity: Math.max(0.45, 1 - idx * 0.1),
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HeatmapMatrixView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const isCorrelation =
    component.preset === 'correlation_matrix' ||
    (component.analysis?.preset as { preset?: string } | undefined)?.preset === 'correlation_matrix';

  const corrMatrix: CorrelationMatrixAnalysis | null = isCorrelation
    ? ((component.analysis?.preset as { preset?: string } | undefined)?.preset === 'correlation_matrix'
        ? (component.analysis?.preset as unknown as CorrelationMatrixAnalysis)
        : buildCorrelationMatrix(
            component.data,
            component.xKey,
            component.labelKey,
            component.series,
            component.thresholds,
            component.meta
          ))
    : null;

  const matrix = corrMatrix
    ? {
        rowLabels: corrMatrix.rowLabels,
        colLabels: corrMatrix.colLabels,
        cells: corrMatrix.cells,
        min: -1,
        max: 1,
        rowField: corrMatrix.rowField,
        colField: corrMatrix.colField,
      }
    : buildHeatmapMatrix(
        component.data,
        component.xKey,
        component.labelKey,
        component.series
      );
  const span = matrix.max - matrix.min;

  const cellStyle = (val: number | null) => {
    if (val === null) {
      return { backgroundColor: '#F8FAFC', color: '#94A3B8' };
    }
    if (corrMatrix) {
      const abs = Math.min(1, Math.abs(val));
      const alpha = Number((0.08 + abs * 0.72).toFixed(2));
      if (val >= 0) {
        return {
          backgroundColor: `rgba(220, 38, 38, ${alpha})`,
          color: abs > 0.58 ? '#FFFFFF' : '#0F172A',
        };
      }
      return {
        backgroundColor: `rgba(37, 99, 235, ${alpha})`,
        color: abs > 0.58 ? '#FFFFFF' : '#0F172A',
      };
    }
    const t = span > 0 ? Math.max(0, Math.min(1, (val - matrix.min) / span)) : 0.5;
    if (t < 0.35) {
      return { backgroundColor: `rgba(37, 99, 235, ${(0.08 + t * 0.45).toFixed(2)})`, color: '#1E293B' };
    }
    if (t < 0.72) {
      return { backgroundColor: `rgba(217, 119, 6, ${(0.18 + (t - 0.35) * 0.9).toFixed(2)})`, color: '#0F172A' };
    }
    const alpha = Math.min(0.92, 0.55 + (t - 0.72) * 1.3);
    return { backgroundColor: `rgba(220, 38, 38, ${alpha.toFixed(2)})`, color: alpha >= 0.7 ? '#FFFFFF' : '#7F1D1D' };
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span>
          {corrMatrix
            ? `方法: Pearson · 固定色阶 [-1, +1] (0 为中心) · 样本策略 ${corrMatrix.missingStrategy}`
            : `${matrix.rowField} × ${matrix.colLabels.length} 维度${linkingEnabled ? '（点击行标题或单元格可联动）' : ''}`}
        </span>
        {corrMatrix ? (
          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums">
            <span>-1 负相关(蓝)</span>
            <span className="inline-flex h-2 w-16 rounded-full overflow-hidden border border-slate-200">
              <span className="flex-1 bg-blue-700" />
              <span className="flex-1 bg-white" />
              <span className="flex-1 bg-red-600" />
            </span>
            <span>+1 正相关(红)</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums">
            <span>低 {matrix.min.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</span>
            <span className="inline-flex h-2 w-16 rounded-full overflow-hidden border border-slate-200">
              <span className="flex-1 bg-blue-100" />
              <span className="flex-1 bg-amber-300" />
              <span className="flex-1 bg-red-600" />
            </span>
            <span>高 {matrix.max.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</span>
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1 text-xs">
          <thead>
            <tr>
              <th className="text-left px-2 py-1 text-[11px] font-medium text-slate-500 whitespace-nowrap">
                {corrMatrix ? 'Pearson r' : matrix.rowField}
              </th>
              {matrix.colLabels.map((col) => (
                <th
                  key={col}
                  className="text-center px-2 py-1 text-[11px] font-medium text-slate-600 whitespace-nowrap"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.rowLabels.slice(0, 14).map((rLabel, rIdx) => {
              const rowSelected = linkingEnabled && activeFilter?.value === rLabel;
              const rowDimmed = Boolean(linkingEnabled && activeFilter && !rowSelected);
              return (
                <tr key={rLabel} className={rowDimmed ? 'opacity-40' : 'opacity-100'}>
                  <td className="pr-2 py-0.5 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={!linkingEnabled}
                      onClick={() => linkingEnabled && toggleFilter(matrix.rowField, rLabel, component.title)}
                      className={`text-left text-xs font-medium truncate max-w-[140px] ${
                        linkingEnabled ? 'hover:text-blue-600 cursor-pointer' : 'cursor-default'
                      } ${rowSelected ? 'text-blue-700 font-semibold underline underline-offset-2' : 'text-slate-700'}`}
                      title={rLabel}
                    >
                      {rLabel}
                    </button>
                  </td>
                  {matrix.cells[rIdx].map((val, cIdx) => {
                    const colLabel = matrix.colLabels[cIdx];
                    const style = cellStyle(val);
                    const nVal = corrMatrix?.counts?.[rIdx]?.[cIdx] ?? null;
                    const stVal = corrMatrix?.statuses?.[rIdx]?.[cIdx] ?? '';
                    const tip = corrMatrix
                      ? `${rLabel} × ${colLabel}: ${val !== null ? `r=${val}` : `不可用 (${stVal})`}${nVal !== null ? `, n=${nVal}` : ''}, Pearson`
                      : `${rLabel} / ${colLabel}: ${val === null ? '无数据' : val}`;
                    return (
                      <td key={colLabel} className="p-0">
                        <button
                          type="button"
                          disabled={!linkingEnabled}
                          onClick={() =>
                            linkingEnabled && toggleFilter(matrix.rowField, rLabel, component.title)
                          }
                          style={style}
                          title={tip}
                          className={`w-full min-w-[54px] h-9 px-1.5 rounded-md font-mono tabular-nums text-[11px] font-medium flex flex-col items-center justify-center leading-tight transition-opacity ${
                            linkingEnabled ? 'hover:ring-1 hover:ring-slate-400 cursor-pointer' : 'cursor-default'
                          }`}
                        >
                          <span>
                            {val === null
                              ? corrMatrix
                                ? '不可用'
                                : '—'
                              : val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                          </span>
                          {corrMatrix && nVal !== null && (
                            <span className="text-[11px] opacity-80 font-normal">n={nVal}</span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function GaugeBulletView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const items = buildGaugeItems(
    component.data,
    component.xKey,
    component.labelKey,
    component.series,
    component.thresholds
  );
  const dimField = component.labelKey || component.xKey;

  const toneColor = (status: 'good' | 'warn' | 'critical') =>
    status === 'good' ? '#16A34A' : status === 'warn' ? '#D97706' : '#DC2626';

  if (items.length === 1) {
    const item = items[0];
    const strokeColor = toneColor(item.status);
    // 半圆 SVG 弧线（中心 110,104，半径 78）
    const r = 78;
    const cx = 110;
    const cy = 104;
    const halfCircumference = Math.PI * r;
    const dashOffset = halfCircumference * (1 - item.pct / 100);
    const targetAngle = item.targetPct !== undefined ? Math.PI * (1 - item.targetPct / 100) : null;
    const targetX1 = targetAngle !== null ? cx + (r - 12) * Math.cos(targetAngle) : 0;
    const targetY1 = targetAngle !== null ? cy - (r - 12) * Math.sin(targetAngle) : 0;
    const targetX2 = targetAngle !== null ? cx + (r + 12) * Math.cos(targetAngle) : 0;
    const targetY2 = targetAngle !== null ? cy - (r + 12) * Math.sin(targetAngle) : 0;

    return (
      <div className="flex flex-col items-center justify-center py-2 space-y-2">
        <svg viewBox="0 0 220 124" className="w-full max-w-[260px] h-auto overflow-visible" aria-label={item.label}>
          <path
            d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
            fill="none"
            stroke="#E2E8F0"
            strokeWidth="14"
            strokeLinecap="round"
          />
          <path
            d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
            fill="none"
            stroke={strokeColor}
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={halfCircumference}
            strokeDashoffset={dashOffset}
          />
          {targetAngle !== null && (
            <line
              x1={targetX1}
              y1={targetY1}
              x2={targetX2}
              y2={targetY2}
              stroke="#0F172A"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          )}
          <text
            x={cx}
            y={cy - 18}
            textAnchor="middle"
            className="fill-slate-900 font-mono font-bold"
            style={{ fontSize: '24px' }}
          >
            {item.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
            {item.unit ? item.unit : ''}
          </text>
          <text
            x={cx}
            y={cy + 2}
            textAnchor="middle"
            className="fill-slate-500"
            style={{ fontSize: '11px' }}
          >
            {item.label}
          </text>
          <text x={cx - r} y={cy + 16} textAnchor="middle" className="fill-slate-600 font-mono" style={{ fontSize: '11px' }}>
            {item.min}
          </text>
          <text x={cx + r} y={cy + 16} textAnchor="middle" className="fill-slate-600 font-mono" style={{ fontSize: '11px' }}>
            {item.max}
          </text>
        </svg>

        <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-slate-600 font-mono tabular-nums">
          <span>达成率 {item.pct}%</span>
          {item.target !== undefined && (
            <span>
              目标线 {item.target.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
              {item.unit || ''}（差值 {(item.value - item.target) >= 0 ? '+' : ''}
              {(item.value - item.target).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}）
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
        <span>{linkingEnabled ? '点击条目可联动筛选' : dimField}</span>
        <span>实际值 / 目标线</span>
      </div>
      <div className="space-y-2">
        {items.slice(0, 12).map((item, idx) => {
          const isSelected = linkingEnabled && activeFilter?.value === item.label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
          const barColor = toneColor(item.status);
          return (
            <div
              key={idx}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={linkingEnabled ? () => toggleFilter(dimField, item.label, component.title) : undefined}
              className={`rounded-md px-2 py-1.5 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs mb-1">
                <span className="font-medium text-slate-800 truncate">{item.label}</span>
                <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                  <span className="font-semibold text-slate-900">
                    {item.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                    {item.unit || ''}
                  </span>
                  {item.target !== undefined && (
                    <span className="text-[11px] text-slate-400">
                      / 目标 {item.target.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                      {item.unit || ''}
                    </span>
                  )}
                </div>
              </div>
              <div className="relative h-3 w-full rounded bg-slate-100 overflow-visible">
                {/* 60% / 80% 区间背景参考 */}
                <div className="absolute inset-y-0 left-0 w-[60%] bg-slate-200/50 rounded-l pointer-events-none" />
                <div className="absolute inset-y-0 left-[60%] w-[20%] bg-slate-200/25 pointer-events-none" />
                <div
                  className="relative h-full rounded transition-all duration-300"
                  style={{ width: `${item.pct}%`, backgroundColor: barColor }}
                />
                {item.targetPct !== undefined && (
                  <div
                    className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-slate-900 z-10 pointer-events-none"
                    style={{ left: `calc(${item.targetPct}% - 1px)` }}
                    title={`目标 ${item.target}${item.unit || ''}`}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DumbbellChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const dimField = component.labelKey || component.xKey;
  const { rows, beforeName, afterName, unit } = buildDumbbellRows(
    component.data,
    dimField,
    component.series,
    component.thresholds
  );

  if (rows.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无对比数据</div>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pb-1 border-b border-slate-100">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-slate-500 bg-white inline-block" />
            {beforeName}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-700 inline-block" />
            {afterName}
          </span>
        </div>
        <span className="text-slate-400">
          {linkingEnabled ? '点击条目可联动筛选' : '前后对比与变化幅度'}
        </span>
      </div>

      <div className="space-y-2">
        {rows.slice(0, 16).map((row, idx) => {
          const isSelected = linkingEnabled && activeFilter?.value === row.label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
          const leftPct = Math.min(row.beforePct, row.afterPct);
          const widthPct = Math.max(0.8, Math.abs(row.afterPct - row.beforePct));
          const trackColor =
            row.delta < 0 ? A2UI_SERIES_COLORS[1] : row.delta > 0 ? A2UI_SERIES_COLORS[0] : '#94A3B8';

          return (
            <div
              key={`${row.label}_${idx}`}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={
                linkingEnabled
                  ? () => toggleFilter(dimField, row.label, component.title)
                  : undefined
              }
              className={`flex items-center gap-3 rounded-md px-2 py-1.5 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <span
                className="w-24 sm:w-28 shrink-0 text-xs font-medium text-slate-700 truncate"
                title={row.label}
              >
                {row.label}
              </span>

              <div className="relative flex-1 h-5 flex items-center">
                <div className="w-full h-0.5 bg-slate-100 rounded-full" />
                <div
                  className="absolute h-1 rounded-full transition-all duration-300"
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: trackColor,
                  }}
                />
                <div
                  className="absolute w-3 h-3 rounded-full border-2 border-slate-500 bg-white shadow-2xs"
                  style={{ left: `calc(${row.beforePct}% - 6px)` }}
                  title={`${beforeName}: ${row.before}${unit || ''}`}
                />
                <div
                  className="absolute w-3.5 h-3.5 rounded-full bg-blue-700 ring-2 ring-white shadow-2xs"
                  style={{ left: `calc(${row.afterPct}% - 7px)` }}
                  title={`${afterName}: ${row.after}${unit || ''}`}
                />
              </div>

              <div className="w-36 sm:w-44 shrink-0 text-right font-mono tabular-nums text-[11px] flex items-center justify-end gap-1.5">
                <span className="text-slate-500">
                  {row.before.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                </span>
                <span className="text-slate-300">→</span>
                <span className="font-semibold text-slate-900">
                  {row.after.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                  {unit || ''}
                </span>
                {row.deltaPct !== null && (
                  <span
                    className={`px-1 py-0.5 rounded text-[11px] font-medium ${
                      row.delta < 0
                        ? 'bg-teal-50 text-teal-700'
                        : row.delta > 0
                          ? 'bg-blue-50 text-blue-700'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {row.delta > 0 ? '+' : ''}
                    {row.deltaPct}%
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BoxplotChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const dimField = component.labelKey || component.xKey;
  const { groups, globalMin, globalMax } = buildBoxplotGroups(
    component.data,
    dimField,
    component.series,
    component.analysis
  );

  if (groups.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无分布数据</div>;
  }

  const span = globalMax - globalMin || 1;
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - globalMin) / span) * 100));
  const unit = component.thresholds?.unit || '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pb-1 border-b border-slate-100">
        <div className="flex items-center gap-3 font-mono tabular-nums">
          <span>区间 {globalMin} ~ {globalMax}{unit}</span>
          <span className="inline-flex items-center gap-1 font-sans">
            <span className="w-3 h-2.5 rounded-2xs bg-blue-100 border border-blue-500 inline-block" />
            Q1~Q3
          </span>
          <span className="inline-flex items-center gap-1 font-sans">
            <span className="w-0.5 h-3 bg-blue-800 inline-block" />
            中位数
          </span>
          <span className="inline-flex items-center gap-1 font-sans">
            <span className="w-2 h-2 rounded-full bg-red-600 inline-block" />
            离群点
          </span>
        </div>
        <span className="text-slate-400">{linkingEnabled ? '点击行可联动筛选' : dimField}</span>
      </div>

      <div className="space-y-2">
        {groups.slice(0, 16).map((g, idx) => {
          const isSelected = linkingEnabled && activeFilter?.value === g.label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
          const wLow = toPct(g.whiskerLow);
          const wHigh = toPct(g.whiskerHigh);
          const q1Pct = toPct(g.q1);
          const q3Pct = toPct(g.q3);
          const medPct = toPct(g.median);
          const iqr = Number((g.q3 - g.q1).toFixed(2));
          const summaryTitle = `${g.label} | Min:${g.min} Q1:${g.q1} 中位:${g.median} Q3:${g.q3} Max:${g.max}${
            g.outliers.length > 0 ? ` 离群:${g.outliers.join(', ')}` : ''
          }`;

          return (
            <div
              key={`${g.label}_${idx}`}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              title={summaryTitle}
              onClick={
                linkingEnabled
                  ? () => toggleFilter(dimField, g.label, component.title)
                  : undefined
              }
              className={`flex items-center gap-3 rounded-md px-2 py-1.5 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="w-24 sm:w-28 shrink-0 flex items-center justify-between gap-1">
                <span className="text-xs font-medium text-slate-700 truncate">{g.label}</span>
                {g.count > 1 && (
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">n={g.count}</span>
                )}
              </div>

              <div className="relative flex-1 h-6 flex items-center">
                <div className="w-full h-px bg-slate-100" />
                {/* 须线 */}
                <div
                  className="absolute h-0.5 bg-slate-400"
                  style={{ left: `${wLow}%`, width: `${Math.max(0.5, wHigh - wLow)}%` }}
                />
                <div
                  className="absolute w-0.5 h-2.5 bg-slate-400"
                  style={{ left: `${wLow}%` }}
                />
                <div
                  className="absolute w-0.5 h-2.5 bg-slate-400"
                  style={{ left: `${wHigh}%` }}
                />
                {/* Q1~Q3 箱体 */}
                <div
                  className="absolute h-4 rounded-2xs bg-blue-100/90 border border-blue-500"
                  style={{
                    left: `${q1Pct}%`,
                    width: `${Math.max(1.2, q3Pct - q1Pct)}%`,
                  }}
                />
                {/* 中位线 */}
                <div
                  className="absolute w-0.5 h-5 bg-blue-800"
                  style={{ left: `calc(${medPct}% - 1px)` }}
                />
                {/* 离群点 */}
                {g.outliers.map((outVal, oIdx) => (
                  <div
                    key={`out_${oIdx}`}
                    className="absolute w-2 h-2 rounded-full bg-red-600 ring-1 ring-white"
                    style={{ left: `calc(${toPct(outVal)}% - 4px)` }}
                    title={`离群值: ${outVal}${unit}`}
                  />
                ))}
              </div>

              <div className="w-36 sm:w-44 shrink-0 text-right font-mono tabular-nums text-[11px] text-slate-600">
                <span className="font-semibold text-slate-900">
                  中位 {g.median}{unit}
                </span>
                <span className="text-slate-400 ml-1.5">IQR {iqr}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GanttChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const isStateTimeline =
    component.preset === 'state_timeline' ||
    (component.analysis?.preset as { preset?: string } | undefined)?.preset === 'state_timeline';

  if (isStateTimeline) {
    const timeline: StateTimelineAnalysis =
      (component.analysis?.preset as { preset?: string } | undefined)?.preset === 'state_timeline'
        ? (component.analysis?.preset as unknown as StateTimelineAnalysis)
        : buildStateTimeline(
            component.data,
            component.xKey,
            component.labelKey,
            component.series,
            component.thresholds,
            component.meta
          );

    if (timeline.tracks.length === 0) {
      return <div className="text-xs text-slate-400 py-6 text-center">暂无设备状态时间轴数据</div>;
    }

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pb-1 border-b border-slate-100 font-mono tabular-nums">
          <span>
            时间窗 {timeline.windowStartDisplay} ~ {timeline.windowEndDisplay}
          </span>
          <div className="flex flex-wrap items-center gap-3 font-sans">
            {timeline.asOfDisplay && (
              <span className="text-slate-700 font-mono">as_of {timeline.asOfDisplay}</span>
            )}
            <span className="text-slate-500">{timeline.tracks.length} 台设备轨道</span>
          </div>
        </div>

        <div className="space-y-2 relative">
          {timeline.tracks.slice(0, 18).map((track, idx) => {
            const isSelected = linkingEnabled && activeFilter?.value === track.equipment;
            const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
            return (
              <div
                key={`${track.equipment}_${idx}`}
                role={linkingEnabled ? 'button' : undefined}
                tabIndex={linkingEnabled ? 0 : undefined}
                onClick={
                  linkingEnabled
                    ? () => toggleFilter(component.xKey, track.equipment, component.title)
                    : undefined
                }
                className={`flex items-center gap-3 rounded-md px-2 py-1 transition-all ${
                  linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
                } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                  isDimmed ? 'opacity-40' : 'opacity-100'
                }`}
              >
                <div className="w-24 sm:w-32 shrink-0 flex items-center justify-between gap-1.5 min-w-0">
                  <span className="text-xs font-semibold text-slate-800 truncate">{track.equipment}</span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">
                    {track.runningSharePct}%
                  </span>
                </div>

                <div className="relative flex-1 h-5 bg-slate-100 rounded overflow-hidden">
                  {timeline.asOfPct !== undefined && (
                    <div
                      className="absolute inset-y-0 border-l-2 border-dashed border-slate-900 z-10 pointer-events-none"
                      style={{ left: `${timeline.asOfPct}%` }}
                      title={`观测截至 ${timeline.asOfDisplay || ''}`}
                    />
                  )}
                  {track.segments.map((seg, sIdx) => (
                    <div
                      key={`seg_${idx}_${sIdx}`}
                      title={`${track.equipment} [${seg.state}]: ${seg.startDisplay} ~ ${seg.endDisplay} (${seg.durationDisplay})`}
                      className="absolute top-0.5 bottom-0.5 rounded-2xs"
                      style={{
                        left: `${seg.startPct}%`,
                        width: `${seg.widthPct}%`,
                        backgroundColor: seg.color,
                        opacity: seg.isGap ? 0.65 : 0.92,
                      }}
                    />
                  ))}
                </div>

                <div className="w-28 sm:w-36 shrink-0 text-right font-mono tabular-nums text-[11px] text-slate-600 truncate">
                  {track.segments.map((s) => s.state).join(' → ')}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-emerald-600 inline-block" />运行</span>
          <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-amber-600 inline-block" />换型/预警</span>
          <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-red-600 inline-block" />停机/故障</span>
          <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-sky-500 inline-block" />计划停机</span>
          <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-slate-400 inline-block" />未知</span>
        </div>
      </div>
    );
  }

  const analysis = buildGanttBars(
    component.data,
    component.xKey,
    component.labelKey,
    component.series,
    component.thresholds
  );

  if (analysis.bars.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无排程时间轴数据</div>;
  }

  const groupColors = new Map<string, string>();
  let colorIdx = 0;
  const resolveBarColor = (group?: string) => {
    if (!group) return A2UI_SERIES_COLORS[0];
    if (/(停机|故障|报警|异常|delay|stop|error)/i.test(group)) return A2UI_STATUS_COLORS.danger.mark;
    if (/(换型|调试|预警|等待|setup|warn)/i.test(group)) return A2UI_STATUS_COLORS.warning.mark;
    if (/(运行|正常|完成|run|done|ok)/i.test(group)) return A2UI_STATUS_COLORS.positive.mark;
    const cached = groupColors.get(group);
    if (cached) return cached;
    const assigned = SERIES_COLORS[colorIdx % SERIES_COLORS.length];
    colorIdx++;
    groupColors.set(group, assigned);
    return assigned;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pb-1 border-b border-slate-100 font-mono tabular-nums">
        <span>
          时间窗 {analysis.minDisplay} ~ {analysis.maxDisplay}
        </span>
        <div className="flex items-center gap-3 font-sans">
          {analysis.targetDisplay && (
            <span className="text-red-600 font-mono">参考线 {analysis.targetDisplay}</span>
          )}
          <span className="text-slate-400">
            {linkingEnabled ? '点击条块可联动筛选' : `${analysis.bars.length} 项排程`}
          </span>
        </div>
      </div>

      <div className="space-y-2 relative">
        {analysis.bars.slice(0, 18).map((bar, idx) => {
          const dimField = component.labelKey && bar.group ? component.labelKey : component.xKey;
          const dimVal = component.labelKey && bar.group ? bar.group : bar.label;
          const isSelected =
            linkingEnabled &&
            (activeFilter?.value === bar.label || (bar.group && activeFilter?.value === bar.group));
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
          const color = resolveBarColor(bar.group);

          return (
            <div
              key={`${bar.label}_${idx}`}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={
                linkingEnabled
                  ? () => toggleFilter(dimField, dimVal, component.title)
                  : undefined
              }
              title={`${bar.label}${bar.group ? ` (${bar.group})` : ''}: ${bar.startDisplay} ~ ${bar.endDisplay} (${bar.durationDisplay})`}
              className={`flex items-center gap-3 rounded-md px-2 py-1 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="w-28 sm:w-36 shrink-0 flex items-center justify-between gap-1.5 min-w-0">
                <span className="text-xs font-medium text-slate-800 truncate">{bar.label}</span>
                {bar.group && (
                  <span className="text-slate-500 text-[11px] shrink-0 max-w-[72px] truncate">
                    · {bar.group}
                  </span>
                )}
              </div>

              <div className="relative flex-1 h-5 bg-slate-100/80 rounded overflow-hidden">
                {analysis.targetPct !== undefined && (
                  <div
                    className="absolute inset-y-0 border-l-2 border-dashed border-red-500 z-10 pointer-events-none"
                    style={{ left: `${analysis.targetPct}%` }}
                  />
                )}
                <div
                  className="absolute top-1 bottom-1 rounded-xs transition-all duration-300"
                  style={{
                    left: `${bar.startPct}%`,
                    width: `${bar.widthPct}%`,
                    backgroundColor: color,
                  }}
                />
              </div>

              <div className="w-28 sm:w-36 shrink-0 text-right font-mono tabular-nums text-[11px] text-slate-600 truncate">
                <span>{bar.startDisplay}</span>
                <span className="text-slate-300 mx-0.5">~</span>
                <span>{bar.endDisplay}</span>
                <span className="text-slate-400 ml-1">({bar.durationDisplay})</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TornadoChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const dimField = component.labelKey || component.xKey;
  const analysis = buildTornadoRows(
    component.data,
    dimField,
    component.series,
    component.thresholds
  );

  if (analysis.rows.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无敏感性/偏差数据</div>;
  }

  const unit = analysis.unit || '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 pb-1 border-b border-slate-100">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-red-600 inline-block" />
            {analysis.lowName}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-700 inline-block" />
            {analysis.highName}
          </span>
        </div>
        <span className="font-mono tabular-nums">
          基准线 {analysis.baseline}{unit} · 按波动幅度排序
        </span>
      </div>

      <div className="space-y-2">
        {analysis.rows.slice(0, 16).map((row, idx) => {
          const isSelected = linkingEnabled && activeFilter?.value === row.label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

          return (
            <div
              key={`${row.label}_${idx}`}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={
                linkingEnabled
                  ? () => toggleFilter(dimField, row.label, component.title)
                  : undefined
              }
              className={`flex items-center gap-3 rounded-md px-2 py-1.5 transition-all ${
                linkingEnabled ? 'cursor-pointer hover:bg-slate-50' : ''
              } ${isSelected ? 'bg-blue-50/80 ring-1 ring-blue-300' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <span
                className="w-24 sm:w-32 shrink-0 text-xs font-medium text-slate-700 truncate"
                title={row.label}
              >
                {row.label}
              </span>

              <div className="relative flex-1 h-5 bg-slate-50 rounded flex items-center">
                <div
                  className="absolute inset-y-0 w-0.5 bg-slate-700 z-10"
                  style={{ left: `${analysis.baselinePct}%` }}
                />
                {row.leftWidthPct > 0 && (
                  <div
                    className="absolute h-3.5 rounded-l-xs bg-red-500/90"
                    style={{ left: `${row.leftPct}%`, width: `${row.leftWidthPct}%` }}
                  />
                )}
                {row.rightWidthPct > 0 && (
                  <div
                    className="absolute h-3.5 rounded-r-xs bg-blue-700/90"
                    style={{ left: `${analysis.baselinePct}%`, width: `${row.rightWidthPct}%` }}
                  />
                )}
              </div>

              <div className="w-36 sm:w-44 shrink-0 text-right font-mono tabular-nums text-[11px] text-slate-600">
                <span>
                  {row.low.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ~{' '}
                  {row.high.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                  {unit}
                </span>
                <span className="text-slate-400 ml-1.5">幅 {row.swing}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function VsmChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const analysis = buildVsmAnalysis(
    component.data,
    component.xKey,
    component.labelKey,
    component.series,
    component.thresholds
  );

  if (analysis.steps.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无价值流工序数据</div>;
  }

  const unit = analysis.unit;
  const pceTone =
    analysis.pcePct >= 25
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : analysis.pcePct >= 10
        ? 'text-amber-700 bg-amber-50 border-amber-200'
        : 'text-red-700 bg-red-50 border-red-200';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pb-2 border-b border-slate-100">
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-700">
          <span>总前置时间 LT {analysis.totalLeadTime}{unit}</span>
          <span className="text-emerald-700">增值 VA {analysis.totalVa}{unit}</span>
          <span className="text-amber-700">非增值 NVA {analysis.totalNva}{unit}</span>
          {analysis.totalWip > 0 && <span className="text-slate-500">WIP {analysis.totalWip}</span>}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-slate-500">
            瓶颈等待: <strong className="text-slate-800">{analysis.bottleneckStep}</strong>
          </span>
          <span className={`px-2 py-0.5 rounded border font-mono tabular-nums font-semibold ${pceTone}`}>
            PCE {analysis.pcePct}%
          </span>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="inline-flex items-stretch gap-2 min-w-full">
          {analysis.steps.map((step, idx) => {
            const isSelected = linkingEnabled && activeFilter?.value === step.label;
            const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);
            const isBottleneck = step.label === analysis.bottleneckStep && analysis.totalNva > 0;
            const vaShare = step.leadTime > 0 ? Math.max(4, (step.va / step.leadTime) * 100) : 0;

            return (
              <React.Fragment key={`${step.label}_${idx}`}>
                <div
                  role={linkingEnabled ? 'button' : undefined}
                  tabIndex={linkingEnabled ? 0 : undefined}
                  onClick={
                    linkingEnabled
                      ? () => toggleFilter(component.xKey, step.label, component.title)
                      : undefined
                  }
                  className={`min-w-[138px] flex-1 rounded-lg border p-2.5 flex flex-col justify-between gap-2 transition-all ${
                    isBottleneck
                      ? 'border-amber-300 bg-amber-50/35'
                      : 'border-slate-200 bg-slate-50/40'
                  } ${linkingEnabled ? 'cursor-pointer hover:border-blue-300' : ''} ${
                    isSelected ? 'ring-2 ring-blue-400 border-blue-400' : ''
                  } ${isDimmed ? 'opacity-40' : 'opacity-100'}`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-slate-900 truncate" title={step.label}>
                        {step.label}
                      </span>
                      <span className="text-[11px] font-mono text-slate-600 shrink-0">
                        {step.pcePct}%
                      </span>
                    </div>
                    {step.owner && (
                      <div className="text-[11px] text-slate-500 truncate mt-0.5">{step.owner}</div>
                    )}
                  </div>

                  <div className="space-y-1 font-mono tabular-nums text-[11px]">
                    <div className="flex items-center justify-between text-emerald-700">
                      <span>VA</span>
                      <span>{step.va}{unit}</span>
                    </div>
                    <div className="flex items-center justify-between text-amber-700">
                      <span>NVA</span>
                      <span>{step.nva}{unit}</span>
                    </div>
                  </div>

                  {/* VSM 工序锯齿比例条 */}
                  <div className="h-2 w-full rounded-xs bg-amber-200/80 overflow-hidden flex">
                    <div
                      className="h-full bg-emerald-600"
                      style={{ width: `${vaShare}%` }}
                      title={`增值占比 ${step.pcePct}%`}
                    />
                  </div>
                </div>

                {idx < analysis.steps.length - 1 && (
                  <div className="flex flex-col items-center justify-center shrink-0 px-0.5 text-slate-400">
                    {step.wip !== undefined && (
                      <span className="text-[11px] font-mono text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mb-1 whitespace-nowrap">
                        △ {step.wip}
                      </span>
                    )}
                    <span className="text-sm font-bold leading-none">→</span>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function AndonBoardView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const summary = buildAndonTiles(
    component.data,
    component.xKey,
    component.labelKey,
    component.series,
    component.thresholds
  );

  if (summary.tiles.length === 0) {
    return <div className="text-xs text-slate-400 py-6 text-center">暂无设备/产线状态数据</div>;
  }

  const styleMap = {
    good: {
      card: 'border-emerald-200 bg-emerald-50/45 border-l-4 border-l-emerald-500',
      dot: 'bg-emerald-500',
      badge: 'bg-emerald-100 text-emerald-800',
    },
    warn: {
      card: 'border-amber-200 bg-amber-50/45 border-l-4 border-l-amber-500',
      dot: 'bg-amber-500',
      badge: 'bg-amber-100 text-amber-800',
    },
    critical: {
      card: 'border-red-200 bg-red-50/50 border-l-4 border-l-red-600',
      dot: 'bg-red-600',
      badge: 'bg-red-100 text-red-800',
    },
    idle: {
      card: 'border-slate-200 bg-slate-50/70 border-l-4 border-l-slate-400',
      dot: 'bg-slate-400',
      badge: 'bg-slate-200 text-slate-700',
    },
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pb-1 border-b border-slate-100 text-slate-600">
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1">
            <i className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />正常 {summary.counts.good}
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="w-2 h-2 rounded-full bg-amber-500 inline-block" />预警 {summary.counts.warn}
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="w-2 h-2 rounded-full bg-red-600 inline-block" />异常 {summary.counts.critical}
          </span>
          {summary.counts.idle > 0 && (
            <span className="inline-flex items-center gap-1">
              <i className="w-2 h-2 rounded-full bg-slate-400 inline-block" />待机 {summary.counts.idle}
            </span>
          )}
        </div>
        <span className="text-slate-400">
          {linkingEnabled ? '点击卡片可联动筛选' : `${summary.tiles.length} 台/线`}
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
        {summary.tiles.slice(0, 24).map((tile, idx) => {
          const st = styleMap[tile.status];
          const isSelected = linkingEnabled && activeFilter?.value === tile.label;
          const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

          return (
            <div
              key={`${tile.label}_${idx}`}
              role={linkingEnabled ? 'button' : undefined}
              tabIndex={linkingEnabled ? 0 : undefined}
              onClick={
                linkingEnabled
                  ? () => toggleFilter(component.xKey, tile.label, component.title)
                  : undefined
              }
              className={`rounded-md border p-2.5 space-y-1.5 transition-all ${st.card} ${
                linkingEnabled ? 'cursor-pointer hover:shadow-xs' : ''
              } ${isSelected ? 'ring-2 ring-blue-400' : ''} ${
                isDimmed ? 'opacity-40' : 'opacity-100'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-semibold text-slate-900 truncate" title={tile.label}>
                  {tile.label}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0 ${st.badge}`}>
                  {tile.statusText}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] text-slate-500 truncate">{summary.metricName}</span>
                <span className="text-sm font-bold font-mono tabular-nums text-slate-900">
                  {tile.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                  {tile.unit || ''}
                </span>
              </div>
              {tile.secondaryValue !== undefined && summary.secondaryName && (
                <div className="flex items-baseline justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  <span className="truncate font-sans">{summary.secondaryName}</span>
                  <span>{tile.secondaryValue.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SankeyChartView({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const [hoveredLink, setHoveredLink] = useState<number | null>(null);
  const valueKey = component.series[0]?.dataKey ?? '';
  const isEnergyFlow =
    component.preset === 'energy_flow' ||
    (component.analysis?.preset as { preset?: string } | undefined)?.preset === 'energy_flow';

  const ef: EnergyFlowAnalysis | null = isEnergyFlow
    ? ((component.analysis?.preset as { preset?: string } | undefined)?.preset === 'energy_flow'
        ? (component.analysis?.preset as unknown as EnergyFlowAnalysis)
        : analyzeEnergyFlow(
            component.data,
            component.xKey,
            component.labelKey,
            component.series,
            component.thresholds,
            component.meta
          ))
    : null;

  const graph = ef
    ? ef.graph
    : buildSankeyGraph(component.data, component.xKey, component.labelKey, valueKey);
  const unit = (ef?.unit ?? component.thresholds?.unit) || '';

  if (graph.nodes.length === 0 || graph.links.length === 0) {
    return (
      <div className="text-xs text-slate-400 py-6 text-center">
        {ef ? '暂无有效能源流向数据' : '暂无有效流向数据（需提供源节点 xKey、目标节点 labelKey 与数值）'}
      </div>
    );
  }

  const activeLink = hoveredLink !== null ? graph.links[hoveredLink] : null;
  const totalDenom = ef && ef.totalInput > 0 ? ef.totalInput : graph.totalFlow;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pb-1 border-b border-slate-100 text-slate-600">
        {ef ? (
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span>
              总输入 {ef.totalInput.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
              {unit} · 已分配 {ef.allocatedOutput.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
              {unit}
            </span>
            {ef.unbalancedResidual > 0 ? (
              <span className="text-amber-700 font-semibold">
                未平衡量 {ef.unbalancedResidual.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                {unit} ({ef.unbalancedPct}%)
              </span>
            ) : (
              <span className="text-emerald-700 font-medium">平衡闭合</span>
            )}
          </div>
        ) : (
          <span className="font-mono tabular-nums">
            总流量 {graph.totalFlow.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
            {unit} · {graph.nodes.length} 节点 · {graph.links.length} 流向
          </span>
        )}
        <span className="font-mono tabular-nums text-blue-700 min-h-[16px]">
          {activeLink
            ? `${activeLink.source} → ${activeLink.target}: ${activeLink.value.toLocaleString('zh-CN')}${unit} / ${totalDenom.toLocaleString('zh-CN')}${unit} (${totalDenom > 0 ? ((activeLink.value / totalDenom) * 100).toFixed(1) : activeLink.shareOfTotalPct}%)`
            : linkingEnabled
              ? '点击节点或流带可联动筛选'
              : '悬停流带查看占比'}
        </span>
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${graph.width} ${graph.height}`}
          className="w-full h-auto min-w-[520px] select-none"
          role="img"
          aria-label={component.title}
        >
          {graph.links.map((link, idx) => {
            const mx = (link.sx + link.tx) / 2;
            const pathD = `M ${link.sx} ${link.sy0} C ${mx} ${link.sy0}, ${mx} ${link.ty0}, ${link.tx} ${link.ty0} L ${link.tx} ${link.ty1} C ${mx} ${link.ty1}, ${mx} ${link.sy1}, ${link.sx} ${link.sy1} Z`;
            const isHovered = hoveredLink === idx;
            const isSelected =
              linkingEnabled &&
              activeFilter &&
              (activeFilter.value === link.source || activeFilter.value === link.target);
            const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

            return (
              <path
                key={`sk_link_${idx}`}
                d={pathD}
                fill={link.color}
                fillOpacity={isHovered ? 0.62 : isDimmed ? 0.1 : 0.34}
                className={linkingEnabled ? 'cursor-pointer transition-opacity' : 'transition-opacity'}
                onMouseEnter={() => setHoveredLink(idx)}
                onMouseLeave={() => setHoveredLink(null)}
                onClick={
                  linkingEnabled
                    ? () => toggleFilter(component.xKey, link.source, component.title)
                    : undefined
                }
              >
                <title>
                  {`${link.source} → ${link.target}: ${link.value}${unit} (${link.shareOfTotalPct}%)`}
                </title>
              </path>
            );
          })}

          {graph.nodes.map((node, idx) => {
            const isLastLayer = node.layer === graph.layerCount - 1 && graph.layerCount > 1;
            const labelX = isLastLayer ? node.x - 6 : node.x + graph.nodeWidth + 6;
            const anchor = isLastLayer ? 'end' : 'start';
            const isSelected = linkingEnabled && activeFilter?.value === node.id;
            const isDimmed = Boolean(linkingEnabled && activeFilter && !isSelected);

            return (
              <g
                key={`sk_node_${idx}`}
                opacity={isDimmed ? 0.35 : 1}
                className={linkingEnabled ? 'cursor-pointer' : undefined}
                onClick={
                  linkingEnabled
                    ? () => toggleFilter(component.xKey, node.id, component.title)
                    : undefined
                }
              >
                <rect
                  x={node.x}
                  y={node.y}
                  width={graph.nodeWidth}
                  height={node.height}
                  rx={3}
                  fill={node.color}
                  stroke={isSelected ? '#0F172A' : '#FFFFFF'}
                  strokeWidth={isSelected ? 2 : 1}
                />
                <text
                  x={labelX}
                  y={node.y + node.height / 2}
                  dy="0.35em"
                  textAnchor={anchor}
                  className="fill-slate-800 font-medium"
                  style={{ fontSize: '11px', paintOrder: 'stroke', stroke: '#FFFFFF', strokeWidth: '3px' }}
                >
                  {node.id} ({node.value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}
                  {unit})
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function ChartCard({
  component,
  compact = false,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'chart' }>;
  compact?: boolean;
  linkingEnabled?: boolean;
}) {
  const [showSql, setShowSql] = useState(false);
  const [exportState, setExportState] = useState<'idle' | 'csv' | 'png' | 'png_error'>('idle');
  const chartBodyRef = useRef<HTMLDivElement | null>(null);
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const chartType = component.chartType;
  const canLink = Boolean(linkingEnabled || component.linked);
  const canExportPng = !HTML_ONLY_CHART_TYPES.has(chartType);

  const flashExportState = (next: 'csv' | 'png' | 'png_error') => {
    setExportState(next);
    window.setTimeout(() => {
      setExportState((cur) => (cur === next ? 'idle' : cur));
    }, 1800);
  };

  const columns = [
    ...(component.labelKey ? [component.labelKey] : []),
    component.xKey,
    ...component.series.map((s) => s.dataKey),
  ];
  const primarySeries = component.series[0];
  const linkDimension = component.labelKey || component.xKey;
  const chartHeight =
    compact || component.layout === 'half' || component.layout === 'narrow' ? 228 : 264;

  const isRowHighlighted = (row: Record<string, unknown>) => {
    if (!canLink || !activeFilter) return true;
    return (
      String(row[linkDimension] ?? '') === activeFilter.value ||
      String(row[component.xKey] ?? '') === activeFilter.value
    );
  };

  const getSeriesColor = (idx: number, declared?: string) => {
    if (!declared) return SERIES_COLORS[idx % SERIES_COLORS.length];
    if (idx > 0 && declared === component.series[0]?.color) {
      return SERIES_COLORS[idx % SERIES_COLORS.length];
    }
    return declared;
  };

  // Detect huge magnitude discrepancy in 2-series bar charts -> automatically upgrade to dual Y-axis
  const seriesMaxes = component.series.map((s) =>
    Math.max(
      ...component.data.map((r) => {
        const v = toFiniteNumber(r[s.dataKey]);
        return v !== null ? Math.abs(v) : 0;
      }),
      0
    )
  );
  const autoDualAxis =
    (chartType === 'bar' || chartType === 'combo') &&
    component.preset !== 'production_attainment' &&
    component.series.length === 2 &&
    seriesMaxes[0] > 0 &&
    seriesMaxes[1] > 0 &&
    Math.max(seriesMaxes[0], seriesMaxes[1]) / Math.min(seriesMaxes[0], seriesMaxes[1]) >= 8;
  const useDualAxis = (chartType === 'combo' || autoDualAxis) && component.preset !== 'production_attainment';

  const tickMaxLen = getAdaptiveTickMaxLen(component.data.length);
  const formatShortTick = (val: unknown) => formatShortAxisLabel(val, tickMaxLen);

  const preset = component.preset;
  const unknownPresetWarning =
    component.meta?.presetStatus === 'unknown_preset' && preset
      ? `未知制造分析预设「${preset}」，已按基础图表类型渲染；支持预设：energy_flow、production_attainment、resource_load、state_timeline、correlation_matrix`
      : undefined;

  const prodAttainment: ProductionAttainmentAnalysis | null =
    preset === 'production_attainment'
      ? ((component.analysis?.preset as { preset?: string } | undefined)?.preset === 'production_attainment'
          ? (component.analysis?.preset as unknown as ProductionAttainmentAnalysis)
          : analyzeProductionAttainment(
              component.data,
              component.xKey,
              component.series,
              component.thresholds,
              component.meta
            ))
      : null;

  const resourceLoad: ResourceLoadAnalysis | null =
    preset === 'resource_load'
      ? ((component.analysis?.preset as { preset?: string } | undefined)?.preset === 'resource_load'
          ? (component.analysis?.preset as unknown as ResourceLoadAnalysis)
          : analyzeResourceLoad(
              component.data,
              component.xKey,
              component.series,
              component.thresholds,
              component.meta
            ))
      : null;

  const paretoData =
    chartType === 'pareto' && primarySeries
      ? buildParetoRows(component.data, linkDimension, primarySeries.dataKey)
      : null;
  const waterfallData =
    chartType === 'waterfall' && primarySeries
      ? buildWaterfallRows(component.data, linkDimension, primarySeries.dataKey)
      : null;
  const spcAnalysis =
    chartType === 'spc_control' && primarySeries
      ? analyzeSpcSeries(
          component.data,
          linkDimension,
          primarySeries.dataKey,
          component.thresholds,
          component.meta,
          component.analysis
        )
      : null;
  // 控制图的数值常常很大而波动很小：刻度和控制限都按上下限的间距决定小数位
  const spcLimit = controlLimitFormatter(spcAnalysis?.lcl ?? 0, spcAnalysis?.ucl ?? 0);
  const spcRange = spcAnalysis
    ? [spcAnalysis.lcl, spcAnalysis.ucl, ...spcAnalysis.points.map((p) => p.value)].filter(Number.isFinite)
    : [];
  const spcMin = spcRange.reduce((a, b) => Math.min(a, b), Infinity);
  const spcMax = spcRange.reduce((a, b) => Math.max(a, b), -Infinity);
  const spcAxis = axisNumberFormatter(spcMin, spcMax);
  const textWidth = (texts: string[]) => Math.max(...texts.map((t) => t.length)) * 7 + 10; // 11px 等宽字，每字约 7px
  const spcAxisWidth = Math.max(58, textWidth([spcAxis(spcMin), spcAxis(spcMax)]));
  // 控制限的文字放在绘图区右侧，不压折线
  const spcLabelWidth = spcAnalysis
    ? textWidth([`UCL ${spcLimit(spcAnalysis.ucl)}`, `CL ${spcLimit(spcAnalysis.cl)}`, `LCL ${spcLimit(spcAnalysis.lcl)}`])
    : 16;
  const yamazumiAnalysis =
    chartType === 'yamazumi' && component.series.length > 0 && !resourceLoad
      ? buildYamazumiData(component.data, component.xKey, component.series, component.thresholds)
      : null;
  const histogramAnalysis =
    chartType === 'histogram' && primarySeries
      ? buildHistogramAnalysis(
          component.data,
          component.xKey,
          primarySeries.dataKey,
          primarySeries.name,
          component.thresholds,
          component.meta,
          component.analysis
        )
      : null;
  const quadrantAnalysis =
    chartType === 'quadrant' && primarySeries
      ? analyzeQuadrantData(
          component.data,
          component.xKey,
          primarySeries.dataKey,
          component.labelKey,
          component.thresholds
        )
      : null;
  const treemapAnalysis =
    chartType === 'treemap' && primarySeries
      ? buildTreemapNodes(
          component.data,
          component.xKey,
          component.labelKey,
          primarySeries.dataKey
        )
      : null;

  const presetNotes =
    (component.analysis?.preset as { notes?: string[] } | undefined)?.notes ??
    prodAttainment?.notes ??
    resourceLoad?.notes ??
    [];
  const extraMetaNotes = Array.from(
    new Set([
      ...(component.meta?.notes || []),
      ...(spcAnalysis?.notes || []),
      ...(histogramAnalysis?.notes || []),
      ...presetNotes,
    ])
  );

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-100">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h4 className="font-display text-xs sm:text-sm font-semibold text-slate-900 truncate">
              {component.title}
            </h4>
            {preset && (
              <span className="text-[11px] text-slate-500 font-mono shrink-0">
                · {preset}
              </span>
            )}
          </div>
          {component.subtitle && (
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">{component.subtitle}</p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {component.sqlRef && (
            <button
              type="button"
              onClick={() => setShowSql((v) => !v)}
              title="查看底层 SQL"
              className={`p-1.5 rounded-md border transition-colors ${
                showSql
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>
          )}

          {canExportPng && (
            <button
              type="button"
              onClick={async () => {
                if (!chartBodyRef.current) return;
                const metaText = buildChartMetaSummary(component.meta, component.thresholds?.unit);
                const ok = await exportChartSvgToPng(chartBodyRef.current, {
                  title: component.title,
                  subtitle: component.subtitle,
                  metaText: metaText || undefined,
                });
                flashExportState(ok ? 'png' : 'png_error');
              }}
              title={
                exportState === 'png'
                  ? '已导出 PNG'
                  : exportState === 'png_error'
                    ? '当前视图不支持导出 PNG'
                    : '导出 PNG 图片'
              }
              aria-label={exportState === 'png' ? '已导出 PNG' : '导出 PNG 图片'}
              className={`p-1.5 rounded-md border transition-colors ${
                exportState === 'png'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : exportState === 'png_error'
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              {exportState === 'png' ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <ImageDown className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              exportCsv(component.title, columns, component.data);
              flashExportState('csv');
            }}
            title={exportState === 'csv' ? '已导出 CSV' : '导出 CSV'}
            aria-label={exportState === 'csv' ? '已导出 CSV' : '导出 CSV'}
            className={`p-1.5 rounded-md border transition-colors ${
              exportState === 'csv'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            {exportState === 'csv' ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {unknownPresetWarning && (
        <div className="px-4 py-1.5 bg-amber-50 border-b border-amber-200 text-[11px] text-amber-800 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>{unknownPresetWarning}</span>
        </div>
      )}

      {showSql && component.sqlRef && (
        <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 text-[11px] font-mono text-slate-700 overflow-x-auto">
          {component.sqlRef}
        </div>
      )}

      {spcAnalysis && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            CL {spcLimit(spcAnalysis.cl)} · UCL {spcLimit(spcAnalysis.ucl)} · LCL {spcLimit(spcAnalysis.lcl)} · σ {spcLimit(spcAnalysis.sigma)} · n={spcAnalysis.validCount}
            {spcAnalysis.truncatedForDisplay ? ` (展示 ${spcAnalysis.displayedCount})` : ''}
          </span>
          <span
            className={
              spcAnalysis.status === 'insufficient_data' || spcAnalysis.status === 'empty'
                ? 'text-slate-600 font-medium'
                : spcAnalysis.outOfControlCount > 0
                  ? 'text-red-700 font-semibold'
                  : spcAnalysis.runRule7Count > 0
                    ? 'text-amber-700 font-medium'
                    : 'text-emerald-700 font-medium'
            }
          >
            {spcAnalysis.status === 'empty'
              ? '暂无有效样本'
              : spcAnalysis.status === 'insufficient_data'
                ? `样本不足 (n=${spcAnalysis.validCount})`
                : spcAnalysis.outOfControlCount > 0
                  ? `超限异常 ${spcAnalysis.outOfControlCount} 点${spcAnalysis.runRule7Count > 0 ? ` · 连续 7 点同侧偏移预警 (${spcAnalysis.runRule7Count}点)` : ''}`
                  : spcAnalysis.runRule7Count > 0
                    ? `连续 7 点同侧偏移预警 (${spcAnalysis.runRule7Count}点)`
                    : '过程受控'}
          </span>
        </div>
      )}

      {prodAttainment && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            截止{prodAttainment.latestObservedBucket || '当前'}：累计实际{' '}
            {prodAttainment.observedActualTotal.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
            {prodAttainment.unit} / 计划{' '}
            {prodAttainment.observedPlanTotal.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
            {prodAttainment.unit}
          </span>
          <span
            className={
              prodAttainment.planZeroUnavailable
                ? 'text-amber-700 font-medium'
                : (prodAttainment.variance ?? 0) >= 0
                  ? 'text-emerald-700 font-semibold'
                  : 'text-red-700 font-semibold'
            }
          >
            累计偏差{' '}
            {prodAttainment.variance !== null
              ? `${prodAttainment.variance >= 0 ? '+' : ''}${prodAttainment.variance}${prodAttainment.unit}`
              : '—'}{' '}
            · 达成率{' '}
            {prodAttainment.attainmentPct !== null
              ? `${prodAttainment.attainmentPct}%`
              : '计划为0不可用'}
          </span>
        </div>
      )}

      {resourceLoad && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            总负荷 {resourceLoad.totalLoad}
            {resourceLoad.unit} / 产能 {resourceLoad.totalCapacity}
            {resourceLoad.unit} · 利用率{' '}
            {resourceLoad.overallUtilizationPct !== null
              ? `${resourceLoad.overallUtilizationPct}%`
              : '不可用'}
          </span>
          <span
            className={
              resourceLoad.totalOverload > 0
                ? 'text-red-700 font-semibold'
                : 'text-emerald-700 font-medium'
            }
          >
            {resourceLoad.totalOverload > 0
              ? `超载 ${resourceLoad.totalOverload}${resourceLoad.unit} (${resourceLoad.overloadedBuckets} 时段)`
              : '无超载'}
          </span>
        </div>
      )}

      {waterfallData && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-blue-700 inline-block" />起点</span>
            <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-emerald-600 inline-block" />正向</span>
            <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-red-600 inline-block" />损耗</span>
            <span className="inline-flex items-center gap-1"><i className="w-2 h-2 rounded-xs bg-slate-900 inline-block" />净结果</span>
          </div>
          <span className="font-mono tabular-nums font-medium text-slate-800">
            净值 {waterfallData.netTotal.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
          </span>
        </div>
      )}

      {yamazumiAnalysis && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            线平衡率 LOB {yamazumiAnalysis.lineBalanceRate}% · 瓶颈 {yamazumiAnalysis.bottleneckStation} ({yamazumiAnalysis.bottleneckValue}{component.thresholds?.unit || ''})
          </span>
          {yamazumiAnalysis.taktTime !== undefined && (
            <span
              className={
                yamazumiAnalysis.overTaktCount > 0
                  ? 'text-red-700 font-semibold'
                  : 'text-emerald-700 font-medium'
              }
            >
              Takt {yamazumiAnalysis.taktTime}{component.thresholds?.unit || ''} ·{' '}
              {yamazumiAnalysis.overTaktCount > 0
                ? `超节拍 ${yamazumiAnalysis.overTaktCount} 工位`
                : '全工位达标'}
            </span>
          )}
        </div>
      )}

      {histogramAnalysis && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            {histogramAnalysis.isPreBinned
              ? `已分箱直方图 · 样本总数 N=${histogramAnalysis.sampleCount}`
              : `n=${histogramAnalysis.sampleCount}${histogramAnalysis.mean !== undefined ? ` · μ ${histogramAnalysis.mean}` : ''}${histogramAnalysis.sigma !== undefined ? ` · σ ${histogramAnalysis.sigma}` : ''}`}
          </span>
          <div className="flex items-center gap-2">
            {histogramAnalysis.cp !== undefined && <span>Cp {histogramAnalysis.cp}</span>}
            {histogramAnalysis.cpk !== undefined ? (
              <span
                className={
                  histogramAnalysis.cpk >= 1.33
                    ? 'text-emerald-700 font-semibold'
                    : histogramAnalysis.cpk >= 1.0
                      ? 'text-amber-700 font-medium'
                      : 'text-red-700 font-semibold'
                }
              >
                Cpk {histogramAnalysis.cpk}
              </span>
            ) : (
              <span className="text-slate-500">Cp/Cpk 不可用</span>
            )}
          </div>
        </div>
      )}

      {quadrantAnalysis && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            分隔线 X={quadrantAnalysis.xMid} · Y={quadrantAnalysis.yMid}
          </span>
          <span className="font-sans">
            右上 {quadrantAnalysis.counts.q1} · 左上 {quadrantAnalysis.counts.q2} · 左下{' '}
            {quadrantAnalysis.counts.q3} · 右下 {quadrantAnalysis.counts.q4}
          </span>
        </div>
      )}

      {treemapAnalysis && (
        <div className="px-4 py-1.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
          <span>
            总计 {treemapAnalysis.total.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
            {component.thresholds?.unit || ''}
          </span>
          <span className="font-sans">
            最大项 <strong className="text-slate-900">{treemapAnalysis.topLabel}</strong> (
            {treemapAnalysis.topSharePct}%)
          </span>
        </div>
      )}

      <div ref={chartBodyRef} className="p-4 w-full flex-1">
        {chartType === 'horizontal_bar' && primarySeries ? (
          <HorizontalBarList
            data={component.data}
            xKey={linkDimension}
            valueKey={primarySeries.dataKey}
            seriesName={primarySeries.name}
            color={getSeriesColor(0, primarySeries.color)}
            title={component.title}
            linkingEnabled={canLink}
          />
        ) : chartType === 'funnel' && primarySeries ? (
          <FunnelChartList
            data={component.data}
            xKey={linkDimension}
            valueKey={primarySeries.dataKey}
            seriesName={primarySeries.name}
            color={getSeriesColor(0, primarySeries.color)}
            title={component.title}
            linkingEnabled={canLink}
          />
        ) : chartType === 'heatmap' && (primarySeries || isCorrelationPreset(preset)) ? (
          <HeatmapMatrixView component={component} linkingEnabled={canLink} />
        ) : chartType === 'gauge' && primarySeries ? (
          <GaugeBulletView component={component} linkingEnabled={canLink} />
        ) : chartType === 'dumbbell' && primarySeries ? (
          <DumbbellChartView component={component} linkingEnabled={canLink} />
        ) : chartType === 'boxplot' && primarySeries ? (
          <BoxplotChartView component={component} linkingEnabled={canLink} />
        ) : chartType === 'gantt' && primarySeries ? (
          <GanttChartView component={component} linkingEnabled={canLink} />
        ) : chartType === 'tornado' && primarySeries ? (
          <TornadoChartView component={component} linkingEnabled={canLink} />
        ) : chartType === 'vsm' && primarySeries ? (
          <VsmChartView component={component} linkingEnabled={canLink} />
        ) : chartType === 'andon' && primarySeries ? (
          <AndonBoardView component={component} linkingEnabled={canLink} />
        ) : chartType === 'sankey' && primarySeries ? (
          <SankeyChartView component={component} linkingEnabled={canLink} />
        ) : histogramAnalysis && histogramAnalysis.status === 'empty' ? (
          <div className="text-xs text-slate-400 py-8 text-center">暂无直方图有效样本</div>
        ) : spcAnalysis && spcAnalysis.status === 'empty' ? (
          <div className="text-xs text-slate-400 py-8 text-center">暂无有效 SPC 样本数据</div>
        ) : (
          <div style={{ height: `${chartHeight}px` }} className="w-full">
            <ResponsiveContainer width="100%" height="100%">
              {prodAttainment ? (
                <ComposedChart
                  data={prodAttainment.points}
                  margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey="bucket"
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  <Legend wrapperStyle={A2UI_LEGEND_STYLE} />
                  <Bar
                    dataKey="actual"
                    name={`当期实际 (${prodAttainment.unit || '数量'})`}
                    fill="#BFDBFE"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={32}
                  />
                  <Line
                    type="monotone"
                    dataKey="cumActual"
                    name="累计实际 (截断至最新观测)"
                    stroke={A2UI_SERIES_COLORS[0]}
                    strokeWidth={2.4}
                    connectNulls={false}
                    dot={{ r: 3.5, fill: A2UI_SERIES_COLORS[0] }}
                    activeDot={{ r: 5.5 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="cumPlan"
                    name="累计计划"
                    stroke={A2UI_STATUS_COLORS.neutral.mark}
                    strokeWidth={1.8}
                    strokeDasharray="5 3"
                    dot={false}
                  />
                </ComposedChart>
              ) : resourceLoad ? (
                <ComposedChart
                  data={resourceLoad.chartData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={component.xKey}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[0, resourceLoad.yMax]}
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  <Legend wrapperStyle={A2UI_LEGEND_STYLE} />
                  {resourceLoad.loadSeries.map((s, idx) => (
                    <Bar
                      key={s.dataKey}
                      stackId="rl_load"
                      dataKey={s.dataKey}
                      name={s.name}
                      fill={getSeriesColor(idx, s.color)}
                      maxBarSize={38}
                    />
                  ))}
                  <Line
                    type="monotone"
                    dataKey="__capacity"
                    name={`可用产能 (${resourceLoad.unit})`}
                    stroke={A2UI_STATUS_COLORS.danger.mark}
                    strokeWidth={2}
                    strokeDasharray="5 3"
                    connectNulls={false}
                    dot={{ r: 3.5, fill: A2UI_STATUS_COLORS.danger.mark }}
                  />
                </ComposedChart>
              ) : treemapAnalysis && primarySeries ? (
                <Treemap
                  data={treemapAnalysis.nodes}
                  dataKey="value"
                  nameKey="name"
                  aspectRatio={4 / 3}
                  isAnimationActive={false}
                  content={(nodeProps) => {
                    const { x = 0, y = 0, width = 0, height = 0, depth = 0, name = '', index = 0, value = 0, children } = nodeProps;
                    if (depth === 0 || width <= 2 || height <= 2) {
                      return <g />;
                    }
                    const isLeaf = !children || children.length === 0;
                    if (!isLeaf) {
                      return (
                        <g>
                          <rect
                            x={x}
                            y={y}
                            width={width}
                            height={height}
                            fill="none"
                            stroke="#94A3B8"
                            strokeWidth={1.5}
                          />
                        </g>
                      );
                    }
                    const fill = SERIES_COLORS[index % SERIES_COLORS.length];
                    const showName = width > 44 && height > 24;
                    const showVal = width > 56 && height > 42;
                    return (
                      <g
                        className={canLink ? 'cursor-pointer' : undefined}
                        onClick={
                          canLink
                            ? () => toggleFilter(component.xKey, String(name), component.title)
                            : undefined
                        }
                      >
                        <rect
                          x={x}
                          y={y}
                          width={width}
                          height={height}
                          rx={3}
                          fill={fill}
                          fillOpacity={0.86}
                          stroke="#FFFFFF"
                          strokeWidth={2}
                        />
                        {showName && (
                          <text
                            x={x + 6}
                            y={y + 16}
                            fill="#FFFFFF"
                            fontSize={11}
                            fontWeight={600}
                            fontFamily={A2UI_FONTS.sans}
                          >
                            {String(name).slice(0, Math.max(3, Math.floor((width - 10) / 11)))}
                          </text>
                        )}
                        {showVal && (
                          <text
                            x={x + 6}
                            y={y + 32}
                            fill="#F8FAFC"
                            fontSize={11}
                            fontFamily={A2UI_FONTS.mono}
                          >
                            {Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}
                            {component.thresholds?.unit || ''}
                          </text>
                        )}
                      </g>
                    );
                  }}
                >
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const node = payload[0].payload as {
                        name?: string;
                        value?: number;
                        group?: string;
                        sharePct?: number;
                      };
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">
                            {node.group ? `${node.group} / ` : ''}
                            {node.name}
                          </div>
                          <div className="font-mono tabular-nums text-blue-700">
                            {primarySeries.name}: {Number(node.value ?? 0).toLocaleString('zh-CN')}
                            {component.thresholds?.unit || ''}
                            {node.sharePct !== undefined ? ` (${node.sharePct}%)` : ''}
                          </div>
                        </div>
                      );
                    }}
                  />
                </Treemap>
              ) : yamazumiAnalysis ? (
                <BarChart
                  data={component.data}
                  margin={{ top: 10, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={component.xKey}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[
                      0,
                      (maxVal: number) =>
                        yamazumiAnalysis.taktTime
                          ? Math.max(maxVal, Math.ceil(yamazumiAnalysis.taktTime * 1.12))
                          : maxVal,
                    ]}
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {yamazumiAnalysis.taktTime !== undefined && (
                    <ReferenceLine
                      y={yamazumiAnalysis.taktTime}
                      stroke={A2UI_STATUS_COLORS.danger.mark}
                      strokeDasharray="5 4"
                      strokeWidth={1.8}
                      label={a2uiRefLabel(
                        `Takt ${yamazumiAnalysis.taktTime}${component.thresholds?.unit || ''}`,
                        A2UI_STATUS_COLORS.danger.text
                      )}
                    />
                  )}
                  {component.series.map((s, idx) => {
                    const color = getSeriesColor(idx, s.color);
                    return (
                      <Bar
                        key={s.dataKey}
                        stackId="yamazumi"
                        dataKey={s.dataKey}
                        name={s.name}
                        fill={color}
                        maxBarSize={42}
                        className={canLink ? 'cursor-pointer' : undefined}
                        onClick={
                          canLink
                            ? (entry) => {
                                const row = (entry?.payload ?? entry) as Record<string, unknown>;
                                const val = String(row?.[component.xKey] ?? row?.[linkDimension] ?? '');
                                if (val) toggleFilter(component.xKey, val, component.title);
                              }
                            : undefined
                        }
                      >
                        {component.data.map((row, rIdx) => (
                          <Cell
                            key={`yam_cell_${rIdx}`}
                            fill={color}
                            fillOpacity={isRowHighlighted(row) ? 1 : 0.25}
                          />
                        ))}
                      </Bar>
                    );
                  })}
                </BarChart>
              ) : histogramAnalysis && primarySeries ? (
                <BarChart
                  data={histogramAnalysis.bins}
                  barCategoryGap={2}
                  margin={{ top: 10, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey="label"
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={50}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as (typeof histogramAnalysis.bins)[number];
                      const pct =
                        histogramAnalysis.sampleCount > 0
                          ? ((pt.count / histogramAnalysis.sampleCount) * 100).toFixed(1)
                          : '0.0';
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">区间: {pt.label}</div>
                          <div className="font-mono tabular-nums text-blue-700">
                            频数: {pt.count} ({pct}%)
                          </div>
                          {pt.outOfSpec && (
                            <div className="text-red-600 font-medium">超出规格限 (LSL/USL)</div>
                          )}
                        </div>
                      );
                    }}
                  />
                  {histogramAnalysis.lslBinLabel && (
                    <ReferenceLine
                      x={histogramAnalysis.lslBinLabel}
                      stroke={A2UI_STATUS_COLORS.danger.mark}
                      strokeDasharray="4 4"
                      label={a2uiRefLabel(
                        `LSL ${histogramAnalysis.lsl}`,
                        A2UI_STATUS_COLORS.danger.text,
                        'insideTopLeft'
                      )}
                    />
                  )}
                  {histogramAnalysis.targetBinLabel && (
                    <ReferenceLine
                      x={histogramAnalysis.targetBinLabel}
                      stroke={A2UI_STATUS_COLORS.positive.mark}
                      strokeDasharray="3 3"
                      label={a2uiRefLabel(
                        `目标 ${histogramAnalysis.target}`,
                        A2UI_STATUS_COLORS.positive.text,
                        'top'
                      )}
                    />
                  )}
                  {histogramAnalysis.uslBinLabel && (
                    <ReferenceLine
                      x={histogramAnalysis.uslBinLabel}
                      stroke={A2UI_STATUS_COLORS.danger.mark}
                      strokeDasharray="4 4"
                      label={a2uiRefLabel(
                        `USL ${histogramAnalysis.usl}`,
                        A2UI_STATUS_COLORS.danger.text,
                        'insideTopRight'
                      )}
                    />
                  )}
                  <Bar
                    dataKey="count"
                    name="频数"
                    radius={[3, 3, 0, 0]}
                    maxBarSize={44}
                  >
                    {histogramAnalysis.bins.map((b, bIdx) => (
                      <Cell
                        key={`hist_cell_${bIdx}`}
                        fill={b.outOfSpec ? '#DC2626' : getSeriesColor(0, primarySeries.color)}
                      />
                    ))}
                  </Bar>
                </BarChart>
              ) : quadrantAnalysis && primarySeries ? (
                <ScatterChart margin={{ top: 12, right: 16, left: 4, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={A2UI_SURFACE.grid} />
                  <XAxis
                    type="number"
                    dataKey="x"
                    name={component.xKey}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    type="number"
                    dataKey="y"
                    name={primarySeries.name}
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <ZAxis range={[76, 76]} />
                  <ReferenceLine
                    x={quadrantAnalysis.xMid}
                    stroke={A2UI_STATUS_COLORS.neutral.mark}
                    strokeDasharray="4 4"
                    label={a2uiRefLabel(
                      `X=${quadrantAnalysis.xMid}`,
                      A2UI_STATUS_COLORS.neutral.text,
                      'insideTopRight'
                    )}
                  />
                  <ReferenceLine
                    y={quadrantAnalysis.yMid}
                    stroke={A2UI_STATUS_COLORS.neutral.mark}
                    strokeDasharray="4 4"
                    label={a2uiRefLabel(
                      `Y=${quadrantAnalysis.yMid}`,
                      A2UI_STATUS_COLORS.neutral.text,
                      'insideTopLeft'
                    )}
                  />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as (typeof quadrantAnalysis.points)[number];
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">{pt.label}</div>
                          <div className="text-[11px] text-slate-500">{pt.quadrantName}</div>
                          <div className="text-slate-600 font-mono tabular-nums">
                            {component.xKey}: {pt.x}
                          </div>
                          <div className="text-blue-700 font-mono tabular-nums">
                            {primarySeries.name}: {pt.y}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter
                    name={primarySeries.name}
                    data={quadrantAnalysis.points}
                    className={canLink ? 'cursor-pointer' : undefined}
                    onClick={
                      canLink
                        ? (entry) => {
                            const pt = (entry?.payload ?? entry) as {
                              label?: string;
                              rawRow?: Record<string, unknown>;
                            };
                            const val = String(pt?.rawRow?.[linkDimension] ?? pt?.label ?? '');
                            if (val) toggleFilter(linkDimension, val, component.title);
                          }
                        : undefined
                    }
                  >
                    {quadrantAnalysis.points.map((pt, rIdx) => {
                      const qColor =
                        pt.quadrant === 'q1'
                          ? A2UI_SERIES_COLORS[0]
                          : pt.quadrant === 'q2'
                            ? A2UI_STATUS_COLORS.warning.mark
                            : pt.quadrant === 'q3'
                              ? A2UI_STATUS_COLORS.neutral.mark
                              : A2UI_STATUS_COLORS.positive.mark;
                      return (
                        <Cell
                          key={`quad_cell_${rIdx}`}
                          fill={qColor}
                          fillOpacity={isRowHighlighted(pt.rawRow) ? 0.92 : 0.22}
                        />
                      );
                    })}
                  </Scatter>
                </ScatterChart>
              ) : paretoData && primarySeries ? (
                <ComposedChart
                  data={paretoData}
                  margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey="label"
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    domain={[0, 100]}
                    tickFormatter={(v) => `${v}%`}
                    tick={a2uiRightAxisTick(A2UI_STATUS_COLORS.warning.text)}
                    axisLine={false}
                    tickLine={false}
                    width={42}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as (typeof paretoData)[number];
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">{pt.label}</div>
                          <div className="text-blue-700 font-mono tabular-nums">
                            {primarySeries.name}: {pt.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ({pt.sharePct}%)
                          </div>
                          <div className="text-amber-700 font-mono tabular-nums">
                            累计占比: {pt.cumPct}%
                          </div>
                        </div>
                      );
                    }}
                  />
                  <ReferenceLine
                    yAxisId="right"
                    y={80}
                    stroke={A2UI_STATUS_COLORS.danger.mark}
                    strokeDasharray="4 4"
                    label={a2uiRefLabel('80%', A2UI_STATUS_COLORS.danger.text, 'insideTopRight')}
                  />
                  <Bar
                    yAxisId="left"
                    dataKey="value"
                    name={primarySeries.name}
                    fill={getSeriesColor(0, primarySeries.color)}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={36}
                    className={canLink ? 'cursor-pointer' : undefined}
                    onClick={
                      canLink
                        ? (entry) => {
                            const pt = (entry?.payload ?? entry) as { label?: string };
                            if (pt?.label) toggleFilter(linkDimension, pt.label, component.title);
                          }
                        : undefined
                    }
                  >
                    {paretoData.map((pt, rIdx) => (
                      <Cell
                        key={`pareto_cell_${rIdx}`}
                        fill={pt.cumPct <= 80.5 ? getSeriesColor(0, primarySeries.color) : '#94A3B8'}
                        fillOpacity={isRowHighlighted(pt.rawRow) ? 1 : 0.25}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="right"
                    type="monotone"
                    dataKey="cumPct"
                    name="累计占比 %"
                    stroke={A2UI_STATUS_COLORS.warning.mark}
                    strokeWidth={2.2}
                    dot={{ r: 3.5, fill: A2UI_STATUS_COLORS.warning.mark }}
                    activeDot={{ r: 5.5 }}
                  />
                </ComposedChart>
              ) : waterfallData && primarySeries ? (
                <BarChart
                  data={waterfallData.rows}
                  margin={{ top: 8, right: 12, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey="label"
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  <ReferenceLine y={0} stroke={A2UI_SURFACE.axisLine} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as (typeof waterfallData.rows)[number];
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">{pt.label}</div>
                          <div className="font-mono tabular-nums text-slate-700">
                            {pt.kind === 'start'
                              ? `初始基数: ${pt.delta.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
                              : pt.kind === 'total'
                                ? `净值汇总: ${pt.delta.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`
                                : `变化量: ${pt.delta >= 0 ? '+' : ''}${pt.delta.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`}
                          </div>
                          <div className="text-slate-500 font-mono tabular-nums">
                            阶段后累计: {pt.runningTotal.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="base" stackId="wf" fill="transparent" isAnimationActive={false} />
                  <Bar
                    dataKey="magnitude"
                    stackId="wf"
                    name={primarySeries.name}
                    radius={[3, 3, 3, 3]}
                    maxBarSize={38}
                    className={canLink ? 'cursor-pointer' : undefined}
                    onClick={
                      canLink
                        ? (entry) => {
                            const pt = (entry?.payload ?? entry) as { label?: string };
                            if (pt?.label) toggleFilter(linkDimension, pt.label, component.title);
                          }
                        : undefined
                    }
                  >
                    {waterfallData.rows.map((pt, rIdx) => {
                      const color =
                        pt.kind === 'start'
                          ? A2UI_SERIES_COLORS[0]
                          : pt.kind === 'total'
                            ? '#0F172A'
                            : pt.kind === 'positive'
                              ? A2UI_STATUS_COLORS.positive.mark
                              : A2UI_STATUS_COLORS.danger.mark;
                      return (
                        <Cell
                          key={`wf_cell_${rIdx}`}
                          fill={color}
                          fillOpacity={isRowHighlighted(pt.rawRow) ? 1 : 0.25}
                        />
                      );
                    })}
                  </Bar>
                </BarChart>
              ) : spcAnalysis && primarySeries ? (
                <LineChart
                  data={spcAnalysis.points}
                  margin={{ top: 10, right: spcLabelWidth, left: 0, bottom: 2 }}
                  onClick={
                    canLink
                      ? (state) => {
                          const label = state?.activeLabel;
                          if (label !== undefined && label !== null) {
                            toggleFilter(linkDimension, String(label), component.title);
                          }
                        }
                      : undefined
                  }
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey="label"
                    interval="preserveStartEnd"
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[
                      (minVal: number) =>
                        Math.min(minVal, spcAnalysis.lcl) -
                        (spcAnalysis.sigma > 0
                          ? spcAnalysis.sigma
                          : Math.max(Math.abs(spcAnalysis.ucl - spcAnalysis.lcl) / 6, 1)) *
                          0.4,
                      (maxVal: number) =>
                        Math.max(maxVal, spcAnalysis.ucl) +
                        (spcAnalysis.sigma > 0
                          ? spcAnalysis.sigma
                          : Math.max(Math.abs(spcAnalysis.ucl - spcAnalysis.lcl) / 6, 1)) *
                          0.4,
                    ]}
                    tickFormatter={spcAxis}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={spcAxisWidth}
                  />
                  <ReferenceArea
                    y1={spcAnalysis.lcl}
                    y2={spcAnalysis.ucl}
                    fill={A2UI_SURFACE.areaHighlight}
                    fillOpacity={0.65}
                  />
                  <ReferenceLine
                    y={spcAnalysis.ucl}
                    stroke={A2UI_STATUS_COLORS.danger.mark}
                    strokeDasharray="4 4"
                    label={a2uiRefLabel(
                      `UCL ${spcLimit(spcAnalysis.ucl)}`,
                      A2UI_STATUS_COLORS.danger.text,
                      'right'
                    )}
                  />
                  <ReferenceLine
                    y={spcAnalysis.cl}
                    stroke={A2UI_STATUS_COLORS.positive.mark}
                    strokeDasharray="3 3"
                    label={a2uiRefLabel(
                      `CL ${spcLimit(spcAnalysis.cl)}`,
                      A2UI_STATUS_COLORS.positive.text,
                      'right'
                    )}
                  />
                  <ReferenceLine
                    y={spcAnalysis.lcl}
                    stroke={A2UI_STATUS_COLORS.danger.mark}
                    strokeDasharray="4 4"
                    label={a2uiRefLabel(
                      `LCL ${spcLimit(spcAnalysis.lcl)}`,
                      A2UI_STATUS_COLORS.danger.text,
                      'right'
                    )}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as (typeof spcAnalysis.points)[number];
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          <div className="font-display font-semibold text-slate-900">{pt.label}</div>
                          <div className="font-mono tabular-nums text-blue-700">
                            {primarySeries.name}: {pt.value.toLocaleString('zh-CN', { maximumFractionDigits: 3 })}
                          </div>
                          {pt.outOfControl && (
                            <div className="text-red-600 font-medium">超出控制限 (UCL/LCL)</div>
                          )}
                          {pt.runRule7 && (
                            <div className="text-amber-700 font-medium">连续 7 点位于中心线同侧</div>
                          )}
                        </div>
                      );
                    }}
                  />
                  <Line
                    type="linear"
                    dataKey="value"
                    name={primarySeries.name}
                    stroke={A2UI_SERIES_COLORS[0]}
                    strokeWidth={2}
                    connectNulls={false}
                    dot={(dotProps: { cx?: number; cy?: number; index?: number; payload?: unknown }) => {
                      const cx = dotProps.cx;
                      const cy = dotProps.cy;
                      const pt = dotProps.payload as (typeof spcAnalysis.points)[number] | undefined;
                      if (typeof cx !== 'number' || typeof cy !== 'number' || !pt) {
                        return <g key={`spc_empty_${dotProps.index ?? 0}`} />;
                      }
                      const fill = pt.outOfControl
                        ? A2UI_STATUS_COLORS.danger.mark
                        : pt.runRule7
                          ? A2UI_STATUS_COLORS.warning.mark
                          : A2UI_SERIES_COLORS[0];
                      const r = pt.outOfControl || pt.runRule7 ? 5 : 3.5;
                      return (
                        <circle
                          key={`spc_dot_${dotProps.index ?? pt.label}`}
                          cx={cx}
                          cy={cy}
                          r={r}
                          fill={fill}
                          stroke="#FFFFFF"
                          strokeWidth={1.5}
                          className={canLink ? 'cursor-pointer' : undefined}
                        />
                      );
                    }}
                    activeDot={{ r: 6 }}
                  />
                </LineChart>
              ) : chartType === 'combo' ? (
                <ComposedChart
                  data={component.data}
                  margin={{ top: 6, right: useDualAxis ? 8 : 10, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  {component.series.length > 1 && (
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tickFormatter={formatAxisNumber}
                      tick={a2uiRightAxisTick(getSeriesColor(1, component.series[1]?.color))}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                  )}
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {component.series.map((s, idx) => {
                    const color = getSeriesColor(idx, s.color);
                    if (idx === 0) {
                      return (
                        <Bar
                          key={s.dataKey}
                          yAxisId="left"
                          dataKey={s.dataKey}
                          name={s.name}
                          fill={color}
                          radius={[4, 4, 0, 0]}
                          maxBarSize={36}
                          className={canLink ? 'cursor-pointer' : undefined}
                          onClick={
                            canLink
                              ? (entry) => {
                                  const row = (entry?.payload ?? entry) as Record<string, unknown>;
                                  const val = String(row?.[linkDimension] ?? '');
                                  if (val) toggleFilter(linkDimension, val, component.title);
                                }
                              : undefined
                          }
                        >
                          {component.data.map((row, rIdx) => (
                            <Cell
                              key={`combo_cell_${rIdx}`}
                              fill={color}
                              fillOpacity={isRowHighlighted(row) ? 1 : 0.25}
                            />
                          ))}
                        </Bar>
                      );
                    }
                    return (
                      <Line
                        key={s.dataKey}
                        yAxisId={component.series.length > 1 ? 'right' : 'left'}
                        type="monotone"
                        dataKey={s.dataKey}
                        name={s.name}
                        stroke={color}
                        strokeWidth={2.2}
                        dot={{ r: 3.5, fill: color }}
                        activeDot={{ r: 5.5 }}
                      />
                    );
                  })}
                </ComposedChart>
              ) : chartType === 'bar' || chartType === 'stacked_bar' ? (
                <BarChart
                  data={component.data}
                  margin={{ top: 6, right: useDualAxis ? 8 : 10, left: 0, bottom: 2 }}
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  {useDualAxis && chartType === 'bar' && (
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tickFormatter={formatAxisNumber}
                      tick={a2uiRightAxisTick(getSeriesColor(1, component.series[1]?.color))}
                      axisLine={false}
                      tickLine={false}
                      width={52}
                    />
                  )}
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {component.series.map((s, idx) => {
                    const color = getSeriesColor(idx, s.color);
                    return (
                      <Bar
                        key={s.dataKey}
                        yAxisId={useDualAxis && chartType === 'bar' && idx === 1 ? 'right' : 'left'}
                        stackId={chartType === 'stacked_bar' ? 'stack' : undefined}
                        dataKey={s.dataKey}
                        name={s.name}
                        fill={color}
                        radius={chartType === 'stacked_bar' ? [0, 0, 0, 0] : [4, 4, 0, 0]}
                        maxBarSize={38}
                        className={canLink ? 'cursor-pointer' : undefined}
                        onClick={
                          canLink
                            ? (entry) => {
                                const row = (entry?.payload ?? entry) as Record<string, unknown>;
                                const val = String(row?.[linkDimension] ?? '');
                                if (val) toggleFilter(linkDimension, val, component.title);
                              }
                            : undefined
                        }
                      >
                        {component.data.map((row, rIdx) => (
                          <Cell
                            key={`bar_cell_${rIdx}`}
                            fill={color}
                            fillOpacity={isRowHighlighted(row) ? 1 : 0.25}
                          />
                        ))}
                      </Bar>
                    );
                  })}
                </BarChart>
              ) : chartType === 'radar' ? (
                <RadarChart data={component.data} cx="50%" cy="50%" outerRadius="72%">
                  <PolarGrid stroke={A2UI_SURFACE.grid} />
                  <PolarAngleAxis dataKey={linkDimension} tick={A2UI_AXIS_TICK} />
                  <PolarRadiusAxis tick={{ ...A2UI_MONO_AXIS_TICK, fill: A2UI_STATUS_COLORS.neutral.mark }} />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {component.series.map((s, idx) => {
                    const color = getSeriesColor(idx, s.color);
                    return (
                      <Radar
                        key={s.dataKey}
                        name={s.name}
                        dataKey={s.dataKey}
                        stroke={color}
                        fill={color}
                        fillOpacity={0.18}
                      />
                    );
                  })}
                </RadarChart>
              ) : chartType === 'line' ? (
                <LineChart
                  data={component.data}
                  margin={{ top: 6, right: 10, left: 0, bottom: 2 }}
                  onClick={
                    canLink
                      ? (state) => {
                          const label = state?.activeLabel;
                          if (label !== undefined && label !== null) {
                            toggleFilter(linkDimension, String(label), component.title);
                          }
                        }
                      : undefined
                  }
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {component.series.map((s, idx) => (
                    <Line
                      key={s.dataKey}
                      type="monotone"
                      dataKey={s.dataKey}
                      name={s.name}
                      stroke={s.color || SERIES_COLORS[idx % SERIES_COLORS.length]}
                      strokeWidth={2}
                      connectNulls={false}
                      dot={{ r: 3.5, className: canLink ? 'cursor-pointer' : undefined }}
                      activeDot={{ r: 5.5 }}
                    />
                  ))}
                </LineChart>
              ) : chartType === 'area' ? (
                <AreaChart
                  data={component.data}
                  margin={{ top: 6, right: 10, left: 0, bottom: 2 }}
                  onClick={
                    canLink
                      ? (state) => {
                          const label = state?.activeLabel;
                          if (label !== undefined && label !== null) {
                            toggleFilter(linkDimension, String(label), component.title);
                          }
                        }
                      : undefined
                  }
                >
                  <CartesianGrid {...A2UI_GRID_PROPS} />
                  <XAxis
                    dataKey={linkDimension}
                    tick={A2UI_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                  />
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={A2UI_LEGEND_STYLE} />}
                  {component.series.map((s, idx) => {
                    const color = s.color || SERIES_COLORS[idx % SERIES_COLORS.length];
                    return (
                      <Area
                        key={s.dataKey}
                        type="monotone"
                        dataKey={s.dataKey}
                        name={s.name}
                        stroke={color}
                        fill={color}
                        fillOpacity={0.14}
                        strokeWidth={2}
                        connectNulls={false}
                      />
                    );
                  })}
                </AreaChart>
              ) : chartType === 'scatter' && primarySeries ? (
                <ScatterChart margin={{ top: 10, right: 16, left: 4, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={A2UI_SURFACE.grid} />
                  <XAxis
                    type="number"
                    dataKey={component.xKey}
                    name={component.xKey}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={A2UI_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    type="number"
                    dataKey={primarySeries.dataKey}
                    name={primarySeries.name}
                    tickFormatter={formatAxisNumber}
                    tick={A2UI_MONO_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                    width={58}
                  />
                  <ZAxis range={[70, 70]} />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as Record<string, unknown>;
                      const labelVal = component.labelKey ? pt[component.labelKey] : undefined;
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.08)] text-xs space-y-1">
                          {labelVal !== undefined && (
                            <div className="font-display font-semibold text-slate-900">{String(labelVal)}</div>
                          )}
                          <div className="text-slate-600 font-mono tabular-nums">
                            {component.xKey}: {String(pt[component.xKey] ?? '-')}
                          </div>
                          <div className="text-blue-700 font-mono tabular-nums">
                            {primarySeries.name}: {String(pt[primarySeries.dataKey] ?? '-')}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter
                    name={primarySeries.name}
                    data={component.data}
                    className={canLink ? 'cursor-pointer' : undefined}
                    onClick={
                      canLink
                        ? (entry) => {
                            const pt = (entry?.payload ?? entry) as Record<string, unknown>;
                            const val = String(pt?.[linkDimension] ?? '');
                            if (val) toggleFilter(linkDimension, val, component.title);
                          }
                        : undefined
                    }
                  >
                    {component.data.map((row, rIdx) => (
                      <Cell
                        key={`sc_cell_${rIdx}`}
                        fill={primarySeries.color || SERIES_COLORS[0]}
                        fillOpacity={isRowHighlighted(row) ? 0.95 : 0.22}
                      />
                    ))}
                  </Scatter>
                </ScatterChart>
              ) : (
                <PieChart>
                  <Tooltip
                    contentStyle={A2UI_TOOLTIP_STYLE}
                    labelStyle={A2UI_TOOLTIP_LABEL_STYLE}
                    itemStyle={A2UI_TOOLTIP_ITEM_STYLE}
                  />
                  <Legend wrapperStyle={A2UI_LEGEND_STYLE} />
                  <Pie
                    data={component.data}
                    dataKey={component.series[0]?.dataKey}
                    nameKey={linkDimension}
                    cx="50%"
                    cy="50%"
                    innerRadius={44}
                    outerRadius={76}
                    paddingAngle={2}
                    className={canLink ? 'cursor-pointer' : undefined}
                    onClick={
                      canLink
                        ? (entry) => {
                            const row = (entry?.payload ?? entry) as Record<string, unknown>;
                            const val = String(row?.[linkDimension] ?? entry?.name ?? '');
                            if (val) toggleFilter(linkDimension, val, component.title);
                          }
                        : undefined
                    }
                  >
                    {component.data.map((row, idx) => (
                      <Cell
                        key={`cell_${idx}`}
                        fill={SERIES_COLORS[idx % SERIES_COLORS.length]}
                        fillOpacity={isRowHighlighted(row) ? 1 : 0.25}
                      />
                    ))}
                  </Pie>
                </PieChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </div>
      {(component.meta?.source ||
        component.meta?.unit ||
        component.thresholds?.unit ||
        component.meta?.coverage ||
        component.meta?.timeRange ||
        component.meta?.asOf ||
        component.meta?.timezone ||
        component.meta?.totalRows !== undefined ||
        extraMetaNotes.length > 0) && (
        <div className="px-4 py-1.5 bg-slate-50/50 border-t border-slate-100 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
          {component.meta?.source && <span>来源: {component.meta.source}</span>}
          {(component.meta?.unit || component.thresholds?.unit) && (
            <span>单位: {component.meta?.unit || component.thresholds?.unit}</span>
          )}
          {component.meta?.coverage ? (
            <span>范围: {component.meta.coverage}</span>
          ) : (
            component.meta?.timeRange &&
            (component.meta.timeRange.start || component.meta.timeRange.end) && (
              <span>
                时间窗: {component.meta.timeRange.start || ''} ~ {component.meta.timeRange.end || ''}
              </span>
            )
          )}
          {component.meta?.asOf && <span>观测截至: {component.meta.asOf}</span>}
          {component.meta?.timezone && <span>时区: {component.meta.timezone}</span>}
          {component.meta?.totalRows !== undefined && (
            <span className="font-mono tabular-nums">
              分析样本 {component.meta.totalRows} 条
              {component.meta.validRows !== undefined &&
              component.meta.validRows !== component.meta.totalRows
                ? ` (有效 ${component.meta.validRows})`
                : ''}
              {component.meta.truncatedForDisplay && component.meta.displayedRows !== undefined
                ? ` · 展示 ${component.meta.displayedRows} 点`
                : ''}
            </span>
          )}
          {extraMetaNotes.length > 0 && (
            <span className="text-slate-600">{extraMetaNotes.join('；')}</span>
          )}
        </div>
      )}
    </div>
  );
}

function isCorrelationPreset(preset?: string): boolean {
  return preset === 'correlation_matrix';
}

function DataTableCard({
  component,
  linkingEnabled = false,
}: {
  component: Extract<A2UIComponent, { kind: 'table' }>;
  linkingEnabled?: boolean;
}) {
  const [showSql, setShowSql] = useState(false);
  const [showInlineBars, setShowInlineBars] = useState(true);
  const { activeFilter, toggleFilter, clearFilter } = useContext(SurfaceLinkContext);
  const canLink = Boolean(linkingEnabled || component.linked);

  const numericCols = new Set(
    component.columns.filter((col) => {
      const sample = component.rows.find((r) => r[col] !== null && r[col] !== undefined)?.[col];
      return typeof sample === 'number';
    })
  );

  const primaryTextCol = component.columns.find((col) => !numericCols.has(col)) || component.columns[0];

  const filteredRows =
    canLink && activeFilter
      ? component.rows.filter((row) => {
          if (activeFilter.field in row && String(row[activeFilter.field] ?? '') === activeFilter.value) {
            return true;
          }
          return component.columns.some((col) => String(row[col] ?? '') === activeFilter.value);
        })
      : component.rows;

  const isTableFiltered = Boolean(canLink && activeFilter && filteredRows.length < component.rows.length);
  const visibleRows = isTableFiltered ? filteredRows : component.rows;

  const colMaxMap = new Map<string, number>();
  numericCols.forEach((col) => {
    const maxVal = Math.max(
      ...visibleRows.map((r) => {
        const v = Number(r[col]);
        return Number.isFinite(v) && v > 0 ? v : 0;
      }),
      0
    );
    if (maxVal > 0) colMaxMap.set(col, maxVal);
  });

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2 min-w-0">
          <h4 className="font-display text-xs sm:text-sm font-semibold text-slate-900 truncate">
            {component.title}
          </h4>
          <span className="text-xs text-slate-500 tabular-nums shrink-0">
            {isTableFiltered
              ? `已联动筛选 ${visibleRows.length} / ${component.rows.length} 行`
              : `${component.rows.length} 行`}
          </span>
          {isTableFiltered && (
            <button
              type="button"
              onClick={clearFilter}
              className="text-[11px] text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap shrink-0"
            >
              显示全部
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {colMaxMap.size > 0 && (
            <button
              type="button"
              onClick={() => setShowInlineBars((v) => !v)}
              title="切换表内微条形图"
              className={`p-1.5 rounded-md border transition-colors ${
                showInlineBars
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <BarChart2 className="w-3.5 h-3.5" />
            </button>
          )}
          {component.sqlRef && (
            <button
              type="button"
              onClick={() => setShowSql((v) => !v)}
              title="查看底层 SQL"
              className={`p-1.5 rounded-md border transition-colors ${
                showSql
                  ? 'border-blue-200 bg-blue-50 text-blue-700'
                  : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => exportCsv(component.title, component.columns, visibleRows)}
            title="导出 CSV"
            className="p-1.5 rounded-md border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showSql && component.sqlRef && (
        <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 text-[11px] font-mono text-slate-700 overflow-x-auto">
          {component.sqlRef}
        </div>
      )}

      <div className="overflow-x-auto max-h-[300px]">
        <table className="w-full text-left border-collapse text-xs">
          <thead className="bg-slate-50 sticky top-0 z-10 border-b border-slate-200">
            <tr>
              {component.columns.map((col) => (
                <th
                  key={col}
                  className={`px-3.5 py-2 font-semibold text-slate-700 whitespace-nowrap ${
                    numericCols.has(col) ? 'text-right' : 'text-left'
                  }`}
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visibleRows.map((row, rIdx) => {
              const rowKeyVal = primaryTextCol ? String(row[primaryTextCol] ?? '') : '';
              const isSelectedRow = Boolean(canLink && activeFilter && rowKeyVal === activeFilter.value);
              return (
                <tr
                  key={rIdx}
                  onClick={
                    canLink
                      ? () => {
                          if (primaryTextCol && rowKeyVal) {
                            toggleFilter(primaryTextCol, rowKeyVal, component.title);
                          }
                        }
                      : undefined
                  }
                  className={`transition-colors ${canLink ? 'cursor-pointer' : ''} ${
                    isSelectedRow ? 'bg-blue-50/70' : 'hover:bg-slate-50/80'
                  }`}
                >
                  {component.columns.map((col) => {
                    const val = row[col];
                    const isNum = numericCols.has(col);
                    const maxVal = colMaxMap.get(col) || 0;
                    const numVal = typeof val === 'number' && val > 0 ? val : 0;
                    const barPct =
                      showInlineBars && isNum && maxVal > 0
                        ? Math.min(100, (numVal / maxVal) * 100)
                        : 0;

                    return (
                      <td
                        key={col}
                        className={`px-3.5 py-2 text-slate-700 whitespace-nowrap relative ${
                          isNum ? 'text-right font-mono tabular-nums' : 'text-left'
                        }`}
                      >
                        {barPct > 0 && (
                          <div
                            className="absolute inset-y-1 right-1 rounded bg-blue-50 pointer-events-none"
                            style={{ width: `calc(${barPct}% - 4px)`, maxWidth: '88%' }}
                          />
                        )}
                        <span className="relative z-10">
                          {val === null || val === undefined
                            ? '—'
                            : typeof val === 'number'
                              ? val.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
                              : String(val)}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MetricGridCard({ component }: { component: Extract<A2UIComponent, { kind: 'metric_grid' }> }) {
  const { activeFilter } = useContext(SurfaceLinkContext);

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
      {(component.title || activeFilter) && (
        <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between gap-2 text-xs">
          <span className="font-display font-semibold text-slate-800">{component.title || '关键指标'}</span>
          {activeFilter && (
            <span className="text-blue-700 font-medium truncate">
              联动焦点: {activeFilter.value}
            </span>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
        {component.items.map((item, idx) => {
          const sparkColor =
            item.tone === 'positive'
              ? A2UI_STATUS_COLORS.positive.mark
              : item.tone === 'negative'
                ? A2UI_STATUS_COLORS.danger.mark
                : item.tone === 'warning'
                  ? A2UI_STATUS_COLORS.warning.mark
                  : A2UI_SERIES_COLORS[0];
          const sparkData =
            item.sparkline && item.sparkline.length >= 2
              ? item.sparkline.map((v, sIdx) => ({ idx: sIdx, v }))
              : null;

          return (
            <div key={idx} className="p-3.5 min-w-0 flex flex-col justify-between">
              <div>
                <div className="text-xs text-slate-500 truncate">{item.label}</div>
                <div className="mt-1 text-lg font-semibold text-slate-900 font-mono tabular-nums truncate">
                  {item.value}
                </div>
                {item.delta && (
                  <div
                    className={`mt-1 inline-flex items-center gap-1 text-[11px] font-medium tabular-nums ${
                      item.tone === 'positive'
                        ? 'text-emerald-700'
                        : item.tone === 'negative'
                          ? 'text-red-700'
                          : item.tone === 'warning'
                            ? 'text-amber-700'
                            : 'text-slate-600'
                    }`}
                  >
                    {item.tone === 'positive' && <ArrowUpRight className="w-3 h-3" />}
                    {item.tone === 'negative' && <ArrowDownRight className="w-3 h-3" />}
                    <span>{item.delta}</span>
                  </div>
                )}
              </div>

              {sparkData && (
                <div className="h-9 w-full mt-2">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={sparkData} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
                      <Area
                        type="monotone"
                        dataKey="v"
                        stroke={sparkColor}
                        fill={sparkColor}
                        fillOpacity={0.14}
                        strokeWidth={1.75}
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function formatInsightMarkdown(raw: string): string {
  // Break inline numbered clauses like "1. ... 2. ... 3. ..." into separate markdown list lines for crisp readability
  return raw
    .replace(/\s+(?=\d+\.\s)/g, '\n')
    .trim();
}

function InsightCard({ component }: { component: Extract<A2UIComponent, { kind: 'insight' }> }) {
  const toneMap = {
    info: {
      border: 'border-slate-200 bg-slate-50/80',
      icon: <Info className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />,
      label: '分析洞察',
    },
    positive: {
      border: 'border-emerald-200 bg-emerald-50/50',
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />,
      label: '正向亮点',
    },
    warning: {
      border: 'border-amber-200 bg-amber-50/50',
      icon: <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />,
      label: '风险提示',
    },
  }[component.tone || 'info'];

  return (
    <div className={`rounded-lg border p-3.5 h-full ${toneMap.border}`}>
      <div className="flex items-start gap-2.5">
        {toneMap.icon}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="font-display font-semibold text-slate-900">{component.title}</span>
            <span aria-hidden="true">·</span>
            <span>{toneMap.label}</span>
          </div>
          <div className="mt-1.5 text-xs text-slate-700 leading-relaxed space-y-1">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                p: ({ children }) => <p className="leading-relaxed">{children}</p>,
                ol: ({ children }) => <ol className="list-decimal pl-4 space-y-1">{children}</ol>,
                ul: ({ children }) => <ul className="list-disc pl-4 space-y-1">{children}</ul>,
                strong: ({ children }) => (
                  <strong className="font-semibold text-slate-900">{children}</strong>
                ),
                code: ({ children }) => (
                  <code className="px-1 py-0.5 rounded bg-white/80 border border-slate-200/70 font-mono text-[11px] text-slate-800">
                    {children}
                  </code>
                ),
              }}
            >
              {formatInsightMarkdown(component.summary)}
            </ReactMarkdown>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 图示：与聊天里的 ```diagram 同一套排版和净化；固定标注“示意”，避免被当成数据 */
function FigureCard({ component }: { component: Extract<A2UIComponent, { kind: 'figure' }> }) {
  return (
    <div data-testid="a2ui-figure">
      <SvgBlock code={JSON.stringify(component.figure)} lang="diagram" />
      <p className="-mt-1 px-1 text-[11px] text-slate-500">示意图：由模型归纳，不是测量数据</p>
    </div>
  );
}

function CompositeBlockCard({
  component,
}: {
  component: Extract<A2UIComponent, { kind: 'composite' }>;
}) {
  const linkingEnabled = Boolean(component.linked || component.linkField);
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 space-y-3 my-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-4 h-4 text-blue-700 shrink-0" />
          <div className="min-w-0">
            <h4 className="font-display text-sm font-semibold text-slate-900 truncate">{component.title}</h4>
            {component.subtitle && (
              <p className="text-xs text-slate-500 truncate">{component.subtitle}</p>
            )}
          </div>
        </div>
        {linkingEnabled && (
          <span className="text-[11px] text-slate-500 shrink-0">
            点击任意图形或表格行可跨视图联动筛选
          </span>
        )}
      </div>

      <A2UIComponentGroup
        components={component.children}
        forceTwoCol={component.layout === 'split_2' || component.layout === 'bento'}
        linkingEnabled={linkingEnabled}
      />
    </div>
  );
}

function getBaseColSpan(comp: A2UIComponent, autoPair: boolean): 5 | 6 | 7 | 12 {
  // Conclusions (insight), tables, metric grids, and nested composites span full row cleanly
  if (
    comp.kind === 'composite' ||
    comp.kind === 'metric_grid' ||
    comp.kind === 'table' ||
    comp.kind === 'insight' ||
    comp.kind === 'scenario'
  ) {
    return 12;
  }
  if (comp.kind === 'chart') {
    if (comp.layout === 'wide') return 7;
    if (comp.layout === 'narrow') return 5;
    if (comp.layout === 'half' || autoPair) return 6;
    return 12;
  }
  return 12;
}

function computePackedColSpans(components: A2UIComponent[], autoPair: boolean): number[] {
  const spans: number[] = components.map((c) => getBaseColSpan(c, autoPair));
  // Pack 12-col rows so no lone chart sits half-width with an empty column beside it
  let i = 0;
  while (i < spans.length) {
    if (spans[i] === 12) {
      i += 1;
      continue;
    }
    const next = i + 1 < spans.length ? spans[i + 1] : null;
    if (next !== null && next !== 12 && spans[i] + next <= 12) {
      if (spans[i] + next < 12) {
        spans[i] = 6;
        spans[i + 1] = 6;
      }
      i += 2;
    } else {
      spans[i] = 12;
      i += 1;
    }
  }
  return spans;
}

const COL_SPAN_CLASS: Record<number, string> = {
  5: 'md:col-span-5',
  6: 'md:col-span-6',
  7: 'md:col-span-7',
  12: 'md:col-span-12',
};

/** 试算组件的结果区复用本文件的指标卡 / 图表 / 表格 / 提示（经注入，避免与 ScenarioCard 互相 import） */
const SCENARIO_VIEWS: ScenarioViews = {
  MetricGrid: MetricGridCard,
  Chart: ChartCard,
  Table: DataTableCard,
  Insight: InsightCard,
};

export function A2UIComponentGroup({
  components,
  forceTwoCol = false,
  linkingEnabled,
}: {
  components: A2UIComponent[];
  forceTwoCol?: boolean;
  linkingEnabled?: boolean;
}) {
  if (components.length === 0) return null;

  const chartCount = components.filter((c) => c.kind === 'chart').length;
  const autoPair = forceTwoCol || chartCount >= 2;
  const spans = computePackedColSpans(components, autoPair);
  const groupLinked =
    linkingEnabled ??
    components.some(
      (c) =>
        (c.kind === 'composite' && (c.linked || Boolean(c.linkField))) ||
        ((c.kind === 'chart' || c.kind === 'table') && Boolean(c.linked))
    );

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 my-2">
      {components.map((comp, idx) => {
        const span = spans[idx] ?? 12;
        const colClass = COL_SPAN_CLASS[span] || 'md:col-span-12';
        const isCompact = span !== 12;

        return (
          <div key={comp.id} className={colClass}>
            {comp.kind === 'metric_grid' && <MetricGridCard component={comp} />}
            {comp.kind === 'chart' && (
              <ChartCard component={comp} compact={isCompact} linkingEnabled={groupLinked} />
            )}
            {comp.kind === 'table' && (
              <DataTableCard component={comp} linkingEnabled={groupLinked} />
            )}
            {comp.kind === 'insight' && <InsightCard component={comp} />}
            {comp.kind === 'figure' && <FigureCard component={comp} />}
            {comp.kind === 'composite' && <CompositeBlockCard component={comp} />}
            {comp.kind === 'scenario' && <ScenarioCard component={comp} views={SCENARIO_VIEWS} />}
          </div>
        );
      })}
    </div>
  );
}

export function A2UISurfaceRenderer({ surface }: { surface: A2UISurface }) {
  return <A2UIComponentGroup components={surface.components} />;
}

function tryParseVisualJson(code: string): unknown | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip trailing commas before } or ] and retry
    const cleaned = trimmed.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(cleaned);
    } catch {
      const objMatch = cleaned.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
      if (objMatch) {
        try {
          return JSON.parse(objMatch[1]);
        } catch {
          return null;
        }
      }
      return null;
    }
  }
}

/** 和其他组件放在一起的图表画不出来时，换成提示卡，不悄悄丢掉；单独一张图则由调用方提示 */
function normalizeInlineGroup(list: Record<string, unknown>[], lang: string): A2UIComponent[] {
  return list.flatMap((raw, idx): A2UIComponent[] => {
    const component = normalizeInlineComponent(raw, idx, lang);
    if (component) return [component];
    if (raw.kind !== 'chart' || list.length < 2) return [];
    const title = typeof raw.title === 'string' && raw.title ? raw.title : '图表';
    return [{ id: `md_failed_${idx}`, kind: 'insight', title, summary: '这张图表没有画出来：数据格式无法识别', tone: 'warning', layout: 'full' }];
  });
}

function normalizeInlineComponent(
  raw: Record<string, unknown>,
  idx: number,
  normalizedLang: string
): A2UIComponent | null {
  // 模型常把洞察写成 bullets 要点列表而不是 summary
  if (raw.summary === undefined && Array.isArray(raw.bullets) && (raw.kind === 'insight' || normalizedLang === 'insight')) {
    const bullets = raw.bullets.filter((b): b is string => typeof b === 'string' && Boolean(b.trim()));
    if (bullets.length) raw = { ...raw, summary: bullets.map((b) => `- ${b.trim()}`).join('\n') };
  }
  const inferredKind =
    typeof raw.kind === 'string'
      ? raw.kind
      : normalizedLang === 'composite' || normalizedLang === 'dashboard' || Array.isArray(raw.children)
        ? 'composite'
        : normalizedLang === 'kpi' || normalizedLang === 'metrics' || Array.isArray(raw.items)
          ? 'metric_grid'
          : normalizedLang === 'table' ||
              ((Array.isArray(raw.rows) ||
                Array.isArray(raw.rowsJson) ||
                typeof raw.rowsJson === 'string') &&
                Array.isArray(raw.columns))
            ? 'table'
            : normalizedLang === 'insight' || typeof raw.summary === 'string'
              ? 'insight'
              : Array.isArray(raw.data) ||
                  Array.isArray(raw.dataJson) ||
                  typeof raw.dataJson === 'string' ||
                  typeof raw.chartType === 'string'
                ? 'chart'
                : 'unknown';

  if (inferredKind === 'composite' && Array.isArray(raw.children)) {
    const children = normalizeInlineGroup(
      raw.children.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object')),
      'a2ui'
    );
    if (children.length === 0) return null;
    const rawLayout = String(raw.layout || 'bento');
    const layout = (['bento', 'split_2', 'master_detail'].includes(rawLayout)
      ? rawLayout
      : 'bento') as 'bento' | 'split_2' | 'master_detail';
    return {
      id: `md_comp_${idx}`,
      kind: 'composite',
      title: typeof raw.title === 'string' ? raw.title : '组合分析面板',
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : undefined,
      layout,
      linkField: typeof raw.linkField === 'string' ? raw.linkField : undefined,
      linked: typeof raw.linked === 'boolean' ? raw.linked : Boolean(raw.linkField),
      children,
    };
  }

  if (inferredKind === 'figure' || inferredKind === 'diagram') return toFigureComponent(raw, `md_figure_${idx}`);

  if (inferredKind === 'metric_grid' && Array.isArray(raw.items)) {
    const items = raw.items
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .map((m) => ({
        label: String(m.label ?? '指标'),
        value: String(m.value ?? '-'),
        delta: m.delta !== undefined ? String(m.delta) : undefined,
        tone: (['neutral', 'positive', 'warning', 'negative'].includes(String(m.tone))
          ? String(m.tone)
          : 'neutral') as 'neutral' | 'positive' | 'warning' | 'negative',
        sparkline: Array.isArray(m.sparkline)
          ? m.sparkline.map(Number).filter((n) => Number.isFinite(n))
          : undefined,
      }));
    if (items.length === 0) return null;
    return {
      id: `md_kpi_${idx}`,
      kind: 'metric_grid',
      title: typeof raw.title === 'string' ? raw.title : undefined,
      items,
    };
  }

  if (inferredKind === 'table') {
    let rawRows: unknown = Array.isArray(raw.rows)
      ? raw.rows
      : Array.isArray(raw.rowsJson)
        ? raw.rowsJson
        : undefined;
    if (!Array.isArray(rawRows) && typeof raw.rowsJson === 'string') {
      rawRows = tryParseVisualJson(raw.rowsJson) ?? [];
    }
    rawRows = rowsToObjects(rawRows, raw.columns);
    const rows = Array.isArray(rawRows)
      ? rawRows.filter(
          (r): r is Record<string, string | number | null> => Boolean(r && typeof r === 'object')
        )
      : [];
    if (rows.length === 0) return null;
    const columns = Array.isArray(raw.columns) ? raw.columns.map(String) : Object.keys(rows[0]);
    return {
      id: `md_table_${idx}`,
      kind: 'table',
      title: typeof raw.title === 'string' ? raw.title : '数据明细',
      columns,
      rows,
      linked: raw.linked === true,
    };
  }

  if (inferredKind === 'insight' && typeof raw.summary === 'string') {
    const rawLayout = String(raw.layout || 'full');
    const layout = (['full', 'half', 'narrow'].includes(rawLayout) ? rawLayout : 'full') as
      | 'full'
      | 'half'
      | 'narrow';
    return {
      id: `md_insight_${idx}`,
      kind: 'insight',
      title: typeof raw.title === 'string' ? raw.title : '分析洞察',
      summary: raw.summary,
      tone: (['info', 'positive', 'warning'].includes(String(raw.tone))
        ? String(raw.tone)
        : 'info') as 'info' | 'positive' | 'warning',
      layout,
    };
  }

  if (inferredKind === 'chart') {
    raw = columnsToRows(raw);
    let rawData: unknown = Array.isArray(raw.data)
      ? raw.data
      : Array.isArray(raw.dataJson)
        ? raw.dataJson
        : Array.isArray(raw.rows)
          ? raw.rows
          : undefined;
    if (!Array.isArray(rawData) && typeof raw.dataJson === 'string') {
      rawData = tryParseVisualJson(raw.dataJson) ?? [];
    } else if (!Array.isArray(rawData) && typeof raw.data === 'string') {
      rawData = tryParseVisualJson(raw.data) ?? [];
    }
    const data = Array.isArray(rawData)
      ? rawData.filter(
          (d): d is Record<string, unknown> => Boolean(d && typeof d === 'object')
        )
      : [];
    if (data.length === 0) return null;

    const resolved = resolveA2UIChartSpec(raw);
    const chartType = resolved.chartType;
    const thresholds = parseA2UIChartThresholds(raw.thresholds);
    const parsedMeta = parseA2UIChartMeta(raw.meta) ?? {};
    if (resolved.preset) parsedMeta.preset = resolved.preset;
    if (resolved.presetStatus === 'unknown_preset') parsedMeta.presetStatus = 'unknown_preset';

    const keys = Object.keys(data[0]);
    const xKey = typeof raw.xKey === 'string' && keys.includes(raw.xKey) ? raw.xKey : keys[0];
    const isTimelineChart = chartType === 'gantt' || resolved.preset === 'state_timeline';
    let series = Array.isArray(raw.series)
      ? raw.series
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && s.dataKey))
          .map((s, sIdx) => ({
            dataKey: String(s.dataKey),
            name: String(s.name || s.dataKey),
            color: typeof s.color === 'string' ? s.color : SERIES_COLORS[sIdx % SERIES_COLORS.length],
          }))
      : [];
    if (series.length === 0) {
      series = keys
        .filter((k) => {
          if (k === xKey) return false;
          for (const sampleRow of data.slice(0, 20)) {
            const v = sampleRow[k];
            if (v === null || v === undefined || v === '') continue;
            if (typeof v === 'number' || toFiniteNumber(v) !== null) return true;
            if (isTimelineChart && isGanttTimeString(v)) return true;
            return false;
          }
          return false;
        })
        .slice(0, 6)
        .map((k, sIdx) => ({
          dataKey: k,
          name: k,
          color: SERIES_COLORS[sIdx % SERIES_COLORS.length],
        }));
    }
    if (series.length === 0) return null;

    const seriesKeySet = new Set(series.map((s) => s.dataKey));
    const labelKey =
      typeof raw.labelKey === 'string' && keys.includes(raw.labelKey)
        ? raw.labelKey
        : keys.find((k) => {
            if (k === xKey || seriesKeySet.has(k)) return false;
            const firstNonNull = data.slice(0, 20).find((r) => r[k] !== null && r[k] !== undefined)?.[k];
            return typeof firstNonNull === 'string';
          });

    const preserveRawStringCols = ['shift', 'plan_version', 'basis', 'metering_basis', 'unit', 'status', 'state', 'capacity_status', 'planned_downtime'];
    const normalizedData: Record<string, string | number | null>[] = data.map((row) => {
      const clean: Record<string, string | number | null> = {};
      if (chartType === 'scatter' || chartType === 'quadrant') {
        clean[xKey] = toFiniteNumber(row[xKey]);
      } else {
        clean[xKey] = row[xKey] !== null && row[xKey] !== undefined ? String(row[xKey]) : '-';
      }
      if (labelKey && row[labelKey] !== undefined && row[labelKey] !== null) {
        clean[labelKey] = String(row[labelKey]);
      }
      for (const extraCol of preserveRawStringCols) {
        if (row[extraCol] !== undefined && (typeof row[extraCol] === 'string' || typeof row[extraCol] === 'number' || typeof row[extraCol] === 'boolean')) {
          clean[extraCol] = typeof row[extraCol] === 'boolean' ? String(row[extraCol]) : row[extraCol];
        }
      }
      for (const s of series) {
        if (isTimelineChart && isGanttTimeString(row[s.dataKey])) {
          clean[s.dataKey] = String(row[s.dataKey]).trim();
        } else {
          clean[s.dataKey] = toFiniteNumber(row[s.dataKey]);
        }
      }
      return clean;
    });

    // Compute authoritative statistics on FULL sample data BEFORE any display capping
    const analysis = buildChartAnalysisSnapshot({
      chartType,
      preset: resolved.preset,
      xKey,
      labelKey,
      series,
      data: normalizedData,
      thresholds,
      meta: parsedMeta,
    });

    let displayData = normalizedData;
    if (chartType === 'spc_control' && normalizedData.length > 200) {
      displayData = downsampleSpcDataForDisplay(
        normalizedData,
        labelKey || xKey,
        series[0].dataKey,
        analysis?.spc as SpcAnalysis | undefined,
        200
      ) as Record<string, string | number | null>[];
    }

    parsedMeta.totalRows = analysis?.totalCount ?? normalizedData.length;
    parsedMeta.validRows = analysis?.validCount ?? normalizedData.length;
    parsedMeta.excludedRows = analysis?.excludedCount ?? 0;
    parsedMeta.displayedRows = displayData.length;
    parsedMeta.truncatedForDisplay = displayData.length < normalizedData.length;
    if (analysis?.methodVersion) parsedMeta.methodVersion = analysis.methodVersion;

    const rawLayout = String(raw.layout || 'full');
    const layout = (
      ['full', 'half', 'wide', 'narrow'].includes(rawLayout) ? rawLayout : 'full'
    ) as 'full' | 'half' | 'wide' | 'narrow';

    return {
      id: `md_chart_${idx}`,
      kind: 'chart',
      title: typeof raw.title === 'string' ? raw.title : '数据对比图表',
      subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : undefined,
      chartType,
      ...(resolved.preset ? { preset: resolved.preset } : {}),
      layout,
      xKey,
      labelKey,
      series,
      data: displayData,
      ...(thresholds ? { thresholds } : {}),
      ...(Object.keys(parsedMeta).length > 0 ? { meta: parsedMeta } : {}),
      ...(analysis ? { analysis } : {}),
      linked: raw.linked === true,
    };
  }

  return null;
}

/** 画不出来的可视化代码块：json 可能是用户要的代码，照样显示；其余给提示，源码收起但不丢 */
function UndrawnVisual({ lang, code }: { lang: string; code: string }) {
  const source = (
    <pre className="my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 overflow-x-auto">
      {code}
    </pre>
  );
  if (lang === 'json') return source;
  const parsed = tryParseVisualJson(code) as { title?: unknown } | null;
  const title = typeof parsed?.title === 'string' ? parsed.title.trim() : '';
  return (
    <details className="my-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-500">
      <summary className="cursor-pointer">
        {title ? `「${title}」` : '这段图表'}没有画出来：数据格式无法识别。点开查看源码
      </summary>
      {source}
    </details>
  );
}

export function InlineVisualCodeBlock({
  lang,
  code,
  isStreaming = false,
}: {
  lang: string;
  code: string;
  isStreaming?: boolean;
}) {
  const normalizedLang = lang.toLowerCase();

  if (normalizedLang === 'mermaid') {
    return <MermaidBlock code={code} isStreaming={isStreaming} />;
  }
  if (normalizedLang === 'svg' || normalizedLang === 'diagram') {
    return <SvgBlock code={code} lang={normalizedLang} isStreaming={isStreaming} />;
  }

  const parsed = tryParseVisualJson(code);
  if (parsed === null) {
    if (isStreaming) {
      return (
        <div className="my-3 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-5 text-xs text-slate-500 text-center">
          正在绘制内嵌组合分析图表...
        </div>
      );
    }
    return (
      <UndrawnVisual lang={normalizedLang} code={code} />
    );
  }

  if (!parsed || typeof parsed !== 'object') return null;

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).components)
      ? ((parsed as Record<string, unknown>).components as unknown[])
      : [parsed];

  const components = normalizeInlineGroup(
    list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')),
    normalizedLang
  );

  if (components.length === 0) {
    return (
      <UndrawnVisual lang={normalizedLang} code={code} />
    );
  }

  return <A2UIComponentGroup components={components} />;
}

export const INLINE_VISUAL_LANGS = new Set([
  'chart',
  'chart-json',
  'kpi',
  'metrics',
  'a2ui',
  'table',
  'insight',
  'mermaid',
  'svg',
  'diagram',
  'composite',
  'dashboard',
  'json',
]);

export function looksLikeInlineVisualJson(rawCode: string): boolean {
  const t = rawCode.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return false;
  return (
    /"(?:chartType|preset|dataJson|rowsJson|components|items|linkField|summary)"\s*:/.test(t) ||
    /"kind"\s*:\s*"(?:chart|table|metric_grid|insight|composite)"/.test(t)
  );
}

export interface A2UIMessageFontScale {
  body: string;
  h1: string;
  h2: string;
  h3: string;
  code: string;
  table: string;
}

const DEFAULT_MESSAGE_FONT_SCALE: A2UIMessageFontScale = {
  body: 'text-[14px]',
  h1: 'text-[16px]',
  h2: 'text-[15px]',
  h3: 'text-[14px]',
  code: 'text-[12px]',
  table: 'text-[12px]',
};

const COMPACT_MESSAGE_FONT_SCALE: A2UIMessageFontScale = {
  body: 'text-[13px]',
  h1: 'text-[14px]',
  h2: 'text-[13.5px]',
  h3: 'text-[13px]',
  code: 'text-[12px]',
  table: 'text-[12px]',
};

/**
 * 统一的消息富文本 + A2UI 图表渲染器：
 *  - 自动挂载 SurfaceLinkProvider（跨图联动筛选与下钻追问）
 *  - 渲染 `surfaces`（支持 `[[comp_id]]` 锚点插排与未锚定卡片前置）
 *  - 渲染内联 ```chart / ```kpi / ```composite / ```insight / ```table / ```mermaid / ```svg / ```diagram 代码块
 */
export function A2UIRichMessageBody({
  content,
  surfaces,
  isStreaming = false,
  compact = false,
  fontScale,
  onDrillDown,
}: {
  content: string;
  surfaces?: A2UISurface[];
  isStreaming?: boolean;
  compact?: boolean;
  fontScale?: A2UIMessageFontScale;
  onDrillDown?: (prompt: string) => void;
}) {
  const scale = fontScale ?? (compact ? COMPACT_MESSAGE_FONT_SCALE : DEFAULT_MESSAGE_FONT_SCALE);
  const markdownComponents = React.useMemo(
    () => ({
      h1: ({ children }: { children?: React.ReactNode }) => (
        <h3 className={`${scale.h1} font-semibold text-slate-900 mt-3 mb-1.5`}>
          {children}
        </h3>
      ),
      h2: ({ children }: { children?: React.ReactNode }) => (
        <h4 className={`${scale.h2} font-semibold text-slate-900 mt-2.5 mb-1`}>
          {children}
        </h4>
      ),
      h3: ({ children }: { children?: React.ReactNode }) => (
        <h5 className={`${scale.h3} font-semibold text-slate-800 mt-2 mb-1`}>
          {children}
        </h5>
      ),
      p: ({ children }: { children?: React.ReactNode }) => (
        <p className="leading-relaxed">{children}</p>
      ),
      ul: ({ children }: { children?: React.ReactNode }) => (
        <ul className="list-disc pl-5 space-y-1 text-slate-700">{children}</ul>
      ),
      ol: ({ children }: { children?: React.ReactNode }) => (
        <ol className="list-decimal pl-5 space-y-1 text-slate-700">{children}</ol>
      ),
      strong: ({ children }: { children?: React.ReactNode }) => (
        <strong className="font-semibold text-slate-900">{children}</strong>
      ),
      code: ({ children }: { children?: React.ReactNode }) => (
        <code className={`px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono ${scale.code}`}>
          {children}
        </code>
      ),
      table: ({ children }: { children?: React.ReactNode }) => (
        <div className="overflow-x-auto my-2 rounded-lg border border-slate-200">
          <table className={`w-full ${scale.table} text-left border-collapse`}>{children}</table>
        </div>
      ),
      th: ({ children }: { children?: React.ReactNode }) => (
        <th className="px-3 py-2 bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
          {children}
        </th>
      ),
      td: ({ children }: { children?: React.ReactNode }) => (
        <td className="px-3 py-2 border-b border-slate-100 text-slate-700 tabular-nums">
          {children}
        </td>
      ),
      pre: ({ children }: { children?: React.ReactNode }) => {
        const childArray = React.Children.toArray(children);
        const firstChild = childArray[0];
        if (React.isValidElement(firstChild)) {
          const props = firstChild.props as { className?: string; children?: React.ReactNode };
          const className = props.className || '';
          const match = /language-([a-zA-Z0-9_-]+)/.exec(className);
          const lang = match?.[1]?.toLowerCase();
          const rawCode = Array.isArray(props.children)
            ? props.children.join('')
            : String(props.children ?? '');
          const cleanCode = rawCode.replace(/\n$/, '');

          if ((lang && INLINE_VISUAL_LANGS.has(lang)) || (!lang && looksLikeInlineVisualJson(cleanCode))) {
            return (
              <InlineVisualCodeBlock
                lang={lang || 'json'}
                code={cleanCode}
                isStreaming={isStreaming}
              />
            );
          }
        }
        return (
          <pre className={`my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono ${scale.code} text-slate-800 overflow-x-auto`}>
            {children}
          </pre>
        );
      },
    }),
    [isStreaming, scale]
  );

  const allComponents: A2UIComponent[] = (surfaces || []).flatMap((s) => s.components);
  const compById = new Map<string, A2UIComponent>(allComponents.map((c) => [c.id, c]));
  const anchoredIds = new Set<string>();
  const anchorRegex = /\[\[([a-zA-Z0-9_\-]+)\]\]/g;

  const segments: Array<
    | { type: 'markdown'; text: string }
    | { type: 'components'; components: A2UIComponent[] }
  > = [];

  if (content) {
    const lines = content.split('\n');
    let textBuffer: string[] = [];
    const flushText = () => {
      const joined = textBuffer.join('\n').trim();
      if (joined) segments.push({ type: 'markdown', text: joined });
      textBuffer = [];
    };

    for (const line of lines) {
      const matches = [...line.matchAll(anchorRegex)];
      const stripped = line.replace(anchorRegex, '').trim();
      if (matches.length > 0 && stripped === '') {
        flushText();
        const lineComps: A2UIComponent[] = [];
        for (const m of matches) {
          const comp = compById.get(m[1]);
          if (comp && !anchoredIds.has(comp.id)) {
            anchoredIds.add(comp.id);
            lineComps.push(comp);
          }
        }
        if (lineComps.length > 0) segments.push({ type: 'components', components: lineComps });
      } else if (matches.length > 0) {
        const cleanedLine = line.replace(anchorRegex, '').trim();
        if (cleanedLine) textBuffer.push(cleanedLine);
        flushText();
        const lineComps: A2UIComponent[] = [];
        for (const m of matches) {
          const comp = compById.get(m[1]);
          if (comp && !anchoredIds.has(comp.id)) {
            anchoredIds.add(comp.id);
            lineComps.push(comp);
          }
        }
        if (lineComps.length > 0) segments.push({ type: 'components', components: lineComps });
      } else {
        textBuffer.push(line);
      }
    }
    flushText();
  }

  const unanchoredComponents = allComponents.filter((c) => !anchoredIds.has(c.id));

  return (
    <SurfaceLinkProvider onDrillDown={onDrillDown}>
      <div className="space-y-3 min-w-0">
        <LinkedFilterBanner />
        {unanchoredComponents.length > 0 && (
          <A2UIComponentGroup components={unanchoredComponents} />
        )}
        {segments.map((seg, idx) =>
          seg.type === 'components' ? (
            <A2UIComponentGroup
              key={`seg_comp_${idx}`}
              components={seg.components}
              forceTwoCol={seg.components.length >= 2}
            />
          ) : (
            <div
              key={`seg_md_${idx}`}
              className={`${scale.body} text-slate-800 leading-relaxed space-y-2`}
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {seg.text}
              </ReactMarkdown>
            </div>
          )
        )}
      </div>
    </SurfaceLinkProvider>
  );
}

