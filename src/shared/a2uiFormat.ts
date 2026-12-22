/**
 * A2UI 图表可读性格式化与导出辅助函数（纯 TS，无 DOM / Node 依赖）。
 * 兼容 Node 22 原生 strip-types 与 Vite 前端打包。
 */

export interface A2UIChartMetaSummaryInput {
  source?: string;
  unit?: string;
  coverage?: string;
  timeRange?: { start?: string; end?: string };
  asOf?: string;
  timezone?: string;
  totalRows?: number;
  validRows?: number;
  truncatedForDisplay?: boolean;
  displayedRows?: number;
}

/**
 * 为紧凑 Y 轴格式化数值：
 * - >= 1 亿 → 1.2亿
 * - >= 1 万 → 1.2万
 * - >= 1000 → 千分位整数或 1 位小数
 * - < 1000 → 最多保留 2 位小数且去除尾随零
 */
export function formatAxisNumber(value: unknown): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return String(value ?? '');
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';

  if (abs >= 1e8) {
    return `${sign}${trimTrailingZeros((abs / 1e8).toFixed(abs >= 1e9 ? 1 : 2))}亿`;
  }
  if (abs >= 1e4) {
    return `${sign}${trimTrailingZeros((abs / 1e4).toFixed(abs >= 1e5 ? 1 : 2))}万`;
  }
  if (abs >= 1000) {
    return num.toLocaleString('zh-CN', { maximumFractionDigits: abs >= 10000 ? 0 : 1 });
  }
  if (Number.isInteger(num)) {
    return String(num);
  }
  return num.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function trimTrailingZeros(raw: string): string {
  return raw.replace(/\.?0+$/, '');
}

/**
 * 根据类目长度智能截断 X 轴标签，避免短数据集过度截断。
 */
export function formatShortAxisLabel(value: unknown, maxLen = 9): string {
  const text = String(value ?? '').trim();
  const limit = Math.max(4, Math.floor(maxLen));
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

/**
 * 计算自适应 X 轴标签最大字数（点数越少越完整展示）。
 */
export function getAdaptiveTickMaxLen(pointCount: number): number {
  if (pointCount <= 5) return 14;
  if (pointCount <= 8) return 10;
  if (pointCount <= 12) return 8;
  return 7;
}

/**
 * 生成安全的导出文件名（保留中英文、数字、下划线与连字符）。
 */
export function sanitizeExportFilename(title: string, ext: 'csv' | 'png'): string {
  const base = (title || 'chart')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return `${base || 'chart'}.${ext}`;
}

/**
 * 构建单行精简元信息摘要，供卡片页脚与导出图片脚注共用。
 */
export function buildChartMetaSummary(
  meta?: A2UIChartMetaSummaryInput,
  thresholdUnit?: string
): string {
  if (!meta && !thresholdUnit) return '';
  const parts: string[] = [];
  if (meta?.source) parts.push(`来源 ${meta.source}`);
  const unit = meta?.unit || thresholdUnit;
  if (unit) parts.push(`单位 ${unit}`);
  if (meta?.coverage) {
    parts.push(`范围 ${meta.coverage}`);
  } else if (meta?.timeRange && (meta.timeRange.start || meta.timeRange.end)) {
    parts.push(`时间窗 ${meta.timeRange.start || ''} ~ ${meta.timeRange.end || ''}`);
  }
  if (meta?.asOf) parts.push(`截至 ${meta.asOf}`);
  if (meta?.timezone) parts.push(meta.timezone);
  if (meta?.totalRows !== undefined) {
    let rowText = `样本 ${meta.totalRows}`;
    if (meta.validRows !== undefined && meta.validRows !== meta.totalRows) {
      rowText += ` (有效 ${meta.validRows})`;
    }
    if (meta.truncatedForDisplay && meta.displayedRows !== undefined) {
      rowText += ` · 展示 ${meta.displayedRows}`;
    }
    parts.push(rowText);
  }
  return parts.join(' · ');
}
