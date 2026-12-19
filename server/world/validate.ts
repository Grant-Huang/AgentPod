/**
 * 来源返回内容的结构校验。
 * 不符合契约一律抛 INVALID_SOURCE_RESPONSE，不猜、不补默认值（避免把坏数据当真）。
 */
import { WorldError } from './errors.ts';
import type {
  BindingTimeBasisMode,
  CardOperation,
  ObserveResult,
  QueryParameter,
  QueryResult,
  SubscribeResult,
  WorldBinding,
  WorldCapabilities,
  WorldCard,
  WorldEvent,
  WorldObject,
  WorldTimeContext,
} from './types.ts';

const MODES = ['read_only', 'evented', 'writable'];
const CONSISTENCY = ['consistent', 'per_source'];
const BINDING_TIME_MODES: BindingTimeBasisMode[] = ['run_virtual_minute', 'per_request', 'snapshot'];

const bad = (what: string): never => {
  throw new WorldError('INVALID_SOURCE_RESPONSE', `来源返回的${what}不符合契约`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** 绑定声明可选；出现则必须可识别，否则整张能力拒收。 */
function parseBinding(raw: unknown): WorldBinding {
  if (!isObj(raw) || !isStr(raw.id) || raw.id.length > 64) return bad('绑定声明（id）');
  if (!isStr(raw.access) || raw.access.length > 32) return bad('绑定声明（access）');
  if (!isObj(raw.timeBasis) || !BINDING_TIME_MODES.includes(raw.timeBasis.mode as BindingTimeBasisMode)) {
    return bad('绑定声明（time_basis.mode）');
  }
  const asOf = raw.timeBasis.asOf;
  if (asOf !== undefined && !isStr(asOf)) return bad('绑定声明（time_basis.as_of）');
  if (raw.timeBasis.mode === 'snapshot' && asOf !== undefined && !isStr(asOf)) {
    return bad('绑定声明（snapshot as_of）');
  }
  return {
    id: raw.id,
    access: raw.access,
    timeBasis: {
      mode: raw.timeBasis.mode as BindingTimeBasisMode,
      ...(typeof asOf === 'string' ? { asOf } : {}),
    },
  };
}

/**
 * 类型化时间上下文可选。出现时字段类型须正确；站点投影与业务 UTC 冲突时拒收（避免静默错班）。
 * 不补默认值、不从 as_of 猜测 business_as_of。
 */
export function parseTimeContext(raw: unknown): WorldTimeContext {
  if (!isObj(raw)) return bad('时间上下文');
  const out: WorldTimeContext = {};
  if (raw.timelineVersion !== undefined) {
    if (!isStr(raw.timelineVersion) || raw.timelineVersion.length > 128) return bad('时间上下文（timeline_version）');
    out.timelineVersion = raw.timelineVersion;
  }
  if (raw.committedMinute !== undefined) {
    if (typeof raw.committedMinute !== 'number' || !Number.isFinite(raw.committedMinute)) {
      return bad('时间上下文（committed_minute）');
    }
    out.committedMinute = raw.committedMinute;
  }
  if (raw.businessAsOf !== undefined) {
    if (!isStr(raw.businessAsOf) || raw.businessAsOf.length > 80) return bad('时间上下文（business_as_of）');
    out.businessAsOf = raw.businessAsOf;
  }
  if (raw.capturedAt !== undefined) {
    if (!isStr(raw.capturedAt) || raw.capturedAt.length > 80) return bad('时间上下文（captured_at）');
    out.capturedAt = raw.capturedAt;
  }
  if (raw.coverage !== undefined) {
    if (!isStr(raw.coverage) || raw.coverage.length > 200) return bad('时间上下文（coverage）');
    out.coverage = raw.coverage;
  }
  if (raw.siteTime !== undefined) {
    if (!isObj(raw.siteTime)) return bad('时间上下文（site_time）');
    const s = raw.siteTime;
    const site: NonNullable<WorldTimeContext['siteTime']> = {};
    if (s.siteLocal !== undefined) {
      if (!isStr(s.siteLocal) || s.siteLocal.length > 80) return bad('时间上下文（site_local）');
      site.siteLocal = s.siteLocal;
    }
    if (s.offset !== undefined) {
      if (!isStr(s.offset) || s.offset.length > 16) return bad('时间上下文（offset）');
      site.offset = s.offset;
    }
    if (s.timeZone !== undefined) {
      if (!isStr(s.timeZone) || s.timeZone.length > 64) return bad('时间上下文（time_zone）');
      site.timeZone = s.timeZone;
    }
    if (s.ruleVersion !== undefined) {
      if (!isStr(s.ruleVersion) || s.ruleVersion.length > 64) return bad('时间上下文（rule_version）');
      site.ruleVersion = s.ruleVersion;
    }
    if (Object.keys(site).length) out.siteTime = site;
  }
  // 有站点本地时刻且有业务 UTC 时，校验是否同一瞬间；冲突则拒收，避免本机规则覆盖来源
  if (out.siteTime?.siteLocal && out.businessAsOf) {
    const a = Date.parse(out.siteTime.siteLocal);
    const b = Date.parse(out.businessAsOf);
    if (Number.isFinite(a) && Number.isFinite(b) && a !== b) {
      return bad('时间上下文（站点投影与业务截止不是同一瞬间）');
    }
  }
  return out;
}

export function parseCapabilities(raw: unknown): WorldCapabilities {
  if (!isObj(raw)) return bad('能力声明');
  if (!MODES.includes(raw.accessMode as string)) bad('能力声明（accessMode）');
  if (!isStrArr(raw.objectTypes) || !isStrArr(raw.eventKinds)) bad('能力声明（类型列表）');
  if (!CONSISTENCY.includes(raw.snapshotConsistency as string)) bad('能力声明（一致性）');
  if (!Array.isArray(raw.actions)) bad('能力声明（动作）');
  const binding = raw.binding !== undefined ? parseBinding(raw.binding) : undefined;
  // 用校验后的卡片替换原卡片：未知类型的操作在这里被剔除（见 parseCard）
  const base = binding ? { ...raw, binding } : { ...raw };
  if (raw.card !== undefined) return { ...base, card: parseCard(raw.card) } as unknown as WorldCapabilities;
  return base as unknown as WorldCapabilities;
}

// ───────────────────────── 能力卡片 v1.1 ─────────────────────────

/** 卡片体积上限：超出直接拒收，不静默截断（避免模型看到被改过的卡片）。 */
export const CARD_LIMITS = { operations: 200, fieldsPerOperation: 100, chars: 200_000, parametersPerOperation: 32, enumValues: 100 } as const;

/** 卡片没写 max_length 的 string 参数按这个长度处理（docs/WORLD_CARD_V1_2.md §4.1） */
export const DEFAULT_QUERY_MAX_LENGTH = 64;
const QUERY_MAX_LENGTH_LIMIT = 4096;

/** 所有版本都认识的操作类型；query 只在 card_version "1.2" 的卡片里才认识 */
const OP_KINDS = ['observe', 'subscribe', 'write'];
const QUERY_PARAM_TYPES = ['string', 'integer', 'number', 'boolean'];
/** 数据契约标识：小写字母开头的名字 + @ + 版本号，例如 shift_capacity_snapshot@1 */
const PRODUCES_RE = /^[a-z][a-z0-9_]{0,47}@[0-9]{1,3}$/;
/** 参数名：标识符形状，不含空白和路径字符 */
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** 会碰到对象原型的名字：不允许当参数名（客户端把参数装进普通对象） */
const RESERVED_PARAM_NAMES = ['__proto__', 'constructor', 'prototype'];
/** 协议自己的工具名前缀：query 操作声明的 tool 不能占用它（否则会和标准工具混淆） */
const PROTOCOL_TOOL_PREFIX = 'world.';
const OP_STATUS = ['enabled', 'not_connected', 'source_unavailable'];
const MATURITY = ['verified', 'prototype', 'unknown'];
const ENFORCEMENT = ['source', 'binding', 'unverified'];
const FRESHNESS = ['live', 'snapshot', 'periodic'];
/** 操作标识的字符集与长度：只拦明显异常；是否符合建议格式（<域>.<对象>.<动作>）另作警告。 */
const OP_ID_RE = /^[A-Za-z0-9_.-]{1,120}$/;

/** 校验结果之外的软问题（不拒收，只记日志 / 给界面看）。 */
export function cardWarnings(card: WorldCard): string[] {
  const out: string[] = [];
  const ignored = card.ignoredOperations ?? [];
  if (ignored.length) {
    // 类型字符串来自服务端，截短后再放进警告
    // reason 是 AgentPod 自己写的固定短句，不是服务端文字
    const shown = ignored.slice(0, 10).map((o) => `${o.id}（${o.kind.slice(0, 40)}${o.reason ? `：${o.reason}` : ''}）`).join('、');
    out.push(`忽略了 ${ignored.length} 项无法使用的操作：${shown}${ignored.length > 10 ? ' 等' : ''}`);
  }
  for (const op of card.operations) {
    if (!op.id.startsWith(`${card.domain.id}.`)) out.push(`操作「${op.id}」的标识不以业务域「${card.domain.id}」开头`);
  }
  return out;
}

/**
 * 校验 v1.1 卡片（camelCase 内部形式），返回校验后的卡片。
 * 结构不符合一律拒收整张卡片；**唯一的例外**：操作的 kind 是字符串、但不在已知集合里
 * （比如将来新增的类型）——这样的操作被忽略并记入 ignoredOperations，其余操作照常使用。
 * 被忽略的操作仍要通过最基本的检查（id、label、capability、标识不重复），数量也计入上限。
 */
export function parseCard(raw: unknown): WorldCard {
  const what = '能力卡片';
  if (!isObj(raw) || (raw.cardVersion !== '1.1' && raw.cardVersion !== '1.2')) return bad(`${what}（版本）`);
  // query 是 v1.2 才有的类型：在 1.1 的卡片里它和任何未知类型一样，被忽略并警告
  const knownKinds = raw.cardVersion === '1.2' ? [...OP_KINDS, 'query'] : OP_KINDS;
  if (!isStr(raw.cardRevision)) bad(`${what}（revision）`);
  if (JSON.stringify(raw).length > CARD_LIMITS.chars) bad(`${what}（体积超限）`);

  const d = raw.domain;
  if (!isObj(d) || !isStr(d.id) || !isStr(d.label)) bad(`${what}（domain）`);
  const src = raw.source;
  if (!isObj(src) || !isStr(src.system) || !isStr(src.label) || !isStr(src.version) || !isStr(src.mappingVersion)) bad(`${what}（source）`);
  if (isObj(src) && src.instance !== undefined && !isStr(src.instance)) bad(`${what}（source.instance）`);
  // 来源指纹会进入历史记录，不能携带连接 URL、文件路径或认证头。
  const identity = src as Record<string, unknown>;
  for (const value of [identity.system, identity.label, identity.instance, identity.version, identity.mappingVersion, raw.cardRevision]) {
    if (typeof value === 'string' && (!value.trim() || /[\\\u0000-\u001f]|(?:^|\s|:)\/|(?:bearer\s|(?:token|password|secret)=|^sk-)/i.test(value))) {
      bad('来源标识含非公开信息');
    }
  }

  // 标识符：kind 不重复
  if (!Array.isArray(raw.identifiers)) bad(`${what}（identifiers）`);
  const kinds = new Set<string>();
  for (const i of raw.identifiers as unknown[]) {
    if (!isObj(i) || !isStr(i.kind) || !isStr(i.label) || !isStrArr(i.objectTypes) || !isStr(i.field)) bad(`${what}（标识符）`);
    const k = (i as Record<string, unknown>).kind as string;
    if (kinds.has(k)) bad(`${what}（标识符重复）`);
    kinds.add(k);
  }

  // 操作
  if (!Array.isArray(raw.operations) || raw.operations.length > CARD_LIMITS.operations) bad(`${what}（操作清单）`);
  const ids = new Set<string>();
  const kept: unknown[] = [];
  const ignored: NonNullable<WorldCard['ignoredOperations']> = [];
  for (let op of raw.operations as unknown[]) {
    if (!isObj(op) || !isStr(op.id) || !OP_ID_RE.test(op.id) || !isStr(op.label) || !isStr(op.capability)) bad(`${what}（操作）`);
    const o = op as Record<string, unknown>;
    if (ids.has(o.id as string)) bad(`${what}（操作标识重复）`);
    ids.add(o.id as string);
    // 未知类型：忽略并记警告。status 等字段属于该类型自己的约定，客户端不认识，不检查
    if (isStr(o.kind) && !knownKinds.includes(o.kind)) {
      ignored.push({ id: o.id as string, kind: o.kind });
      continue;
    }
    if (!knownKinds.includes(o.kind as string) || !OP_STATUS.includes(o.status as string)) bad(`${what}（操作类型或状态）`);
    if (o.reason !== undefined && !isStr(o.reason)) bad(`${what}（reason）`);
    if (o.maturity !== undefined && !MATURITY.includes(o.maturity as string)) bad(`${what}（maturity）`);
    if (o.kind === 'observe' && (!isStr(o.objectType) || (o.mode !== 'get' && o.mode !== 'list'))) bad(`${what}（observe 操作缺少对象类型或取法）`);
    if (o.kind === 'subscribe' && (!isStrArr(o.eventKinds) || o.eventKinds.length === 0)) bad(`${what}（subscribe 操作缺少事件种类）`);
    if (o.fields !== undefined) {
      if (!Array.isArray(o.fields) || o.fields.length > CARD_LIMITS.fieldsPerOperation) bad(`${what}（字段清单）`);
      for (const f of o.fields as unknown[]) {
        if (!isObj(f) || !isStr(f.name) || !isStr(f.type) || !isStr(f.meaning)) bad(`${what}（字段）`);
        const ff = f as Record<string, unknown>;
        if (ff.identifierKind !== undefined && !kinds.has(ff.identifierKind as string)) bad(`${what}（字段引用了不存在的标识符类型）`);
      }
    }
    if (o.scope !== undefined) {
      const sc = o.scope;
      if (!isObj(sc) || !Array.isArray(sc.limits)) bad(`${what}（scope）`);
      const limits = ((sc as Record<string, unknown>).limits as unknown[]).map((l) => {
        if (!isObj(l) || !isStr(l.dimension) || !ENFORCEMENT.includes(l.enforcement as string)) return bad('范围限制');
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(l.dimension)) return bad('范围维度');
        if (l.value !== undefined && typeof l.value !== 'string') return bad('范围取值');
        // 来源决定是否公开。运行标识、连接信息、任意备注及未知维度的取值不进入展示层。
        const value = typeof l.value === 'string' ? l.value.trim() : '';
        const publish = /^(site|line|company|plant|factory|workshop|department|equipment|warehouse|record|shift|time_window)$/.test(l.dimension)
          && /^[\p{L}\p{N} _.,:~+–-]{1,128}$/u.test(value)
          && !/^(?:bearer |sk-|token[: ]|password[: ]|secret[: ])/i.test(value);
        return { dimension: l.dimension, enforcement: l.enforcement, ...(publish ? { value } : {}) };
      });
      op = { ...o, scope: { limits } };
    }
    if (o.freshness !== undefined && (!isObj(o.freshness) || !FRESHNESS.includes(o.freshness.mode as string))) bad(`${what}（freshness）`);
    // query 自己的结构（参数、tool）不合格：只丢这一项，不连累整张卡片（v1.2 §5）
    if (o.kind === 'query') {
      const why = queryProblem(o as unknown as CardOperation);
      if (why) {
        ignored.push({ id: o.id as string, kind: 'query', reason: why });
        continue;
      }
    }
    kept.push(op);
  }
  // 跨操作的 query 检查（tool 不重复、from 引用有效且不成环）；丢掉的操作也记入 ignored
  dropInvalidQueries(kept as CardOperation[], ignored);
  return { ...raw, operations: (kept as CardOperation[]).filter((o) => !ignored.some((g) => g.id === o.id)), ...(ignored.length ? { ignoredOperations: ignored } : {}) } as unknown as WorldCard;
}

/**
 * 校验一项 query 操作自身的结构（不涉及其他操作）。返回 null 表示合格，否则返回固定短句原因。
 * 这里的限制是安全边界：参数是从模型流向服务端的通道，所以只接受声明过的、类型受限、长度有上限的参数。
 */
function queryProblem(o: CardOperation): string | null {
  if (!Array.isArray(o.parameters)) return '缺少 parameters';
  // produces 只是个短标识（名字@整数版本）；不认识的契约不是错误，所以这里只查格式
  if (o.produces !== undefined && (typeof o.produces !== 'string' || !PRODUCES_RE.test(o.produces))) return 'produces 不合法';
  if (o.parameters.length > CARD_LIMITS.parametersPerOperation) return '参数过多';
  const seen = new Set<string>();
  for (const p of o.parameters as unknown[]) {
    if (!isObj(p) || typeof p.name !== 'string' || !PARAM_NAME_RE.test(p.name) || RESERVED_PARAM_NAMES.includes(p.name)) return '参数名不合法';
    if (seen.has(p.name)) return '参数名重复';
    seen.add(p.name);
    if (!QUERY_PARAM_TYPES.includes(p.type as string)) return '参数类型不支持';
    if (p.required !== undefined && typeof p.required !== 'boolean') return '参数 required 不合法';
    if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 500)) return '参数说明不合法';
    if (p.maxLength !== undefined) {
      if (p.type !== 'string') return '只有 string 参数能设 max_length';
      if (!Number.isInteger(p.maxLength) || (p.maxLength as number) < 1 || (p.maxLength as number) > QUERY_MAX_LENGTH_LIMIT) return 'max_length 超出范围';
    }
    // 数值边界（min_value / max_value）：只能设在 integer / number 上；必须是有限数；integer 的边界必须是整数；下限 ≤ 上限
    for (const key of ['minValue', 'maxValue'] as const) {
      const b = p[key];
      if (b === undefined) continue;
      if (p.type !== 'integer' && p.type !== 'number') return `只有 integer / number 参数能设 ${key === 'minValue' ? 'min_value' : 'max_value'}`;
      if (typeof b !== 'number' || !Number.isFinite(b) || (p.type === 'integer' && !Number.isSafeInteger(b))) return `${key === 'minValue' ? 'min_value' : 'max_value'} 不合法`;
    }
    if (typeof p.minValue === 'number' && typeof p.maxValue === 'number' && p.minValue > p.maxValue) return 'min_value 大于 max_value';
    if (p.enum !== undefined) {
      if (!Array.isArray(p.enum) || p.enum.length === 0 || p.enum.length > CARD_LIMITS.enumValues) return 'enum 不合法';
      // 枚举值的类型必须和参数类型一致；string 枚举值不能超过长度上限
      const limit = (p.maxLength as number | undefined) ?? DEFAULT_QUERY_MAX_LENGTH;
      for (const v of p.enum as unknown[]) {
        const okType = p.type === 'string' ? typeof v === 'string' && v.length <= limit
          : p.type === 'boolean' ? typeof v === 'boolean'
          : p.type === 'integer' ? Number.isInteger(v)
          : typeof v === 'number' && Number.isFinite(v);
        if (!okType) return 'enum 取值与参数类型不符';
        if (typeof v === 'number' && ((typeof p.minValue === 'number' && v < p.minValue) || (typeof p.maxValue === 'number' && v > p.maxValue))) return 'enum 取值超出数值范围';
      }
    }
    if (p.from !== undefined) {
      if (!isObj(p.from) || !isStr(p.from.operation) || !isStr(p.from.field)) return '参数 from 不合法';
      // 引用值是服务端给的不透明串，只能是 string
      if (p.type !== 'string') return '引用型参数必须是 string';
    }
  }
  if (o.tool !== undefined) {
    if (typeof o.tool !== 'string' || !OP_ID_RE.test(o.tool)) return 'tool 不合法';
    if (o.tool.startsWith(PROTOCOL_TOOL_PREFIX)) return 'tool 不能占用协议工具名';
  }
  return null;
}

