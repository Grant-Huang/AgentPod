import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  Check,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { ChatSession } from '../shared/types';
import { SIDEBAR_COMPACT_WIDTH, SIDEBAR_DEFAULT_WIDTH } from '../shared/sidebarLayout';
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
  /** 正在生成回复的会话 id（来自按会话统计的流计数），用于在行首显示“运行中”圆点 */
  streamingSessionIds?: string[];
  /** 侧栏宽度（px），由分割线拖拽控制 */
  width?: number;
  /**
   * 悬浮预览模式（侧栏折叠后，悬停在展开按钮上弹出的浮层）：
   * 顶栏最左的按钮变成“展开”，点击后以默认宽度恢复侧栏。
   */
  peek?: boolean;
  /** ⋯ 菜单打开 / 关闭时通知外层（浮层需要在菜单打开期间保持不消失） */
  onMenuOpenChange?: (open: boolean) => void;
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

/** 今天显示时分，更早显示 月/日 */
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

/** “⋯”菜单的固定定位坐标（菜单挂在 body 上，避免被侧栏的滚动容器裁切） */
interface RowMenuState {
  sessionId: string;
  top: number;
  left: number;
}

const ROW_MENU_WIDTH = 148;
// 菜单高度的估算值：4 个选项 + 分割线 + 内边距，仅用于判断“靠近底部时向上展开”
const ROW_MENU_HEIGHT = 156;

