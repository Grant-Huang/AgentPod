import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  ArrowRight,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  Cpu,
  Database,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Globe,
  Layers,
  Lightbulb,
  Loader2,
  PanelLeftOpen,
  PenLine,
  Pencil,
  Plus,
  Send,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import {
  A2UIComponentGroup,
  InlineVisualCodeBlock,
  LinkedFilterBanner,
  SurfaceLinkProvider,
} from './components/A2UISurfaceRenderer';
import { ArtifactCard } from './components/ArtifactCard';
import { AgentPodLogo, ChatHistorySidebar } from './components/ChatHistorySidebar';
import { ContextDrawer, DEFAULT_CONTEXT_CONFIG } from './components/ContextDrawer';
import {
  type SettingsModalTab,
  UnifiedSettingsModal,
} from './components/UnifiedSettingsModal';
import { UserProfileModal } from './components/UserProfileModal';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type A2UIComponent,
  type ChatAttachmentChip,
  type ChatFontSize,
  type ChatMessage,
  type ChatSession,
  type ChatTraceItem,
  type GatewaySettings,
  type GlobalUsageStats,
  type IntentKind,
  type ModelTokenRecord,
  type ProviderStatus,
  type SessionContextConfig,
  type SkillDefinition,
  type SkillTemplate,
  type StreamEvent,
  type TokenUsage,
  type ToolDefinition,
  type UploadedDocumentSummary,
  type WorkbookSummary,
} from './shared/types';

const SETTINGS_STORAGE_KEY = 'agentpod_gateway_settings_v1';
const SESSIONS_STORAGE_KEY = 'agentpod_sessions_v1';
const USAGE_STORAGE_KEY = 'agentpod_usage_v1';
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

const EMPTY_USAGE_STATS: GlobalUsageStats = {
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalTokens: 0,
  totalRequests: 0,
  byModel: {},
  updatedAt: new Date().toISOString(),
};

function makeSessionId() {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function createEmptySession(
  title = '新会话',
  opts?: { pinned?: boolean; sampleKey?: 'ecommerce' | 'saas' }
): ChatSession {
  return {
    id: opts?.sampleKey ? `sample_${opts.sampleKey}_init` : makeSessionId(),
    title,
    pinned: opts?.pinned ?? false,
    archived: false,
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
          contextConfig: { ...DEFAULT_CONTEXT_CONFIG, ...(s.contextConfig || {}) },
          messages: (s.messages || []).map((m) => ({ ...m, isStreaming: false })),
        }));
        const firstActive =
          sanitized.find((s) => !s.archived && !s.pinned) ||
          sanitized.find((s) => !s.archived) ||
          sanitized[0];
        return { sessions: sanitized, activeId: firstActive.id };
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

