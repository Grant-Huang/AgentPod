/**
 * World Client 公共类型。
 *
 * 设计原则（详见 docs/WORLD_ADAPTER.md）：
 *  - "世界"= 任何一个外部系统（MES、ERP、工单、监控、仿真……）。AgentPod 只通过本契约读它，
 *    **不区分、也不关心**对方是仿真系统还是真实系统；这类标注（如有）由后端放进对象 state 原样透传。
 *  - 读（Observe / Subscribe）与写（Propose / Execute / Confirm）严格分层：能力分档 accessMode 决定能做什么。
 *  - 游标、版本对客户端都是不透明字符串，客户端只存、只传，不解析。
 */

/** 对象引用：类型 + 世界内 ID。 */
import type { EvidenceSupport } from './evidence.ts';

export interface ObjectRef {
  type: string;
  id: string;
}

/**
 * 接入程度（能力上限，逐档向上包含）：
 *  - read_only ：只能 Observe（按需读取快照）
 *  - evented   ：在只读之上可 Subscribe（事件续读）
 *  - writable  ：在事件之上可 Propose → 人工批准 → Execute → Confirm
 * 由后端 / 站点配置声明，客户端（含模型）不得自行声明。
 */
export type AccessMode = 'read_only' | 'evented' | 'writable';

/** 档位高低，用于"至少达到某档"的判断。 */
export const ACCESS_RANK: Record<AccessMode, number> = { read_only: 0, evented: 1, writable: 2 };

/** 快照一致性：consistent=快照与游标同一边界；per_source=各来源各自水位，断点后需重读。 */
export type SnapshotConsistency = 'consistent' | 'per_source';

/** 动作能力声明（仅 writable 世界有；第二阶段使用）。 */
export interface ActionSpec {
  /** 动作类型，如 create_maintenance_order */
  actionType: string;
  /** 可作用的对象类型 */
  targetTypes: string[];
  /** 参数的 JSON Schema（给模型与审批界面用） */
  parametersSchema: Record<string, unknown>;
  /** 完成条件的白话描述，如"按业务单号回查到工单" */
  confirmation: string;
}

// ───────────────────── 能力卡片 v1.1（docs/WORLD_CARD_V1_1.md） ─────────────────────

export type OperationKind = 'observe' | 'subscribe' | 'write' | 'query';

/** query 参数的类型：第一版只有标量（docs/WORLD_CARD_V1_2.md §4.1）；日期窗口等待定。 */
export type QueryParamType = 'string' | 'integer' | 'number' | 'boolean' | 'array';

/**
 * query 操作的一个参数。故意不用完整的 JSON Schema：没有 $ref、没有正则、没有嵌套对象，
 * 这样 AgentPod 能在发出前逐项校验，也不会被构造的输入拖垮。
 */
export interface QueryParameter {
  name: string;
  type: QueryParamType;
  required?: boolean;
  /** 取值白名单 */
  enum?: Array<string | number | boolean>;
  /** string 的最大长度（1～4096）；卡片没写时按 DEFAULT_QUERY_MAX_LENGTH 处理 */
  maxLength?: number;
  /** integer / number 的下限（含）与上限（含）；卡片没写就不做边界检查（#142） */
  minValue?: number;
  maxValue?: number;
  description?: string;
  /**
   * 引用型参数：值必须取自 operation 操作返回结果里的 field 字段（本会话内）。
   * 用来防止模型编造引用（§4.3）。
   */
  from?: { operation: string; field: string };
}
/** enabled 可用；not_connected 来源没有该能力（客户端预拦截）；source_unavailable 描述时刻来源读不到（不预拦截，由服务端实时判断）。 */
export type OperationStatus = 'enabled' | 'not_connected' | 'source_unavailable';
export type OperationMaturity = 'verified' | 'prototype' | 'unknown';
export type ScopeEnforcement = 'source' | 'binding' | 'unverified';

/** 本世界所属的业务域。 */
export interface CardDomain {
  id: string;
  label: string;
}

