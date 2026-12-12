/**
 * 制造运营工作桌面 · G-UI 设计会话配置区（对齐 A/B 对照实验 ExperimentSetup 的设计）。
 * 直接嵌在设计会话开头：首轮生成前完整展开（类型/名称/快捷场景/World Protocol/模型/注入上下文）；
 * 已有生成轮次后默认收起成「下一轮设计调整」条，避免占屏；点「基于此轮继续改」或该按钮时自动展开。
 */
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Info, Layers, Sparkles } from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  DESKTOP_DESIGN_PRESETS,
  type DesktopCategory,
  type DesktopDesignConfig,
  type DesktopWorldOption,
} from '../shared/desktopTypes';
import type { GatewaySettings, ProviderStatus, UploadedDocumentSummary } from '../shared/types';
import { TierEditor } from './UnifiedSettingsModal';

const TIPS_KEY = 'agentpod_desktop_design_tips_collapsed_v1';

function loadTipsCollapsed(): boolean {
  try {
    return localStorage.getItem(TIPS_KEY) === '1';
  } catch {
    return false;
  }
}

interface DesktopDesignSetupProps {
  config: DesktopDesignConfig;
  worlds: DesktopWorldOption[];
  worldsLoading: boolean;
  worldsError: string | null;
  settings: GatewaySettings;
  providers: ProviderStatus[];
  documents: UploadedDocumentSummary[];
  /** 是否已有已生成的轮次（true 时默认收起成一条可展开配置条） */
  compact: boolean;
  /** 递增时展开并滚入视野 */
  expandToken?: number;
  disabled?: boolean;
  onChange: (next: DesktopDesignConfig) => void;
  onApplyPresetPrompt: (prompt: string) => void;
  onJumpToKeys: () => void;
  onOpenSettings?: () => void;
}

