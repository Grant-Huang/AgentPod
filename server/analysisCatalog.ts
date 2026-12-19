/**
 * 分析目录的服务端事实与只读运行（#263）。
 * 可用状态每次按当前世界、策略和连接验证重算。运行走注册表查询，关闭的工具直接拒绝。
 */
import express from 'express';
import {
  buildAnalysisCatalog,
  type AnalysisCatalogFacts,
  type AnalysisCatalogItem,
} from '../src/shared/analysisCatalog.ts';
import { getEnabledSkills } from './skills.ts';
import { calendarForWorld } from './world/siteCalendar.ts';
import { worldVerification } from './world/callBudget.ts';
import { WorldError } from './world/errors.ts';
import { getWorldRegistry } from './world/config.ts';
import { ReferenceLedger } from './world/queryGuard.ts';

export async function loadAnalysisFacts(documentCount = 0): Promise<AnalysisCatalogFacts> {
  const overview = await getWorldRegistry().overview();
  return {
    skillInstalled: getEnabledSkills().length > 0,
    documentCount,
    worlds: overview.map((world) => ({
      worldId: world.worldId,
      label: world.label,
      domain: world.domain?.id ?? null,
      status: world.status,
      verification: worldVerification(world.worldId),
      calendarConfigured: calendarForWorld(world.worldId) !== null,
      operations: world.operations.map((operation) => ({
        id: operation.id,
        label: operation.label,
        produces: operation.produces,
        disabledByPolicy: operation.disabledByPolicy,
        status: operation.status,
      })),
    })),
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

export async function runAnalysis(id: string, scope: { line?: string; shift?: string }): Promise<Record<string, unknown>> {
  const items = await listAnalyses();
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new WorldError('INVALID_ARGUMENT', '没有这项分析');
  if (item.status !== 'available' && item.status !== 'partial') {
    throw new WorldError('ACCESS_DENIED', item.reason);
  }
  if (!item.worldId || !item.operationId) throw new WorldError('ACCESS_DENIED', '这项分析当前没有可读取的查询');
  const result = await getWorldRegistry().query(item.worldId, { operation: item.operationId, arguments: {} }, { refs: new ReferenceLedger() });
  const details = detailOf(result.data);
  if (scope.line && details.line !== scope.line) throw new WorldError('INVALID_ARGUMENT', '返回的产线不在这次限定范围内');
  if (scope.shift && details.shift !== scope.shift) throw new WorldError('INVALID_ARGUMENT', '返回的班次不在这次限定范围内');
  const card = await getWorldRegistry().card(item.worldId);
  const source = card ? (card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label) : null;
  return {
    analysisId: item.id,
    version: item.version,
    status: item.status,
    output: item.outputs,
    source,
    time: {
      asOf: result.asOf ?? null,
      businessAsOf: result.timeContext?.businessAsOf ?? null,
      receivedAt: new Date().toISOString(),
    },
    scope: { line: details.line, shift: details.shift },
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
      const line = typeof req.body?.line === 'string' ? req.body.line : undefined;
      const shift = typeof req.body?.shift === 'string' ? req.body.shift : undefined;
      res.json(await runAnalysis(req.params.id, { line, shift }));
    } catch (error) {
      const code = error instanceof WorldError ? error.code : '';
      const status = code === 'ACCESS_DENIED' ? 403 : code === 'INVALID_ARGUMENT' ? 400 : 502;
      res.status(status).json({ error: error instanceof Error ? error.message : '分析运行失败' });
    }
  });
  return router;
}
