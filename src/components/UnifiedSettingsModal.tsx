import { TokenPolicyFields } from './TokenPolicyFields';
import { tokenBuckets, tokenLabels } from '../shared/tokenUsage.ts';
import { executionLimits, type LimitKey } from '../shared/executionLimits.ts';
import { RoutingReportPanel } from './RoutingReportPanel';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Blocks,
  BookOpen,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Compass,
  Cpu,
  Database,
  DownloadCloud,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Globe,
  Info,
  KeyRound,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import {
  DEFAULT_GATEWAY_SETTINGS,
  desktopDesignEndpoint,
  DEFAULT_PI_CONFIG,
  normalizeRoutingStrategy,
  ROUTING_STRATEGY_LABEL,
  type CognitionSnapshotView,
  type ConflictPolicy,
  type DagNodeSpec,
  type DagWorkflowDefinition,
  type GatewaySettings,
  type KeyConnectionStatus,
  changeLightweightLocalModel,
  localAddressTier,
  type ModelEndpointConfig,
  type PiConfig,
  type PiRuntimeStatus,
  type ProviderId,
  type ProviderStatus,
  type RoutingStrategy,
  type RuntimeKeyId,
  type ThinkingEffort,
  type ThinkingSetting,
  type SkillDefinition,
  type SkillTemplate,
  type SkillTestResult,
  type SkillToolId,
  type ToolDefinition,
} from '../shared/types';
import { CognitionSettingsPanel } from './CognitionSettingsPanel';
import { GlossaryPanel } from './GlossaryPanel';
import { HeaderToast, type HeaderToastMessage } from './HeaderToast';
import { WorldSettingsPanel } from './WorldSettingsPanel';
import { AnalysisCatalogPanel } from './AnalysisCatalogPanel';
import type { DesktopProposals } from '../shared/desktopSuggestions';
import type { SuggestionPick } from './DesktopSuggestionPicker';
import { KnowledgeCandidates } from './KnowledgeCandidates';
import { MetricChecks } from './MetricChecks';
import { KnowledgePanel } from './KnowledgePanel';
import { WorkflowTemplatePanel } from './WorkflowTemplatePanel';
import {
  resolveSettingsRoute,
  type CapabilitiesSubTab,
  type ExecutionSubTab,
  type KnowledgeSubTab,
  type ModelsSubTab,
  type SettingsGroupTab,
  type SettingsModalTab,
} from '../shared/settingsTabs';

export type { SettingsModalTab };

/**
 * 模型网关下拉框可选的服务商：内置 Google Gemini + 密钥管理页支持的第三方服务商 + 本地模型。
 * Google Gemini 使用服务端 GEMINI_API_KEY；本地模型无需密钥；
 * 快速档与强推理档各有独立配置。
 */
const KEY_MANAGED_PROVIDERS: ProviderId[] = ['gemini', 'groq', 'nvidia', 'zhipu', 'deepseek', 'minimax', 'local'];

/**
 * 标题旁的提示图标：鼠标悬停或键盘聚焦时显示说明（纯 CSS，无额外依赖）。
 */
function TipIcon({
  children,
  align = 'left',
}: {
  children: React.ReactNode;
  align?: 'left' | 'center';
}) {
  const posClass =
    align === 'center'
      ? 'left-0 sm:left-1/2 sm:-translate-x-1/2 w-72'
      : 'left-0 w-80';
  return (
    <span className="relative inline-flex group align-middle normal-case tracking-normal font-normal">
      <button
        type="button"
        aria-label="查看说明"
        className="inline-flex text-slate-400 hover:text-blue-600 focus:text-blue-600 focus:outline-none"
      >
        <Info className="w-3.5 h-3.5" strokeWidth={1.5} />
      </button>
      <span
        role="tooltip"
        className={`pointer-events-none absolute ${posClass} top-full z-30 mt-1.5 hidden rounded-md border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-700 shadow-lg group-hover:block group-focus-within:block`}
      >
        {children}
      </span>
    </span>
  );
}

interface UnifiedSettingsModalProps {
  open: boolean;
  initialTab?: SettingsModalTab;
  /** settings 只保留模型、记忆和高级权限；assets 展示可做的分析、业务连接、技能和工作流 */
  surface?: 'settings' | 'assets';
  /** 资产中心首次打开的页面。旧链接仍按 initialTab 进入技能、工作流或接入管理。 */
  initialAssetSection?: 'analyses' | 'manage';
  onStartAnalysis?: (draft: string) => void;
  /** 选中一条分析建议，做成工作桌面 */
  onStartSuggestion?: (text: string, pick: SuggestionPick) => void;
  /** 让模型补充预设主题之外的分析 */
  onProposeAnalyses?: () => Promise<DesktopProposals>;
  /** 分析结论写成当前会话里的一条助手消息 */
  onPostAnalysisToChat?: (markdown: string) => void;
  /** page 为可返回的全页中心；modal 为设置弹窗 */
  presentation?: 'modal' | 'page';
  settings: GatewaySettings;
  providers: ProviderStatus[];
  keys: KeyConnectionStatus[];
  /** 服务端返回的 Pi 运行环境只读状态 */
  piStatus?: PiRuntimeStatus | null;
  dags: DagWorkflowDefinition[];
  conflictPolicy: ConflictPolicy;
  cognition: CognitionSnapshotView;
  skills: SkillDefinition[];
  templates: SkillTemplate[];
  tools: ToolDefinition[];
  onClose: () => void;
  onSaveSettings: (next: GatewaySettings) => void;
  onKeysUpdated: (providers: ProviderStatus[], keys: KeyConnectionStatus[]) => void;
  onChangeConflictPolicy: (policy: ConflictPolicy) => Promise<void>;
  onRefreshDags: () => Promise<void>;
  onRefreshCognition: (snapshot?: CognitionSnapshotView) => Promise<void>;
  onRefreshSkills: () => Promise<void>;
  onRefreshTools: () => Promise<void>;
  onHandoffToNewSession: (title: string, prompt: string) => void;
}

const TOOL_ICON_MAP: Record<SkillToolId, typeof Database> = {
  run_sql: Database,
  emit_report_ui: BarChart3,
  web_search: Globe,
  create_artifact: FileCode2,
  install_skill: Sparkles,
  import_skills_sh: DownloadCloud,
  update_skill: Sliders,
  create_dag: Workflow,
  update_dag: GitBranch,
  save_memory: Brain,
  propose_soul_update: ShieldCheck,
  world_list: Info,
  world_describe: Info,
  world_observe: Eye,
  world_poll: Wrench,
  world_query: Eye,
  record_gap: Info,
};

const THINKING_LABELS: Record<ThinkingEffort, string> = {
  off: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  max: '最高',
};

interface ThinkingInfo {
  known: boolean;
  supported: ThinkingEffort[];
  defaultLevel: ThinkingEffort;
  applied?: ThinkingEffort;
  clamped: boolean;
  willSend: boolean;
  note?: string;
}

const THINKING_ORDER: ThinkingEffort[] = ['off', 'low', 'medium', 'high', 'max'];

/** DAG 节点的思考强度下拉框；“默认”表示沿用模型位的设置 */
function DagThinkingSelect({ label, value, onChange }: {
  label: string;
  value?: ThinkingSetting;
  onChange: (value: ThinkingSetting | undefined) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange((e.target.value || undefined) as ThinkingSetting | undefined)}
      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
    >
      <option value="">{label}：默认</option>
      {THINKING_ORDER.map((level) => (
        <option key={level} value={level}>{label}：{THINKING_LABELS[level]}</option>
      ))}
    </select>
  );
}

/** 思考强度拖动条：支持等级与说明来自服务端 model-capabilities.json 对当前模型的声明 */
function ThinkingSelect({
  value,
  tier,
  onChange,
}: {
  value: ModelEndpointConfig;
  tier: 'lightweight' | 'escalation';
  onChange: (next: ModelEndpointConfig) => void;
}) {
  const [info, setInfo] = useState<ThinkingInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch('/api/gateway/thinking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: value, tier }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!cancelled) setInfo(d);
        })
        .catch(() => {
          if (!cancelled) setInfo(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value.provider, value.modelId, value.thinking, tier]);

  const known = Boolean(info?.known);
  const supported = known
    ? THINKING_ORDER.filter((l) => (info?.supported ?? []).includes(l))
    : [];
  const isDefault = !value.thinking || value.thinking === 'default';
  const currentLevel: ThinkingEffort | undefined =
    known && supported.length > 0
      ? !isDefault && supported.includes(value.thinking as ThinkingEffort)
        ? (value.thinking as ThinkingEffort)
        : info?.applied && supported.includes(info.applied)
          ? info.applied
          : supported[0]
      : undefined;

  const sliderIndex =
    currentLevel && supported.length > 0 ? Math.max(0, supported.indexOf(currentLevel)) : 0;
  const canSlide = known && supported.length > 1;

  const readout = !info
    ? '读取中…'
    : !known
      ? '由模型决定'
      : currentLevel
        ? isDefault
          ? `默认 · ${THINKING_LABELS[currentLevel]}`
          : THINKING_LABELS[currentLevel]
        : '默认';

  return (
    <div>
      <div className="flex items-center justify-between text-xs mb-1 gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 whitespace-nowrap">
          <span>思考强度</span>
          <TipIcon align="center">
            {!info ? (
              <p>正在查询当前模型支持的思考强度等级…</p>
            ) : !known ? (
              <p>未收录该模型的思考参数，将由模型自行决定。</p>
            ) : (
              <div className="space-y-1">
                <p>
                  默认档位：{THINKING_LABELS[info.defaultLevel]}
                  {info.willSend ? '' : '（默认不下发额外思考参数）'}
                </p>
                <p>支持调节：{supported.map((l) => THINKING_LABELS[l]).join(' / ')}</p>
                {info.clamped && info.applied && (
                  <p className="text-amber-700">
                    当前设置将按「{THINKING_LABELS[info.applied]}」发送。
                  </p>
                )}
                {info.note && <p className="text-slate-500">{info.note}</p>}
              </div>
            )}
          </TipIcon>
        </span>

        <span className="inline-flex items-center gap-2 shrink-0 whitespace-nowrap">
          {known && !isDefault && supported.length > 1 && (
            <button
              type="button"
              onClick={() => onChange({ ...value, thinking: 'default' })}
              className="text-[11px] font-medium text-blue-600 hover:underline"
            >
              恢复默认
            </button>
          )}
          <span
            className={`font-mono tabular-nums font-semibold ${
              known ? 'text-slate-900' : 'text-slate-400 font-normal'
            }`}
          >
            {readout}
          </span>
        </span>
      </div>

      <div className="h-[34px] flex items-center">
        <input
          type="range"
          min={0}
          max={canSlide ? supported.length - 1 : 1}
          step={1}
          disabled={!canSlide}
          value={canSlide ? sliderIndex : known ? 1 : 0}
          onChange={(e) => {
            const nextLevel = supported[Number(e.target.value)];
            if (nextLevel) onChange({ ...value, thinking: nextLevel });
          }}
          aria-label="思考强度"
          className="w-full accent-blue-600 disabled:opacity-40 disabled:cursor-not-allowed"
        />
      </div>
    </div>
  );
}

