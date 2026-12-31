import { asksOutput } from './planAnswer.ts';
import { NO_SUCH_QUERY } from './registry.ts';
import type { QueryResolution, QueryAudit } from './queryResolution.ts';
import { APPROVED_ROUTE, SIM_ROUTE, matchesRoute, processRoute } from './approvedRoute.ts';
import { createHash } from 'node:crypto';
import {
  bindingToWire,
  describeTimeColumns,
  parseTimeContextWire,
  relativeWindowToWire,
  resolveWorldRelativeWindow,
  timeContextToWire,
} from '../../src/shared/worldTime.ts';
import { lookupCalendarForWorld } from './siteCalendar.ts';
import type { TimeSliceLedger } from './timeSliceLedger.ts';
import { describeScope, type EvidenceSource, type PublicScope, type ReadEvidence } from '../../src/shared/worldEvidence.ts';
/**
 * 给模型用的 world 工具：world_list / world_observe / world_poll。
 *
 * 全部只读。没有任何写入、推进、控制类工具（写入走第二阶段的"提案 → 人批准 → 执行"，不经模型直接调用）。
 * 结果统一为 `{ ok: true, ... }` 或 `{ ok: false, code, error }`，错误文案来自 WorldError（已脱敏）。
 */
import { type FunctionDeclaration, Type } from '@google/genai';
import { WorldError } from './errors.ts';
import { getWorldRegistry } from './config.ts';
import type { ReferenceLedger } from './queryGuard.ts';
import { SHIFT_CAPACITY_SNAPSHOT_CONTRACT, type SnapshotLedger } from './snapshotLedger.ts';
import type { CardOperation, WorldCard, WorldTimeContext } from './types.ts';

export type WorldToolName = 'world_list' | 'world_describe' | 'world_observe' | 'world_poll' | 'world_query';
export const WORLD_TOOL_NAMES: WorldToolName[] = ['world_list', 'world_describe', 'world_observe', 'world_poll', 'world_query'];

/**
 * 工具运行时的会话上下文。
 * refs：本次分析（一次 harness 运行）内的"引用记录"——world_query 的引用型参数只认这里登记过的值，
 * 由调用方（harness）每次分析创建一份；不持久化，下一次分析从头开始。
 */
export interface WorldToolContext {
  onComponentRead?: (read:import('../componentBinding.ts').ComponentRead)=>void;
  refs?: ReferenceLedger;
  /** 本次分析里的快照账本：声明 produces=shift_capacity_snapshot@2 的查询，其返回值只存这里，不整份交给模型 */
  snapshots?: SnapshotLedger;
  routeSimulation?: boolean;
  acceptRoute?: (spec: NonNullable<ReturnType<typeof processRoute>>) => void;
  /** 本次分析里各世界最近读取截面；第二个世界读到后由服务端给出对账结论 */
  timeSlices?: TimeSliceLedger;
  /** 本轮已对某世界的班次快照做过一次读取。班历缺口不再重复查询 */
  calendarStops?: Set<string>;
  /** world_query 的结果体积上限；缺省 MAX_RESULT_CHARS。只给不把结果直接交给模型的调用方放宽，例如先由代码精简的写作取材 */
  maxResultChars?: number;
  projectSeries?: (data: Record<string, unknown>, args: Record<string, unknown>, source: string) => Record<string, unknown>;
  discoveryText?: string;
  resolution?: QueryResolution;
  canRetry?: () => boolean;
}

/** world_query 的 arguments_json 字符串上限：参数都是短值，过长直接拒绝，不去解析。 */
const MAX_ARGUMENTS_JSON_CHARS = 8_000;

/** 回给模型的结果体积上限：超出时丢弃多余条目并标记 truncated，避免一次读取撑爆上下文。 */
const MAX_RESULT_CHARS = 20_000;

export const WORLD_LIST_DECLARATION: FunctionDeclaration = {
  name: 'world_list',
  description:
    'List the external systems ("worlds") AgentPod is connected to, with each one\'s access level. Read-only. Call this first to get valid world_id values.',
  parameters: { type: Type.OBJECT, properties: {} },
};

export const WORLD_DESCRIBE_DECLARATION: FunctionDeclaration = {
  name: 'world_describe',
  description:
    'Read the capability card of one connected world: which business domain it covers, which source system provides it (cite this source label when you quote its data), and which operations exist — each with a status (enabled / not_connected = the source has no such capability / source_unavailable), field meanings, identifiers and scope limits. Read-only. Call it before world_observe when you need to know what data exists or what a field means. Without optional arguments it returns a compact operation list; pass capability or operation_id to get field-level detail. If the data you need is not in the card, say so plainly — never guess a field, and never join records across worlds by similar names: only identifiers of the same kind with exactly equal values refer to the same business entity.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      world_id: { type: Type.STRING, description: 'World id from world_list.' },
      capability: { type: Type.STRING, description: 'Optional: only operations of this capability, with field-level detail.' },
      operation_id: { type: Type.STRING, description: 'Optional: one operation, with field-level detail.' },
    },
    required: ['world_id'],
  },
};

export const WORLD_OBSERVE_DECLARATION: FunctionDeclaration = {
  name: 'world_observe',
  description:
    'Read the current state of objects (e.g. work orders) in one connected world. Read-only snapshot — a read never advances simulation. Keep business cutoff, capture time, and host receive time separate when time_context is present; if only as_of is present, label it as source time with undeclared semantics and do not use it for freshness. Keep as_of separate from clock and report time_base / binding.time_basis verbatim. Prefer source site_time strings over client timezone conversion. The result includes relative_window resolved by the server from the source time context: quote it for "today" / "previous shift" / "last 24 hours", and do not invent a current or previous shift when relative_window says it is unavailable. After this analysis has read a second world, the result may also include reconcile; if status is not comparable, say the worlds cannot be exactly reconciled. The result includes a `cursor`: keep it and pass it to world_poll to read later events. Never invent object ids; list first, then fetch a single object by id.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      world_id: { type: Type.STRING, description: 'World id from world_list.' },
      object_type: { type: Type.STRING, description: "Object type, e.g. 'work_order' or 'run'." },
      object_id: { type: Type.STRING, description: 'Optional: fetch one object by id instead of listing.' },
      limit: { type: Type.INTEGER, description: 'Max objects when listing (default 20, max 50).' },
    },
    required: ['world_id', 'object_type'],
  },
};

