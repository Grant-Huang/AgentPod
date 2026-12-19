/**
 * 世界时间口径（#244 / #245 / #246）：绑定时间基、分列时间上下文、站点投影与跨源对账。
 * 前后端共享；不得引用 Node 环境变量或 Node 内置模块。
 *
 * 原则：
 *  - 业务截止、来源采集、本机接收分列；口径不明时标明，不猜新鲜度。
 *  - 站点日/班次以可追溯的来源投影为准，不用本机 tzdb 重算历史投影。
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

/**
 * 同一读取截面的类型化时间上下文（来源可选提供；缺省时只能老实显示 as_of / clock）。
 * 字段语义由协议约定；客户端不推断缺失值。
 */
export interface WorldTimeContext {
  /** 不透明时间线版本 */
  timelineVersion?: string;
  /** 已提交虚拟分钟（run_virtual_minute） */
  committedMinute?: number;
  /** 业务截止（业务水位），适合业务新鲜度判断 */
  businessAsOf?: string;
  /** 来源采集墙钟（适配器读到数据的真实时刻） */
  capturedAt?: string;
  /** 覆盖范围说明（不透明短句） */
  coverage?: string;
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

/**
 * 解析线上 snake_case 的 time_context（或已是 camelCase 的内部对象）。
 * 结构不对返回 null（调用方决定拒收或省略）；不做默认值补全。
 */
export function parseTimeContextWire(raw: unknown): WorldTimeContext | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: WorldTimeContext = {};
  const timeline = o.timeline_version ?? o.timelineVersion;
  if (typeof timeline === 'string' && timeline.trim()) out.timelineVersion = timeline.trim().slice(0, 128);
  const committed = o.committed_minute ?? o.committedMinute;
  if (typeof committed === 'number' && Number.isFinite(committed)) out.committedMinute = committed;
  const business = o.business_as_of ?? o.businessAsOf;
  if (typeof business === 'string' && business.trim()) out.businessAsOf = business.trim().slice(0, 80);
  const captured = o.captured_at ?? o.capturedAt;
  if (typeof captured === 'string' && captured.trim()) out.capturedAt = captured.trim().slice(0, 80);
  const coverage = o.coverage;
  if (typeof coverage === 'string' && coverage.trim()) out.coverage = coverage.trim().slice(0, 200);
  const siteRaw = o.site_time ?? o.siteTime;
  if (siteRaw && typeof siteRaw === 'object' && !Array.isArray(siteRaw)) {
    const s = siteRaw as Record<string, unknown>;
    const site: SiteTimeProjection = {};
    const siteLocal = s.site_local ?? s.siteLocal;
    if (typeof siteLocal === 'string' && siteLocal.trim()) site.siteLocal = siteLocal.trim().slice(0, 80);
    if (typeof s.offset === 'string' && s.offset.trim()) site.offset = s.offset.trim().slice(0, 16);
    const tz = s.time_zone ?? s.timeZone;
    if (typeof tz === 'string' && tz.trim()) site.timeZone = tz.trim().slice(0, 64);
    const rule = s.rule_version ?? s.ruleVersion;
    if (typeof rule === 'string' && rule.trim()) site.ruleVersion = rule.trim().slice(0, 64);
    if (Object.keys(site).length) out.siteTime = site;
  }
  return Object.keys(out).length ? out : null;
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
    ...(ctx.timelineVersion ? { timeline_version: ctx.timelineVersion } : {}),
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
  const business = ctx?.businessAsOf
    ?? (ctx ? undefined : input.asOf || undefined);
  const ambiguous = !ctx?.businessAsOf && Boolean(input.asOf);
  const businessLabel = business
    ? (ambiguous ? `来源时间 ${business}（口径未声明）` : `业务截至 ${business}`)
    : input.clock !== undefined && (input.bindingMode === 'run_virtual_minute' || !input.asOf)
      ? `已提交分钟 ${input.clock}`
      : '业务截至未提供';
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
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'unknown';
  return a === b ? 'match' : 'conflict';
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
  if (offset === 'Z') return new Date(ms).toISOString();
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
  coverageComplete?: boolean;
}

/**
 * 跨源对账：只有共同业务截止（或同一时间线+同一已提交分钟）且覆盖完整时才可精确对账。
 */
export function assessCrossWorldReconcile(slices: CrossWorldTimeSlice[]): {
  status: CrossWorldReconcileStatus;
  reason: string;
  sharedCutoff?: string;
} {
  if (slices.length < 2) {
    return { status: 'incomparable', reason: '至少需要两个世界的读取截面才能对账' };
  }
  if (slices.some((s) => s.coverageComplete === false)) {
    return { status: 'incomparable', reason: '存在未声明或未完整覆盖的时间窗，不可精确对账' };
  }
  const business = slices.map((s) => s.businessAsOf).filter(Boolean) as string[];
  if (business.length === slices.length) {
    const first = business[0];
    if (business.every((b) => b === first)) {
      return { status: 'comparable', reason: '共享业务截止可核对', sharedCutoff: first };
    }
    return { status: 'incomparable', reason: '各世界业务截止不一致，不可精确对账' };
  }
  const minutes = slices.map((s) => s.committedMinute);
  const timelines = slices.map((s) => s.timelineVersion);
  if (
    minutes.every((m) => typeof m === 'number' && Number.isFinite(m))
    && timelines.every((t) => typeof t === 'string' && t.length > 0)
    && minutes.every((m) => m === minutes[0])
    && timelines.every((t) => t === timelines[0])
  ) {
    return {
      status: 'comparable',
      reason: '共享时间线与已提交分钟可核对',
      sharedCutoff: `timeline=${timelines[0]};minute=${minutes[0]}`,
    };
  }
  return {
    status: 'incomparable',
    reason: '缺少共同业务截止或已提交水位，不可精确对账',
  };
}
