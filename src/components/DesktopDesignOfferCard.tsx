/**
 * 设计会话里的「可生成」卡片：挂在助手发言之后。
 *
 * - 规格就绪：摘要（目标、区块、指标、绑定的数据）、数据缺口（明说"这部分会显示未接入"）、假设，
 *   以及生成按钮。生成是对话里的一个动作，输入框只有一个提交按钮。
 * - 规格没落实：不给生成按钮，只列出还差什么；问题带候选答案，点一下就是一条用户发言。
 *
 * 能不能生成由服务端判定（design-turn 响应里的 readiness），卡片只负责渲染 `OfferView`；
 * 卡片过期、上一版还在生成等情形由 `offerViewForTurn` 给出，按钮置灰并写明原因。
 */
import { useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Send, Sparkles } from 'lucide-react';
import {
  countSpecSelections,
  formatSpecOptionSelections,
  toggleSpecOptionSelection,
  type OfferView,
  type SpecOptionSelections,
} from '../shared/desktopConversation';
import type { DesktopDesignSpec, DesktopSpecQuestion } from '../shared/desktopSpec';

interface DesktopDesignOfferCardProps {
  spec: DesktopDesignSpec;
  view: Exclude<OfferView, { kind: 'none' }>;
  /** 点候选答案：支持多选后一起提交为一条用户发言；卡片不是最新时为 false，候选不可点 */
  chipsEnabled: boolean;
  onPickOption: (text: string) => void;
  onGenerate: (spec: DesktopDesignSpec) => void;
}

function QuestionChips({
  questions,
  enabled,
  onPick,
}: {
  questions: DesktopSpecQuestion[];
  enabled: boolean;
  onPick: (text: string) => void;
}) {
  const [selections, setSelections] = useState<SpecOptionSelections>({});

  if (questions.length === 0) return null;

  const hasAnyOptions = questions.some((q) => q.options.length > 0);
  const selectedCount = countSpecSelections(questions, selections);

  const handleSubmitSelections = () => {
    const formatted = formatSpecOptionSelections(questions, selections);
    if (!formatted) return;
    onPick(formatted);
  };

  return (
    <div className="space-y-2.5">
      {questions.map((q) => {
        const pickedForQ = selections[q.id] ?? [];
        return (
          <div key={q.id} className="space-y-1">
            <div className="text-xs text-slate-800">
              {q.text}
              {!q.decisive && <span className="ml-1.5 text-[10px] text-slate-400">（可不答，按常规做法处理）</span>}
            </div>
            {q.options.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {q.options.map((o) => {
                  const selected = pickedForQ.includes(o.label);
                  return (
                    <button
                      key={o.label}
                      type="button"
                      disabled={!enabled}
                      aria-pressed={selected}
                      onClick={() => setSelections((prev) => toggleSpecOptionSelection(prev, q.id, o.label))}
                      title={o.detail}
                      className={`text-left px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                        selected
                          ? 'border-blue-500 bg-blue-50 text-blue-950 ring-1 ring-blue-300'
                          : 'border-slate-300 bg-white text-slate-800 hover:border-blue-400 hover:bg-blue-50/60'
                      } disabled:opacity-50 disabled:hover:border-slate-300 disabled:hover:bg-white`}
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <span
                          className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded border shrink-0 ${
                            selected
                              ? 'border-blue-600 bg-blue-600 text-white'
                              : 'border-slate-300 bg-white text-transparent'
                          }`}
                          aria-hidden="true"
                        >
                          <Check className="w-2.5 h-2.5" strokeWidth={2.5} />
                        </span>
                        <span>{o.label}</span>
                      </span>
                      {o.detail && (
                        <span className="block pl-5 mt-0.5 text-[10px] text-slate-500 font-normal max-w-[260px]">
                          {o.detail}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="text-[11px] text-slate-400">直接在下方输入回答即可。</div>
            )}
          </div>
        );
      })}

      {hasAnyOptions && (enabled || selectedCount > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2 text-[11px] text-slate-500">
            {selectedCount > 0 ? (
              <>
                <span className="font-medium text-blue-700 tabular-nums">已选 {selectedCount} 项</span>
                {enabled && (
                  <button
                    type="button"
                    onClick={() => setSelections({})}
                    className="text-slate-500 hover:text-slate-800 underline underline-offset-2"
                  >
                    清空
                  </button>
                )}
              </>
            ) : (
              <span>点击卡片可多选，选好后点右侧按钮提交</span>
            )}
          </div>

          <button
            type="button"
            disabled={!enabled || selectedCount === 0}
            onClick={handleSubmitSelections}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:hover:bg-blue-600 transition-colors"
          >
            <Send className="w-3 h-3" />
            <span>{selectedCount > 0 ? `提交已选 (${selectedCount})` : '提交已选'}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function DesktopDesignOfferCard({ spec, view, chipsEnabled, onPickOption, onGenerate }: DesktopDesignOfferCardProps) {
  if (view.kind === 'blocked') {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-3 space-y-2.5" aria-label="还差这些才能生成">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>还差这些，才能生成</span>
        </div>
        <ul className="list-disc pl-5 space-y-0.5 text-xs text-amber-900">
          {view.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
        <QuestionChips questions={spec.questions} enabled={chipsEnabled} onPick={onPickOption} />
      </div>
    );
  }

  const nonDecisive = spec.questions.filter((q) => !q.decisive);
  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 space-y-2.5" aria-label="规格已就绪，可以生成">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
        <CheckCircle2 className="w-3.5 h-3.5" />
        <span>规格已就绪，可以生成</span>
      </div>

      <div className="space-y-1 text-xs text-slate-800">
        <div>
          <span className="text-slate-500">目标：</span>
          {spec.goal}
        </div>
        {spec.sections.length > 0 && (
          <div>
            <span className="text-slate-500">区块：</span>
            {spec.sections.join('、')}
          </div>
        )}
        {spec.metrics.length > 0 && (
          <div>
            <span className="text-slate-500">指标：</span>
            {spec.metrics.join('；')}
          </div>
        )}
        <div>
          <span className="text-slate-500">使用的数据：</span>
          {spec.bindings.length > 0 ? spec.bindings.map((b) => b.label).join('、') : '无（没有可用的世界数据）'}
        </div>
        {spec.assumptions.length > 0 && (
          <div>
            <span className="text-slate-500">假设：</span>
            {spec.assumptions.join('；')}
          </div>
        )}
      </div>

      {spec.dataGaps.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">
          <div className="font-semibold">数据缺口：下面这些在已连接的世界里没有，页面上这部分会显示「未接入」，不会编造</div>
          <ul className="list-disc pl-5">
            {spec.dataGaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      <QuestionChips questions={nonDecisive} enabled={chipsEnabled} onPick={onPickOption} />

      <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
        <button
          type="button"
          disabled={!view.canGenerate}
          onClick={() => onGenerate(spec)}
          title={view.disabledReason}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:hover:bg-blue-600"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>按此规格生成</span>
        </button>
        {view.disabledReason ? (
          <span className="text-[11px] text-slate-500">{view.disabledReason}</span>
        ) : (
          <span className="text-[11px] text-slate-500">还想改？直接在下方继续说，规格会更新。</span>
        )}
      </div>
    </div>
  );
}
