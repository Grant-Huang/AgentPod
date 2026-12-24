/** 待发队列：任务进行中发送的消息先排队，空闲后按序发出，也可以点胶囊立即合并重做。 */
import { useEffect, useRef, useState } from 'react';
import { isTurnRunning, mergeFollowUp, supersedeRunningTurns } from '../shared/followUpMerge';
import type { QueuedMessage } from './chatView';
import { useAttachments } from './useAttachments';
import { useSendMessage } from './useSendMessage';
import type { SessionStore } from './useSessionStore';

export function useSendQueue({ sessions, activeSession, sessionBusy, abortControllersRef, updateSession, attachmentsReady, sendMessageToSession, setBannerError }: Pick<SessionStore, 'sessions' | 'activeSession' | 'sessionBusy' | 'abortControllersRef' | 'updateSession'> & {
  attachmentsReady: ReturnType<typeof useAttachments>['attachmentsReady'];
  sendMessageToSession: ReturnType<typeof useSendMessage>['sendMessageToSession'];
  setBannerError: (text: string | null) => void;
}) {
  // 待发队列（按会话）：回复/任务进行中发送的消息默认先排队，完成后自动按序发出
  const [sendQueue, setSendQueue] = useState<Record<string, QueuedMessage[]>>({});
  // 正在派发队首消息的会话，避免同一时刻重复派发
  const dispatchLockRef = useRef(new Set<string>());

  /** 把消息放进当前会话的待发队列 */
  const enqueueMessage = (sessionId: string, text: string) => {
    const item: QueuedMessage = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text };
    setSendQueue((prev) => ({ ...prev, [sessionId]: [...(prev[sessionId] ?? []), item] }));
  };

  const removeQueuedMessage = (sessionId: string, itemId: string) => {
    setSendQueue((prev) => {
      const rest = (prev[sessionId] ?? []).filter((q) => q.id !== itemId);
      const next = { ...prev };
      if (rest.length > 0) next[sessionId] = rest;
      else delete next[sessionId];
      return next;
    });
  };

  /**
   * 点击胶囊：会话空闲时直接发送；任务进行中则停掉旧任务，把原问题与追问合并后重新处理，
   * 服务端复用旧任务已经产出的内容。
   */
  const sendQueuedNow = async (item: QueuedMessage) => {
    const session = activeSession;
    if (!session) return;
    if (dispatchLockRef.current.has(session.id)) return;
    // 核对附件、取消旧任务期间挡住自动派发和重复点击
    dispatchLockRef.current.add(session.id);
    try {
      // 先核对附件再停旧任务，避免停了之后新任务又缺附件
      if (!(await attachmentsReady(session))) return;
      if (!session.messages.some(isTurnRunning)) {
        removeQueuedMessage(session.id, item.id);
        void sendMessageToSession(session, item.text);
        return;
      }
      const taskIds = session.messages.flatMap((m) => (isTurnRunning(m) && m.taskId ? [m.taskId] : []));
      for (const id of taskIds) {
        const res = await fetch(`/api/tasks/${id}/cancel`, { method: 'POST' });
        // 404 = 服务端已无此任务；其它失败说明旧任务可能还在跑，保留胶囊让用户重试
        if (!res.ok && res.status !== 404) throw new Error(`停止旧任务失败 (${res.status})`);
      }
      for (const c of abortControllersRef.current.get(session.id) ?? []) c.abort();
      const mergedPrompt = mergeFollowUp(session.messages, item.text);
      const messages = supersedeRunningTurns(session.messages);
      updateSession(session.id, (s) => ({ ...s, messages: supersedeRunningTurns(s.messages) }));
      removeQueuedMessage(session.id, item.id);
      void sendMessageToSession({ ...session, messages }, item.text, { mergedPrompt, supersedes: taskIds });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '停止旧任务失败');
    } finally {
      dispatchLockRef.current.delete(session.id);
    }
  };

  // 自动派发：会话空闲（回复与后台任务都结束）且未被用户终止时，按序发出队首消息
  useEffect(() => {
    for (const [sid, queue] of Object.entries(sendQueue)) {
      // 暂停（held）的消息跳过，只自动发送其后正常排队的
      const head = queue.find((q) => !q.held);
      if (!head || dispatchLockRef.current.has(sid)) continue;
      const target = sessions.find((x) => x.id === sid);
      if (!target || target.mode === 'compare' || sessionBusy(target)) continue;
      dispatchLockRef.current.add(sid);
      removeQueuedMessage(sid, head.id);
      void sendMessageToSession(target, head.text).finally(() => dispatchLockRef.current.delete(sid));
    }
  });

  /** 暂停已排队的消息：保留，但不再自动发送 */
  const holdQueue = (sessionId: string) =>
    setSendQueue((prev) =>
      prev[sessionId]?.length
        ? { ...prev, [sessionId]: prev[sessionId].map((q) => ({ ...q, held: true })) }
        : prev
    );

  return { sendQueue, enqueueMessage, removeQueuedMessage, sendQueuedNow, holdQueue };
}
