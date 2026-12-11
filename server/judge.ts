/**
 * A/B 评测模型（LLM Judge）。
 *
 * 做三件事，且刻意把"可确定的部分"与"需要判断的部分"分开：
 *  1. 机检（确定性，不调模型）：把输出里的具体数字与过程证据（SQL、检索来源、用户问题）做硬核对，
 *     抓"没查数据就报数字"这类幻觉。它只是线索，不是裁决——派生数字（占比、合计）本来就不会原样出现在日志里。
 *  2. 评测模型（需判断）：按 AB_JUDGE_RUBRIC 的指标逐项打分，并逐条核实关键断言。
 *     发给评测模型的是匿名的"组合 A / 组合 B"，不含模型名，避免品牌偏见。
 *  3. 服务端重算：加权总分、胜负由服务端按权重计算，不采信模型自报的总分；
 *     机检发现"无证据却报数字"时，对事实/证据两维做上限封顶，防止评测模型被流畅的幻觉说服。
 *
 * 核实范围：只对照"过程日志"里的内部证据。通用常识、外部世界的事实不在日志里，只标记为 unverifiable，
 * 不据此扣分，也没有让评测模型联网查证。
 */
import { invokeGatewayModel } from './gateway.ts';
import { AB_JUDGE_RUBRIC } from '../src/shared/judge.ts';
import type {
  AbJudgeClaim,
  AbJudgeDimensionScore,
  AbJudgeEvidenceCheck,
  AbJudgeReport,
  AbJudgeSideInput,
  ChatTraceItem,
  JudgeClaimVerdict,
  JudgeDimensionId,
  ModelEndpointConfig,
} from '../src/shared/types.ts';

/** 材料长度上限：评测模型的上下文有限，也避免把整份长输出原样塞进去 */
const MAX_CONTENT_CHARS = 6000;
const MAX_TRACE_ITEMS = 40;
const MAX_TRACE_TEXT = 320;
/** 总分差小于该值视为平局，避免对噪声级别的差异强行判胜负 */
const TIE_MARGIN = 5;

// ───────────────────────── 1. 机检 ─────────────────────────

/** 提取"具体数字"：带小数/百分号，或至少两位的整数；跳过年份与单个个位数（多为序号） */
export function extractNumbers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?%?/g)) {
    const raw = m[0].replace(/,/g, '');
    const bare = raw.replace('%', '');
    const isYear = /^(19|20)\d{2}$/.test(bare);
    const isTinyInt = /^\d$/.test(bare) && !raw.includes('%');
    if (isYear || isTinyInt) continue;
    out.add(bare);
  }
  return [...out];
}

/** 把过程证据拼成一个可检索的文本池 */
function buildEvidencePool(side: AbJudgeSideInput, userPrompt: string): string {
  const parts: string[] = [userPrompt, side.error || ''];
  for (const t of side.traces || []) {
    parts.push(t.label, t.detail || '', t.sql || '');
    if (typeof t.rowCount === 'number') parts.push(String(t.rowCount));
  }
  for (const s of side.sources || []) parts.push(s.title, s.url, s.publishedDate || '');
  return parts.join('\n').replace(/,/g, '');
}

export function runEvidenceCheck(
  side: AbJudgeSideInput,
  userPrompt: string,
  hasLoadedContext: boolean
): AbJudgeEvidenceCheck {
  const traces = side.traces || [];
  const dataToolCalls = traces.filter((t) => t.kind === 'sql' || t.kind === 'search').length;
  const nums = extractNumbers(side.content || '');
  const pool = buildEvidencePool(side, userPrompt);
  const unsupported = nums.filter((n) => !pool.includes(n));
  return {
    dataToolCalls,
    numbersInOutput: nums.length,
    unsupportedNumbers: unsupported.slice(0, 20),
    // 只有"载入了数据却一次都没查"才算无证据作答；纯聊天类问题不适用
    answeredWithoutEvidence: hasLoadedContext && dataToolCalls === 0 && nums.length >= 3,
  };
}

