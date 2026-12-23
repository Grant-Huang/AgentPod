/**
 * 可审核规范与知识采集（#267）。
 * 本文件同时给前端和 Node 加载，不能引用环境变量或 Node 内置模块。
 */

export type RuleStatus = 'candidate' | 'approved' | 'withdrawn';
export type RuleBoundary = 'inclusive' | 'exclusive';

export interface KnowledgeRule {
  id: string;
  version: number;
  clause: string;
  sourceFragment: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  appliesTo: string;
  status: RuleStatus;
  metric: string;
  unit: string;
  threshold: number;
  boundary: RuleBoundary;
  approvedBy: string | null;
}

export interface EvaluateInput {
  at: string;
  mode: 'event' | 'realtime';
  metric: string;
  value: number;
  unit: string;
  appliesTo: string;
  fieldData: boolean;
}

export interface EvaluateResult {
  decision: 'within' | 'over' | 'paused' | 'cannot_conclude';
  reason: string;
  ruleId: string | null;
  version: number | null;
  clause: string | null;
}

/** 已审核，且在给定时间有效 */
export function activeAt(rule: KnowledgeRule, at: string): boolean {
  if (rule.status !== 'approved') return false;
  if (at < rule.effectiveFrom) return false;
  if (rule.effectiveTo && at >= rule.effectiveTo) return false;
  return true;
}

/** 事件按发生时间选版本。实时判断只看当前仍有效的已审核规则。 */
export function selectRules(rules: KnowledgeRule[], input: Pick<EvaluateInput, 'at' | 'metric' | 'appliesTo'>): KnowledgeRule[] {
  return rules.filter((rule) => rule.metric === input.metric && rule.appliesTo === input.appliesTo && activeAt(rule, input.at));
}

export function evaluateKnowledge(rules: KnowledgeRule[], input: EvaluateInput): EvaluateResult {
  if (!input.fieldData || !Number.isFinite(input.value)) {
    return { decision: 'cannot_conclude', reason: '只有规范、没有现场数据，不能给出合规结论', ruleId: null, version: null, clause: null };
  }
  const matched = selectRules(rules, input);
  if (matched.length === 0) {
    return { decision: 'cannot_conclude', reason: '这个时间没有已审核且适用的条款', ruleId: null, version: null, clause: null };
  }
  const signature = new Set(matched.map((rule) => `${rule.unit}|${rule.threshold}|${rule.boundary}`));
  if (matched.length > 1 && signature.size > 1) {
    return {
      decision: 'paused',
      reason: `条款冲突，已暂停判定：${matched.map((rule) => `${rule.id}@${rule.version}`).join('、')}`,
      ruleId: null,
      version: null,
      clause: matched.map((rule) => rule.clause).join('；'),
    };
  }
  const rule = matched[0]!;
  if (input.unit !== rule.unit) {
    return { decision: 'cannot_conclude', reason: '单位不一致，不能套用这条阈值', ruleId: rule.id, version: rule.version, clause: rule.clause };
  }
  const over = rule.boundary === 'inclusive' ? input.value > rule.threshold : input.value >= rule.threshold;
  return {
    decision: over ? 'over' : 'within',
    reason: over ? '超过阈值' : '未超过阈值',
    ruleId: rule.id,
    version: rule.version,
    clause: rule.clause,
  };
}

export function draftChecklist(sop: string): { items: string[]; compliance: null; reason: string } {
  const items = sop.split(/\n+/).map((line) => line.trim()).filter(Boolean).slice(0, 20);
  return { items, compliance: null, reason: '只有 SOP，没有现场数据，清单不能当作合规结论' };
}
