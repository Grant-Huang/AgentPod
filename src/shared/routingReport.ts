import type { RouteLogEntry } from './types.ts';

export const ROUTING_RULE_VERSION = '6';
export const ROUTING_RULES = {
  clarify: '补充必要信息',
  complex: '复杂自主任务', custom_skill: '自定义技能', dag: '工作流',
  presentation: '演示文稿', svg: 'SVG 产物', world_query: '外部世界查询',
  web_search: '联网检索', agenda: '日程任务', document: '文档生成', analysis: '数据分析',
  skill_workflow: '技能与工作流', history: '历史总结', memory: '保存记忆', soul: '调整宪章',
  plant_entities: '现场业务查询', loaded_context: '已载入上下文', plain_text: '直接回答',
  long_input: '超长输入升级', detailed_complex: '复杂/详细请求', figure: '回答里要求配图',
  split_analysis: '取数后分析', write_guard: '写入审批', direct_model: '模型决策', direct_failure: 'Direct 失败后交接',
} as const;

export type RoutingRuleId = keyof typeof ROUTING_RULES;
export type RouteTransition = 'pi_unavailable' | 'native_to_pi' | 'direct_failure'
  | 'provider_error' | 'sql_error_threshold' | 'step_budget_exceeded';

export interface RouteMetrics {
  modelCalls: number;
  modelRequests: number;
  modelMs: number;
  toolCalls: number;
  toolMs: number;
  worldCalls: number;
  worldMs: number;
  artifacts: number;
}

export const emptyRouteMetrics = (): RouteMetrics => ({
  modelCalls: 0, modelRequests: 0, modelMs: 0, toolCalls: 0, toolMs: 0, worldCalls: 0, worldMs: 0, artifacts: 0,
});

export const routeLatencyKeys = ['totalMs', 'firstOutputMs', 'queueMs', 'executionMs', 'modelMs', 'toolMs', 'worldMs'] as const;
export type RouteLatencyKey = typeof routeLatencyKeys[number];
export type RouteLatency = Record<RouteLatencyKey, { count: number; p50: number | null; p95: number | null }>;

export interface RouteReportGroup {
  piCost?: number;
  pricedRuns?: number;
  clarifications?: number;
  ruleVersion: string;
  ruleId: string;
  executionPath: string;
  count: number;
  terminal: number;
  failed: number;
  timedOut: number;
  cancelled: number;
  latency: RouteLatency;
}

export interface RoutingReport {
  total: number;
  summary: RouteReportGroup;
  groups: RouteReportGroup[];
  entries: RouteLogEntry[];
  options: { ruleVersions: string[]; executionPaths: string[]; errorCodes: string[] };
}
