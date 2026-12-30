import type { ContextEstimate } from '../../src/shared/types.ts';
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
    if (old && m.toolName === 'world_list' && Array.isArray(r.matched_cards) &&
        messages.slice(index+1).some(next => next.toolName === 'world_query' && object(next.toolResult) && next.toolResult.ok)) {
      return {...m,toolResult:{...r,matched_cards:undefined,hint:'查询已执行，其他操作详情按需查卡。'}};
    }
    if (m.toolName === 'world_describe' && Array.isArray(r.operations) && r.operations.every(object)
        && r.operations.length > 1 && JSON.stringify(r.operations).length > 3000) {
      const operations = r.operations.map(({id, label, kind, status, capability, parameters, required_values_from}) => {
        if (old) return {id, status};
        // 必填参数和取值来源留在索引里：少了它们，模型会先空参数试一次，白耗一步
        const required = Array.isArray(parameters) ? parameters.filter(p => object(p) && p.required).map(p => (p as Fields).name) : [];
        return {id, label, kind, status, capability, ...(required.length ? {required} : {}), ...(required_values_from ? {required_values_from} : {})};
      });
      return {...m, toolResult: {...r, operations, context_note: '仅操作索引，参数和限制请按 operation_id 查看详情。'}};
    }
    const key = m.toolName === 'run_sql' ? 'rows' : m.toolName === 'world_observe' ? 'objects' : 'data';
    if (!object(r[key]) && !Array.isArray(r[key])) return m;
    const raw = JSON.stringify(r[key]);
    if (raw.length <= (tight ? 1200 : old ? 3000 : 6000)) return m;
    const reduced = preview(r[key], tight || old ? 2 : 5);
    // Preserve computed statistics and anomaly indices when trimming unrelated arrays.
    if (r.series_summary && object(reduced) && object(r[key])) {
      const src = r[key];
      if (object(src.chart) && object(reduced.chart)) reduced.chart.points = src.chart.points;
      else reduced.points = src.points;
    }
    if (JSON.stringify(reduced).length + 150 >= raw.length) return m;
    return {...m, toolResult: {...r, [key]: reduced, context_partial: true,
      context_note: (r.series_summary ? '系列摘要基于裁剪前返回点列。其他' : '') + '长数组仅展示首尾样本，total 为本次返回条数。不可据样本推断整体、重算统计或绘制完整序列；缺少证据请说明。'}};
  });
}

// Conservative estimate for mixed Chinese and JSON. Actual provider usage remains authoritative.
export function estimate(text: string) {
  let ascii = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++;
  return Math.ceil(ascii * 0.4 + (text.length - ascii) * 1.25);
}

// Keep a safety margin above the last measured input. Never extrapolate across models.
export function inputFactor(observed: number, predicted: number) {
  if (!(observed > 0 && predicted > 0)) return 1;
  return Math.max(0.9, Math.min(1.5, 1.15 * observed / predicted));
}

export function planContext(messages: GatewayTurnMessage[], system: string, declarations: unknown[],
  remaining: number, reserveAnswer: boolean,
  summary?: {systemInstruction: string; messages: GatewayTurnMessage[]},
  report?: (e: ContextEstimate) => void, factor = 1) {
  const systemTokens = estimate(system);
  const tools = estimate(JSON.stringify(declarations));
  for (const tight of [false, true]) {
    const projected = project(messages, tight);
    const messageCost = 128 + messages.length * 12 + estimate(JSON.stringify(projected));
    const input = Math.ceil((systemTokens + tools + messageCost) * factor);
    // Estimate the actual no-tools synthesis request, including its own prompt.
    const finalInput = !reserveAnswer ? 0 : summary
      ? estimate(summary.systemInstruction) + estimate(JSON.stringify(project(summary.messages, tight)))
        + 128 + summary.messages.length * 12
      : input;
    const reserve = reserveAnswer ? Math.max(4096, Math.ceil(finalInput * Math.max(1,factor)) + 2048) : 0;
    const available = Math.floor(remaining - input - reserve);
    const compacted = projected.filter((m,i) => m !== messages[i]).length;
    const cost = {factor, system:systemTokens, tools, messages:messageCost, remaining, reserve, compacted, gate:available < 1024};
    report?.(cost);
    if (!cost.gate) return {
      messages: projected, input, maxOutputTokens: Math.min(available, 8192), compacted, estimate:cost,
    };
  }
  return undefined;
}
