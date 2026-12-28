/**
 * 工作桌面「全局 7 步设计蓝图」与三向对齐账本共享纯函数（P0）。
 *
 * 边界（docs/DESKTOP_DATA_GOAL_COMPONENT_SPEC.md）：
 *  - 零外部依赖、零 Node 内置模块、绝不读取 process.env（前后端共用）；
 *  - 布局策略提前定调：仅支持 preset / guided_flex / custom_grid，不采用模型自由写 HTML；
 *  - 直接复用 src/shared/types.ts 的 TasteRule / TasteDimension，避免重复建设。
 */
import {
  COMPONENT_LAYOUT_SPECS,
  blockTypeForComponent,
  evaluateComponentEligibility,
  type ComponentEligibility,
  type DataSourceProfile,
  type GridSpan,
  type MappedComponentKind,
} from './desktopEligibility.ts';
import type { DesktopBlockType } from './desktopBlocks.ts';
import type { TasteDimension, TasteRule } from './types.ts';

export type GoalAudience =
  | 'shift_lead'
  | 'planner'
  | 'quality_eng'
  | 'process_eng'
  | 'plant_mgr'
  | 'general';

export type GoalDecisionKind =
  | 'exception_triage'
  | 'schedule_tracking'
  | 'loss_attribution'
  | 'process_stability'
  | 'flow_diagnosis'
  | 'capacity_whatif'
  | 'custom';

export type DecisionStage = 'summary' | 'signal' | 'cause' | 'detail' | 'action';

export interface GoalQuestionItem {
  id: string;
  question: string;
  stage: DecisionStage;
  priority: number;
  required: boolean;
  alignmentIds: string[];
}

export interface DesktopGoalIntent {
  summary: string;
  audience: GoalAudience;
  decision: GoalDecisionKind;
  scopeHint: string;
  targetIntents: string[];
  questions: GoalQuestionItem[];
}

export type AlignmentStatus = 'ready' | 'needs_input' | 'partial' | 'blocked';

export type AlignmentResolution =
  | { action: 'provide_input'; paramNames: string[] }
  | { action: 'confirm_alert_states'; field: string }
  | { action: 'accept_partial'; note: string }
  | { action: 'remove_item' }
  | { action: 'log_gap'; reason: string };

export interface AlignmentRow {
  id: string;
  questionId: string;
  question: string;
  stage: DecisionStage;
  status: AlignmentStatus;
  source?: {
    worldId: string;
    operationId: string;
    path: string;
    blockType: DesktopBlockType;
    trialState: 'ok' | 'empty' | 'missing_path' | 'type_error' | 'all_null' | 'zero_denominator' | 'untested';
    partialCoverage?: boolean;
  };
  component?: {
    kind: MappedComponentKind;
    title: string;
    span: GridSpan;
    slots: Record<string, string | string[]>;
    navigateOnRowClick?: { intent: string; paramFieldMap: Record<string, string> };
    blockId?: string;
  };
  notes: string[];
  resolutions: AlignmentResolution[];
}

export interface DesktopAlignmentLedger {
  goal: DesktopGoalIntent;
  rows: AlignmentRow[];
  suggestedRows: Array<{ cells: Array<{ alignmentId: string; span: GridSpan }> }>;
  canGenerate: boolean;
  blockingReasons: string[];
}

export type LayoutStrategyMode = 'preset' | 'guided_flex' | 'custom_grid';

export type LayoutPresetId =
  | 'operations_triage'
  | 'kpi_command'
  | 'loss_attribution'
  | 'process_diagnosis'
  | 'evidence_workbench';

export type DisplayStylePreset =
  | 'clean_workbench'
  | 'compact_ops'
  | 'wallboard_large'
  | 'executive_brief';

export type AccentPaletteId = 'cobalt' | 'teal' | 'indigo' | 'slate';

export type TypographyScalePreset = 'compact' | 'standard' | 'large';

export type DensityMode = 'comfortable' | 'dense';

export type BlueprintStepId = 'goal' | 'content' | 'layout' | 'style' | 'typography' | 'taste';

export interface ContentThemeGroup {
  id: string;
  title: string;
  note?: string;
  stage: DecisionStage;
  alignmentIds: string[];
  collapsible?: boolean;
}

export interface TasteBlueprintSnapshot {
  appliedRuleIds: string[];
  rules: Array<{
    id: string;
    dimension: TasteDimension | 'desktop';
    rule: string;
    antiPatterns: string[];
    source: TasteRule['source'];
    weight: number;
  }>;
  skippedRuleIds: string[];
}

