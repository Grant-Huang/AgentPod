import { useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Send, Sparkles } from 'lucide-react';
import {
  countSpecSelections,
  formatSpecOptionSelections,
  toggleSpecOptionSelection,
  type OfferView,
  type SpecOptionSelections,
} from '../shared/desktopConversation';
import { describeBlockChart } from '../shared/desktopBlocks';
import {
  buildAlignmentFromSpecReadiness,
  type AlignmentResolution,
  type AlignmentRow,
  type AlignmentStatus,
} from '../shared/desktopBlueprint';
import { shrinkOptionsFor } from '../shared/desktopCorrection';
import type { DesktopDesignSpec, DesktopSpecQuestion, SpecReadiness } from '../shared/desktopSpec';

interface DesktopDesignOfferCardProps {
  spec: DesktopDesignSpec;
  readiness: SpecReadiness;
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
              <div className="text-[11px] text-slate-500">在下方输入回答，{q.example ? `例如：${q.example}` : q.decisive ? '写明具体编号、数值或日期' : '不确定就回复“按默认处理”'}。</div>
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

const STATUS_META: Record<AlignmentStatus, { label: string; cls: string }> = {
  ready: { label: '已就绪', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  needs_input: { label: '待确认', cls: 'text-amber-800 bg-amber-50 border-amber-200' },
  partial: { label: '部分覆盖', cls: 'text-amber-800 bg-amber-50 border-amber-200' },
  blocked: { label: '阻塞', cls: 'text-red-700 bg-red-50 border-red-200' },
};

function resolutionLabel(res: AlignmentResolution): string {
  switch (res.action) {
    case 'provide_input': return '补参数';
    case 'confirm_alert_states': return '确认异常态';
    case 'accept_partial': return '接受部分覆盖';
    case 'remove_item': return '移除此块';
    case 'log_gap': return '记入缺口';
  }
}

function resolutionPrompt(row: AlignmentRow, res: AlignmentResolution): string {
  const target = row.component?.blockId ? `区块「${row.question}」（${row.component.blockId}）` : `「${row.question}」`;
  switch (res.action) {
    case 'provide_input':
      return `请告诉我${target}需要补充哪些参数或字段${res.paramNames.length ? `（${res.paramNames.join('、')}）` : ''}，补充后重新试读。`;
    case 'confirm_alert_states':
      return `请列出${target}字段「${res.field}」的可选枚举值，供我确认哪些状态算异常。`;
    case 'accept_partial':
      return `已知晓${target}的部分覆盖限制（${res.note}），仅按当前可核验数据继续。`;
    case 'remove_item':
      return `请移除${target}，同步调整目标与绑定后重新试读。`;
    case 'log_gap':
      return `请将${target}登记为数据缺口（原因：${res.reason}），不生成占位假图。`;
  }
}

function AlignmentTable({
  rows,
  enabled,
  onPick,
}: {
  rows: AlignmentRow[];
  enabled: boolean;
  onPick: (text: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto" aria-label="目标数据源组件三向对齐表">
      <table className="w-full text-[11px] border-collapse">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="text-left font-medium px-2 py-1.5 border-b border-slate-200">要回答的问题</th>
            <th className="text-left font-medium px-2 py-1.5 border-b border-slate-200">数据源与实测状态</th>
            <th className="text-left font-medium px-2 py-1.5 border-b border-slate-200">组件与建议宽度</th>
            <th className="text-left font-medium px-2 py-1.5 border-b border-slate-200">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const st = STATUS_META[row.status];
            return (
              <tr key={row.id} className="border-t border-slate-100 align-top">
                <td className="px-2 py-1.5 text-slate-800">
                  <div className="font-medium">{row.question}</div>
                  {row.notes.length > 0 && <div className="text-[10.5px] text-slate-500 mt-0.5">{row.notes.join('；')}</div>}
                </td>
                <td className="px-2 py-1.5 text-slate-700">
                  <span className={`inline-block px-1.5 py-0.5 rounded border text-[10.5px] font-medium ${st.cls}`}>
                    {st.label}
                  </span>
                  {row.source && (
                    <div className="font-mono text-[10px] text-slate-500 mt-0.5 break-all">
                      {row.source.operationId} · {row.source.path}
                    </div>
                  )}
                </td>
                <td className="px-2 py-1.5 text-slate-700 whitespace-nowrap">
                  {row.component ? (
                    <span className="font-mono text-[10.5px]">
                      {row.component.kind} · w{row.component.span}
                    </span>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  {row.resolutions.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {row.resolutions.map((res, idx) => (
                        <button
                          key={`${row.id}_${res.action}_${idx}`}
                          type="button"
                          disabled={!enabled}
                          onClick={() => onPick(resolutionPrompt(row, res))}
                          className="text-[10.5px] text-blue-700 hover:underline disabled:opacity-40 whitespace-nowrap"
                        >
                          {resolutionLabel(res)}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[10.5px] text-slate-400">无需处理</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function DesktopDesignOfferCard({ spec, readiness, view, chipsEnabled, onPickOption, onGenerate }: DesktopDesignOfferCardProps) {
  const [partialAcked, setPartialAcked] = useState(false);
  const alignment = readiness.alignment ?? (spec.blocks.length || spec.dataGaps.length
    ? buildAlignmentFromSpecReadiness({
        goal: spec.goal,
        sections: spec.sections,
        metrics: spec.metrics,
        bindings: spec.bindings,
        blocks: spec.blocks,
        dataGaps: spec.dataGaps,
        checks: readiness.checks,
        blockResults: readiness.blocks,
      })
    : undefined);
  const hasPartialRows = !!alignment?.rows.some((r) => r.status === 'partial');
  const evidence = readiness.checks?.length || alignment?.rows.length ? (
    <div className="space-y-2 text-xs text-slate-700">
      {alignment && alignment.rows.length > 0 && (
        <AlignmentTable rows={alignment.rows} enabled={chipsEnabled} onPick={onPickOption} />
      )}
      {readiness.checks?.length ? (
        <>
          <div className="font-semibold">MCP 试读结果 · 试读成功不等于区块可用</div>
          {readiness.checks.map(c => {
            const b = spec.bindings.find(v => v.worldId === c.worldId && v.operationId === c.operationId);
            return <div className="break-words rounded-lg bg-white/80 p-2" key={JSON.stringify([c.worldId, c.operationId])}>
              <div className="font-medium">{c.source} · {b?.label} · 试读成功</div>
              <code className="break-all">{c.worldId} / {c.operationId} {b?.arguments && JSON.stringify(b.arguments)}</code>
              {c.conditions && <div>读取条件 · {c.conditions}</div>}
              <div>读到字段 · {c.fields.join('、')}</div>
              {b?.reason && <div>{b.reason}</div>}
            </div>;
          })}
        </>
      ) : null}
      {readiness.blocks?.length ? (
        <ul className="list-disc pl-5">
          {readiness.blocks.map((block) => {
            // 图表用哪些字段、哪些状态算异常，须在确认前让用户看到
            const chart = spec.blocks.find((b) => b.id === block.id)?.chart;
            return <li key={block.id}>{block.id} · {block.label}{chart ? ' · ' + describeBlockChart(chart) : ''} · {block.ok ? '区块可用' : (block.reason || '区块未通过')}</li>;
          })}
        </ul>
      ) : null}
    </div>
  ) : null;
  if (view.kind === 'blocked') {
    const verified = readiness.blocks?.filter(b => b.ok).map(b => b.id) ?? [];
    const narrow = verified.length
      ? '仅保留已核验区块 ' + verified.join('、') + ' 及其有依据的指标，移除缺口区块，同步缩小目标和绑定，重新试读后让我确认。'
      : '请根据试读字段提出一个最小可行范围，说明需要移除的内容，等我确认后再缩减。';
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
        {evidence}
        {evidence && chipsEnabled && <div className="space-y-1">
          <button type="button" className="text-xs text-blue-700 hover:underline"
            onClick={() => onPickOption(narrow)}>
            {verified.length ? '仅保留已核验区块，重新核对' : '请建议可保留的范围'}
          </button>
          {shrinkOptionsFor(spec, readiness).map((option) => (
            <button key={option} type="button" className="block text-left text-xs text-blue-700 hover:underline" onClick={() => onPickOption(option)}>{option}</button>
          ))}
        </div>}
        <QuestionChips questions={spec.questions} enabled={chipsEnabled} onPick={onPickOption} />
      </div>
    );
  }

  const nonDecisive = spec.questions.filter((q) => !q.decisive);
  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 space-y-2.5" aria-label="请确认桌面范围和试读结果">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
        <CheckCircle2 className="w-3.5 h-3.5" />
        <span>请确认桌面范围和试读结果</span>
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

      {evidence}
      {spec.scopeNotes?.length ? (
        <div className="rounded-lg bg-amber-50 p-2 text-xs text-amber-950 space-y-1">
          <div className="font-medium">请核对规划与复核提出的范围说明</div>
          <ul className="list-disc pl-5">{spec.scopeNotes.map((note, i) => <li key={i}>{note}</li>)}</ul>
          <div>本次仅生成已核验的区块「{spec.blocks.map(b => b.label).join('、')}」。如需补充，请先继续讨论。</div>
        </div>
      ) : null}
      <QuestionChips questions={nonDecisive} enabled={chipsEnabled} onPick={onPickOption} />
      {hasPartialRows && (
        <label className="inline-flex items-center gap-1.5 text-[11px] text-amber-900">
          <input
            type="checkbox"
            checked={partialAcked}
            onChange={(e) => setPartialAcked(e.target.checked)}
          />
          <span>我已知晓以上部分覆盖限制，确认仅按当前可核验数据生成</span>
        </label>
      )}

      <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
        <button
          type="button"
          disabled={!view.canGenerate || !readiness.scope || (hasPartialRows && !partialAcked)}
          onClick={() => onGenerate({ ...spec, reviewId: readiness.scope, ...(spec.scopeNotes?.length ? { acceptedScopeNotes: true } : {}) })}
          title={view.disabledReason}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 disabled:hover:bg-blue-600"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>{spec.scopeNotes?.length ? '已知晓，仅按核验范围生成' : '确认数据范围并生成'}</span>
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
