/**
 * 任务进行中的追问：停掉旧任务，把原问题和追问合并后重新处理。
 * 这里只放纯函数；取消请求与发送在 App.tsx。
 */
import { closeRunningTraces, stripProvisionalTaskAck } from './chatStreamReducer.ts';
import type { ChatMessage } from './types.ts';

/** 合并提问里追问部分的开头；服务端据此区分原问题和追问 */
export const FOLLOW_UP_MARK = '补充要求（与前面冲突时以此为准）：';

/** 取出合并提问里最近一次追问的原文；不是合并提问时返回 undefined */
export function latestFollowUp(prompt: string): string | undefined {
  const at = prompt.lastIndexOf(FOLLOW_UP_MARK);
  return at < 0 ? undefined : prompt.slice(at + FOLLOW_UP_MARK.length).trim();
}

/** 这一轮回复是否还在进行（前台判定中，或后台任务排队 / 执行中） */
export function isTurnRunning(m: ChatMessage): boolean {
  return Boolean(m.role === 'assistant' && m.isStreaming && (!m.taskState || m.taskState === 'queued' || m.taskState === 'running'));
}

/** 原问题（可能已含更早的追问）加上本次追问，作为发给服务端的提问 */
export function mergeFollowUp(messages: ChatMessage[], followUp: string): string {
  const bases = messages.flatMap((m, i) => {
    if (!isTurnRunning(m)) return [];
    const user = messages.slice(0, i).reverse().find((x) => x.role === 'user');
    return user ? [user.mergedPrompt ?? user.content] : [];
  });
  if (!bases.length) return followUp;
  return [...new Set(bases), FOLLOW_UP_MARK + followUp].join('\n');
}

/** 把进行中的回复收口为“已停止”，保留已产出的内容 */
export function supersedeRunningTurns(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) =>
    isTurnRunning(m)
      ? {
          ...m,
          content: stripProvisionalTaskAck(m.content),
          isStreaming: false,
          liveStatus: undefined,
          stopped: true,
          superseded: true,
          taskState: m.taskId ? 'cancelled' : m.taskState,
          traces: closeRunningTraces(m.traces, false, '已并入追问，重新处理'),
        }
      : m
  );
}