export interface DesktopDesignBlueprint {
  version: 1;
  goal: DesktopGoalIntent;
  alignment: DesktopAlignmentLedger;
  themes: ContentThemeGroup[];
  layout: {
    mode: LayoutStrategyMode;
    presetId: LayoutPresetId;
    allowReorderWithinStage: boolean;
    allowSpanResize: boolean;
    allowedSpans: GridSpan[];
    maxWidthPx?: number;
  };
  style: {
    preset: DisplayStylePreset;
    accent: AccentPaletteId;
    inlineDataBars: boolean;
    showSparklines: boolean;
  };
  typography: {
    scale: TypographyScalePreset;
    density: DensityMode;
    tabularNums: true;
  };
  taste: TasteBlueprintSnapshot;
  overriddenSteps: BlueprintStepId[];
}

/** 统一中文字体栈（主站 React / 首页 / 声明式桌面 / 示意图共用） */
export const RECOMMENDED_FONT_STACK =
  '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Noto Sans CJK SC", "Segoe UI", system-ui, -apple-system, sans-serif';

/** 统一 6 档字号阶梯（px） */
export const TYPOGRAPHY_SCALES: Record<
  TypographyScalePreset,
  { meta: number; axis: number; body: number; cardTitle: number; pageTitle: number; kpiValue: number }
> = {
  compact: { meta: 11, axis: 11, body: 12, cardTitle: 13, pageTitle: 16, kpiValue: 22 },
  standard: { meta: 11, axis: 12, body: 13, cardTitle: 14, pageTitle: 18, kpiValue: 24 },
  large: { meta: 13, axis: 14, body: 15, cardTitle: 16, pageTitle: 22, kpiValue: 32 },
};

/** 统一排版密度令牌（px） */
export const DENSITY_TOKENS: Record<
  DensityMode,
  { gapPx: number; cardPaddingX: number; cardPaddingY: number; tableRowPaddingY: number }
> = {
  comfortable: { gapPx: 12, cardPaddingX: 14, cardPaddingY: 12, tableRowPaddingY: 8 },
  dense: { gapPx: 8, cardPaddingX: 12, cardPaddingY: 10, tableRowPaddingY: 5 },
};

export interface LayoutPresetMeta {
  id: LayoutPresetId;
  label: string;
  description: string;
  preferredDecisions: GoalDecisionKind[];
  stageOrder: DecisionStage[];
  defaultSpans: Record<DecisionStage, GridSpan>;
  allowedSpans: GridSpan[];
}

/** 首批 5 套精选布局骨架 */
export const LAYOUT_PRESETS: Record<LayoutPresetId, LayoutPresetMeta> = {
  operations_triage: {
    id: 'operations_triage',
    label: '当班异常优先',
    description: '核心 KPI → 状态时间轴/趋势(8) + 主因帕累托(4) → 异常明细(12)',
    preferredDecisions: ['exception_triage'],
    stageOrder: ['summary', 'signal', 'cause', 'detail', 'action'],
    defaultSpans: { summary: 3, signal: 8, cause: 4, detail: 12, action: 12 },
    allowedSpans: [3, 4, 6, 8, 12],
  },
  kpi_command: {
    id: 'kpi_command',
    label: '管理总览 / 达成追踪',
    description: '主 KPI 组 → 达成与波动双图(6+6) → 结论与摘要表(12)',
    preferredDecisions: ['schedule_tracking', 'custom'],
    stageOrder: ['summary', 'signal', 'cause', 'detail', 'action'],
    defaultSpans: { summary: 3, signal: 6, cause: 6, detail: 12, action: 12 },
    allowedSpans: [3, 4, 6, 8, 12],
  },
  loss_attribution: {
    id: 'loss_attribution',
    label: '损失与不良归因',
    description: '损失 KPI → 主因帕累托(4) + 趋势分解(8) → 分类明细(12)',
    preferredDecisions: ['loss_attribution'],
    stageOrder: ['summary', 'cause', 'signal', 'detail', 'action'],
    defaultSpans: { summary: 3, cause: 4, signal: 8, detail: 12, action: 12 },
    allowedSpans: [3, 4, 6, 8, 12],
  },
  process_diagnosis: {
    id: 'process_diagnosis',
    label: '流程 / 瓶颈 / SPC 诊断',
    description: '能力 KPI → VSM(12) 或 控制图(8)+分布(4) → 工序明细(12)',
    preferredDecisions: ['process_stability', 'flow_diagnosis', 'capacity_whatif'],
    stageOrder: ['summary', 'signal', 'cause', 'detail', 'action'],
    defaultSpans: { summary: 3, signal: 8, cause: 4, detail: 12, action: 12 },
    allowedSpans: [3, 4, 6, 8, 12],
  },
  evidence_workbench: {
    id: 'evidence_workbench',
    label: '明细核查台',
    description: '精简计数 KPI → 高密度明细表(12)，适合检索与下钻',
    preferredDecisions: [],
    stageOrder: ['summary', 'detail', 'signal', 'cause', 'action'],
    defaultSpans: { summary: 4, signal: 12, cause: 12, detail: 12, action: 12 },
    allowedSpans: [4, 6, 12],
  },
};