/** 本世界当前的权威来源。version / mappingVersion 只用于相等比较和展示，不解析。 */
export interface CardSource {
  system: string;
  label: string;
  /** 同一系统的多个实例的人读别名（可选） */
  instance?: string;
  version: string;
  mappingVersion: string;
}

/** 可用于跨世界对账的标识符：kind 相同且值精确相等才算同一业务实体。 */
export interface CardIdentifier {
  kind: string;
  label: string;
  objectTypes: string[];
  field: string;
}

export interface CardField {
  name: string;
  type: string;
  unit?: string;
  /** 业务含义；同名异义的字段必须在这里写清 */
  meaning: string;
  nullable?: boolean;
  /** null 的含义；约定 null 表示缺少证据，不表示零 */
  nullMeans?: string;
  identifierKind?: string;
}

export interface ScopeLimit {
  dimension: string;
  value?: string;
  enforcement: ScopeEnforcement;
}

export interface CardOperation {
  id: string;
  label: string;
  capability: string;
  kind: OperationKind;
  /** kind=observe 时作用的对象类型 */
  objectType?: string;
  /** kind=observe 时的取法：get（带 id）/ list（不带 id） */
  mode?: 'get' | 'list';
  /** kind=subscribe 时可订阅的事件种类 */
  eventKinds?: string[];
  status: OperationStatus;
  reason?: string;
  maturity?: OperationMaturity;
  fields?: CardField[];
  scope?: { limits: ScopeLimit[] };
  freshness?: { mode: 'live' | 'snapshot' | 'periodic'; maxAgeSeconds?: number };
  /** kind=query：这项操作对应的普通 MCP 工具名（双入口，见 v1.2 §4.4）；AgentPod 自己不调它 */
  tool?: string;
  /** kind=query：参数清单；没有声明的参数一律不接受 */
  parameters?: QueryParameter[];
  /**
   * kind=query：这项查询返回的是哪一种「数据契约」（如 shift_capacity_snapshot@2，见 docs/SCENARIO_SNAPSHOT_CONTRACT.md）。
   * 客户端只对自己认识的契约做特殊处理；不认识的值照常当普通查询结果，不报错。
   */
  produces?: string;
}

/**
 * 来源发布的“已确认业务知识”（指标口径、名称对应、规则、经验）。它不是现场数据：
 * 取材时由代码自动附上，不当作业务数据，也不作为指标口径核对的候选。
 */
export const CONFIRMED_KNOWLEDGE_CONTRACT = 'confirmed_knowledge@1';
export const isKnowledgeOperation = (o: CardOperation): boolean => o.kind === 'query' && o.produces === CONFIRMED_KNOWLEDGE_CONTRACT;

/** v1.1 详细卡片；缺失时客户端按"基础卡片"处理（见 deriveBasicOperations）。 */
export interface WorldCard {
  /** 能一次取齐并按编号读取的操作（docs/EVIDENCE_PACK.md）；没有声明时缺省 */
  evidence?: EvidenceSupport;
  /** '1.2' 的卡片才可能带 query 操作；两个版本其余部分相同 */
  cardVersion: '1.1' | '1.2';
  /** 内容变则变，不变则不变；客户端只比较相等 */
  cardRevision: string;
  domain: CardDomain;
  source: CardSource;
  identifiers: CardIdentifier[];
  /** 只含本客户端认识的操作类型（observe / subscribe / write） */
  operations: CardOperation[];
  /**
   * 服务端给了、但本客户端不认识其类型的操作（只记标识和类型字符串）。
   * 它们被忽略：不出现在 operations 里，因此也不能被开关或调用；仅用于给人看的警告（见 cardWarnings）。
   * 这样将来增加新的操作类型，旧客户端仍能用卡片的其余部分（docs/WORLD_CARD_V1_1.md §5）。
   */
  ignoredOperations?: Array<{
    id: string;
    kind: string;
    /**
     * 为什么被忽略。未知类型没有这一项；是客户端认识的 query、但自身结构不合格时给出原因
     * （AgentPod 自己写的固定短句，不是服务端文字）。
     */
    reason?: string;
  }>;
}

