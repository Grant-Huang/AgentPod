import {
  previousShiftWindow,
  resolveShiftWindow,
  siteLocalFromUtc,
  type ShiftWindow,
  type SiteCalendar,
} from './siteShift.ts';

/**
 * 世界时间口径（#244 / #245 / #246 / #262）：绑定时间基、分列时间上下文、站点投影、班次与跨源对账。
 * 前后端共享；不得引用 Node 环境变量或 Node 内置模块。
 *
 * 原则：
 *  - 业务截止、来源采集、本机接收分列；口径不明时标明，不猜新鲜度。
 *  - 站点日/班次以可追溯的来源投影或维护者固定偏移为准，不用本机 tzdb 或浏览器时区重算。
 *  - 跨世界比较必须有可核对的共同截止；否则只披露缺口。
 */

/** 绑定声明的时间基模式（capabilities.binding.time_basis.mode） */
export type BindingTimeBasisMode = 'run_virtual_minute' | 'per_request' | 'snapshot';

export const BINDING_TIME_BASIS_MODES: readonly BindingTimeBasisMode[] = [
  'run_virtual_minute',
  'per_request',
  'snapshot',
] as const;

export interface BindingTimeBasis {
  mode: BindingTimeBasisMode;
  /** snapshot 模式可钉死的 as_of；其他模式通常省略 */
  asOf?: string;
}

/** capabilities.binding：来源在 describe 里声明的绑定与时间基 */
export interface WorldBindingInfo {
  id: string;
  access: string;
  timeBasis: BindingTimeBasis;
}

/** 来源给出的站点时刻投影（原样展示，禁止用本机规则重算） */
export interface SiteTimeProjection {
  /** 站点本地时刻字符串，如 2026-01-15T08:20:00-08:00 */
  siteLocal?: string;
  /** 来源声明的偏移，如 -08:00 */
  offset?: string;
  /** IANA 区名（仅展示；不得拿它经 Date 再投影） */
  timeZone?: string;
  /** 来源冻结的时区规则版本（tzdb / chrono-tz 等） */
  ruleVersion?: string;
}

type MetadataValue = 'text' | 'instant' | 'position' | 'flag';
type MetadataShape = Record<string, MetadataValue>;
type Metadata<T extends MetadataShape> = {
  [K in keyof T]?: T[K] extends 'position' ? number : T[K] extends 'flag' ? boolean : string;
};

const COVERAGE = {
  kind: 'text', from: 'instant', requested_from: 'instant', requested_to: 'instant', covered_to: 'instant',
  after_position: 'position', through_position: 'position', has_more: 'flag',
  endpoint_policy: 'text', consistency_token: 'text',
} as const;
const WATERMARK = {
  kind: 'text', minute: 'position', event_position: 'position', business_position: 'position',
} as const;
const ANCHOR = {
  start_utc: 'instant', anchor_local: 'instant', anchor_source: 'text', site_timezone: 'text',
  timezone_rules_version: 'text', rules_status: 'text', calendar_version: 'position',
} as const;

/**
 * 同一读取截面的类型化时间上下文（来源可选提供；缺省时只能老实显示 as_of / clock）。
 * 字段语义由协议约定；客户端不推断缺失值。
 */
export interface WorldTimeContext {
  version?: number;
  kind?: string;
  legacyAsOf?: string;
  sourceObservedAt?: string;
  watermark?: Metadata<typeof WATERMARK>;
  anchor?: Metadata<typeof ANCHOR>;
  latestCommit?: { committed_minute?: number; watermark?: Metadata<typeof WATERMARK> };
  /** 不透明时间线版本 */
  timelineVersion?: string;
  /** 已提交虚拟分钟（run_virtual_minute） */
  committedMinute?: number;
  targetMinute?: number;
  /** 业务截止（业务水位），适合业务新鲜度判断 */
  businessAsOf?: string;
  /** 来源采集墙钟（适配器读到数据的真实时刻） */
  capturedAt?: string;
  /** 结构化覆盖信息或旧来源说明 */
  coverage?: string | Metadata<typeof COVERAGE>;
  /** 权威站点投影 */
  siteTime?: SiteTimeProjection;
}

