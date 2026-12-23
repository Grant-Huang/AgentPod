/**
 * 版本化分析目录（#263）。
 * 只描述“现在能回答什么”，不保存某一次运行的数字。Skill 只提供方法，不能单独把条目标成可用。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */

export const ANALYSIS_CATALOG_VERSION = 1;

export type AnalysisStatus = 'available' | 'partial' | 'pending' | 'unavailable';

export type EnterpriseAssetScope = 'auto' | 'none';

export interface AnalysisDefinition {
  id: string;
  version: number;
  title: string;
  question: string;
  domain: string;
  inputs: string[];
  outputs: string[];
  entry: { kind: 'query'; produces: string };
  /** 可选的补充读取契约：缺了照常运行，并在结果里说明缺哪一项 */
  supplements?: string[];
  /** 是否依赖维护者配置的站点班历；来源自己给出班次起止的分析不依赖 */
  needsSiteCalendar: boolean;
  dependsOn: string[];
  evidence: string[];
  refresh: string;
}

export interface AnalysisWorldFact {
  worldId: string;
  label: string;
  domain: string | null;
  status: 'ok' | 'unavailable' | 'conflict' | 'disconnected';
  verification: 'untested' | 'passed' | 'failed';
  calendarConfigured: boolean;
  /** 缺班历的具体原因。有值时不得把部分可用写成同一种故障 */
  calendarGap?: string | null;
  operations: Array<{
    id: string;
    label: string;
    produces?: string;
    disabledByPolicy: boolean;
    status?: string;
  }>;
}

export interface AnalysisCatalogFacts {
  worlds: AnalysisWorldFact[];
  skillInstalled: boolean;
  documentCount: number;
}

export interface AnalysisCatalogItem extends AnalysisDefinition {
  status: AnalysisStatus;
  reason: string;
  worldId: string | null;
  operationId: string | null;
  draft: string;
}

export const SHIFT_CAPACITY_ANALYSIS: AnalysisDefinition = {
  id: 'shift-capacity',
  version: 1,
  title: '班次产能',
  question: '当前班次的产能和人员配置是否够用？',
  domain: 'mes',
  inputs: ['产线', '班次', '开班日期'],
  outputs: ['产能结论', '工序明细', '来源与时间'],
  entry: { kind: 'query', produces: 'shift_capacity_snapshot@1' },
  dependsOn: ['班次产能快照查询'],
  evidence: ['来源', '业务时间', '工序明细'],
  refresh: '每次运行重新读取快照，不沿用上次数字',
  needsSiteCalendar: true,
};

/** 班次达成偏差（docs/SHIFT_ATTAINMENT_SCENARIO.md）。班次起止由来源给出，不依赖本机班历。 */
export const SHIFT_ATTAINMENT_ANALYSIS: AnalysisDefinition = {
  id: 'shift-attainment',
  version: 1,
  title: '班次达成偏差',
  question: '本班产量为什么没达标？',
  domain: 'mes',
  inputs: ['产线', '班次', '开班日期'],
  outputs: ['计划与合格', '同时间窗的设备与质量线索', '缺口'],
  entry: { kind: 'query', produces: 'shift_attainment@1' },
  supplements: ['equipment_losses@1', 'quality_yield@1'],
  dependsOn: ['班次达成查询'],
  evidence: ['来源', '已提交分钟', '证据编号'],
  refresh: '每次运行重新读取，不沿用上次数字',
  needsSiteCalendar: false,
};

export const BUILTIN_ANALYSES: AnalysisDefinition[] = [SHIFT_CAPACITY_ANALYSIS, SHIFT_ATTAINMENT_ANALYSIS];

const STATUS_LABEL: Record<AnalysisStatus, string> = {
  available: '可用',
  partial: '部分可用',
  pending: '待验证',
  unavailable: '不可用',
};

export function analysisStatusLabel(status: AnalysisStatus): string {
  return STATUS_LABEL[status];
}

function draftFor(definition: AnalysisDefinition, worldId: string | null, calendarUnavailable = false): string {
  const scope = worldId ? `范围：${definition.domain} · ${worldId}` : `范围：${definition.domain}`;
  const ask = calendarUnavailable
    ? '仅可读快照，班次判断不可用。请维护者补配站点班次。缺少产线时向我询问，不要推断班次，也不要按浏览器时区判断。请按当前来源读取快照，不要沿用上次数字。'
    : '请先确认产线、班次和站点开班日期，缺少范围时向我询问。请按当前来源重新读取，不要沿用上次数字。';
  return `${definition.question}\n${scope}\n分析：${definition.id}@${definition.version}\n${ask}`;
}

