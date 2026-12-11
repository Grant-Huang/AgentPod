/**
 * 对照实验（实验卡）的纯逻辑：把"一个变量 + A/B 两侧取值"还原成两侧各自的真实设置，
 * 并校验"两侧只差所选的那一项"。前后端共用、不含任何 I/O，便于单测。
 *
 * 核心约束：除所选变量外，其余配置一律取自 base（实验创建时的全局设置快照），
 * 所以两侧天然只差一个变量；diffAreas / validateExperiment 是兜底，防止后续改动破坏这条约束。
 */
import type {
  CompareExperimentSpec,
  CompareVariable,
  CompareVariantValue,
  GatewaySettings,
  JudgeExperimentInput,
  ModelEndpointConfig,
  ThinkingSetting,
} from './types.ts';
import { COMPARE_VARIABLE_LABEL } from './types.ts';
import { isSameModelEndpoint } from './judge.ts';

/** 两侧可能出现差异的方面 */
export type DiffArea = 'model' | 'thinking' | 'skill' | 'dag' | 'prompt' | 'other';

const AREA_LABEL: Record<DiffArea, string> = {
  model: '模型',
  thinking: '思考强度',
  skill: '技能指令',
  dag: 'DAG',
  prompt: '提示词追加',
  other: '其他设置',
};

/** 去掉对照开关字段：base 是"共同设置"，不应自带开关，开关只由 skill / dag 变量决定 */
export function stripCompareFlags(s: GatewaySettings): GatewaySettings {
  const { disableSkillInstructions: _s, disableDag: _d, ...rest } = s;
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
          lightweight: { ...v.lightweight, thinking: base.lightweight.thinking },
          escalation: { ...v.escalation, thinking: base.escalation.thinking },
        },
        promptAddition: '',
      };
    case 'thinking':
      return {
        settings: {
          ...base,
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
    case 'prompt':
      return { settings: base, promptAddition: v.addition };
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
  if (a.promptAddition.trim() !== b.promptAddition.trim()) out.push('prompt');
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
  const diff = diffAreas(resolveSide(spec, 'a'), resolveSide(spec, 'b'));
  if (diff.length === 0) return { ok: false, error: '两侧没有差异，无法形成对比。' };
  if (variable !== 'whole') {
    const outside = diff.filter((d) => d !== (variable as DiffArea));
    if (outside.length > 0) {
      return { ok: false, error: `两侧在「${COMPARE_VARIABLE_LABEL[variable]}」之外还存在差异：${outside.map((d) => AREA_LABEL[d]).join('、')}。` };
    }
  }
  return { ok: true };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const modelText = (e: ModelEndpointConfig) => `${e.provider}/${e.modelId}`;

/** 某一侧取值的一句话描述。anonymize=true 时不披露模型型号（发给评测模型用） */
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
    case 'prompt':
      return v.addition.trim() ? `追加「${clip(v.addition.trim().replace(/\s+/g, ' '), 40)}」` : '无追加';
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

/** 生成交给评测的结构化实验定义（已匿名化模型型号） */
export function toJudgeExperiment(spec: CompareExperimentSpec): JudgeExperimentInput {
  const variable: CompareVariable = spec.a.variable;
  const attributable = variable !== 'whole';
  const input: JudgeExperimentInput = {
    variable,
    a: describeVariantValue(spec.a, { anonymize: true }),
    b: describeVariantValue(spec.b, { anonymize: true }),
    attributable,
  };
  if (!attributable) {
    input.areas = diffAreas(resolveSide(spec, 'a'), resolveSide(spec, 'b')).map((d) => AREA_LABEL[d]);
  }
  return input;
}
