/**
 * 路由日志：记录每条消息的路由结果与耗时，支撑验收指标
 *（普通问答不启动 Pi、简单请求一次模型调用、首字/确认延迟等）。
 */
import type { RouteLogEntry, RouteTarget } from '../../src/shared/types.ts';

const MAX = 1000;
const entries: RouteLogEntry[] = [];

export function logRoute(entry: RouteLogEntry): void {
  entries.push(entry);
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
  console.log(
    `[route] conv=${entry.conversationId} msg=${entry.messageId} -> ${entry.target} (${entry.source}) ` +
      `routeMs=${entry.routeMs} firstOutputMs=${entry.firstOutputMs ?? '-'} calls=${entry.modelCalls} :: ${entry.reason}`
  );
}

/** 事后补充（如任务完成后的总耗时与 Token） */
export function patchRoute(messageId: string, patch: Partial<RouteLogEntry>): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].messageId === messageId) {
      Object.assign(entries[i], patch);
      return;
    }
  }
}

export function getRouteLog(limit = 100): RouteLogEntry[] {
  return entries.slice(-limit).reverse();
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
      ? Number((complete.filter((e) => e.modelCalls <= 1).length / complete.length).toFixed(3))
      : null,
    heuristicRate: entries.length
      ? Number((entries.filter((e) => e.source === 'heuristic').length / entries.length).toFixed(3))
      : null,
  };
}
