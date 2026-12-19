/**
 * 主动发现的共享契约（#270）。
 * 去重键、追问草稿和展示字段前后端共用，不含 Node 或环境变量。
 */

export const FINDING_RULE_ID = 'delay-vs-plan';
export const FINDING_RULE_VERSION = 1;
export const FINDING_SOURCE_LABEL = '本机假源样例，不是真实 MOM 部署';

export interface FindingEvidence {
  ticket: string;
  line: string;
  planned: number;
  reported: number;
  locator: string;
}

export interface FindingRecord {
  id: string;
  subscriptionId: string;
  scope: string;
  ruleId: string;
  ruleVersion: number;
  windowId: string;
  dedupeKey: string;
  status: 'open' | 'closed' | 'recovered';
  observedAt: string;
  dataAsOf: string;
  baseline: string;
  source: string;
  evidence: FindingEvidence[];
  causeHypothesis: string;
  followUp: string;
  feedback: Array<{ at: string; text: string }>;
}

export interface FindingSuggestion {
  id: string;
  subscriptionId: string;
  scope: string;
  ruleId: string;
  ruleVersion: number;
  windowId: string;
  observedAt: string;
  dataAsOf: string;
  source: string;
  text: string;
}

export function findingDedupeKey(scope: string, ruleId: string, ruleVersion: number, windowId: string): string {
  return `${scope}|${ruleId}|v${ruleVersion}|${windowId}`;
}

export function buildFindingFollowUp(finding: Pick<FindingRecord, 'id' | 'scope' | 'ruleId' | 'ruleVersion' | 'observedAt' | 'dataAsOf' | 'baseline' | 'source' | 'evidence' | 'causeHypothesis'>): string {
  const evidence = finding.evidence
    .map((row) => `${row.ticket} 计划 ${row.planned}、报工 ${row.reported}（${row.locator}）`)
    .join('；');
  return [
    `请核对发现 ${finding.id}。`,
    `范围：${finding.scope}。`,
    `规则：${finding.ruleId} 版本 ${finding.ruleVersion}。`,
    `观察时间：${finding.observedAt}。`,
    `数据时间：${finding.dataAsOf}。`,
    `对照基准：${finding.baseline}。`,
    `来源：${finding.source}。`,
    `证据：${evidence}。`,
    `待验证原因：${finding.causeHypothesis}`,
  ].join('');
}

export function delayedEvidence(rows: FindingEvidence[], scope: string): FindingEvidence[] {
  return rows.filter((row) => row.line === scope && row.reported < row.planned && row.locator.trim().length > 0);
}

export function delayedWithoutEvidence(rows: Array<Partial<FindingEvidence> & { line?: string; planned?: number; reported?: number }>, scope: string): boolean {
  return rows.some((row) => row.line === scope && Number(row.reported) < Number(row.planned) && !String(row.locator ?? '').trim());
}
