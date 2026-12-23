/**
 * 只读世界调用的共享预算：总时限、最多两次重试、鉴权失败立即停止、连续失败隔离（冷却后自动试探恢复）。
 * 记录按逻辑请求计，文案脱敏，不含令牌、地址或原始回包。
 */
import { randomUUID } from 'node:crypto';
import { WorldError } from './errors.ts';

export const MAX_READ_RETRIES = 2;
export const READ_DEADLINE_MS = 30_000;
export const MAX_READ_ROWS = 1000;
export const ISOLATE_AFTER_FAILURES = 3;
/** 隔离后的冷却时长；期满放行一次试探，成功即恢复，失败则重新冷却 */
export const ISOLATE_COOLDOWN_MS = 30_000;
const MAX_LOG = 500;

/** 建议门槛。真实部署基线建立前只作对照，不作为上线阻断。 */
export const SUGGESTED_GATES = {
  firstSuccessRate: 0.9,
  finalSuccessRate: 0.98,
  timeoutRateMax: 0.05,
  minSamples: 30,
  note: '建议门槛，真实部署基线建立前不作为上线阻断',
} as const;

export type FailureKind = 'auth' | 'denied' | 'invalid' | 'timeout' | 'rate_limit' | 'unavailable' | 'structure' | 'empty' | 'other';

export interface LogicalCallRecord {
  traceId: string;
  worldId: string;
  operation: string;
  version: string;
  attempts: number;
  firstOutcome: string;
  finalOutcome: string;
  durationMs: number;
  empty: boolean;
  rejected: boolean;
}

export interface CallMetrics {
  samples: number;
  firstAccessPassRate: number | null;
  firstSuccessRate: number;
  finalSuccessRate: number;
  analysisCompletionRate: number | null;
  analysisCompletionNote: string;
  rejectRate: number;
  emptyRate: number;
  timeoutRate: number;
  p95Ms: number;
  suggestedGates: typeof SUGGESTED_GATES;
}

const log: LogicalCallRecord[] = [];
const consecutive = new Map<string, number>();
/** 被隔离的读取 → 何时允许下一次试探（毫秒时间戳） */
const isolated = new Map<string, number>();
const accessFirst = new Map<string, boolean>();
const accessLatest = new Map<string, { key: string; ok: boolean }>();
const observedFields = new Map<string, string[]>();

const keyOf = (worldId: string, operation: string) => `${worldId}\0${operation}`;

export function resetCallBudgetForTests(): void {
  log.length = 0;
  consecutive.clear();
  isolated.clear();
  accessFirst.clear();
  accessLatest.clear();
  observedFields.clear();
}

export function classifyWorldFailure(error: unknown): FailureKind {
  const message = error instanceof Error ? error.message : '';
  const code = error instanceof WorldError ? error.code : '';
  if (/HTTP 403/.test(message) || code === 'ACCESS_DENIED' || code === 'NOT_VISIBLE') return 'denied';
  if (/401|凭据|未授权/.test(message)) return 'auth';
  if (code === 'INVALID_ARGUMENT' || code === 'UNSUPPORTED_CAPABILITY' || code === 'INVALID_CURSOR' || code === 'CURSOR_EXPIRED') return 'invalid';
  if (/HTTP 4(?!08|29)\d\d\b/.test(message)) return 'invalid';
  if (/429|限流|太多请求/.test(message)) return 'rate_limit';
  if (/超时|没有回应|已中止/.test(message)) return 'timeout';
  if (code === 'INVALID_SOURCE_RESPONSE') return 'structure';
  if (code === 'WORLD_UNAVAILABLE') return 'unavailable';
  return 'other';
}

export function isRetryableFailure(kind: FailureKind): boolean {
  return kind === 'timeout' || kind === 'rate_limit' || kind === 'unavailable';
}

/** 是否正处于暂停中。冷却期满即返回 false，让目录、草稿和巡检也能参与试探，不会一直停用。 */
export function isToolIsolated(worldId: string, operation: string): boolean {
  return (isolated.get(keyOf(worldId, operation)) ?? 0) > Date.now();
}

export function clearWorldIsolation(worldId: string): void {
  for (const key of [...isolated.keys()]) {
    if (key.startsWith(`${worldId}\0`)) isolated.delete(key);
  }
  for (const key of [...consecutive.keys()]) {
    if (key.startsWith(`${worldId}\0`)) consecutive.delete(key);
  }
}

export function listLogicalCalls(): LogicalCallRecord[] {
  return log.map((row) => ({ ...row }));
}

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[index] ?? 0;
}

export function recordAccessVerification(worldId: string, ok: boolean, key = ''): void {
  accessLatest.set(worldId, { key, ok });
  if (!accessFirst.has(worldId)) accessFirst.set(worldId, ok);
}

/** 分析目录用：没测过、通过、未通过。只反映本进程里的连接验证，不把技能安装当成验证。 */
export function worldVerification(worldId: string, key = ''): 'untested' | 'passed' | 'failed' {
  const latest = accessLatest.get(worldId);
  if (!latest || latest.key !== key) return 'untested';
  return latest.ok ? 'passed' : 'failed';
}

