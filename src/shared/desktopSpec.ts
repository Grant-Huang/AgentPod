/**
 * 桌面设计规格（Spec）：设计会话里"先落实、再一次性生成"的核心对象。
 *
 * 为什么有它：生成整页桌面是重任务。让模型在一句提示词里自己猜，满意度和准确率都不稳；
 * 改成会话里维护一份结构化规格，生成只是"按规格出页面"，规格没落实不让生成。
 *
 * 边界（AGENTS.md：安全边界不外包给 Prompt）：
 *  - 模型只负责"提议"规格内容和要问用户的问题；
 *  - "能不能生成"由本文件的 `evaluateSpecReadiness` 确定性判定，服务端在生成入口强制；
 *  - 数据绑定是否真实存在由服务端对照世界能力卡片校验（见 server/desktopDesigner.ts 的 normalizeSpec）。
 *
 * 本文件在前后端共享：不得读取运行环境变量，也不得引用 Node 内置模块。
 */
import type { DesktopDesignPlan } from './desktopTypes.ts';

/** 一个需要用户回答的问题；有 options 时同时承担"2–3 个文字方案选一个"的职责 */
export interface DesktopSpecQuestion {
  /** 按位置生成（q1…），仅用于界面 key */
  id: string;
  text: string;
  /** 候选答案或方案；为空表示开放式提问 */
  options: Array<{ label: string; /** 方案的优缺点、所需数据是否具备等 */ detail?: string }>;
  /**
   * 关键问题：不回答就无法可靠生成（如"看哪条产线"）。
   * 非关键问题不阻止生成，生成时按默认假设处理，并在规格里留痕。
   */
  decisive: boolean;
}

export interface DesktopDesignSpec {
  /** 目标与使用场景：谁看、做什么决策 */
  goal: string;
  /** 页面区块 */
  sections: string[];
  /** 指标与口径 */
  metrics: string[];
  /** 计划绑定的世界操作（已由服务端核对确实存在） */
  bindings: Array<{ worldId: string; operationId: string; label: string; reason: string }>;
  /** 数据缺口：需求要的数据在已连接世界里没有。用户当场无法解决，不靠追问 */
  dataGaps: string[];
  /** 信息缺口：要用户回答的问题（最多 3 个，关键问题优先） */
  questions: DesktopSpecQuestion[];
  /** 为补全需求做的假设 */
  assumptions: string[];
}

export const SPEC_LIMITS = { items: 8, chars: 200, questions: 3, options: 4 } as const;

export function emptySpec(): DesktopDesignSpec {
  return { goal: '', sections: [], metrics: [], bindings: [], dataGaps: [], questions: [], assumptions: [] };
}

/**
 * 是否可以生成：
 *  - blocked：信息缺口，用户能补，必须先补；`blockers` 逐条写明还差什么
 *  - ready_with_gaps：信息齐全，但有数据缺口；允许带着生成，页面上这部分显示"未接入"
 *  - ready：可以直接生成
 */
export type SpecReadinessState = 'ready' | 'ready_with_gaps' | 'blocked';

export interface SpecReadiness {
  state: SpecReadinessState;
  /** 阻止生成的原因（信息缺口）；state 不是 blocked 时为空 */
  blockers: string[];
  /** 数据缺口，原样带出，供界面明说"这部分会显示未接入" */
  dataGaps: string[];
}

export function evaluateSpecReadiness(spec: DesktopDesignSpec): SpecReadiness {
  const blockers: string[] = [];

  if (!spec.goal.trim()) blockers.push('还没有明确要做什么（目标与使用场景）');
  if (spec.sections.length === 0 && spec.metrics.length === 0) {
    blockers.push('还没有确定页面区块或要看的指标');
  }
  // 有指标却没有任何数据来源、也没承认缺口：指标会变成凭空编造的数字
  if (spec.metrics.length > 0 && spec.bindings.length === 0 && spec.dataGaps.length === 0) {
    blockers.push('指标还没有数据来源：请说明数据从哪里来，或确认这些数据目前没有');
  }
  for (const q of spec.questions) {
    if (q.decisive) blockers.push(`待回答：${q.text}`);
  }

  if (blockers.length > 0) return { state: 'blocked', blockers, dataGaps: spec.dataGaps };
  return { state: spec.dataGaps.length > 0 ? 'ready_with_gaps' : 'ready', blockers: [], dataGaps: spec.dataGaps };
}

/**
 * 规格 → 设计思路：生成阶段沿用既有的 formatPlanForPrompt 与轮次里的「设计思路」展示，
 * 不再维护第二套提示词格式。非关键问题按"未回答，采用默认"记入假设，让页面如实体现。
 */
export function specToPlan(spec: DesktopDesignSpec): DesktopDesignPlan {
  const unanswered = spec.questions.filter((q) => !q.decisive).map((q) => `未确认：${q.text}（按常规做法处理）`);
  return {
    understanding: spec.goal,
    layout: spec.sections,
    metrics: spec.metrics,
    bindings: spec.bindings,
    gaps: spec.dataGaps,
    assumptions: [...spec.assumptions, ...unanswered].slice(0, SPEC_LIMITS.items),
  };
}
