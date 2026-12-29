/**
 * 通用可折叠执行过程（Trace）手风琴组件。
 * 用于普通会话执行轨迹与工作桌面构建过程的主要步骤实时展示与折叠回看。
 */
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Blocks,
  Brain,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  GitBranch,
  Globe,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Workflow,
  Wrench,
} from 'lucide-react';
import { SHOW_STEP_RUNTIME, formatElapsed, formatStepRuntime, formatStepUsage, formatTitleActor, formatTokenBreakdown, formatTokensK } from '../shared/stepRuntime';
import type { ChatMessage, ChatTraceItem, TokenUsage } from '../shared/types';

export interface ExecutionTraceAccordionProps {
  traces: ChatTraceItem[];
  isStreaming?: boolean;
  liveStatus?: string;
  title?: string;
  activeModel?: string;
  matchedSkills?: string[];
  usage?: TokenUsage;
  escalated?: boolean;
  cognitiveSummary?: ChatMessage['cognitiveSummary'];
  /** 是否在标题摘要中展示步骤总数（如「4 个步骤」） */
  showStepCount?: boolean;
  /** 默认是否展开；若设为 undefined 则在 defaultOpen 为 false */
  defaultOpen?: boolean;
  /** 当流式进行中自动展开且流式结束时自动收起（用户手动切换后尊重用户操作） */
  autoCollapseOnDone?: boolean;
  /** 开始时间戳（ms）：进行中据此显示动态总耗时 */
  startedAt?: number;
  /** 结束后的总耗时（ms） */
  durationMs?: number;
  className?: string;
}

/** 动态耗时：每 200ms 刷新一次，只重渲染这个小组件 */
export function ElapsedTime({ startedAt }: { startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, []);
  return <>{formatElapsed(now - (startedAt ?? now))}</>;
}

