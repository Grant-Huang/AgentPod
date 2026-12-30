import { HOME_ID, workspaceCapabilities } from '../shared/componentDraft';
import {useComponentDraft} from './ComponentDraft';
import {RuntimeGrid} from './LayoutPreview';
import { HomeBoard } from './HomeBoard';
import { describeTimeColumns, runProgressLabel } from '../shared/worldTime.ts';
import type { SuggestionsState } from '../app/useDesktopSuggestions';
import { DesktopSuggestionPicker, type SuggestionPick } from './DesktopSuggestionPicker';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Code2,
  Download,
  LayoutDashboard,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Paintbrush,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  getDesktopTabKey,
  type DesktopDesignConfig,
  type DesktopDesignRound,
  type DesktopLiveStatus,
  type DesktopSolidifyOptions,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import type { DesktopDesignSpec } from '../shared/desktopSpec';
import type { ChatSession, ChatMessage } from '../shared/types';
import { deriveLayoutManifestFromDesktopManifest } from '../shared/desktopLayoutManifest';
import { DeclarativeLiveDesktop } from './DeclarativeLiveDesktop';
import { DesktopEvidenceTags } from './DesktopEvidenceTags';
import { describeDesktopReconcile, formatCanvasContext, formatReadEvidenceExport, type DesktopReadRecord } from '../shared/desktopReadLog';
import { formatInteractionContext, type DesktopControlValue, type DesktopQuote } from '../shared/desktopQuote';
import { DesktopDesignSessionView } from './DesktopDesignSessionView';
import { DesktopFloatingChat, type FloatingChatMode } from './DesktopFloatingChat';
import { HeaderToast } from './HeaderToast';
import type { DesktopEntryDecision } from '../shared/desktopEntry';

/** 首页先列几条分析建议，全部在资产中心 */
const HOME_SUGGESTION_LIMIT = 6;

interface DesktopWorkspaceProps {
  drafts: Record<string, string>;
  setDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onContinue: (prompt: string) => void;
  focusButton: ReactNode;
  designComponents: ReactNode;
  homeState: ReturnType<typeof import('./ComponentDraft').useComponentDraft>;
  /** 完整全屏：不画顶部标签栏（左侧栏由 App 按同一状态隐藏） */
  fullscreen: boolean;
  onFullscreenChange: (next: boolean) => void;
  allDesktops: DesktopSummary[];
  openTabs: DesktopTabState[];
  activeTabId: string | null;
  activeDesktop: OperationsDesktop | null;
  desktopDetails: Record<string, OperationsDesktop>;
  desktopLoad?: { traceId: string; error?: string };
  desktopListFailure: { traceId: string; error: string } | null;
  /** 清单尚未返回时为 loading；失败时只允许重试 */
  desktopListStatus: 'loading' | 'failed' | 'ready';
  /** 无运行桌面时的唯一建议；有桌面时仍用于关闭最后一个标签后的恢复 */
  entryDecision: DesktopEntryDecision;
  /** 按已接入来源核对过的分析；没有可用项时不传 */
  suggestions?: SuggestionsState;
  /** 选中一条建议：新建设计会话并带上已核验的方案 */
  onStartSuggestion: (text: string, pick: SuggestionPick) => void;
  onRetryDesktopList: () => void;
  /** 顶部第一排右侧操作区（与普通会话一致：Token 数、资产与能力、上下文） */
  headerActions?: ReactNode;
  historyOff?: boolean;
  onHistoryOff?: (off: boolean) => void;
  onDesktopSuggestion: (suggestion: 'layout' | 'preview' | 'organize' | 'assets' | 'start_chat') => void;
  sessions: ChatSession[];
  loadingDesktop: boolean;
  streamingSessionIds: string[];
  /** 规格对话正在等助手回复的设计会话 */
  designTurnPendingIds: string[];
  /** 当左侧栏收起时，顶部标签栏左侧渲染 CollapsedSidebarPeek */
  collapsedSidebarPeek?: ReactNode;
  /** 当前激活桌面的专属会话列表（scope === 'desktop' && desktopId === activeTabId） */
  desktopSessions: ChatSession[];
  activeDesktopSession: ChatSession | null;
  chatBusy: boolean;
  onSelectTab: (tabKey: string) => void;
  onCloseTab: (tabKey: string) => void;
  onOpenDesktopTab: (
    desktopId: string,
    opts?: { params?: Record<string, string | number | boolean>; sourceDesktop?: DesktopSummary }
  ) => void;
  onClearTabRefresh: (tabKey: string) => void;
  onStartDesignSession: (targetDesktop?: OperationsDesktop, request?: string) => void;
  onDraftChanged?: () => void;
  onLayoutRequest?: (command: import('../shared/desktopIntent').LayoutCommand) => string;
  onUpdateDesignConfig: (sessionId: string, next: DesktopDesignConfig) => void;
  /** 设计会话提交一条发言（规格对话，不生成页面） */
  onSubmitDesignMessage: (sessionId: string, text: string, pick?: SuggestionPick) => void;
  /** 点「可生成」卡片：按规格生成一版 */
  onGenerateDesign: (sessionId: string, spec: DesktopDesignSpec) => void;
  /** 失败的版本按它自己的规格重新生成 */
  onRegenerateDesignRound: (sessionId: string, round: DesktopDesignRound) => void;
  onAbortDesignRound: (sessionId: string) => void;
  onSolidifyDesignRound: (
    sessionId: string,
    round: DesktopDesignRound,
    opts: DesktopSolidifyOptions
  ) => Promise<void>;
  onUploadDesignDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDesignDocument: (sessionId: string, docId: string) => void;
  onSelectDesktopSession: (sessionId: string) => void;
  onCreateDesktopSession: (desktop: OperationsDesktop, keepInput?: boolean) => ChatSession;
  /** canvasContext：画布最近读取的数据（由宿主从服务端结果记录），随这一次提问附给 agent；没有读取记录时为空 */
  onSendDesktopChat: (
    desktop: OperationsDesktop,
    session: ChatSession,
    prompt: string,
    canvasContext?: string
  ) => Promise<void>;
  onStopDesktopChat: (session: ChatSession) => void;
  onRetryDesktopTask: (session: ChatSession, message: ChatMessage) => void;
  onUploadDesktopDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDesktopDocument: (sessionId: string, docId: string) => void;
}

