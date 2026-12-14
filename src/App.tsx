import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  ArrowRight,
  Blocks,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  Compass,
  Gavel,
  CornerDownLeft,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  Layers,
  Lightbulb,
  Loader2,
  Minimize2,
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
import {
  A2UIComponentGroup,
  InlineVisualCodeBlock,
  LinkedFilterBanner,
  SurfaceLinkProvider,
} from './components/A2UISurfaceRenderer';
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
import { AbJudgeModal } from './components/AbJudgeModal';
import { ContextDrawer, DEFAULT_CONTEXT_CONFIG } from './components/ContextDrawer';
import {
  type SettingsModalTab,
  UnifiedSettingsModal,
} from './components/UnifiedSettingsModal';
import { UserProfileModal } from './components/UserProfileModal';
import { DesktopWorkspace } from './components/DesktopWorkspace';
import { DesktopArchiveModal } from './components/DesktopArchiveModal';
import { DesktopRemoveModal } from './components/DesktopRemoveModal';
import { ExecutionTraceAccordion } from './components/ExecutionTraceAccordion';
import {
  getDesktopTabKey,
  type DesktopDesignConfig,
  type DesktopDesignRound,
  type DesktopDesignRoundCandidate,
  type DesktopDesignStreamEvent,
  type DesktopDesignTurn,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopTabState,
  type OperationsDesktop,
} from './shared/desktopTypes';
import {
  backfillVersionNumbers,
  nextVersionNumber,
  turnsToModelMessages,
  versionLabel,
} from './shared/desktopConversation';
import type { DesktopDesignSpec } from './shared/desktopSpec';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type A2UIComponent,
  type AbJudgeReport,
  type RunInfo,
  type ChatAttachmentChip,
  type ChatFontSize,
  type ChatMessage,
  type ChatSession,
  type ChatTraceItem,
  type GapTraceInfo,
  type CognitionSnapshot,
  type CompareExperiment,
  type CompareTurnPair,
  type CompareVariable,
  COMPARE_VARIABLE_LABEL,
  type ConflictPolicy,
  type DagWorkflowDefinition,
  type ExecutionState,
  type GatewaySettings,
  type GlobalUsageStats,
  type IntentKind,
  type KeyConnectionStatus,
  type ModelTokenRecord,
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

function toCompletedTraceLabel(label: string, ok = true): string {
  const suffix = ok ? '已完成' : '失败';
  let clean = label.trim();
  if (!clean) return ok ? '执行已完成' : '执行失败';
  if (
    clean.endsWith('已完成') ||
    clean.includes('已完成（') ||
    clean.includes('已完成：') ||
    clean.endsWith('失败') ||
    clean.includes('失败（') ||
    clean.includes('失败：')
  ) {
    return clean;
  }
  clean = clean.replace(/^正在/, '');
  const modelParenMatch = clean.match(/^(.*?)(（[^）]+）)$/);
  if (modelParenMatch) {
    return `${modelParenMatch[1].trim()}${suffix}${modelParenMatch[2]}`;
  }
  const colonIdx = clean.indexOf('：');
  if (colonIdx > 0 && colonIdx < 24) {
    return `${clean.slice(0, colonIdx)}${suffix}${clean.slice(colonIdx)}`;
  }
  return `${clean}${suffix}`;
}

