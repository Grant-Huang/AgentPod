import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Blocks,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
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
  type CognitionSnapshot,
  type ConflictPolicy,
  type DagNodeSpec,
  type DagWorkflowDefinition,
  type GatewaySettings,
  type KeyConnectionStatus,
  type ModelEndpointConfig,
  type ProviderId,
  type ProviderStatus,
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
import { WorldSettingsPanel } from './WorldSettingsPanel';
import {
  resolveSettingsRoute,
  type CapabilitiesSubTab,
  type KnowledgeSubTab,
  type ModelsSubTab,
  type SettingsGroupTab,
  type SettingsModalTab,
} from '../shared/settingsTabs';

export type { SettingsModalTab };

/**
 * 模型网关下拉框可选的服务商：内置 Google Gemini + 「密钥与连接」页管理的六家 + 本地模型。
 * Google Gemini 使用服务端 GEMINI_API_KEY（无需在密钥页录入）；本地模型不需要密钥；
 * 轻量档与重推理档各有一个编辑器，各自使用独立配置。
 */
const KEY_MANAGED_PROVIDERS: ProviderId[] = ['gemini', 'groq', 'nvidia', 'openrouter', 'zhipu', 'deepseek', 'minimax', 'local'];

/**
 * 标题旁的提示图标：鼠标悬停或键盘聚焦时显示说明（纯 CSS，无额外依赖）。
 */
function TipIcon({ children }: { children: React.ReactNode }) {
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
        className="pointer-events-none absolute left-0 top-full z-30 mt-1.5 hidden w-80 rounded-md border border-slate-200 bg-white p-3 text-xs leading-relaxed text-slate-700 shadow-lg group-hover:block group-focus-within:block"
      >
        {children}
      </span>
    </span>
  );
}

interface UnifiedSettingsModalProps {
  open: boolean;
  initialTab?: SettingsModalTab;
  settings: GatewaySettings;
  providers: ProviderStatus[];
  keys: KeyConnectionStatus[];
  dags: DagWorkflowDefinition[];
  conflictPolicy: ConflictPolicy;
  cognition: CognitionSnapshot;
  skills: SkillDefinition[];
  templates: SkillTemplate[];
  tools: ToolDefinition[];
  onClose: () => void;
  onSaveSettings: (next: GatewaySettings) => void;
  onKeysUpdated: (providers: ProviderStatus[], keys: KeyConnectionStatus[]) => void;
  onChangeConflictPolicy: (policy: ConflictPolicy) => Promise<void>;
  onRefreshDags: () => Promise<void>;
  onRefreshCognition: () => Promise<void>;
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

/** 思考强度下拉：选项来自服务端 model-capabilities.json 对当前模型的声明 */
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

  // 服务商/模型/当前设置变化后（防抖）重新查询该模型支持的等级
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
  const defaultText = info
    ? `默认（${THINKING_LABELS[info.defaultLevel]}${info.willSend || !known ? '' : '，不下发'}）`
    : '默认';

