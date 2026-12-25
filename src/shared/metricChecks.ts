/**
 * 指标口径核对：客户说的指标，是不是来源里的某个字段。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */

/** 各项文字的长度上限。合起来不超过 MOM-MCP 单条定义的 500 字 */
export const METRIC_CHECK_LIMITS = { metric: 60, definition: 200, filter: 120, difference: 120, by: 60 } as const;

/** 核对时看到的字段说明；来源改了其中任何一项，核对就不再有效 */
export interface CheckedField {
  name: string;
  type: string;
  unit?: string;
  meaning: string;
}

export interface CheckTarget {
  worldId: string;
  operation: string;
  field: string;
}

/** 系统找到的候选：某项只读查询里的一个字段 */
export interface MetricFieldCandidate extends Omit<CheckTarget, 'field'> {
  worldLabel: string;
  operationLabel: string;
  field: CheckedField;
  /** 模型给的理由；按文字相似度找到时为空 */
  reason: string;
  /** 试读可填的参数，不含分页参数 */
  parameters: Array<{ name: string; type: string; required: boolean; description: string }>;
  /** 证据包会用到这个操作。为 false 时，核对结果目前只作记录 */
  inEvidencePack: boolean;
}

export interface MetricSearchResult {
  candidates: MetricFieldCandidate[];
  /** model：模型从能力卡片里选的；text：模型没有给出有效结果，按文字相似度找的 */
  by: 'model' | 'text';
  /** 读不到能力卡片的来源名称；不为空时，没找到不等于没有 */
  unavailable: string[];
  /** 比较过的查询数，以及因数量太多没有比较的查询数 */
  compared: number;
  skipped: number;
  /** 没有合适字段时给开发人员的任务说明 */
  connectorTask: string | null;
}

/** 试读结果：只返回给界面，不落盘 */
export interface MetricTrial {
  source: string;
  times: string[];
  scope: string;
  notes: string[];
  /** 这次读到的记录数，以及其中有这个字段的条数 */
  records: number;
  withField: number;
  /** 几条含该字段的记录，优先列出不同取值；value 是该字段的值，context 是同一条记录的其他内容 */
  samples: Array<{ value: string; context: string }>;
}

export type MetricCheckResult = 'match' | 'mismatch';

export interface MetricCheck extends CheckTarget {
  id: string;
  metric: string;
  definition: string;
  /** 要加什么筛选条件才一致，例如“只算状态为 down 的区间” */
  filter: string;
  result: MetricCheckResult;
  /** 不一致的原因，不写业务数值 */
  difference: string;
  checkedBy: string;
  checkedAt: string;
  worldLabel: string;
  operationLabel: string;
  /** 核对时的来源绑定、映射版本和字段说明 */
  binding: string;
  mappingVersion: string;
  checkedField: CheckedField;
}

/** current 仍有效；stale 来源、映射或字段说明变了；unknown 现在读不到来源，无法判断 */
export type MetricCheckState = 'current' | 'stale' | 'unknown';
/** exportable：仍有效，而且 MOM-MCP 的证据包会用到这个操作 */
export type MetricCheckView = MetricCheck & { state: MetricCheckState; exportable: boolean };