export function ExecutionTraceAccordion({
  traces,
  isStreaming = false,
  liveStatus,
  title = '执行轨迹',
  activeModel,
  matchedSkills,
  usage,
  escalated,
  cognitiveSummary,
  showStepCount = false,
  defaultOpen = false,
  autoCollapseOnDone = false,
  startedAt,
  durationMs,
  className = 'mb-3',
}: ExecutionTraceAccordionProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen);
  const userToggledRef = useRef(false);
  const wasStreamingRef = useRef(isStreaming);

  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = isStreaming;
    if (!autoCollapseOnDone || userToggledRef.current) return;
    if (!wasStreaming && isStreaming) {
      setOpen(true);
    } else if (wasStreaming && !isStreaming) {
      setOpen(false);
    }
  }, [isStreaming, autoCollapseOnDone]);

  if (traces.length === 0) return null;

  const stages = new Map<string, number>();
  for (const trace of traces) {
    const tokens = trace.usage?.totalTokens;
    if (!tokens) continue;
    const stage = trace.id.startsWith('reading_') ? (trace.label.includes('核对引文') ? '重读' : '阅读')
      : trace.id.startsWith('trace_synth_') ? '汇总与成稿' : trace.id.startsWith('fact_') ? '事实核验' : '其他调用';
    stages.set(stage, (stages.get(stage) ?? 0) + tokens);
  }
  const sqlCount = traces.filter((t) => t.kind === 'sql').length;
  const searchCount = traces.filter((t) => t.kind === 'search').length;
  const artifactCount = traces.filter((t) => t.kind === 'artifact').length;
  const showUsage = usage !== undefined && usage.totalTokens > 0;
  const showElapsed = isStreaming ? startedAt !== undefined : durationMs !== undefined;
  const heading = isStreaming && liveStatus ? liveStatus : title;
  const actor = formatTitleActor(heading, traces, activeModel);
  const doneCount = traces.filter((t) => t.status === 'done').length;

  return (
    <div className={`${className} rounded-lg border border-slate-200 bg-slate-50/70 overflow-hidden`}>
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true;
          setOpen((v) => !v);
        }}
        aria-expanded={open}
        className="w-full flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3.5 py-2 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100/60 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0 max-w-full truncate">
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
          )}
          <span className="font-medium text-slate-800 truncate">
            {heading}
          </span>
          {/* 当前用的模型或 agent，紧跟标题 */}
          {actor && (
            <span className="font-mono text-[11px] text-slate-600 truncate">{actor}</span>
          )}
          {matchedSkills && matchedSkills.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-blue-700 font-medium truncate">
                {matchedSkills.join(' / ')}
              </span>
            </>
          )}
          {showStepCount && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">
                {isStreaming ? `${doneCount}/${traces.length} 步` : `${traces.length} 个步骤`}
              </span>
            </>
          )}
          {sqlCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{sqlCount} 次 SQL</span>
            </>
          )}
          {searchCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{searchCount} 次联网</span>
            </>
          )}
          {!showStepCount && artifactCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{artifactCount} 份产物</span>
            </>
          )}
          {escalated && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 font-medium shrink-0">已触发熔断升级</span>
            </>
          )}
        </div>
        {(showUsage || showElapsed) && (
          <span
            className="text-[11px] text-slate-500 tabular-nums"
            title="输入包含缓存命中的部分；“—”表示模型服务没有返回缓存计数"
          >
            {showUsage && `${formatTokensK(usage.totalTokens)} tokens（${formatTokenBreakdown(usage)}）`}
            {showUsage && showElapsed && ' · '}
            {showElapsed && (isStreaming ? <ElapsedTime startedAt={startedAt} /> : formatElapsed(durationMs ?? 0))}
          </span>
        )}
      </button>

      {open && (
        <div className="border-t border-slate-200 bg-white px-3.5 py-2.5 space-y-2.5">
          {cognitiveSummary && (
            <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5 pb-2 border-b border-slate-100">
              <Brain className="w-3.5 h-3.5 text-teal-600 shrink-0" strokeWidth={1.5} />
              <span>
                认知上下文：灵魂宪章 ~{cognitiveSummary.soulTokensEst} tok · 长期记忆{' '}
                {cognitiveSummary.memoryCount} 条 ({cognitiveSummary.memoryTokensEst}{' '}
                tok) · 品味契约 {cognitiveSummary.tasteRulesCount} 条
              </span>
            </div>
          )}
          {traces.map((t) => {
            const isItemRunning = t.status === 'running' && isStreaming;
            const metaParts = [
              SHOW_STEP_RUNTIME && t.runtime ? formatStepRuntime(t.runtime, t.modelId) : null,
              t.tokens !== undefined && t.tokens > 0
                ? `${t.tokens.toLocaleString('zh-CN')} tokens`
                : null,
              t.rowCount !== undefined ? `${t.rowCount} 行` : null,
              t.durationMs !== undefined ? `${t.durationMs}ms` : null,
            ].filter(Boolean);
            const detail = (t.detail ?? '') + (SHOW_STEP_RUNTIME && t.usage ? formatStepUsage(t.usage, t.budget) : '');

            return (
              <div key={t.id} className="text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-x-2 text-slate-700">
                  <div className="flex items-center gap-2 min-w-0 max-w-full">
                    {isItemRunning ? (
                      <Loader2
                        className="w-3.5 h-3.5 animate-spin text-blue-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.status === 'error' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" strokeWidth={1.5} />
                    ) : t.status === 'running' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'escalation' ? (
                      <ShieldAlert
                        className="w-3.5 h-3.5 text-amber-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'model' ? (
                      <Cpu className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'sql' ? (
                      <Database
                        className={`w-3.5 h-3.5 shrink-0 ${
                          t.ok === false ? 'text-red-600' : 'text-blue-600'
                        }`}
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'search' || t.kind === 'world' ? (
                      <Globe className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'gap' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'skill' ? (
                      <Blocks
                        className="w-3.5 h-3.5 text-emerald-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'dag' ? (
                      <Workflow
                        className="w-3.5 h-3.5 text-indigo-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'memory' ? (
                      <Brain className="w-3.5 h-3.5 text-teal-600 shrink-0" strokeWidth={1.5} />
                    ) : t.kind === 'soul' ? (
                      <ShieldCheck
                        className="w-3.5 h-3.5 text-amber-600 shrink-0"
                        strokeWidth={1.5}
                      />
                    ) : t.kind === 'artifact' ? (
                      <Wrench className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={1.5} />
                    ) : (
                      <GitBranch
                        className="w-3.5 h-3.5 text-slate-500 shrink-0"
                        strokeWidth={1.5}
                      />
                    )}
                    <span className={`font-medium truncate ${t.status === 'error' ? 'text-red-700' : ''}`}>
                      {t.status === 'running' && !isStreaming ? t.label.replace(/^正在/, '') : t.label}
                    </span>
                  </div>
                  {isItemRunning ? (
                    <span className="font-mono text-[11px] text-blue-600 tabular-nums shrink-0">
                      进行中 · <ElapsedTime startedAt={t.startedAt} />
                    </span>
                  ) : t.status === 'running' ? (
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                      未完成
                    </span>
                  ) : (
                    metaParts.length > 0 && (
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums min-w-0 break-words">
                        {metaParts.join(' · ')}
                      </span>
                    )
                  )}
                </div>
                {detail && (
                  <p className={`text-[11px] pl-5 whitespace-pre-line ${t.status === 'error' ? 'text-red-600' : 'text-slate-500'}`}>
                    {detail}
                  </p>
                )}
                {t.sql && (
                  <pre className="ml-5 p-2 rounded border border-slate-200 bg-slate-50 font-mono text-[11px] text-slate-800 overflow-x-auto">
                    {t.sql}
                  </pre>
                )}
              </div>
            );
          })}

          {!isStreaming && stages.has('阅读') && (
            <div className="pt-2 text-[11px] text-slate-600 tabular-nums">
              分阶段 Token · {[...stages].map(([name, n]) => name + ' ' + n.toLocaleString('zh-CN')).join(' · ')}
            </div>
          )}
          {!isStreaming && usage && usage.totalTokens > 0 && (
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
              <span>本轮模型消耗统计</span>
              <span>
                总计{' '}
                <strong className="font-mono font-semibold text-slate-800">
                  {usage.totalTokens.toLocaleString('zh-CN')}
                </strong>{' '}
                tokens（输入 {usage.promptTokens.toLocaleString('zh-CN')} · 输出{' '}
                {usage.completionTokens.toLocaleString('zh-CN')}）
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