const STAGE_THEME_TITLES: Record<DecisionStage, string> = {
  summary: '关键指标',
  signal: '状态与趋势',
  cause: '主因归因',
  detail: '明细证据',
  action: '后续处置',
};

const STAGE_PREFERRED_KINDS: Record<DecisionStage, MappedComponentKind[]> = {
  summary: ['kpi_stat', 'metric_grid', 'gauge', 'scenario'],
  signal: ['timeline', 'trend', 'andon', 'vsm', 'spc_control', 'combo', 'bar'],
  cause: ['pareto', 'histogram', 'scatter', 'bar'],
  detail: ['table', 'scenario'],
  action: ['table', 'insight'],
};

/** 按决策类型推荐预设骨架 */
export function recommendLayoutPreset(decision: GoalDecisionKind): LayoutPresetId {
  for (const preset of Object.values(LAYOUT_PRESETS)) {
    if (preset.preferredDecisions.includes(decision)) return preset.id;
  }
  return 'operations_triage';
}

/** 按目标角色与决策类型给出合理的默认布局、显示风格与字号 */
export function recommendDisplayDefaults(
  audience: GoalAudience,
  decision: GoalDecisionKind,
): Pick<DesktopDesignBlueprint, 'layout' | 'style' | 'typography'> {
  const presetId = recommendLayoutPreset(decision);
  const preset = LAYOUT_PRESETS[presetId];

  let stylePreset: DisplayStylePreset = 'clean_workbench';
  let scale: TypographyScalePreset = 'standard';
  let density: DensityMode = 'comfortable';
  let accent: AccentPaletteId = 'cobalt';

  if (audience === 'shift_lead') {
    stylePreset = 'compact_ops';
    scale = 'standard';
    density = 'dense';
    accent = 'cobalt';
  } else if (audience === 'plant_mgr') {
    stylePreset = 'executive_brief';
    scale = 'large';
    density = 'comfortable';
    accent = 'indigo';
  } else if (audience === 'quality_eng') {
    stylePreset = 'clean_workbench';
    scale = 'standard';
    density = 'comfortable';
    accent = 'teal';
  } else if (audience === 'process_eng') {
    stylePreset = 'clean_workbench';
    scale = 'compact';
    density = 'dense';
    accent = 'teal';
  } else if (audience === 'planner') {
    stylePreset = 'compact_ops';
    scale = 'standard';
    density = 'dense';
    accent = 'cobalt';
  }

  return {
    layout: {
      mode: 'guided_flex',
      presetId,
      allowReorderWithinStage: true,
      allowSpanResize: true,
      allowedSpans: [...preset.allowedSpans],
      maxWidthPx: 1680,
    },
    style: {
      preset: stylePreset,
      accent,
      inlineDataBars: true,
      showSparklines: stylePreset !== 'compact_ops',
    },
    typography: {
      scale,
      density,
      tabularNums: true,
    },
  };
}

/** 生成 Taste 规范快照；built_in 规则不可在单个桌面内被静默跳过 */
export function buildTasteSnapshot(
  rules: ReadonlyArray<TasteRule>,
  requestedSkippedIds: ReadonlyArray<string> = [],
): TasteBlueprintSnapshot {
  const enabled = rules.filter((r) => r.enabled);
  const skipSet = new Set(requestedSkippedIds);
  const applied: TasteBlueprintSnapshot['rules'] = [];
  const skipped: string[] = [];

  for (const r of enabled) {
    const canSkip = r.source !== 'built_in';
    if (canSkip && skipSet.has(r.id)) {
      skipped.push(r.id);
      continue;
    }
    applied.push({
      id: r.id,
      dimension: r.dimension,
      rule: r.rule,
      antiPatterns: [...r.antiPatterns],
      source: r.source,
      weight: r.weight,
    });
  }

  applied.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  return {
    appliedRuleIds: applied.map((r) => r.id),
    rules: applied,
    skippedRuleIds: skipped,
  };
}

