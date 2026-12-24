/** 执行记录里每个模型步骤的运行摘要：(执行器, 模型, 思考深度)、Token 分解，以及共用的 Token / 耗时格式 */
import type { AgentRunRecord, ChatTraceItem, ThinkingEffort, TokenUsage } from './types.ts';

/** 开发测试阶段显示步骤里两处括号：运行摘要和 Token 分解；正式交付时改为 false，总 Token 与耗时不受影响 */
export const SHOW_STEP_RUNTIME: boolean = true;

export interface StepRuntime {
  agent: 'native' | 'pi';
  /** 实际下发的思考档位；'auto' 表示没有下发参数，由模型自己决定 */
  thinking: ThinkingEffort | 'auto';
}

/** 任务累计用量与上限；cost 为 Pi 按配置单价估算的费用 */
export interface StepBudget {
  used: number;
  limit: number;
  cost?: number;
}

const THINKING_TEXT: Record<StepRuntime['thinking'], string> = {
  off: '无思考', low: '思考低', medium: '思考中', high: '思考高', max: '思考最高', auto: '思考默认',
};

/** 统一以 k 为单位，保留一位小数；不足 0.1k 的非零值写成 <0.1k，避免看起来像 0 */
export function formatTokensK(n: number) {
  if (n > 0 && n < 50) return '<0.1k';
  return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
}

/** 输入含缓存命中部分；服务商没有返回缓存计数时写“—”，不当作 0 */
export function formatTokenBreakdown(usage: TokenUsage) {
  const hit = usage.cacheReadTokens;
  return `输入${formatTokensK(usage.promptTokens)}/输出${formatTokensK(usage.completionTokens)}/缓存命中${hit === undefined ? '—' : formatTokensK(hit)}`;
}

export function formatElapsed(ms: number) {
  const sec = Math.max(0, ms) / 1000;
  return sec < 60
    ? `${(Math.floor(sec * 10) / 10).toFixed(1)}s`
    : `${Math.floor(sec / 60)}m ${String(Math.floor(sec % 60)).padStart(2, '0')}s`;
}

/** 任务的执行耗时：各次运行之和，不含排队、等待审批和两次重试之间的空闲 */
export function runsDurationMs(runs: Pick<AgentRunRecord, 'startedAt' | 'endedAt'>[]) {
  return runs.reduce((sum, run) =>
    sum + (run.endedAt ? Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt)) : 0), 0);
}

export function formatStepRuntime(runtime: StepRuntime, modelId?: string) {
  return '(' + [
    runtime.agent,
    modelId,
    THINKING_TEXT[runtime.thinking],
  ].filter(Boolean).join(', ') + ')';
}

/**
 * 折叠标题后面的括号：当前用的模型，Pi 执行时前面加 pi，例如 (glm-5.3-flash)、(pi, glm-5.3-flash)。
 * 进行中按标题对应的那个步骤取模型；该步骤不调用模型（例如脚本节点）时不沿用上一步的模型。
 * 标题里已经写了模型名时不重复。没有可显示的内容时返回空串。
 */
export function formatTitleActor(title: string, traces: ChatTraceItem[], activeModel?: string) {
  const newestFirst = [...traces].reverse();
  const current = newestFirst.find((t) => t.status === 'running' && t.label === title);
  // 工具步骤（SQL、检索等）本身不带模型，仍显示发起它的模型
  const isModelStep = current !== undefined && ['model', 'dag', 'route'].includes(current.kind);
  const modelId = isModelStep ? current.modelId : current?.modelId ?? activeModel;
  // Pi 的工具步骤不带 runtime，取最近一个带 runtime 的步骤判断执行器
  const agent = (current?.runtime ?? newestFirst.find((t) => t.runtime)?.runtime)?.agent;
  const parts = [
    agent === 'pi' && 'pi',
    modelId && !title.includes(modelId) && modelId,
  ].filter(Boolean);
  return parts.length ? `(${parts.join(', ')})` : '';
}

/** 步骤说明后面的用量括号；输入含缓存命中，服务商没返回缓存计数时写“—” */
export function formatStepUsage(usage: TokenUsage, budget?: StepBudget) {
  return '（' + [
    `输入 ${usage.promptTokens} 缓存命中 ${usage.cacheReadTokens ?? '—'}`,
    `输出 ${usage.completionTokens}`,
    budget && `预算 ${formatTokensK(budget.limit)} 已用 ${((budget.used / budget.limit) * 100).toFixed(1)}%`,
    budget?.cost !== undefined && `预估费用 ${budget.cost.toFixed(6)}`,
  ].filter(Boolean).join(' · ') + '）';
}