export function summarizeCallMetrics(rows: LogicalCallRecord[] = log): CallMetrics {
  const samples = rows.length;
  const rate = (count: number) => (samples === 0 ? 0 : count / samples);
  const accessSamples = accessFirst.size;
  const accessPass = [...accessFirst.values()].filter(Boolean).length;
  return {
    samples,
    firstAccessPassRate: accessSamples === 0 ? null : accessPass / accessSamples,
    firstSuccessRate: rate(rows.filter((row) => row.firstOutcome === 'success').length),
    finalSuccessRate: rate(rows.filter((row) => row.finalOutcome === 'success').length),
    analysisCompletionRate: null,
    analysisCompletionNote: '端到端分析完成率需要真实会话样本，本接口只统计只读逻辑请求',
    rejectRate: rate(rows.filter((row) => row.rejected).length),
    emptyRate: rate(rows.filter((row) => row.empty).length),
    timeoutRate: rate(rows.filter((row) => row.finalOutcome === 'timeout').length),
    p95Ms: percentile95(rows.map((row) => row.durationMs)),
    suggestedGates: SUGGESTED_GATES,
  };
}

function remember(record: LogicalCallRecord): void {
  log.push(record);
  if (log.length > MAX_LOG) log.shift();
}

function noteFailure(worldId: string, operation: string, kind: FailureKind): void {
  if (kind !== 'timeout' && kind !== 'rate_limit' && kind !== 'unavailable' && kind !== 'structure') return;
  const key = keyOf(worldId, operation);
  const next = (consecutive.get(key) ?? 0) + 1;
  consecutive.set(key, next);
  if (next >= ISOLATE_AFTER_FAILURES) isolated.set(key, Date.now() + ISOLATE_COOLDOWN_MS);
}