/** 已知绑定时间基模式的中文说明 */
const BINDING_MODE_LABELS: Record<BindingTimeBasisMode, string> = {
  run_virtual_minute: '运行虚拟分钟',
  per_request: '逐请求采集',
  snapshot: '历史快照',
};

export function bindingTimeBasisLabel(mode: string): string {
  return Object.hasOwn(BINDING_MODE_LABELS, mode)
    ? BINDING_MODE_LABELS[mode as BindingTimeBasisMode]
    : mode;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function isWorldInstant(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    && Number.isFinite(Date.parse(value));
}

function readMetadata<T extends MetadataShape>(
  input: unknown,
  shape: T,
  reject: (field: string) => never,
  field: string,
): Metadata<T> | undefined {
  if (input == null) return undefined;
  if (!record(input)) return reject(field);
  const output: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(shape)) {
    const value = input[key];
    if (value == null) continue;
    const valid = type === 'position' ? typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      : type === 'flag' ? typeof value === 'boolean'
        : typeof value === 'string' && value.length <= 200 && Boolean(value.trim())
          && !/[\u0000-\u001f\u007f]/.test(value) && (type !== 'instant' || isWorldInstant(value));
    if (!valid) return reject(`${field}.${key}`);
    output[key] = value;
  }
  return output as Metadata<T>;
}

/** 解码线上和已验证的内部时间字段。缺失或 null 表示证据未提供。 */
export function readTimeContext(raw: unknown, reject: (field: string) => never): WorldTimeContext {
  if (!record(raw)) return reject('time_context');
  const get = (wire: string, internal: string) => raw[wire] ?? raw[internal];
  const base = readMetadata({
    version: raw.version, kind: raw.kind, legacyAsOf: get('legacy_as_of', 'legacyAsOf'),
    timelineVersion: get('timeline_version', 'timelineVersion'),
    targetMinute: get('target_minute', 'targetMinute'),
    committedMinute: get('committed_minute', 'committedMinute'),
    businessAsOf: get('business_as_of', 'businessAsOf'),
    capturedAt: get('captured_at', 'capturedAt'),
    sourceObservedAt: get('source_observed_at', 'sourceObservedAt'),
  }, {
    version: 'position', kind: 'text', legacyAsOf: 'text', timelineVersion: 'text',
    targetMinute: 'position', committedMinute: 'position', businessAsOf: 'instant', capturedAt: 'instant', sourceObservedAt: 'instant',
  }, reject, 'time_context') ?? {};
  const out: WorldTimeContext = { ...base };
  if (raw.coverage != null) {
    out.coverage = typeof raw.coverage === 'string'
      ? readMetadata({ label: raw.coverage }, { label: 'text' }, reject, 'coverage')?.label
      : readMetadata(raw.coverage, COVERAGE, reject, 'coverage');
  }
  if (raw.watermark != null) out.watermark = readMetadata(raw.watermark, WATERMARK, reject, 'watermark');
  if (raw.anchor != null) out.anchor = readMetadata(raw.anchor, ANCHOR, reject, 'anchor');
  const latest = get('latest_commit', 'latestCommit');
  if (latest != null) {
    if (!record(latest)) return reject('latest_commit');
    out.latestCommit = {
      ...readMetadata(latest, { committed_minute: 'position' }, reject, 'latest_commit'),
      watermark: readMetadata(latest.watermark, WATERMARK, reject, 'latest_commit.watermark'),
    };
  }
  const siteRaw = get('site_time', 'siteTime');
  if (siteRaw != null) {
    if (!record(siteRaw)) return reject('site_time');
    out.siteTime = readMetadata({
      siteLocal: siteRaw.site_local ?? siteRaw.siteLocal, offset: siteRaw.offset,
      timeZone: siteRaw.time_zone ?? siteRaw.timeZone, ruleVersion: siteRaw.rule_version ?? siteRaw.ruleVersion,
    }, { siteLocal: 'instant', offset: 'text', timeZone: 'text', ruleVersion: 'text' }, reject, 'site_time');
  } else if (out.anchor?.site_timezone && out.businessAsOf) {
    // MOM supplies the authoritative local projection in business_as_of; keep its offset.
    out.siteTime = {
      siteLocal: out.businessAsOf, timeZone: out.anchor.site_timezone,
      offset: extractFixedOffset(out.businessAsOf) ?? undefined,
      ruleVersion: out.anchor.timezone_rules_version,
    };
  }
  const site = out.siteTime;
  if (site?.siteLocal && out.businessAsOf &&
      checkSiteProjectionInstant(site.siteLocal, out.businessAsOf) === 'conflict') {
    return reject('site_time 与 business_as_of 不是同一瞬间');
  }
  if (site?.offset) {
    const offset = site.offset.toUpperCase().replace(/^([+-]\d{2})(\d{2})$/, '$1:$2').replace(/^Z$/, '+00:00');
    if (!/^[+-](?:[01]\d|2[0-3]):[0-5]\d$/.test(offset)
      || (site.siteLocal && extractFixedOffset(site.siteLocal)?.replace(/^Z$/, '+00:00') !== offset)) {
      return reject('site_time.offset');
    }
  }
  return out;
}