function pickBestCandidate(
  question: GoalQuestionItem,
  profiles: ReadonlyArray<DataSourceProfile>,
  eligibilitiesByKey: Map<string, ComponentEligibility[]>,
): { profile?: DataSourceProfile; elig?: ComponentEligibility } {
  const preferred = STAGE_PREFERRED_KINDS[question.stage];
  let bestScore = -1;
  let best: { profile?: DataSourceProfile; elig?: ComponentEligibility } = {};

  for (const profile of profiles) {
    const key = `${profile.worldId}::${profile.operationId}`;
    const list = eligibilitiesByKey.get(key) ?? [];
    for (const elig of list) {
      if (elig.status === 'ineligible') continue;
      const prefIdx = preferred.indexOf(elig.kind);
      let score = prefIdx >= 0 ? 100 - prefIdx * 10 : 20;
      if (elig.verifiableInHost) score += 30;
      if (elig.status === 'eligible') score += 20;
      if (profile.trialVerified) score += 15;
      if (score > bestScore) {
        bestScore = score;
        best = { profile, elig };
      }
    }
  }
  return best;
}

/** 根据预设骨架将对齐行排布为 12 列网格（孤立半行图自动扩满整行） */
export function recommendRowLayout(
  rows: ReadonlyArray<AlignmentRow>,
  presetId: LayoutPresetId = 'operations_triage',
): DesktopAlignmentLedger['suggestedRows'] {
  const preset = LAYOUT_PRESETS[presetId];
  const stageIdx = (s: DecisionStage) => {
    const idx = preset.stageOrder.indexOf(s);
    return idx >= 0 ? idx : preset.stageOrder.length;
  };

  const ordered = rows
    .filter((r) => r.component)
    .slice()
    .sort((a, b) => stageIdx(a.stage) - stageIdx(b.stage));

  const out: DesktopAlignmentLedger['suggestedRows'] = [];
  for (let i = 0; i < ordered.length; ) {
    const cur = ordered[i];
    const span = cur.component!.span;

    // 指标卡（span 3）：每行最多 4 个；连续 5 个均分为 3 + 2，避免出现孤立 1 个
    if (cur.stage === 'summary' && span <= 4) {
      let end = i + 1;
      while (end < ordered.length && ordered[end].stage === 'summary' && ordered[end].component!.span <= 4) {
        end += 1;
      }
      const total = end - i;
      const perRow = total <= 4 ? total : Math.ceil(total / Math.ceil(total / 4));
      for (let k = i; k < end; k += perRow) {
        const chunk = ordered.slice(k, Math.min(k + perRow, end));
        const chunkSpan: GridSpan = chunk.length === 1 ? 12 : chunk.length === 2 ? 6 : chunk.length === 3 ? 4 : 3;
        out.push({ cells: chunk.map((r) => ({ alignmentId: r.id, span: chunkSpan })) });
      }
      i = end;
      continue;
    }

    // 整行组件单独成行
    if (span === 12) {
      out.push({ cells: [{ alignmentId: cur.id, span: 12 }] });
      i += 1;
      continue;
    }

    // 非整行组件尝试与下一个同行凑满 12 列
    const next = ordered[i + 1];
    if (next && next.component && next.component.span < 12 && span + next.component.span <= 12) {
      let aSpan = span;
      let bSpan = next.component.span;
      if (aSpan + bSpan < 12) {
        aSpan = 6;
        bSpan = 6;
      }
      out.push({
        cells: [
          { alignmentId: cur.id, span: aSpan },
          { alignmentId: next.id, span: bSpan },
        ],
      });
      i += 2;
      continue;
    }

    // 孤立的非整行图扩满 12 列，避免半行空白
    out.push({ cells: [{ alignmentId: cur.id, span: 12 }] });
    i += 1;
  }

  return out;
}

/** 按决策阶段归组生成内容主题（过滤空组） */
export function buildContentThemes(
  rows: ReadonlyArray<AlignmentRow>,
  presetId: LayoutPresetId = 'operations_triage',
): ContentThemeGroup[] {
  const preset = LAYOUT_PRESETS[presetId];
  const groups: ContentThemeGroup[] = [];
  for (const stage of preset.stageOrder) {
    const matched = rows.filter((r) => r.stage === stage);
    if (!matched.length) continue;
    groups.push({
      id: `theme_${stage}`,
      title: STAGE_THEME_TITLES[stage],
      stage,
      alignmentIds: matched.map((r) => r.id),
      ...(stage === 'detail' ? { collapsible: true } : {}),
    });
  }
  return groups;
}