function TraceAccordion({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const traces = message.traces || [];
  if (traces.length === 0) return null;

  const sqlCount = traces.filter((t) => t.kind === 'sql').length;
  const searchCount = traces.filter((t) => t.kind === 'search').length;
  const artifactCount = traces.filter((t) => t.kind === 'artifact').length;

  return (
    <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50/70 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-3 px-3.5 py-2 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100/60 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0 truncate">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
          )}
          <span className="font-medium text-slate-800 truncate">
            {message.isStreaming && message.liveStatus
              ? message.liveStatus
              : message.intent
                ? INTENT_LABELS[message.intent]
                : '执行轨迹'}
          </span>
          {message.matchedSkills && message.matchedSkills.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-blue-700 font-medium truncate">
                {message.matchedSkills.join(' / ')}
              </span>
            </>
          )}
          {!message.isStreaming && message.activeModel && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[11px] text-slate-600 truncate">
                {message.activeModel}
              </span>
            </>
          )}
          {sqlCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{sqlCount} 次 SQL</span>
            </>
          )}
          {searchCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{searchCount} 次联网</span>
            </>
          )}
          {artifactCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{artifactCount} 份产物</span>
            </>
          )}
          {!message.isStreaming && message.usage && message.usage.totalTokens > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0 text-slate-600 font-medium">
                消耗 {message.usage.totalTokens.toLocaleString('zh-CN')} tokens
              </span>
            </>
          )}
          {message.escalated && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 font-medium shrink-0">已触发熔断升级</span>
            </>
          )}
        </div>
        <span className="text-[11px] text-slate-400 shrink-0">
          {open ? '收起过程' : '查看路由与工具'}
        </span>
      </button>

      {open && (
        <div className="border-t border-slate-200 bg-white px-3.5 py-2.5 space-y-2.5">
          {traces.map((t) => {
            const metaParts = [
              t.tokens !== undefined && t.tokens > 0
                ? `消耗 ${t.tokens.toLocaleString('zh-CN')} tokens`
                : null,
              t.rowCount !== undefined ? `${t.rowCount} 行` : null,
              t.durationMs !== undefined ? `${t.durationMs}ms` : null,
            ].filter(Boolean);

            return (
              <div key={t.id} className="text-xs space-y-1">
                <div className="flex items-center justify-between gap-2 text-slate-700">
                  <div className="flex items-center gap-2 min-w-0">
                    {t.status === 'running' ? (
                      <Loader2
                        className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'escalation' ? (
                      <ShieldAlert
                        className="w-3.5 h-3.5 text-amber-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'model' ? (
                      <Cpu className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'sql' ? (
                      <Database
                        className={`w-3.5 h-3.5 shrink-0 ${
                          t.ok === false ? 'text-red-600' : 'text-blue-600'
                        }`}
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'search' ? (
                      <Globe className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'skill' ? (
                      <Blocks
                        className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'artifact' ? (
                      <Wrench className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : (
                      <GitBranch
                        className="w-3.5 h-3.5 text-slate-500 shrink-0"
                        strokeWidth={1.5}
                      />
                    )}
                    <span className="font-medium truncate">{t.label}</span>
                  </div>
                  {t.status === 'running' ? (
                    <span className="text-[11px] text-blue-600 shrink-0">进行中...</span>
                  ) : (
                    metaParts.length > 0 && (
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                        {metaParts.join(' · ')}
                      </span>
                    )
                  )}
                </div>
                {t.detail && <p className="text-[11px] text-slate-500 pl-5">{t.detail}</p>}
                {t.sql && (
                  <pre className="ml-5 p-2 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-800 overflow-x-auto">
                    {t.sql}
                  </pre>
                )}
              </div>
            );
          })}

          {!message.isStreaming && message.usage && message.usage.totalTokens > 0 && (
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
              <span>本轮模型消耗统计</span>
              <span>
                总计{' '}
                <strong className="font-mono font-semibold text-slate-800">
                  {message.usage.totalTokens.toLocaleString('zh-CN')}
                </strong>{' '}
                tokens（输入 {message.usage.promptTokens.toLocaleString('zh-CN')} · 输出{' '}
                {message.usage.completionTokens.toLocaleString('zh-CN')}）
              </span>
            </div>
          )}
        </div>
      )}
    </div>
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

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false);
  const [editingHeaderTitle, setEditingHeaderTitle] = useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = useState('');

  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [settings, setSettings] = useState<GatewaySettings>(loadInitialSettings);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsModalTab>('gateway');

  const [userModalOpen, setUserModalOpen] = useState(false);
  const [usageStats, setUsageStats] = useState<GlobalUsageStats>(loadInitialUsageStats);
  const [userMemoryNote, setUserMemoryNote] = useState<string>(loadInitialUserMemory);
  const [chatFontSize, setChatFontSize] = useState<ChatFontSize>(loadInitialChatFontSize);

  const [skills, setSkills] = useState<SkillDefinition[]>([]);
  const [skillTemplates, setSkillTemplates] = useState<SkillTemplate[]>([]);
  const [tools, setTools] = useState<ToolDefinition[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const composerWrapperRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [composerSpacerHeight, setComposerSpacerHeight] = useState(148);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );

  const messages = activeSession?.messages || [];
  const workbook = activeSession?.workbook || null;
  const documents = activeSession?.documents || [];
  const contextConfig = activeSession?.contextConfig || DEFAULT_CONTEXT_CONFIG;

  const topRecommendedSuggestion = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && !m.isStreaming && m.suggestions && m.suggestions.length > 0) {
        return m.suggestions[0];
      }
    }
    return '';
  }, [messages]);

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

  useEffect(() => {
    fetch('/api/gateway/providers')
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.providers)) {
          setProviders(data.providers);
        }
      })
      .catch(() => {});
    refreshSkills();
    refreshTools();
  }, [refreshSkills, refreshTools]);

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

  const handleDeleteSession = (sessionId: string) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== sessionId);
      if (filtered.length === 0) {
        const fresh = createEmptySession('新会话');
        setActiveSessionId(fresh.id);
        return [fresh];
      }
      if (sessionId === activeSessionId) {
        const nextPick = filtered.find((s) => !s.archived) || filtered[0];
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

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0 || !activeSession) return;
    const targetSessionId = activeSession.id;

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
      const isFirstUserTurn = session.messages.filter((m) => m.role === 'user').length === 0;
      if (!isFirstUserTurn || session.titleAutoGenerated || session.title !== '新会话') {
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

  const sendMessageToSession = async (session: ChatSession, promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || isStreaming) return;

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
    const historyWindow = Math.max(2, Math.min(30, sessCtx.historyWindow || 12));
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

    setIsStreaming(true);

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
        body: JSON.stringify({
          workbookId: session.workbook?.workbookId,
          docIds: session.documents.map((d) => d.docId),
          prompt: trimmed,
          history: historyPayload,
          settings,
          contextConfig: effectiveContextConfig,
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

          if (event.type === 'step') {
            const traceId = event.traceId || `tr_step_${event.step}_${Date.now()}`;
            const kind: ChatTraceItem['kind'] = event.phase === 'route' ? 'route' : 'model';
            updateAssistant((m) => {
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
            });
          } else if (event.type === 'step_done') {
            updateAssistant((m) => {
              const nextTraces = (m.traces || []).map((t) =>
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
              );
              return { ...m, traces: nextTraces };
            });
          } else if (event.type === 'route') {
            const routeDetail = [
              `编排结果: ${INTENT_LABELS[event.intent]}`,
              event.matchedSkills?.length ? `命中技能: ${event.matchedSkills.join('、')}` : '',
              event.reason || '',
            ]
              .filter(Boolean)
              .join(' · ');

            updateAssistant((m) => {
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
            });
          } else if (event.type === 'tool_call') {
            const isSkillTool =
              event.tool === 'install_skill' ||
              event.tool === 'import_skills_sh' ||
              event.tool === 'update_skill';
            const kind: ChatTraceItem['kind'] =
              event.tool === 'web_search'
                ? 'search'
                : event.tool === 'create_artifact'
                  ? 'artifact'
                  : isSkillTool
                    ? 'skill'
                    : event.tool === 'emit_report_ui'
                      ? 'model'
                      : 'sql';
            const traceId =
              event.traceId || `tr_${kind}_${Date.now()}_${Math.random()}`;
            const rawLabel = event.purpose || `正在执行 ${event.tool}`;
            const isSyncUiEmit = event.tool === 'emit_report_ui';
            const label = isSyncUiEmit ? toCompletedTraceLabel(rawLabel, true) : rawLabel;

            updateAssistant((m) => ({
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
            }));
          } else if (event.type === 'tool_result') {
            const isSkillTool =
              event.tool === 'install_skill' ||
              event.tool === 'import_skills_sh' ||
              event.tool === 'update_skill';
            const kind: ChatTraceItem['kind'] =
              event.tool === 'web_search'
                ? 'search'
                : event.tool === 'create_artifact'
                  ? 'artifact'
                  : isSkillTool
                    ? 'skill'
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
                        : event.ok
                          ? 'SQL 查询已完成'
                          : `SQL 执行失败: ${event.error || ''}`;

            updateAssistant((m) => {
              const existing = m.traces || [];
              const idx = event.traceId
                ? existing.findIndex((t) => t.id === event.traceId)
                : -1;
              if (idx >= 0) {
                const prev = existing[idx];
                const updated: ChatTraceItem = {
                  ...prev,
                  label: toCompletedTraceLabel(prev.label, event.ok),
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
                label: fallbackLabel,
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
            });
          } else if (event.type === 'escalation') {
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
            updateAssistant((m) => ({
              ...m,
              escalated: true,
              activeTier: 'escalation',
              activeProvider: event.toProvider,
              activeModel: event.toModel,
              liveStatus: liveLabel,
              traces: [...(m.traces || []), trace],
            }));
          } else if (event.type === 'text_delta') {
            finalReplyText += event.delta;
            updateAssistant((m) => ({
              ...m,
              content: m.content + event.delta,
            }));
          } else if (event.type === 'a2ui_surface') {
            updateAssistant((m) => ({
              ...m,
              surfaces: [...(m.surfaces || []), event.surface],
            }));
          } else if (event.type === 'artifact') {
            updateAssistant((m) => ({
              ...m,
              artifacts: [...(m.artifacts || []), event.artifact],
            }));
          } else if (event.type === 'sources') {
            updateAssistant((m) => ({
              ...m,
              sources: event.items,
            }));
          } else if (event.type === 'skill_installed') {
            refreshSkills();
            updateAssistant((m) => ({
              ...m,
              installedSkills: [...(m.installedSkills || []), event.skill],
            }));
          } else if (event.type === 'suggestions') {
            updateAssistant((m) => ({
              ...m,
              suggestions: event.items,
            }));
          } else if (event.type === 'done') {
            updateAssistant((m) => ({
              ...m,
              isStreaming: false,
              liveStatus: undefined,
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
            }));
            if (event.usage) {
              recordUsageIntoStats(targetSessionId, event.usage, event.usageBreakdown);
            }
          } else if (event.type === 'error') {
            updateAssistant((m) => ({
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
            }));
          }
        }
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
      const msg = err instanceof Error ? err.message : '流式处理中断';
      updateAssistant((m) => ({
        ...m,
        isStreaming: false,
        error: msg,
      }));
    } finally {
      setIsStreaming(false);
    }
  };

  const handleSendMessage = async (overridePrompt?: string) => {
    if (!activeSession) return;
    const text = (overridePrompt ?? input).trim();
    if (!text || isStreaming) return;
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
        accept=".xlsx,.xls,.docx,.pptx,.md,.markdown,.txt,.csv,.json,.html,.htm"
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
          sessions={sessions}
          activeSessionId={activeSessionId}
          totalGlobalTokens={usageStats.totalTokens}
          onCreateNewSession={() => createAndActivateNewSession()}
          onSelectSession={handleSelectSession}
          onTogglePinSession={handleTogglePin}
          onToggleArchiveSession={handleToggleArchive}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
          onCollapseSidebar={() => setSidebarOpen(false)}
          onOpenSettings={() => openUnifiedSettings('gateway')}
          onOpenUserModal={() => setUserModalOpen(true)}
        />
      )}

      {/* Right Column: Full-height Conversation Desktop */}
      <main className="flex-1 flex flex-col min-w-0 bg-white relative overflow-hidden">
        {/* Session Title Header Bar (h-12 aligned identically with Left Sidebar Top Row) */}
        <div className="h-12 shrink-0 px-4 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {!sidebarOpen && (
              <div className="flex items-center gap-2 shrink-0 pr-2 border-r border-slate-200">
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  title="展开会话历史"
                  aria-label="展开会话历史"
                  className="w-7 h-7 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors"
                >
                  <PanelLeftOpen className="w-4 h-4" strokeWidth={1.5} />
                </button>
                <AgentPodLogo className="w-4 h-4 text-blue-600" />
                <span className="text-xs font-bold text-slate-900 font-display hidden sm:inline">
                  AgentPod
                </span>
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
                    if (e.key === 'Enter') {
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

          <div className="flex items-center gap-3 shrink-0">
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
          <div className="mx-auto max-w-[900px] space-y-6">
            {isLoadingSample && messages.length === 0 ? (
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
              messages.map((msg) => (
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
                      <TraceAccordion message={msg} />

                      {msg.escalated && (
                        <div className="mb-3 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
                          <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.5} />
                          <span>
                            轻量模型触发熔断策略，已由强推理模型{' '}
                            <code className="font-mono font-semibold">{msg.activeModel}</code>{' '}
                            读取交接包接管完成。
                          </span>
                        </div>
                      )}

                      {msg.installedSkills && msg.installedSkills.length > 0 && (
                        <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 min-w-0">
                            <Blocks
                              className="w-4 h-4 text-emerald-600 shrink-0"
                              strokeWidth={1.5}
                            />
                            <span className="truncate">
                              技能库已更新：
                              <strong className="font-semibold">
                                {msg.installedSkills.map((s) => s.name).join('、')}
                              </strong>
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => openUnifiedSettings('skills')}
                            className="text-emerald-700 hover:underline font-medium shrink-0"
                          >
                            在设置·技能中心查看
                          </button>
                        </div>
                      )}

                      {msg.isStreaming &&
                        !msg.content &&
                        (msg.surfaces?.length || 0) === 0 &&
                        (msg.artifacts?.length || 0) === 0 && (
                          <div className="flex items-center gap-2.5 py-2 text-xs text-slate-500">
                            <Loader2
                              className="w-4 h-4 animate-spin text-blue-600"
                              strokeWidth={1.5}
                            />
                            <span>
                              {msg.liveStatus ||
                                `正在路由（${msg.activeModel || settings.lightweight.modelId}）`}
                              ...
                            </span>
                          </div>
                        )}

                      <InlineMessageBody
                        message={msg}
                        fontSize={chatFontSize}
                        onDrillDown={(drillPrompt) => handleSendMessage(drillPrompt)}
                      />

                      {msg.artifacts && msg.artifacts.length > 0 && (
                        <div className="mt-3 space-y-2">
                          {msg.artifacts.map((art) => (
                            <ArtifactCard key={art.artifactId} artifact={art} />
                          ))}
                        </div>
                      )}

                      {msg.sources && msg.sources.length > 0 && (
                        <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                            <Globe className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                            <span>联网检索参考来源</span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {msg.sources.map((src, idx) => (
                              <a
                                key={idx}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50/50 hover:bg-blue-50/50 hover:border-blue-300 text-xs text-slate-700 hover:text-blue-700 transition-colors"
                              >
                                <span className="truncate">{src.title}</span>
                                <ExternalLink
                                  className="w-3 h-3 shrink-0 text-slate-400"
                                  strokeWidth={1.5}
                                />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      {msg.error && (
                        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                          <span>{msg.error}</span>
                        </div>
                      )}

                      {!msg.isStreaming && msg.suggestions && msg.suggestions.length > 0 && (
                        <div className="mt-3 flex items-center gap-2">
                          <SuggestionDropdownButton
                            suggestions={msg.suggestions}
                            disabled={isStreaming}
                            onSelect={(sug) => handleSendMessage(sug)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))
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
                  title="上传文件（支持 .xlsx, .docx, .pptx, .md, .txt, .csv 等）"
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
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  placeholder={
                    topRecommendedSuggestion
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

                <button
                  type="button"
                  disabled={!input.trim() || isStreaming}
                  onClick={() => handleSendMessage()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0 whitespace-nowrap"
                >
                  {isStreaming ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                  <span className="hidden sm:inline">发送</span>
                </button>
              </div>
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1 gap-3">
              <span className="truncate">
                轻量路由: <code className="font-mono">{settings.lightweight.modelId}</code> · 升级兜底:{' '}
                <code className="font-mono">{settings.escalation.modelId}</code>
              </span>
              <div className="flex items-center gap-3 shrink-0">
                {messages.length >= 2 && (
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

      {/* Drag & Drop Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-blue-950/20 backdrop-blur-[1px] flex items-center justify-center p-6 pointer-events-none">
          <div className="rounded-xl border-2 border-dashed border-blue-600 bg-white px-10 py-8 text-center shadow-lg">
            <Plus className="w-10 h-10 text-blue-600 mx-auto" strokeWidth={1.5} />
            <div className="mt-3 text-sm font-semibold text-slate-900">
              松开即可解析并附加到当前会话上下文
            </div>
            <p className="mt-1 text-xs text-slate-500">
              支持 .xlsx、.docx、.pptx、.md、.txt、.csv、.json、.html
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

      {/* Unified Settings Modal (Gateway · Skills · Tools) */}
      <UnifiedSettingsModal
        open={settingsModalOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        providers={providers}
        skills={skills}
        templates={skillTemplates}
        tools={tools}
        onClose={() => setSettingsModalOpen(false)}
        onSaveSettings={handleSaveSettings}
        onRefreshSkills={refreshSkills}
        onRefreshTools={refreshTools}
        onHandoffToNewSession={handleHandoffToNewSession}
      />

      {/* User Profile & Token Usage Modal */}
      <UserProfileModal
        open={userModalOpen}
        usageStats={usageStats}
        currentSessionUsage={activeSession?.tokenUsage}
        userMemoryNote={userMemoryNote}
        chatFontSize={chatFontSize}
        onClose={() => setUserModalOpen(false)}
        onSaveMemoryNote={handleSaveUserMemory}
        onChangeChatFontSize={handleChangeChatFontSize}
        onResetUsage={() => setUsageStats(EMPTY_USAGE_STATS)}
      />
    </div>
  );
}
