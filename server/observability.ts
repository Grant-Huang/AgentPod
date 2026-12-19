import type { RouteMetrics } from '../src/shared/routingReport.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

type Outcome = 'ok' | 'error' | 'timeout' | 'cancelled';
type Fields = Record<string, string | number | undefined>;

const context = new AsyncLocalStorage<{ traceId: string; spanId?: string; metrics?: RouteMetrics }>();
export const TRACE_HEADER = 'x-trace-id';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function currentTraceId(): string | undefined {
  return context.getStore()?.traceId;
}

export function withTrace<T>(traceId: string, fn: () => T, metrics?: RouteMetrics): T {
  return context.run({ traceId, metrics }, fn);
}

export function collectRouteMetrics<T>(metrics: RouteMetrics, fn: () => T): T {
  const active = context.getStore();
  return active ? context.run({ ...active, metrics }, fn) : fn();
}

export function errorOutcome(error: unknown): { outcome: Outcome; code: string } {
  const e = error instanceof Error ? error as Error & { code?: string; reason?: string; status?: number } : undefined;
  if (e?.code === 'model_idle_timeout' || e?.reason === 'timeout' || e?.name === 'TimeoutError' ||
    (e?.code === 'WORLD_UNAVAILABLE' && /毫秒没有回应/.test(e.message))) {
    return { outcome: 'timeout', code: e.code === 'model_idle_timeout' ? e.code : 'TIMEOUT' };
  }
  if (e?.name === 'AbortError' || e?.reason === 'cancelled') return { outcome: 'cancelled', code: 'CANCELLED' };
  if (e?.name === 'SvgRejectedError') return { outcome: 'error', code: 'SVG_REJECTED' };
  if (typeof e?.status === 'number') return { outcome: 'error', code: `HTTP_${e.status}` };
  return { outcome: 'error', code: 'FAILED' };
}

function write(stage: string, durationMs: number, outcome: Outcome, fields: Fields): void {
  const span = context.getStore();
  if (!span) return;
  const elapsed = Math.round(Math.max(0, durationMs));
  const metrics = span.metrics;
  if (metrics) {
    if (stage === 'model.call' || stage === 'pi.model') {
      metrics.modelCalls++;
      metrics.modelMs += elapsed;
    } else if (stage === 'model.request') {
      metrics.modelRequests++;
    } else if (stage.startsWith('world.source.')) {
      metrics.worldCalls++;
      metrics.worldMs += elapsed;
    } else if (stage === 'pi.tool') {
      metrics.toolCalls++;
      metrics.toolMs += elapsed;
    }
  }
  console.info(JSON.stringify({
    event: 'trace', at: new Date().toISOString(), traceId: span.traceId, spanId: span.spanId, stage,
    durationMs: elapsed, outcome, ...fields,
  }));
}

export function recordStage(stage: string, startedAt: number, outcome: Outcome, fields: Fields = {}): void {
  write(stage, performance.now() - startedAt, outcome, fields);
}

export async function traceStage<T>(
  stage: string,
  fn: () => T | Promise<T>,
  fields: Fields = {},
  classify?: (result: T) => { outcome: Outcome; code?: string },
): Promise<T> {
  const parent = context.getStore();
  if (!parent) return fn();
  const startedAt = performance.now();
  const spanId = randomUUID();
  return context.run({ ...parent, spanId }, async () => {
    const detail = { ...fields, parentSpanId: parent.spanId };
    try {
      const result = await fn();
      const status = classify?.(result);
      recordStage(stage, startedAt, status?.outcome ?? 'ok', { ...detail, code: status?.code });
      return result;
    } catch (error) {
      const { outcome, code } = errorOutcome(error);
      recordStage(stage, startedAt, outcome, { ...detail, code });
      throw error;
    }
  });
}

export const traceHttp: RequestHandler = (req, res, next) => {
  const p = req.path;
  let stage: string;
  if (p === '/api/chat/stream') stage = 'chat.http';
  else if (p === '/api/desktops' || p.startsWith('/api/desktops/')) {
    if (p === '/api/desktops/telemetry') stage = 'desktop.telemetry';
    else if (p.endsWith('/invoke') || p.endsWith('/preview-invoke')) stage = 'desktop.invoke';
    else if (p === '/api/desktops') stage = 'desktop.list';
    else stage = req.method === 'GET' ? 'desktop.load' : 'desktop.request';
  } else if (/^\/api\/artifacts\/[^/]+\/download$/.test(p)) stage = 'artifact.download';
  else return next();
  const supplied = req.get(TRACE_HEADER);
  const traceId = stage.startsWith('desktop.') && supplied && UUID.test(supplied) ? supplied : randomUUID();
  const spanId = randomUUID();
  const startedAt = performance.now();
  res.setHeader(TRACE_HEADER, traceId);
  const finish = () => {
    if (stage === 'desktop.telemetry') return;
    const status = res.statusCode;
    const outcome = !res.writableFinished ? 'cancelled' : status === 504 || res.locals.traceTimedOut ? 'timeout' : status >= 400 ? 'error' : 'ok';
    context.run({ traceId, spanId }, () => recordStage(stage, startedAt, outcome,
      { method: req.method, status, code: res.locals.traceCode, artifactId: res.locals.traceArtifactId, originTraceId: res.locals.originTraceId }));
  };
  res.once('close', finish);
  context.run({ traceId, spanId }, next);
};

const desktopEvents = {
  load_timeout: ['desktop.browser.load', 'timeout', 'HTTP_TIMEOUT'],
  load_network: ['desktop.browser.load', 'error', 'NETWORK_ERROR'],
  canvas_ready: ['desktop.canvas.load', 'ok', undefined],
  canvas_timeout: ['desktop.canvas.load', 'timeout', 'READY_TIMEOUT'],
  script_error: ['desktop.canvas.script', 'error', 'SCRIPT_ERROR'],
  bridge_timeout: ['desktop.bridge', 'timeout', 'BRIDGE_TIMEOUT'],
  bridge_network: ['desktop.bridge', 'error', 'NETWORK_ERROR'],
} as const;

export const desktopTelemetry: RequestHandler = (req, res) => {
  const { event, durationMs } = req.body || {};
  if (typeof event !== 'string' || !Object.hasOwn(desktopEvents, event) ||
    typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 3_600_000) {
    res.sendStatus(400);
    return;
  }
  const [stage, outcome, code] = desktopEvents[event as keyof typeof desktopEvents];
  write(stage, durationMs, outcome, { code });
  res.sendStatus(204);
};
