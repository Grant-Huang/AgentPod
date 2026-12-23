/**
 * G-UI 设计会话里的「一个版本」小卡片（对话流里每个版本只留这一张）。
 * 只放对话需要的东西：版本号、依据的需求、构建过程、生成中/失败状态、变更摘要与能力校验警告，
 * 以及「在右侧预览」「基于此版继续改」。桌面本身（预览、全屏、Manifest、HTML 源码、固化）
 * 在右侧的 DesktopDesignPreviewPanel 里——桌面是独立显示的，不挤在对话流里。版本以 vN 标识。
 */
import { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  LayoutDashboard,
  Loader2,
  MonitorPlay,
  Square,
} from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  type DesktopDesignRound,
  formatDurationZh,
  type RoundDurationEstimate,
} from '../shared/desktopTypes';
import { versionLabel } from '../shared/desktopConversation';
import { DesktopDesignPlanBlock } from './DesktopDesignPlanBlock';
import { ElapsedTime, ExecutionTraceAccordion } from './ExecutionTraceAccordion';

interface DesktopDesignRoundCardProps {
  round: DesktopDesignRound;
  /** 本机同模型的历史耗时估计；样本不足时为 null（此时不显示，不编数字） */
  durationEstimate: RoundDurationEstimate | null;
  /** 右侧面板此刻正在预览的就是这一版 */
  previewing: boolean;
  /** 点「在右侧预览」：让面板切到这一版（窄屏下同时切到"预览"分段） */
  onPreview: (round: DesktopDesignRound) => void;
  onUseAsBase: (round: DesktopDesignRound) => void;
  /** 失败后按这一版自己的规格重新生成（没有规格的旧数据不显示此按钮） */
  onRegenerate: (round: DesktopDesignRound) => void;
  /** 停止本版生成（生成动作在对话里发起，停止就在生成中的版本卡片上） */
  onAbort: () => void;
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
  durationEstimate,
  previewing,
  onPreview,
  onUseAsBase,
  onRegenerate,
  onAbort,
  onOpenDesktop,
}: DesktopDesignRoundCardProps) {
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
            startedAt={fallbackStartedAt || undefined}
            durationMs={round.durationMs}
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
      ) : round.status === 'error' || !candidate ? (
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
          {/* 变更摘要与能力校验警告（桌面本身在右侧面板里看） */}
          <div className="px-4 py-2.5 bg-slate-50/40 space-y-2">
            <div className="text-xs min-w-0">
              <span className="font-semibold text-slate-900">{candidate.name}</span>
              {candidate.summary && <span className="ml-2 text-slate-600">— {candidate.summary}</span>}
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

          {/* 卡片底部：固化状态 + 预览 / 基于此版继续改 */}
          <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {round.solidified ? (
                <button
                  type="button"
                  onClick={() => onOpenDesktop(round.solidified!.desktopId)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium max-w-full"
                >
                  <LayoutDashboard className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">已固化至「{round.solidified.desktopName}」</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </button>
              ) : (
                <span className="text-[11px] text-slate-500">开发态原型（尚未覆盖正式桌面；写操作走 Dry-run）</span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onPreview(round)}
                aria-pressed={previewing}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border font-medium transition-colors whitespace-nowrap ${
                  previewing
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <MonitorPlay className="w-3.5 h-3.5" />
                <span>{previewing ? '预览中' : '在右侧预览'}</span>
              </button>
              <button
                type="button"
                onClick={() => onUseAsBase(round)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-medium transition-colors whitespace-nowrap"
              >
                <GitBranch className="w-3.5 h-3.5 text-slate-500" />
                <span>基于此版继续改</span>
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
