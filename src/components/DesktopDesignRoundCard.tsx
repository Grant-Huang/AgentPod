/**
 * G-UI 设计会话单轮原型卡片（对齐 A/B 对照实验 ExperimentCard 的卡片式迭代体验）。
 * 展示本轮需求、生成耗时/Token、可交互的实时沙箱画布预览（支持直连读与 Dry-run 写校验）、
 * Manifest 权限清单、HTML 源码，以及「基于此版继续改」与「确认固化此版」操作。版本以 vN 标识，不再用「第几轮」。
 */
import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  ExternalLink,
  GitBranch,
  LayoutDashboard,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  type DesktopDesignRound,
  type DesktopInvokeResult,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopTabState,
  type DesktopVersion,
  type OperationsDesktop,
  formatDurationZh,
  type RoundDurationEstimate,
} from '../shared/desktopTypes';
import { versionLabel } from '../shared/desktopConversation';
import { DesktopCanvas } from './DesktopCanvas';
import { DesktopSolidifyModal } from './DesktopSolidifyModal';
import { DesktopDesignPlanBlock } from './DesktopDesignPlanBlock';
import { ElapsedTime, ExecutionTraceAccordion } from './ExecutionTraceAccordion';

interface DesktopDesignRoundCardProps {
  round: DesktopDesignRound;
  allDesktops: DesktopSummary[];
  /** 若绑定重设计目标桌面，传入当前实体详情以供固化 Diff 审查 */
  targetDesktop: OperationsDesktop | null;
  /** 本机同模型的历史耗时估计；样本不足时为 null（此时不显示，不编数字） */
  durationEstimate: RoundDurationEstimate | null;
  onUseAsBase: (round: DesktopDesignRound) => void;
  /** 失败后按这一版自己的规格重新生成（没有规格的旧数据不显示此按钮） */
  onRegenerate: (round: DesktopDesignRound) => void;
  /** 停止本版生成（生成动作在对话里发起，停止就在生成中的版本卡片上） */
  onAbort: () => void;
  onSolidify: (
    round: DesktopDesignRound,
    opts: { previousBehavior: DesktopSolidifyPreviousBehavior; name?: string },
  ) => Promise<void>;
  onOpenDesktop: (desktopId: string) => void;
}

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function DesktopDesignRoundCard({
  round,
  allDesktops,
  targetDesktop,
  durationEstimate,
  onUseAsBase,
  onRegenerate,
  onAbort,
  onSolidify,
  onOpenDesktop,
}: DesktopDesignRoundCardProps) {
  const [viewTab, setViewTab] = useState<'preview' | 'manifest' | 'html'>('preview');
  const [tallCanvas, setTallCanvas] = useState(false);
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [liveStatus, setLiveStatus] = useState<{ asOf?: string; source?: string }>({});
  const [runtimeErrors, setRuntimeErrors] = useState<string[]>([]);
  const [dryRunPreview, setDryRunPreview] = useState<NonNullable<DesktopInvokeResult['payloadPreview']> | null>(null);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [solidifyOpen, setSolidifyOpen] = useState(false);
  const [solidifyBusy, setSolidifyBusy] = useState(false);
  const [solidifyError, setSolidifyError] = useState<string | null>(null);

  const candidate = round.candidate;
  const vLabel = versionLabel(round.versionNumber);
  const fallbackStartedAt = useMemo(() => {
    const parsed = Date.parse(round.createdAt);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [round.createdAt]);
  const traceItems = useMemo(() => {
    if (round.traces && round.traces.length > 0) return round.traces;
    if (round.status === 'streaming') {
      return [
        {
          id: 'desktop_step_init',
          kind: 'route' as const,
          label: round.liveStatus || '正在初始化 G-UI 桌面构建流水线…',
          status: 'running' as const,
          startedAt: fallbackStartedAt || undefined,
        },
      ];
    }
    return [];
  }, [round.traces, round.status, round.liveStatus, fallbackStartedAt]);

  // 构造给 DesktopCanvas 和 DesktopSolidifyModal 使用的版本与虚拟桌面对象
  const previewBundle = useMemo<{
    desktop: OperationsDesktop;
    version: DesktopVersion;
    tabState: DesktopTabState;
  } | null>(() => {
    if (!candidate) return null;
    const previewVersionNumber =
      round.versionNumber ??
      (targetDesktop ? Math.max(0, ...targetDesktop.versions.map((v) => v.versionNumber)) + 1 : 1);
    const version: DesktopVersion = {
      id: `round_${round.id}`,
      versionNumber: previewVersionNumber,
      status: 'draft',
      starred: false,
      title: `${vLabel} · ${candidate.name}`,
      summary: candidate.summary,
      prompt: round.prompt,
      html: candidate.html,
      manifest: candidate.manifest,
      createdAt: round.createdAt,
    };
    const desktop: OperationsDesktop = targetDesktop
      ? targetDesktop
      : {
          id: `design_preview_${round.id}`,
          name: candidate.name,
          description: candidate.description,
          category: candidate.category,
          activeVersionId: null,
          versions: [],
          createdAt: round.createdAt,
          updatedAt: round.createdAt,
        };
    const tabState: DesktopTabState = {
      desktopId: desktop.id,
      kind: 'desktop',
    };
    return { desktop, version, tabState };
  }, [candidate, targetDesktop, round.id, round.prompt, round.createdAt, round.versionNumber, vLabel]);

  const handleConfirmSolidify = async (opts: { previousBehavior: DesktopSolidifyPreviousBehavior; name?: string }) => {
    setSolidifyBusy(true);
    setSolidifyError(null);
    try {
      await onSolidify(round, opts);
      setSolidifyOpen(false);
    } catch (e) {
      setSolidifyError(e instanceof Error ? e.message : '固化失败');
    } finally {
      setSolidifyBusy(false);
    }
  };

  return (
    <section
      className="rounded-xl border border-slate-200 bg-white overflow-hidden"
      aria-label={`${vLabel} 设计原型`}
    >
      {/* 卡片顶栏：版本号、基线来源、模型、实测耗时与 Token */}
      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-semibold text-slate-900">{vLabel}</span>
          {round.baseLabel && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-600 truncate">基线：{round.baseLabel}</span>
            </>
          )}
          {candidate && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-500">{DESKTOP_CATEGORY_LABELS[candidate.category]}</span>
            </>
          )}
          {round.createdAt && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="text-slate-400 tabular-nums">{formatTimeShort(round.createdAt)}</span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
          {round.model?.modelId && <span>{round.model.modelId}</span>}
          {round.durationMs !== undefined && <span>{(round.durationMs / 1000).toFixed(1)} s</span>}
          {round.usage && round.usage.totalTokens > 0 && (
            <span>{round.usage.totalTokens.toLocaleString('zh-CN')} tok</span>
          )}
          {round.solidified && (
            <span className="inline-flex items-center gap-1 text-emerald-700 font-sans font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              已固化上线
            </span>
          )}
        </div>
      </div>

      {/* 本版依据的需求（取自规格的目标）；规格修订号让用户知道这一版基于哪一版规格 */}
      <div className="px-4 py-3 border-b border-slate-100 bg-white">
        <div className="text-[11px] text-slate-400 mb-1">
          本版依据的需求{typeof round.specRevision === 'number' && round.specRevision > 0 ? `（规格第 ${round.specRevision} 版）` : ''}
        </div>
        <div className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">{round.prompt}</div>
      </div>

      {/* 构建主要步骤（与普通会话一致，流式实时可见且可折叠） */}
      {traceItems.length > 0 && (
        <div className="px-4 pt-3 border-b border-slate-100 bg-white">
          <ExecutionTraceAccordion
            traces={traceItems}
            isStreaming={round.status === 'streaming'}
            liveStatus={round.liveStatus}
            title={
              round.status === 'error'
                ? '构建过程（未完成）'
                : candidate
                  ? `构建过程 · ${candidate.name}`
                  : '构建过程'
            }
            activeModel={round.model?.modelId}
            usage={round.usage}
            showStepCount={true}
            defaultOpen={round.status === 'streaming'}
            autoCollapseOnDone={round.status !== 'error'}
            collapsedLabel="查看构建过程"
            expandedLabel="收起过程"
            className="mb-3"
          />
        </div>
      )}

      {/* 设计思路：先于页面到达；生成中展开，完成后收起 */}
      {round.plan && <DesktopDesignPlanBlock plan={round.plan} streaming={round.status === 'streaming'} />}

      {/* 状态主体：生成中 / 失败 / 原型工作区 */}
      {round.status === 'streaming' ? (
        <div className="px-4 py-3.5 space-y-1.5 text-slate-600 bg-slate-50/40">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600 shrink-0" />
              <span className="text-xs font-medium truncate">
                {round.liveStatus || `正在用 G-UI 生成 ${vLabel} 工作桌面与 Manifest…`}
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="font-mono text-[11px] text-blue-600 tabular-nums">
                已用 <ElapsedTime startedAt={fallbackStartedAt || undefined} />
              </span>
              <button
                type="button"
                onClick={onAbort}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止生成</span>
              </button>
            </div>
          </div>
          <div className="pl-6 text-[11px] text-slate-400 leading-relaxed">
            {durationEstimate
              ? `整轮通常需要 ${formatDurationZh(durationEstimate.lowMs)} 到 ${formatDurationZh(durationEstimate.highMs)}（本机最近 ${durationEstimate.samples} 次同模型记录），这是历史参考，不是进度条。`
              : '模型生成整页代码这一步没有百分比，上方会显示已用时间。'}
            {' 生成期间可以继续在下方对话里讨论修改，改动会记入下一版规格；也可切至其他桌面，完成后自动写回。'}
          </div>
        </div>
      ) : round.status === 'error' || !candidate || !previewBundle ? (
        <div className="p-4 bg-red-50/50 space-y-2.5 text-xs">
          <div className="flex items-start gap-2 text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">{vLabel} 桌面生成未完成</div>
              <div className="mt-0.5 text-red-700">{round.error || '未获得有效原型结果'}</div>
            </div>
          </div>
          {round.spec && (
            <div className="flex items-center gap-2 pl-6">
              <button
                type="button"
                onClick={() => onRegenerate(round)}
                className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium"
              >
                按同一规格重新生成
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* 变更摘要与能力校验警告 */}
          <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/40 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <span className="font-semibold text-slate-900">{candidate.name}</span>
                {candidate.summary && (
                  <span className="ml-2 text-slate-600">— {candidate.summary}</span>
                )}
              </div>
              {liveStatus.source && (
                <span className="text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
                  {liveStatus.source}
                  {liveStatus.asOf ? ` · ${liveStatus.asOf}` : ''}
                </span>
              )}
            </div>

            {candidate.warnings.length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900 space-y-0.5">
                {candidate.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 视图切换栏 */}
          <div className="px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100">
              <button
                type="button"
                onClick={() => setViewTab('preview')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                  viewTab === 'preview' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                实时预览
              </button>
              <button
                type="button"
                onClick={() => setViewTab('manifest')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap tabular-nums ${
                  viewTab === 'manifest' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Manifest 权限 ({candidate.manifest.operations.length})
              </button>
              <button
                type="button"
                onClick={() => setViewTab('html')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                  viewTab === 'html' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>HTML 源码</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {viewTab === 'preview' && (
                <>
                  <button
                    type="button"
                    onClick={() => setRefreshSeq((n) => n + 1)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>刷新画布</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTallCanvas((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                    title={tallCanvas ? '收起画布高度' : '加高画布高度'}
                  >
                    {tallCanvas ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                    <span>{tallCanvas ? '标准高度' : '展开画布'}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* 实时预览区域 */}
          {viewTab === 'preview' && (
            <div className="bg-slate-50">
              {dryRunPreview && (
                <div className="px-4 py-2 border-b border-amber-200 bg-amber-50 text-xs text-amber-950 flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>
                        开发态 Dry-run 写操作拦截预览：{dryRunPreview.label}（{dryRunPreview.worldId}.
                        {dryRunPreview.operationId}）
                      </span>
                    </div>
                    <pre className="text-[11px] font-mono bg-white border border-amber-200 rounded p-2 overflow-x-auto">
                      {JSON.stringify(dryRunPreview.arguments, null, 2)}
                    </pre>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDryRunPreview(null)}
                    className="p-1 rounded text-amber-800 hover:bg-amber-100 shrink-0"
                    aria-label="关闭 Dry-run 预览"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {runtimeErrors.length > 0 && (
                <div className="px-4 py-1.5 border-b border-red-200 bg-red-50 text-[11px] text-red-800 flex items-center justify-between gap-2">
                  <span className="truncate font-mono">
                    脚本异常 ({runtimeErrors.length})：{runtimeErrors[runtimeErrors.length - 1]}
                  </span>
                  <button
                    type="button"
                    onClick={() => setRuntimeErrors([])}
                    className="text-red-700 hover:underline shrink-0"
                  >
                    清除
                  </button>
                </div>
              )}

              {navNotice && (
                <div className="px-4 py-1.5 border-b border-blue-200 bg-blue-50 text-[11px] text-blue-800 flex items-center justify-between gap-2">
                  <span>{navNotice}</span>
                  <button
                    type="button"
                    onClick={() => setNavNotice(null)}
                    className="text-blue-700 hover:underline shrink-0"
                  >
                    关闭
                  </button>
                </div>
              )}

              <div className={tallCanvas ? 'h-[680px]' : 'h-[480px]'}>
                <DesktopCanvas
                  desktop={previewBundle.desktop}
                  tabState={previewBundle.tabState}
                  version={previewBundle.version}
                  previewManifest={candidate.manifest}
                  allDesktops={allDesktops}
                  refreshSeq={refreshSeq}
                  onStatusUpdate={(st) => setLiveStatus((prev) => ({ ...prev, ...st }))}
                  onRuntimeError={(msg) => setRuntimeErrors((prev) => [...prev.slice(-19), msg])}
                  onDryRunPreview={(p) => setDryRunPreview(p)}
                  onNavigateDesktop={(target, params) => {
                    const paramText = Object.entries(params)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(', ');
                    setNavNotice(
                      `原型触发联动跳转 → 目标桌面「${target.name}」${paramText ? `（参数：${paramText}）` : ''}；固化上线后将直接打开目标标签页`,
                    );
                  }}
                  onPickNavigationCandidate={(cands, params) => {
                    const paramText = Object.entries(params)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(', ');
                    setNavNotice(
                      `原型触发联动跳转（匹配 ${cands.length} 个候选桌面：${cands.map((c) => c.name).join('、')}${paramText ? ` · ${paramText}` : ''}）`,
                    );
                  }}
                  onNavigateError={(msg) => setNavNotice(msg)}
                />
              </div>
            </div>
          )}

          {/* Manifest 权限声明查看 */}
          {viewTab === 'manifest' && (
            <div className="p-4 space-y-3 text-xs bg-slate-50/40">
              <div className="flex flex-wrap items-center gap-3 text-slate-600">
                <span>
                  关联世界：
                  <span className="font-mono text-slate-900">
                    {candidate.manifest.worldIds.join(', ') || '无'}
                  </span>
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span>
                  业务意图：
                  <span className="font-mono text-slate-900">
                    {candidate.manifest.intents.join(', ') || '无'}
                  </span>
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <span>
                  接收参数：
                  <span className="font-mono text-slate-900">
                    {candidate.manifest.acceptsParams.join(', ') || '无'}
                  </span>
                </span>
              </div>

              {candidate.manifest.operations.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-4 text-center text-slate-500">
                  未绑定外部 World 操作（纯展示/演示原型）
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="text-left font-medium px-3 py-2">绑定 ID</th>
                        <th className="text-left font-medium px-3 py-2">操作名称</th>
                        <th className="text-left font-medium px-3 py-2">World 接口</th>
                        <th className="text-left font-medium px-3 py-2">调用模式</th>
                        <th className="text-left font-medium px-3 py-2">权限</th>
                      </tr>
                    </thead>
                    <tbody>
                      {candidate.manifest.operations.map((op) => (
                        <tr key={`${op.worldId}-${op.id}`} className="border-t border-slate-100">
                          <td className="px-3 py-1.5 font-mono text-slate-800">{op.id}</td>
                          <td className="px-3 py-1.5 text-slate-800">{op.label}</td>
                          <td className="px-3 py-1.5 font-mono text-slate-500">
                            {op.worldId}.{op.operationId}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-slate-600">{op.mode}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={
                                op.access === 'write'
                                  ? 'text-amber-700 font-semibold'
                                  : 'text-slate-700'
                              }
                            >
                              {op.access === 'write' ? '写入（预览 Dry-run）' : '只读'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* HTML 源码查看 */}
          {viewTab === 'html' && (
            <div className="p-4 bg-slate-50">
              <pre
                className={`rounded-lg border border-slate-200 bg-white p-3 text-[11px] font-mono text-slate-800 overflow-auto ${
                  tallCanvas ? 'max-h-[640px]' : 'max-h-[440px]'
                }`}
              >
                {candidate.html}
              </pre>
            </div>
          )}

          {solidifyError && (
            <div className="px-4 py-2 border-t border-red-200 bg-red-50 text-xs text-red-700">
              固化失败：{solidifyError}
            </div>
          )}

          {/* 卡片底部操作区：采用此版 / 基于此版继续改 */}
          <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {round.solidified ? (
                <button
                  type="button"
                  onClick={() => onOpenDesktop(round.solidified!.desktopId)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium transition-colors"
                >
                  <LayoutDashboard className="w-3.5 h-3.5" />
                  <span>
                    已固化至「{round.solidified.desktopName}」
                  </span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              ) : (
                <span className="text-[11px] text-slate-500">
                  开发态原型（尚未覆盖正式桌面；写操作默认走 Dry-run 校验）
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onUseAsBase(round)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium transition-colors whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5 text-slate-500" />
                <span>基于此版继续改</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSolidifyError(null);
                  setSolidifyOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white hover:bg-slate-800 font-medium transition-colors whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {targetDesktop ? '确认更新替换桌面' : round.solidified ? '再次固化替换' : '确认固化上线'}
                </span>
              </button>
            </div>
          </div>

          {solidifyOpen && (
            <DesktopSolidifyModal
              desktop={previewBundle.desktop}
              draft={previewBundle.version}
              runtimeErrors={runtimeErrors}
              busy={solidifyBusy}
              confirmLabel={targetDesktop ? '确认固化并升级' : '确认新建并固化'}
              allowRename={!targetDesktop}
              onConfirm={handleConfirmSolidify}
              onClose={() => {
                if (!solidifyBusy) setSolidifyOpen(false);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
