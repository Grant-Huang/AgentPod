/**
 * 多轮会话滚动结构化摘要与水位压缩。
 *
 * - 只在「窗口外未压缩消息 ≥ 4 条 且 估算 Token ≥ 1500」时触发一次轻量模型增量压缩；
 * - 平时 0 额外模型调用、0 额外延迟；
 * - 压缩失败时优雅降级为保留旧摘要，绝不阻断主对话流程。
 */
import type { ModelEndpointConfig } from '../../src/shared/types.ts';
import { invokeGatewayModel } from '../gateway.ts';

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export const COMPACTION_MIN_OVERFLOW_MSGS = 4;
export const COMPACTION_TOKEN_THRESHOLD = 1500;
export const COMPACTION_MAX_SUMMARY_CHARS = 800;

const PROVISIONAL_ACK_RE =
  /^(?:我来处理：「[^」\n]*」。后台执行中，你可以继续提问，完成后结果会回到本会话。|收到，这是一个需要多步骤自主执行的任务，我在后台处理：「[^」\n]*」。你可以继续提问，完成后结果会回到本会话。|[^\n]*（后台执行中，你可以继续提问）)(?:\r?\n)*/;

const COMPACTION_SYSTEM_PROMPT = `你是会话上下文压缩助手。请将「已有摘要」与「新增待压缩对话」增量合并为一份精炼、客观、可复用的中文结构化摘要。
要求：
1. 总长度控制在 600 字以内，只保留可验证事实，不要把推测写成已确认结论。
2. 固定使用以下五段（某段无内容时写“无”）：
- 目标与进展：
- 已拍板决策与口径：
- 关键事实与引用（表名/文件名/产物名）：
- 已否决或失败方案：
- 未完成事项与下一步：
3. 不要输出开场白、代码块或额外解释。`;

/** 剥离大代码块、临时确认语与多余空行，避免噪音占满压缩或上下文预算 */
export function stripNoisyHistoryContent(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(PROVISIONAL_ACK_RE, '')
    .replace(/```[\s\S]*?```/g, '[已省略代码块/内嵌组件]')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 粗略估算文本 Token（CJK 约 1 token/字，ASCII 约 0.25 token/字） */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) > 127) cjk++;
    else other++;
  }
  return Math.ceil(cjk + other * 0.25);
}

export interface CompactHistoryParams {
  history: HistoryTurn[];
  existingSummary?: string;
  existingSummarizedCount?: number;
  historyWindow: number;
  endpoint: ModelEndpointConfig;
  isolated?: boolean;
  signal?: AbortSignal;
  /** 测试注入用；缺省调用网关轻量模型 */
  summarizer?: (args: {
    systemInstruction: string;
    userText: string;
    signal?: AbortSignal;
  }) => Promise<string>;
}

export interface CompactHistoryResult {
  usage?: import('../../src/shared/types.ts').TokenUsage;
  summary?: string;
  summarizedCount: number;
  recentHistory: HistoryTurn[];
  compacted: boolean;
}

export async function compactConversationHistory(
  params: CompactHistoryParams
): Promise<CompactHistoryResult> {
  const windowSize = Math.max(2, Math.min(30, Math.round(params.historyWindow || 6)));
  const baseCount =
    typeof params.existingSummarizedCount === 'number' &&
    Number.isFinite(params.existingSummarizedCount) &&
    params.existingSummarizedCount > 0
      ? Math.floor(params.existingSummarizedCount)
      : 0;
  const cleanExisting = params.existingSummary?.trim() || undefined;
  const all = Array.isArray(params.history)
    ? params.history.filter(
        (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
      )
    : [];
  const recentHistory = all.slice(-windowSize);

  // 隔离模式不携带也不压缩企业历史摘要
  if (params.isolated) {
    return {
      summary: undefined,
      summarizedCount: baseCount,
      recentHistory,
      compacted: false,
    };
  }

  const overflowCount = Math.max(0, all.length - windowSize);
  if (overflowCount < COMPACTION_MIN_OVERFLOW_MSGS) {
    return {
      summary: cleanExisting,
      summarizedCount: baseCount,
      recentHistory,
      compacted: false,
    };
  }

  const overflow = all.slice(0, overflowCount);
  const formattedOverflow = overflow
    .map((m, idx) => {
      const cleaned = stripNoisyHistoryContent(m.content);
      const clipped = cleaned.length > 1200 ? `${cleaned.slice(0, 1200)}…` : cleaned;
      return `${idx + 1}. ${m.role === 'user' ? '用户' : '助手'}：${clipped}`;
    })
    .filter((line) => line.length > 6)
    .join('\n');

  if (estimateTokens(formattedOverflow) < COMPACTION_TOKEN_THRESHOLD) {
    return {
      summary: cleanExisting,
      summarizedCount: baseCount,
      recentHistory,
      compacted: false,
    };
  }

  const userText = [
    `【已有摘要】\n${cleanExisting || '（无）'}`,
    `【新增待压缩对话（共 ${overflow.length} 条）】\n${formattedOverflow}`,
  ].join('\n\n');

  try {
    const response = params.summarizer
      ? await params.summarizer({
          systemInstruction: COMPACTION_SYSTEM_PROMPT,
          userText,
          signal: params.signal,
        })
      : await invokeGatewayModel({
            endpoint: params.endpoint,
            tier: 'lightweight',
            systemInstruction: COMPACTION_SYSTEM_PROMPT,
            messages: [{ role: 'user', text: userText }],
            allowTools: false,
            signal: params.signal,
          });
    const raw = typeof response === 'string' ? response : response.text;
    const usage = typeof response === 'string' ? undefined : response.usage;

    const nextSummary = (raw || '').trim();
    if (!nextSummary) {
      return { usage, summary: cleanExisting, summarizedCount: baseCount, recentHistory, compacted: false };
    }
    const clipped =
      nextSummary.length > COMPACTION_MAX_SUMMARY_CHARS
        ? `${nextSummary.slice(0, COMPACTION_MAX_SUMMARY_CHARS)}…`
        : nextSummary;
    return {
      ...(usage ? {usage} : {}),
      summary: clipped,
      summarizedCount: baseCount + overflow.length,
      recentHistory,
      compacted: true,
    };
  } catch {
    // 压缩失败不阻断主对话：沿用旧摘要继续执行
    return {
      summary: cleanExisting,
      summarizedCount: baseCount,
      recentHistory,
      compacted: false,
    };
  }
}
