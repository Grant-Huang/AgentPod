/**
 * 设计会话顶部「全局 7 步设计蓝图」单页可折叠摘要条（P2）。
 *
 * 收口目标与场景、内容主题、布局策略（preset / guided_flex / custom_grid，禁止自由 HTML）、
 * 显示风格、文字大小与密度、Taste 规范快照（built_in 规则锁定不可跳过）与总览校验。
 */
import { useState } from 'react';
import { ChevronDown, ChevronUp, Lock, ShieldCheck, AlertTriangle } from 'lucide-react';
import {
  LAYOUT_PRESETS,
  TYPOGRAPHY_SCALES,
  buildTasteSnapshot,
  checkBlueprintTaste,
  recommendDisplayDefaults,
  validateBlueprint,
  type AccentPaletteId,
  type BlueprintStepId,
  type DensityMode,
  type DesktopDesignBlueprint,
  type DisplayStylePreset,
  type GoalAudience,
  type GoalDecisionKind,
  type LayoutPresetId,
  type LayoutStrategyMode,
  type TypographyScalePreset,
} from '../shared/desktopBlueprint';
import type { TasteRule } from '../shared/types';

const AUDIENCE_OPTIONS: Array<{ id: GoalAudience; label: string }> = [
  { id: 'shift_lead', label: '班长 / 现场' },
  { id: 'planner', label: '计划员' },
  { id: 'quality_eng', label: '质量工程师' },
  { id: 'process_eng', label: '工艺 / IE' },
  { id: 'plant_mgr', label: '车间主任 / 管理' },
  { id: 'general', label: '通用' },
];

const DECISION_OPTIONS: Array<{ id: GoalDecisionKind; label: string }> = [
  { id: 'exception_triage', label: '异常发现与处置' },
  { id: 'schedule_tracking', label: '交期与达成追踪' },
  { id: 'loss_attribution', label: '停机 / 不良归因' },
  { id: 'process_stability', label: '过程受控 / SPC' },
  { id: 'flow_diagnosis', label: '瓶颈与在制诊断' },
  { id: 'capacity_whatif', label: '班次产能试算' },
  { id: 'custom', label: '自定义' },
];

const LAYOUT_MODE_OPTIONS: Array<{ id: LayoutStrategyMode; label: string; desc: string }> = [
  { id: 'preset', label: '纯预设骨架', desc: '最稳，零错位' },
  { id: 'guided_flex', label: '骨架 + 受限微调', desc: '主推，12 列内可调序与缩放' },
  { id: 'custom_grid', label: '高级 12 列自排', desc: '仅限安全栅格内' },
];

const STYLE_PRESET_OPTIONS: Array<{ id: DisplayStylePreset; label: string }> = [
  { id: 'clean_workbench', label: '浅色工作台' },
  { id: 'compact_ops', label: '紧凑运营屏' },
  { id: 'wallboard_large', label: '远距大屏' },
  { id: 'executive_brief', label: '简洁汇报' },
];

const ACCENT_OPTIONS: Array<{ id: AccentPaletteId; label: string; swatch: string }> = [
  { id: 'cobalt', label: '钴蓝', swatch: 'bg-blue-700' },
  { id: 'teal', label: '青绿', swatch: 'bg-teal-700' },
  { id: 'indigo', label: '靛紫', swatch: 'bg-indigo-600' },
  { id: 'slate', label: '石板灰', swatch: 'bg-slate-600' },
];

const SCALE_OPTIONS: Array<{ id: TypographyScalePreset; label: string }> = [
  { id: 'compact', label: '紧凑' },
  { id: 'standard', label: '标准' },
  { id: 'large', label: '大号' },
];

const DENSITY_OPTIONS: Array<{ id: DensityMode; label: string }> = [
  { id: 'comfortable', label: '舒适' },
  { id: 'dense', label: '紧凑' },
];