/**
 * query 操作之间的检查：tool 在卡片内不重复；from 引用的必须是另一项存在的 query 操作、
 * 且 field 出现在它的 fields 里；引用关系不能成环。
 * 丢掉一项可能让引用它的操作失效，所以反复检查直到稳定。违规的操作从 kept 里移除并记入 ignored。
 */
function dropInvalidQueries(kept: CardOperation[], ignored: NonNullable<WorldCard['ignoredOperations']>): void {
  const drop = (o: CardOperation, reason: string) => {
    ignored.push({ id: o.id, kind: 'query', reason });
    kept.splice(kept.indexOf(o), 1);
  };
  for (let changed = true; changed; ) {
    changed = false;
    const queries = kept.filter((o) => o.kind === 'query');
    const byId = new Map(queries.map((o) => [o.id, o]));
    const tools = new Set<string>();
    for (const o of queries) {
      if (o.tool !== undefined) {
        if (tools.has(o.tool)) { drop(o, 'tool 与其他操作重复'); changed = true; break; }
        tools.add(o.tool);
      }
      const bad = (o.parameters ?? []).find((p: QueryParameter) => {
        if (!p.from) return false;
        const target = byId.get(p.from.operation);
        return !target || target.id === o.id || !target.fields?.some((f) => f.name === p.from!.field);
      });
      if (bad) { drop(o, `参数「${bad.name}」引用的操作或字段不存在`); changed = true; break; }
    }
    if (changed) continue;
    // 成环：沿 from 链走，回到起点即成环（链的长度受操作数上限约束）
    for (const o of queries) {
      const stack = [o.id];
      const seen = new Set<string>();
      let cyc = false;
      while (stack.length && !cyc) {
        const cur = byId.get(stack.pop()!);
        for (const p of cur?.parameters ?? []) {
          if (!p.from) continue;
          if (p.from.operation === o.id) { cyc = true; break; }
          if (!seen.has(p.from.operation)) { seen.add(p.from.operation); stack.push(p.from.operation); }
        }
      }
      if (cyc) { drop(o, '引用关系成环'); changed = true; break; }
    }
  }
}

