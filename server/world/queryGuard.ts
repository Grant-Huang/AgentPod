/**
 * query 调用的客户端侧检查（docs/WORLD_CARD_V1_2.md §4.3、§5）：
 *  - 参数逐项按卡片声明校验：没声明的一律拒绝，类型、必填、枚举、长度都要符合；
 *  - 引用型参数（带 from）的值必须是**本会话内**某次 query 真的返回过的值——不让模型编造引用；
 *  - 结果里被别的操作引用的字段，登记进"引用记录"，供后续调用核对。
 *
 * 这些检查都在发出请求**之前**完成，被拒绝的调用不会碰后端。服务端仍是最终裁决（越权/不存在 → NOT_VISIBLE）。
 * 报错信息不回显模型传来的值（长度未知、可能含不该扩散的内容），只指出是哪个参数、哪里不对。
 */
import { WorldError } from './errors.ts';
import type { CardOperation, WorldCard } from './types.ts';
import { DEFAULT_QUERY_MAX_LENGTH } from './validate.ts';

/** 每个（世界，来源纪元，操作，字段）最多记多少个引用值；超出时丢弃最早的 */
export const MAX_REFERENCES_PER_FIELD = 1000;

export function isQueryStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64 &&
    Array.from(value).every(item => typeof item === 'string' && item.length <= DEFAULT_QUERY_MAX_LENGTH);
}
/** 单个引用值的长度上限（与 string 参数的最大 max_length 一致） */
const MAX_REFERENCE_LENGTH = 4096;

type Scalar = string | number | boolean;

const refusal = (why: string): never => {
  throw new WorldError('INVALID_ARGUMENT', why);
};

/**
 * 引用记录：一个会话（一次对话/一次运行）一份，不跨会话、不落盘。
 * key 里带"来源纪元"，所以来源系统换了，旧引用自动失效。
 */
export class ReferenceLedger {
  private readonly sets = new Map<string, Set<string>>();

  static key(worldId: string, epoch: string, operation: string, field: string): string {
    return JSON.stringify([worldId, epoch, operation, field]);
  }

  add(key: string, value: string): void {
    let set = this.sets.get(key);
    if (!set) this.sets.set(key, (set = new Set()));
    set.delete(value); // 重新插入以刷新顺序
    set.add(value);
    if (set.size > MAX_REFERENCES_PER_FIELD) set.delete(set.values().next().value as string);
  }

  has(key: string, value: string): boolean {
    return this.sets.get(key)?.has(value) ?? false;
  }

  /** 记录的引用值总数（测试和诊断用） */
  size(): number {
    let n = 0;
    for (const s of this.sets.values()) n += s.size;
    return n;
  }
}

/** 数值参数的边界检查：卡片声明了 min_value / max_value 才查；说明里写出边界，让调用方能自己改正。 */
function checkBounds(p: { name: string; minValue?: number; maxValue?: number }, v: number): void {
  if (p.maxValue !== undefined && v > p.maxValue) refusal(`参数「${p.name}」超出上限 ${p.maxValue}`);
  if (p.minValue !== undefined && v < p.minValue) refusal(`参数「${p.name}」低于下限 ${p.minValue}`);
}

/**
 * 来源拒绝某个参数时的说明，让调用方能改正。只认卡片声明过的参数名，说明也取自卡片，不转发来源的文字。
 */
export function rejectedParameter(op: CardOperation, field: string | undefined): string | undefined {
  const p = op.parameters?.find((x) => x.name === field);
  return p && `来源不接受参数「${p.name}」的取值${p.description ? '。' + p.description : ''}`;
}

/**
 * 按卡片声明校验一次 query 的参数，返回只含声明过的参数的副本。
 * epoch / worldId 用来核对引用型参数是否来自本会话、本来源。
 */
