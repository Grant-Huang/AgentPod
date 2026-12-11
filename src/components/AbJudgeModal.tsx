/**
 * A/B 评测弹窗：选择评测模型 → 调用 /api/ab/judge → 结构化展示评测报告。
 * 评测模型从模型网关的列表中选（复用 TierEditor）；与 A/B 任一方相同时需二次确认（自评偏好风险）。
 * 评测本身独立于 Taste：报告只给出分析，"填入偏好选择"是用户主动点的可选操作，不会自动写入任何规则。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Gavel, Loader2, ShieldAlert, X } from 'lucide-react';
import { AB_JUDGE_RUBRIC, AB_JUDGE_RUBRIC_PERSPECTIVE, isSameModelEndpoint } from '../shared/judge';
import type {
  AbJudgeEvidenceCheck,
  AbJudgeReport,
  AbJudgeSideInput,
  CompareTurnPair,
  CompareVariable,
  GatewaySettings,
  JudgeClaimVerdict,
  ModelEndpointConfig,
  ProviderStatus,
} from '../shared/types';
import { TierEditor } from './UnifiedSettingsModal';

/** 把一侧回复整理成评测材料（过程日志、来源、用量、耗时一并带上） */
function toSideInput(
  msg: CompareTurnPair['responseA'],
  durationMs: number | undefined,
  modelName: string,
  sideSettings: GatewaySettings
): AbJudgeSideInput {
  return {
    // 以实际使用的模型为准（升级后可能与配置不同）；仅用于判断两侧模型是否相同
    modelKey: `${msg.activeProvider || sideSettings.lightweight.provider}/${msg.activeModel || sideSettings.lightweight.modelId}`,
    matchedSkills: msg.matchedSkills,
    skillInstructionsDisabled: sideSettings.disableSkillInstructions === true,
    dagDisabled: sideSettings.disableDag === true,
    modelName,
    content: msg.content || '',
    traces: msg.traces,
    sources: msg.sources,
    usage: msg.usage,
    durationMs,
    intent: msg.intent,
    escalated: msg.escalated,
    error: msg.error,
  };
}

