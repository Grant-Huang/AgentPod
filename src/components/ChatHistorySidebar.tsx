import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  Check,
  LayoutDashboard,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { DESKTOP_CATEGORY_LABELS, type DesktopSummary } from '../shared/desktopTypes';
import type { ChatSession } from '../shared/types';
import { SIDEBAR_COMPACT_WIDTH, SIDEBAR_DEFAULT_WIDTH } from '../shared/sidebarLayout';
import { isConfirmEnter } from '../shared/ime';
import {
  CompareSessionIcon,
  CompareSessionPlusIcon,
  SessionIcon,
  SessionPlusIcon,
} from './SessionIcons';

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
  sidebarMode?: 'sessions' | 'desktop';
  onChangeSidebarMode?: (mode: 'sessions' | 'desktop') => void;
  desktops?: DesktopSummary[];
  archivedDesktopCount?: number;
  activeDesktopId?: string | null;
  activeDesignSessionId?: string | null;
  desktopSessions?: ChatSession[];
  activeDesktopSessionId?: string;
  onSelectDesktop?: (desktopId: string) => void;
  onCreateDesktop?: () => void;
  /** 空清单时隐藏新建入口，避免自动或重复创建设计会话 */
  showCreateDesktop?: boolean;
  onOpenArchiveLibrary?: () => void;
  onTogglePinDesktop?: (desktopId: string) => void;
  onRequestRemoveDesktop?: (desktop: DesktopSummary) => void;
  onCreateDesktopSession?: () => void;
  onSelectDesktopSession?: (sessionId: string) => void;
  onSelectDesignSession?: (sessionId: string) => void;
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
  sidebarMode,
  onChangeSidebarMode,
  desktops = [],
  archivedDesktopCount = 0,
  activeDesktopId = null,
  activeDesignSessionId = null,
  desktopSessions = [],
  activeDesktopSessionId = '',
  onSelectDesktop,
  onCreateDesktop,
  showCreateDesktop = true,
  onOpenArchiveLibrary,
  onTogglePinDesktop,
  onRequestRemoveDesktop,
  onCreateDesktopSession,
  onSelectDesktopSession,
  onSelectDesignSession,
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
  const [internalMode, setInternalMode] = useState<'sessions' | 'desktop'>('sessions');
  const mode = sidebarMode ?? internalMode;
  const setMode = (next: 'sessions' | 'desktop') => {
    setInternalMode(next);
    onChangeSidebarMode?.(next);
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [desktopSearchOpen, setDesktopSearchOpen] = useState(false);
  const [desktopSearchQuery, setDesktopSearchQuery] = useState('');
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
    return false;
  };

  const generalSessions = sessions.filter((s) => s.scope !== 'desktop');

  const activeList = generalSessions
    .filter((s) => !s.archived && matchesSearch(s))
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) {
        return a.pinned ? -1 : 1;
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });

  const archivedList = generalSessions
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

  /** 行首图标：运行中 → 蓝色圆点；设计会话 → Sparkles；对比会话 → A/B 评测图标；普通会话 → 会话气泡 */
  const renderLeadingIcon = (session: ChatSession, isActive: boolean) => {
    if (streamingSessionIds.includes(session.id)) {
      return (
        <span className="w-4 h-4 flex items-center justify-center shrink-0" title="正在生成回复">
          <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
        </span>
      );
    }
    const tone = isActive ? 'text-slate-800' : 'text-slate-400';
    if (session.mode === 'desktop_design') {
      return <Sparkles className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-blue-600' : 'text-slate-400'}`} strokeWidth={1.6} />;
    }
    return session.mode === 'compare' ? (
      <CompareSessionIcon className={`w-4 h-4 shrink-0 ${tone}`} />
    ) : (
      <SessionIcon className={`w-4 h-4 shrink-0 ${tone}`} />
    );
  };

  const renderSessionRow = (
    session: ChatSession,
    opts?: { selectedId?: string; onPick?: (id: string) => void },
  ) => {
    const isActive = session.id === (opts?.selectedId ?? activeSessionId);
    const isRenaming = renamingId === session.id;
    const isCompare = session.mode === 'compare';
    const isDesign = session.mode === 'desktop_design';
    const menuOpen = menu?.sessionId === session.id;
    const turnCount = isDesign
      ? session.desktopDesignRounds?.length || 0
      : isCompare
        ? session.compareExperiments?.length || 0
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
                // 输入法组合中（确认拼音候选）的 Enter 不算确认重命名
                if (isConfirmEnter(e)) commitRename(session.id);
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
              onClick={() => (opts?.onPick ? opts.onPick(session.id) : onSelectSession(session.id))}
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
      {/* 第一排（h-12，与右侧工作区顶栏对齐）：左 = 收起按钮 + 名称，右 = 「会话 | 工作桌面」切换。 */}
      <div className="h-12 shrink-0 px-3 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onCollapseSidebar}
            title={peek ? '展开并固定侧栏' : '收起左侧栏'}
            aria-label={peek ? '展开并固定侧栏' : '收起左侧栏'}
            className="w-7 h-7 -ml-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
          >
            <PanelLeft className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <span className="text-sm font-bold tracking-tight text-slate-900 font-display truncate">
            AgentPod
          </span>
        </div>
        {/* 两个图标的切换：只放图标，侧栏拖窄时不会被挤掉；aria-pressed 标明当前模式 */}
        <div className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5 shrink-0" role="group" aria-label="侧栏模式" data-testid="sidebar-mode-toggle">
          {([
            { id: 'sessions', label: '会话', Icon: MessageSquare },
            { id: 'desktop', label: '工作桌面', Icon: LayoutDashboard },
          ] as const).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              title={label}
              aria-label={label}
              aria-pressed={mode === id}
              className={`w-7 h-6 rounded-md flex items-center justify-center transition-colors ${
                mode === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          ))}
        </div>
      </div>

      {mode === 'sessions' ? (
        <>
      {/* 第二排：整行「新建会话」+ 新建对照 + 搜索（侧栏很窄时文字截断，图标不挤掉） */}
      <div className="shrink-0 px-2.5 py-2 flex items-center gap-1 border-b border-slate-200 bg-white" data-testid="sidebar-actions">
        <button
          type="button"
          onClick={onCreateNewSession}
          title="新建会话"
          aria-label="新建会话"
          className="flex-1 min-w-0 h-8 px-2 rounded-md text-sm text-slate-700 hover:text-slate-900 hover:bg-slate-100 flex items-center gap-2 transition-colors"
        >
          <SessionPlusIcon className="w-[18px] h-[18px] shrink-0" />
          <span className="truncate">新建会话</span>
        </button>

        <button
          type="button"
          onClick={onCreateCompareSession}
          title="新建对照实验（A/B，一次只改一个变量）"
          aria-label="新建对照实验"
          className="w-8 h-8 shrink-0 rounded-md text-slate-600 hover:text-blue-700 hover:bg-blue-50/70 flex items-center justify-center transition-colors"
        >
          <CompareSessionPlusIcon className="w-[18px] h-[18px]" />
        </button>

        <button
          type="button"
          onClick={() => {
            setSearchOpen((v) => !v);
            if (searchOpen) setSearchQuery('');
          }}
          title="搜索会话"
          aria-label="搜索会话"
          className={`w-8 h-8 shrink-0 rounded-md flex items-center justify-center transition-colors ${
            searchOpen
              ? 'bg-slate-100 text-slate-900'
              : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Search className="w-4 h-4" strokeWidth={1.5} />
        </button>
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
            {pinnedSessions.map((s) => renderSessionRow(s))}
          </div>
        )}

        <div className="space-y-0.5">
          {pinnedSessions.length > 0 && normalSessions.length > 0 && (
            <div className="px-2 py-1 text-[10px] font-medium text-slate-400 uppercase tracking-wider">
              最近会话
            </div>
          )}
          {normalSessions.map((s) => renderSessionRow(s))}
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
            {showArchived && <div className="space-y-0.5">{archivedList.map((s) => renderSessionRow(s))}</div>}
          </div>
        )}
      </div>

        </>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col" data-testid="desktop-sidebar">
          {/* 工作桌面模式动作条：+ 新建桌面 + 历史桌面库 + 搜索 */}
          <div className="shrink-0 px-2.5 py-2 flex items-center gap-1 border-b border-slate-200 bg-white">
            {showCreateDesktop && (
            <button
              type="button"
              onClick={() => onCreateDesktop?.()}
              className="flex-1 min-w-0 h-8 px-2 rounded-md text-sm text-slate-700 hover:text-slate-900 hover:bg-slate-100 flex items-center gap-2 transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0 text-slate-600" strokeWidth={1.75} />
              <span className="truncate">新建桌面</span>
            </button>
            )}
            {onOpenArchiveLibrary && (
              <button
                type="button"
                onClick={onOpenArchiveLibrary}
                title={`个人历史桌面库（仅自己可见 · ${archivedDesktopCount} 个归档）`}
                className="h-8 px-2 shrink-0 rounded-md flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors tabular-nums"
              >
                <Archive className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>历史库</span>
                {archivedDesktopCount > 0 && (
                  <span className="font-mono text-[11px] text-slate-400">{archivedDesktopCount}</span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setDesktopSearchOpen((v) => !v);
                if (desktopSearchOpen) setDesktopSearchQuery('');
              }}
              title="搜索工作桌面"
              className={`w-8 h-8 shrink-0 rounded-md flex items-center justify-center transition-colors ${
                desktopSearchOpen || desktopSearchQuery
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Search className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          {desktopSearchOpen && (
            <div className="shrink-0 px-2.5 py-2 border-b border-slate-200 bg-white">
              <div className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 h-8 focus-within:border-blue-500 focus-within:bg-white">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
                <input
                  autoFocus
                  type="text"
                  value={desktopSearchQuery}
                  onChange={(e) => setDesktopSearchQuery(e.target.value)}
                  placeholder="搜索工作桌面..."
                  className="flex-1 min-w-0 bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                />
                {desktopSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setDesktopSearchQuery('')}
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 上半区：工作桌面清单 */}
          <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-3">
            {(() => {
              const q = desktopSearchQuery.trim().toLowerCase();
              const filteredDesktops = desktops.filter(
                (d) => !q || d.name.toLowerCase().includes(q) || d.description.toLowerCase().includes(q),
              );
              const pinnedList = filteredDesktops.filter((d) => d.pinned);
              const regularList = filteredDesktops.filter((d) => !d.pinned);

              const renderDesktopRow = (d: DesktopSummary) => {
                const isSelected = d.id === activeDesktopId;
                return (
                  <div
                    key={d.id}
                    className={`group rounded-lg border px-2 py-1.5 transition-colors ${
                      isSelected
                        ? 'border-slate-300 bg-white shadow-2xs'
                        : 'border-transparent hover:border-slate-200/80 hover:bg-white/80'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectDesktop?.(d.id)}
                        className="flex-1 min-w-0 text-left flex items-center gap-1.5"
                      >
                        <LayoutDashboard
                          className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-blue-600' : 'text-slate-400'}`}
                          strokeWidth={1.5}
                        />
                        <span
                          className={`text-xs truncate ${
                            isSelected ? 'font-semibold text-slate-900' : 'font-medium text-slate-700'
                          }`}
                        >
                          {d.name}
                        </span>
                      </button>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onTogglePinDesktop?.(d.id)}
                          title={d.pinned ? '取消置顶' : '置顶'}
                          className={`p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 ${
                            d.pinned ? 'opacity-100 text-slate-600' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          {d.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRequestRemoveDesktop?.(d)}
                          title="归档或删除桌面"
                          className="p-1 rounded hover:bg-slate-100 opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-1 pl-5 flex items-center justify-between gap-1 text-[10px] text-slate-400">
                      <span className="truncate">
                        {DESKTOP_CATEGORY_LABELS[d.category]}
                        {d.worldIds.length > 0 ? ` · ${d.worldIds[0]}` : d.builtInSample ? ' · 示例' : ''}
                      </span>
                      <span className="shrink-0">
                        {d.hasWriteOps ? '可写' : '已固化'}
                      </span>
                    </div>
                  </div>
                );
              };

              return (
                <>
                  {filteredDesktops.length === 0 ? (
                    <div className="px-3 py-6 text-center text-xs text-slate-400">
                      {q ? '没有匹配的工作桌面' : '暂无工作桌面'}
                    </div>
                  ) : (
                    <>
                      {pinnedList.length > 0 && (
                        <div className="space-y-0.5">
                          <div className="px-2 pb-1 text-[11px] font-medium text-slate-400">置顶桌面</div>
                          {pinnedList.map(renderDesktopRow)}
                        </div>
                      )}
                      {regularList.length > 0 && (
                        <div className="space-y-0.5">
                          <div className="px-2 pb-1 text-[11px] font-medium text-slate-400">运营桌面清单</div>
                          {regularList.map(renderDesktopRow)}
                        </div>
                      )}
                    </>
                  )}
                </>
              );
            })()}
          </div>

          {/* 下半区：桌面设计会话与当前桌面专属历史会话（留在工作桌面内） */}
          <div className="shrink-0 max-h-[42%] border-t border-slate-200 bg-slate-50/90 flex flex-col">
            <div className="px-3 py-1.5 flex items-center justify-between border-b border-slate-200/70">
              <span className="text-[11px] font-medium text-slate-500">桌面设计与历史会话</span>
              <div className="flex items-center gap-2">
                {activeDesktopId && (
                  <button
                    type="button"
                    onClick={() => onCreateDesktopSession?.()}
                    title="新建当前桌面分析会话"
                    className="inline-flex items-center gap-0.5 text-[11px] text-blue-600 hover:text-blue-800 font-medium"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新对话</span>
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-2 py-1.5 space-y-0.5">
              {desktopSessions.filter((s) => !s.archived).length === 0 ? (
                <div className="px-2 py-3 text-center text-[11px] text-slate-400">
                  暂无桌面设计或历史对话
                </div>
              ) : (
                desktopSessions
                  .filter((s) => !s.archived)
                  .sort((a, b) => {
                    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
                    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
                  })
                  .map((s) =>
                    renderSessionRow(s, {
                      selectedId:
                        s.mode === 'desktop_design'
                          ? activeDesignSessionId || undefined
                          : activeDesktopSessionId,
                      onPick: (id) =>
                        s.mode === 'desktop_design'
                          ? onSelectDesignSession?.(id)
                          : onSelectDesktopSession?.(id),
                    }),
                  )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottom-Left Footer: User Profile Icon + Settings Icon Only */}
      {(() => {
        const TOKEN_QUOTA = 10_000_000;
        const safeTokens = Math.max(0, totalGlobalTokens);
        const ratio = Math.min(1, safeTokens / TOKEN_QUOTA);
        const pct = (safeTokens / TOKEN_QUOTA) * 100;
        const pctText = pct === 0 ? '0%' : pct < 0.1 ? '<0.1%' : pct >= 100 ? `${Math.round(pct)}%` : `${pct.toFixed(pct < 10 ? 1 : 0)}%`;
        const compactTokens =
          safeTokens >= 1_000_000
            ? `${(safeTokens / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
            : safeTokens >= 1_000
              ? `${(safeTokens / 1_000).toFixed(safeTokens < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
              : String(safeTokens);
        const radius = 5.5;
        const circumference = 2 * Math.PI * radius;
        const dashOffset = circumference * (1 - ratio);
        const ringColor = ratio >= 1 ? '#dc2626' : ratio >= 0.8 ? '#d97706' : '#2563eb';
        return (
      <div className="h-12 shrink-0 px-3 border-t border-slate-200 bg-white flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onOpenUserModal}
          title={`AgentNexus桌面版 · Token 用量 ${safeTokens.toLocaleString('zh-CN')} / ${TOKEN_QUOTA.toLocaleString('zh-CN')}（${pctText}）`}
          className="flex items-center gap-2 min-w-0 px-1.5 py-1 rounded-md hover:bg-slate-100 transition-colors text-left"
        >
          <div className="w-7 h-7 rounded-full border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-700 shrink-0">
            <User className="w-3.5 h-3.5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-900 truncate">AgentNexus桌面版</div>
            <div
              className="flex items-center gap-1.5 text-[10px] text-slate-500 tabular-nums truncate mt-0.5"
              role="progressbar"
              aria-label="全局 Token 用量进度"
              aria-valuenow={Math.round(safeTokens)}
              aria-valuemin={0}
              aria-valuemax={TOKEN_QUOTA}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 14 14"
                className="shrink-0 -rotate-90"
                aria-hidden="true"
                data-testid="sidebar-token-ring"
              >
                <circle
                  cx="7"
                  cy="7"
                  r={radius}
                  fill="none"
                  stroke="#e2e8f0"
                  strokeWidth="2"
                />
                <circle
                  cx="7"
                  cy="7"
                  r={radius}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <span className="truncate">{pctText} · {compactTokens} / 10M</span>
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="工作台系统设置（模型 · 路由与执行 · 记忆与词典）"
          aria-label="设置"
          className="w-8 h-8 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 flex items-center justify-center transition-colors shrink-0"
        >
          <Settings className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
        );
      })()}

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