/** 构建「目标子问题 ↔ 数据源字段 ↔ 映射组件」三向对齐账本 */
export function buildAlignmentLedger(
  goal: DesktopGoalIntent,
  profiles: ReadonlyArray<DataSourceProfile>,
  presetId?: LayoutPresetId,
): DesktopAlignmentLedger {
  const resolvedPreset = presetId ?? recommendLayoutPreset(goal.decision);
  const eligibilitiesByKey = new Map<string, ComponentEligibility[]>();
  for (const profile of profiles) {
    eligibilitiesByKey.set(`${profile.worldId}::${profile.operationId}`, evaluateComponentEligibility(profile));
  }

  const rows: AlignmentRow[] = goal.questions
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .map((q) => {
      const { profile, elig } = pickBestCandidate(q, profiles, eligibilitiesByKey);
      const id = `align_${q.id}`;

      if (!profile || !elig) {
        return {
          id,
          questionId: q.id,
          question: q.question,
          stage: q.stage,
          status: 'blocked',
          notes: [profiles.length ? '当前数据源字段不足以支撑该问题对应的可核验组件' : '还没有可用数据源'],
          resolutions: [
            { action: 'remove_item' },
            { action: 'log_gap', reason: `缺少支撑「${q.question}」的字段或只读接口` },
          ],
        };
      }

      const defaultSpan = LAYOUT_PRESETS[resolvedPreset].defaultSpans[q.stage];
      const specSpan = COMPONENT_LAYOUT_SPECS[elig.kind].defaultSpan;
      const chosenSpan: GridSpan = elig.kind === 'table' || elig.kind === 'vsm' || elig.kind === 'andon' || elig.kind === 'scenario'
        ? 12
        : defaultSpan === 12
          ? specSpan
          : defaultSpan;

      const slotMap: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(elig.matchedSlots)) {
        slotMap[k] = v.length === 1 && k !== 'columns' && k !== 'series' ? v[0] : v;
      }

      const resolutions: AlignmentResolution[] = [];
      let status: AlignmentStatus = 'ready';
      const notes: string[] = [];

      if (elig.status === 'needs_input') {
        status = 'needs_input';
        resolutions.push({ action: 'provide_input', paramNames: elig.requiredInputs.map((i) => i.paramName) });
        notes.push(...elig.reasons);
      } else if (!profile.trialVerified) {
        status = 'needs_input';
        notes.push('数据源尚未经过真实试读核验');
      } else if (profile.partialCoverage) {
        status = 'partial';
        notes.push('本次只读取到部分记录，统计结果仅代表已读范围');
        resolutions.push({ action: 'accept_partial', note: '已知晓只覆盖已读部分' });
      }

      if (elig.kind === 'timeline' || elig.kind === 'andon') {
        resolutions.push({ action: 'confirm_alert_states', field: String(slotMap.state ?? 'state') });
      }
      if (status !== 'ready') resolutions.push({ action: 'remove_item' });

      return {
        id,
        questionId: q.id,
        question: q.question,
        stage: q.stage,
        status,
        source: {
          worldId: profile.worldId,
          operationId: profile.operationId,
          path: elig.sourcePath ?? 'data',
          blockType: blockTypeForComponent(elig.kind),
          trialState: profile.trialVerified ? 'ok' : 'untested',
          ...(profile.partialCoverage !== undefined ? { partialCoverage: profile.partialCoverage } : {}),
        },
        component: {
          kind: elig.kind,
          title: elig.title,
          span: chosenSpan,
          slots: slotMap,
          blockId: `blk_${q.id}`,
        },
        notes,
        resolutions,
      };
    });

  const blockingReasons: string[] = [];
  if (!goal.summary.trim()) blockingReasons.push('缺少设计目标说明');
  if (!goal.questions.length) blockingReasons.push('至少需要一个待回答的业务问题');
  for (const q of goal.questions) {
    if (!q.required) continue;
    const row = rows.find((r) => r.questionId === q.id);
    if (!row || row.status === 'blocked' || row.status === 'needs_input') {
      blockingReasons.push(`必需问题「${q.question}」尚未就绪（${row?.status ?? 'missing'}）`);
    }
  }

  return {
    goal,
    rows,
    suggestedRows: recommendRowLayout(rows, resolvedPreset),
    canGenerate: blockingReasons.length === 0,
    blockingReasons,
  };
}

