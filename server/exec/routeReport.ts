import {
  ROUTING_RULES, routeLatencyKeys, type RouteLatencyKey, type RouteReportGroup, type RoutingReport,
} from '../../src/shared/routingReport.ts';
import type { RouteLogEntry } from '../../src/shared/types.ts';

const PATHS = ['direct', 'native', 'pi'] as const;
const RESULTS = ['TIMEOUT', 'BUDGET_EXCEEDED', 'ARTIFACT_MISSING', 'CANCELLED', 'FAILED', 'INTERRUPTED'] as const;
const INTENTS = ['excel_sql_analysis', 'document_qa', 'news_search', 'artifact_creation',
  'session_summary', 'general_qa', 'custom_skill'] as const;
const TRANSITIONS = ['pi_unavailable', 'native_to_pi', 'direct_failure', 'provider_error', 'sql_error_threshold',
  'step_budget_exceeded'] as const;
const STATES = ['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'] as const;
const SOURCES = ['heuristic', 'direct_model', 'native_upgrade', 'fallback'] as const;
const METRICS = ['modelCalls', 'modelRequests', 'modelMs', 'toolCalls', 'toolMs', 'worldCalls', 'worldMs', 'artifacts'] as const;

const admit = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.find((item) => item === value);
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const day = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : undefined;
};
const versionOf = (e: RouteLogEntry) => /^\d{1,6}$/.test(e.ruleVersion || '') ? e.ruleVersion! : 'legacy';
const ruleOf = (e: RouteLogEntry) => e.ruleId && Object.hasOwn(ROUTING_RULES, e.ruleId) ? e.ruleId : 'unknown';
const pathOf = (e: RouteLogEntry) => e.executionPath?.filter((step) => admit(step, PATHS)).join(' → ') || 'unknown';
const resultOf = (e: RouteLogEntry) => e.resultCode ? admit(e.resultCode, RESULTS) ?? 'OTHER' : undefined;

export interface ReportFilters {
  from?: string;
  to?: string;
  ruleVersion?: string;
  ruleId?: string;
  executionPath?: string;
  errorCode?: string;
  outcome?: string;
}

export function parseRouteReportFilters(query: Record<string, unknown>): ReportFilters | null {
  const filter: ReportFilters = {};
  for (const key of ['from', 'to', 'ruleVersion', 'ruleId', 'executionPath', 'errorCode', 'outcome'] as const) {
    const value = query[key];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || value.length > 120) return null;
    if ((key === 'from' || key === 'to') && !day(value)) return null;
    filter[key] = value;
  }
  return filter.from && filter.to && filter.from > filter.to ? null : filter;
}

export function filterRouteReport(entries: RouteLogEntry[], filter: ReportFilters): RouteLogEntry[] {
  return entries.filter((e) => {
    const date = e.at.slice(0, 10);
    return (!filter.from || date >= filter.from) && (!filter.to || date <= filter.to)
      && (!filter.ruleVersion || versionOf(e) === filter.ruleVersion)
      && (!filter.ruleId || ruleOf(e) === filter.ruleId)
      && (!filter.executionPath || pathOf(e) === filter.executionPath)
      && (!filter.errorCode || resultOf(e) === filter.errorCode)
      && (!filter.outcome || e.outcome === filter.outcome);
  });
}

