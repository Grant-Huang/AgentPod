/** 普通会话的发送：发起请求、接收事件流，断流时转为跟踪任务。 */
import React from 'react';
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import type { EnterpriseAssetScope } from '../shared/analysisCatalog';
import { closeRunningTraces, reduceMessageWithStreamEvent, stripProvisionalTaskAck } from '../shared/chatStreamReducer';
import { effectiveSessionSettings } from '../shared/experiment';
import {
  RECONNECTING_STATUS,
  convergeTask,
  interruptedPatch,
  lostTaskPatch,
  settledPatch,
  type TaskProbe,
} from '../shared/taskRecovery';
import type {
  ChatAttachmentChip,
  ChatMessage,
  ChatSession,
  GatewaySettings,
  ModelTokenRecord,
  SessionContextConfig,
  StreamEvent,
  TokenUsage,
} from '../shared/types';

/** 由 App 传入的状态与函数 */
interface SendMessageDeps {
  setBannerError: (text: string | null) => void;
  userMemoryNote: string;
  updateSession: (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp?: boolean) => void;
  beginStream: (sessionId: string, controller: AbortController) => void;
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  settings: GatewaySettings;
  enterpriseAssets: EnterpriseAssetScope;
  recordUsageIntoStats: (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => void;
  refreshSkills: () => Promise<void>;
  refreshDags: () => Promise<void>;
  refreshCognition: () => Promise<void>;
  followTask: (sessionId: string, assistantId: string, taskId: string, resubscribes?: number) => Promise<void>;
  probeTask: (taskId: string) => Promise<TaskProbe>;
  taskSeqRef: React.RefObject<Map<string, number>>;
  endStream: (sessionId: string, controller: AbortController) => void;
}

/** 向指定会话发送一条消息 */
export function useSendMessage(deps: SendMessageDeps) {
  const {
    setBannerError,
    userMemoryNote,
    updateSession,
    beginStream,
    setSessions,
    settings,
    enterpriseAssets,
    recordUsageIntoStats,
    refreshSkills,
    refreshDags,
    refreshCognition,
    followTask,
    probeTask,
    taskSeqRef,
    endStream,
  } = deps;

  const sendMessageToSession = async (
    session: ChatSession,
    promptText: string,
    followUp?: { mergedPrompt: string; supersedes: string[] }
  ) => {
    const trimmed = promptText.trim();
    // 回复进行中仍可发送“补充”消息（作为并行的新一轮），因此不在此处拦截
    if (!trimmed) return;

    setBannerError(null);

    const activeAttachments: ChatAttachmentChip[] = [
      ...(session.workbook
        ? [
            {
              id: session.workbook.workbookId,
              name: session.workbook.fileName,
              kind: 'excel' as const,
              detail: `${session.workbook.tables.length} 表`,
            },
          ]
        : []),
      ...session.documents.map((d) => ({
        id: d.docId,
        name: d.fileName,
        kind: 'document' as const,
        detail: `${d.charCount} 字`,
      })),
    ];

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      mergedPrompt: followUp?.mergedPrompt,
      createdAt: new Date().toISOString(),
      attachments: activeAttachments.length > 0 ? activeAttachments : undefined,
    };

    const assistantId = `a_${Date.now() + 1}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      traces: [],
      surfaces: [],
      artifacts: [],
      sources: [],
      installedSkills: [],
      suggestions: [],
      isStreaming: true,
      // 补充要求一发出就在会话里给出响应，不等服务端路由
      followUp: followUp ? true : undefined,
      liveStatus: followUp ? '正在结合你的补充重新整理' : undefined,
    };

    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const allFilteredHistory = session.messages
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content.trim()))
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        // 追问合并过的一轮，带上当时实际处理的完整提问，“换主线”才能接回原要求
        content: m.mergedPrompt ?? m.content,
      }));
    const rawSummarizedCount =
      typeof session.summarizedCount === 'number' && session.summarizedCount > 0
        ? Math.floor(session.summarizedCount)
        : 0;
    // 若历史条数被缩减（如手动清理/回退），自动重置摘要偏移，防止越界丢消息
    const safeSummarizedCount =
      rawSummarizedCount <= allFilteredHistory.length ? rawSummarizedCount : 0;
    const effectiveRollingSummary =
      safeSummarizedCount === rawSummarizedCount ? session.rollingSummary : undefined;
    const historyPayload = allFilteredHistory.slice(safeSummarizedCount);

    const combinedInstructions = [
      userMemoryNote.trim() ? `【个人全局记忆】\n${userMemoryNote.trim()}` : '',
      sessCtx.customInstructions.trim()
        ? `【当前会话上下文规则】\n${sessCtx.customInstructions.trim()}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const effectiveContextConfig: SessionContextConfig = {
      ...sessCtx,
      customInstructions: combinedInstructions,
    };

    const targetSessionId = session.id;
    updateSession(targetSessionId, (s) => ({
      ...s,
      messages: [...s.messages, userMsg, assistantPlaceholder],
    }));

    const controller = new AbortController();
    beginStream(targetSessionId, controller);
    let createdTaskId: string | undefined;
    // 已确认转后台的任务（Direct 确认后服务端继续执行）；聊天流中断时靠它接着订阅任务流
    let detachedTaskId: string | undefined;

    const updateAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                updatedAt: new Date().toISOString(),
                messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
              }
            : s
        )
      );
    };

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          workbookId: session.workbook?.workbookId,
          docIds: session.documents.map((d) => d.docId),
          prompt: followUp?.mergedPrompt ?? trimmed,
          supersedes: followUp?.supersedes,
          history: historyPayload,
          rollingSummary: effectiveRollingSummary,
          summarizedCount: safeSummarizedCount,
          // 采用对照实验某一侧后，本会话可带会话级设置覆盖；没有则用全局设置
          settings: effectiveSessionSettings(session, settings),
          contextConfig: effectiveContextConfig,
          enterpriseAssets,
          // Direct-first：会话/消息 ID 用于关联与幂等；detach=Direct 确认后释放输入框，任务后台继续
          conversationId: session.id,
          messageId: userMsg.id,
          detach: true,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `请求失败 (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const line = frame
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!line) continue;

          let event: StreamEvent;
          try {
            event = JSON.parse(line.slice(6)) as StreamEvent;
          } catch {
            continue;
          }

          if (event.type === 'task_created') {
            createdTaskId = event.task.taskId;
            if (event.detached) detachedTaskId = event.task.taskId;
          }
          if (event.type === 'context_summary') {
            updateSession(
              targetSessionId,
              (s) => ({
                ...s,
                rollingSummary: event.summary,
                summarizedCount: event.summarizedCount,
              }),
              false
            );
          }
          if (event.type === 'done' && event.usage) {
            recordUsageIntoStats(targetSessionId, event.usage, event.usageBreakdown);
          }

          updateAssistant((m) =>
            reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition)
          );
        }
      }

      if (detachedTaskId) {
        // 后台任务：不阻塞会话。本函数返回后输入框立即可用，结果经任务流回流到本条消息
        void followTask(targetSessionId, assistantId, detachedTaskId);
        return;
      }

      updateAssistant((m) => ({
        ...m,
        isStreaming: false,
        liveStatus: undefined,
        // 服务端给出的耗时优先；出错等没有给出时按本机计时
        durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
        traces: closeRunningTraces(m.traces, !m.error),
      }));
    } catch (err) {
      if (controller.signal.aborted) {
        // 用户点了“停止”：保留已生成内容，标记为已停止；若已建后台任务则一并取消，避免继续消耗
        updateAssistant((m) => ({
          ...m,
          content: stripProvisionalTaskAck(m.content),
          isStreaming: false,
          liveStatus: undefined,
          stopped: true,
          durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
          traces: closeRunningTraces(m.traces, false, '已停止'),
        }));
        if (createdTaskId) {
          void fetch(`/api/tasks/${createdTaskId}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      } else if (createdTaskId) {
        // 聊天流断了但服务端任务已建立、仍在执行：不报“出错”，改走任务订阅的核对与续传
        // （已转后台的从头订阅；未转后台的只接收之后的新事件，避免重复追加已显示的内容）
        const taskIdToFollow = createdTaskId;
        if (detachedTaskId) {
          void followTask(targetSessionId, assistantId, taskIdToFollow);
        } else {
          updateAssistant((m) => ({ ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS }));
          const outcome = await convergeTask(
            () => probeTask(taskIdToFollow),
            (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          );
          if (outcome.kind === 'active') {
            taskSeqRef.current.set(taskIdToFollow, outcome.lastEventSeq);
            void followTask(targetSessionId, assistantId, taskIdToFollow);
          } else if (outcome.kind === 'settled') {
            updateAssistant((m) => ({ ...m, ...settledPatch(m, outcome.task) }));
          } else if (outcome.kind === 'missing') {
            updateAssistant((m) => ({ ...m, ...lostTaskPatch(m) }));
          } else {
            updateAssistant((m) => ({ ...m, ...interruptedPatch(m) }));
          }
        }
      } else {
        const msg = err instanceof Error ? err.message : '流式处理中断';
        updateAssistant((m) => ({
          ...m,
          content: stripProvisionalTaskAck(m.content),
          isStreaming: false,
          liveStatus: undefined,
          error: msg,
          durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
          traces: closeRunningTraces(m.traces, false, msg),
        }));
      }
    } finally {
      endStream(targetSessionId, controller);
    }
  };

  return { sendMessageToSession };
}
