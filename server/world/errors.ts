/**
 * World Adapter 统一错误。
 *
 * 约定：来源失效时显式报错，**绝不回退**到别的世界或旧数据；
 * 错误信息不含凭据、命令行参数等敏感内容（后端抛出前自行脱敏）。
 */

export type WorldErrorCode =
  /** 请求参数不合法 */
  | 'INVALID_ARGUMENT'
  /** 未注册的世界 / 跨世界使用游标 / 无权操作 */
  | 'ACCESS_DENIED'
  /** 世界未声明该能力（如 read_only 世界调用 Subscribe） */
  | 'UNSUPPORTED_CAPABILITY'
  /** 游标过期：重新 Observe 取新游标 */
  | 'CURSOR_EXPIRED'
  /** 来源不可用（进程退出、超时、网络失败） */
  | 'WORLD_UNAVAILABLE'
  /** 来源返回的内容不符合契约 */
  | 'INVALID_SOURCE_RESPONSE'
  /**
   * 目标不存在，或调用方无权看到它——服务端刻意不区分（docs/WORLD_CARD_V1_2.md §4.5）。
   * 注意：这**不是**"数据有缺口"的证据：用户输错工单号、或查别人的工单，都会得到它。
   */
  | 'NOT_VISIBLE'
  // —— 以下为第二阶段（写入）预留 ——
  | 'APPROVAL_INVALID'
  | 'PRECONDITION_FAILED'
  | 'IDEMPOTENCY_CONFLICT';

export class WorldError extends Error {
  readonly code: WorldErrorCode;
  /** 原始异常，仅服务端日志使用，不要返回给模型 / 前端 */
  readonly cause?: unknown;

  constructor(
    code: WorldErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'WorldError';
    this.code = code;
    this.cause = cause;
  }
}

/** 把任意异常规整为 WorldError：已是 WorldError 原样返回，其余一律视为来源不可用（不透传原始文案）。 */
export function toWorldError(e: unknown, worldId: string): WorldError {
  if (e instanceof WorldError) return e;
  return new WorldError('WORLD_UNAVAILABLE', `世界「${worldId}」不可用`, e);
}
