import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Blocks,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  DownloadCloud,
  FileCode2,
  Globe,
  Info,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type GatewaySettings,
  type ModelEndpointConfig,
  type ProviderId,
  type ProviderStatus,
  type SkillDefinition,
  type SkillTemplate,
  type SkillTestResult,
  type SkillToolId,
  type ToolDefinition,
} from '../shared/types';

export type SettingsModalTab = 'gateway' | 'skills' | 'tools';

interface UnifiedSettingsModalProps {
  open: boolean;
  initialTab?: SettingsModalTab;
  settings: GatewaySettings;
  providers: ProviderStatus[];
  skills: SkillDefinition[];
  templates: SkillTemplate[];
  tools: ToolDefinition[];
  onClose: () => void;
  onSaveSettings: (next: GatewaySettings) => void;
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
};

function TierEditor({
  title,
  subtitle,
  tierKind,
  value,
  providers,
  onChange,
}: {
  title: string;
  subtitle: string;
  tierKind: 'small' | 'large';
  value: ModelEndpointConfig;
  providers: ProviderStatus[];
  onChange: (next: ModelEndpointConfig) => void;
}) {
  const selectedProvider = providers.find((p) => p.provider === value.provider) || providers[0];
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
          ? meta?.defaultBaseUrl || ''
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
            {providers.map((p) => (
              <option key={p.provider} value={p.provider}>
                {p.label}
              </option>
            ))}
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
            value={value.baseUrl ?? selectedProvider?.defaultBaseUrl ?? ''}
            onChange={(e) => onChange({ ...value, baseUrl: e.target.value })}
            placeholder={selectedProvider?.defaultBaseUrl}
            className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />
        </div>
      )}

      {selectedProvider && !selectedProvider.configured && selectedProvider.requiresKey && (
        <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>
            当前未检测到环境变量 <code className="font-mono">{selectedProvider.envVarName}</code>
            。请在平台 <strong>Settings &gt; Secrets</strong> 中添加该密钥，若启用自动熔断，运行时将自动兜底升级至备用强模型。
          </span>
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
  skills,
  templates,
  tools,
  onClose,
  onSaveSettings,
  onRefreshSkills,
  onRefreshTools,
  onHandoffToNewSession,
}: UnifiedSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab);
  const [draft, setDraft] = useState<GatewaySettings>(settings);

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

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setDraft(settings);
      setFeedback(null);
      onRefreshSkills();
      onRefreshTools();
    }
  }, [open, initialTab, settings, onRefreshSkills, onRefreshTools]);

  if (!open) return null;

  const installedIds = new Set(skills.map((s) => s.id));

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

  const handoff = (title: string, prompt: string) => {
    onClose();
    onHandoffToNewSession(title, prompt);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unified-settings-title"
    >
      <div className="w-full max-w-4xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Modal Header + Primary Tabs */}
        <div className="bg-white border-b border-slate-200 px-5 pt-4">
          <div className="flex items-center justify-between gap-4 pb-3">
            <div>
              <h2 id="unified-settings-title" className="text-base font-semibold text-slate-900">
                工作台系统设置
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                统一管理双层模型网关与熔断器、技能中心（支持 skills.sh 导入 / 共创测试 / 调整）及工具中心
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

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('gateway')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'gateway'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>模型网关</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('skills')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'skills'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Blocks className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>技能中心</span>
              <span className="text-[11px] text-slate-400 tabular-nums">({skills.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('tools')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'tools'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Wrench className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>工具中心</span>
              <span className="text-[11px] text-slate-400 tabular-nums">({tools.length})</span>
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

          {activeTab === 'gateway' && (
            <div className="space-y-4">
              <TierEditor
                title="一、轻量小模型层（主路由 · Fast Tier）"
                subtitle="优先承担意图确认、技能路由、常规 SQL 与文档问答，降低延迟与调用成本。"
                tierKind="small"
                value={draft.lightweight}
                providers={providers}
                onChange={(lightweight) => setDraft((d) => ({ ...d, lightweight }))}
              />

              <TierEditor
                title="二、强推理大模型层（熔断升级 · Escalation Tier）"
                subtitle="当轻量模型 SQL 连续失败或超出推理步数上限时，自动读取交接摘要接管任务。"
                tierKind="large"
                value={draft.escalation}
                providers={providers}
                onChange={(escalation) => setDraft((d) => ({ ...d, escalation }))}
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

          {activeTab === 'skills' && (
            <div className="space-y-4">
              {/* Sub-navigation inside Skill Center */}
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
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
                        className="rounded-lg border border-slate-200 bg-white overflow-hidden"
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
                              onClick={() =>
                                isEditing ? setEditingSkillId(null) : startEditingSkill(skill)
                              }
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
                          <div className="border-t border-slate-200 bg-slate-50/70 p-4 space-y-3">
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

          {activeTab === 'tools' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 leading-relaxed">
                工具中心控制 Agent 运行时可调用的底层原子工具权限。关闭某项工具后，模型路由与沙箱将禁止下发该工具；点击「在会话中测试」可直达新会话验证工具实效。
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                {tools.map((tool) => {
                  const Icon = TOOL_ICON_MAP[tool.id] || Wrench;
                  return (
                    <div
                      key={tool.id}
                      className="rounded-lg border border-slate-200 bg-white p-4 flex items-start justify-between gap-4"
                    >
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
                          </div>
                          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                            {tool.description}
                          </p>
                          <div className="mt-1.5 text-[11px] font-mono text-slate-400 truncate">
                            参数签名: ({tool.parametersSummary})
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handoff(`测试工具 · ${tool.name}`, tool.testPromptHint)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>在会话中测试</span>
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
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-white border-t border-slate-200">
          {activeTab === 'gateway' ? (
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
