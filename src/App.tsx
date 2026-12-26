import {defaultContract,validateContract,type Planning} from './shared/evaluation';
import { WatchPanel } from './components/WatchPanel';
import { CorrectionAction } from './components/CorrectionAction';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Blocks,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  Layers,
  Loader2,
  PenLine,
  Pencil,
  Plus,
  Send,
  Square,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Workflow,
  X,
} from 'lucide-react';
import { HistoryPicker } from './components/HistoryPicker';
import { historySessions, wantsDesktop } from './shared/desktopHistory';
import { LayoutPreview } from './components/LayoutPreview';
import { SessionAttachments, type SessionAttachment } from './components/SessionAttachments';
import { CollectComponents, DraftList, useComponentDraft } from './components/ComponentDraft';
import { A2UIRichMessageBody } from './components/A2UISurfaceRenderer';
import { ReplyActions } from './components/ReplyActions';
import { useReplyMemory } from './components/useReplyMemory';
import { ArtifactCard } from './components/ArtifactCard';
import { ChatHistorySidebar } from './components/ChatHistorySidebar';
import { SidebarResizer } from './components/SidebarResizer';
import { CollapsedSidebarPeek } from './components/CollapsedSidebarPeek';
import { SIDEBAR_DEFAULT_WIDTH, parseStoredSidebarWidth } from './shared/sidebarLayout';
import { isConfirmEnter, isSubmitEnter } from './shared/ime';
import { ExperimentSetup } from './components/compare/ExperimentSetup';
import { ExperimentCard, type JudgeRunOptions } from './components/compare/ExperimentCard';
import { buildRunInfo } from './shared/runmode';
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
import { ExecutionTraceAccordion } from './components/ExecutionTraceAccordion';
import {
  INTENT_LABELS,
  closeRunningTraces,
  reduceMessageWithStreamEvent,
  stripProvisionalTaskAck,
} from './shared/chatStreamReducer';
import { isTurnRunning, mergeFollowUp, supersedeRunningTurns } from './shared/followUpMerge';
import { hasDefaultTitle, pendingTitleRequest } from './shared/sessionTitle';
import {
  MAX_RESUBSCRIBE,
  RECONNECTED_STATUS,
  RECONNECTING_STATUS,
  SSE_IDLE_LIMIT_MS,
  convergeTask,
  interruptedPatch,
  lostTaskPatch,
  readWithIdleTimeout,
  settledPatch,
  type TaskProbe,
} from './shared/taskRecovery';
import { recoverCompareTask } from './shared/compareRecovery';
import {
  getDesktopTabKey,
  type DesktopDesignConfig,
  type DesktopDesignRound,
  type DesktopDesignRoundCandidate,
  type DesktopDesignStreamEvent,
  type DesktopDesignTurn,
  type DesktopSolidifyOptions,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from './shared/desktopTypes';
import {
  nextVersionNumber,
  turnsToModelMessages,
  versionLabel,
} from './shared/desktopConversation';
import type { DesktopDesignSpec } from './shared/desktopSpec';
import {
  DEFAULT_GATEWAY_SETTINGS,
  desktopDesignEndpoint,
  DEFAULT_PI_CONFIG,
  normalizeRoutingStrategy,
  type AbJudgeReport,
  type RunInfo,
  type ChatAttachmentChip,
  type ChatFontSize,
  type ChatMessage,
  type ChatSession,
  type ChatTraceItem,
  type GapTraceInfo,
  type CognitionSnapshotView,
  type CompareExperiment,
  type ConflictPolicy,
  type DagWorkflowDefinition,
  type ExecutionState,
  type GatewaySettings,
  type GlobalUsageStats,
  type KeyConnectionStatus,
  type ModelTokenRecord,
  type PiRuntimeStatus,
  type ProviderStatus,
  type SessionContextConfig,
  type SkillDefinition,
  type SkillTemplate,
  type StreamEvent,
  type TaskRecord,
  type TokenUsage,
  type ToolDefinition,
  type UploadedDocumentSummary,
  type WorkbookSummary,
} from './shared/types';
import {
  buildSideInput,
  adoptExperimentSide,
  DEFAULT_RUN_OPTIONS,
  composePrompt,
  describeExperiment,
  draftToSpec,
  effectiveSessionSettings,
  makeDraft,
  resolveSide,
  toJudgeExperiment,
  validateExperiment,
  type ExperimentDraft,
} from './shared/experiment';
import { buildAdvice } from './shared/advice';
import { computeSideMetrics } from './shared/metrics';

const SETTINGS_STORAGE_KEY = 'agentpod_gateway_settings_v1';
const SESSIONS_STORAGE_KEY = 'agentpod_sessions_v1';
const USAGE_STORAGE_KEY = 'agentpod_usage_v1';
const SIDEBAR_OPEN_STORAGE_KEY = 'agentpod.sidebar.open';
const SIDEBAR_WIDTH_STORAGE_KEY = 'agentpod.sidebar.width';
const USER_MEMORY_STORAGE_KEY = 'agentpod_user_memory_v1';
const FONT_SIZE_STORAGE_KEY = 'agentpod_font_size_v1';

const CHAT_FONT_SCALE: Record<
  ChatFontSize,
  { body: string; h1: string; h2: string; h3: string; code: string; table: string }
> = {
  xs: {
    body: 'text-[12px]',
    h1: 'text-[13.5px]',
    h2: 'text-[12.5px]',
    h3: 'text-[12px]',
    code: 'text-[11px]',
    table: 'text-[11px]',
  },
  sm: {
    body: 'text-[13px]',
    h1: 'text-[14.5px]',
    h2: 'text-[13.5px]',
    h3: 'text-[13px]',
    code: 'text-[12px]',
    table: 'text-[12px]',
  },
  base: {
    body: 'text-[14px]',
    h1: 'text-[15.5px]',
    h2: 'text-[14.5px]',
    h3: 'text-[14px]',
    code: 'text-[12.5px]',
    table: 'text-[12.5px]',
  },
  lg: {
    body: 'text-[15px]',
    h1: 'text-[16.5px]',
    h2: 'text-[15px]',
    h3: 'text-[14.5px]',
    code: 'text-[13px]',
    table: 'text-[13px]',
  },
};

/**
 * 这条消息对应的后台任务是否仍在执行。
 * 必须同时要求 isStreaming：页面刷新后 isStreaming 会被清掉（任务流不会自动恢复），
 * 否则持久化下来的 running 状态会让“终止”按钮永远卡住。
 */
function isTaskPending(m: ChatMessage): boolean {
  return Boolean(m.isStreaming && m.taskId && (m.taskState === 'queued' || m.taskState === 'running'));
}

/** 排队中的待发消息（回复进行中输入的内容默认先排队） */
interface QueuedMessage {
  id: string;
  text: string;
  /** 用户点“终止”时已在队列里的消息：不再自动发送，只能点胶囊发送或移出队列 */
  held?: boolean;
}

const TASK_STATE_LABELS: Record<ExecutionState, string> = {
  not_required: '无需执行',
  queued: '排队中',
  running: '执行中',
  awaiting_approval: '等待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const EMPTY_USAGE_STATS: GlobalUsageStats = {
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalTokens: 0,
  totalRequests: 0,
  byModel: {},
  updatedAt: new Date().toISOString(),
};

const EMPTY_COGNITION_SNAPSHOT: CognitionSnapshotView = {
  memories: [],
  soul: {
    identity: '',
    principles: [],
    boundaries: [],
    updatedAt: '',
  },
  proposals: [],
  tasteRules: [],
  headerTasteRuleIds: [],
  feedbackHistory: [],
};

function makeSessionId() {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function createEmptySession(
  title = '新会话',
  opts?: { pinned?: boolean; sampleKey?: 'ecommerce' | 'saas'; scope?: 'general' | 'desktop'; desktopId?: string }
): ChatSession {
  return {
    id: opts?.sampleKey ? `sample_${opts.sampleKey}_init` : makeSessionId(),
    title,
    pinned: opts?.pinned ?? false,
    archived: false,
    scope: opts?.scope ?? 'general',
    desktopId: opts?.desktopId,
    sampleKey: opts?.sampleKey,
    updatedAt: new Date().toISOString(),
    messages: [],
    workbook: null,
    documents: [],
    contextConfig: { ...DEFAULT_CONTEXT_CONFIG },
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  };
}

function loadInitialSettings(): GatewaySettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_GATEWAY_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<GatewaySettings>;
    return {
      ...DEFAULT_GATEWAY_SETTINGS,
      ...parsed,
      lightweight: {
        ...DEFAULT_GATEWAY_SETTINGS.lightweight,
        ...(parsed.lightweight || {}),
      },
      escalation: {
        ...DEFAULT_GATEWAY_SETTINGS.escalation,
        ...(parsed.escalation || {}),
      },
      native:
        parsed.native && parsed.native.modelId?.trim()
          ? {
              ...DEFAULT_GATEWAY_SETTINGS.lightweight,
              ...parsed.native,
            }
          : undefined,
      agent:
        parsed.agent && parsed.agent.modelId?.trim()
          ? {
              ...DEFAULT_GATEWAY_SETTINGS.escalation,
              ...parsed.agent,
            }
          : undefined,
      // 桌面设计模型：没有填模型名视为未指定，跟随复杂任务模型
      desktop:
        parsed.desktop && parsed.desktop.modelId?.trim()
          ? {
              ...DEFAULT_GATEWAY_SETTINGS.escalation,
              ...parsed.desktop,
            }
          : undefined,
      routingStrategy: normalizeRoutingStrategy(parsed.routingStrategy),
      pi: {
        ...DEFAULT_PI_CONFIG,
        ...(parsed.pi || {}),
      },
    };
  } catch {
    return DEFAULT_GATEWAY_SETTINGS;
  }
}

function loadInitialSessions(): { sessions: ChatSession[]; activeId: string } {
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ChatSession[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = parsed.map((s) => ({
          ...s,
          pinned: Boolean(s.pinned),
          archived: Boolean(s.archived),
          mode:
            s.mode === 'compare'
              ? ('compare' as const)
              : s.mode === 'desktop_design'
                ? ('desktop_design' as const)
                : ('single' as const),
          contextConfig: { ...DEFAULT_CONTEXT_CONFIG, ...(s.contextConfig || {}) },
          messages: (s.messages || []).map((m) => {
            const activeBgTask = Boolean(m.taskId && (m.taskState === 'queued' || m.taskState === 'running'));
            if (activeBgTask) return { ...m, isStreaming: false };
            const hadInterruptedStream = Boolean(m.error || m.stopped || m.isStreaming);
            const ok = m.taskState ? m.taskState === 'completed' : !hadInterruptedStream;
            const stripped = stripProvisionalTaskAck(m.content);
            const hasRichOutput =
              stripped.trim().length > 0 ||
              (m.surfaces?.length || 0) > 0 ||
              (m.artifacts?.length || 0) > 0;
            const staleContent =
              m.taskState === 'failed' ||
              m.taskState === 'cancelled' ||
              (m.taskState === 'completed' && hasRichOutput) ||
              hadInterruptedStream
                ? stripped
                : m.content;
            return {
              ...m,
              isStreaming: false,
              liveStatus: undefined,
              content: staleContent,
              traces: closeRunningTraces(m.traces, ok, m.error || m.taskDetail, false),
            };
          }),
          compareExperiments: s.compareExperiments?.map((e) => ({
            ...e,
            planning:e.planning ? {...e.planning,preferences:{...e.planning.preferences,automatic:false},status:e.planning.status==='pending'?'paused':e.planning.status} : undefined,
            responseA: { ...e.responseA, isStreaming: false },
            responseB: { ...e.responseB, isStreaming: false },
          })),
          desktopDesignRounds: s.desktopDesignRounds?.map((r) =>
            r.status === 'streaming'
              ? { ...r, status: 'error' as const, error: r.error || '页面刷新中断，请重新生成' }
              : r
          ),
        }));
        const general = sanitized.filter((s) => s.scope !== 'desktop');
        const firstActive =
          general.find((s) => !s.archived && !s.pinned) ||
          general.find((s) => !s.archived) ||
          general[0];
        if (firstActive) {
          return { sessions: sanitized, activeId: firstActive.id };
        }
        const fallbackGeneral = createEmptySession('新会话');
        return { sessions: [fallbackGeneral, ...sanitized], activeId: fallbackGeneral.id };
      }
    }
  } catch {
    // Ignore corrupt local storage
  }

  const fresh = createEmptySession('新会话');
  const ecom = createEmptySession('电商订单与供应链分析', {
    pinned: true,
    sampleKey: 'ecommerce',
  });
  const saas = createEmptySession('SaaS 订阅与客户续费分析', {
    pinned: true,
    sampleKey: 'saas',
  });
  return { sessions: [fresh, ecom, saas], activeId: fresh.id };
}