/** 一步构建带合理默认值的全局设计蓝图 */
export function createDefaultBlueprint(input: {
  goal: DesktopGoalIntent;
  profiles: ReadonlyArray<DataSourceProfile>;
  tasteRules: ReadonlyArray<TasteRule>;
  skippedTasteIds?: ReadonlyArray<string>;
  overrides?: Partial<Pick<DesktopDesignBlueprint, 'layout' | 'style' | 'typography'>>;
}): DesktopDesignBlueprint {
  const defaults = recommendDisplayDefaults(input.goal.audience, input.goal.decision);
  const layout = input.overrides?.layout ? { ...defaults.layout, ...input.overrides.layout } : defaults.layout;
  const style = input.overrides?.style ? { ...defaults.style, ...input.overrides.style } : defaults.style;
  const typography = input.overrides?.typography ? { ...defaults.typography, ...input.overrides.typography } : defaults.typography;

  const alignment = buildAlignmentLedger(input.goal, input.profiles, layout.presetId);
  const themes = buildContentThemes(alignment.rows, layout.presetId);
  const taste = buildTasteSnapshot(input.tasteRules, input.skippedTasteIds);

  const overriddenSteps: BlueprintStepId[] = [];
  if (input.overrides?.layout) overriddenSteps.push('layout');
  if (input.overrides?.style) overriddenSteps.push('style');
  if (input.overrides?.typography) overriddenSteps.push('typography');
  if (taste.skippedRuleIds.length > 0) overriddenSteps.push('taste');

  return {
    version: 1,
    goal: input.goal,
    alignment,
    themes,
    layout,
    style,
    typography,
    taste,
    overriddenSteps,
  };
}

const VALID_SPANS = new Set<number>([3, 4, 6, 8, 12]);
const VALID_MODES = new Set<string>(['preset', 'guided_flex', 'custom_grid']);

/** 确定性校验全局设计蓝图（生成与固化前的统一护栏） */
export function validateBlueprint(blueprint: DesktopDesignBlueprint): {
  ok: boolean;
  blockers: string[];
  warnings: string[];
} {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!blueprint.goal.summary.trim()) blockers.push('目标说明为空');
  if (!VALID_MODES.has(blueprint.layout.mode)) blockers.push('不支持的布局策略模式');
  if (!LAYOUT_PRESETS[blueprint.layout.presetId]) blockers.push('未知的预设骨架编号');
  if (!blueprint.alignment.canGenerate) blockers.push(...blueprint.alignment.blockingReasons);

  for (const row of blueprint.alignment.suggestedRows) {
    const sum = row.cells.reduce((acc, c) => acc + c.span, 0);
    if (sum > 12) blockers.push(`布局行总列宽超出 12 列（实际 ${sum}）`);
    for (const c of row.cells) {
      if (!VALID_SPANS.has(c.span)) blockers.push(`非法列宽：${c.span}`);
      if (!blueprint.layout.allowedSpans.includes(c.span)) {
        warnings.push(`组件「${c.alignmentId}」使用了预设外列宽 ${c.span}`);
      }
    }
  }

  for (const row of blueprint.alignment.rows) {
    if (row.status === 'partial') warnings.push(`问题「${row.question}」仅基于部分覆盖数据`);
  }

  if (blueprint.typography.scale === 'compact' && blueprint.style.preset === 'wallboard_large') {
    warnings.push('远距大屏不建议使用紧凑字号，建议切至 large 档位');
  }

  return { ok: blockers.length === 0, blockers, warnings };
}

export type PreviewViewportId = 'auto' | 'laptop' | 'office' | 'wide';

export interface PreviewViewportPreset {
  id: PreviewViewportId;
  label: string;
  widthPx: number | null;
}

/** 设计态预览目标视口预设（对应常见屏宽减去左侧导航栏后的内容宽度） */
export const PREVIEW_VIEWPORT_PRESETS: readonly PreviewViewportPreset[] = [
  { id: 'auto', label: '自适应', widthPx: null },
  { id: 'laptop', label: '笔记本 1012px', widthPx: 1012 },
  { id: 'office', label: '办公屏 1172px', widthPx: 1172 },
  { id: 'wide', label: '宽屏 1600px', widthPx: 1600 },
] as const;

