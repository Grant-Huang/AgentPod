/**
 * 路由日志：记录每条消息的路由结果与耗时，支撑验收指标
 *（普通问答不启动 Pi、简单请求一次模型调用、首字/确认延迟等）。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { RouteLogEntry, RouteTarget } from '../../src/shared/types.ts';

const MAX = 1000;
const configured = process.env.AGENTPOD_ROUTE_LOG_FILE;
const file = configured === '' ? null : configured ?? path.resolve('.agentpod_routes.json');
const entries: RouteLogEntry[] = [];

if (file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('invalid format');
    entries.push(...data.entries.slice(-MAX).filter((e: RouteLogEntry) =>
      e && ['complete', 'native', 'pi'].includes(e.target) && typeof e.at === 'string' && typeof e.messageId === 'string'));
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
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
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

export function getRouteLog(limit = 100, traceId?: string): RouteLogEntry[] {
  const selected = traceId ? entries.filter((entry) => entry.traceId === traceId) : entries;
  return selected.slice(-Math.max(1, limit)).reverse();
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
  for (const e of entries) {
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
  const complete = entries.filter((e) => e.target === 'complete');
  return {
    total: entries.length,
    byTarget,
    // 验收：普通问答（complete）应恰好 1 次模型调用，且从不启动 Pi
    completeSingleCallRate: complete.length
      ? Number((complete.filter((e) => e.modelCalls === 1).length / complete.length).toFixed(3))
      : null,
    heuristicRate: entries.length
      ? Number((entries.filter((e) => e.source === 'heuristic').length / entries.length).toFixed(3))
      : null,
  };
}
