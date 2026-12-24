/** 会话标题：显示、点铅笔改名。编辑状态只在这里；换会话时由外层用 key 重置。 */
import { Check, Pencil } from 'lucide-react';
import { useState } from 'react';
import { isConfirmEnter } from '../../shared/ime';
import type { ChatSession } from '../../shared/types';

interface SessionTitleProps {
  session: ChatSession | undefined;
  isCompareSession: boolean;
  shiftLine: string;
  onRename: (sessionId: string, title: string) => void;
}

export function SessionTitle({ session, isCompareSession, shiftLine, onRename }: SessionTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  if (editing && session) {
    const commit = () => {
      if (draft.trim()) onRename(session.id, draft.trim());
      setEditing(false);
    };
    return (
      <div className="flex items-center gap-1.5 max-w-md flex-1">
        <input
          autoFocus
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isConfirmEnter(e)) {
              commit();
            }
            if (e.key === 'Escape') setEditing(false);
          }}
          onBlur={commit}
          className="flex-1 min-w-0 rounded border border-blue-500 px-2 py-1 text-sm font-semibold text-slate-900 focus:outline-none"
        />
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            commit();
          }}
          className="p-1 rounded text-blue-600 hover:bg-blue-50"
        >
          <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 min-w-0">
      <h1 className="text-sm font-semibold text-slate-900 truncate">
        {session?.title || '新会话'}
      </h1>
      {isCompareSession && (
        <span className="px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50/70 text-[11px] font-medium text-indigo-700 shrink-0">
          对照实验
        </span>
      )}
      {shiftLine && (
        <span className="text-[11px] text-slate-500 truncate" title={shiftLine}>
          {shiftLine}
        </span>
      )}
      {session && (
        <button
          type="button"
          onClick={() => {
            setDraft(session.title);
            setEditing(true);
          }}
          title="重命名当前会话"
          className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
        >
          <Pencil className="w-3 h-3" strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}
