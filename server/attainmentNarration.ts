/**
 * 班次达成偏差的会话叙述（docs/SHIFT_ATTAINMENT_SCENARIO.md §6）。
 *
 * 模型只把服务端已整理好的报告写成几句人话，不读取世界、不算数。
 * 叙述交给会话前由服务端确定性校验：
 *  - 引用的证据编号必须是本次报告里的；
 *  - 出现的数字必须能在报告里找到（防止模型自己换算出“少做了多少件”这类数）；
 *  - 至少引用一次证据。
 * 校验不过就丢弃模型叙述，改用服务端模板文字。报告里的说明和缺口总是由服务端原样附加，不靠模型转述。
 */
import { randomUUID } from 'node:crypto';
import { invokeGatewayModel } from './gateway.ts';
import type { ModelEndpointConfig } from '../src/shared/types.ts';
import { COVERAGE_LABEL, formatFactValue, formatWindow, type AttainmentReport } from '../src/shared/shiftAttainment.ts';

/** 最近的报告只留在本进程内存里，供“写入会话”取用；客户端只传编号，不能改报告内容 */
const REPORT_LIMIT = 20;
const reports = new Map<string, AttainmentReport>();

export function rememberReport(report: AttainmentReport): string {
  const id = randomUUID();
  reports.set(id, report);
  while (reports.size > REPORT_LIMIT) reports.delete(reports.keys().next().value as string);
  return id;
}

export function recallReport(id: string): AttainmentReport | undefined {
  return reports.get(id);
}

export function resetNarrationReportsForTests(): void {
  reports.clear();
}

const EVIDENCE_PATTERN = /证据\s*[:：]?\s*([0-9a-f]{16})/g;
const NUMBER_PATTERN = /\d+(?:\.\d+)?/g;

/** 报告里出现过的所有数字（含达成率的百分比写法），作为叙述可用数字的白名单 */
function allowedNumbers(report: AttainmentReport): Set<string> {
  const pieces: string[] = [
    report.scope.line, report.scope.shift, report.scope.local_date, formatWindow(report.window),
    ...report.facts.flatMap((fact) => [String(fact.value ?? ''), formatFactValue(fact), fact.label]),
    ...report.clues.map((clue) => `${clue.subject} ${clue.text}`),
    ...report.notes, ...report.gaps,
  ];
  const set = new Set<string>();
  for (const piece of pieces) for (const match of piece.matchAll(NUMBER_PATTERN)) set.add(String(Number(match[0])));
  return set;
}

export interface NarrationCheck {
  ok: boolean;
  issues: string[];
}

/** 确定性校验：只认报告里的证据编号和数字。证据编号本身里的数字不参与数字检查 */
export function checkNarration(text: string, report: AttainmentReport): NarrationCheck {
  const issues: string[] = [];
  const known = new Set(report.evidence.map((item) => item.id));
  const cited = [...text.matchAll(EVIDENCE_PATTERN)].map((match) => match[1]!);
  if (cited.length === 0) issues.push('没有引用任何证据编号');
  for (const id of new Set(cited)) if (!known.has(id)) issues.push(`引用了本次报告里没有的证据 ${id}`);
  const allowed = allowedNumbers(report);
  const withoutEvidence = text.replace(EVIDENCE_PATTERN, '');
  for (const match of new Set([...withoutEvidence.matchAll(NUMBER_PATTERN)].map((m) => String(Number(m[0]))))) {
    if (!allowed.has(match)) issues.push(`出现了报告里没有的数字 ${match}`);
  }
  return { ok: issues.length === 0, issues };
}

/** 模型不可用或校验不过时的模板叙述：只复述事实表，不做任何推断 */
export function templateNarration(report: AttainmentReport): string {
  const lines = report.facts.map((fact) =>
    `- ${fact.label}：${formatFactValue(fact)}（${COVERAGE_LABEL[fact.coverage]}，证据 ${fact.evidence}）`);
  const clues = report.clues.map((clue) => `- ${clue.text}（证据 ${clue.evidence}）`);
  return [
    ...lines,
    ...(clues.length ? ['', '同一时间窗内的线索（不是根因）：', ...clues] : []),
  ].join('\n');
}

/** 交给模型的只有整理后的摘要，不含原始回包，体积远小于工具结果上限 */
function promptFor(report: AttainmentReport): string {
  return JSON.stringify({
    范围: report.scope,
    时间窗: formatWindow(report.window),
    班次已结束: report.shiftEnded,
    事实: report.facts.map((f) => ({ 项: f.label, 值: formatFactValue(f), 范围: COVERAGE_LABEL[f.coverage], 证据: f.evidence })),
    线索: report.clues.map((c) => ({ 内容: c.text, 证据: c.evidence })),
    说明: report.notes,
  });
}

const SYSTEM = `你在给班组长解释一份班次达成报告。只用报告里给出的数字和说法，写 3 到 5 句中文。
规则：
1. 每句涉及数字的话后面用“（证据 编号）”注明出处，编号照抄报告里的 16 位编号。
2. 不做任何计算，不写报告里没有的数字；不把停机分钟换算成件数。
3. 线索只能说“同一时间窗内出现了”，不能说是原因。
4. 标为“整个运行”的数值不能说成本线的。
5. 不写建议，不写标题，不用列表。`;

export interface NarrationResult {
  markdown: string;
  /** model：模型叙述通过校验；template：用了服务端模板 */
  by: 'model' | 'template';
  issues: string[];
}

export async function narrateReport(
  report: AttainmentReport,
  endpoint: ModelEndpointConfig | undefined,
  invoke: typeof invokeGatewayModel = invokeGatewayModel,
): Promise<NarrationResult> {
  let body = '';
  let by: NarrationResult['by'] = 'template';
  let issues: string[] = [];
  if (endpoint) {
    try {
      const response = await invoke({
        endpoint, tier: 'lightweight', systemInstruction: SYSTEM,
        messages: [{ role: 'user', text: promptFor(report) }],
        allowTools: false, maxOutputTokens: 600,
      });
      const text = (response.text || '').trim();
      const check = checkNarration(text, report);
      if (check.ok) {
        body = text;
        by = 'model';
      } else {
        issues = check.issues;
      }
    } catch (error) {
      issues = [`模型调用失败：${error instanceof Error ? error.message : String(error)}`];
    }
  } else {
    issues = ['没有可用的模型设置'];
  }
  if (!body) body = templateNarration(report);

  const header = `**班次达成偏差** · ${report.scope.line} · ${report.scope.shift} · ${report.scope.local_date}`
    + `${report.source ? ` · 来源 ${report.source}` : ''} · ${formatWindow(report.window)}`;
  const tail = [
    ...(report.notes.length ? ['', '**说明**（服务端附加）', ...report.notes.map((n) => `- ${n}`)] : []),
    ...(report.gaps.length ? ['', `**缺口**：${report.gaps.join('、')}`] : []),
    '', `_${by === 'model' ? '叙述由模型生成，证据编号和数字已核对' : '按报告原样列出'}；证据：${report.evidence.map((e) => e.id).join('、')}_`,
  ];
  return { markdown: [header, '', body, ...tail].join('\n'), by, issues };
}
