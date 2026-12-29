import { TokenPolicyFields } from '../TokenPolicyFields';
import {PlanSettings} from './EvaluationPlan';
/**
 * 对照实验的配置区：直接嵌在会话开头（没有弹窗），和单栏会话的"开始页"一致。
 *
 * 交互：先单选"要对比什么"（一次只改一项），再在该变量下分别选 A、B 的取值；
 * A、B 的初始值都来自全局设置，两侧都可以改。其余一切（附件、上下文规则、其余设置）两侧相同。
 * 底部输入框的发送即"运行实验"，所以这里只负责配置，不放运行按钮。
 */
import { useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import {
  normalizeRoutingStrategy,
  ROUTING_STRATEGY_LABEL,
  type CompareVariantValue,
  type GatewaySettings,
  type PiRuntimeStatus,
  type ProviderStatus,
  type RoutingStrategy,
  type ThinkingSetting,
} from '../../shared/types';
import {
  describeExperiment,
  draftToSpec,
  EXPERIMENT_VARIABLES,
  experimentWarnings,
  DEFAULT_RUN_OPTIONS,
  makeDraft,
  validateExperiment,
  type ExperimentDraft,
} from '../../shared/experiment';
import { TierEditor } from '../UnifiedSettingsModal';

const TIPS_KEY = 'agentpod_compare_tips_collapsed_v1';

const THINKING_OPTIONS: Array<{ id: ThinkingSetting; label: string }> = [
  { id: 'default', label: '按档位默认' },
  { id: 'off', label: '关闭' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'max', label: '最高' },
];

/** 读取"提示条是否已收起"：只记这一项，不记实验配置 */
function loadTipsCollapsed(): boolean {
  try {
    return localStorage.getItem(TIPS_KEY) === '1';
  } catch {
    return false;
  }
}

function SideShell({ side, children }: { side: 'a' | 'b'; children: React.ReactNode }) {
  const a = side === 'a';
  return (
    <div className={`rounded-lg border bg-white p-3.5 space-y-3 min-w-0 ${a ? 'border-blue-200' : 'border-indigo-200'}`}>
      <span
        className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold border ${
          a ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-indigo-50 text-indigo-700 border-indigo-200'
        }`}
      >
        组合 {a ? 'A' : 'B'}
      </span>
      {children}
    </div>
  );
}

function RadioRow({
  name,
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2 text-xs ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
      <input type="radio" name={name} className="mt-0.5" checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        <span className="text-slate-800 font-medium">{label}</span>
        {hint && <span className="text-slate-500">　{hint}</span>}
      </span>
    </label>
  );
}

/** 某一侧在所选变量下的取值编辑器 */
function VariantEditor({
  side,
  value,
  baseSettings,
  onChange,
  providers,
  onJumpToKeys,
  disabled,
}: {
  side: 'a' | 'b';
  value: CompareVariantValue;
  baseSettings: GatewaySettings;
  onChange: (next: CompareVariantValue) => void;
  providers: ProviderStatus[];
  onJumpToKeys: () => void;
  disabled?: boolean;
}) {
  const name = `${side}-${value.variable}`;
  switch (value.variable) {
    case 'model':
      return (
        <div className="space-y-3">
          <TierEditor
            title="轻量档模型"
            subtitle="日常问答与路由"
            tierKind="small"
            value={value.lightweight}
            providers={providers}
            hideThinking
            onJumpToKeys={onJumpToKeys}
            onChange={(next) => onChange({ ...value, lightweight: next })}
          />
          <TierEditor
            title="重推理档模型"
            subtitle="复杂任务与升级接管"
            tierKind="large"
            value={value.escalation}
            providers={providers}
            hideThinking
            onJumpToKeys={onJumpToKeys}
            onChange={(next) => onChange({ ...value, escalation: next })}
          />
          <p className="text-[11px] text-slate-500">思考强度两侧都沿用全局设置，不在这里改（要对比思考强度请选「思考强度」）。</p>
        </div>
      );
    case 'thinking':
      return (
        <div className="space-y-2.5 text-xs">
          {(['lightweight', 'escalation'] as const).map((tier) => (
            <label key={tier} className="flex items-center justify-between gap-3">
              <span className="text-slate-700">{tier === 'lightweight' ? '轻量档' : '重推理档'}</span>
              <select
                disabled={disabled}
                value={value[tier]}
                onChange={(e) => onChange({ ...value, [tier]: e.target.value as ThinkingSetting })}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
              >
                {THINKING_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <p className="text-[11px] text-slate-500">模型不支持的强度会被网关自动调整，实际生效值以运行结果为准。</p>
        </div>
      );
    case 'skill':
      return (
        <div className="space-y-2">
          <RadioRow name={name} disabled={disabled} checked={!value.disableSkillInstructions} onChange={() => onChange({ ...value, disableSkillInstructions: false })} label="默认" hint="命中技能时注入它的指令" />
          <RadioRow name={name} disabled={disabled} checked={value.disableSkillInstructions} onChange={() => onChange({ ...value, disableSkillInstructions: true })} label="不注入技能指令" hint="路由与工具集不变，只是模型看不到技能指令" />
        </div>
      );
    case 'dag':
      return (
        <div className="space-y-2">
          <RadioRow name={name} disabled={disabled} checked={!value.disableDag} onChange={() => onChange({ ...value, disableDag: false })} label="默认" hint="命中 DAG 时走状态机" />
          <RadioRow name={name} disabled={disabled} checked={value.disableDag} onChange={() => onChange({ ...value, disableDag: true })} label="不走 DAG" hint="回到常规工作流" />
        </div>
      );
    case 'prompt_order':
      return (
        <div className="space-y-2">
          <RadioRow name={name} disabled={disabled} checked={value.order === 'task_first'} onChange={() => onChange({ ...value, order: 'task_first' })} label="任务说明在前" hint="现有顺序：主线、任务和格式，最后是本章原文" />
          <RadioRow name={name} disabled={disabled} checked={value.order === 'shared_first'} onChange={() => onChange({ ...value, order: 'shared_first' })} label="共用材料在前" hint="主线、目录、前章要点、本章原文，最后是任务和格式" />
        </div>
      );
    case 'writing_flow':
      return (
        <div className="space-y-2">
          <RadioRow name={name} disabled={disabled} checked={value.flow === 'default'} onChange={() => onChange({ ...value, flow: 'default' })} label="原写作流程" hint="现有的分章写作与审核" />
          <RadioRow name={name} disabled={disabled} checked={value.flow === 'small'} onChange={() => onChange({ ...value, flow: 'small' })} label="小模型写作流程" hint="评测中：合计与判断由代码算好，只改有问题的句子，图示和定稿逐项核对" />
        </div>
      );
    case 'split_analysis':
      return (
        <div className="space-y-2">
          <RadioRow name={name} disabled={disabled} checked={!value.splitAnalysis} onChange={() => onChange({ ...value, splitAnalysis: false })} label="边取数边分析" hint="原流程：查询结果直接进入同一段对话" />
          <RadioRow name={name} disabled={disabled} checked={value.splitAnalysis} onChange={() => onChange({ ...value, splitAnalysis: true })} label="先取数检查，再分析" hint="分析只看检查过的材料，并核对数字出处" />
        </div>
      );
    case 'routing': {
      const hasOverride = Boolean(value.lightweight || value.escalation);
      return (
        <div className="space-y-2.5">
          <div className="space-y-2">
            {(
              [
                { id: 'auto', hint: '三阶段自动：极简问题 Direct 直答，其余直转 Native / Pi' },
                { id: 'direct_plus', hint: 'Direct 输出确认语后带上下文转 Native / Pi（极简短问题直答）' },
                { id: 'pi', hint: '跳过 Direct 与 Native，直接由 Pi 处理全部问题' },
              ] as Array<{ id: RoutingStrategy; hint: string }>
            ).map((opt) => (
              <RadioRow
                key={opt.id}
                name={name}
                disabled={disabled}
                checked={normalizeRoutingStrategy(value.strategy) === opt.id}
                onChange={() => onChange({ ...value, strategy: opt.id })}
                label={ROUTING_STRATEGY_LABEL[opt.id]}
                hint={opt.hint}
              />
            ))}
          </div>
          <details className="rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-xs" open={hasOverride}>
            <summary className="cursor-pointer select-none font-medium text-slate-700">
              单独指定本侧模型（可选，不锁死）
            </summary>
            <div className="mt-2.5 space-y-2.5">
              <TierEditor
                title="轻量档模型"
                subtitle="Direct / Native 常规步使用"
                tierKind="small"
                value={value.lightweight ?? baseSettings.lightweight}
                providers={providers}
                onJumpToKeys={onJumpToKeys}
                onChange={(next) => onChange({ ...value, lightweight: next })}
              />
              <TierEditor
                title="重推理档模型"
                subtitle="Pi / 升级接管使用"
                tierKind="large"
                value={value.escalation ?? baseSettings.escalation}
                providers={providers}
                onJumpToKeys={onJumpToKeys}
                onChange={(next) => onChange({ ...value, escalation: next })}
              />
              {hasOverride && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ variable: 'routing', strategy: value.strategy })}
                  className="text-[11px] text-slate-500 hover:text-slate-800 underline"
                >
                  恢复沿用全局模型
                </button>
              )}
            </div>
          </details>
        </div>
      );
    }
    case 'prompt':
      return (
        <div className="space-y-1.5">
          <textarea
            disabled={disabled}
            value={value.addition}
            onChange={(e) => onChange({ ...value, addition: e.target.value })}
            rows={3}
            placeholder="接在你的提示末尾的内容，如：请按架构师视角，重点写数据源、接口与脏数据风险。留空表示不追加。"
            className="w-full resize-y rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
          />
        </div>
      );
    case 'whole':
      return (
        <div className="space-y-3">
          <TierEditor title="轻量档模型" subtitle="含思考强度" tierKind="small" value={value.settings.lightweight} providers={providers} onJumpToKeys={onJumpToKeys} onChange={(next) => onChange({ ...value, settings: { ...value.settings, lightweight: next } })} />
          <TierEditor title="重推理档模型" subtitle="含思考强度" tierKind="large" value={value.settings.escalation} providers={providers} onJumpToKeys={onJumpToKeys} onChange={(next) => onChange({ ...value, settings: { ...value.settings, escalation: next } })} />
          <label className="block space-y-1 text-xs">
            <span className="text-slate-700 font-medium">路由策略</span>
            <select
              disabled={disabled}
              value={normalizeRoutingStrategy(value.settings.routingStrategy)}
              onChange={(e) => onChange({ ...value, settings: { ...value.settings, routingStrategy: e.target.value as RoutingStrategy } })}
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
            >
              {(Object.keys(ROUTING_STRATEGY_LABEL) as RoutingStrategy[]).map((s) => (
                <option key={s} value={s}>{ROUTING_STRATEGY_LABEL[s]}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" disabled={disabled} checked={Boolean(value.settings.disableSkillInstructions)} onChange={(e) => onChange({ ...value, settings: { ...value.settings, disableSkillInstructions: e.target.checked || undefined } })} />
            不注入技能指令
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" disabled={disabled} checked={Boolean(value.settings.disableDag)} onChange={(e) => onChange({ ...value, settings: { ...value.settings, disableDag: e.target.checked || undefined } })} />
            不走 DAG
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" disabled={disabled} checked={Boolean(value.settings.splitAnalysis)} onChange={(e) => onChange({ ...value, settings: { ...value.settings, splitAnalysis: e.target.checked || undefined } })} />
            取数与分析分段
          </label>
          <textarea
            disabled={disabled}
            value={value.addition}
            onChange={(e) => onChange({ ...value, addition: e.target.value })}
            rows={2}
            placeholder="提示末尾追加内容（可选）"
            className="w-full resize-y rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900"
          />
        </div>
      );
  }
}

export function ExperimentSetup({
  draft,
  onChange,
  settings,
  providers,
  piStatus,
  onJumpToKeys,
  disabled,
  drawer,
}: {
  draft: ExperimentDraft;
  onChange: (next: ExperimentDraft) => void;
  /** 当前全局设置：A、B 的默认值与"保持不变的部分"都取自它 */
  settings: GatewaySettings;
  providers: ProviderStatus[];
  /** 服务端 Pi 运行环境只读状态（用于提示降级风险） */
  piStatus?: PiRuntimeStatus | null;
  onJumpToKeys: () => void;
  disabled?: boolean;
  /** 作为输入框上方的轻量「调整 A/B 变量」折叠区渲染 */
  drawer?: boolean;
}) {
  const run = draft.run ?? DEFAULT_RUN_OPTIONS;
  const [tipsCollapsed, setTipsCollapsed] = useState(loadTipsCollapsed);
  const spec = draftToSpec(draft, settings);
  const check = validateExperiment(spec);
  const warnings = experimentWarnings(spec, piStatus?.available);

  const setTips = (collapsed: boolean) => {
    setTipsCollapsed(collapsed);
    try {
      localStorage.setItem(TIPS_KEY, collapsed ? '1' : '0');
    } catch {
      // 存储不可用时只在本次生效
    }
  };

  const body = (
    <div className="space-y-4">
      {/* 用途提示：可收起，只记住收起状态 */}
      {tipsCollapsed ? (
        <button type="button" onClick={() => setTips(false)} className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800">
          <Info className="w-3 h-3" strokeWidth={1.5} />
          这是什么？
        </button>
      ) : (
        <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-sky-950 leading-relaxed">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="font-semibold">受控对照实验</div>
              <ul className="list-disc pl-4 space-y-0.5">
                <li>一次只改一项：选好要对比的变量，A、B 在它上面取不同的值，其余完全相同（附件、上下文规则、工具结果共用）。</li>
                <li>对照实验里的写入类操作（保存记忆、安装或修改技能与 DAG、提交 Soul 提案）会被拦截，不会保存；被拦下的动作会记在实验卡里，想保留请回普通会话重做。</li>
                <li>每个实验只跑一轮；跑完可以请评审模型核实输出与过程，并给出基于实测值的建议。</li>
                <li>评审只核实过程日志里的内部证据，不联网查证外部事实；一次对照只是一个样本，不宜据此直接改全局配置。</li>
              </ul>
            </div>
            <button type="button" onClick={() => setTips(true)} className="shrink-0 text-sky-700 hover:text-sky-900">
              收起
            </button>
          </div>
        </div>
      )}

      {/* ① 要对比什么 */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-slate-700">① 要对比什么？（单选，一次只改一项）</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {EXPERIMENT_VARIABLES.map((v) => (
            <button
              key={v.id}
              type="button"
              disabled={disabled}
              onClick={() => v.id !== draft.variable && onChange({...makeDraft(v.id, settings, draft.run),evaluation:draft.evaluation})}
              className={`text-left rounded-lg border px-3 py-2 transition-colors ${
                draft.variable === v.id ? 'border-blue-400 bg-blue-50/70 ring-1 ring-blue-300' : 'border-slate-200 bg-white hover:border-slate-300'
              } ${disabled ? 'opacity-60' : ''}`}
            >
              <div className="text-xs font-semibold text-slate-900">{v.label}</div>
              <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">{v.question}</div>
            </button>
          ))}
        </div>
        {draft.variable === 'whole' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
            <span>整体配置会同时改多项，结果无法归因到某一个因素，只适合整体选型；要知道哪一项起作用，请拆成单变量。</span>
          </div>
        )}
      </div>

      {/* ② A、B 各取什么值 */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-slate-700">② A、B 各取什么值？（初始都是全局设置，两侧都可以改）</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <SideShell side="a">
            <VariantEditor side="a" value={draft.a} baseSettings={settings} disabled={disabled} providers={providers} onJumpToKeys={onJumpToKeys} onChange={(a) => onChange({ ...draft, a })} />
          </SideShell>
          <SideShell side="b">
            <VariantEditor side="b" value={draft.b} baseSettings={settings} disabled={disabled} providers={providers} onJumpToKeys={onJumpToKeys} onChange={(b) => onChange({ ...draft, b })} />
          </SideShell>
        </div>
        {warnings.map((w) => (
          <div key={w} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900" role="note">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
            <span>{w}</span>
          </div>
        ))}
      </div>

      <details className="text-xs space-y-3 border border-violet-200 rounded-lg p-3">
        <summary className="cursor-pointer font-semibold text-violet-900">评测 Agent · {draft.evaluation?.mode==='off'?'已关闭':draft.evaluation?.mode==='manual'?'手动制定':draft.evaluation?.template?'固定模板':'并行推荐，确认后评分'}</summary>
        <fieldset disabled={disabled} className="space-y-2">
         <PlanSettings value={draft.evaluation} change={evaluation=>onChange({...draft,evaluation})}/>
         {(!draft.evaluation?.mode||draft.evaluation.mode==='auto'||draft.evaluation.mode==='manual')&&
         <TierEditor title="规划模型" subtitle="仅用于制定评测标准，建议与参评模型错开资源。" tierKind="large" providers={providers} value={draft.evaluation?.endpoint??settings.lightweight} onChange={endpoint=>onChange({...draft,evaluation:{...draft.evaluation,endpoint}})} onJumpToKeys={onJumpToKeys}/>}
        </fieldset>
      </details>
      {/* 运行方式：同时/串行、工具结果是否共用。两项默认都关（同时运行、共用） */}
      <fieldset className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-700 space-y-2" disabled={disabled}>
        <legend className="px-1 font-medium text-slate-800">运行方式</legend>
        <TokenPolicyFields value={run.tokenPolicy} change={tokenPolicy => onChange({ ...draft, run: { ...run, tokenPolicy } })} />
        <p>两侧独立计量，使用相同预算策略。部署方设置的硬上限优先。</p>
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={run.serial}
            onChange={(e) => onChange({ ...draft, run: { ...run, serial: e.target.checked } })}
          />
          <span>
            <span className="font-medium">串行运行（用于测耗时）</span>
            <span className="block text-slate-500">
              A、B 依次运行，先后随机，并记入实验卡和评审报告。避免同时运行时互相抢占本地模型、一起撞云端限流，耗时对比更可信；代价是总等待时间约翻倍。
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={!run.shareToolResults}
            onChange={(e) => onChange({ ...draft, run: { ...run, shareToolResults: !e.target.checked } })}
          />
          <span>
            <span className="font-medium">关闭工具结果共用</span>
            <span className="block text-slate-500">默认两侧相同输入的联网检索、长文写作的通读与大纲等步骤只执行一次并共用，保证两侧看到同样的证据。</span>
          </span>
        </label>
        {!run.shareToolResults && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900" role="note" data-testid="no-share-warning">
            已关闭共用：两侧会各自真实执行联网检索等步骤，耗时和 Token 更接近各自的真实成本；但两侧检索到的内容可能不同，差异不再只来自所选变量，评审和建议会据此降低归因强度。
          </div>
        )}
      </fieldset>

      {/* 保持不变的部分 */}
      <details className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <summary className="cursor-pointer select-none font-medium text-slate-700">保持不变的部分（两侧相同）</summary>
        <ul className="mt-2 space-y-1 list-disc pl-5">
          <li>附件、上下文规则、历史：两侧相同（实验之间互不带历史）</li>
          <li>联网检索、长文抽取等工具结果：{run.shareToolResults ? '两侧输入相同时只执行一次并共用' : '本次已关闭共用，两侧各自执行'}</li>
          <li>轻量档：{settings.lightweight.provider} / {settings.lightweight.modelId}（思考 {settings.lightweight.thinking ?? 'default'}）</li>
          <li>重推理档：{settings.escalation.provider} / {settings.escalation.modelId}（思考 {settings.escalation.thinking ?? 'default'}）</li>
          <li>最大步数 {settings.maxSteps} · SQL 容错阈值 {settings.sqlErrorThreshold} · 自动升级 {settings.autoEscalate ? '开' : '关'}</li>
          <li>以上凡是被选作变量的项，以变量里的取值为准。</li>
        </ul>
      </details>

      {/* 实验摘要与校验 */}
      <div
        className={`rounded-lg border px-3 py-2 text-xs ${
          check.ok ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900' : 'border-slate-200 bg-slate-50 text-slate-600'
        }`}
      >
        <div className="font-medium">实验摘要</div>
        <div className="mt-0.5 break-words">{check.ok ? describeExperiment(spec) : check.error}</div>
        {check.ok && <div className="mt-1 text-[11px] opacity-80">在下方输入框里写好提示并发送，即开始运行这一轮实验。</div>}
      </div>
    </div>
  );

  if (drawer) {
    return body;
  }
  return (
    <div className="space-y-5 py-4 sm:py-8">
      <div className="space-y-2 max-w-3xl">
        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 font-display" style={{ textWrap: 'balance' }}>
          对照实验
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed">选一个变量，A、B 各取一个值，其余完全一致；在下方输入提示并发送即可运行。</p>
      </div>
      {body}
    </div>
  );
}
