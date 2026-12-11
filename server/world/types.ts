/**
 * World Adapter 公共类型。
 *
 * 设计原则（详见 docs/WORLD_ADAPTER.md）：
 *  - "世界"= 任何一个外部系统（MES、ERP、工单、监控、仿真……）。AgentPod 只通过本契约读它，
 *    **不区分、也不关心**对方是仿真系统还是真实系统；这类标注（如有）由后端放进对象 state 原样透传。
 *  - 读（Observe / Subscribe）与写（Propose / Execute / Confirm）严格分层：能力分档 accessMode 决定能做什么。
 *  - 游标、版本对客户端都是不透明字符串，客户端只存、只传，不解析。
 */

/** 对象引用：类型 + 世界内 ID。 */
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

/** 世界能力：只用于发现，每次调用服务端仍会重新校验。 */
export interface WorldCapabilities {
  accessMode: AccessMode;
  /** 可观测的对象类型；空数组表示后端不限定 */
  objectTypes: string[];
  /** 可订阅的事件种类；read_only 时为空 */
  eventKinds: string[];
  snapshotConsistency: SnapshotConsistency;
  /** 可用动作；非 writable 时为空 */
  actions: ActionSpec[];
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
  objects: WorldObject[];
  /** 快照截止时间（RFC 3339 UTC） */
  asOf: string;
  /** 从该游标起可续读事件；不支持订阅或无游标时为 null */
  cursor: string | null;
  consistency: SnapshotConsistency;
  /** 来源自带的时钟读数（单位由来源定，如虚拟分钟）；来源没有时钟概念时省略 */
  clock?: number;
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
  events: WorldEvent[];
  /** 空页也要返回；消费者应用完事件后保存它 */
  nextCursor: string;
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
