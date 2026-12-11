/**
 * 评测之后的"建议"（确定性部分）：由代码按固定规则从评测报告 + 实际用量得出，不让模型自由发挥。
 *
 * 设计原则：
 *  - 一次对照只是一个样本：证据不足时宁可给"证据不足"，也不据此鼓励改全局配置；
 *  - 成本（Token、耗时）只用真实用量，不估算；
 *  - 永远不自动应用任何设置——"下一步"只是可一键预填的新实验，由用户决定；
 *  - 每条建议都带样本量声明。
 */
import type {
  AbJudgeReport,
  CompareAdvice,
  CompareNextStepKind,
  CompareVariable,
  TokenUsage,
} from './types.ts';

/** 一侧在成本栏里的实际用量；缺数据的项显示为未知，不参与比较 */
export interface AdviceSideUsage {
  usage?: TokenUsage;
  durationMs?: number;
  steps?: number;
  /** 该侧运行出错的原因（如 429、模型不存在）；有值则该侧不可信 */
  error?: string;
}

/** Token 差距达到该百分比才认为"某一侧明显更省" */
export const COST_GAP_PCT = 20;

/** 样本量声明：每条建议都带 */
export const SAMPLE_NOTE = '这只是一次对照（单个样本）的结果：换一个问题或重复运行，结论可能不同，不宜仅凭它修改全局配置。';

const pctDelta = (a?: number, b?: number): number | null => {
  if (a === undefined || b === undefined || a <= 0) return null;
  return Math.round(((b - a) / a) * 1000) / 10;
};

const fmtPct = (n: number) => `${n > 0 ? '+' : ''}${n}%`;