function summarize(entries: RouteLogEntry[], ruleVersion = '', ruleId = '', executionPath = ''): RouteReportGroup {
  let terminal = 0, failed = 0, timedOut = 0, cancelled = 0;
  const durations = Object.fromEntries(routeLatencyKeys.map((key) => [key, [] as number[]])) as Record<RouteLatencyKey, number[]>;
  for (const e of entries) {
    if (e.outcome === 'completed' || e.outcome === 'failed' || e.outcome === 'cancelled') terminal++;
    if (e.outcome === 'failed') failed++;
    if (e.resultCode === 'TIMEOUT') timedOut++;
    if (e.outcome === 'cancelled') cancelled++;
    for (const key of routeLatencyKeys) {
      const value = numeric(key === 'modelMs' || key === 'toolMs' || key === 'worldMs' ? e.metrics?.[key] : e[key]);
      if (value !== undefined) durations[key].push(value);
    }
  }
  const latency = Object.fromEntries(routeLatencyKeys.map((key) => {
    const values = durations[key].sort((a, b) => a - b);
    return [key, { count: values.length, p50: values[Math.ceil(values.length * .50) - 1] ?? null,
      p95: values[Math.ceil(values.length * .95) - 1] ?? null }];
  })) as RouteReportGroup['latency'];
  const costs = entries.flatMap(e => numeric(e.piCost) ?? []);
  return { piCost: costs.length ? costs.reduce((a,b)=>a+b,0) : undefined, pricedRuns: costs.length,
    clarifications: entries.filter(e=>e.ruleId==='clarify').length, ruleVersion, ruleId, executionPath, count: entries.length, terminal, failed, timedOut, cancelled, latency };
}

export function buildRouteReport(entries: RouteLogEntry[], filter: ReportFilters, offset: number, limit = 50): RoutingReport {
  const matched = filterRouteReport(entries, filter);
  const groups = new Map<string, RouteLogEntry[]>();
  for (const e of matched) {
    const key = [versionOf(e), ruleOf(e), pathOf(e)].join('|');
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  return {
    total: matched.length,
    summary: summarize(matched),
    groups: [...groups.values()].map((list) => summarize(list, versionOf(list[0]), ruleOf(list[0]), pathOf(list[0])))
      .sort((a, b) => b.count - a.count),
    entries: matched.slice(offset, offset + limit),
    options: {
      ruleVersions: [...new Set(entries.map(versionOf))].sort(),
      executionPaths: [...new Set(entries.map(pathOf))].sort(),
      errorCodes: [...new Set(entries.map(resultOf).filter((code): code is NonNullable<typeof code> => code !== undefined))].sort(),
    },
  };
}

/** 共享导出只通过白名单逐字段构造，避免新增字段自动泄漏。 */
export function exportRouteReport(entries: RouteLogEntry[], filter: ReportFilters) {
  return {
    schemaVersion: 1,
    entries: filterRouteReport(entries, filter).map((e) => ({
      day: day(e.at.slice(0, 10)),
      ruleVersion: versionOf(e), ruleId: ruleOf(e),
      initialRuleId: e.initialRuleId && Object.hasOwn(ROUTING_RULES, e.initialRuleId) ? e.initialRuleId : undefined,
      initialTarget: admit(e.initialTarget, ['complete', 'native', 'pi']),
      intent: admit(e.intent, INTENTS),
      source: admit(e.source, SOURCES),
      target: admit(e.target, ['complete', 'native', 'pi']),
      plannedTier: admit(e.plannedTier, ['native', 'pi']),
      executionPath: e.executionPath?.filter((step) => admit(step, PATHS)),
      outcome: admit(e.outcome, STATES), resultCode: resultOf(e),
      context: e.context && {
        documents: e.context.documents === true, tables: e.context.tables === true, worlds: e.context.worlds === true,
        customSkill: e.context.customSkill === true, dag: e.context.dag === true, comparison: e.context.comparison === true,
      },
      matchedSkillCount: numeric(e.matchedSkillCount),
      transitions: e.transitions?.filter((step) => admit(step, TRANSITIONS)),
      retries: numeric(e.retries), userCancelled: e.userCancelled === true, adopted: e.adopted === true,
      tokens: numeric(e.tokens), routeMs: numeric(e.routeMs), firstOutputMs: numeric(e.firstOutputMs),
      totalMs: numeric(e.totalMs), queueMs: numeric(e.queueMs), executionMs: numeric(e.executionMs),
      metrics: e.metrics && Object.fromEntries(METRICS.map((field) => [field, numeric(e.metrics?.[field])])),
    })),
  };
}
