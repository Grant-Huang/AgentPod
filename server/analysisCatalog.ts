/**
 * 分析目录的服务端事实与只读运行（#263）。
 * 可用状态每次按当前世界、策略和连接验证重算。运行走注册表查询，关闭的工具直接拒绝。
 */
import express from 'express';
import {
  buildAnalysisCatalog,
  SHIFT_ATTAINMENT_ANALYSIS,
  type AnalysisCatalogFacts,
  type AnalysisCatalogItem,
} from '../src/shared/analysisCatalog.ts';
import { computeShiftCapacity, type ShiftCapacitySnapshot } from '../src/shared/scenarioShiftCapacity.ts';
import { getEnabledSkills, getEnabledToolIds } from './skills.ts';
import { lookupCalendarForWorld } from './world/siteCalendar.ts';
import { isToolIsolated, worldVerification } from './world/callBudget.ts';
import { WorldError } from './world/errors.ts';
import { getWorldRegistry } from './world/config.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import { narrateReport, recallReport, rememberReport } from './attainmentNarration.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import type { AttainmentReport } from '../src/shared/shiftAttainment.ts';
import { runShiftAttainment } from './shiftAttainment.ts';

export async function loadAnalysisFacts(documentCount = 0): Promise<AnalysisCatalogFacts> {
  const registry = getWorldRegistry();
  const canQuery = getEnabledToolIds().has('world_query');
  const overview = await registry.overview();
  return {
    skillInstalled: getEnabledSkills().length > 0,
    documentCount,
    worlds: overview.map((world) => {
      const calendar = lookupCalendarForWorld(world.worldId);
      return {
        worldId: world.worldId,
        label: world.label,
        domain: world.domain?.id ?? null,
        status: world.status,
        verification: worldVerification(world.worldId, registry.verificationKey(world.worldId)),
        calendarConfigured: calendar.calendar !== null,
        calendarGap: calendar.reason,
        operations: world.operations.map((operation) => ({
          id: operation.id,
          label: operation.label,
          produces: operation.produces,
          disabledByPolicy: !canQuery || operation.disabledByPolicy || isToolIsolated(world.worldId, operation.id),
          status: operation.status,
        })),
      };
    }),
  };
}

export async function listAnalyses(documentCount = 0): Promise<AnalysisCatalogItem[]> {
  return buildAnalysisCatalog(await loadAnalysisFacts(documentCount));
}

function detailOf(data: Record<string, unknown>): Record<string, unknown> {
  const processes = Array.isArray(data.processes) ? data.processes : [];
  const shift = data.shift && typeof data.shift === 'object' ? data.shift as { id?: unknown } : null;
  return {
    site: typeof data.site === 'string' ? data.site : null,
    line: typeof data.line === 'string' ? data.line : null,
    shift: typeof shift?.id === 'string' ? shift.id : null,
    processCount: processes.length,
    processes: processes.slice(0, 20).map((item) => {
      const row = item && typeof item === 'object' ? item as { id?: unknown; name?: unknown } : {};
      return { id: typeof row.id === 'string' ? row.id : null, name: typeof row.name === 'string' ? row.name : null };
    }),
  };
}

