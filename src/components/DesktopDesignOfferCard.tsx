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
import { AlertTriangle, CheckCircle2, Sparkles } from 'lucide-react';
import type { OfferView } from '../shared/desktopConversation';
import type { DesktopDesignSpec, DesktopSpecQuestion } from '../shared/desktopSpec';

interface DesktopDesignOfferCardProps {
  spec: DesktopDesignSpec;
  view: Exclude<OfferView, { kind: 'none' }>;
  /** 点候选答案：当作一条用户发言提交；卡片不是最新时为 false，候选不可点 */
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
  if (questions.length === 0) return null;
  return (
    <div className="space-y-2">
      {questions.map((q) => (
        <div key={q.id} className="space-y-1">
          <div className="text-xs text-slate-800">
            {q.text}
            {!q.decisive && <span className="ml-1.5 text-[10px] text-slate-400">（可不答，按常规做法处理）</span>}
          </div>
          {q.options.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {q.options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  disabled={!enabled}
                  onClick={() => onPick(`${q.text} → ${o.label}`)}
                  title={o.detail}
                  className="text-left px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 hover:border-blue-400 hover:bg-blue-50 disabled:opacity-50 disabled:hover:border-slate-300 disabled:hover:bg-white"
                >
                  <span className="font-medium">{o.label}</span>
                  {o.detail && <span className="block text-[10px] text-slate-500 font-normal max-w-[260px]">{o.detail}</span>}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-slate-400">直接在下方输入回答即可。</div>
          )}
        </div>
      ))}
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
