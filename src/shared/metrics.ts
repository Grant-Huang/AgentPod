/**
 * 对照的"实测值"量化：只用运行时真实记录到的数据（耗时、Token、调用次数、失败次数……），
 * 不含任何模型打分。和评审指标（质量打分）互补：评审回答"好不好"，这里回答"花了多少"。
 *
 * 数据来源都是已落在消息上的字段：usage（Token）、traces（步骤日志）、sources、content。
 * 耗时是前端从发出请求到收到 done/error 的实测墙钟时间，包含排队和网络，不是纯模型耗时。
 *
 * 可比性提醒：同一轮对照里，两侧用相同输入调用同一个工具时只真正执行一次（见 server/sharedResults.ts），
 * 后到的一侧"复用"结果，它的耗时与用量不含这一步的真实成本。sharedSteps 记录这类步骤的数量，
 * 界面和建议必须据此提示"成本对比偏乐观"，而不是把它当成该侧更快。
 */
import type { ChatMessage, ChatTraceItem, TokenUsage } from './types.ts';
import { COST_GAP_PCT } from './advice.ts';

/** 一侧的实测值；缺数据的项为 undefined，不编造 */
export interface SideMetrics {
  durationMs?: number;
  /** 首个可见输出耗时（ms） */
  firstOutputMs?: number;
  newInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** 调用模型的次数（路由、编排、生成、摘要、DAG 节点等各算一次）；日志里没有就是 0 */
  modelCalls: number;
  /** SQL 查询次数 / 其中失败次数 */
  sqlCalls: number;
  sqlErrors: number;
  /** 联网检索次数 / 其中失败次数 */
  searchCalls: number;
  searchErrors: number;
  /** 工具步数（SQL / 检索 / 外部世界 / 产物 / 技能 / DAG / Pi 工具等） */
  toolSteps: number;
  /** 产出文件数量 */
  artifactsCount: number;
  /** 实际执行路径（如 direct → pi） */
  executionPath?: string;
  /** 路由降级说明 */
  routingDegraded?: string;
  /** 全部步骤数（含路由、技能命中等日志项） */
  steps: number;
  escalated: boolean;
  /** 最终输出的字数（不含图表等结构化产物） */
  outputChars: number;
  sourcesCount: number;
  /** 复用了对照另一侧结果的步骤数：这些步骤的耗时与用量不计入本侧 */
  sharedSteps: number;
  error?: string;
}

const SHARED_MARK = '复用对照另一侧';

/** 该侧在对照实验中被拦截的写入动作（一句话描述列表）。没有时返回空数组 */
export function blockedWritesOf(msg: ChatMessage | undefined): string[] {
  return (msg?.traces ?? []).map((t) => t.blockedWrite).filter((s): s is string => Boolean(s));
}

const TOOL_KINDS = new Set(['sql', 'search', 'world', 'artifact', 'skill', 'dag', 'memory', 'soul', 'gap']);

/** 从一条助手消息（加上前端实测的耗时）算出该侧的实测值 */
export function computeSideMetrics(msg: ChatMessage, durationMs?: number): SideMetrics {
  const traces: ChatTraceItem[] = msg.traces ?? [];
  const failed = (t: ChatTraceItem) => t.ok === false || t.status === 'error';
  const usage: TokenUsage | undefined = msg.usage;
  const toolSteps = traces.filter(
    (t) =>
      TOOL_KINDS.has(t.kind) ||
      (t.kind === 'model' && (t.id.startsWith('trace_pi_') || (t.label ?? '').startsWith('Pi 工具 ')))
  ).length;
  return {
    durationMs,
    firstOutputMs: msg.firstOutputMs,
    newInputTokens: usage?.newInputTokens,
    cacheReadTokens: usage?.cacheReadTokens,
    cacheWriteTokens: usage?.cacheWriteTokens,
    promptTokens: usage?.promptTokens,
    completionTokens: usage?.completionTokens,
    totalTokens: usage?.totalTokens,
    // 模型调用：生成步骤（kind=model），以及任何记录了 Token 的步骤（路由、DAG 节点、检索后的摘要等）。
    // 规则路由、纯 SQL/检索这类没有 Token 记录的步骤不算。
    modelCalls: traces.filter((t) => (t.kind === 'model' && !t.id.startsWith('trace_pi_') && !t.label?.startsWith('Pi 工具 ')) || (t.tokens ?? 0) > 0).length,
    sqlCalls: traces.filter((t) => t.kind === 'sql' && !t.blockedWrite).length,
    sqlErrors: traces.filter((t) => t.kind === 'sql' && !t.blockedWrite && failed(t)).length,
    searchCalls: traces.filter((t) => t.kind === 'search').length,
    searchErrors: traces.filter((t) => t.kind === 'search' && failed(t)).length,
    toolSteps,
    artifactsCount: msg.artifacts?.length ?? 0,
    executionPath: msg.executionPath?.length ? msg.executionPath.join(' → ') : undefined,
    routingDegraded: msg.routingDegraded,
    steps: traces.length,
    escalated: Boolean(msg.escalated),
    outputChars: (msg.content ?? '').length,
    sourcesCount: msg.sources?.length ?? 0,
    sharedSteps: traces.filter((t) => `${t.detail ?? ''}${t.label ?? ''}`.includes(SHARED_MARK)).length,
    error: msg.error,
  };
}

