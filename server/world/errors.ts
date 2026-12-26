/**
 * World Client 统一错误。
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
  | 'INVALID_CURSOR'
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
  /** 证据包不存在、已到期或已失效，服务端不区分（docs/EVIDENCE_PACK.md §6） */
  | 'EVIDENCE_EXPIRED'
  /** 证据包超过服务端的数量、大小或内存上限 */
  | 'EVIDENCE_LIMIT'
  // —— 以下为第二阶段（写入）预留 ——
  | 'APPROVAL_INVALID'
  | 'PRECONDITION_FAILED'
  | 'IDEMPOTENCY_CONFLICT';

export class WorldError extends Error {
  readonly code: WorldErrorCode;
  /** 原始异常，仅服务端日志使用，不要返回给模型 / 前端 */
  readonly cause?: unknown;
  /** 来源点名的出错参数。来自外部回包，要先和卡片声明的参数核对，才能写进说明 */
  readonly field?: string;

  constructor(
    code: WorldErrorCode,
    message: string,
    cause?: unknown,
    field?: string,
  ) {
    super(message);
    this.name = 'WorldError';
    this.code = code;
    this.cause = cause;
    this.field = field;
  }
}

/** 把任意异常规整为 WorldError：已是 WorldError 原样返回，其余一律视为来源不可用（不透传原始文案）。 */
export function toWorldError(e: unknown, worldId: string): WorldError {
  if (e instanceof WorldError) return e;
  return new WorldError('WORLD_UNAVAILABLE', `世界「${worldId}」不可用`, e);
}

/**
 * 世界不可用时，能展示给设置页（管理员）的原因。**不给模型**（world_list 刻意不带，见 registry.list）。
 *
 * 只放行"文案由我们自己写死"的情形，其余一律不带细节：
 * - WORLD_UNAVAILABLE / INVALID_ARGUMENT：传输层与配置校验抛出的，文案都是固定短语
 *   （进程已退出、超时、拒绝访问凭据、被禁端口、证书校验失败……），不含命令、参数、环境变量名、地址、端口与令牌；
 * - INVALID_SOURCE_RESPONSE：对方回包的内容不可信，不转述，只说"不符合协议"；
 * - 不是 WorldError 的异常：原因未知，不透传原始文案。
 */
export function publicFailureReason(e: unknown): string {
  if (!(e instanceof WorldError)) return '原因未知';
  if (e.code === 'WORLD_UNAVAILABLE' || e.code === 'INVALID_ARGUMENT') return e.message;
  if (e.code === 'INVALID_SOURCE_RESPONSE') return '世界服务返回的内容不符合协议';
  return '原因未知';
}
