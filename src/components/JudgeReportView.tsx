import {originalScores} from '../shared/evaluation';
/**
 * 评审报告的展示（纯展示，无状态）：弹窗与实验卡共用，保证两处看到的报告一致。
 * 不含"填入偏好"之类的操作——那是弹窗/调用方自己的事。
 */
import { describeRunInfo } from '../shared/runmode';
import { ShieldAlert } from 'lucide-react';
import type { AbJudgeEvidenceCheck, AbJudgeReport, JudgeClaimVerdict } from '../shared/types';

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


export function JudgeReportView({
  report,
  modelAName,
  modelBName,
}: {
  report: AbJudgeReport;
  modelAName: string;
  modelBName: string;
}) {
  const scores=report.contract&&report.recommendation?originalScores(report.recommendation,report.contract,report.dimensions):undefined;
  const winnerText = report.unranked??(
    report.winner === 'tie' ? '两侧接近（平局）' : `组合 ${report.winner.toUpperCase()} 更优`);
  return (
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
                  评审模型的输出无法解析为评分，下面只有机检结果，没有打分。可换一个更强的评审模型重试。
                </div>
              )}

              {/* 总览 */}
              <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-900">
                    {report.mode === 'perspective' ? '视角对照（不判总分与胜负）' : winnerText}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    评审模型 {report.judgeModel} · 置信度 {{ high: '高', medium: '中', low: '低' }[report.confidence]}
                    {report.usage ? ` · ${report.usage.totalTokens.toLocaleString()} tokens` : ''}
                  </div>
                </div>
                {report.contract&&<details className="text-xs space-y-2">
                  <summary>已确认的评测方案 · {report.confirmedAt?.slice(0,10)} · 正评 {report.firstUsage?.totalTokens??'未知'} / 换位 {report.swapUsage?.totalTokens??'—'} Token</summary>
                  <p>{report.contract.goal}</p>
                  {report.contract.items.map(r=><p key={r.id}>{r.label}（{r.weight}%） {r.rule}</p>)}
                  {scores?<p>按原推荐权重复算 A {scores[0]} / B {scores[1]}，最终 A {report.totalA} / B {report.totalB}</p>:<p>细则变化或评分缺失，不复算原方案。</p>}
                </details>}
                {report.run && (
                  <div className="text-[11px] text-slate-500" data-testid="judge-run-info">
                    运行方式：{describeRunInfo(report.run)}
                  </div>
                )}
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
                <h3 className="text-xs font-semibold text-slate-800 mb-1.5">过程证据机检（不依赖评审模型）</h3>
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
    </div>
  );
}
