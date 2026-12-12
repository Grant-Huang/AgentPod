import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Archive,
  ArrowLeft,
  Check,
  Code2,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  Paintbrush,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  getDesktopTabKey,
  type DesktopDesignConfig,
  type DesktopDesignRound,
  type DesktopInvokeResult,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import type { ChatSession, GatewaySettings, ProviderStatus } from '../shared/types';
import { ArtifactCard } from './ArtifactCard';
import { DesktopCanvas } from './DesktopCanvas';
import { DesktopDesignSessionView } from './DesktopDesignSessionView';
import { DesktopSolidifyModal } from './DesktopSolidifyModal';

interface DesktopWorkspaceProps {
  allDesktops: DesktopSummary[];
  openTabs: DesktopTabState[];
  activeTabId: string | null;
  activeDesktop: OperationsDesktop | null;
  desktopDetails: Record<string, OperationsDesktop>;
  sessions: ChatSession[];
  loadingDesktop: boolean;
  settings: GatewaySettings;
  providers: ProviderStatus[];
  streamingSessionIds: string[];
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
    opts?: { params?: Record<string, string | number | boolean>; sourceDesktop?: DesktopSummary },
  ) => void;
  onClearTabRefresh: (tabKey: string) => void;
  onStartDesignSession: (targetDesktop?: OperationsDesktop) => void;
  onUpdateDesignConfig: (sessionId: string, next: DesktopDesignConfig) => void;
  onRunDesignRound: (sessionId: string, prompt: string) => void;
  onAbortDesignRound: (sessionId: string) => void;
  onSolidifyDesignRound: (
    sessionId: string,
    round: DesktopDesignRound,
    opts: { previousBehavior: DesktopSolidifyPreviousBehavior },
  ) => Promise<void>;
  onUploadDesignDocuments: (sessionId: string, files: File[]) => Promise<void>;
  onRemoveDesignDocument: (sessionId: string, docId: string) => void;
  archivedDesktopCount?: number;
  onOpenArchiveLibrary?: () => void;
  onJumpToKeys: () => void;
  onOpenSettings: () => void;
  onCreateStarterPack: () => Promise<void>;
  onDesktopMutated: (desktop: OperationsDesktop, archivedCount?: number) => void;
  onSelectDesktopSession: (sessionId: string) => void;
  onCreateDesktopSession: (desktop: OperationsDesktop) => ChatSession;
  onSendDesktopChat: (desktop: OperationsDesktop, session: ChatSession, prompt: string) => Promise<void>;
}

