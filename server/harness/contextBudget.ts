import type { GatewayTurnMessage } from '../gateway.ts';

type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

// Only project the request copy. Never shorten call IDs, source envelopes or evidence ledgers.
function preview(value: unknown, limit: number, depth = 0): unknown {
  if (depth > 16) return { omitted: true };
  if (Array.isArray(value)) {
    if (value.length > limit) {
      return { total: value.length, partial: true,
        first: value.slice(0, limit - 1).map(v => preview(v, limit, depth + 1)),
        last: preview(value.at(-1), limit, depth + 1) };
    }
    return value.map(v => preview(v, limit, depth + 1));
  }
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, preview(v, limit, depth + 1)]));
  return value;
}

function project(messages: GatewayTurnMessage[], tight: boolean) {
  let latest = messages.length - 1;
  while (latest >= 0 && !messages[latest].assistantToolCalls?.length) latest--;
  return messages.map((m, index) => {
    const r = m.toolResult;
    if (m.role !== 'tool' || !object(r) || r.ok === false) return m;
    const old = index < latest;
    if (m.toolName === 'world_describe' && Array.isArray(r.operations) && r.operations.every(object)
        && r.operations.length > 1 && JSON.stringify(r.operations).length > 3000) {
      const operations = r.operations.map(({id, label, kind, status, capability}) =>
        old ? {id, status} : {id, label, kind, status, capability});
      return {...m, toolResult: {...r, operations, context_note: '仅操作索引，参数和限制请按 operation_id 查看详情。'}};
    }
    const key = m.toolName === 'run_sql' ? 'rows' : m.toolName === 'world_observe' ? 'objects' : 'data';
    if (!object(r[key]) && !Array.isArray(r[key])) return m;
    const raw = JSON.stringify(r[key]);
    if (raw.length <= (tight ? 1200 : old ? 3000 : 6000)) return m;
    const reduced = preview(r[key], tight || old ? 2 : 5);
    if (JSON.stringify(reduced).length + 150 >= raw.length) return m;
    return {...m, toolResult: {...r, [key]: reduced, context_partial: true,
      context_note: '长数组仅展示首尾样本，total 为本次返回条数。不可据样本推断整体、重算统计或绘制完整序列；缺少证据请说明。'}};
  });
}

// Conservative estimate for mixed Chinese and JSON. Actual provider usage remains authoritative.
function estimate(text: string) {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++;
  return Math.ceil(ascii * 0.4 + (text.length - ascii) * 1.25);
}

export function planContext(messages: GatewayTurnMessage[], system: string, declarations: unknown[],
  remaining: number, reserveAnswer: boolean) {
  const base = estimate(system) + estimate(JSON.stringify(declarations)) + 128 + messages.length * 12;
  for (const tight of [false, true]) {
    const projected = project(messages, tight);
    const input = base + estimate(JSON.stringify(projected));
    const reserve = reserveAnswer ? Math.max(4096, input + 2048) : 0;
    const available = Math.floor(remaining - input - reserve);
    if (available >= 1024) return {
      messages: projected, input, maxOutputTokens: Math.min(available, 8192),
      compacted: projected.filter((m,i) => m !== messages[i]).length,
    };
  }
  return undefined;
}
