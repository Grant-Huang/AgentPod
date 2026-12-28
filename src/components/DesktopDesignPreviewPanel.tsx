/**
 * 设计会话右侧的「桌面预览面板」：桌面本来就是独立显示的，不该挤在对话流里。
 *
 * - 对话在左（讨论、规格、「可生成」卡片、每个版本一张小卡片），桌面在右（本文件）；
 * - 面板顶部是版本切换条（v1、v2…），可预览的版本点一下就切过去，生成中的版本只显示占位；
 * - 预览就是单一宿主 React 声明式实时渲染（`DeclarativeLiveDesktop`）：零 iframe、零 HTML 注入，
 *   绑定了世界的读操作直接读真数据，写操作只出 Dry-run，服务端的刷新频率下限照常生效；
 * - 全屏用页面内覆盖层，不用浏览器的全屏接口：同一个根元素只切换样式，已读到的数据和滚动位置都保留；
 * - 固化上线的入口也在这里（带权限审查弹窗），因为"这一版好不好"正是在这里看出来的。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  type DesktopDesignRound,
  type DesktopInvokeResult,
  type DesktopLiveStatus,
  type DesktopSolidifyOptions,
  type DesktopSummary,
  type DesktopTabState,
  type DesktopVersion,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import { versionLabel } from '../shared/desktopConversation';
import {
  computeViewportFit,
  LAYOUT_PRESETS,
  PREVIEW_VIEWPORT_PRESETS,
  type DesktopDesignBlueprint,
  type PreviewViewportId,
} from '../shared/desktopBlueprint';
import { RuntimeGrid } from './LayoutPreview';
import {useComponentDraft} from './ComponentDraft';
import {
  deriveDesktopManifestFromLayout,
  deriveLayoutManifestFromBlueprint,
  deriveLayoutManifestFromDesktopManifest,
} from '../shared/desktopLayoutManifest';
import { DeclarativeDesktopView } from './DeclarativeDesktopView';
import { DeclarativeLiveDesktop } from './DeclarativeLiveDesktop';
import { DesktopEvidenceTags } from './DesktopEvidenceTags';
import { DesktopSolidifyModal } from './DesktopSolidifyModal';

interface DesktopDesignPreviewPanelProps {
  /** 全部版本（含生成中、失败的）：版本切换条据此显示；只有生成完成的可点选 */
  rounds: DesktopDesignRound[];
  /** 当前预览的版本 id；undefined 表示还没有任何可预览的版本 */
  selectedId: string | undefined;
  onSelect: (roundId: string) => void;
  allDesktops: DesktopSummary[];
  /** 重设计目标桌面（用于固化 Diff 审查与版本号预估）；新桌面为 null */
  targetDesktop: OperationsDesktop | null;
  /** 全局设计蓝图草稿（用于同步显示风格、预设与字号档位） */
  blueprint?: DesktopDesignBlueprint;
  onSolidify: (
    round: DesktopDesignRound,
    opts: DesktopSolidifyOptions,
  ) => Promise<void>;
}

