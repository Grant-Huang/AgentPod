/** 看板组件的归一化：把模型给出的组件参数整理成前端能画的 A2UI 组件，并去掉重复图表。 */
import {
  buildChartAnalysisSnapshot,
  downsampleSpcDataForDisplay,
  isGanttTimeString,
  parseA2UIChartMeta,
  parseA2UIChartThresholds,
  resolveA2UIChartSpec,
  toFiniteNumber,
  type SpcAnalysis,
} from '../../src/shared/a2uiCharts.ts';
import { LONE_FIGURE_REASON, onlyFigures, toFigureComponent } from '../../src/shared/a2uiFigure.ts';
import { columnsToRows, rowsToObjects } from '../../src/shared/chartRows.ts';
import { parseScenarioComponent, type SnapshotResolver } from '../../src/shared/scenarioShiftCapacity.ts';
import type { A2UIComponent } from '../../src/shared/types.ts';
import { cleanComponentKeys } from '../boardCheck.ts';

const CHART_PALETTE = ['#2563EB', '#0EA5E9', '#16A34A', '#D97706', '#6366F1', '#DC2626'];

/** 模型没给标题时图表用的默认标题 */
const DEFAULT_CHART_TITLE = '数据分布与趋势图';

/** 去掉重复的图：图型、横轴、系列和数值（取 4 位有效数字，容忍模型抄数时取整）都相同，且至少一张没有自己的标题时，只留有标题（或先出现）的那张 */
function dropDuplicateCharts(components: A2UIComponent[]): A2UIComponent[] {
  const kept: A2UIComponent[] = [];
  const seen = new Map<string, number>();
  for (const c of components) {
    if (c.kind !== 'chart') {
      kept.push(c);
      continue;
    }
    const cell = (v: unknown) => (typeof v === 'number' ? v.toPrecision(4) : v);
    const keys = [c.xKey, ...c.series.map((s) => s.dataKey)];
    const key = JSON.stringify([c.chartType, keys, c.data.map((d) => keys.map((k) => cell(d[k])))]);
    const at = seen.get(key);
    const earlier = at === undefined ? undefined : kept[at];
    if (at !== undefined && c.title === DEFAULT_CHART_TITLE) continue;
    if (at !== undefined && earlier?.title === DEFAULT_CHART_TITLE) {
      kept[at] = c;
      continue;
    }
    if (at === undefined) seen.set(key, kept.length);
    kept.push(c);
  }
  return kept;
}

