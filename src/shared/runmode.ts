import { tokenPolicy } from './tokenPolicy.ts';
/**
 * 对照实验的运行方式（同时/串行、先后顺序、工具结果是否共用）的纯逻辑。
 * 前后端共用：前端决定并记录，服务端只做规整后在评审报告里披露。
 *
 * 为什么需要串行：A、B 同时跑时会互相抢占模型（本地单卡排队）或一起撞限流，
 * 实测耗时被对方拖慢；谁先抢到共用的工具结果也是随机的。串行让两侧各自独占，耗时更接近真实。
 * 先后随机并记录：固定 A 先会让 A 永远处在同一位置，造成系统性偏差。
 */
import type { RunInfo } from './types.ts';

/** 缺省（旧实验）：同时运行、工具结果共用 */
export const DEFAULT_RUN: RunInfo = { mode: 'parallel', shareToolResults: true };

/** 抽取串行时的运行顺序。rand 可注入，便于测试；< 0.5 先 A，否则先 B */
export function chooseRunOrder(rand: () => number = Math.random): ['a' | 'b', 'a' | 'b'] {
  return rand() < 0.5 ? ['a', 'b'] : ['b', 'a'];
}

/** 由用户在配置区的选项得出本轮的运行方式（串行时当场抽取顺序） */
export function buildRunInfo(
  opts: { tokenPolicy?: RunInfo['tokenPolicy']; serial: boolean; shareToolResults: boolean },
  rand: () => number = Math.random
): RunInfo {
  const budget = opts.tokenPolicy ? { tokenPolicy: tokenPolicy(opts.tokenPolicy) } : {};
  return opts.serial
    ? { ...budget, mode: 'serial', order: chooseRunOrder(rand), shareToolResults: opts.shareToolResults }
    : { ...budget, mode: 'parallel', shareToolResults: opts.shareToolResults };
}

/** 一句话描述，用于实验卡、评审报告与建议 */
export function describeRunInfo(run: RunInfo | undefined): string {
  const r = run ?? DEFAULT_RUN;
  const how =
    r.mode === 'serial' && r.order
      ? `串行运行，先 ${r.order[0].toUpperCase()} 后 ${r.order[1].toUpperCase()}（顺序随机）`
      : '两侧同时运行';
  const policy = r.tokenPolicy;
  const budget = !policy ? '' : policy.mode === 'strict' ? ' · 严格预算 ' + policy.target :
    ' · 弹性目标 ' + policy.target + '，安全上限 ' + policy.cap;
  return `${how}${budget}；工具结果${r.shareToolResults ? '共用（相同输入只执行一次）' : '不共用（两侧各自执行）'}`;
}

/** 规整来自请求体的运行方式；不合法返回 undefined（评审报告就不披露这一项，而不是编一个） */
export function sanitizeRunInfo(raw: unknown): RunInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (r.mode !== 'parallel' && r.mode !== 'serial') return undefined;
  if (typeof r.shareToolResults !== 'boolean') return undefined;
  const budget = r.tokenPolicy ? { tokenPolicy: tokenPolicy(r.tokenPolicy) } : {};
  if (r.mode === 'parallel') return { ...budget, mode: 'parallel', shareToolResults: r.shareToolResults };
  const o = r.order;
  const valid =
    Array.isArray(o) && o.length === 2 && (o[0] === 'a' || o[0] === 'b') && (o[1] === 'a' || o[1] === 'b') && o[0] !== o[1];
  // 串行必须有合法的先后顺序，否则无法如实披露
  if (!valid) return undefined;
  return { ...budget, mode: 'serial', order: [o[0], o[1]] as ['a' | 'b', 'a' | 'b'], shareToolResults: r.shareToolResults };
}
