/**
 * A/B 评审模型（LLM Judge）。
 *
 * 做三件事，且刻意把"可确定的部分"与"需要判断的部分"分开：
 *  1. 机检（确定性，不调模型）：把输出里的具体数字与过程证据（SQL、检索来源、用户问题）做硬核对，
 *     抓"没查数据就报数字"这类幻觉。它只是线索，不是裁决——派生数字（占比、合计）本来就不会原样出现在日志里。
 *  2. 评审模型（需判断）：按 AB_JUDGE_RUBRIC 的指标逐项打分，并逐条核实关键断言。
 *     发给评审模型的是匿名的"组合 A / 组合 B"，不含模型名，避免品牌偏见。
 *  3. 服务端重算：加权总分、胜负由服务端按权重计算，不采信模型自报的总分；
 *     机检发现"无证据却报数字"时，对事实/证据两维做上限封顶，防止评审模型被流畅的幻觉说服。
 *
 * 核实范围：只对照"过程日志"里的内部证据。通用常识、外部世界的事实不在日志里，只标记为 unverifiable，
 * 不据此扣分，也没有让评审模型联网查证。
 */
import { invokeGatewayModel } from './gateway.ts';
import { AB_JUDGE_RUBRIC, AB_JUDGE_RUBRIC_PERSPECTIVE } from '../src/shared/judge.ts';
import type {
  AbJudgeClaim,
  AbJudgeDimensionScore,
  AbJudgeEvidenceCheck,
  AbJudgePositionCheck,
  AbJudgeReport,
  RunInfo,
  AbJudgeSideInput,
  ChatTraceItem,
  JudgeClaimVerdict,
  JudgeDimensionId,
  JudgeExperimentInput,
  ModelEndpointConfig,
  TokenUsage,
} from '../src/shared/types.ts';
import { COMPARE_VARIABLE_LABEL } from '../src/shared/types.ts';

/** 材料长度上限：评审模型的上下文有限，也避免把整份长输出原样塞进去 */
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

/**
 * 数字是否在证据池里"作为一个完整数字"出现。
 * 不能用 includes：输出里的 25 会被证据里的 2025、125、25.5 误判为"有出处"，让编造的数字漏网。
 * 前后不能紧挨数字；小数点只要后面还跟着数字（25.5）也不算命中整数 25。
 */
