/** 发送与终止：按会话类型和忙闲决定直接发、排队、跑实验还是转去工作桌面。 */
import { useRef } from 'react';
import { wantsDesktop } from '../shared/desktopHistory';
import type { ChatSession } from '../shared/types';
import { isTaskPending } from './chatView';
import { useAttachments } from './useAttachments';
import type { ExperimentDraftState } from './useExperimentDraft';
import { useExperiments } from './useExperiments';
import { useSendMessage } from './useSendMessage';
import { useSendQueue } from './useSendQueue';
import type { SessionStore } from './useSessionStore';

export type ComposerState = ReturnType<typeof useComposer>;

export function useComposer({ store, draft, setBannerError, attachmentsReady, sendMessageToSession, sendExperimentToSession, planRequests, openDesktopHistory }: {
  store: SessionStore;
  draft: ExperimentDraftState;
  setBannerError: (text: string | null) => void;
  attachmentsReady: ReturnType<typeof useAttachments>['attachmentsReady'];
  sendMessageToSession: ReturnType<typeof useSendMessage>['sendMessageToSession'];
  sendExperimentToSession: ReturnType<typeof useExperiments>['sendExperimentToSession'];
  planRequests: ReturnType<typeof useExperiments>['planRequests'];
  /** 用户想要一个工作桌面时，改为从历史会话里挑内容 */
  openDesktopHistory: (sessionId: string) => void;
}) {
  const { activeSession, abortControllersRef, input, setInput, isBusy, isStreaming } = store;
  const { activeDraft, activeDraftCheck, setExperimentSetupOpen } = draft;
  /** 发送前核对附件期间挡住重复点击 */
  const sendCheckRef = useRef(false);
  const { sendQueue, enqueueMessage, removeQueuedMessage, sendQueuedNow, holdQueue } = useSendQueue({
    ...store, attachmentsReady, sendMessageToSession, setBannerError,
  });

  /** 中止会话的前台流，并取消它的后台任务 */
  const stopSessionTasks = (session: ChatSession) => {
    for (const c of abortControllersRef.current.get(session.id) ?? []) c.abort();
    for (const m of session.messages) {
      if (isTaskPending(m) && m.taskId) {
        void fetch(`/api/tasks/${m.taskId}/cancel`, { method: 'POST' }).catch(() => undefined);
      }
    }
  };

  /** 终止当前会话正在进行的前台回复（及其已创建的任务）；对比会话则终止两侧与评测方案规划 */
  const handleStopStreaming = () => {
    if (!activeSession) return;
    if (activeSession.mode === 'compare') {
      for (const c of abortControllersRef.current.get(activeSession.id) ?? []) c.abort();
      for (const exp of activeSession.compareExperiments ?? []) {
        if (!exp.responseA.isStreaming && !exp.responseB.isStreaming) continue;
        planRequests.current.get(exp.id)?.abort();
        for (const m of [exp.responseA, exp.responseB]) {
          if (isTaskPending(m) && m.taskId) {
            void fetch(`/api/tasks/${m.taskId}/cancel`, { method: 'POST' }).catch(() => undefined);
          }
        }
      }
      return;
    }
    // 用户主动终止：此刻已排队的消息保留但标记为暂停，不自动发送（避免刚终止又被它们启动新任务）；
    // 终止之后新排的消息不受影响，照常自动发送
    holdQueue(activeSession.id);
    // 后台任务不占用前台流，中止前台流取消不到它们，需逐个取消；终止后的任务不可重启
    stopSessionTasks(activeSession);
  };

  const handleSendMessage = async (overridePrompt?: string) => {
    if (!activeSession) return;
    const text = (overridePrompt ?? input).trim();
    if (!text) return;
    // 对比会话需要两路完整结果，进行中不接受新消息；普通会话允许补充
    if (!isBusy && !overridePrompt && activeSession.mode !== 'compare' && wantsDesktop(text)) {
      setInput('');
      openDesktopHistory(activeSession.id);
      return;
    }
    if (isStreaming && activeSession.mode === 'compare') return;
    // 排队的消息等到真正发出时再核对附件
    if ((!isBusy || overridePrompt) && (activeSession.documents.length || activeSession.workbook)) {
      if (sendCheckRef.current) return;
      sendCheckRef.current = true;
      try {
        if (!(await attachmentsReady(activeSession))) return;
      } finally {
        sendCheckRef.current = false;
      }
    }
    if (activeSession.mode === 'compare') {
      // 实验的配置不完整、或两侧没有差异时不运行，把原因告诉用户
      if (!activeDraftCheck.ok) {
        setBannerError(activeDraftCheck.error);
        return;
      }
      if (!overridePrompt) setInput('');
      setExperimentSetupOpen(false);
      await sendExperimentToSession(activeSession, activeDraft, text);
      return;
    }
    // 回复/任务进行中：默认先排队（输入框上方出现消息胶囊），点胶囊可直接发送；建议类的程序化发送不排队
    if (isBusy && !overridePrompt) {
      enqueueMessage(activeSession.id, text);
      setInput('');
      return;
    }
    if (!overridePrompt) setInput('');
    await sendMessageToSession(activeSession, text);
  };

  return { sendQueue, removeQueuedMessage, sendQueuedNow, stopSessionTasks, handleStopStreaming, handleSendMessage };
}
