/**
 * 对照实验（实验卡）的纯逻辑：把"一个变量 + A/B 两侧取值"还原成两侧各自的真实设置，
 * 并校验"两侧只差所选的那一项"。前后端共用、不含任何 I/O，便于单测。
 *
 * 核心约束：除所选变量外，其余配置一律取自 base（实验创建时的全局设置快照），
 * 所以两侧天然只差一个变量；diffAreas / validateExperiment 是兜底，防止后续改动破坏这条约束。
 */
import type {
  AbJudgeSideInput,
  ChatMessage,
  CompareExperimentSpec,
  CompareVariable,
  CompareVariantValue,
  GatewaySettings,
  AdoptedFrom,
  ChatSession,
  CompareExperiment,
  JudgeExperimentInput,
  ModelEndpointConfig,
  RoutingStrategy,
  ThinkingSetting,
  TokenUsage,
} from './types.ts';
import { COMPARE_VARIABLE_LABEL, normalizeRoutingStrategy, ROUTING_STRATEGY_LABEL } from './types.ts';
import { isSameModelEndpoint } from './judge.ts';

/** 两侧可能出现差异的方面 */
export type DiffArea = 'model' | 'thinking' | 'skill' | 'dag' | 'routing' | 'prompt' | 'prompt_order' | 'split_analysis' | 'writing_flow' | 'other';

const AREA_LABEL: Record<DiffArea, string> = {
  model: '模型',
  thinking: '思考强度',
  skill: '技能指令',
  dag: 'DAG',
  routing: '路由策略',
  prompt: '提示词追加',
  prompt_order: '写作请求顺序',
  split_analysis: '取数与分析分段',
  writing_flow: '写作流程',
  other: '其他设置',
};

/** 去掉对照开关字段：base 是"共同设置"，不应自带开关，开关只由 skill / dag / prompt_order 变量决定 */
export function stripCompareFlags(s: GatewaySettings): GatewaySettings {
  const { disableSkillInstructions: _s, disableDag: _d, writingPromptOrder: _o, writingFlow: _w, ...rest } = s;
  return rest as GatewaySettings;
}

/** 把共享提示与某一侧的追加内容拼成该侧实际收到的消息；追加为空则原样返回 */
export function composePrompt(main: string, addition?: string): string {
  const extra = (addition ?? '').trim();
  return extra ? `${main}\n\n${extra}` : main;
}

/** 解析某一侧的真实设置与提示追加。未被选中的部分一律来自 base */
export function resolveSide(
  spec: CompareExperimentSpec,
  side: 'a' | 'b'
): { settings: GatewaySettings; promptAddition: string } {
  const v: CompareVariantValue = spec[side];
  const base = stripCompareFlags(spec.base);
  switch (v.variable) {
    case 'model':
      // 换模型时思考强度仍取全局，保证"只差模型"
      return {
        settings: {
          ...base,
          native: undefined, // 对照变量是两档模型，单独的 Native 模型会盖掉它
          lightweight: { ...v.lightweight, thinking: base.lightweight.thinking },
          escalation: { ...v.escalation, thinking: base.escalation.thinking },
        },
        promptAddition: '',
      };
    case 'thinking':
      return {
        settings: {
          ...base,
          native: undefined, // 同上：否则思考强度的差异对 Native 不生效
          lightweight: { ...base.lightweight, thinking: v.lightweight },
          escalation: { ...base.escalation, thinking: v.escalation },
        },
        promptAddition: '',
      };
    case 'skill':
      return {
        settings: v.disableSkillInstructions ? { ...base, disableSkillInstructions: true } : base,
        promptAddition: '',
      };
    case 'dag':
      return { settings: v.disableDag ? { ...base, disableDag: true } : base, promptAddition: '' };
    case 'routing':
      return {
        settings: {
          ...base,
          routingStrategy: normalizeRoutingStrategy(v.strategy),
          lightweight: v.lightweight ?? base.lightweight,
          escalation: v.escalation ?? base.escalation,
        },
        promptAddition: '',
      };
    case 'prompt':
      return { settings: base, promptAddition: v.addition };
    case 'prompt_order':
      // 两侧都显式写入：写作器据此给每次运行加独立标记，避免两侧互相借用缓存
      return { settings: { ...base, writingPromptOrder: v.order }, promptAddition: '' };
    case 'split_analysis':
      return { settings: { ...base, splitAnalysis: v.splitAnalysis }, promptAddition: '' };
    case 'writing_flow':
      return { settings: { ...base, writingFlow: v.flow === 'small' ? 'small' : undefined }, promptAddition: '' };
    case 'whole':
      // 整体配置：设置整体替换，同样规整掉开关之外的无关字段不做处理，开关按其自身取值保留
      return { settings: v.settings, promptAddition: v.addition };
  }
}