export const WORLD_POLL_DECLARATION: FunctionDeclaration = {
  name: 'world_poll',
  description:
    'Read events that happened in a world after a cursor (from world_observe or a previous world_poll). Read-only. Events carry occurred_at when the source knows the instant; if only clock is present, report it with the declared time_base and never infer occurred_at from it. Each event has a stable id: treat an event with an id you have already seen as a duplicate. Save `next_cursor` for the next poll; an empty page still returns a cursor. If the code is CURSOR_EXPIRED, call world_observe again to get a fresh cursor.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      world_id: { type: Type.STRING, description: 'World id from world_list.' },
      cursor: { type: Type.STRING, description: 'Opaque cursor; copy it exactly, never construct one.' },
      limit: { type: Type.INTEGER, description: 'Max events (default 20, max 100).' },
    },
    required: ['world_id', 'cursor'],
  },
};

export const WORLD_QUERY_DECLARATION: FunctionDeclaration = {
  name: 'world_query',
  description:
    'Run one named, read-only query offered by a connected world (an operation of kind "query" in its capability card, e.g. "find a work order", "read why it was late"). ' +
    'Use complete matched_cards from world_list, otherwise call world_describe first to see query operations and parameters. Pass the operation id as `operation` and its parameters as a JSON object string in `arguments_json`. ' +
    'Parameters that the card marks as coming from another operation (from_operation / from_field) are REFERENCES: copy the value exactly from that earlier query result — never invent one, and never put an order number or other user-typed text where a reference is required. ' +
    'For relative windows use the same source’s business cutoff, never the host clock. If the user specified no dates and the card permits a default window, omit optional from/to. Preserve explicit dates and all filters. ' +
    'When time_context is present, report business_as_of / captured_at / received_at and site_time separately; only a cutoff with a complete business watermark can establish freshness. If only as_of is present, say "source time, semantics undeclared" and do not treat wall-clock age as stale business data. Snapshot data is NOT real-time. ' +
    'For run evidence, verify matching timeline_version and coverage.consistency_token before exact reconciliation. Check actual coverage and endpoint_policy separately. Disclose separate reads or incomplete evidence when they cannot be verified. ' +
    'Relative dates for THIS world ("today", "previous shift", "last 24 hours") follow the server-resolved relative_window from the source binding time basis and site calendar — never the server news date alone, and never invent a previous-shift window when relative_window says it is unavailable. After this analysis has read a second world, follow reconcile: only treat worlds as exactly reconcilable when status is comparable; otherwise state the gap. ' +
    'If the result says maturity is not verified, say the data has not been verified by the source. ' +
    'When `time_base` is "rfc3339", every moment is text with a UTC offset, and window parameters such as `from` / `to` take the same form (`to` is exclusive). Quote the source clock time as given; never reproject it with the client tzdb. A simulation and a live source look alike, so when time_context.kind is "run" you must say the data is simulated. ' +
    'If `time_base` or a field unit states another basis (e.g. "run virtual minutes"), quote that basis verbatim next to those numbers and do not convert them into a calendar date or clock time. ' +
    'An error with code NOT_VISIBLE means the thing does not exist OR is not visible to this user — the two are deliberately indistinguishable; do not guess which, do not retry with guesses, and do not treat it as a data gap.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      world_id: { type: Type.STRING, description: 'World id from world_list.' },
      operation: { type: Type.STRING, description: 'Operation id of a query operation, from world_describe.' },
      arguments_json: {
        type: Type.STRING,
        description: 'JSON object string with the operation\'s parameters, e.g. {"order_number":"WO-1"}. Omit for operations without parameters.',
      },
    },
    required: ['world_id', 'operation'],
  },
};

/** 保证列表条目总字符数不超上限：从尾部丢弃，返回是否发生截断。 */
function capByChars<T>(items: T[], budget = MAX_RESULT_CHARS): { kept: T[]; truncated: boolean } {
  const kept: T[] = [];
  let used = 0;
  for (const it of items) {
    used += JSON.stringify(it).length;
    if (used > budget && kept.length > 0) return { kept, truncated: true };
    kept.push(it);
  }
  return { kept, truncated: false };
}

/** 保存当次工具结果的公开出处。排除游标和连接信息，不为历史记录重查当前世界。 */
export function worldReadDetail(name: WorldToolName, result: Record<string, unknown>): string {
  const fp = result.source_fingerprint as EvidenceSource | null;
  const scope = result.scope as PublicScope | null;
  const source = fp ? [fp.system, fp.instance || '实例未公开', fp.version, fp.mappingVersion, fp.revision].join(' · ') : '来源指纹未公开';
  const summary = name === 'world_query' ? `查询 ${result.operation}` : `获取 ${result.count} 条${name === 'world_observe' ? '对象' : '事件'}`;
  const version = result.evidence_version ?? createHash('sha256').update(JSON.stringify([
    name, result.world_id, fp, scope, result.operation, result.as_of, result.time_base, result.clock,
    result.time_context, result.received_at, result.truncated, result.data, result.objects, result.events,
  ])).digest('hex');
  const cols = describeTimeColumns({
    asOf: typeof result.as_of === 'string' ? result.as_of : null,
    timeContext: parseTimeContextWire(result.time_context ?? result.timeContext),
    receivedAt: typeof result.received_at === 'string' ? result.received_at : null,
    clock: typeof result.clock === 'number' ? result.clock : undefined,
  });
  return [
    summary, result.world_id, source, cols.business, cols.site || undefined, cols.captured, cols.received,
    describeScope(scope), result.truncated && '已截断', `证据 ${String(version).slice(0, 16)}`,
    fp?.instance && result.as_of ? '历史记录，未重新核验' : '无法核实原始证据',
  ].filter(Boolean).join(' · ');
}