export function parseTimeContextWire(raw: unknown): WorldTimeContext | null {
  try {
    const context = readTimeContext(raw, (field) => { throw new Error(field); });
    return Object.keys(context).length ? context : null;
  } catch {
    return null;
  }
}

/** 线上 snake_case 的 binding → 内部形式；缺省或无法识别返回 null */
export function parseBindingWire(raw: unknown): WorldBindingInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id.trim() || o.id.length > 64) return null;
  if (typeof o.access !== 'string' || !o.access.trim() || o.access.length > 32) return null;
  const tb = o.time_basis ?? o.timeBasis;
  if (!tb || typeof tb !== 'object' || Array.isArray(tb)) return null;
  const t = tb as Record<string, unknown>;
  if (typeof t.mode !== 'string' || !BINDING_TIME_BASIS_MODES.includes(t.mode as BindingTimeBasisMode)) return null;
  const asOf = t.as_of ?? t.asOf;
  const basis: BindingTimeBasis = { mode: t.mode as BindingTimeBasisMode };
  if (typeof asOf === 'string' && asOf.trim()) basis.asOf = asOf.trim().slice(0, 80);
  return { id: o.id.trim(), access: o.access.trim(), timeBasis: basis };
}

/** 给模型 / 桌面的 snake_case 视图 */
export function timeContextToWire(ctx: WorldTimeContext): Record<string, unknown> {
  return {
    ...(ctx.version !== undefined ? { version: ctx.version } : {}),
    ...(ctx.kind ? { kind: ctx.kind } : {}),
    ...(ctx.legacyAsOf ? { legacy_as_of: ctx.legacyAsOf } : {}),
    ...(ctx.sourceObservedAt ? { source_observed_at: ctx.sourceObservedAt } : {}),
    ...(ctx.anchor ? { anchor: ctx.anchor } : {}),
    ...(ctx.watermark ? { watermark: ctx.watermark } : {}),
    ...(ctx.latestCommit ? { latest_commit: ctx.latestCommit } : {}),
    ...(ctx.timelineVersion ? { timeline_version: ctx.timelineVersion } : {}),
    ...(ctx.targetMinute !== undefined ? { target_minute: ctx.targetMinute } : {}),
    ...(ctx.committedMinute !== undefined ? { committed_minute: ctx.committedMinute } : {}),
    ...(ctx.businessAsOf ? { business_as_of: ctx.businessAsOf } : {}),
    ...(ctx.capturedAt ? { captured_at: ctx.capturedAt } : {}),
    ...(ctx.coverage ? { coverage: ctx.coverage } : {}),
    ...(ctx.siteTime
      ? {
          site_time: {
            ...(ctx.siteTime.siteLocal ? { site_local: ctx.siteTime.siteLocal } : {}),
            ...(ctx.siteTime.offset ? { offset: ctx.siteTime.offset } : {}),
            ...(ctx.siteTime.timeZone ? { time_zone: ctx.siteTime.timeZone } : {}),
            ...(ctx.siteTime.ruleVersion ? { rule_version: ctx.siteTime.ruleVersion } : {}),
          },
        }
      : {}),
  };
}

export function bindingToWire(b: WorldBindingInfo): Record<string, unknown> {
  return {
    id: b.id,
    access: b.access,
    time_basis: {
      mode: b.timeBasis.mode,
      ...(b.timeBasis.asOf ? { as_of: b.timeBasis.asOf } : {}),
    },
  };
}

