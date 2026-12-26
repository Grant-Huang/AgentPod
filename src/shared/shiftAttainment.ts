/**
 * 班次达成偏差报告的类型与展示辅助（docs/SHIFT_ATTAINMENT_SCENARIO.md）。
 * 前端和 Node 服务端共用：不能引用环境变量或 Node 内置模块。
 * 报告由 server/shiftAttainment.ts 生成，界面只负责展示，不重算任何数值。
 */

import { formatInstant } from './instant.ts';

export interface AttainmentScope {
  line: string;
  shift: string;
  local_date: string;
}

export interface EvidenceRef {
  id: string;
  contract: string;
  operation: string;
  /** 这次读取依据的截面时刻（带时区偏移）；来源没给时为 null */
  snapshotTime: string | null;
  truncated: boolean;
  pages: number;
}

export interface AttainmentFact {
  key: string;
  label: string;
  value: number | string | null;
  unit?: string;
  /** line：本线数值；run：整个运行的数值（来源无法按产线归属）；shift：本班 */
  coverage: 'line' | 'run' | 'shift';
  evidence: string;
}

export interface AttainmentClue {
  kind: 'equipment' | 'quality';
  subject: string;
  text: string;
  evidence: string;
}

export interface AttainmentReport {
  analysisId: string;
  version: number;
  scope: AttainmentScope;
  shiftEnded: boolean | null;
  /** 左闭右开，时刻带时区偏移 */
  window: { from: string; to: string } | null;
  facts: AttainmentFact[];
  clues: AttainmentClue[];
  gaps: string[];
  notes: string[];
  evidence: EvidenceRef[];
  /** 来源名称（含公开实例别名），由服务端按能力卡片填写 */
  source?: string | null;
  /** 来源世界编号，单产线确认要用 */
  worldId?: string;
  /** 部署方的单产线确认；applied 表示这次确实据此把合格量当作本线 */
  singleLine?: { line: string; at: string; applied: boolean } | null;
  /** 来源无法把工单归到产线（回包缺口含 work_order_line_alias） */
  lineAttributionMissing?: boolean;
  /** 服务端留存的报告编号，“写入会话”凭它取报告，不回传报告内容 */
  reportId?: string;
}

/** 事实取值的展示：达成率按百分比，其余原样加单位；空值写“无数据”，不写 0 */
export function formatFactValue(fact: Pick<AttainmentFact, 'key' | 'value' | 'unit'>): string {
  if (fact.value === null || fact.value === undefined) return '无数据';
  if (typeof fact.value === 'number' && fact.key === 'attainment_rate') {
    return `${(Math.round(fact.value * 1000) / 10).toString()}%`;
  }
  const text = typeof fact.value === 'number' ? String(Math.round(fact.value * 100) / 100) : fact.value;
  return fact.unit ? `${text} ${fact.unit}` : text;
}

export const COVERAGE_LABEL: Record<AttainmentFact['coverage'], string> = {
  line: '本线',
  run: '整个运行',
  shift: '本班',
};

/** 时间窗按来源给出的站点时刻展示，不换算成本机时刻 */
export function formatWindow(window: AttainmentReport['window']): string {
  if (!window) return '班次尚未开始，没有读取设备和质量数据';
  return `${formatInstant(window.from)} 至 ${formatInstant(window.to)}（不含结束时刻）`;
}

/** 三项范围都填了才允许运行，避免发出注定被拒的请求 */
export function scopeComplete(scope: Partial<AttainmentScope>): scope is AttainmentScope {
  return (['line', 'shift', 'local_date'] as const).every((key) => typeof scope[key] === 'string' && scope[key]!.trim() !== '');
}
