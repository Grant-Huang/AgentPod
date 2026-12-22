/**
 * 对照实验（A/B）单侧断流后的恢复。
 *
 * 对照实验的一侧走 /api/chat/stream 内联输出（事件不带序号）；浏览器到服务端的连接一断，
 * 服务端任务其实还在执行（客户端断开只停止转发）。这里改为订阅任务事件流，
 * 从头回放任务事件重建该侧消息，之后再断线则按序号续传。
 * 注意：本文件会被前端打包与 Node 加载，不能引用环境变量或 Node 内置模块。
 */
import { convergeTask, readWithIdleTimeout, SSE_IDLE_LIMIT_MS, MAX_RESUBSCRIBE, type TaskProbe, type ChunkReader } from './taskRecovery.ts';
import type { StreamEvent, TaskRecord } from './types.ts';

export type CompareRecoveryResult =
  /** 任务已落定且事件已回放完；truncated 表示早期事件已被服务端裁掉 */
  | { kind: 'settled'; task: TaskRecord; truncated: boolean }
  | { kind: 'missing' }
  | { kind: 'unreachable' };

export interface CompareRecoveryIO {
  /** 查任务真实状态；返回 ok 时 task 为完整任务记录 */
  probe: () => Promise<TaskProbe>;
  /** 订阅任务事件流，返回读取器 */
  open: (afterSeq: number) => Promise<ChunkReader<Uint8Array>>;
  sleep: (ms: number) => Promise<void>;
  /** 第一次回放之前调用一次：把消息退回到任务开始前，避免重复追加 */
  reset: () => void;
  onEvent: (event: StreamEvent) => void;
  idleMs?: number;
}

export async function recoverCompareTask(io: CompareRecoveryIO): Promise<CompareRecoveryResult> {
  let lastSeq = 0;
  let firstSeq = 0;
  let started = false;
  for (let attempt = 0; attempt <= MAX_RESUBSCRIBE; attempt++) {
    // 先确认联系得上、任务还在，再动已显示的内容
    const outcome = await convergeTask(io.probe, io.sleep);
    if (outcome.kind === 'missing' || outcome.kind === 'unreachable') return { kind: outcome.kind };
    if (!started) {
      io.reset();
      started = true;
    }
    try {
      const reader = await io.open(lastSeq);
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      for (;;) {
        const { done, value } = await readWithIdleTimeout(reader, io.idleMs ?? SSE_IDLE_LIMIT_MS);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const data = lines.find((l) => l.startsWith('data: '));
          if (!data) continue; // 心跳注释帧
          const seq = Number(lines.find((l) => l.startsWith('id: '))?.slice(4)) || 0;
          let event: StreamEvent;
          try {
            event = JSON.parse(data.slice(6)) as StreamEvent;
          } catch {
            continue;
          }
          if (seq) {
            firstSeq ||= seq;
            lastSeq = seq;
          }
          io.onEvent(event);
        }
      }
    } catch {
      continue; // 又断了：从已收到的最后序号续传
    }
    const now = await io.probe();
    if (now.status === 'ok' && now.task.state !== 'queued' && now.task.state !== 'running') {
      return { kind: 'settled', task: now.task as TaskRecord, truncated: firstSeq > 1 };
    }
  }
  return { kind: 'unreachable' };
}
