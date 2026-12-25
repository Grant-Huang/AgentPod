/**
 * 实验卡的纯逻辑：还原两侧真实设置、校验"只差一项"、实验摘要、提示拼接。
 * 关键不变量：除所选变量外，两侧设置逐项相同——这是评测能"归因"的前提。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_GATEWAY_SETTINGS, normalizeRoutingStrategy, type CompareExperimentSpec, type GatewaySettings, type ModelEndpointConfig } from '../src/shared/types.ts';
import {
  buildSideInput,
  composePrompt,
  defaultVariantValue,
  draftToSpec,
  EXPERIMENT_VARIABLES,
  experimentWarnings,
  makeDraft,
  describeExperiment,
  diffAreas,
  resolveSide,
  sameSettings,
  stripCompareFlags,
  toJudgeExperiment,
  validateExperiment,
} from '../src/shared/experiment.ts';

it('路由策略：三种现行值原样保留，其余（含已废弃的旧值）按 auto 处理', () => {
  for (const v of ['auto', 'direct_plus', 'pi']) assert.equal(normalizeRoutingStrategy(v), v);
  for (const v of [undefined, null, '', 'direct_then_pi', 'pi_only', 'direct_only']) assert.equal(normalizeRoutingStrategy(v), 'auto');
});

const ep = (modelId: string, thinking?: ModelEndpointConfig['thinking']): ModelEndpointConfig => ({
  provider: 'local',
  modelId,
  baseUrl: 'http://x/v1',
  thinking,
});
const base: GatewaySettings = {
  lightweight: ep('small', 'low'),
  escalation: ep('big', 'high'),
  maxSteps: 8,
  sqlErrorThreshold: 3,
  autoEscalate: true,
};
const spec = (a: CompareExperimentSpec['a'], b: CompareExperimentSpec['b']): CompareExperimentSpec => ({ base, a, b });

describe('resolveSide：未选中的部分一律取 base', () => {
  it('模型变量：换模型，但思考强度仍取全局', () => {
    const s = spec(
      { variable: 'model', lightweight: ep('small'), escalation: ep('big') },
      { variable: 'model', lightweight: ep('other-small', 'minimal' as never), escalation: ep('other-big', 'minimal' as never) }
    );
    const b = resolveSide(s, 'b').settings;
    assert.equal(b.lightweight.modelId, 'other-small');
    assert.equal(b.lightweight.thinking, 'low', 'B 自带的 thinking 被全局值覆盖');
    assert.equal(b.escalation.thinking, 'high');
    assert.equal(b.maxSteps, 8);
  });

  it('思考变量：只改 thinking，模型不动', () => {
    const s = spec(
      { variable: 'thinking', lightweight: 'low', escalation: 'high' },
      { variable: 'thinking', lightweight: 'default', escalation: 'default' }
    );
    const b = resolveSide(s, 'b').settings;
    assert.equal(b.lightweight.modelId, 'small');
    assert.equal(b.lightweight.thinking, 'default');
  });

  it('技能 / DAG 变量：只在被关闭的一侧带开关，且 base 自带的开关被清除', () => {
    const dirty = { ...base, disableSkillInstructions: true, disableDag: true };
    const s: CompareExperimentSpec = {
      base: dirty,
      a: { variable: 'skill', disableSkillInstructions: false },
      b: { variable: 'skill', disableSkillInstructions: true },
    };
    assert.equal(resolveSide(s, 'a').settings.disableSkillInstructions, undefined);
    assert.equal(resolveSide(s, 'a').settings.disableDag, undefined, 'base 里残留的 DAG 开关不能漏到两侧');
    assert.equal(resolveSide(s, 'b').settings.disableSkillInstructions, true);
    assert.equal(stripCompareFlags(dirty).disableDag, undefined);
  });

  it('提示词变量：设置相同，只有追加内容不同', () => {
    const s = spec({ variable: 'prompt', addition: '' }, { variable: 'prompt', addition: '按架构视角' });
    assert.deepEqual(resolveSide(s, 'a').settings, resolveSide(s, 'b').settings);
    assert.equal(resolveSide(s, 'b').promptAddition, '按架构视角');
  });
});

describe('validateExperiment：只差所选的一项', () => {
  it('合法的单变量实验通过', () => {
    const s = spec({ variable: 'dag', disableDag: false }, { variable: 'dag', disableDag: true });
    assert.deepEqual(validateExperiment(s), { ok: true });
  });

  it('两侧取值完全相同 → 没有差异，不可运行', () => {
    const r = validateExperiment(spec({ variable: 'dag', disableDag: false }, { variable: 'dag', disableDag: false }));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /没有差异/);
  });

  it('两侧选了不同变量 → 拒绝', () => {
    const r = validateExperiment(spec({ variable: 'dag', disableDag: false }, { variable: 'skill', disableSkillInstructions: true }));
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /同一个变量/);
  });

  it('模型取值不完整 → 拒绝', () => {
    const empty = { ...ep(''), modelId: '' };
    const r = validateExperiment(
      spec({ variable: 'model', lightweight: ep('small'), escalation: ep('big') }, { variable: 'model', lightweight: empty, escalation: ep('big') })
    );
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /选好模型/);
  });

  it('模型只是大小写不同的同一款 → 视为没有差异', () => {
    const r = validateExperiment(
      spec({ variable: 'model', lightweight: ep('small'), escalation: ep('big') }, { variable: 'model', lightweight: ep('SMALL'), escalation: ep('Big') })
    );
    assert.equal(r.ok, false);
  });

  it('整体配置允许多处差异；差异只在追加内容时也算有差异', () => {
    const w = spec(
      { variable: 'whole', settings: base, addition: '' },
      { variable: 'whole', settings: { ...base, maxSteps: 12, disableDag: true }, addition: '' }
    );
    assert.deepEqual(validateExperiment(w), { ok: true });
    assert.deepEqual(diffAreas(resolveSide(w, 'a'), resolveSide(w, 'b')).sort(), ['dag', 'other']);
    const onlyAddition = spec({ variable: 'whole', settings: base, addition: '' }, { variable: 'whole', settings: base, addition: '更简洁' });
    assert.deepEqual(validateExperiment(onlyAddition), { ok: true });
  });

  it('非整体配置时，所选变量之外出现差异会被兜底拦下', () => {
    // 手工构造一个"自称在对比技能、实际 B 的模型也不同"的错误：用 whole 的设置混进 skill 的位置
    const broken = {
      base,
      a: { variable: 'skill', disableSkillInstructions: false },
      b: { variable: 'skill', disableSkillInstructions: true },
    } as CompareExperimentSpec;
    // 篡改 base 不影响两侧一致性；改为直接验证 diffAreas 能识别串入的其他差异
    const sideB = resolveSide(broken, 'b');
    sideB.settings = { ...sideB.settings, maxSteps: 99 };
    assert.deepEqual(diffAreas(resolveSide(broken, 'a'), sideB).sort(), ['other', 'skill']);
  });
});

describe('描述与拼接', () => {
  it('实验摘要写明唯一变量与两侧取值；整体配置明确无法归因', () => {
    const s = spec({ variable: 'prompt', addition: '' }, { variable: 'prompt', addition: '按架构视角' });
    assert.equal(describeExperiment(s), '唯一变量：提示词｜A：无追加｜B：追加「按架构视角」｜其余相同');
    const w = spec(
      { variable: 'whole', settings: base, addition: '' },
      { variable: 'whole', settings: { ...base, maxSteps: 12 }, addition: '' }
    );
    assert.match(describeExperiment(w), /无法归因/);
  });

  it('发给评测的实验定义不披露模型型号；整体配置不可归因并列出差异方面', () => {
    const m = toJudgeExperiment(
      spec(
        { variable: 'model', lightweight: ep('secret-a'), escalation: ep('secret-a2') },
        { variable: 'model', lightweight: ep('secret-b'), escalation: ep('secret-b2') }
      )
    );
    assert.doesNotMatch(JSON.stringify(m), /secret/);
    assert.equal(m.attributable, true);
    const w = toJudgeExperiment(
      spec({ variable: 'whole', settings: base, addition: '' }, { variable: 'whole', settings: { ...base, disableDag: true }, addition: '' })
    );
    assert.equal(w.attributable, false);
    assert.deepEqual(w.areas, ['DAG']);
  });

  it('composePrompt：追加为空原样返回，否则接在末尾', () => {
    assert.equal(composePrompt('分析销量', ''), '分析销量');
    assert.equal(composePrompt('分析销量', '  '), '分析销量');
    assert.equal(composePrompt('分析销量', '按架构视角'), '分析销量\n\n按架构视角');
  });
});

describe('配置草稿（界面用）', () => {
  it('每个变量的初始草稿 A=B=全局设置：此时没有差异，不可运行；改动其中一侧后才可运行', () => {
    for (const { id } of EXPERIMENT_VARIABLES) {
      // 只有两种取值，选中即预填一新一旧，另有用例覆盖
      if (id === 'prompt_order' || id === 'split_analysis' || id === 'writing_flow') continue;
      const draft = makeDraft(id, base);
      const r = validateExperiment(draftToSpec(draft, base));
      assert.equal(r.ok, false, `${id} 初始应为"没有差异"`);
    }
    const d = makeDraft('dag', base);
    d.b = { variable: 'dag', disableDag: true };
    assert.deepEqual(validateExperiment(draftToSpec(d, base)), { ok: true });
  });

  it('草稿取值来自全局设置：模型与思考强度逐档带入，开关默认关闭', () => {
    const m = defaultVariantValue('model', base);
    assert.equal(m.variable === 'model' && m.lightweight.modelId, 'small');
    const t = defaultVariantValue('thinking', base);
    assert.deepEqual(t.variable === 'thinking' && [t.lightweight, t.escalation], ['low', 'high']);
    assert.deepEqual(defaultVariantValue('skill', base), { variable: 'skill', disableSkillInstructions: false });
  });

  it('草稿里的取值是拷贝，改 A 不会连带改到全局设置', () => {
    const m = defaultVariantValue('model', base);
    if (m.variable === 'model') m.lightweight.modelId = 'changed';
    assert.equal(base.lightweight.modelId, 'small');
  });

  it('变量选项覆盖全部对照变量', () => {
    assert.deepEqual(EXPERIMENT_VARIABLES.map((v) => v.id), ['model', 'routing', 'thinking', 'skill', 'dag', 'prompt', 'prompt_order', 'split_analysis', 'writing_flow', 'whole']);
  });

  it('路由策略对比：允许同时换模型（不阻断），但给出提示且标为不可单变量归因', () => {
    const s = spec(
      { variable: 'routing', strategy: 'auto' },
      { variable: 'routing', strategy: 'pi', escalation: ep('other-big') }
    );
    assert.deepEqual(validateExperiment(s), { ok: true });
    assert.equal(toJudgeExperiment(s).attributable, false);
    const warnings = experimentWarnings(s, false);
    assert.ok(warnings.some((w) => /模型或思考强度不同/.test(w)));
    assert.ok(warnings.some((w) => /降级为 Native/.test(w)));
    const pure = spec({ variable: 'routing', strategy: 'auto' }, { variable: 'routing', strategy: 'direct_plus' });
    assert.equal(toJudgeExperiment(pure).attributable, true);
  });

  it('评测材料：以实际使用的模型为准，开关来自该侧设置', () => {
    const input = buildSideInput(
      { id: 'm', role: 'assistant', content: 'x', createdAt: '', activeProvider: 'groq', activeModel: 'upgraded' },
      1200,
      'small',
      { ...base, disableDag: true }
    );
    assert.equal(input.modelKey, 'groq/upgraded');
    assert.equal(input.dagDisabled, true);
    assert.equal(input.skillInstructionsDisabled, false);
    assert.equal(input.durationMs, 1200);
  });
});

it('写作请求顺序：选中即一新一旧，只差这一项，开关不会残留到共同设置', () => {
  const draft = makeDraft('prompt_order', DEFAULT_GATEWAY_SETTINGS);
  const s = draftToSpec(draft, { ...DEFAULT_GATEWAY_SETTINGS, writingPromptOrder: 'shared_first' });
  assert.deepEqual(validateExperiment(s), { ok: true });
  assert.equal(s.base.writingPromptOrder, undefined);
  assert.equal(resolveSide(s, 'a').settings.writingPromptOrder, 'task_first');
  assert.equal(resolveSide(s, 'b').settings.writingPromptOrder, 'shared_first');
  assert.deepEqual(diffAreas(resolveSide(s, 'a'), resolveSide(s, 'b')), ['prompt_order']);
  // 采用旧顺序的一侧等同于全局设置，不产生会话级覆盖
  assert.equal(sameSettings(resolveSide(s, 'a').settings, DEFAULT_GATEWAY_SETTINGS), true);
  assert.match(experimentWarnings(s).join(''), /撰写第 1 章/);
});

it('取数与分析分段：选中即一关一开；用户在全局打开后，其他实验两侧都保留', () => {
  const s = draftToSpec(makeDraft('split_analysis', DEFAULT_GATEWAY_SETTINGS), DEFAULT_GATEWAY_SETTINGS);
  assert.deepEqual(validateExperiment(s), { ok: true });
  assert.deepEqual([resolveSide(s, 'a').settings.splitAnalysis, resolveSide(s, 'b').settings.splitAnalysis], [false, true]);
  assert.deepEqual(diffAreas(resolveSide(s, 'a'), resolveSide(s, 'b')), ['split_analysis']);
  assert.ok(experimentWarnings(s).some((w) => w.includes('没有走到')));
  const on = { ...DEFAULT_GATEWAY_SETTINGS, splitAnalysis: true };
  const other = draftToSpec(makeDraft('dag', on), on);
  assert.deepEqual([resolveSide(other, 'a').settings.splitAnalysis, resolveSide(other, 'b').settings.splitAnalysis], [true, true]);
});

it('写作流程：选中即一原一新，只差这一项；开关不会残留到其他实验的共同设置', () => {
  const s = draftToSpec(makeDraft('writing_flow', DEFAULT_GATEWAY_SETTINGS), DEFAULT_GATEWAY_SETTINGS);
  assert.deepEqual(validateExperiment(s), { ok: true });
  assert.deepEqual([resolveSide(s, 'a').settings.writingFlow, resolveSide(s, 'b').settings.writingFlow], [undefined, 'small']);
  assert.deepEqual(diffAreas(resolveSide(s, 'a'), resolveSide(s, 'b')), ['writing_flow']);
  const on = { ...DEFAULT_GATEWAY_SETTINGS, writingFlow: 'small' as const };
  const other = draftToSpec(makeDraft('dag', on), on);
  assert.deepEqual([resolveSide(other, 'a').settings.writingFlow, resolveSide(other, 'b').settings.writingFlow], [undefined, undefined]);
});