function loadInitialUsageStats(): GlobalUsageStats {
  try {
    const raw = localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return EMPTY_USAGE_STATS;
    const parsed = JSON.parse(raw) as GlobalUsageStats;
    if (parsed && typeof parsed.totalTokens === 'number' && parsed.byModel) {
      return parsed;
    }
  } catch {
    // Ignore
  }
  return EMPTY_USAGE_STATS;
}

function loadInitialUserMemory(): string {
  try {
    return localStorage.getItem(USER_MEMORY_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function loadInitialChatFontSize(): ChatFontSize {
  try {
    const val = localStorage.getItem(FONT_SIZE_STORAGE_KEY) as ChatFontSize | null;
    if (val === 'xs' || val === 'sm' || val === 'base' || val === 'lg') return val;
  } catch {
    // Ignore
  }
  return 'sm';
}
/**
 * 回答下方的「缺口 N」小标记：这次分析里，外部世界有哪些数据没有 / 读不到，被记进了本机缺口账本。
 * 刻意做得很小、默认收起，不抢回答本身的注意力；点开才看明细。
 * 数据来自 record_gap 的结构化结果（trace.gap），只统计记录成功的；同一缺口在同一次分析里只算一个。
 */
function GapChip({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const gaps = new Map<string, GapTraceInfo>();
  for (const t of message.traces || []) {
    if (t.kind === 'gap' && t.ok && t.gap && !gaps.has(t.gap.id)) gaps.set(t.gap.id, t.gap);
  }
  if (gaps.size === 0) return null;
  const rows = [...gaps.values()];

  return (
    <div className="mt-2" data-testid="gap-chip">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="这次分析里，外部系统没有或读不到的数据，已记到本机缺口账本"
        className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50/60 px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-50 transition-colors"
      >
        {open ? <ChevronDown className="w-3 h-3" strokeWidth={1.5} /> : <ChevronRight className="w-3 h-3" strokeWidth={1.5} />}
        缺口 {rows.length}
      </button>
      {open && (
        <div className="mt-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600 space-y-1.5" data-testid="gap-chip-detail">
          {rows.map((g) => (
            <div key={g.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-slate-800">{g.need}</span>
              <span className="text-slate-400">{g.kind === 'supply' ? '外部系统没有这类数据' : '有，但这次读不到'}</span>
              <span className="text-slate-400">
                {g.recorded === 'new' ? '· 新记录' : `· 累计被挡住 ${g.blockedCount} 次分析`}
              </span>
            </div>
          ))}
          <div className="text-slate-400">已记在本机，可在 资产与能力 → 接入管理 → 数据缺口 查看、导出。不会自动发给任何人。</div>
        </div>
      )}
    </div>
  );
}

function TraceAccordion({ message }: { message: ChatMessage }) {
  return (
    <ExecutionTraceAccordion
      traces={message.traces || []}
      isStreaming={message.isStreaming}
      liveStatus={message.liveStatus}
      title={message.intent ? INTENT_LABELS[message.intent] : '执行轨迹'}
      activeModel={message.activeModel}
      matchedSkills={message.matchedSkills}
      usage={message.usage}
      escalated={message.escalated}
      cognitiveSummary={message.cognitiveSummary}
      startedAt={message.runStartedAt ?? Date.parse(message.createdAt)}
      durationMs={message.durationMs}
    />
  );
}

function AssistantMessageView({
  message,
  fontSize,
  isStreaming,
  fallbackModelId,
  onDrillDown,
  onOpenSkillsSettings,
  onOpenDagSettings,
  onOpenCognitionSettings,
  onSaveMemory,
  onTaskAction,
  onOpenArtifact,
  openArtifactId,
}: {
  message: ChatMessage;
  fontSize: ChatFontSize;
  isStreaming: boolean;
  fallbackModelId: string;
  onTaskAction?: (message: ChatMessage, action: 'cancel' | 'approve' | 'reject' | 'retry') => void;
  onDrillDown: (prompt: string) => void;
  onOpenSkillsSettings: () => void;
  onOpenDagSettings: () => void;
  onOpenCognitionSettings: () => void;
  /** 保存本条回答识别出的记忆；对照实验里不提供 */
  onSaveMemory?: (message: ChatMessage) => Promise<void>;
  /** 在右侧栏打开产物（对照会话不提供，仍在卡片内预览）；openArtifactId 是右侧栏正在显示的那份 */
  onOpenArtifact?: (artifactId: string) => void;
  openArtifactId?: string;
}) {
  return (
    <div>
      {/* 对中途补充的回应：像正常回复一样先说一句，不写进正文，也不进入发给模型的历史 */}
      {message.followUp && (
        <p role="status" className={`mb-3 leading-relaxed text-slate-900 ${CHAT_FONT_SCALE[fontSize].body}`}>
          好的，这一点我会一起考虑，原来的要求不变。刚才那版先停下，我重新整理一版，能用的内容会沿用。
        </p>
      )}

      <TraceAccordion message={message} />

      {message.escalated && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
          <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.5} />
          <span>
            轻量模型触发熔断策略，已由强推理模型{' '}
            <code className="font-mono font-semibold">{message.activeModel}</code>{' '}
            读取交接包接管完成。
          </span>
        </div>
      )}

      {message.installedSkills && message.installedSkills.length > 0 && (
        <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Blocks className="w-4 h-4 text-emerald-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              技能库已更新：
              <strong className="font-semibold">
                {message.installedSkills.map((s) => s.name).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSkillsSettings}
            className="text-emerald-700 hover:underline font-medium shrink-0"
          >
            在设置·技能中心查看
          </button>
        </div>
      )}

      {message.savedDags && message.savedDags.length > 0 && (
        <div className="mb-3 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Workflow className="w-4 h-4 text-indigo-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              DAG 工作流已持久化保存：
              <strong className="font-semibold">
                {message.savedDags.map((d) => d.name).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenDagSettings}
            className="text-indigo-700 hover:underline font-medium shrink-0"
          >
            在设置·工作流 DAG 查看
          </button>
        </div>
      )}

      {message.savedMemories && message.savedMemories.length > 0 && (
        <div className="mb-3 rounded-lg border border-teal-200 bg-teal-50/60 px-3.5 py-2.5 text-xs text-teal-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Brain className="w-4 h-4 text-teal-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              已记录长期记忆：
              <strong className="font-semibold">
                {message.savedMemories.map((m) => m.key).join('、')}
              </strong>
              {message.savedMemories.some((m) => m.status === 'disputed')
                ? '（发现与历史冲突，待裁决）'
                : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCognitionSettings}
            className="text-teal-700 hover:underline font-medium shrink-0"
          >
            在设置·记忆与品味查看
          </button>
        </div>
      )}

      {message.soulProposals && message.soulProposals.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              提交 Soul 宪章修订提案（需审批后生效）：
              <strong className="font-semibold">
                {message.soulProposals.map((p) => p.title).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCognitionSettings}
            className="text-amber-800 hover:underline font-medium shrink-0"
          >
            前往审批
          </button>
        </div>
      )}

      {message.taskId && message.taskState && onTaskAction && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-600">
          <span className="truncate">
            后台任务 · {message.taskTier ? message.taskTier.toUpperCase() : 'NATIVE'} ·{' '}
            {TASK_STATE_LABELS[message.taskState]}
            {message.taskState === 'awaiting_approval' && message.approvalReason
              ? `（${message.approvalReason}）`
              : ''}
            {message.taskState === 'failed' && message.taskDetail && message.taskDetail !== message.error
              ? `：${message.taskDetail}`
              : ''}
          </span>
          <span className="flex items-center gap-3 shrink-0">
            {message.taskState === 'awaiting_approval' && (
              <>
                <button
                  type="button"
                  onClick={() => onTaskAction(message, 'approve')}
                  className="text-blue-700 font-medium hover:underline"
                >
                  批准执行
                </button>
                <button
                  type="button"
                  onClick={() => onTaskAction(message, 'reject')}
                  className="text-slate-600 hover:underline"
                >
                  拒绝
                </button>
              </>
            )}
            {/* 终止统一由输入框的“方块”按钮完成，不在消息内容里放终止入口；已终止的任务不可重启，只有执行失败的才可重试 */}
            {message.taskState === 'failed' && (
              <button
                type="button"
                onClick={() => onTaskAction(message, 'retry')}
                className="text-blue-700 font-medium hover:underline"
              >
                重试
              </button>
            )}
          </span>
        </div>
      )}

      {message.isStreaming &&
        !message.content &&
        (message.surfaces?.length || 0) === 0 &&
        (message.artifacts?.length || 0) === 0 && (
          <div className="flex items-center gap-2.5 py-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
            <span>
              {message.liveStatus || `正在路由（${message.activeModel || fallbackModelId}）`}
              ...
            </span>
          </div>
        )}

      <A2UIRichMessageBody
        content={message.content || ''}
        surfaces={message.surfaces}
        isStreaming={Boolean(message.isStreaming)}
        fontScale={CHAT_FONT_SCALE[fontSize]}
        onDrillDown={onDrillDown}
      />

      {message.content && !message.isStreaming && <CorrectionAction />}
      {!message.isStreaming && <GapChip message={message} />}

      {message.artifacts && message.artifacts.length > 0 && (
        <div className="mt-3 space-y-2">
          {message.artifacts.map((art) => (
            <ArtifactCard
              key={art.artifactId}
              artifact={art}
              onOpenPanel={onOpenArtifact && (() => onOpenArtifact(art.artifactId))}
              panelActive={openArtifactId === art.artifactId}
            />
          ))}
        </div>
      )}

      {message.sources && message.sources.length > 0 && (
        <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Globe className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
            <span>联网检索参考来源</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {message.sources.map((src, idx) => (
              <a
                key={idx}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50/50 hover:bg-blue-50/50 hover:border-blue-300 text-xs text-slate-700 hover:text-blue-700 transition-colors"
              >
                <span className="min-w-0">
                  <span className="block truncate">
                    {src.index ? `[${src.index}] ` : ''}
                    {src.title}
                  </span>
                  {(src.domain || src.publishedDate) && (
                    <span className="block truncate text-[11px] text-slate-400">
                      {[src.domain, src.publishedDate?.slice(0, 16)].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                <ExternalLink className="w-3 h-3 shrink-0 text-slate-400" strokeWidth={1.5} />
              </a>
            ))}
          </div>
        </div>
      )}

      {message.stopped && (
        <div className="mt-3 text-[11px] text-slate-500">
          {message.superseded
            ? '这一版先停在这里，下面结合你的补充继续（已生成的内容保留）'
            : '已停止生成（已生成的内容予以保留）'}
        </div>
      )}

      {message.error && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>{message.error}</span>
        </div>
      )}

      {!message.isStreaming && (
        <ReplyActions
          message={message}
          disabled={isStreaming}
          onSelectSuggestion={onDrillDown}
          onSaveMemory={onSaveMemory}
          onOpenMemoryCenter={onOpenCognitionSettings}
        />
      )}
    </div>
  );
}


function buildWorkbookIntroMessage(wb: WorkbookSummary): ChatMessage {
  const totalRows = wb.tables.reduce((acc, t) => acc + t.rowCount, 0);
  const totalCols = wb.tables.reduce((acc, t) => acc + t.columns.length, 0);
  const numericCols = wb.tables.reduce(
    (acc, t) => acc + t.columns.filter((c) => c.sqlType !== 'TEXT').length,
    0
  );

  const fieldRows = wb.tables.flatMap((t) =>
    t.columns.map((c) => ({
      tableName: t.tableName,
      columnName: c.name,
      sqlType: c.sqlType,
      nonNullCount: c.nonNullCount,
      sample:
        c.sampleValues[0] !== undefined && c.sampleValues[0] !== null
          ? String(c.sampleValues[0])
          : '—',
    }))
  );

  const isMultiTable = wb.tables.length > 1;
  const introSurface = isMultiTable
    ? {
        surfaceId: `wb_intro_${Date.now()}`,
        components: [
          {
            id: 'wb_composite',
            kind: 'composite' as const,
            title: `${wb.fileName} · 多表结构概览`,
            subtitle: '点击任意表行或占比扇区可筛选下方字段明细',
            layout: 'bento' as const,
            linkField: 'tableName',
            linked: true,
            children: [
              {
                id: 'wb_metrics',
                kind: 'metric_grid' as const,
                items: [
                  { label: '已转换 SQL 表', value: `${wb.tables.length} 张` },
                  { label: '总数据记录数', value: totalRows.toLocaleString('zh-CN') },
                  { label: '识别字段总数', value: `${totalCols} 列` },
                  { label: '可聚合数值列', value: `${numericCols} 列`, tone: 'positive' as const },
                ],
              },
              {
                id: 'wb_sheets_bar',
                kind: 'chart' as const,
                title: '各表数据行数分布',
                layout: 'wide' as const,
                chartType: 'horizontal_bar' as const,
                xKey: 'tableName',
                series: [{ dataKey: 'rowCount', name: '记录行数', color: '#2563EB' }],
                data: wb.tables.map((t) => ({
                  tableName: t.tableName,
                  rowCount: t.rowCount,
                })),
              },
              {
                id: 'wb_cols_pie',
                kind: 'chart' as const,
                title: '各表字段数占比',
                layout: 'narrow' as const,
                chartType: 'pie' as const,
                xKey: 'tableName',
                series: [{ dataKey: 'colCount', name: '字段数' }],
                data: wb.tables.map((t) => ({
                  tableName: t.tableName,
                  colCount: t.columns.length,
                })),
              },
              {
                id: 'wb_schema_table',
                kind: 'table' as const,
                title: 'SQLite 字段结构与非空样本明细',
                columns: ['tableName', 'columnName', 'sqlType', 'nonNullCount', 'sample'],
                rows: fieldRows,
              },
            ],
          },
        ],
      }
    : {
        surfaceId: `wb_intro_${Date.now()}`,
        components: [
          {
            id: 'wb_composite',
            kind: 'table' as const,
            title: `${wb.fileName} (${totalRows} 行 · ${totalCols} 列) 字段结构`,
            columns: ['tableName', 'columnName', 'sqlType', 'nonNullCount', 'sample'],
            rows: fieldRows,
          },
        ],
      };

  return {
    id: `sys_${Date.now()}`,
    role: 'assistant',
    createdAt: new Date().toISOString(),
    content: `已完成 **${wb.fileName}** 的解析与 SQLite 建库：\n[[wb_composite]]\n你可以直接提问（支持单维度快捷出图或复杂多表联动分析），或点击下方建议快速开始：`,
    surfaces: [introSurface],
    suggestions: wb.initialSuggestions,
  };
}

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

  const refreshCognition = useCallback(async (snapshot?: CognitionSnapshotView) => {
    if (snapshot) {
      setCognition(snapshot);
      return;
    }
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

  const handleChangeConflictPolicy = useCallback(async (policy: ConflictPolicy) => {
    setConflictPolicy(policy);
    try {
      const res = await fetch('/api/workspace/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conflictPolicy: policy }),
      });
      const data = await res.json();
      if (res.ok && data.prefs?.conflictPolicy) {
        setConflictPolicy(data.prefs.conflictPolicy);
      }
    } catch {
      // Ignore
    }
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

  const createAndActivateNewSession = (title = '新会话'): ChatSession => {
    const newSess = createEmptySession(title);
    setSessions((prev) => [newSess, ...prev]);
    setActiveSessionId(newSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
    return newSess;
  };

  /** 新建对照实验会话：和"新会话"一样立刻进入，配置直接嵌在会话开头，没有弹窗 */
  const createAndActivateCompareSession = () => {
    const compareSess: ChatSession = {
      ...createEmptySession('对照实验'),
      mode: 'compare',
      compareExperiments: [],
    };
    setSessions((prev) => [compareSess, ...prev]);
    setActiveSessionId(compareSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
  };

  /**
   * 采用对照实验的某一侧并继续：新建一个普通（单栏）会话，带上问题与该侧的回答作为历史，
   * 该侧设置与全局不同时作为会话级覆盖；附件沿用，提示追加转成会话规则。
   * 原对照会话原样保留，另一侧的结果只留在实验卡里，不带入新会话。
   */
  const handleAdoptSide = (sourceSession: ChatSession, expId: string, side: 'a' | 'b') => {
    const idx = (sourceSession.compareExperiments ?? []).findIndex((e) => e.id === expId);
    const exp = sourceSession.compareExperiments?.[idx];
    if (!exp) return;
    const result = adoptExperimentSide(exp, side, {
      sessionId: sourceSession.id,
      experimentIndex: idx + 1,
      globalSettings: settings,
      newId: () => `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    });
    if (!result.ok) {
      setBannerError(`无法采用：${result.reason}`);
      return;
    }
    const routeTraceId = (side === 'a' ? exp.responseA : exp.responseB).routeTraceId;
    if (routeTraceId) void fetch('/api/routing/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ traceId: routeTraceId, action: 'adopted' }),
    }).catch(() => {});
    const { adopted } = result;
    const base = createEmptySession(exp.userMessage.content.trim().slice(0, 24) || '对照实验后续');
    const baseCtx = sourceSession.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const newSess: ChatSession = {
      ...base,
      workbook: sourceSession.workbook,
      documents: sourceSession.documents,
      contextConfig: {
        ...baseCtx,
        customInstructions: [baseCtx.customInstructions.trim(), adopted.instructions].filter(Boolean).join('\n\n'),
      },
      messages: adopted.messages,
      tokenUsage: adopted.usage ?? base.tokenUsage,
      settingsOverride: adopted.settingsOverride,
      adoptedFrom: adopted.adoptedFrom,
    };
    // 在原实验上记下"已采用"，卡片据此显示；新会话排在最前并激活
    updateSession(
      sourceSession.id,
      (s) => ({
        ...s,
        compareExperiments: (s.compareExperiments ?? []).map((e) => (e.id === expId ? { ...e, adopted: { side, sessionId: newSess.id } } : e)),
      }),
      false
    );
    setSessions((prev) => [newSess, ...prev]);
    setActiveSessionId(newSess.id);
    setEditingHeaderTitle(false);
    setBannerError(null);
  };

  const handleDeleteSession = (sessionId: string) => {
    // 会话删除后同步清理其输入草稿
    setDrafts((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setSessions((prev) => {
      const deleted = prev.find((s) => s.id === sessionId);
      const filtered = prev.filter((s) => s.id !== sessionId);
      if (deleted?.scope === 'desktop') {
        if (deleted.mode === 'desktop_design') {
          const designKey = `design:${sessionId}`;
          setOpenDesktopTabs((tabs) => {
            const idx = tabs.findIndex((t) => getDesktopTabKey(t) === designKey);
            const nextTabs = tabs.filter((t) => getDesktopTabKey(t) !== designKey);
            setActiveDesktopTabId((cur) => {
              if (cur !== designKey) return cur;
              if (nextTabs.length === 0) return null;
              return getDesktopTabKey(nextTabs[Math.min(idx, nextTabs.length - 1)]);
            });
            return nextTabs;
          });
        }
        return filtered;
      }
      const generalRemaining = filtered.filter((s) => s.scope !== 'desktop');
      if (generalRemaining.length === 0) {
        const fresh = createEmptySession('新会话');
        setActiveSessionId(fresh.id);
        return [fresh, ...filtered];
      }
      if (sessionId === activeSessionId) {
        const nextPick = generalRemaining.find((s) => !s.archived) || generalRemaining[0];
        setActiveSessionId(nextPick.id);
      }
      return filtered;
    });
  };

  const handleTogglePin = (sessionId: string) => {
    updateSession(sessionId, (s) => ({ ...s, pinned: !s.pinned }), false);
  };

  const handleToggleArchive = (sessionId: string) => {
    setSessions((prev) => {
      const next = prev.map((s) =>
        s.id === sessionId ? { ...s, archived: !s.archived, pinned: s.archived ? s.pinned : false } : s
      );
      if (sessionId === activeSessionId) {
        const nextActive = next.find((s) => !s.archived);
        if (nextActive) {
          setActiveSessionId(nextActive.id);
        } else {
          const fresh = createEmptySession('新会话');
          setActiveSessionId(fresh.id);
          return [fresh, ...next];
        }
      }
      return next;
    });
  };

  const handleRenameSession = (sessionId: string, nextTitle: string) => {
    updateSession(
      sessionId,
      (s) => ({ ...s, title: nextTitle, titleAutoGenerated: true }),
      false
    );
  };

  const handleUploadFiles = async (fileList: FileList | File[], targetSessionIdOverride?: string) => {
    const files = Array.from(fileList);
    const targetSessionId = targetSessionIdOverride || activeSession?.id;
    if (files.length === 0 || !targetSessionId) return;

    setBannerError(null);
    setIsUploading(true);

    try {
      for (const file of files) {
        const lower = file.name.toLowerCase();
        const isExcel = lower.endsWith('.xlsx') || lower.endsWith('.xls');

        const arrayBuffer = await file.arrayBuffer();
        if (arrayBuffer.byteLength === 0) {
          throw new Error(`文件 ${file.name} 内容为空。`);
        }

        const safeBlob = new Blob([arrayBuffer], {
          type: file.type || 'application/octet-stream',
        });
        const formData = new FormData();
        formData.append('file', safeBlob, file.name);

        let res: Response | null = null;
        try {
          res = await fetch(isExcel ? '/api/workbook/upload' : '/api/document/upload', {
            method: 'POST',
            body: formData,
            credentials: 'same-origin',
          });
        } catch {
          res = null;
        }

        if (!res || res.status === 502 || res.status === 503) {
          await new Promise((r) => setTimeout(r, 350));
          const rawRes = await fetch('/api/upload/raw', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name),
            },
            body: arrayBuffer,
            credentials: 'same-origin',
          });
          const rawData = await rawRes.json().catch(() => ({}));
          if (!rawRes.ok) {
            throw new Error(rawData.error || `文件 ${file.name} 上传解析失败 (${rawRes.status})`);
          }
          if (rawData.kind === 'excel') {
            const wb = rawData.payload as WorkbookSummary;
            const intro = buildWorkbookIntroMessage(wb);
            updateSession(targetSessionId, (s) => ({
              ...s,
              workbook: wb,
              messages: [...s.messages, intro],
            }));
          } else {
            const docSummary = rawData.payload as UploadedDocumentSummary;
            const docMsg: ChatMessage = {
              id: `doc_${Date.now()}_${Math.random()}`,
              role: 'assistant',
              createdAt: new Date().toISOString(),
              content: `已将文档 **${docSummary.fileName}**（${docSummary.fileType.toUpperCase()} · ${docSummary.charCount.toLocaleString('zh-CN')} 字${docSummary.sectionCount ? ` · ${docSummary.sectionCount} 段/页` : ''}）解析为纯文本并加入当前会话上下文。\n\n> 摘要预览：${docSummary.excerpt}${docSummary.charCount > 240 ? '...' : ''}`,
              suggestions: [
                `总结 ${docSummary.fileName} 的核心内容与关键结论`,
                `基于 ${docSummary.fileName} 生成一份可下载的 PPTX 演示文稿`,
                `把 ${docSummary.fileName} 提炼成结构化 Markdown 摘要并导出`,
              ],
            };
            updateSession(targetSessionId, (s) => ({
              ...s,
              documents: [...withoutStaleCopy(s.documents, docSummary.fileName), docSummary],
              messages: [...s.messages, docMsg],
            }));
          }
          continue;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `${file.name} 解析失败 (${res.status})`);
        }

        if (isExcel) {
          const wb = data as WorkbookSummary;
          const intro = buildWorkbookIntroMessage(wb);
          updateSession(targetSessionId, (s) => ({
            ...s,
            workbook: wb,
            messages: [...s.messages, intro],
          }));
        } else {
          const docSummary = data as UploadedDocumentSummary;
          const docMsg: ChatMessage = {
            id: `doc_${Date.now()}_${Math.random()}`,
            role: 'assistant',
            createdAt: new Date().toISOString(),
            content: `已将文档 **${docSummary.fileName}**（${docSummary.fileType.toUpperCase()} · ${docSummary.charCount.toLocaleString('zh-CN')} 字${docSummary.sectionCount ? ` · ${docSummary.sectionCount} 段/页` : ''}）解析为纯文本并加入当前会话上下文。\n\n> 摘要预览：${docSummary.excerpt}${docSummary.charCount > 240 ? '...' : ''}`,
            suggestions: [
              `总结 ${docSummary.fileName} 的核心内容与关键结论`,
              `基于 ${docSummary.fileName} 生成一份可下载的 PPTX 演示文稿`,
              `把 ${docSummary.fileName} 提炼成结构化 Markdown 摘要并导出`,
            ],
          };
          updateSession(targetSessionId, (s) => ({
            ...s,
            documents: [...withoutStaleCopy(s.documents, docSummary.fileName), docSummary],
            messages: [...s.messages, docMsg],
          }));
        }
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '文件上传解析失败');
    } finally {
      setIsUploading(false);
    }
  };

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

  // ───────────── Direct-first：订阅后台任务，把结果回流到原消息 ─────────────
  const taskSeqRef = useRef<Map<string, number>>(new Map());
  const followingTasksRef = useRef<Set<string>>(new Set());

  const followTask = async (
    sessionId: string,
    assistantId: string,
    taskId: string,
    resubscribes = 0
  ) => {
    // 同一任务只保留一条订阅，避免重复追加内容
    if (followingTasksRef.current.has(taskId)) return;
    followingTasksRef.current.add(taskId);

    const update = (updater: (msg: ChatMessage) => ChatMessage) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                updatedAt: new Date().toISOString(),
                messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
              }
            : s
        )
      );
    };

    // 订阅中途断开（断网、服务重启窗口、连接假死）时置位：下面要核对任务真实状态再决定怎么收口
    let interrupted = false;
    try {
      const after = taskSeqRef.current.get(taskId) || 0;
      // 连接建立阶段也可能假死（请求发出去了，一直收不到响应头）：同样用空闲上限兜底
      const connectGuard = new AbortController();
      const connectTimer = setTimeout(() => connectGuard.abort(), SSE_IDLE_LIMIT_MS);
      let res: Response;
      try {
        res = await fetch(`/api/tasks/${taskId}/stream?after=${after}`, { signal: connectGuard.signal });
      } finally {
        clearTimeout(connectTimer);
      }
      if (res.status === 404) {
        // 服务端已没有这条任务（例如服务重启后记录丢失）：别让消息一直停在“执行中”
        update((m) => ({ ...m, ...lostTaskPatch(m) }));
        return;
      }
      if (!res.ok || !res.body) throw new Error(`任务订阅失败 (${res.status})`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      while (true) {
        // 带空闲超时的读取：服务端每 15 秒发一次心跳，超过 45 秒没有任何字节就是连接已死
        const { done, value } = await readWithIdleTimeout(reader, SSE_IDLE_LIMIT_MS);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const lines = frame.split('\n');
          const idLine = lines.find((l) => l.startsWith('id: '));
          const dataLine = lines.find((l) => l.startsWith('data: '));
          const seq = idLine ? Number(idLine.slice(4)) || 0 : 0;
          if (idLine) taskSeqRef.current.set(taskId, seq);
          if (!dataLine) continue;
          let event: StreamEvent;
          try {
            event = JSON.parse(dataLine.slice(6)) as StreamEvent;
          } catch {
            continue;
          }
          if (event.type === 'done' && event.usage) {
            recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
          }
          // 序号和内容在同一次更新里落盘，刷新页面后才能从这个序号续传而不重复追加
          update((m) => ({
            ...reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition),
            ...(seq ? { taskSeq: seq } : {}),
          }));
        }
      }
    } catch {
      // 不再把原始网络错误直接写进消息：任务多半还在服务端执行，先核对真实状态
      interrupted = true;
    } finally {
      followingTasksRef.current.delete(taskId);
    }

    if (interrupted) {
      // 立刻给出可见提示（保持“进行中”，终止按钮仍可用），再按退避间隔核对任务状态
      update((m) => ({ ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS }));
      const outcome = await convergeTask(
        () => probeTask(taskId),
        (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      );
      if ((outcome.kind === 'active' || outcome.kind === 'settled') && resubscribes < MAX_RESUBSCRIBE) {
        // 任务还在跑，或在断线期间已经结束：都从“已收到的最后序号”续传。
        // 服务端会回放断线期间错过的事件（含最终产物与完成帧），不重复追加已显示的内容；
        // 不能直接跳到任务的最新序号，那样会丢掉这段期间的输出。
        update((m) => ({ ...m, liveStatus: RECONNECTED_STATUS }));
        await followTask(sessionId, assistantId, taskId, resubscribes + 1);
        return;
      }
      if (outcome.kind === 'settled') update((m) => ({ ...m, ...settledPatch(m, outcome.task) }));
      else if (outcome.kind === 'missing') update((m) => ({ ...m, ...lostTaskPatch(m) }));
      else update((m) => ({ ...m, ...interruptedPatch(m) }));
    }
  };

  /** 查一次任务真实状态：联系上了 / 服务说没有 / 联系不上（断网中） */
  const probeTask = async (taskId: string): Promise<TaskProbe> => {
    try {
      const res = await fetch(`/api/tasks/${taskId}`);
      if (res.status === 404) return { status: 'missing' };
      if (!res.ok) return { status: 'unreachable' };
      const { task } = (await res.json()) as { task: TaskRecord };
      return { status: 'ok', task };
    } catch {
      return { status: 'unreachable' };
    }
  };

  // 页面加载时恢复仍在执行的后台任务：刷新会清掉 isStreaming，任务却还在服务端运行；
  // 不恢复的话任务条会一直停在“执行中”，也没有办法从界面终止它。
  // 从消息上记录的 taskSeq 续传，避免把已保存的内容再追加一遍。
  const resumedTasksRef = useRef(false);
  useEffect(() => {
    if (resumedTasksRef.current) return;
    resumedTasksRef.current = true;
    const pending: { sessionId: string; msg: ChatMessage }[] = [];
    for (const s of sessions) {
      for (const m of s.messages) {
        if (m.taskId && !m.isStreaming && (m.taskState === 'queued' || m.taskState === 'running')) {
          pending.push({ sessionId: s.id, msg: m });
        }
      }
    }
    if (pending.length === 0) return;
    const patchMessage = (sessionId: string, messageId: string, patch: Partial<ChatMessage>) =>
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m)) }
            : s
        )
      );
    for (const { sessionId, msg } of pending) {
      const taskId = msg.taskId as string;
      const resume = () => {
        patchMessage(sessionId, msg.id, { isStreaming: true, liveStatus: '后台任务执行中' });
        void followTask(sessionId, msg.id, taskId);
      };
      if (msg.taskSeq !== undefined) {
        taskSeqRef.current.set(taskId, msg.taskSeq);
        resume();
        continue;
      }
      // 旧版本保存的消息没有记录序号：重放会把已有内容重复追加，所以只对一下任务现状，
      // 已结束的直接校正状态，仍在跑的只接收之后的新事件
      void fetch(`/api/tasks/${taskId}`)
        .then(async (res) => {
          if (res.status === 404) {
            patchMessage(sessionId, msg.id, lostTaskPatch(msg));
            return;
          }
          const { task } = (await res.json()) as { task: TaskRecord };
          taskSeqRef.current.set(taskId, task.lastEventSeq || 0);
          if (task.state === 'queued' || task.state === 'running') resume();
          else patchMessage(sessionId, msg.id, settledPatch(msg, task));
        })
        .catch(() => {
          patchMessage(sessionId, msg.id, {
            isStreaming: false,
            liveStatus: undefined,
            traces: closeRunningTraces(msg.traces, false, '无法同步后台任务状态', false),
          });
        });
    }
  }, []);

  const handleTaskAction = async (
    sessionId: string,
    msg: ChatMessage,
    action: 'cancel' | 'approve' | 'reject' | 'retry'
  ) => {
    if (!msg.taskId) return;
    const path = action === 'cancel' ? 'cancel' : action === 'retry' ? 'retry' : 'approval';
    try {
      const res = await fetch(`/api/tasks/${msg.taskId}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'approve' ? { approved: true } : action === 'reject' ? { approved: false } : {}
        ),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `操作失败 (${res.status})`);
      }
      const data = (await res.json().catch(() => ({}))) as { task?: TaskRecord };
      if (action === 'retry' || action === 'approve') {
        if (!taskSeqRef.current.has(msg.taskId)) {
          const fallbackSeq = msg.taskSeq ?? Math.max(0, (data.task?.lastEventSeq ?? 1) - 1);
          taskSeqRef.current.set(msg.taskId, fallbackSeq);
        }
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === msg.id
                      ? {
                          ...m,
                          ...(action === 'retry'
                            ? {
                                content: '',
                                surfaces: undefined,
                                artifacts: undefined,
                                sources: undefined,
                                suggestions: undefined,
                                escalated: false,
                                usage: undefined,
                                traces: (m.traces || []).filter((t) => t.id === 'trace_direct_route'),
                              }
                            : {}),
                          isStreaming: true,
                          durationMs: undefined,
                          runStartedAt: Date.now(),
                          error: undefined,
                          stopped: false,
                          taskState: data.task?.state ?? 'queued',
                          taskDetail: action === 'retry' ? '已重新排队' : '已批准，准备执行',
                          liveStatus: action === 'retry' ? '后台任务重新执行中' : '后台任务执行中',
                        }
                      : m
                  ),
                }
              : s
          )
        );
        void followTask(sessionId, msg.id, msg.taskId);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '任务操作失败');
    }
  };

  const sendMessageToSession = async (
    session: ChatSession,
    promptText: string,
    followUp?: { mergedPrompt: string; supersedes: string[] }
  ) => {
    const trimmed = promptText.trim();
    // 回复进行中仍可发送“补充”消息（作为并行的新一轮），因此不在此处拦截
    if (!trimmed) return;

    setBannerError(null);

    const activeAttachments: ChatAttachmentChip[] = [
      ...(session.workbook
        ? [
            {
              id: session.workbook.workbookId,
              name: session.workbook.fileName,
              kind: 'excel' as const,
              detail: `${session.workbook.tables.length} 表`,
            },
          ]
        : []),
      ...session.documents.map((d) => ({
        id: d.docId,
        name: d.fileName,
        kind: 'document' as const,
        detail: `${d.charCount} 字`,
      })),
    ];

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      mergedPrompt: followUp?.mergedPrompt,
      createdAt: new Date().toISOString(),
      attachments: activeAttachments.length > 0 ? activeAttachments : undefined,
    };

    const assistantId = `a_${Date.now() + 1}`;
    const assistantPlaceholder: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      traces: [],
      surfaces: [],
      artifacts: [],
      sources: [],
      installedSkills: [],
      suggestions: [],
      isStreaming: true,
      // 补充要求一发出就在会话里给出响应，不等服务端路由
      followUp: followUp ? true : undefined,
      liveStatus: followUp ? '正在结合你的补充重新整理' : undefined,
    };

    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const allFilteredHistory = session.messages
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content.trim()))
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        // 追问合并过的一轮，带上当时实际处理的完整提问，“换主线”才能接回原要求
        content: m.mergedPrompt ?? m.content,
      }));
    const rawSummarizedCount =
      typeof session.summarizedCount === 'number' && session.summarizedCount > 0
        ? Math.floor(session.summarizedCount)
        : 0;
    // 若历史条数被缩减（如手动清理/回退），自动重置摘要偏移，防止越界丢消息
    const safeSummarizedCount =
      rawSummarizedCount <= allFilteredHistory.length ? rawSummarizedCount : 0;
    const effectiveRollingSummary =
      safeSummarizedCount === rawSummarizedCount ? session.rollingSummary : undefined;
    const historyPayload = allFilteredHistory.slice(safeSummarizedCount);

    const combinedInstructions = [
      userMemoryNote.trim() ? `【个人全局记忆】\n${userMemoryNote.trim()}` : '',
      sessCtx.customInstructions.trim()
        ? `【当前会话上下文规则】\n${sessCtx.customInstructions.trim()}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const effectiveContextConfig: SessionContextConfig = {
      ...sessCtx,
      customInstructions: combinedInstructions,
    };

    const targetSessionId = session.id;
    updateSession(targetSessionId, (s) => ({
      ...s,
      messages: [...s.messages, userMsg, assistantPlaceholder],
    }));

    const controller = new AbortController();
    beginStream(targetSessionId, controller);
    let createdTaskId: string | undefined;
    // 已确认转后台的任务（Direct 确认后服务端继续执行）；聊天流中断时靠它接着订阅任务流
    let detachedTaskId: string | undefined;

    const updateAssistant = (updater: (msg: ChatMessage) => ChatMessage) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                updatedAt: new Date().toISOString(),
                messages: s.messages.map((m) => (m.id === assistantId ? updater(m) : m)),
              }
            : s
        )
      );
    };

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          workbookId: session.workbook?.workbookId,
          docIds: session.documents.map((d) => d.docId),
          prompt: followUp?.mergedPrompt ?? trimmed,
          supersedes: followUp?.supersedes,
          history: historyPayload,
          rollingSummary: effectiveRollingSummary,
          summarizedCount: safeSummarizedCount,
          // 采用对照实验某一侧后，本会话可带会话级设置覆盖；没有则用全局设置
          settings: effectiveSessionSettings(session, settings),
          contextConfig: effectiveContextConfig,
          enterpriseAssets,
          // Direct-first：会话/消息 ID 用于关联与幂等；detach=Direct 确认后释放输入框，任务后台继续
          conversationId: session.id,
          messageId: userMsg.id,
          detach: true,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `请求失败 (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const line = frame
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!line) continue;

          let event: StreamEvent;
          try {
            event = JSON.parse(line.slice(6)) as StreamEvent;
          } catch {
            continue;
          }

          if (event.type === 'task_created') {
            createdTaskId = event.task.taskId;
            if (event.detached) detachedTaskId = event.task.taskId;
          }
          if (event.type === 'context_summary') {
            updateSession(
              targetSessionId,
              (s) => ({
                ...s,
                rollingSummary: event.summary,
                summarizedCount: event.summarizedCount,
              }),
              false
            );
          }
          if (event.type === 'done' && event.usage) {
            recordUsageIntoStats(targetSessionId, event.usage, event.usageBreakdown);
          }

          updateAssistant((m) =>
            reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition)
          );
        }
      }

      if (detachedTaskId) {
        // 后台任务：不阻塞会话。本函数返回后输入框立即可用，结果经任务流回流到本条消息
        void followTask(targetSessionId, assistantId, detachedTaskId);
        return;
      }

      updateAssistant((m) => ({
        ...m,
        isStreaming: false,
        liveStatus: undefined,
        // 服务端给出的耗时优先；出错等没有给出时按本机计时
        durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
        traces: closeRunningTraces(m.traces, !m.error),
      }));
    } catch (err) {
      if (controller.signal.aborted) {
        // 用户点了“停止”：保留已生成内容，标记为已停止；若已建后台任务则一并取消，避免继续消耗
        updateAssistant((m) => ({
          ...m,
          content: stripProvisionalTaskAck(m.content),
          isStreaming: false,
          liveStatus: undefined,
          stopped: true,
          durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
          traces: closeRunningTraces(m.traces, false, '已停止'),
        }));
        if (createdTaskId) {
          void fetch(`/api/tasks/${createdTaskId}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      } else if (createdTaskId) {
        // 聊天流断了但服务端任务已建立、仍在执行：不报“出错”，改走任务订阅的核对与续传
        // （已转后台的从头订阅；未转后台的只接收之后的新事件，避免重复追加已显示的内容）
        const taskIdToFollow = createdTaskId;
        if (detachedTaskId) {
          void followTask(targetSessionId, assistantId, taskIdToFollow);
        } else {
          updateAssistant((m) => ({ ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS }));
          const outcome = await convergeTask(
            () => probeTask(taskIdToFollow),
            (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          );
          if (outcome.kind === 'active') {
            taskSeqRef.current.set(taskIdToFollow, outcome.lastEventSeq);
            void followTask(targetSessionId, assistantId, taskIdToFollow);
          } else if (outcome.kind === 'settled') {
            updateAssistant((m) => ({ ...m, ...settledPatch(m, outcome.task) }));
          } else if (outcome.kind === 'missing') {
            updateAssistant((m) => ({ ...m, ...lostTaskPatch(m) }));
          } else {
            updateAssistant((m) => ({ ...m, ...interruptedPatch(m) }));
          }
        }
      } else {
        const msg = err instanceof Error ? err.message : '流式处理中断';
        updateAssistant((m) => ({
          ...m,
          content: stripProvisionalTaskAck(m.content),
          isStreaming: false,
          liveStatus: undefined,
          error: msg,
          durationMs: m.durationMs ?? Date.now() - Date.parse(m.createdAt),
          traces: closeRunningTraces(m.traces, false, msg),
        }));
      }
    } finally {
      endStream(targetSessionId, controller);
    }
  };

  /**
   * 运行一轮对照实验：把共享提示发给 A、B 两侧（各自 = 共享提示 + 该侧追加内容），
   * 两侧用各自还原出的真实设置并发运行；结果写进一张新的实验卡。
   * 每个实验独立（不带历史），所以没有"两侧各自的多轮对话"这回事。
   */
  const planRequests=useRef(new Map<string,AbortController>());
  const editPlanning=(sid:string,id:string,p:Planning)=>updateSession(sid,s=>({...s,compareExperiments:s.compareExperiments?.map(e=>e.id===id?{...e,planning:p}:e)}),false);
  const requestPlanning=async(sid:string,exp:CompareExperiment)=>{
    const previous=exp.planning;
    if(!previous||planRequests.current.has(exp.id))return;
    const ctrl=new AbortController();
    planRequests.current.set(exp.id,ctrl);
    const p:Planning={...previous,status:'pending',preferences:{...previous.preferences,automatic:false}};
    editPlanning(sid,exp.id,p);
    const prompt=composePrompt(exp.userMessage.content,resolveSide(exp.spec,'a').promptAddition);
    const other=composePrompt(exp.userMessage.content,resolveSide(exp.spec,'b').promptAddition);
    const history=p.original?[...(p.history??[]),p.original]:p.history;
    try{
      const res=await fetch('/api/ab/plan',{method:'POST',headers:{'Content-Type':'application/json'},signal:ctrl.signal,
        body:JSON.stringify({prompt,promptB:prompt!==other?other:undefined,docIds:p.docs,focus:[...(p.preferences.priorities??[]),p.preferences.focus].filter(Boolean).join('、'),endpoint:p.preferences.endpoint??settings.lightweight})});
      if(!res.ok)throw Error('规划请求失败');
      const data=await res.json();
      const original=validateContract(data.contract);
      if(!ctrl.signal.aborted)editPlanning(sid,exp.id,{...p,status:'ready',history,key:data.key,original,draft:original,fallback:data.fallback,
        attempts:data.usage?[...(p.attempts??[]),data.usage]:p.attempts});
    }catch{
      if(ctrl.signal.aborted)editPlanning(sid,exp.id,{...p,status:'paused'});
      else{
        const original=defaultContract(prompt);
        editPlanning(sid,exp.id,{...p,status:'ready',key:undefined,original,draft:original,history,fallback:'规划请求失败，使用本地量表'});
      }
    }finally{planRequests.current.delete(exp.id)}
  };

  /** 更新实验卡的一侧；按“会话 id + 实验 id”定位，切换会话后结果仍回到原卡片 */
  const updateExperimentSide = (
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    updater: (msg: ChatMessage, exp: CompareExperiment) => { msg: ChatMessage; durationMs?: number }
  ) => {
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          updatedAt: new Date().toISOString(),
          compareExperiments: (s.compareExperiments || []).map((e) => {
            if (e.id !== expId) return e;
            const res = updater(side === 'a' ? e.responseA : e.responseB, e);
            return side === 'a'
              ? { ...e, responseA: res.msg, durationMsA: res.durationMs ?? e.durationMsA }
              : { ...e, responseB: res.msg, durationMsB: res.durationMs ?? e.durationMsB };
          }),
        };
      })
    );
  };

  /** 一侧事件流的接收状态：断流恢复据此知道任务标识、状态和任务开始前的消息 */
  type SideTracker = {
    /** 任务事件只出现在 Direct 阶段的 done 之后，preTask 只累积 done（含）之前的事件 */
    preTask: ChatMessage;
    replyText: string;
    directDone: boolean;
    taskDoneSeen: boolean;
    taskStartMs: number;
    taskId?: string;
    taskState?: string;
  };
  const newSideTracker = (preTask: ChatMessage): SideTracker => ({
    preTask,
    replyText: '',
    directDone: false,
    taskDoneSeen: false,
    taskStartMs: 0,
  });

  /** 把一个事件应用到一侧消息（首次接收与断线回放共用） */
  const applySideEvent = (sessionId: string, expId: string, side: 'a' | 'b', t0: number, event: StreamEvent) => {
    const elapsed = Math.round(performance.now() - t0);
    const isFirstVisibleDelta = event.type === 'text_delta' && event.delta.trim().length > 0;
    updateExperimentSide(sessionId, expId, side, (m) => {
      const reduced = reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition);
      return {
        msg:
          isFirstVisibleDelta && reduced.firstOutputMs === undefined
            ? { ...reduced, firstOutputMs: elapsed }
            : reduced,
        durationMs: event.type === 'done' || event.type === 'error' ? elapsed : undefined,
      };
    });
  };

  /** 浏览器到服务端的流断了，但任务仍在服务端执行：订阅任务事件流补齐这一侧的结果 */
  const recoverExperimentSide = async (
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    t0: number,
    signal: AbortSignal,
    track: SideTracker
  ) => {
    const id = track.taskId!;
    updateExperimentSide(sessionId, expId, side, (m) => ({ msg: { ...m, isStreaming: true, liveStatus: RECONNECTING_STATUS } }));
    const result = await recoverCompareTask({
      probe: () => probeTask(id),
      open: async (after) => {
        const res = await fetch(`/api/tasks/${id}/stream?after=${after}`, { signal });
        if (!res.ok || !res.body) throw new Error(`任务订阅失败 (${res.status})`);
        return res.body.getReader();
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      reset: () => {
        track.replyText = '';
        updateExperimentSide(sessionId, expId, side, (m) => ({
          msg: { ...track.preTask, isStreaming: true, liveStatus: RECONNECTED_STATUS, firstOutputMs: m.firstOutputMs, routeTraceId: m.routeTraceId },
        }));
      },
      onEvent: (event) => {
        if (event.type === 'text_delta') track.replyText += event.delta;
        // 原连接已记过任务用量时不重复记
        if (event.type === 'done' && event.usage && !track.taskDoneSeen) {
          recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
        }
        applySideEvent(sessionId, expId, side, t0, event);
      },
    });
    updateExperimentSide(sessionId, expId, side, (m) => {
      if (result.kind === 'missing') return { msg: { ...m, ...lostTaskPatch(m) } };
      if (result.kind === 'unreachable') return { msg: { ...m, ...interruptedPatch(m) } };
      const { task, truncated } = result;
      // 早期事件被裁掉时，正文以任务记录里归并好的输出为准
      const text = task.outputs.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      const base = truncated && text ? { ...m, content: text } : m;
      return {
        msg: { ...base, ...settledPatch(base, task) },
        // 耗时按服务端任务起止计算，不把断线重连的等待算进去
        durationMs: task.createdAt && task.updatedAt
          ? Math.min(Math.round(performance.now() - t0), track.taskStartMs + Date.parse(task.updatedAt) - Date.parse(task.createdAt))
          : undefined,
      };
    });
  };

  /** 读完一侧的事件流（聊天流或任务续传流），边读边写回实验卡；返回回答正文 */
  const consumeSideStream = async (
    res: Response,
    sessionId: string,
    expId: string,
    side: 'a' | 'b',
    t0: number,
    createdTaskIds: string[],
    track: SideTracker
  ): Promise<string> => {
    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `请求失败 (${res.status})`);
    }
    const routeTraceId = res.headers.get('x-trace-id');
    if (routeTraceId) updateExperimentSide(sessionId, expId, side, (m) => ({ msg: { ...m, routeTraceId } }));
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      // 服务端有心跳：长时间收不到任何字节就是连接已死
      const { done, value } = await readWithIdleTimeout(reader, SSE_IDLE_LIMIT_MS);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';
      for (const frame of frames) {
        const line = frame.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        let event: StreamEvent;
        try {
          event = JSON.parse(line.slice(6)) as StreamEvent;
        } catch {
          continue;
        }
        if (event.type === 'task_created') {
          createdTaskIds.push(event.task.taskId);
          track.taskId = event.task.taskId;
          track.taskState = event.task.state;
          track.taskStartMs = Math.round(performance.now() - t0);
        }
        if (event.type === 'task_update') track.taskState = event.state;
        if (event.type === 'text_delta') track.replyText += event.delta;
        if (event.type === 'done' && event.usage) {
          recordUsageIntoStats(sessionId, event.usage, event.usageBreakdown);
          if (track.directDone) track.taskDoneSeen = true;
        }
        if (!track.directDone) track.preTask = reduceMessageWithStreamEvent(track.preTask, event, () => {}, () => {}, () => {});
        if (event.type === 'done') track.directDone = true;
        applySideEvent(sessionId, expId, side, t0, event);
      }
    }
    return track.replyText;
  };

  /** 流结束、被用户停止或出错时给一侧收口 */
  const settleExperimentSide = (sessionId: string, expId: string, side: 'a' | 'b', t0: number, signal: AbortSignal, err?: unknown) => {
    const elapsed = Math.round(performance.now() - t0);
    updateExperimentSide(sessionId, expId, side, (m, e) => {
      const known = side === 'a' ? e.durationMsA : e.durationMsB;
      // 停止优先于错误：中止请求抛出的异常不是这一侧的失败
      const stopped = signal.aborted && m.taskState !== 'completed' && m.taskState !== 'failed';
      const error = stopped ? undefined : err ? (err instanceof Error ? err.message : '流式处理中断') : m.error;
      return {
        msg: {
          ...m,
          isStreaming: false,
          liveStatus: undefined,
          error,
          stopped: stopped || m.stopped,
          taskState: stopped && m.taskId ? 'cancelled' : m.taskState,
          traces: closeRunningTraces(m.traces, !error && !stopped, stopped ? '已终止' : error),
        },
        durationMs: err || stopped ? elapsed : (known ?? elapsed),
      };
    });
  };

  /** 发起一侧的回答请求（首次运行，或没有后台任务可续传时的重跑） */
  const runExperimentSide = async (
    session: ChatSession,
    experiment: CompareExperiment,
    side: 'a' | 'b',
    signal: AbortSignal,
    createdTaskIds: string[]
  ): Promise<string> => {
    const resolved = resolveSide(experiment.spec, side);
    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const combinedInstructions = [
      userMemoryNote.trim() ? `【个人全局记忆】\n${userMemoryNote.trim()}` : '',
      sessCtx.customInstructions.trim() ? `【当前会话上下文规则】\n${sessCtx.customInstructions.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const track = newSideTracker(side === 'a' ? experiment.responseA : experiment.responseB);
    // 串行时轮到这一侧才开始计时：耗时不含等待另一侧的时间
    updateExperimentSide(session.id, experiment.id, side, (m) => ({ msg: { ...m, liveStatus: undefined } }));
    const t0 = performance.now();
    try {
      signal.throwIfAborted();
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          workbookId: session.workbook?.workbookId,
          docIds: session.documents.map((d) => d.docId),
          // 该侧实际收到的提示 = 共享提示 + 该侧追加内容（追加为空则与共享提示相同）
          prompt: composePrompt(experiment.userMessage.content, resolved.promptAddition),
          history: [],
          settings: resolved.settings,
          contextConfig: { ...sessCtx, customInstructions: combinedInstructions },
          enterpriseAssets,
          // 同一个实验的 A、B 共用运行标识：服务端据此让两侧复用同一次工具结果，差异只来自变量本身；
          // 同时它也是"这是对照运行"的标记（写入拦截靠它），所以关闭共用时只关共用、不去掉它
          compareRunId: experiment.id,
          shareToolResults: experiment.run?.shareToolResults,
        }),
      });
      await consumeSideStream(res, session.id, experiment.id, side, t0, createdTaskIds, track);
      // 连接被正常关闭但任务还没结束（中间代理提前收尾），同样要补齐
      if (!signal.aborted && track.taskId && (track.taskState === 'queued' || track.taskState === 'running')) {
        await recoverExperimentSide(session.id, experiment.id, side, t0, signal, track);
      }
      settleExperimentSide(session.id, experiment.id, side, t0, signal);
    } catch (err) {
      if (track.taskId && !signal.aborted) {
        await recoverExperimentSide(session.id, experiment.id, side, t0, signal, track);
        settleExperimentSide(session.id, experiment.id, side, t0, signal);
      } else {
        settleExperimentSide(session.id, experiment.id, side, t0, signal, err);
      }
    }
    return track.replyText;
  };

  /**
   * 重试实验里失败的一侧。有后台任务时走任务重试（长文档从服务端断点继续），任务若其实还在跑
   * 或已经跑完，只重新订阅；没有任务、或服务端已无记录时，按原配置重新发起这一侧。
   */
  const retryExperimentSide = async (sessionId: string, expId: string, side: 'a' | 'b') => {
    const session = sessions.find((s) => s.id === sessionId);
    const exp = session?.compareExperiments?.find((e) => e.id === expId);
    // 同一会话里一次只跑一件事，避免两个流同时改同一张卡
    if (!session || !exp || (abortControllersRef.current.get(sessionId)?.size ?? 0) > 0) return;
    judgeAbortRef.current.get(expId)?.abort();
    const controller = new AbortController();
    beginStream(sessionId, controller);
    const prev = side === 'a' ? exp.responseA : exp.responseB;
    const cleared: ChatMessage = {
      ...prev,
      content: '',
      surfaces: [],
      artifacts: [],
      sources: [],
      suggestions: [],
      usage: undefined,
      firstOutputMs: undefined,
      error: undefined,
      stopped: false,
      isStreaming: true,
      liveStatus: '正在重试',
    };
    // 输出变了，旧的评审与建议不再对应当前结果：评审移入历史
    updateSession(sessionId, (s) => ({
      ...s,
      compareExperiments: (s.compareExperiments || []).map((e) =>
        e.id !== expId
          ? e
          : {
              ...e,
              ...(side === 'a' ? { responseA: cleared, durationMsA: undefined } : { responseB: cleared, durationMsB: undefined }),
              pastReviews: e.judge ? [...(e.pastReviews ?? []), e.judge] : e.pastReviews,
              judge: undefined,
              advice: undefined,
              retried: [...new Set([...(e.retried ?? []), side])],
            }
      ),
    }));
    const createdTaskIds: string[] = prev.taskId ? [prev.taskId] : [];
    const t0 = performance.now();
    try {
      let after: number | undefined;
      if (prev.taskId) {
        const probe = await fetch(`/api/tasks/${prev.taskId}`, { signal: controller.signal });
        if (probe.ok) {
          let { task } = (await probe.json()) as { task: TaskRecord };
          after = 0;
          if (task.state === 'failed') {
            const res = await fetch(`/api/tasks/${prev.taskId}/retry`, { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || `重试失败 (${res.status})`);
            task = (data as { task: TaskRecord }).task;
            // 只接收这次重试的事件，不回放上一次失败的过程
            after = Math.max(0, task.lastEventSeq - 1);
          }
        } else if (probe.status !== 404) {
          throw new Error(`读取任务状态失败 (${probe.status})`);
        }
      }
      if (after === undefined) {
        // 重新发起：旧任务标识不能带到新的回答上
        updateExperimentSide(sessionId, expId, side, (m) => ({
          msg: { ...m, taskId: undefined, taskState: undefined, taskTier: undefined, taskDetail: undefined, executionPath: undefined, routingDegraded: undefined, traces: [] },
        }));
        await runExperimentSide(session, exp, side, controller.signal, createdTaskIds);
      } else {
        const res = await fetch(`/api/tasks/${prev.taskId}/stream?after=${after}`, { signal: controller.signal });
        await consumeSideStream(res, sessionId, expId, side, t0, createdTaskIds, newSideTracker(cleared));
        settleExperimentSide(sessionId, expId, side, t0, controller.signal);
      }
    } catch (err) {
      settleExperimentSide(sessionId, expId, side, t0, controller.signal, err);
    } finally {
      if (controller.signal.aborted) {
        for (const id of createdTaskIds) {
          void fetch(`/api/tasks/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      }
      endStream(sessionId, controller);
    }
  };

  const sendExperimentToSession = async (session: ChatSession, draft: ExperimentDraft, promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming) return;
    // 配置快照：base 取运行这一刻的全局设置，之后改设置不会影响这张卡的归因
    const spec = draftToSpec(draft, settings);
    const check = validateExperiment(spec);
    if (!check.ok) {
      setBannerError(check.error);
      return;
    }
    setBannerError(null);
    const sideA = resolveSide(spec, 'a');
    const sideB = resolveSide(spec, 'b');

    const activeAttachments: ChatAttachmentChip[] = [
      ...(session.workbook
        ? [{ id: session.workbook.workbookId, name: session.workbook.fileName, kind: 'excel' as const, detail: `${session.workbook.tables.length} 表` }]
        : []),
      ...session.documents.map((d) => ({ id: d.docId, name: d.fileName, kind: 'document' as const, detail: `${d.charCount} 字` })),
    ];

    if(draft.evaluation?.mode==='template'&&!draft.evaluation.template){setBannerError('请先选择评测模板');return}
    const expId = `exp_${Date.now()}`;
    const userMessage: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
      attachments: activeAttachments.length > 0 ? activeAttachments : undefined,
    };
    const makePlaceholder = (side: 'a' | 'b', modelId: string): ChatMessage => ({
      id: `${side}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: '',
      createdAt: new Date().toISOString(),
      activeModel: modelId,
      traces: [],
      surfaces: [],
      artifacts: [],
      sources: [],
      installedSkills: [],
      suggestions: [],
      isStreaming: true,
    });
    // 运行方式在发送这一刻决定并记进实验卡：串行时当场随机先后，之后评审与建议都按它披露
    const run: RunInfo = buildRunInfo(draft.run ?? DEFAULT_RUN_OPTIONS);
    const waitingSide = run.mode === 'serial' && run.order ? run.order[1] : undefined;
    const preferences={...draft.evaluation,endpoint:draft.evaluation?.endpoint??settings.lightweight};
    const template=preferences.mode==='template'?preferences.template:undefined;
    const experiment: CompareExperiment = {
      planning:{preferences,docs:enterpriseAssets==='none'?[]:session.documents.map(d=>d.docId),original:template,draft:template,
        status:preferences.mode==='off'?'off':template?'ready':preferences.mode==='manual'?'paused':'pending'},
      id: expId,
      createdAt: new Date().toISOString(),
      run,
      spec,
      userMessage,
      responseA: { ...makePlaceholder('a', sideA.settings.lightweight.modelId), liveStatus: waitingSide === 'a' ? '等待另一侧先跑完（串行运行）' : undefined },
      responseB: { ...makePlaceholder('b', sideB.settings.lightweight.modelId), liveStatus: waitingSide === 'b' ? '等待另一侧先跑完（串行运行）' : undefined },
    };

    const targetSessionId = session.id;
    updateSession(targetSessionId, (s) => ({ ...s, compareExperiments: [...(s.compareExperiments || []), experiment] }));

    if(experiment.planning?.status==='pending')void requestPlanning(targetSessionId,experiment);

    // 停止按钮会中止这个控制器（见 handleStopStreaming）
    const controller = new AbortController();
    beginStream(targetSessionId, controller);
    const createdTaskIds: string[] = [];
    const runSide = (side: 'a' | 'b') => runExperimentSide(session, experiment, side, controller.signal, createdTaskIds);

    try {
      let replyA = '';
      if (run.mode === 'serial' && run.order) {
        // 串行：按记录的顺序依次运行；先跑的一侧失败不影响后跑的一侧（runSide 内部自己处理错误）
        for (const side of run.order) {
          const reply = await runSide(side);
          if (side === 'a') replyA = reply;
        }
      } else {
        [replyA] = await Promise.all([runSide('a'), runSide('b')]);
      }
      // 对照会话只在第一个实验后命名
      if (!session.compareExperiments?.length && hasDefaultTitle(session)) void requestSessionTitle(session.id, trimmed, replyA);
    } finally {
      if (controller.signal.aborted) {
        for (const id of createdTaskIds) {
          void fetch(`/api/tasks/${id}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      }
      endStream(targetSessionId, controller);
    }
  };

  /**
   * 评审一张实验卡：把结构化实验定义与两侧材料发给评审模型，结果与建议一起写回这张实验卡。
   * 回写按"会话 id + 实验 id"定位，所以评审进行中切换会话也不会丢结果。
   */
  const runExperimentJudge = async (sessionId: string, expId: string, opts: JudgeRunOptions) => {
    const session = sessions.find((s) => s.id === sessionId);
    const exp = session?.compareExperiments?.find((e) => e.id === expId);
    if (!session || !exp || judgeAbortRef.current.has(expId)||exp.responseA.isStreaming||exp.responseB.isStreaming||exp.responseA.stopped||exp.responseB.stopped) return;
    const planning=exp.planning;
    if(planning && planning.status!=='ready')return;
    const contract=planning&&opts.mode==='quality'?validateContract(planning.draft):undefined;
    const at=new Date().toISOString();
    if(planning)editPlanning(sessionId,expId,{...planning,confirmed:contract,at,preferences:{...planning.preferences,automatic:false}});

    const sideA = resolveSide(exp.spec, 'a');
    const sideB = resolveSide(exp.spec, 'b');
    const promptA = composePrompt(exp.userMessage.content, sideA.promptAddition);
    const promptB = composePrompt(exp.userMessage.content, sideB.promptAddition);
    const ac = new AbortController();
    judgeAbortRef.current.set(expId, ac);
    setJudgingIds((prev) => new Set(prev).add(expId));
    setJudgeErrors((prev) => {
      const { [expId]: _drop, ...rest } = prev;
      return rest;
    });
    try {
      const res = await fetch('/api/ab/judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          endpoint: opts.endpoint,
          contract,confirmed:!!contract,docIds:planning?.docs,sourceKey:planning?.key,
          userPrompt: promptA,
          // 两侧提示不同（提示词变量 / 整体配置带追加）时一并送给评审模型
          userPromptB: promptB !== promptA ? promptB : undefined,
          mode: opts.mode,
          experiment: toJudgeExperiment(exp.spec),
          // 运行方式只用于在报告里披露，不进评审提示词
          run: exp.run,
          sideA: buildSideInput(exp.responseA, exp.durationMsA, exp.responseA.activeModel || sideA.settings.lightweight.modelId, sideA.settings),
          sideB: buildSideInput(exp.responseB, exp.durationMsB, exp.responseB.activeModel || sideB.settings.lightweight.modelId, sideB.settings),
          hasLoadedContext: Boolean(session.workbook) || (planning?.docs.length??session.documents.length)>0,
          swapCheck: opts.swapCheck,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '评审失败');
      const report = data.report as AbJudgeReport;
      report.recommendation=contract?planning?.original:undefined;
      report.confirmedAt=at;
      const metrics = {
        a: computeSideMetrics(exp.responseA, exp.durationMsA),
        b: computeSideMetrics(exp.responseB, exp.durationMsB),
      };
      const advice = buildAdvice({
        variable: exp.spec.a.variable,
        report,
        a: { usage: exp.responseA.usage, durationMs: exp.durationMsA, error: exp.responseA.error },
        b: { usage: exp.responseB.usage, durationMs: exp.durationMsB, error: exp.responseB.error },
        metrics,
        run: exp.run,
      });
      // 评审结论与建议存进实验卡本身，随会话保存
      updateSession(
        sessionId,
        (s) => ({
          ...s,
          compareExperiments: (s.compareExperiments || []).map((e) => (e.id === expId ? { ...e,pastReviews:e.judge?[...(e.pastReviews??[]),e.judge]:e.pastReviews, judge: report, advice:report.unranked?undefined:advice } : e)),
        }),
        false
      );
    } catch (err) {
      if (!ac.signal.aborted) {
        setJudgeErrors((prev) => ({ ...prev, [expId]: err instanceof Error ? err.message : '评审失败' }));
      }
    } finally {
      judgeAbortRef.current.delete(expId);
      setJudgingIds((prev) => {
        const next = new Set(prev);
        next.delete(expId);
        return next;
      });
    }
  };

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

  const handleOpenDesktopTab = useCallback(
    (
      desktopId: string,
      opts?: { params?: Record<string, string | number | boolean>; sourceDesktop?: DesktopSummary }
    ) => {
      setSidebarMode('desktop');
      setActiveDesktopTabId(desktopId);
      setLastRuntimeDesktopId(desktopId);
      try {
        localStorage.setItem('agentpod_last_runtime_desktop', desktopId);
      } catch {
        // 隐私模式下忽略
      }
      setOpenDesktopTabs((prev) => {
        const existing = prev.find((t) => getDesktopTabKey(t) === desktopId);
        if (existing) {
          return prev.map((t) =>
            getDesktopTabKey(t) === desktopId
              ? {
                  ...t,
                  ...(opts?.params
                    ? { params: opts.params, paramsRevision: (t.paramsRevision ?? 0) + 1 }
                    : {}),
                  ...(opts?.sourceDesktop
                    ? {
                        sourceDesktopId: opts.sourceDesktop.id,
                        sourceDesktopName: opts.sourceDesktop.name,
                      }
                    : {}),
                }
              : t
          );
        }
        return [
          ...prev,
          {
            desktopId,
            tabId: desktopId,
            kind: 'desktop',
            params: opts?.params,
            sourceDesktopId: opts?.sourceDesktop?.id,
            sourceDesktopName: opts?.sourceDesktop?.name,
            paramsRevision: opts?.params ? 1 : 0,
          },
        ];
      });
      void loadDesktopDetail(desktopId);
    },
    [loadDesktopDetail]
  );

  const handleOpenDesignSessionTab = useCallback(
    (sessionId: string) => {
      const target = sessions.find((s) => s.id === sessionId);
      const tabKey = `design:${sessionId}`;
      setSidebarMode('desktop');
      setActiveDesktopTabId(tabKey);
      setOpenDesktopTabs((prev) => {
        if (prev.some((t) => getDesktopTabKey(t) === tabKey)) return prev;
        return [
          ...prev,
          {
            desktopId: target?.desktopId || '',
            tabId: tabKey,
            kind: 'design',
            designSessionId: sessionId,
          },
        ];
      });
      const targetDeskId = target?.desktopDesignConfig?.targetDesktopId;
      if (targetDeskId) {
        void loadDesktopDetail(targetDeskId);
      }
    },
    [sessions, loadDesktopDetail]
  );

  const handleSelectWorkspaceTab = useCallback(
    (tabKey: string) => {
      setSidebarMode('desktop');
      setActiveDesktopTabId(tabKey);
      const tab = openDesktopTabs.find((t) => getDesktopTabKey(t) === tabKey);
      if (tab && tab.kind !== 'design' && tab.desktopId) {
        void loadDesktopDetail(tab.desktopId);
      }
    },
    [openDesktopTabs, loadDesktopDetail]
  );

  const handleCloseDesktopTab = useCallback((tabKey: string) => {
    setOpenDesktopTabs((prev) => {
      const idx = prev.findIndex((t) => getDesktopTabKey(t) === tabKey);
      const next = prev.filter((t) => getDesktopTabKey(t) !== tabKey);
      setActiveDesktopTabId((cur) => {
        if (cur !== tabKey) return cur;
        if (next.length === 0) return null;
        return getDesktopTabKey(next[Math.min(idx, next.length - 1)]);
      });
      return next;
    });
  }, []);

  const handleDesktopMutated = useCallback((updated: OperationsDesktop, nextArchivedCount?: number) => {
    setDesktopDetails((prev) => ({ ...prev, [updated.id]: updated }));
    if (typeof nextArchivedCount === 'number') {
      setArchivedDesktopCount(nextArchivedCount);
    }
    if (updated.archived) {
      setDesktops((prev) => prev.filter((d) => d.id !== updated.id));
      return;
    }
    const active = updated.versions.find((v) => v.id === updated.activeVersionId) ?? null;
    const manifest = active?.manifest;
    const summary: DesktopSummary = {
      id: updated.id,
      name: updated.name,
      description: updated.description,
      category: updated.category,
      pinned: updated.pinned,
      builtInSample: updated.builtInSample,
      archived: false,
      activeVersionId: updated.activeVersionId,
      activeVersionNumber: active?.versionNumber ?? null,
      activeVersionStarred: Boolean(active?.starred),
      hasWriteOps: Boolean(manifest?.operations.some((o) => o.access === 'write')),
      worldIds: manifest?.worldIds ?? [],
      intents: manifest?.intents ?? [],
      acceptsParams: manifest?.acceptsParams ?? [],
      versionCount: updated.versions.length,
      updatedAt: updated.updatedAt,
    };
    setDesktops((prev) => {
      const exists = prev.some((d) => d.id === updated.id);
      return exists ? prev.map((d) => (d.id === updated.id ? summary : d)) : [summary, ...prev];
    });
  }, []);

  const handleTogglePinDesktop = async (desktopId: string) => {
    const target = desktops.find((d) => d.id === desktopId);
    if (!target) return;
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: !target.pinned }),
      });
      const data = await res.json();
      if (res.ok && data.desktop) handleDesktopMutated(data.desktop as OperationsDesktop);
    } catch {
      // Ignore
    }
  };

  const handleArchiveDesktop = async (desktopId: string) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}/archive`, {
      method: 'POST',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '归档桌面失败');
    if (typeof data.archivedCount === 'number') {
      setArchivedDesktopCount(data.archivedCount);
    } else {
      setArchivedDesktopCount((n) => n + 1);
    }
    setDesktops((prev) => prev.filter((d) => d.id !== desktopId));
    setDesktopDetails((prev) => {
      const next = { ...prev };
      delete next[desktopId];
      return next;
    });
    handleCloseDesktopTab(desktopId);
  };

  const handleRestoreArchivedDesktop = async (desktopId: string, openAfterRestore: boolean) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}/restore`, {
      method: 'POST',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.desktop) throw new Error(data.error || '恢复桌面失败');
    handleDesktopMutated(
      data.desktop as OperationsDesktop,
      typeof data.archivedCount === 'number' ? data.archivedCount : undefined,
    );
    if (openAfterRestore) {
      handleOpenDesktopTab((data.desktop as OperationsDesktop).id);
    }
  };

  const handleDeleteDesktop = async (desktopId: string) => {
    const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '删除桌面失败');
    if (typeof data.archivedCount === 'number') {
      setArchivedDesktopCount(data.archivedCount);
    }
    setDesktops((prev) => prev.filter((d) => d.id !== desktopId));
    setDesktopDetails((prev) => {
      const next = { ...prev };
      delete next[desktopId];
      return next;
    });
    handleCloseDesktopTab(desktopId);
  };

  const createDesktopSessionFor = (desktop: OperationsDesktop): ChatSession => {
    const sess = createEmptySession(`${desktop.name} · 专属会话`, {
      scope: 'desktop',
      desktopId: desktop.id,
    });
    setSessions((prev) => [sess, ...prev]);
    setActiveDesktopSessionMap((prev) => ({ ...prev, [desktop.id]: sess.id }));
    return sess;
  };

  const handleStartDesignSession = (targetDesktop?: OperationsDesktop, initialRequest?: string) => {
    const config: DesktopDesignConfig = targetDesktop
      ? { initialRequest, targetDesktopId: targetDesktop.id, targetDesktopName: targetDesktop.name }
      : {};

    const sess: ChatSession = {
      ...createEmptySession(targetDesktop ? `重设计 · ${targetDesktop.name}` : 'G-UI 新建桌面设计', {
        scope: 'desktop',
        desktopId: targetDesktop?.id,
      }),
      mode: 'desktop_design',
      desktopDesignConfig: config,
      desktopDesignRounds: [],
      desktopDesignTurns: [],
      desktopDesignSpecRevision: 0,
    };
    const tabKey = `design:${sess.id}`;
    setSessions((prev) => [sess, ...prev]);
    setSidebarMode('desktop');
    setActiveDesktopTabId(tabKey);
    setOpenDesktopTabs((prev) => [
      ...prev,
      {
        desktopId: targetDesktop?.id || '',
        tabId: tabKey,
        kind: 'design',
        designSessionId: sess.id,
      },
    ]);
    if (targetDesktop) {
      setDesktopDetails((prev) => ({ ...prev, [targetDesktop.id]: targetDesktop }));
    }
  };

  const handleUpdateDesignConfig = (sessionId: string, next: DesktopDesignConfig) => {
    updateSession(
      sessionId,
      (s) => ({
        ...s,
        desktopDesignConfig: next,
      }),
      false
    );
  };

  /**
   * 按规格生成一版（由对话里「可生成」卡片触发）。规格由服务端重新判定，未就绪会返回 409；
   * 同一时间只允许一个生成。
   */
  const handleRunDesignRound = async (sessionId: string, spec: DesktopDesignSpec) => {
    const sess = sessions.find((s) => s.id === sessionId);
    if (!sess) return;
    if ((sess.desktopDesignRounds ?? []).some((r) => r.status === 'streaming')) return;
    const prompt = spec.goal;
    const config: DesktopDesignConfig = sess.desktopDesignConfig ?? {};
    // 设计模型取全局设置（桌面设计模型，未指定时跟随复杂任务模型），不在设计会话里单独选
    const endpoint = desktopDesignEndpoint(settings);
    const existingRounds = sess.desktopDesignRounds ?? [];

    let baseVersion: { name: string; description?: string; html: string; manifest: OperationsDesktop['versions'][number]['manifest'] } | undefined;
    let baseLabel: string | undefined;

    if (config.baseRoundId) {
      const baseIdx = existingRounds.findIndex(
        (r) => r.id === config.baseRoundId && r.status === 'done' && r.candidate
      );
      if (baseIdx >= 0) {
        const picked = existingRounds[baseIdx];
        if (picked.candidate) {
          baseVersion = {
            name: picked.candidate.name,
            description: picked.candidate.description,
            html: picked.candidate.html,
            manifest: picked.candidate.manifest,
          };
          baseLabel = versionLabel(picked.versionNumber);
        }
      }
    } else if (config.targetDesktopName) {
      baseLabel = `${config.targetDesktopName}（当前版）`;
    }

    const roundId = `dr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    // 版本号：新桌面从 v1 起；重设计接着目标桌面已有的版本号往后排；失败的版本不占号
    const targetDetail = config.targetDesktopId ? desktopDetails[config.targetDesktopId] : undefined;
    const baseMaxVersion = targetDetail ? Math.max(0, ...targetDetail.versions.map((v) => v.versionNumber)) : 0;
    const newRound: DesktopDesignRound = {
      baseActiveVersionId: targetDetail?.activeVersionId,
      id: roundId,
      createdAt: new Date().toISOString(),
      prompt,
      versionNumber: nextVersionNumber(baseMaxVersion, existingRounds),
      spec,
      specRevision: sess.desktopDesignSpecRevision ?? 0,
      baseLabel,
      model: {
        provider: endpoint.provider,
        modelId: endpoint.modelId,
        thinking: endpoint.thinking === 'max' ? 'max' : 'high',
      },
      status: 'streaming',
      liveStatus: '正在准备读取外部世界与设计上下文…',
      traces: [],
    };

    updateSession(sessionId, (s) => ({
      ...s,
      desktopDesignRounds: [...(s.desktopDesignRounds ?? []), newRound],
    }));

    const ac = new AbortController();
    beginStream(sessionId, ac);
    const t0 = Date.now();
    let usage: TokenUsage | undefined;
    let modelCalls = 1;
    try {
      const res = await fetch('/api/desktops/design-preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        signal: ac.signal,
        body: JSON.stringify({
          stream: true,
          prompt,
          spec,
          endpoint,
          docIds: sess.documents.map((d) => d.docId),
          targetDesktopId: config.targetDesktopId,
          baseVersion,
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        usage = data.usage;
        modelCalls = data.modelCalls ?? 1;
        throw new Error(data.error || `G-UI 生成失败 (${res.status})`);
      }

      let candidate: DesktopDesignRoundCandidate | undefined;
      let durationMs = Date.now() - t0;

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        const handleSsePayload = (ev: DesktopDesignStreamEvent) => {
          if (ev.type === 'trace') {
            updateSession(
              sessionId,
              (s) => ({
                ...s,
                desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) => {
                  if (r.id !== roundId) return r;
                  const existingTraces = r.traces ?? [];
                  const idx = existingTraces.findIndex((t) => t.id === ev.item.id);
                  const mergedItem: ChatTraceItem =
                    idx >= 0
                      ? {
                          ...existingTraces[idx],
                          ...ev.item,
                          startedAt: ev.item.startedAt ?? existingTraces[idx].startedAt,
                        }
                      : ev.item;
                  const nextTraces =
                    idx >= 0
                      ? existingTraces.map((t, i) => (i === idx ? mergedItem : t))
                      : [...existingTraces, mergedItem];
                  return {
                    ...r,
                    liveStatus:
                      mergedItem.status === 'running' ? mergedItem.label : r.liveStatus,
                    traces: nextTraces,
                  };
                }),
              }),
              false
            );
          } else if (ev.type === 'plan') {
            // 设计思路先于页面到达：立刻写进本轮，界面马上能看到
            updateSession(
              sessionId,
              (s) => ({
                ...s,
                desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
                  r.id === roundId ? { ...r, plan: ev.plan } : r,
                ),
              }),
              false
            );
          } else if (ev.type === 'done') {
            candidate = ev.candidate;
            usage = ev.usage;
            modelCalls = ev.modelCalls ?? 1;
            if (typeof ev.durationMs === 'number') durationMs = ev.durationMs;
          } else if (ev.type === 'error') {
            usage = ev.usage;
            modelCalls = ev.modelCalls ?? 1;
            throw new Error(ev.error || '生成工作桌面原型失败');
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            for (const line of frame.split(/\r?\n/)) {
              if (!line.startsWith('data:')) continue;
              const raw = line.slice(5).trim();
              if (!raw) continue;
              handleSsePayload(JSON.parse(raw) as DesktopDesignStreamEvent);
            }
          }
        }
        if (buffer.trim()) {
          for (const line of buffer.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw) continue;
            handleSsePayload(JSON.parse(raw) as DesktopDesignStreamEvent);
          }
        }
      } else {
        const data = await res.json().catch(() => ({}));
        if (!data.candidate) {
          throw new Error(data.error || '未返回有效桌面原型');
        }
        candidate = data.candidate as DesktopDesignRoundCandidate;
        usage = data.usage as TokenUsage | undefined;
        modelCalls = data.modelCalls ?? 1;
        if (typeof data.durationMs === 'number') durationMs = data.durationMs;
      }

      if (!candidate) {
        throw new Error('未获得有效桌面原型结果');
      }
      const finalCandidate = candidate;

      updateSession(sessionId, (s) => {
        const shouldAutoRename =
          (s.desktopDesignRounds?.length ?? 0) === 1 &&
          !s.titleAutoGenerated &&
          !s.desktopDesignConfig?.targetDesktopId;
        return {
          ...s,
          title: shouldAutoRename ? finalCandidate.name || s.title : s.title,
          desktopDesignConfig: {
            ...(s.desktopDesignConfig ?? config),
            baseRoundId: roundId,
          },
          desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
            r.id === roundId
              ? {
                  ...r,
                  status: 'done',
                  liveStatus: undefined,
                  candidate: finalCandidate,
                  usage,
                  durationMs,
                  traces: (r.traces ?? []).map((t) =>
                    t.status === 'running'
                      ? {
                          ...t,
                          status: 'done' as const,
                          ok: true,
                          durationMs: t.startedAt ? Date.now() - t.startedAt : t.durationMs,
                        }
                      : t
                  ),
                }
              : r
          ),
        };
      });
    } catch (err) {
      const errMsg = ac.signal.aborted
        ? '已中止本轮生成'
        : err instanceof Error
          ? err.message
          : '生成工作桌面原型失败';
      updateSession(sessionId, (s) => ({
        ...s,
        desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
          r.id === roundId
            ? {
                ...r,
                status: 'error',
                liveStatus: undefined,
                error: errMsg,
                traces: (r.traces ?? []).map((t) =>
                  t.status === 'running'
                    ? {
                        ...t,
                        status: 'error' as const,
                        ok: false,
                        detail: errMsg,
                        durationMs: t.startedAt ? Date.now() - t.startedAt : t.durationMs,
                      }
                    : t
                ),
              }
            : r
        ),
      }));
    } finally {
      recordUsageIntoStats(sessionId, usage, [
        {
          provider: endpoint.provider,
          modelId: endpoint.modelId,
          tier: 'escalation',
          promptTokens: usage?.promptTokens ?? 0,
          completionTokens: usage?.completionTokens ?? 0,
          totalTokens: usage?.totalTokens ?? 0,
          calls: modelCalls,
        },
      ]);
      endStream(sessionId, ac);
    }
  };

  /** 失败的版本按它自己的规格重新生成（服务端仍会重新判定规格） */
  const handleRegenerateDesignRound = (sessionId: string, round: DesktopDesignRound) => {
    if (!round.spec?.reviewId) return;
    const current = sessions.find(s => s.id === sessionId);
    if (designTurnPendingRef.current.has(sessionId) || current?.desktopDesignTurns?.at(-1)?.readiness?.scope !== round.spec.reviewId) {
      setBannerError('请重新核对最新的数据范围后生成');
      return;
    }
    void handleRunDesignRound(sessionId, round.spec);
  };

  /**
   * 设计会话提交一条发言：只更新规格、回复用户，不生成页面。
   * 响应里的 readiness 由服务端判定，是「可生成」卡片的唯一依据；本函数不自己推断。
   */
  const handleSubmitDesignMessage = async (sessionId: string, text: string) => {
    const sess = sessions.find((s) => s.id === sessionId);
    const content = text.trim();
    if (!sess || !content) return;
    if (designTurnPendingRef.current.has(sessionId)) return;
    designTurnPendingRef.current.add(sessionId);
    setDesignTurnPendingIds((prev) => [...prev, sessionId]);

    const makeTurnId = () => `dt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const existingTurns = sess.desktopDesignTurns ?? [];
    const userTurn: DesktopDesignTurn = { id: makeTurnId(), createdAt: new Date().toISOString(), role: 'user', text: content };
    const isDefaultTitle = sess.title === 'G-UI 新建桌面设计' || sess.title.startsWith('重设计 · ');
    const nextTitle =
      existingTurns.length === 0 && (sess.desktopDesignRounds?.length ?? 0) === 0 && isDefaultTitle && !sess.titleAutoGenerated
        ? content.replace(/\s+/g, ' ').slice(0, 18) || sess.title
        : sess.title;
    updateSession(sessionId, (s) => ({
      ...s,
      title: nextTitle,
      desktopDesignTurns: [...(s.desktopDesignTurns ?? []), userTurn],
    }));

    const endpoint = desktopDesignEndpoint(settings);
    try {
      const res = await fetch('/api/desktops/design-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: turnsToModelMessages([...existingTurns, userTurn]),
          planningFeedback: existingTurns.at(-1)?.readiness?.planningFeedback,
          spec: sess.desktopDesignSpec,
          specRevision: sess.desktopDesignSpecRevision ?? 0,
          endpoint,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.spec || !data.readiness || typeof data.reply !== 'string') {
        throw new Error(data.error || `规格对话失败 (${res.status})`);
      }
      const assistantTurn: DesktopDesignTurn = {
        id: makeTurnId(),
        createdAt: new Date().toISOString(),
        role: 'assistant',
        text: data.reply,
        spec: data.spec as DesktopDesignSpec,
        readiness: data.readiness,
        specRevision: typeof data.specRevision === 'number' ? data.specRevision : 0,
      };
      // A late planning response must not overwrite a newer design or a reset session.
      updateSession(sessionId, (s) => s.desktopDesignTurns?.at(-1)?.id !== userTurn.id ||
        s.desktopDesignSpecRevision !== sess.desktopDesignSpecRevision ? s : ({
        ...s,
        desktopDesignTurns: [...(s.desktopDesignTurns ?? []), assistantTurn],
        desktopDesignSpec: assistantTurn.spec,
        desktopDesignSpecRevision: assistantTurn.specRevision,
      }));
      recordUsageIntoStats(sessionId, data.usage as TokenUsage | undefined, data.usageBreakdown);
    } catch (err) {
      const errTurn: DesktopDesignTurn = {
        id: makeTurnId(),
        createdAt: new Date().toISOString(),
        role: 'assistant',
        text: `这一步没有成功：${err instanceof Error ? err.message : '规格对话失败'}。可以再发一次。`,
        isError: true,
      };
      updateSession(sessionId, (s) => ({ ...s, desktopDesignTurns: [...(s.desktopDesignTurns ?? []), errTurn] }));
    } finally {
      designTurnPendingRef.current.delete(sessionId);
      setDesignTurnPendingIds((prev) => prev.filter((id) => id !== sessionId));
    }
  };

  const handleAbortDesignRound = (sessionId: string) => {
    const controllers = abortControllersRef.current.get(sessionId);
    controllers?.forEach((c) => c.abort());
  };

  const handleSolidifyDesignRound = async (
    sessionId: string,
    round: DesktopDesignRound,
    opts: DesktopSolidifyOptions
  ) => {
    const sess = sessions.find((s) => s.id === sessionId);
    const candidate = round.candidate;
    if (!sess || !candidate) return;
    const targetDesktopId = sess.desktopDesignConfig?.targetDesktopId;
    // 更新已有桌面保持原名；新建桌面用固化确认弹窗里确认过的名称（缺省为模型起的名字）
    const name = targetDesktopId
      ? sess.desktopDesignConfig?.targetDesktopName?.trim() || candidate.name
      : opts.name?.trim() || candidate.name;

    const res = await fetch('/api/desktops/solidify-round', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetDesktopId,
        baseActiveVersionId: round.baseActiveVersionId,
        activationKey: round.id,
        name,
        description: candidate.description,
        category: candidate.category,
        prompt: round.prompt,
        spec: round.spec,
        summary: candidate.summary,
        html: candidate.html,
        manifest: candidate.manifest,
        previousBehavior: opts.previousBehavior,
        previewEvidence: opts.previewEvidence,
        versionNumber: round.versionNumber,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.desktop || !data.version) {
      throw new Error(data.error || '固化失败');
    }
    const createdOrUpdated = data.desktop as OperationsDesktop;
    const solidifiedVersion = data.version as OperationsDesktop['versions'][number];
    handleDesktopMutated(
      createdOrUpdated,
      typeof data.archivedCount === 'number' ? data.archivedCount : undefined
    );

    updateSession(sessionId, (s) => ({
      ...s,
      desktopId: createdOrUpdated.id,
      desktopDesignConfig: {
        ...(s.desktopDesignConfig ?? {}),
        targetDesktopId: createdOrUpdated.id,
        targetDesktopName: createdOrUpdated.name,
      },
      desktopDesignRounds: (s.desktopDesignRounds ?? []).map((r) =>
        r.id === round.id
          ? {
              ...r,
              solidified: {
                desktopId: createdOrUpdated.id,
                desktopName: createdOrUpdated.name,
                versionId: solidifiedVersion.id,
                versionNumber: solidifiedVersion.versionNumber,
                solidifiedAt: solidifiedVersion.solidifiedAt || new Date().toISOString(),
              },
            }
          : r
      ),
    }));
  };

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