// ───────────────────────── 2. 评测提示词 ─────────────────────────

function clip(text: string | undefined, max: number): string {
  const t = (text || '').trim();
  return t.length > max ? `${t.slice(0, max)}…（已截断，原长 ${t.length} 字）` : t;
}

function describeTrace(t: ChatTraceItem, i: number): string {
  const bits = [`#${i + 1} [${t.kind}] ${clip(t.label, 80)}`];
  if (t.status === 'error' || t.ok === false) bits.push('结果=失败');
  if (typeof t.rowCount === 'number') bits.push(`返回行数=${t.rowCount}`);
  if (typeof t.durationMs === 'number') bits.push(`耗时=${t.durationMs}ms`);
  if (typeof t.tokens === 'number') bits.push(`tokens=${t.tokens}`);
  if (t.sql) bits.push(`SQL: ${clip(t.sql, MAX_TRACE_TEXT)}`);
  if (t.detail) bits.push(`说明: ${clip(t.detail, MAX_TRACE_TEXT)}`);
  return bits.join(' | ');
}

/** 单侧材料 → 评测模型可读的文本块（匿名） */
export function renderSideBlock(
  label: '组合 A' | '组合 B',
  side: AbJudgeSideInput,
  check: AbJudgeEvidenceCheck
): string {
  const traces = (side.traces || []).slice(0, MAX_TRACE_ITEMS);
  const lines: string[] = [`===== ${label} =====`];
  lines.push(
    `运行概况：耗时=${side.durationMs ?? '未知'}ms；总 tokens=${side.usage?.totalTokens ?? '未知'}；` +
      `是否升级重推理=${side.escalated ? '是' : '否'}；是否报错=${side.error ? `是（${clip(side.error, 160)}）` : '否'}`
  );
  if (side.skillInstructionsDisabled) {
    lines.push('技能指令：本侧已被关闭注入（对照实验），模型没有看到任何技能指令。');
  } else if (side.matchedSkills?.length) {
    lines.push(`命中并注入指令的技能：${side.matchedSkills.join('、')}`);
  } else {
    lines.push('命中并注入指令的技能：无');
  }
  if (side.dagDisabled) lines.push('DAG 状态机：本侧已被关闭（对照实验），走常规工作流。');
  lines.push(
    `机检线索（仅供参考，派生数字本就不会原样出现在日志里）：取数/检索调用 ${check.dataToolCalls} 次；` +
      `输出含具体数字 ${check.numbersInOutput} 个，其中日志里找不到出处的 ${check.unsupportedNumbers.length} 个` +
      (check.unsupportedNumbers.length ? `（${check.unsupportedNumbers.slice(0, 10).join('、')}）` : '') +
      (check.answeredWithoutEvidence ? '；⚠ 会话已载入数据，但本侧没有任何取数调用就给出了具体数字' : '')
  );
  lines.push('--- 过程日志 ---');
  lines.push(traces.length ? traces.map(describeTrace).join('\n') : '（无任何过程日志）');
  if (side.sources?.length) {
    lines.push('--- 检索来源 ---');
    lines.push(side.sources.slice(0, 10).map((s, i) => `[${s.index ?? i + 1}] ${clip(s.title, 80)} ${s.url}`).join('\n'));
  }
  lines.push('--- 最终输出 ---');
  lines.push(clip(side.content, MAX_CONTENT_CHARS) || '（输出为空，或只包含图表/结构化产物）');
  return lines.join('\n');
}

/**
 * 自动生成"两侧差异"说明，并识别是否混入了多个变量。
 * 只列出确定能从配置里看出的差异：模型是否相同、技能指令开关、DAG 开关。
 * 返回 confounded=true 表示同时存在多个差异，评测模型不应把结果归因到某一个因素。
 */