/**
 * 分列展示用文案。优先业务截止；没有 time_context 时 as_of 标为「来源时间，口径未声明」。
 * receivedAt 是本机接收时间（宿主时钟）。
 */
export function describeTimeColumns(input: {
  asOf?: string | null;
  timeContext?: WorldTimeContext | null;
  receivedAt?: string | null;
  clock?: number;
  bindingMode?: string | null;
}): {
  business: string;
  captured: string;
  received: string;
  site: string;
  ambiguous: boolean;
  /** 顶栏短文案 */
  statusLine: string;
} {
  const ctx = input.timeContext ?? null;
  const minute = ctx?.committedMinute ?? input.clock;
  const ambiguous = !ctx?.businessAsOf && Boolean(input.asOf) && !ctx?.legacyAsOf;
  const businessLabel = ctx?.businessAsOf ? `业务截至 ${ctx.businessAsOf}`
    : ctx?.sourceObservedAt ? `来源原始观测 ${ctx.sourceObservedAt}`
      : minute !== undefined ? `已提交分钟 ${minute}`
        : ambiguous ? `来源时间 ${input.asOf}（口径未声明）` : '业务截至未提供';
  const captured = ctx?.capturedAt ? `采集 ${ctx.capturedAt}` : '采集时间未提供';
  const received = input.receivedAt ? `本机接收 ${input.receivedAt}` : '本机接收未记录';
  const siteParts: string[] = [];
  if (ctx?.siteTime?.siteLocal) siteParts.push(ctx.siteTime.siteLocal);
  else if (ctx?.siteTime?.offset) siteParts.push(`偏移 ${ctx.siteTime.offset}`);
  if (ctx?.siteTime?.timeZone) siteParts.push(ctx.siteTime.timeZone);
  if (ctx?.siteTime?.ruleVersion) siteParts.push(`规则 ${ctx.siteTime.ruleVersion}`);
  const site = siteParts.length ? `站点 ${siteParts.join(' · ')}` : '';
  const statusLine = [businessLabel, site || undefined, captured !== '采集时间未提供' ? captured : undefined]
    .filter(Boolean)
    .join(' · ');
  return { business: businessLabel, captured, received, site, ambiguous, statusLine };
}

/**
 * 校验来源给出的站点投影与对应 UTC 是否代表同一瞬间。
 * 仅在两边都能解析为带偏移 ISO 时比较；否则返回 unknown（不覆盖来源）。
 */
export function checkSiteProjectionInstant(
  siteLocal: string,
  utcIso: string,
): 'match' | 'conflict' | 'unknown' {
  const a = Date.parse(siteLocal);
  const b = Date.parse(utcIso);
  if (!isWorldInstant(siteLocal) || !isWorldInstant(utcIso)) return 'unknown';
  const fractional = (value: string) => value.match(/\.(\d+)/)?.[1].replace(/0+$/, '') ?? '';
  return a === b && fractional(siteLocal) === fractional(utcIso) ? 'match' : 'conflict';
}

/** 从带偏移的 ISO 里抽出固定偏移（+08:00 / -08:00 / Z），供展示重格式化，不经 IANA tzdb */
export function extractFixedOffset(iso: string): string | null {
  const m = iso.trim().match(/(Z|[+-]\d{2}:?\d{2})$/i);
  if (!m) return null;
  const raw = m[1].toUpperCase();
  if (raw === 'Z') return 'Z';
  if (/^[+-]\d{4}$/.test(raw)) return `${raw.slice(0, 3)}:${raw.slice(3)}`;
  return raw;
}

/**
 * 把绝对毫秒格式化为「与 sampleIso 相同固定偏移」的 RFC3339，不查本机 tzdb。
 * sampleIso 无偏移时退回 UTC（Z）。
 */