/** 一行对比：数值、变化与"哪边更省"。better 只在差距达到阈值时给出，中性指标永远为 null */
export interface MetricRow {
  id: string;
  label: string;
  unit: string;
  a?: number;
  b?: number;
  /** B 相对 A 的变化百分比（A 为 0 或缺数据时为 null） */
  deltaPct: number | null;
  /** 越小越好的指标里，差距明显的那一侧；其余为 null */
  better: 'a' | 'b' | null;
  /** 该行可比性/解读上的提醒 */
  note?: string;
}

const pct = (a?: number, b?: number): number | null => {
  if (a === undefined || b === undefined || a <= 0) return null;
  return Math.round(((b - a) / a) * 1000) / 10;
};

/**
 * 两侧实测值逐项对比。
 * 越小越好的指标（耗时、Token、调用次数、失败次数、步骤数）：相对差距 ≥ COST_GAP_PCT，
 * 或在基数为 0 时绝对差 ≥ 1，才标出更省的一侧——避免对噪声级别的差异下结论。
 */
export function compareMetrics(a: SideMetrics, b: SideMetrics): MetricRow[] {
  const sharedNote =
    a.sharedSteps + b.sharedSteps > 0
      ? `有 ${a.sharedSteps + b.sharedSteps} 个步骤复用了另一侧的结果，复用方的耗时与用量不含这些步骤，对比偏乐观。`
      : undefined;
  const row = (
    id: string,
    label: string,
    unit: string,
    va: number | undefined,
    vb: number | undefined,
    lowerIsBetter: boolean,
    note?: string
  ): MetricRow => {
    const deltaPct = pct(va, vb);
    let better: MetricRow['better'] = null;
    if (lowerIsBetter && va !== undefined && vb !== undefined && va !== vb) {
      const significant = va > 0 ? Math.abs(((vb - va) / va) * 100) >= COST_GAP_PCT : Math.abs(vb - va) >= 1;
      if (significant) better = vb < va ? 'b' : 'a';
    }
    return { id, label, unit, a: va, b: vb, deltaPct, better, note };
  };
  return [
    row('firstOutput', '首字延迟', 'ms', a.firstOutputMs, b.firstOutputMs, true),
    row('duration', '总耗时', 'ms', a.durationMs, b.durationMs, true, sharedNote),
    row('totalTokens', '总 Token', 'tok', a.totalTokens, b.totalTokens, true, sharedNote),
    row('newInputTokens', '新增输入', 'tok', a.newInputTokens, b.newInputTokens, true),
    row('cacheReadTokens', '缓存命中', 'tok', a.cacheReadTokens, b.cacheReadTokens, false),
    row('cacheWriteTokens', '缓存写入', 'tok', a.cacheWriteTokens, b.cacheWriteTokens, false),
    row('completionTokens', '模型输出', 'tok', a.completionTokens, b.completionTokens, true),
    row('toolSteps', '工具步数', '步', a.toolSteps, b.toolSteps, true),
    row('artifactsCount', '产出文件', '个', a.artifactsCount, b.artifactsCount, false),
    row('modelCalls', '模型调用', '次', a.modelCalls, b.modelCalls, true),
    row('sqlCalls', 'SQL 查询', '次', a.sqlCalls, b.sqlCalls, false),
    row('sqlErrors', 'SQL 失败', '次', a.sqlErrors, b.sqlErrors, true),
    row('searchCalls', '联网检索', '次', a.searchCalls, b.searchCalls, false),
    row('searchErrors', '检索失败', '次', a.searchErrors, b.searchErrors, true),
    row('steps', '过程步骤', '步', a.steps, b.steps, true),
    row('escalated', '升级重推理', '次', a.escalated ? 1 : 0, b.escalated ? 1 : 0, true),
    row('outputChars', '输出字数', '字', a.outputChars, b.outputChars, false),
    row('sourcesCount', '引用来源', '条', a.sourcesCount, b.sourcesCount, false),
  ];
}