/**
 * 绑定时间基（capabilities.binding.time_basis）。
 * 与结果级 time_base 并存：前者说明绑定如何计时，后者说明本次回包数字的单位。
 */
export type BindingTimeBasisMode = 'run_virtual_minute' | 'per_request' | 'snapshot';

export interface BindingTimeBasis {
  mode: BindingTimeBasisMode;
  /** snapshot 模式可钉死的观测点 */
  asOf?: string;
}

/** describe 回包里的绑定声明（可选；旧服务没有） */
export interface WorldBinding {
  id: string;
  access: string;
  timeBasis: BindingTimeBasis;
}

export type { WorldTimeContext } from '../../src/shared/worldTime.ts';
import type { WorldTimeContext } from '../../src/shared/worldTime.ts';

/** 世界能力：只用于发现，每次调用服务端仍会重新校验。 */
export interface WorldCapabilities {
  /** v1.1 详细卡片；没有时为基础卡片 */
  card?: WorldCard;
  accessMode: AccessMode;
  /** 可观测的对象类型；空数组表示后端不限定 */
  objectTypes: string[];
  /** 可订阅的事件种类；read_only 时为空 */
  eventKinds: string[];
  snapshotConsistency: SnapshotConsistency;
  /** 可用动作；非 writable 时为空 */
  actions: ActionSpec[];
  /** 绑定与时间基声明（MOM world-adapter 注入；旧服务可缺） */
  binding?: WorldBinding;
}

// ───────────────────────────── Observe ─────────────────────────────

export interface ObserveRequest {
  /** 要读的对象：只给 type 表示读该类型；再给 id 表示读单个对象 */
  selection: { type: string; id?: string };
  /** 返回条数上限（默认由后端决定） */
  limit?: number;
}

export interface WorldObject {
  ref: ObjectRef;
  /** 来源系统的状态字段，原样透传，不做语义改写 */
  state: Record<string, unknown>;
  /** 来源系统观测到该状态的时间（RFC 3339 UTC） */
  observedAt: string;
  /** 只有来源能提供可重新校验的版本时才有；不透明 */
  objectVersion?: string;
  /** 来源系统的人读标识（如 odoo / line-b），仅展示 */
  source?: string;
}

export interface ObserveResult {
  truncated?: boolean;
  timeBase?: string;
  objects: WorldObject[];
  /**
   * 来源给出的时间戳（RFC 3339）。语义取决于绑定时间基与 timeContext：
   * 有 businessAsOf 时本字段可能是采集墙钟；口径未声明时不得当作业务新鲜度。
   */
  asOf: string;
  /** 从该游标起可续读事件；不支持订阅或无游标时为 null */
  cursor: string | null;
  consistency: SnapshotConsistency;
  /** 来源自带的时钟读数（单位由来源定，如虚拟分钟）；来源没有时钟概念时省略 */
  clock?: number;
  /** 类型化时间上下文（可选） */
  timeContext?: WorldTimeContext;
}

// ───────────────────────────── Subscribe ─────────────────────────────

export interface SubscribeRequest {
  /** 上次 Observe 或 Subscribe 返回的游标 */
  cursor: string;
  /** 1～1000，默认 100 */
  limit?: number;
}

export interface WorldEvent {
  /** 世界内稳定的事件 ID；消费者按它去重 */
  id: string;
  kind: string;
  subject?: ObjectRef;
  /** 来源报告的发生时间（RFC 3339 UTC）；来源只有自己的时钟读数时省略，改用 clock */
  occurredAt?: string;
  /** 来源自带的时钟读数（单位由来源定，如虚拟分钟） */
  clock?: number;
  payload: Record<string, unknown>;
}