/** 已有未发送草稿时原样保留，不覆盖，也不表示已经发送。 */
export function applyAnalysisDraft(existing: string, draft: string): { text: string; preserved: boolean } {
  if (existing.trim()) return { text: existing, preserved: true };
  return { text: draft, preserved: false };
}

/** 排除企业资产时，历史里的问题和回答都可能包含上次引用的企业数据。 */
export function historyForEnterpriseScope<T extends { role: 'user' | 'assistant'; content: string }>(
  history: T[],
  scope: EnterpriseAssetScope,
): T[] {
  if (scope !== 'none') return history;
  return [];
}

export function readEnterpriseAssetScope(value: unknown): EnterpriseAssetScope {
  return value === 'none' ? 'none' : 'auto';
}

function evaluateOne(definition: AnalysisDefinition, facts: AnalysisCatalogFacts): AnalysisCatalogItem {
  const base = { ...definition, worldId: null as string | null, operationId: null as string | null, draft: draftFor(definition, null) };
  const candidates = facts.worlds.filter((world) => world.domain === definition.domain);
  if (candidates.length === 0) {
    const onlyDocuments = facts.documentCount > 0 && facts.worlds.length === 0;
    return {
      ...base,
      status: 'unavailable',
      reason: onlyDocuments
        ? '目前只有文档，没有可核对的业务数据，不能宣称这项分析可用'
        : facts.skillInstalled
          ? '已安装技能只提供方法，缺少已验证的业务数据'
          : '尚未接入这项分析需要的业务数据',
    };
  }
  const ready = candidates.find((world) => world.status === 'ok');
  if (!ready) {
    return { ...base, status: 'unavailable', reason: '业务来源当前不可用，已停止这项分析' };
  }
  const operation = ready.operations.find((item) => item.produces === definition.entry.produces && item.status !== 'not_connected');
  if (!operation) {
    return {
      ...base,
      worldId: ready.worldId,
      status: 'unavailable',
      reason: facts.skillInstalled
        ? '已安装技能只提供方法，来源还没有声明这项分析需要的查询'
        : '来源还没有声明这项分析需要的查询',
      draft: draftFor(definition, ready.worldId),
    };
  }
  const located = {
    ...base,
    worldId: ready.worldId,
    operationId: operation.id,
    draft: draftFor(definition, ready.worldId),
  };
  if (operation.status === 'source_unavailable') {
    return { ...located, status: 'unavailable', reason: '查询来源暂不可用，请恢复后再试' };
  }
  if (operation.disabledByPolicy) {
    return { ...located, status: 'unavailable', reason: '这项查询已被关闭，不能继续分析' };
  }
  if (ready.verification === 'untested') {
    return { ...located, status: 'pending', reason: '查询已出现，但还没有通过连接验证' };
  }
  if (ready.verification === 'failed') {
    return { ...located, status: 'unavailable', reason: '连接验证未通过，不能宣称这项分析可用' };
  }
  if (definition.needsSiteCalendar && !ready.calendarConfigured) {
    const reason = ready.calendarGap?.trim() || '可以读取产能快照，但站点班次尚未配置，班次判断不可用';
    return {
      ...located,
      status: 'partial',
      reason,
      draft: draftFor(definition, ready.worldId, true),
    };
  }
  return { ...located, status: 'available', reason: '查询已验证，可以按当前范围重新读取' };
}

/** 按稳定分析 ID 去重。同一条分析只出现一次。 */
export function buildAnalysisCatalog(facts: AnalysisCatalogFacts): AnalysisCatalogItem[] {
  const seen = new Set<string>();
  const items: AnalysisCatalogItem[] = [];
  for (const definition of BUILTIN_ANALYSES) {
    if (seen.has(definition.id)) continue;
    seen.add(definition.id);
    items.push(evaluateOne(definition, facts));
  }
  return items;
}

export function filterAnalysisCatalog(
  items: AnalysisCatalogItem[],
  query: { text?: string; domain?: string; status?: AnalysisStatus | 'all' },
): AnalysisCatalogItem[] {
  const text = query.text?.trim().toLowerCase() ?? '';
  return items.filter((item) => {
    if (query.domain && query.domain !== 'all' && item.domain !== query.domain) return false;
    if (query.status && query.status !== 'all' && item.status !== query.status) return false;
    if (!text) return true;
    return `${item.title} ${item.question} ${item.domain}`.toLowerCase().includes(text);
  });
}
