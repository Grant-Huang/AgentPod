/** 一条助手消息：思考轨迹、正文、看板、来源、产物与操作按钮。 */
import {
  AlertCircle,
  Blocks,
  Brain,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Globe,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';
import { CHAT_FONT_SCALE } from '../app/chatView';
import { INTENT_LABELS } from '../shared/chatStreamReducer';
import type { ChatFontSize, ChatMessage, GapTraceInfo } from '../shared/types';
import { A2UIRichMessageBody } from './A2UISurfaceRenderer';
import { ArtifactCard } from './ArtifactCard';
import { CorrectionAction } from './CorrectionAction';
import { EvidenceManifestView } from './EvidenceManifestView';
import { ExecutionTraceAccordion } from './ExecutionTraceAccordion';
import { ReadingCoverage } from './ReadingCoverage';
import { ReplyActions } from './ReplyActions';

/**
 * 回答下方的「缺口 N」小标记：这次分析里，外部世界有哪些数据没有 / 读不到，被记进了本机缺口账本。
 * 刻意做得很小、默认收起，不抢回答本身的注意力；点开才看明细。
 * 数据来自 record_gap 的结构化结果（trace.gap），只统计记录成功的；同一缺口在同一次分析里只算一个。
 */
function GapChip({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const gaps = new Map<string, GapTraceInfo>();
  for (const t of message.traces || []) {
    if (t.kind === 'gap' && t.ok && t.gap && !gaps.has(t.gap.id)) gaps.set(t.gap.id, t.gap);
  }
  if (gaps.size === 0) return null;
  const rows = [...gaps.values()];

  return (
    <div className="mt-2" data-testid="gap-chip">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="这次分析里，外部系统没有或读不到的数据，已记到本机缺口账本"
        className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50/60 px-2 py-0.5 text-[11px] text-amber-800 hover:bg-amber-50 transition-colors"
      >
        {open ? <ChevronDown className="w-3 h-3" strokeWidth={1.5} /> : <ChevronRight className="w-3 h-3" strokeWidth={1.5} />}
        缺口 {rows.length}
      </button>
      {open && (
        <div className="mt-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600 space-y-1.5" data-testid="gap-chip-detail">
          {rows.map((g) => (
            <div key={g.id} className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-slate-800">{g.need}</span>
              <span className="text-slate-400">{g.kind === 'supply' ? '外部系统没有这类数据' : '有，但这次读不到'}</span>
              <span className="text-slate-400">
                {g.recorded === 'new' ? '· 新记录' : `· 累计被挡住 ${g.blockedCount} 次分析`}
              </span>
            </div>
          ))}
          <div className="text-slate-400">已记在本机，可在 资产与能力 → 接入管理 → 数据缺口 查看、导出。不会自动发给任何人。</div>
        </div>
      )}
    </div>
  );
}

function TraceAccordion({ message }: { message: ChatMessage }) {
  return (
    <ExecutionTraceAccordion
      traces={message.traces || []}
      isStreaming={message.isStreaming}
      liveStatus={message.liveStatus}
      title={message.intent ? INTENT_LABELS[message.intent] : '执行轨迹'}
      activeModel={message.activeModel}
      matchedSkills={message.matchedSkills}
      usage={message.usage}
      escalated={message.escalated}
      cognitiveSummary={message.cognitiveSummary}
      startedAt={message.runStartedAt ?? Date.parse(message.createdAt)}
      durationMs={message.durationMs}
    />
  );
}

export function AssistantMessageView({
  message,
  fontSize,
  isStreaming,
  fallbackModelId,
  onDrillDown,
  onOpenSkillsSettings,
  onOpenDagSettings,
  onOpenCognitionSettings,
  onSaveMemory,
  onTaskAction,
  onOpenArtifact,
  openArtifactId,
  hideCorrection = false,
}: {
  message: ChatMessage;
  fontSize: ChatFontSize;
  isStreaming: boolean;
  fallbackModelId: string;
  onTaskAction?: (message: ChatMessage, action: 'cancel' | 'approve' | 'reject' | 'retry') => void;
  onDrillDown: (prompt: string) => void;
  onOpenSkillsSettings: () => void;
  onOpenDagSettings: () => void;
  onOpenCognitionSettings: () => void;
  /** 保存本条回答识别出的记忆；对照实验里不提供 */
  onSaveMemory?: import('./useReplyMemory').ReplyMemoryAction;
  /** 在右侧栏打开产物（对照会话不提供，仍在卡片内预览）；openArtifactId 是右侧栏正在显示的那份 */
  onOpenArtifact?: (artifactId: string) => void;
  openArtifactId?: string;
  /** 隐藏「选段纠错」入口（对比测试里不使用） */
  hideCorrection?: boolean;
}) {
  return (
    <div>
      {/* 对中途补充的回应：像正常回复一样先说一句，不写进正文，也不进入发给模型的历史 */}
      {message.followUp && (
        <p role="status" className={`mb-3 leading-relaxed text-slate-900 ${CHAT_FONT_SCALE[fontSize].body}`}>
          好的，这一点我会一起考虑，原来的要求不变。刚才那版先停下，我重新整理一版，能用的内容会沿用。
        </p>
      )}

      <TraceAccordion message={message} />
      {message.readingProgress && <ReadingCoverage progress={message.readingProgress} />}

      {message.escalated && (
        <div className="mb-3 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800">
          <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.5} />
          <span>
            本轮触发模型升级，当前模型为{' '}
            <code className="font-mono font-semibold">{message.activeModel}</code>{' '}
          </span>
        </div>
      )}

      {message.installedSkills && message.installedSkills.length > 0 && (
        <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Blocks className="w-4 h-4 text-emerald-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              技能库已更新：
              <strong className="font-semibold">
                {message.installedSkills.map((s) => s.name).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSkillsSettings}
            className="text-emerald-700 hover:underline font-medium shrink-0"
          >
            在设置·技能中心查看
          </button>
        </div>
      )}

      {message.savedDags && message.savedDags.length > 0 && (
        <div className="mb-3 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Workflow className="w-4 h-4 text-indigo-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              DAG 工作流已持久化保存：
              <strong className="font-semibold">
                {message.savedDags.map((d) => d.name).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenDagSettings}
            className="text-indigo-700 hover:underline font-medium shrink-0"
          >
            在设置·工作流 DAG 查看
          </button>
        </div>
      )}

      {message.savedMemories && message.savedMemories.length > 0 && (
        <div className="mb-3 rounded-lg border border-teal-200 bg-teal-50/60 px-3.5 py-2.5 text-xs text-teal-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Brain className="w-4 h-4 text-teal-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              已记录长期记忆：
              <strong className="font-semibold">
                {message.savedMemories.map((m) => m.key).join('、')}
              </strong>
              {message.savedMemories.some((m) => m.status === 'disputed')
                ? '（发现与历史冲突，待裁决）'
                : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCognitionSettings}
            className="text-teal-700 hover:underline font-medium shrink-0"
          >
            在设置·记忆与品味查看
          </button>
        </div>
      )}

      {message.soulProposals && message.soulProposals.length > 0 && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" strokeWidth={1.5} />
            <span className="truncate">
              提交 Soul 宪章修订提案（需审批后生效）：
              <strong className="font-semibold">
                {message.soulProposals.map((p) => p.title).join('、')}
              </strong>
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCognitionSettings}
            className="text-amber-800 hover:underline font-medium shrink-0"
          >
            前往审批
          </button>
        </div>
      )}

      {/* 只有等待审批和失败需要用户处理，才单独占一行；执行中、已完成等状态看上面的执行记录 */}
      {message.taskId && onTaskAction && (message.taskState === 'awaiting_approval' || message.taskState === 'failed') && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-xs text-slate-600">
          <span className="truncate">
            {message.taskState === 'awaiting_approval' ? '等待审批' : '执行失败'}
            {message.taskState === 'awaiting_approval' && message.approvalReason
              ? `（${message.approvalReason}）`
              : ''}
            {message.taskState === 'failed' && message.taskDetail && message.taskDetail !== message.error
              ? `：${message.taskDetail}`
              : ''}
          </span>
          <span className="flex items-center gap-3 shrink-0">
            {message.taskState === 'awaiting_approval' && (
              <>
                <button
                  type="button"
                  onClick={() => onTaskAction(message, 'approve')}
                  className="text-blue-700 font-medium hover:underline"
                >
                  批准执行
                </button>
                <button
                  type="button"
                  onClick={() => onTaskAction(message, 'reject')}
                  className="text-slate-600 hover:underline"
                >
                  拒绝
                </button>
              </>
            )}
            {/* 终止统一由输入框的“方块”按钮完成，不在消息内容里放终止入口；已终止的任务不可重启，只有执行失败的才可重试 */}
            {message.taskState === 'failed' && (
              <button
                type="button"
                onClick={() => onTaskAction(message, 'retry')}
                className="text-blue-700 font-medium hover:underline"
              >
                重试
              </button>
            )}
          </span>
        </div>
      )}

      {message.isStreaming &&
        !message.content &&
        (message.surfaces?.length || 0) === 0 &&
        (message.artifacts?.length || 0) === 0 && (
          <div className="flex items-center gap-2.5 py-2 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" strokeWidth={1.5} />
            <span>
              {message.liveStatus || `正在路由（${message.activeModel || fallbackModelId}）`}
              ...
            </span>
          </div>
        )}

      <A2UIRichMessageBody
        content={message.content || ''}
        surfaces={message.surfaces}
        isStreaming={Boolean(message.isStreaming)}
        fontScale={CHAT_FONT_SCALE[fontSize]}
        onDrillDown={onDrillDown}
      />

      {!hideCorrection && message.content && !message.isStreaming && <CorrectionAction />}
      {!message.isStreaming && <GapChip message={message} />}

      {message.artifacts && message.artifacts.length > 0 && (
        <div className="mt-3 space-y-2">
          {message.artifacts.map((art) => (
            <ArtifactCard
              key={art.artifactId}
              artifact={art}
              onOpenPanel={onOpenArtifact && (() => onOpenArtifact(art.artifactId))}
              panelActive={openArtifactId === art.artifactId}
            />
          ))}
        </div>
      )}

      {message.sources && message.sources.length > 0 && (
        <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <Globe className="w-3.5 h-3.5 text-blue-600" strokeWidth={1.5} />
            <span>联网检索参考来源</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {message.sources.map((src, idx) => (
              <a
                key={idx}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-slate-200 bg-slate-50/50 hover:bg-blue-50/50 hover:border-blue-300 text-xs text-slate-700 hover:text-blue-700 transition-colors"
              >
                <span className="min-w-0">
                  <span className="block truncate">
                    {src.index ? `[${src.index}] ` : ''}
                    {src.title}
                  </span>
                  {(src.domain || src.publishedDate) && (
                    <span className="block truncate text-[11px] text-slate-400">
                      {[src.domain, src.publishedDate?.slice(0, 16)].filter(Boolean).join(' · ')}
                    </span>
                  )}
                </span>
                <ExternalLink className="w-3 h-3 shrink-0 text-slate-400" strokeWidth={1.5} />
              </a>
            ))}
          </div>
        </div>
      )}

      {message.evidence && <EvidenceManifestView manifest={message.evidence} />}

      {message.stopped && (
        <div className="mt-3 text-[11px] text-slate-500">
          {message.superseded
            ? '这一版先停在这里，下面结合你的补充继续（已生成的内容保留）'
            : '已停止生成（已生成的内容予以保留）'}
        </div>
      )}

      {message.error && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>{message.error}</span>
        </div>
      )}

      {!message.isStreaming && (
        <ReplyActions
          message={message}
          disabled={isStreaming}
          onSelectSuggestion={onDrillDown}
          onSaveMemory={onSaveMemory}
          onOpenMemoryCenter={onOpenCognitionSettings}
        />
      )}
    </div>
  );
}