export function DesktopDesignPreviewPanel({
  rounds,
  selectedId,
  onSelect,
  allDesktops,
  targetDesktop,
  blueprint,
  onSolidify,
}: DesktopDesignPreviewPanelProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const selected = rounds.find((r) => r.id === selectedId && r.status === 'done' && r.candidate);
  const generating = rounds.find((r) => r.status === 'streaming');

  // 全屏时 Esc 退出（另有可见的退出按钮）
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    // 进入全屏后把焦点交给面板本身，这样紧接着按 Esc 就能退出
    rootRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  // 选中的版本没了（失败、被替换）就退出全屏，避免全屏着一个空面板
  useEffect(() => {
    if (!selected && fullscreen) setFullscreen(false);
  }, [selected, fullscreen]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      aria-label={fullscreen ? '桌面预览（全屏）' : '桌面预览'}
      className={
        fullscreen
          ? 'fixed inset-0 z-40 flex flex-col bg-white outline-none'
          : 'h-full min-h-0 flex flex-col bg-white outline-none'
      }
    >
      {/* 版本切换条：失败的版本不列出（没有页面可看，详情在对话里的版本卡片上） */}
      <div className="shrink-0 flex items-center gap-1.5 px-3 py-2 border-b border-slate-200 bg-slate-50/70 overflow-x-auto">
        <span className="text-[11px] text-slate-500 shrink-0 mr-1">版本</span>
        {rounds
          .filter((r) => r.status !== 'error')
          .map((r) => {
            const label = versionLabel(r.versionNumber);
            if (r.status === 'streaming') {
              return (
                <span
                  key={r.id}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed border-blue-300 bg-blue-50 text-[11px] text-blue-700 shrink-0"
                  title="这一版还在生成，完成后会自动切过来"
                >
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {label} 生成中
                </span>
              );
            }
            const active = r.id === selected?.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => onSelect(r.id)}
                aria-pressed={active}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium shrink-0 transition-colors ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {label}
                {r.solidified && <CheckCircle2 className={`w-3 h-3 ${active ? 'text-emerald-300' : 'text-emerald-600'}`} />}
              </button>
            );
          })}
      </div>

      {selected ? (
        // key 让切换版本时画布、运行异常、Dry-run 提示等"这一版自己的状态"整体重置；
        // 全屏状态在外层，切版本不会掉出全屏
        <PanelBody
          key={selected.id}
          round={selected}
          allDesktops={allDesktops}
          targetDesktop={targetDesktop}
          blueprint={blueprint}
          fullscreen={fullscreen}
          onToggleFullscreen={() => setFullscreen((v) => !v)}
          onSolidify={onSolidify}
        />
      ) : blueprint ? (
        <BlueprintDeclarativePreview blueprint={blueprint} />
      ) : (
        <div className="flex-1 flex items-center justify-center p-8 text-center">
          {generating ? (
            <div className="space-y-2 text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600 mx-auto" />
              <div className="text-sm font-medium text-slate-700">{versionLabel(generating.versionNumber)} 正在生成</div>
              <div className="text-xs">生成完成后会自动显示在这里；期间可以继续在左侧讨论。</div>
            </div>
          ) : (
            <div className="text-xs text-slate-500">这里还没有可预览的桌面。</div>
          )}
        </div>
      )}
    </div>
  );
}

interface PanelBodyProps {
  round: DesktopDesignRound;
  allDesktops: DesktopSummary[];
  targetDesktop: OperationsDesktop | null;
  blueprint?: DesktopDesignBlueprint;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onSolidify: DesktopDesignPreviewPanelProps['onSolidify'];
}