function resultBasis(raw: Record<string, unknown>, nested?: unknown): { timeBase?: string } {
  if (raw.truncated !== undefined && typeof raw.truncated !== 'boolean') bad('截断标志');
  const values = [raw.timeBase, nested].filter((v) => v !== undefined).map((v) => {
    if (typeof v !== 'string' || !v.trim() || v.length > 64 || /[\u0000-\u001f\u007f]/.test(v)) return bad('时间基');
    return v.trim();
  });
  if (new Set(values).size > 1) bad('时间基冲突');
  return values.length ? { timeBase: values[0] } : {};
}

function resultTimeContext(raw: Record<string, unknown>): { timeContext?: WorldTimeContext } {
  if (raw.timeContext === undefined) return {};
  return { timeContext: parseTimeContext(raw.timeContext) };
}

/** 校验 world.query 的结果（解码后的 camelCase 形式）。asOf 是否必需取决于卡片的 freshness，由调用方检查。 */
export function parseQueryResult(raw: unknown, expectedOperation: string): QueryResult {
  if (!isObj(raw) || !isStr(raw.operation) || !isObj(raw.data)) return bad('查询结果');
  if (raw.operation !== expectedOperation) bad('查询结果（操作与请求不一致）');
  if (raw.asOf !== undefined && !isStr(raw.asOf)) bad('查询结果（as_of）');
  if (typeof raw.truncated !== 'boolean') bad('查询结果（truncated）');
  return { ...raw, ...resultBasis(raw, raw.data.time_base), ...resultTimeContext(raw) } as unknown as QueryResult;
}