export function DesktopWorkspace({
  allDesktops,
  openTabs,
  activeTabId,
  activeDesktop,
  desktopDetails,
  sessions,
  loadingDesktop,
  settings,
  providers,
  streamingSessionIds,
  collapsedSidebarPeek,
  desktopSessions,
  activeDesktopSession,
  chatBusy,
  onSelectTab,
  onCloseTab,
  onOpenDesktopTab,
  onClearTabRefresh,
  onStartDesignSession,
  onUpdateDesignConfig,
  onRunDesignRound,
  onAbortDesignRound,
  onSolidifyDesignRound,
  onUploadDesignDocuments,
  onRemoveDesignDocument,
  archivedDesktopCount = 0,
  onOpenArchiveLibrary,
  onJumpToKeys,
  onOpenSettings,
  onCreateStarterPack,
  onDesktopMutated,
  onSelectDesktopSession,
  onCreateDesktopSession,
  onSendDesktopChat,
}: DesktopWorkspaceProps) {
  const activeTab = useMemo(
    () => openTabs.find((t) => getDesktopTabKey(t) === activeTabId) ?? null,
    [openTabs, activeTabId],
  );
  const activeDesignSession = useMemo(
    () =>
      activeTab?.kind === 'design' && activeTab.designSessionId
        ? sessions.find((s) => s.id === activeTab.designSessionId) ?? null
        : null,
    [activeTab, sessions],
  );
  const designTargetDesktop = useMemo(() => {
    const tid = activeDesignSession?.desktopDesignConfig?.targetDesktopId;
    return tid ? desktopDetails[tid] ?? null : null;
  }, [activeDesignSession?.desktopDesignConfig?.targetDesktopId, desktopDetails]);

  // 当有 draftVersion 且尚未固化过，或者刚生成草稿时默认进入 preview 态
  const [preferPreview, setPreferPreview] = useState(true);
  const viewMode: 'runtime' | 'preview' = useMemo(() => {
    if (!activeDesktop) return 'runtime';
    if (activeDesktop.draftVersion && (!activeDesktop.activeVersionId || preferPreview)) {
      return 'preview';
    }
    return 'runtime';
  }, [activeDesktop, preferPreview]);

  const [refreshSeq, setRefreshSeq] = useState(0);
  const [statusByDesktop, setStatusByDesktop] = useState<Record<string, { asOf?: string; source?: string }>>({});
  const [runtimeErrors, setRuntimeErrors] = useState<string[]>([]);
  const [dryRunPreview, setDryRunPreview] = useState<NonNullable<DesktopInvokeResult['payloadPreview']> | null>(null);
  const [navPick, setNavPick] = useState<{
    candidates: DesktopSummary[];
    params: Record<string, string | number | boolean>;
  } | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);

  const [solidifyOpen, setSolidifyOpen] = useState(false);
  const [solidifyBusy, setSolidifyBusy] = useState(false);
  const [sourceInspectOpen, setSourceInspectOpen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [composerInput, setComposerInput] = useState('');
  const [starterBusy, setStarterBusy] = useState(false);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  // 切换桌面时重置局部临时横幅
  useEffect(() => {
    setRuntimeErrors([]);
    setDryRunPreview(null);
    setNavPick(null);
    setBannerMsg(null);
    setPreferPreview(true);
  }, [activeDesktop?.id]);

  // 若某个标签页标记了 needsRefresh（例如关联 World 数据发生变化），切回时自动触发刷新
  useEffect(() => {
    if (activeTab?.needsRefresh && activeTab.kind !== 'design') {
      setRefreshSeq((n) => n + 1);
      onClearTabRefresh(getDesktopTabKey(activeTab));
    }
  }, [activeTab, onClearTabRefresh]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [activeDesktopSession?.messages.length, chatDrawerOpen]);

  const activeVersion = activeDesktop
    ? activeDesktop.versions.find((v) => v.id === activeDesktop.activeVersionId) ?? null
    : null;
  const shownVersion = viewMode === 'preview' ? activeDesktop?.draftVersion ?? null : activeVersion;
  const liveStatus = activeDesktop ? statusByDesktop[activeDesktop.id] : undefined;

  const handleSolidify = async (opts: { previousBehavior: DesktopSolidifyPreviousBehavior }) => {
    if (!activeDesktop) return;
    setSolidifyBusy(true);
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(activeDesktop.id)}/solidify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
      });
      const data = await res.json();
      if (!res.ok) {
        setBannerMsg(data.error || '固化失败');
        return;
      }
      setSolidifyOpen(false);
      setDryRunPreview(null);
      setRuntimeErrors([]);
      onDesktopMutated(
        data.desktop as OperationsDesktop,
        typeof data.archivedCount === 'number' ? data.archivedCount : undefined,
      );
    } catch {
      setBannerMsg('固化请求失败');
    } finally {
      setSolidifyBusy(false);
    }
  };

  const handleDiscardDraft = async () => {
    if (!activeDesktop?.draftVersion) return;
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(activeDesktop.id)}/draft`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        setDryRunPreview(null);
        setRuntimeErrors([]);
        onDesktopMutated(data.desktop as OperationsDesktop);
      }
    } catch {
      setBannerMsg('放弃草稿失败');
    }
  };

  const handleSubmitComposer = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeDesktop) return;
    const text = composerInput.trim();
    if (!text) return;

    const targetSession = activeDesktopSession ?? onCreateDesktopSession(activeDesktop);
    if (chatBusy) return;
    setComposerInput('');
    await onSendDesktopChat(activeDesktop, targetSession, text);
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
      {/* 顶部多标签页栏（h-12 与左侧边栏第一行高度对齐） */}
      <div className="h-12 shrink-0 px-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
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
            const tabTitle = isDesign ? designSess?.title || 'G-UI 设计会话' : summary?.name || '工作桌面';
            const isStreamingDesign = isDesign && tab.designSessionId ? streamingSessionIds.includes(tab.designSessionId) : false;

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
                    <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse shrink-0" title="正在生成设计原型" />
                  ) : isDesign ? (
                    <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                  ) : (
                    <LayoutDashboard className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
                  )}
                  <span className="truncate">{tabTitle}</span>
                  {!isDesign && summary?.hasDraft && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                      title="有未固化的预览草稿"
                    />
                  )}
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

          <button
            type="button"
            onClick={() => onStartDesignSession()}
            title="新建 G-UI 设计会话"
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs text-slate-600 hover:text-slate-900 hover:bg-white border border-transparent hover:border-slate-200 transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建桌面</span>
          </button>
        </div>
      </div>

      {/* 主体：设计会话视图 / 空引导 / 加载 / 桌面画布 + 桌面会话 */}
      {activeTab?.kind === 'design' && activeDesignSession ? (
        <DesktopDesignSessionView
          session={activeDesignSession}
          allDesktops={allDesktops}
          targetDesktop={designTargetDesktop}
          settings={settings}
          providers={providers}
          isRunning={streamingSessionIds.includes(activeDesignSession.id)}
          onUpdateConfig={(next) => onUpdateDesignConfig(activeDesignSession.id, next)}
          onRunRound={(prompt) => onRunDesignRound(activeDesignSession.id, prompt)}
          onAbortRound={() => onAbortDesignRound(activeDesignSession.id)}
          onSolidifyRound={(round, opts) => onSolidifyDesignRound(activeDesignSession.id, round, opts)}
          onUploadDocuments={onUploadDesignDocuments}
          onRemoveDocument={onRemoveDesignDocument}
          onOpenDesktop={(deskId) => onOpenDesktopTab(deskId)}
          onJumpToKeys={onJumpToKeys}
          onOpenSettings={onOpenSettings}
        />
      ) : loadingDesktop && !activeDesktop ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
          <span>正在加载工作桌面…</span>
        </div>
      ) : !activeDesktop ? (
        <div className="flex-1 flex items-center justify-center p-6 bg-slate-50/40">
          <div className="max-w-lg w-full rounded-xl border border-slate-200 bg-white p-7 text-center space-y-4 shadow-2xs">
            <div className="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 mx-auto flex items-center justify-center text-slate-700">
              <LayoutDashboard className="w-5 h-5" strokeWidth={1.5} />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-slate-900">制造运营工作桌面</h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                用 G-UI 对话迭代并固化属于工厂的 OEE 看板、6-Sigma 分析台与 MES 直连表单；固化后运行期直接调用 World Protocol / MCP，零模型延迟。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => onStartDesignSession()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>用 G-UI 设计桌面</span>
              </button>
              <button
                type="button"
                disabled={starterBusy}
                onClick={async () => {
                  setStarterBusy(true);
                  try {
                    await onCreateStarterPack();
                  } finally {
                    setStarterBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                {starterBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>载入引导工作桌面</span>
              </button>
              {archivedDesktopCount > 0 && onOpenArchiveLibrary && (
                <button
                  type="button"
                  onClick={onOpenArchiveLibrary}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 text-xs font-medium hover:bg-slate-100 transition-colors"
                >
                  <Archive className="w-3.5 h-3.5 text-slate-500" />
                  <span>从历史库捞回 ({archivedDesktopCount})</span>
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* 桌面副顶栏：来源/as_of、开发态预览/固化控制、刷新、3+★ 版本切换、重新设计小图标、会话开关 */}
          <div className="shrink-0 px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                {DESKTOP_CATEGORY_LABELS[activeDesktop.category]}
              </span>
              {activeDesktop.builtInSample && (
                <span className="px-2 py-0.5 rounded border border-blue-200 bg-blue-50 text-blue-700 font-medium">
                  示例桌面
                </span>
              )}
              {activeTab?.sourceDesktopId && (
                <button
                  type="button"
                  onClick={() => onOpenDesktopTab(activeTab.sourceDesktopId!)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>返回 {activeTab.sourceDesktopName || '来源看板'}</span>
                </button>
              )}
              {activeTab?.params && Object.keys(activeTab.params).length > 0 && (
                <span className="px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-700 font-mono text-[11px]">
                  联动入参: {Object.entries(activeTab.params).map(([k, v]) => `${k}=${v}`).join(', ')}
                </span>
              )}
              <span className="text-slate-500 truncate">
                {liveStatus?.source
                  ? `${liveStatus.source}${liveStatus.asOf ? ` · 观测 ${liveStatus.asOf}` : ''}`
                  : shownVersion?.manifest.worldIds.length
                    ? `绑定世界: ${shownVersion.manifest.worldIds.join(', ')}`
                    : activeDesktop.description}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* 草稿存在时显示开发态/运行态切换与固化按钮 */}
              {activeDesktop.draftVersion && (
                <div className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5">
                  {activeDesktop.activeVersionId && (
                    <button
                      type="button"
                      onClick={() => setPreferPreview((v) => !v)}
                      className="px-1.5 py-0.5 rounded text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                    >
                      {viewMode === 'preview' ? '当前: 开发态预览' : '当前: 运行态'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSolidifyOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800"
                  >
                    <Check className="w-3 h-3" />
                    <span>确认固化</span>
                  </button>
                  {activeDesktop.activeVersionId && (
                    <button
                      type="button"
                      onClick={() => void handleDiscardDraft()}
                      title="放弃未固化草稿"
                      className="p-0.5 rounded text-amber-800 hover:bg-amber-200/70"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setRefreshSeq((n) => n + 1)}
                title="刷新当前桌面数据"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">刷新</span>
              </button>

              {/* 打开或新建本桌面的 G-UI 设计会话标签页 */}
              <button
                type="button"
                onClick={() => onStartDesignSession(activeDesktop)}
                title="开启 G-UI 设计会话对当前桌面进行多轮重新设计与固化"
                aria-label="重新设计桌面"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-blue-700 hover:border-blue-300 hover:bg-blue-50/60 transition-colors"
              >
                <Paintbrush className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden md:inline">重设计</span>
              </button>

              <button
                type="button"
                onClick={() => setSourceInspectOpen((v) => !v)}
                title="查看当前 Manifest 权限与源码"
                className={`p-1.5 rounded-md border transition-colors ${
                  sourceInspectOpen
                    ? 'border-slate-400 bg-slate-100 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                onClick={() => setChatDrawerOpen((v) => !v)}
                title="展开/收起当前桌面专属会话"
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border transition-colors ${
                  chatDrawerOpen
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
            </div>
          </div>

          {/* 提示横幅：开发态 Dry-run 参数预览 / 联动候选桌面选择 / 错误提示 */}
          {dryRunPreview && (
            <div className="shrink-0 px-4 py-2.5 border-b border-amber-200 bg-amber-50 text-xs text-amber-950 flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="font-semibold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    开发态 Dry-run 拦截（未写真实系统）：{dryRunPreview.label} · {dryRunPreview.worldId}.
                    {dryRunPreview.operationId}
                  </span>
                </div>
                <pre className="text-[11px] font-mono bg-white/80 border border-amber-200 rounded p-2 overflow-x-auto">
                  {JSON.stringify(dryRunPreview.arguments, null, 2)}
                </pre>
              </div>
              <button
                type="button"
                onClick={() => setDryRunPreview(null)}
                className="text-amber-800 hover:text-amber-950 shrink-0 font-medium"
              >
                关闭
              </button>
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
                          hasDraft: Boolean(activeDesktop.draftVersion),
                          hasWriteOps: Boolean(
                            shownVersion?.manifest.operations.some((o) => o.access === 'write'),
                          ),
                          worldIds: shownVersion?.manifest.worldIds ?? [],
                          intents: shownVersion?.manifest.intents ?? [],
                          acceptsParams: shownVersion?.manifest.acceptsParams ?? [],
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

          {bannerMsg && (
            <div className="shrink-0 px-4 py-2 border-b border-red-200 bg-red-50 text-xs text-red-800 flex items-center justify-between gap-2">
              <span>{bannerMsg}</span>
              <button type="button" onClick={() => setBannerMsg(null)} className="font-medium hover:underline">
                关闭
              </button>
            </div>
          )}

          {/* 画布 + 可选源码审阅 + 可选右侧桌面会话抽屉 */}
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">
              {sourceInspectOpen && shownVersion ? (
                <div className="flex-1 overflow-auto p-4 bg-slate-50 space-y-4 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900 mb-1.5">Manifest 白名单与联动契约</div>
                    <pre className="p-3 rounded-lg border border-slate-200 bg-white font-mono text-[11px] overflow-x-auto">
                      {JSON.stringify(shownVersion.manifest, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1.5">HTML 源码</div>
                    <pre className="p-3 rounded-lg border border-slate-200 bg-white font-mono text-[11px] overflow-x-auto">
                      {shownVersion.html}
                    </pre>
                  </div>
                </div>
              ) : (
                <DesktopCanvas
                  desktop={activeDesktop}
                  tabState={activeTab ?? { desktopId: activeDesktop.id }}
                  viewMode={viewMode}
                  allDesktops={allDesktops}
                  refreshSeq={refreshSeq}
                  onStatusUpdate={(st) =>
                    setStatusByDesktop((prev) => ({
                      ...prev,
                      [activeDesktop.id]: { ...prev[activeDesktop.id], ...st },
                    }))
                  }
                  onRuntimeError={(msg) => setRuntimeErrors((prev) => [...prev.slice(-9), msg])}
                  onDryRunPreview={(p) => setDryRunPreview(p)}
                  onNavigateDesktop={(target, params) => {
                    const summarySelf = allDesktops.find((d) => d.id === activeDesktop.id);
                    onOpenDesktopTab(target.id, { params, sourceDesktop: summarySelf });
                  }}
                  onPickNavigationCandidate={(candidates, params) => setNavPick({ candidates, params })}
                  onNavigateError={(msg) => setBannerMsg(msg)}
                />
              )}
            </div>

            {/* 桌面嵌入式专属会话抽屉 */}
            {chatDrawerOpen && (
              <aside className="w-[360px] lg:w-[410px] shrink-0 border-l border-slate-200 bg-slate-50/50 flex flex-col min-h-0">
                <div className="px-3 py-2 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <select
                      value={activeDesktopSession?.id || ''}
                      onChange={(e) => e.target.value && onSelectDesktopSession(e.target.value)}
                      className="flex-1 min-w-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 truncate"
                    >
                      {desktopSessions.length === 0 ? (
                        <option value="">默认桌面会话（发送后创建）</option>
                      ) : (
                        desktopSessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      onClick={() => onCreateDesktopSession(activeDesktop)}
                      title="新建此桌面的专属会话"
                      className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setChatDrawerOpen(false)}
                    className="p-1 rounded text-slate-400 hover:text-slate-700"
                    aria-label="收起会话"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div ref={chatScrollRef} className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
                  {!activeDesktopSession || activeDesktopSession.messages.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-slate-500 space-y-1.5 leading-relaxed">
                      <div className="font-semibold text-slate-700">当前桌面专属会话</div>
                      <p>这里的对话与记忆仅归属于「{activeDesktop.name}」，同时打通全局 Memory / Soul / Taste 与 L1 制造知识库。</p>
                      <p>你可以切换到「G-UI 重新设计」直接让 AI 修改左侧看板或表单。</p>
                    </div>
                  ) : (
                    activeDesktopSession.messages.map((m) => (
                      <div
                        key={m.id}
                        className={`rounded-lg px-3 py-2.5 ${
                          m.role === 'user'
                            ? 'bg-slate-900 text-white ml-6'
                            : 'bg-white border border-slate-200 text-slate-800 mr-2'
                        }`}
                      >
                        {m.role === 'user' ? (
                          <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                        ) : (
                          <div className="space-y-2">
                            {m.liveStatus && (
                              <div className="flex items-center gap-1.5 text-[11px] text-blue-600">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>{m.liveStatus}</span>
                              </div>
                            )}
                            {m.content && (
                              <div className="prose prose-xs max-w-none leading-relaxed">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                              </div>
                            )}
                            {m.error && <div className="text-red-600">{m.error}</div>}
                            {m.artifacts?.map((a) => (
                              <ArtifactCard key={a.artifactId} artifact={a} />
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleSubmitComposer} className="p-3 border-t border-slate-200 bg-white space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>业务分析对话（留在当前桌面）</span>
                    <button
                      type="button"
                      onClick={() => onStartDesignSession(activeDesktop)}
                      className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium"
                    >
                      <Paintbrush className="w-3 h-3" />
                      <span>改界面去设计会话</span>
                    </button>
                  </div>

                  <div className="flex items-end gap-2">
                    <textarea
                      rows={2}
                      value={composerInput}
                      onChange={(e) => setComposerInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSubmitComposer();
                        }
                      }}
                      placeholder="围绕当前桌面提问或发起分析…"
                      className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none resize-none"
                    />
                    <button
                      type="submit"
                      disabled={!composerInput.trim() || chatBusy}
                      className="h-8 px-3 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1 shrink-0"
                    >
                      {chatBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </form>
              </aside>
            )}
          </div>
        </div>
      )}

      {solidifyOpen && activeDesktop?.draftVersion && (
        <DesktopSolidifyModal
          desktop={activeDesktop}
          draft={activeDesktop.draftVersion}
          runtimeErrors={runtimeErrors}
          busy={solidifyBusy}
          onConfirm={handleSolidify}
          onClose={() => setSolidifyOpen(false)}
        />
      )}
    </main>
  );
}
