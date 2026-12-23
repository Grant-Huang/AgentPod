/** 执行记录里每个模型步骤的运行摘要：(执行器, 模型, 思考深度, 上下文) */
import type { ThinkingEffort } from './types.ts';

export interface StepRuntime {
  agent: 'native' | 'pi';
  /** 实际下发的思考档位；'auto' 表示没有下发参数，由模型自己决定 */
  thinking: ThinkingEffort | 'auto';
  /** 一个步骤里调用了多次模型：用量是合计值，不能当作单次上下文显示 */
  aggregate?: boolean;
  /** 模型的上下文窗口，已知时与实际输入一起显示 */
  window?: number;
}

const THINKING_TEXT: Record<StepRuntime['thinking'], string> = {
  off: '无思考', low: '思考低', medium: '思考中', high: '思考高', max: '思考最高', auto: '思考默认',
};

/** contextTokens 是这次调用实际输入的 Token 数（不是模型的窗口大小）；调用结束前未知则省略 */
export function formatStepRuntime(runtime: StepRuntime, modelId?: string, contextTokens?: number) {
  const short = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
  const context = contextTokens && !runtime.aggregate
    ? '上下文' + short(contextTokens) + (runtime.window ? '/' + short(runtime.window) : '')
    : '';
  return '(' + [runtime.agent, modelId, THINKING_TEXT[runtime.thinking], context].filter(Boolean).join(', ') + ')';
}