/** 读结果上的时间字段：透传 time_context，并盖本机接收时间（只读刷新不推进仿真）。 */
function timeFields(r: { timeBase?: string; asOf?: string; clock?: number; timeContext?: WorldTimeContext }, now = new Date()) {
  return {
    ...(r.timeBase ? { time_base: r.timeBase } : {}),
    ...(r.asOf ? { as_of: r.asOf } : {}),
    ...(r.clock !== undefined ? { clock: r.clock } : {}),
    ...(r.timeContext ? { time_context: timeContextToWire(r.timeContext) } : {}),
    received_at: now.toISOString(),
  };
}

function analysisNow(ctx: WorldToolContext): Date {
  return ctx.timeSlices ? new Date(ctx.timeSlices.frozenAt) : new Date();
}

/** 带班次状态、不用填参数就能读的班次清单 */
const isShiftList = (o: CardOperation) => o.kind === 'query' && o.status === 'enabled' && /^shift_plans@/.test(o.produces ?? '') && !o.parameters?.some((p) => p.required);

/** 班次达成：必填参数正好能从班次清单的一行里取到 */
const isAttainment = (o: CardOperation) => o.kind === 'query' && o.status === 'enabled' && /^shift_attainment@/.test(o.produces ?? '') &&
  !o.parameters?.some((p) => p.required && !['line', 'shift', 'local_date'].includes(p.name));

/** 这个外部系统的班次清单和班次达成操作（管理员关掉的不算）；读不到卡片时当作没有 */
export async function shiftReadOperations(worldId: string): Promise<{ list?: string; listPages?: boolean; attainment?: string }> {
  try {
    const { operations } = await getWorldRegistry().visibleOperations(worldId);
    const list = operations.find(isShiftList);
    return { list: list?.id, listPages: list?.parameters?.some((p) => p.name === 'offset'), attainment: operations.find(isAttainment)?.id };
  } catch { return {}; }
}

/** 附上服务端解析的相对日期；同一次分析已读到另一个世界时，附上对账结论。 */
async function sessionTimeFields(
  worldId: string,
  r: { source?: string; truncated?: boolean; clock?: number; timeContext?: WorldTimeContext },
  ctx: WorldToolContext,
): Promise<Record<string, unknown>> {
  const caps = await getWorldRegistry().capabilities(worldId);
  const lookup = lookupCalendarForWorld(worldId);
  const relative = relativeWindowToWire(resolveWorldRelativeWindow({
    bindingMode: caps.binding?.timeBasis.mode,
    timeContext: r.timeContext,
    clock: r.clock,
    calendar: lookup.calendar,
    serverNow: analysisNow(ctx).toISOString(),
  }));
  if (lookup.reason) {
    // 来源自己有带状态的班次清单时，指明去哪里查：每份回包都写“不可用”，实测模型会据此放弃读上一班
    const shiftList = (await shiftReadOperations(worldId)).list;
    const unavailable = { kind: 'unavailable', reason: shiftList
      ? `这里没有配置站点班历，不推算班次。当班和上一班以 ${shiftList} 返回的 registered_shifts 为准，请先查它；它也没有返回时才说明查不到`
      : lookup.reason };
    relative.current_shift = unavailable;
    relative.previous_shift = unavailable;
  }
  const verdict = ctx.timeSlices?.noteAndReconcile({
    worldId,
    source: r.source,
    truncated: r.truncated,
    timeContext: r.timeContext,
  });
  return {
    relative_window: relative,
    ...(verdict
      ? {
          reconcile: {
            status: verdict.status,
            reason: verdict.reason,
            ...(verdict.sharedCutoff ? { shared_cutoff: verdict.sharedCutoff } : {}),
          },
        }
      : {}),
  };
}

function evidence(r: ReadEvidence & { truncated?: boolean }) {
  return {
    scope: r.scope,
    source_fingerprint: r.sourceFingerprint,
    ...(r.sourceChanged ? { source_changed: true } : {}),
    ...(r.pageLimit ? { page_limit: r.pageLimit } : {}),
    ...(r.truncated ? { truncated: true } : {}),
    coverage_note: '仅限本次返回。范围或时间窗未声明、值未公开、限制未验证、分页或截断时须明确说明，不得推断全厂覆盖。',
  };
}

const clampInt = (v: unknown, def: number, max: number): number => {
  const n = typeof v === 'number' ? Math.trunc(v) : Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : def;
};


/**
 * 给模型的 query 结果裁剪：data 是任意形状的对象，不能像对象列表那样逐条丢弃。
 * 做法：序列化超过预算时，反复把"最大的那个数组字段"砍掉后一半，直到放得下；
 * 还放不下（比如一个巨大的字符串字段）就整个 data 不给，只告诉模型"结果太大"。
 * 注意：引用记录是对服务端的完整结果登记的（被砍掉的部分里的引用也可用）——这些值都真实出自来源，不是编造。
 */
export function capQueryData(
  data: Record<string, unknown>,
  budget = MAX_RESULT_CHARS,
): { data: Record<string, unknown>; truncated: boolean; omitted: boolean } {
  const size = (o: unknown) => JSON.stringify(o).length;
  if (size(data) <= budget) return { data, truncated: false, omitted: false };
  // 嵌套对象也可能包含很长的序列。只改副本，保留标量统计、限制与时间基。
  const copy = structuredClone(data);
  const arrays: unknown[][] = [];
  function collect(value: unknown, depth: number) {
    if (!value || typeof value !== 'object' || depth > 16) return;
    if (Array.isArray(value) && value.length > 1) {
      arrays.push(value);
      return;
    }
    for (const child of Object.values(value)) collect(child, depth + 1);
  }
  for (let i = 0; i < 64 && size(copy) > budget; i++) {
    arrays.length = 0;
    collect(copy, 0);
    if (!arrays.length) break;
    let largest = arrays[0];
    let chars = size(largest);
    for (const candidate of arrays.slice(1)) {
      const length = size(candidate);
      if (length > chars) {
        largest = candidate;
        chars = length;
      }
    }
    largest.length = Math.floor(largest.length / 2);
  }
  if (size(copy) <= budget) return { data: copy, truncated: true, omitted: false };
  return { data: {}, truncated: true, omitted: true };
}

