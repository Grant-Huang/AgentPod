import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMPONENT_CATALOG,
  COMPONENT_LAYOUT_SPECS,
  buildDataSourceProfile,
  evaluateComponentEligibility,
  inferFieldProfiles,
  seedSpecFromComponents,
} from '../src/shared/desktopEligibility.ts';
import { desktopBlockEngine, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import {
  deriveDesktopManifestFromLayout,
  deriveLayoutManifestFromBlueprint,
  hasUnsafeText,
  validateLayoutManifest,
} from '../src/shared/desktopLayoutManifest.ts';
import { DeclarativeDesktopView } from '../src/components/DeclarativeDesktopView.tsx';
import {
  DENSITY_TOKENS,
  DESIGN_CHAT_DEFAULT_WIDTH,
  DESIGN_CHAT_MIN_WIDTH,
  DESIGN_PREVIEW_MIN_WIDTH,
  LAYOUT_PRESETS,
  PREVIEW_VIEWPORT_PRESETS,
  RECOMMENDED_FONT_STACK,
  TYPOGRAPHY_SCALES,
  buildAlignmentFromSpecReadiness,
  buildAlignmentLedger,
  buildContentThemes,
  buildTasteSnapshot,
  checkBlueprintTaste,
  clampChatPaneWidth,
  computeViewportFit,
  createDefaultBlueprint,
  recommendDisplayDefaults,
  recommendLayoutPreset,
  recommendRowLayout,
  validateBlueprint,
  type DesktopGoalIntent,
} from '../src/shared/desktopBlueprint.ts';
import {
  A2UI_DENSITY_TOKENS,
  A2UI_FONTS,
  A2UI_TYPOGRAPHY_SCALES,
  a2uiDensityTokens,
  a2uiTypeScale,
} from '../src/shared/a2uiTheme.ts';
import { FONT as DIAGRAM_FONT } from '../src/shared/diagramLayout.ts';
import type { DesktopWorldOperation } from '../src/shared/desktopTypes.ts';
import type { TasteRule } from '../src/shared/types.ts';

function makeOp(partial: Partial<DesktopWorldOperation>): DesktopWorldOperation {
  return {
    id: 'domain.list_records',
    label: '设备状态明细',
    capability: 'read',
    kind: 'query',
    status: 'enabled',
    ...partial,
  };
}

describe('P0 desktopEligibility（字段画像与组件资格矩阵）', () => {
  it('按卡片元信息与试读结果区分 evidence 等级并识别核心角色', () => {
    const op = makeOp({
      fields: [
        { name: 'items', type: 'array', meaning: '明细列表' },
        { name: 'items.equipment_id', type: 'string', meaning: '设备编号', identifierKind: 'equipment' },
        { name: 'items.state', type: 'string', meaning: '当前状态' },
        { name: 'items.start_at', type: 'rfc3339', meaning: '开始时刻' },
        { name: 'items.end_at', type: 'rfc3339', meaning: '结束时刻', nullable: true, nullMeans: '持续中' },
        { name: 'items.yield_rate', type: 'number', unit: '%', meaning: '良率' },
        { name: 'items.qty', type: 'number', meaning: '数量' },
        { name: 'items.usl', type: 'number', meaning: '规格上限' },
      ],
    });
    const profiles = inferFieldProfiles(op, {
      verified: true,
      fieldStates: { 'items.qty': 'present', 'items.state': 'present' },
    });
    const byPath = new Map(profiles.map((p) => [p.path, p]));
    assert.equal(byPath.get('items')?.roles[0], 'nested_array');
    assert.equal(byPath.get('items')?.evidence, 'card_declared');
    assert.ok(byPath.get('items.equipment_id')?.roles.includes('entity_id'));
    assert.equal(byPath.get('items.equipment_id')?.navigable, true);
    assert.ok(byPath.get('items.start_at')?.roles.includes('interval_start'));
    assert.ok(byPath.get('items.end_at')?.roles.includes('interval_end'));
    assert.ok(byPath.get('items.yield_rate')?.roles.includes('ratio'));
    assert.equal(byPath.get('items.yield_rate')?.evidence, 'card_declared');
    assert.equal(byPath.get('items.qty')?.evidence, 'trial_verified');
    assert.ok(byPath.get('items.usl')?.roles.includes('spec_limit'));
  });

  it('覆盖 5 类可核验图、table、scenario 与扩展候选（verifiableInHost 标记正确）', () => {
    const timelineOp = makeOp({
      id: 'domain.intervals',
      fields: [
        { name: 'data.items', type: 'array', meaning: '状态时段' },
        { name: 'data.items.equipment_id', type: 'string', meaning: '设备编号', identifierKind: 'equipment' },
        { name: 'data.items.state', type: 'string', meaning: '设备状态' },
        { name: 'data.items.start_at', type: 'rfc3339', meaning: '开始时间' },
        { name: 'data.items.end_at', type: 'rfc3339', meaning: '结束时间' },
        { name: 'data.items.reason_code', type: 'string', meaning: '停机原因' },
        { name: 'data.items.loss_minutes', type: 'number', unit: 'min', meaning: '损失分钟' },
        { name: 'data.items.yield_rate', type: 'number', unit: '%', meaning: '良率' },
        { name: 'data.items.step_seq', type: 'integer', meaning: '顺序' },
        { name: 'data.items.process_min', type: 'number', unit: 'min', meaning: '加工时间' },
        { name: 'data.items.wait_min', type: 'number', unit: 'min', meaning: '等待时间' },
        { name: 'data.items.takt_min', type: 'number', unit: 'min', meaning: '客户节拍' },
      ],
    });
    const profile = buildDataSourceProfile('world_a', timelineOp, { verified: true });
    const elig = evaluateComponentEligibility(profile);
    const byKind = new Map(elig.map((e) => [e.kind, e]));

    assert.equal(elig.length, COMPONENT_CATALOG.length);
    for (const k of ['timeline', 'andon', 'pareto', 'trend', 'vsm', 'table', 'combo', 'spc_control', 'histogram', 'scatter'] as const) {
      assert.equal(byKind.get(k)?.verifiableInHost, true, `${k} 应已纳入宿主核验内核`);
    }
    for (const k of ['timeline', 'andon', 'pareto', 'trend', 'vsm', 'table'] as const) {
      assert.equal(byKind.get(k)?.status, 'eligible', `${k} 应为 eligible`);
    }
    assert.notEqual(byKind.get('vsm')?.matchedSlots.process?.[0], byKind.get('vsm')?.matchedSlots.wait?.[0]);
    assert.equal(byKind.get('scenario')?.status, 'ineligible');
    for (const k of ['bar', 'gauge'] as const) {
      assert.equal(byKind.get(k)?.verifiableInHost, false);
    }
    // 统一宽度表对每个组件都有合法定义
    for (const item of COMPONENT_CATALOG) {
      assert.ok(COMPONENT_LAYOUT_SPECS[item.kind].minWidthPx >= 160);
    }

    // shift_capacity_snapshot@2 解锁 scenario
    const capProfile = buildDataSourceProfile('world_a', makeOp({ produces: 'shift_capacity_snapshot@2' }), { verified: true });
    assert.equal(
      evaluateComponentEligibility(capProfile).find((e) => e.kind === 'scenario')?.status,
      'eligible',
    );
  });

  it('分页未读全、全空字段与必填参数正确降级或拦截', () => {
    const op = makeOp({
      parameters: [{ name: 'shift_id', type: 'string', required: true, description: '班次编号' }],
      fields: [
        { name: 'data.items', type: 'array', meaning: '记录' },
        { name: 'data.items.equipment_id', type: 'string', meaning: '设备编号', identifierKind: 'equipment' },
        { name: 'data.items.state', type: 'string', meaning: '状态' },
        { name: 'data.items.process_min', type: 'number', unit: 'min', meaning: '加工时间' },
        { name: 'data.items.wait_min', type: 'number', unit: 'min', meaning: '等待时间' },
        { name: 'data.items.empty_col', type: 'number', meaning: '全空度量' },
      ],
    });
    const profile = buildDataSourceProfile('world_a', op, {
      verified: true,
      partialCoverage: true,
      duplicateEntityRows: { 'data.items': true },
      fieldStates: { 'data.items.empty_col': 'all_null' },
    });
    const elig = evaluateComponentEligibility(profile);
    const byKind = new Map(elig.map((e) => [e.kind, e]));
    assert.equal(byKind.get('andon')?.status, 'ineligible');
    assert.match(byKind.get('andon')?.reasons.join(' ') ?? '', /分页未读全/);
    assert.equal(byKind.get('vsm')?.status, 'ineligible');
    assert.equal(byKind.get('table')?.status, 'needs_input');
    assert.equal(byKind.get('table')?.requiredInputs[0]?.paramName, 'shift_id');
    assert.ok(!byKind.get('table')?.matchedSlots.columns?.includes('data.items.empty_col'));
  });

  it('seedSpecFromComponents 保留引用与参数并去重，不带历史数值', () => {
    const spec = seedSpecFromComponents([
      {
        sourceSessionId: 's1',
        sourceMessageId: 'm1',
        suggestedTitle: '停机帕累托',
        componentKind: 'chart',
        sourceRef: { worldId: 'w1', operationId: 'op.loss', arguments: { limit: 50 }, fields: ['reason', 'minutes'] },
      },
      {
        sourceSessionId: 's1',
        sourceMessageId: 'm2',
        suggestedTitle: '停机汇总',
        componentKind: 'metric_grid',
        sourceRef: { worldId: 'w1', operationId: 'op.loss', fields: ['minutes'] },
      },
      {
        sourceSessionId: 's1',
        sourceMessageId: 'm3',
        suggestedTitle: '静态说明',
        componentKind: 'insight',
        metadataOnly: { sourceLabel: '人工摘要' },
      },
    ]);
    assert.equal(spec.bindings.length, 1);
    assert.deepEqual(spec.bindings[0].arguments, { limit: 50 });
    assert.equal(spec.blocks.length, 0);
    assert.match(spec.assumptions.join(' '), /未带入历史数值/);
  });
});

describe('P0 desktopBlueprint（全局 7 步蓝图与对齐账本）', () => {
  const sampleRules: TasteRule[] = [
    {
      id: 'built-in-rule',
      dimension: 'charts',
      rule: '量纲不同须双轴',
      antiPatterns: ['同轴混画'],
      source: 'built_in',
      weight: 5,
      enabled: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'manual-rule',
      dimension: 'writing',
      rule: '短句优先',
      antiPatterns: ['长段落'],
      source: 'manual',
      weight: 3,
      enabled: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'disabled-rule',
      dimension: 'slides',
      rule: '停用规则',
      antiPatterns: [],
      source: 'manual',
      weight: 2,
      enabled: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];

  const baseProfile = buildDataSourceProfile(
    'w1',
    makeOp({
      id: 'ops.overview',
      fields: [
        { name: 'data.total_down', type: 'number', unit: 'min', meaning: '总停机分钟' },
        { name: 'data.items', type: 'array', meaning: '设备与原因' },
        { name: 'data.items.equipment_id', type: 'string', meaning: '设备编号', identifierKind: 'equipment' },
        { name: 'data.items.state', type: 'string', meaning: '设备状态' },
        { name: 'data.items.start_at', type: 'rfc3339', meaning: '开始时间' },
        { name: 'data.items.end_at', type: 'rfc3339', meaning: '结束时间' },
        { name: 'data.items.reason_code', type: 'string', meaning: '停机原因' },
        { name: 'data.items.loss_min', type: 'number', unit: 'min', meaning: '损失分钟' },
      ],
    }),
    { verified: true },
  );

  const sampleGoal: DesktopGoalIntent = {
    summary: '接班班长快速识别异常设备与主因并排查工单',
    audience: 'shift_lead',
    decision: 'exception_triage',
    scopeHint: '当前班次',
    targetIntents: ['work_order_detail'],
    questions: [
      { id: 'q1', question: '总停机是多少？', stage: 'summary', priority: 1, required: true, alignmentIds: [] },
      { id: 'q2', question: '哪些设备异常？', stage: 'signal', priority: 2, required: true, alignmentIds: [] },
      { id: 'q3', question: '主要原因是什么？', stage: 'cause', priority: 3, required: true, alignmentIds: [] },
      { id: 'q4', question: '有哪些明细记录？', stage: 'detail', priority: 4, required: true, alignmentIds: [] },
    ],
  };

  it('5 套预设骨架与角色默认令牌均完整可用', () => {
    assert.equal(Object.keys(LAYOUT_PRESETS).length, 5);
    assert.equal(recommendLayoutPreset('exception_triage'), 'operations_triage');
    assert.equal(recommendLayoutPreset('schedule_tracking'), 'kpi_command');
    assert.equal(recommendLayoutPreset('loss_attribution'), 'loss_attribution');
    assert.equal(recommendLayoutPreset('process_stability'), 'process_diagnosis');
    assert.equal(recommendDisplayDefaults('plant_mgr', 'schedule_tracking').typography.scale, 'large');
    assert.equal(recommendDisplayDefaults('shift_lead', 'exception_triage').style.preset, 'compact_ops');
    assert.ok(TYPOGRAPHY_SCALES.large.kpiValue > TYPOGRAPHY_SCALES.standard.kpiValue);
    assert.ok(DENSITY_TOKENS.comfortable.gapPx > DENSITY_TOKENS.dense.gapPx);
    assert.match(RECOMMENDED_FONT_STACK, /PingFang SC/);
  });

  it('Taste 快照不允许静默跳过 built_in 规则，允许跳过 manual 规则', () => {
    const snap = buildTasteSnapshot(sampleRules, ['built-in-rule', 'manual-rule']);
    assert.deepEqual(snap.appliedRuleIds, ['built-in-rule']);
    assert.deepEqual(snap.skippedRuleIds, ['manual-rule']);
  });

  it('12 列行排布：5 个 KPI 均分为 3+2，signal(8)+cause(4) 并排，孤立图扩满 12', () => {
    const kpis = [1, 2, 3, 4, 5].map((n) => ({
      id: `k${n}`,
      questionId: `q${n}`,
      question: `指标 ${n}`,
      stage: 'summary' as const,
      status: 'ready' as const,
      component: { kind: 'kpi_stat' as const, title: 'KPI', span: 3 as const, slots: {} },
      notes: [],
      resolutions: [],
    }));
    const rows = recommendRowLayout([
      ...kpis,
      {
        id: 'sig',
        questionId: 'qs',
        question: '状态',
        stage: 'signal',
        status: 'ready',
        component: { kind: 'timeline', title: '时间轴', span: 8, slots: {} },
        notes: [],
        resolutions: [],
      },
      {
        id: 'cau',
        questionId: 'qc',
        question: '主因',
        stage: 'cause',
        status: 'ready',
        component: { kind: 'pareto', title: '帕累托', span: 4, slots: {} },
        notes: [],
        resolutions: [],
      },
    ]);
    assert.deepEqual(rows[0].cells.map((c) => c.span), [4, 4, 4]);
    assert.deepEqual(rows[1].cells.map((c) => c.span), [6, 6]);
    assert.deepEqual(rows[2].cells.map((c) => c.span), [8, 4]);

    const lonely = recommendRowLayout([
      {
        id: 'only',
        questionId: 'qo',
        question: '单一图',
        stage: 'signal',
        status: 'ready',
        component: { kind: 'trend', title: '趋势', span: 8, slots: {} },
        notes: [],
        resolutions: [],
      },
    ]);
    assert.equal(lonely[0].cells[0].span, 12);
  });

  it('createDefaultBlueprint 与 validateBlueprint 打通三向账本与门禁校验', () => {
    const bp = createDefaultBlueprint({
      goal: sampleGoal,
      profiles: [baseProfile],
      tasteRules: sampleRules,
      skippedTasteIds: ['manual-rule'],
    });
    assert.equal(bp.alignment.canGenerate, true);
    assert.ok(bp.themes.length >= 3);
    assert.deepEqual(bp.overriddenSteps, ['taste']);
    assert.equal(validateBlueprint(bp).ok, true);

    // 远距大屏配紧凑字号应产生告警但不阻塞
    const warnBp = createDefaultBlueprint({
      goal: sampleGoal,
      profiles: [baseProfile],
      tasteRules: sampleRules,
      overrides: {
        style: { preset: 'wallboard_large', accent: 'cobalt', inlineDataBars: true, showSparklines: true },
        typography: { scale: 'compact', density: 'dense', tabularNums: true },
      },
    });
    const warnRes = validateBlueprint(warnBp);
    assert.equal(warnRes.ok, true);
    assert.ok(warnRes.warnings.some((w) => w.includes('大屏')));

    // 非法自由模式应被确定性拦截
    const invalid = { ...bp, layout: { ...bp.layout, mode: 'freeform_html' as unknown as typeof bp.layout.mode } };
    assert.equal(validateBlueprint(invalid).ok, false);

    // 无数据源时阻塞生成并给出 log_gap 选项
    const emptyLedger = buildAlignmentLedger(sampleGoal, []);
    assert.equal(emptyLedger.canGenerate, false);
    assert.equal(buildContentThemes(emptyLedger.rows).length, 4);
    assert.ok(emptyLedger.rows[0].resolutions.some((r) => r.action === 'log_gap'));
  });
});

describe('P1 统一字体令牌、预览视口缩放与分栏夹紧', () => {
  it('A2UI 与示意图统一使用中文回退栈并共享 3 档字号与密度令牌', () => {
    assert.ok(A2UI_FONTS.sans.includes(RECOMMENDED_FONT_STACK));
    assert.ok(A2UI_FONTS.display.includes(RECOMMENDED_FONT_STACK));
    assert.match(DIAGRAM_FONT, /PingFang SC/);
    assert.match(DIAGRAM_FONT, /Microsoft YaHei UI/);
    assert.match(DIAGRAM_FONT, /Noto Sans CJK SC/);
    assert.equal(DIAGRAM_FONT.includes('"'), false, 'SVG font-family 属性内不得含双引号');

    assert.deepEqual(A2UI_TYPOGRAPHY_SCALES, TYPOGRAPHY_SCALES);
    assert.deepEqual(A2UI_DENSITY_TOKENS, DENSITY_TOKENS);
    assert.equal(a2uiTypeScale('standard').kpiValue, 24);
    assert.equal(a2uiTypeScale('large').kpiValue, 32);
    assert.equal(a2uiDensityTokens('dense').gapPx, 8);
  });

  it('预览目标视口预设完整且等比缩放不越界', () => {
    assert.deepEqual(
      PREVIEW_VIEWPORT_PRESETS.map((p) => p.widthPx),
      [null, 1012, 1172, 1600],
    );

    const auto = computeViewportFit(600, 500, null);
    assert.equal(auto.scaled, false);
    assert.equal(auto.scale, 1);

    const narrowLaptop = computeViewportFit(522, 616, 1012, 16);
    assert.equal(narrowLaptop.scaled, true);
    assert.ok(Math.abs(narrowLaptop.scale - 0.5) < 1e-6);
    assert.equal(narrowLaptop.heightPx, 1200);

    const wideEnough = computeViewportFit(1700, 900, 1600, 16);
    assert.equal(wideEnough.scaled, false);
    assert.equal(wideEnough.scale, 1);
    assert.equal(wideEnough.widthPx, 1600);
  });

  it('设计态对话栏拖拽宽度始终保留双方最小可读宽度', () => {
    assert.equal(clampChatPaneWidth(200, 1012), DESIGN_CHAT_MIN_WIDTH);
    assert.equal(clampChatPaneWidth(900, 1012), 1012 - DESIGN_PREVIEW_MIN_WIDTH);
    assert.equal(clampChatPaneWidth(DESIGN_CHAT_DEFAULT_WIDTH, 1172), 440);
    assert.equal(clampChatPaneWidth(360, 0), 360);
  });
});

describe('P2 全局蓝图校验、三向对齐确认卡与 Taste 反模式检查', () => {
  it('buildAlignmentFromSpecReadiness 确定性生成三向对齐行与阻塞原因', () => {
    const ledger = buildAlignmentFromSpecReadiness({
      goal: '班长接班看异常',
      sections: ['异常', '明细'],
      metrics: ['停机分钟'],
      bindings: [{ worldId: 'w1', operationId: 'op.overview', label: '班次总览' }],
      blocks: [
        { id: 'kpi_down', label: '停机分钟', worldId: 'w1', operationId: 'op.overview', path: 'data.down', type: 'number' },
        { id: 'tbl_orders', label: '异常工单', worldId: 'w1', operationId: 'op.overview', path: 'data.items', type: 'list' },
      ],
      dataGaps: ['缺少目标值'],
      checks: [{ worldId: 'w1', operationId: 'op.overview', source: '模拟数据源', fields: ['data.down', 'data.items'] }],
      blockResults: [
        { id: 'kpi_down', label: '停机分钟', ok: true, state: 'ok' },
        { id: 'tbl_orders', label: '异常工单', ok: false, state: 'missing_path', reason: '无此路径' },
      ],
    });
    assert.equal(ledger.rows.length, 3);
    assert.equal(ledger.rows[0].status, 'ready');
    assert.equal(ledger.rows[0].component?.kind, 'kpi_stat');
    assert.equal(ledger.rows[1].status, 'blocked');
    assert.equal(ledger.rows[1].component?.kind, 'table');
    assert.equal(ledger.rows[2].status, 'blocked');
    assert.equal(ledger.canGenerate, false);
    assert.ok(ledger.blockingReasons.some((r) => r.includes('无此路径')));
    assert.ok(ledger.blockingReasons.some((r) => r.includes('缺少目标值')));
  });

  it('checkBlueprintTaste 识别反模式违规与跳过提示', () => {
    const bp = createDefaultBlueprint({
      goal: {
        summary: '远距大屏',
        audience: 'plant_mgr',
        decision: 'schedule_tracking',
        scopeHint: '当班',
        targetIntents: [],
        questions: [],
      },
      profiles: [],
      tasteRules: [
        {
          id: 'r1',
          dimension: 'html_ui',
          rule: '红色仅用于异常状态',
          antiPatterns: ['装饰性红框'],
          source: 'built_in',
          weight: 5,
          enabled: true,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'r2',
          dimension: 'writing',
          rule: '简短结论',
          antiPatterns: ['长段落'],
          source: 'manual',
          weight: 3,
          enabled: true,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      skippedTasteIds: ['r2'],
      overrides: {
        style: { preset: 'wallboard_large', accent: 'cobalt', inlineDataBars: true, showSparklines: true },
        typography: { scale: 'compact', density: 'dense', tabularNums: true },
      },
    });
    const res = checkBlueprintTaste(bp);
    assert.equal(res.ok, false);
    assert.ok(res.activeAntiPatterns.includes('装饰性红框'));
    assert.ok(res.warnings.some((w) => w.includes('跳过 1 条')));
  });

  it('DesktopDesignOfferCard 渲染 4 列三向对齐表并在 partial 行时强制要求勾选确认', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { DesktopDesignOfferCard } = await import('../src/components/DesktopDesignOfferCard.tsx');
    const { emptySpec } = await import('../src/shared/desktopSpec.ts');

    const markup = renderToStaticMarkup(
      createElement(DesktopDesignOfferCard, {
        spec: {
          ...emptySpec(),
          goal: '查看班次停机',
          blocks: [{ id: 'down', label: '停机时长', worldId: 'w1', operationId: 'op.overview', type: 'number', path: 'data.down' }],
        },
        readiness: {
          state: 'ready',
          scope: 'verified-scope',
          blockers: [],
          dataGaps: [],
          checks: [{ worldId: 'w1', operationId: 'op.overview', source: '测试源', fields: ['data.down'] }],
          alignment: {
            goal: { summary: '查看班次停机', audience: 'shift_lead', decision: 'exception_triage', scopeHint: '', targetIntents: [], questions: [] },
            rows: [
              {
                id: 'r_down',
                questionId: 'q_down',
                question: '当班停机多少？',
                stage: 'summary',
                status: 'partial',
                source: { worldId: 'w1', operationId: 'op.overview', path: 'data.down', blockType: 'number', trialState: 'ok', partialCoverage: true },
                component: { kind: 'kpi_stat', title: '停机时长', span: 3, slots: { value: 'data.down' }, blockId: 'down' },
                notes: ['存在分页未读全'],
                resolutions: [{ action: 'accept_partial', note: '存在分页未读全' }],
              },
            ],
            suggestedRows: [],
            canGenerate: true,
            blockingReasons: [],
          },
        },
        view: { kind: 'ready', canGenerate: true },
        chipsEnabled: true,
        onPickOption() {},
        onGenerate() {},
      }),
    );

    assert.match(markup, /目标数据源组件三向对齐表/);
    assert.match(markup, /要回答的问题/);
    assert.match(markup, /部分覆盖/);
    assert.match(markup, /kpi_stat · w3/);
    assert.match(markup, /接受部分覆盖/);
    assert.match(markup, /我已知晓以上部分覆盖限制/);
    assert.match(markup, /disabled=""/);
  });
});

describe('P3 扩充可核验图型、声明式布局清单合流与宿主 React 渲染红线', () => {
  const buildRoot = (data: unknown) => desktopBlockEngine.buildRoot({ data });

  it('SPC 控制图：自动估算 I-MR 控制限并标记超限点；小样本附带提示', () => {
    const block: DesktopRequiredBlock = {
      id: 'spc_1',
      label: '外径控制图',
      worldId: 'w1',
      operationId: 'op.meas',
      type: 'list',
      path: 'data.items',
      chart: { kind: 'spc_control', label: 'seq', value: 'val', usl: 'usl', lsl: 'lsl', unit: 'mm' },
    };
    const data = {
      items: [
        { seq: 'S1', val: 10.0, usl: 12, lsl: 8 },
        { seq: 'S2', val: 10.1, usl: 12, lsl: 8 },
        { seq: 'S3', val: 9.9, usl: 12, lsl: 8 },
        { seq: 'S4', val: 10.0, usl: 12, lsl: 8 },
        { seq: 'S5', val: 10.1, usl: 12, lsl: 8 },
        { seq: 'S6', val: 14.0, usl: 12, lsl: 8 },
      ],
    };
    const res = desktopBlockEngine.evaluateBlock(block, buildRoot(data));
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.chart?.kind, 'spc_control');
    assert.equal(res.chart?.limitSource, 'estimated_imr');
    assert.equal(res.chart?.oocCount >= 1, true);
    assert.equal(res.chart?.oosCount, 1);

    // 小样本（<5）应明确提示仅供参考
    const tiny = desktopBlockEngine.evaluateBlock(block, buildRoot({ items: data.items.slice(0, 3) }));
    assert.equal(tiny.ok, true);
    assert.ok(tiny.chart?.notes.some((n: string) => n.includes('样本量不足 5')));
  });

  it('分布直方图：正常分箱与 Cpk 估算；常数样本退化为单柱不除零', () => {
    const block: DesktopRequiredBlock = {
      id: 'hist_1',
      label: '厚度分布',
      worldId: 'w1',
      operationId: 'op.meas',
      type: 'list',
      path: 'data.items',
      chart: { kind: 'histogram', label: 'val', value: 'val', usl: 'usl', lsl: 'lsl' },
    };
    const normal = desktopBlockEngine.evaluateBlock(
      block,
      buildRoot({
        items: [9.8, 9.9, 10.0, 10.0, 10.1, 10.2, 9.95, 10.05].map((val) => ({ val, usl: 11, lsl: 9 })),
      }),
    );
    assert.equal(normal.ok, true, normal.reason);
    assert.equal(normal.chart?.kind, 'histogram');
    assert.ok(normal.chart?.bins.length >= 4);
    assert.equal(typeof normal.chart?.cpk, 'number');
    assert.ok(normal.chart?.notes.some((n: string) => n.includes('Cpk 仅供参考')));

    const flatBlock: DesktopRequiredBlock = {
      id: 'hist_flat',
      label: '常数厚度分布',
      worldId: 'w1',
      operationId: 'op.meas',
      type: 'list',
      path: 'data.items',
      chart: { kind: 'histogram', label: 'val', value: 'val' },
    };
    const flat = desktopBlockEngine.evaluateBlock(
      flatBlock,
      buildRoot({ items: [{ val: 5 }, { val: 5 }, { val: 5 }] }),
    );
    assert.equal(flat.ok, true, flat.reason);
    assert.equal(flat.chart?.bins.length, 1);
    assert.equal(flat.chart?.cpk, null);
  });

  it('散点相关性图：计算 Pearson r 与线性趋势；样本不足不编造相关系数', () => {
    const block: DesktopRequiredBlock = {
      id: 'scat_1',
      label: '温度与不良率',
      worldId: 'w1',
      operationId: 'op.meas',
      type: 'list',
      path: 'data.items',
      chart: { kind: 'scatter', label: 'lot', x: 'temp', y: 'defect' },
    };
    const pos = desktopBlockEngine.evaluateBlock(
      block,
      buildRoot({
        items: [
          { lot: 'A', temp: 100, defect: 1 },
          { lot: 'B', temp: 110, defect: 2 },
          { lot: 'C', temp: 120, defect: 3 },
          { lot: 'D', temp: 130, defect: 4 },
        ],
      }),
    );
    assert.equal(pos.ok, true, pos.reason);
    assert.equal(pos.chart?.kind, 'scatter');
    assert.ok(Math.abs(pos.chart?.r - 1) < 1e-6);

    const few = desktopBlockEngine.evaluateBlock(
      block,
      buildRoot({ items: [{ lot: 'A', temp: 1, defect: 2 }, { lot: 'B', temp: 2, defect: 4 }] }),
    );
    assert.equal(few.ok, true);
    assert.equal(few.chart?.r, null);
    assert.match(few.chart?.summary ?? '', /样本不足/);
  });

  it('柱折组合图：双独立量纲校验并支持缺值断开；重复横轴被拦截', () => {
    const block: DesktopRequiredBlock = {
      id: 'combo_1',
      label: '产量与良率',
      worldId: 'w1',
      operationId: 'op.shift',
      type: 'list',
      path: 'data.items',
      chart: {
        kind: 'combo',
        label: 'shift',
        value: 'output',
        series: [{ key: 'yield_rate', label: '良率' }],
        unit: '件',
        lineUnit: '%',
      },
    };
    const okRes = desktopBlockEngine.evaluateBlock(
      block,
      buildRoot({
        items: [
          { shift: '白班', output: 120, yield_rate: 98.2 },
          { shift: '中班', output: 100, yield_rate: null },
          { shift: '夜班', output: 90, yield_rate: 96.5 },
        ],
      }),
    );
    assert.equal(okRes.ok, true, okRes.reason);
    assert.equal(okRes.chart?.kind, 'combo');
    assert.equal(okRes.chart?.items.length, 3);
    assert.equal(okRes.chart?.lineSeries[0].points[1], null);

    const dup = desktopBlockEngine.evaluateBlock(
      block,
      buildRoot({
        items: [
          { shift: '白班', output: 100, yield_rate: 98 },
          { shift: '白班', output: 80, yield_rate: 97 },
        ],
      }),
    );
    assert.equal(dup.ok, false);
    assert.equal(dup.state, 'type_error');
  });

  it('从蓝图派生声明式清单与 DesktopManifest 并通过所有安全红线', () => {
    const alignment = buildAlignmentFromSpecReadiness({
      goal: '质量工程师看过程稳定性',
      sections: ['控制图', '分布', '明细'],
      metrics: [],
      bindings: [{ worldId: 'w1', operationId: 'op.qc', label: '检验数据' }],
      blocks: [
        {
          id: 'spc_main',
          label: '外径 SPC',
          worldId: 'w1',
          operationId: 'op.qc',
          path: 'data.items',
          type: 'list',
          chart: { kind: 'spc_control' },
        },
        {
          id: 'hist_main',
          label: '厚度分布',
          worldId: 'w1',
          operationId: 'op.qc',
          path: 'data.items',
          type: 'list',
          chart: { kind: 'histogram' },
        },
      ],
      dataGaps: [],
      checks: [{ worldId: 'w1', operationId: 'op.qc', source: '模拟数据源', fields: ['data.items'] }],
      blockResults: [
        { id: 'spc_main', label: '外径 SPC', ok: true, state: 'ok' },
        { id: 'hist_main', label: '厚度分布', ok: true, state: 'ok' },
      ],
    });
    const bp = createDefaultBlueprint({
      goal: {
        summary: '质量监控台',
        audience: 'quality_eng',
        decision: 'process_stability',
        scopeHint: '当前班次',
        targetIntents: ['work_order_detail'],
        questions: [],
      },
      profiles: [],
      tasteRules: [],
    });
    bp.alignment = alignment;
    const layout = deriveLayoutManifestFromBlueprint(bp, { title: '质量过程看板', refresh: '60s' });
    assert.equal(layout.rows.length > 0, true);
    assert.equal(validateLayoutManifest(layout).ok, true);

    const dm = deriveDesktopManifestFromLayout(layout);
    assert.deepEqual(dm.worldIds, ['w1']);
    assert.equal(dm.operations[0].access, 'read');
    assert.equal(dm.refreshIntervalSec, 60);
    assert.equal(dm.blocks?.length, 2);

    // 红线测试：HTML、外部 URL、javascript:、写操作、超 12 列、未声明 intent 均须拦截
    assert.ok(hasUnsafeText('<script>alert(1)</script>'));
    assert.ok(hasUnsafeText('https://evil.example.com/a.js'));
    assert.ok(hasUnsafeText('javascript:void(0)'));

    const unsafe = { ...layout, title: '<b>XSS</b> https://evil.example' };
    const unsafeRes = validateLayoutManifest(unsafe);
    assert.equal(unsafeRes.ok, false);
    assert.ok(unsafeRes.errors.some((e) => e.includes('HTML')));

    const writeWorld = [
      {
        worldId: 'w1',
        label: '世界1',
        operations: [
          {
            id: 'op.qc',
            label: '写操作',
            kind: 'write' as const,
            capability: 'write' as const,
            status: 'enabled' as const,
            description: '',
          },
        ],
      },
    ];
    const writeRes = validateLayoutManifest(layout, writeWorld);
    assert.equal(writeRes.ok, false);
    assert.ok(writeRes.errors.some((e) => e.includes('写操作')));

    const badIntent = {
      ...layout,
      rows: [
        {
          id: 'row_bad',
          cells: [
            {
              span: 8 as const,
              component: {
                ...layout.rows[0].cells[0].component,
                onRowClick: { intent: 'undeclared_intent', paramFieldMap: { id: 'id' } },
              },
            },
            {
              span: 8 as const,
              component: {
                ...layout.rows[0].cells[0].component,
                id: 'dup_span_2',
              },
            },
          ],
        },
      ],
    };
    const badRes = validateLayoutManifest(badIntent);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.errors.some((e) => e.includes('超过 12 列')));
    assert.ok(badRes.errors.some((e) => e.includes('未在清单 intents 中声明')));
  });

  it('DeclarativeDesktopView SSR 渲染零 iframe、纯文本输出且支持实时图表模型', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const layout = {
      version: 1 as const,
      title: '过程稳定声明式看板',
      scopeHint: '当班实测',
      layoutMode: 'guided_flex' as const,
      presetId: 'process_diagnosis' as const,
      style: { preset: 'clean_workbench' as const, accent: 'cobalt' as const, inlineDataBars: true, showSparklines: true },
      typography: { scale: 'standard' as const, density: 'comfortable' as const, tabularNums: true as const },
      sources: [
        {
          id: 'src_1',
          binding: 'qc_read',
          worldId: 'w1',
          operationId: 'op.qc',
          label: '检验样本',
          path: 'data.items',
          params: {},
          refresh: '60s' as const,
        },
      ],
      controls: [],
      rows: [
        {
          id: 'row_1',
          themeTitle: '过程稳定性',
          cells: [
            {
              span: 8 as const,
              component: {
                id: 'spc_c1',
                kind: 'spc_control' as const,
                title: '外径 SPC 控制图',
                sourceId: 'src_1',
                slots: { label: 'seq', value: 'val' },
                chart: { kind: 'spc_control' as const, label: 'seq', value: 'val' },
                trialState: 'ok' as const,
              },
            },
          ],
        },
      ],
      themes: [],
      intents: [],
      acceptsParams: [],
      refresh: '60s' as const,
      tasteRuleIds: [],
      warnings: [],
    };
    const markup = renderToStaticMarkup(
      createElement(DeclarativeDesktopView, {
        layout,
        sourcePayloads: {
          src_1: {
            ok: true,
            time_context: { business_as_of: '2026-12-27 08:00' },
            data: {
              items: [
                { seq: 'S1', val: 10.1 },
                { seq: 'S2', val: 9.9 },
                { seq: 'S3', val: 10.0 },
                { seq: 'S4', val: 10.2 },
                { seq: 'S5', val: 13.5 },
              ],
            },
          },
        },
      }),
    );
    assert.equal(markup.includes('<iframe'), false);
    assert.match(markup, /data-ap-declarative="true"/);
    assert.match(markup, /外径 SPC 控制图/);
    assert.match(markup, /2026-12-27 08:00/);
    assert.match(markup, /SPC 控制图/);
    assert.match(markup, /w1\.op\.qc/);
  });
});



