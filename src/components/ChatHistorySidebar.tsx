import { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { ChatSession } from '../shared/types';
import { AbCompareIcon } from './AbCompareIcon';

export function AgentPodLogo({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* Multi-Agent Personal Work Desktop: outer desktop frame + 3 interconnected agent pods */}
      <rect x="2.75" y="3.5" width="18.5" height="14.5" rx="2.5" />
      <path d="M8.5 20.5h7" />
      <path d="M12 18v2.5" />
      <rect x="6" y="7" width="4.25" height="4.25" rx="1" />
      <rect x="13.75" y="7" width="4.25" height="4.25" rx="1" />
      <rect x="9.875" y="12.25" width="4.25" height="3.25" rx="0.9" />
      <path d="M10.25 9.125h3.5" />
      <path d="M8.125 11.25L10.5 13" />
      <path d="M15.875 11.25L13.5 13" />
    </svg>
  );
}

interface ChatHistorySidebarProps {
  sessions: ChatSession[];
  activeSessionId: string;
  totalGlobalTokens: number;
  onCreateNewSession: () => void;
  onCreateCompareSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onTogglePinSession: (sessionId: string) => void;
  onToggleArchiveSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, nextTitle: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onCollapseSidebar: () => void;
  onOpenSettings: () => void;
  onOpenUserModal: () => void;
}

function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    }
    return `${d.getMonth() + 1}/${d.getDate()}`;
  } catch {
    return '';
  }
}