const thinkingOf = (e: ModelEndpointConfig): ThinkingSetting => e.thinking ?? 'default';

/** 比较两侧的真实设置与追加内容，列出确实存在差异的方面 */
export function diffAreas(
  a: { settings: GatewaySettings; promptAddition: string },
  b: { settings: GatewaySettings; promptAddition: string }
): DiffArea[] {
  const out: DiffArea[] = [];
  const A = a.settings;
  const B = b.settings;
  if (!isSameModelEndpoint(A.lightweight, B.lightweight) || !isSameModelEndpoint(A.escalation, B.escalation)) out.push('model');
  if (thinkingOf(A.lightweight) !== thinkingOf(B.lightweight) || thinkingOf(A.escalation) !== thinkingOf(B.escalation)) out.push('thinking');
  if (Boolean(A.disableSkillInstructions) !== Boolean(B.disableSkillInstructions)) out.push('skill');
  if (Boolean(A.disableDag) !== Boolean(B.disableDag)) out.push('dag');
  if (normalizeRoutingStrategy(A.routingStrategy) !== normalizeRoutingStrategy(B.routingStrategy)) out.push('routing');
  if (a.promptAddition.trim() !== b.promptAddition.trim()) out.push('prompt');
  if ((A.writingPromptOrder ?? 'task_first') !== (B.writingPromptOrder ?? 'task_first')) out.push('prompt_order');
  if (Boolean(A.splitAnalysis) !== Boolean(B.splitAnalysis)) out.push('split_analysis');
  if (A.writingFlow !== B.writingFlow) out.push('writing_flow');
  if (A.maxSteps !== B.maxSteps || A.sqlErrorThreshold !== B.sqlErrorThreshold || A.autoEscalate !== B.autoEscalate) out.push('other');
  return out;
}

const endpointOk = (e: ModelEndpointConfig | undefined) => Boolean(e && e.provider && e.modelId && e.modelId.trim());

/**
 * 校验一次实验是否可以运行：
 *  - A、B 必须选同一个变量；
 *  - 模型取值必须完整；
 *  - 两侧至少要有一处差异（否则没有对比意义）；
 *  - 非"整体配置"时，差异只能落在所选变量上（兜底断言）。
 */
export function validateExperiment(spec: CompareExperimentSpec): { ok: true } | { ok: false; error: string } {
  if (spec.a.variable !== spec.b.variable) return { ok: false, error: '两侧必须对比同一个变量。' };
  const variable = spec.a.variable;
  if (variable === 'model') {
    const bad = (['a', 'b'] as const).some((side) => {
      const v = spec[side];
      return v.variable !== 'model' || !endpointOk(v.lightweight) || !endpointOk(v.escalation);
    });
    if (bad) return { ok: false, error: '请为 A、B 两侧都选好模型。' };
  }
  if (variable === 'routing') {
    const bad = (['a', 'b'] as const).some((side) => {
      const v = spec[side];
      if (v.variable !== 'routing') return true;
      if (v.lightweight && !endpointOk(v.lightweight)) return true;
      if (v.escalation && !endpointOk(v.escalation)) return true;
      return false;
    });
    if (bad) return { ok: false, error: '请确保已覆盖的模型信息完整。' };
  }
  const diff = diffAreas(resolveSide(spec, 'a'), resolveSide(spec, 'b'));
  if (diff.length === 0) return { ok: false, error: '两侧没有差异，无法形成对比。' };
  if (variable !== 'whole') {
    // 路由策略对比允许同时调整模型（与另一侧不同时弹非阻塞提示，不刚性锁死）
    const allowed = variable === 'routing' ? new Set<DiffArea>(['routing', 'model', 'thinking']) : new Set<DiffArea>([variable as DiffArea]);
    const outside = diff.filter((d) => !allowed.has(d));
    if (outside.length > 0) {
      return { ok: false, error: `两侧在「${COMPARE_VARIABLE_LABEL[variable]}」之外还存在差异：${outside.map((d) => AREA_LABEL[d]).join('、')}。` };
    }
  }
  return { ok: true };
}