/** 解析 world_query 的参数：优先 arguments_json（字符串），兼容部分模型直接给 arguments 对象。失败返回固定文案，不回显输入。 */
export function parseQueryArguments(args: Record<string, unknown>): { ok: true; value: Record<string, string | number | boolean | string[]> } | { ok: false } {
  let raw: unknown = args.arguments_json ?? args.arguments;
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: {} };
  if (typeof raw === 'string') {
    if (raw.length > MAX_ARGUMENTS_JSON_CHARS) return { ok: false };
    try {
      raw = JSON.parse(raw);
    } catch {
      return { ok: false };
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false };
  return { ok: true, value: raw as Record<string, string | number | boolean | string[]> };
}


// Rank only enabled operations from the registry's permission-filtered view.
// Never infer arguments or execute a query from a match.
export function matchVisibleQueries(prompt: string, operations: CardOperation[]) {
  const tokens = new Set(prompt.slice(0,2000).toLowerCase().match(/[a-z0-9]{3,}/g));
  const text = prompt.slice(0,2000);
  return operations.filter(o => o.kind === 'query' && o.status === 'enabled').map(op => {
    const words = (op.id + ' ' + op.capability + ' ' + op.label).toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
    const ascii = words.some(w => !['get','list','read','query'].includes(w) && tokens.has(w));
    const matches = new Set<string>();
    for (let i=1;i<op.label.length;i++) {
      const part = op.label.slice(i-1,i+1);
      if (/^[一-龥]{2}$/.test(part) && text.includes(part)) matches.add(part);
    }
    // 问产量、达成时口语很少说出操作的全名：按回包契约认出班次达成，直接把卡片给模型
    const output = /^shift_attainment@/.test(op.produces ?? '') && asksOutput(text);
    return {op, score:matches.size + (ascii ? 4 : 0) + (output ? 4 : 0)};
  }).filter(x => x.score >= 2).sort((a,b) => b.score - a.score).slice(0,3);
}

/**
 * 班次清单（shift_plans）里每条产线的当前班和上一班。只按来源给出的状态和结束时刻判断，不推算班历：
 * 弱模型会把进行中的班说成“上一班”。状态缺失就不给。
 * 筛选过班次、日期或翻过页的结果不标：其中最近结束的一班未必是真正的上一班。
 * 只读到一部分时，要看得见这条产线进行中或未开始的班，才能确认已结束的班读到了最近一班。
 */
export function shiftMarks(data: Record<string, unknown>, args: Record<string, unknown> = {}, truncated = false) {
  if (Object.keys(args).some((k) => k !== 'line' && k !== 'limit')) return undefined;
  const more = [data.next_offset, data.next_cursor].some((v) => v !== undefined && v !== null && v !== '');
  const partial = truncated || more;
  const rows = (Array.isArray(data.items) ? data.items : []).filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
  const brief = (r?: Record<string, unknown>) => r && { shift: r.shift, local_date: r.local_date, start_at: r.start_at, end_at: r.end_at };
  const end = (r: Record<string, unknown>) => Date.parse(String(r.end_at));
  const lines = [...new Set(rows.map((r) => r.line))].filter((l) => typeof l === 'string').slice(0, 20).map((line) => {
    const own = rows.filter((r) => r.line === line);
    if (partial && !own.some((r) => r.status === 'in_progress' || r.status === 'upcoming')) return { line, current_shift: null, previous_shift: null };
    const ended = own.filter((r) => r.status === 'ended' && Number.isFinite(end(r))).sort((a, b) => end(b) - end(a));
    return { line, current_shift: brief(own.find((r) => r.status === 'in_progress')) ?? null, previous_shift: brief(ended[0]) ?? null };
  }).filter((l) => l.current_shift || l.previous_shift);
  return lines.length ? { lines, note: '按来源登记的班次状态得出。“上一班”用 previous_shift，“当班”用 current_shift；“今天”按来源业务日，要把当天各班的产量加起来。' } : undefined;
}

/** 必填、且不是引用型（引用型在卡片里已写明取自哪里）的参数名 */
const freeRequired = (o: CardOperation) => (o.parameters ?? []).filter((p) => p.required && !p.from).map((p) => p.name);

/**
 * 必填参数能从哪个查询取得：找一个自己没有必填参数、回包字段里含有全部这些名称的已启用查询。
 * 例如班次达成要产线、班次、日期，都在“列出班次”的回包里。只作提示，取值仍由模型从真实回包里抄。
 */