export function TierEditor({
  title,
  subtitle,
  tierKind,
  value,
  providers,
  onChange,
  onJumpToKeys,
  onQuickSaveKey,
  hideThinking = false,
  headerAction,
}: {
  title: string;
  subtitle: string;
  tierKind: 'small' | 'large';
  value: ModelEndpointConfig;
  providers: ProviderStatus[];
  onChange: (next: ModelEndpointConfig) => void;
  onJumpToKeys?: () => void;
  /** 设置弹窗内支持就地保存缺失密钥，避免跳转离开 */
  onQuickSaveKey?: (keyId: RuntimeKeyId, rawKey: string) => Promise<boolean>;
  /** 对照实验里"换模型"时思考强度沿用全局，不在这里改，隐藏以免误导 */
  hideThinking?: boolean;
  /** 可选：卡片右上角辅助操作（如「恢复跟随复杂任务模型」） */
  headerAction?: React.ReactNode;
}) {
  const [inlineKeyOpen, setInlineKeyOpen] = useState(false);
  const [inlineKeyValue, setInlineKeyValue] = useState('');
  const [inlineKeyVisible, setInlineKeyVisible] = useState(false);
  const [inlineKeyBusy, setInlineKeyBusy] = useState(false);

  const selectedProvider = providers.find((p) => p.provider === value.provider);
  const lightweightLocal = tierKind === 'small' && value.provider === 'local';
  const addressTier = lightweightLocal
    ? localAddressTier('lightweight', value.modelId)
    : tierKind === 'small' ? 'lightweight' : 'escalation';
  const tierDefaultUrl = selectedProvider?.defaultBaseUrls?.[addressTier] ?? selectedProvider?.defaultBaseUrl;
  const handleModelChange = (modelId: string) => {
    onChange(lightweightLocal
      ? changeLightweightLocalModel(value, modelId, selectedProvider?.defaultBaseUrls)
      : { ...value, modelId, label: modelId });
  };
  const suggestedModels =
    tierKind === 'small'
      ? selectedProvider?.suggestedSmallModels || []
      : selectedProvider?.suggestedLargeModels || [];

  useEffect(() => {
    setInlineKeyOpen(false);
    setInlineKeyValue('');
  }, [value.provider]);

  const handleProviderChange = (providerId: ProviderId) => {
    const meta = providers.find((p) => p.provider === providerId);
    const defaultModel =
      tierKind === 'small'
        ? meta?.suggestedSmallModels[0] || ''
        : meta?.suggestedLargeModels[0] || '';
    onChange({
      provider: providerId,
      modelId: defaultModel,
      baseUrl:
        providerId === 'local' || providerId === 'custom'
          ? (tierKind === 'small' ? meta?.defaultBaseUrls?.lightweight : meta?.defaultBaseUrls?.escalation) ||
            meta?.defaultBaseUrl ||
            ''
          : undefined,
      label: defaultModel,
    });
  };

  const canInlineSaveKey =
    Boolean(onQuickSaveKey) &&
    selectedProvider !== undefined &&
    !selectedProvider.configured &&
    selectedProvider.requiresKey &&
    selectedProvider.provider !== 'gemini' &&
    selectedProvider.provider !== 'custom';

  const handleInlineKeySubmit = async () => {
    if (!onQuickSaveKey || !selectedProvider?.envVarName || !inlineKeyValue.trim()) return;
    setInlineKeyBusy(true);
    try {
      const ok = await onQuickSaveKey(selectedProvider.envVarName as RuntimeKeyId, inlineKeyValue.trim());
      if (ok) {
        setInlineKeyValue('');
        setInlineKeyOpen(false);
      }
    } finally {
      setInlineKeyBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 p-4 space-y-3 bg-white">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        </div>

        <div className="flex items-center gap-3 shrink-0 whitespace-nowrap">
          {headerAction}
          {selectedProvider && (
            <div className="flex items-center gap-1.5 text-xs">
              {selectedProvider.configured ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                  <span className="text-emerald-700 font-medium">
                    {selectedProvider.provider === 'local' ? '本地端点模式' : '密钥已就绪'}
                  </span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600" strokeWidth={1.5} />
                  <span className="text-amber-700 font-medium">
                    需配置 {selectedProvider.envVarName}
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className={value.provider === 'gemini' ? 'sm:col-span-2' : ''}>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            模型服务商 / 协议类型
          </label>
          <select
            value={value.provider}
            onChange={(e) => handleProviderChange(e.target.value as ProviderId)}
            className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          >
            {providers
              .filter((p) => KEY_MANAGED_PROVIDERS.includes(p.provider))
              .map((p) => (
                <option key={p.provider} value={p.provider}>
                  {p.label}
                </option>
              ))}
            {!KEY_MANAGED_PROVIDERS.includes(value.provider) && (
              <option value={value.provider} disabled>
                {(selectedProvider?.label ?? '服务商已移除') + '（当前，已不可再选）'}
              </option>
            )}
          </select>
        </div>

        {value.provider !== 'gemini' && (
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              OpenAI 兼容接口 Base URL
            </label>
            <input
              type="text"
              value={value.baseUrl ?? tierDefaultUrl ?? ''}
              onChange={(e) => onChange({ ...value, baseUrl: e.target.value })}
              placeholder={tierDefaultUrl}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>
        )}

        <div className={hideThinking ? 'sm:col-span-2' : ''}>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            模型 ID
          </label>
          <input
            type="text"
            value={value.modelId}
            onChange={(e) => handleModelChange(e.target.value)}
            placeholder="输入或点击下方推荐模型"
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />
        </div>

        {!hideThinking && (
          <ThinkingSelect
            value={value}
            tier={tierKind === 'small' ? 'lightweight' : 'escalation'}
            onChange={onChange}
          />
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            上下文窗口（Token，可不填）
          </label>
          <input
            type="number"
            min={0}
            value={value.contextWindow ?? ''}
            onChange={(e) => onChange({ ...value, contextWindow: Number(e.target.value) > 0 ? Math.floor(Number(e.target.value)) : undefined })}
            placeholder="本地服务会尝试自动读取"
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />
        </div>
      </div>

      {suggestedModels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-500 mr-1">推荐模型:</span>
          {suggestedModels.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => handleModelChange(m)}
              className={`px-2 py-1 text-xs font-mono rounded border transition-colors ${
                value.modelId === m
                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {selectedProvider && !selectedProvider.configured && selectedProvider.requiresKey && (
        <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-xs text-amber-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
              <span>
                {selectedProvider.provider === 'gemini' ? (
                  <>
                    当前未检测到环境变量 <code className="font-mono">GEMINI_API_KEY</code>
                    。请在平台 <strong>Secrets</strong> 面板添加，或切换至其他已配置密钥的服务商。
                  </>
                ) : (
                  <>
                    当前未配置密钥 <code className="font-mono">{selectedProvider.envVarName}</code>
                    ，保存后即可调用该服务商模型。
                  </>
                )}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {canInlineSaveKey && (
                <button
                  type="button"
                  onClick={() => setInlineKeyOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-300 bg-white text-amber-900 font-medium hover:bg-amber-50 transition-colors whitespace-nowrap"
                >
                  <KeyRound className="w-3 h-3" strokeWidth={1.5} />
                  <span>{inlineKeyOpen ? '收起输入' : '直接填写密钥'}</span>
                </button>
              )}
              {onJumpToKeys && (
                <button
                  type="button"
                  onClick={onJumpToKeys}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-200 bg-white/80 text-amber-800 hover:bg-white transition-colors whitespace-nowrap"
                >
                  <span>{selectedProvider.provider === 'gemini' ? '查看密钥状态' : '密钥管理总览'}</span>
                  <ArrowUpRight className="w-3 h-3" strokeWidth={1.5} />
                </button>
              )}
            </div>
          </div>

          {canInlineSaveKey && inlineKeyOpen && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-amber-200/70">
              <div className="relative flex-1 min-w-[200px]">
                <input
                  type={inlineKeyVisible ? 'text' : 'password'}
                  value={inlineKeyValue}
                  onChange={(e) => setInlineKeyValue(e.target.value)}
                  placeholder={`粘贴 ${selectedProvider.envVarName}`}
                  className="w-full rounded-md border border-amber-300 bg-white pl-3 pr-8 py-1.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setInlineKeyVisible((v) => !v)}
                  aria-label={inlineKeyVisible ? '隐藏密钥' : '显示密钥'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  {inlineKeyVisible ? <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />}
                </button>
              </div>
              <button
                type="button"
                disabled={!inlineKeyValue.trim() || inlineKeyBusy}
                onClick={handleInlineKeySubmit}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
              >
                {inlineKeyBusy && <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />}
                <span>保存密钥</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 取服务端给出的失败原因（如“状态文件损坏”）；回包不是 JSON 时用备用文案 */
async function serverError(res: Response, fallback: string): Promise<string> {
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof data?.error === 'string' && data.error ? data.error : fallback;
}

export function UnifiedSettingsModal({
  open,
  initialTab = 'gateway',
  surface = 'settings',
  initialAssetSection = 'analyses',
  onStartAnalysis,
  onStartSuggestion,
  onProposeAnalyses,
  onPostAnalysisToChat,
  presentation = 'modal',
  settings,
  providers,
  keys,
  piStatus,
  dags,
  conflictPolicy,
  cognition,
  skills,
  templates,
  tools,
  onClose,
  onSaveSettings,
  onKeysUpdated,
  onChangeConflictPolicy,
  onRefreshDags,
  onRefreshCognition,
  onRefreshSkills,
  onRefreshTools,
  onHandoffToNewSession,
}: UnifiedSettingsModalProps) {
  const initialRoute = resolveSettingsRoute(initialTab);
  const [activeGroup, setActiveGroup] = useState<SettingsGroupTab>(initialRoute.group);
  const [modelsSubTab, setModelsSubTab] = useState<ModelsSubTab>(
    initialRoute.group === 'models' ? (initialRoute.section as ModelsSubTab) : 'gateway'
  );
  const [executionSubTab, setExecutionSubTab] = useState<ExecutionSubTab>(
    initialRoute.group === 'execution' ? (initialRoute.section as ExecutionSubTab) : 'routing'
  );
  const [capabilitiesSubTab, setCapabilitiesSubTab] = useState<CapabilitiesSubTab>(
    initialRoute.group === 'capabilities' ? (initialRoute.section as CapabilitiesSubTab) : 'skills'
  );
  const [knowledgeSubTab, setKnowledgeSubTab] = useState<KnowledgeSubTab>(
    initialRoute.group === 'knowledge' ? (initialRoute.section as KnowledgeSubTab) : 'memory'
  );
  const [draft, setDraft] = useState<GatewaySettings>(settings);
  const draftRef = useRef<GatewaySettings>(settings);
  draftRef.current = draft;
  const [showAnalyses, setShowAnalyses] = useState(surface === 'assets' && initialAssetSection === 'analyses');
  const [showKnowledge, setShowKnowledge] = useState(false);

  const navigateTo = (tab: SettingsModalTab) => {
    const route = resolveSettingsRoute(tab);
    if (surface === 'assets') {
      setShowAnalyses(false);
      setShowKnowledge(false);
      if (route.group === 'world') {
        setActiveGroup('world');
        return;
      }
      setActiveGroup('capabilities');
      setCapabilitiesSubTab(route.section === 'dag' ? 'dag' : 'skills');
      return;
    }
    if (route.group === 'capabilities' || route.group === 'world') {
      setActiveGroup('execution');
      setExecutionSubTab('advanced');
      return;
    }
    setActiveGroup(route.group);
    if (route.group === 'models') setModelsSubTab(route.section as ModelsSubTab);
    else if (route.group === 'execution') setExecutionSubTab(route.section as ExecutionSubTab);
    else if (route.group === 'knowledge') setKnowledgeSubTab(route.section as KnowledgeSubTab);
  };

  // Collapsible advanced sections & optional model editors (collapsed while following their default slot)
  const [showAdvancedGateway, setShowAdvancedGateway] = useState(false);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [showNativeModelEditor, setShowNativeModelEditor] = useState(Boolean(settings.native?.modelId?.trim()));
  const [showAgentModelEditor, setShowAgentModelEditor] = useState(Boolean(settings.agent?.modelId?.trim()));
  const [showJudgeModelEditor, setShowJudgeModelEditor] = useState(Boolean(settings.judge?.modelId?.trim()));
  const [showDesktopModelEditor, setShowDesktopModelEditor] = useState(Boolean(settings.desktop?.modelId?.trim()));

  // Runtime key drafts (never prefilled with plaintext secrets)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [keyVerifyErrors, setKeyVerifyErrors] = useState<Partial<Record<RuntimeKeyId, string>>>({});
  const [showKeyText, setShowKeyText] = useState<Record<string, boolean>>({});

  // DAG states (inline create drawer instead of 3rd-level tab)
  const [showDagCreate, setShowDagCreate] = useState(false);
  const [dagPromptInput, setDagPromptInput] = useState('');
  const [editingDagId, setEditingDagId] = useState<string | null>(null);
  const [dagEditName, setDagEditName] = useState('');
  const [dagEditDesc, setDagEditDesc] = useState('');
  const [dagEditTriggers, setDagEditTriggers] = useState('');
  const [dagEditMinWords, setDagEditMinWords] = useState('');
  const [dagEditMaxWords, setDagEditMaxWords] = useState('');
  const [dagEditNodes, setDagEditNodes] = useState<DagNodeSpec[]>([]);

  // Skill states (dismissible inline drawer above installed list instead of 3rd-level tab)
  const [skillDrawer, setSkillDrawer] = useState<'create_test' | 'skills_sh' | 'templates' | null>(null);
  const [skillsShInput, setSkillsShInput] = useState('');
  const [goalPrompt, setGoalPrompt] = useState('');
  const [testPrompt, setTestPrompt] = useState('');
  const [testResult, setTestResult] = useState<SkillTestResult | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<HeaderToastMessage | null>(null);
  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);

  // Edit existing skill inline state
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editTriggers, setEditTriggers] = useState('');
  const [editInstructions, setEditInstructions] = useState('');
  const [editTools, setEditTools] = useState<SkillToolId[]>([]);

  // Edit existing tool inline state
  const [editingToolId, setEditingToolId] = useState<SkillToolId | null>(null);
  const [toolEditName, setToolEditName] = useState('');
  const [toolEditDesc, setToolEditDesc] = useState('');
  const [toolEditParams, setToolEditParams] = useState('');
  const [toolEditHint, setToolEditHint] = useState('');

  // Only initialize & refresh when transitioning from closed -> open
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      if (surface === 'assets' && initialAssetSection === 'analyses') {
        setShowAnalyses(true);
        setShowKnowledge(false);
      } else navigateTo(initialTab);
      draftRef.current = settings;
      setDraft(settings);
      setFeedback(null);
      setKeyDrafts({});
      setSkillDrawer(null);
      setShowDagCreate(false);
      onRefreshDags();
      onRefreshSkills();
      onRefreshTools();
    }
    wasOpenRef.current = open;
  }, [open, initialTab, initialAssetSection, surface, settings, onRefreshDags, onRefreshSkills, onRefreshTools]);

  if (!open) return null;

  /** 模型设置即时保存生效，与其他页签保持一致 */
  const applyGatewaySettings = (
    updater: GatewaySettings | ((prev: GatewaySettings) => GatewaySettings)
  ) => {
    const next = typeof updater === 'function' ? updater(draftRef.current) : updater;
    draftRef.current = next;
    setDraft(next);
    onSaveSettings(next);
  };

  const installedIds = new Set(skills.map((s) => s.id));

  const itemCardClass = (editing: boolean) =>
    `rounded-lg border overflow-hidden transition-colors ${
      editing ? 'border-blue-300 bg-blue-50/60 ring-1 ring-blue-200' : 'border-slate-200 bg-white'
    }`;
  const EDIT_PANEL_CLASS = 'border-t border-blue-200 bg-blue-100/40 p-4 space-y-3';
  const revealEditingItem = (domId: string) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        document.getElementById(domId)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      )
    );
  };

  const startEditingSkill = (skill: SkillDefinition) => {
    setEditingSkillId(skill.id);
    setEditName(skill.name);
    setEditDesc(skill.description);
    setEditTriggers(skill.triggers.join(', '));
    setEditInstructions(skill.instructions);
    setEditTools(skill.tools);
    setExpandedSkillId(skill.id);
  };

  const handleSaveSkillEdit = async (skillId: string) => {
    setBusyKey(`edit_${skillId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skillId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          description: editDesc,
          triggers: editTriggers
            .split(/[,，、]/)
            .map((t) => t.trim())
            .filter(Boolean),
          instructions: editInstructions,
          tools: editTools,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '调整技能失败');
      await onRefreshSkills();
      setEditingSkillId(null);
      setFeedback({ type: 'ok', text: `已保存对技能「${data.skill?.name || skillId}」的调整。` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleSkill = async (skill: SkillDefinition) => {
    setBusyKey(`toggle_${skill.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skill.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !skill.enabled }),
      });
      if (!res.ok) throw new Error(await serverError(res, '更新技能状态失败'));
      await onRefreshSkills();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '操作失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSkill = async (skill: SkillDefinition) => {
    setBusyKey(`del_${skill.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(skill.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(await serverError(res, '操作失败'));
      await onRefreshSkills();
      setFeedback({
        type: 'ok',
        text: skill.overriddenBuiltIn
          ? `已将内置技能「${skill.name}」恢复为默认配置。`
          : `已卸载自定义技能「${skill.name}」。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '卸载失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportSkillsSh = async () => {
    if (!skillsShInput.trim()) return;
    setBusyKey('import_sh');
    setFeedback(null);
    try {
      const res = await fetch('/api/skills/import-sh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queryOrUrl: skillsShInput.trim(), settings: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入失败');
      await onRefreshSkills();
      setSkillsShInput('');
      setSkillDrawer(null);
      setFeedback({
        type: 'ok',
        text: `${data.originNote}，已成功注册技能「${data.skill?.name || '新技能'}」。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'skills.sh 导入失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateAndTestSkill = async () => {
    if (!goalPrompt.trim()) return;
    setBusyKey('create_test');
    setFeedback(null);
    setTestResult(null);
    try {
      const res = await fetch('/api/skills/create-and-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goalPrompt: goalPrompt.trim(),
          testPrompt: testPrompt.trim() || undefined,
          settings: draft,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建与测试失败');
      await onRefreshSkills();
      setTestResult(data as SkillTestResult);
      setFeedback({
        type: 'ok',
        text: `已由大模型创建技能「${data.skill?.name}」并完成沙箱试运行（耗时 ${data.durationMs}ms）。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '创建测试失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallTemplate = async (templateId: string) => {
    setBusyKey(`tpl_${templateId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/skills/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '安装失败');
      await onRefreshSkills();
      setFeedback({ type: 'ok', text: `已安装模板技能「${data.skill?.name || templateId}」。` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '安装失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTool = async (tool: ToolDefinition) => {
    setBusyKey(`tool_${tool.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tools/${encodeURIComponent(tool.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !tool.enabled }),
      });
      if (!res.ok) throw new Error(await serverError(res, '工具状态更新失败'));
      await onRefreshTools();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '工具状态更新失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const startEditingTool = (tool: ToolDefinition) => {
    setEditingToolId(tool.id);
    setToolEditName(tool.name);
    setToolEditDesc(tool.description);
    setToolEditParams(tool.parametersSummary);
    setToolEditHint(tool.testPromptHint);
  };

  const handleSaveToolEdit = async (toolId: SkillToolId) => {
    setBusyKey(`tool_edit_${toolId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tools/${encodeURIComponent(toolId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: toolEditName,
          description: toolEditDesc,
          parametersSummary: toolEditParams,
          testPromptHint: toolEditHint,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '工具更新失败');
      await onRefreshTools();
      setEditingToolId(null);
      setFeedback({ type: 'ok', text: `已保存对工具「${data.tool?.name || toolId}」的自定义调整。` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '工具保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetTool = async (tool: ToolDefinition) => {
    setBusyKey(`tool_reset_${tool.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tools/${encodeURIComponent(tool.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(await serverError(res, '恢复工具默认配置失败'));
      await onRefreshTools();
      if (editingToolId === tool.id) setEditingToolId(null);
      setFeedback({ type: 'ok', text: `已将工具「${tool.id}」恢复为默认说明。` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '恢复失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const startEditingDag = (dag: DagWorkflowDefinition) => {
    setEditingDagId(dag.id);
    setDagEditName(dag.name);
    setDagEditDesc(dag.description);
    setDagEditTriggers(dag.triggers.join(', '));
    setDagEditMinWords(dag.defaultWordBudget ? String(dag.defaultWordBudget.min) : '');
    setDagEditMaxWords(dag.defaultWordBudget ? String(dag.defaultWordBudget.max) : '');
    setDagEditNodes(dag.nodes.map((n) => ({ ...n })));
  };

  const handleSaveDagEdit = async (dagId: string) => {
    setBusyKey(`dag_edit_${dagId}`);
    setFeedback(null);
    try {
      const minW = Number(dagEditMinWords);
      const maxW = Number(dagEditMaxWords);
      const hasBudget =
        dagEditMinWords.trim() !== '' &&
        dagEditMaxWords.trim() !== '' &&
        Number.isFinite(minW) &&
        Number.isFinite(maxW) &&
        maxW >= minW;
      const res = await fetch(`/api/dags/${encodeURIComponent(dagId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: dagEditName,
          description: dagEditDesc,
          triggers: dagEditTriggers
            .split(/[,，、]/)
            .map((t) => t.trim())
            .filter(Boolean),
          defaultWordBudget: hasBudget ? { min: minW, max: maxW } : null,
          nodes: dagEditNodes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '工作流保存失败');
      await onRefreshDags();
      setEditingDagId(null);
      setFeedback({ type: 'ok', text: `已保存对工作流「${data.dag?.name || dagId}」的调整。` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleDag = async (dag: DagWorkflowDefinition) => {
    setBusyKey(`dag_toggle_${dag.id}`);
    try {
      const res = await fetch(`/api/dags/${encodeURIComponent(dag.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !dag.enabled }),
      });
      if (!res.ok) throw new Error(await serverError(res, '更新工作流状态失败'));
      await onRefreshDags();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '更新工作流状态失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteDag = async (dag: DagWorkflowDefinition) => {
    setBusyKey(`dag_del_${dag.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/dags/${encodeURIComponent(dag.id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await serverError(res, '操作失败'));
      await onRefreshDags();
      setFeedback({
        type: 'ok',
        text: dag.overriddenBuiltIn
          ? `已将内置工作流「${dag.name}」恢复为默认状态。`
          : `已删除自定义工作流「${dag.name}」。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '删除失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCompileNewDag = async () => {
    if (!dagPromptInput.trim()) return;
    setBusyKey('dag_compile');
    setFeedback(null);
    try {
      const res = await fetch('/api/dags', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ naturalPrompt: dagPromptInput.trim(), settings: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建工作流失败');
      await onRefreshDags();
      setDagPromptInput('');
      setShowDagCreate(false);
      setFeedback({
        type: 'ok',
        text:
          data.governanceAction === 'replaced'
            ? `防重策略已生效：覆盖更新了同类工作流「${data.dag?.name}」。`
            : `已创建并保存工作流「${data.dag?.name}」（共 ${data.dag?.nodes?.length || 0} 个阶段）。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '创建工作流失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDedupeDags = async () => {
    setBusyKey('dag_dedupe');
    setFeedback(null);
    try {
      const res = await fetch('/api/dags/dedupe', { method: 'POST' });
      if (!res.ok) throw new Error(await serverError(res, '去重失败'));
      const data = await res.json();
      await onRefreshDags();
      setFeedback({
        type: 'ok',
        text:
          data.removedCount > 0
            ? `已去重合并 ${data.removedCount} 个重复工作流：${(data.mergedNames || []).join('；')}`
            : '当前所有工作流无重复冲突。',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '去重失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDedupeSkills = async () => {
    setBusyKey('skill_dedupe');
    setFeedback(null);
    try {
      const res = await fetch('/api/skills/dedupe', { method: 'POST' });
      if (!res.ok) throw new Error(await serverError(res, '去重失败'));
      const data = await res.json();
      await onRefreshSkills();
      setFeedback({
        type: 'ok',
        text:
          data.removedCount > 0
            ? `已去重合并 ${data.removedCount} 个重复技能：${(data.mergedNames || []).join('；')}`
            : '当前技能中心无重复或高度重叠技能。',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '去重失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const saveKeyValue = async (keyId: RuntimeKeyId, rawValue: string, clear = false): Promise<boolean> => {
    const val = clear ? '' : rawValue.trim();
    if (!clear && !val) return false;
    setBusyKey(`key_${keyId}`);
    setFeedback(null);
    setKeyVerifyErrors((prev) => ({ ...prev, [keyId]: undefined }));
    try {
      const res = await fetch('/api/gateway/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: { [keyId]: val }, verify: !clear }),
      });
      const data = await res.json();
      if (!res.ok) {
        const errMsg = data.error || (clear ? '清除密钥失败' : '密钥测试未通过，未保存');
        if (!clear) {
          setKeyVerifyErrors((prev) => ({ ...prev, [keyId]: errMsg }));
        }
        throw new Error(errMsg);
      }
      if (Array.isArray(data.providers) && Array.isArray(data.keys)) {
        onKeysUpdated(data.providers, data.keys);
      }
      setKeyDrafts((prev) => ({ ...prev, [keyId]: '' }));
      setKeyVerifyErrors((prev) => ({ ...prev, [keyId]: undefined }));
      setFeedback({
        type: 'ok',
        text: clear
          ? `已清除本地配置的 ${keyId}。`
          : `测试通过，已保存 ${keyId}（仅服务端持久化，前端不回显明文）。`,
      });
      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '密钥更新失败';
      setFeedback({ type: 'err', text: errMsg });
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveRuntimeKey = async (keyId: RuntimeKeyId, clear = false) => {
    await saveKeyValue(keyId, keyDrafts[keyId] || '', clear);
  };

  const handoff = (title: string, prompt: string) => {
    onClose();
    onHandoffToNewSession(title, prompt);
  };

  const tavilyConfigured = Boolean(keys.find((k) => k.keyId === 'TAVILY_API_KEY')?.configured);
  const configuredKeyCount = keys.filter((k) => k.configured).length;
  const activeMemoryCount = cognition.memories.filter((m) => m.status === 'active').length;
  const pendingProposalsCount = cognition.proposals.filter((p) => p.status === 'pending').length;
  const enabledTasteCount = cognition.tasteRules.filter((r) => r.enabled).length;

  const webSearchTool = tools.find((t) => t.id === 'web_search');
  const advancedTools = tools.filter((t) => t.id !== 'web_search');

  const footerHint =
    activeGroup === 'models'
      ? modelsSubTab === 'agent'
        ? 'Agent 运行参数即时保存生效；运行环境安全边界由服务端环境变量控制。'
        : '模型选择、调度参数与密钥配置均即时保存生效。'
      : activeGroup === 'execution'
        ? executionSubTab === 'routing'
          ? '默认路由策略即时保存生效；路由报表按 UTC 日期统计。'
          : '冲突策略与底层工具权限修改均即时保存。'
        : activeGroup === 'capabilities'
          ? '技能与工作流修改均即时保存；也可转入新会话让助手共创。'
          : activeGroup === 'knowledge'
            ? '业务记忆、输出规范与词典修改即时生效；准则修改提案需手动审批。'
            : '外部世界连接按业务域绑定，开关与策略调整即时生效。';

  const subTabClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
      active ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
    }`;

  const showSecondaryNav =
    !(surface === 'assets' && (showAnalyses || showKnowledge)) &&
    (activeGroup === 'models' || activeGroup === 'execution' || activeGroup === 'capabilities' || activeGroup === 'knowledge');

  const page = presentation === 'page';

  return (
    <div
      className={
        page
          ? 'fixed inset-0 z-40 flex flex-col bg-slate-50'
          : 'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4'
      }
      role="dialog"
      aria-modal="true"
      aria-labelledby="unified-settings-title"
      data-testid={page ? 'asset-capability-center' : 'unified-settings-modal'}
    >
      <div
        className={
          page
            ? 'w-full h-full bg-slate-50 overflow-hidden flex flex-col'
            : 'w-full max-w-4xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]'
        }
      >
        {/* Modal Header + 4 Primary Tabs */}
        <div className="relative bg-white border-b border-slate-200 px-5 pt-4">
          <HeaderToast message={feedback} onClose={() => setFeedback(null)} testId="settings-header-toast" />
          <div className="flex items-center justify-between gap-4 pb-3">
            <div>
              <h2 id="unified-settings-title" className="text-base font-semibold text-slate-900">
                {surface === 'assets' ? '资产与能力' : '工作台系统设置'}
              </h2>
              {surface === 'assets' && (
                <p className="text-xs text-slate-500 mt-0.5">可做的分析 · 业务连接 · 技能 · 工作流</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              aria-label={surface === 'assets' ? '返回会话' : '关闭设置'}
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto" role="tablist" aria-label="系统设置分类">
            {surface === 'assets' && (
            <button
              type="button"
              role="tab"
              aria-selected={showAnalyses}
              onClick={() => {
                setShowAnalyses(true);
                setShowKnowledge(false);
              }}
              data-testid="asset-tab-analyses"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                showAnalyses
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>可做的分析</span>
            </button>
            )}
            {surface === 'settings' && (
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'models'}
              onClick={() => setActiveGroup('models')}
              data-testid="settings-tab-models"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeGroup === 'models'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>模型</span>
            </button>
            )}

            {surface === 'settings' && (
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'execution'}
              onClick={() => setActiveGroup('execution')}
              data-testid="settings-tab-execution"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeGroup === 'execution'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>路由与执行</span>
            </button>
            )}

            {surface === 'assets' && (
            <button
              type="button"
              role="tab"
              aria-selected={!showAnalyses && !showKnowledge && activeGroup === 'capabilities'}
              onClick={() => {
                setShowAnalyses(false);
                setShowKnowledge(false);
                setActiveGroup('capabilities');
              }}
              data-testid="settings-tab-capabilities"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                !showAnalyses && !showKnowledge && activeGroup === 'capabilities'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>技能与工作流</span>
              <span className="text-[11px] text-slate-400 tabular-nums">
                ({skills.length + dags.length})
              </span>
            </button>
            )}

            {surface === 'settings' && (
            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'knowledge'}
              onClick={() => setActiveGroup('knowledge')}
              data-testid="settings-tab-knowledge"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeGroup === 'knowledge'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Brain className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>记忆与偏好</span>
              <span className="text-[11px] text-slate-400 tabular-nums">({activeMemoryCount})</span>
            </button>
            )}

            {surface === 'assets' && (
            <button
              type="button"
              role="tab"
              aria-selected={!showAnalyses && !showKnowledge && activeGroup === 'world'}
              onClick={() => {
                setShowAnalyses(false);
                setShowKnowledge(false);
                setActiveGroup('world');
              }}
              data-testid="settings-tab-world"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                !showAnalyses && !showKnowledge && activeGroup === 'world'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>接入管理</span>
            </button>
            )}
            {surface === 'assets' && (
            <button
              type="button"
              role="tab"
              aria-selected={showKnowledge}
              onClick={() => {
                setShowAnalyses(false);
                setShowKnowledge(true);
              }}
              data-testid="asset-tab-knowledge"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                showKnowledge
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>知识采集</span>
            </button>
            )}
          </div>
        </div>

        {/* Fixed Secondary segmented nav (stays visible while body scrolls) */}
        {showSecondaryNav && (
          <div className="shrink-0 bg-slate-50 px-5 py-2.5 border-b border-slate-200 overflow-x-auto">
            {activeGroup === 'models' && (
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70" role="tablist" aria-label="模型子项">
                <button
                  type="button"
                  role="tab"
                  aria-selected={modelsSubTab === 'gateway'}
                  onClick={() => setModelsSubTab('gateway')}
                  className={subTabClass(modelsSubTab === 'gateway')}
                >
                  <Cpu className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>模型选择与调度</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={modelsSubTab === 'keys'}
                  onClick={() => setModelsSubTab('keys')}
                  className={subTabClass(modelsSubTab === 'keys')}
                >
                  <KeyRound className="w-3.5 h-3.5 text-amber-600" strokeWidth={1.5} />
                  <span>服务商与密钥</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {configuredKeyCount}/{keys.length}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={modelsSubTab === 'agent'}
                  onClick={() => setModelsSubTab('agent')}
                  data-testid="settings-tab-agent"
                  className={subTabClass(modelsSubTab === 'agent')}
                >
                  <Bot className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                  <span>Agent</span>
                </button>
              </div>
            )}

            {activeGroup === 'execution' && (
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70" role="tablist" aria-label="路由与执行子项">
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionSubTab === 'routing'}
                  onClick={() => setExecutionSubTab('routing')}
                  data-testid="settings-tab-routing"
                  className={subTabClass(executionSubTab === 'routing')}
                >
                  <GitBranch className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                  <span>路由</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={executionSubTab === 'advanced'}
                  onClick={() => setExecutionSubTab('advanced')}
                  data-testid="settings-tab-permissions"
                  className={subTabClass(executionSubTab === 'advanced')}
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                  <span>权限</span>
                </button>
              </div>
            )}

            {surface === 'assets' && activeGroup === 'capabilities' && (
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70" role="tablist" aria-label="技能与工作流子项">
                <button
                  type="button"
                  role="tab"
                  aria-selected={capabilitiesSubTab === 'skills'}
                  onClick={() => setCapabilitiesSubTab('skills')}
                  className={subTabClass(capabilitiesSubTab === 'skills')}
                >
                  <Blocks className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>技能</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{skills.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={capabilitiesSubTab === 'dag'}
                  onClick={() => setCapabilitiesSubTab('dag')}
                  data-testid="asset-tab-workflows"
                  className={subTabClass(capabilitiesSubTab === 'dag')}
                >
                  <Workflow className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                  <span>工作流</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{dags.length}</span>
                </button>
              </div>
            )}

            {activeGroup === 'knowledge' && (
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70" role="tablist" aria-label="记忆与偏好子项">
                <button
                  type="button"
                  role="tab"
                  aria-selected={knowledgeSubTab === 'memory'}
                  onClick={() => setKnowledgeSubTab('memory')}
                  className={subTabClass(knowledgeSubTab === 'memory')}
                >
                  <Brain className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>业务记忆</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{activeMemoryCount}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={knowledgeSubTab === 'soul'}
                  onClick={() => setKnowledgeSubTab('soul')}
                  className={subTabClass(knowledgeSubTab === 'soul')}
                >
                  <Shield className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                  <span>人设与准则</span>
                  {pendingProposalsCount > 0 && (
                    <span className="font-mono text-[11px] text-amber-700 tabular-nums">
                      {pendingProposalsCount}待批
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={knowledgeSubTab === 'taste'}
                  onClick={() => setKnowledgeSubTab('taste')}
                  className={subTabClass(knowledgeSubTab === 'taste')}
                >
                  <Compass className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                  <span>输出品味</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{enabledTasteCount}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={knowledgeSubTab === 'glossary'}
                  onClick={() => setKnowledgeSubTab('glossary')}
                  className={subTabClass(knowledgeSubTab === 'glossary')}
                >
                  <BookOpen className="w-3.5 h-3.5 text-slate-700" strokeWidth={1.5} />
                  <span>会议词典</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {surface === 'assets' && showAnalyses && onStartAnalysis && onStartSuggestion && onProposeAnalyses && (
            <AnalysisCatalogPanel onStartAnalysis={onStartAnalysis} onStartSuggestion={onStartSuggestion} onPropose={onProposeAnalyses} onPostToChat={onPostAnalysisToChat} settings={settings} />
          )}
          {surface === 'assets' && showKnowledge && (
            <>
              <MetricChecks settings={settings} />
              <KnowledgeCandidates settings={settings} />
              <KnowledgePanel />
            </>
          )}
          <div className={surface === 'assets' && (showAnalyses || showKnowledge) ? 'hidden' : 'contents'}>

          {activeGroup === 'knowledge' && knowledgeSubTab !== 'glossary' && (
            <CognitionSettingsPanel
              section={knowledgeSubTab}
              snapshot={cognition}
              onRefreshCognition={onRefreshCognition}
              onFeedback={setFeedback}
              onHandoff={handoff}
            />
          )}

          {activeGroup === 'knowledge' && knowledgeSubTab === 'glossary' && (
            <GlossaryPanel onFeedback={setFeedback} />
          )}

          <div className={activeGroup === 'world' ? '' : 'hidden'}>
            <WorldSettingsPanel onFeedback={setFeedback} gatewaySettings={settings} isActive={!showAnalyses && activeGroup === 'world'} />
          </div>

          {/* 1. 模型 */}
          {activeGroup === 'models' && modelsSubTab === 'gateway' && (() => {
            const isNativeCustom = Boolean(draft.native?.modelId?.trim());
            const effectiveNative = isNativeCustom && draft.native ? draft.native : draft.lightweight;
            const isAgentCustom = Boolean(draft.agent?.modelId?.trim());
            const isJudgeCustom = Boolean(draft.judge?.modelId?.trim());
            const isDesktopCustom = Boolean(draft.desktop?.modelId?.trim());
            const effectiveAgent = isAgentCustom && draft.agent ? draft.agent : draft.escalation;
            const effectiveJudge = isJudgeCustom && draft.judge ? draft.judge : draft.escalation;
            const effectiveDesktop = desktopDesignEndpoint(draft);
            const formatThinking = (ep: ModelEndpointConfig) =>
              ep.thinking && ep.thinking !== 'default' ? THINKING_LABELS[ep.thinking] : '默认';
            return (
            <div className="space-y-4">
              <TierEditor
                title="一、日常默认模型（快速响应）"
                subtitle="用于意图路由、Direct 简答、联网摘要、会话压缩与标题；Native 模型未单独指定时也用它（默认关闭深度思考）。"
                tierKind="small"
                value={draft.lightweight}
                providers={providers}
                onChange={(lightweight) => applyGatewaySettings((d) => ({ ...d, lightweight }))}
                onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                onJumpToKeys={() => setModelsSubTab('keys')}
              />

              <div data-testid="native-model-editor">
                {!isNativeCustom && !showNativeModelEditor ? (
                  <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">二、Native 执行模型</span>
                      <span className="text-xs text-slate-500">跟随日常默认模型</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-xs text-slate-700 truncate">
                        {effectiveNative.provider} / {effectiveNative.modelId}
                      </span>
                      <span className="text-xs text-slate-500">思考：{formatThinking(effectiveNative)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowNativeModelEditor(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      <span>独立指定</span>
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ) : (
                  <TierEditor
                    title="二、Native 执行模型"
                    subtitle={
                      isNativeCustom
                        ? '常规工具调用与分章写作使用此模型；可按需开启 Low / Medium 思考。'
                        : `当前默认跟随「日常默认模型」（${draft.lightweight.modelId}）；调整任一字段即可独立指定。`
                    }
                    tierKind="small"
                    value={effectiveNative}
                    providers={providers}
                    onChange={(native) => applyGatewaySettings((d) => ({ ...d, native }))}
                    onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                    onJumpToKeys={() => setModelsSubTab('keys')}
                    headerAction={
                      isNativeCustom ? (
                        <button
                          type="button"
                          onClick={() => {
                            applyGatewaySettings((d) => ({ ...d, native: undefined }));
                            setShowNativeModelEditor(false);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                          <span>跟随日常默认模型</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowNativeModelEditor(false)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <span>收起</span>
                        </button>
                      )
                    }
                  />
                )}
              </div>

              <TierEditor
                title="三、复杂任务模型（深度推理）"
                subtitle="用于 Native 熔断升级、会议归并与成稿、工作流强模型节点；Agent、评审与桌面设计模型未指定时跟随（默认开启 High 思考）。"
                tierKind="large"
                value={draft.escalation}
                providers={providers}
                onChange={(escalation) => applyGatewaySettings((d) => ({ ...d, escalation }))}
                onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                onJumpToKeys={() => setModelsSubTab('keys')}
              />

              <div data-testid="agent-model-editor">
                {!isAgentCustom && !showAgentModelEditor ? (
                  <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">四、Agent 执行模型</span>
                      <span className="text-xs text-slate-500">跟随复杂任务模型</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-xs text-slate-700 truncate">
                        {effectiveAgent.provider} / {effectiveAgent.modelId}
                      </span>
                      <span className="text-xs text-slate-500">思考：{formatThinking(effectiveAgent)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAgentModelEditor(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      <span>独立指定</span>
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ) : (
                  <TierEditor
                    title="四、Agent 执行模型"
                    subtitle={
                      isAgentCustom
                        ? '已为 Agent 独立指定模型，修改后下次调用立即生效。'
                        : `当前默认跟随「复杂任务模型」（${draft.escalation.modelId}）；调整任一字段即可独立指定。`
                    }
                    tierKind="large"
                    value={effectiveAgent}
                    providers={providers}
                    onChange={(agent) => applyGatewaySettings((d) => ({ ...d, agent }))}
                    onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                    onJumpToKeys={() => setModelsSubTab('keys')}
                    headerAction={
                      isAgentCustom ? (
                        <button
                          type="button"
                          onClick={() => {
                            applyGatewaySettings((d) => ({ ...d, agent: undefined }));
                            setShowAgentModelEditor(false);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                          <span>跟随复杂任务模型</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowAgentModelEditor(false)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <span>收起</span>
                        </button>
                      )
                    }
                  />
                )}
              </div>

              <div data-testid="judge-model-editor">
                {!isJudgeCustom && !showJudgeModelEditor ? (
                  <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">五、评审模型（可选）</span>
                      <span className="text-xs text-slate-500">跟随复杂任务模型</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-xs text-slate-700 truncate">
                        {effectiveJudge.provider} / {effectiveJudge.modelId}
                      </span>
                      <span className="text-xs text-slate-500">思考：{formatThinking(effectiveJudge)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowJudgeModelEditor(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      <span>独立指定</span>
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ) : (
                  <TierEditor
                    title="五、评审模型（可选）"
                    subtitle={
                      isJudgeCustom
                        ? '已指定全局默认 A/B 评审模型；单个对比实验内仍可临时覆盖。'
                        : `默认跟随「复杂任务模型」（${draft.escalation.modelId}）；单个对比实验内仍可临时覆盖。`
                    }
                    tierKind="large"
                    value={effectiveJudge}
                    providers={providers}
                    onChange={(judge) => applyGatewaySettings((d) => ({ ...d, judge }))}
                    onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                    onJumpToKeys={() => setModelsSubTab('keys')}
                    headerAction={
                      isJudgeCustom ? (
                        <button
                          type="button"
                          onClick={() => {
                            applyGatewaySettings((d) => ({ ...d, judge: undefined }));
                            setShowJudgeModelEditor(false);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                          <span>跟随复杂任务模型</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowJudgeModelEditor(false)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <span>收起</span>
                        </button>
                      )
                    }
                  />
                )}
              </div>

              {/* 桌面设计模型：服务端 designEndpoint() 强制 high / max，这里按实际执行值显示思考强度 */}
              <div data-testid="desktop-model-editor">
                {!isDesktopCustom && !showDesktopModelEditor ? (
                  <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">六、桌面设计模型（可选）</span>
                      <span className="text-xs text-slate-500">跟随复杂任务模型</span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-xs text-slate-700 truncate">
                        {effectiveDesktop.provider} / {effectiveDesktop.modelId}
                      </span>
                      <span className="text-xs text-slate-500">思考：{effectiveDesktop.thinking === 'max' ? THINKING_LABELS.max : THINKING_LABELS.high}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDesktopModelEditor(true)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      <span>独立指定</span>
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                ) : (
                  <TierEditor
                    title="六、桌面设计模型（可选）"
                    subtitle={
                      isDesktopCustom
                        ? '已为桌面设计独立指定模型，下一轮设计生效。思考强度最低按 High 执行，需选择支持高推理的模型。'
                        : `默认跟随「复杂任务模型」（${draft.escalation.modelId}）；调整任一字段即可独立指定。思考强度最低按 High 执行。`
                    }
                    tierKind="large"
                    value={effectiveDesktop}
                    providers={providers}
                    onChange={(desktop) => applyGatewaySettings((d) => ({ ...d, desktop }))}
                    onQuickSaveKey={(keyId, rawVal) => saveKeyValue(keyId, rawVal, false)}
                    onJumpToKeys={() => setModelsSubTab('keys')}
                    headerAction={
                      isDesktopCustom ? (
                        <button
                          type="button"
                          onClick={() => {
                            applyGatewaySettings((d) => ({ ...d, desktop: undefined }));
                            setShowDesktopModelEditor(false);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                          <span>跟随复杂任务模型</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowDesktopModelEditor(false)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                        >
                          <span>收起</span>
                        </button>
                      )
                    }
                  />
                )}
              </div>

              {/* 高级调度与熔断参数（默认折叠） */}
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvancedGateway((v) => !v)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900">高级调度与熔断参数（仅 Native / 网关任务）</div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      自动熔断升级：{draft.autoEscalate ? '已开启' : '已关闭'} · 轻量上限 {draft.maxSteps} 步 · SQL 报错阈值 {draft.sqlErrorThreshold} 次
                    </div>
                  </div>
                  {showAdvancedGateway ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.5} />
                  )}
                </button>

                {showAdvancedGateway && (
                  <div className="border-t border-slate-100 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-xs font-medium text-slate-800">步数熔断与升级交接策略</div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          用确定性计数器拦截轻量模型死循环，达到阈值后交接给复杂任务模型继续完成
                        </p>
                      </div>
                      <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800 whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={draft.autoEscalate}
                          onChange={(e) => applyGatewaySettings((d) => ({ ...d, autoEscalate: e.target.checked }))}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>启用自动熔断升级</span>
                      </label>
                    </div>

                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <div className="text-xs font-medium text-slate-800">取数与分析分段（试验）</div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          分析原因、给建议或写短报告时，先取齐数据并检查，再单独写分析；材料不够会先停下来问您。会多调用几次模型
                        </p>
                      </div>
                      <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800 whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={Boolean(draft.splitAnalysis)}
                          onChange={(e) => applyGatewaySettings((d) => ({ ...d, splitAnalysis: e.target.checked || undefined }))}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>启用分段</span>
                      </label>
                    </div>

                    <details className="text-xs text-slate-700">
                      <summary className="cursor-pointer font-medium">高级超时设置（秒 · 仅 Native / 网关任务）</summary>
                      <p className="my-2">对新任务生效。留空使用默认值，部署环境变量优先。仅适用于 Native / 网关任务，不适用于 Pi SDK。</p>
                      <div className="grid grid-cols-2 gap-3">
                        {(Object.keys(executionLimits) as LimitKey[]).map((key) => {
                          const item = executionLimits[key];
                          return <label key={key}>{item.label}（1–{item.max}）
                            <input type="number" min={1} max={item.max} step={1}
                              className="block mt-1 w-full border rounded px-2 py-1 invalid:border-red-500"
                              placeholder={String(item.seconds)} value={draft.timeouts?.[key] ?? ''}
                              onChange={(e) => {
                                const value = e.target.valueAsNumber;
                                applyGatewaySettings(d => ({ ...d, timeouts: { ...d.timeouts,
                                  [key]: Number.isFinite(value) ? Math.min(item.max, Math.max(1, Math.round(value))) : undefined } }));
                              }} />
                          </label>;
                        })}
                      </div>
                    </details>

                    <TokenPolicyFields automatic value={draft.tokenPolicy} change={tokenPolicy => applyGatewaySettings(d => ({ ...d, tokenPolicy }))} />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                      <div>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-medium text-slate-700">日常模型最大推理步数</span>
                          <span className="font-mono tabular-nums text-slate-900 font-semibold">
                            {draft.maxSteps} 步
                          </span>
                        </div>
                        <input
                          type="range"
                          min={2}
                          max={6}
                          step={1}
                          value={draft.maxSteps}
                          onChange={(e) => applyGatewaySettings((d) => ({ ...d, maxSteps: Number(e.target.value) }))}
                          className="w-full accent-blue-600"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-medium text-slate-700">SQL 报错熔断阈值</span>
                          <span className="font-mono tabular-nums text-slate-900 font-semibold">
                            {draft.sqlErrorThreshold} 次
                          </span>
                        </div>
                        <input
                          type="range"
                          min={1}
                          max={4}
                          step={1}
                          value={draft.sqlErrorThreshold}
                          onChange={(e) =>
                            applyGatewaySettings((d) => ({ ...d, sqlErrorThreshold: Number(e.target.value) }))
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
            );
          })()}

          {/* 2. 路由与执行 - 路由 */}
          {activeGroup === 'execution' && executionSubTab === 'routing' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3" data-testid="routing-settings-card">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">默认会话路由策略</h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      决定新对话默认采用哪种执行链路，修改后立即生效。
                    </p>
                  </div>
                  <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md whitespace-nowrap">
                    当前：{ROUTING_STRATEGY_LABEL[normalizeRoutingStrategy(draft.routingStrategy)]}
                  </span>
                </div>
                <div className="space-y-1.5">
                  <select
                    value={normalizeRoutingStrategy(draft.routingStrategy)}
                    onChange={(e) =>
                      applyGatewaySettings((d) => ({ ...d, routingStrategy: e.target.value as RoutingStrategy }))
                    }
                    data-testid="routing-strategy-select"
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                  >
                    {(Object.keys(ROUTING_STRATEGY_LABEL) as RoutingStrategy[]).map((s) => (
                      <option key={s} value={s}>
                        {ROUTING_STRATEGY_LABEL[s]}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    auto 与 direct_plus 下，Direct 仅处理问候、普通问答、名词解释、短语翻译、短文摘要等极简短请求；涉及「详细/分析/方案」等稍复杂问题或输入超过 1000 字时均会带上下文转交 Native / Pi（确认语保留在执行轨迹中）。
                  </p>
                </div>
              </div>

              <RoutingReportPanel />
            </div>
          )}

          {activeGroup === 'models' && modelsSubTab === 'agent' && (() => {
            const piCfg: PiConfig = { ...DEFAULT_PI_CONFIG, ...(draft.pi || {}) };
            const activeAgentEndpoint = draft.agent?.modelId?.trim() ? draft.agent : draft.escalation;
            const updatePi = (patch: Partial<PiConfig>) =>
              applyGatewaySettings((d) => ({ ...d, pi: { ...DEFAULT_PI_CONFIG, ...(d.pi || {}), ...patch } }));
            return (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">运行环境与当前模型</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        服务端安全边界由环境变量控制，此处展示只读状态。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setModelsSubTab('gateway');
                        setShowAgentModelEditor(true);
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
                    >
                      <span>修改 Agent 模型</span>
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-nums">
                    <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 space-y-0.5">
                      <div className="text-slate-500">当前使用模型</div>
                      <div className="font-mono font-semibold text-slate-900 break-all">
                        {activeAgentEndpoint.provider} / {activeAgentEndpoint.modelId}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {draft.agent?.modelId?.trim() ? '已独立指定 Agent 模型' : '默认跟随复杂任务模型'}
                      </div>
                    </div>

                    <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">SDK 状态</span>
                        <span className={`font-semibold ${piStatus?.available ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {piStatus?.available
                            ? '可用'
                            : piStatus?.disabledByEnv
                              ? '已禁用（AGENTPOD_PI_ENABLED=0）'
                              : piStatus
                                ? '未安装 Pi SDK'
                                : '未获取'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">沙箱模式</span>
                        <span className="font-medium text-slate-800">
                          {piStatus?.sandboxMode === 'docker' ? `Docker（${piStatus.dockerImage}）` : '宿主临时目录'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500">宿主机 bash</span>
                        <span className={`font-medium ${piStatus?.enableHostBash ? 'text-amber-700' : 'text-slate-700'}`}>
                          {piStatus?.enableHostBash ? '已开启（注意安全）' : '已关闭'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-4" data-testid="pi-settings-card">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">Agent 运行参数</h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      控制 Agent 的执行预算、超时、重试与系统提示词覆盖，修改后即时生效。思考深度请在「模型选择与调度」中随模型配置。
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">工具步数上限</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">{piCfg.maxSteps} 步</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        step={5}
                        value={piCfg.maxSteps}
                        onChange={(e) => updatePi({ maxSteps: Number(e.target.value) })}
                        className="w-full accent-blue-600 mt-2"
                      />
                    </label>

                    <details className="col-span-full text-xs">
                      <summary className="cursor-pointer font-medium">费用预算与缓存单价（可选 · 更换模型后请核对单价）</summary>
                      <p className="my-2 text-slate-500">按当前 Agent 模型每百万 Token 的同币种价格填写。四项单价齐全才估算，达到上限后停止下一轮。切换模型请核对单价。Token 硬上限始终生效。</p>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        {([...tokenBuckets, 'maxCost'] as const).map((key,i) => (
                          <label key={key}>{tokenLabels[i] ?? '每次费用上限'}
                            <input type="number" min={0} step="any" placeholder="未配置" className="w-full border rounded p-1"
                              value={(key === 'maxCost' ? piCfg.maxCost : piCfg.prices?.[key]) ?? ''}
                              onChange={e => {
                                const n = e.currentTarget.valueAsNumber;
                                const value = Number.isFinite(n) && n >= 0 ? n : undefined;
                                updatePi(key === 'maxCost' ? { maxCost: value || undefined } : { prices: {...piCfg.prices,[key]:value} });
                              }}/>
                          </label>
                        ))}
                      </div>
                    </details>

                    <label className="space-y-1 text-xs">
                      <span className="font-medium text-slate-700">Token 预算上限</span>
                      <input
                        type="number"
                        min={10000}
                        max={5000000}
                        step={10000}
                        value={piCfg.maxTokens}
                        onChange={(e) =>
                          updatePi({ maxTokens: Math.max(10000, Math.min(5000000, Number(e.target.value) || 500000)) })
                        }
                        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                      />
                    </label>

                    <label className="space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">总超时上限</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">{piCfg.timeoutMinutes} 分钟</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={120}
                        step={1}
                        value={piCfg.timeoutMinutes}
                        onChange={(e) => updatePi({ timeoutMinutes: Number(e.target.value) })}
                        className="w-full accent-blue-600 mt-2"
                      />
                    </label>

                    <label className="space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-700">网关错误重试次数</span>
                        <span className="font-mono tabular-nums font-semibold text-slate-900">{piCfg.maxRetries} 次</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={5}
                        step={1}
                        value={piCfg.maxRetries}
                        onChange={(e) => updatePi({ maxRetries: Number(e.target.value) })}
                        className="w-full accent-blue-600 mt-2"
                      />
                    </label>

                    <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer pt-5">
                      <input
                        type="checkbox"
                        checked={piCfg.compactionEnabled}
                        onChange={(e) => updatePi({ compactionEnabled: e.target.checked })}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>启用上下文自动压缩（compaction）</span>
                    </label>
                  </div>

                  <label className="block space-y-1.5 text-xs">
                    <span className="font-medium text-slate-700">系统提示词覆盖（可选，留空使用默认）</span>
                    <textarea
                      rows={4}
                      value={piCfg.systemPrompt ?? ''}
                      onChange={(e) => updatePi({ systemPrompt: e.target.value })}
                      placeholder="留空时使用内置规则：仅在工作目录内读写、先规划再分步执行并验证、中文汇报。"
                      className="w-full resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                    />
                  </label>
                </div>
              </div>
            );
          })()}

          {activeGroup === 'models' && modelsSubTab === 'keys' && (
            <div className="space-y-4">
              {(['search', 'llm'] as const).map((cat) => {
                const items = keys.filter((k) => k.category === cat);
                if (items.length === 0) return null;
                return (
                  <div key={cat} className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                        <span>{cat === 'search' ? '一、联网搜索服务密钥' : '二、大模型服务商密钥'}</span>
                        <TipIcon>
                          {cat === 'search' ? (
                            <p>
                              Tavily 搜索密钥可直接在下方录入并保存至本地服务端安全文件，保存后立即生效，前端永不回显明文。
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              <p>
                                第三方模型服务商（Groq / NVIDIA / 智谱 GLM / DeepSeek / MiniMax）：可直接在下方录入并保存至本地服务端安全文件，保存后立即生效，前端永不回显明文。
                              </p>
                              <p>
                                Google Gemini 与自定义 OpenAI 兼容端点的密钥不在此页管理：请通过服务端环境变量{' '}
                                <code className="font-mono">GEMINI_API_KEY</code> /{' '}
                                <code className="font-mono">CUSTOM_LLM_API_KEY</code> 配置（平台 Settings &gt; Secrets）。
                              </p>
                            </div>
                          )}
                        </TipIcon>
                      </h3>
                      {cat === 'llm' && (
                        <button
                          type="button"
                          onClick={() => setModelsSubTab('gateway')}
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline whitespace-nowrap"
                        >
                          <span>返回选择模型</span>
                          <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                    </div>

                    {cat === 'search' && webSearchTool && (
                      <div className="rounded-lg border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0 text-slate-700">
                            <Globe className="w-4 h-4" strokeWidth={1.5} />
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">实时联网检索</span>
                              <span className="text-slate-300">·</span>
                              <span
                                className={`text-xs font-medium ${
                                  tavilyConfigured ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {tavilyConfigured ? 'Tavily Key 已就绪' : '请在下方配置 Tavily Key'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                              允许助手在回答新闻、行业资料或实时数据时检索公开网页并附带引用链接。
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busyKey === `tool_${webSearchTool.id}`}
                          onClick={() => handleToggleTool(webSearchTool)}
                          className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                            webSearchTool.enabled
                              ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                              : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                          }`}
                        >
                          {webSearchTool.enabled ? '已启用' : '已停用'}
                        </button>
                      </div>
                    )}

                    {items.map((item) => {
                      const valDraft = keyDrafts[item.keyId] || '';
                      const isVisible = Boolean(showKeyText[item.keyId]);
                      const isBusy = busyKey === `key_${item.keyId}`;

                      return (
                        <div
                          key={item.keyId}
                          className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-sm font-semibold text-slate-900">
                                {item.label}
                              </span>
                              <span className="text-slate-300">·</span>
                              <code className="text-[11px] font-mono text-slate-600">
                                {item.keyId}
                              </code>
                            </div>
                            <div className="flex items-center gap-1.5 text-xs shrink-0 whitespace-nowrap">
                              {item.configured ? (
                                item.verified ? (
                                  <>
                                    <CheckCircle2
                                      className="w-3.5 h-3.5 text-emerald-600"
                                      strokeWidth={1.5}
                                    />
                                    <span className="text-emerald-700 font-medium">
                                      已配置（已验证
                                      {item.maskedPreview ? ` · ${item.maskedPreview}` : ''}）
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2
                                      className="w-3.5 h-3.5 text-slate-500"
                                      strokeWidth={1.5}
                                    />
                                    <span className="text-slate-700 font-medium">
                                      已配置（{item.source === 'env' ? '环境变量' : '待验证'}
                                      {item.maskedPreview ? ` · ${item.maskedPreview}` : ''}）
                                    </span>
                                  </>
                                )
                              ) : (
                                <>
                                  <ShieldAlert
                                    className="w-3.5 h-3.5 text-amber-600"
                                    strokeWidth={1.5}
                                  />
                                  <span className="text-amber-700 font-medium">未配置</span>
                                </>
                              )}
                            </div>
                          </div>

                          <p className="text-xs text-slate-500 leading-relaxed">{item.hint}</p>

                          {item.editableInUi && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <div className="relative flex-1 min-w-[220px]">
                                <input
                                  type={isVisible ? 'text' : 'password'}
                                  value={valDraft}
                                  onChange={(e) => {
                                    const nextVal = e.target.value;
                                    setKeyDrafts((prev) => ({
                                      ...prev,
                                      [item.keyId]: nextVal,
                                    }));
                                    if (item.keyId !== 'GEMINI_API_KEY') {
                                      setKeyVerifyErrors((prev) => ({
                                        ...prev,
                                        [item.keyId]: undefined,
                                      }));
                                    }
                                  }}
                                  placeholder={
                                    item.configured
                                      ? `输入新 ${item.keyId} 覆盖当前密钥`
                                      : `粘贴你的 ${item.keyId}`
                                  }
                                  className="w-full rounded-md border border-slate-300 bg-white pl-3 pr-9 py-1.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowKeyText((prev) => ({
                                      ...prev,
                                      [item.keyId]: !prev[item.keyId],
                                    }))
                                  }
                                  aria-label={isVisible ? '隐藏密钥' : '显示密钥'}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                                >
                                  {isVisible ? (
                                    <EyeOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                                  ) : (
                                    <Eye className="w-3.5 h-3.5" strokeWidth={1.5} />
                                  )}
                                </button>
                              </div>

                              <button
                                type="button"
                                disabled={!valDraft.trim() || isBusy}
                                onClick={() =>
                                  handleSaveRuntimeKey(item.keyId as RuntimeKeyId, false)
                                }
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                              >
                                {isBusy && (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                                )}
                                <span>{isBusy && valDraft.trim() ? '测试并保存中…' : '保存密钥'}</span>
                              </button>

                              {item.source === 'settings' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleSaveRuntimeKey(item.keyId as RuntimeKeyId, true)
                                  }
                                  className="px-3 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors whitespace-nowrap"
                                >
                                  清除
                                </button>
                              )}
                            </div>
                          )}
                          {item.keyId !== 'GEMINI_API_KEY' && keyVerifyErrors[item.keyId] && (
                            <p role="alert" className="text-xs text-red-600 leading-relaxed">
                              {keyVerifyErrors[item.keyId]}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {/* 2. 技能与工作流 - 技能 */}
          {surface === 'assets' && activeGroup === 'capabilities' && capabilitiesSubTab === 'skills' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSkillDrawer((d) => (d === 'create_test' ? null : 'create_test'))}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                      skillDrawer === 'create_test'
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>AI 生成技能</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSkillDrawer((d) => (d === 'skills_sh' ? null : 'skills_sh'))}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                      skillDrawer === 'skills_sh'
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <DownloadCloud className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>从 skills.sh 导入</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSkillDrawer((d) => (d === 'templates' ? null : 'templates'))}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                      skillDrawer === 'templates'
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>预置模板库 ({templates.length})</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busyKey === 'skill_dedupe'}
                  onClick={handleDedupeSkills}
                  className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 font-medium whitespace-nowrap"
                >
                  {busyKey === 'skill_dedupe' ? '去重中...' : '技能去重合并'}
                </button>
              </div>

              {skillDrawer === 'skills_sh' && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        从 skills.sh 导入开源技能
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                        支持输入 <code className="font-mono text-slate-700">skills.sh</code> 链接（如{' '}
                        <code className="font-mono">https://skills.sh/anthropics/skills/frontend-design</code>
                        ）、Slug 或直接输入技能名称。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSkillDrawer(null)}
                      aria-label="收起导入面板"
                      className="p-1 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-4 h-4" strokeWidth={1.5} />
                    </button>
                  </div>

                  <input
                    type="text"
                    value={skillsShInput}
                    onChange={(e) => setSkillsShInput(e.target.value)}
                    placeholder="输入 skills.sh 技能名称、Slug 或完整 https://skills.sh/... 链接"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600"
                  />

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <span>常用示例:</span>
                    {[
                      'https://skills.sh/anthropics/skills/frontend-design',
                      'vercel-labs/agent-skills/react-best-practices',
                      'pdf-processing',
                    ].map((ex) => (
                      <button
                        key={ex}
                        type="button"
                        onClick={() => setSkillsShInput(ex)}
                        className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:border-slate-300 font-mono text-slate-700"
                      >
                        {ex}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      disabled={!skillsShInput.trim()}
                      onClick={() =>
                        handoff(
                          `导入技能 · ${skillsShInput.trim().slice(0, 18)}`,
                          `请帮我从 skills.sh 导入技能「${skillsShInput.trim()}」（调用 import_skills_sh 工具），注册后总结该技能的核心规则并用一个示例验证一下它的效果。`
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>转入新会话导入并测试</span>
                    </button>

                    <button
                      type="button"
                      disabled={!skillsShInput.trim() || busyKey === 'import_sh'}
                      onClick={handleImportSkillsSh}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {busyKey === 'import_sh' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                      ) : (
                        <DownloadCloud className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>立即导入并安装</span>
                    </button>
                  </div>
                </div>
              )}

              {skillDrawer === 'create_test' && (
                <div className="space-y-3">
                  <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">
                          调用大模型生成新技能并试跑验证
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          用自然语言描述目标与规约，系统会生成完整技能指令并立即用测试输入验证效果。
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSkillDrawer(null)}
                        aria-label="收起生成面板"
                        className="p-1 text-slate-400 hover:text-slate-700"
                      >
                        <X className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        技能目标与能力描述
                      </label>
                      <textarea
                        rows={3}
                        value={goalPrompt}
                        onChange={(e) => setGoalPrompt(e.target.value)}
                        placeholder="例如：创建一个「SQL 性能与表结构评审」技能，当用户给出 SQL 或表设计时，逐条排查索引缺失、N+1 查询与命名规范并给出优化版 SQL。"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        测试输入样例
                      </label>
                      <input
                        type="text"
                        value={testPrompt}
                        onChange={(e) => setTestPrompt(e.target.value)}
                        placeholder="留空自动模拟；例如：帮我评审这条 SQL：SELECT * FROM orders WHERE YEAR(created_at) = 2025;"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={!goalPrompt.trim()}
                        onClick={() =>
                          handoff(
                            '共创并测试新技能',
                            `我想创建一个新技能并立即在对话中测试：\n需求描述：${goalPrompt.trim()}\n${testPrompt.trim() ? `测试样例：${testPrompt.trim()}` : '请帮我设计一条真实测试样例'}\n请先调用 install_skill 创建注册，然后立刻执行一次实测输出并给出改进建议。`
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>转入新会话共创并测试</span>
                      </button>

                      <button
                        type="button"
                        disabled={!goalPrompt.trim() || busyKey === 'create_test'}
                        onClick={handleCreateAndTestSkill}
                        className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {busyKey === 'create_test' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                        ) : (
                          <Play className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>立即生成并运行测试</span>
                      </button>
                    </div>
                  </div>

                  {testResult && (
                    <div className="rounded-lg border border-emerald-200 bg-white p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div className="text-xs font-semibold text-slate-900">
                          测试验收结果 · {testResult.skill.name}
                        </div>
                        <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                          {testResult.durationMs}ms
                        </span>
                      </div>
                      <div className="text-xs text-slate-600">
                        <span className="font-medium text-slate-800">测试输入：</span>
                        {testResult.testPrompt}
                      </div>
                      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed max-h-52 overflow-y-auto">
                        {testResult.testOutput}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {skillDrawer === 'templates' && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">预置扩展模板库</h3>
                    <button
                      type="button"
                      onClick={() => setSkillDrawer(null)}
                      aria-label="收起模板库"
                      className="p-1 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-4 h-4" strokeWidth={1.5} />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {templates.map((tpl) => {
                      const isInstalled = installedIds.has(tpl.id);
                      return (
                        <div
                          key={tpl.id}
                          className="rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 flex flex-col justify-between gap-3"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-slate-900 truncate">
                                {tpl.name}
                              </span>
                              <span className="text-[11px] text-slate-500 shrink-0">
                                {tpl.category}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                              {tpl.description}
                            </p>
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={isInstalled || busyKey === `tpl_${tpl.id}`}
                              onClick={() => handleInstallTemplate(tpl.id)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                isInstalled
                                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border border-slate-200 bg-white text-slate-900 hover:bg-slate-50'
                              }`}
                            >
                              {busyKey === `tpl_${tpl.id}` ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                              ) : isInstalled ? (
                                <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                              ) : (
                                <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                              )}
                              <span>{isInstalled ? '已安装' : '一键安装'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 已安装技能列表始终可见 */}
              <div className="space-y-2.5">
                {skills.map((skill) => {
                  const isExpanded = expandedSkillId === skill.id;
                  const isEditing = editingSkillId === skill.id;
                  return (
                    <div
                      key={skill.id}
                      id={`edit-item-skill-${skill.id}`}
                      className={itemCardClass(isEditing)}
                    >
                      <div className="flex items-start justify-between gap-4 p-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 truncate">
                              {skill.name}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                              {skill.sourceLabel || (skill.builtIn ? '系统内置' : '自定义')}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                            {skill.description}
                          </p>
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                            {skill.triggers.length > 0 && (
                              <span className="truncate max-w-[420px]">
                                触发词: {skill.triggers.slice(0, 6).join(' / ')}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setExpandedSkillId(isExpanded ? null : skill.id)}
                              className="text-blue-600 hover:underline font-medium"
                            >
                              {isExpanded ? '收起指令' : '查看指令'}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingSkillId(null);
                              } else {
                                startEditingSkill(skill);
                                revealEditingItem(`edit-item-skill-${skill.id}`);
                              }
                            }}
                            title="在线调整此技能"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Pencil className="w-3 h-3" strokeWidth={1.5} />
                            <span>{isEditing ? '取消' : '调整'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              handoff(
                                `调整技能 · ${skill.name}`,
                                `请帮我查看并优化调整现有技能「${skill.name}」（skillId: ${skill.id}）。\n当前描述：${skill.description}\n当前指令：\n${skill.instructions}\n\n请先询问我希望侧重改进哪方面，或直接给出 2-3 条优化建议后调用 update_skill 完成更新并做一次验证测试。`
                              )
                            }
                            title="转入新会话通过对话调整此技能"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <ArrowUpRight className="w-3 h-3" strokeWidth={1.5} />
                            <span>会话调整</span>
                          </button>

                          <button
                            type="button"
                            disabled={busyKey === `toggle_${skill.id}`}
                            onClick={() => handleToggleSkill(skill)}
                            className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                              skill.enabled
                                ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {skill.enabled ? '已启用' : '已停用'}
                          </button>

                          {(!skill.builtIn || skill.overriddenBuiltIn) && (
                            <button
                              type="button"
                              disabled={busyKey === `del_${skill.id}`}
                              onClick={() => handleDeleteSkill(skill)}
                              title={skill.overriddenBuiltIn ? '恢复内置默认' : '卸载此技能'}
                              className="p-1.5 rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
                            >
                              {skill.overriddenBuiltIn ? (
                                <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {isEditing && (
                        <div className={EDIT_PANEL_CLASS}>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                技能名称
                              </label>
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                触发关键词
                              </label>
                              <input
                                type="text"
                                value={editTriggers}
                                onChange={(e) => setEditTriggers(e.target.value)}
                                placeholder="多个关键词用逗号分隔"
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              />
                            </div>
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-700 mb-1">
                              功能简介
                            </label>
                            <input
                              type="text"
                              value={editDesc}
                              onChange={(e) => setEditDesc(e.target.value)}
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-700 mb-1">
                              执行指令与输出规约
                            </label>
                            <textarea
                              rows={4}
                              value={editInstructions}
                              onChange={(e) => setEditInstructions(e.target.value)}
                              className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800"
                            />
                          </div>
                          <div className="space-y-2">
                            <div className="text-[11px] text-slate-600 font-medium">可使用能力:</div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-700">
                              {tools.map((t) => (
                                <label
                                  key={t.id}
                                  title={t.id}
                                  className="inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={editTools.includes(t.id)}
                                    onChange={(e) =>
                                      setEditTools((prev) =>
                                        e.target.checked
                                          ? [...prev, t.id]
                                          : prev.filter((x) => x !== t.id)
                                      )
                                    }
                                    className="rounded border-slate-300 text-blue-600"
                                  />
                                  <span className="text-xs">{t.name}</span>
                                </label>
                              ))}
                            </div>
                            <div className="flex justify-end pt-1">
                              <button
                                type="button"
                                disabled={busyKey === `edit_${skill.id}`}
                                onClick={() => handleSaveSkillEdit(skill.id)}
                                className="px-3.5 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                              >
                                保存调整
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {isExpanded && !isEditing && (
                        <div className="border-t border-slate-100 bg-slate-50 px-4 py-3 text-xs font-mono text-slate-700 whitespace-pre-wrap leading-relaxed">
                          {skill.instructions}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. 技能与工作流 - 工作流 */}
          {surface === 'assets' && activeGroup === 'capabilities' && capabilitiesSubTab === 'dag' && (
            <div className="space-y-4">
              <WorkflowTemplatePanel />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowDagCreate((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                    showDagCreate
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{showDagCreate ? '收起新建' : '新建工作流'}</span>
                </button>

                <button
                  type="button"
                  disabled={busyKey === 'dag_dedupe'}
                  onClick={handleDedupeDags}
                  className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs text-slate-700 hover:bg-slate-50 font-medium whitespace-nowrap"
                >
                  {busyKey === 'dag_dedupe' ? '去重中...' : '工作流去重合并'}
                </button>
              </div>

              {showDagCreate && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">新建或智能生成多阶段工作流</h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      描述希望串联的执行阶段与字数预算要求，系统将自动编排并保存，也可转入对话共同设计。
                    </p>
                  </div>
                  <textarea
                    rows={2}
                    value={dagPromptInput}
                    onChange={(e) => setDagPromptInput(e.target.value)}
                    placeholder="例如：帮我设计一个「技术架构方案评审」工作流：规划大纲与1800字预算 -> 分节拟稿 -> 核验字数 -> 红队挑刺 -> 终稿输出 DOCX。"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={!dagPromptInput.trim()}
                      onClick={() =>
                        handoff(
                          '会话创建工作流',
                          `请调用 create_dag 工具为我设计并保存如下多阶段工作流，然后简要展示各阶段结构：\n${dagPromptInput.trim()}`
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>转入新会话共创</span>
                    </button>
                    <button
                      type="button"
                      disabled={!dagPromptInput.trim() || busyKey === 'dag_compile'}
                      onClick={handleCompileNewDag}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                    >
                      {busyKey === 'dag_compile' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                      ) : (
                        <Workflow className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>立即生成并保存</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2.5">
                {dags.map((dag) => {
                  const isEditing = editingDagId === dag.id;
                  return (
                    <div
                      key={dag.id}
                      id={`edit-item-dag-${dag.id}`}
                      className={itemCardClass(isEditing)}
                    >
                      <div className="p-4 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">
                                {dag.name}
                              </span>
                              <span className="text-xs text-slate-400">·</span>
                              <span className="text-xs text-slate-500">
                                {dag.sourceLabel || (dag.builtIn ? '系统内置' : '自定义')}
                              </span>
                              {dag.defaultWordBudget && (
                                <>
                                  <span className="text-xs text-slate-400">·</span>
                                  <span className="text-[11px] font-mono tabular-nums text-blue-700">
                                    {dag.defaultWordBudget.min}~{dag.defaultWordBudget.max} 字
                                  </span>
                                </>
                              )}
                            </div>
                            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                              {dag.description}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                if (isEditing) {
                                  setEditingDagId(null);
                                } else {
                                  startEditingDag(dag);
                                  revealEditingItem(`edit-item-dag-${dag.id}`);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              <Pencil className="w-3 h-3" strokeWidth={1.5} />
                              <span>{isEditing ? '取消' : '调整'}</span>
                            </button>

                            {/* 原文写作类工作流靠附件触发，不带附件的试运行跑不到它 */}
                            {!dag.nodes.some((n) => n.role.startsWith('source_')) && (
                              <button
                                type="button"
                                onClick={() =>
                                  handoff(
                                    `试运行 · ${dag.name.slice(0, 14)}`,
                                    `请使用「${dag.name}」工作流（${dag.id}）帮我撰写一份主题为《AgentPod 轻量路由器与工作流实践》的深度报告${dag.defaultWordBudget ? `，总字数控制在 ${dag.defaultWordBudget.min}~${dag.defaultWordBudget.max} 字` : ''}。`
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <Play className="w-3 h-3" strokeWidth={1.5} />
                                <span>试运行</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={busyKey === `dag_toggle_${dag.id}`}
                              onClick={() => handleToggleDag(dag)}
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                                dag.enabled
                                  ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                  : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                              }`}
                            >
                              {dag.enabled ? '已启用' : '已停用'}
                            </button>

                            {(!dag.builtIn || dag.overriddenBuiltIn) && (
                              <button
                                type="button"
                                disabled={busyKey === `dag_del_${dag.id}`}
                                onClick={() => handleDeleteDag(dag)}
                                title={dag.overriddenBuiltIn ? '恢复内置默认工作流' : '删除此工作流'}
                                className="p-1.5 rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
                              >
                                {dag.overriddenBuiltIn ? (
                                  <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Pipeline node visualization */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {dag.nodes.map((node, idx) => (
                            <div key={node.id} className="inline-flex items-center gap-1.5">
                              <div
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] ${
                                  node.tier === 'escalation'
                                    ? 'border-indigo-200 bg-indigo-50/70 text-indigo-800'
                                    : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                                title={node.description}
                              >
                                <span className="font-medium">{node.name}</span>
                                <span className="text-[10px] opacity-75">
                                  {node.tier === 'escalation' ? '强推理' : '快速'}
                                </span>
                              </div>
                              {idx < dag.nodes.length - 1 && (
                                <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" strokeWidth={1.5} />
                              )}
                            </div>
                          ))}
                        </div>

                        {dag.triggers.length > 0 && (
                          <div className="text-[11px] text-slate-500">
                            触发词: {dag.triggers.join(' / ')}
                          </div>
                        )}
                      </div>

                      {isEditing && (
                        <div className={EDIT_PANEL_CLASS}>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                工作流名称
                              </label>
                              <input
                                type="text"
                                value={dagEditName}
                                onChange={(e) => setDagEditName(e.target.value)}
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                触发关键词
                              </label>
                              <input
                                type="text"
                                value={dagEditTriggers}
                                onChange={(e) => setDagEditTriggers(e.target.value)}
                                placeholder="多个关键词用逗号分隔"
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                工作流描述
                              </label>
                              <input
                                type="text"
                                value={dagEditDesc}
                                onChange={(e) => setDagEditDesc(e.target.value)}
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                  最小字数
                                </label>
                                <input
                                  type="number"
                                  value={dagEditMinWords}
                                  onChange={(e) => setDagEditMinWords(e.target.value)}
                                  placeholder="可选"
                                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono text-slate-900"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                  最大字数
                                </label>
                                <input
                                  type="number"
                                  value={dagEditMaxWords}
                                  onChange={(e) => setDagEditMaxWords(e.target.value)}
                                  placeholder="可选"
                                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono text-slate-900"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="space-y-2">
                            <div className="text-[11px] font-medium text-slate-700">
                              各阶段模型档位（动态采用当前全局「日常 / 复杂任务模型」配置）
                            </div>
                            {dagEditNodes.map((node, nIdx) => (
                              <div
                                key={node.id}
                                className="rounded-md border border-slate-200 bg-white p-3 space-y-2"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    value={node.name}
                                    onChange={(e) =>
                                      setDagEditNodes((prev) =>
                                        prev.map((x, i) =>
                                          i === nIdx ? { ...x, name: e.target.value } : x
                                        )
                                      )
                                    }
                                    className="flex-1 min-w-[180px] rounded border border-slate-300 px-2 py-1 text-xs font-medium text-slate-900"
                                  />
                                  <select
                                    value={node.tier}
                                    onChange={(e) =>
                                      setDagEditNodes((prev) =>
                                        prev.map((x, i) =>
                                          i === nIdx
                                            ? {
                                                ...x,
                                                tier: e.target.value as 'lightweight' | 'escalation',
                                              }
                                            : x
                                        )
                                      )
                                    }
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                                  >
                                    <option value="lightweight">快速模型</option>
                                    <option value="escalation">强推理模型</option>
                                  </select>
                                  {/* 思考强度与审核只对原文写作节点生效 */}
                                  {node.role.startsWith('source_') && (
                                    <DagThinkingSelect
                                      label="思考"
                                      value={node.thinking}
                                      onChange={(thinking) =>
                                        setDagEditNodes((prev) =>
                                          prev.map((x, i) => (i === nIdx ? { ...x, thinking } : x))
                                        )
                                      }
                                    />
                                  )}
                                  {(node.role === 'source_outline' || node.role === 'source_sections') && (
                                    <>
                                      <select
                                        aria-label="审核模型"
                                        value={node.review?.tier ?? ''}
                                        onChange={(e) => {
                                          const tier = e.target.value as '' | 'lightweight' | 'escalation';
                                          setDagEditNodes((prev) =>
                                            prev.map((x, i) =>
                                              i === nIdx ? { ...x, review: tier ? { ...x.review, tier } : undefined } : x
                                            )
                                          );
                                        }}
                                        className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800"
                                      >
                                        <option value="">不审核</option>
                                        <option value="lightweight">快速模型审核</option>
                                        <option value="escalation">强推理模型审核</option>
                                      </select>
                                      {node.review && (
                                        <DagThinkingSelect
                                          label="审核思考"
                                          value={node.review.thinking}
                                          onChange={(thinking) =>
                                            setDagEditNodes((prev) =>
                                              prev.map((x, i) =>
                                                i === nIdx && x.review ? { ...x, review: { ...x.review, thinking } } : x
                                              )
                                            )
                                          }
                                        />
                                      )}
                                    </>
                                  )}
                                </div>
                                <textarea
                                  rows={2}
                                  value={node.promptTemplate}
                                  onChange={(e) =>
                                    setDagEditNodes((prev) =>
                                      prev.map((x, i) =>
                                        i === nIdx ? { ...x, promptTemplate: e.target.value } : x
                                      )
                                    )
                                  }
                                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono text-slate-800"
                                />
                              </div>
                            ))}
                          </div>

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={busyKey === `dag_edit_${dag.id}`}
                              onClick={() => handleSaveDagEdit(dag.id)}
                              className="px-3.5 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                            >
                              保存调整
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. 路由与执行 - 权限 */}
          {activeGroup === 'execution' && executionSubTab === 'advanced' && (
            <div className="space-y-4">
              {/* 1) 防重复与冲突策略 */}
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.5} />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">新建与导入冲突处理策略</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      同时作用于技能与工作流：遇到同名或触发词高度重叠的新增定义时的处理方式。
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'replace' as ConflictPolicy,
                        title: '覆盖替换（推荐默认）',
                        desc: '同名或高重合触发词时，直接原地更新已有项，不产生重复条目',
                      },
                      {
                        id: 'block' as ConflictPolicy,
                        title: '冲突拦截提示',
                        desc: '检测到重复定义时拒绝新建，引导改用定向修改更新原项',
                      },
                      {
                        id: 'create_copy' as ConflictPolicy,
                        title: '自动保留副本',
                        desc: '保留旧版本，为新版本自动追加编号区分（适合实验对比）',
                      },
                    ]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setFeedback(null);
                        onChangeConflictPolicy(opt.id).catch((err) =>
                          setFeedback({ type: 'err', text: err instanceof Error ? err.message : '保存冲突策略失败' }),
                        );
                      }}
                      className={`text-left rounded-lg border p-3 transition-colors ${
                        conflictPolicy === opt.id
                          ? 'border-blue-600 bg-blue-50/60'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900">{opt.title}</span>
                        {conflictPolicy === opt.id && (
                          <Check className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={2} />
                        )}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* 2) 折叠的底层系统工具权限（排障/高级定制用） */}
              <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvancedTools((v) => !v)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                >
                  <div>
                    <div className="text-xs font-semibold text-slate-900">
                      底层系统工具权限（排障与高级定制，{advancedTools.length} 项）
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      包含 SQL 查询、看板渲染、文件生成、记忆写入与外部世界底层能力；日常无需改动
                    </div>
                  </div>
                  {showAdvancedTools ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.5} />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.5} />
                  )}
                </button>

                {showAdvancedTools && (
                  <div className="border-t border-slate-200 p-4 space-y-3 bg-slate-50/50">
                    <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 leading-relaxed">
                      <strong>注意：</strong>底层工具是模型执行数据分析、图表渲染、文档生成的核心接口，禁用后对应能力会失效。若需管理 ERP / MES / QMS 等外部业务系统的查询与操作权限，建议前往「资产与能力 → 接入管理」按业务系统开关。
                    </div>

                    <div className="grid grid-cols-1 gap-2.5">
                      {advancedTools.map((tool) => {
                        const Icon = TOOL_ICON_MAP[tool.id] || Wrench;
                        const isEditingTool = editingToolId === tool.id;
                        return (
                          <div
                            key={tool.id}
                            id={`edit-item-tool-${tool.id}`}
                            className={itemCardClass(isEditingTool)}
                          >
                            <div className="p-3.5 flex items-start justify-between gap-4">
                              <div className="flex items-start gap-3 min-w-0 flex-1">
                                <div className="w-7 h-7 rounded-md border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0 mt-0.5 text-slate-700">
                                  <Icon className="w-3.5 h-3.5" strokeWidth={1.5} />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-xs font-semibold text-slate-900">
                                      {tool.name}
                                    </span>
                                    <span className="text-slate-300">·</span>
                                    <span className="font-mono text-[11px] text-blue-700">{tool.id}</span>
                                    <span className="text-slate-300">·</span>
                                    <span className="text-[11px] text-slate-500">{tool.category}</span>
                                    {tool.overriddenBuiltIn && (
                                      <>
                                        <span className="text-slate-300">·</span>
                                        <span className="text-[11px] font-medium text-blue-700">
                                          已自定义
                                        </span>
                                      </>
                                    )}
                                  </div>
                                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                                    {tool.description}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isEditingTool) {
                                      setEditingToolId(null);
                                    } else {
                                      startEditingTool(tool);
                                      revealEditingItem(`edit-item-tool-${tool.id}`);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <Pencil className="w-3 h-3" strokeWidth={1.5} />
                                  <span>{isEditingTool ? '取消' : '调整'}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handoff(`测试工具 · ${tool.name}`, tool.testPromptHint)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                                  <span>测试</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={busyKey === `tool_${tool.id}`}
                                  onClick={() => handleToggleTool(tool)}
                                  className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                                    tool.enabled
                                      ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                      : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                                  }`}
                                >
                                  {tool.enabled ? '已启用' : '已停用'}
                                </button>

                                {tool.overriddenBuiltIn && (
                                  <button
                                    type="button"
                                    disabled={busyKey === `tool_reset_${tool.id}`}
                                    onClick={() => handleResetTool(tool)}
                                    title="恢复工具默认说明"
                                    className="p-1 rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                                  </button>
                                )}
                              </div>
                            </div>

                            {isEditingTool && (
                              <div className={EDIT_PANEL_CLASS}>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  <div>
                                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                      工具展示名称
                                    </label>
                                    <input
                                      type="text"
                                      value={toolEditName}
                                      onChange={(e) => setToolEditName(e.target.value)}
                                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                      参数签名摘要
                                    </label>
                                    <input
                                      type="text"
                                      value={toolEditParams}
                                      onChange={(e) => setToolEditParams(e.target.value)}
                                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900"
                                    />
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                    功能说明
                                  </label>
                                  <textarea
                                    rows={2}
                                    value={toolEditDesc}
                                    onChange={(e) => setToolEditDesc(e.target.value)}
                                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                                    快捷测试提示词
                                  </label>
                                  <input
                                    type="text"
                                    value={toolEditHint}
                                    onChange={(e) => setToolEditHint(e.target.value)}
                                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                                  />
                                </div>
                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    disabled={busyKey === `tool_edit_${tool.id}`}
                                    onClick={() => handleSaveToolEdit(tool.id)}
                                    className="px-3.5 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
                                  >
                                    保存工具调整
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
          </div>
        </div>

        {/* Footer（所有页签统一即时保存语义） */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 bg-white border-t border-slate-200">
          <div className="flex items-center gap-3 min-w-0">
            {activeGroup === 'models' && modelsSubTab === 'gateway' && (
              <button
                type="button"
                onClick={() => {
                  applyGatewaySettings(DEFAULT_GATEWAY_SETTINGS);
                  setFeedback({ type: 'ok', text: '已恢复默认模型配置并即时生效。' });
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>恢复默认模型</span>
              </button>
            )}
            <span className="text-xs text-slate-500 truncate">{footerHint}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
          >
            {surface === 'assets' ? '返回会话' : '完成'}
          </button>
        </div>
      </div>
    </div>
  );
}