/** 非阻塞提示：模型未锁死、工具面差异、Pi 不可用降级提醒 */
export function experimentWarnings(spec: CompareExperimentSpec, piAvailable?: boolean): string[] {
  const warnings: string[] = [];
  const aRes = resolveSide(spec, 'a');
  const bRes = resolveSide(spec, 'b');
  const stratA: RoutingStrategy = normalizeRoutingStrategy(aRes.settings.routingStrategy);
  const stratB: RoutingStrategy = normalizeRoutingStrategy(bRes.settings.routingStrategy);
  const usesPi = (s: RoutingStrategy) => s === 'pi' || s === 'direct_plus';

  if (spec.a.variable === 'routing') {
    const diff = diffAreas(aRes, bRes);
    if (diff.includes('model') || diff.includes('thinking')) {
      warnings.push('提示：两侧的模型或思考强度不同，结果差异会同时包含路由与模型因素，无法严格单变量归因，但仍可自由对比。');
    }
    if ((usesPi(stratA) && !usesPi(stratB)) || (usesPi(stratB) && !usesPi(stratA))) {
      warnings.push('提示：Pi 侧默认使用重推理档（escalation）且拥有独立文件工具面，不含 SQL / 外部世界（mom-mcp）工具；直答侧默认使用轻量档（lightweight）。对比时请留意耗时、Token 与实际执行路径。');
    }
  }
  if (spec.a.variable === 'prompt_order') {
    warnings.push('只对分章写作生效：需要要求交付长文、深度报告，或带超过 1.4 万字符的附件并要求交付讲稿、报告。过程里没有“撰写第 1 章”，说明没有走到，这轮不算数。');
    if (stratA === 'pi') warnings.push('当前路由策略是只用 Pi，不会进入分章写作，两侧不会有差别。请先在设置里改为三阶段自动。');
  }
  if (spec.a.variable === 'split_analysis') {
    warnings.push('只对要求分析原因、给建议或写短报告的提问生效，并且要有已载入的表格或已连接的业务系统；要图表、看板或文件时不生效。过程里没有“根据检查过的材料写分析”，说明没有走到，这轮不算数。');
    if (stratA === 'pi') warnings.push('当前路由策略是只用 Pi，不会走到这一步，两侧不会有差别。请先在设置里改为三阶段自动。');
  }
  if (spec.a.variable === 'writing_flow') {
    warnings.push('只对按原文写作流程分章交付的报告、讲稿生效，要点名从业务系统等来源取材或带长附件；停用了 DAG 时两侧没有差别。过程里没有“撰写第 1 章”，说明没有走到，这轮不算数。');
    if (spec.base.disableDag) warnings.push('当前设置停用了 DAG，两侧都会走原流程，不会有差别。请先恢复 DAG。');
    if (stratA === 'pi') warnings.push('当前路由策略是只用 Pi，不会进入分章写作，两侧不会有差别。请先在设置里改为三阶段自动。');
  }
  if (piAvailable === false && (usesPi(stratA) || usesPi(stratB))) {
    warnings.push('当前服务端 Pi SDK 未安装或已被 AGENTPOD_PI_ENABLED=0 禁用：运行涉及 Pi 的策略时将自动降级为 Native，对比结果会标注降级信息。');
  }
  return warnings;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const modelText = (e: ModelEndpointConfig) => `${e.provider}/${e.modelId}`;

/** 某一侧取值的一句话描述。anonymize=true 时不披露模型型号（发给评审模型用） */
export function describeVariantValue(v: CompareVariantValue, opts: { anonymize?: boolean } = {}): string {
  switch (v.variable) {
    case 'model':
      return opts.anonymize
        ? '某一款模型（型号不披露）'
        : `轻量 ${modelText(v.lightweight)} · 重推理 ${modelText(v.escalation)}`;
    case 'thinking':
      return `轻量 ${v.lightweight} · 重推理 ${v.escalation}`;
    case 'skill':
      return v.disableSkillInstructions ? '不注入技能指令' : '默认（注入命中技能的指令）';
    case 'dag':
      return v.disableDag ? '不走 DAG' : '默认（可走 DAG）';
    case 'routing': {
      const baseText = ROUTING_STRATEGY_LABEL[v.strategy];
      if (opts.anonymize || (!v.lightweight && !v.escalation)) return baseText;
      const parts = [
        v.lightweight ? `轻量 ${modelText(v.lightweight)}` : '',
        v.escalation ? `重推理 ${modelText(v.escalation)}` : '',
      ].filter(Boolean);
      return `${baseText}（${parts.join(' · ')}）`;
    }
    case 'prompt':
      return v.addition.trim() ? `追加「${clip(v.addition.trim().replace(/\s+/g, ' '), 40)}」` : '无追加';
    case 'prompt_order':
      return v.order === 'shared_first' ? '共用材料在前' : '任务说明在前（现有顺序）';
    case 'split_analysis':
      return v.splitAnalysis ? '先取数检查，再单独分析' : '边取数边分析（原流程）';
    case 'writing_flow':
      return v.flow === 'small' ? '小模型写作流程（评测中）' : '原写作流程';
    case 'whole':
      return v.addition.trim() ? `整体配置 + 追加「${clip(v.addition.trim().replace(/\s+/g, ' '), 40)}」` : '整体配置';
  }
}

/** 实验摘要：用于实验卡头部与存档，如"唯一变量：模型｜A：…｜B：…｜其余相同" */
export function describeExperiment(spec: CompareExperimentSpec): string {
  const variable = spec.a.variable;
  if (variable === 'whole') {
    const diff = diffAreas(resolveSide(spec, 'a'), resolveSide(spec, 'b'));
    const areas = diff.length ? `（差异：${diff.map((d) => AREA_LABEL[d]).join('、')}）` : '';
    return `整体配置对比（差异不止一项，无法归因）${areas}`;
  }
  return `唯一变量：${COMPARE_VARIABLE_LABEL[variable]}｜A：${describeVariantValue(spec.a)}｜B：${describeVariantValue(spec.b)}｜其余相同`;
}

/** 生成交给评审的结构化实验定义（已匿名化模型型号） */
export function toJudgeExperiment(spec: CompareExperimentSpec): JudgeExperimentInput {
  const variable: CompareVariable = spec.a.variable;
  const diff = diffAreas(resolveSide(spec, 'a'), resolveSide(spec, 'b'));
  const attributable = variable !== 'whole' && !(variable === 'routing' && diff.length > 1);
  const input: JudgeExperimentInput = {
    variable,
    a: describeVariantValue(spec.a, { anonymize: true }),
    b: describeVariantValue(spec.b, { anonymize: true }),
    attributable,
  };
  if (!attributable) {
    input.areas = diff.map((d) => AREA_LABEL[d]);
  }
  return input;
}

// ───────────────────────── 配置草稿（界面用）─────────────────────────

/** 初始界面里"要对比什么"单选项：每项一句话说明它回答什么问题 */
export const EXPERIMENT_VARIABLES: ReadonlyArray<{ id: CompareVariable; label: string; question: string }> = [
  { id: 'model', label: '模型', question: '换一个模型，回答质量、速度和成本有什么变化？' },
  { id: 'routing', label: '路由策略', question: '三阶段自动、Direct 确认后转交或直接交给 Pi，首字延迟、总耗时和效果差多少？' },
  { id: 'thinking', label: '思考强度', question: '思考更久，质量提升值不值得多花的时间和 Token？' },
  { id: 'skill', label: '技能', question: '注入技能指令，到底有没有让结果更好？' },
  { id: 'dag', label: 'DAG', question: '走固定的 DAG 流程，比常规工作流更稳、更准吗？' },
  { id: 'prompt', label: '提示词', question: '给某一侧在提示末尾追加内容（视角、语气、要求），结果有何不同？' },
  { id: 'prompt_order', label: '写作请求顺序', question: '长附件写讲稿、报告时，把各章共用的材料放在请求前面，缓存命中和成稿有何变化？' },
  { id: 'split_analysis', label: '取数与分析分段', question: '先把数据取齐并检查，再单独写分析，准确性、耗时和用量有何变化？' },
  { id: 'writing_flow', label: '写作流程', question: '用自部署小模型写报告时，换成专门调整过的写作流程，准确性、完整性、耗时和用量有何变化？' },
  { id: 'whole', label: '整体配置', question: '多处设置一起换（无法归因，仅用于整体选型）' },
];

/** 一次实验的配置草稿：选了哪个变量，以及 A、B 两侧在该变量上的取值 */
/** 配置区的运行方式选项（两项默认都关：同时运行、工具结果共用） */
export interface RunOptions {
  tokenPolicy?: import('./tokenPolicy.ts').TokenPolicy;
  /** 串行运行：A、B 依次跑，先后随机并记录 */
  serial: boolean;
  /** 关闭工具结果共用：两侧各自真实执行联网检索等步骤。true 表示「共用」（默认） */
  shareToolResults: boolean;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = { serial: false, shareToolResults: true };

export interface ExperimentDraft {
  evaluation?:import('./evaluation.ts').Preferences;
  variable: CompareVariable;
  a: CompareVariantValue;
  b: CompareVariantValue;
  /** 运行方式；缺省按 DEFAULT_RUN_OPTIONS */
  run?: RunOptions;
}

/** 该变量下"保持全局设置"的取值：A、B 的初始值都取它，用户再改其中一侧或两侧 */
export function defaultVariantValue(variable: CompareVariable, base: GatewaySettings): CompareVariantValue {
  switch (variable) {
    case 'model':
      return { variable, lightweight: { ...base.lightweight }, escalation: { ...base.escalation } };
    case 'thinking':
      return { variable, lightweight: thinkingOf(base.lightweight), escalation: thinkingOf(base.escalation) };
    case 'skill':
      return { variable, disableSkillInstructions: false };
    case 'dag':
      return { variable, disableDag: false };
    case 'routing':
      return { variable, strategy: normalizeRoutingStrategy(base.routingStrategy) };
    case 'prompt':
      return { variable, addition: '' };
    case 'prompt_order':
      return { variable, order: 'task_first' };
    case 'split_analysis':
      return { variable, splitAnalysis: false };
    case 'writing_flow':
      return { variable, flow: 'default' };
    case 'whole':
      return { variable, settings: stripCompareFlags(base), addition: '' };
  }
}

export function makeDraft(variable: CompareVariable, base: GatewaySettings, run?: RunOptions): ExperimentDraft {
  // 只有两种取值的变量，直接给出一新一旧，选中即可运行
  const b: CompareVariantValue = variable === 'prompt_order' ? { variable, order: 'shared_first' }
    : variable === 'split_analysis' ? { variable, splitAnalysis: true }
    : variable === 'writing_flow' ? { variable, flow: 'small' } : defaultVariantValue(variable, base);
  return { variable, a: defaultVariantValue(variable, base), b, ...(run ? { run } : {}) };
}

/** 草稿 + 当前全局设置 = 可运行的实验配置（base 取运行时的全局设置，作为这次实验的快照） */
export function draftToSpec(draft: ExperimentDraft, base: GatewaySettings): CompareExperimentSpec {
  return { base: stripCompareFlags(base), a: draft.a, b: draft.b };
}

/** 把一侧回复整理成评审材料（过程日志、来源、用量、耗时一并带上） */
export function buildSideInput(
  msg: ChatMessage,
  durationMs: number | undefined,
  modelName: string,
  sideSettings: GatewaySettings
): AbJudgeSideInput {
  return {
    // 以实际使用的模型为准（升级后可能与配置不同）；仅用于判断两侧模型是否相同
    modelKey: `${msg.activeProvider || sideSettings.lightweight.provider}/${msg.activeModel || sideSettings.lightweight.modelId}`,
    matchedSkills: msg.matchedSkills,
    skillInstructionsDisabled: sideSettings.disableSkillInstructions === true,
    dagDisabled: sideSettings.disableDag === true,
    modelName,
    artifactIds:msg.artifacts?.map(a=>a.artifactId),
    content: msg.content || '',
    traces: msg.traces,
    sources: msg.sources,
    usage: msg.usage,
    durationMs,
    intent: msg.intent,
    escalated: msg.escalated,
    error: msg.error,
  };
}


// ───────────────────────── 采用一侧并继续 ─────────────────────────

/** 本会话实际发给服务端的设置：有会话级覆盖用覆盖，否则用全局设置 */
export function effectiveSessionSettings(
  session: Pick<ChatSession, 'settingsOverride'>,
  globalSettings: GatewaySettings
): GatewaySettings {
  return session.settingsOverride ?? globalSettings;
}

/** 键顺序无关的序列化：比较两份设置时不能被对象键的书写顺序干扰 */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** 两份设置是否等价（技能/DAG 开关与默认路由缺省均归一化，键顺序无关），用来判断采用时需不需要会话级覆盖 */
export function sameSettings(a: GatewaySettings, b: GatewaySettings): boolean {
  const norm = (s: GatewaySettings) =>
    stableJson({
      ...s,
      routingStrategy: normalizeRoutingStrategy(s.routingStrategy),
      disableSkillInstructions: s.disableSkillInstructions === true,
      disableDag: s.disableDag === true,
      writingPromptOrder: s.writingPromptOrder ?? 'task_first',
      splitAnalysis: s.splitAnalysis === true,
    });
  return norm(a) === norm(b);
}

/** 采用的结果：新会话需要的全部内容。纯数据，不含任何 I/O */
export interface AdoptedSession {
  /** 与全局设置不同才有值；相同则为 undefined，新会话继续跟随全局设置 */
  settingsOverride?: GatewaySettings;
  /** 该侧的提示追加内容；非空时作为新会话的上下文规则，保持后续回答的口径 */
  instructions: string;
  messages: ChatMessage[];
  usage?: TokenUsage;
  adoptedFrom: AdoptedFrom;
}

/**
 * 把实验里某一侧整理成一个普通会话的起点：问题 + 这一侧的回答作为历史，
 * 这一侧的设置在与全局不同时作为会话级覆盖。不可采用时返回 { ok:false, reason }。
 *
 * 取舍：
 *  - 用户消息只放共享提示；该侧的追加内容（提示词变量）转成会话规则，后续每轮都生效，口径不丢；
 *  - 沙箱不延续：对照里被拦下的写入只列出来提示用户，没有任何东西被偷偷保存或回放；
 *  - 附件（表格/文档）由调用方沿用到新会话，这里不处理。
 */
export function adoptExperimentSide(
  exp: CompareExperiment,
  side: 'a' | 'b',
  ctx: { sessionId: string; experimentIndex: number; globalSettings: GatewaySettings; newId: () => string }
): { ok: true; adopted: AdoptedSession } | { ok: false; reason: string } {
  const response = side === 'a' ? exp.responseA : exp.responseB;
  const other = side === 'a' ? exp.responseB : exp.responseA;
  if (response.isStreaming || other.isStreaming) return { ok: false, reason: '实验还没有跑完。' };
  if (response.error) return { ok: false, reason: '这一侧运行出错，没有可继续的回答。' };
  if (!response.content.trim() && (response.surfaces?.length ?? 0) === 0) {
    return { ok: false, reason: '这一侧没有回答内容。' };
  }

  const resolved = resolveSide(exp.spec, side);
  const differs = !sameSettings(resolved.settings, ctx.globalSettings);
  const blockedWrites = (response.traces ?? []).map((t) => t.blockedWrite).filter((x): x is string => Boolean(x));
  const addition = resolved.promptAddition.trim();
  const variantText = describeVariantValue(exp.spec[side]);

  return {
    ok: true,
    adopted: {
      settingsOverride: differs ? resolved.settings : undefined,
      instructions: addition ? `【对照实验采用的追加要求】\n${addition}` : '',
      messages: [
        { ...exp.userMessage, id: ctx.newId() },
        { ...response, id: ctx.newId(), isStreaming: false },
      ],
      usage: response.usage,
      adoptedFrom: {
        sessionId: ctx.sessionId,
        experimentId: exp.id,
        experimentIndex: ctx.experimentIndex,
        side,
        label: variantText,
        blockedWrites,
      },
    },
  };
}