export function validateQueryArguments(
  op: CardOperation,
  args: unknown,
  ctx: { worldId: string; epoch: string; refs: ReferenceLedger },
): Record<string, Scalar | string[]> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return refusal('arguments 必须是对象');
  const given = args as Record<string, unknown>;
  const params = op.parameters ?? [];
  const declared = new Set(params.map((p) => p.name));
  for (const k of Object.keys(given)) {
    // 键名来自模型，不回显；只列卡片声明过的参数名（来自服务端卡片，名字格式已校验），让模型能自己改正
    if (!declared.has(k)) return refusal(`有未声明的参数；这项操作只接受：${[...declared].join('、') || '（无参数）'}`);
  }
  // 一次列全：逐个报会让模型每补一个参数就多耗一步
  const missing = params.filter((p) => p.required && given[p.name] === undefined).map((p) => `「${p.name}」`);
  if (missing.length) refusal(`缺少必填参数${missing.join('、')}`);
  const out: Record<string, Scalar | string[]> = {};
  for (const p of params) {
    const v = given[p.name];
    if (v === undefined) continue;
    switch (p.type) {
      case 'string':
        if (typeof v !== 'string') refusal(`参数「${p.name}」必须是字符串`);
        // 必填编号只有空白时没有意义，不发给来源（#193）；提示词不回显原值
        if (p.required && !(v as string).trim()) refusal(`必填参数「${p.name}」不能为空`);
        if ((v as string).length > (p.maxLength ?? DEFAULT_QUERY_MAX_LENGTH)) refusal(`参数「${p.name}」过长`);
        break;
      case 'integer':
        if (!Number.isSafeInteger(v)) refusal(`参数「${p.name}」必须是整数`);
        checkBounds(p, v as number);
        break;
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) refusal(`参数「${p.name}」必须是有限的数字`);
        checkBounds(p, v as number);
        break;
      case 'array':
        if (!isQueryStringArray(v)) {
          return refusal(`参数「${p.name}」必须是最多 64 项的短字符串数组`);
        }
        out[p.name] = [...v];
        continue;
      case 'boolean':
        if (typeof v !== 'boolean') refusal(`参数「${p.name}」必须是布尔值`);
        break;
    }
    if (p.enum && !p.enum.includes(v as Scalar)) refusal(`参数「${p.name}」的取值不在允许的范围内`);
    if (p.from) {
      const key = ReferenceLedger.key(ctx.worldId, ctx.epoch, p.from.operation, p.from.field);
      // 值必须是本会话里这个（世界、来源、操作、字段）真的返回过的
      if (!ctx.refs.has(key, v as string)) refusal(`参数「${p.name}」必须取自「${p.from.operation}」本会话返回的结果，不能自己编造`);
    }
    out[p.name] = v as Scalar;
  }
  return out;
}

/** 沿点号路径取值：途中遇到数组就对每个元素继续往下取；终点是字符串或字符串数组时返回其中的字符串。 */
export function pickStrings(data: unknown, path: string): string[] {
  let cur: unknown[] = [data];
  for (const seg of path.split('.')) {
    const next: unknown[] = [];
    for (const c of cur) {
      if (Array.isArray(c)) next.push(...c.map((x) => (typeof x === 'object' && x !== null ? (x as Record<string, unknown>)[seg] : undefined)));
      else if (typeof c === 'object' && c !== null && Object.prototype.hasOwnProperty.call(c, seg)) next.push((c as Record<string, unknown>)[seg]);
    }
    cur = next;
    if (cur.length > MAX_REFERENCES_PER_FIELD * 4) cur = cur.slice(0, MAX_REFERENCES_PER_FIELD * 4);
  }
  const out: string[] = [];
  for (const c of cur) {
    for (const x of Array.isArray(c) ? c : [c]) {
      if (typeof x === 'string' && x.length > 0 && x.length <= MAX_REFERENCE_LENGTH) out.push(x);
    }
  }
  return out.slice(0, MAX_REFERENCES_PER_FIELD);
}

/**
 * 一次 query 成功之后，把"被别的操作用 from 引用"的字段的值登记进引用记录。
 * 只登记卡片里确实有人引用的（操作，字段）——其余返回值不进记录，避免记录无限膨胀。
 */
export function recordReferences(
  card: WorldCard,
  op: CardOperation,
  data: Record<string, unknown>,
  ctx: { worldId: string; epoch: string; refs: ReferenceLedger },
): void {
  const targeted = new Set<string>();
  for (const o of card.operations) {
    for (const p of o.parameters ?? []) if (p.from && p.from.operation === op.id) targeted.add(p.from.field);
  }
  for (const field of targeted) {
    const key = ReferenceLedger.key(ctx.worldId, ctx.epoch, op.id, field);
    for (const v of pickStrings(data, field)) ctx.refs.add(key, v);
  }
}