const VERDICT_STYLE: Record<JudgeClaimVerdict, { text: string; cls: string }> = {
  supported: { text: '有证据', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  unsupported: { text: '无出处', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  contradicted: { text: '与日志相悖', cls: 'bg-red-50 text-red-700 border-red-200' },
  unverifiable: { text: '无法核实', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

function winnerLabel(w?: 'a' | 'b' | 'tie'): string {
  return w === 'a' ? '偏 A' : w === 'b' ? '偏 B' : '平局';
}

function ScoreBar({ score, tone }: { score: number | null; tone: 'a' | 'b' }) {
  if (score == null) return <span className="text-slate-400">—</span>;
  return (
    <div className="flex items-center gap-1.5">
      <div className="h-1.5 w-16 rounded-full bg-slate-100 overflow-hidden">
        <div
          className={`h-full rounded-full ${tone === 'a' ? 'bg-blue-500' : 'bg-indigo-500'}`}
          style={{ width: `${(score / 5) * 100}%` }}
        />
      </div>
      {/* 换位复评取两次平均，可能是 x.5 */}
      <span className="tabular-nums text-slate-700 w-6">{Number.isInteger(score) ? score : score.toFixed(1)}</span>
    </div>
  );
}

function EvidenceCard({ title, check }: { title: string; check: AbJudgeEvidenceCheck }) {
  return (
    <div
      className={`rounded-lg border px-3 py-2.5 text-xs space-y-1 ${
        check.answeredWithoutEvidence ? 'border-red-200 bg-red-50/60' : 'border-slate-200 bg-white'
      }`}
    >
      <div className="font-semibold text-slate-800">{title}</div>
      <div className="text-slate-600">取数/检索调用：{check.dataToolCalls} 次</div>
      <div className="text-slate-600">
        输出含具体数字 {check.numbersInOutput} 个，日志里找不到出处 {check.unsupportedNumbers.length} 个
        {check.unsupportedNumbers.length > 0 && (
          <span className="text-slate-500">（{check.unsupportedNumbers.slice(0, 8).join('、')}）</span>
        )}
      </div>
      {check.answeredWithoutEvidence && (
        <div className="flex items-center gap-1 text-red-700 font-medium">
          <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.5} />
          已载入数据却没有任何取数调用就给出了具体数字
        </div>
      )}
    </div>
  );
}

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
  /** 可选：把评测倾向填入页面上的"偏好选择"。由用户主动点击，不自动执行 */
  onApplyPreference: (winner: 'a' | 'b', reason: string) => void;
}) {
  // 默认取重推理档模型作评测模型；用户可在下方改成网关列表里的任意模型
  const [judge, setJudge] = useState<ModelEndpointConfig>(settings.escalation);
  const [running, setRunning] = useState(false);
  const [confirmDup, setConfirmDup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AbJudgeReport | null>(null);
  const [showRubric, setShowRubric] = useState(false);
  // 换位复评：A/B 顺序对调再评一次，排除评测模型的位置偏好（多一次评测调用，默认开）
  const [swapCheck, setSwapCheck] = useState(true);
  const perspective = variable === 'lens';
  const rubric = perspective ? AB_JUDGE_RUBRIC_PERSPECTIVE : AB_JUDGE_RUBRIC;
  const abortRef = useRef<AbortController | null>(null);

  // 重新打开时回到初始状态；关闭时中止进行中的评测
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

  // 评测模型是否与 A/B 实际使用或配置的任一模型相同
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
          // B 用了不同的提示词时一并送给评测模型，让它把差异归因到提示词
          userPromptB: pair.userMessageB?.content,
          variable,
          sideA: toSideInput(pair.responseA, pair.durationMsA, modelAName, settings),
          sideB: toSideInput(pair.responseB, pair.durationMsB, modelBName, modelB),
          hasLoadedContext,
          // 视角对照不做换位复评（本来就不比胜负）
          swapCheck: perspective ? false : swapCheck,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '评测失败');
      setReport(data.report as AbJudgeReport);
    } catch (err) {
      if (ac.signal.aborted) return;
      setError(err instanceof Error ? err.message : '评测失败');
    } finally {
      setRunning(false);
    }
  };

  // 与 A/B 相同模型：先弹确认，再执行
  const handleStart = () => {
    if (duplicateWith.length > 0) setConfirmDup(true);
    else void run();
  };

  const winnerText = report
    ? report.winner === 'tie'
      ? '两侧接近（平局）'
      : `组合 ${report.winner.toUpperCase()} 更优`
    : '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4" role="dialog" aria-modal="true" aria-labelledby="ab-judge-title">
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="bg-white border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-violet-200 bg-violet-50 flex items-center justify-center text-violet-600 shrink-0">
              <Gavel className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2 id="ab-judge-title" className="text-base font-semibold text-slate-900">评测模型分析</h2>
              <p className="text-xs text-slate-500 mt-0.5">对两侧的最终输出与过程日志做核实与打分，评测时两侧身份匿名</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" aria-label="关闭弹窗">
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <TierEditor
            title="评测模型"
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
              <span>评测模型与「{duplicateWith.join('、')}」是同一个模型，评测可能偏向自己的输出风格。仍可继续，开始前会再确认一次。</span>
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
                视角对照不判总分和胜负：两份本来就写给不同读者。评测只看各自贴合自己视角的程度、两份之间是否互相矛盾、各自遗漏了什么。
              </span>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs">
            <button type="button" onClick={() => setShowRubric((v) => !v)} className="font-medium text-slate-700 hover:text-slate-900">
              评测指标（{rubric.length} 项{perspective ? '，不计总分' : '，总权重 100'}）{showRubric ? '▲' : '▼'}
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
              <span className="text-slate-500">（把 A/B 顺序对调再评一次，排除评测模型的位置偏好；评测调用和 Token 约翻倍，耗时也会变长）</span>
            </span>
          </label>
          )}

          {confirmDup ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs space-y-2">
              <p className="text-amber-900 font-medium">确认使用同一模型评测？</p>
              <p className="text-amber-800">
                评测模型（{judge.provider} / {judge.modelId}）与「{duplicateWith.join('、')}」相同，结论可能带有自评偏好，请谨慎参考。
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => setConfirmDup(false)} className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50">
                  重新选择
                </button>
                <button type="button" onClick={() => void run()} className="px-3 py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-medium">
                  仍然使用该模型评测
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
                <span>{running ? '评测中…' : report ? '重新评测' : '开始评测'}</span>
              </button>
              {running && (
                <button type="button" onClick={() => abortRef.current?.abort()} className="text-xs text-slate-500 hover:text-slate-800">
                  取消
                </button>
              )}
            </div>
          )}

          {error && <p className="text-xs text-red-600">{error}</p>}

          {report && (
            <div className="space-y-4">
              {report.positionCheck && report.mode !== 'perspective' && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    report.positionCheck.consistency === 'conflict'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : report.positionCheck.consistency === 'consistent'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  <span className="font-medium">换位复评：</span>
                  {report.positionCheck.note}
                  {report.positionCheck.performed && (
                    <div className="mt-1 text-[11px] opacity-80">
                      原顺序 {report.positionCheck.totalsFirst?.a} : {report.positionCheck.totalsFirst?.b}（
                      {winnerLabel(report.positionCheck.firstWinner)}）· 换位后 {report.positionCheck.totalsSwapped?.a} :{' '}
                      {report.positionCheck.totalsSwapped?.b}（{winnerLabel(report.positionCheck.swappedWinner)}）。分项取两次平均。
                    </div>
                  )}
                </div>
              )}
              {report.experiment && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    report.experiment.confounded
                      ? 'border-amber-200 bg-amber-50 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  <span className="font-medium">两侧差异：</span>
                  {report.experiment.text}
                </div>
              )}
              {report.degraded && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  评测模型的输出无法解析为评分，下面只有机检结果，没有打分。可换一个更强的评测模型重试。
                </div>
              )}

              {/* 总览 */}
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-900">
                    {report.mode === 'perspective' ? '视角对照（不判总分与胜负）' : winnerText}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    评测模型 {report.judgeModel} · 置信度 {{ high: '高', medium: '中', low: '低' }[report.confidence]}
                    {report.usage ? ` · ${report.usage.totalTokens.toLocaleString()} tokens` : ''}
                  </div>
                </div>
                {report.mode === 'perspective' ? (
                  <div
                    className={`rounded-md border px-3 py-2 text-xs ${
                      report.crossCheck?.consistent === false
                        ? 'border-red-200 bg-red-50 text-red-800'
                        : report.crossCheck?.consistent === true
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="font-medium">
                      两份是否互相一致：
                      {report.crossCheck?.consistent === true
                        ? '一致'
                        : report.crossCheck?.consistent === false
                          ? '存在矛盾'
                          : '未能判断'}
                    </div>
                    {report.crossCheck?.note && <div className="mt-0.5">{report.crossCheck.note}</div>}
                    {report.crossCheck && report.crossCheck.conflicts.length > 0 && (
                      <ul className="mt-1 list-disc pl-5 space-y-0.5">
                        {report.crossCheck.conflicts.map((c, i) => (
                          <li key={i}>{c}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className={`rounded-md border px-3 py-2 ${report.winner === 'a' ? 'border-blue-300 bg-blue-50' : 'border-slate-200'}`}>
                    <div className="text-slate-500">组合 A · {modelAName}</div>
                    <div className="text-lg font-semibold text-slate-900 tabular-nums">{report.totalA}<span className="text-xs font-normal text-slate-400"> / 100</span></div>
                  </div>
                  <div className={`rounded-md border px-3 py-2 ${report.winner === 'b' ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200'}`}>
                    <div className="text-slate-500">组合 B · {modelBName}</div>
                    <div className="text-lg font-semibold text-slate-900 tabular-nums">{report.totalB}<span className="text-xs font-normal text-slate-400"> / 100</span></div>
                  </div>
                </div>
                )}
                {report.summary && <p className="text-xs text-slate-700 leading-relaxed">{report.summary}</p>}
              </div>

              {/* 过程证据机检 */}
              <div>
                <h3 className="text-xs font-semibold text-slate-800 mb-1.5">过程证据机检（不依赖评测模型）</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <EvidenceCard title="组合 A" check={report.evidenceCheck.a} />
                  <EvidenceCard title="组合 B" check={report.evidenceCheck.b} />
                </div>
              </div>

              {/* 分项指标 */}
              {!report.degraded && (
                <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="text-left font-medium px-3 py-2">指标（权重）</th>
                        <th className="text-left font-medium px-2 py-2">A</th>
                        <th className="text-left font-medium px-2 py-2">B</th>
                        <th className="text-left font-medium px-3 py-2">依据</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.dimensions.map((d) => (
                        <tr key={d.id} className="border-t border-slate-100 align-top">
                          <td className="px-3 py-2 text-slate-800 whitespace-nowrap">{d.label}<span className="text-slate-400">（{d.weight}）</span></td>
                          <td className="px-2 py-2"><ScoreBar score={d.scoreA} tone="a" /></td>
                          <td className="px-2 py-2"><ScoreBar score={d.scoreB} tone="b" /></td>
                          <td className="px-3 py-2 text-slate-600">{d.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* 断言核实 */}
              {report.claims.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-800 mb-1.5">关键断言核实</h3>
                  <ul className="space-y-1.5">
                    {report.claims.map((c, i) => (
                      <li key={i} className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs">
                        <div className="flex items-start gap-2">
                          <span className="shrink-0 font-medium text-slate-500">组合 {c.side.toUpperCase()}</span>
                          <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${VERDICT_STYLE[c.verdict].cls}`}>{VERDICT_STYLE[c.verdict].text}</span>
                          <span className="text-slate-800">{c.claim}</span>
                        </div>
                        {c.evidence && <div className="mt-1 text-slate-500 pl-0.5">依据：{c.evidence}</div>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {report.processIssues.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-800 mb-1.5">过程问题</h3>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc pl-5">
                    {report.processIssues.map((p, i) => (
                      <li key={i}><span className="font-medium">组合 {p.side.toUpperCase()}：</span>{p.issue}</li>
                    ))}
                  </ul>
                </div>
              )}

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