const INTENT_LABELS: Record<IntentKind, string> = {
  excel_sql_analysis: 'Excel SQL 数据分析',
  document_qa: '多文档上下文精读',
  news_search: '实时新闻检索',
  artifact_creation: '文档与网页产物生成',
  session_summary: '历史会话总结',
  general_qa: '通用智能问答',
  custom_skill: '自定义技能工作流',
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

const EMPTY_COGNITION_SNAPSHOT: CognitionSnapshot = {
  memories: [],
  soul: {
    identity: '',
    principles: [],
    boundaries: [],
    updatedAt: '',
  },
  proposals: [],
  tasteRules: [],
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
          messages: (s.messages || []).map((m) => ({ ...m, isStreaming: false })),
          comparePairs: s.comparePairs?.map((p) => ({
            ...p,
            responseA: { ...p.responseA, isStreaming: false },
            responseB: { ...p.responseB, isStreaming: false },
          })),
          compareExperiments: s.compareExperiments?.map((e) => ({
            ...e,
            responseA: { ...e.responseA, isStreaming: false },
            responseB: { ...e.responseB, isStreaming: false },
          })),
          desktopDesignRounds: backfillVersionNumbers(
            s.desktopDesignRounds?.map((r) =>
              r.status === 'streaming'
                ? { ...r, status: 'error' as const, error: r.error || '页面刷新中断，请重新生成' }
                : r
            ),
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
          <div className="text-slate-400">已记在本机，可在 设置 → 外部世界 → 缺口 查看、导出。不会自动发给任何人。</div>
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
      collapsedLabel="查看路由与工具"
      expandedLabel="收起过程"
    />
  );
}

function getBaseMarkdownComponents(fontSize: ChatFontSize) {
  const scale = CHAT_FONT_SCALE[fontSize];
  return {
    h1: ({ children }: { children?: React.ReactNode }) => (
      <h3 className={`${scale.h1} font-semibold text-slate-900 mt-3 mb-1.5`}>{children}</h3>
    ),
    h2: ({ children }: { children?: React.ReactNode }) => (
      <h4 className={`${scale.h2} font-semibold text-slate-900 mt-2.5 mb-1`}>{children}</h4>
    ),
    h3: ({ children }: { children?: React.ReactNode }) => (
      <h5 className={`${scale.h3} font-semibold text-slate-800 mt-2 mb-1`}>{children}</h5>
    ),
    p: ({ children }: { children?: React.ReactNode }) => (
      <p className="leading-relaxed">{children}</p>
    ),
    ul: ({ children }: { children?: React.ReactNode }) => (
      <ul className="list-disc pl-5 space-y-1 text-slate-700">{children}</ul>
    ),
    ol: ({ children }: { children?: React.ReactNode }) => (
      <ol className="list-decimal pl-5 space-y-1 text-slate-700">{children}</ol>
    ),
    strong: ({ children }: { children?: React.ReactNode }) => (
      <strong className="font-semibold text-slate-900">{children}</strong>
    ),
    code: ({ children }: { children?: React.ReactNode }) => (
      <code className={`px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-mono ${scale.code}`}>
        {children}
      </code>
    ),
    table: ({ children }: { children?: React.ReactNode }) => (
      <div className="overflow-x-auto my-2 rounded-lg border border-slate-200">
        <table className={`w-full ${scale.table} text-left border-collapse`}>{children}</table>
      </div>
    ),
    th: ({ children }: { children?: React.ReactNode }) => (
      <th className="px-3 py-2 bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
        {children}
      </th>
    ),
    td: ({ children }: { children?: React.ReactNode }) => (
      <td className="px-3 py-2 border-b border-slate-100 text-slate-700 tabular-nums">
        {children}
      </td>
    ),
  };
}

const INLINE_VISUAL_LANGS = new Set([
  'chart',
  'chart-json',
  'kpi',
  'metrics',
  'a2ui',
  'table',
  'insight',
  'mermaid',
  'composite',
  'dashboard',
  'json',
]);

function looksLikeInlineVisualJson(rawCode: string): boolean {
  const t = rawCode.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return false;
  return (
    /"(?:chartType|dataJson|rowsJson|components|items|linkField|summary)"\s*:/.test(t) ||
    /"kind"\s*:\s*"(?:chart|table|metric_grid|insight|composite)"/.test(t)
  );
}

function SuggestionDropdownButton({
  suggestions,
  disabled,
  onSelect,
}: {
  suggestions: string[];
  disabled: boolean;
  onSelect: (suggestion: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (suggestions.length === 0) return null;

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        title="查看推荐追问建议"
        aria-label="推荐追问建议"
        aria-expanded={open}
        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs transition-colors disabled:opacity-50 ${
          open
            ? 'border-blue-300 bg-blue-50/70 text-blue-700'
            : 'border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50'
        }`}
      >
        <Lightbulb className="w-3.5 h-3.5" strokeWidth={1.5} />
        <ChevronDown
          className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`}
          strokeWidth={1.5}
        />
      </button>

      {open && (
        <div className="absolute left-0 bottom-full mb-1.5 z-30 w-[min(380px,82vw)] rounded-xl border border-slate-200 bg-white shadow-lg p-1.5 space-y-1">
          <div className="px-2.5 py-1 text-[11px] font-medium text-slate-400">
            推荐下一步追问
          </div>
          {suggestions.map((sug, idx) => (
            <button
              key={idx}
              type="button"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onSelect(sug);
              }}
              className="w-full group flex items-start justify-between gap-2.5 text-left px-2.5 py-2 rounded-lg hover:bg-blue-50/70 text-xs text-slate-700 hover:text-slate-900 transition-colors"
            >
              <span className="leading-relaxed">{sug}</span>
              <CornerDownLeft
                className="w-3.5 h-3.5 text-slate-300 group-hover:text-blue-600 shrink-0 mt-0.5"
                strokeWidth={1.5}
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function buildMarkdownComponents(isStreaming: boolean, fontSize: ChatFontSize) {
  const base = getBaseMarkdownComponents(fontSize);
  const scale = CHAT_FONT_SCALE[fontSize];
  return {
    ...base,
    pre: ({ children }: { children?: React.ReactNode }) => {
      const childArray = React.Children.toArray(children);
      const firstChild = childArray[0];
      if (React.isValidElement(firstChild)) {
        const props = firstChild.props as { className?: string; children?: React.ReactNode };
        const className = props.className || '';
        const match = /language-([a-zA-Z0-9_-]+)/.exec(className);
        const lang = match?.[1]?.toLowerCase();
        const rawCode = Array.isArray(props.children)
          ? props.children.join('')
          : String(props.children ?? '');
        const cleanCode = rawCode.replace(/\n$/, '');

        if ((lang && INLINE_VISUAL_LANGS.has(lang)) || (!lang && looksLikeInlineVisualJson(cleanCode))) {
          return (
            <InlineVisualCodeBlock
              lang={lang || 'json'}
              code={cleanCode}
              isStreaming={isStreaming}
            />
          );
        }
      }
      return (
        <pre className={`my-2 p-3 rounded-lg border border-slate-200 bg-slate-50 font-mono ${scale.code} text-slate-800 overflow-x-auto`}>
          {children}
        </pre>
      );
    },
  };
}

function InlineMessageBody({
  message,
  fontSize,
  onDrillDown,
}: {
  message: ChatMessage;
  fontSize: ChatFontSize;
  onDrillDown: (prompt: string) => void;
}) {
  const markdownComponents = React.useMemo(
    () => buildMarkdownComponents(Boolean(message.isStreaming), fontSize),
    [message.isStreaming, fontSize]
  );
  const scale = CHAT_FONT_SCALE[fontSize];
  const allComponents: A2UIComponent[] = (message.surfaces || []).flatMap(
    (s) => s.components
  );
  const compById = new Map<string, A2UIComponent>(
    allComponents.map((c) => [c.id, c])
  );
  const anchoredIds = new Set<string>();

  const content = message.content || '';
  const anchorRegex = /\[\[([a-zA-Z0-9_\-]+)\]\]/g;

  const segments: Array<
    | { type: 'markdown'; text: string }
    | { type: 'components'; components: A2UIComponent[] }
  > = [];

  if (content) {
    const lines = content.split('\n');
    let textBuffer: string[] = [];

    const flushText = () => {
      const joined = textBuffer.join('\n').trim();
      if (joined) segments.push({ type: 'markdown', text: joined });
      textBuffer = [];
    };

    for (const line of lines) {
      const matches = [...line.matchAll(anchorRegex)];
      const stripped = line.replace(anchorRegex, '').trim();

      if (matches.length > 0 && stripped === '') {
        flushText();
        const lineComps: A2UIComponent[] = [];
        for (const m of matches) {
          const comp = compById.get(m[1]);
          if (comp && !anchoredIds.has(comp.id)) {
            anchoredIds.add(comp.id);
            lineComps.push(comp);
          }
        }
        if (lineComps.length > 0) {
          segments.push({ type: 'components', components: lineComps });
        }
      } else if (matches.length > 0) {
        const cleanedLine = line.replace(anchorRegex, '').trim();
        if (cleanedLine) textBuffer.push(cleanedLine);
        flushText();
        const lineComps: A2UIComponent[] = [];
        for (const m of matches) {
          const comp = compById.get(m[1]);
          if (comp && !anchoredIds.has(comp.id)) {
            anchoredIds.add(comp.id);
            lineComps.push(comp);
          }
        }
        if (lineComps.length > 0) {
          segments.push({ type: 'components', components: lineComps });
        }
      } else {
        textBuffer.push(line);
      }
    }
    flushText();
  }

  const unanchoredComponents = allComponents.filter((c) => !anchoredIds.has(c.id));

  return (
    <SurfaceLinkProvider onDrillDown={onDrillDown}>
      <div className="space-y-3">
        <LinkedFilterBanner />

        {unanchoredComponents.length > 0 && (
          <A2UIComponentGroup components={unanchoredComponents} />
        )}

        {segments.map((seg, idx) =>
          seg.type === 'components' ? (
            <A2UIComponentGroup
              key={`seg_comp_${idx}`}
              components={seg.components}
              forceTwoCol={seg.components.length >= 2}
            />
          ) : (
            <div
              key={`seg_md_${idx}`}
              className={`${scale.body} text-slate-800 leading-relaxed space-y-2`}
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {seg.text}
              </ReactMarkdown>
            </div>
          )
        )}
      </div>
    </SurfaceLinkProvider>
  );
}

function AssistantMessageView({
  message,
  fontSize,
  isStreaming,
  fallbackModelId,
  previousUserPrompt,
  onDrillDown,
  onOpenSkillsSettings,
  onOpenDagSettings,
  onOpenCognitionSettings,
  onExtractMemory,
  onTaskAction,
}: {
  message: ChatMessage;
  fontSize: ChatFontSize;
  isStreaming: boolean;
  fallbackModelId: string;
  previousUserPrompt?: string;
  onTaskAction?: (message: ChatMessage, action: 'cancel' | 'approve' | 'reject' | 'retry') => void;
  onDrillDown: (prompt: string) => void;
  onOpenSkillsSettings: () => void;
  onOpenDagSettings: () => void;
  onOpenCognitionSettings: () => void;
  onExtractMemory?: (
    userPrompt: string,
    assistantReply: string
  ) => Promise<{ createdCount: number; disputedCount: number; skippedCount: number; message: string }>;
}) {
  const [extractingMemory, setExtractingMemory] = useState(false);
  const [extractResultText, setExtractResultText] = useState<string | null>(null);

  const handleExtractClick = async () => {
    if (!onExtractMemory || !previousUserPrompt || !message.content || extractingMemory) return;
    setExtractingMemory(true);
    setExtractResultText(null);
    try {
      const res = await onExtractMemory(previousUserPrompt, message.content);
      setExtractResultText(res.message);
    } catch (err) {
      setExtractResultText(err instanceof Error ? err.message : '提炼记忆失败');
    } finally {
      setExtractingMemory(false);
    }
  };

  const canExtract =
    !message.isStreaming &&
    Boolean(message.content.trim()) &&
    Boolean(previousUserPrompt?.trim()) &&
    Boolean(onExtractMemory);

  return (
    <div>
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
            {message.taskState === 'failed' && message.taskDetail ? `：${message.taskDetail}` : ''}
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

      <InlineMessageBody
        message={message}
        fontSize={fontSize}
        onDrillDown={onDrillDown}
      />

      {!message.isStreaming && <GapChip message={message} />}

      {message.artifacts && message.artifacts.length > 0 && (
        <div className="mt-3 space-y-2">
          {message.artifacts.map((art) => (
            <ArtifactCard key={art.artifactId} artifact={art} />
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
        <div className="mt-3 text-[11px] text-slate-500">已停止生成（已生成的内容予以保留）</div>
      )}

      {message.error && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>{message.error}</span>
        </div>
      )}

      {!message.isStreaming &&
        ((message.suggestions && message.suggestions.length > 0) || canExtract) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {message.suggestions && message.suggestions.length > 0 && (
              <SuggestionDropdownButton
                suggestions={message.suggestions}
                disabled={isStreaming}
                onSelect={onDrillDown}
              />
            )}
            {canExtract && (
              <button
                type="button"
                disabled={extractingMemory || isStreaming}
                onClick={handleExtractClick}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-teal-300 hover:text-teal-700 hover:bg-teal-50/40 transition-colors disabled:opacity-50"
              >
                {extractingMemory ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-600" strokeWidth={1.5} />
                ) : (
                  <Brain className="w-3.5 h-3.5 text-teal-600" strokeWidth={1.5} />
                )}
                <span>{extractingMemory ? '正在提炼...' : '提炼记忆'}</span>
              </button>
            )}
            {extractResultText && (
              <button
                type="button"
                onClick={onOpenCognitionSettings}
                className="text-xs text-teal-700 hover:underline"
              >
                {extractResultText}
              </button>
            )}
          </div>
        )}
    </div>
  );
}

function CompareTasteFeedbackBar({
  pair,
  modelAName,
  modelBName,
  settings,
  onSuccess,
  onOpenCognitionSettings,
  prefill,
}: {
  pair: CompareTurnPair;
  modelAName: string;
  modelBName: string;
  settings: GatewaySettings;
  onSuccess: () => void;
  onOpenCognitionSettings: () => void;
  /** 评审弹窗里用户点了"填入偏好"时传入；nonce 变化才会覆盖当前选择 */
  prefill?: { winner: 'a' | 'b'; reason: string; nonce: number } | null;
}) {
  const [winner, setWinner] = useState<'a' | 'b' | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (!prefill) return;
    setWinner(prefill.winner);
    setReason(prefill.reason);
  }, [prefill?.nonce]);
  const [submitting, setSubmitting] = useState(false);
  const [distilledText, setDistilledText] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (pair.responseA.isStreaming || pair.responseB.isStreaming) return null;
  if (!pair.responseA.content && !pair.responseB.content) return null;

  const handleSubmit = async () => {
    if (!winner || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const winnerModel = winner === 'a' ? pair.responseA.activeModel || modelAName : pair.responseB.activeModel || modelBName;
      const loserModel = winner === 'a' ? pair.responseB.activeModel || modelBName : pair.responseA.activeModel || modelAName;
      const winnerExcerpt =
        (winner === 'a' ? pair.responseA.content : pair.responseB.content)?.trim() ||
        '（输出包含图表或结构化产物）';
      const loserExcerpt =
        (winner === 'a' ? pair.responseB.content : pair.responseA.content)?.trim() || '';

      const res = await fetch('/api/cognition/taste/from-compare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          winner,
          winnerModel,
          loserModel,
          userPrompt: pair.userMessage.content,
          winnerExcerpt,
          loserExcerpt,
          reason: reason.trim() || undefined,
          settings,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '品味提炼失败');
      setDistilledText(data.rule?.rule || '已记录本次对比偏好');
      onSuccess();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提炼失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-slate-700 font-medium">
          <Compass className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
          <span>Taste 品味校准</span>
          <span className="text-slate-400 font-normal">· 选择更符合你审美的输出，将提炼为可复用契约</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={submitting || Boolean(distilledText)}
            onClick={() => setWinner('a')}
            className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
              winner === 'a'
                ? 'border-blue-600 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            偏好组合 A
          </button>
          <button
            type="button"
            disabled={submitting || Boolean(distilledText)}
            onClick={() => setWinner('b')}
            className={`px-2.5 py-1 rounded-md border font-medium transition-colors ${
              winner === 'b'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            偏好组合 B
          </button>
        </div>
      </div>

      {winner && !distilledText && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="可选原因（如：结论更前置、结构更克制、没有多余废话）"
            className="flex-1 min-w-[220px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
            ) : (
              <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
            <span>{submitting ? '正在提炼契约...' : '提炼为 Taste 规则'}</span>
          </button>
        </div>
      )}

      {distilledText && (
        <div className="flex items-center justify-between gap-3 text-emerald-800 pt-0.5">
          <span className="truncate">
            已沉淀 Taste 规则：<strong>{distilledText}</strong>
          </span>
          <button
            type="button"
            onClick={onOpenCognitionSettings}
            className="text-blue-600 hover:underline font-medium shrink-0"
          >
            在设置·记忆与品味查看
          </button>
        </div>
      )}

      {errorMsg && <p className="text-red-600">{errorMsg}</p>}
    </div>
  );
}

/**
 * A/B 对比结果下方的操作区：左侧"评审模型分析"，下方是 Taste 偏好栏。
 * 两者只是放在一起，评审不依赖 Taste；评审报告里的"填入偏好"由用户主动点击才会预填下方选择。
 */
function CompareEvaluationBar({
  pair,
  variable,
  settings,
  modelB,
  providers,
  hasLoadedContext,
  onSuccess,
  onOpenCognitionSettings,
  onJumpToKeys,
}: {
  pair: CompareTurnPair;
  /** 本次对照改变的变量；视角对照不判总分，也不提炼 Taste 偏好 */
  variable: CompareVariable;
  settings: GatewaySettings;
  modelB: GatewaySettings;
  providers: ProviderStatus[];
  hasLoadedContext: boolean;
  onSuccess: () => void;
  onOpenCognitionSettings: () => void;
  onJumpToKeys: () => void;
}) {
  const [judgeOpen, setJudgeOpen] = useState(false);
  const [prefill, setPrefill] = useState<{ winner: 'a' | 'b'; reason: string; nonce: number } | null>(null);
  const ready =
    !pair.responseA.isStreaming &&
    !pair.responseB.isStreaming &&
    Boolean(pair.responseA.content || pair.responseB.content);

  return (
    <div className="space-y-2">
      {ready && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-200 bg-violet-50/50 px-3.5 py-2 text-xs">
          <span className="text-slate-700">
            <span className="font-medium">评审模型分析</span>
            <span className="text-slate-500"> · 让一个模型核实两侧输出的真实性，并按指标对输出与过程日志打分</span>
          </span>
          <button
            type="button"
            onClick={() => setJudgeOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-violet-300 bg-white hover:bg-violet-50 text-violet-700 px-2.5 py-1 font-medium"
          >
            <Gavel className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>评审</span>
          </button>
        </div>
      )}
      {/* 视角对照里两份本来就写给不同读者，"哪个更好"没有意义，所以不提供偏好选择 */}
      {variable !== 'lens' && (
      <CompareTasteFeedbackBar
        pair={pair}
        modelAName={settings.lightweight.modelId}
        modelBName={modelB.lightweight.modelId}
        settings={settings}
        onSuccess={onSuccess}
        onOpenCognitionSettings={onOpenCognitionSettings}
        prefill={prefill}
      />
      )}
      <AbJudgeModal
        open={judgeOpen}
        pair={pair}
        variable={variable}
        settings={settings}
        modelB={modelB}
        modelAName={settings.lightweight.modelId}
        modelBName={modelB.lightweight.modelId}
        providers={providers}
        hasLoadedContext={hasLoadedContext}
        onClose={() => setJudgeOpen(false)}
        onJumpToKeys={onJumpToKeys}
        onApplyPreference={(winner, reason) => setPrefill({ winner, reason, nonce: Date.now() })}
      />
    </div>
  );
}

/** 给新出现的“进行中”轨迹打开始时间戳（事件到达即开始），供动态耗时使用 */
function reduceMessageWithStreamEvent(
  m: ChatMessage,
  event: StreamEvent,
  onSkillInstalled?: () => void,
  onDagSaved?: () => void,
  onCognitionChanged?: () => void
): ChatMessage {
  const next = reduceMessageCore(m, event, onSkillInstalled, onDagSaved, onCognitionChanged);
  if (!next.traces?.some((t) => t.status === 'running' && t.startedAt === undefined)) return next;
  const now = Date.now();
  return {
    ...next,
    traces: next.traces.map((t) =>
      t.status === 'running' && t.startedAt === undefined ? { ...t, startedAt: now } : t
    ),
  };
}

function reduceMessageCore(
  m: ChatMessage,
  event: StreamEvent,
  onSkillInstalled?: () => void,
  onDagSaved?: () => void,
  onCognitionChanged?: () => void
): ChatMessage {
  if (event.type === 'step') {
    const traceId = event.traceId || `tr_step_${event.step}_${Date.now()}`;
    const isDagStep = event.status.includes('DAG') || event.status.includes('字数预算');
    const kind: ChatTraceItem['kind'] =
      event.phase === 'route' ? 'route' : isDagStep ? 'dag' : 'model';
    const existing = m.traces || [];
    const idx = existing.findIndex((t) => t.id === traceId);
    const nextItem: ChatTraceItem = {
      id: traceId,
      kind,
      label: event.status,
      status: 'running',
      modelId: event.modelId,
    };
    const nextTraces =
      idx >= 0
        ? existing.map((t, i) => (i === idx ? { ...t, ...nextItem } : t))
        : [...existing, nextItem];
    return {
      ...m,
      liveStatus: event.status,
      activeModel: event.modelId || m.activeModel,
      traces: nextTraces,
    };
  }
  if (event.type === 'step_done') {
    return {
      ...m,
      traces: (m.traces || []).map((t) =>
        t.id === event.traceId
          ? {
              ...t,
              label: toCompletedTraceLabel(t.label, true),
              status: 'done' as const,
              ok: true,
              detail: event.detail || t.detail,
              durationMs: event.durationMs,
              tokens: event.usage?.totalTokens ?? t.tokens,
            }
          : t
      ),
    };
  }
  if (event.type === 'route') {
    const routeDetail = [
      `编排结果: ${INTENT_LABELS[event.intent]}`,
      event.matchedSkills?.length ? `命中技能: ${event.matchedSkills.join('、')}` : '',
      event.reason || '',
    ]
      .filter(Boolean)
      .join(' · ');

    const existing = m.traces || [];
    const idx = existing.findIndex((t) => t.id === 'trace_route');
    const routeTrace: ChatTraceItem = {
      id: 'trace_route',
      kind: 'route',
      label: `路由已完成（${event.modelId}）`,
      status: 'done',
      ok: true,
      modelId: event.modelId,
      detail: routeDetail,
      durationMs: event.durationMs,
      tokens: event.usage?.totalTokens,
    };
    const nextTraces =
      idx >= 0
        ? existing.map((t, i) => (i === idx ? routeTrace : t))
        : [routeTrace, ...existing];

    return {
      ...m,
      intent: event.intent,
      matchedSkills: event.matchedSkills,
      activeTier: event.tier,
      activeProvider: event.provider,
      activeModel: event.modelId,
      liveStatus: `正在编排 ${INTENT_LABELS[event.intent]}（${event.modelId}）`,
      traces: nextTraces,
    };
  }
  if (event.type === 'tool_call') {
    const isSkillTool =
      event.tool === 'install_skill' ||
      event.tool === 'import_skills_sh' ||
      event.tool === 'update_skill';
    const isDagTool = event.tool === 'create_dag' || event.tool === 'update_dag';
    const kind: ChatTraceItem['kind'] =
      event.tool === 'web_search'
        ? 'search'
        : event.tool === 'create_artifact'
          ? 'artifact'
          : isDagTool
            ? 'dag'
            : isSkillTool
              ? 'skill'
              : event.tool === 'save_memory'
                ? 'memory'
                : event.tool === 'propose_soul_update'
                  ? 'soul'
                  : event.tool === 'emit_report_ui'
                    ? 'model'
                    : event.tool === 'record_gap'
                      ? 'gap'
                      : event.tool === 'world_list' || event.tool === 'world_describe' || event.tool === 'world_observe' || event.tool === 'world_poll' || event.tool === 'world_query'
                        ? 'world'
                        : 'sql';
    const traceId = event.traceId || `tr_${kind}_${Date.now()}_${Math.random()}`;
    const rawLabel = event.purpose || `正在执行 ${event.tool}`;
    const isSyncUiEmit = event.tool === 'emit_report_ui';
    const label = isSyncUiEmit ? toCompletedTraceLabel(rawLabel, true) : rawLabel;

    return {
      ...m,
      liveStatus: rawLabel,
      traces: [
        ...(m.traces || []),
        {
          id: traceId,
          kind,
          label,
          status: isSyncUiEmit ? 'done' : 'running',
          ok: isSyncUiEmit ? true : undefined,
          modelId: event.modelId,
          sql: event.sql,
        },
      ],
    };
  }
  if (event.type === 'tool_result') {
    const isSkillTool =
      event.tool === 'install_skill' ||
      event.tool === 'import_skills_sh' ||
      event.tool === 'update_skill';
    const isDagTool = event.tool === 'create_dag' || event.tool === 'update_dag';
    const kind: ChatTraceItem['kind'] =
      event.tool === 'web_search'
        ? 'search'
        : event.tool === 'create_artifact'
          ? 'artifact'
          : isDagTool
            ? 'dag'
            : isSkillTool
              ? 'skill'
              : event.tool === 'save_memory'
                ? 'memory'
                : event.tool === 'propose_soul_update'
                  ? 'soul'
                  : event.tool === 'record_gap'
                    ? 'gap'
                    : event.tool === 'world_list' || event.tool === 'world_describe' || event.tool === 'world_observe' || event.tool === 'world_poll' || event.tool === 'world_query'
                      ? 'world'
                      : 'sql';
    const fallbackLabel =
      event.tool === 'web_search'
        ? event.ok
          ? '联网检索已完成'
          : `检索失败: ${event.error || ''}`
        : event.tool === 'create_artifact'
          ? event.ok
            ? '生成可下载文件已完成'
            : `文件生成失败: ${event.error || ''}`
          : event.tool === 'import_skills_sh'
            ? event.ok
              ? 'skills.sh 导入已完成'
              : `导入失败: ${event.error || ''}`
            : event.tool === 'update_skill'
              ? event.ok
                ? '技能调整已保存'
                : `调整失败: ${event.error || ''}`
              : event.tool === 'install_skill'
                ? event.ok
                  ? '自主创建 Skill 已完成'
                  : `Skill 创建失败: ${event.error || ''}`
                : event.tool === 'create_dag'
                  ? event.ok
                    ? '创建 DAG 工作流已完成'
                    : `DAG 创建失败: ${event.error || ''}`
                  : event.tool === 'update_dag'
                    ? event.ok
                      ? '更新 DAG 工作流已完成'
                      : `DAG 更新失败: ${event.error || ''}`
                    : event.tool === 'save_memory'
                      ? event.ok
                        ? '写入长期记忆已完成'
                        : `记忆写入失败: ${event.error || ''}`
                      : event.tool === 'propose_soul_update'
                        ? event.ok
                          ? '提交 Soul 宪章提案已完成'
                          : `提案提交失败: ${event.error || ''}`
                        : event.ok
                          ? 'SQL 查询已完成'
                          : `SQL 执行失败: ${event.error || ''}`;

    const existing = m.traces || [];
    const idx = event.traceId ? existing.findIndex((t) => t.id === event.traceId) : -1;
    if (idx >= 0) {
      const prev = existing[idx];
      const updated: ChatTraceItem = {
        ...prev,
        label: event.blockedWrite
          ? `对照实验已拦截：${event.blockedWrite}`
          : toCompletedTraceLabel(prev.label, event.ok),
        blockedWrite: event.blockedWrite ?? prev.blockedWrite,
        gap: event.gap ?? prev.gap,
        status: event.ok ? 'done' : 'error',
        ok: event.ok,
        detail: event.detail || event.error || prev.detail,
        sql: event.sql || prev.sql,
        durationMs: event.durationMs,
        rowCount: event.rowCount,
        tokens: event.usage?.totalTokens ?? prev.tokens,
      };
      return {
        ...m,
        traces: existing.map((t, i) => (i === idx ? updated : t)),
      };
    }

    const trace: ChatTraceItem = {
      id: event.traceId || `tr_${kind}_${Date.now()}_${Math.random()}`,
      kind,
      label: event.blockedWrite ? `对照实验已拦截：${event.blockedWrite}` : fallbackLabel,
      blockedWrite: event.blockedWrite,
      gap: event.gap,
      status: event.ok ? 'done' : 'error',
      detail: event.detail || event.error,
      sql: event.sql,
      ok: event.ok,
      durationMs: event.durationMs,
      rowCount: event.rowCount,
      tokens: event.usage?.totalTokens,
    };
    return {
      ...m,
      traces: [...existing, trace],
    };
  }
  if (event.type === 'escalation') {
    const liveLabel = `正在升级强模型接管（${event.toModel}）`;
    const trace: ChatTraceItem = {
      id: `tr_esc_${Date.now()}`,
      kind: 'escalation',
      label: `升级强模型接管已完成（${event.toModel}）`,
      status: 'done',
      ok: true,
      modelId: event.toModel,
      detail: event.handoffSummary,
    };
    return {
      ...m,
      escalated: true,
      activeTier: 'escalation',
      activeProvider: event.toProvider,
      activeModel: event.toModel,
      liveStatus: liveLabel,
      traces: [...(m.traces || []), trace],
    };
  }
  if (event.type === 'text_delta') {
    return {
      ...m,
      content: m.content + event.delta,
    };
  }
  if (event.type === 'a2ui_surface') {
    return {
      ...m,
      surfaces: [...(m.surfaces || []), event.surface],
    };
  }
  if (event.type === 'artifact') {
    return {
      ...m,
      artifacts: [...(m.artifacts || []), event.artifact],
    };
  }
  if (event.type === 'sources') {
    return {
      ...m,
      sources: event.items,
    };
  }
  if (event.type === 'skill_installed') {
    onSkillInstalled?.();
    return {
      ...m,
      installedSkills: [...(m.installedSkills || []), event.skill],
    };
  }
  if (event.type === 'dag_saved') {
    onDagSaved?.();
    return {
      ...m,
      savedDags: [...(m.savedDags || []), event.dag],
    };
  }
  if (event.type === 'cognitive_context') {
    return {
      ...m,
      cognitiveSummary: {
        memoryCount: event.memoryCount,
        memoryTokensEst: event.memoryTokensEst,
        soulTokensEst: event.soulTokensEst,
        tasteRulesCount: event.tasteRulesCount,
      },
    };
  }
  if (event.type === 'memory_saved') {
    onCognitionChanged?.();
    const existing = m.savedMemories || [];
    const filtered = existing.filter((item) => item.id !== event.entry.id);
    return {
      ...m,
      savedMemories: [...filtered, event.entry],
    };
  }
  if (event.type === 'soul_proposed') {
    onCognitionChanged?.();
    const existing = m.soulProposals || [];
    const filtered = existing.filter((item) => item.id !== event.proposal.id);
    return {
      ...m,
      soulProposals: [...filtered, event.proposal],
    };
  }
  if (event.type === 'suggestions') {
    return {
      ...m,
      suggestions: event.items,
    };
  }
  if (event.type === 'direct_route') {
    const tierLabel =
      event.target === 'complete' ? 'Direct 直接回答' : event.target === 'native' ? 'Native Agent' : 'Pi Agent';
    const trace: ChatTraceItem = {
      id: 'trace_direct_route',
      kind: 'route',
      label: `Direct 路由 → ${tierLabel}`,
      status: 'done',
      ok: true,
      detail: `${event.reason} · 路由 ${event.routeMs}ms · 模型调用 ${event.modelCalls} 次`,
      durationMs: event.routeMs,
    };
    return { ...m, traces: [trace, ...(m.traces || []).filter((t) => t.id !== trace.id)] };
  }
  if (event.type === 'task_created') {
    return {
      ...m,
      taskId: event.task.taskId,
      taskState: event.task.state,
      taskTier: event.task.tier,
      liveStatus: event.task.state === 'awaiting_approval' ? '等待审批' : '后台任务执行中',
    };
  }
  if (event.type === 'approval_required') {
    return { ...m, taskId: event.taskId, taskState: 'awaiting_approval', approvalReason: event.reason };
  }
  if (event.type === 'task_update') {
    const terminal =
      event.state === 'completed' || event.state === 'failed' || event.state === 'cancelled';
    return {
      ...m,
      taskId: event.taskId,
      taskState: event.state,
      taskTier: event.tier,
      taskDetail: event.detail,
      isStreaming: terminal || event.state === 'awaiting_approval' ? false : true,
      liveStatus: terminal ? undefined : m.liveStatus,
      error: event.state === 'failed' && !m.error ? event.detail : m.error,
    };
  }
  if (event.type === 'done') {
    // 后台任务尚未结束时，Direct 的 done 不代表整条回复结束
    const taskPending =
      Boolean(m.taskId) &&
      (m.taskState === 'queued' || m.taskState === 'running' || m.taskState === undefined);
    return {
      ...m,
      isStreaming: taskPending ? true : false,
      liveStatus: taskPending ? m.liveStatus : undefined,
      escalated: event.escalated,
      activeProvider: event.activeProvider,
      activeModel: event.activeModel,
      usage: event.usage,
      traces: (m.traces || []).map((t) =>
        t.status === 'running'
          ? {
              ...t,
              label: toCompletedTraceLabel(t.label, t.ok ?? true),
              status: 'done',
              ok: t.ok ?? true,
            }
          : t
      ),
    };
  }
  if (event.type === 'error') {
    return {
      ...m,
      isStreaming: false,
      liveStatus: undefined,
      error: event.message,
      traces: (m.traces || []).map((t) =>
        t.status === 'running'
          ? {
              ...t,
              label: toCompletedTraceLabel(t.label, false),
              status: 'error',
              ok: false,
            }
          : t
      ),
    };
  }
  return m;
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
  /** 规格对话（design-turn）进行中的设计会话：它很短、不可中止，不占用 beginStream 的"生成中"状态 */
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
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [keyStatuses, setKeyStatuses] = useState<KeyConnectionStatus[]>([]);
  const [settings, setSettings] = useState<GatewaySettings>(loadInitialSettings);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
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
  const [cognition, setCognition] = useState<CognitionSnapshot>(EMPTY_COGNITION_SNAPSHOT);

  // 制造运营工作桌面状态
  const [sidebarMode, setSidebarMode] = useState<'sessions' | 'desktop'>('sessions');
  const [desktops, setDesktops] = useState<DesktopSummary[]>([]);
  const [desktopsLoaded, setDesktopsLoaded] = useState(false);
  const [archivedDesktopCount, setArchivedDesktopCount] = useState(0);
  const [archiveModalOpen, setArchiveModalOpen] = useState(false);
  const [removeTargetDesktop, setRemoveTargetDesktop] = useState<DesktopSummary | null>(null);
  const [desktopDetails, setDesktopDetails] = useState<Record<string, OperationsDesktop>>({});
  const [loadingDesktopId, setLoadingDesktopId] = useState<string | null>(null);
  const [openDesktopTabs, setOpenDesktopTabs] = useState<DesktopTabState[]>([]);
  const [activeDesktopTabId, setActiveDesktopTabId] = useState<string | null>(null);
  const [activeDesktopSessionMap, setActiveDesktopSessionMap] = useState<Record<string, string>>({});
  const pendingDesktopEntryRef = useRef(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const comparePairs = useMemo(
    () => activeSession?.comparePairs || [],
    [activeSession?.comparePairs]
  );
  const compareLayout = activeSession?.compareConfig?.layout || 'split';
  const compareModelB = activeSession?.compareConfig?.modelB || settings;
  /** 本次对照改变的变量；旧会话缺省按 model。提示词/视角对照时 B 有自己的输入框 */
  const compareVariable: CompareVariable = activeSession?.compareConfig?.variable ?? 'model';
  /** 新版对照实验会话（带 compareExperiments）；旧版多轮对照会话只读 */
  const isExperimentSession = isCompareSession && Array.isArray(activeSession?.compareExperiments);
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

  const topRecommendedSuggestion = useMemo(() => {
    // 对照实验之间互相独立，上一个实验的"追问建议"对下一个实验没有意义
    if (isExperimentSession) return '';
    if (isCompareSession) {
      for (let i = comparePairs.length - 1; i >= 0; i--) {
        const pair = comparePairs[i];
        const sugs =
          !pair.responseA.isStreaming && pair.responseA.suggestions?.length
            ? pair.responseA.suggestions
            : !pair.responseB.isStreaming && pair.responseB.suggestions?.length
              ? pair.responseB.suggestions
              : null;
        if (sugs && sugs.length > 0) return sugs[0];
      }
      return '';
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && !m.isStreaming && m.suggestions && m.suggestions.length > 0) {
        return m.suggestions[0];
      }
    }
    return '';
  }, [isCompareSession, isExperimentSession, comparePairs, messages]);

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
    try {
      const res = await fetch('/api/desktops');
      const data = await res.json();
      if (Array.isArray(data.desktops)) {
        setDesktops(data.desktops as DesktopSummary[]);
      }
      if (typeof data.archivedCount === 'number') {
        setArchivedDesktopCount(data.archivedCount);
      }
    } catch {
      // Ignore
    } finally {
      setDesktopsLoaded(true);
    }
  }, []);

  const loadDesktopDetail = useCallback(async (desktopId: string) => {
    setLoadingDesktopId(desktopId);
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(desktopId)}`);
      const data = await res.json();
      if (res.ok && data.desktop) {
        setDesktopDetails((prev) => ({ ...prev, [desktopId]: data.desktop as OperationsDesktop }));
      }
    } catch {
      // Ignore
    } finally {
      setLoadingDesktopId((cur) => (cur === desktopId ? null : cur));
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
        setCognition(data as CognitionSnapshot);
      }
    } catch {
      // Ignore
    }
  }, []);

  // 初始化载入工作桌面清单
  useEffect(() => {
    refreshDesktops();
  }, [refreshDesktops]);

  const handleExtractMemoryFromTurn = useCallback(
    async (userPrompt: string, assistantReply: string) => {
      const res = await fetch('/api/cognition/memories/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userPrompt,
          assistantReply,
          workbookName: workbook?.fileName,
          settings,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '记忆提炼失败');
      }
      if (data.snapshot && Array.isArray(data.snapshot.memories)) {
        setCognition(data.snapshot as CognitionSnapshot);
      } else {
        await refreshCognition();
      }
      const results = Array.isArray(data.results)
        ? (data.results as Array<{ action: 'created' | 'updated' | 'disputed' }>)
        : [];
      const createdCount = results.filter((r) => r.action === 'created').length;
      const updatedCount = results.filter((r) => r.action === 'updated').length;
      const disputedCount = results.filter((r) => r.action === 'disputed').length;
      const parts: string[] = [];
      if (createdCount > 0) parts.push(`已沉淀 ${createdCount} 条`);
      if (updatedCount > 0) parts.push(`已合并去重 ${updatedCount} 条`);
      if (disputedCount > 0) parts.push(`${disputedCount} 条冲突待裁决`);
      if (parts.length === 0) {
        parts.push('暂无需要长期保存的新事实');
      }
      return {
        createdCount,
        disputedCount,
        skippedCount: updatedCount,
        message: `${parts.join(' · ')}（查看中心）`,
      };
    },
    [workbook?.fileName, settings, refreshCognition]
  );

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
  }, [workbook, documents.length, input, isStreaming, messages.length, comparePairs.length]);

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
  }, [messages.length, comparePairs.length, isStreaming]);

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

  const openUnifiedSettings = (tab: SettingsModalTab = 'gateway') => {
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
      compareConfig: { modelB: settings, layout: 'split' },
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

  const handleSetCompareLayout = (layout: 'split' | 'focus_a' | 'focus_b') => {
    if (!activeSession || activeSession.mode !== 'compare') return;
    updateSession(
      activeSession.id,
      (s) => ({
        ...s,
        compareConfig: {
          modelB: s.compareConfig?.modelB || settings,
          layout,
          variable: s.compareConfig?.variable,
        },
      }),
      false
    );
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
              documents: [...s.documents, docSummary],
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
            documents: [...s.documents, docSummary],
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

  const maybeAutoSummarizeTitle = useCallback(
    async (
      session: ChatSession,
      userPrompt: string,
      assistantReply: string
    ) => {
      const isFirstUserTurn =
        session.mode === 'compare'
          ? (session.comparePairs?.length || 0) === 0 && (session.compareExperiments?.length || 0) === 0
          : session.messages.filter((m) => m.role === 'user').length === 0;
      const hasDefaultTitle =
        session.title === '新会话' || session.title.startsWith('模型对比 ·') || session.title === 'A/B 对照实验' || session.title === '对照实验';
      if (!isFirstUserTurn || session.titleAutoGenerated || !hasDefaultTitle) {
        return;
      }
      try {
        const res = await fetch('/api/session/summarize-title', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userPrompt,
            assistantReply,
            settings,
          }),
        });
        const data = await res.json();
        if (res.ok && typeof data.title === 'string' && data.title.trim()) {
          updateSession(
            session.id,
            (s) => ({ ...s, title: data.title.trim(), titleAutoGenerated: true }),
            false
          );
          if (data.usage) {
            recordUsageIntoStats(session.id, data.usage, [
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

  // ───────────── Direct-first：订阅后台任务，把结果回流到原消息 ─────────────
  const taskSeqRef = useRef<Map<string, number>>(new Map());
  const followingTasksRef = useRef<Set<string>>(new Set());

  const followTask = async (
    sessionId: string,
    assistantId: string,
    taskId: string,
    onFinished?: (reply: string) => void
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

    let reply = '';
    try {
      const after = taskSeqRef.current.get(taskId) || 0;
      const res = await fetch(`/api/tasks/${taskId}/stream?after=${after}`);
      if (res.status === 404) {
        // 服务端已没有这条任务（例如服务重启后记录丢失）：别让消息一直停在“执行中”
        update((m) => ({
          ...m,
          isStreaming: false,
          liveStatus: undefined,
          taskState: 'failed',
          taskDetail: '任务记录已不存在（服务可能已重启），无法恢复',
        }));
        return;
      }
      if (!res.ok || !res.body) throw new Error(`任务订阅失败 (${res.status})`);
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
          if (event.type === 'text_delta') reply += event.delta;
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : '任务订阅中断';
      update((m) => ({ ...m, isStreaming: false, error: msg }));
    } finally {
      followingTasksRef.current.delete(taskId);
    }
    onFinished?.(reply);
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
            patchMessage(sessionId, msg.id, {
              taskState: 'failed',
              taskDetail: '任务记录已不存在（服务可能已重启），无法恢复',
            });
            return;
          }
          const { task } = (await res.json()) as { task: TaskRecord };
          taskSeqRef.current.set(taskId, task.lastEventSeq || 0);
          if (task.state === 'queued' || task.state === 'running') resume();
          else patchMessage(sessionId, msg.id, { taskState: task.state, taskDetail: task.error });
        })
        .catch(() => undefined);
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
      if (action === 'retry' || action === 'approve') void followTask(sessionId, msg.id, msg.taskId);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : '任务操作失败');
    }
  };

  const sendMessageToSession = async (session: ChatSession, promptText: string) => {
    const trimmed = promptText.trim();
    // 回复进行中仍可发送“补充”消息（作为并行的新一轮），因此不在此处拦截
    if (!trimmed) return;

    setBannerError(null);

    const activeAttachments: ChatAttachmentChip[] = [
      ...(session.workbook
        ? [
            {
              name: session.workbook.fileName,
              kind: 'excel' as const,
              detail: `${session.workbook.tables.length} 表`,
            },
          ]
        : []),
      ...session.documents.map((d) => ({
        name: d.fileName,
        kind: 'document' as const,
        detail: `${d.charCount} 字`,
      })),
    ];

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: trimmed,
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
    };

    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const historyWindow = Math.max(2, Math.min(30, sessCtx.historyWindow || 6));
    const historyPayload = session.messages
      .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content.trim()))
      .slice(-historyWindow)
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      }));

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

    let finalReplyText = '';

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
          prompt: trimmed,
          history: historyPayload,
          // 采用对照实验某一侧后，本会话可带会话级设置覆盖；没有则用全局设置
          settings: effectiveSessionSettings(session, settings),
          contextConfig: effectiveContextConfig,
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
      let detachedTaskId: string | undefined;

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
          if (event.type === 'text_delta') {
            finalReplyText += event.delta;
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
        void followTask(targetSessionId, assistantId, detachedTaskId, (reply) =>
          maybeAutoSummarizeTitle(session, trimmed, finalReplyText + reply)
        );
        return;
      }

      updateAssistant((m) => ({
        ...m,
        isStreaming: false,
        liveStatus: undefined,
        traces: (m.traces || []).map((t) =>
          t.status === 'running'
            ? {
                ...t,
                label: toCompletedTraceLabel(t.label, t.ok ?? true),
                status: 'done',
                ok: t.ok ?? true,
              }
            : t
        ),
      }));
      maybeAutoSummarizeTitle(session, trimmed, finalReplyText);
    } catch (err) {
      if (controller.signal.aborted) {
        // 用户点了“停止”：保留已生成内容，标记为已停止；若已建后台任务则一并取消，避免继续消耗
        updateAssistant((m) => ({
          ...m,
          isStreaming: false,
          liveStatus: undefined,
          stopped: true,
          traces: (m.traces || []).map((t) =>
            t.status === 'running' ? { ...t, status: 'error', ok: false, detail: '已停止' } : t
          ),
        }));
        if (createdTaskId) {
          void fetch(`/api/tasks/${createdTaskId}/cancel`, { method: 'POST' }).catch(() => undefined);
        }
      } else {
        const msg = err instanceof Error ? err.message : '流式处理中断';
        updateAssistant((m) => ({
          ...m,
          isStreaming: false,
          error: msg,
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
        ? [{ name: session.workbook.fileName, kind: 'excel' as const, detail: `${session.workbook.tables.length} 表` }]
        : []),
      ...session.documents.map((d) => ({ name: d.fileName, kind: 'document' as const, detail: `${d.charCount} 字` })),
    ];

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
    const experiment: CompareExperiment = {
      id: expId,
      createdAt: new Date().toISOString(),
      run,
      spec,
      userMessage,
      responseA: { ...makePlaceholder('a', sideA.settings.lightweight.modelId), liveStatus: waitingSide === 'a' ? '等待另一侧先跑完（串行运行）' : undefined },
      responseB: { ...makePlaceholder('b', sideB.settings.lightweight.modelId), liveStatus: waitingSide === 'b' ? '等待另一侧先跑完（串行运行）' : undefined },
    };

    const sessCtx = session.contextConfig || DEFAULT_CONTEXT_CONFIG;
    const combinedInstructions = [
      userMemoryNote.trim() ? `【个人全局记忆】\n${userMemoryNote.trim()}` : '',
      sessCtx.customInstructions.trim() ? `【当前会话上下文规则】\n${sessCtx.customInstructions.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const effectiveContextConfig: SessionContextConfig = { ...sessCtx, customInstructions: combinedInstructions };

    const targetSessionId = session.id;
    updateSession(targetSessionId, (s) => ({ ...s, compareExperiments: [...(s.compareExperiments || []), experiment] }));

    // 实验进行中不可停止（两侧都要有完整结果才有对比意义）；控制器仅用于内部清理
    const controller = new AbortController();
    beginStream(targetSessionId, controller);
    const createdTaskIds: string[] = [];

    const updateSide = (side: 'a' | 'b', updater: (msg: ChatMessage, exp: CompareExperiment) => { msg: ChatMessage; durationMs?: number }) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== targetSessionId) return s;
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

    const runSide = async (side: 'a' | 'b'): Promise<string> => {
      const resolved = side === 'a' ? sideA : sideB;
      // 串行时轮到这一侧才开始计时：耗时不含等待另一侧的时间
      updateSide(side, (m) => ({ msg: { ...m, liveStatus: undefined } }));
      const t0 = performance.now();
      let replyText = '';
      try {
        const res = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            workbookId: session.workbook?.workbookId,
            docIds: session.documents.map((d) => d.docId),
            // 该侧实际收到的提示 = 共享提示 + 该侧追加内容（追加为空则与共享提示相同）
            prompt: composePrompt(trimmed, resolved.promptAddition),
            history: [],
            settings: resolved.settings,
            contextConfig: effectiveContextConfig,
            // 同一个实验的 A、B 共用运行标识：服务端据此让两侧复用同一次工具结果，差异只来自变量本身；
            // 同时它也是"这是对照运行"的标记（写入拦截靠它），所以关闭共用时只关共用、不去掉它
            compareRunId: expId,
            shareToolResults: run.shareToolResults,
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
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;
            let event: StreamEvent;
            try {
              event = JSON.parse(line.slice(6)) as StreamEvent;
            } catch {
              continue;
            }
            if (event.type === 'task_created') createdTaskIds.push(event.task.taskId);
            if (event.type === 'text_delta') replyText += event.delta;
            if (event.type === 'done' && event.usage) recordUsageIntoStats(targetSessionId, event.usage, event.usageBreakdown);
            const elapsed = Math.round(performance.now() - t0);
            updateSide(side, (m) => ({
              msg: reduceMessageWithStreamEvent(m, event, refreshSkills, refreshDags, refreshCognition),
              durationMs: event.type === 'done' || event.type === 'error' ? elapsed : undefined,
            }));
          }
        }
        const finalElapsed = Math.round(performance.now() - t0);
        updateSide(side, (m, e) => ({
          msg: {
            ...m,
            isStreaming: false,
            liveStatus: undefined,
            traces: (m.traces || []).map((t) =>
              t.status === 'running'
                ? { ...t, label: toCompletedTraceLabel(t.label, t.ok ?? true), status: 'done' as const, ok: t.ok ?? true }
                : t
            ),
          },
          durationMs: (side === 'a' ? e.durationMsA : e.durationMsB) ?? finalElapsed,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : '流式处理中断';
        updateSide(side, (m) => ({
          msg: { ...m, isStreaming: false, liveStatus: undefined, error: msg },
          durationMs: Math.round(performance.now() - t0),
        }));
      }
      return replyText;
    };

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
      maybeAutoSummarizeTitle(session, trimmed, replyA);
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
    if (!session || !exp || judgeAbortRef.current.has(expId)) return;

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
          userPrompt: promptA,
          // 两侧提示不同（提示词变量 / 整体配置带追加）时一并送给评审模型
          userPromptB: promptB !== promptA ? promptB : undefined,
          mode: opts.mode,
          experiment: toJudgeExperiment(exp.spec),
          // 运行方式只用于在报告里披露，不进评审提示词
          run: exp.run,
          sideA: buildSideInput(exp.responseA, exp.durationMsA, exp.responseA.activeModel || sideA.settings.lightweight.modelId, sideA.settings),
          sideB: buildSideInput(exp.responseB, exp.durationMsB, exp.responseB.activeModel || sideB.settings.lightweight.modelId, sideB.settings),
          hasLoadedContext: Boolean(session.workbook) || session.documents.length > 0,
          swapCheck: opts.swapCheck,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '评审失败');
      const report = data.report as AbJudgeReport;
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
          compareExperiments: (s.compareExperiments || []).map((e) => (e.id === expId ? { ...e, judge: report, advice } : e)),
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

  /** 终止当前会话正在进行的前台回复（及其已创建的任务）。对比会话不可停止。 */
  const handleStopStreaming = () => {
    if (!activeSession || activeSession.mode === 'compare') return;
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

  /** 点击胶囊：不再等待，作为并行的新一轮立即发送（不打断正在运行的任务） */
  const sendQueuedNow = (item: QueuedMessage) => {
    if (!activeSession) return;
    removeQueuedMessage(activeSession.id, item.id);
    void sendMessageToSession(activeSession, item.text);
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
    if (isStreaming && activeSession.mode === 'compare') return;
    if (activeSession.mode === 'compare') {
      // 旧版多轮对照会话保持只读：不再接收新消息，请新建对照实验
      if (!Array.isArray(activeSession.compareExperiments)) {
        setBannerError('这是旧版对照会话，已改为只读。请在左侧点「新建对照」开始新的对照实验。');
        return;
      }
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

  const handleOpenDesktopTab = useCallback(
    (
      desktopId: string,
      opts?: { params?: Record<string, string | number | boolean>; sourceDesktop?: DesktopSummary }
    ) => {
      setSidebarMode('desktop');
      setActiveDesktopTabId(desktopId);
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

  const handleCreateStarterPack = async () => {
    const res = await fetch('/api/desktops/starter', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) return;
    const created = (data.created || []) as OperationsDesktop[];
    for (const d of created) {
      handleDesktopMutated(d);
    }
    if (created[0]) {
      handleOpenDesktopTab(created[0].id);
    }
    await refreshDesktops();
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

  const handleStartDesignSession = (targetDesktop?: OperationsDesktop) => {
    const config: DesktopDesignConfig = targetDesktop
      ? { targetDesktopId: targetDesktop.id, targetDesktopName: targetDesktop.name }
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
    // 设计模型统一用全局重推理档，不再在设计会话里单独选
    const endpoint = settings.escalation;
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
        thinking: endpoint.thinking,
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
    if (!round.spec) return;
    void handleRunDesignRound(sessionId, round.spec);
  };

  /**
   * 设计会话提交一条发言：只更新规格、回复用户，不生成页面（便宜、可反复）。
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

    const endpoint = settings.lightweight;
    try {
      const res = await fetch('/api/desktops/design-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: turnsToModelMessages([...existingTurns, userTurn]),
          spec: sess.desktopDesignSpec,
          specRevision: sess.desktopDesignSpecRevision ?? 0,
          endpoint,
          fallbackEndpoint: settings.escalation,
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
      updateSession(sessionId, (s) => ({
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
    opts: { previousBehavior: DesktopSolidifyPreviousBehavior; name?: string }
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
        name,
        description: candidate.description,
        category: candidate.category,
        prompt: round.prompt,
        summary: candidate.summary,
        html: candidate.html,
        manifest: candidate.manifest,
        previousBehavior: opts.previousBehavior,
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

  const handleSendDesktopChat = async (desktop: OperationsDesktop, session: ChatSession, prompt: string) => {
    const curVer = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
    const desktopCtxText = [
      `【当前制造运营工作桌面上下文】`,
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
        customInstructions: [desktopCtxText, prevCtx.customInstructions.trim()].filter(Boolean).join('\n\n'),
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

  const enterDefaultDesktopOrCreate = useCallback(() => {
    if (activeDesktopTabId) return;
    if (openDesktopTabs.length > 0) {
      handleSelectWorkspaceTab(getDesktopTabKey(openDesktopTabs[0]));
      return;
    }
    const defaultDesktop = desktops.find((d) => d.pinned) ?? desktops[0] ?? null;
    if (defaultDesktop) {
      handleOpenDesktopTab(defaultDesktop.id);
      return;
    }
    const emptyDesign = sessions.find(
      (s) =>
        s.mode === 'desktop_design' &&
        !s.archived &&
        !s.desktopDesignConfig?.targetDesktopId &&
        (s.desktopDesignRounds?.length ?? 0) === 0 &&
        (s.desktopDesignTurns?.length ?? 0) === 0,
    );
    if (emptyDesign) {
      handleOpenDesignSessionTab(emptyDesign.id);
    } else {
      handleStartDesignSession();
    }
  }, [
    activeDesktopTabId,
    openDesktopTabs,
    desktops,
    sessions,
    handleSelectWorkspaceTab,
    handleOpenDesktopTab,
    handleOpenDesignSessionTab,
  ]);

  useEffect(() => {
    if (pendingDesktopEntryRef.current && desktopsLoaded && sidebarMode === 'desktop') {
      pendingDesktopEntryRef.current = false;
      enterDefaultDesktopOrCreate();
    }
  }, [desktopsLoaded, sidebarMode, enterDefaultDesktopOrCreate]);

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
    onCreateDesktop: () => handleStartDesignSession(),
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
      {sidebarOpen && (
        <ChatHistorySidebar
          {...sidebarProps}
          width={sidebarWidth}
          onCollapseSidebar={() => setSidebarOpen(false)}
        />
      )}
      {/* 侧栏与主会话区之间的分割线：拖拽调宽，点击折叠 / 展开 */}
      <SidebarResizer
        width={sidebarWidth}
        open={sidebarOpen}
        onResize={setSidebarWidth}
        onToggle={() => setSidebarOpen((v) => !v)}
      />

      {/* Right Column: Full-height Operations Desktop OR Conversation Workspace */}
      {sidebarMode === 'desktop' ? (
        <DesktopWorkspace
          allDesktops={desktops}
          openTabs={openDesktopTabs}
          activeTabId={activeDesktopTabId}
          activeDesktop={activeDesktop}
          desktopDetails={desktopDetails}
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
          onCreateStarterPack={handleCreateStarterPack}
          onSelectDesktopSession={(sessionId) => {
            if (activeRuntimeDesktopId) {
              setActiveDesktopSessionMap((prev) => ({ ...prev, [activeRuntimeDesktopId]: sessionId }));
            }
          }}
          onCreateDesktopSession={(desk) => createDesktopSessionFor(desk)}
          onSendDesktopChat={handleSendDesktopChat}
          onStopDesktopChat={handleStopDesktopChat}
          onUploadDesktopDocuments={(sid, files) => handleUploadFiles(files, sid)}
          onRemoveDesktopDocument={(sid, docId) =>
            updateSession(sid, (s) => ({
              ...s,
              documents: s.documents.filter((d) => d.docId !== docId),
            }))
          }
        />
      ) : (
      <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
        {/* Session Title Header Bar (h-12 aligned identically with Left Sidebar Top Row) */}
        <div className="h-12 shrink-0 px-4 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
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
                    {isExperimentSession ? '对照实验' : `A/B 对比（旧版，只读） · ${COMPARE_VARIABLE_LABEL[compareVariable]}`}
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
            {isCompareSession && !isExperimentSession && (
              <>
                <div className="hidden md:inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
                  {(
                    [
                      { id: 'split', label: '等宽对比' },
                      { id: 'focus_a', label: '仅看 A' },
                      { id: 'focus_b', label: '仅看 B' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSetCompareLayout(opt.id)}
                      className={`px-2 py-1 rounded transition-colors font-medium whitespace-nowrap ${
                        compareLayout === opt.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </>
            )}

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

        {bannerError && (
          <div className="mx-auto mt-3 w-full max-w-[900px] px-4">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                <span>{bannerError}</span>
              </div>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="text-red-700 hover:text-red-900 font-medium"
              >
                关闭
              </button>
            </div>
          </div>
        )}

        {/* Conversation Scroll Viewport (bottom padding dynamically reserved for floating composer) */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-y-auto px-4 sm:px-6 pt-6"
          style={{ paddingBottom: `${composerSpacerHeight}px` }}
        >
          <div
            className={`mx-auto space-y-6 ${
              isCompareSession && compareLayout === 'split'
                ? 'max-w-[1440px]'
                : 'max-w-[900px]'
            }`}
          >
            {isExperimentSession ? (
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
                    onCancelJudge={() => judgeAbortRef.current.get(exp.id)?.abort()}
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
                    onJumpToKeys={() => openUnifiedSettings('keys')}
                    disabled={isStreaming}
                  />
                )}
              </>
            ) : isCompareSession ? (
              <>
                {compareLayout !== 'split' && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
                    <span>
                      当前已折叠{' '}
                      <strong>{compareLayout === 'focus_a' ? '组合 B' : '组合 A'}</strong>
                      ，正在全宽聚焦查看{' '}
                      <strong>{compareLayout === 'focus_a' ? '组合 A' : '组合 B'}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSetCompareLayout('split')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-800 font-medium hover:bg-slate-100 transition-colors"
                    >
                      <Columns2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>恢复 A/B 等宽并排</span>
                    </button>
                  </div>
                )}

                {comparePairs.length === 0 ? (
                  <div className="py-8 sm:py-12 space-y-6">
                    <div className="space-y-2.5 max-w-3xl">
                      <h2
                        className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 font-display"
                        style={{ textWrap: 'balance' }}
                      >
                        A/B 模型组合对比沙箱
                      </h2>
                      <p className="text-sm text-slate-600 leading-relaxed">
                        共享下方同一个输入框与文件上下文，并发请求组合 A 与组合 B，实时对比回答质量、推理速度、图表样式与准确性（Thinking 策略已自动与 A 同步）。
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-blue-700">
                            组合 A（系统默认基准）
                          </span>
                          <span className="text-[11px] text-slate-400">
                            Thinking: Minimal/Low · High
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 space-y-1">
                          <div>
                            轻量路由：
                            <code className="font-mono text-slate-900">
                              {settings.lightweight.provider} / {settings.lightweight.modelId}
                            </code>
                          </div>
                          <div>
                            升级兜底：
                            <code className="font-mono text-slate-900">
                              {settings.escalation.provider} / {settings.escalation.modelId}
                            </code>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-indigo-700">
                            组合 B（当前对比组合）
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 space-y-1">
                          <div>
                            轻量路由：
                            <code className="font-mono text-slate-900">
                              {compareModelB.lightweight.provider} / {compareModelB.lightweight.modelId}
                            </code>
                          </div>
                          <div>
                            升级兜底：
                            <code className="font-mono text-slate-900">
                              {compareModelB.escalation.provider} / {compareModelB.escalation.modelId}
                            </code>
                          </div>
                          {(compareModelB.disableSkillInstructions || compareModelB.disableDag) && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {compareModelB.disableSkillInstructions && (
                                <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] text-violet-700">
                                  B 不注入技能指令
                                </span>
                              )}
                              {compareModelB.disableDag && (
                                <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[11px] text-violet-700">
                                  B 不走 DAG
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        {
                          title: '结构化分析与复杂推理对比',
                          prompt:
                            '请针对「企业内部落地多 Agent 智能办公桌面」写一份架构选型对比方案，包含核心风险矩阵和 Mermaid 流程图。',
                        },
                        {
                          title: '交互式 HTML 生成风格与质量对比',
                          prompt:
                            '帮我创建一个交互式 HTML 团队项目预算与工时投入计算器页面，支持滑块调节人数并实时展示图表分布。',
                        },
                      ].map((item, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => handleSendMessage(item.prompt)}
                          className="text-left p-4 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/60 transition-colors group"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-900">
                              {item.title}
                            </span>
                            <ArrowRight
                              className="w-3.5 h-3.5 text-slate-400 group-hover:text-blue-600 transition-colors"
                              strokeWidth={1.5}
                            />
                          </div>
                          <p className="mt-1 text-xs text-slate-500 line-clamp-2">{item.prompt}</p>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  comparePairs.map((pair) => {
                    const renderColumn = (
                      side: 'a' | 'b',
                      msg: ChatMessage,
                      durationMs: number | undefined,
                      endpointSettings: GatewaySettings
                    ) => {
                      const isSideA = side === 'a';
                      const otherFocus = isSideA ? 'focus_b' : 'focus_a';
                      return (
                        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden min-w-0">
                          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/75 flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                                  isSideA
                                    ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                    : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                }`}
                              >
                                {isSideA ? '组合 A' : '组合 B'}
                              </span>
                              <span className="font-mono text-xs text-slate-700 truncate">
                                {msg.activeModel || endpointSettings.lightweight.modelId}
                              </span>
                            </div>

                            <div className="flex items-center gap-2.5 text-[11px] text-slate-500 shrink-0 tabular-nums">
                              {durationMs !== undefined && (
                                <span className="inline-flex items-center gap-1 font-mono">
                                  <Clock className="w-3 h-3 text-slate-400" strokeWidth={1.5} />
                                  {(durationMs / 1000).toFixed(2)}s
                                </span>
                              )}
                              {msg.usage && msg.usage.totalTokens > 0 && (
                                <span className="font-mono">
                                  {msg.usage.totalTokens.toLocaleString('zh-CN')} tok
                                </span>
                              )}
                              {compareLayout === 'split' ? (
                                <button
                                  type="button"
                                  onClick={() => handleSetCompareLayout(otherFocus)}
                                  title={`折叠${isSideA ? '组合 A' : '组合 B'}`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                                >
                                  <Minimize2 className="w-3 h-3" strokeWidth={1.5} />
                                  <span>折叠</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleSetCompareLayout('split')}
                                  title="恢复 A/B 等宽对比"
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                                >
                                  <Columns2 className="w-3 h-3" strokeWidth={1.5} />
                                  <span>等宽</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="p-4">
                            <AssistantMessageView
                              message={msg}
                              fontSize={chatFontSize}
                              isStreaming={isStreaming}
                              fallbackModelId={endpointSettings.lightweight.modelId}
                              onDrillDown={(drillPrompt) => handleSendMessage(drillPrompt)}
                              onOpenSkillsSettings={() => openUnifiedSettings('skills')}
                              onOpenDagSettings={() => openUnifiedSettings('dag')}
                              onOpenCognitionSettings={() => openUnifiedSettings('cognition')}
                            />
                          </div>
                        </div>
                      );
                    };

                    // 派生时从原会话带来的历史轮次：两侧共用同一条回复，只作背景展示，折叠起来
                    if (pair.inherited) {
                      return (
                        <details
                          key={pair.id}
                          className="rounded-lg border border-slate-200 bg-slate-50/60 px-3.5 py-2 text-xs text-slate-600"
                        >
                          <summary className="cursor-pointer select-none text-slate-500">
                            来自原会话的上下文（两侧相同）：
                            <span className="text-slate-700">
                              {pair.userMessage.content.slice(0, 48)}
                              {pair.userMessage.content.length > 48 ? '…' : ''}
                            </span>
                          </summary>
                          <div className="mt-2 space-y-2">
                            <div className="whitespace-pre-wrap text-slate-800">{pair.userMessage.content}</div>
                            <div className="whitespace-pre-wrap text-slate-600 border-t border-slate-200 pt-2">
                              {pair.responseA.content || '（该轮没有文字回复）'}
                            </div>
                          </div>
                        </details>
                      );
                    }

                    return (
                      <div key={pair.id} className="space-y-3">
                        <div className="flex justify-end">
                          <div className="max-w-[82%] space-y-1.5">
                            {pair.userMessage.attachments && pair.userMessage.attachments.length > 0 && (
                              <div className="flex flex-wrap justify-end gap-2 text-[11px] text-slate-500">
                                {pair.userMessage.attachments.map((att, idx) => (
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
                              {pair.userMessageB ? (
                                <div className="space-y-2">
                                  <div>
                                    <span className="mr-1.5 rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700">
                                      A 的提示词
                                    </span>
                                    {pair.userMessage.content}
                                  </div>
                                  <div className="border-t border-blue-200/70 pt-2">
                                    <span className="mr-1.5 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                                      B 的提示词
                                    </span>
                                    {pair.userMessageB.content}
                                  </div>
                                </div>
                              ) : (
                                pair.userMessage.content
                              )}
                            </div>
                          </div>
                        </div>

                        {compareLayout === 'split' ? (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                            {renderColumn('a', pair.responseA, pair.durationMsA, settings)}
                            {renderColumn('b', pair.responseB, pair.durationMsB, compareModelB)}
                          </div>
                        ) : compareLayout === 'focus_a' ? (
                          <div>{renderColumn('a', pair.responseA, pair.durationMsA, settings)}</div>
                        ) : (
                          <div>{renderColumn('b', pair.responseB, pair.durationMsB, compareModelB)}</div>
                        )}

                        <CompareEvaluationBar
                          pair={pair}
                          variable={compareVariable}
                          settings={settings}
                          modelB={compareModelB}
                          providers={providers}
                          hasLoadedContext={Boolean(workbook) || documents.length > 0}
                          onSuccess={refreshCognition}
                          onOpenCognitionSettings={() => openUnifiedSettings('cognition')}
                          onJumpToKeys={() => openUnifiedSettings('keys')}
                        />
                      </div>
                    );
                  })
                )}
              </>
            ) : isLoadingSample && messages.length === 0 ? (
              <div className="py-20 flex items-center justify-center gap-2.5 text-sm text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
                <span>正在载入该会话的多表分析环境...</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="py-10 sm:py-16 space-y-8">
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
              messages.map((msg, msgIdx) => {
                const previousUserPrompt =
                  msg.role === 'assistant'
                    ? [...messages.slice(0, msgIdx)]
                        .reverse()
                        .find((prev) => prev.role === 'user')?.content
                    : undefined;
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
                          previousUserPrompt={previousUserPrompt}
                          onDrillDown={(drillPrompt) => handleSendMessage(drillPrompt)}
                          onOpenSkillsSettings={() => openUnifiedSettings('skills')}
                          onOpenDagSettings={() => openUnifiedSettings('dag')}
                          onOpenCognitionSettings={() => openUnifiedSettings('cognition')}
                          onExtractMemory={handleExtractMemoryFromTurn}
                          onTaskAction={(m, action) => handleTaskAction(activeSession.id, m, action)}
                        />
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
            {/* 待发队列：每条一个 1–2 行的消息胶囊；点击胶囊立即发送（并行，不打断当前任务），右侧 × 移出队列 */}
            {activeSession && !isCompareSession && (sendQueue[activeSession.id]?.length ?? 0) > 0 && (
              <div className="mb-2 flex max-h-28 flex-col gap-1.5 overflow-y-auto" aria-label="排队中的消息">
                {sendQueue[activeSession.id].map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3 py-1.5 text-xs text-blue-900 shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => sendQueuedNow(item)}
                      title={item.held ? '已因终止而暂停，点击发送' : '点击立即发送（不打断当前任务）'}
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
            {isExperimentSession && experiments.length > 0 && experimentSetupOpen && (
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
                    onJumpToKeys={() => openUnifiedSettings('keys')}
                    disabled={isStreaming}
                  />
                </div>
              </div>
            )}
            <div className="rounded-2xl border border-slate-200/95 bg-white/95 backdrop-blur-md shadow-[0_10px_32px_rgba(15,23,42,0.08)] px-3 py-2.5 focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-500/15 transition-shadow">
              {(workbook || documents.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 pb-2 mb-1.5 border-b border-slate-100">
                  {workbook && (
                    <div className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/60 px-2.5 py-1 text-xs text-blue-900 max-w-[260px]">
                      <FileSpreadsheet
                        className="w-3.5 h-3.5 text-blue-600 shrink-0"
                        strokeWidth={1.5}
                      />
                      <span className="truncate font-medium">{workbook.fileName}</span>
                      <span className="text-[11px] text-blue-700/70 shrink-0">
                        {workbook.tables.length} 表
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          activeSession &&
                          updateSession(activeSession.id, (s) => ({ ...s, workbook: null }))
                        }
                        className="text-blue-600 hover:text-blue-900 shrink-0"
                        aria-label="移除工作簿"
                      >
                        <X className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    </div>
                  )}
                  {documents.map((doc) => (
                    <div
                      key={doc.docId}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-800 max-w-[240px]"
                    >
                      <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" strokeWidth={1.5} />
                      <span className="truncate font-medium">{doc.fileName}</span>
                      <span className="text-[11px] text-slate-400 shrink-0">
                        {doc.fileType.toUpperCase()}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          activeSession &&
                          updateSession(activeSession.id, (s) => ({
                            ...s,
                            documents: s.documents.filter((d) => d.docId !== doc.docId),
                          }))
                        }
                        className="text-slate-400 hover:text-slate-800 shrink-0"
                        aria-label={`移除 ${doc.fileName}`}
                      >
                        <X className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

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
                    isExperimentSession
                      ? experiments.length > 0
                        ? '换个问题直接发送，即按当前 A/B 配置再跑一轮；需要改变量可点下方「调整 A/B 变量」'
                        : '输入提示并发送，即运行这一轮对照实验（A、B 收到同一条提示，只差上面选的变量）'
                      : isCompareSession
                      ? '旧版对照会话已改为只读，请新建对照实验'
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
                  // 对比期间：不能停止，也不能发送新消息，只显示进行中
                  <button
                    type="button"
                    disabled
                    aria-label="对比进行中"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium opacity-40 cursor-not-allowed shrink-0 whitespace-nowrap"
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                    <span className="hidden sm:inline">对比中</span>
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
                      (isCompareSession && (!isExperimentSession || !activeDraftCheck.ok))
                    }
                    title={
                      isExperimentSession && !activeDraftCheck.ok
                        ? activeDraftCheck.error
                        : isBusy && !isCompareSession
                          ? '加入队列：当前任务结束后自动发送'
                          : undefined
                    }
                    onClick={() => handleSendMessage()}
                    aria-label={isExperimentSession ? '运行实验' : isBusy ? '加入队列' : '发送'}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span className="hidden sm:inline">{isExperimentSession ? '运行实验' : '发送'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1 gap-3">
              <span className="truncate">
                {isExperimentSession ? (
                  activeDraftCheck.ok ? (
                    <>{describeExperiment(draftToSpec(activeDraft, settings))}</>
                  ) : (
                    <>{activeDraftCheck.error}</>
                  )
                ) : isCompareSession ? (
                  <>旧版对照会话（只读）</>
                ) : (
                  <>
                    轻量路由: <code className="font-mono">{settings.lightweight.modelId}</code> · 升级兜底:{' '}
                    <code className="font-mono">{settings.escalation.modelId}</code>
                  </>
                )}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                {isExperimentSession && experiments.length > 0 && (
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
        workbook={workbook}
        documents={documents}
        contextConfig={contextConfig}
        onClose={() => setContextDrawerOpen(false)}
        onUpdateContextConfig={(next) => {
          if (!activeSession) return;
          updateSession(activeSession.id, (s) => ({ ...s, contextConfig: next }), false);
        }}
        onClearWorkbook={() => {
          if (!activeSession) return;
          updateSession(activeSession.id, (s) => ({ ...s, workbook: null }));
        }}
        onRemoveDocument={(docId) => {
          if (!activeSession) return;
          updateSession(activeSession.id, (s) => ({
            ...s,
            documents: s.documents.filter((d) => d.docId !== docId),
          }));
        }}
        onUpdateDocumentSummary={(updated) => {
          if (!activeSession) return;
          updateSession(activeSession.id, (s) => ({
            ...s,
            documents: s.documents.map((d) => (d.docId === updated.docId ? updated : d)),
          }));
        }}
        onAddManualDocument={(created) => {
          if (!activeSession) return;
          updateSession(activeSession.id, (s) => ({
            ...s,
            documents: [...s.documents, created],
          }));
        }}
        onQuickPrompt={(p) => handleSendMessage(p)}
      />

      {/* Unified Settings Modal (Gateway · Keys · DAG · Skills · Tools · Cognition) */}
      <UnifiedSettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        providers={providers}
        keys={keyStatuses}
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
