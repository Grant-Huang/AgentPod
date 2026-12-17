/**
 * A/B 评审弹窗：选择评审模型 → 调用 /api/ab/judge → 结构化展示评审报告。
 * 评审模型从模型网关的列表中选（复用 TierEditor）；与 A/B 任一方相同时需二次确认（自评偏好风险）。
 * 评审本身独立于 Taste：报告只给出分析，"填入偏好选择"是用户主动点的可选操作，不会自动写入任何规则。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Gavel, Loader2, X } from 'lucide-react';
import { AB_JUDGE_RUBRIC, AB_JUDGE_RUBRIC_PERSPECTIVE, isSameModelEndpoint } from '../shared/judge';
import type {
  AbJudgeReport,
  CompareTurnPair,
  CompareVariable,
  GatewaySettings,
  ModelEndpointConfig,
  ProviderStatus,
} from '../shared/types';
import { TierEditor } from './UnifiedSettingsModal';
import { JudgeReportView } from './JudgeReportView';
import { HeaderToast } from './HeaderToast';
import { buildSideInput } from '../shared/experiment';

export function AbJudgeModal({
  open,
  pair,
  variable = 'model',
  settings,
  modelB,
  modelAName,
  modelBName,
  providers,
  hasLoadedContext,
  onClose,
  onJumpToKeys,
  onApplyPreference,
}: {
  open: boolean;
  pair: CompareTurnPair;
  /**
   * 本次对照改变的变量。lens（视角）对照里两份结果本来就写给不同读者，
   * 所以不判总分和胜负，改评"贴合自己视角的程度、跨侧一致性、遗漏"。
   */
  variable?: CompareVariable;
  settings: GatewaySettings;
  modelB: GatewaySettings;
  modelAName: string;
  modelBName: string;
  providers: ProviderStatus[];
  hasLoadedContext: boolean;
  onClose: () => void;
  onJumpToKeys: () => void;
  /** 可选：把评审倾向填入页面上的"偏好选择"。由用户主动点击，不自动执行 */
  onApplyPreference: (winner: 'a' | 'b', reason: string) => void;
}) {
  // 默认取重推理档模型作评审模型；用户可在下方改成网关列表里的任意模型
  const [judge, setJudge] = useState<ModelEndpointConfig>(settings.escalation);
  const [running, setRunning] = useState(false);
  const [confirmDup, setConfirmDup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AbJudgeReport | null>(null);
  const [showRubric, setShowRubric] = useState(false);
  // 换位复评：A/B 顺序对调再评一次，排除评审模型的位置偏好（多一次评审调用，默认开）
  const [swapCheck, setSwapCheck] = useState(true);
  const perspective = variable === 'lens';
  const rubric = perspective ? AB_JUDGE_RUBRIC_PERSPECTIVE : AB_JUDGE_RUBRIC;
  const abortRef = useRef<AbortController | null>(null);

  // 重新打开时回到初始状态；关闭时中止进行中的评审
  useEffect(() => {
    if (open) {
      setJudge(settings.escalation);
      setReport(null);
      setError(null);
      setConfirmDup(false);
    } else {
      abortRef.current?.abort();
    }
  }, [open, settings.escalation]);

  // 评审模型是否与 A/B 实际使用或配置的任一模型相同
  const duplicateWith = useMemo(() => {
    const used: Array<{ who: string; ep: Pick<ModelEndpointConfig, 'provider' | 'modelId' | 'baseUrl'> }> = [
      { who: '组合 A 轻量层', ep: settings.lightweight },
      { who: '组合 A 重推理层', ep: settings.escalation },
      { who: '组合 B 轻量层', ep: modelB.lightweight },
      { who: '组合 B 重推理层', ep: modelB.escalation },
    ];
    if (pair.responseA.activeProvider && pair.responseA.activeModel) {
      used.push({ who: '组合 A 实际使用', ep: { provider: pair.responseA.activeProvider, modelId: pair.responseA.activeModel } });
    }
    if (pair.responseB.activeProvider && pair.responseB.activeModel) {
      used.push({ who: '组合 B 实际使用', ep: { provider: pair.responseB.activeProvider, modelId: pair.responseB.activeModel } });
    }
    const hits = used.filter((u) => isSameModelEndpoint(judge, u.ep)).map((u) => u.who);
    return [...new Set(hits)];
  }, [judge, settings, modelB, pair.responseA, pair.responseB]);

  if (!open) return null;

  const run = async () => {
    setConfirmDup(false);
    setRunning(true);
    setError(null);
    setReport(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch('/api/ab/judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          endpoint: judge,
          userPrompt: pair.userMessage.content,
          // B 用了不同的提示词时一并送给评审模型，让它把差异归因到提示词
          userPromptB: pair.userMessageB?.content,
          variable,
          sideA: buildSideInput(pair.responseA, pair.durationMsA, modelAName, settings),
          sideB: buildSideInput(pair.responseB, pair.durationMsB, modelBName, modelB),
          hasLoadedContext,
          // 视角对照不做换位复评（本来就不比胜负）
          swapCheck: perspective ? false : swapCheck,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '评审失败');
      setReport(data.report as AbJudgeReport);
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '评审失败');
    } finally {
      setRunning(false);
    }
  };

  // 与 A/B 相同模型：先弹确认，再执行
  const handleStart = () => {
    if (duplicateWith.length > 0) setConfirmDup(true);
    else void run();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4" role="dialog" aria-modal="true" aria-labelledby="ab-judge-title">
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="relative bg-white border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-4">
          <HeaderToast
            message={error ? { type: 'err', text: error } : null}
            onClose={() => setError(null)}
            testId="ab-judge-header-toast"
          />
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-violet-200 bg-violet-50 flex items-center justify-center text-violet-600 shrink-0">
              <Gavel className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2 id="ab-judge-title" className="text-base font-semibold text-slate-900">评审模型分析</h2>
              <p className="text-xs text-slate-500 mt-0.5">对两侧的最终输出与过程日志做核实与打分，评审时两侧身份匿名</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" aria-label="关闭弹窗">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <TierEditor
            title="评审模型"
            subtitle="从模型网关的列表中选择。建议选一个与 A、B 都不同的模型，避免对自己的输出有偏好。"
            tierKind="large"
            value={judge}
            providers={providers}
            onChange={(next) => {
              setJudge(next);
              setConfirmDup(false);
            }}
            onJumpToKeys={onJumpToKeys}
          />

          {duplicateWith.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
              <span>评审模型与「{duplicateWith.join('、')}」是同一个模型，评审可能偏向自己的输出风格。仍可继续，开始前会再确认一次。</span>
            </div>
          )}

          {pair.userMessageB && (
            <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs space-y-1.5">
              <div className="font-medium text-slate-700">
                本次对照的唯一变量：{perspective ? '视角 / 读者' : '提示词'}（模型、附件与历史两侧相同）
              </div>
              <div className="text-slate-600">
                <span className="font-semibold text-blue-700">A：</span>
                {pair.userMessage.content}
              </div>
              <div className="text-slate-600">
                <span className="font-semibold text-indigo-700">B：</span>
                {pair.userMessageB.content}
              </div>
            </div>
          )}

          {perspective && (
            <div className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-xs text-violet-900">
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
              <span>
                视角对照不判总分和胜负：两份本来就写给不同读者。评审只看各自贴合自己视角的程度、两份之间是否互相矛盾、各自遗漏了什么。
              </span>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs">
            <button type="button" onClick={() => setShowRubric((v) => !v)} className="font-medium text-slate-700 hover:text-slate-900">
              评审指标（{rubric.length} 项{perspective ? '，不计总分' : '，总权重 100'}）{showRubric ? '▲' : '▼'}
            </button>
            {showRubric && (
              <ul className="mt-2 space-y-1.5 text-slate-600">
                {rubric.map((d) => (
                  <li key={d.id}>
                    <span className="font-medium text-slate-800">{d.label}</span>
                    <span className="text-slate-400">（{d.weight}）</span>：{d.question}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {!perspective && (
          <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" className="mt-0.5" checked={swapCheck} disabled={running} onChange={(e) => setSwapCheck(e.target.checked)} />
            <span>
              换位复评
              <span className="text-slate-500">（把 A/B 顺序对调再评一次，排除评审模型的位置偏好；评审调用和 Token 约翻倍，耗时也会变长）</span>
            </span>
          </label>
          )}

          {confirmDup ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs space-y-2">
              <p className="text-amber-900 font-medium">确认使用同一模型评审？</p>
              <p className="text-amber-800">
                评审模型（{judge.provider} / {judge.modelId}）与「{duplicateWith.join('、')}」相同，结论可能带有自评偏好，请谨慎参考。
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirmDup(false)} className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
                  重新选择
                </button>
                <button type="button" onClick={() => void run()} className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-medium">
                  仍然使用该模型评审
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={running}
                onClick={handleStart}
                className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 hover:bg-violet-700 text-white px-3.5 py-2 text-xs font-medium disabled:opacity-50"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Gavel className="w-3.5 h-3.5" strokeWidth={1.5} />}
                <span>{running ? '评审中…' : report ? '重新评审' : '开始评审'}</span>
              </button>
              {running && (
                <button type="button" onClick={() => abortRef.current?.abort()} className="text-xs text-slate-500 hover:text-slate-800">
                  取消
                </button>
              )}
            </div>
          )}

          {report && (
            <div className="space-y-4">
              <JudgeReportView report={report} modelAName={modelAName} modelBName={modelBName} />

              {/* 可选：把倾向填入偏好选择（用户主动点，不会自动写入任何规则） */}
              {report.winner !== 'tie' && report.mode !== 'perspective' && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs">
                  <span className="text-slate-600">需要的话，可把这个倾向填到页面上的偏好选择里（仍需你自己确认）：</span>
                  <button
                    type="button"
                    onClick={() => {
                      onApplyPreference(report.winner as 'a' | 'b', report.suggestedReason);
                      onClose();
                    }}
                    className="px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-medium"
                  >
                    填入偏好组合 {report.winner.toUpperCase()}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