/** 图表的少用选项（阈值、口径）收在一段 JSON 文本里；写坏时忽略，不影响出图 */
function readOptions(raw: unknown): Record<string, unknown> {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function normalizeA2UIComponents(
  rawComponents: unknown[],
  lastSqlRows: Record<string, string | number | null>[],
  lastSqlColumns: string[],
  lastSqlQuery?: string,
  /**
   * scenario 组件的引用解析：snapshotId 只认本次分析里世界返回并由服务端保存的快照。
   * rejections 收集被拒绝的原因（固定短句），由调用方原样回给模型，让它知道为什么没出组件。
   */
  scenarioCtx?: { resolveSnapshot?: SnapshotResolver; rejections?: string[] },
  /** 正在处理组合面板的子组件 */
  nested = false
): A2UIComponent[] {
  const MAX_ANALYSIS_ROWS = 5000;
  const PRESERVED_META_COLS = [
    'shift',
    'plan_version',
    'basis',
    'metering_basis',
    'unit',
    'status',
    'state',
    'capacity_status',
    'planned_downtime',
  ];
  const valid: A2UIComponent[] = [];

  rawComponents.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    let item = cleanComponentKeys(raw as Record<string, unknown>);
    const id = typeof item.id === 'string' && item.id ? item.id : `comp_${idx + 1}`;
    const kind = String(item.kind || '');

    if (kind === 'metric_grid' && Array.isArray(item.items)) {
      const items = item.items
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .slice(0, 6)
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
      if (items.length > 0) {
        valid.push({
          id,
          kind: 'metric_grid',
          title: typeof item.title === 'string' ? item.title : undefined,
          items,
        });
      }
    } else if (kind === 'chart') {
      item = columnsToRows(item);
      const resolved = resolveA2UIChartSpec(item);
      const chartType = resolved.chartType;
      const options = readOptions(item.optionsJson);
      const thresholds = parseA2UIChartThresholds(item.thresholds ?? options.thresholds);
      const parsedMeta = parseA2UIChartMeta(item.meta ?? options.meta) ?? {};
      if (resolved.preset) parsedMeta.preset = resolved.preset;
      if (resolved.presetStatus === 'unknown_preset') parsedMeta.presetStatus = 'unknown_preset';

      const rawLayout = String(item.layout || 'full');
      const layout = (
        ['full', 'half', 'wide', 'narrow'].includes(rawLayout) ? rawLayout : 'full'
      ) as 'full' | 'half' | 'wide' | 'narrow';

      let rawData: unknown = Array.isArray(item.data)
        ? item.data
        : Array.isArray(item.dataJson)
          ? item.dataJson
          : undefined;
      if (!Array.isArray(rawData) && typeof item.dataJson === 'string') {
        try {
          rawData = JSON.parse(item.dataJson);
        } catch {
          rawData = [];
        }
      }

      let data = Array.isArray(rawData)
        ? rawData.filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        : [];
      if (data.length === 0 && lastSqlRows.length > 0) {
        data = lastSqlRows.slice(0, MAX_ANALYSIS_ROWS);
      } else if (data.length > MAX_ANALYSIS_ROWS) {
        data = data.slice(0, MAX_ANALYSIS_ROWS);
      }
      if (data.length === 0) return;

      const sampleKeys = Object.keys(data[0]);
      const xKey =
        typeof item.xKey === 'string' && sampleKeys.includes(item.xKey)
          ? item.xKey
          : sampleKeys[0];

      const isTimelineChart = chartType === 'gantt' || resolved.preset === 'state_timeline';

      let series = Array.isArray(item.series)
        ? item.series
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && s.dataKey))
            .map((s, sIdx) => ({
              dataKey: String(s.dataKey),
              name: String(s.name || s.dataKey),
              color: typeof s.color === 'string' ? s.color : CHART_PALETTE[sIdx % CHART_PALETTE.length],
            }))
        : [];

      if (series.length === 0) {
        const numericKeys = sampleKeys.filter((k) => {
          if (k === xKey) return false;
          for (const sampleRow of data.slice(0, 20)) {
            const v = sampleRow[k];
            if (v === null || v === undefined || v === '') continue;
            if (typeof v === 'number' || toFiniteNumber(v) !== null) return true;
            if (isTimelineChart && isGanttTimeString(v)) return true;
            return false;
          }
          return false;
        });
        series = numericKeys.slice(0, 6).map((k, sIdx) => ({
          dataKey: k,
          name: k,
          color: CHART_PALETTE[sIdx % CHART_PALETTE.length],
        }));
      }
      if (series.length === 0) return;

      const seriesKeySet = new Set(series.map((s) => s.dataKey));
      const labelKey =
        typeof item.labelKey === 'string' && sampleKeys.includes(item.labelKey)
          ? item.labelKey
          : sampleKeys.find((k) => {
              if (k === xKey || seriesKeySet.has(k)) return false;
              const firstNonNull = data.slice(0, 20).find((r) => r[k] !== null && r[k] !== undefined)?.[k];
              return typeof firstNonNull === 'string';
            });

      // Normalize FULL sample preserving null (never coercing missing numeric data to 0)
      const fullNormalizedData: Record<string, string | number | null>[] = data.map((row) => {
        const cleanRow: Record<string, string | number | null> = {};
        if (chartType === 'scatter' || chartType === 'quadrant') {
          cleanRow[xKey] = toFiniteNumber(row[xKey]);
        } else {
          cleanRow[xKey] =
            row[xKey] !== null && row[xKey] !== undefined ? String(row[xKey]) : '-';
        }
        if (labelKey && row[labelKey] !== undefined && row[labelKey] !== null) {
          cleanRow[labelKey] = String(row[labelKey]);
        }
        for (const extraCol of PRESERVED_META_COLS) {
          if (
            row[extraCol] !== undefined &&
            (typeof row[extraCol] === 'string' ||
              typeof row[extraCol] === 'number' ||
              typeof row[extraCol] === 'boolean')
          ) {
            cleanRow[extraCol] =
              typeof row[extraCol] === 'boolean' ? String(row[extraCol]) : row[extraCol];
          }
        }
        for (const s of series) {
          if (isTimelineChart && isGanttTimeString(row[s.dataKey])) {
            cleanRow[s.dataKey] = String(row[s.dataKey]).trim();
          } else {
            cleanRow[s.dataKey] = toFiniteNumber(row[s.dataKey]);
          }
        }
        return cleanRow;
      });

      // Compute formal statistical analysis snapshot on FULL sample BEFORE display truncation
      const analysis = buildChartAnalysisSnapshot({
        chartType,
        preset: resolved.preset,
        xKey,
        labelKey,
        series,
        data: fullNormalizedData,
        thresholds,
        meta: parsedMeta,
      });

      let displayData = fullNormalizedData;
      if (chartType === 'spc_control' && fullNormalizedData.length > 200) {
        displayData = downsampleSpcDataForDisplay(
          fullNormalizedData,
          labelKey || xKey,
          series[0].dataKey,
          analysis?.spc as SpcAnalysis | undefined,
          200
        ) as Record<string, string | number | null>[];
      } else if (
        ['histogram', 'boxplot', 'quadrant', 'pareto'].includes(chartType) ||
        resolved.preset === 'correlation_matrix'
      ) {
        if (fullNormalizedData.length > 200) {
          displayData = fullNormalizedData.slice(0, 200);
        }
      } else if (fullNormalizedData.length > 120) {
        displayData = fullNormalizedData.slice(0, 120);
      }

      parsedMeta.totalRows = analysis?.totalCount ?? fullNormalizedData.length;
      parsedMeta.validRows = analysis?.validCount ?? fullNormalizedData.length;
      parsedMeta.excludedRows = analysis?.excludedCount ?? 0;
      parsedMeta.displayedRows = displayData.length;
      parsedMeta.truncatedForDisplay = displayData.length < fullNormalizedData.length;
      if (analysis?.methodVersion) parsedMeta.methodVersion = analysis.methodVersion;

      valid.push({
        id,
        kind: 'chart',
        title: typeof item.title === 'string' && item.title ? item.title : DEFAULT_CHART_TITLE,
        subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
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
        sqlRef: lastSqlQuery,
        linked: item.linked === true,
      });
    } else if (kind === 'table') {
      // 约定写在 dataJson；也接受模型写成 rowsJson、rows 或 data
      let rawRows: unknown = item.rows ?? item.rowsJson ?? item.dataJson ?? item.data;
      if (typeof rawRows === 'string') {
        try {
          rawRows = JSON.parse(rawRows);
        } catch {
          rawRows = [];
        }
      }
      rawRows = rowsToObjects(rawRows, item.columns);
      let rows = Array.isArray(rawRows)
        ? rawRows.filter((r): r is Record<string, string | number | null> => Boolean(r && typeof r === 'object'))
        : [];
      let columns = Array.isArray(item.columns) ? item.columns.map(String) : [];

      if (rows.length === 0 && lastSqlRows.length > 0) {
        rows = lastSqlRows.slice(0, 50);
        columns = lastSqlColumns;
      } else if (columns.length === 0 && rows.length > 0) {
        columns = Object.keys(rows[0]);
      }

      if (columns.length > 0 && rows.length > 0) {
        valid.push({
          id,
          kind: 'table',
          title: typeof item.title === 'string' && item.title ? item.title : 'SQL 查询结果明细',
          columns,
          rows: rows.slice(0, 50),
          totalRows: rows.length,
          sqlRef: lastSqlQuery,
          linked: item.linked === true,
        });
      }
    } else if (kind === 'insight' && typeof item.summary === 'string') {
      const rawLayout = String(item.layout || 'full');
      const layout = (['full', 'half', 'narrow'].includes(rawLayout) ? rawLayout : 'full') as
        | 'full'
        | 'half'
        | 'narrow';
      valid.push({
        id,
        kind: 'insight',
        title: typeof item.title === 'string' && item.title ? item.title : '关键业务洞察',
        summary: item.summary,
        tone: (['info', 'positive', 'warning'].includes(String(item.tone))
          ? String(item.tone)
          : 'info') as 'info' | 'positive' | 'warning',
        layout,
      });
    } else if (kind === 'figure' || kind === 'diagram') {
      valid.push(toFigureComponent(item, id));
    } else if (kind === 'scenario') {
      // 试算组件：快照只认服务端账本里的引用，模型直接写的快照/基线一律拒绝；
      // 业务校验和计算由确定性内核在渲染端执行，输入错误会如实展示在组件里
      const parsed = parseScenarioComponent(item, id, scenarioCtx?.resolveSnapshot);
      if (parsed.ok) valid.push(parsed.component);
      else scenarioCtx?.rejections?.push(parsed.reason);
    } else if (kind === 'composite') {
      let rawChildren: unknown = Array.isArray(item.children) ? item.children : undefined;
      if (!Array.isArray(rawChildren) && typeof item.childrenJson === 'string') {
        try {
          rawChildren = JSON.parse(item.childrenJson);
        } catch {
          rawChildren = [];
        }
      }
      if (Array.isArray(rawChildren)) {
        const children = normalizeA2UIComponents(
          rawChildren,
          lastSqlRows,
          lastSqlColumns,
          lastSqlQuery,
          scenarioCtx,
          true
        );
        if (onlyFigures(children)) {
          // 面板里只有图示：提到上一层，和旁边的数据组件并列
          valid.push(...children);
        } else if (children.length > 0) {
          const rawLayout = String(item.layout || 'bento');
          const layout = (['bento', 'split_2', 'master_detail'].includes(rawLayout)
            ? rawLayout
            : 'bento') as 'bento' | 'split_2' | 'master_detail';
          valid.push({
            id,
            kind: 'composite',
            title: typeof item.title === 'string' && item.title ? item.title : '组合分析面板',
            subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
            layout,
            linkField: typeof item.linkField === 'string' ? item.linkField : undefined,
            linked: typeof item.linked === 'boolean' ? item.linked : Boolean(item.linkField),
            children,
          });
        }
      }
    }
  });

  if (!nested && onlyFigures(valid)) {
    scenarioCtx?.rejections?.push(LONE_FIGURE_REASON);
    return [];
  }
  return dropDuplicateCharts(valid);
}

/** 正文里已经有图或表的代码块：此时不再自动补查询结果的图表和明细 */
export function hasInlineVisual(text: string): boolean {
  return /```(?:chart|kpi|metrics|a2ui|mermaid|svg|diagram|table|insight|composite|dashboard)\b/i.test(text);
}