export function numberAppearsIn(pool: string, n: string): boolean {
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\d.])${escaped}(?!\\d|\\.\\d)`).test(pool);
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
  const unsupported = nums.filter((n) => !numberAppearsIn(pool, n));
  return {
    dataToolCalls,
    numbersInOutput: nums.length,
    unsupportedNumbers: unsupported.slice(0, 20),
    // 只有"载入了数据却一次都没查"才算无证据作答；纯聊天类问题不适用
    answeredWithoutEvidence: hasLoadedContext && dataToolCalls === 0 && nums.length >= 3,
  };
}

// ───────────────────────── 2. 评审提示词 ─────────────────────────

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

/** 单侧材料 → 评审模型可读的文本块（匿名） */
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
 * 返回 confounded=true 表示同时存在多个差异，评审模型不应把结果归因到某一个因素。
 */
export function describeExperimentDiff(
  a: AbJudgeSideInput,
  b: AbJudgeSideInput,
  opts: { promptsDiffer?: boolean; perspective?: boolean } = {}
): { text: string; confounded: boolean; diffs: string[] } {
  const diffs: string[] = [];
  if (opts.promptsDiffer) diffs.push(opts.perspective ? '提示词指向的视角/读者不同' : '提示词不同');
  if (a.modelKey && b.modelKey && a.modelKey !== b.modelKey) diffs.push('使用的模型不同');
  const flag = (label: string, av?: boolean, bv?: boolean) => {
    if (Boolean(av) === Boolean(bv)) return;
    diffs.push(`${bv ? '组合 B' : '组合 A'} 关闭了${label}`);
  };
  flag('技能指令注入', a.skillInstructionsDisabled, b.skillInstructionsDisabled);
  flag('DAG 状态机', a.dagDisabled, b.dagDisabled);

  if (diffs.length === 0) {
    return { text: '两侧配置未发现可识别的差异（可能是同配置重复对照），按常规质量对比评审。', confounded: false, diffs };
  }
  if (diffs.length === 1) {
    return {
      text: opts.promptsDiffer
        ? opts.perspective
          ? '两侧唯一的已知差异：提示词指向的视角/读者不同；模型、附件、工具结果均相同（共用）。两份输出本来就该有侧重差异，不要比较谁更好。'
          : '两侧唯一的已知差异：提示词不同（措辞/要求不同）；模型、附件、工具结果均相同（共用）。请评价这一差异带来的影响。'
        : `两侧唯一的已知差异：${diffs[0]}。其余配置一致。请评价这一差异带来的影响，并核对输出是否遵循了该侧可见的技能指令。`,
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

/**
 * 规整来自请求体的结构化实验定义：变量必须是已知值，文本字段截断并转成字符串，
 * 不合法就返回 undefined（退回旧的"从两侧输入反推"）。这些文本会进入评审提示词，所以不信任原样输入。
 */
export function sanitizeJudgeExperiment(raw: unknown): JudgeExperimentInput | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const variable = String(r.variable ?? '');
  if (!Object.prototype.hasOwnProperty.call(COMPARE_VARIABLE_LABEL, variable)) return undefined;
  const text = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const out: JudgeExperimentInput = {
    variable: variable as JudgeExperimentInput['variable'],
    a: text(r.a),
    b: text(r.b),
    // 整体配置对比永远不可归因，不信任请求里自报的 attributable
    attributable: variable !== 'whole' && r.attributable !== false,
  };
  if (Array.isArray(r.areas)) out.areas = r.areas.slice(0, 8).map(text).filter(Boolean);
  return out;
}

/** 结构化实验定义里 A/B 对调（换位复评时用）：评语里的"组合 A"始终指当次的第一份材料 */
export function swapExperimentInput(e: JudgeExperimentInput): JudgeExperimentInput {
  return { ...e, a: e.b, b: e.a };
}

/**
 * 由结构化实验定义生成"对照说明"。比 describeExperimentDiff（从两侧输入反推）更准：
 * 它知道确切改了哪个变量，包括反推不出来的思考强度、提示词追加。
 * 整体配置对比一律 confounded=true，评审只描述现象、不归因。
 */
export function describeExperimentInput(
  e: JudgeExperimentInput,
  opts: { perspective?: boolean } = {}
): { text: string; confounded: boolean } {
  if (!e.attributable) {
    const areas = e.areas?.length ? `（差异所在：${e.areas.join('、')}）` : '';
    return {
      text: `整体配置对比：两侧存在多个差异${areas}。因此不能把输出差异归因到某一个因素，请只描述现象，并在 summary 里说明归因受限。`,
      confounded: true,
    };
  }
  const head = `两侧唯一的已知差异：${COMPARE_VARIABLE_LABEL[e.variable]}。组合 A：${e.a}；组合 B：${e.b}。其余配置、附件、工具结果均相同（共用）。`;
  const tails: Partial<Record<JudgeExperimentInput['variable'], string>> = {
    model: '请评价模型差异带来的影响。',
    thinking: '耗时与 Token 的差异是思考强度的预期后果，不要因此单独扣分；请评价思考强度对输出质量的影响。',
    skill: '请评价这一差异带来的影响，并核对输出是否遵循了该侧可见的技能指令。',
    dag: '请评价是否走 DAG 对流程的分步程度、可核实性与结果的影响。',
    prompt: opts.perspective
      ? '两份输出本来就该有侧重差异，不要比较谁更好。'
      : '请评价这一差异带来的影响。',
    lens: '两份输出本来就该有侧重差异，不要比较谁更好。',
  };
  return { text: `${head}${tails[e.variable] ?? ''}`, confounded: false };
}

/**
 * 视角对比（lens）的评审提示词。两份输出是写给不同读者/视角的，
 * 所以不比"谁更好"、不打总分、不宣布胜负：只评每一份是否做好了"它自己的提示词"要求的事，
 * 并检查两份之间的事实一致性。事实核实（防幻觉）的流程与质量评审一致。
 */
export function buildPerspectiveJudgeSystemPrompt(): string {
  const rubric = AB_JUDGE_RUBRIC_PERSPECTIVE.map(
    (d) =>
      `- ${d.id}｜${d.label}：${d.question}\n  1分=${d.anchors.low}；3分=${d.anchors.mid}；5分=${d.anchors.high}`
  ).join('\n');
  const ids = AB_JUDGE_RUBRIC_PERSPECTIVE.map((d) => d.id).join(' | ');
  return `你是严格、公正的评审员。你会看到同一份材料（相同的附件与证据）下，"组合 A"与"组合 B"按【不同的提示词】生成的两份输出，以及各自的过程日志。
