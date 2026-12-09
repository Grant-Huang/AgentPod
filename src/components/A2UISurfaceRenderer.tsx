import React, { createContext, useContext, useState } from 'react';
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
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart2,
  CheckCircle2,
  Code2,
  CornerDownLeft,
  Download,
  Filter,
  Info,
  Layers,
  X,
} from 'lucide-react';
import type { A2UIChartType, A2UIComponent, A2UISurface } from '../shared/types';
import { MermaidBlock } from './MermaidBlock';

const SERIES_COLORS = ['#2563EB', '#0EA5E9', '#16A34A', '#D97706', '#6366F1', '#DC2626'];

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
  a.download = `${filename.replace(/[^\p{L}\p{N}_-]/gu, '_')}.csv`;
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
  data: Record<string, string | number>[];
  xKey: string;
  valueKey: string;
  seriesName: string;
  color: string;
  title: string;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const values = data.map((d) => Math.max(0, Number(d[valueKey]) || 0));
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
          const val = Number(row[valueKey]) || 0;
          const widthPct = Math.max(2, Math.min(100, (Math.max(0, val) / maxVal) * 100));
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
                    backgroundColor: isSelected ? '#2563EB' : color,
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
  data: Record<string, string | number>[];
  xKey: string;
  valueKey: string;
  seriesName: string;
  color: string;
  title: string;
  linkingEnabled?: boolean;
}) {
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const values = data.map((d) => Math.max(0, Number(d[valueKey]) || 0));
  const topVal = Math.max(values[0] || 0, ...values, 1);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
        <span>{linkingEnabled ? '阶段漏斗（点击阶段可联动）' : `${xKey} 阶段`}</span>
        <span>{seriesName} · 整体/上步转化率</span>
      </div>
      <div className="space-y-2">
        {data.slice(0, 8).map((row, idx) => {
          const val = Math.max(0, Number(row[valueKey]) || 0);
          const prevVal = idx > 0 ? Math.max(0, Number(data[idx - 1][valueKey]) || 0) : val;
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
  const { activeFilter, toggleFilter } = useContext(SurfaceLinkContext);
  const chartType = component.chartType;
  const canLink = Boolean(linkingEnabled || component.linked);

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
    Math.max(...component.data.map((r) => Math.abs(Number(r[s.dataKey]) || 0)), 0)
  );
  const autoDualAxis =
    (chartType === 'bar' || chartType === 'combo') &&
    component.series.length === 2 &&
    seriesMaxes[0] > 0 &&
    seriesMaxes[1] > 0 &&
    Math.max(seriesMaxes[0], seriesMaxes[1]) / Math.min(seriesMaxes[0], seriesMaxes[1]) >= 8;
  const useDualAxis = chartType === 'combo' || autoDualAxis;

  const formatShortTick = (val: unknown) => {
    const s = String(val ?? '');
    return s.length > 8 ? `${s.slice(0, 7)}…` : s;
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden flex flex-col h-full">
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-100">
        <div className="min-w-0">
          <h4 className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
            {component.title}
          </h4>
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

          <button
            type="button"
            onClick={() => exportCsv(component.title, columns, component.data)}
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

      <div className="p-4 w-full flex-1">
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
        ) : (
          <div style={{ height: `${chartHeight}px` }} className="w-full">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === 'combo' ? (
                <ComposedChart
                  data={component.data}
                  margin={{ top: 6, right: useDualAxis ? 8 : 10, left: 0, bottom: 2 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                  />
                  {component.series.length > 1 && (
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 11, fill: '#0EA5E9' }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                    />
                  )}
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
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
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="left"
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                  />
                  {useDualAxis && chartType === 'bar' && (
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fontSize: 11, fill: '#0EA5E9' }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                    />
                  )}
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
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
                  <PolarGrid stroke="#E2E8F0" />
                  <PolarAngleAxis dataKey={linkDimension} tick={{ fontSize: 11, fill: '#475569' }} />
                  <PolarRadiusAxis tick={{ fontSize: 10, fill: '#94A3B8' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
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
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey={linkDimension}
                    interval={0}
                    tickFormatter={formatShortTick}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    width={50}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
                  {component.series.map((s, idx) => (
                    <Line
                      key={s.dataKey}
                      type="monotone"
                      dataKey={s.dataKey}
                      name={s.name}
                      stroke={s.color || SERIES_COLORS[idx % SERIES_COLORS.length]}
                      strokeWidth={2}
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
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey={linkDimension}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    width={50}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  {component.series.length > 1 && <Legend wrapperStyle={{ fontSize: '11px' }} />}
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
                      />
                    );
                  })}
                </AreaChart>
              ) : chartType === 'scatter' && primarySeries ? (
                <ScatterChart margin={{ top: 10, right: 16, left: 4, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    type="number"
                    dataKey={component.xKey}
                    name={component.xKey}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    type="number"
                    dataKey={primarySeries.dataKey}
                    name={primarySeries.name}
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    width={54}
                  />
                  <ZAxis range={[70, 70]} />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const pt = payload[0].payload as Record<string, unknown>;
                      const labelVal = component.labelKey ? pt[component.labelKey] : undefined;
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 shadow-sm text-xs space-y-1">
                          {labelVal !== undefined && (
                            <div className="font-semibold text-slate-900">{String(labelVal)}</div>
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
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#E2E8F0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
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
    </div>
  );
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
          <h4 className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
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
          <span className="font-semibold text-slate-700">{component.title || '关键指标'}</span>
          {activeFilter && (
            <span className="text-blue-600 font-medium truncate">
              联动焦点: {activeFilter.value}
            </span>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
        {component.items.map((item, idx) => {
          const sparkColor =
            item.tone === 'positive'
              ? '#16A34A'
              : item.tone === 'negative'
                ? '#DC2626'
                : item.tone === 'warning'
                  ? '#D97706'
                  : '#2563EB';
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
      border: 'border-slate-200 bg-slate-50/70',
      icon: <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />,
      label: '分析洞察',
    },
    positive: {
      border: 'border-emerald-200 bg-emerald-50/40',
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />,
      label: '正向亮点',
    },
    warning: {
      border: 'border-amber-200 bg-amber-50/50',
      icon: <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />,
      label: '风险提示',
    },
  }[component.tone || 'info'];

  return (
    <div className={`rounded-lg border p-3.5 h-full ${toneMap.border}`}>
      <div className="flex items-start gap-2.5">
        {toneMap.icon}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="font-semibold text-slate-900">{component.title}</span>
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

function CompositeBlockCard({
  component,
}: {
  component: Extract<A2UIComponent, { kind: 'composite' }>;
}) {
  const linkingEnabled = Boolean(component.linked || component.linkField);
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3 my-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 min-w-0">
          <Layers className="w-4 h-4 text-blue-600 shrink-0" />
          <div className="min-w-0">
            <h4 className="text-sm font-semibold text-slate-900 truncate">{component.title}</h4>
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
    comp.kind === 'insight'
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
            {comp.kind === 'composite' && <CompositeBlockCard component={comp} />}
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

function normalizeInlineComponent(
  raw: Record<string, unknown>,
  idx: number,
  normalizedLang: string
): A2UIComponent | null {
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
    const children = raw.children
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c, cIdx) => normalizeInlineComponent(c, cIdx, 'a2ui'))
      .filter((c): c is A2UIComponent => Boolean(c));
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

    const rawType = String(raw.chartType || 'bar').toLowerCase();
    const chartTypeAlias: Record<string, A2UIChartType> = {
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
    };
    const chartType = chartTypeAlias[rawType] || 'bar';

    const keys = Object.keys(data[0]);
    const xKey = typeof raw.xKey === 'string' && keys.includes(raw.xKey) ? raw.xKey : keys[0];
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
        .filter((k) => k !== xKey && typeof data[0][k] === 'number')
        .slice(0, 3)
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
        : keys.find((k) => k !== xKey && !seriesKeySet.has(k) && typeof data[0][k] === 'string');

    const parseNum = (v: unknown): number => {
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      if (typeof v === 'string') {
        const cleaned = v.replace(/[,%￥$\s]/g, '');
        const parsedNum = Number(cleaned);
        return Number.isFinite(parsedNum) ? parsedNum : 0;
      }
      return 0;
    };

    const normalizedData: Record<string, string | number>[] = data.map((row) => {
      const clean: Record<string, string | number> = {};
      if (chartType === 'scatter') {
        clean[xKey] = parseNum(row[xKey]);
      } else {
        clean[xKey] = row[xKey] !== null && row[xKey] !== undefined ? String(row[xKey]) : '-';
      }
      if (labelKey && row[labelKey] !== undefined && row[labelKey] !== null) {
        clean[labelKey] = String(row[labelKey]);
      }
      for (const s of series) {
        clean[s.dataKey] = parseNum(row[s.dataKey]);
      }
      return clean;
    });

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
      layout,
      xKey,
      labelKey,
      series,
      data: normalizedData,
      linked: raw.linked === true,
    };
  }

  return null;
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
      <pre className="my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 overflow-x-auto">
        {code}
      </pre>
    );
  }

  if (!parsed || typeof parsed !== 'object') return null;

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).components)
      ? ((parsed as Record<string, unknown>).components as unknown[])
      : [parsed];

  const components = list
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x, idx) => normalizeInlineComponent(x, idx, normalizedLang))
    .filter((x): x is A2UIComponent => Boolean(x));

  if (components.length === 0) {
    return (
      <pre className="my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700 overflow-x-auto">
        {code}
      </pre>
    );
  }

  return <A2UIComponentGroup components={components} />;
}