export function parameterSource(names: string[], operations: CardOperation[]): string | undefined {
  if (!names.length) return undefined;
  return operations.find((o) => {
    if (o.kind !== 'query' || o.status !== 'enabled' || o.parameters?.some((p) => p.required)) return false;
    // 只看明细行里的字段（items[].line、items.line），信封里的同名字段不是候选值
    const leaves = new Set((o.fields ?? []).filter((f) => /[.[]/.test(f.name)).map((f) => f.name.split(/[.[\]]+/).filter(Boolean).at(-1)));
    return names.every((n) => leaves.has(n));
  })?.id;
}

/**
 * 给模型的卡片视图：只含模型做决策需要的部分。
 * 不含 reason（内部原因代码）、来源版本与映射版本（模型不需要，也不应据此推理）、被 AgentPod 关掉的操作。
 * 默认不带字段明细，避免大卡片撑爆上下文；指定 capability / operation_id 才展开。
 */
function describeForModel(
  worldId: string,
  caps: import('./types.ts').WorldCapabilities,
  operations: CardOperation[],
  filter: { capability?: string; operationId?: string },
  /** 可以拿来取参数的全部可见操作；默认就是要展示的这些 */
  all: CardOperation[] = operations,
): Record<string, unknown> {
  const fillFrom = (o: CardOperation) => {
    const from = o.kind === 'query' ? parameterSource(freeRequired(o), all) : undefined;
    return from ? { required_values_from: from } : {};
  };
  const detail = Boolean(filter.capability || filter.operationId);
  let ops = operations;
  if (filter.capability) ops = ops.filter((o) => o.capability === filter.capability);
  if (filter.operationId) ops = ops.filter((o) => o.id === filter.operationId);
  const shaped = ops.map((o) => ({
    ...fillFrom(o),
    id: o.id,
    label: o.label,
    capability: o.capability,
    kind: o.kind,
    ...(o.objectType ? { object_type: o.objectType } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(o.eventKinds ? { event_kinds: o.eventKinds } : {}),
    status: o.status,
    ...(o.maturity && o.maturity !== 'verified' ? { maturity: o.maturity } : {}),
    ...(o.freshness ? { freshness: o.freshness.mode } : {}),
    // query 操作：参数清单必须给（模型要据此调用）。不给 tool（来源侧工具名）——模型只能通过 world_query 调用。
    // from_* 标明"引用型参数"：值只能取自另一个操作的返回，不能自己编。
    ...(o.kind === 'query' && o.parameters
      ? {
          parameters: o.parameters.map((p) => ({
            name: p.name,
            type: p.type,
            ...(p.required ? { required: true } : {}),
            ...(p.enum ? { enum: p.enum } : {}),
            ...(p.maxLength ? { max_length: p.maxLength } : {}),
            ...(p.minValue !== undefined ? { min_value: p.minValue } : {}),
            ...(p.maxValue !== undefined ? { max_value: p.maxValue } : {}),
            ...(p.description ? { description: p.description } : {}),
            ...(p.from ? { from_operation: p.from.operation, from_field: p.from.field } : {}),
          })),
        }
      : {}),
    scope: o.scope ?? null,
    ...(detail && o.fields
      ? {
          fields: o.fields.map((f) => ({
            name: f.name,
            type: f.type,
            ...(f.unit ? { unit: f.unit } : {}),
            meaning: f.meaning,
            ...(f.nullable ? { nullable: true } : {}),
            ...(f.nullMeans ? { null_means: f.nullMeans } : {}),
            ...(f.identifierKind ? { identifier_kind: f.identifierKind } : {}),
          })),
        }
      : o.fields
        ? { field_count: o.fields.length }
        : {}),
  }));
  const { kept, truncated } = capByChars(shaped);
  const card = caps.card;
  return {
    ok: true,
    world_id: worldId,
    access_mode: caps.accessMode,
    ...(caps.binding ? { binding: bindingToWire(caps.binding) } : {}),
    ...(card
      ? {
          domain: card.domain.label,
          source: card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label,
          identifiers: card.identifiers.map((i) => ({ kind: i.kind, label: i.label, object_types: i.objectTypes, field: i.field })),
        }
      : { note: '该世界未提供详细能力卡片，下面是由对象类型和事件种类推出的最简操作清单，没有字段含义和范围信息。' }),
    count: kept.length,
    // 筛选条件写错时返回空列表，容易被误读成“来源没有任何查询”
    ...(!kept.length && operations.length
      ? { filter_note: `没有符合该 capability 或 operation_id 的操作，不代表来源没有数据。可用的操作：${operations.slice(0, 40).map((o) => o.id).join('、')}` }
      : {}),
    ...(truncated ? { truncated: true, note: '卡片过长已截断，请用 capability 或 operation_id 缩小范围。' } : {}),
    ...(filter.operationId && kept.length === 0 ? { note: '没有这个操作（或已被管理员关闭）。' } : {}),
    operations: kept,
  };
}

const sourceLabelOf = (card: WorldCard) => (card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label);

/** 命名查询的结果都带的“出处与可信度”字段 */
function queryHead(worldId: string, op: CardOperation | undefined, sourceLabel: string | null,
  r: ReadEvidence & { operation: string; truncated?: boolean; timeBase?: string; asOf?: string; timeContext?: WorldTimeContext }, ctx: WorldToolContext) {
  const mode = op?.freshness?.mode;
  return {
    ...evidence(r),
    ...timeFields(r, analysisNow(ctx)),
    ok: true as const,
    world_id: worldId,
    operation: r.operation,
    ...(sourceLabel ? { source: sourceLabel } : {}),
    // 只有"已验证"的操作才不加提醒；原型或没写成熟度都按未验证说
    ...(op && op.maturity !== 'verified' ? { maturity: op.maturity ?? 'unknown', maturity_note: '该查询尚未通过来源侧验收，回答时请说明数据未经验证。' } : {}),
    ...(mode ? { freshness: mode } : {}),
    ...(mode === 'snapshot' || mode === 'periodic'
      ? {
          freshness_note:
            '这是某一时刻的快照，不是实时数据；保留 time_context.business_as_of 和来源原始观测时间，否则把 as_of 标为「来源时间，口径未声明」，不要用墙钟年龄判断业务过期。',
        }
      : {}),
  };
}

/** 从证据包读回的数据，整理成与 world_query 相同的结果 */
export async function packResult(p: {
  worldId: string; operation: string; evidence: ReadEvidence; data: Record<string, unknown>; truncated: boolean;
  asOf?: string; timeBase?: string; timeContext?: WorldTimeContext;
}, ctx: WorldToolContext): Promise<Record<string, unknown>> {
  const card = await getWorldRegistry().card(p.worldId);
  const source = card ? sourceLabelOf(card) : null;
  const op = card?.operations.find((o) => o.kind === 'query' && o.id === p.operation);
  return {
    ...queryHead(p.worldId, op, source, { ...p.evidence, ...p }, ctx),
    ...(await sessionTimeFields(p.worldId, { source: source ?? undefined, truncated: p.truncated, timeContext: p.timeContext }, ctx)),
    data: p.data,
  };
}

/** 执行一个 world 工具。永不抛异常：失败一律转成 ok:false。 */
export async function runWorldTool(
  name: WorldToolName,
  args: Record<string, unknown>,
  ctx: WorldToolContext = {},
): Promise<Record<string, unknown>> {
  const reg = getWorldRegistry();
  try {
    if (name === 'world_list') {
      const worlds = await reg.list();
      const prompt = ctx.discoveryText;
      const ranked = prompt ? (await Promise.all(worlds.slice(0,8).map(async w => {
        if ('unavailable' in w) return [];
        try {
          const {caps,operations} = await reg.visibleOperations(w.worldId);
          return matchVisibleQueries(prompt,operations).map(({op,score}) => ({
            score, card:describeForModel(w.worldId,caps,[op],{operationId:op.id},operations)
          }));
        } catch { return []; }
      }))).flat().sort((a,b) => b.score - a.score) : [];
      const cards = ranked.filter(x => !x.card.truncated && JSON.stringify(x.card).length <= 5000)
        .slice(0,3).map(x => x.card);
      return {
        ok: true,
        ...(cards.length ? {matched_cards:capByChars(cards,6000).kept,
          hint:'匹配到的可用查询，可直接按参数调用。多对象按相同窗口分别取数，口径冲突时只用声明的过滤字段。其余操作按需查卡。'} : {}),
        worlds: worlds.map((w) =>
          'unavailable' in w
            ? { world_id: w.worldId, label: w.label, unavailable: true, ...(w.reason ? { reason: w.reason } : {}) }
            : {
                world_id: w.worldId,
                label: w.label,
                access_mode: w.accessMode,
                // 有详细卡片时带上业务域和来源标签，回答里引用数据要说明出自哪个来源
                ...(w.domain ? { domain: w.domain.label } : {}),
                ...(w.source ? { source: w.source.instance ? `${w.source.label}（${w.source.instance}）` : w.source.label } : {}),
              },
        ),
      };
    }
    const worldId = String(args.world_id ?? '').trim();
    // 漏填和无权访问是两回事：说清楚，模型才会补上再查，而不是当成没有权限
    if (!worldId) return { ok: false, code: 'INVALID_ARGUMENT', error: '缺少 world_id，请先用 world_list 查可用的业务系统，填上后再查；这不是权限问题' };
    if (name === 'world_describe') {
      const { caps, operations } = await reg.visibleOperations(worldId);
      return describeForModel(worldId, caps, operations, {
        capability: args.capability ? String(args.capability) : undefined,
        operationId: args.operation_id ? String(args.operation_id) : undefined,
      });
    }
    if (name === 'world_query') {
      // 没有会话上下文就没法核对引用型参数：宁可拒绝，也不放行"没有引用记录"的调用
      if (!ctx.refs) return { ok: false, code: 'INVALID_ARGUMENT', error: 'world_query 缺少会话上下文，无法核对引用参数' };
      const operation = String(args.operation ?? '');
      const parsed = parseQueryArguments(args);
      if (!parsed.ok) return { ok: false, code: 'INVALID_ARGUMENT', error: 'arguments_json 必须是 JSON 对象字符串（例如 {"order_number":"WO-1"}），且不能过长' };
      const visible = ctx.resolution ? await reg.visibleOperations(worldId) : undefined;
      const caps = visible?.caps ?? await reg.capabilities(worldId);
      const cardBefore = caps.card;
      const opBefore = cardBefore?.operations.find((o) => o.kind === 'query' && o.id === operation);
      // 只对看得见、已启用的操作给提示；停用或不存在的由下面的正常检查报错
      const usable = (visible?.operations ?? cardBefore?.operations ?? []).filter((o) => o.kind === 'query' && o.status === 'enabled');
      if (usable.length && !cardBefore?.operations.some((o) => o.id === operation)) {
        // 写错操作名：直接给出能用的，省掉再查一次卡片的一步
        // 名字最接近的排在前面（list_shifts → list_shift_plans）
        const words = (id: string) => (id.toLowerCase().match(/[a-z]{3,}/g) ?? []).map((w) => w.replace(/s$/, '')).filter((w) => !['get', 'read', 'query'].includes(w));
        const asked = new Set(words(operation));
        const near = (o: CardOperation) => words(o.id).filter((w) => asked.has(w)).length;
        const list = [...usable].sort((a, b) => near(b) - near(a)).slice(0, 40).map((o) => `${o.id}（${o.label}${freeRequired(o).length ? '，必填 ' + freeRequired(o).join('、') : ''}）`);
        return { ok: false, code: 'INVALID_ARGUMENT', error: `${NO_SUCH_QUERY}。可用的查询：${list.join('；')}` };
      }
      const absent = (usable.find((o) => o.id === operation)?.parameters ?? [])
        .filter((p) => p.required && parsed.value[p.name] === undefined).map((p) => p.name);
      const source = absent.length ? parameterSource(absent, usable) : undefined;
      if (source) {
        return { ok: false, code: 'INVALID_ARGUMENT', error: `缺少必填参数「${absent.join('」、「')}」。先查询 ${source}，从返回的同一行里取这些值，不要猜` };
      }
      const calendar = lookupCalendarForWorld(worldId);
      // Flat scalar arguments: key order must not change the stop decision.
      const stopKey = JSON.stringify([worldId, operation, Object.keys(parsed.value).sort().map(k => [k, parsed.value[k]])]);
      if (calendar.gap && opBefore?.produces === SHIFT_CAPACITY_SNAPSHOT_CONTRACT) {
        // Never replay a successful result before Registry checks current permissions.
        if (ctx.calendarStops?.has(stopKey)) {
          return { ok: false, code: 'SHIFT_UNAVAILABLE', retry: false, shift_judgment: 'unavailable',
            error: calendar.reason, note: '本轮已确认班次判断不可用，不再重复查询' };
        }
        const required = new Set((opBefore.parameters ?? []).filter((parameter) => parameter.required).map((parameter) => parameter.name));
        if (required.has('line') && (typeof parsed.value.line !== 'string' || !String(parsed.value.line).trim())) {
          return { ok: false, code: 'INVALID_ARGUMENT', error: '缺少产线，请先确认产线。不要把缺产线当成班历故障去重试', retry: false };
        }
        if ((required.has('shift') && (typeof parsed.value.shift !== 'string' || !String(parsed.value.shift).trim()))
          || (required.has('local_date') && (typeof parsed.value.local_date !== 'string' || !String(parsed.value.local_date).trim()))) {
          const stopped = { ok: false, code: 'SHIFT_UNAVAILABLE', error: calendar.reason, retry: false, shift_judgment: 'unavailable' };
          ctx.calendarStops?.add(stopKey);
          return stopped;
        }
      }
      const simulation = ctx.routeSimulation === true;
      const virtual = caps.binding?.timeBasis.mode === 'run_virtual_minute';
      if ((ctx.routeSimulation !== undefined || opBefore?.produces === SIM_ROUTE || opBefore?.produces === APPROVED_ROUTE)
          && (!opBefore || !matchesRoute(opBefore, virtual, simulation))) {
        return { ok: false, code: 'UNSUPPORTED_CAPABILITY', error: '路线来源与请求类型不符' };
      }
      const refs = ctx.refs;
      const read = (values: typeof parsed.value) => reg.query(worldId, {operation,arguments:values},
        {refs, expectedCard:ctx.resolution ? cardBefore : undefined});
      let audit: QueryAudit | undefined;
      let windowMismatch = false;
      const original = parsed.value;
      let r: Awaited<ReturnType<typeof read>>;
      if (ctx.resolution && cardBefore && opBefore?.status === 'enabled' &&
          ![APPROVED_ROUTE,SIM_ROUTE,SHIFT_CAPACITY_SNAPSHOT_CONTRACT].includes(opBefore.produces ?? '')) {
        if (!visible?.operations.some(o=>o.id===operation)) {
          return {ok:false,code:'ACCESS_DENIED',error:'卡片已改变或查询不可用，请重新确认权限。'};
        }
        const resolved = await ctx.resolution.execute(worldId,cardBefore,opBefore,parsed.value,
          read,ctx.canRetry ?? (()=>false));
        parsed.value = resolved.args;
        audit = resolved.audit;
        windowMismatch = resolved.windowMismatch;
        r = resolved.result;
      } else r = await read(parsed.value);
      const card = cardBefore ?? await reg.card(worldId);
      const op = opBefore ?? card?.operations.find((o) => o.kind === 'query' && o.id === operation);
      const sourceLabel = card ? sourceLabelOf(card) : null;
      // 各类查询共用的"出处与可信度"字段
      const head = queryHead(worldId, op, sourceLabel, r, ctx);
      if (op?.produces === APPROVED_ROUTE || op?.produces === SIM_ROUTE) {
        const spec = processRoute(worldId, r, simulation);
        if (!spec || parsed.value.route_id !== r.data.route_id ||
            parsed.value.revision !== r.data.revision) return { ok: false, code: 'INVALID_SOURCE_RESPONSE', error: '无法核实路线类型、版本或完整工序关系' };
        ctx.acceptRoute?.(spec);
        const names = new Map(spec.zones[0].nodes.map(n => [n.id, n.title]));
        return { ...head, route: spec.title, revision: r.data.revision,
          edges: spec.edges.map(({ from, to, label }, index) => ({ index, from: names.get(from), to: names.get(to), label })) };
      }
      // 产出试算快照的查询：完整内容只进服务端账本，模型只拿到引用和摘要（不让它有机会抄错、编造或烧 token）
      if (op?.produces === SHIFT_CAPACITY_SNAPSHOT_CONTRACT) {
        if (!ctx.snapshots) return { ok: false, code: 'INVALID_ARGUMENT', error: 'world_query 缺少会话上下文，无法保存试算快照' };
        if (r.truncated) {
          const truncated = { ...head, snapshot_registered: false, snapshot_problem: '来源返回的快照被截断，不能用于试算；请缩小范围后重试。' };
          if (calendar.gap) {
            const stopped = { ...truncated, shift_judgment: 'unavailable', shift_note: calendar.reason, retry: false };
            ctx.calendarStops?.add(stopKey);
            return stopped;
          }
          return truncated;
        }
        const saved = ctx.snapshots.register({ worldId, operation: r.operation, source: sourceLabel, sourceFingerprint: r.sourceFingerprint, scope: r.scope, asOf: r.asOf ?? null, timeContext: r.timeContext, receivedAt: head.received_at, data: r.data });
        const sessionTime = await sessionTimeFields(worldId, {
          source: sourceLabel ?? undefined,
          truncated: Boolean(r.truncated),
          timeContext: r.timeContext,
        }, ctx);
        const snapshotResult = saved.ok
          ? { ...head, ...sessionTime, snapshot_registered: true, evidence_version: saved.entry.evidenceVersion, snapshot: saved.summary }
          : { ...head, ...sessionTime, snapshot_registered: false, snapshot_problem: saved.reason, ...(saved.errors ? { snapshot_errors: saved.errors } : {}) };
        if (calendar.gap) {
          const stopped = { ...snapshotResult, shift_judgment: 'unavailable', shift_note: calendar.reason, retry: false };
          ctx.calendarStops?.add(stopKey);
          return stopped;
        }
        return snapshotResult;
      }
      const restricted = ctx.projectSeries && [r.data, ...Object.values(r.data)].some(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
        const obj = item as Record<string,unknown>;
        const reasons = [obj.status, ...(Array.isArray(obj.limitations) ? obj.limitations : [])];
        return obj.mixed === true || obj.comparable === false || obj.calculable === false ||
          reasons.some(v => typeof v === 'string' &&
            /(?:^|_)(mixed|incompatible|conflict|not_comparable|not_calculable)(?:_|$)/i.test(v));
      });
      const groups = restricted ? op?.parameters?.filter(p => p.type === 'string' && !p.from && !(p.name in parsed.value))
        .map(p => p.name).slice(0,12) : undefined;
      const view = !r.truncated && !r.sourceChanged && ctx.projectSeries
        ? ctx.projectSeries(r.data, parsed.value, worldId + ' · ' + r.operation) : r.data;
      let body = view;
      const nested = view.chart && typeof view.chart === 'object' && !Array.isArray(view.chart);
      const chart = (nested ? view.chart : view) as Record<string,unknown>;
      const summary = view !== r.data ? chart.points : undefined;
      if (summary) {
        const small = {...chart,points:null};
        body = nested ? {...view,chart:small} : small;
      }
      const budget = (ctx.maxResultChars ?? MAX_RESULT_CHARS) - (summary ? JSON.stringify(summary).length : 0);
      const { data, truncated, omitted } = capQueryData(body, budget);
      if (summary) {
        if (nested) data.chart = {...(data.chart as Record<string,unknown>),points:summary};
        else data.points = summary;
      }
      if (op && !truncated && !omitted && !r.truncated && !r.sourceChanged)
        ctx.onComponentRead?.({worldId,request:{operation,arguments:parsed.value},result:r,op});
      const sessionTime = await sessionTimeFields(worldId, {
        source: sourceLabel ?? undefined,
        truncated: Boolean(truncated || r.truncated),
        timeContext: r.timeContext,
      }, ctx);
      const shifts = /^shift_plans@/.test(op?.produces ?? '') ? shiftMarks(r.data, parsed.value, Boolean(r.truncated)) : undefined;
      // 来源自己登记了班次状态时，去掉 relative_window 里“缺班历文件，当班和上一班不可用”的说法：
      // 同一份回包一处说不可用、一处给出班次，实测模型会照抄前者，或改选还没开始的班
      const relative = (sessionTime as { relative_window?: Record<string, unknown> }).relative_window;
      if (shifts && relative) for (const k of ['current_shift', 'previous_shift'])
        if ((relative[k] as { kind?: string } | undefined)?.kind === 'unavailable') delete relative[k];
      return {
        ...head,
        ...sessionTime,
        ...(shifts ? { registered_shifts: shifts } : {}),
        ...(audit ? {query_audit:audit} : {}),
        ...(audit?.mapped || audit?.corrections ? {resolved_filters:Object.fromEntries(Object.entries(parsed.value).filter(([k,v])=>original[k]!==v))} : {}),
        ...(windowMismatch ? {empty_hint:
          '查询窗口超出来源业务截止 ' + r.timeContext?.businessAsOf +
          '，空结果不能证明没有数据，不登记缺口。若用户要求相对时间，按同源 relative_window 核对，最近 24 小时使用 last_24h 的 from、to，保留其他筛选。用户指定的绝对范围不得平移，缺少依据请追问。'
        } : audit?.empty ? {empty_hint:audit.verified
          ? '已核验筛选编码，在当前范围无记录。勿重复查询。仅确属缺口时指定该操作登记。'
          : '筛选条件未核实，不能登记缺口。核对卡片、单位与时间窗。只有明确的同字段名称和编码对应关系才可纠正，不猜测、不删条件；无依据请用户确认。'} : {}),
        ...(restricted ? {scope_hint:{available_filters:groups ?? [],
          note:'计算条件不满足。说明原因，禁止用不兼容样本补算或估算受限指标。仅按已声明、符合用户范围的条件分组复查，条件不足请用户确认。'}} : {}),
        ...(view !== r.data ? {series_summary: true, evidence_version: createHash('sha256').update(JSON.stringify([head,r.data])).digest('hex')} : {}),
        ...(truncated || r.truncated
          ? { truncated: true, note: omitted ? (summary ? '只保留了系列统计，其他内容超限，请缩小范围。' : '结果太大，未返回内容；请换更具体的参数。') : '结果过长已截断，只给了前面部分；如需完整内容请换更具体的参数。' }
          : {}),
        data,
      };
    }
    if (name === 'world_observe') {
      const type = String(args.object_type ?? '');
      const id = args.object_id === undefined || args.object_id === '' ? undefined : String(args.object_id);
      const r = await reg.observe(worldId, {
        selection: { type, ...(id ? { id } : {}) },
        limit: clampInt(args.limit, 20, 50),
      });
      const shaped = r.objects.map((o) => ({
        type: o.ref.type,
        id: o.ref.id,
        state: o.state,
        observed_at: o.observedAt,
        ...(o.objectVersion ? { version: o.objectVersion } : {}),
      }));
      const { kept, truncated } = capByChars(shaped);
      // 引用数据时要说明出处：带上来源标签；对应操作不是"已验证"时提醒别把原型数据说成已验证
      const card = await reg.card(worldId);
      const usedOps = card?.operations.filter((o) => o.kind === 'observe' && o.objectType === type && o.mode === (id ? 'get' : 'list')) ?? [];
      const unverified = usedOps.length > 0 && !usedOps.some((o) => o.maturity === 'verified');
      const sourceLabel = card ? (card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label) : undefined;
      const sessionTime = await sessionTimeFields(worldId, {
        source: sourceLabel,
        truncated: Boolean(truncated || r.truncated),
        clock: r.clock,
        timeContext: r.timeContext,
      }, ctx);
      return {
        ok: true,
        world_id: worldId,
        ...evidence(r),
        ...(sourceLabel ? { source: sourceLabel } : {}),
        ...(unverified ? { maturity: usedOps[0].maturity ?? 'unknown', maturity_note: '该读取尚未通过来源侧验收，回答时请说明数据未经验证。' } : {}),
        ...timeFields(r, analysisNow(ctx)),
        ...sessionTime,
        consistency: r.consistency,
        cursor: r.cursor,
        count: kept.length,
        ...(truncated ? { truncated: true, note: '结果过长已截断，请缩小范围（指定 object_id 或减小 limit）。' } : {}),
        objects: kept,
      };
    }
    // world_poll
    const r = await reg.subscribe(worldId, {
      cursor: String(args.cursor ?? ''),
      limit: clampInt(args.limit, 20, 100),
    });
    const shaped = r.events.map((e) => ({
      id: e.id,
      kind: e.kind,
      ...(e.occurredAt ? { occurred_at: e.occurredAt } : {}),
      ...(e.clock !== undefined ? { clock: e.clock } : {}),
      ...(e.subject ? { subject: e.subject } : {}),
      payload: e.payload,
    }));
    const { kept, truncated } = capByChars(shaped);
    // 截断时不能前移游标，否则被丢弃的事件会永久丢失：让模型用原游标缩小 limit 重读
    const sessionTime = await sessionTimeFields(worldId, {
      truncated: Boolean(truncated || r.truncated),
      timeContext: r.timeContext,
    }, ctx);
    if (truncated) {
      return {
        ok: true, world_id: worldId, ...evidence(r), ...timeFields(r, analysisNow(ctx)), ...sessionTime, count: kept.length, truncated: true,
        next_cursor: String(args.cursor), events: kept,
        note: '结果过长已截断；next_cursor 保持不变，请减小 limit 后重读，避免丢事件。',
      };
    }
    return { ok: true, world_id: worldId, ...evidence(r), ...timeFields(r, analysisNow(ctx)), ...sessionTime, count: kept.length, next_cursor: r.nextCursor, events: kept };
  } catch (e) {
    if (e instanceof WorldError) return { ok: false, code: e.code, error: e.message };
    return { ok: false, code: 'WORLD_UNAVAILABLE', error: '世界调用失败' };
  }
}