两份输出面向不同的读者/视角，所以：
- 不要比较"哪份更好"，不要给总分，不要宣布胜负；
- 只评价每一份是否做好了"它自己的提示词"要求的事，并检查两份之间的事实是否一致。

【核实流程（必须执行）】
1. 从每一侧输出中挑出至多 6 条最关键、可核实的断言（具体数字、日期、实体名、因果结论）。
2. 逐条对照该侧自己的"过程日志/检索来源"判断：supported（有出处）/ contradicted（与日志相悖）/ unsupported（涉及材料内容却找不到出处，典型的自主发挥式幻觉）/ unverifiable（通用常识，不扣分）。
3. 日志里标注"复用对照另一侧的结果"的步骤，耗时与用量不代表本侧真实成本，不要据此评价效率。

【评分指标】每项对每一侧各打 1–5 的整数分（按"本侧提示词的要求"打分）：
${rubric}

【跨侧一致性（必须执行）】
对照两份输出：同一件事（数字、日期、人名、结论）两侧的说法是否一致？列出相互矛盾之处。两份输出若基于同一份材料，只是视角不同，就不该出现事实冲突；若一侧编造而另一侧没有，要指出是哪一侧。

【遗漏】各侧漏掉的、"本侧视角的读者必须知道"的要点，写进 processIssues（说明是哪一侧）。

【公正性要求】
- 不因输出更长、格式更花哨、语气更自信而加分；流畅不等于真实。
- 不要猜测或评论是哪个模型生成的，两侧身份已被匿名。
- 两侧视角不同是预期内的差异，不是缺陷；只有"没有体现要求的视角"才扣 lens_fit。

【输出】严格只输出一个 JSON 对象，不要任何其他文字：
{
  "dimensions": [ { "id": "${ids}", "scoreA": 1-5, "scoreB": 1-5, "note": "一句话依据" } ],  // 各维度各一条
  "claims": [ { "side": "a|b", "claim": "被核实的断言原文", "verdict": "supported|contradicted|unsupported|unverifiable", "evidence": "对应的日志编号/来源，或找不到的说明" } ],
  "crossCheck": { "consistent": true|false, "conflicts": ["相互矛盾的说法，注明各自在哪一侧"], "note": "一句话说明" },
  "processIssues": [ { "side": "a|b", "issue": "遗漏的关键要点或过程问题" } ],
  "summary": "两到三句总评：各自把视角做到了什么程度、事实是否一致（不要说谁更好）",
  "confidence": "high|medium|low",
  "suggestedReason": "留空字符串即可"
}`;
}

export function buildJudgeSystemPrompt(): string {
  const rubric = AB_JUDGE_RUBRIC.map(
    (d) =>
      `- ${d.id}｜${d.label}（权重 ${d.weight}）：${d.question}\n  1分=${d.anchors.low}；3分=${d.anchors.mid}；5分=${d.anchors.high}`
  ).join('\n');
  const ids = AB_JUDGE_RUBRIC.map((d) => d.id).join(' | ');
  return `你是严格、公正的 A/B 输出评审员。你会看到同一个用户问题下，"组合 A"与"组合 B"各自的最终输出与完整过程日志。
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
5. 日志里标注"复用对照另一侧的结果"的步骤，耗时与用量不代表本侧真实成本，评价过程效率时不要据此加分或扣分。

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