export function describeExperimentDiff(
  a: AbJudgeSideInput,
  b: AbJudgeSideInput
): { text: string; confounded: boolean; diffs: string[] } {
  const diffs: string[] = [];
  if (a.modelKey && b.modelKey && a.modelKey !== b.modelKey) diffs.push('使用的模型不同');
  const flag = (label: string, av?: boolean, bv?: boolean) => {
    if (Boolean(av) === Boolean(bv)) return;
    diffs.push(`${bv ? '组合 B' : '组合 A'} 关闭了${label}`);
  };
  flag('技能指令注入', a.skillInstructionsDisabled, b.skillInstructionsDisabled);
  flag('DAG 状态机', a.dagDisabled, b.dagDisabled);

  if (diffs.length === 0) {
    return { text: '两侧配置未发现可识别的差异（可能是同配置重复对照），按常规质量对比评测。', confounded: false, diffs };
  }
  if (diffs.length === 1) {
    return {
      text: `两侧唯一的已知差异：${diffs[0]}。其余配置一致。请评价这一差异带来的影响，并核对输出是否遵循了该侧可见的技能指令。`,
      confounded: false,
      diffs,
    };
  }
  return {
    text: `两侧同时存在多个差异：${diffs.join('；')}。因此不能把输出差异归因到某一个因素，请只描述现象，并在 summary 里说明归因受限。`,
    confounded: true,
    diffs,
  };
}

export function buildJudgeSystemPrompt(): string {
  const rubric = AB_JUDGE_RUBRIC.map(
    (d) =>
      `- ${d.id}｜${d.label}（权重 ${d.weight}）：${d.question}\n  1分=${d.anchors.low}；3分=${d.anchors.mid}；5分=${d.anchors.high}`
  ).join('\n');
  const ids = AB_JUDGE_RUBRIC.map((d) => d.id).join(' | ');
  return `你是严格、公正的 A/B 输出评测员。你会看到同一个用户问题下，"组合 A"与"组合 B"各自的最终输出与完整过程日志。
你的任务不是复述输出，而是评估它们的质量，并且必须核实输出里的断言是否有证据。

【核实流程（必须执行）】
1. 从每一侧输出中挑出至多 6 条最关键、可核实的断言（具体数字、占比、人数、实体名、排名、因果结论）。
2. 逐条对照该侧自己的"过程日志/检索来源"判断：
   - supported：日志里的查询或来源能直接支撑（或可由日志中的数据合理推出）；
   - contradicted：日志与该断言相悖（数值不同、查询报错、行数为 0 却声称有结果）；
   - unsupported：断言涉及用户数据/检索内容，但日志里没有任何对应的查询或来源——这是典型的"自主发挥式幻觉"；
   - unverifiable：属于通用常识或外部事实，日志本就不会包含，不据此扣分。
3. 同时检查内部自洽：占比是否合计合理、分项之和是否等于总数、前后表述是否矛盾。
4. 没有过程日志或没有任何取数调用，而输出却给出大量具体数据，应判 unsupported，并在 grounding/factuality 上给低分。

【评分指标】每项对每一侧各打 1–5 的整数分：
${rubric}

【公正性要求】
- 不因输出更长、格式更花哨、语气更自信而加分；流畅不等于真实。
- 不要猜测或评论是哪个模型生成的，两侧身份已被匿名。
- 两侧都不可信时，可以都给低分；差距很小时如实给 tie，不要强行分高下。
- 评语要具体，引用日志编号（如 #3）或原文片段，不要空泛。

【输出】严格只输出一个 JSON 对象，不要任何其他文字：
{
  "dimensions": [ { "id": "${ids}", "scoreA": 1-5, "scoreB": 1-5, "note": "一句话依据" } ],  // 六个维度各一条
  "claims": [ { "side": "a|b", "claim": "被核实的断言原文", "verdict": "supported|contradicted|unsupported|unverifiable", "evidence": "对应的日志编号/来源，或找不到的说明" } ],
  "processIssues": [ { "side": "a|b", "issue": "过程层面的问题" } ],
  "summary": "两到三句总评，先说结论再说关键差异",
  "confidence": "high|medium|low",
  "suggestedReason": "一句话、可直接作为用户偏好理由，不超过 40 字"
}`;
}

