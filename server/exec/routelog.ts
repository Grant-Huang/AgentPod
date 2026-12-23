/**
 * 路由日志：记录每条消息的路由结果与耗时，支撑验收指标
 *（普通问答不启动 Pi、简单请求一次模型调用、首字/确认延迟等）。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DeliveryShadow, RouteLogEntry, RouteTarget } from '../../src/shared/types.ts';

export const ROUTE_LOG_LIMIT = 5000;
const routeDays = Number(process.env.AGENTPOD_ROUTE_LOG_DAYS) || 30;
const retentionMs = Math.min(90, Math.max(1, Math.floor(routeDays))) * 86_400_000;
const retained = (entry: RouteLogEntry, now: number) => Date.parse(entry.at) >= now - retentionMs;
const configured = process.env.AGENTPOD_ROUTE_LOG_FILE;
const file = configured === '' ? null : configured ?? path.resolve('.agentpod_routes.json');
const entries: RouteLogEntry[] = [];

if (file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('invalid format');
    entries.push(...data.entries.slice(-ROUTE_LOG_LIMIT).filter((e: RouteLogEntry) =>
      e && ['complete', 'native', 'pi'].includes(e.target) && typeof e.at === 'string' && typeof e.messageId === 'string' && retained(e, Date.now())));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[route] 无法读取路由记录');
  }
}

function persist(): void {
  if (!file) return;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    console.warn('[route] 保存路由记录失败');
  }
}

function print(event: string, entry: RouteLogEntry): void {
  console.info(JSON.stringify({ event, ...entry }));
}

export function logRoute(entry: RouteLogEntry): void {
  entries.push(entry);
  const now = Date.now();
  while (entries.length && (entries.length > ROUTE_LOG_LIMIT || !retained(entries[0], now))) entries.shift();
  persist();
  print('route.decision', entry);
}

export function patchRoute(taskId: string, patch: Partial<RouteLogEntry>): void {
  const entry = entries.slice().reverse().find((e) => e.taskId === taskId);
  if (!entry) return;
  Object.assign(entry, patch);
  persist();
  if (patch.endedAt) print('route.result', entry);
}

/** 旁路填表晚于路由记录完成，按 traceId 补记；记录已过期时忽略 */
export function attachDeliveryShadow(traceId: string, messageId: string, shadow: DeliveryShadow): void {
  const entry = entries.slice().reverse().find((e) => e.traceId === traceId && e.messageId === messageId);
  if (!entry) return;
  entry.deliveryShadow = shadow;
  persist();
  print('route.delivery_shadow', entry);
}

export function getRouteLog(limit = 100, traceId?: string): RouteLogEntry[] {
  const now = Date.now();
  const selected = entries.filter((entry) => retained(entry, now) && (!traceId || entry.traceId === traceId));
  return selected.slice(-Math.max(1, limit)).reverse();
}

export function markRouteAdopted(traceId: string): boolean {
  const entry = entries.find((row) => row.traceId === traceId && row.context?.comparison && row.outcome === 'completed');
  if (!entry) return false;
  if (!entry.adopted) {
    entry.adopted = true;
    persist();
  }
  return true;
}

export function getRouteStats() {
  const byTarget: Record<RouteTarget, { count: number; avgRouteMs: number; avgFirstOutputMs: number; avgModelCalls: number }> = {
    complete: { count: 0, avgRouteMs: 0, avgFirstOutputMs: 0, avgModelCalls: 0 },
    native: { count: 0, avgRouteMs: 0, avgFirstOutputMs: 0, avgModelCalls: 0 },
    pi: { count: 0, avgRouteMs: 0, avgFirstOutputMs: 0, avgModelCalls: 0 },
  };
  const sums: Record<RouteTarget, { r: number; f: number; fn: number; c: number }> = {
    complete: { r: 0, f: 0, fn: 0, c: 0 },
    native: { r: 0, f: 0, fn: 0, c: 0 },
    pi: { r: 0, f: 0, fn: 0, c: 0 },
  };
  const recent = getRouteLog(ROUTE_LOG_LIMIT);
  for (const e of recent) {
    const s = sums[e.target];
    byTarget[e.target].count++;
    s.r += e.routeMs;
    s.c += e.modelCalls;
    if (e.firstOutputMs != null) {
      s.f += e.firstOutputMs;
      s.fn++;
    }
  }
  (Object.keys(byTarget) as RouteTarget[]).forEach((k) => {
    const n = byTarget[k].count || 1;
    byTarget[k].avgRouteMs = Math.round(sums[k].r / n);
    byTarget[k].avgModelCalls = Number((sums[k].c / n).toFixed(2));
    byTarget[k].avgFirstOutputMs = sums[k].fn ? Math.round(sums[k].f / sums[k].fn) : 0;
  });
  const complete = recent.filter((e) => e.target === 'complete' && e.ruleId !== 'clarify');
  const shadows = recent.flatMap((e) => e.deliveryShadow ?? []);
  const compared = shadows.filter((s) => s.model);
  return {
    total: recent.length,
    byTarget,
    // 小模型填表与现有规则的对照（AGENTPOD_DELIVERY_SHADOW=1 时才有数据）
    deliveryShadow: { total: shadows.length, failed: shadows.length - compared.length, agreed: compared.filter((s) => !s.diff.length).length },
    // 验收：普通问答（complete）应恰好 1 次模型调用，且从不启动 Pi
    completeSingleCallRate: complete.length
      ? Number((complete.filter((e) => e.modelCalls === 1).length / complete.length).toFixed(3))
      : null,
    heuristicRate: recent.length
      ? Number((recent.filter((e) => e.source === 'heuristic').length / recent.length).toFixed(3))
      : null,
  };
}