/** 由评测报告与实际用量生成建议 */
export function buildAdvice(input: {
  variable: CompareVariable;
  report: AbJudgeReport;
  a: AdviceSideUsage;
  b: AdviceSideUsage;
}): CompareAdvice {
  const { variable, report, a, b } = input;

  // ── 成本：只用实际用量 ──
  const tokensA = a.usage?.totalTokens;
  const tokensB = b.usage?.totalTokens;
  const tokenDeltaPct = pctDelta(tokensA, tokensB);
  const durationDeltaPct = pctDelta(a.durationMs, b.durationMs);
  const cheaperSide: 'a' | 'b' | null =
    tokenDeltaPct !== null && Math.abs(tokenDeltaPct) >= COST_GAP_PCT ? (tokenDeltaPct < 0 ? 'b' : 'a') : null;

  const reasons: string[] = [];
  const warnings: string[] = [];
  const kinds = new Set<CompareNextStepKind>();

  // ── 可信度扣分项（每一项都会让结论降级或带警告）──
  let weak = false; // 为 true 时结论只能是"证据不足"
  if (report.degraded) {
    weak = true;
    warnings.push('评测模型的输出无法解析，只有机检结果，没有打分。');
    kinds.add('rejudge_other_model');
  }
  if (a.error || b.error) {
    weak = true;
    if (a.error) warnings.push(`A 侧运行出错：${a.error}`);
    if (b.error) warnings.push(`B 侧运行出错：${b.error}`);
  }
  if (report.positionCheck?.consistency === 'conflict') {
    weak = true;
    warnings.push('换位复评的两次结论相反，结果主要来自评测模型的位置偏好。');
    kinds.add('rejudge_other_model');
  }
  if (!report.degraded && report.confidence === 'low') {
    weak = true;
    warnings.push('评测模型自报置信度低。');
    kinds.add('rejudge_other_model');
  }
  const noEvidenceSides = (['a', 'b'] as const).filter((s) => report.evidenceCheck?.[s]?.answeredWithoutEvidence);
  for (const s of noEvidenceSides) {
    warnings.push(`${s.toUpperCase()} 侧已载入数据却没有取数就给出了具体数字（无证据作答）。`);
  }
  const flagged = (report.claims ?? []).filter((c) => c.verdict === 'unsupported' || c.verdict === 'contradicted');
  if (flagged.length > 0) {
    warnings.push(`有 ${flagged.length} 条断言无出处或与过程日志相悖，建议逐条核对。`);
    kinds.add('verify_flagged_claims');
  }
  if (variable === 'whole') {
    warnings.push('整体配置对比同时改了多项，无法归因到单一因素，结论只适合整体选型。');
    kinds.add('split_whole_config');
  } else if (report.experiment?.confounded) {
    warnings.push('评测发现两侧存在多项差异，结论不宜归因到所选变量。');
    kinds.add('split_whole_config');
  }
  if (variable === 'thinking') {
    reasons.push('思考强度不同时，耗时和 Token 的差异是预期后果，成本对比仅供参考。');
  }

  // ── 成本说明 ──
  if (cheaperSide) {
    reasons.push(
      `${cheaperSide.toUpperCase()} 侧明显更省：B 相对 A 的 Token ${fmtPct(tokenDeltaPct as number)}` +
        (durationDeltaPct !== null ? `，耗时 ${fmtPct(durationDeltaPct)}` : '') +
        '。'
    );
  } else if (tokenDeltaPct !== null) {
    reasons.push(`两侧 Token 相近（B 相对 A ${fmtPct(tokenDeltaPct)}，未达 ${COST_GAP_PCT}% 的明显差距）。`);
  }

  // ── 结论档位 ──
  let verdict: CompareAdvice['verdict'];
  let headline: string;

  if (report.mode === 'perspective') {
    // 视角口径不判优劣：只看两份之间有没有事实冲突
    verdict = 'perspective';
    const conflicts = report.crossCheck?.conflicts ?? [];
    if (conflicts.length > 0) {
      headline = `两份视角输出之间有 ${conflicts.length} 处事实冲突，需要先对齐。`;
      reasons.push(...conflicts.slice(0, 3).map((c) => `冲突：${c}`));
      kinds.add('reconcile_conflicts');
    } else if (report.crossCheck?.consistent === true) {
      headline = '两份视角输出事实一致，只是侧重不同；视角口径不判优劣。';
    } else {
      headline = '视角口径不判优劣；未能确认两份之间的事实是否一致。';
    }
  } else if (weak) {
    verdict = 'insufficient';
    headline = '证据不足，暂不给出倾向。';
  } else if (report.winner === 'tie') {
    verdict = 'tie';
    headline = cheaperSide ? `质量差距不明显，但 ${cheaperSide.toUpperCase()} 侧更省。` : '质量差距不明显。';
    if (cheaperSide) kinds.add('confirm_cost_gap');
  } else {
    const winner = report.winner;
    // 兜底：被判胜出的一侧如果是无证据作答，不采信
    if (noEvidenceSides.includes(winner)) {
      verdict = 'insufficient';
      headline = '胜出的一侧存在无证据作答，不采信这个倾向。';
    } else {
      verdict = winner === 'a' ? 'prefer_a' : 'prefer_b';
      headline = `倾向 ${winner.toUpperCase()}（${report.totalA} 对 ${report.totalB} 分）。`;
      if (cheaperSide && cheaperSide !== winner) {
        reasons.push(`注意：质量上 ${winner.toUpperCase()} 更好，但 ${cheaperSide.toUpperCase()} 更省，需要你权衡。`);
        kinds.add('confirm_cost_gap');
      }
    }
  }

  // 每个非视角结论都建议换题复验：一次样本不足以改配置
  if (report.mode !== 'perspective') kinds.add('rerun_other_question');

  return {
    verdict,
    headline,
    reasons,
    cost: {
      tokensA,
      tokensB,
      durationMsA: a.durationMs,
      durationMsB: b.durationMs,
      stepsA: a.steps,
      stepsB: b.steps,
      tokenDeltaPct,
      durationDeltaPct,
      cheaperSide,
    },
    warnings,
    sampleNote: SAMPLE_NOTE,
    nextSteps: [...kinds].map((kind) => ({ kind, text: NEXT_STEP_TEXT[kind] })),
  };
}

const NEXT_STEP_TEXT: Record<CompareNextStepKind, string> = {
  rejudge_other_model: '换一个评测模型再评一次，确认结论是否稳定。',
  rerun_other_question: '换一个问题再做一次同样的对照，确认不是个例。',
  verify_flagged_claims: '逐条核对被标为无出处或相悖的断言。',
  confirm_cost_gap: '确认成本差距是否值得牺牲或换取这点质量差异。',
  reconcile_conflicts: '先对齐两份输出里相互矛盾的事实，再比较侧重。',
  split_whole_config: '把整体配置拆成单变量，逐项做对照以便归因。',
};
