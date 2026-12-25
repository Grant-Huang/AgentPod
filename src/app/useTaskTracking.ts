/** 后台任务跟踪：订阅事件流、断线后核对状态、刷新后恢复、重试与审批。 */
import React, { useEffect, useRef } from 'react';
import { closeRunningTraces, reduceMessageWithStreamEvent } from '../shared/chatStreamReducer';
import {
  MAX_RESUBSCRIBE,
  RECONNECTED_STATUS,
  RECONNECTING_STATUS,
  SSE_IDLE_LIMIT_MS,
  convergeTask,
  interruptedPatch,
  lostTaskPatch,
  readWithIdleTimeout,
  settledPatch,
  type TaskProbe,
} from '../shared/taskRecovery';
import type { ChatMessage, ChatSession, ModelTokenRecord, StreamEvent, TaskRecord, TokenUsage } from '../shared/types';

/** 由 App 传入的状态与函数 */
interface TaskTrackingDeps {
  setSessions: React.Dispatch<React.SetStateAction<ChatSession[]>>;
  recordUsageIntoStats: (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => void;
  refreshSkills: () => Promise<void>;
  refreshDags: () => Promise<void>;
  refreshCognition: () => Promise<void>;
  sessions: ChatSession[];
  setBannerError: (text: string | null) => void;
}

/** 后台任务的订阅与操作；序号表由发送流程共用，避免回放重复事件 */
export function useTaskTracking(deps: TaskTrackingDeps) {
  const {
    setSessions,
    recordUsageIntoStats,
    refreshSkills,
    refreshDags,
    refreshCognition,
    sessions,
    setBannerError,
  } = deps;

  // ───────────── Direct-first：订阅后台任务，把结果回流到原消息 ─────────────
  const taskSeqRef = useRef<Map<string, number>>(new Map());
  const followingTasksRef = useRef<Set<string>>(new Set());

  const followTask = async (
    sessionId: string,
    assistantId: string,
    taskId: string,
    resubscribes = 0
  ) => {
    // 同一任务只保留一条订阅，避免重复追加内容
    if (followingTasksRef.current.has(taskId)) return;
    followingTasksRef.current.add(taskId);

    const update = (updater: (msg: ChatMessage) => ChatMessage) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                updatedAt: new Date().toISOString(),
                messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
              }
            : s
        )
      );
    };

    // 订阅中途断开（断网、服务重启窗口、连接假死）时置位：下面要核对任务真实状态再决定怎么收口
    let interrupted = false;
    try {
      const after = taskSeqRef.current.get(taskId) || 0;
      // 连接建立阶段也可能假死（请求发出去了，一直收不到响应头）：同样用空闲上限兜底
      const connectGuard = new AbortController();
      const connectTimer = setTimeout(() => connectGuard.abort(), SSE_IDLE_LIMIT_MS);
      let res: Response;
      try {
        res = await fetch(`/api/tasks/${taskId}/stream?after=${after}`, { signal: connectGuard.signal });
      } finally {
        clearTimeout(connectTimer);
      }
      if (res.status === 404) {
        // 服务端已没有这条任务（例如服务重启后记录丢失）：别让消息一直停在“执行中”
        update((m) => ({ ...m, ...lostTaskPatch(m) }));
        return;
      }
      if (!res.ok || !res.body) throw new Error(`任务订阅失败 (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      while (true) {
        // 带空闲超时的读取：服务端每 15 秒发一次心跳，超过 45 秒没有任何字节就是连接已死
        const { done, value } = await readWithIdleTimeout(reader, SSE_IDLE_LIMIT_MS);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const idLine = lines.find((l) => l.startsWith('id: '));
          const dataLine = lines.find((l) => l.startsWith('data: '));
          const seq = idLine ? Number(idLine.slice(4)) || 0 : 0;
          if (idLine) taskSeqRef.current.set(taskId, seq);
          if (!dataLine) continue;
          let event: StreamEvent;
          try {
            event = JSON.parse(dataLine.slice(6)) as StreamEvent;
          } catch {
            continue;
          }
          if (event.type === 'done' && event.usage) {
            recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
          }
          // 序号和内容在同一次更新里落盘，刷新页面后才能从这个序号续传而不重复追加
          update((m) => ({
            ...reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition),
            ...(seq ? { taskSeq: seq } : {}),
          }));
        }
      }
    } catch {
      // 不再把原始网络错误直接写进消息：任务多半还在服务端执行，先核对真实状态
      interrupted = true;
    } finally {
      followingTasksRef.current.delete(taskId);
    }

    if (interrupted) {
      // 立刻给出可见提示（保持“进行中”，终止按钮仍可用），再按退避间隔核对任务状态
      update((m) => ({ ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS }));
      const outcome = await convergeTask(
        () => probeTask(taskId),
        (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      );
      if ((outcome.kind === 'active' || outcome.kind === 'settled') && resubscribes < MAX_RESUBSCRIBE) {
        // 任务还在跑，或在断线期间已经结束：都从“已收到的最后序号”续传。
        // 服务端会回放断线期间错过的事件（含最终产物与完成帧），不重复追加已显示的内容；
        // 不能直接跳到任务的最新序号，那样会丢掉这段期间的输出。
        update((m) => ({ ...m, liveStatus: RECONNECTED_STATUS }));
        await followTask(sessionId, assistantId, taskId, resubscribes + 1);
        return;
      }
      if (outcome.kind === 'settled') update((m) => ({ ...m, ...settledPatch(m, outcome.task) }));
      else if (outcome.kind === 'missing') update((m) => ({ ...m, ...lostTaskPatch(m) }));
      else update((m) => ({ ...m, ...interruptedPatch(m) }));
    }
  };

  /** 查一次任务真实状态：联系上了 / 服务说没有 / 联系不上（断网中） */
  const probeTask = async (taskId: string): Promise<TaskProbe> => {
    try {
      const res = await fetch(`/api/tasks/${taskId}`);
      if (res.status === 404) return { status: 'missing' };
      if (!res.ok) return { status: 'unreachable' };
      const { task } = (await res.json()) as { task: TaskRecord };
      return { status: 'ok', task };
    } catch {
      return { status: 'unreachable' };
    }
  };

  // 页面加载时恢复仍在执行的后台任务：刷新会清掉 isStreaming，任务却还在服务端运行；
  // 不恢复的话任务条会一直停在“执行中”，也没有办法从界面终止它。
  // 从消息上记录的 taskSeq 续传，避免把已保存的内容再追加一遍。
  const resumedTasksRef = useRef(false);
  useEffect(() => {
    if (resumedTasksRef.current) return;
    resumedTasksRef.current = true;
    const pending: { sessionId: string; msg: ChatMessage }[] = [];
    for (const s of sessions) {
      for (const m of s.messages) {
        if (m.taskId && !m.isStreaming && (m.taskState === 'queued' || m.taskState === 'running')) {
          pending.push({ sessionId: s.id, msg: m });
        }
      }
    }
    if (pending.length === 0) return;
    const patchMessage = (sessionId: string, messageId: string, patch: Partial<ChatMessage>) =>
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) }
            : s
        )
      );
    for (const { sessionId, msg } of pending) {
      const taskId = msg.taskId as string;
      const resume = () => {
        patchMessage(sessionId, msg.id, { isStreaming: true, liveStatus: '后台任务执行中' });
        void followTask(sessionId, msg.id, taskId);
      };
      if (msg.taskSeq !== undefined) {
        taskSeqRef.current.set(taskId, msg.taskSeq);
        resume();
        continue;
      }
      // 旧版本保存的消息没有记录序号：重放会把已有内容重复追加，所以只对一下任务现状，
      // 已结束的直接校正状态，仍在跑的只接收之后的新事件
      void fetch(`/api/tasks/${taskId}`)
        .then(async (res) => {
          if (res.status === 404) {
            patchMessage(sessionId, msg.id, lostTaskPatch(msg));
            return;
          }
          const { task } = (await res.json()) as { task: TaskRecord };
          taskSeqRef.current.set(taskId, task.lastEventSeq || 0);
          if (task.state === 'queued' || task.state === 'running') resume();
          else patchMessage(sessionId, msg.id, settledPatch(msg, task));
        })
        .catch(() => {
          patchMessage(sessionId, msg.id, {
            isStreaming: false,
            liveStatus: undefined,
            traces: closeRunningTraces(msg.traces, false, '无法同步后台任务状态', false),
          });
        });
    }
  }, []);

  const handleTaskAction = async (
    sessionId: string,
    msg: ChatMessage,
    action: 'cancel' | 'approve' | 'reject' | 'retry'
  ) => {
    if (!msg.taskId) return;
    const path = action === 'cancel' ? 'cancel' : action === 'retry' ? 'retry' : 'approval';
    try {
      const res = await fetch(`/api/tasks/${msg.taskId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'approve' ? { approved: true } : action === 'reject' ? { approved: false } : {}
        ),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `操作失败 (${res.status})`);
      }
      const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
      if (action === 'retry' || action === 'approve') {
        if (!taskSeqRef.current.has(msg.taskId)) {
          const fallbackSeq = msg.taskSeq ?? Math.max(0, (data.task?.lastEventSeq ?? 1) - 1);
          taskSeqRef.current.set(msg.taskId, fallbackSeq);
        }
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === msg.id
                      ? {
                          ...m,
                          ...(action === 'retry'
                            ? {
                                content: '',
                                surfaces: undefined,
                                artifacts: undefined,
                                sources: undefined,
                                evidence: undefined,
                                suggestions: undefined,
                                escalated: false,
                                usage: undefined,
                                traces: (m.traces || []).filter((t) => t.id === 'trace_direct_route'),
                              }
                            : {}),
                          isStreaming: true,
                          durationMs: undefined,
                          runStartedAt: Date.now(),
                          error: undefined,
                          stopped: false,
                          taskState: data.task?.state ?? 'queued',
                          taskDetail: action === 'retry' ? '已重新排队' : '已批准，准备执行',
                          liveStatus: action === 'retry' ? '后台任务重新执行中' : '后台任务执行中',
                        }
                      : m
                  ),
                }
              : s
          )
        );
        void followTask(sessionId, msg.id, msg.taskId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '任务操作失败');
    }
  };

  return { followTask, probeTask, taskSeqRef, handleTaskAction };
}
