/**
 * 来源返回内容的结构校验。
 * 不符合契约一律抛 INVALID_SOURCE_RESPONSE，不猜、不补默认值（避免把坏数据当真）。
 */
import { WorldError } from './errors.ts';
import type { ObserveResult, SubscribeResult, WorldCapabilities, WorldCard, WorldEvent, WorldObject } from './types.ts';

const MODES = ['read_only', 'evented', 'writable'];
const CONSISTENCY = ['consistent', 'per_source'];

const bad = (what: string): never => {
  throw new WorldError('INVALID_SOURCE_RESPONSE', `来源返回的${what}不符合契约`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function parseCapabilities(raw: unknown): WorldCapabilities {
  if (!isObj(raw)) return bad('能力声明');
  if (!MODES.includes(raw.accessMode as string)) bad('能力声明（accessMode）');
  if (!isStrArr(raw.objectTypes) || !isStrArr(raw.eventKinds)) bad('能力声明（类型列表）');
  if (!CONSISTENCY.includes(raw.snapshotConsistency as string)) bad('能力声明（一致性）');
  if (!Array.isArray(raw.actions)) bad('能力声明（动作）');
  // 用校验后的卡片替换原卡片：未知类型的操作在这里被剔除（见 parseCard）
  if (raw.card !== undefined) return { ...raw, card: parseCard(raw.card) } as unknown as WorldCapabilities;
  return raw as unknown as WorldCapabilities;
}

// ───────────────────────── 能力卡片 v1.1 ─────────────────────────

/** 卡片体积上限：超出直接拒收，不静默截断（避免模型看到被改过的卡片）。 */
export const CARD_LIMITS = { operations: 200, fieldsPerOperation: 100, chars: 200_000 } as const;

const OP_KINDS = ['observe', 'subscribe', 'write'];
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
    const shown = ignored.slice(0, 10).map((o) => `${o.id}（${o.kind.slice(0, 40)}）`).join('、');
    out.push(`忽略了 ${ignored.length} 项未知类型的操作：${shown}${ignored.length > 10 ? ' 等' : ''}`);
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
  if (!isObj(raw) || raw.cardVersion !== '1.1') return bad(`${what}（版本）`);
  if (!isStr(raw.cardRevision)) bad(`${what}（revision）`);
  if (JSON.stringify(raw).length > CARD_LIMITS.chars) bad(`${what}（体积超限）`);

  const d = raw.domain;
  if (!isObj(d) || !isStr(d.id) || !isStr(d.label)) bad(`${what}（domain）`);
  const src = raw.source;
  if (!isObj(src) || !isStr(src.system) || !isStr(src.label) || !isStr(src.version) || !isStr(src.mappingVersion)) bad(`${what}（source）`);
  if (isObj(src) && src.instance !== undefined && !isStr(src.instance)) bad(`${what}（source.instance）`);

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
  const ignored: Array<{ id: string; kind: string }> = [];
  for (const op of raw.operations as unknown[]) {
    if (!isObj(op) || !isStr(op.id) || !OP_ID_RE.test(op.id) || !isStr(op.label) || !isStr(op.capability)) bad(`${what}（操作）`);
    const o = op as Record<string, unknown>;
    if (ids.has(o.id as string)) bad(`${what}（操作标识重复）`);
    ids.add(o.id as string);
    // 未知类型：忽略并记警告。status 等字段属于该类型自己的约定，客户端不认识，不检查
    if (isStr(o.kind) && !OP_KINDS.includes(o.kind)) {
      ignored.push({ id: o.id as string, kind: o.kind });
      continue;
    }
    if (!OP_KINDS.includes(o.kind as string) || !OP_STATUS.includes(o.status as string)) bad(`${what}（操作类型或状态）`);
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
      for (const l of (sc as Record<string, unknown>).limits as unknown[]) {
        if (!isObj(l) || !isStr(l.dimension) || !ENFORCEMENT.includes(l.enforcement as string)) bad(`${what}（范围限制）`);
      }
    }
    if (o.freshness !== undefined && (!isObj(o.freshness) || !FRESHNESS.includes(o.freshness.mode as string))) bad(`${what}（freshness）`);
    kept.push(op);
  }
  return { ...raw, operations: kept, ...(ignored.length ? { ignoredOperations: ignored } : {}) } as unknown as WorldCard;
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
  raw.objects.forEach(parseObject);
  return raw as unknown as ObserveResult;
}

function parseEvent(raw: unknown): WorldEvent {
  if (!isObj(raw) || !isStr(raw.id) || !isStr(raw.kind) || !isObj(raw.payload)) {
    return bad('事件');
  }
  // occurredAt / clock 均可省略；出现时类型必须正确
  if (raw.occurredAt !== undefined && !isStr(raw.occurredAt)) bad('事件时间');
  if (raw.clock !== undefined && typeof raw.clock !== 'number') bad('事件时钟');
  return raw as unknown as WorldEvent;
}

export function parseSubscribeResult(raw: unknown): SubscribeResult {
  if (!isObj(raw) || !Array.isArray(raw.events) || !isStr(raw.nextCursor)) return bad('事件页');
  raw.events.forEach(parseEvent);
  return raw as unknown as SubscribeResult;
}