export function ChatHistorySidebar({
  sessions,
  activeSessionId,
  totalGlobalTokens,
  onCreateNewSession,
  onCreateCompareSession,
  onSelectSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onRenameSession,
  onDeleteSession,
  onCollapseSidebar,
  onOpenSettings,
  onOpenUserModal,
}: ChatHistorySidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const queryLower = searchQuery.trim().toLowerCase();

  const matchesSearch = (s: ChatSession) => {
    if (!queryLower) return true;
    if (s.title.toLowerCase().includes(queryLower)) return true;
    if (s.messages.some((m) => m.content.toLowerCase().includes(queryLower))) return true;
    if (
      s.comparePairs?.some(
        (p) =>
          p.userMessage.content.toLowerCase().includes(queryLower) ||
          p.responseA.content.toLowerCase().includes(queryLower) ||
          p.responseB.content.toLowerCase().includes(queryLower)
      )
    ) {
      return true;
    }
    return false;
  };

  const activeList = sessions
    .filter((s) => !s.archived && matchesSearch(s))
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

  const archivedList = sessions
    .filter((s) => s.archived && matchesSearch(s))
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  const pinnedSessions = activeList.filter((s) => s.pinned);
  const normalSessions = activeList.filter((s) => !s.pinned);

  const commitRename = (sessionId: string) => {
    const trimmed = renameDraft.trim();
    if (trimmed) {
      onRenameSession(sessionId, trimmed);
    }
    setRenamingId(null);
  };

  const renderSessionRow = (session: ChatSession) => {
    const isActive = session.id === activeSessionId;
    const isRenaming = renamingId === session.id;
    const isCompare = session.mode === 'compare';
    const turnCount = isCompare
      ? session.comparePairs?.length || 0
      : session.messages.filter((m) => m.role === 'user').length;

    return (
      <div
        key={session.id}
        className={`group relative rounded-lg px-2.5 py-2 transition-colors border ${
          isActive
            ? 'border-slate-300 bg-white shadow-2xs'
            : 'border-transparent hover:border-slate-200/80 hover:bg-white/80'
        }`}
      >
        {isRenaming ? (
          <div className="flex items-center gap-1">
            <input
              autoFocus
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename(session.id);
                if (e.key === 'Escape') setRenamingId(null);
              }}
              onBlur={() => commitRename(session.id)}
              className="flex-1 min-w-0 rounded border border-blue-500 bg-white px-2 py-1 text-xs text-slate-900 focus:outline-none"
            />
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commitRename(session.id);
              }}
              className="p-1 rounded text-blue-600 hover:bg-blue-50"
              aria-label="确认重命名"
            >
              <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onSelectSession(session.id)}
              className="min-w-0 flex-1 text-left"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`text-xs truncate ${
                    isActive ? 'font-semibold text-slate-900' : 'font-medium text-slate-700'
                  }`}
                >
                  {session.title}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400 tabular-nums truncate">
                {session.pinned && <span className="text-blue-600 font-medium">置顶 ·</span>}
                {isCompare && <span className="text-indigo-600 font-medium">A/B 对比 ·</span>}
                <span>{turnCount > 0 ? `${turnCount} 轮` : isCompare ? '对比会话' : '新会话'}</span>
                <span>·</span>
                <span>{formatTimeShort(session.updatedAt)}</span>
              </div>
            </button>

            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePinSession(session.id);
                }}
                title={session.pinned ? '取消置顶' : '置顶会话'}
                className={`p-1 rounded transition-colors ${
                  session.pinned
                    ? 'text-blue-600 hover:bg-blue-50'
                    : 'text-slate-400 hover:text-slate-800 hover:bg-slate-100'
                }`}
              >
                {session.pinned ? (
                  <PinOff className="w-3 h-3" strokeWidth={1.5} />
                ) : (
                  <Pin className="w-3 h-3" strokeWidth={1.5} />
                )}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingId(session.id);
                  setRenameDraft(session.title);
                }}
                title="重命名"
                className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors"
              >
                <Pencil className="w-3 h-3" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleArchiveSession(session.id);
                }}
                title={session.archived ? '取消归档' : '归档会话'}
                className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors"
              >
                {session.archived ? (
                  <ArchiveRestore className="w-3 h-3" strokeWidth={1.5} />
                ) : (
                  <Archive className="w-3 h-3" strokeWidth={1.5} />
                )}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteSession(session.id);
                }}
                title="删除会话"
                className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
              >
                <Trash2 className="w-3 h-3" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="w-[268px] shrink-0 border-r border-slate-200 bg-slate-50/75 flex flex-col h-full overflow-hidden">
      {/* Top Row (h-12 aligned with right workspace header): AgentPod Logo + Search / New / Collapse */}
      <div className="h-12 shrink-0 px-3 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AgentPodLogo className="w-5 h-5 text-blue-600 shrink-0" />
          <span className="text-sm font-bold tracking-tight text-slate-900 font-display truncate">
            AgentPod
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setSearchOpen((v) => !v);
              if (searchOpen) setSearchQuery('');
            }}
            title="搜索会话"
            aria-label="搜索会话"
            className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors ${
              searchOpen
                ? 'bg-slate-100 text-slate-900'
                : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Search className="w-4 h-4" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={onCreateNewSession}
            title="新建会话"
            aria-label="新建会话"
            className="w-7 h-7 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors"
          >
            <Plus className="w-4 h-4" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            onClick={onCreateCompareSession}
            title="新建对照实验（A/B，一次只改一个变量）"
            aria-label="新建对照实验"
            className="w-7 h-7 rounded-md text-slate-600 hover:text-blue-700 hover:bg-blue-50/70 flex items-center justify-center transition-colors"
          >
            <AbCompareIcon className="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            onClick={onCollapseSidebar}
            title="收起左侧栏"
            aria-label="收起左侧栏"
            className="w-7 h-7 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors"
          >
            <PanelLeftClose className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {/* Collapsible Search Input */}
      {searchOpen && (
        <div className="px-2.5 pt-2.5 pb-1 shrink-0">
          <div className="relative flex items-center">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none"
              strokeWidth={1.5}
            />
            <input
              autoFocus
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索会话标题或内容..."
              className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-7 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-slate-400 hover:text-slate-700"
                aria-label="清空搜索"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Session List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {pinnedSessions.length > 0 && (
          <div className="space-y-0.5">
            <div className="px-2 py-1 text-[10px] font-medium text-slate-400 uppercase tracking-wider">
              置顶
            </div>
            {pinnedSessions.map(renderSessionRow)}
          </div>
        )}

        <div className="space-y-0.5">
          {pinnedSessions.length > 0 && normalSessions.length > 0 && (
            <div className="px-2 py-1 text-[10px] font-medium text-slate-400 uppercase tracking-wider">
              最近会话
            </div>
          )}
          {normalSessions.map(renderSessionRow)}
        </div>

        {activeList.length === 0 && (
          <div className="px-3 py-6 text-center text-xs text-slate-400">
            {queryLower ? '没有匹配的会话记录' : '暂无活跃会话，点击右上角「+」新建'}
          </div>
        )}

        {archivedList.length > 0 && (
          <div className="pt-2 border-t border-slate-200/80 space-y-1">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="w-full px-2 py-1 flex items-center justify-between text-[11px] text-slate-500 hover:text-slate-900 transition-colors"
            >
              <span>已归档会话</span>
              <span className="tabular-nums text-[10px] text-slate-400">
                {archivedList.length} · {showArchived ? '收起' : '展开'}
              </span>
            </button>
            {showArchived && <div className="space-y-0.5">{archivedList.map(renderSessionRow)}</div>}
          </div>
        )}
      </div>

      {/* Bottom-Left Footer: User Profile Icon + Settings Icon Only */}
      <div className="h-12 shrink-0 px-3 border-t border-slate-200 bg-white flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onOpenUserModal}
          title="个人空间 · 记忆与 Token 用量"
          className="flex items-center gap-2 min-w-0 px-1.5 py-1 rounded-md hover:bg-slate-100 transition-colors text-left"
        >
          <div className="w-7 h-7 rounded-full border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-700 shrink-0">
            <User className="w-3.5 h-3.5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-900 truncate">个人工作台</div>
            <div className="text-[10px] text-slate-400 tabular-nums truncate">
              {totalGlobalTokens > 0
                ? `${totalGlobalTokens.toLocaleString('zh-CN')} tokens`
                : '记忆 · 用量 · 偏好'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="设置（模型网关 · 技能中心 · 工具中心）"
          aria-label="设置"
          className="w-8 h-8 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center transition-colors shrink-0"
        >
          <Settings className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </aside>
  );
}
