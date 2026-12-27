/** 上下文抽屉：编辑指定会话的附件、规则和摘要。 */
import type { SessionStore } from '../../app/useSessionStore';
import type { ChatSession } from '../../shared/types';
import { ContextDrawer, DEFAULT_CONTEXT_CONFIG } from '../ContextDrawer';

interface SessionContextDrawerProps {
  open: boolean;
  sessions: ChatSession[];
  session: ChatSession | undefined;
  updateSession: SessionStore['updateSession'];
  onClose: () => void;
  onQuickPrompt: (prompt: string) => void;
}

export function SessionContextDrawer({ open, sessions, session, updateSession, onClose, onQuickPrompt }: SessionContextDrawerProps) {
  return (
    <ContextDrawer
      open={open}
      reuseSources={session && session.scope !== 'desktop' && !session.documents.length
        ? sessions.filter(s => s.id !== session.id && s.scope !== 'desktop' && s.documents.length > 0)
        : []}
      onReuseDocuments={id => {
        const source = sessions.find(s => s.id === id && s.scope !== 'desktop');
        if (!source || !session || session.scope === 'desktop') return;
        updateSession(session.id, s => s.documents.length ? s : { ...s, documents: [...source.documents] });
      }}
      workbook={session?.workbook ?? null}
      documents={session?.documents ?? []}
      contextConfig={session?.contextConfig ?? DEFAULT_CONTEXT_CONFIG}
      rollingSummary={session?.rollingSummary}
      summarizedCount={session?.summarizedCount}
      onClose={onClose}
      onUpdateContextConfig={(next) => {
        if (!session) return;
        updateSession(session.id, (s) => ({ ...s, contextConfig: next }), false);
      }}
      onUpdateRollingSummary={(summary) => {
        if (!session) return;
        const clean = summary.trim();
        updateSession(
          session.id,
          (s) => ({
            ...s,
            rollingSummary: clean || undefined,
            summarizedCount: clean ? s.summarizedCount : 0,
          }),
          false
        );
      }}
      onClearWorkbook={() => {
        if (!session) return;
        updateSession(session.id, (s) => ({ ...s, workbook: null }));
      }}
      onRemoveDocument={(docId) => {
        if (!session) return;
        updateSession(session.id, (s) => ({
          ...s,
          documents: s.documents.filter((d) => d.docId !== docId),
        }));
      }}
      onUpdateDocumentSummary={(updated) => {
        if (!session) return;
        updateSession(session.id, (s) => ({
          ...s,
          documents: s.documents.map((d) => (d.docId === updated.docId ? updated : d)),
        }));
      }}
      onAddManualDocument={(created) => {
        if (!session) return;
        updateSession(session.id, (s) => ({
          ...s,
          documents: [...s.documents, created],
        }));
      }}
      onQuickPrompt={onQuickPrompt}
    />
  );
}