export interface SubscribeResult {
  truncated?: boolean;
  timeBase?: string;
  events: WorldEvent[];
  /** 空页也要返回；消费者应用完事件后保存它 */
  nextCursor: string;
  timeContext?: WorldTimeContext;
}

// ───────────────────────────── Query（v1.2） ───────────────────

/** 调用一项 query 操作：operation 是卡片里 query 操作的 id；arguments 只能是它声明过的参数。 */
export interface QueryRequest {
  operation: string;
  arguments: Record<string, string | number | boolean | string[]>;
}

export interface QueryResult {
  timeBase?: string;
  /** 回显请求的操作 id；与请求不一致按 INVALID_SOURCE_RESPONSE 拒收 */
  operation: string;
  /** 业务内容，键名原样透传；必须是对象 */
  data: Record<string, unknown>;
  /**
   * 来源时间戳；快照/周期类操作必须有（由调用方按卡片检查）。
   * 有 timeContext.businessAsOf 时以业务截止为准做新鲜度判断。
   */
  asOf?: string;
  /** 服务端因大小限制截断了结果 */
  truncated: boolean;
  timeContext?: WorldTimeContext;
}

// ───────────────────── Propose / Execute / Confirm（第二阶段，仅类型预留） ─────────────────────

export interface ProposeRequest {
  actionType: string;
  target: ObjectRef;
  parameters: Record<string, unknown>;
  /** 触发该方案的事件 ID，便于追溯 */
  sourceEventIds?: string[];
}

/** 不可变提案：任何内容变化都必须生成新提案并重新批准。 */
export interface Proposal {
  proposalId: string;
  actionType: string;
  target: ObjectRef;
  parameters: Record<string, unknown>;
  /** 相关对象版本或可重检的业务谓词 */
  preconditions: Record<string, unknown>;
  /** 完成条件的白话描述 */
  confirmationPolicy: string;
  /** 规范化动作数据的 SHA-256；审批以它为准 */
  actionDigest: string;
  expiresAt: string;
}

export interface ExecuteRequest {
  proposalId: string;
  /** 批准凭据：由人在授权入口产生，模型不能伪造 */
  approvalRef: string;
  /** 一次执行意图一个键；同键同载荷重放返回原执行 */
  idempotencyKey: string;
}

/**
 * 执行状态：
 *  accepted 已受理 → applied 业务写入已有提交证据 → confirmed 完成条件已有权威证据；
 *  rejected 确定无副作用；failed 有明确失败证据；unknown 尚无法判定（保留关联键待查证）。
 */
export type ExecutionStatus = 'accepted' | 'applied' | 'confirmed' | 'rejected' | 'failed' | 'unknown';

export interface Execution {
  executionId: string;
  proposalId: string;
  status: ExecutionStatus;
  confirmationPolicy: string;
  /** 来源系统返回的证据（回执、单号等），原样保存 */
  evidence: Record<string, unknown>[];
  updatedAt: string;
}

/**
 * 基础卡片兜底：服务端没给 v1.1 卡片时，由旧字段推出最简的操作列表。
 * 只用于展示与按操作收窄，状态一律视为 enabled，没有字段、标识符和范围信息。
 * 注意：objectTypes 为空数组表示"后端不限定"，此时推不出具体操作，返回空列表。
 */
export function deriveBasicOperations(caps: WorldCapabilities): CardOperation[] {
  const ops: CardOperation[] = [];
  for (const t of caps.objectTypes) {
    for (const mode of ['list', 'get'] as const) {
      ops.push({ id: `${t}.${mode}`, label: `读取${t}（${mode === 'get' ? '单个' : '列表'}）`, capability: t, kind: 'observe', objectType: t, mode, status: 'enabled' });
    }
  }
  if (caps.eventKinds.length) {
    ops.push({ id: 'events.subscribe', label: '订阅事件', capability: 'events', kind: 'subscribe', eventKinds: caps.eventKinds, status: 'enabled' });
  }
  return ops;
}