function noteSuccess(worldId: string, operation: string): void {
  const key = keyOf(worldId, operation);
  consecutive.delete(key);
  isolated.delete(key);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runReadWithBudget<T>(input: {
  worldId: string;
  operation: string;
  version: string;
  call: () => Promise<T>;
  validate?: (value: T) => void;
  isEmpty?: (value: T) => boolean;
  deadlineMs?: number;
  retryDelayMs?: number;
}): Promise<T> {
  const isolatedKey = keyOf(input.worldId, input.operation);
  const retryAt = isolated.get(isolatedKey);
  // 冷却期满后的第一次调用是试探：只试一次、不重试，免得来源还没恢复又被连续打三次
  const probing = retryAt !== undefined;
  if (probing) {
    const waitMs = retryAt - Date.now();
    if (waitMs > 0) {
      // 这是来源暂时读不到，不是权限变化：不能用 ACCESS_DENIED，否则桌面会清掉已显示的数据
      throw new WorldError('WORLD_UNAVAILABLE', `这项读取连续失败，已暂停，约 ${Math.ceil(waitMs / 1000)} 秒后可自动重试`);
    }
    // 先占住名额，试探期间的其他并发调用仍按暂停处理
    isolated.set(isolatedKey, Date.now() + (input.deadlineMs ?? READ_DEADLINE_MS));
  }
  const traceId = randomUUID();
  const started = Date.now();
  const deadline = started + (input.deadlineMs ?? READ_DEADLINE_MS);
  let attempts = 0;
  let firstOutcome = 'other';
  let lastError: unknown;
  while (attempts <= MAX_READ_RETRIES) {
    attempts += 1;
    try {
      const remaining = deadline - Date.now();
      const expired = () => new WorldError('WORLD_UNAVAILABLE', '共享读取超时，已丢弃迟到结果');
      if (remaining <= 0) throw expired();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let value: T;
      try {
        value = await Promise.race([
          input.call(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(expired()), remaining);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      if (Date.now() >= deadline) throw expired();
      input.validate?.(value);
      const empty = input.isEmpty?.(value) ?? false;
      if (attempts === 1) firstOutcome = 'success';
      noteSuccess(input.worldId, input.operation);
      remember({
        traceId,
        worldId: input.worldId,
        operation: input.operation,
        version: input.version,
        attempts,
        firstOutcome,
        finalOutcome: 'success',
        durationMs: Date.now() - started,
        empty,
        rejected: false,
      });
      return value;
    } catch (error) {
      lastError = error;
      const kind = classifyWorldFailure(error);
      if (attempts === 1) firstOutcome = kind;
      const delay = input.retryDelayMs ?? 20;
      const canRetry = !probing && isRetryableFailure(kind) && attempts <= MAX_READ_RETRIES && Date.now() + delay < deadline;
      if (!canRetry) {
        noteFailure(input.worldId, input.operation, kind);
        remember({
          traceId,
          worldId: input.worldId,
          operation: input.operation,
          version: input.version,
          attempts,
          firstOutcome,
          finalOutcome: kind,
          durationMs: Date.now() - started,
          empty: false,
          rejected: kind === 'auth' || kind === 'denied' || kind === 'invalid',
        });
        throw error;
      }
      await sleep(delay);
    }
  }
  throw lastError;
}

/** 最小只读样例：字段、分页、单位和合法空集分开判断。 */
export function inspectReadSample(sample: {
  expectedFields: string[];
  fields: string[];
  rows: unknown[] | null;
  unit?: string | null;
  expectedUnit?: string | null;
  paginated?: boolean;
  cursor?: string | null;
}): { ok: boolean; empty: boolean; problems: string[] } {
  const problems: string[] = [];
  for (const field of sample.expectedFields) {
    if (!sample.fields.includes(field)) problems.push(`缺少字段 ${field}`);
  }
  if (sample.expectedUnit && sample.unit !== sample.expectedUnit) problems.push('单位与声明不一致');
  if (sample.paginated && sample.cursor === undefined) problems.push('分页结果没有给出游标位置');
  const empty = Array.isArray(sample.rows) && sample.rows.length === 0;
  if (Array.isArray(sample.rows) && sample.rows.length > MAX_READ_ROWS) problems.push('结果超过行数上限');
  return { ok: problems.length === 0, empty, problems };
}

function readPath(data: Record<string, unknown>, name: string): { found: boolean; value: unknown } {
  let cursor: unknown = data;
  for (const part of name.split('.')) {
    if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor) || !(part in cursor)) return { found: false, value: undefined };
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return { found: true, value: cursor };
}

/** 查询结果按卡片字段核对。合法空数组不要求行内字段；声明了单位且回包带了单位时才比对。 */
export function assertQuerySample(
  fields: Array<{ name: string; unit?: string; nullable?: boolean }>,
  data: Record<string, unknown>,
): { empty: boolean } {
  const rows = Array.isArray(data.items) ? data.items : null;
  const required = fields.filter((field) => field.nullable !== true);
  const present = (record: Record<string, unknown>, name: string) => readPath(record, name).found;
  const inspected = inspectReadSample({
    expectedFields: rows && rows.length === 0 ? [] : required.map((field) => field.name),
    fields: rows && rows.length === 0 ? [] : required.filter((field) => present(data, field.name)).map((field) => field.name),
    rows: rows ?? [data],
    paginated: Object.hasOwn(data, 'next_cursor'),
    cursor: typeof data.next_cursor === 'string' || data.next_cursor === null ? data.next_cursor : undefined,
  });
  const problems = [...inspected.problems];
  if (rows && rows.length > 0) {
    for (const field of required) {
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || !present(row as Record<string, unknown>, field.name)) {
          problems.push(`缺少字段 ${field.name}`);
          break;
        }
      }
    }
  }
  for (const field of fields) {
    if (!field.unit) continue;
    const echoed = readPath(data, `${field.name}_unit`);
    if (echoed.found && echoed.value !== field.unit) problems.push('单位与声明不一致');
  }
  if (problems.length > 0) throw new WorldError('INVALID_SOURCE_RESPONSE', problems[0] ?? '查询结果与卡片不一致');
  return { empty: inspected.empty };
}

/**
 * 卡片字段是输出说明，不一定每次都出现。第一次非空成功记下当时实际出现的声明字段；
 * 之后同一工具版本若丢掉这些字段，按结构变化拒绝。合法空集不改基线。
 */
export function noteOrCheckQueryFields(
  worldId: string,
  operation: string,
  version: string,
  fields: Array<{ name: string; nullable?: boolean; nullMeans?: string }>,
  data: Record<string, unknown>,
): void {
  if (Array.isArray(data.items) && data.items.length > MAX_READ_ROWS) {
    throw new WorldError('INVALID_SOURCE_RESPONSE', '读取结果超过本次行数上限');
  }
  if (Array.isArray(data.items) && data.items.length === 0) return;
  // MOM 声明“键省略”的阶段统计随窗口变化。仅允许 null 的字段仍须保持结构稳定。
  const present = fields
    .filter((field) => !(field.nullable === true && typeof field.nullMeans === 'string' && field.nullMeans.endsWith('，键省略')))
    .filter((field) => readPath(data, field.name).found)
    .map((field) => field.name);
  const key = `${worldId}\0${operation}\0${version}`;
  const previous = observedFields.get(key);
  if (!previous) {
    observedFields.set(key, present);
    return;
  }
  const missing = previous.filter((name) => !readPath(data, name).found);
  if (missing.length > 0) throw new WorldError('INVALID_SOURCE_RESPONSE', `缺少字段 ${missing[0]}`);
}

export function describeConnectionStages(report: { ok: boolean; checks: Array<{ id: string; status: string }> }): {
  connectivity: 'pass' | 'fail';
  toolVerification: 'pass' | 'fail' | 'skip';
  capabilityAvailability: 'available' | 'unavailable';
} {
  const connect = report.checks.find((check) => check.id === 'C01');
  const connectivity = connect?.status === 'fail' || report.checks.length === 0 ? 'fail' : 'pass';
  const toolVerification = connectivity === 'fail' ? 'skip' : report.ok ? 'pass' : 'fail';
  return {
    connectivity,
    toolVerification,
    capabilityAvailability: report.ok ? 'available' : 'unavailable',
  };
}
