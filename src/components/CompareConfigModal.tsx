import { useEffect, useState } from 'react';
import { ArrowUpRight, Columns2, Cpu, Info, KeyRound, X } from 'lucide-react';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type GatewaySettings,
  type ProviderStatus,
} from '../shared/types';
import { TierEditor } from './UnifiedSettingsModal';

interface CompareConfigModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  modelA: GatewaySettings;
  initialModelB?: GatewaySettings;
  providers: ProviderStatus[];
  onClose: () => void;
  onJumpToKeys: () => void;
  onConfirm: (modelB: GatewaySettings, customTitle?: string) => void;
}

function buildDefaultModelB(modelA: GatewaySettings, providers: ProviderStatus[]): GatewaySettings {
  const configuredOther = providers.find(
    (p) => p.configured && p.provider !== modelA.lightweight.provider && p.provider !== 'local'
  );

  if (configuredOther && configuredOther.suggestedSmallModels.length > 0) {
    return {
      ...modelA,
      lightweight: {
        provider: configuredOther.provider,
        modelId: configuredOther.suggestedSmallModels[0],
        label: configuredOther.suggestedSmallModels[0],
        baseUrl:
          configuredOther.provider === 'custom' ? configuredOther.defaultBaseUrl : undefined,
      },
      escalation: {
        provider: configuredOther.provider,
        modelId:
          configuredOther.suggestedLargeModels[0] || configuredOther.suggestedSmallModels[0],
        label:
          configuredOther.suggestedLargeModels[0] || configuredOther.suggestedSmallModels[0],
        baseUrl:
          configuredOther.provider === 'custom' ? configuredOther.defaultBaseUrl : undefined,
      },
    };
  }

  const geminiMeta = providers.find((p) => p.provider === 'gemini');
  const smallCandidates = geminiMeta?.suggestedSmallModels || [
    'gemini-3.5-flash-lite',
    'gemini-4-hydrogen',
  ];
  const largeCandidates = geminiMeta?.suggestedLargeModels || ['gemini-4-hydrogen', 'gemini-4-neon'];

  const altSmall =
    smallCandidates.find((m) => m !== modelA.lightweight.modelId) ||
    (modelA.lightweight.modelId === 'gemini-4-hydrogen'
      ? 'gemini-3.5-flash-lite'
      : 'gemini-4-hydrogen');
  const altLarge =
    largeCandidates.find((m) => m !== modelA.escalation.modelId) ||
    (modelA.escalation.modelId === 'gemini-4-neon' ? 'gemini-4-hydrogen' : 'gemini-4-neon');

  return {
    ...modelA,
    lightweight: {
      provider: 'gemini',
      modelId: altSmall,
      label: altSmall,
    },
    escalation: {
      provider: 'gemini',
      modelId: altLarge,
      label: altLarge,
    },
  };
}

export function CompareConfigModal({
  open,
  mode,
  modelA,
  initialModelB,
  providers,
  onClose,
  onJumpToKeys,
  onConfirm,
}: CompareConfigModalProps) {
  const [modelB, setModelB] = useState<GatewaySettings>(
    initialModelB || DEFAULT_GATEWAY_SETTINGS
  );
  const [sessionTitle, setSessionTitle] = useState('');

  useEffect(() => {
    if (!open) return;
    setModelB(initialModelB || buildDefaultModelB(modelA, providers));
    setSessionTitle('');
  }, [open, initialModelB, modelA, providers]);

  if (!open) return null;

  const handleSubmit = () => {
    const syncedB: GatewaySettings = {
      ...modelB,
      maxSteps: modelA.maxSteps,
      sqlErrorThreshold: modelA.sqlErrorThreshold,
      autoEscalate: modelA.autoEscalate,
    };
    onConfirm(syncedB, sessionTitle.trim() || undefined);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-config-title"
    >
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="bg-white border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-blue-200 bg-blue-50/70 flex items-center justify-center text-blue-600 shrink-0">
              <Columns2 className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2 id="compare-config-title" className="text-base font-semibold text-slate-900">
                {mode === 'create' ? '新建 A/B 模型对比会话' : '调整对比模型组合 B'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                同一提示词与上下文将同时发送给组合 A 与组合 B，并排对比输出质量、速度、样式与准确性
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Baseline Model A Read-Only Summary */}
          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-slate-600" strokeWidth={1.5} />
                <span className="text-xs font-semibold text-slate-900">
                  组合 A（基准组 · 沿用系统设置）
                </span>
              </div>
              <span className="text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-0.5">
                Thinking 策略直接沿用 A（轻量 Minimal/Low · 强推理 High）
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-md border border-slate-100 bg-slate-50 px-3 py-2">
                <div className="text-[11px] text-slate-500">A 轻量小模型层</div>
                <div className="font-mono font-medium text-slate-900 mt-0.5 truncate">
                  {modelA.lightweight.provider} / {modelA.lightweight.modelId}
                </div>
              </div>
              <div className="rounded-md border border-slate-100 bg-slate-50 px-3 py-2">
                <div className="text-[11px] text-slate-500">A 强推理升级层</div>
                <div className="font-mono font-medium text-slate-900 mt-0.5 truncate">
                  {modelA.escalation.provider} / {modelA.escalation.modelId}
                </div>
              </div>
            </div>
          </div>

          {/* Thinking & Key Note */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600">
            <div className="flex items-center gap-2 min-w-0">
              <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" strokeWidth={1.5} />
              <span>
                组合 B 自动继承组合 A 的 Thinking 模式与熔断阈值（最大 {modelA.maxSteps} 步 · SQL 阈值 {modelA.sqlErrorThreshold} 次）。
              </span>
            </div>
            <button
              type="button"
              onClick={onJumpToKeys}
              className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
            >
              <KeyRound className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>配置第三方密钥</span>
              <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>

          {mode === 'create' && (
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                对比会话名称（可选，首轮对话后可自动生成或随时修改）
              </label>
              <input
                type="text"
                value={sessionTitle}
                onChange={(e) => setSessionTitle(e.target.value)}
                placeholder={`例如：${modelA.lightweight.modelId} vs ${modelB.lightweight.modelId}`}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          )}

          {/* Model B Tier Editors */}
          <TierEditor
            title="组合 B · 一、轻量小模型层（对比 Fast Tier）"
            subtitle="承担组合 B 的意图路由、常规问答、SQL 生成与搜索摘要，Thinking 沿用 A 设置。"
            tierKind="small"
            value={modelB.lightweight}
            providers={providers}
            onChange={(lightweight) => setModelB((prev) => ({ ...prev, lightweight }))}
            onJumpToKeys={onJumpToKeys}
          />

          <TierEditor
            title="组合 B · 二、强推理大模型层（对比 Escalation Tier）"
            subtitle="当组合 B 轻量模型触发熔断或升级条件时接管任务，Thinking 沿用 A 设置。"
            tierKind="large"
            value={modelB.escalation}
            providers={providers}
            onChange={(escalation) => setModelB((prev) => ({ ...prev, escalation }))}
            onJumpToKeys={onJumpToKeys}
          />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-white border-t border-slate-200">
          <span className="text-xs text-slate-500">
            进入会话后可随时等宽并排对比，或单独折叠 A / B 栏
          </span>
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
              onClick={handleSubmit}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors"
            >
              <Columns2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{mode === 'create' ? '创建对比会话' : '应用组合 B 配置'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