export function formatInstantWithSampleOffset(ms: number, sampleIso: string): string {
  if (!Number.isFinite(ms)) return '';
  const offset = extractFixedOffset(sampleIso) ?? 'Z';
  if (offset === 'Z') return new Date(ms).toISOString().replace('.000Z', 'Z');
  const sign = offset.startsWith('-') ? -1 : 1;
  const hm = offset.slice(1).split(':');
  const minutes = sign * (Number(hm[0]) * 60 + Number(hm[1] || 0));
  if (!Number.isFinite(minutes)) return new Date(ms).toISOString();
  const local = new Date(ms + minutes * 60_000);
  const y = local.getUTCFullYear();
  const mo = String(local.getUTCMonth() + 1).padStart(2, '0');
  const d = String(local.getUTCDate()).padStart(2, '0');
  const h = String(local.getUTCHours()).padStart(2, '0');
  const mi = String(local.getUTCMinutes()).padStart(2, '0');
  const s = String(local.getUTCSeconds()).padStart(2, '0');
  const msPart = local.getUTCMilliseconds();
  const frac = msPart ? `.${String(msPart).padStart(3, '0')}` : '';
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${frac}${offset}`;
}

export type CrossWorldReconcileStatus = 'comparable' | 'incomparable';

export interface CrossWorldTimeSlice {
  worldId: string;
  source?: string;
  /** 业务截止（优先）或已声明口径的 as_of */
  businessAsOf?: string;
  committedMinute?: number;
  timelineVersion?: string;
  consistencyToken?: string;
  coverageComplete?: boolean;
}

/**
 * 跨源对账要求共同业务截止和完整覆盖。运行截面还须核对同一提交。
 */
export function assessCrossWorldReconcile(slices: CrossWorldTimeSlice[]): {
  status: CrossWorldReconcileStatus;
  reason: string;
  sharedCutoff?: string;
} {
  if (slices.length < 2) {
    return { status: 'incomparable', reason: '至少需要两个世界的读取截面才能对账' };
  }
  if (slices.some((s) => s.coverageComplete !== true)) {
    return { status: 'incomparable', reason: '存在未声明或未完整覆盖的时间窗，不可精确对账' };
  }
  const hasRunSlice = slices.some((slice) =>
    slice.timelineVersion !== undefined || slice.committedMinute !== undefined || slice.consistencyToken !== undefined
  );
  if (!hasRunSlice) {
    const cutoff = slices[0].businessAsOf;
    if (cutoff && slices.every((slice) => slice.businessAsOf
        && checkSiteProjectionInstant(slice.businessAsOf, cutoff) === 'match')) {
      return { status: 'comparable', reason: '共享业务截止可核对', sharedCutoff: cutoff };
    }
    return { status: 'incomparable', reason: '各世界缺少共同业务截止，不可精确对账' };
  }
  const token = slices[0].consistencyToken;
  if (!token || !slices.every((slice) => slice.consistencyToken === token)) {
    return { status: 'incomparable', reason: '缺少同一运行提交的证据，不可精确对账' };
  }
  const minutes = slices.map((s) => s.committedMinute);
  const timelines = slices.map((s) => s.timelineVersion);
  if (
    minutes.every((m) => typeof m === 'number' && Number.isSafeInteger(m) && m >= 0)
    && timelines.every((t) => typeof t === 'string' && t.length > 0)
    && minutes.every((m) => m === minutes[0])
    && timelines.every((t) => t === timelines[0])
  ) {
    return {
      status: 'comparable',
      reason: '共享时间线、已提交分钟和一致性令牌可核对',
      sharedCutoff: `timeline=${timelines[0]};minute=${minutes[0]}`,
    };
  }
  return {
    status: 'incomparable',
    reason: '缺少共同业务截止或已提交水位，不可精确对账',
  };
}

function coverageRecord(coverage: WorldTimeContext['coverage']): Metadata<typeof COVERAGE> | null {
  return coverage && typeof coverage === 'object' ? coverage : null;
}

/**
 * 一次读取能否当作完整覆盖。截断、仍有后页、实际覆盖短于请求窗口，或缺少业务截止/水位时，不算完整。
 */
export function readCoverageComplete(input: {
  truncated?: boolean;
  timeContext?: WorldTimeContext | null;
}): boolean {
  if (input.truncated) return false;
  const ctx = input.timeContext;
  if (!ctx) return false;
  const coverage = coverageRecord(ctx.coverage);
  if (!coverage) return false;
  if (coverage.has_more === true) return false;
  if (
    coverage.requested_to
    && coverage.covered_to
    && Date.parse(coverage.covered_to) < Date.parse(coverage.requested_to)
  ) return false;
  return Boolean(ctx.businessAsOf || ctx.watermark || ctx.sourceObservedAt);
}

/** 从一次读取结果取出对账截面。缺世界 ID 时返回 null。 */
export function sliceFromTimeRead(input: {
  worldId?: string;
  source?: string;
  truncated?: boolean;
  timeContext?: WorldTimeContext | null;
}): CrossWorldTimeSlice | null {
  if (!input.worldId) return null;
  const ctx = input.timeContext ?? null;
  const coverage = coverageRecord(ctx?.coverage);
  return {
    worldId: input.worldId,
    ...(input.source ? { source: input.source } : {}),
    ...(ctx?.businessAsOf ? { businessAsOf: ctx.businessAsOf } : {}),
    ...(ctx?.committedMinute !== undefined ? { committedMinute: ctx.committedMinute } : {}),
    ...(ctx?.timelineVersion ? { timelineVersion: ctx.timelineVersion } : {}),
    ...(coverage?.consistency_token ? { consistencyToken: coverage.consistency_token } : {}),
    coverageComplete: readCoverageComplete({ truncated: input.truncated, timeContext: ctx }),
  };
}

function siteDateOf(iso: string | undefined): string | null {
  const match = iso?.match(/^(\d{4}-\d{2}-\d{2})T/);
  return match ? match[1] : null;
}

export interface WorldRelativeWindow {
  today:
    | { kind: 'site_date'; date: string; basis: 'source_site_projection' }
    | { kind: 'minutes_only'; minute: number }
    | { kind: 'unavailable'; reason: string };
  last24h:
    /** 截至 to 的 24 小时。仿真运行不足一天时，coveredMinutes 给出实际已提交的分钟数 */
    | { kind: 'window'; from: string; to: string; coveredMinutes?: number }
    | { kind: 'unavailable'; reason: string };
  currentShift: ShiftWindow;
  previousShift: ShiftWindow;
  coverageNote?: string;
  /** 回放、快照或仿真不得冒充实时班次 */
  timeBaseNote?: string;
  dataCutoffNote?: string;
}

function replayLike(bindingMode: string | null | undefined, ctx: WorldTimeContext | null): boolean {
  return bindingMode === 'run_virtual_minute' || bindingMode === 'snapshot' || ctx?.kind === 'run' || ctx?.kind === 'snapshot';
}

function resolveShifts(input: {
  bindingMode?: string | null;
  timeContext?: WorldTimeContext | null;
  calendar?: SiteCalendar | null;
  serverNow?: string;
}): { currentShift: ShiftWindow; previousShift: ShiftWindow; timeBaseNote?: string } {
  const calendar = input.calendar ?? null;
  if (!calendar) {
    const missing = { kind: 'unavailable' as const, reason: '维护者尚未配置该世界的站点班次，已停止班次判断' };
    return { currentShift: missing, previousShift: missing };
  }
  const ctx = input.timeContext ?? null;
  const replay = replayLike(input.bindingMode, ctx);
  const sourceLocal = ctx?.siteTime?.siteLocal;
  let current: ShiftWindow;
  if (replay) {
    current = sourceLocal
      ? resolveShiftWindow(sourceLocal, calendar, 'source_site_projection')
      : { kind: 'unavailable', reason: '回放或仿真来源没有站点时刻，不能用服务端墙钟判断班次' };
  } else if (sourceLocal) {
    current = resolveShiftWindow(sourceLocal, calendar, 'source_site_projection');
  } else if (input.serverNow) {
    const projected = siteLocalFromUtc(input.serverNow, calendar.offset);
    current = projected
      ? resolveShiftWindow(projected, calendar, 'configured_offset')
      : { kind: 'unavailable', reason: '服务端当前时刻无法按配置偏移投影' };
  } else {
    current = { kind: 'unavailable', reason: '没有站点时刻，也没有本轮固定的服务端时刻' };
  }
  const previous = current.kind === 'resolved'
    ? previousShiftWindow(current, calendar)
    : { kind: 'unavailable' as const, reason: current.reason };
  return {
    currentShift: current,
    previousShift: previous,
    ...(replay ? { timeBaseNote: input.bindingMode === 'snapshot' || ctx?.kind === 'snapshot' ? '回放或快照，不作为实时班次' : '仿真运行，班次按来源站点时刻，不按服务端墙钟' } : {}),
  };
}

/**
 * 按来源时间上下文解析世界相对日期。站点日期只从来源投影字符串截取，不经本机 tzdb。
 * 班次只在维护者配置了站点日历时解析；缺配置时停止班次判断，不按浏览器时区推算。
 */
export function resolveWorldRelativeWindow(input: {
  bindingMode?: string | null;
  timeContext?: WorldTimeContext | null;
  clock?: number;
  calendar?: SiteCalendar | null;
  serverNow?: string;
}): WorldRelativeWindow {
  const ctx = input.timeContext ?? null;
  const minute = ctx?.committedMinute ?? input.clock;
  const siteDate = siteDateOf(ctx?.siteTime?.siteLocal) ?? siteDateOf(ctx?.businessAsOf);
  const today: WorldRelativeWindow['today'] = siteDate
    ? { kind: 'site_date', date: siteDate, basis: 'source_site_projection' }
    : typeof minute === 'number'
      ? { kind: 'minutes_only', minute }
      : { kind: 'unavailable', reason: '来源未给出站点日期或已提交分钟' };
  // 终点取业务截止。实时来源没有业务截止时取采集时刻；仿真和快照的采集时刻与业务时间无关，不能代替
  const end = ctx?.businessAsOf ?? (replayLike(input.bindingMode, ctx) ? undefined : ctx?.capturedAt);
  const last24h: WorldRelativeWindow['last24h'] = end
    ? {
        kind: 'window', from: formatInstantWithSampleOffset(Date.parse(end) - 86_400_000, end), to: end,
        ...(typeof minute === 'number' ? { coveredMinutes: Math.min(1440, minute) } : {}),
      }
    : { kind: 'unavailable', reason: '来源未给出业务截止时刻，无法确定最近 24 小时' };
  const anchorDate = siteDateOf(ctx?.anchor?.anchor_local);
  const coverageNote = siteDate && typeof minute === 'number'
    ? anchorDate === siteDate
      ? `站点日 ${siteDate} 自起点起已提交 ${minute} 分钟；起点之前未覆盖`
      : anchorDate
        ? `站点日 ${siteDate} 已提交 ${minute} 分钟；覆盖起点为 ${anchorDate}`
        : `站点日 ${siteDate} 已提交 ${minute} 分钟；覆盖起点未声明`
    : undefined;
  const shifts = resolveShifts(input);
  const cutoff = ctx?.businessAsOf ?? ctx?.capturedAt;
  return {
    today,
    last24h,
    currentShift: shifts.currentShift,
    previousShift: shifts.previousShift,
    ...(coverageNote ? { coverageNote } : {}),
    ...(shifts.timeBaseNote ? { timeBaseNote: shifts.timeBaseNote } : {}),
    ...(cutoff && input.serverNow && Date.parse(cutoff) < Date.parse(input.serverNow) ? { dataCutoffNote: `数据截至 ${cutoff}` } : {}),
  };
}

/** 给模型的 snake_case 相对日期结论 */
export function relativeWindowToWire(window: WorldRelativeWindow): Record<string, unknown> {
  return {
    today: window.today,
    last_24h: window.last24h.kind === 'window'
      ? {
          kind: 'window', from: window.last24h.from, to: window.last24h.to,
          ...(window.last24h.coveredMinutes !== undefined ? { covered_minutes: window.last24h.coveredMinutes } : {}),
        }
      : window.last24h,
    current_shift: window.currentShift,
    previous_shift: window.previousShift,
    ...(window.coverageNote ? { coverage_note: window.coverageNote } : {}),
    ...(window.timeBaseNote ? { time_base_note: window.timeBaseNote } : {}),
    ...(window.dataCutoffNote ? { data_cutoff_note: window.dataCutoffNote } : {}),
  };
}

/** Use one server snapshot only. Never substitute a local clock or an older page. */
export function runProgressLabel(ctx?: WorldTimeContext | null): string | null {
  if (ctx?.kind !== 'run' || ctx.latestCommit || ctx.watermark?.kind !== 'run_commit') return null;
  const { targetMinute, committedMinute } = ctx;
  if (targetMinute === undefined || committedMinute === undefined) return null;
  return `目标 ${targetMinute} 分钟 · 已提交 ${committedMinute} 分钟 · 积压 ${Math.max(0, targetMinute - committedMinute)} 分钟`;
}