export const DESIGN_CHAT_DEFAULT_WIDTH = 440;
export const DESIGN_CHAT_MIN_WIDTH = 340;
export const DESIGN_PREVIEW_MIN_WIDTH = 460;

/** 夹紧设计态左对话栏宽度，确保对话栏与预览栏都不会塌缩 */
export function clampChatPaneWidth(desiredWidth: number, containerWidth: number): number {
  const maxWidth =
    containerWidth > 0
      ? Math.max(DESIGN_CHAT_MIN_WIDTH, containerWidth - DESIGN_PREVIEW_MIN_WIDTH)
      : Math.max(DESIGN_CHAT_MIN_WIDTH, desiredWidth);
  return Math.round(Math.max(DESIGN_CHAT_MIN_WIDTH, Math.min(maxWidth, desiredWidth)));
}

/** 计算固定目标视口在当前预览容器内的等比缩放参数（只缩放、不重挂载 iframe） */
export function computeViewportFit(
  containerWidth: number,
  containerHeight: number,
  targetWidth: number | null,
  paddingPx = 16,
): { scaled: boolean; scale: number; widthPx: number | null; heightPx: number | null } {
  if (!targetWidth || targetWidth <= 0) {
    return { scaled: false, scale: 1, widthPx: null, heightPx: null };
  }
  const availableW = Math.max(1, containerWidth - paddingPx);
  const availableH = Math.max(1, containerHeight - paddingPx);
  const scale = containerWidth > 0 ? Math.min(1, availableW / targetWidth) : 1;
  const heightPx = containerHeight > 0 ? Math.round(availableH / scale) : null;
  return { scaled: scale < 0.999, scale, widthPx: targetWidth, heightPx };
}

/** 轻量规格与试读结果摘要（避免循环依赖 desktopSpec.ts） */
export interface SpecReadinessLike {
  goal: string;
  sections: string[];
  metrics: string[];
  bindings: Array<{ worldId: string; operationId: string; label: string; arguments?: Record<string, string | number | boolean | string[]> }>;
  blocks: Array<{
    id: string;
    label: string;
    worldId: string;
    operationId: string;
    path: string;
    type: DesktopBlockType;
    chart?: { kind?: string };
  }>;
  dataGaps: string[];
  checks?: Array<{ worldId: string; operationId: string; source: string; fields: string[]; conditions?: string }>;
  blockResults?: Array<{ id: string; label: string; ok: boolean; state: string; reason?: string }>;
}

const VALID_TRIAL_STATES = new Set<AlignmentRow['source'] extends { trialState: infer S } ? S : string>([
  'ok',
  'empty',
  'missing_path',
  'type_error',
  'all_null',
  'zero_denominator',
  'untested',
]);

function stageForBlock(block: SpecReadinessLike['blocks'][number]): DecisionStage {
  if (block.type === 'number') return 'summary';
  if (block.chart?.kind === 'pareto' || block.chart?.kind === 'histogram' || block.chart?.kind === 'scatter') return 'cause';
  if (block.chart?.kind) return 'signal';
  if (block.type === 'list') return 'detail';
  return 'signal';
}

function componentKindForBlock(block: SpecReadinessLike['blocks'][number]): MappedComponentKind {
  if (block.type === 'number') return 'kpi_stat';
  const kind = block.chart?.kind;
  if (
    kind === 'timeline' ||
    kind === 'andon' ||
    kind === 'pareto' ||
    kind === 'trend' ||
    kind === 'vsm' ||
    kind === 'spc_control' ||
    kind === 'histogram' ||
    kind === 'scatter' ||
    kind === 'combo'
  ) {
    return kind;
  }
  if (block.type === 'list') return 'table';
  return 'bar';
}