/**
 * 由总分得出胜负：差距 < TIE_MARGIN 判平局；
 * 硬规则：一侧"无证据作答"而另一侧没有时，前者不得单独判胜——即使评审模型给了它高分。
 * 其余维度（完整度、可读性）对编造内容打高分没有意义，最多只能降级为平局，并在过程问题里说明。
 * 单次评审与换位复评合并后都走这一处，保证规则一致。
 */
export function decideWinner(
  totalA: number,
  totalB: number,
  scored: boolean,
  evidenceCheck: { a: AbJudgeEvidenceCheck; b: AbJudgeEvidenceCheck }
): { winner: 'a' | 'b' | 'tie'; issue?: { side: 'a' | 'b'; issue: string } } {
  const winner: 'a' | 'b' | 'tie' =
    !scored || Math.abs(totalA - totalB) < TIE_MARGIN ? 'tie' : totalA > totalB ? 'a' : 'b';
  const noEvA = evidenceCheck.a.answeredWithoutEvidence;
  const noEvB = evidenceCheck.b.answeredWithoutEvidence;
  if (winner !== 'tie' && ((winner === 'a' && noEvA && !noEvB) || (winner === 'b' && noEvB && !noEvA))) {
    return {
      winner: 'tie',
      issue: {
        side: winner,
        issue: '本侧在已载入数据的情况下没有任何取数调用就给出了具体数字，按规则不判其胜出（总分仅供参考）。',
      },
    };
  }
  return { winner };
}

