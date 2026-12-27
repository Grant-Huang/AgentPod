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
import type { ObserveRequest, ObserveResult, QueryRequest, QueryResult, SubscribeRequest, SubscribeResult, WorldCapabilities } from './types.ts';
import { decodeEvidenceSupport, decodePack, decodePage, type EvidencePack, type EvidencePage, type EvidenceRequestItem } from './evidence.ts';
import { parseCapabilities, parseObserveResult, parseQueryResult, parseSubscribeResult } from './validate.ts';

/** 本客户端支持的协议版本。服务端回包的 protocol_version 不在其中 → 拒收。 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [1];

/** 协议工具名。读三件是必选；写三件保留给第二阶段，服务端在非 writable 时不得暴露。 */
export const WORLD_PROTOCOL_TOOLS = {
  describe: 'world.describe',
  observe: 'world.observe',
  subscribe: 'world.subscribe',
  /** v1.2：命名的只读查询（只有卡片里声明了 query 操作的世界才有） */
  query: 'world.query',
  propose: 'world.propose',
  execute: 'world.execute',
  confirm: 'world.confirm',
} as const;

/** 证据包工具（docs/EVIDENCE_PACK.md）：只有卡片声明了 evidence 的世界才允许出现。 */
export const WORLD_EVIDENCE_TOOLS = { prepare: 'world.prepare_evidence', read: 'world.read_evidence' } as const;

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
  'NOT_VISIBLE',
  'EVIDENCE_EXPIRED',
  'EVIDENCE_LIMIT',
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
    if (tool === WORLD_PROTOCOL_TOOLS.query && raw.code === 'INVALID_CURSOR') {
      throw new WorldError('INVALID_CURSOR', '分页游标已失效，请丢弃已读分页并从第一页重新读取');
    }
    if (!code) return bad(`${tool} 返回了未知错误码`);
    // 不转发服务端的 message
    throw new WorldError(code, `世界服务拒绝请求（${code}）`, undefined, typeof raw.field === 'string' ? raw.field : undefined);
  }
  if (raw.ok !== true) return bad(`${tool} 回包缺少 ok`);
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(raw.protocol_version)) {
    return bad(`协议版本 ${JSON.stringify(raw.protocol_version)} 不受支持（支持 ${SUPPORTED_PROTOCOL_VERSIONS.join(',')}）`);
  }
  return raw;
}

// ───────────────────────── 解码：线上 → 内部类型 ─────────────────────────

const arr = <T,>(v: unknown, f: (x: any) => T): T[] | unknown => (Array.isArray(v) ? v.map((x) => (isObj(x) ? f(x) : x)) : v);

/**
 * 解码 v1.1 能力卡片（snake_case → camelCase）。
 * 没有 card_version → 基础卡片（返回 undefined）；版本不是 "1.1" 或 "1.2"（比如将来的 1.3）→ 忽略新卡片，按基础卡片处理，保持向前兼容。
 * 只做改名，不做校验（校验在 parseCard，失败会拒收整个 describe）。
 */
function decodeCard(c: Record<string, unknown>): Record<string, unknown> | undefined {
  // 1.1 与 1.2 结构相同（1.2 只多一种操作类型 query）；其他版本（包括将来的）按基础卡片处理
  if (c.card_version !== '1.1' && c.card_version !== '1.2') return undefined;
  const src: any = c.source;
  const dom: any = c.domain;
  const evidence = c.card_version === '1.2' ? decodeEvidenceSupport(c) : undefined;
  return {
    ...(evidence ? { evidence } : {}),
    cardVersion: c.card_version,
    cardRevision: c.card_revision,
    domain: isObj(dom) ? { id: dom.id, label: dom.label } : dom,
    source: isObj(src)
      ? compact({ system: src.system, label: src.label, instance: src.instance, version: src.version, mappingVersion: src.mapping_version })
      : src,
    identifiers: arr(c.identifiers ?? [], (i) => ({ kind: i.kind, label: i.label, objectTypes: i.object_types, field: i.field })),
    operations: arr(c.operations ?? [], (o) =>
      compact({
        id: o.id, label: o.label, capability: o.capability, kind: o.kind,
        objectType: o.object_type, mode: o.mode, eventKinds: o.event_kinds,
        status: o.status, reason: o.reason, maturity: o.maturity,
        tool: o.tool,
        produces: o.produces,
        parameters: arr(o.parameters, (p) => compact({
          name: p.name, type: p.type, required: p.required, enum: p.enum, maxLength: p.max_length, minValue: p.min_value, maxValue: p.max_value, description: p.description,
          from: isObj(p.from) ? { operation: p.from.operation, field: p.from.field } : p.from,
        })),
        fields: arr(o.fields, (f) => compact({
          name: f.name, type: f.type, unit: f.unit, meaning: f.meaning,
          nullable: f.nullable, nullMeans: f.null_means, identifierKind: f.identifier_kind,
        })),
        scope: isObj(o.scope)
          ? compact({ limits: arr((o.scope as any).limits, (l) => compact({ dimension: l.dimension, value: l.value, enforcement: l.enforcement })) })
          : o.scope,
        freshness: isObj(o.freshness) ? compact({ mode: (o.freshness as any).mode, maxAgeSeconds: (o.freshness as any).max_age_seconds }) : o.freshness,
      }),
    ),
  };
}