/** 从现有规格与服务端试读结果确定性地派生三向对齐账本（供确认卡与蓝图总览直接消费） */
export function buildAlignmentFromSpecReadiness(input: SpecReadinessLike): DesktopAlignmentLedger {
  const rows: AlignmentRow[] = [];
  const questions: GoalQuestionItem[] = [];
  const blockingReasons: string[] = [];

  input.blocks.forEach((block, index) => {
    const check = input.checks?.find((c) => c.worldId === block.worldId && c.operationId === block.operationId);
    const result = input.blockResults?.find((r) => r.id === block.id);
    const stage = stageForBlock(block);
    const kind = componentKindForBlock(block);
    const span = COMPONENT_LAYOUT_SPECS[kind]?.defaultSpan ?? 12;
    const rawState = result?.state ?? (check ? 'ok' : 'untested');
    const trialState = VALID_TRIAL_STATES.has(rawState as NonNullable<AlignmentRow['source']>['trialState'])
      ? (rawState as NonNullable<AlignmentRow['source']>['trialState'])
      : 'untested';

    let status: AlignmentStatus = 'ready';
    const notes: string[] = [];
    const resolutions: AlignmentResolution[] = [];

    if (!check) {
      status = 'needs_input';
      notes.push('待服务端试读核验');
      resolutions.push({ action: 'provide_input', paramNames: [] }, { action: 'remove_item' });
    } else if (result && !result.ok) {
      status = 'blocked';
      notes.push(result.reason || `试读状态异常：${result.state}`);
      resolutions.push({ action: 'remove_item' }, { action: 'log_gap', reason: result.reason || result.state });
      blockingReasons.push(`区块「${block.label}」未通过核验：${result.reason || result.state}`);
    } else if (result?.ok) {
      status = 'ready';
      notes.push(`已核验（${check.source}）`);
    } else {
      status = 'needs_input';
      notes.push('已读取接口，待逐块核验');
      resolutions.push({ action: 'provide_input', paramNames: [] });
    }

    const rowId = `align_block_${block.id}`;
    const qId = `q_block_${block.id}`;
    questions.push({
      id: qId,
      question: block.label,
      stage,
      priority: index + 1,
      required: true,
      alignmentIds: [rowId],
    });
    rows.push({
      id: rowId,
      questionId: qId,
      question: block.label,
      stage,
      status,
      source: {
        worldId: block.worldId,
        operationId: block.operationId,
        path: block.path,
        blockType: block.type,
        trialState,
      },
      component: {
        kind,
        title: block.label,
        span,
        slots: { path: block.path },
        blockId: block.id,
      },
      notes,
      resolutions,
    });
  });

  input.dataGaps.forEach((gap, index) => {
    const rowId = `align_gap_${index + 1}`;
    const qId = `q_gap_${index + 1}`;
    questions.push({
      id: qId,
      question: gap,
      stage: 'action',
      priority: input.blocks.length + index + 1,
      required: true,
      alignmentIds: [rowId],
    });
    rows.push({
      id: rowId,
      questionId: qId,
      question: gap,
      stage: 'action',
      status: 'blocked',
      notes: ['数据缺口，需补齐数据源或移除此项'],
      resolutions: [{ action: 'log_gap', reason: gap }, { action: 'remove_item' }],
    });
    blockingReasons.push(`未覆盖 · ${gap}`);
  });

  if (rows.length === 0) {
    blockingReasons.push('尚未声明任何可核验业务区块');
  }

  return {
    goal: {
      summary: input.goal,
      audience: 'general',
      decision: 'custom',
      scopeHint: '',
      targetIntents: [],
      questions,
    },
    rows,
    suggestedRows: recommendRowLayout(rows),
    canGenerate: blockingReasons.length === 0,
    blockingReasons,
  };
}

/** 确定性检查蓝图是否违反已生效的 Taste 反模式约束 */
export function checkBlueprintTaste(blueprint: DesktopDesignBlueprint): {
  ok: boolean;
  warnings: string[];
  activeAntiPatterns: string[];
} {
  const warnings: string[] = [];
  const activeAntiPatterns: string[] = [];

  for (const rule of blueprint.taste.rules) {
    for (const anti of rule.antiPatterns) {
      if (anti && !activeAntiPatterns.includes(anti)) activeAntiPatterns.push(anti);
    }
  }

  const joinedRules = blueprint.taste.rules.map((r) => `${r.rule} ${r.antiPatterns.join(' ')}`).join(' ');
  if (blueprint.typography.scale === 'compact' && blueprint.style.preset === 'wallboard_large') {
    warnings.push('远距大屏搭配紧凑字号违背大屏可读性规范，建议切至 large 档位');
  }
  if (/禁用红|红色仅用于异常|异常才用红/.test(joinedRules) && blueprint.style.accent === ('red' as string)) {
    warnings.push('强调色不应使用红色（红色仅保留给异常状态）');
  }
  if (blueprint.taste.skippedRuleIds.length > 0) {
    warnings.push(`本次已显式跳过 ${blueprint.taste.skippedRuleIds.length} 条非内置 Taste 规则`);
  }

  return {
    ok: warnings.every((w) => !w.includes('违背')),
    warnings,
    activeAntiPatterns,
  };
}