export async function runAnalysis(id: string, scope: { line?: string; shift?: string; local_date?: string }): Promise<Record<string, unknown>> {
  const registry = getWorldRegistry();
  const items = await listAnalyses();
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new WorldError('INVALID_ARGUMENT', '没有这项分析');
  if (item.status !== 'available' && item.status !== 'partial') {
    throw new WorldError('ACCESS_DENIED', item.reason);
  }
  if (!item.worldId || !item.operationId) throw new WorldError('ACCESS_DENIED', '这项分析当前没有可读取的查询');
  const card = await registry.card(item.worldId);
  const operation = card?.operations.find((op) => op.id === item.operationId && op.produces === item.entry.produces);
  if (!operation || getWorldRegistry() !== registry || worldVerification(item.worldId, registry.verificationKey(item.worldId)) !== 'passed') {
    throw new WorldError('ACCESS_DENIED', '来源已变更，请重新验证');
  }
  if (item.id === SHIFT_ATTAINMENT_ANALYSIS.id) {
    // 三项都必填：来源按产线、班次、开班日期定位登记的班次计划，缺一项就问用户，不猜
    const fields = { line: '产线', shift: '班次', local_date: '开班日期' } as const;
    for (const [name, label] of Object.entries(fields)) {
      const value = scope[name as keyof typeof fields];
      if (typeof value !== 'string' || !value.trim()) throw new WorldError('INVALID_ARGUMENT', `缺少${label}，请先确认`);
    }
    return { ...await runShiftAttainment({
      registry,
      worldId: item.worldId,
      scope: { line: scope.line!.trim(), shift: scope.shift!.trim(), local_date: scope.local_date!.trim() },
      analysisId: item.id,
      version: item.version,
    }), source: card?.source.instance ? `${card.source.label}（${card.source.instance}）` : card?.source.label ?? null };
  }
  const calendar = lookupCalendarForWorld(item.worldId);
  const required = new Set((operation.parameters ?? []).filter((parameter) => parameter.required).map((parameter) => parameter.name));
  // 用户没给产线，和班历没配好，是两种缺口。缺产线时先停，不把班历问题拿去重试。
  if (required.has('line') && (typeof scope.line !== 'string' || !scope.line.trim())) {
    throw new WorldError('INVALID_ARGUMENT', '缺少产线，请先确认产线');
  }
  if (calendar.gap && ((required.has('shift') && (typeof scope.shift !== 'string' || !scope.shift.trim())) || (required.has('local_date') && (typeof scope.local_date !== 'string' || !scope.local_date.trim())))) {
    throw new WorldError('INVALID_ARGUMENT', calendar.reason ?? '班次判断不可用');
  }
  // 只下发卡片声明的范围。无参快照仍须核对回包，不能把别的班次当作本次结果。
  const args: Record<string, string> = {};
  for (const name of ['line', 'shift', 'local_date'] as const) {
    const value = scope[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value.trim()) throw new WorldError('INVALID_ARGUMENT', '限定范围必须为非空字符串');
    if (operation.parameters?.some((parameter) => parameter.name === name)) args[name] = value;
  }
  const result = await registry.query(item.worldId, { operation: item.operationId, arguments: args }, { refs: new ReferenceLedger() });
  const snapshot = result.data as unknown as ShiftCapacitySnapshot;
  const date = typeof snapshot.shift?.start === 'string' ? snapshot.shift.start.slice(0, 10) : null;
  if (scope.local_date && date !== scope.local_date) throw new WorldError('INVALID_ARGUMENT', '开班日期不在限定范围内');
  const details = detailOf(result.data);
  if (scope.line && details.line !== scope.line) throw new WorldError('INVALID_ARGUMENT', '返回的产线不在这次限定范围内');
  if (scope.shift && details.shift !== scope.shift) throw new WorldError('INVALID_ARGUMENT', '返回的班次不在这次限定范围内');
  const baseline = snapshot.currentAllocation;
  const capacity = baseline && !result.truncated ? computeShiftCapacity(snapshot, baseline) : null;
  const verified = capacity?.verification === 'verified' && capacity.status !== 'cannot_compute';
  const source = card ? (card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label) : null;
  return {
    analysisId: item.id,
    version: item.version,
    status: item.status,
    output: item.outputs,
    capacity: capacity ?? {
      status: 'cannot_compute', verification: 'unverifiable', lineCapacity: null, gap: null,
      reason: result.truncated ? '快照被截断' : '未登记当前人员分配，无法核实产能',
    },
    verified,
    sourceScope: result.scope,
    timeContext: result.timeContext ?? null,
    source,
    time: {
      asOf: result.asOf ?? null,
      businessAsOf: result.timeContext?.businessAsOf ?? null,
      receivedAt: new Date().toISOString(),
    },
    scope: { line: details.line, shift: details.shift, local_date: date },
    details,
    shiftNote: item.status === 'partial' ? item.reason : null,
  };
}

export function analysisRouter(): express.Router {
  const router = express.Router();
  router.get('/', async (req, res) => {
    try {
      const documentCount = Number(req.query.documents ?? 0);
      const items = await listAnalyses(Number.isFinite(documentCount) ? documentCount : 0);
      res.json({ version: 1, items });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : '分析目录读取失败' });
    }
  });
  router.post('/:id/run', async (req, res) => {
    try {
      if (req.body?.enterpriseAssets === 'none') throw new WorldError('ACCESS_DENIED', '本轮不使用企业资产');
      const { line, shift, local_date } = req.body ?? {};
      const result = await runAnalysis(req.params.id, { line, shift, local_date });
      // 班次达成报告留一份在内存里，会话叙述只凭编号取用，客户端无法改动报告内容
      if (req.params.id === SHIFT_ATTAINMENT_ANALYSIS.id) {
        res.json({ ...result, reportId: rememberReport(result as unknown as AttainmentReport) });
        return;
      }
      res.json(result);
    } catch (error) {
      const code = error instanceof WorldError ? error.code : '';
      const status = code === 'ACCESS_DENIED' ? 403 : code === 'INVALID_ARGUMENT' ? 400 : 502;
      res.status(status).json({ error: error instanceof Error ? error.message : '分析运行失败' });
    }
  });
  router.post('/shift-attainment/narrate', async (req, res) => {
    const report = recallReport(String(req.body?.reportId ?? ''));
    if (!report) {
      res.status(404).json({ error: '报告已过期，请重新读取后再写入会话' });
      return;
    }
    const endpoint = req.body?.settings?.lightweight || DEFAULT_GATEWAY_SETTINGS.lightweight;
    res.json(await narrateReport(report, endpoint));
  });
  return router;
}
