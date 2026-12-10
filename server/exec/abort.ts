/**
 * 执行中止：取消 / 超时 / 预算耗尽 / 升级交接。
 *
 * 通过 AbortSignal 在 harness 的每轮模型调用与每次工具调用前协作式检查，
 * 避免 emit 抛异常被内部 try/catch 误吞（例如被当成 provider 错误触发熔断升级）。
 */
export type AbortReason = 'cancelled' | 'timeout' | 'budget' | 'upgrade';

export class TaskAbortedError extends Error {
  readonly reason: AbortReason;
  /** 升级交接时携带给下一层 Runner 的上下文摘要 */
  readonly handoff?: string;

  constructor(reason: AbortReason, message?: string, handoff?: string) {
    super(message || `任务已中止: ${reason}`);
    this.name = 'TaskAbortedError';
    this.reason = reason;
    this.handoff = handoff;
  }
}

/** 若 signal 已触发则抛出 TaskAbortedError（signal.reason 不是该类型时按 cancelled 处理） */
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const r = signal.reason;
  if (r instanceof TaskAbortedError) throw r;
  throw new TaskAbortedError('cancelled');
}
