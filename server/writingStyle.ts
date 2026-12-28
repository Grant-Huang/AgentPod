import { requestsWriting } from './exec/documentPlan.ts';
import { detailLevels, resolveWritingStyle, writingQuestions, type StoredWritingStyle, type WritingAxis, type WritingLevel } from '../src/shared/writingCalibration.ts';
import type { TasteRule } from '../src/shared/types.ts';
export function estimateTokensRough(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk * 0.65 + nonCjk * 0.3);
}

export type WritingStage = 'direct' | 'native' | 'mixed' | 'chapter' | 'dag' | 'review';
const overrides: Record<WritingAxis, RegExp> = {
  opening: /结论先行|先.{0,5}(?:结论|背景|问题|事实|原因|分析|判断)|逻辑递进|开篇|开头|最后.{0,4}结论/,
  density: /只.{0,3}(?:事实|数字|数据)|侧重.{0,4}(?:分析|数据)|不要分析|重点分析/,
  voice: /语气|口吻|立场|客观|审慎|鲜明|中立/,
  support: /举例|案例|实例|原理|机制|操作步骤/,
  rhetoric: /比喻|修辞|类比|直述|短句|形象表达/,
  layout: /段落|自然段|标题|列表|表格|分点|条列|清单|排版|(?:以下|如下|原有?|正文|段落)格式|模板/,
};

export function writingAxes(text: string) {
  return writingQuestions.filter(q => overrides[q.axis].test(text) || q.options.some(o => text.includes(o.label))).map(q => q.axis);
}

export function prepareWritingStyle(
  profile: StoredWritingStyle, query: string, stage: WritingStage, rules: TasteRule[],
  { budget = stage === 'direct' ? 150 : 480, maxAnchors = profile.maxAnchors, delivery }:
    { budget?: number; maxAnchors?: number; delivery?: boolean } = {},
) {
  const manual = rules.filter(r => r.dimension === 'writing' && r.source !== 'built_in');
  const constraints = [query, ...manual.map(r => r.rule)].join('\n');
  const covered = writingAxes(constraints);
  const axes = writingQuestions.map(q => q.axis).filter(axis => !covered.includes(axis));
  const { result } = profile;
  const trace = { writingAxes: "", writingAnchors: "", writingRevision: profile.revision, writingStage: stage, writingBudget: budget };
  const skip = (reason: string) => ({ text: '', trace: { ...trace, writingSkip: reason } });
  if (!profile.enabled) return skip('disabled');
  if ((stage === 'native' || stage === 'mixed' || stage === 'direct') &&
      !requestsWriting(query, delivery)) return skip('not_writing');
  const detail = result.input.detail;
  const banned = result.agentpod.antiPatterns;
  const hard = banned.length ? '禁用词句：' + banned.join('、') : '';
  const detailLine = detail === detailLevels[0] || /详略|简短|简要|详细|展开|精简|字数|\d+\s*字/.test(constraints) ? '' : detail;
  // 任何轴被覆盖时，整段样稿都可能带回被排除的写法。
  const limit = stage === 'direct' || stage === 'mixed' || stage === 'review' || axes.length !== writingQuestions.length ? 0 : maxAnchors;
  const levels: WritingLevel[] = stage === 'direct' ? ['compact'] : stage === 'review' ? ['full','standard','compact'] : ['standard','compact'];
  for (const level of levels) {
    const material = resolveWritingStyle(result, { axes, taskKind: query, level, maxAnchors: limit });
    if (!axes.length && !hard && !detailLine) return skip('overridden');
    let text = [hard, '【写作偏好】任务要求、事实及业务规范优先。', detailLine,
      material.instructions.join(' '), material.avoid.length ? '风格上避免：' + material.avoid.join('、') : ''].filter(Boolean).join('\n');
    if (estimateTokensRough(text) > budget) continue;
    const ids: string[] = [];
    for (const a of level === levels[0] ? material.anchors : []) {
      if (banned.some(term => a.text.includes(term))) continue;
      const next = text + '\n虚构样稿，仅模仿写法，不引用其中事实：\n' + a.text;
      if (estimateTokensRough(next) > budget) continue;
      text = next;
      ids.push(a.id);
    }
    return { text, trace: { ...trace, writingAxes: axes.join(','), writingLevel: level,
      writingAnchors: ids.join(','), writingTokensEst: estimateTokensRough(text) } };
  }
  if (hard && estimateTokensRough(hard) <= budget)
    return { text: hard, trace: { ...trace, writingLevel: 'constraints', writingTokensEst: estimateTokensRough(hard) } };
  return skip('budget');
}
