import { closeRunningTraces, stripProvisionalTaskAck, taskDurationMs } from './chatStreamReducer.ts';
import { runsDurationMs } from './stepRuntime.ts';
import type { ChatMessage, TaskRecord } from './types.ts';

/**
 * 断流恢复：任务订阅（SSE）因断网、服务重启或连接假死中断后，
 * 前端不能只把消息标成“出错”就算了——后台任务多半仍在服务端执行。
 * 这里把“核对任务真实状态 → 续传或收口”的判断做成纯函数，前端和测试共用。
 * 注意：本文件会被前端打包与 Node 加载，不能引用环境变量或 Node 内置模块。
 */

/** 服务端在任务订阅流上每隔这么久发一行注释帧（心跳），让客户端能分辨“没有新事件”和“连接已死” */
export const SSE_HEARTBEAT_MS = 15_000;

/** 客户端连续这么久没收到任何字节（心跳也算）就认为连接已死，主动断开并核对任务状态 */
export const SSE_IDLE_LIMIT_MS = 45_000;

/** 核对任务状态失败（多半是还没联网）时的重试间隔，累计约 60 秒 */
export const TASK_PROBE_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000, 30000];

/** 同一条消息最多自动重新订阅几次，防止服务端反复断流时无限循环 */
export const MAX_RESUBSCRIBE = 5;

/** 核对多次仍联系不上服务时给用户看的固定文案（不含地址、端口等细节） */
export const INTERRUPTED_HINT = '连接中断，任务可能仍在后台执行，请稍后刷新页面查看结果';

/** 重新联网、正在续传时显示的状态文案 */
export const RECONNECTING_STATUS = '连接中断，正在重新连接…';
export const RECONNECTED_STATUS = '连接已恢复，继续接收任务进度';

/** 任务记录已找不到（例如服务重启后丢失）时的固定文案 */
export const TASK_LOST_HINT = '任务记录已不存在（服务可能已重启），无法恢复';

/** 一次核对的结果：联系上了 / 服务明确说没有这个任务 / 联系不上 */
export type TaskProbe =
  | { status: 'ok'; task: Pick<TaskRecord, 'state' | 'error' | 'lastEventSeq'> }
  | { status: 'missing' }
  | { status: 'unreachable' };

/** 多次核对后的结论 */
export type RecoveryOutcome =
  | { kind: 'active'; lastEventSeq: number }
  | { kind: 'settled'; task: Pick<TaskRecord, 'state' | 'error' | 'lastEventSeq'> }
  | { kind: 'missing' }
  | { kind: 'unreachable' };

/**
 * 反复核对任务真实状态，直到联系上服务或用完重试次数。
 * probe / sleep 由调用方注入，所以测试里不用真的等待。
 */
export async function convergeTask(
  probe: () => Promise<TaskProbe>,
  sleep: (ms: number) => Promise<void>,
  backoffMs: readonly number[] = TASK_PROBE_BACKOFF_MS
): Promise<RecoveryOutcome> {
  for (let i = 0; i <= backoffMs.length; i++) {
    const r = await probe();
    if (r.status === 'missing') return { kind: 'missing' };
    if (r.status === 'ok') {
      const state = r.task.state;
      // queued / running 说明任务还在跑：应该续传；其余（含等待审批）都是已落定的状态
      if (state === 'queued' || state === 'running') {
        return { kind: 'active', lastEventSeq: r.task.lastEventSeq || 0 };
      }
      return { kind: 'settled', task: r.task };
    }
    if (i < backoffMs.length) await sleep(backoffMs[i]);
  }
  return { kind: 'unreachable' };
}

/** 任务已落定（完成、失败、取消、待审批等）时，把消息收口到真实状态 */
export function settledPatch(
  msg: ChatMessage,
  task: Pick<TaskRecord, 'state' | 'error'> & Partial<Pick<TaskRecord, 'runs'>>
): Partial<ChatMessage> {
  const ok = task.state === 'completed';
  const stripped = stripProvisionalTaskAck(msg.content);
  const hasRichOutput =
    stripped.trim().length > 0 || (msg.surfaces?.length || 0) > 0 || (msg.artifacts?.length || 0) > 0;
  return {
    content:
      task.state === 'failed' || task.state === 'cancelled' || (ok && hasRichOutput) ? stripped : msg.content,
    isStreaming: false,
    liveStatus: undefined,
    taskState: task.state,
    taskDetail: task.error,
    durationMs: task.runs?.length ? taskDurationMs(msg, runsDurationMs(task.runs)) : msg.durationMs,
    error: task.state === 'failed' ? msg.error || task.error : undefined,
    traces: closeRunningTraces(msg.traces, ok, task.error, false),
  };
}

/** 服务端已没有这条任务：别让消息一直停在“执行中” */
export function lostTaskPatch(msg: ChatMessage): Partial<ChatMessage> {
  return {
    content: stripProvisionalTaskAck(msg.content),
    isStreaming: false,
    liveStatus: undefined,
    taskState: 'failed',
    taskDetail: TASK_LOST_HINT,
    error: msg.error || TASK_LOST_HINT,
    traces: closeRunningTraces(msg.traces, false, TASK_LOST_HINT, false),
  };
}

/** 重试用尽仍联系不上服务：给出固定提示，保留任务状态不动（任务多半还在跑，刷新即可看到结果） */
export function interruptedPatch(msg: ChatMessage): Partial<ChatMessage> {
  return {
    content: stripProvisionalTaskAck(msg.content),
    isStreaming: false,
    liveStatus: undefined,
    error: INTERRUPTED_HINT,
    traces: closeRunningTraces(msg.traces, false, INTERRUPTED_HINT, false),
  };
}

/** 读取超过 idleMs 没有任何字节时抛出，用来识别“连接假死” */
export class StreamIdleTimeoutError extends Error {
  constructor() {
    super('连接长时间没有数据');
    this.name = 'StreamIdleTimeoutError';
  }
}

/** 最小读取器形状，便于测试时用假读取器 */
export interface ChunkReader<T> {
  read(): Promise<{ done: boolean; value?: T }>;
  cancel(): Promise<void>;
}

/**
 * 带空闲超时的读取：idleMs 内没有收到任何字节就取消读取器并抛出 StreamIdleTimeoutError。
 * 半开连接（断网后恢复、对端早已不在）既不报错也不结束，只有靠这个才能发现。
 */
export async function readWithIdleTimeout<T>(
  reader: ChunkReader<T>,
  idleMs: number
): Promise<{ done: boolean; value?: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StreamIdleTimeoutError()), idleMs);
  });
  try {
    return await Promise.race([reader.read(), idle]);
  } catch (err) {
    if (err instanceof StreamIdleTimeoutError) {
      // 主动断开，释放底层连接；取消失败也不影响后续处理
      void reader.cancel().catch(() => undefined);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