export function ChatHistorySidebar({
  sessions,
  activeSessionId,
  streamingSessionIds = [],
  width = SIDEBAR_DEFAULT_WIDTH,
  peek = false,
  onMenuOpenChange,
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
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  // 菜单里“删除”需要二次点击确认，3 秒内不点击自动复原
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const compact = width < SIDEBAR_COMPACT_WIDTH;
  const queryLower = searchQuery.trim().toLowerCase();

  const closeMenu = () => {
    setMenu(null);
    setConfirmDelete(false);
  };

  // 把菜单开关状态同步给外层
  useEffect(() => {
    onMenuOpenChange?.(menu !== null);
  }, [menu !== null]);

  // 菜单打开期间：点外部 / Esc / 列表滚动 / 窗口变化 → 关闭
  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        // “⋯”按钮自己会处理开关，这里不抢
        if ((e.target as HTMLElement).closest('[data-row-menu-trigger]')) return;
        closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('resize', closeMenu);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('resize', closeMenu);
    };
  }, [menu]);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = setTimeout(() => setConfirmDelete(false), 3000);
    return () => clearTimeout(t);
  }, [confirmDelete]);

  const openMenuFor = (sessionId: string, trigger: HTMLElement) => {
    if (menu?.sessionId === sessionId) {
      closeMenu();
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const openUp = rect.bottom + 4 + ROW_MENU_HEIGHT > window.innerHeight;
    setConfirmDelete(false);
    setMenu({
      sessionId,
      top: openUp ? Math.max(8, rect.top - 4 - ROW_MENU_HEIGHT) : rect.bottom + 4,
      left: Math.max(8, rect.right - ROW_MENU_WIDTH),
    });
  };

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

  /** 行首图标：运行中 → 蓝色圆点；对比会话 → A/B 评测图标；普通会话 → 会话气泡 */
  const renderLeadingIcon = (session: ChatSession, isActive: boolean) => {
    if (streamingSessionIds.includes(session.id)) {
      return (
        <span className="w-4 h-4 flex items-center justify-center shrink-0" title="正在生成回复">
          <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
        </span>
      );
    }
    const tone = isActive ? 'text-slate-800' : 'text-slate-400';
    return session.mode === 'compare' ? (
      <AbCompareIcon className={`w-4 h-4 shrink-0 ${tone}`} />
    ) : (
      <MessageSquare className={`w-3.5 h-3.5 shrink-0 ${tone}`} strokeWidth={1.5} />
    );
  };

  const renderSessionRow = (session: ChatSession) => {
    const isActive = session.id === activeSessionId;
    const isRenaming = renamingId === session.id;
    const isCompare = session.mode === 'compare';
    const menuOpen = menu?.sessionId === session.id;
    const turnCount = isCompare
      ? session.comparePairs?.length || 0
      : session.messages.filter((m) => m.role === 'user').length;

    return (
      <div
        key={session.id}
        className={`group relative rounded-lg border transition-colors ${
          isActive || menuOpen
            ? 'border-slate-300 bg-white shadow-2xs'
            : 'border-transparent hover:border-slate-200/80 hover:bg-white/80'
        }`}
      >
        {isRenaming ? (
          <div className="flex items-center gap-1 px-2 h-8">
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
          // 单行布局：[类型图标] 标题 (轮数) …… 时间 [⋯]
          <div className="flex items-center gap-1 h-8 pl-2.5 pr-1">
            <button
              type="button"
              onClick={() => onSelectSession(session.id)}
              title={session.title}
              className="min-w-0 flex-1 h-full flex items-center gap-1.5 text-left"
            >
              {renderLeadingIcon(session, isActive)}
              <span
                className={`text-xs truncate ${
                  isActive ? 'font-semibold text-slate-900' : 'font-medium text-slate-700'
                }`}
              >
                {session.title}
              </span>
              {turnCount > 0 && (
                <span className="shrink-0 text-[11px] text-slate-400 tabular-nums">({turnCount})</span>
              )}
            </button>

            {!compact && (
              <span className="shrink-0 text-[10px] text-slate-400 tabular-nums">
                {formatTimeShort(session.updatedAt)}
              </span>
            )}

            {/* ⋯ 的位置始终预留，只切换透明度，标题宽度不会跳动；触屏设备（无悬停）始终显示 */}
            <button
              type="button"
              data-row-menu-trigger
              onClick={(e) => {
                e.stopPropagation();
                openMenuFor(session.id, e.currentTarget);
              }}
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={`w-6 h-6 shrink-0 rounded flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-opacity focus-visible:opacity-100 [@media(hover:none)]:opacity-100 ${
                isActive || menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        )}
      </div>
    );
  };

  const menuSession = menu ? sessions.find((s) => s.id === menu.sessionId) : undefined;

  /** 菜单项统一样式；删除也用普通灰色，只靠上方分割线与其他项区分 */
  const menuItemClass =
    'w-full flex items-center gap-2 px-2.5 h-8 rounded-md text-xs text-slate-700 hover:bg-slate-100 transition-colors text-left';

  return (
    <aside
      style={{ width }}
      className="shrink-0 border-r border-slate-200 bg-slate-50/75 flex flex-col h-full overflow-hidden"
    >
      {/* 顶栏（h-12，与右侧工作区顶栏对齐）：左 = 收起按钮 + 名称；右 = 搜索 / 新建会话 / 新建对比 */}
      <div className="h-12 shrink-0 px-3 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onCollapseSidebar}
            title={peek ? '展开并固定侧栏' : '收起左侧栏'}
            aria-label={peek ? '展开并固定侧栏' : '收起左侧栏'}
            className="w-7 h-7 -ml-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
          >
            {peek ? (
              <PanelLeftOpen className="w-4 h-4" strokeWidth={1.5} />
            ) : (
              <PanelLeftClose className="w-4 h-4" strokeWidth={1.5} />
            )}
          </button>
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
            <MessageSquarePlus className="w-4 h-4" strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={onCreateCompareSession}
            title="新建对比会话（A/B 模型对比）"
            aria-label="新建对比会话"
            className="w-7 h-7 rounded-md text-slate-600 hover:text-blue-700 hover:bg-blue-50/70 flex items-center justify-center transition-colors"
          >
            <AbCompareIcon className="w-[18px] h-[18px]" badge="plus" />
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
            {queryLower ? '没有匹配的会话记录' : '暂无活跃会话，点击右上角新建'}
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

      {/* ⋯ 菜单：挂在 body 上用 fixed 定位，避免被列表的 overflow 裁切 */}
      {menu &&
        menuSession &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ position: 'fixed', top: menu.top, left: menu.left, width: ROW_MENU_WIDTH }}
            className="z-50 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                onTogglePinSession(menuSession.id);
                closeMenu();
              }}
            >
              {menuSession.pinned ? (
                <PinOff className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              ) : (
                <Pin className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              )}
              {menuSession.pinned ? '取消置顶' : '置顶'}
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                setRenamingId(menuSession.id);
                setRenameDraft(menuSession.title);
                closeMenu();
              }}
            >
              <Pencil className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              重命名
            </button>
            <button
              type="button"
              role="menuitem"
              className={menuItemClass}
              onClick={() => {
                onToggleArchiveSession(menuSession.id);
                closeMenu();
              }}
            >
              {menuSession.archived ? (
                <ArchiveRestore className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              ) : (
                <Archive className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              )}
              {menuSession.archived ? '取消归档' : '归档'}
            </button>
            <div role="separator" className="my-1 h-px bg-slate-200" />
            <button
              type="button"
              role="menuitem"
              className={`${menuItemClass} ${confirmDelete ? 'font-semibold text-slate-900 bg-slate-100' : ''}`}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                onDeleteSession(menuSession.id);
                closeMenu();
              }}
            >
              <Trash2 className="w-3.5 h-3.5 text-slate-500" strokeWidth={1.5} />
              {confirmDelete ? '再点一次确认删除' : '删除'}
            </button>
          </div>,
          document.body
        )}
    </aside>
  );
}