  return (
    <div>
      <label className="block text-xs font-medium text-slate-700 mb-1">思考强度</label>
      <select
        value={value.thinking && value.thinking !== 'default' ? value.thinking : 'default'}
        disabled={!known}
        onChange={(e) => onChange({ ...value, thinking: e.target.value as ThinkingSetting })}
        className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 bg-white text-slate-900 disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
      >
        <option value="default">{known ? defaultText : '由模型决定（未收录该模型的思考参数）'}</option>
        {(info?.supported ?? []).map((l) => (
          <option key={l} value={l}>
            {THINKING_LABELS[l]}
          </option>
        ))}
      </select>
      {info?.known && (info.clamped || info.note) && (
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          {info.clamped && info.applied ? `当前设置将按「${THINKING_LABELS[info.applied]}」发送。` : ''}
          {info.note}
        </p>
      )}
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
  hideThinking = false,
}: {
  title: string;
  subtitle: string;
  tierKind: 'small' | 'large';
  value: ModelEndpointConfig;
  providers: ProviderStatus[];
  onChange: (next: ModelEndpointConfig) => void;
  onJumpToKeys?: () => void;
  /** 对照实验里"换模型"时思考强度沿用全局，不在这里改，隐藏以免误导 */
  hideThinking?: boolean;
}) {
  const selectedProvider = providers.find((p) => p.provider === value.provider) || providers[0];
  // local 的默认地址按档位区分；其他 provider 只有一个默认地址
  const tierDefaultUrl =
    (tierKind === 'small'
      ? selectedProvider?.defaultBaseUrls?.lightweight
      : selectedProvider?.defaultBaseUrls?.escalation) ?? selectedProvider?.defaultBaseUrl;
  const suggestedModels =
    tierKind === 'small'
      ? selectedProvider?.suggestedSmallModels || []
      : selectedProvider?.suggestedLargeModels || [];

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

  return (
    <div className="rounded-lg border border-slate-200 p-4 space-y-3 bg-white">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        </div>

        {selectedProvider && (
          <div className="flex items-center gap-1.5 text-xs shrink-0">
            {selectedProvider.configured ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                <span className="text-emerald-700 font-medium">
                  {selectedProvider.provider === 'local' ? '本地端点模式' : '服务端密钥就绪'}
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

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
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
            {/* 已保存的设置若仍是自定义端点（旧配置或环境变量方案），保留为当前项，避免下拉显示错乱 */}
            {!KEY_MANAGED_PROVIDERS.includes(value.provider) && (
              <option value={value.provider} disabled>
                {(selectedProvider?.label ?? value.provider) + '（当前，已不可再选）'}
              </option>
            )}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            模型 ID（支持自定义输入）
          </label>
          <input
            type="text"
            value={value.modelId}
            onChange={(e) => onChange({ ...value, modelId: e.target.value, label: e.target.value })}
            placeholder="输入或点击下方预设模型"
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
      </div>

      {suggestedModels.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-500 mr-1">推荐模型:</span>
          {suggestedModels.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onChange({ ...value, modelId: m, label: m })}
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

      {selectedProvider && !selectedProvider.configured && selectedProvider.requiresKey && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
            <span>
              {selectedProvider.provider === 'gemini' ? (
                <>
                  当前未检测到环境变量 <code className="font-mono">GEMINI_API_KEY</code>
                  。请在 AI Studio 左侧/右上角环境变量 <strong>Secrets</strong> 面板添加，或切换至已配置密钥的第三方服务商。
                </>
              ) : (
                <>
                  当前未配置密钥 <code className="font-mono">{selectedProvider.envVarName}</code>
                  ，运行时无法调用该端点。
                </>
              )}
            </span>
          </div>
          {onJumpToKeys && (
            <button
              type="button"
              onClick={onJumpToKeys}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-300 bg-white text-amber-900 font-medium hover:bg-amber-50 transition-colors whitespace-nowrap shrink-0"
            >
              <span>
                {selectedProvider.provider === 'gemini'
                  ? '查看密钥与连接状态'
                  : '前往「密钥与连接」配置'}
              </span>
              <ArrowUpRight className="w-3 h-3" strokeWidth={1.5} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function UnifiedSettingsModal({
  open,
  initialTab = 'gateway',
  settings,
  providers,
  keys,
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
  const [capabilitiesSubTab, setCapabilitiesSubTab] = useState<CapabilitiesSubTab>(
    initialRoute.group === 'capabilities' ? (initialRoute.section as CapabilitiesSubTab) : 'skills'
  );
  const [knowledgeSubTab, setKnowledgeSubTab] = useState<KnowledgeSubTab>(
    initialRoute.group === 'knowledge' ? (initialRoute.section as KnowledgeSubTab) : 'cognition'
  );
  const [draft, setDraft] = useState<GatewaySettings>(settings);

  const navigateTo = (tab: SettingsModalTab) => {
    const route = resolveSettingsRoute(tab);
    setActiveGroup(route.group);
    if (route.group === 'models') setModelsSubTab(route.section as ModelsSubTab);
    else if (route.group === 'capabilities') setCapabilitiesSubTab(route.section as CapabilitiesSubTab);
    else if (route.group === 'knowledge') setKnowledgeSubTab(route.section as KnowledgeSubTab);
  };

  // Runtime key drafts (never prefilled with plaintext secrets)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [showKeyText, setShowKeyText] = useState<Record<string, boolean>>({});

  // DAG states
  const [dagSubTab, setDagSubTab] = useState<'installed' | 'create'>('installed');
  const [dagPromptInput, setDagPromptInput] = useState('');
  const [editingDagId, setEditingDagId] = useState<string | null>(null);
  const [dagEditName, setDagEditName] = useState('');
  const [dagEditDesc, setDagEditDesc] = useState('');
  const [dagEditTriggers, setDagEditTriggers] = useState('');
  const [dagEditMinWords, setDagEditMinWords] = useState('');
  const [dagEditMaxWords, setDagEditMaxWords] = useState('');
  const [dagEditNodes, setDagEditNodes] = useState<DagNodeSpec[]>([]);

  // Skill states
  const [skillSubTab, setSkillSubTab] = useState<'installed' | 'skills_sh' | 'create_test' | 'templates'>('installed');
  const [skillsShInput, setSkillsShInput] = useState('');
  const [goalPrompt, setGoalPrompt] = useState('');
  const [testPrompt, setTestPrompt] = useState('');
  const [testResult, setTestResult] = useState<SkillTestResult | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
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

  useEffect(() => {
    if (open) {
      navigateTo(initialTab);
      setDraft(settings);
      setFeedback(null);
      setKeyDrafts({});
      onRefreshDags();
      onRefreshSkills();
      onRefreshTools();
    }
  }, [open, initialTab, settings, onRefreshDags, onRefreshSkills, onRefreshTools]);

  if (!open) return null;

  const installedIds = new Set(skills.map((s) => s.id));

  /**
   * DAG / 技能 / 工具 三个列表共用的“调整中”样式：
   * 被调整的条目整张卡片变色（淡蓝底 + 蓝色描边），编辑面板紧接在该条目下方展开，
   * 一眼就能看出正在调整哪一项。
   */
  const itemCardClass = (editing: boolean) =>
    `rounded-lg border overflow-hidden transition-colors ${
      editing ? 'border-blue-300 bg-blue-50/60 ring-1 ring-blue-200' : 'border-slate-200 bg-white'
    }`;
  const EDIT_PANEL_CLASS = 'border-t border-blue-200 bg-blue-100/40 p-4 space-y-3';
  /** 点“调整”后把该条目滚到可视区顶部，让它和紧随其下的编辑面板同时可见（面板较高时不必再手动找） */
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
      if (!res.ok) throw new Error('更新技能状态失败');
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
      if (!res.ok) throw new Error('操作失败');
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
      setSkillSubTab('installed');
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
    try {
      const res = await fetch(`/api/tools/${encodeURIComponent(tool.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !tool.enabled }),
      });
      if (res.ok) {
        await onRefreshTools();
      }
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
      if (!res.ok) throw new Error('恢复工具默认配置失败');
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
      if (!res.ok) throw new Error(data.error || 'DAG 保存失败');
      await onRefreshDags();
      setEditingDagId(null);
      setFeedback({ type: 'ok', text: `已保存对 DAG「${data.dag?.name || dagId}」的调整。` });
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
      if (res.ok) await onRefreshDags();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteDag = async (dag: DagWorkflowDefinition) => {
    setBusyKey(`dag_del_${dag.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/dags/${encodeURIComponent(dag.id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('操作失败');
      await onRefreshDags();
      setFeedback({
        type: 'ok',
        text: dag.overriddenBuiltIn
          ? `已将内置 DAG「${dag.name}」恢复为默认状态。`
          : `已删除自定义 DAG「${dag.name}」。`,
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
      if (!res.ok) throw new Error(data.error || '编译 DAG 失败');
      await onRefreshDags();
      setDagPromptInput('');
      setFeedback({
        type: 'ok',
        text:
          data.governanceAction === 'replaced'
            ? `防重策略已生效：覆盖更新了同类 DAG「${data.dag?.name}」。`
            : `已编译并持久化 DAG「${data.dag?.name}」（共 ${data.dag?.nodes?.length || 0} 个节点）。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '编译 DAG 失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDedupeDags = async () => {
    setBusyKey('dag_dedupe');
    setFeedback(null);
    try {
      const res = await fetch('/api/dags/dedupe', { method: 'POST' });
      const data = await res.json();
      await onRefreshDags();
      setFeedback({
        type: 'ok',
        text:
          data.removedCount > 0
            ? `已去重合并 ${data.removedCount} 个重复 DAG：${(data.mergedNames || []).join('；')}`
            : '当前所有 DAG 无重复冲突。',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDedupeSkills = async () => {
    setBusyKey('skill_dedupe');
    setFeedback(null);
    try {
      const res = await fetch('/api/skills/dedupe', { method: 'POST' });
      const data = await res.json();
      await onRefreshSkills();
      setFeedback({
        type: 'ok',
        text:
          data.removedCount > 0
            ? `已去重合并 ${data.removedCount} 个重复技能：${(data.mergedNames || []).join('；')}`
            : '当前技能中心无重复或高度重叠技能。',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveRuntimeKey = async (keyId: RuntimeKeyId, clear = false) => {
    const val = clear ? '' : (keyDrafts[keyId] || '').trim();
    if (!clear && !val) return;
    setBusyKey(`key_${keyId}`);
    setFeedback(null);
    try {
      const res = await fetch('/api/gateway/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: { [keyId]: val } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '密钥保存失败');
      if (Array.isArray(data.providers) && Array.isArray(data.keys)) {
        onKeysUpdated(data.providers, data.keys);
      }
      setKeyDrafts((prev) => ({ ...prev, [keyId]: '' }));
      setFeedback({
        type: 'ok',
        text: clear
          ? `已清除本地配置的 ${keyId}。`
          : `已保存 ${keyId}（仅服务端持久化，前端不回显明文）。`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : '密钥更新失败' });
    } finally {
      setBusyKey(null);
    }
  };

  const handoff = (title: string, prompt: string) => {
    onClose();
    onHandoffToNewSession(title, prompt);
  };

  const tavilyConfigured = Boolean(keys.find((k) => k.keyId === 'TAVILY_API_KEY')?.configured);
  const configuredKeyCount = keys.filter((k) => k.configured).length;
  const activeMemoryCount = cognition.memories.filter((m) => m.status === 'active').length;
  const gatewayDirty = JSON.stringify(draft) !== JSON.stringify(settings);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unified-settings-title"
    >
      <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header + 4 Primary Tabs */}
        <div className="bg-white border-b border-slate-200 px-5 pt-4">
          <div className="flex items-center justify-between gap-4 pb-3">
            <div>
              <h2 id="unified-settings-title" className="text-base font-semibold text-slate-900">
                工作台系统设置
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                模型网关与密钥 · 技能工具与工作流编排 · 记忆认知与词典 · 外部世界适配器
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              aria-label="关闭设置"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto" role="tablist" aria-label="系统设置分类">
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
              <span>模型与密钥</span>
              <span className="text-[11px] text-slate-400 tabular-nums">
                ({configuredKeyCount}/{keys.length})
              </span>
              {gatewayDirty && <span className="w-1.5 h-1.5 rounded-full bg-blue-600" title="模型路由有未保存修改" />}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'capabilities'}
              onClick={() => setActiveGroup('capabilities')}
              data-testid="settings-tab-capabilities"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeGroup === 'capabilities'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>技能与编排</span>
              <span className="text-[11px] text-slate-400 tabular-nums">
                ({skills.length + tools.length + dags.length})
              </span>
            </button>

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
              <span>知识与词典</span>
              <span className="text-[11px] text-slate-400 tabular-nums">({activeMemoryCount})</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeGroup === 'world'}
              onClick={() => setActiveGroup('world')}
              data-testid="settings-tab-world"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeGroup === 'world'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Globe className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>外部世界</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {feedback && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
                feedback.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              <span>{feedback.text}</span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="text-current opacity-70 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}

          {/* Secondary segmented nav for consolidated groups */}
          {activeGroup === 'models' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70">
                <button
                  type="button"
                  onClick={() => setModelsSubTab('gateway')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    modelsSubTab === 'gateway'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>模型路由与熔断</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModelsSubTab('keys')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    modelsSubTab === 'keys'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5 text-amber-600" strokeWidth={1.5} />
                  <span>服务商与搜索密钥</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {configuredKeyCount}/{keys.length}
                  </span>
                </button>
              </div>
              {modelsSubTab === 'keys' && gatewayDirty && (
                <span className="text-[11px] text-blue-700 font-medium">
                  双层模型配置有未保存修改（可在下方直接保存）
                </span>
              )}
            </div>
          )}

          {activeGroup === 'capabilities' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70">
                <button
                  type="button"
                  onClick={() => setCapabilitiesSubTab('skills')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    capabilitiesSubTab === 'skills'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Blocks className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>技能中心</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{skills.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCapabilitiesSubTab('tools')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    capabilitiesSubTab === 'tools'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Wrench className="w-3.5 h-3.5 text-slate-700" strokeWidth={1.5} />
                  <span>工具中心</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{tools.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCapabilitiesSubTab('dag')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    capabilitiesSubTab === 'dag'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Workflow className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                  <span>工作流 DAG</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{dags.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCapabilitiesSubTab('policy')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    capabilitiesSubTab === 'policy'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" strokeWidth={1.5} />
                  <span>防重与冲突策略</span>
                </button>
              </div>
            </div>
          )}

          {activeGroup === 'knowledge' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70">
                <button
                  type="button"
                  onClick={() => setKnowledgeSubTab('cognition')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    knowledgeSubTab === 'cognition'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Brain className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
                  <span>记忆 · Soul · Taste</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">{activeMemoryCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setKnowledgeSubTab('glossary')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    knowledgeSubTab === 'glossary'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 text-indigo-600" strokeWidth={1.5} />
                  <span>会议词典</span>
                </button>
              </div>
            </div>
          )}

          {activeGroup === 'knowledge' && knowledgeSubTab === 'cognition' && (
            <CognitionSettingsPanel
              snapshot={cognition}
              onRefreshCognition={onRefreshCognition}
              onFeedback={setFeedback}
              onHandoff={handoff}
            />
          )}

          {activeGroup === 'knowledge' && knowledgeSubTab === 'glossary' && (
            <GlossaryPanel onFeedback={setFeedback} />
          )}

          {activeGroup === 'world' && <WorldSettingsPanel onFeedback={setFeedback} gatewaySettings={settings} />}

          {activeGroup === 'models' && modelsSubTab === 'gateway' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
                <span>
                  系统严格双层调度：轻量层默认<code className="font-mono text-slate-800">关闭</code>思考，强推理层默认{' '}
                  <code className="font-mono text-slate-800">high</code>（模型不支持时按其能力就近降级，可在每个档位的「思考强度」单独调整）；模型密钥与 Tavily 搜索密钥在「服务商与搜索密钥」统一配置。
                </span>
                <button
                  type="button"
                  onClick={() => setModelsSubTab('keys')}
                  className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>前往配置密钥</span>
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>

              <TierEditor
                title="一、轻量小模型层（主路由 · Fast Tier）"
                subtitle="优先承担意图确认、技能路由、Tavily 搜索摘要、常规 SQL 与文档问答（思考默认：关闭）。"
                tierKind="small"
                value={draft.lightweight}
                providers={providers}
                onChange={(lightweight) => setDraft((d) => ({ ...d, lightweight }))}
                onJumpToKeys={() => setModelsSubTab('keys')}
              />

              <TierEditor
                title="二、强推理大模型层（熔断升级 · Escalation Tier）"
                subtitle="当轻量模型 SQL 连续失败或超出推理步数上限时，自动读取交接摘要接管任务（思考默认：High）。"
                tierKind="large"
                value={draft.escalation}
                providers={providers}
                onChange={(escalation) => setDraft((d) => ({ ...d, escalation }))}
                onJumpToKeys={() => setModelsSubTab('keys')}
              />

              <div className="rounded-lg border border-slate-200 p-4 bg-white space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">三、步数熔断与升级交接策略</h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      确定性计数器拦截小模型死循环，不依赖模型自我评估
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-medium text-slate-800">
                    <input
                      type="checkbox"
                      checked={draft.autoEscalate}
                      onChange={(e) => setDraft((d) => ({ ...d, autoEscalate: e.target.checked }))}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span>启用自动熔断升级</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700">轻量层最大推理步数</span>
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
                      onChange={(e) => setDraft((d) => ({ ...d, maxSteps: Number(e.target.value) }))}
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
                        setDraft((d) => ({ ...d, sqlErrorThreshold: Number(e.target.value) }))
                      }
                      className="w-full accent-blue-600"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeGroup === 'models' && modelsSubTab === 'keys' && (
            <div className="space-y-4">
              {(['search', 'llm'] as const).map((cat) => {
                const items = keys.filter((k) => k.category === cat);
                if (items.length === 0) return null;
                return (
                  <div key={cat} className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 uppercase tracking-wider">
                        <span>{cat === 'search' ? '一、联网搜索服务密钥' : '二、大模型网关与服务商密钥'}</span>
                        <TipIcon>
                          {cat === 'search' ? (
                            <p>
                              Tavily 搜索密钥可直接在下方录入并保存至本地服务端安全文件，保存后立即生效，前端永不回显明文。
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              <p>
                                第三方模型服务商（Groq / NVIDIA / OpenRouter / 智谱 GLM / DeepSeek / MiniMax）：可直接在下方录入并保存至本地服务端安全文件，保存后立即生效，前端永不回显明文。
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
                          className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                        >
                          <span>返回模型网关切换模型</span>
                          <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      )}
                    </div>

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
                              <code className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                {item.keyId}
                              </code>
                            </div>
                            <div className="flex items-center gap-1.5 text-xs shrink-0">
                              {item.configured ? (
                                <>
                                  <CheckCircle2
                                    className="w-3.5 h-3.5 text-emerald-600"
                                    strokeWidth={1.5}
                                  />
                                  <span className="text-emerald-700 font-medium">
                                    已配置（{item.source === 'env' ? '环境变量' : '工作台已保存'}
                                    {item.maskedPreview ? ` · ${item.maskedPreview}` : ''}）
                                  </span>
                                </>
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
                                  onChange={(e) =>
                                    setKeyDrafts((prev) => ({
                                      ...prev,
                                      [item.keyId]: e.target.value,
                                    }))
                                  }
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
                                <span>保存密钥</span>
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
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {activeGroup === 'capabilities' && capabilitiesSubTab === 'dag' && (
            <div className="space-y-4">
              {/* 子导航：与技能中心对齐（已安装与调整 / 新建），右侧是去重合并 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { id: 'installed', label: `已安装与调整 (${dags.length})` },
                    { id: 'create', label: '新建' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDagSubTab(item.id as 'installed' | 'create')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                        dagSubTab === item.id
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    disabled={busyKey === 'dag_dedupe'}
                    onClick={handleDedupeDags}
                    className="px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium"
                  >
                    {busyKey === 'dag_dedupe' ? '去重中...' : 'DAG 去重合并'}
                  </button>
                </div>
              </div>

              {dagSubTab === 'create' && (
                <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">新建或智能编译 DAG 状态机</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        输入自然语言描述节点阶段与字数控制目标，系统自动编译为可复用状态机，也可直接在会话里对话创建。
                      </p>
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    value={dagPromptInput}
                    onChange={(e) => setDagPromptInput(e.target.value)}
                    placeholder="例如：帮我设计一个「技术架构方案评审」DAG：Planner 拆解模块与1800字预算 -> SectionWriter 分节拟稿 -> BudgetTracker 控制字数 -> Verifier 安全红队挑刺 -> Reviewer 统稿输出 DOCX。"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={!dagPromptInput.trim()}
                      onClick={() =>
                        handoff(
                          '会话创建 DAG',
                          `请调用 create_dag 工具为我设计并保存如下多阶段 DAG 状态机，然后简要展示节点流转结构：\n${dagPromptInput.trim()}`
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>转入新会话共创 DAG</span>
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
                      <span>立即编译并保存</span>
                    </button>
                  </div>
                </div>
              )}

              {dagSubTab === 'installed' && (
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
                              <code className="text-[11px] font-mono text-slate-500">{dag.id}</code>
                              <span className="text-xs text-slate-400">·</span>
                              <span className="text-xs text-slate-500">
                                {dag.sourceLabel || (dag.builtIn ? '系统内置 DAG' : '自定义 DAG')}
                              </span>
                              {dag.defaultWordBudget && (
                                <span className="px-2 py-0.5 rounded border border-blue-200 bg-blue-50 text-[11px] font-mono text-blue-700">
                                  {dag.defaultWordBudget.min}~{dag.defaultWordBudget.max} 字
                                </span>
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

                            <button
                              type="button"
                              onClick={() =>
                                handoff(
                                  `运行 DAG · ${dag.name.slice(0, 14)}`,
                                  `请使用「${dag.name}」工作流（${dag.id}）帮我撰写一份主题为《AgentPod 轻量路由器与 DAG 状态机架构实践》的深度报告${dag.defaultWordBudget ? `，总字数控制在 ${dag.defaultWordBudget.min}~${dag.defaultWordBudget.max} 字` : ''}。`
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              <Play className="w-3 h-3" strokeWidth={1.5} />
                              <span>试运行</span>
                            </button>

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
                                title={dag.overriddenBuiltIn ? '恢复内置默认 DAG' : '删除此 DAG'}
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
                                  {node.tier === 'escalation' ? '强推理' : '轻量'}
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
                                DAG 名称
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
                                触发关键词（逗号分隔）
                              </label>
                              <input
                                type="text"
                                value={dagEditTriggers}
                                onChange={(e) => setDagEditTriggers(e.target.value)}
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
                              节点执行编排与模型层级（不写死模型，动态取系统双层配置）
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
                                    <option value="lightweight">轻量模型层 (Low/Min)</option>
                                    <option value="escalation">强推理模型层 (High)</option>
                                  </select>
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
                              保存 DAG 调整
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              )}
            </div>
          )}

          {activeGroup === 'capabilities' && capabilitiesSubTab === 'policy' && (
            <div className="space-y-4">
              {/* 全局设置：目前只有「防重复与冲突替换策略」，对 DAG 与技能同时生效 */}
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.5} />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">防重复与冲突替换策略</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      全局作用于工作流 DAG 与技能：新建时遇到同名或高重合触发词的处理方式。DAG 保存在服务端{' '}
                      <code className="font-mono">.agentpod_dags.json</code>，跨会话与 A/B 对比永久复用。
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'replace' as ConflictPolicy,
                        title: '覆盖替换（推荐默认）',
                        desc: '同名或高重合触发词时，直接原地更新已有 DAG/Skill，绝不产生重复项',
                      },
                      {
                        id: 'block' as ConflictPolicy,
                        title: '冲突拦截提示',
                        desc: '检测到重复定义时拒绝新建，强制模型或用户改为调用 update 定向修改',
                      },
                      {
                        id: 'create_copy' as ConflictPolicy,
                        title: '自动保留副本',
                        desc: '保留旧版本，为新版本自动追加序号区分（适合实验对比）',
                      },
                    ]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeConflictPolicy(opt.id)}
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
            </div>
          )}

          {activeGroup === 'capabilities' && capabilitiesSubTab === 'skills' && (
            <div className="space-y-4">
              {/* Sub-navigation inside Skill Center + Dedupe Governance */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { id: 'installed', label: `已安装与调整 (${skills.length})` },
                    { id: 'skills_sh', label: '从 skills.sh 导入' },
                    { id: 'create_test', label: '大模型创建并测试' },
                    { id: 'templates', label: '扩展模板库' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        setSkillSubTab(
                          item.id as 'installed' | 'skills_sh' | 'create_test' | 'templates'
                        )
                      }
                      className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                        skillSubTab === item.id
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    disabled={busyKey === 'skill_dedupe'}
                    onClick={handleDedupeSkills}
                    className="px-2.5 py-1 rounded border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium"
                  >
                    {busyKey === 'skill_dedupe' ? '去重中...' : '技能去重合并'}
                  </button>
                </div>
              </div>

              {skillSubTab === 'skills_sh' && (
                <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        从 skills.sh 导入开源 Agent Skill
                      </h3>
                      <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                        支持输入 <code className="font-mono text-slate-700">skills.sh</code> 链接（如{' '}
                        <code className="font-mono">https://skills.sh/anthropics/skills/frontend-design</code>
                        ）、Slug（如 <code className="font-mono">vercel-labs/agent-skills/pptx</code>）或直接输入技能名称。
                      </p>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={skillsShInput}
                    onChange={(e) => setSkillsShInput(e.target.value)}
                    placeholder="输入 skills.sh 技能名称、Slug 或完整 https://skills.sh/... 链接"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-mono text-slate-900 focus:outline-none focus:border-blue-600"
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
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                      <span>转入新会话导入并测试</span>
                    </button>

                    <button
                      type="button"
                      disabled={!skillsShInput.trim() || busyKey === 'import_sh'}
                      onClick={handleImportSkillsSh}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {busyKey === 'import_sh' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                      ) : (
                        <DownloadCloud className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      <span>立即抓取编译并安装</span>
                    </button>
                  </div>
                </div>
              )}

              {skillSubTab === 'create_test' && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3.5">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        调用大模型创建新技能并沙箱测试
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        描述你的需求，系统会调用强推理模型生成完整 Skill 指令规约，并立即使用测试样例试运行验证效果。
                      </p>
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
                        测试输入样例（可选，留空将自动模拟业务输入）
                      </label>
                      <input
                        type="text"
                        value={testPrompt}
                        onChange={(e) => setTestPrompt(e.target.value)}
                        placeholder="例如：帮我评审这条 SQL：SELECT * FROM orders WHERE YEAR(created_at) = 2025;"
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
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md border border-slate-300 bg-white text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                        <span>转入新会话共创并测试</span>
                      </button>

                      <button
                        type="button"
                        disabled={!goalPrompt.trim() || busyKey === 'create_test'}
                        onClick={handleCreateAndTestSkill}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {busyKey === 'create_test' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                        ) : (
                          <Play className="w-3.5 h-3.5" strokeWidth={1.5} />
                        )}
                        <span>立即创建并运行测试</span>
                      </button>
                    </div>
                  </div>

                  {testResult && (
                    <div className="rounded-lg border border-emerald-200 bg-white p-4 space-y-2.5">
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
                      <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed max-h-60 overflow-y-auto">
                        {testResult.testOutput}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {skillSubTab === 'installed' && (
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
                              <span>工具: {skill.tools.join(', ')}</span>
                              {skill.triggers.length > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="truncate max-w-[360px]">
                                    触发词: {skill.triggers.slice(0, 6).join(' / ')}
                                  </span>
                                </>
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
                                  触发关键词（逗号分隔）
                                </label>
                                <input
                                  type="text"
                                  value={editTriggers}
                                  onChange={(e) => setEditTriggers(e.target.value)}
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
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                                <span className="text-[11px] text-slate-500">关联工具:</span>
                                {(['run_sql', 'emit_report_ui', 'web_search', 'create_artifact'] as SkillToolId[]).map(
                                  (tid) => (
                                    <label key={tid} className="inline-flex items-center gap-1 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={editTools.includes(tid)}
                                        onChange={(e) =>
                                          setEditTools((prev) =>
                                            e.target.checked
                                              ? [...prev, tid]
                                              : prev.filter((x) => x !== tid)
                                          )
                                        }
                                        className="rounded border-slate-300 text-blue-600"
                                      />
                                      <span className="font-mono text-[11px]">{tid}</span>
                                    </label>
                                  )
                                )}
                              </div>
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
              )}

              {skillSubTab === 'templates' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {templates.map((tpl) => {
                    const isInstalled = installedIds.has(tpl.id);
                    return (
                      <div
                        key={tpl.id}
                        className="rounded-lg border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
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
                          <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                            {tpl.description}
                          </p>
                          <div className="mt-2 text-[11px] font-mono text-slate-400">
                            工具: {tpl.tools.join(' · ')}
                          </div>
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
              )}
            </div>
          )}

              {activeGroup === 'capabilities' && capabilitiesSubTab === 'tools' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 leading-relaxed">
                <span>
                  工具中心控制 Agent 运行时可调用的底层原子工具权限。其中联网检索（web_search）使用 Tavily + 系统轻量模型摘要。
                </span>
                <button
                  type="button"
                  onClick={() => navigateTo('keys')}
                  className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
                >
                  <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>{tavilyConfigured ? '管理 Tavily Key' : '配置 Tavily Key'}</span>
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                {tools.map((tool) => {
                  const Icon = TOOL_ICON_MAP[tool.id] || Wrench;
                  const isEditingTool = editingToolId === tool.id;
                  return (
                    <div
                      key={tool.id}
                      id={`edit-item-tool-${tool.id}`}
                      className={itemCardClass(isEditingTool)}
                    >
                      <div className="p-4 flex items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center shrink-0 mt-0.5 text-slate-700">
                            <Icon className="w-4 h-4" strokeWidth={1.5} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-slate-900">
                                {tool.name}
                              </span>
                              <span className="text-xs text-slate-400">·</span>
                              <span className="font-mono text-xs text-blue-700">{tool.id}</span>
                              <span className="text-xs text-slate-400">·</span>
                              <span className="text-xs text-slate-500">{tool.category}</span>
                              {tool.overriddenBuiltIn && (
                                <span className="px-1.5 py-0.5 rounded border border-blue-200 bg-blue-50 text-[10px] font-medium text-blue-700">
                                  已自定义持久化
                                </span>
                              )}
                              {tool.id === 'web_search' && (
                                <button
                                  type="button"
                                  onClick={() => navigateTo('keys')}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                                    tavilyConfigured
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                  }`}
                                >
                                  <span>
                                    {tavilyConfigured ? 'Tavily Key 已就绪' : '未配置 Tavily Key →'}
                                  </span>
                                </button>
                              )}
                            </div>
                            <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                              {tool.description}
                            </p>
                            <div className="mt-1.5 text-[11px] font-mono text-slate-400 truncate">
                              参数签名: ({tool.parametersSummary})
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              {
                                if (isEditingTool) {
                                  setEditingToolId(null);
                                } else {
                                  startEditingTool(tool);
                                  revealEditingItem(`edit-item-tool-${tool.id}`);
                                }
                              }
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Pencil className="w-3 h-3" strokeWidth={1.5} />
                            <span>{isEditingTool ? '取消' : '调整'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handoff(`测试工具 · ${tool.name}`, tool.testPromptHint)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                            <span>测试</span>
                          </button>

                          <button
                            type="button"
                            disabled={busyKey === `tool_${tool.id}`}
                            onClick={() => handleToggleTool(tool)}
                            className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                              tool.enabled
                                ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'
                            }`}
                          >
                            {tool.enabled ? '已启用' : '已禁用'}
                          </button>

                          {tool.overriddenBuiltIn && (
                            <button
                              type="button"
                              disabled={busyKey === `tool_reset_${tool.id}`}
                              onClick={() => handleResetTool(tool)}
                              title="恢复工具默认说明"
                              className="p-1.5 rounded-md border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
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

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-white border-t border-slate-200">
          {activeGroup === 'models' && (modelsSubTab === 'gateway' || gatewayDirty) ? (
            <>
              <button
                type="button"
                onClick={() => setDraft(DEFAULT_GATEWAY_SETTINGS)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-md hover:bg-slate-100 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>恢复默认模型配置</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSaveSettings(draft);
                    onClose();
                  }}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors"
                >
                  保存并应用
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="text-xs text-slate-500">
                提示：涉及技能创建、skills.sh 导入或微调均可直接点击「转入新会话」在对话中完成
              </span>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
              >
                完成
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