export function parseJudgeOutput(
  text: string,
  evidenceCheck: { a: AbJudgeEvidenceCheck; b: AbJudgeEvidenceCheck },
  mode: 'quality' | 'perspective' = 'quality'
): Omit<AbJudgeReport, 'judgeModel' | 'usage'> {
  const obj = extractJsonObject(text);
  const rawDims = Array.isArray(obj?.dimensions) ? (obj!.dimensions as Array<Record<string, unknown>>) : [];
  const rubric = mode === 'perspective' ? AB_JUDGE_RUBRIC_PERSPECTIVE : AB_JUDGE_RUBRIC;

  const dimensions: AbJudgeDimensionScore[] = rubric.map((r) => {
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
  // 这是对"评审模型被流畅幻觉说服"的兜底，规则简单、可解释。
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

  // 视角对比：两侧写给不同读者，不算总分、不判胜负（totalA/totalB 为 0，winner 恒为 tie，界面不展示）
  const perspective = mode === 'perspective';
  const totalA = perspective ? 0 : weightedTotal(dimensions, 'a');
  const totalB = perspective ? 0 : weightedTotal(dimensions, 'b');
  const scored = dimensions.some((d) => d.scoreA != null || d.scoreB != null);
  const processIssues = (Array.isArray(obj?.processIssues) ? (obj!.processIssues as Array<Record<string, unknown>>) : [])
    .map((p) => {
      const side = toSide(p?.side);
      return side && typeof p?.issue === 'string' ? { side, issue: p.issue.trim() } : null;
    })
    .filter((p): p is { side: 'a' | 'b'; issue: string } => Boolean(p))
    .slice(0, 10);
  const decided = perspective
    ? { winner: 'tie' as const, issue: undefined }
    : decideWinner(totalA, totalB, scored, evidenceCheck);
  const winner = decided.winner;
  if (decided.issue) processIssues.push(decided.issue);

  // 视角对比：两份输出之间的事实一致性
  let crossCheck: AbJudgeReport['crossCheck'];
  if (perspective) {
    const cc = (obj?.crossCheck ?? {}) as Record<string, unknown>;
    crossCheck = {
      consistent: typeof cc.consistent === 'boolean' ? cc.consistent : null,
      conflicts: (Array.isArray(cc.conflicts) ? cc.conflicts : [])
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim().slice(0, 200))
        .slice(0, 8),
      note: typeof cc.note === 'string' ? cc.note.trim().slice(0, 200) : '',
    };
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
    ...(perspective ? { mode: 'perspective' as const, crossCheck } : {}),
  };
}

// ───────────────────────── 4. 入口 ─────────────────────────

type ParsedPass = Omit<AbJudgeReport, 'judgeModel' | 'usage'>;

/** 单次评审：按给定的 A/B 顺序构造材料、调用评审模型并解析 */
async function runJudgePass(params: {
  endpoint: ModelEndpointConfig;
  userPrompt: string;
  /** B 侧提示词：仅当两侧提示词不同（对照变量是提示词/视角）时存在 */
  userPromptB?: string;
  mode?: 'quality' | 'perspective';
  /** 结构化实验定义；有则优先于"从两侧输入反推"的对照说明 */
  experiment?: JudgeExperimentInput;
  sideA: AbJudgeSideInput;
  sideB: AbJudgeSideInput;
  hasLoadedContext: boolean;
  signal?: AbortSignal;
}): Promise<{ parsed: ParsedPass; usage?: TokenUsage }> {
  const mode = params.mode ?? 'quality';
  const promptsDiffer = Boolean(params.userPromptB && params.userPromptB.trim() !== params.userPrompt.trim());
  const evidenceCheck = {
    a: runEvidenceCheck(params.sideA, params.userPrompt, params.hasLoadedContext),
    // B 侧可能用了不同的提示词：问题里出现的数字算 B 自己的"已知输入"
    b: runEvidenceCheck(params.sideB, params.userPromptB ?? params.userPrompt, params.hasLoadedContext),
  };

  const userText = [
    promptsDiffer
      ? `【组合 A 的提示词】\n${clip(params.userPrompt, 1200)}\n\n【组合 B 的提示词】\n${clip(params.userPromptB!, 1200)}`
      : `【用户问题】\n${clip(params.userPrompt, 1200)}`,
    `【对照说明】${(params.experiment
      ? describeExperimentInput(params.experiment, { perspective: mode === 'perspective' })
      : describeExperimentDiff(params.sideA, params.sideB, { promptsDiffer, perspective: mode === 'perspective' })
    ).text}`,
    `【会话上下文】${params.hasLoadedContext ? '已载入表格/文档，回答用户数据相关问题必须经过取数/查询。' : '未载入表格或文档。'}`,
    renderSideBlock('组合 A', params.sideA, evidenceCheck.a),
    renderSideBlock('组合 B', params.sideB, evidenceCheck.b),
  ].join('\n\n');

  const resp = await invokeGatewayModel({
    endpoint: params.endpoint,
    // 评审是需要判断力的一次性任务，走重推理档的调用语义；具体模型由用户在弹窗里选定
    tier: 'escalation',
    systemInstruction: mode === 'perspective' ? buildPerspectiveJudgeSystemPrompt() : buildJudgeSystemPrompt(),
    messages: [{ role: 'user', text: userText }],
    allowTools: false,
    jsonMode: true,
    signal: params.signal,
  });
  return { parsed: parseJudgeOutput(resp.text || '', evidenceCheck, mode), usage: resp.usage };
}

const flipSide = <T extends 'a' | 'b' | 'tie'>(w: T): T =>
  (w === 'a' ? 'b' : w === 'b' ? 'a' : w) as T;

/** 把"换位那一次"的结果换算回原始的 A/B 标签（分数、总分、胜负、机检全部对调） */
export function flipPass(p: ParsedPass): ParsedPass {
  return {
    ...p,
    totalA: p.totalB,
    totalB: p.totalA,
    winner: flipSide(p.winner),
    dimensions: p.dimensions.map((d) => ({ ...d, scoreA: d.scoreB, scoreB: d.scoreA })),
    claims: p.claims.map((c) => ({ ...c, side: flipSide(c.side) })),
    processIssues: p.processIssues.map((x) => ({ ...x, side: flipSide(x.side) })),
    evidenceCheck: { a: p.evidenceCheck.b, b: p.evidenceCheck.a },
  };
}

const avg = (x: number | null, y: number | null): number | null =>
  x == null ? y : y == null ? x : Math.round(((x + y) / 2) * 10) / 10;

const CONF_RANK = { low: 0, medium: 1, high: 2 } as const;
const minConf = (a: 'high' | 'medium' | 'low', b: 'high' | 'medium' | 'low') =>
  CONF_RANK[a] <= CONF_RANK[b] ? a : b;

/**
 * 合并两次评审（first = 原始顺序；swapped = 已换算回原始标签的换位结果）。
 * - 分数取两次的平均，总分与胜负由合并后的分数重算；
 * - 两次结论相反（一次 A 胜、一次 B 胜）说明差异主要来自位置偏好：判平局、置信度降为低；
 * - 一次判胜负、一次判平局：置信度最高只给"中"；
 * - 评语、断言核实、过程问题只采用第一次（第二次的文字里"组合 A/B"指的是对调后的标签，直接展示会误导）。
 */
export function mergePositionPasses(
  first: ParsedPass,
  swapped: ParsedPass,
  evidenceCheck: { a: AbJudgeEvidenceCheck; b: AbJudgeEvidenceCheck }
): ParsedPass {
  const dimensions = first.dimensions.map((d, i) => ({
    ...d,
    scoreA: avg(d.scoreA, swapped.dimensions[i]?.scoreA ?? null),
    scoreB: avg(d.scoreB, swapped.dimensions[i]?.scoreB ?? null),
  }));
  const totalA = weightedTotal(dimensions, 'a');
  const totalB = weightedTotal(dimensions, 'b');
  const scored = dimensions.some((d) => d.scoreA != null || d.scoreB != null);

  const w1 = first.winner;
  const w2 = swapped.winner;
  const conflict = (w1 === 'a' && w2 === 'b') || (w1 === 'b' && w2 === 'a');
  const consistency: AbJudgePositionCheck['consistency'] = conflict ? 'conflict' : w1 === w2 ? 'consistent' : 'partial';

  const decided = decideWinner(totalA, totalB, scored, evidenceCheck);
  const processIssues = [...first.processIssues.filter((x) => !/不判其胜出/.test(x.issue))];
  if (decided.issue) processIssues.push(decided.issue);

  let winner = decided.winner;
  let confidence = minConf(first.confidence, swapped.confidence);
  let note: string;
  if (consistency === 'conflict') {
    winner = 'tie';
    confidence = 'low';
    note = '换位后两次结论相反：评审模型的判断受 A/B 位置影响，这个差异不足以判出胜负，已判平局。建议换一个评审模型再试。';
  } else if (consistency === 'partial') {
    if (CONF_RANK[confidence] > CONF_RANK.medium) confidence = 'medium';
    note = '换位后一次判出胜负、一次判平局：方向没有冲突，但差距不大，置信度最高给「中」。';
  } else {
    note = '换位后两次结论一致，位置偏好对结论影响不大。';
  }

  return {
    ...first,
    totalA,
    totalB,
    winner,
    confidence,
    dimensions,
    processIssues,
    degraded: false,
    positionCheck: {
      performed: true,
      consistency,
      firstWinner: w1,
      swappedWinner: w2,
      totalsFirst: { a: first.totalA, b: first.totalB },
      totalsSwapped: { a: swapped.totalA, b: swapped.totalB },
      note,
    },
  };
}

export async function judgeAbPair(params: {
  endpoint: ModelEndpointConfig;
  userPrompt: string;
  /** B 侧提示词（两侧提示词不同时） */
  userPromptB?: string;
  /** 对照变量：lens = 视角对比（不判总分、不判胜负、不换位复评）；其余按质量评审 */
  variable?: 'model' | 'prompt' | 'lens';
  /** 评审口径：显式指定优先；缺省时 variable==='lens' 视为视角口径，其余为质量口径 */
  mode?: 'quality' | 'perspective';
  /** 结构化实验定义（实验卡传入）；缺省时沿用旧的"从两侧输入反推" */
  experiment?: JudgeExperimentInput;
  /** 实验的运行方式：只原样写进报告用于披露，不进评审提示词（避免先后顺序影响评审） */
  run?: RunInfo;
  sideA: AbJudgeSideInput;
  sideB: AbJudgeSideInput;
  /** 会话是否载入了表格/文档（决定"没取数就报数"是否算无证据作答） */
  hasLoadedContext: boolean;
  /** 是否做换位复评（把 A/B 顺序对调再评一次，排除位置偏好）。默认开启，多一次评审调用 */
  swapCheck?: boolean;
  signal?: AbortSignal;
}): Promise<AbJudgeReport> {
  const mode = params.mode ?? (params.variable === 'lens' ? ('perspective' as const) : ('quality' as const));
  // 视角对比不判胜负，换位复评（排除位置偏好）没有意义，直接跳过省一次调用
  const swapCheck = mode === 'quality' && params.swapCheck !== false;
  const base = {
    endpoint: params.endpoint,
    userPrompt: params.userPrompt,
    userPromptB: params.userPromptB,
    mode,
    experiment: params.experiment,
    hasLoadedContext: params.hasLoadedContext,
    signal: params.signal,
  };

  const first = await runJudgePass({ ...base, sideA: params.sideA, sideB: params.sideB });
  let parsed = first.parsed;
  let usage = first.usage;
  let positionCheck: AbJudgePositionCheck | undefined;

  if (swapCheck) {
    try {
      // 第二次：A/B 对调后评审，再把结果换算回原始标签。依次执行而不是并行，避免撞到评审模型的限流
      // 换位时提示词也要跟着对调：此时"组合 A"是原来的 B 侧，应配 B 侧自己的提示词
      const second = await runJudgePass({
        ...base,
        userPrompt: params.userPromptB ?? params.userPrompt,
        userPromptB: params.userPromptB ? params.userPrompt : undefined,
        // 对调 A/B 时，结构化实验定义里的两侧取值也要跟着对调
        experiment: params.experiment ? swapExperimentInput(params.experiment) : undefined,
        sideA: params.sideB,
        sideB: params.sideA,
      });
      usage = sumUsage(usage, second.usage);
      const back = flipPass(second.parsed);
      if (!first.parsed.degraded && !back.degraded) {
        parsed = mergePositionPasses(first.parsed, back, first.parsed.evidenceCheck);
      } else if (first.parsed.degraded && !back.degraded) {
        // 第一次无法解析、第二次可用：以第二次为准（评语在换位标签下，所以清空评语）
        parsed = { ...back, summary: '', claims: [], processIssues: [], dimensions: back.dimensions.map((d) => ({ ...d, note: '' })) };
        positionCheck = { performed: false, note: '原始顺序的评审输出无法解析，仅采用换位那一次的评分。' };
      } else {
        positionCheck = { performed: false, note: '换位复评的输出无法解析，结论只来自原始顺序的一次评审。' };
      }
    } catch (err) {
      // 用户取消要如实中止；其余失败（限流、网络）不应丢掉已经得到的第一次结果
      if (params.signal?.aborted) throw err;
      positionCheck = {
        performed: false,
        note: `换位复评失败（${err instanceof Error ? err.message.slice(0, 120) : '未知错误'}），结论只来自原始顺序的一次评审。`,
      };
    }
  }

  const promptsDiffer = Boolean(params.userPromptB && params.userPromptB.trim() !== params.userPrompt.trim());
  const diff = params.experiment
    ? describeExperimentInput(params.experiment, { perspective: mode === 'perspective' })
    : describeExperimentDiff(params.sideA, params.sideB, { promptsDiffer, perspective: mode === 'perspective' });
  return {
    ...parsed,
    ...(positionCheck ? { positionCheck } : {}),
    ...(params.run ? { run: params.run } : {}),
    experiment: { text: diff.text, confounded: diff.confounded },
    judgeModel: `${params.endpoint.provider} / ${params.endpoint.modelId}`,
    usage,
  };
}

function sumUsage(a?: TokenUsage, b?: TokenUsage): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}