/** 解码 capabilities.binding（线上 snake_case → 内部 camelCase）；缺省不补。 */
function decodeBinding(raw: unknown): unknown {
  if (!isObj(raw)) return raw;
  const tb = raw.time_basis;
  return {
    id: raw.id,
    access: raw.access,
    timeBasis: isObj(tb)
      ? { mode: tb.mode, ...(tb.as_of !== undefined ? { asOf: tb.as_of } : {}) }
      : tb,
  };
}

/** ignoreCard：只给一致性检查用——卡片坏了也要能读出基础能力，好让 C10 单独报告卡片问题。 */
export function decodeDescribe(raw: unknown, opts?: { ignoreCard?: boolean }): WorldCapabilities {
  const r = unwrap(raw, WORLD_PROTOCOL_TOOLS.describe);
  const c = r.capabilities;
  if (!isObj(c)) return bad('describe 缺少 capabilities');
  const card = opts?.ignoreCard ? undefined : decodeCard(c);
  return parseCapabilities({
    ...(card ? { card } : {}),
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
    ...(c.binding !== undefined ? { binding: decodeBinding(c.binding) } : {}),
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
      truncated: r.truncated,
      timeBase: r.time_base,
      ...(r.time_context !== undefined ? { timeContext: r.time_context } : {}),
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
    ...(r.truncated !== undefined ? { truncated: r.truncated } : {}),
    ...(r.time_base !== undefined ? { timeBase: r.time_base } : {}),
    ...(r.time_context !== undefined ? { timeContext: r.time_context } : {}),
  });
}

/**
 * 解码 world.query 的回包。as_of 缺省时 asOf 为 undefined；truncated 缺省按 false（协议里它是可省的）。
 * data 的键名原样透传。expectedOperation 用来拒收"答非所问"的回包。
 */
export function decodeQuery(raw: unknown, expectedOperation: string): QueryResult {
  const r = unwrap(raw, WORLD_PROTOCOL_TOOLS.query);
  return parseQueryResult(
    compact({
      timeBase: r.time_base,
      operation: r.operation,
      data: r.data,
      asOf: r.as_of,
      truncated: r.truncated === undefined ? false : r.truncated,
      ...(r.time_context !== undefined ? { timeContext: r.time_context } : {}),
    }),
    expectedOperation,
  );
}

// ───────────────────────── 编码：内部类型 → 线上 ─────────────────────────

export const encodeObserve = (req: ObserveRequest): Record<string, unknown> =>
  compact({ selection: req.selection, limit: req.limit });

export const encodeSubscribe = (req: SubscribeRequest): Record<string, unknown> =>
  compact({ cursor: req.cursor, limit: req.limit });

/** arguments 里的键名是卡片声明的参数名，原样发送，不做 camel/snake 转换。 */
export const encodeQuery = (req: QueryRequest): Record<string, unknown> => ({ operation: req.operation, arguments: req.arguments });

export interface EvidenceReadRequest {
  packId: string;
  evidenceId: string;
  path?: string;
  offset?: number;
  limit?: number;
}

export const encodePrepareEvidence = (items: EvidenceRequestItem[]): Record<string, unknown> =>
  ({ items: items.map(({ key, operation, arguments: args }) => ({ key, operation, arguments: args })) });

export const encodeReadEvidence = (req: EvidenceReadRequest): Record<string, unknown> =>
  compact({ pack_id: req.packId, evidence_id: req.evidenceId, path: req.path, offset: req.offset, limit: req.limit });

export const decodePrepareEvidence = (raw: unknown, items: EvidenceRequestItem[]): EvidencePack =>
  decodePack(unwrap(raw, WORLD_EVIDENCE_TOOLS.prepare), items.map((x) => x.key));

export const decodeReadEvidence = (raw: unknown, req: EvidenceReadRequest): EvidencePage =>
  decodePage(unwrap(raw, WORLD_EVIDENCE_TOOLS.read), req);
