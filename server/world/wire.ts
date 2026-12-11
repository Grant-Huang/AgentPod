/**
 * World Protocol v1 的线上格式（wire format）：AgentPod 与"世界服务"之间的 MCP 工具约定。
 * 规范全文见 docs/WORLD_PROTOCOL.md；这里只做常量、编码与解码。
 *
 * 要点：
 *  - 线上一律 snake_case（MCP / Rust 生态惯例）；AgentPod 内部类型是 camelCase，由本文件转换。
 *  - 转换只作用于协议自己的字段；`state`、`payload`、`parameters_schema` 是来源的业务内容，**原样透传，不改键名**。
 *  - 服务端回包的 `message` 一律不转发（可能含凭据或内部细节），只用错误码。
 */
import { WorldError, type WorldErrorCode } from './errors.ts';
import type { ObserveRequest, ObserveResult, SubscribeRequest, SubscribeResult, WorldCapabilities } from './types.ts';
import { parseCapabilities, parseObserveResult, parseSubscribeResult } from './validate.ts';

/** 本客户端支持的协议版本。服务端回包的 protocol_version 不在其中 → 拒收。 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [1];

/** 协议工具名。读三件是必选；写三件保留给第二阶段，服务端在非 writable 时不得暴露。 */
export const WORLD_PROTOCOL_TOOLS = {
  describe: 'world.describe',
  observe: 'world.observe',
  subscribe: 'world.subscribe',
  propose: 'world.propose',
  execute: 'world.execute',
  confirm: 'world.confirm',
} as const;

export const WORLD_WRITE_TOOLS: readonly string[] = [
  WORLD_PROTOCOL_TOOLS.propose,
  WORLD_PROTOCOL_TOOLS.execute,
  WORLD_PROTOCOL_TOOLS.confirm,
];

const ERROR_CODES: readonly WorldErrorCode[] = [
  'INVALID_ARGUMENT',
  'ACCESS_DENIED',
  'UNSUPPORTED_CAPABILITY',
  'CURSOR_EXPIRED',
  'WORLD_UNAVAILABLE',
  'INVALID_SOURCE_RESPONSE',
  'APPROVAL_INVALID',
  'PRECONDITION_FAILED',
  'IDEMPOTENCY_CONFLICT',
];

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (why: string): never => {
  throw new WorldError('INVALID_SOURCE_RESPONSE', `世界服务回包不符合协议：${why}`);
};

/** 去掉值为 undefined 的键，避免把"没有"写成显式的 undefined。 */
function compact<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/**
 * 校验回包信封：必须是对象；`ok:false` 按错误码转成 WorldError；成功回包必须带受支持的 protocol_version。
 */
export function unwrap(raw: unknown, tool: string): Record<string, any> {
  if (!isObj(raw)) return bad(`${tool} 返回不是对象`);
  if (raw.ok === false) {
    const code = ERROR_CODES.find((c) => c === raw.code);
    if (!code) return bad(`${tool} 返回了未知错误码`);
    // 不转发服务端的 message
    throw new WorldError(code, `世界服务拒绝请求（${code}）`);
  }
  if (raw.ok !== true) return bad(`${tool} 回包缺少 ok`);
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(raw.protocol_version)) {
    return bad(`协议版本 ${JSON.stringify(raw.protocol_version)} 不受支持（支持 ${SUPPORTED_PROTOCOL_VERSIONS.join(',')}）`);
  }
  return raw;
}

// ───────────────────────── 解码：线上 → 内部类型 ─────────────────────────

export function decodeDescribe(raw: unknown): WorldCapabilities {
  const r = unwrap(raw, WORLD_PROTOCOL_TOOLS.describe);
  const c = r.capabilities;
  if (!isObj(c)) return bad('describe 缺少 capabilities');
  return parseCapabilities({
    accessMode: c.access_mode,
    objectTypes: c.object_types,
    eventKinds: c.event_kinds,
    snapshotConsistency: c.snapshot_consistency,
    actions: Array.isArray(c.actions)
      ? c.actions.map((a: any) =>
          isObj(a)
            ? {
                actionType: a.action_type,
                targetTypes: a.target_types,
                parametersSchema: a.parameters_schema, // 来源的 JSON Schema，原样透传
                confirmation: a.confirmation,
              }
            : a,
        )
      : c.actions,
  });
}

export function decodeObserve(raw: unknown): ObserveResult {
  const r = unwrap(raw, WORLD_PROTOCOL_TOOLS.observe);
  if (!Array.isArray(r.objects)) return bad('observe 缺少 objects');
  return parseObserveResult(
    compact({
      objects: r.objects.map((o: any) =>
        isObj(o)
          ? compact({
              ref: o.ref,
              state: o.state, // 业务内容，原样透传
              observedAt: o.observed_at,
              objectVersion: o.object_version,
              source: o.source,
            })
          : o,
      ),
      asOf: r.as_of,
      cursor: r.cursor === undefined ? null : r.cursor,
      consistency: r.consistency,
      clock: r.clock,
    }),
  );
}

export function decodeSubscribe(raw: unknown): SubscribeResult {
  const r = unwrap(raw, WORLD_PROTOCOL_TOOLS.subscribe);
  if (!Array.isArray(r.events)) return bad('subscribe 缺少 events');
  return parseSubscribeResult({
    events: r.events.map((e: any) =>
      isObj(e)
        ? compact({
            id: e.id,
            kind: e.kind,
            subject: e.subject,
            occurredAt: e.occurred_at,
            clock: e.clock,
            payload: e.payload, // 业务内容，原样透传
          })
        : e,
    ),
    nextCursor: r.next_cursor,
  });
}

// ───────────────────────── 编码：内部类型 → 线上 ─────────────────────────

export const encodeObserve = (req: ObserveRequest): Record<string, unknown> =>
  compact({ selection: req.selection, limit: req.limit });

export const encodeSubscribe = (req: SubscribeRequest): Record<string, unknown> =>
  compact({ cursor: req.cursor, limit: req.limit });