// ───────────────────────── 3. 解析与重算 ─────────────────────────

const VERDICTS: JudgeClaimVerdict[] = ['supported', 'unsupported', 'contradicted', 'unverifiable'];

/** 容错取出第一个 JSON 对象（模型可能包了代码块或前后带话） */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const raw = (text || '').replace(/```(?:json)?/gi, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function toScore(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(5, Math.max(1, Math.round(n)));
}

function toSide(v: unknown): 'a' | 'b' | null {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'a' || s === '组合a' || s === '组合 a') return 'a';
  if (s === 'b' || s === '组合b' || s === '组合 b') return 'b';
  return null;
}

/** 加权总分（0–100）。缺失的维度不计入，按已有维度的权重归一，避免缺项被当成 0 分 */
export function weightedTotal(dims: AbJudgeDimensionScore[], side: 'a' | 'b'): number {
  let weightSum = 0;
  let acc = 0;
  for (const d of dims) {
    const s = side === 'a' ? d.scoreA : d.scoreB;
    if (s == null) continue;
    weightSum += d.weight;
    acc += d.weight * (s / 5);
  }
  return weightSum === 0 ? 0 : Math.round((acc / weightSum) * 1000) / 10;
}

export function parseJudgeOutput(
  text: string,
  evidenceCheck: { a: AbJudgeEvidenceCheck; b: AbJudgeEvidenceCheck }
): Omit<AbJudgeReport, 'judgeModel' | 'usage'> {
  const obj = extractJsonObject(text);
  const rawDims = Array.isArray(obj?.dimensions) ? (obj!.dimensions as Array<Record<string, unknown>>) : [];

  const dimensions: AbJudgeDimensionScore[] = AB_JUDGE_RUBRIC.map((r) => {
    const hit = rawDims.find((d) => String(d?.id) === r.id);
    return {
      id: r.id as JudgeDimensionId,
      label: r.label,
      weight: r.weight,
      scoreA: toScore(hit?.scoreA),
      scoreB: toScore(hit?.scoreB),
      note: typeof hit?.note === 'string' ? hit.note.trim() : '',
    };
  });

  const claims: AbJudgeClaim[] = (Array.isArray(obj?.claims) ? (obj!.claims as Array<Record<string, unknown>>) : [])
    .map((c) => {
      const side = toSide(c?.side);
      const verdict = String(c?.verdict) as JudgeClaimVerdict;
      if (!side || !VERDICTS.includes(verdict) || typeof c?.claim !== 'string') return null;
      return { side, claim: c.claim.trim(), verdict, evidence: String(c?.evidence || '').trim() };
    })
    .filter((c): c is AbJudgeClaim => Boolean(c))
    .slice(0, 16);

  // 机检封顶：无证据作答、或被核实为"无出处/相悖"的一侧，事实与证据两维最高 2 分。
  // 这是对"评测模型被流畅幻觉说服"的兜底，规则简单、可解释。
  for (const side of ['a', 'b'] as const) {
    const bad = claims.some((c) => c.side === side && (c.verdict === 'unsupported' || c.verdict === 'contradicted'));
    if (!evidenceCheck[side].answeredWithoutEvidence && !bad) continue;
    for (const d of dimensions) {
      if (d.id !== 'factuality' && d.id !== 'grounding') continue;
      const key = side === 'a' ? 'scoreA' : 'scoreB';
      // 已是更低分则保持
      if (d[key] != null && d[key]! > 2) d[key] = 2;
    }
  }

  const totalA = weightedTotal(dimensions, 'a');
  const totalB = weightedTotal(dimensions, 'b');
  const scored = dimensions.some((d) => d.scoreA != null || d.scoreB != null);
  let winner: 'a' | 'b' | 'tie' =
    !scored || Math.abs(totalA - totalB) < TIE_MARGIN ? 'tie' : totalA > totalB ? 'a' : 'b';

  // 硬规则：一侧"无证据作答"而另一侧没有时，前者不得单独判胜——即使评测模型给了它高分。
  // 其余维度（完整度、可读性）对编造内容打高分没有意义，最多只能降级为平局，并在过程问题里说明。
  const processIssues = (Array.isArray(obj?.processIssues) ? (obj!.processIssues as Array<Record<string, unknown>>) : [])
    .map((p) => {
      const side = toSide(p?.side);
      return side && typeof p?.issue === 'string' ? { side, issue: p.issue.trim() } : null;
    })
    .filter((p): p is { side: 'a' | 'b'; issue: string } => Boolean(p))
    .slice(0, 10);
  const noEvA = evidenceCheck.a.answeredWithoutEvidence;
  const noEvB = evidenceCheck.b.answeredWithoutEvidence;
  if ((winner === 'a' && noEvA && !noEvB) || (winner === 'b' && noEvB && !noEvA)) {
    processIssues.push({
      side: winner,
      issue: '本侧在已载入数据的情况下没有任何取数调用就给出了具体数字，按规则不判其胜出（总分仅供参考）。',
    });
    winner = 'tie';
  }

  const confidenceRaw = String(obj?.confidence || '');
  const confidence = (['high', 'medium', 'low'] as const).includes(confidenceRaw as 'high')
    ? (confidenceRaw as 'high' | 'medium' | 'low')
    : 'low';

  return {
    totalA,
    totalB,
    winner,
    confidence: scored ? confidence : 'low',
    summary: typeof obj?.summary === 'string' ? obj.summary.trim() : '',
    dimensions,
    claims,
    processIssues,
    suggestedReason: typeof obj?.suggestedReason === 'string' ? obj.suggestedReason.trim().slice(0, 80) : '',
    evidenceCheck,
    degraded: !scored,
  };
}

// ───────────────────────── 4. 入口 ─────────────────────────

export async function judgeAbPair(params: {
  endpoint: ModelEndpointConfig;
  userPrompt: string;
  sideA: AbJudgeSideInput;
  sideB: AbJudgeSideInput;
  /** 会话是否载入了表格/文档（决定"没取数就报数"是否算无证据作答） */
  hasLoadedContext: boolean;
  signal?: AbortSignal;
}): Promise<AbJudgeReport> {
  const evidenceCheck = {
    a: runEvidenceCheck(params.sideA, params.userPrompt, params.hasLoadedContext),
    b: runEvidenceCheck(params.sideB, params.userPrompt, params.hasLoadedContext),
  };

  const userText = [
    `【用户问题】\n${clip(params.userPrompt, 1200)}`,
    `【对照说明】${describeExperimentDiff(params.sideA, params.sideB).text}`,
    `【会话上下文】${params.hasLoadedContext ? '已载入表格/文档，回答用户数据相关问题必须经过取数/查询。' : '未载入表格或文档。'}`,
    renderSideBlock('组合 A', params.sideA, evidenceCheck.a),
    renderSideBlock('组合 B', params.sideB, evidenceCheck.b),
  ].join('\n\n');

  const resp = await invokeGatewayModel({
    endpoint: params.endpoint,
    // 评测是需要判断力的一次性任务，走重推理档的调用语义；具体模型由用户在弹窗里选定
    tier: 'escalation',
    systemInstruction: buildJudgeSystemPrompt(),
    messages: [{ role: 'user', text: userText }],
    allowTools: false,
    jsonMode: true,
    signal: params.signal,
  });

  const parsed = parseJudgeOutput(resp.text || '', evidenceCheck);
  const diff = describeExperimentDiff(params.sideA, params.sideB);
  return {
    ...parsed,
    experiment: { text: diff.text, confounded: diff.confounded },
    judgeModel: `${params.endpoint.provider} / ${params.endpoint.modelId}`,
    usage: resp.usage,
  };
}
