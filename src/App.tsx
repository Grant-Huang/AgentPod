import { WatchPanel } from './components/WatchPanel';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Blocks,
  Check,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  PenLine,
  Pencil,
  Plus,
  Send,
  Square,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { HistoryPicker } from './components/HistoryPicker';
import { historySessions, wantsDesktop } from './shared/desktopHistory';
import { LayoutPreview } from './components/LayoutPreview';
import { SessionAttachments, type SessionAttachment } from './components/SessionAttachments';
import { CollectComponents, DraftList, useComponentDraft } from './components/ComponentDraft';
import { useReplyMemory } from './components/useReplyMemory';
import { ArtifactCard } from './components/ArtifactCard';
import { ChatHistorySidebar } from './components/ChatHistorySidebar';
import { SidebarResizer } from './components/SidebarResizer';
import { CollapsedSidebarPeek } from './components/CollapsedSidebarPeek';
import { SIDEBAR_DEFAULT_WIDTH, parseStoredSidebarWidth } from './shared/sidebarLayout';
import { isConfirmEnter, isSubmitEnter } from './shared/ime';
import { ExperimentSetup } from './components/compare/ExperimentSetup';
import { ExperimentCard } from './components/compare/ExperimentCard';
import { AdoptedBanner } from './components/compare/AdoptedBanner';
import { ContextDrawer, DEFAULT_CONTEXT_CONFIG } from './components/ContextDrawer';
import {
  type SettingsModalTab,
  UnifiedSettingsModal,
} from './components/UnifiedSettingsModal';
import { readLegacySettingsTab, resolveSettingsSurface } from './shared/settingsTabs';
import { applyAnalysisDraft, type EnterpriseAssetScope } from './shared/analysisCatalog';
import { decideDesktopEntry, isCurrentDesktopListRequest } from './shared/desktopEntry';
import { UserProfileModal } from './components/UserProfileModal';
import { DESKTOP_TRACE_HEADER, newDesktopTraceId, reportDesktopStage } from './shared/desktopTelemetry';
import { DesktopWorkspace } from './components/DesktopWorkspace';
import { DesktopArchiveModal } from './components/DesktopArchiveModal';
import { DesktopRemoveModal } from './components/DesktopRemoveModal';
import { HeaderToast, type HeaderToastMessage } from './components/HeaderToast';
import { isTurnRunning, mergeFollowUp, supersedeRunningTurns } from './shared/followUpMerge';
import { hasDefaultTitle, pendingTitleRequest } from './shared/sessionTitle';
import {
  getDesktopTabKey,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from './shared/desktopTypes';
import {
  type ChatFontSize,
  type ChatSession,
  type CognitionSnapshotView,
  type ConflictPolicy,
  type DagWorkflowDefinition,
  type GatewaySettings,
  type GlobalUsageStats,
  type KeyConnectionStatus,
  type ModelTokenRecord,
  type PiRuntimeStatus,
  type ProviderStatus,
  type SkillDefinition,
  type SkillTemplate,
  type TokenUsage,
  type ToolDefinition,
  type UploadedDocumentSummary,
  type WorkbookSummary,
} from './shared/types';
import {
  describeExperiment,
  draftToSpec,
  makeDraft,
  validateExperiment,
  type ExperimentDraft,
} from './shared/experiment';
import {
  EMPTY_COGNITION_SNAPSHOT,
  EMPTY_USAGE_STATS,
  FONT_SIZE_STORAGE_KEY,
  SESSIONS_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  SIDEBAR_OPEN_STORAGE_KEY,
  SIDEBAR_WIDTH_STORAGE_KEY,
  USAGE_STORAGE_KEY,
  USER_MEMORY_STORAGE_KEY,
  loadInitialChatFontSize,
  loadInitialSessions,
  loadInitialSettings,
  loadInitialUsageStats,
  loadInitialUserMemory,
} from './app/appStorage';
import { CHAT_FONT_SCALE, buildWorkbookIntroMessage, isTaskPending, type QueuedMessage } from './app/chatView';
import { AssistantMessageView } from './components/AssistantMessageView';
import { useSessionActions } from './app/useSessionActions';
import { useFileUpload } from './app/useFileUpload';
import { useTaskTracking } from './app/useTaskTracking';
import { useSendMessage } from './app/useSendMessage';
import { useExperiments } from './app/useExperiments';
import { useDesktopTabs } from './app/useDesktopTabs';
import { useDesktopDesign } from './app/useDesktopDesign';

export default function App() {
  const initialSessionBundle = useMemo(() => loadInitialSessions(), []);
  const [sessions, setSessions] = useState<ChatSession[]>(initialSessionBundle.sessions);
  const [activeSessionId, setActiveSessionId] = useState<string>(initialSessionBundle.activeId);

  // 会话历史栏：展开状态与宽度都记在本地，刷新后保持；分割线可拖拽调宽、点击折叠
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_OPEN_STORAGE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      return parseStoredSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
    } catch {
      return SIDEBAR_DEFAULT_WIDTH;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_OPEN_STORAGE_KEY, sidebarOpen ? '1' : '0');
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {
      /* 隐私模式等场景下写入失败，忽略即可 */
    }
  }, [sidebarOpen, sidebarWidth]);
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false);
  /** 右侧栏正在显示的产物；只在当前会话里能找到它时才显示 */
  const [openArtifactId, setOpenArtifactId] = useState<string | undefined>();
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState('');

  // 输入框草稿按会话保存（键为会话 ID）：切换会话不会把未发送的文字带到另一个会话
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // 前台流式状态按会话隔离：一个会话在等回复时，其他会话仍可发送；后台任务不占用输入
  // 单会话允许“补充”消息并发，因此每个会话可有多个前台流：用控制器集合管理，停止时一并中止
  const [streamCounts, setStreamCounts] = useState<Record<string, number>>({});
  const abortControllersRef = useRef(new Map<string, Set<AbortController>>());
  // 待发队列（按会话）：回复/任务进行中发送的消息默认先排队，完成后自动按序发出
  const [sendQueue, setSendQueue] = useState<Record<string, QueuedMessage[]>>({});
  // 正在派发队首消息的会话，避免同一时刻重复派发
  const dispatchLockRef = useRef(new Set<string>());
  /** 规格对话（design-turn）进行中的设计会话：独立执行试读和字段复核，不占用 beginStream 的"生成中"状态 */
  const designTurnPendingRef = useRef<Set<string>>(new Set());
  const [designTurnPendingIds, setDesignTurnPendingIds] = useState<string[]>([]);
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
  const [isUploading, setIsUploading] = useState(false);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [headerToast, setHeaderToast] = useState<HeaderToastMessage | null>(null);
  const setBannerError = useCallback((text: string | null) => {
    setHeaderToast(text ? { type: 'err', text } : null);
  }, []);
  const [isDragging, setIsDragging] = useState(false);

  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [keyStatuses, setKeyStatuses] = useState<KeyConnectionStatus[]>([]);
  const [piStatus, setPiStatus] = useState<PiRuntimeStatus | null>(null);
  const [settings, setSettings] = useState<GatewaySettings>(loadInitialSettings);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [assetCenterOpen, setAssetCenterOpen] = useState(false);
  const [assetCenterTab, setAssetCenterTab] = useState<SettingsModalTab>('world');
  const [assetCenterSection, setAssetCenterSection] = useState<'analyses' | 'manage'>('analyses');
  const [enterpriseAssets, setEnterpriseAssets] = useState<EnterpriseAssetScope>('auto');
  const sessionReturnRef = useRef<{ scrollTop: number; restoreFocus: boolean } | null>(null);
  const [usableAssetCount, setUsableAssetCount] = useState(0);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsModalTab>('gateway');
  /** 对照实验的配置草稿，按会话隔离；只在内存里，不记住上一次的实验配置 */
  const [experimentDrafts, setExperimentDrafts] = useState<Record<string, ExperimentDraft>>({});
  /** 正在评审的实验卡 id（评审进行中即使切换会话，结果也会回写到对应实验卡） */
  const [judgingIds, setJudgingIds] = useState<Set<string>>(() => new Set());
  const [judgeErrors, setJudgeErrors] = useState<Record<string, string>>({});
  const judgeAbortRef = useRef<Map<string, AbortController>>(new Map());
  /** 已跑过实验后，底部输入框上方轻量「调整 A/B 变量」折叠区开关 */
  const [experimentSetupOpen, setExperimentSetupOpen] = useState(false);
  useEffect(() => {
    setExperimentSetupOpen(false);
  }, [activeSessionId]);

  const [userModalOpen, setUserModalOpen] = useState(false);
  const [usageStats, setUsageStats] = useState<GlobalUsageStats>(loadInitialUsageStats);
  const [userMemoryNote, setUserMemoryNote] = useState<string>(loadInitialUserMemory);
  const [chatFontSize, setChatFontSize] = useState<ChatFontSize>(loadInitialChatFontSize);

  const [dags, setDags] = useState<DagWorkflowDefinition[]>([]);
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>('replace');
  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [skillTemplates, setSkillTemplates] = useState<SkillTemplate[]>([]);
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [cognition, setCognition] = useState<CognitionSnapshotView>(EMPTY_COGNITION_SNAPSHOT);

  // 制造运营工作桌面状态
  const [sidebarMode, setSidebarMode] = useState<'sessions' | 'desktop'>('sessions');
  const [sessionShiftLine, setSessionShiftLine] = useState('');
  const [desktops, setDesktops] = useState<DesktopSummary[]>([]);
  const [desktopsLoaded, setDesktopsLoaded] = useState(false);
  const [archivedDesktopCount, setArchivedDesktopCount] = useState(0);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [removeTargetDesktop, setRemoveTargetDesktop] = useState<DesktopSummary | null>(null);
  const desktopLoadRequests = useRef(new Map<string, string>());
  const desktopListRequestRef = useRef('');
  const [desktopListFailure, setDesktopListFailure] = useState<{ traceId: string; error: string } | null>(null);
  const [lastRuntimeDesktopId, setLastRuntimeDesktopId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('agentpod_last_runtime_desktop');
    } catch {
      return null;
    }
  });
  const [desktopLoads, setDesktopLoads] = useState<Record<string, { traceId: string; error?: string }>>({});
  const [desktopDetails, setDesktopDetails] = useState<Record<string, OperationsDesktop>>({});
  const [loadingDesktopId, setLoadingDesktopId] = useState<string | null>(null);
  const [openDesktopTabs, setOpenDesktopTabs] = useState<DesktopTabState[]>([]);
  const [activeDesktopTabId, setActiveDesktopTabId] = useState<string | null>(null);
  const [activeDesktopSessionMap, setActiveDesktopSessionMap] = useState<Record<string, string>>({});
  const pendingDesktopEntryRef = useRef(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 发送前核对附件期间挡住重复点击 */
  const sendCheckRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const composerWrapperRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [composerSpacerHeight, setComposerSpacerHeight] = useState(148);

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
  const experiments = activeSession?.compareExperiments ?? [];
  /** 当前会话的"下一个实验"草稿；还没动过时是以全局设置为起点的"模型"对比 */
  const activeDraft: ExperimentDraft = activeSession
    ? (experimentDrafts[activeSession.id] ?? makeDraft('model', settings))
    : makeDraft('model', settings);
  const setActiveDraft = (next: ExperimentDraft) => {
    if (!activeSession) return;
    const id = activeSession.id;
    setExperimentDrafts((prev) => ({ ...prev, [id]: next }));
  };
  const activeDraftCheck = useMemo(() => validateExperiment(draftToSpec(activeDraft, settings)), [activeDraft, settings]);
  const messages = activeSession?.messages || [];
  const workbook = activeSession?.workbook || null;
  const documents = activeSession?.documents || [];
  const contextConfig = activeSession?.contextConfig || DEFAULT_CONTEXT_CONFIG;

  // 服务端已找不到的附件（文档或工作簿）。会话存在浏览器里，两边可能不一致
  const [missingIds, setMissingIds] = useState<ReadonlySet<string>>(new Set());
  const checkAttachments = useCallback(async (docIds: string[], workbookId?: string): Promise<string[]> => {
    if (!docIds.length && !workbookId) return [];
    try {
      const res = await fetch('/api/document/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docIds, workbookId }),
      });
      if (!res.ok) return [];
      const { missing } = (await res.json()) as { missing: string[] };
      setMissingIds((prev) => new Set([...[...prev].filter((id) => !docIds.includes(id) && id !== workbookId), ...missing]));
      return missing;
    } catch {
      // 查不到状态时放行，发送接口还会再核对一次
      return [];
    }
  }, []);
  const docIdKey = documents.map((d) => d.docId).join(',');
  useEffect(() => {
    void checkAttachments(docIdKey ? docIdKey.split(',') : [], workbook?.workbookId);
  }, [docIdKey, workbook?.workbookId, checkAttachments]);
  /** 重新上传同名文件时，替换掉已失效的那份 */
  const withoutStaleCopy = (docs: UploadedDocumentSummary[], fileName: string) =>
    docs.filter((d) => !(missingIds.has(d.docId) && d.fileName === fileName));
  /** 发送前核对附件；有失效的就提示并返回 false，输入内容和进行中的任务都不动 */
  const attachmentsReady = async (session: ChatSession): Promise<boolean> => {
    if (enterpriseAssets === 'none') return true;
    const missing = await checkAttachments(session.documents.map((d) => d.docId), session.workbook?.workbookId);
    if (!missing.length) return true;
    const names = [
      ...(session.workbook && missing.includes(session.workbook.workbookId) ? [session.workbook.fileName] : []),
      ...session.documents.filter((d) => missing.includes(d.docId)).map((d) => d.fileName),
    ].map((name) => `「${name}」`);
    setBannerError(`附件${names.join('、')}在服务端已失效，请重新上传或移除后再发送。`);
    return false;
  };
  const sessionAttachments = useMemo<SessionAttachment[]>(() => {
    if (!activeSession) return [];
    const sentIds = new Set(
      [...activeSession.messages, ...(activeSession.compareExperiments ?? []).map((e) => e.userMessage)]
        .flatMap((m) => m.attachments?.map((a) => a.id) ?? [])
    );
    return [
      ...(activeSession.workbook
        ? [{ id: activeSession.workbook.workbookId, name: activeSession.workbook.fileName, detail: `${activeSession.workbook.tables.length} 表`, kind: 'excel' as const, sent: sentIds.has(activeSession.workbook.workbookId), missing: missingIds.has(activeSession.workbook.workbookId) }]
        : []),
      ...activeSession.documents.map((d) => ({
        id: d.docId, name: d.fileName, detail: d.fileType.toUpperCase(), kind: 'document' as const,
        sent: sentIds.has(d.docId), missing: missingIds.has(d.docId),
      })),
    ];
  }, [activeSession, missingIds]);

  const topRecommendedSuggestion = useMemo(() => {
    // 对照实验之间互相独立，上一个实验的"追问建议"对下一个实验没有意义
    if (isCompareSession) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && !m.isStreaming && m.suggestions && m.suggestions.length > 0) {
        return m.suggestions[0];
      }
    }
    return '';
  }, [isCompareSession, messages]);

  const sessionArtifacts = useMemo(
    () => (isCompareSession ? [] : messages.flatMap((m) => m.artifacts ?? []).filter((a) => a.previewContent)),
    [isCompareSession, messages],
  );
  const openArtifact = sessionArtifacts.find((a) => a.artifactId === openArtifactId);
  // 当前会话里新生成的产物自动在右侧打开；切换会话或刷新页面时已有的产物不算新的
  const seenArtifactsRef = useRef<{ sessionId: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    const seen = seenArtifactsRef.current;
    const fresh = seen?.sessionId === activeSessionId ? sessionArtifacts.filter((a) => !a.companion && !seen.ids.has(a.artifactId)) : [];
    seenArtifactsRef.current = { sessionId: activeSessionId, ids: new Set(sessionArtifacts.map((a) => a.artifactId)) };
    // 窄屏的右侧栏会盖住整个对话，不自动弹出
    if (fresh.length > 0 && window.matchMedia('(min-width: 1024px)').matches) {
      setOpenArtifactId(fresh[fresh.length - 1].artifactId);
    }
  }, [activeSessionId, sessionArtifacts]);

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

  useEffect(() => {
    try {
      localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(usageStats));
    } catch {
      // Ignore
    }
  }, [usageStats]);

  const recordUsageIntoStats = useCallback(
    (sessionId: string, usage?: TokenUsage, breakdown?: ModelTokenRecord[]) => {
      if (!usage || usage.totalTokens <= 0) return;

      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const prevUsage = s.tokenUsage || {
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
          };
          return {
            ...s,
            tokenUsage: {
              promptTokens: prevUsage.promptTokens + usage.promptTokens,
              completionTokens: prevUsage.completionTokens + usage.completionTokens,
              totalTokens: prevUsage.totalTokens + usage.totalTokens,
            },
          };
        })
      );

      setUsageStats((prev) => {
        const nextByModel = { ...prev.byModel };
        if (breakdown && breakdown.length > 0) {
          for (const item of breakdown) {
            const key = `${item.provider}:${item.modelId}:${item.tier}`;
            const cur = nextByModel[key] || {
              provider: item.provider,
              modelId: item.modelId,
              tier: item.tier,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              calls: 0,
            };
            nextByModel[key] = {
              ...cur,
              promptTokens: cur.promptTokens + item.promptTokens,
              completionTokens: cur.completionTokens + item.completionTokens,
              totalTokens: cur.totalTokens + item.totalTokens,
              calls: cur.calls + item.calls,
            };
          }
        }
        return {
          totalPromptTokens: prev.totalPromptTokens + usage.promptTokens,
          totalCompletionTokens: prev.totalCompletionTokens + usage.completionTokens,
          totalTokens: prev.totalTokens + usage.totalTokens,
          totalRequests: prev.totalRequests + 1,
          byModel: nextByModel,
          updatedAt: new Date().toISOString(),
        };
      });
    },
    []
  );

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

  const refreshDesktops = useCallback(async () => {
    const traceId = newDesktopTraceId();
    const startedAt = performance.now();
    desktopListRequestRef.current = traceId;
    setDesktopsLoaded(false);
    try {
      const res = await fetch('/api/desktops', {
        headers: { [DESKTOP_TRACE_HEADER]: traceId },
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      if (!isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) return;
      if (!res.ok || !Array.isArray(data.desktops)) {
        setDesktopListFailure({
          traceId,
          error: typeof data.error === 'string' ? data.error : `加载桌面列表失败（HTTP ${res.status}）`,
        });
        return;
      }
      setDesktopListFailure(null);
      setDesktops(data.desktops as DesktopSummary[]);
      if (typeof data.archivedCount === 'number') {
        setArchivedDesktopCount(data.archivedCount);
      }
    } catch (err) {
      if (!isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) return;
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      reportDesktopStage(traceId, timeout ? 'load_timeout' : 'load_network', startedAt);
      setDesktopListFailure({ traceId, error: timeout ? '加载桌面列表超时' : '无法加载桌面列表，请检查网络后重试' });
    } finally {
      if (isCurrentDesktopListRequest(desktopListRequestRef.current, traceId)) setDesktopsLoaded(true);
    }
  }, []);

  const loadDesktopDetail = useCallback(async (desktopId: string) => {
    const traceId = newDesktopTraceId();
    const startedAt = performance.now();
    desktopLoadRequests.current.set(desktopId, traceId);
    const isLatest = () => desktopLoadRequests.current.get(desktopId) === traceId;
    let error: string | undefined;
    setLoadingDesktopId(desktopId);
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, {
        headers: { [DESKTOP_TRACE_HEADER]: traceId },
        signal: AbortSignal.timeout(30_000),
      });
      const data = await res.json();
      if (res.ok && data.desktop) {
        if (isLatest()) setDesktopDetails((prev) => ({ ...prev, [desktopId]: data.desktop as OperationsDesktop }));
      } else {
        error = typeof data.error === 'string' ? data.error : `加载工作桌面失败（HTTP ${res.status}）`;
      }
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      reportDesktopStage(traceId, timeout ? 'load_timeout' : 'load_network', startedAt);
      error = timeout ? '加载工作桌面超时' : '无法加载工作桌面，请检查网络后重试';
    } finally {
      if (isLatest()) {
        desktopLoadRequests.current.delete(desktopId);
        setDesktopLoads((previous) => ({ ...previous, [desktopId]: { traceId, error } }));
        setLoadingDesktopId((cur) => (cur === desktopId ? null : cur));
      }
    }
  }, []);

  const refreshDags = useCallback(async () => {
    try {
      const res = await fetch('/api/dags');
      const data = await res.json();
      if (Array.isArray(data.dags)) setDags(data.dags);
    } catch {
      // Ignore
    }
  }, []);

  const refreshSkills = useCallback(async () => {
    try {
      const res = await fetch('/api/skills');
      const data = await res.json();
      if (Array.isArray(data.skills)) setSkills(data.skills);
      if (Array.isArray(data.templates)) setSkillTemplates(data.templates);
    } catch {
      // Ignore
    }
  }, []);

  const refreshTools = useCallback(async () => {
    try {
      const res = await fetch('/api/tools');
      const data = await res.json();
      if (Array.isArray(data.tools)) setTools(data.tools);
    } catch {
      // Ignore
    }
  }, []);

  const refreshCognition = useCallback(async () => {
    try {
      const res = await fetch('/api/cognition');
      const data = await res.json();
      if (res.ok && data && typeof data === 'object' && Array.isArray(data.memories) && data.soul) {
        setCognition(data as CognitionSnapshotView);
      }
    } catch {
      // Ignore
    }
  }, []);

  // 初始化载入工作桌面清单
  useEffect(() => {
    refreshDesktops();
  }, [refreshDesktops]);

  // 会话顶栏显示服务端按站点日历解析的当前班次；回到前台时重读，不使用浏览器时区
  useEffect(() => {
    if (sidebarMode !== 'sessions') return;
    let cancelled = false;
    const load = async () => {
      try {
        const overview = await fetch('/api/world/overview').then((res) => res.json()) as { worlds?: Array<{ worldId?: string }> };
        const ids = (overview.worlds ?? []).map((world) => world.worldId).filter((id): id is string => Boolean(id)).slice(0, 3);
        const lines: string[] = [];
        for (const id of ids) {
          const body = await fetch(`/api/world/shift-window?world_id=${encodeURIComponent(id)}`).then((res) => res.json()) as {
            relative_window?: { current_shift?: { kind?: string; label?: string; shiftDate?: string; reason?: string } };
          };
          const shift = body.relative_window?.current_shift;
          if (shift?.kind === 'resolved' && shift.label && shift.shiftDate) lines.push(`${shift.label} ${shift.shiftDate}`);
          else if (shift?.reason) lines.push(shift.reason);
        }
        if (!cancelled) setSessionShiftLine(lines.join(' · '));
      } catch {
        if (!cancelled) setSessionShiftLine('');
      }
    };
    void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sidebarMode]);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/world/overview')
      .then((res) => res.json())
      .then((data: { worlds?: unknown[] }) => {
        if (!cancelled && Array.isArray(data.worlds)) setUsableAssetCount(data.worlds.length);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const tab = readLegacySettingsTab(window.location.search, window.location.hash);
    if (!tab) return;
    if (resolveSettingsSurface(tab) === 'assets') {
      setAssetCenterTab(tab);
      setAssetCenterSection('manage');
      setAssetCenterOpen(true);
      return;
    }
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  }, []);

  const saveMemoryFromMessage = useReplyMemory({
    sessions,
    setSessions,
    settings,
    onSnapshot: setCognition,
  });

  /** 保存冲突策略；失败时抛错，由设置页提示原因，界面保持原来的选择 */
  const handleChangeConflictPolicy = useCallback(async (policy: ConflictPolicy) => {
    const res = await fetch('/api/workspace/prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conflictPolicy: policy }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.prefs?.conflictPolicy) throw new Error(data?.error || '保存冲突策略失败');
    setConflictPolicy(data.prefs.conflictPolicy);
  }, []);

  useEffect(() => {
    fetch('/api/gateway/providers')
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.providers)) {
          setProviders(data.providers);
        }
        if (Array.isArray(data.keys)) {
          setKeyStatuses(data.keys);
        }
        if (data.piStatus && typeof data.piStatus === 'object') {
          setPiStatus(data.piStatus as PiRuntimeStatus);
        }
      })
      .catch(() => {});
    fetch('/api/workspace/prefs')
      .then((res) => res.json())
      .then((data) => {
        if (data.prefs?.conflictPolicy) {
          setConflictPolicy(data.prefs.conflictPolicy);
        }
      })
      .catch(() => {});
    refreshDags();
    refreshSkills();
    refreshTools();
    refreshCognition();
  }, [refreshDags, refreshSkills, refreshTools, refreshCognition]);

  // Measure floating composer height dynamically across window resize, mobile keyboards, attachments & multiline input
  useEffect(() => {
    const el = composerWrapperRef.current;
    if (!el) return;

    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) {
        setComposerSpacerHeight(Math.ceil(h) + 20);
      }
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [workbook, documents.length, input, isStreaming, messages.length]);

  // Auto-resize textarea smoothly to content height
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(144, Math.max(36, ta.scrollHeight))}px`;
  }, [input, topRecommendedSuggestion]);

  useEffect(() => {
    const sc = scrollContainerRef.current;
    if (sc) {
      sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, isStreaming]);

  // Lazy-hydrate sample session if it has sampleKey and no workbook loaded yet
  const hydrateSampleIfNeeded = useCallback(
    async (session: ChatSession) => {
      if (!session.sampleKey) return;
      if (session.workbook && session.messages.length > 0) return;

      setIsLoadingSample(true);
      setBannerError(null);
      try {
        const res = await fetch('/api/workbook/sample', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sampleKey: session.sampleKey }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '示例工作簿加载失败');
        const wb = data as WorkbookSummary;
        const intro = buildWorkbookIntroMessage(wb);
        updateSession(session.id, (s) => ({
          ...s,
          workbook: wb,
          messages: s.messages.length === 0 ? [intro] : s.messages,
        }));
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : '示例数据加载失败');
      } finally {
        setIsLoadingSample(false);
      }
    },
    [updateSession]
  );

  const handleSelectSession = (sessionId: string) => {
    setActiveSessionId(sessionId);
    setEditingHeaderTitle(false);
    const target = sessions.find((s) => s.id === sessionId);
    if (target) {
      hydrateSampleIfNeeded(target);
    }
  };

  const handleSaveSettings = (next: GatewaySettings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const handleSaveUserMemory = (note: string) => {
    setUserMemoryNote(note);
    try {
      localStorage.setItem(USER_MEMORY_STORAGE_KEY, note);
    } catch {
      // Ignore
    }
  };

  const handleChangeChatFontSize = (size: ChatFontSize) => {
    setChatFontSize(size);
    try {
      localStorage.setItem(FONT_SIZE_STORAGE_KEY, size);
    } catch {
      // Ignore
    }
  };

  const rememberSessionReturn = () => {
    sessionReturnRef.current = {
      scrollTop: scrollContainerRef.current?.scrollTop ?? 0,
      restoreFocus: true,
    };
  };

  const restoreSessionReturn = () => {
    const saved = sessionReturnRef.current;
    sessionReturnRef.current = null;
    if (!saved) return;
    // 等全页中心卸掉后再恢复，避免关闭按钮把焦点留在 body
    window.setTimeout(() => {
      if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = saved.scrollTop;
      if (saved.restoreFocus) textareaRef.current?.focus();
    }, 0);
  };

  const openAssetCenter = (tab: SettingsModalTab = 'world', section: 'analyses' | 'manage' = 'manage') => {
    rememberSessionReturn();
    setAssetCenterTab(tab);
    setAssetCenterSection(section);
    setAssetCenterOpen(true);
  };

  useEffect(() => {
    if (!assetCenterOpen) return;
    rememberSessionReturn();
  }, [assetCenterOpen]);

  const closeAssetCenter = () => {
    setAssetCenterOpen(false);
    restoreSessionReturn();
  };

  const openUnifiedSettings = (tab: SettingsModalTab = 'gateway') => {
    if (resolveSettingsSurface(tab) === 'assets') {
      openAssetCenter(tab);
      return;
    }
    setSettingsInitialTab(tab);
    setSettingsModalOpen(true);
  };

  const {
    createAndActivateNewSession,
    createAndActivateCompareSession,
    handleTogglePin,
    handleToggleArchive,
    handleRenameSession,
    handleDeleteSession,
    handleAdoptSide,
  } = useSessionActions({
    setSessions,
    setActiveSessionId,
    setEditingHeaderTitle,
    setBannerError,
    settings,
    updateSession,
    setDrafts,
    setOpenDesktopTabs,
    setActiveDesktopTabId,
    activeSessionId,
  });

  const { handleUploadFiles } = useFileUpload({ activeSession, setBannerError, setIsUploading, updateSession, withoutStaleCopy });

  /** 请求并写入会话标题；失败时静默，保留默认名 */
  const requestSessionTitle = useCallback(
    async (
      sessionId: string,
      userPrompt: string,
      assistantReply: string
    ) => {
      try {
        const res = await fetch('/api/session/summarize-title', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // 模型服务卡住时放弃，不挡住其它会话命名
          signal: AbortSignal.timeout(60_000),
          body: JSON.stringify({
            userPrompt,
            assistantReply,
            settings,
          }),
        });
        const data = await res.json();
        if (res.ok && typeof data.title === 'string' && data.title.trim()) {
          updateSession(
            sessionId,
            // 等待期间用户可能已手动改名，不覆盖
            (s) => (hasDefaultTitle(s) ? { ...s, title: data.title.trim(), titleAutoGenerated: true } : s),
            false
          );
          if (data.usage) {
            recordUsageIntoStats(sessionId, data.usage, [
              {
                provider: settings.lightweight.provider,
                modelId: settings.lightweight.modelId,
                tier: 'lightweight',
                promptTokens: data.usage.promptTokens || 0,
                completionTokens: data.usage.completionTokens || 0,
                totalTokens: data.usage.totalTokens || 0,
                calls: 1,
              },
            ]);
          }
        }
      } catch {
        // Fallback silently
      }
    },
    [recordUsageIntoStats, settings, updateSession]
  );

  // 普通会话：默认名的会话有一轮结束就补标题。依据保存的会话状态而不是发送时的回调，
  // 所以刷新页面、插话取代旧任务之后仍能命名。一次只请求一个，每轮提问最多试一次。
  const titleAttemptsRef = useRef<Set<string>>(new Set());
  const titlePendingRef = useRef(false);
  const [titleRound, setTitleRound] = useState(0);
  useEffect(() => {
    if (titlePendingRef.current) return;
    for (const s of sessions) {
      const req = pendingTitleRequest(s);
      if (!req || titleAttemptsRef.current.has(req.key)) continue;
      titleAttemptsRef.current.add(req.key);
      titlePendingRef.current = true;
      void requestSessionTitle(s.id, req.userPrompt, req.assistantReply).finally(() => {
        titlePendingRef.current = false;
        // 触发下一次检查，处理其余待命名的会话
        setTitleRound((n) => n + 1);
      });
      return;
    }
  }, [sessions, requestSessionTitle, titleRound]);

  const { followTask, probeTask, taskSeqRef, handleTaskAction } = useTaskTracking({
    setSessions,
    recordUsageIntoStats,
    refreshSkills,
    refreshDags,
    refreshCognition,
    sessions,
    setBannerError,
  });

  const { sendMessageToSession } = useSendMessage({
    setBannerError,
    userMemoryNote,
    updateSession,
    beginStream,
    setSessions,
    settings,
    enterpriseAssets,
    recordUsageIntoStats,
    refreshSkills,
    refreshDags,
    refreshCognition,
    followTask,
    probeTask,
    taskSeqRef,
    endStream,
  });

  const {
    planRequests,
    sendExperimentToSession,
    runExperimentJudge,
    editPlanning,
    requestPlanning,
    retryExperimentSide,
  } = useExperiments({
    updateSession,
    settings,
    setSessions,
    refreshSkills,
    refreshDags,
    refreshCognition,
    probeTask,
    recordUsageIntoStats,
    userMemoryNote,
    enterpriseAssets,
    sessions,
    abortControllersRef,
    judgeAbortRef,
    beginStream,
    endStream,
    isStreaming,
    setBannerError,
    requestSessionTitle,
    setJudgingIds,
    setJudgeErrors,
  });

  /** 终止当前会话正在进行的前台回复（及其已创建的任务）；对比会话则终止两侧与评测方案规划 */
  const handleStopStreaming = () => {
    if (!activeSession) return;
    if (activeSession.mode === 'compare') {
      for (const c of abortControllersRef.current.get(activeSession.id) ?? []) c.abort();
      for (const exp of activeSession.compareExperiments ?? []) {
        if (!exp.responseA.isStreaming && !exp.responseB.isStreaming) continue;
        planRequests.current.get(exp.id)?.abort();
        for (const m of [exp.responseA, exp.responseB]) {
          if (isTaskPending(m) && m.taskId) {
            void fetch(`/api/tasks/${m.taskId}/cancel`, { method: 'POST' }).catch(() => undefined);
          }
        }
      }
      return;
    }
    // 用户主动终止：此刻已排队的消息保留但标记为暂停，不自动发送（避免刚终止又被它们启动新任务）；
    // 终止之后新排的消息不受影响，照常自动发送
    const stoppedId = activeSession.id;
    setSendQueue((prev) =>
      prev[stoppedId]?.length
        ? { ...prev, [stoppedId]: prev[stoppedId].map((q) => ({ ...q, held: true })) }
        : prev
    );
    for (const c of abortControllersRef.current.get(activeSession.id) ?? []) c.abort();
    // 后台任务不占用前台流，中止前台流取消不到它们，需逐个取消；终止后的任务不可重启
    for (const m of activeSession.messages) {
      if (isTaskPending(m) && m.taskId) {
        void fetch(`/api/tasks/${m.taskId}/cancel`, { method: 'POST' }).catch(() => undefined);
      }
    }
  };

  /** 把消息放进当前会话的待发队列 */
  const enqueueMessage = (sessionId: string, text: string) => {
    const item: QueuedMessage = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text };
    setSendQueue((prev) => ({ ...prev, [sessionId]: [...(prev[sessionId] ?? []), item] }));
  };

  const removeQueuedMessage = (sessionId: string, itemId: string) => {
    setSendQueue((prev) => {
      const rest = (prev[sessionId] ?? []).filter((q) => q.id !== itemId);
      const next = { ...prev };
      if (rest.length > 0) next[sessionId] = rest;
      else delete next[sessionId];
      return next;
    });
  };

  /**
   * 点击胶囊：会话空闲时直接发送；任务进行中则停掉旧任务，把原问题与追问合并后重新处理，
   * 服务端复用旧任务已经产出的内容。
   */
  const sendQueuedNow = async (item: QueuedMessage) => {
    const session = activeSession;
    if (!session) return;
    if (dispatchLockRef.current.has(session.id)) return;
    // 核对附件、取消旧任务期间挡住自动派发和重复点击
    dispatchLockRef.current.add(session.id);
    try {
      // 先核对附件再停旧任务，避免停了之后新任务又缺附件
      if (!(await attachmentsReady(session))) return;
      if (!session.messages.some(isTurnRunning)) {
        removeQueuedMessage(session.id, item.id);
        void sendMessageToSession(session, item.text);
        return;
      }
      const taskIds = session.messages.flatMap((m) => (isTurnRunning(m) && m.taskId ? [m.taskId] : []));
      for (const id of taskIds) {
        const res = await fetch(`/api/tasks/${id}/cancel`, { method: 'POST' });
        // 404 = 服务端已无此任务；其它失败说明旧任务可能还在跑，保留胶囊让用户重试
        if (!res.ok && res.status !== 404) throw new Error(`停止旧任务失败 (${res.status})`);
      }
      for (const c of abortControllersRef.current.get(session.id) ?? []) c.abort();
      const mergedPrompt = mergeFollowUp(session.messages, item.text);
      const messages = supersedeRunningTurns(session.messages);
      updateSession(session.id, (s) => ({ ...s, messages: supersedeRunningTurns(s.messages) }));
      removeQueuedMessage(session.id, item.id);
      void sendMessageToSession({ ...session, messages }, item.text, { mergedPrompt, supersedes: taskIds });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '停止旧任务失败');
    } finally {
      dispatchLockRef.current.delete(session.id);
    }
  };

  // 自动派发：会话空闲（回复与后台任务都结束）且未被用户终止时，按序发出队首消息
  useEffect(() => {
    for (const [sid, queue] of Object.entries(sendQueue)) {
      // 暂停（held）的消息跳过，只自动发送其后正常排队的
      const head = queue.find((q) => !q.held);
      if (!head || dispatchLockRef.current.has(sid)) continue;
      const target = sessions.find((x) => x.id === sid);
      if (!target || target.mode === 'compare' || sessionBusy(target)) continue;
      dispatchLockRef.current.add(sid);
      removeQueuedMessage(sid, head.id);
      void sendMessageToSession(target, head.text).finally(() => dispatchLockRef.current.delete(sid));
    }
  });

  const handleSendMessage = async (overridePrompt?: string) => {
    if (!activeSession) return;
    const text = (overridePrompt ?? input).trim();
    if (!text) return;
    // 对比会话需要两路完整结果，进行中不接受新消息；普通会话允许补充
    if (!isBusy && !overridePrompt && activeSession.mode !== 'compare' && wantsDesktop(text)) {
      setInput('');
      setHistoryRequest(activeSession.id);
      return;
    }
    if (isStreaming && activeSession.mode === 'compare') return;
    // 排队的消息等到真正发出时再核对附件
    if ((!isBusy || overridePrompt) && (activeSession.documents.length || activeSession.workbook)) {
      if (sendCheckRef.current) return;
      sendCheckRef.current = true;
      try {
        if (!(await attachmentsReady(activeSession))) return;
      } finally {
        sendCheckRef.current = false;
      }
    }
    if (activeSession.mode === 'compare') {
      // 实验的配置不完整、或两侧没有差异时不运行，把原因告诉用户
      if (!activeDraftCheck.ok) {
        setBannerError(activeDraftCheck.error);
        return;
      }
      if (!overridePrompt) setInput('');
      setExperimentSetupOpen(false);
      await sendExperimentToSession(activeSession, activeDraft, text);
      return;
    }
    // 回复/任务进行中：默认先排队（输入框上方出现消息胶囊），点胶囊可直接发送；建议类的程序化发送不排队
    if (isBusy && !overridePrompt) {
      enqueueMessage(activeSession.id, text);
      setInput('');
      return;
    }
    if (!overridePrompt) setInput('');
    await sendMessageToSession(activeSession, text);
  };

  const handleHandoffToNewSession = (title: string, prompt: string) => {
    const newSess = createAndActivateNewSession(title);
    setTimeout(() => {
      sendMessageToSession(newSess, prompt);
    }, 30);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length > 0) {
      handleUploadFiles(e.dataTransfer.files);
    }
  };

  const activeContextCount =
    (workbook ? workbook.tables.length - (contextConfig.disabledTables?.length || 0) : 0) +
    documents.length +
    (contextConfig.customInstructions?.trim() ? 1 : 0);

  const activeDesktopTabObj = useMemo(
    () => openDesktopTabs.find((t) => getDesktopTabKey(t) === activeDesktopTabId) ?? null,
    [openDesktopTabs, activeDesktopTabId]
  );

  const activeRuntimeDesktopId =
    activeDesktopTabObj && activeDesktopTabObj.kind !== 'design'
      ? activeDesktopTabObj.desktopId
      : null;

  const activeDesignSessionId =
    activeDesktopTabObj?.kind === 'design' ? activeDesktopTabObj.designSessionId ?? null : null;

  const activeDesktop = activeRuntimeDesktopId ? desktopDetails[activeRuntimeDesktopId] ?? null : null;

  const activeDesktopSessions = useMemo(
    () =>
      activeRuntimeDesktopId
        ? sessions.filter(
            (s) => s.scope === 'desktop' && s.mode !== 'desktop_design' && s.desktopId === activeRuntimeDesktopId
          )
        : [],
    [sessions, activeRuntimeDesktopId]
  );

  const sidebarDesktopSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.scope === 'desktop' &&
          (s.mode === 'desktop_design' ||
            (activeRuntimeDesktopId && s.desktopId === activeRuntimeDesktopId))
      ),
    [sessions, activeRuntimeDesktopId]
  );

  const activeDesktopSession = useMemo(() => {
    if (!activeRuntimeDesktopId) return null;
    const mappedId = activeDesktopSessionMap[activeRuntimeDesktopId];
    return (
      activeDesktopSessions.find((s) => s.id === mappedId) ||
      activeDesktopSessions.find((s) => !s.archived) ||
      null
    );
  }, [activeRuntimeDesktopId, activeDesktopSessionMap, activeDesktopSessions]);

  const activeDesignSessionObj = activeDesignSessionId
    ? sessions.find((s) => s.id === activeDesignSessionId) ?? null
    : null;
  const headerTargetSession =
    sidebarMode === 'desktop'
      ? (activeDesignSessionObj ?? activeDesktopSession ?? activeSession)
      : activeSession;
  const headerWorkbook = headerTargetSession?.workbook ?? null;
  const headerDocuments = headerTargetSession?.documents ?? [];
  const headerContextConfig = headerTargetSession?.contextConfig ?? DEFAULT_CONTEXT_CONFIG;
  const headerContextCount =
    (headerWorkbook ? headerWorkbook.tables.length - (headerContextConfig.disabledTables?.length || 0) : 0) +
    headerDocuments.length +
    (headerContextConfig.customInstructions?.trim() ? 1 : 0);
  const headerTokenCount = headerTargetSession?.tokenUsage?.totalTokens ?? 0;

  const {
    handleDesktopMutated,
    handleOpenDesktopTab,
    handleTogglePinDesktop,
    createDesktopSessionFor,
    handleOpenDesignSessionTab,
    handleSelectWorkspaceTab,
    handleCloseDesktopTab,
    handleArchiveDesktop,
    handleDeleteDesktop,
    handleRestoreArchivedDesktop,
  } = useDesktopTabs({
    setSidebarMode,
    setActiveDesktopTabId,
    setLastRuntimeDesktopId,
    setOpenDesktopTabs,
    loadDesktopDetail,
    sessions,
    openDesktopTabs,
    setDesktopDetails,
    setArchivedDesktopCount,
    setDesktops,
    desktops,
    setSessions,
    setActiveDesktopSessionMap,
  });

  const {
    handleStartDesignSession,
    handleUpdateDesignConfig,
    handleSubmitDesignMessage,
    handleRunDesignRound,
    handleRegenerateDesignRound,
    handleAbortDesignRound,
    handleSolidifyDesignRound,
  } = useDesktopDesign({
    setSessions,
    setSidebarMode,
    setActiveDesktopTabId,
    setOpenDesktopTabs,
    setDesktopDetails,
    updateSession,
    sessions,
    settings,
    desktopDetails,
    beginStream,
    recordUsageIntoStats,
    endStream,
    designTurnPendingRef,
    setBannerError,
    setDesignTurnPendingIds,
    abortControllersRef,
    handleDesktopMutated,
  });

  const handleSendDesktopChat = async (
    desktop: OperationsDesktop,
    session: ChatSession,
    prompt: string,
    canvasContext = '',
  ) => {
    const curVer = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
    const desktopCtxText = [
      `【当前制造运营工作桌面上下文】`,
      '解释当前画面时优先引用画布已有结果并说明范围和时间。询问最新数据时重新只读查询。新增组件只生成候选，不改变运行版。缺少工具、来源或字段时明确缺口和下一步，不用模拟值补齐。',
      `桌面名称：${desktop.name}（分类：${desktop.category}）`,
      curVer ? `当前版本：v${curVer.versionNumber}（已固化运行态）` : '',
      curVer?.manifest.worldIds.length ? `绑定世界：${curVer.manifest.worldIds.join('、')}` : '',
      curVer?.manifest.operations.length
        ? `桌面绑定操作：${curVer.manifest.operations.map((o) => `${o.label}(${o.worldId}.${o.operationId})`).join('、')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const prevCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const enriched: ChatSession = {
      ...session,
      contextConfig: {
        ...prevCtx,
        desktopWorldIds: curVer?.manifest.worldIds ?? [],
        // 桌面元数据 + 画布最近读取的数据（后者没有时省略）；用户自己的自定义指令排在最后
        customInstructions: [desktopCtxText, canvasContext, prevCtx.customInstructions.trim()].filter(Boolean).join('\n\n'),
      },
    };
    await sendMessageToSession(enriched, prompt);
  };

  const handleStopDesktopChat = (session: ChatSession) => {
    for (const c of abortControllersRef.current.get(session.id) ?? []) c.abort();
    for (const m of session.messages) {
      if (isTaskPending(m) && m.taskId) {
        void fetch(`/api/tasks/${m.taskId}/cancel`, { method: 'POST' }).catch(() => undefined);
      }
    }
  };

  const desktopListStatus: 'loading' | 'failed' | 'ready' = !desktopsLoaded
    ? 'loading'
    : desktopListFailure
      ? 'failed'
      : 'ready';

  const [previewLayout,setPreviewLayout]=useState<boolean | import('./shared/desktopIntent').LayoutCommand>(false);
  const [historyRequest,setHistoryRequest]=useState<string|null>(null);
  const [historyOff,setHistoryOff]=useState(()=>{
    try{return localStorage.getItem('desktop-history-off')==='1'}catch{return true}
  });
  const historyAvailable=useMemo(()=>historySessions(sessions,historyOff).length>0,[sessions,historyOff]);
  const draftState = useComponentDraft(sidebarMode==='desktop'?activeRuntimeDesktopId || '':'', sidebarMode === 'desktop'||historyRequest!==null||!!previewLayout);
  const [showDraft,setShowDraft]=useState(false);
  const draftCount=draftState.draft?.items.length??0;
  useEffect(()=>{
    setShowDraft(false);
    setPreviewLayout(false);
  }, [sidebarMode, activeRuntimeDesktopId]);
  const desktopEntryDecision = useMemo(
    () =>
      decideDesktopEntry({
        listStatus: desktopListStatus,
        desktops,
        lastRuntimeId: lastRuntimeDesktopId,
        drafts: {
          historyAvailable, personalizationOff:historyOff,
          componentCount:draftCount,
          usableAssets: usableAssetCount > 0 || skills.length > 0 || dags.length > 0,
        },
      }),
    [historyAvailable, historyOff, draftCount, desktopListStatus, desktops, lastRuntimeDesktopId, usableAssetCount, skills.length, dags.length],
  );

  const enterDefaultDesktopOrCreate = useCallback(() => {
    if (activeDesktopTabId) return;
    if (desktopEntryDecision.kind === 'loading' || desktopEntryDecision.kind === 'failed') return;
    if (desktopEntryDecision.kind === 'run') {
      handleOpenDesktopTab(desktopEntryDecision.desktopId);
    }
  }, [activeDesktopTabId, desktopEntryDecision, handleOpenDesktopTab]);

  useEffect(() => {
    if (pendingDesktopEntryRef.current && desktopsLoaded && sidebarMode === 'desktop') {
      pendingDesktopEntryRef.current = false;
      enterDefaultDesktopOrCreate();
    }
  }, [desktopsLoaded, sidebarMode, enterDefaultDesktopOrCreate]);

  useEffect(() => {
    if (sidebarMode !== 'desktop' || activeDesktopTabId) return;
    if (desktopEntryDecision.kind === 'run') enterDefaultDesktopOrCreate();
  }, [sidebarMode, activeDesktopTabId, desktopEntryDecision, enterDefaultDesktopOrCreate]);

  // 运行桌面的两档显示：默认保留左侧栏和顶部标签栏；点标签栏最右侧按钮才进入完整全屏。
  // 全屏只决定“画不画”侧栏，不改 sidebarOpen / sidebarWidth，退出后用户原有偏好自然还在。
  const [desktopFullscreenWanted, setDesktopFullscreen] = useState(false);
  const runningDesktopShown = sidebarMode === 'desktop' && Boolean(activeRuntimeDesktopId);
  const desktopFullscreen = desktopFullscreenWanted && runningDesktopShown;
  // 离开运行桌面（回会话、切到设计标签、关掉最后一个标签）即退出，下次打开仍是默认档
  useEffect(() => {
    if (!runningDesktopShown) setDesktopFullscreen(false);
  }, [runningDesktopShown]);

  // 真实侧栏与“折叠后悬浮预览”共用同一组属性，避免两处重复
  const sidebarProps = {
    sessions,
    activeSessionId,
    streamingSessionIds: Object.keys(streamCounts).filter((id) => (streamCounts[id] ?? 0) > 0),
    totalGlobalTokens: usageStats.totalTokens,
    sidebarMode,
    onChangeSidebarMode: (nextMode: 'sessions' | 'desktop') => {
      setSidebarMode(nextMode);
      if (nextMode === 'desktop') {
        if (desktopsLoaded) {
          enterDefaultDesktopOrCreate();
        } else {
          pendingDesktopEntryRef.current = true;
        }
      }
    },
    desktops,
    archivedDesktopCount,
    activeDesktopId: activeRuntimeDesktopId,
    activeDesignSessionId,
    desktopSessions: sidebarDesktopSessions,
    activeDesktopSessionId: activeDesktopSession?.id || '',
    onSelectDesktop: (id: string) => handleOpenDesktopTab(id),
    onCreateDesktop: undefined,
    showCreateDesktop: false,
    onOpenArchiveLibrary: () => setArchiveModalOpen(true),
    onTogglePinDesktop: handleTogglePinDesktop,
    onRequestRemoveDesktop: (d: DesktopSummary) => setRemoveTargetDesktop(d),
    onCreateDesktopSession: () => {
      if (activeDesktop) createDesktopSessionFor(activeDesktop);
    },
    onSelectDesktopSession: (sessionId: string) => {
      if (activeRuntimeDesktopId) {
        setActiveDesktopSessionMap((prev) => ({ ...prev, [activeRuntimeDesktopId]: sessionId }));
      }
    },
    onSelectDesignSession: (sessionId: string) => handleOpenDesignSessionTab(sessionId),
    onCreateNewSession: () => {
      setSidebarMode('sessions');
      createAndActivateNewSession();
    },
    onCreateCompareSession: () => {
      setSidebarMode('sessions');
      createAndActivateCompareSession();
    },
    onSelectSession: (id: string) => {
      setSidebarMode('sessions');
      handleSelectSession(id);
    },
    onTogglePinSession: handleTogglePin,
    onToggleArchiveSession: handleToggleArchive,
    onRenameSession: handleRenameSession,
    onDeleteSession: handleDeleteSession,
    onOpenSettings: () => openUnifiedSettings('gateway'),
    onOpenUserModal: () => setUserModalOpen(true),
  };

  return (
    <div
      className="h-screen flex bg-white text-slate-900 overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {/* Unified Multi-Format File Picker triggered via '+' inside the composer */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".xlsx,.xls,.docx,.pptx,.pdf,.md,.markdown,.txt,.csv,.json,.html,.htm"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) {
            handleUploadFiles(picked);
          }
        }}
      />

      {/* Left Column: AgentPod Session History Rail */}
      {sidebarOpen && !desktopFullscreen && (
        <ChatHistorySidebar
          {...sidebarProps}
          width={sidebarWidth}
          onCollapseSidebar={() => setSidebarOpen(false)}
        />
      )}
      {/* 侧栏与主会话区之间的分割线：拖拽调宽，点击折叠 / 展开 */}
      {!desktopFullscreen && (
        <SidebarResizer
          width={sidebarWidth}
          open={sidebarOpen}
          onResize={setSidebarWidth}
          onToggle={() => setSidebarOpen((v) => !v)}
        />
      )}

      {sidebarMode==='desktop' && activeRuntimeDesktopId && draftCount>0 && <button className="fixed top-16 right-5 z-30 bg-white shadow rounded-lg px-3 py-2 text-sm" onClick={()=>setShowDraft(true)}>有 {draftCount} 项待加入</button>}
      {historyRequest!==null && <HistoryPicker sessions={sessions} off={historyOff} explicit={historyRequest||undefined}
        state={draftState} close={()=>setHistoryRequest(null)}
        exclude={id=>updateSession(id,s=>({...s,excludeDesktopHistory:true}))}
        preview={()=>{setHistoryRequest(null);setPreviewLayout(true)}}/>}
      {previewLayout && draftState.draft && <LayoutPreview command={typeof previewLayout==='object'?previewLayout:undefined} manage={()=>{setPreviewLayout(false);setShowDraft(true)}} draft={draftState.draft} close={()=>setPreviewLayout(false)}/>}
      {showDraft && <DraftList preview={()=>{setShowDraft(false);setPreviewLayout(true)}} state={draftState} close={()=>setShowDraft(false)}/>}
      {/* Right Column: Full-height Operations Desktop OR Conversation Workspace */}
      {sidebarMode === 'desktop' ? (
        <DesktopWorkspace
          fullscreen={desktopFullscreen}
          onFullscreenChange={setDesktopFullscreen}
          allDesktops={desktops}
          openTabs={openDesktopTabs}
          activeTabId={activeDesktopTabId}
          activeDesktop={activeDesktop}
          desktopDetails={desktopDetails}
          desktopLoad={activeRuntimeDesktopId ? desktopLoads[activeRuntimeDesktopId] : undefined}
          desktopListFailure={desktopListFailure}
          desktopListStatus={desktopListStatus}
          entryDecision={desktopEntryDecision}
          onRetryDesktopList={() => {
            void refreshDesktops();
          }}
          headerActions={
            <>
              {(headerTokenCount > 0 || sidebarMode === 'desktop') && (
                <button
                  type="button"
                  onClick={() => setUserModalOpen(true)}
                  title="查看 Token 用量统计"
                  className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-700 tabular-nums transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{headerTokenCount.toLocaleString('zh-CN')} tok</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => openAssetCenter('world', 'analyses')}
                data-testid="open-asset-center"
                title="资产与能力"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>资产与能力</span>
              </button>

              <button
                type="button"
                onClick={() => setContextDrawerOpen(true)}
                title="查看并编辑当前会话上下文"
                aria-label="编辑当前会话上下文"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  headerContextCount > 0
                    ? 'border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100/70'
                    : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span className="hidden sm:inline">上下文</span>
                {headerContextCount > 0 && (
                  <span className="font-mono text-[11px] tabular-nums">{headerContextCount}</span>
                )}
              </button>
            </>
          }
          historyOff={historyOff}
          onHistoryOff={off=>{setHistoryOff(off);try{localStorage.setItem('desktop-history-off',off?'1':'0')}catch{setBannerError('偏好仅本次有效')}}}
          onDesktopSuggestion={(suggestion) => {
            if (suggestion === 'assets' || suggestion === 'organize' || suggestion === 'layout' || suggestion === 'preview') {
              if (suggestion === 'layout') setPreviewLayout(true);
              else if (suggestion === 'organize') setHistoryRequest('');
              else if (suggestion === 'assets') openAssetCenter('world', 'analyses');
              else setSidebarMode('sessions');
              return;
            }
            setSidebarMode('sessions');
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          sessions={sessions}
          loadingDesktop={Boolean(activeRuntimeDesktopId && loadingDesktopId === activeRuntimeDesktopId)}
          streamingSessionIds={sidebarProps.streamingSessionIds}
          designTurnPendingIds={designTurnPendingIds}
          collapsedSidebarPeek={
            !sidebarOpen ? (
              <CollapsedSidebarPeek
                sidebarProps={sidebarProps}
                onExpand={() => {
                  setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
                  setSidebarOpen(true);
                }}
              />
            ) : undefined
          }
          desktopSessions={activeDesktopSessions}
          activeDesktopSession={activeDesktopSession}
          chatBusy={activeDesktopSession ? sessionBusy(activeDesktopSession) : false}
          onSelectTab={handleSelectWorkspaceTab}
          onCloseTab={handleCloseDesktopTab}
          onOpenDesktopTab={handleOpenDesktopTab}
          onClearTabRefresh={(tabKey) =>
            setOpenDesktopTabs((prev) =>
              prev.map((t) => (getDesktopTabKey(t) === tabKey ? { ...t, needsRefresh: false } : t))
            )
          }
          onDraftChanged={() => void draftState.reload()}
          onLayoutRequest={command=>{
            const draft=draftState.draft;
            if (!draft || draft.stale || draft.base!==desktopDetails[draft.target]?.activeVersionId) return '请重新核对目标桌面及草稿版本';
            if (draft.items.filter(i=>i.title===command.title).length!==1) return '请提供草稿中的唯一完整标题，原桌面未修改';
            setPreviewLayout(command);
            return '';
          }}
          onStartDesignSession={handleStartDesignSession}
          onUpdateDesignConfig={handleUpdateDesignConfig}
          onSubmitDesignMessage={handleSubmitDesignMessage}
          onGenerateDesign={handleRunDesignRound}
          onRegenerateDesignRound={handleRegenerateDesignRound}
          onAbortDesignRound={handleAbortDesignRound}
          onSolidifyDesignRound={handleSolidifyDesignRound}
          onUploadDesignDocuments={(sid, files) => handleUploadFiles(files, sid)}
          onRemoveDesignDocument={(sid, docId) =>
            updateSession(sid, (s) => ({
              ...s,
              documents: s.documents.filter((d) => d.docId !== docId),
            }))
          }
          onSelectDesktopSession={(sessionId) => {
            if (activeRuntimeDesktopId) {
              setActiveDesktopSessionMap((prev) => ({ ...prev, [activeRuntimeDesktopId]: sessionId }));
            }
          }}
          onCreateDesktopSession={(desk) => createDesktopSessionFor(desk)}
          onSendDesktopChat={handleSendDesktopChat}
          onStopDesktopChat={handleStopDesktopChat}
          onRetryDesktopTask={(session, message) => void handleTaskAction(session.id, message, 'retry')}
          onUploadDesktopDocuments={(sid, files) => handleUploadFiles(files, sid)}
          onRemoveDesktopDocument={(sid, docId) =>
            updateSession(sid, (s) => ({
              ...s,
              documents: s.documents.filter((d) => d.docId !== docId),
            }))
          }
        />
      ) : (
      <>
      <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
        {/* Session Title Header Bar (h-12 aligned identically with Left Sidebar Top Row) */}
        <div className="relative h-12 shrink-0 px-4 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
          <HeaderToast message={headerToast} onClose={() => setHeaderToast(null)} testId="app-header-toast" />
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {!sidebarOpen && (
              <div className="flex items-center gap-2 shrink-0 pr-2 border-r border-slate-200">
                {/* 悬停弹出默认宽度的侧栏预览，点击以默认宽度恢复侧栏 */}
                <CollapsedSidebarPeek
                  sidebarProps={sidebarProps}
                  onExpand={() => {
                    setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
                    setSidebarOpen(true);
                  }}
                />
              </div>
            )}

            {editingHeaderTitle && activeSession ? (
              <div className="flex items-center gap-1.5 max-w-md flex-1">
                <input
                  autoFocus
                  type="text"
                  value={headerTitleDraft}
                  onChange={(e) => setHeaderTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isConfirmEnter(e)) {
                      if (headerTitleDraft.trim()) {
                        handleRenameSession(activeSession.id, headerTitleDraft.trim());
                      }
                      setEditingHeaderTitle(false);
                    }
                    if (e.key === 'Escape') setEditingHeaderTitle(false);
                  }}
                  onBlur={() => {
                    if (headerTitleDraft.trim()) {
                      handleRenameSession(activeSession.id, headerTitleDraft.trim());
                    }
                    setEditingHeaderTitle(false);
                  }}
                  className="flex-1 min-w-0 rounded border border-blue-500 px-2 py-1 text-sm font-semibold text-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (headerTitleDraft.trim()) {
                      handleRenameSession(activeSession.id, headerTitleDraft.trim());
                    }
                    setEditingHeaderTitle(false);
                  }}
                  className="p-1 rounded text-blue-600 hover:bg-blue-50"
                >
                  <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-sm font-semibold text-slate-900 truncate">
                  {activeSession?.title || '新会话'}
                </h1>
                {isCompareSession && (
                  <span className="px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50/70 text-[11px] font-medium text-indigo-700 shrink-0">
                    对照实验
                  </span>
                )}
                {sessionShiftLine && (
                  <span className="text-[11px] text-slate-500 truncate" title={sessionShiftLine}>
                    {sessionShiftLine}
                  </span>
                )}
                {activeSession && (
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderTitleDraft(activeSession.title);
                      setEditingHeaderTitle(true);
                    }}
                    title="重命名当前会话"
                    className="p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
                  >
                    <Pencil className="w-3 h-3" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeSession?.tokenUsage && activeSession.tokenUsage.totalTokens > 0 && (
              <button
                type="button"
                onClick={() => setUserModalOpen(true)}
                title="查看 Token 用量统计"
                className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-700 tabular-nums transition-colors"
              >
                <span>{activeSession.tokenUsage.totalTokens.toLocaleString('zh-CN')} tok</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => openAssetCenter('world', 'analyses')}
              data-testid="open-asset-center"
              title="资产与能力"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>资产与能力</span>
            </button>

            <button
              type="button"
              onClick={() => setContextDrawerOpen(true)}
              title="查看并编辑当前会话上下文"
              aria-label="编辑当前会话上下文"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeContextCount > 0
                  ? 'border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100/70'
                  : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <Layers className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span className="hidden sm:inline">上下文</span>
              {activeContextCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums">{activeContextCount}</span>
              )}
            </button>
          </div>
        </div>

        {activeSession?.adoptedFrom && (
          <AdoptedBanner
            adopted={activeSession.adoptedFrom}
            overridden={Boolean(activeSession.settingsOverride)}
            canOpenSource={sessions.some((s) => s.id === activeSession.adoptedFrom?.sessionId)}
            onUseGlobal={() => updateSession(activeSession.id, (s) => ({ ...s, settingsOverride: undefined }), false)}
            onOpenSource={() => {
              const src = activeSession.adoptedFrom?.sessionId;
              if (src) setActiveSessionId(src);
            }}
          />
        )}

        {/* Conversation Scroll Viewport (bottom padding dynamically reserved for floating composer) */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto px-4 sm:px-6 pt-6"
          // scrollPaddingBottom：scrollIntoView 要把底部浮动输入框占的高度算作不可见
          style={{ paddingBottom: `${composerSpacerHeight}px`, scrollPaddingBottom: `${composerSpacerHeight}px` }}
        >
          <div
            className={`mx-auto space-y-6 ${
              isCompareSession
                ? 'max-w-[1440px]'
                : 'max-w-[900px]'
            }`}
          >
            {isCompareSession ? (
              <>
                {experiments.map((exp, idx) => (
                  <ExperimentCard
                    key={exp.id}
                    index={idx + 1}
                    experiment={exp}
                    settings={settings}
                    providers={providers}
                    judging={judgingIds.has(exp.id)}
                    judgeError={judgeErrors[exp.id]}
                    onJudge={(opts) => activeSession && void runExperimentJudge(activeSession.id, exp.id, opts)}
                    onPlanEdit={p=>activeSession&&editPlanning(activeSession.id,exp.id,p)}
                    onReplan={()=>activeSession&&void requestPlanning(activeSession.id,exp)}
                    onStopPlan={()=>planRequests.current.get(exp.id)?.abort()}
                    onCancelJudge={() => judgeAbortRef.current.get(exp.id)?.abort()}
                    busy={isStreaming}
                    onRetrySide={(side) => activeSession && void retryExperimentSide(activeSession.id, exp.id, side)}
                    onAdopt={(side) => activeSession && handleAdoptSide(activeSession, exp.id, side)}
                    onReuse={() => {
                      setActiveDraft({
                        variable: exp.spec.a.variable as ExperimentDraft['variable'],
                        a: exp.spec.a,
                        b: exp.spec.b,
                        // 运行方式也一并带过去（再来一次通常想保持同样的测法）
                        run: exp.run ? { serial: exp.run.mode === 'serial', shareToolResults: exp.run.shareToolResults } : undefined,
                      });
                      requestAnimationFrame(() => textareaRef.current?.focus());
                    }}
                    onJumpToKeys={() => openUnifiedSettings('keys')}
                    renderMessage={(msg, fallbackModelId) => (
                      <AssistantMessageView
                        message={msg}
                        fontSize={chatFontSize}
                        isStreaming={isStreaming}
                        fallbackModelId={fallbackModelId}
                        // 实验会话里点"追问"类建议只把文字放进输入框，不会直接运行一轮新实验
                        onDrillDown={(drillPrompt) => setInput(drillPrompt)}
                        onOpenSkillsSettings={() => openUnifiedSettings('skills')}
                        onOpenDagSettings={() => openUnifiedSettings('dag')}
                        onOpenCognitionSettings={() => openUnifiedSettings('cognition')}
                      />
                    )}
                  />
                ))}
                {experiments.length === 0 && (
                  <ExperimentSetup
                    draft={activeDraft}
                    onChange={setActiveDraft}
                    settings={settings}
                    providers={providers}
                    piStatus={piStatus}
                    onJumpToKeys={() => openUnifiedSettings('keys')}
                    disabled={isStreaming}
                  />
                )}
              </>
            ) : isLoadingSample && messages.length === 0 ? (
              <div className="py-20 flex items-center justify-center gap-2.5 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
                <span>正在载入该会话的多表分析环境...</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="py-10 sm:py-16 space-y-8">
                <WatchPanel follow={(text) => {
                  const next = applyAnalysisDraft(input, text);
                  if (next.preserved) {
                    setBannerError('输入框已有草稿，请先处理原内容再带入发现。');
                    return;
                  }
                  setInput(next.text);
                  textareaRef.current?.focus();
                }} />
                <div className="space-y-3 max-w-2xl">
                  <h2
                    className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 font-display"
                    style={{ textWrap: 'balance' }}
                  >
                    AgentPod · 多 Agent 个人智能工作桌面
                  </h2>
                  <p className="text-base text-slate-600 leading-relaxed">
                    小模型智能路由与多技能协同：支持多格式文档问答、Excel 多表联动图表、实时新闻检索、skills.sh 技能导入共创，以及可下载 Markdown、HTML、Word 与 PPTX 产物。点击输入框「+」上传文件，或点击右上角上下文图标随时编辑背景规则。
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="text-xs font-semibold text-slate-500">
                    快捷开始（首轮后小模型将自动总结会话标题）
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <button
                      type="button"
                      onClick={() =>
                        handleSendMessage('搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源')
                      }
                      className="text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50 transition-colors group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          实时新闻搜索与溯源简报
                        </span>
                        <ArrowRight
                          className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors"
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                        小模型自动识别时效性需求并调用联网搜索工具，输出结构化要点与可点击原网页链接。
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleSendMessage(
                          '帮我创建一份主题为《企业小模型 + Agent 协同落地实践》的 5 页 PPTX 演示文稿，要求结构清晰并生成可下载文件'
                        )
                      }
                      className="text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50 transition-colors group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          一键制作可下载 PPTX / Word / MD
                        </span>
                        <ArrowRight
                          className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors"
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                        自动编排分页结构与演讲备注，在对话框内生成真实可下载的 Office 文档与网页产物。
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleSendMessage(
                          '请从 skills.sh 导入技能 "frontend-design"（或 https://skills.sh/anthropics/skills/frontend-design），完成后总结它的规则并做一个简短演示验证'
                        )
                      }
                      className="text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50 transition-colors group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          从 skills.sh 导入并会话测试技能
                        </span>
                        <ArrowRight
                          className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors"
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                        直接对话即可从 skills.sh 拉取技能、共创测试新技能或调整已有技能规约。
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleSendMessage(
                          '创建一个简洁专业的交互式 HTML SaaS 定价与 ROI 计算器页面，支持实时滑动调节坐席人数并输出可预览下载文件'
                        )
                      }
                      className="text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50 transition-colors group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          生成交互式 HTML 并实时预览
                        </span>
                        <ArrowRight
                          className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors"
                          strokeWidth={1.5}
                        />
                      </div>
                      <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                        内置安全沙箱浏览器即时预览效果，并支持一键下载完整单文件 HTML。
                      </p>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                return (
                  <div key={msg.id} className="space-y-2">
                    {msg.role === 'user' ? (
                      <div className="flex justify-end">
                        <div className="max-w-[82%] space-y-1.5">
                          {msg.attachments && msg.attachments.length > 0 && (
                            <div className="flex flex-wrap justify-end gap-2 text-[11px] text-slate-500">
                              {msg.attachments.map((att, idx) => (
                                <span key={idx} className="inline-flex items-center gap-1">
                                  {att.kind === 'excel' ? (
                                    <FileSpreadsheet
                                      className="w-3 h-3 text-blue-600"
                                      strokeWidth={1.5}
                                    />
                                  ) : (
                                    <FileText
                                      className="w-3 h-3 text-slate-500"
                                      strokeWidth={1.5}
                                    />
                                  )}
                                  <span>{att.name}</span>
                                </span>
                              ))}
                            </div>
                          )}
                          <div
                            className={`rounded-2xl bg-[#EEF3FB] border border-blue-100/80 px-4 py-2.5 ${CHAT_FONT_SCALE[chatFontSize].body} text-slate-900 leading-relaxed whitespace-pre-wrap`}
                          >
                            {msg.content}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="py-1">
                        <AssistantMessageView
                          message={msg}
                          fontSize={chatFontSize}
                          isStreaming={isStreaming}
                          fallbackModelId={settings.lightweight.modelId}
                          onOpenArtifact={setOpenArtifactId}
                          openArtifactId={openArtifact?.artifactId}
                          onDrillDown={(drillPrompt) => handleSendMessage(drillPrompt)}
                          onOpenSkillsSettings={() => openUnifiedSettings('skills')}
                          onOpenDagSettings={() => openUnifiedSettings('dag')}
                          onOpenCognitionSettings={() => openUnifiedSettings('cognition')}
                          onSaveMemory={saveMemoryFromMessage}
                          onTaskAction={(m, action) => handleTaskAction(activeSession.id, m, action)}
                        />
                        {!msg.isStreaming && msg.surfaces?.some(s=>s.components.length) && <CollectComponents messages={messages} sessionId={activeSession.id} messageId={msg.id} workbookId={activeSession.workbook?.workbookId} desktops={desktops}/>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Floating Composer Bar at bottom with live-measured clearance */}
        <div
          ref={composerWrapperRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 sm:px-6 pt-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 bg-gradient-to-t from-white via-white/95 to-transparent"
        >
          <div className="mx-auto max-w-[900px] pointer-events-auto">
            {/* 待发队列：每条一个 1–2 行的消息胶囊；任务进行中点击胶囊会停掉旧任务、合并追问后重做，右侧 × 移出队列 */}
            {activeSession && !isCompareSession && (sendQueue[activeSession.id]?.length ?? 0) > 0 && (
              <div className="mb-2 flex max-h-28 flex-col gap-1.5 overflow-y-auto" aria-label="排队中的消息">
                {sendQueue[activeSession.id].map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3 py-1.5 text-xs text-blue-900 shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => void sendQueuedNow(item)}
                      title={item.held ? '已因终止而暂停，点击发送' : isBusy ? '点击：停止当前任务，合并这条追问后重新处理' : '点击立即发送'}
                      className="flex min-w-0 flex-1 items-start gap-2 text-left hover:text-blue-700"
                    >
                      <span
                        className={`mt-px shrink-0 rounded px-1.5 py-px text-[10px] font-medium text-white ${item.held ? 'bg-slate-500' : 'bg-blue-600'}`}
                      >
                        {item.held ? '已暂停' : '排队中'}
                      </span>
                      <span className="line-clamp-2 break-words leading-relaxed">{item.text}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeQueuedMessage(activeSession.id, item.id)}
                      aria-label="移出队列"
                      title="移出队列"
                      className="mt-px shrink-0 text-blue-400 hover:text-blue-800"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {isCompareSession && experiments.length > 0 && experimentSetupOpen && (
              <div className="mb-2 rounded-2xl border border-slate-200 bg-white/98 backdrop-blur-md shadow-[0_12px_36px_rgba(15,23,42,0.12)] overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100 bg-slate-50/70">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                    <span>调整 A/B 变量</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setExperimentSetupOpen(false)}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
                  >
                    <span>收起</span>
                    <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>
                <div className="max-h-[52vh] overflow-y-auto p-4">
                  <ExperimentSetup
                    drawer
                    draft={activeDraft}
                    onChange={setActiveDraft}
                    settings={settings}
                    providers={providers}
                    piStatus={piStatus}
                    onJumpToKeys={() => openUnifiedSettings('keys')}
                    disabled={isStreaming}
                  />
                </div>
              </div>
            )}
            <div className="rounded-2xl border border-slate-200/95 bg-white/95 backdrop-blur-md shadow-[0_10px_32px_rgba(15,23,42,0.08)] px-3 py-2.5 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-500/15 transition-shadow">
              {activeSession && (
                <SessionAttachments
                  sessionId={activeSession.id}
                  items={sessionAttachments}
                  onRemove={(id) =>
                    updateSession(activeSession.id, (s) => ({
                      ...s,
                      workbook: s.workbook?.workbookId === id ? null : s.workbook,
                      documents: s.documents.filter((d) => d.docId !== id),
                    }))
                  }
                  onReupload={() => fileInputRef.current?.click()}
                />
              )}

              <div className="flex items-center justify-end px-1">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                  <span>企业资产</span>
                  <select
                    value={enterpriseAssets}
                    onChange={(event) => setEnterpriseAssets(event.target.value === 'none' ? 'none' : 'auto')}
                    aria-label="企业资产使用范围"
                    data-testid="enterprise-asset-scope"
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-700"
                  >
                    <option value="auto">自动选择资产</option>
                    <option value="none">不使用企业资产</option>
                  </select>
                </label>
              </div>

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  disabled={isUploading}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传文件（支持 .xlsx, .docx, .pptx, .pdf, .md, .txt, .csv 等）"
                  aria-label="上传文件到上下文"
                  className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-700 flex items-center justify-center transition-colors shrink-0 disabled:opacity-50"
                >
                  {isUploading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
                  ) : (
                    <Plus className="w-4 h-4" strokeWidth={1.6} />
                  )}
                </button>

                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab' && !input && topRecommendedSuggestion && !isStreaming) {
                      e.preventDefault();
                      setInput(topRecommendedSuggestion);
                      requestAnimationFrame(() => {
                        const el = textareaRef.current;
                        if (el) {
                          el.selectionStart = el.value.length;
                          el.selectionEnd = el.value.length;
                        }
                      });
                      return;
                    }
                    // 与所有输入框一致：输入法组合中（确认拼音候选）的 Enter 不提交
                    if (isSubmitEnter(e)) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder={
                    isCompareSession
                      ? experiments.length > 0
                        ? '换个问题直接发送，即按当前 A/B 配置再跑一轮；需要改变量可点下方「调整 A/B 变量」'
                        : '输入提示并发送，即运行这一轮对照实验（A、B 收到同一条提示，只差上面选的变量）'
                      : topRecommendedSuggestion
                      ? topRecommendedSuggestion
                      : workbook
                        ? `向 ${workbook.fileName} 提问，或输入任意任务（搜新闻、做 PPT/Word/HTML、skills.sh 导入）...`
                        : documents.length > 0
                          ? `基于已上传文档提问，或搜索新闻、生成 MD/HTML/PPTX/DOCX...`
                          : '输入任意问题、搜索新闻、生成文档、导入/创建 Skill，或点击左侧「+」附加文件...'
                  }
                  className={`flex-1 resize-none bg-transparent ${CHAT_FONT_SCALE[chatFontSize].body} text-slate-900 placeholder:text-slate-400 focus:outline-none max-h-36 py-1.5 leading-relaxed`}
                />

                {!input && topRecommendedSuggestion && !isStreaming && (
                  <button
                    type="button"
                    onClick={() => {
                      setInput(topRecommendedSuggestion);
                      requestAnimationFrame(() => {
                        const el = textareaRef.current;
                        if (el) {
                          el.focus();
                          el.selectionStart = el.value.length;
                          el.selectionEnd = el.value.length;
                        }
                      });
                    }}
                    title="采纳推荐建议并编辑（桌面端也可按 Tab 键）"
                    aria-label="采纳推荐建议并编辑"
                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-slate-300 text-slate-500 hover:text-slate-900 transition-colors shrink-0 mb-0.5"
                  >
                    <PenLine className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                )}

                {isStreaming && isCompareSession ? (
                  // 对比进行中：不能发新消息，但可以终止两侧
                  <button
                    type="button"
                    onClick={handleStopStreaming}
                    aria-label="终止对比"
                    title="终止对比（两侧都停止，已停止的实验不能续跑）"
                    className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-800 text-white hover:bg-slate-900 transition-colors shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                  </button>
                ) : isBusy && !input.trim() ? (
                  // 执行中（前台回复或后台任务）且输入框为空：方块图标，点击终止，终止后不可重启
                  <button
                    type="button"
                    onClick={handleStopStreaming}
                    aria-label="终止任务"
                    title="终止任务（终止后不可重启）"
                    className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-slate-800 text-white hover:bg-slate-900 transition-colors shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                  </button>
                ) : (
                  // 输入了文字：发送键；执行中则先排队（输入框上方出现消息胶囊，点胶囊可直接发送）
                  <button
                    type="button"
                    disabled={
                      !input.trim() ||
                      (isCompareSession && !activeDraftCheck.ok)
                    }
                    title={
                      isCompareSession && !activeDraftCheck.ok
                        ? activeDraftCheck.error
                        : isBusy && !isCompareSession
                          ? '加入队列：当前任务结束后自动发送'
                          : undefined
                    }
                    onClick={() => handleSendMessage()}
                    aria-label={isCompareSession ? '运行实验' : isBusy ? '加入队列' : '发送'}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span className="hidden sm:inline">{isCompareSession ? '运行实验' : '发送'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1 gap-3">
              <span className="truncate">
                {isCompareSession ? (
                  activeDraftCheck.ok ? (
                    <>{describeExperiment(draftToSpec(activeDraft, settings))}</>
                  ) : (
                    <>{activeDraftCheck.error}</>
                  )
                ) : (
                  <>
                    轻量路由: <code className="font-mono">{settings.lightweight.modelId}</code> · 升级兜底:{' '}
                    <code className="font-mono">{settings.escalation.modelId}</code>
                  </>
                )}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                {isCompareSession && experiments.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setExperimentSetupOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 font-medium transition-colors whitespace-nowrap ${
                      experimentSetupOpen ? 'text-blue-600' : 'text-slate-500 hover:text-blue-600'
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" strokeWidth={1.5} />
                    <span>{experimentSetupOpen ? '收起 A/B 变量' : '调整 A/B 变量'}</span>
                  </button>
                )}
                {!isCompareSession && messages.length >= 2 && (
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() =>
                      handleSendMessage(
                        '请根据本次历史会话的所有讨论、数据与文档要点，撰写一段条理清晰的结构化总结文字'
                      )
                    }
                    className="text-slate-500 hover:text-blue-600 font-medium transition-colors whitespace-nowrap"
                  >
                    总结历史会话
                  </button>
                )}
                <span className="hidden sm:inline whitespace-nowrap">
                  Enter 发送 · Shift+Enter 换行
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>
      {/* 产物右侧栏：窄屏改为覆盖显示 */}
      {openArtifact && (
        <aside
          aria-label="产物预览"
          className="fixed inset-0 z-40 bg-white lg:static lg:z-auto lg:w-[46%] lg:max-w-[960px] lg:shrink-0 lg:border-l lg:border-slate-200"
        >
          <ArtifactCard key={openArtifact.artifactId} artifact={openArtifact} onClose={() => setOpenArtifactId(undefined)} />
        </aside>
      )}
      </>
      )}

      {/* Drag & Drop Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-blue-950/20 backdrop-blur-[1px] flex items-center justify-center p-6 pointer-events-none">
          <div className="rounded-xl border-2 border-dashed border-blue-600 bg-white px-10 py-8 text-center shadow-lg">
            <Plus className="w-10 h-10 text-blue-600 mx-auto" strokeWidth={1.5} />
            <div className="mt-3 text-sm font-semibold text-slate-900">
              松开即可解析并附加到当前会话上下文
            </div>
            <p className="mt-1 text-xs text-slate-500">
              支持 .xlsx、.docx、.pptx、.pdf、.md、.txt、.csv、.json、.html
            </p>
          </div>
        </div>
      )}

      {/* Editable Context Drawer opened from top-right of chat header */}
      <ContextDrawer
        open={contextDrawerOpen}
        workbook={headerWorkbook}
        documents={headerDocuments}
        contextConfig={headerContextConfig}
        rollingSummary={headerTargetSession?.rollingSummary}
        summarizedCount={headerTargetSession?.summarizedCount}
        onClose={() => setContextDrawerOpen(false)}
        onUpdateContextConfig={(next) => {
          if (!headerTargetSession) return;
          updateSession(headerTargetSession.id, (s) => ({ ...s, contextConfig: next }), false);
        }}
        onUpdateRollingSummary={(summary) => {
          if (!headerTargetSession) return;
          const clean = summary.trim();
          updateSession(
            headerTargetSession.id,
            (s) => ({
              ...s,
              rollingSummary: clean || undefined,
              summarizedCount: clean ? s.summarizedCount : 0,
            }),
            false
          );
        }}
        onClearWorkbook={() => {
          if (!headerTargetSession) return;
          updateSession(headerTargetSession.id, (s) => ({ ...s, workbook: null }));
        }}
        onRemoveDocument={(docId) => {
          if (!headerTargetSession) return;
          updateSession(headerTargetSession.id, (s) => ({
            ...s,
            documents: s.documents.filter((d) => d.docId !== docId),
          }));
        }}
        onUpdateDocumentSummary={(updated) => {
          if (!headerTargetSession) return;
          updateSession(headerTargetSession.id, (s) => ({
            ...s,
            documents: s.documents.map((d) => (d.docId === updated.docId ? updated : d)),
          }));
        }}
        onAddManualDocument={(created) => {
          if (!headerTargetSession) return;
          updateSession(headerTargetSession.id, (s) => ({
            ...s,
            documents: [...s.documents, created],
          }));
        }}
        onQuickPrompt={(p) => handleSendMessage(p)}
      />

      <UnifiedSettingsModal
        open={assetCenterOpen}
        initialTab={assetCenterTab}
        initialAssetSection={assetCenterSection}
        surface="assets"
        presentation="page"
        settings={settings}
        providers={providers}
        keys={keyStatuses}
        piStatus={piStatus}
        dags={dags}
        conflictPolicy={conflictPolicy}
        skills={skills}
        templates={skillTemplates}
        tools={tools}
        cognition={cognition}
        onClose={closeAssetCenter}
        onSaveSettings={handleSaveSettings}
        onKeysUpdated={(nextProviders, nextKeys) => {
          setProviders(nextProviders);
          setKeyStatuses(nextKeys);
        }}
        onChangeConflictPolicy={handleChangeConflictPolicy}
        onRefreshDags={refreshDags}
        onRefreshSkills={refreshSkills}
        onRefreshTools={refreshTools}
        onRefreshCognition={refreshCognition}
        onHandoffToNewSession={(title, prompt) => {
          closeAssetCenter();
          handleHandoffToNewSession(title, prompt);
        }}
        onStartAnalysis={(draft) => {
          const next = applyAnalysisDraft(input, draft);
          if (next.preserved) setBannerError('已有未发送草稿，分析问题没有覆盖它，也没有自动发送。');
          else setInput(next.text);
          closeAssetCenter();
        }}
        onPostAnalysisToChat={(markdown) => {
          // 服务端已核对过的分析叙述，作为助手消息进入当前会话，后续追问可以接着用
          updateSession(activeSessionId, (s) => ({
            ...s,
            messages: [...s.messages, {
              id: `analysis_${Date.now()}`,
              role: 'assistant',
              createdAt: new Date().toISOString(),
              content: markdown,
            }],
          }));
          closeAssetCenter();
        }}
      />

      {/* Unified Settings Modal (Gateway · Keys · Tools · Cognition) */}
      <UnifiedSettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        surface="settings"
        settings={settings}
        providers={providers}
        keys={keyStatuses}
        piStatus={piStatus}
        dags={dags}
        conflictPolicy={conflictPolicy}
        skills={skills}
        templates={skillTemplates}
        tools={tools}
        cognition={cognition}
        onClose={() => setSettingsModalOpen(false)}
        onSaveSettings={handleSaveSettings}
        onKeysUpdated={(nextProviders, nextKeys) => {
          setProviders(nextProviders);
          setKeyStatuses(nextKeys);
        }}
        onChangeConflictPolicy={handleChangeConflictPolicy}
        onRefreshDags={refreshDags}
        onRefreshSkills={refreshSkills}
        onRefreshTools={refreshTools}
        onRefreshCognition={refreshCognition}
        onHandoffToNewSession={handleHandoffToNewSession}
      />

      {/* User Profile & Token Usage Modal */}
      <UserProfileModal
        open={userModalOpen}
        usageStats={usageStats}
        currentSessionUsage={activeSession?.tokenUsage}
        userMemoryNote={userMemoryNote}
        chatFontSize={chatFontSize}
        cognitionSummary={{
          activeMemories: cognition.memories.filter((m) => m.status === 'active').length,
          disputedMemories: cognition.memories.filter((m) => m.status === 'disputed').length,
          pendingProposals: cognition.proposals.filter((p) => p.status === 'pending').length,
          activeTaste: cognition.tasteRules.filter((r) => r.enabled).length,
        }}
        onClose={() => setUserModalOpen(false)}
        onSaveMemoryNote={handleSaveUserMemory}
        onChangeChatFontSize={handleChangeChatFontSize}
        onResetUsage={() => setUsageStats(EMPTY_USAGE_STATS)}
        onOpenCognitionCenter={() => {
          setUserModalOpen(false);
          openUnifiedSettings('cognition');
        }}
      />

      {removeTargetDesktop && (
        <DesktopRemoveModal
          desktop={removeTargetDesktop}
          onArchive={handleArchiveDesktop}
          onDelete={handleDeleteDesktop}
          onClose={() => setRemoveTargetDesktop(null)}
        />
      )}

      {archiveModalOpen && (
        <DesktopArchiveModal
          onRestore={handleRestoreArchivedDesktop}
          onDeletePermanent={handleDeleteDesktop}
          onClose={() => setArchiveModalOpen(false)}
        />
      )}
    </div>
  );
}
