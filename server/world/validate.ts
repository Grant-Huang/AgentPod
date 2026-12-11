/**
 * 来源返回内容的结构校验。
 * 不符合契约一律抛 INVALID_SOURCE_RESPONSE，不猜、不补默认值（避免把坏数据当真）。
 */
import { WorldError } from './errors.ts';
import type { ObserveResult, SubscribeResult, WorldCapabilities, WorldEvent, WorldObject } from './types.ts';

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
  return raw as unknown as WorldCapabilities;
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
