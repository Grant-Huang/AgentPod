/**
 * 回答完成后在后台判断「这一轮有没有值得长期记的内容」，并负责用户点击后的保存。
 *
 * 放在应用层而不是消息组件里：用户在回答生成中切走会话，组件会卸载，判断仍要照常进行。
 * 只处理本次打开页面后亲眼看到「生成中 → 完成」的回答，历史消息不会回头补判（省调用）。
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type {
  ChatMessage,
  ChatSession,
  CognitionSnapshotView,
  GatewaySettings,
  MemoryCandidate,
} from '../shared/types';

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data as T;
}

/** 仍在生成，或后台任务还没到终态 */
function isPending(m: ChatMessage): boolean {
  return Boolean(
    m.isStreaming ||
      m.taskState === 'queued' ||
      m.taskState === 'running' ||
      m.taskState === 'awaiting_approval'
  );
}

export function useReplyMemory({
  sessions,
  setSessions,
  settings,
  onSnapshot,
}: {
  sessions: ChatSession[];
  setSessions: Dispatch<SetStateAction<ChatSession[]>>;
  settings: GatewaySettings;
  onSnapshot: (snapshot: CognitionSnapshotView) => void;
}): (message: ChatMessage) => Promise<void> {
  const watching = useRef(new Set<string>());

  const patchMessage = useCallback(
    (messageId: string, patch: Partial<ChatMessage>) => {
      setSessions((list) =>
        list.map((s) =>
          s.messages.some((m) => m.id === messageId)
            ? { ...s, messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) }
            : s
        )
      );
    },
    [setSessions]
  );

  useEffect(() => {
    for (const session of sessions) {
      // 对照实验与桌面对话不做记忆提示
      if (session.scope === 'desktop' || (session.mode && session.mode !== 'single')) continue;
      let userPrompt = '';
      for (const m of session.messages) {
        if (m.role === 'user') userPrompt = m.content.trim();
        if (m.role !== 'assistant') continue;
        if (isPending(m)) {
          watching.current.add(m.id);
          continue;
        }
        if (!watching.current.delete(m.id)) continue;
        const failed = m.stopped || m.error || (m.taskState && m.taskState !== 'completed');
        // 模型本轮已经自己记过了（save_memory），不重复提示
        if (failed || m.savedMemories?.length || !userPrompt || !m.content.trim()) continue;
        postJson<{ candidates: MemoryCandidate[] }>('/api/cognition/memories/detect', {
          userPrompt,
          assistantReply: m.content,
          workbookName: session.workbook?.fileName,
          settings,
        })
          .then(({ candidates }) => {
            if (candidates.length > 0) patchMessage(m.id, { memoryCandidates: candidates });
          })
          // 后台判断失败不打扰用户：不出现图标即可，要记仍可直接说「请记住…」
          .catch((err) => console.warn('记忆识别失败', err));
      }
    }
  }, [sessions, settings, patchMessage]);

  return useCallback(
    async (message: ChatMessage) => {
      const { results, snapshot } = await postJson<{
        results: Array<{ action: 'created' | 'updated' | 'disputed' }>;
        snapshot: CognitionSnapshotView;
      }>('/api/cognition/memories/commit', { candidates: message.memoryCandidates });
      onSnapshot(snapshot);
      const count = (action: string) => results.filter((r) => r.action === action).length;
      const parts = [
        count('created') && `已沉淀 ${count('created')} 条`,
        count('updated') && `已合并去重 ${count('updated')} 条`,
        count('disputed') && `${count('disputed')} 条冲突待裁决`,
      ].filter(Boolean);
      patchMessage(message.id, {
        memoryCandidates: undefined,
        memorySaveNote: `${parts.join(' · ')}（查看中心）`,
      });
    },
    [onSnapshot, patchMessage]
  );
}
