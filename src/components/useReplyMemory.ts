/**
 * 回答完成后在后台判断「这一轮有没有值得长期记的内容」，并负责用户点击后的保存。
 *
 * 放在应用层而不是消息组件里：用户在回答生成中切走会话，组件会卸载，判断仍要照常进行。
 * 只处理本次打开页面后亲眼看到「生成中 → 完成」的回答，历史消息不会回头补判（省调用）。
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { cognitionKinds } from '../shared/types';
import type {
  ChatMessage,
  ChatSession,
  CognitionSnapshotView,
  GatewaySettings,
  MemoryCandidate,
  MemoryDecision,
  MemoryReview,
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
}) {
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
          workbookId: session.workbook?.workbookId,
          settings,
        })
          .then(({ candidates }) => {
            if (!candidates.length) return;
            // 后台请求可能乱序完成，按写入时的会话去重。
            setSessions(list => list.map(current => {
              if (current.id !== session.id) return current;
              const pending = current.messages.flatMap(msg => msg.memoryCandidates ?? []);
              const fresh = candidates.filter(c => !pending.some(p => p.category === c.category &&
                p.workbookId === c.workbookId && p.content === c.content));
              if (!fresh.length) return current;
              return { ...current, messages: current.messages.map(msg =>
                msg.id === m.id ? { ...msg, memoryCandidates: fresh } : msg) };
            }));
          })
          // 后台判断失败不打扰用户：不出现图标即可，要记仍可直接说「请记住…」
          .catch((err) => console.warn('记忆识别失败', err));
      }
    }
  }, [sessions, settings, setSessions]);

  return useCallback(
    async (message: ChatMessage, request: ReviewRequest): Promise<MemoryReview> => {
      const candidates = message.memoryCandidates ?? [];
      if (request.kind !== 'confirm') {
        return postJson('/api/cognition/memories/preview', {
          candidates: [candidates[request.index]], merge: request.kind === 'merge',
          settings: { lightweight: settings.lightweight },
        });
      }

      // 每一条仍走独立的版本核对与审批。失败项保留，重试时不重复提交成功项。
      const failed: MemoryCandidate[] = [];
      const errors: string[] = [];
      const notes: string[] = [];
      let section: ChatMessage['cognitionSection'];
      for (const { index, decision } of request.decisions) {
        const candidate = candidates[index];
        const kind = cognitionKinds[candidate.category][0];
        try {
          const { snapshot } = await postJson<{ snapshot: CognitionSnapshotView }>(
            '/api/cognition/memories/commit', { candidates: [candidate], confirmed: true, decision }
          );
          onSnapshot(snapshot);
          notes.push(kind === 'soul' ? '提案待审批' : decision.glossaryStatus === 'pending' ? '词条待确认' : '已保存');
          if (!section || kind === 'soul' || (decision.glossaryStatus === 'pending' && section !== 'soul'))
            section = kind === 'memory' ? 'cognition' : kind;
        } catch (err) {
          failed.push(candidate);
          errors.push(`${candidate.key}：${err instanceof Error ? err.message : '提交失败'}`);
        }
      }
      patchMessage(message.id, {
        memoryCandidates: failed,
        ...(notes.length ? { cognitionSection: section, memorySaveNote: notes.length > 1 && notes.every(n => n === '已保存')
          ? `已保存 ${notes.length} 条（查看中心）` : notes.join(' · ') + '（查看中心）' } : {}),
      });
      if (errors.length) throw new Error(errors.join('；'));
      return {};
    },
    [onSnapshot, patchMessage, settings]
  );
}

export type ReviewRequest =
  | { kind: 'preview' | 'merge'; index: number }
  | { kind: 'confirm'; decisions: { index: number; decision: MemoryDecision }[] };

export type ReplyMemoryAction = ReturnType<typeof useReplyMemory>;
