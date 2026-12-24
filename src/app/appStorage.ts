/** 浏览器本地存储：设置、会话、用量、个人记忆与字号的键名、默认值和首次加载。 */
import { DEFAULT_CONTEXT_CONFIG } from '../components/ContextDrawer';
import { closeRunningTraces, stripProvisionalTaskAck } from '../shared/chatStreamReducer';
import {
  DEFAULT_GATEWAY_SETTINGS,
  DEFAULT_PI_CONFIG,
  normalizeRoutingStrategy,
  type ChatFontSize,
  type ChatSession,
  type CognitionSnapshotView,
  type GatewaySettings,
  type GlobalUsageStats,
} from '../shared/types';

export const SETTINGS_STORAGE_KEY = 'agentpod_gateway_settings_v1';

export const SESSIONS_STORAGE_KEY = 'agentpod_sessions_v1';

export const USAGE_STORAGE_KEY = 'agentpod_usage_v1';

export const SIDEBAR_OPEN_STORAGE_KEY = 'agentpod.sidebar.open';

export const SIDEBAR_WIDTH_STORAGE_KEY = 'agentpod.sidebar.width';

export const USER_MEMORY_STORAGE_KEY = 'agentpod_user_memory_v1';

export const FONT_SIZE_STORAGE_KEY = 'agentpod_font_size_v1';

export const EMPTY_USAGE_STATS: GlobalUsageStats = {
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalTokens: 0,
  totalRequests: 0,
  byModel: {},
  updatedAt: new Date().toISOString(),
};

export const EMPTY_COGNITION_SNAPSHOT: CognitionSnapshotView = {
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

export function createEmptySession(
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

export function loadInitialSettings(): GatewaySettings {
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

export function loadInitialSessions(): { sessions: ChatSession[]; activeId: string } {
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

export function loadInitialUsageStats(): GlobalUsageStats {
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

export function loadInitialUserMemory(): string {
  try {
    return localStorage.getItem(USER_MEMORY_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function loadInitialChatFontSize(): ChatFontSize {
  try {
    const val = localStorage.getItem(FONT_SIZE_STORAGE_KEY) as ChatFontSize | null;
    if (val === 'xs' || val === 'sm' || val === 'base' || val === 'lg') return val;
  } catch {
    // Ignore
  }
  return 'sm';
}