function parseObject(raw: unknown): WorldObject {
  if (!isObj(raw) || !isObj(raw.ref) || !isStr(raw.ref.type) || !isStr(raw.ref.id)) return bad('对象引用');
  if (!isObj(raw.state) || !isStr(raw.observedAt)) bad('对象状态');
  return raw as unknown as WorldObject;
}

export function parseObserveResult(raw: unknown): ObserveResult {
  if (!isObj(raw) || !Array.isArray(raw.objects) || !isStr(raw.asOf)) return bad('观测结果');
  if (!(raw.cursor === null || isStr(raw.cursor))) bad('观测游标');
  if (!CONSISTENCY.includes(raw.consistency as string)) bad('观测一致性');
  if (raw.clock !== undefined && !Number.isFinite(raw.clock)) bad('观测时钟');
  raw.objects.forEach(parseObject);
  return { ...raw, ...resultBasis(raw), ...resultTimeContext(raw) } as unknown as ObserveResult;
}

function parseEvent(raw: unknown): WorldEvent {
  if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.kind) || !isObj(raw.payload)) {
    return bad('事件');
  }
  // occurredAt / clock 均可省略；出现时类型必须正确
  if (raw.occurredAt !== undefined && !isStr(raw.occurredAt)) bad('事件时间');
  if (raw.clock !== undefined && !Number.isFinite(raw.clock)) bad('事件时钟');
  return raw as unknown as WorldEvent;
}

export function parseSubscribeResult(raw: unknown): SubscribeResult {
  if (!isObj(raw) || !Array.isArray(raw.events) || !isStr(raw.nextCursor)) return bad('事件页');
  raw.events.forEach(parseEvent);
  return { ...raw, ...resultBasis(raw), ...resultTimeContext(raw) } as unknown as SubscribeResult;
}
