/**
 * 给模型用的 world 工具：world_list / world_observe / world_poll。
 *
 * 全部只读。没有任何写入、推进、控制类工具（写入走第二阶段的"提案 → 人批准 → 执行"，不经模型直接调用）。
 * 结果统一为 `{ ok: true, ... }` 或 `{ ok: false, code, error }`，错误文案来自 WorldError（已脱敏）。
 */
import { type FunctionDeclaration, Type } from '@google/genai';
import { WorldError } from './errors.ts';
import { getWorldRegistry } from './config.ts';

export type WorldToolName = 'world_list' | 'world_observe' | 'world_poll';
export const WORLD_TOOL_NAMES: WorldToolName[] = ['world_list', 'world_observe', 'world_poll'];

/** 回给模型的结果体积上限：超出时丢弃多余条目并标记 truncated，避免一次读取撑爆上下文。 */
const MAX_RESULT_CHARS = 20_000;

export const WORLD_LIST_DECLARATION: FunctionDeclaration = {
  name: 'world_list',
  description:
    'List the external systems ("worlds") AgentPod is connected to, with each one\'s access level. Read-only. Call this first to get valid world_id values.',
  parameters: { type: Type.OBJECT, properties: {} },
};

export const WORLD_OBSERVE_DECLARATION: FunctionDeclaration = {
  name: 'world_observe',
  description:
    'Read the current state of objects (e.g. work orders) in one connected world. Read-only snapshot. The result includes a `cursor`: keep it and pass it to world_poll to read later events. Never invent object ids; list first, then fetch a single object by id.',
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
    'Read events that happened in a world after a cursor (from world_observe or a previous world_poll). Read-only. Each event has a stable id: treat an event with an id you have already seen as a duplicate. Save `next_cursor` for the next poll; an empty page still returns a cursor. If the code is CURSOR_EXPIRED, call world_observe again to get a fresh cursor.',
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

const clampInt = (v: unknown, def: number, max: number): number => {
  const n = typeof v === 'number' ? Math.trunc(v) : Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : def;
};

/** 执行一个 world 工具。永不抛异常：失败一律转成 ok:false。 */
export async function runWorldTool(name: WorldToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const reg = getWorldRegistry();
  try {
    if (name === 'world_list') {
      const worlds = await reg.list();
      return {
        ok: true,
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
    const worldId = String(args.world_id ?? '');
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
      return {
        ok: true,
        world_id: worldId,
        as_of: r.asOf,
        ...(r.clock !== undefined ? { clock: r.clock } : {}),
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
    if (truncated) {
      return { ok: true, world_id: worldId, count: kept.length, truncated: true, next_cursor: String(args.cursor), events: kept,
        note: '结果过长已截断；next_cursor 保持不变，请减小 limit 后重读，避免丢事件。' };
    }
    return { ok: true, world_id: worldId, count: kept.length, next_cursor: r.nextCursor, events: kept };
  } catch (e) {
    if (e instanceof WorldError) return { ok: false, code: e.code, error: e.message };
    return { ok: false, code: 'WORLD_UNAVAILABLE', error: '世界调用失败' };
  }
}