/** 一个版本的预览主体。切换版本时由外层用 key 重新挂载，所以这里的状态天然是"这一版自己的" */
function PanelBody({ round, allDesktops, targetDesktop, blueprint, fullscreen, onToggleFullscreen, onSolidify }: PanelBodyProps) {
  const candidate = round.candidate!;
  const vLabel = versionLabel(round.versionNumber);
  const [viewTab, setViewTab] = useState<'preview' | 'declarative' | 'manifest' | 'json'>('preview');
  const [viewportId, setViewportId] = useState<PreviewViewportId>('auto');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const declarativeLayout = useMemo(
    () =>
      blueprint
        ? deriveLayoutManifestFromBlueprint(blueprint, { title: candidate.name })
        : deriveLayoutManifestFromDesktopManifest(candidate.manifest, { title: candidate.name, scopeHint: candidate.summary }),
    [blueprint, candidate.name, candidate.manifest, candidate.summary],
  );
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [liveStatus, setLiveStatus] = useState<DesktopLiveStatus>({});
  const [dryRunPreview, setDryRunPreview] = useState<NonNullable<DesktopInvokeResult['payloadPreview']> | null>(null);
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [solidifyOpen, setSolidifyOpen] = useState(false);
  const [solidifyBusy, setSolidifyBusy] = useState(false);
  const [solidifyError, setSolidifyError] = useState<string | null>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || viewTab !== 'preview') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({ width: rect.width, height: rect.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewTab, fullscreen]);

  const activeViewport = PREVIEW_VIEWPORT_PRESETS.find((p) => p.id === viewportId) ?? PREVIEW_VIEWPORT_PRESETS[0];
  const viewportFit = computeViewportFit(stageSize.width, stageSize.height, activeViewport.widthPx, 16);

  // 构造给 DeclarativeLiveDesktop 和 DesktopSolidifyModal 使用的版本与虚拟桌面对象
  const bundle = useMemo<{ desktop: OperationsDesktop; canvasDesktop: OperationsDesktop; version: DesktopVersion; tabState: DesktopTabState }>(() => {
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
    // 预览画布的 ID 只跟轮次走：固化后目标桌面从无到有，若跟着变，预览页会整页重载并重读相同数据，
    // 被相同调用间隔拒绝，刚固化就显示“读取失败”
    const canvasDesktop = { ...desktop, id: `design_preview_${round.id}` };
    return { desktop, canvasDesktop, version, tabState: { desktopId: canvasDesktop.id, kind: 'desktop' } };
  }, [candidate, targetDesktop, round.id, round.prompt, round.createdAt, round.versionNumber, vLabel]);

  // 画布 ID 不再是目标桌面的 ID，跳转匹配须在这里排除目标桌面自己
  const targetId = targetDesktop?.id;
  const priorVersion = targetDesktop?.versions.find((v) => v.id === targetDesktop.activeVersionId) ?? null;
  const components = useComponentDraft(
    targetId || '',
    viewTab === 'preview' && !!priorVersion?.composition?.items.length,
    true,
    priorVersion?.id
  );
  const otherDesktops = useMemo(() => allDesktops.filter((d) => d.id !== targetId), [allDesktops, targetId]);

  const unverified = candidate.manifest.operations.filter(op =>
    op.access === 'read' && op.mode !== 'subscribe' && !liveStatus.previewReads?.includes(op.id));
  // 必需业务区块：每块都要在预览里显示出真实数据（宿主按服务端回包核验），否则不能固化（#255）
  const requiredBlocks = candidate.manifest.blocks ?? [];
  const failedBlocks = requiredBlocks.filter((b) => !liveStatus.blockChecks?.[b.id]?.ok);
  const previewBlocked = unverified.length > 0 || failedBlocks.length > 0 || requiredBlocks.length === 0;
  const handleConfirmSolidify = async (opts: DesktopSolidifyOptions) => {
    if (previewBlocked) {
      setSolidifyError('请先在实时预览完成数据读取并让每个必需区块显示真实数据。');
      return;
    }
    setSolidifyBusy(true);
    setSolidifyError(null);
    try {
      // 服务端重读真实数据复核，通过才签发与本候选绑定的证据；固化接口会再次校验
      const vr = await fetch('/api/desktops/verify-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetDesktopId: targetId,
          baseActiveVersionId: round.baseActiveVersionId,
          spec: round.spec,
          manifest: candidate.manifest,
          html: candidate.html,
          blockChecks: liveStatus.blockChecks,
        }),
      });
      const verified = await vr.json().catch(() => ({}));
      if (!vr.ok || typeof verified.previewEvidence !== 'string') {
        throw new Error(verified.error || (Array.isArray(verified.readiness?.blockers) ? verified.readiness.blockers.join('；') : '预览核验未通过'));
      }
      await onSolidify(round, { ...opts, previewEvidence: verified.previewEvidence });
      setSolidifyOpen(false);
    } catch (e) {
      setSolidifyError(e instanceof Error ? e.message : '固化失败');
    } finally {
      setSolidifyBusy(false);
    }
  };

  const tabBtn = (active: boolean) =>
    `px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
      active ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
    }`;

  return (
    <>
      {/* 名称与摘要、数据来源（来自页面实际读到的数据）、操作区 */}
      <div className="shrink-0 px-3 py-1.5 border-b border-slate-100 space-y-1.5">
        <div className="relative flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="min-w-0">
            <span className="font-semibold text-slate-900">{candidate.name}</span>
            {candidate.summary && <span className="ml-2 text-slate-600">— {candidate.summary}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {liveStatus.source && (
              <span className="text-[11px] text-slate-500 font-mono tabular-nums mr-1">
                {liveStatus.source}
                {liveStatus.asOf ? ` · ${liveStatus.asOf}` : ''}
              </span>
            )}
            {/* 与运行态顶栏同一组标签：设计时就能看到页面读到的数据是否已验证、按什么时间基、范围多大 */}
            <DesktopEvidenceTags status={liveStatus} />
            {viewTab === 'preview' && (
              <button
                type="button"
                onClick={() => setRefreshSeq((n) => n + 1)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              >
                <RefreshCw className="w-3 h-3" />
                <span>刷新</span>
              </button>
            )}
            <button
              type="button"
              onClick={onToggleFullscreen}
              title={fullscreen ? '退出全屏（Esc）' : '全屏查看'}
              aria-label={fullscreen ? '退出全屏' : '全屏查看'}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] text-slate-600 hover:text-slate-900 hover:bg-slate-50"
            >
              {fullscreen ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              <span>{fullscreen ? '退出全屏' : '全屏'}</span>
            </button>
            <button
              type="button"
              disabled={previewBlocked}
              onClick={() => {
                setSolidifyError(null);
                setSolidifyOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 text-white text-[11px] font-medium hover:bg-slate-800 whitespace-nowrap disabled:opacity-40"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{targetDesktop ? '确认更新替换桌面' : round.solidified ? '再次固化替换' : '确认固化上线'}</span>
            </button>
          </div>
        </div>

        {previewBlocked && (
          <p role="status" className="text-xs text-amber-800">
            {requiredBlocks.length === 0
              ? '这一版没有声明必需业务区块，不能固化；请回到规格确认区块后重新生成'
              : failedBlocks.length
                ? '这些必需区块还没有显示真实数据 · ' + failedBlocks.map((b) => b.label + '（' + (liveStatus.blockChecks?.[b.id]?.reason ?? '尚未读取') + '）').join('；')
                : unverified.length ? '固化前请在预览中读到数据 · ' + unverified.map(op => op.label).join('、') : '请先修复预览中的脚本错误'}
          </p>
        )}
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

      {/* 视图切换 + 目标视口切换 */}
      <div className="shrink-0 px-3 py-1.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100">
          <button type="button" onClick={() => setViewTab('preview')} className={tabBtn(viewTab === 'preview')}>
            实时预览
          </button>
          {declarativeLayout && (
            <button type="button" onClick={() => setViewTab('declarative')} className={tabBtn(viewTab === 'declarative')}>
              声明式清单
            </button>
          )}
          <button
            type="button"
            onClick={() => setViewTab('manifest')}
            className={`${tabBtn(viewTab === 'manifest')} tabular-nums`}
          >
            Manifest 权限 ({candidate.manifest.operations.length})
          </button>
          <button
            type="button"
            onClick={() => setViewTab('json')}
            className={`inline-flex items-center gap-1 ${tabBtn(viewTab === 'json')}`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>清单 JSON</span>
          </button>
        </div>

        {viewTab === 'preview' && (
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="目标视口宽度">
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 text-[11px]">
              {PREVIEW_VIEWPORT_PRESETS.map((preset) => {
                const active = preset.id === viewportId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setViewportId(preset.id)}
                    className={`px-2 py-0.5 rounded-md whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-white text-slate-900 font-medium shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            {viewportFit.widthPx !== null && (
              <span className="text-[11px] font-mono tabular-nums text-slate-500 whitespace-nowrap">
                {viewportFit.scaled ? `缩放 ${Math.round(viewportFit.scale * 100)}%` : '100%'}
              </span>
            )}
            {blueprint && (
              <span
                className="text-[11px] text-slate-500 whitespace-nowrap border-l border-slate-200 pl-2 ml-1"
                title="由顶部全局蓝图控制"
              >
                {LAYOUT_PRESETS[blueprint.layout.presetId].label} · {blueprint.typography.scale}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 预览：写操作 Dry-run 拦截、脚本异常、联动跳转提示 */}
      {viewTab === 'preview' && (
        <>
          {dryRunPreview && (
            <div className="shrink-0 px-3 py-2 border-b border-amber-200 bg-amber-50 text-xs text-amber-950 flex items-start justify-between gap-2">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>
                    Dry-run 写操作拦截预览：{dryRunPreview.label}（{dryRunPreview.worldId}.{dryRunPreview.operationId}）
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

          {navNotice && (
            <div className="shrink-0 px-3 py-1.5 border-b border-blue-200 bg-blue-50 text-[11px] text-blue-800 flex items-center justify-between gap-2">
              <span>{navNotice}</span>
              <button type="button" onClick={() => setNavNotice(null)} className="text-blue-700 hover:underline shrink-0">
                关闭
              </button>
            </div>
          )}

          {/* 画布占满面板剩余高度；选中固定目标视口时等比缩放显示，不重挂载画布 */}
          <div
            ref={stageRef}
            className={`flex-1 min-h-[320px] overflow-hidden bg-slate-100/80 ${
              viewportFit.widthPx !== null ? 'flex justify-center items-start p-2' : 'bg-slate-50'
            }`}
            data-preview-viewport={viewportId}
          >
            <div
              className={
                viewportFit.widthPx !== null
                  ? 'shrink-0 bg-white shadow-sm ring-1 ring-slate-200 rounded-md overflow-hidden flex flex-col'
                  : 'w-full h-full flex flex-col'
              }
              style={
                viewportFit.widthPx !== null
                  ? {
                      width: `${viewportFit.widthPx}px`,
                      height: viewportFit.heightPx !== null ? `${Math.max(320, viewportFit.heightPx)}px` : '100%',
                      transform: viewportFit.scaled ? `scale(${viewportFit.scale})` : undefined,
                      transformOrigin: 'top center',
                    }
                  : undefined
              }
            >
              <RuntimeGrid state={components} version={priorVersion?.composition?.split || priorVersion?.composition?.componentQueries ? null : priorVersion}>
              <DeclarativeLiveDesktop
                desktop={bundle.canvasDesktop}
                tabState={bundle.tabState}
                version={bundle.version}
                previewManifest={candidate.manifest}
                allDesktops={otherDesktops}
                refreshSeq={refreshSeq}
                onStatusUpdate={(st) => setLiveStatus((prev) => ({ ...prev, ...st }))}
                onDryRunPreview={(p) => setDryRunPreview(p)}
                onNavigateDesktop={(target, params) => {
                  const paramText = Object.entries(params)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ');
                  setNavNotice(
                    `原型触发联动跳转 → 目标桌面「${target.name}」${paramText ? `（参数：${paramText}）` : ''}；固化上线后将直接打开目标标签`,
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
              </RuntimeGrid>
            </div>
          </div>
        </>
      )}

      {/* 声明式清单预览（单一宿主 React 渲染器，零 HTML/iframe） */}
      {viewTab === 'declarative' && declarativeLayout && (
        <div className="flex-1 min-h-0 overflow-auto bg-slate-50/60">
          <DeclarativeDesktopView
            layout={declarativeLayout}
            onNavigate={(intent, params) => {
              const paramText = Object.entries(params).map(([k, v]) => `${k}=${v}`).join(', ');
              setNavNotice(`声明式联动 → 意图「${intent}」${paramText ? `（${paramText}）` : ''}`);
            }}
          />
        </div>
      )}

      {/* Manifest 权限声明 */}
      {viewTab === 'manifest' && (
        <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3 text-xs bg-slate-50/40">
          <div className="flex flex-wrap items-center gap-3 text-slate-600">
            <span>
              关联世界：<span className="font-mono text-slate-900">{candidate.manifest.worldIds.join(', ') || '无'}</span>
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span>
              业务意图：<span className="font-mono text-slate-900">{candidate.manifest.intents.join(', ') || '无'}</span>
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span>
              接收参数：<span className="font-mono text-slate-900">{candidate.manifest.acceptsParams.join(', ') || '无'}</span>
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
                        <span className={op.access === 'write' ? 'text-amber-700 font-semibold' : 'text-slate-700'}>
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

      {/* 声明式清单 JSON */}
      {viewTab === 'json' && (
        <div className="flex-1 min-h-0 overflow-auto p-3 bg-slate-50">
          <pre className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] font-mono text-slate-800 overflow-auto">
            {JSON.stringify(declarativeLayout, null, 2)}
          </pre>
        </div>
      )}

      {solidifyError && (
        <div className="shrink-0 px-3 py-2 border-t border-red-200 bg-red-50 text-xs text-red-700">
          固化失败：{solidifyError}
        </div>
      )}

      {solidifyOpen && (
        <DesktopSolidifyModal
          desktop={bundle.desktop}
          draft={bundle.version}
          runtimeErrors={[]}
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
  );
}

/** 尚未生成 HTML 版本时，直接从全局 7 步蓝图实时渲染声明式布局预览 */
function BlueprintDeclarativePreview({ blueprint }: { blueprint: DesktopDesignBlueprint }) {
  const [showJson, setShowJson] = useState(false);
  const layout = useMemo(() => deriveLayoutManifestFromBlueprint(blueprint), [blueprint]);
  const derivedManifest = useMemo(() => deriveDesktopManifestFromLayout(layout), [layout]);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="shrink-0 px-3 py-1.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-slate-600 tabular-nums">
          <span className="font-medium text-slate-900">声明式蓝图预览</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>{layout.rows.length} 行</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>{derivedManifest.operations.length} 个只读操作</span>
          <span aria-hidden="true" className="text-slate-300">·</span>
          <span>{LAYOUT_PRESETS[blueprint.layout.presetId].label}</span>
        </div>
        <button
          type="button"
          onClick={() => setShowJson((v) => !v)}
          className="px-2 py-0.5 rounded-md border border-slate-200 bg-white text-[11px] text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          {showJson ? '返回可视化预览' : '查看清单 JSON'}
        </button>
      </div>
      {showJson ? (
        <div className="flex-1 min-h-0 overflow-auto p-3 bg-slate-50">
          <pre className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] font-mono text-slate-800 overflow-auto">
            {JSON.stringify({ layoutManifest: layout, derivedDesktopManifest: derivedManifest }, null, 2)}
          </pre>
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto bg-slate-50/60">
          <DeclarativeDesktopView layout={layout} />
        </div>
      )}
    </div>
  );
}