const STEP_TABS: Array<{ id: BlueprintStepId | 'review'; label: string }> = [
  { id: 'goal', label: '1 目标' },
  { id: 'content', label: '2 主题' },
  { id: 'layout', label: '3 布局' },
  { id: 'style', label: '4 风格' },
  { id: 'typography', label: '5 字号' },
  { id: 'taste', label: '6 Taste' },
  { id: 'review', label: '7 总览' },
];

interface DesktopBlueprintBarProps {
  blueprint: DesktopDesignBlueprint;
  tasteRules: TasteRule[];
  onChange: (next: DesktopDesignBlueprint) => void;
}

function markStep(prev: BlueprintStepId[], step: BlueprintStepId): BlueprintStepId[] {
  return prev.includes(step) ? prev : [...prev, step];
}

export function DesktopBlueprintBar({ blueprint, tasteRules, onChange }: DesktopBlueprintBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<BlueprintStepId | 'review'>('layout');

  const presetMeta = LAYOUT_PRESETS[blueprint.layout.presetId];
  const styleLabel = STYLE_PRESET_OPTIONS.find((o) => o.id === blueprint.style.preset)?.label ?? blueprint.style.preset;
  const scaleLabel = SCALE_OPTIONS.find((o) => o.id === blueprint.typography.scale)?.label ?? blueprint.typography.scale;
  const structural = validateBlueprint(blueprint);
  const tasteCheck = checkBlueprintTaste(blueprint);
  const allWarnings = [...structural.warnings, ...tasteCheck.warnings];
  const activeScaleTokens = TYPOGRAPHY_SCALES[blueprint.typography.scale];

  const updateBlueprint = (patch: Partial<DesktopDesignBlueprint>, step: BlueprintStepId) => {
    onChange({
      ...blueprint,
      ...patch,
      overriddenSteps: markStep(blueprint.overriddenSteps, step),
    });
  };

  const applyAudienceDecision = (audience: GoalAudience, decision: GoalDecisionKind) => {
    const rec = recommendDisplayDefaults(audience, decision);
    onChange({
      ...blueprint,
      goal: { ...blueprint.goal, audience, decision },
      layout: blueprint.overriddenSteps.includes('layout') ? blueprint.layout : rec.layout,
      style: blueprint.overriddenSteps.includes('style') ? blueprint.style : rec.style,
      typography: blueprint.overriddenSteps.includes('typography') ? blueprint.typography : rec.typography,
      overriddenSteps: markStep(blueprint.overriddenSteps, 'goal'),
    });
  };

  const toggleTasteRule = (rule: TasteRule) => {
    if (rule.source === 'built_in') return;
    const prevSkipped = blueprint.taste.skippedRuleIds;
    const nextSkipped = prevSkipped.includes(rule.id)
      ? prevSkipped.filter((id) => id !== rule.id)
      : [...prevSkipped, rule.id];
    const sourceRules = tasteRules.length > 0 ? tasteRules : blueprint.taste.rules.map((r) => ({
      ...r,
      dimension: r.dimension === 'desktop' ? 'html_ui' : r.dimension,
      enabled: true,
      updatedAt: '',
    }));
    updateBlueprint({ taste: buildTasteSnapshot(sourceRules, nextSkipped) }, 'taste');
  };

  return (
    <section
      aria-label="全局设计蓝图"
      className="shrink-0 border-b border-slate-200 bg-slate-50/80 text-xs"
    >
      {/* 单行折叠摘要条 */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 py-1.5 flex items-center justify-between gap-3 text-left hover:bg-slate-100/80 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0 text-[11px] text-slate-700">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-900 shrink-0">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600" />
            <span>全局蓝图</span>
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="truncate">{presetMeta.label}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-mono text-[10.5px] text-slate-600">{blueprint.layout.mode}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span>{styleLabel}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span>字号：{scaleLabel}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums">Taste {blueprint.taste.appliedRuleIds.length} 条</span>
          {allWarnings.length > 0 && (
            <span className="inline-flex items-center gap-0.5 text-amber-700 tabular-nums">
              <AlertTriangle className="w-3 h-3" />
              {allWarnings.length} 项提醒
            </span>
          )}
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-blue-700 shrink-0">
          <span>{expanded ? '收起' : '展开调整'}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </span>
      </button>

      {/* 展开后的 7 步紧凑调整区 */}
      {expanded && (
        <div className="border-t border-slate-200 bg-white px-4 py-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1 border-b border-slate-100 pb-2" role="tablist" aria-label="蓝图步骤">
            {STEP_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-2 py-1 rounded-md text-[11px] whitespace-nowrap transition-colors ${
                    active ? 'bg-slate-900 text-white font-medium' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {activeTab === 'goal' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500">目标角色</span>
                <select
                  value={blueprint.goal.audience}
                  onChange={(e) => applyAudienceDecision(e.target.value as GoalAudience, blueprint.goal.decision)}
                  className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800"
                >
                  {AUDIENCE_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500">决策类型</span>
                <select
                  value={blueprint.goal.decision}
                  onChange={(e) => applyAudienceDecision(blueprint.goal.audience, e.target.value as GoalDecisionKind)}
                  className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800"
                >
                  {DECISION_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500">范围提示（不写死日期）</span>
                <input
                  type="text"
                  value={blueprint.goal.scopeHint}
                  placeholder="例：当前班次 / 近 7 天"
                  onChange={(e) =>
                    updateBlueprint({ goal: { ...blueprint.goal, scopeHint: e.target.value.slice(0, 80) } }, 'goal')
                  }
                  className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800"
                />
              </label>
            </div>
          )}

          {activeTab === 'content' && (
            <div className="space-y-1.5">
              {blueprint.themes.length === 0 ? (
                <p className="text-[11px] text-slate-500">完成首次需求规划与试读后，这里会按业务主题展示对齐分组与组件数量。</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {blueprint.themes.map((theme) => (
                    <div key={theme.id} className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900">{theme.title}</span>
                        <span className="text-[10.5px] font-mono tabular-nums text-slate-500">
                          {theme.alignmentIds.length} 项
                        </span>
                      </div>
                      {theme.note && <div className="text-[11px] text-slate-500 truncate">{theme.note}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'layout' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {LAYOUT_MODE_OPTIONS.map((m) => {
                  const active = blueprint.layout.mode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        updateBlueprint(
                          {
                            layout: {
                              ...blueprint.layout,
                              mode: m.id,
                              allowReorderWithinStage: m.id !== 'preset',
                              allowSpanResize: m.id !== 'preset',
                            },
                          },
                          'layout',
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-md border text-left transition-colors ${
                        active ? 'border-blue-500 bg-blue-50 text-blue-900' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-medium text-[11.5px]">{m.label}</div>
                      <div className="text-[10.5px] text-slate-500">{m.desc}</div>
                    </button>
                  );
                })}
                <span className="text-[10.5px] text-slate-400">安全边界：仅限 12 列栅格，不采用模型自由 HTML</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(Object.keys(LAYOUT_PRESETS) as LayoutPresetId[]).map((pid) => {
                  const meta = LAYOUT_PRESETS[pid];
                  const active = blueprint.layout.presetId === pid;
                  return (
                    <button
                      key={pid}
                      type="button"
                      aria-pressed={active}
                      title={meta.description}
                      onClick={() =>
                        updateBlueprint(
                          { layout: { ...blueprint.layout, presetId: pid, allowedSpans: [...meta.allowedSpans] } },
                          'layout',
                        )
                      }
                      className={`px-2 py-1 rounded border text-[11px] ${
                        active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'style' && (
            <div className="flex flex-wrap items-center gap-4 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500">风格</span>
                {STYLE_PRESET_OPTIONS.map((o) => {
                  const active = blueprint.style.preset === o.id;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateBlueprint({ style: { ...blueprint.style, preset: o.id } }, 'style')}
                      className={`px-2 py-1 rounded border ${
                        active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">强调色（红色仅留给异常）</span>
                {ACCENT_OPTIONS.map((a) => {
                  const active = blueprint.style.accent === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateBlueprint({ style: { ...blueprint.style, accent: a.id } }, 'style')}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded border ${
                        active ? 'border-slate-900 bg-slate-100 text-slate-900 font-medium' : 'border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      <span className={`w-2.5 h-2.5 rounded-sm ${a.swatch}`} aria-hidden="true" />
                      {a.label}
                    </button>
                  );
                })}
              </div>
              <label className="inline-flex items-center gap-1 text-slate-700">
                <input
                  type="checkbox"
                  checked={blueprint.style.inlineDataBars}
                  onChange={(e) =>
                    updateBlueprint({ style: { ...blueprint.style, inlineDataBars: e.target.checked } }, 'style')
                  }
                />
                表内微条
              </label>
              <label className="inline-flex items-center gap-1 text-slate-700">
                <input
                  type="checkbox"
                  checked={blueprint.style.showSparklines}
                  onChange={(e) =>
                    updateBlueprint({ style: { ...blueprint.style, showSparklines: e.target.checked } }, 'style')
                  }
                />
                KPI 迷你趋势
              </label>
            </div>
          )}

          {activeTab === 'typography' && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-[11px]">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">字号档位</span>
                  {SCALE_OPTIONS.map((s) => {
                    const active = blueprint.typography.scale === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          updateBlueprint({ typography: { ...blueprint.typography, scale: s.id } }, 'typography')
                        }
                        className={`px-2 py-1 rounded border ${
                          active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">密度</span>
                  {DENSITY_OPTIONS.map((d) => {
                    const active = blueprint.typography.density === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          updateBlueprint({ typography: { ...blueprint.typography, density: d.id } }, 'typography')
                        }
                        className={`px-2 py-1 rounded border ${
                          active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        {d.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <span className="font-mono tabular-nums text-slate-500">
                元信息 {activeScaleTokens.meta} · 正文 {activeScaleTokens.body} · 标题 {activeScaleTokens.cardTitle} · KPI {activeScaleTokens.kpiValue}px
              </span>
            </div>
          )}

          {activeTab === 'taste' && (
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {tasteRules.length === 0 ? (
                <p className="text-[11px] text-slate-500">当前未读取到已启用的 Taste 规范。</p>
              ) : (
                tasteRules.map((rule) => {
                  const locked = rule.source === 'built_in';
                  const skipped = !locked && blueprint.taste.skippedRuleIds.includes(rule.id);
                  return (
                    <label
                      key={rule.id}
                      className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                        skipped ? 'border-slate-200 bg-slate-50 text-slate-400' : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!skipped}
                        disabled={locked}
                        onChange={() => toggleTasteRule(rule)}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-slate-500">{rule.dimension}</span>
                          <span className="text-slate-800">{rule.rule}</span>
                          {locked && (
                            <span title="内置关键规则不可跳过" className="inline-flex items-center gap-0.5 text-[10px] text-slate-500 shrink-0">
                              <Lock className="w-2.5 h-2.5" />
                              内置锁定
                            </span>
                          )}
                        </div>
                        {rule.antiPatterns.length > 0 && (
                          <div className="text-[10.5px] text-slate-500">反模式：{rule.antiPatterns.join('；')}</div>
                        )}
                      </div>
                    </label>
                  );
                })
              )}
            </div>
          )}

          {activeTab === 'review' && (
            <div className="space-y-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-3 text-slate-700">
                <span>骨架：{presetMeta.label}（{blueprint.layout.mode}）</span>
                <span>风格：{styleLabel}</span>
                <span>字号 / 密度：{scaleLabel} / {blueprint.typography.density === 'dense' ? '紧凑' : '舒适'}</span>
                <span className="tabular-nums">已调整环节：{blueprint.overriddenSteps.length}</span>
              </div>
              {structural.blockers.length > 0 && (
                <div className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-red-800">
                  阻塞：{structural.blockers.join('；')}
                </div>
              )}
              {allWarnings.length > 0 ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-900">
                  提醒：{allWarnings.join('；')}
                </div>
              ) : (
                <div className="text-emerald-700">蓝图结构与 Taste 规范校验通过。</div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
