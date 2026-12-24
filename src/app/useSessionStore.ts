/** 会话数据的唯一持有者：会话列表、当前会话、输入草稿和前台流；保存到本地也在这里。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import type { ChatSession } from '../shared/types';
import { SESSIONS_STORAGE_KEY, loadInitialSessions } from './appStorage';
import { isTaskPending } from './chatView';

export type SessionStore = ReturnType<typeof useSessionStore>;

export function useSessionStore() {
  const initialSessionBundle = useMemo(() => loadInitialSessions(), []);
  const [sessions, setSessions] = useState<ChatSession[]>(initialSessionBundle.sessions);
  const [activeSessionId, setActiveSessionId] = useState<string>(initialSessionBundle.activeId);

  // 输入框草稿按会话保存（键为会话 ID）：切换会话不会把未发送的文字带到另一个会话
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // 前台流式状态按会话隔离：一个会话在等回复时，其他会话仍可发送；后台任务不占用输入
  // 单会话允许“补充”消息并发，因此每个会话可有多个前台流：用控制器集合管理，停止时一并中止
  const [streamCounts, setStreamCounts] = useState<Record<string, number>>({});
  const abortControllersRef = useRef(new Map<string, Set<AbortController>>());
  const beginStream = (sessionId: string, controller: AbortController) => {
    const set = abortControllersRef.current.get(sessionId) ?? new Set<AbortController>();
    set.add(controller);
    abortControllersRef.current.set(sessionId, set);
    setStreamCounts((prev) => ({ ...prev, [sessionId]: set.size }));
  };
  const endStream = (sessionId: string, controller: AbortController) => {
    const set = abortControllersRef.current.get(sessionId);
    set?.delete(controller);
    setStreamCounts((prev) => ({ ...prev, [sessionId]: set?.size ?? 0 }));
  };

  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.id === activeSessionId) ||
      sessions.find((s) => s.scope !== 'desktop') ||
      sessions[0],
    [sessions, activeSessionId]
  );

  const activeSessionIdForDraft = activeSession?.id;
  const input = activeSessionIdForDraft ? (drafts[activeSessionIdForDraft] ?? '') : '';
  /** 只写入当前会话的草稿；空串直接移除键，避免 map 无限增长 */
  const setInput = (value: string) => {
    if (!activeSessionIdForDraft) return;
    setDrafts((prev) => {
      if (value === '' && !(activeSessionIdForDraft in prev)) return prev;
      const next = { ...prev };
      if (value === '') delete next[activeSessionIdForDraft];
      else next[activeSessionIdForDraft] = value;
      return next;
    });
  };

  const isStreaming = activeSession ? (streamCounts[activeSession.id] ?? 0) > 0 : false;
  /** 会话是否在执行：前台回复进行中，或有尚未结束的后台任务（后台任务不占用前台流） */
  const sessionBusy = (s: ChatSession): boolean =>
    (streamCounts[s.id] ?? 0) > 0 || s.messages.some(isTaskPending);
  const isBusy = activeSession ? sessionBusy(activeSession) : false;
  const isCompareSession = activeSession?.mode === 'compare';
  const messages = activeSession?.messages || [];
  const workbook = activeSession?.workbook || null;
  const documents = activeSession?.documents || [];
  const contextConfig = activeSession?.contextConfig || DEFAULT_CONTEXT_CONFIG;

  useEffect(() => {
    try {
      const toSave = sessions.slice(0, 30).map((s) => ({
        ...s,
        messages: s.messages.map((m) => ({ ...m, isStreaming: false })),
      }));
      localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore storage quota errors
    }
  }, [sessions]);

  const updateSession = useCallback(
    (sessionId: string, updater: (prev: ChatSession) => ChatSession, touchTimestamp = true) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...updater(s),
                updatedAt: touchTimestamp ? new Date().toISOString() : s.updatedAt,
              }
            : s
        )
      );
    },
    []
  );

  return {
    sessions, setSessions, activeSessionId, setActiveSessionId, activeSession, updateSession,
    input, setInput, setDrafts,
    streamCounts, abortControllersRef, beginStream, endStream,
    isStreaming, isBusy, sessionBusy, isCompareSession,
    messages, workbook, documents, contextConfig,
  };
}
