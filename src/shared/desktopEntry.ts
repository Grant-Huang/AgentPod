/**
 * 工作桌面入口决策。只根据清单状态、上次运行桌面、置顶和草稿选择界面，
 * 不创建会话、不打开设计器。前后端测试共用，不依赖 DOM 或 Node 模块。
 */

export type DesktopListStatus = 'loading' | 'failed' | 'ready';

export type DesktopSuggestionKind = 'layout' | 'preview' | 'organize' | 'assets' | 'start_chat';

export interface DesktopEntryDesktop {
  id: string;
  pinned?: boolean;
}

export interface DesktopEntryDrafts {
  /** 已收集、尚未排版的组件数 */
  componentCount?: number;
  /** 已有布局预览草稿 */
  layoutPreview?: boolean;
  /** 有可整理的历史摘要 */
  historyAvailable?: boolean;
  /** 有可用业务资产或技能 */
  usableAssets?: boolean;
  /** 服务端已按当前来源核对、可以直接选用的分析条数；还没核对完时不传 */
  suggestionCount?: number;
  /** 用户关闭个性化时，不暗示读过历史 */
  personalizationOff?: boolean;
}

export interface DesktopEntryInput {
  listStatus: DesktopListStatus;
  desktops: DesktopEntryDesktop[];
  lastRuntimeId?: string | null;
  drafts?: DesktopEntryDrafts;
}

export interface DesktopSuggestionCopy {
  suggestion: DesktopSuggestionKind;
  title: string;
  detail: string;
  actionLabel: string;
}

export type DesktopEntryDecision =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'run'; desktopId: string }
  | ({ kind: 'suggest' } & DesktopSuggestionCopy);

const SUGGESTIONS: Record<DesktopSuggestionKind, Omit<DesktopSuggestionCopy, 'suggestion'>> = {
  layout: {
    title: '已收集的组件要帮你排好桌面吗？',
    detail: '只整理你已经选中的内容，不会新建设计会话。',
    actionLabel: '自动布局',
  },
  preview: {
    title: '继续上次的桌面预览？',
    detail: '预览尚未启用，确认前不会改动正式桌面。',
    actionLabel: '继续预览',
  },
  organize: {
    title: '要根据以往的工作帮你整理一个桌面吗？',
    detail: '我可以从你常看的指标和分析中挑出适合每天看的内容。',
    actionLabel: '帮我整理',
  },
  assets: {
    title: '要看看这些数据和文档适合支持哪些日常工作吗？',
    detail: '先查看已接入的业务连接、技能和工作流。',
    actionLabel: '看看建议',
  },
  start_chat: {
    title: '想每天了解什么？从一次对话开始。',
    detail: '现在没有可直接打开的工作桌面。',
    actionLabel: '开始对话',
  },
};

function suggestion(kind: DesktopSuggestionKind): Extract<DesktopEntryDecision, {kind:'suggest'}> {
  return { kind: 'suggest', suggestion: kind, ...SUGGESTIONS[kind] };
}

/** 上次运行桌面仍在清单中则恢复它，否则置顶，再否则清单首项。 */
export function resolveRuntimeDesktopId(
  desktops: DesktopEntryDesktop[],
  lastRuntimeId?: string | null,
): string | null {
  if (desktops.length === 0) return null;
  if (lastRuntimeId && desktops.some((desktop) => desktop.id === lastRuntimeId)) return lastRuntimeId;
  const pinned = desktops.find((desktop) => desktop.pinned);
  return pinned?.id ?? desktops[0]?.id ?? null;
}

export function decideDesktopEntry(input: DesktopEntryInput): DesktopEntryDecision {
  if (input.listStatus === 'loading') return { kind: 'loading' };
  if (input.listStatus === 'failed') return { kind: 'failed' };

  const runtimeId = resolveRuntimeDesktopId(input.desktops, input.lastRuntimeId);
  if (runtimeId) return { kind: 'run', desktopId: runtimeId };

  const drafts = input.drafts ?? {};
  if (drafts.layoutPreview) return suggestion('preview');
  if ((drafts.componentCount ?? 0) > 0) return { ...suggestion('layout'), title: `已收集 ${drafts.componentCount} 个组件`, actionLabel: '自动布局' };
  if (!drafts.personalizationOff && drafts.historyAvailable) return suggestion('organize');
  if ((drafts.suggestionCount ?? 0) > 0) {
    return { ...suggestion('assets'), title: `按已接入的数据，有 ${drafts.suggestionCount} 项分析可选`, detail: '选一项就能做成工作桌面，确认前不会生成。', actionLabel: '查看全部' };
  }
  if (drafts.usableAssets) return suggestion('assets');
  return suggestion('start_chat');
}

/** 迟到的清单响应不得覆盖更新的一次读取。 */
export function isCurrentDesktopListRequest(latestRequestId: string, responseRequestId: string): boolean {
  return latestRequestId.length > 0 && latestRequestId === responseRequestId;
}