export function DesktopDesignSetup({
  config,
  worlds,
  worldsLoading,
  worldsError,
  settings,
  providers,
  documents,
  compact,
  expandToken = 0,
  disabled,
  onChange,
  onApplyPresetPrompt,
  onJumpToKeys,
  onOpenSettings,
}: DesktopDesignSetupProps) {
  const [tipsCollapsed, setTipsCollapsed] = useState(loadTipsCollapsed);
  const [expanded, setExpanded] = useState(!compact);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastTokenRef = useRef(expandToken);

  useEffect(() => {
    setExpanded(!compact);
  }, [compact]);

  useEffect(() => {
    if (expandToken === lastTokenRef.current) return;
    lastTokenRef.current = expandToken;
    setExpanded(true);
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  }, [expandToken]);

  const toggleTips = () => {
    setTipsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TIPS_KEY, next ? '1' : '0');
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const activeEndpoint = config.endpoint ?? settings.escalation;

  const toggleWorld = (worldId: string) => {
    const exists = config.worldIds.includes(worldId);
    const nextIds = exists
      ? config.worldIds.filter((id) => id !== worldId)
      : [...config.worldIds, worldId];
    onChange({ ...config, worldIds: nextIds });
  };

  const summaryParts = [
    DESKTOP_CATEGORY_LABELS[config.category],
    config.name?.trim() || (config.targetDesktopName ? `重设计：${config.targetDesktopName}` : '未命名桌面'),
    config.worldIds.length > 0 ? `绑定 ${config.worldIds.length} 个 World` : '演示/自主选择 World',
    `模型 ${activeEndpoint.modelId}`,
  ];

  if (compact && !expanded) {
    return (
      <div ref={rootRef} className="space-y-2">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="w-full rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-2.5 text-left text-xs text-slate-700 hover:bg-slate-100 transition-colors flex items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="font-medium shrink-0">下一轮设计配置</span>
            <span className="text-slate-500 truncate">· {summaryParts.join(' · ')}</span>
          </span>
          <span className="text-blue-600 font-medium shrink-0">展开调整</span>
        </button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg border border-blue-200 bg-blue-50 flex items-center justify-center text-blue-600 shrink-0">
            <Sparkles className="w-4 h-4" strokeWidth={1.75} />
          </div>
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {config.targetDesktopId
                ? `重新设计工作桌面 · ${config.targetDesktopName || config.name || config.targetDesktopId}`
                : '工作桌面设计会话配置'}
            </div>
            <div className="text-[11px] text-slate-500">
              每一轮生成的原型可直接实时操作与 Dry-run 校验，多轮迭代满意后再点卡片上的「确认固化此轮」。
            </div>
          </div>
        </div>
        {compact && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="text-xs text-slate-500 hover:text-slate-800 shrink-0 px-2 py-1 rounded hover:bg-slate-100"
          >
            收起
          </button>
        )}
      </div>

      {/* 可收起的「这是什么？」说明条（记忆于本地） */}
      <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-600">
        <button
          type="button"
          onClick={toggleTips}
          className="w-full flex items-center justify-between gap-2 text-left font-medium text-slate-700"
        >
          <span className="inline-flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-slate-400" />
            <span>这是什么？</span>
          </span>
          {tipsCollapsed ? (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          )}
        </button>
        {!tipsCollapsed && (
          <ul className="mt-1.5 space-y-1 text-[11px] text-slate-500 list-disc pl-5 leading-relaxed">
            <li>在下方输入框描述你要的运营看板或 MES 报工表单，即可逐轮生成交互式 HTML5 桌面原型。</li>
            <li>所有读接口实时直连已勾选的 World Protocol 服务；所有写操作在未固化前强制走 Dry-run 参数校验预览。</li>
            <li>可在任意一轮点击「基于此轮继续改」局部微调，满意后点击「确认固化此轮」写入 3+★ 正式版本库。</li>
          </ul>
        )}
      </div>

      {/* 1. 桌面类型、名称与快捷场景 */}
      <div className="space-y-3">
        <div className="text-xs font-semibold text-slate-800">1. 选择运营场景类型与桌面名称</div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <div className="text-[11px] text-slate-500 mb-1.5">业务分类</div>
            <div className="grid grid-cols-3 gap-1.5">
              {(Object.keys(DESKTOP_CATEGORY_LABELS) as DesktopCategory[]).map((c) => {
                const selected = config.category === c;
                return (
                  <button
                    key={c}
                    type="button"
                    disabled={disabled}
                    onClick={() => onChange({ ...config, category: c })}
                    className={`px-2 py-1.5 rounded-md border text-xs transition-colors truncate ${
                      selected
                        ? 'border-blue-500 bg-blue-50 text-blue-700 font-medium'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {DESKTOP_CATEGORY_LABELS[c]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block">
              <span className="text-[11px] text-slate-500">桌面名称（留空则由 G-UI 自动命名）</span>
              <input
                type="text"
                disabled={disabled}
                value={config.name ?? ''}
                onChange={(e) => onChange({ ...config, name: e.target.value })}
                placeholder={config.targetDesktopName || '例如：L1 产线 OEE 与在制工单监控台'}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>
        </div>

        {!config.targetDesktopId && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[11px] text-slate-500 mr-1">快捷填充场景：</span>
            {DESKTOP_DESIGN_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={disabled}
                onClick={() => {
                  onChange({ ...config, name: p.name, category: p.category });
                  onApplyPresetPrompt(p.prompt);
                }}
                className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 2. 数据源绑定 + 模型选择 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
        <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900">2. 绑定 World Protocol 数据源</div>
              <div className="text-[11px] text-slate-500">只读与写能力由服务端 WorldCard 自动校验核准</div>
            </div>
          </div>

          {worldsLoading ? (
            <div className="text-xs text-slate-500 py-2">正在探测已配置的世界能力卡片…</div>
          ) : worldsError ? (
            <div className="rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-xs text-red-700">
              {worldsError}
            </div>
          ) : worlds.length === 0 ? (
            <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>
                当前未配置任何 World 服务，将生成带示例演示数据的交互原型（可在「设置 → 世界接入」挂载 MES / QMS）。
              </span>
            </div>
          ) : (
            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
              {worlds.map((w) => {
                const checked = config.worldIds.includes(w.worldId);
                return (
                  <label
                    key={w.worldId}
                    className={`flex items-start gap-2 rounded-md border px-2.5 py-2 text-xs cursor-pointer transition-colors ${
                      checked ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={checked}
                      onChange={() => toggleWorld(w.worldId)}
                      className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 truncate">{w.label}</span>
                        <span className="font-mono text-[10px] text-slate-400 shrink-0">
                          {w.unavailable ? '不可用' : `${w.operations.length} 项能力`}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {w.unavailable ? w.reason : `${w.domain || w.worldId}${w.source ? ` · ${w.source}` : ''}`}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2.5">
          <TierEditor
            title="3. G-UI 设计模型"
            subtitle="负责生成自包含交互 HTML5 页面与 Manifest 能力清单"
            tierKind="large"
            value={activeEndpoint}
            providers={providers}
            onJumpToKeys={onJumpToKeys}
            onChange={(nextEndpoint) => onChange({ ...config, endpoint: nextEndpoint })}
          />
          {onOpenSettings && (
            <div className="text-[11px] text-slate-500 flex items-center justify-between pt-0.5">
              <span>缺省沿用全局重推理档模型配置</span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-blue-600 hover:underline font-medium"
              >
                打开全局模型设置
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3. 自动注入的上下文详情（只读折叠） */}
      <details className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-600">
        <summary className="cursor-pointer font-medium text-slate-700 inline-flex items-center gap-1.5 select-none">
          <Layers className="w-3.5 h-3.5 text-slate-400" />
          <span>本次生成将自动注入的制造知识库与约束（可选查阅）</span>
        </summary>
        <div className="mt-2 space-y-1 text-[11px] text-slate-500 leading-relaxed pl-5">
          <div>· Memory / Soul / Taste：自动注入长期记忆事实与图表 / HTML UI 品味规则。</div>
          <div>· L1 制造术语词典：自动携带已确认（confirmed）术语定义与别名映射。</div>
          <div>
            · 会话附带 SOP / 参考文档：
            {documents.length > 0
              ? documents.map((d) => `${d.fileName} (${d.fileType.toUpperCase()})`).join('、')
              : '暂未附加（可在底部输入框左侧点「+ 文档/SOP」上传或拖拽）'}
          </div>
        </div>
      </details>

      {/* 配置摘要行 */}
      <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="truncate">当前配置：{summaryParts.join(' · ')}</span>
        <span className="shrink-0 text-slate-400">在下方输入需求开始本轮生成</span>
      </div>
    </div>
  );
}