export function DesktopWorkspace({
  onContinue,
  drafts,
  setDrafts,
  focusButton,
  designComponents,
  homeState,
  fullscreen,
  onFullscreenChange,
  allDesktops,
  openTabs,
  activeTabId,
  activeDesktop,
  desktopDetails,
  desktopLoad,
  desktopListFailure,
  desktopListStatus,
  entryDecision,
  onRetryDesktopList,
  headerActions,
  historyOff,
  onHistoryOff,
  onDesktopSuggestion,
  suggestions,
  onStartSuggestion,
  sessions,
  loadingDesktop,
  streamingSessionIds,
  designTurnPendingIds,
  collapsedSidebarPeek,
  desktopSessions,
  activeDesktopSession,
  chatBusy,
  onSelectTab,
  onCloseTab,
  onOpenDesktopTab,
  onClearTabRefresh,
  onStartDesignSession,
  onDraftChanged,
  onLayoutRequest,
  onUpdateDesignConfig,
  onSubmitDesignMessage,
  onGenerateDesign,
  onRegenerateDesignRound,
  onAbortDesignRound,
  onSolidifyDesignRound,
  onUploadDesignDocuments,
  onRemoveDesignDocument,
  onSelectDesktopSession,
  onCreateDesktopSession,
  onSendDesktopChat,
  onStopDesktopChat,
  onRetryDesktopTask,
  onUploadDesktopDocuments,
  onRemoveDesktopDocument,
}: DesktopWorkspaceProps) {
  // 各桌面画布最近的读取记录。提问时从 ref 取最新记录；同时写入 state，供对账提示和导出使用
  const readLogsRef = useRef<Record<string, DesktopReadRecord[]>>({});
  const [readLogsByDesktop, setReadLogsByDesktop] = useState<Record<string, DesktopReadRecord[]>>({});
  // 页面上筛选控件的当前值（页面自报，已校验），同样只在提问那一刻取
  const controlsRef = useRef<Record<string, DesktopControlValue[]>>({});
  // 用户引用的一段内容：同一时刻只有一个，记着它属于哪个桌面（切走再切回仍在，发送一次后清除）
  const [quoteState, setQuoteState] = useState<{ desktopId: string; quote: DesktopQuote } | null>(null);
  const activeTab = useMemo(
    () => openTabs.find((t) => getDesktopTabKey(t) === activeTabId) ?? null,
    [openTabs, activeTabId]
  );
  // 所有设计会话的历史轮次：只用来估计"整轮通常要多久"（同模型、本机真实记录）
  const historyRounds = useMemo(
    () => sessions.flatMap((s) => (s.mode === 'desktop_design' ? (s.desktopDesignRounds ?? []) : [])),
    [sessions]
  );
  const activeDesignSession = useMemo(
    () =>
      activeTab?.kind === 'design' && activeTab.designSessionId
        ? (sessions.find((s) => s.id === activeTab.designSessionId) ?? null)
        : null,
    [activeTab, sessions]
  );
  const designTargetDesktop = useMemo(() => {
    const tid = activeDesignSession?.desktopDesignConfig?.targetDesktopId;
    return tid ? (desktopDetails[tid] ?? null) : null;
  }, [activeDesignSession?.desktopDesignConfig?.targetDesktopId, desktopDetails]);

  const [refreshSeq, setRefreshSeq] = useState(0);
  const [statusByDesktop, setStatusByDesktop] = useState<Record<string, DesktopLiveStatus>>({});
  const [navPick, setNavPick] = useState<{
    candidates: DesktopSummary[];
    params: Record<string, string | number | boolean>;
  } | null>(null);
  const loadFailure = desktopLoad?.error ? desktopLoad : desktopListFailure;
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const [sourceInspectOpen, setSourceInspectOpen] = useState(false);
  const [designToolsOpen, setDesignToolsOpen] = useState(false);
  const [chatDockMode, setChatDockMode] = useState<FloatingChatMode>('compact');
  /** 新引用直接替换旧的；展开会话框，用户立刻能补一句问题 */
  const quoteToChat = (quote: DesktopQuote) => {
    if (!activeDesktop) return;
    setQuoteState({ desktopId: activeDesktop.id, quote });
    setChatDockMode('expanded');
  };
  const [chatDockDragging, setChatDockDragging] = useState(false);

  const canvasContainerRef = useRef<HTMLDivElement | null>(null);

  // 全屏时按 Esc 退出。右上角另有常显的收起图标。
  // 输入法组字中的 Esc 只是取消候选词，不能当作退出
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented) onFullscreenChange(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, onFullscreenChange]);

  // 切换桌面时重置局部临时横幅
  useEffect(() => {
    setNavPick(null);
    setBannerMsg(null);
  }, [activeDesktop?.id]);

  // 若某个标签页标记了 needsRefresh（例如关联 World 数据发生变化），切回时自动触发刷新
  useEffect(() => {
    if (activeTab?.needsRefresh && activeTab.kind !== 'design') {
      setRefreshSeq((n) => n + 1);
      onClearTabRefresh(getDesktopTabKey(activeTab));
    }
  }, [activeTab, onClearTabRefresh]);

  const activeVersion = activeDesktop
    ? (activeDesktop.versions.find((v) => v.id === activeDesktop.activeVersionId) ?? null)
    : null;
  const composition=activeVersion?.composition;
  const published = useComponentDraft(
    activeDesktop?.id || '',
    !!composition?.items.length || !!composition?.split,
    true,
    activeVersion?.id
  );
  const liveStatus = activeDesktop ? statusByDesktop[activeDesktop.id] : undefined;
  const progressLabel = runProgressLabel(liveStatus?.timeContext);
  const [shiftLine, setShiftLine] = useState('');
  const boundWorldId = activeVersion?.manifest.worldIds[0];
  useEffect(() => {
    if (!boundWorldId) {
      setShiftLine('');
      return;
    }
    let cancelled = false;
    const load = () => {
      fetch(`/api/world/shift-window?world_id=${encodeURIComponent(boundWorldId)}`)
        .then((res) => res.json())
        .then(
          (body: {
            relative_window?: {
              current_shift?: {
                kind?: string;
                label?: string;
                shiftDate?: string;
                startLocal?: string;
                endLocal?: string;
                reason?: string;
              };
              time_base_note?: string;
              data_cutoff_note?: string;
            };
          }) => {
            if (cancelled) return;
            const shift = body.relative_window?.current_shift;
            const note = body.relative_window?.time_base_note || body.relative_window?.data_cutoff_note;
            const line =
              shift?.kind === 'resolved'
                ? `${shift.label} ${shift.shiftDate}（${shift.startLocal} ～ ${shift.endLocal}）`
                : shift?.reason || '班次不可用';
            setShiftLine(note ? `${line} · ${note}` : line);
          }
        )
        .catch(() => {
          if (!cancelled) setShiftLine('班次窗口读取失败');
        });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [boundWorldId]);
  const statusText = [
    liveStatus?.source,
    liveStatus ? describeTimeColumns(liveStatus).business : null,
    shiftLine,
    !liveStatus?.source && activeVersion?.manifest.worldIds.length
      ? `绑定世界: ${activeVersion.manifest.worldIds.join(', ')}`
      : null,
    !liveStatus?.source && !activeVersion?.manifest.worldIds.length ? activeDesktop?.description : null,
  ]
    .filter(Boolean)
    .join(' · ');
  /** 绑定的世界当前不可用（来自桌面列表接口）：已固化桌面的面板会读不到数据，要把原因说清楚（issue #121） */
  const affectedWorlds = activeDesktop
    ? allDesktops.find((d) => d.id === activeDesktop.id)?.affectedWorlds
    : undefined;
  const activeReadLog = activeDesktop ? (readLogsByDesktop[activeDesktop.id] ?? []) : [];
  const reconcileNote = describeDesktopReconcile(activeReadLog);

  const exportReadEvidence = () => {
    if (!activeDesktop) return;
    const payload = formatReadEvidenceExport(readLogsRef.current[activeDesktop.id] ?? []);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDesktop.id.replace(/[^\p{L}\p{N}_-]/gu, '_')}-read-evidence.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const chatKey = activeDesktopSession?.id ?? 'pending:' + activeDesktop?.id;
  const writeDraft = (key: string, value: string) => setDrafts((prev) => ({ ...prev, [key]: value }));
  const isHome = activeDesktop?.id === HOME_ID;
  useEffect(() => {
    setSourceInspectOpen(false);
    setDesignToolsOpen(false);
  }, [activeDesktop?.id]);
  useEffect(() => {
    setChatDockMode(activeDesktopSession?.id ? 'expanded' : 'compact');
  }, [activeDesktopSession?.id, activeDesktop?.id]);
  const hideTabBar = fullscreen && Boolean(activeDesktop);
  const headerToast = (
    <HeaderToast
      message={
        loadFailure
          ? { type: 'err', text: `${loadFailure.error}（追踪编号：${loadFailure.traceId}）` }
          : bannerMsg
            ? { type: 'err', text: bannerMsg }
            : null
      }
      onClose={() => setBannerMsg(null)}
      testId="desktop-header-toast"
    />
  );

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
      {/* 顶部多标签页栏（h-12 与左侧边栏第一行高度对齐）。
          全屏且桌面已就绪时换成零高容器：错误提示仍能浮出；桌面加载中则保留整行 */}
      {hideTabBar ? (
        <div className="relative h-0 shrink-0">{headerToast}</div>
      ) : (
        <div className="relative h-12 shrink-0 px-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
          {headerToast}
          <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar">
            {collapsedSidebarPeek && (
              <div className="flex items-center shrink-0 pr-2 border-r border-slate-200">
                {collapsedSidebarPeek}
              </div>
            )}

            {openTabs.map((tab) => {
              const tabKey = getDesktopTabKey(tab);
              const isDesign = tab.kind === 'design';
              const designSess = isDesign ? sessions.find((s) => s.id === tab.designSessionId) : undefined;
              const summary = !isDesign ? allDesktops.find((d) => d.id === tab.desktopId) : undefined;
              const isActive = tabKey === activeTabId;
              const tabTitle = isDesign
                ? designSess?.title || 'G-UI 设计会话'
                : tab.desktopId === HOME_ID
                  ? '首页'
                  : summary?.name || '工作桌面';
              const isStreamingDesign =
                isDesign && tab.designSessionId ? streamingSessionIds.includes(tab.designSessionId) : false;

              return (
                <div
                  key={tabKey}
                  className={`group inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-xs transition-colors shrink-0 max-w-[230px] ${
                    isActive
                      ? 'bg-white border-slate-300 text-slate-900 font-semibold shadow-2xs'
                      : 'bg-transparent border-transparent text-slate-600 hover:bg-white/70 hover:text-slate-900'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectTab(tabKey)}
                    className="inline-flex items-center gap-1.5 min-w-0 truncate text-left"
                  >
                    {isStreamingDesign ? (
                      <span
                        className="w-2 h-2 rounded-full bg-blue-500 animate-pulse shrink-0"
                        title="正在生成设计原型"
                      />
                    ) : isDesign ? (
                      <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : (
                      <LayoutDashboard className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
                    )}
                    <span className="truncate">{tabTitle}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onCloseTab(tabKey)}
                    title="关闭标签页"
                    aria-label={`关闭 ${tabTitle}`}
                    className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 opacity-75 group-hover:opacity-100"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
          {headerActions && <div className="flex items-center gap-2 shrink-0">{headerActions}</div>}
        </div>
      )}

      {/* 全屏后，标签栏里的全屏图标变为浮在右上角的收起图标。
          放在这里而不是副顶栏内，查看源码、切换桌面等状态下位置都不变 */}
      {hideTabBar && (
        <button
          type="button"
          onClick={() => onFullscreenChange(false)}
          title="退出全屏（Esc）"
          aria-label="退出全屏"
          data-testid="desktop-exit-fullscreen"
          className="absolute top-2 right-2 z-30 w-7 h-7 rounded-md border border-slate-200 bg-white/95 text-slate-600 shadow-md hover:text-slate-900 hover:bg-white inline-flex items-center justify-center"
        >
          <Minimize2 className="w-4 h-4" strokeWidth={1.5} />
        </button>
      )}

      {/* 主体：设计会话视图 / 无标签占位 / 加载 / 桌面画布 + 浮动桌面会话 */}
      {activeTab?.kind === 'design' && activeDesignSession ? (
        <DesktopDesignSessionView
          key={activeDesignSession.id}
          promptDraft={drafts[activeDesignSession.id]}
          setPromptDraft={(value) => writeDraft(activeDesignSession.id, value)}
          focusButton={focusButton}
          designComponents={designComponents}
          draftCount={homeState.draft?.items.length ?? 0}
          session={activeDesignSession}
          allDesktops={allDesktops}
          targetDesktop={designTargetDesktop}
          historyRounds={historyRounds}
          isRunning={streamingSessionIds.includes(activeDesignSession.id)}
          onUpdateConfig={(next) => onUpdateDesignConfig(activeDesignSession.id, next)}
          turnPending={designTurnPendingIds.includes(activeDesignSession.id)}
          onSubmitMessage={(text, pick) => onSubmitDesignMessage(activeDesignSession.id, text, pick)}
          onGenerate={(spec) => onGenerateDesign(activeDesignSession.id, spec)}
          onRegenerate={(round) => onRegenerateDesignRound(activeDesignSession.id, round)}
          onAbortRound={() => onAbortDesignRound(activeDesignSession.id)}
          onSolidifyRound={(round, opts) => onSolidifyDesignRound(activeDesignSession.id, round, opts)}
          onUploadDocuments={onUploadDesignDocuments}
          onRemoveDocument={onRemoveDesignDocument}
          onOpenDesktop={(deskId) => onOpenDesktopTab(deskId)}
        />
      ) : desktopListStatus === 'loading' || (loadingDesktop && !activeDesktop) ? (
        <div
          className="flex-1 flex items-center justify-center gap-2 text-sm text-slate-500"
          data-testid="desktop-entry-loading"
        >
          <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
          <span>{desktopListStatus === 'loading' ? '正在读取工作桌面清单…' : '正在加载工作桌面…'}</span>
        </div>
      ) : desktopListStatus === 'failed' && !activeDesktop ? (
        <div
          className="flex-1 flex flex-col items-center justify-center gap-3 p-6 bg-slate-50/40"
          data-testid="desktop-entry-failed"
        >
          <p className="text-sm text-slate-700">{desktopListFailure?.error ?? '无法加载桌面列表'}</p>
          <button
            type="button"
            onClick={() => onRetryDesktopList()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors"
          >
            重试
          </button>
        </div>
      ) : !activeDesktop ? (
        <div
          className="flex-1 flex items-center justify-center p-6 bg-slate-50/40"
          data-testid="desktop-entry-suggest"
        >
          {entryDecision.kind === 'suggest' ? (
            <div className="max-w-md text-center space-y-3">
              <p className="text-base font-medium text-slate-900">{entryDecision.title}</p>
              <p className="text-sm text-slate-600">{entryDecision.detail}</p>
              {/* 已收集组件或预览草稿优先，不拿新建议打断 */}
              {suggestions &&
                (entryDecision.suggestion === 'assets' || entryDecision.suggestion === 'organize') && (
                  <DesktopSuggestionPicker
                    data={suggestions}
                    limit={HOME_SUGGESTION_LIMIT}
                    onStart={onStartSuggestion}
                  />
                )}
              <button
                type="button"
                onClick={() => onDesktopSuggestion(entryDecision.suggestion)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors"
              >
                {entryDecision.actionLabel}
              </button>
              <label className="block text-xs text-slate-500">
                <input type="checkbox" checked={!historyOff} onChange={(e) => onHistoryOff?.(!e.target.checked)} />{' '}
                使用本机会话摘要建议桌面
              </label>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              <span>正在打开工作桌面…</span>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* 桌面副顶栏（一行）：来源、业务时间与数据证据标签在左，刷新、更多、会话开关在右 */}
          <div
            className={`shrink-0 pl-4 ${hideTabBar ? 'pr-12' : 'pr-4'} relative py-1 border-b border-slate-200 bg-white flex flex-wrap md:flex-nowrap items-center justify-between gap-2 text-xs`}
          >
            <div className="flex grow basis-full md:basis-0 flex-wrap items-center gap-1.5 min-w-0">
              {activeDesktop.builtInSample && (
                <span className="shrink-0 px-2 py-0.5 rounded border border-blue-200 bg-blue-50 text-blue-700 font-medium">
                  示例桌面
                </span>
              )}
              {activeTab?.sourceDesktopId && (
                <button
                  type="button"
                  onClick={() => onOpenDesktopTab(activeTab.sourceDesktopId!)}
                  className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>返回 {activeTab.sourceDesktopName || '来源看板'}</span>
                </button>
              )}
              {activeTab?.params && Object.keys(activeTab.params).length > 0 && (
                <span
                  className="shrink-0 max-w-[240px] truncate px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 font-mono text-[11px]"
                  title={Object.entries(activeTab.params)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')}
                >
                  联动入参:{' '}
                  {Object.entries(activeTab.params)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')}
                </span>
              )}
              {progressLabel && (
                <span className="shrink-0 rounded bg-sky-50 px-2 py-0.5 font-medium text-sky-900 tabular-nums">
                  {progressLabel}
                </span>
              )}
              {/* 只放来源、业务时间和班次；采集、站点、本机接收等在「数据范围」里分列。
                  至少留 22rem：来源与业务时间必须看得到，宁可让标签换到第二行；手机宽度下整段换行，不截断 */}
              <span className="min-w-0 grow basis-[min(22rem,100%)] text-slate-500 md:truncate" title={statusText}>
                {statusText}
              </span>
              <DesktopEvidenceTags status={liveStatus} shiftLine={shiftLine}>
                <button
                  type="button"
                  onClick={exportReadEvidence}
                  title="导出当前桌面的读取证据（业务截止、站点投影与本机接收保持分列）"
                  data-testid="desktop-export-evidence"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                >
                  <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
                  导出证据
                </button>
              </DesktopEvidenceTags>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {!isHome && (
                <>
                  <button
                    type="button"
                    onClick={() => {setRefreshSeq((n) => n + 1);if(composition&&!published.busy)void published.reload()}}
                    title="刷新当前桌面数据"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span className="hidden sm:inline">刷新</span>
                  </button>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setDesignToolsOpen((v) => !v)}
                      aria-expanded={designToolsOpen}
                      data-testid="desktop-more-tools"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                    >
                      更多
                    </button>
                    {designToolsOpen && (
                      <div className="absolute right-0 top-full mt-1 z-20 w-40 rounded-md border border-slate-200 bg-white shadow-lg py-1">
                        <button
                          type="button"
                          onClick={() => {
                            setDesignToolsOpen(false);
                            onStartDesignSession(activeDesktop);
                          }}
                          className="w-full text-left px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <Paintbrush className="w-3.5 h-3.5" strokeWidth={1.5} />
                          重新设计
                        </button>
                        {workspaceCapabilities.inspectSource && (
                          <button
                            type="button"
                            onClick={() => {
                              setDesignToolsOpen(false);
                              setSourceInspectOpen((v) => !v);
                            }}
                            className="w-full text-left px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                          >
                            <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                            {sourceInspectOpen ? '返回画布' : '查看源码'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}
              <button
                type="button"
                data-desktop-chat-toggle
                onClick={() =>
                  setChatDockMode((prev) =>
                    prev === 'minimized' ? 'compact' : prev === 'compact' ? 'expanded' : 'minimized'
                  )
                }
                title={
                  chatDockMode === 'minimized'
                    ? '恢复桌面会话小窗（输入框 + 一行历史）'
                    : chatDockMode === 'compact'
                      ? '展开当前桌面专属悬浮会话'
                      : '收起到右下角会话图标'
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition-colors ${
                  chatDockMode !== 'minimized'
                    ? 'border-blue-300 bg-blue-50 text-blue-700 font-medium'
                    : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>桌面会话</span>
                {desktopSessions.length > 0 && (
                  <span className="font-mono text-[11px] tabular-nums">{desktopSessions.length}</span>
                )}
              </button>
              {!hideTabBar && (
                <button
                  type="button"
                  onClick={() => onFullscreenChange(true)}
                  title="全屏（隐藏侧栏和标签栏）"
                  aria-label="全屏显示桌面"
                  data-testid="desktop-enter-fullscreen"
                  className="w-7 h-7 shrink-0 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 inline-flex items-center justify-center"
                >
                  <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              )}
            </div>
          </div>

          {reconcileNote && (
            <div
              className="shrink-0 px-4 py-1.5 border-b border-amber-200 bg-amber-50 text-xs text-amber-900"
              data-testid="desktop-reconcile"
            >
              {reconcileNote}
            </div>
          )}

          {navPick && (
            <div className="shrink-0 px-4 py-2 border-b border-blue-200 bg-blue-50 text-xs text-blue-900 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">请选择要跳转的目标工作桌面：</span>
                {navPick.candidates.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onOpenDesktopTab(c.id, {
                        params: navPick.params,
                        sourceDesktop: {
                          ...activeDesktop,
                          activeVersionNumber: activeVersion?.versionNumber ?? null,
                          activeVersionStarred: Boolean(activeVersion?.starred),
                          hasWriteOps: Boolean(
                            activeVersion?.manifest.operations.some((o) => o.access === 'write')
                          ),
                          worldIds: activeVersion?.manifest.worldIds ?? [],
                          intents: activeVersion?.manifest.intents ?? [],
                          acceptsParams: activeVersion?.manifest.acceptsParams ?? [],
                          versionCount: activeDesktop.versions.length,
                        },
                      });
                      setNavPick(null);
                    }}
                    className="px-2.5 py-1 rounded bg-white border border-blue-300 text-blue-800 hover:bg-blue-100 font-medium"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setNavPick(null)} className="text-blue-700 hover:underline">
                取消
              </button>
            </div>
          )}

          {/* 画布 + 可选源码审阅 + 浮动可收起可移动的桌面专属会话框 */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <div ref={canvasContainerRef} className="flex-1 flex flex-col min-w-0 min-h-0 relative">
              {affectedWorlds && affectedWorlds.length > 0 && (
                <div
                  role="status"
                  data-testid="desktop-affected-worlds"
                  className="shrink-0 flex items-start gap-2 px-3 py-2 border-b border-amber-200 bg-amber-50 text-amber-900 text-xs"
                >
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <div className="font-medium">本桌面绑定的外部世界当前不可用，依赖它们的面板会读不到数据</div>
                    <ul className="mt-0.5 space-y-0.5 text-amber-800">
                      {affectedWorlds.map((w) => (
                        <li key={w.worldId} className="break-words">
                          {w.label}：{w.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
              {isHome ? (
                <HomeBoard
                  state={homeState}
                  onHistory={() => onDesktopSuggestion('organize')}
                  onChat={() => onDesktopSuggestion('preview')}
                />
              ) : sourceInspectOpen && activeVersion ? (
                <div className="flex-1 overflow-auto p-4 bg-slate-50 space-y-4 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900 mb-1.5">Manifest 白名单与联动契约</div>
                    <pre className="p-3 rounded-lg border border-slate-200 bg-white font-mono text-[11px] overflow-x-auto">
                      {JSON.stringify(activeVersion.manifest, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1.5">声明式布局清单 (JSON)</div>
                    <pre className="p-3 rounded-lg border border-slate-200 bg-white font-mono text-[11px] overflow-x-auto">
                      {JSON.stringify(
                        deriveLayoutManifestFromDesktopManifest(activeVersion.manifest, {
                          title: activeDesktop.name,
                          scopeHint: activeVersion.summary || activeDesktop.description,
                        }),
                        null,
                        2,
                      )}
                    </pre>
                  </div>
                </div>
              ) : (
                <RuntimeGrid version={activeVersion} state={published} onQuote={quoteToChat}>
                <div className={`h-full flex-1 min-h-0 ${chatDockDragging ? 'pointer-events-none' : ''}`}>
                  <DeclarativeLiveDesktop
                    desktop={activeDesktop}
                    traceId={desktopLoad?.traceId}
                    tabState={activeTab ?? { desktopId: activeDesktop.id }}
                    version={activeVersion}
                    allDesktops={allDesktops}
                    refreshSeq={refreshSeq}
                    onStatusUpdate={(st) =>
                      setStatusByDesktop((prev) => ({
                        ...prev,
                        [activeDesktop.id]: { ...prev[activeDesktop.id], ...st },
                      }))
                    }
                    onReadLogChange={(records) => {
                      readLogsRef.current[activeDesktop.id] = records;
                      setReadLogsByDesktop((prev) => ({ ...prev, [activeDesktop.id]: records }));
                    }}
                    onControlsChange={(controls) => {
                      controlsRef.current[activeDesktop.id] = controls;
                    }}
                    onQuote={quoteToChat}
                    onNavigateDesktop={(target, params) => {
                      const summarySelf = allDesktops.find((d) => d.id === activeDesktop.id);
                      onOpenDesktopTab(target.id, { params, sourceDesktop: summarySelf });
                    }}
                    onPickNavigationCandidate={(candidates, params) => setNavPick({ candidates, params })}
                    onNavigateError={(msg) => setBannerMsg(msg)}
                  />
                </div>
                </RuntimeGrid>
              )}

              {(isHome || !sourceInspectOpen) && (
                <DesktopFloatingChat
                  composerInput={drafts[chatKey] ?? ''}
                  setComposerInput={(value) => writeDraft(chatKey, value)}
                  onContinue={onContinue}
                  allDesktops={allDesktops}
                  onDraftChanged={onDraftChanged}
                  onLayoutRequest={isHome ? () => '首页仅支持拖动排序' : onLayoutRequest}
                  desktop={activeDesktop}
                  containerRef={canvasContainerRef}
                  desktopSessions={desktopSessions}
                  activeDesktopSession={activeDesktopSession}
                  chatBusy={chatBusy}
                  mode={chatDockMode}
                  onModeChange={setChatDockMode}
                  onDraggingChange={setChatDockDragging}
                  onSelectDesktopSession={onSelectDesktopSession}
                  onCreateDesktopSession={onCreateDesktopSession}
                  quote={quoteState && quoteState.desktopId === activeDesktop.id ? quoteState.quote : null}
                  onClearQuote={() => setQuoteState(null)}
                  onSendDesktopChat={async (d, s, prompt) => {
                    // 提问那一刻才取数据，保证带的是画布最新的状态：
                    // 读取记录（事实依据）+ 联动参数/筛选控件值/用户引用（页面自报，已标注）
                    const log = readLogsRef.current[d.id] ?? [];
                    const quote = quoteState && quoteState.desktopId === d.id ? quoteState.quote : null;
                    const context = [
                      formatCanvasContext(log),
                      formatInteractionContext({
                        quote,
                        controls: controlsRef.current[d.id] ?? [],
                        hostParams: activeTab?.params,
                        readLog: log,
                      }),
                    ]
                      .filter(Boolean)
                      .join('\n\n');
                    // 引用只对这一次提问有效，发出后清除，避免后面的问题继续带着旧引用
                    if (quote) setQuoteState(null);
                    await onSendDesktopChat(d, s, prompt, context);
                  }}
                  onStopDesktopChat={onStopDesktopChat}
                  onRetryDesktopTask={onRetryDesktopTask}
                  onUploadDocuments={onUploadDesktopDocuments}
                  onRemoveDocument={onRemoveDesktopDocument}
                  onStartDesignSession={(d, request) => onStartDesignSession(isHome ? undefined : d, request)}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
