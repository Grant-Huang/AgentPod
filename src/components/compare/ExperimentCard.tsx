import {EvaluationPlan,planError} from './EvaluationPlan';
import type {Planning} from '../../shared/evaluation';
/**
 * 一张实验卡：一次提问 + 两侧结果 + 实测对比 + 评审 + 建议，全部嵌在会话里（无弹窗）。
 * 评审报告与建议存进 experiment 本身，随会话保存，刷新或离开再回来仍然在。
 *
 * 本组件只负责展示与收集评审设置；真正发请求、落盘由上层（App）完成，
 * 这样评审进行中即使切换会话，结果也能回写到对应的实验卡。
 */
import { useEffect,useMemo, useState, type ReactNode } from 'react';
import { AlertCircle, AlertTriangle, Clock, Gavel, Loader2, Columns2, Lightbulb, RotateCcw } from 'lucide-react';
import type {
  ChatMessage,
  CompareAdvice,
  CompareExperiment,
  GatewaySettings,
  ModelEndpointConfig,
  ProviderStatus,
} from '../../shared/types';
import { AB_JUDGE_RUBRIC, AB_JUDGE_RUBRIC_PERSPECTIVE, isSameModelEndpoint } from '../../shared/judge';
import { describeExperiment, resolveSide } from '../../shared/experiment';
import { describeRunInfo } from '../../shared/runmode';
import { blockedWritesOf, compareMetrics, computeSideMetrics, type MetricRow } from '../../shared/metrics';
import { A2UIRichMessageBody } from '../A2UISurfaceRenderer';
import { ArtifactCard } from '../ArtifactCard';
import { TierEditor } from '../UnifiedSettingsModal';
import { JudgeReportView } from '../JudgeReportView';

export interface JudgeRunOptions {
  endpoint: ModelEndpointConfig;
  swapCheck: boolean;
  mode: 'quality' | 'perspective';
}

const fmtNum = (n: number) => n.toLocaleString('zh-CN');

/** 单元格的数值展示：耗时换算成秒，其余按原单位 */
function fmtMetric(row: MetricRow, v?: number): string {
  if (v === undefined) return '—';
  if (row.unit === 'ms') return `${(v / 1000).toFixed(2)} s`;
  return `${fmtNum(v)} ${row.unit}`;
}

/** 双栏聚焦图标：左栏为左宽右窄＋向右小箭头，右栏为左窄右宽＋向左小箭头 */
function PaneFocusIcon({ side }: { side: 'a' | 'b' }) {
  if (side === 'a') {
    return (
      <svg viewBox="0 0 18 14" className="w-[18px] h-[14px]" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="1" y="1.5" width="16" height="11" rx="2" />
        <line x1="11.5" y1="1.5" x2="11.5" y2="12.5" />
        <path d="M5 7h4.2M7.6 5.2 9.4 7l-1.8 1.8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 18 14" className="w-[18px] h-[14px]" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1" y="1.5" width="16" height="11" rx="2" />
      <line x1="6.5" y1="1.5" x2="6.5" y2="12.5" />
      <path d="M13 7H8.8M10.4 5.2 8.6 7l1.8 1.8" />
    </svg>
  );
}

/** 实测对比表：只列有数据的行；"更省"只在差距明显时标出 */
function MetricsTable({ experiment }: { experiment: CompareExperiment }) {
  const mA = useMemo(() => computeSideMetrics(experiment.responseA, experiment.durationMsA), [experiment.responseA, experiment.durationMsA]);
  const mB = useMemo(() => computeSideMetrics(experiment.responseB, experiment.durationMsB), [experiment.responseB, experiment.durationMsB]);
  const rows = useMemo(
    () =>
      compareMetrics(mA, mB
      // 两侧都没有数据、或两侧都是 0 的计数行没有信息量，不展示；首字/总耗时/Token/工具步数始终展示
      ).filter((r) => r.unit === 'tok' || (['firstOutput', 'duration', 'totalTokens', 'toolSteps'].includes(r.id) ? r.a !== undefined || r.b !== undefined : (r.a ?? 0) !== 0 || (r.b ?? 0) !== 0)),
    [mA, mB]
  );
  const notes = [...new Set(rows.map((r) => r.note).filter(Boolean))] as string[];
  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
      <div className="border-b border-slate-100 bg-slate-50/80 px-3 py-2 text-xs text-slate-600" data-testid="metrics-summary">
        <span className="font-medium text-slate-800">对比内容：</span>
        <span className="break-words">{describeExperiment(experiment.spec)}</span>
      </div>
      <table className="w-full text-xs">
        <thead className="bg-slate-50 text-slate-500">
          <tr>
            <th className="text-left font-medium px-3 py-2">实测项</th>
            <th className="text-right font-medium px-3 py-2">A</th>
            <th className="text-right font-medium px-3 py-2">B</th>
            <th className="text-right font-medium px-3 py-2">B 相对 A</th>
            <th className="text-left font-medium px-3 py-2">更省</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {(mA.executionPath || mB.executionPath) && (
            <tr className="border-t border-slate-100 bg-slate-50/40">
              <td className="px-3 py-1.5 text-slate-800 whitespace-nowrap">实际路径</td>
              <td className="px-3 py-1.5 text-right font-mono text-[11px] text-slate-700">{mA.executionPath || '—'}</td>
              <td className="px-3 py-1.5 text-right font-mono text-[11px] text-slate-700">{mB.executionPath || '—'}</td>
              <td className="px-3 py-1.5 text-right text-slate-400">—</td>
              <td className="px-3 py-1.5 text-slate-400" />
            </tr>
          )}
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100">
              <td className="px-3 py-1.5 text-slate-800 whitespace-nowrap">{r.label}</td>
              <td className={`px-3 py-1.5 text-right ${r.better === 'a' ? 'font-semibold text-emerald-700' : 'text-slate-700'}`}>{fmtMetric(r, r.a)}</td>
              <td className={`px-3 py-1.5 text-right ${r.better === 'b' ? 'font-semibold text-emerald-700' : 'text-slate-700'}`}>{fmtMetric(r, r.b)}</td>
              <td className="px-3 py-1.5 text-right text-slate-500">{r.deltaPct === null ? '—' : `${r.deltaPct > 0 ? '+' : ''}${r.deltaPct}%`}</td>
              <td className="px-3 py-1.5 text-slate-600">{r.better ? `${r.better.toUpperCase()} 更省` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500 space-y-0.5">
        <div>首字延迟与总耗时是前端实测时间（含网络，串行时不含等待另一侧的时间）；Token 按接口或 SDK 上报统计，— 表示未提供完整数据。Pi SDK 可能把未返回的缓存项记为 0。新增输入扣除已报告的缓存，命中和写入不单独判优。差距达到 20% 才标「更省」。</div>
        <div data-testid="run-info">运行方式：{describeRunInfo(experiment.run)}。</div>
        {experiment.retried?.map((side) => (
          <div key={side} className="text-amber-700">⚠ 组合 {side.toUpperCase()} 重试过：耗时只含最后一次，Token 含失败的那次。</div>
        ))}
        {mA.routingDegraded && <div className="text-amber-700">⚠ 组合 A 降级：{mA.routingDegraded}</div>}
        {mB.routingDegraded && <div className="text-amber-700">⚠ 组合 B 降级：{mB.routingDegraded}</div>}
        {(experiment.run?.mode ?? 'parallel') === 'parallel' && (
          <div className="text-amber-700">⚠ 两侧同时运行，耗时会互相影响（本地模型排队、云端限流），耗时对比仅供参考；要比快慢请用串行运行。</div>
        )}
        {notes.map((n) => (
          <div key={n} className="text-amber-700">
            ⚠ {n}
          </div>
        ))}
      </div>
    </div>
  );
}

const VERDICT_TONE: Record<CompareAdvice['verdict'], string> = {
  prefer_a: 'border-blue-200 bg-blue-50/60 text-blue-950',
  prefer_b: 'border-indigo-200 bg-indigo-50/60 text-indigo-950',
  tie: 'border-slate-200 bg-slate-50 text-slate-800',
  insufficient: 'border-amber-200 bg-amber-50 text-amber-950',
  perspective: 'border-violet-200 bg-violet-50/60 text-violet-950',
};

function AdviceView({ advice, onReuse }: { advice: CompareAdvice; onReuse: () => void }) {
  return (
    <div className={`rounded-lg border px-4 py-3 text-xs space-y-2 ${VERDICT_TONE[advice.verdict]}`}>
      <div className="flex items-center gap-1.5 font-semibold text-sm">
        <Lightbulb className="w-4 h-4" strokeWidth={1.5} />
        建议
      </div>
      <div className="font-medium">{advice.headline}</div>
      {advice.reasons.length > 0 && (
        <ul className="list-disc pl-5 space-y-0.5">
          {advice.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {advice.warnings.length > 0 && (
        <ul className="space-y-0.5 text-amber-900">
          {advice.warnings.map((w, i) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      )}
      {advice.nextSteps.length > 0 && (
        <div>
          <div className="font-medium">下一步（不会自动改任何设置）</div>
          <ul className="list-disc pl-5 space-y-0.5 mt-0.5">
            {advice.nextSteps.map((n) => (
              <li key={n.kind}>{n.text}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="text-[11px] opacity-75">{advice.sampleNote}</div>
      <button type="button" onClick={onReuse} className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50">
        基于此再来一次
      </button>
    </div>
  );
}

function renderDefaultExperimentMessage(msg: ChatMessage, fallbackModelId: string): ReactNode {
  const hasVisualOrText = Boolean(msg.content?.trim() || (msg.surfaces && msg.surfaces.length > 0));
  return (
    <div className="space-y-3 min-w-0">
      {msg.isStreaming && !hasVisualOrText && (msg.artifacts?.length || 0) === 0 && (
        <div className="flex items-center gap-2 py-1 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" strokeWidth={1.5} />
          <span>{msg.liveStatus || `正在运行（${msg.activeModel || fallbackModelId}）...`}</span>
        </div>
      )}
      {hasVisualOrText && (
        <A2UIRichMessageBody
          content={msg.content || ''}
          surfaces={msg.surfaces}
          isStreaming={Boolean(msg.isStreaming)}
          compact
        />
      )}
      {msg.artifacts && msg.artifacts.length > 0 && (
        <div className="space-y-2">
          {msg.artifacts.map((art) => (
            <ArtifactCard key={art.artifactId} artifact={art} />
          ))}
        </div>
      )}
      {msg.error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>{msg.error}</span>
        </div>
      )}
    </div>
  );
}

function ComparePreference({ experiment, settings, refresh }: {
  experiment: CompareExperiment;
  settings: GatewaySettings;
  refresh?: () => Promise<void>;
}) {
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  return <details className="text-xs text-slate-600">
    <summary className="cursor-pointer">提交偏好供复核</summary>
    <form className="mt-2 grid gap-2" onSubmit={async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const winner = fields.get('winner');
      const aWins = winner === 'a';
      setSending(true);
      setNotice('');
      try {
        const res = await fetch('/api/cognition/taste/from-compare', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            winner, userPrompt: fields.get('task'), reason: fields.get('reason'),
            winnerExcerpt: fields.get(winner as string), loserExcerpt: fields.get(aWins ? 'b' : 'a'),
            winnerModel: (aWins ? experiment.responseA : experiment.responseB).activeModel,
            loserModel: (aWins ? experiment.responseB : experiment.responseA).activeModel,
            settings: { lightweight: settings.lightweight },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '提交失败');
        const notices: Record<string, string> = {
          duplicate: '已有相似偏好，未新增。', queue_full: '请先处理待复核的偏好。',
          invalid_output: '模型返回格式异常，未新增。', no_new_preference: '未发现新偏好。',
        };
        setNotice(notices[data.skipped] || '候选已保存，请到认知设置的输出品味中复核。');
        await refresh?.();
      } catch (err) {
        setNotice(err instanceof Error ? err.message : '提交失败');
      } finally {
        setSending(false);
      }
    }}>
      <p>请填写脱敏摘要。提交后会发送给轻量模型并保存在反馈历史中，复核前不生效。</p>
      {Object.entries({ task: '任务和证据范围', a: 'A 的表达', b: 'B 的表达', reason: '为何选它，另一版容易误读什么' }).map(([name, label]) =>
        <input key={name} name={name} required maxLength={name === 'task' ? 120 : 160}
          aria-label={label} placeholder={label} className="rounded border p-2" />)}
      <div className="flex gap-3">
        <select name="winner" required defaultValue="" aria-label="偏好组合">
          <option value="" disabled>选择偏好</option><option value="a">偏好 A</option><option value="b">偏好 B</option>
        </select>
        <button disabled={sending} className="text-indigo-700">{sending ? '提交中…' : '提交候选'}</button>
      </div>
      <span role="status">{notice}</span>
    </form>
  </details>;
}

export function ExperimentCard({
  onTasteRefresh,
  index,
  experiment,
  settings,
  providers,
  renderMessage,
  judging,
  judgeError,
  onJudge,
  onPlanEdit,onReplan,onStopPlan,
  onCancelJudge,
  onRetrySide,
  busy,
  onReuse,
  onAdopt,
  onJumpToKeys,
}: {
  index: number;
  onTasteRefresh?: () => Promise<void>;
  experiment: CompareExperiment;
  /** 当前全局设置：评审模型默认取其重推理档 */
  settings: GatewaySettings;
  providers: ProviderStatus[];
  /** 可选自定义消息视图（例如嵌入过程日志与追问操作）；省略时直接使用统一内联图表渲染器 A2UIRichMessageBody */
  renderMessage?: (msg: ChatMessage, fallbackModelId: string) => ReactNode;
  judging: boolean;
  judgeError?: string | null;
  onJudge: (opts: JudgeRunOptions) => void;
  onPlanEdit?:(p:Planning)=>void;
  onReplan?:()=>void;
  onStopPlan?:()=>void;
  onCancelJudge: () => void;
  /** 重试失败的一侧 */
  onRetrySide?: (side: 'a' | 'b') => void;
  /** 本会话有实验正在运行：此时不能再发起重试 */
  busy?: boolean;
  /** 把本实验的变量与取值复制到当前实验草稿，聚焦输入框换个问题再来一次 */
  onReuse: () => void;
  /** 采用某一侧并继续：新建一个普通会话，带上问题与这一侧的回答、设置 */
  onAdopt: (side: 'a' | 'b') => void;
  onJumpToKeys: () => void;
}) {
  const { spec, responseA, responseB } = experiment;
  const variable = spec.a.variable;
  const finished = !responseA.isStreaming && !responseB.isStreaming;
  // 任一侧被终止，结果就不完整：不做评审（含固定模板的自动评测）
  const stopped = Boolean(responseA.stopped || responseB.stopped);
  const sideA = useMemo(() => resolveSide(spec, 'a'), [spec]);
  const sideB = useMemo(() => resolveSide(spec, 'b'), [spec]);

  const [judge, setJudge] = useState<ModelEndpointConfig>(
    settings.judge?.modelId?.trim() ? settings.judge : settings.escalation
  );
  const [swapCheck, setSwapCheck] = useState(true);
  const [mode, setMode] = useState<'quality' | 'perspective'>('quality');
  const [showMetrics, setShowMetrics] = useState(true);
  const [collapsedSide, setCollapsedSide] = useState<'a' | 'b' | null>(null);

  const perspective = mode === 'perspective';
  const plan=experiment.planning;
  const planCost = (plan?.attempts ?? []).reduce((s, u) => s + u.totalTokens, 0);
  const overhead=[...(plan?.attempts??[]),...([...experiment.pastReviews??[],experiment.judge].map(r=>r?.usage))].reduce((sum,u)=>sum+(u?.totalTokens??0),0);
  const enabled=!plan||plan.status==='ready';
  const invalid=!!plan&&!perspective&&!!planError(plan.draft);
  const rubric=perspective?AB_JUDGE_RUBRIC_PERSPECTIVE:plan?.draft?.items??AB_JUDGE_RUBRIC;

  // 评审模型是否与两侧配置或实际使用的任一模型相同（自评偏好风险），相同时在行内提示
  const duplicateWith = useMemo(() => {
    const used: Array<{ who: string; ep: Pick<ModelEndpointConfig, 'provider' | 'modelId' | 'baseUrl'> }> = [
      { who: '组合 A 轻量层', ep: sideA.settings.lightweight },
      { who: '组合 A 重推理层', ep: sideA.settings.escalation },
      { who: '组合 B 轻量层', ep: sideB.settings.lightweight },
      { who: '组合 B 重推理层', ep: sideB.settings.escalation },
    ];
    for (const [who, m] of [['组合 A 实际使用', responseA], ['组合 B 实际使用', responseB]] as const) {
      if (m.activeProvider && m.activeModel) used.push({ who, ep: { provider: m.activeProvider, modelId: m.activeModel } });
    }
    return [...new Set(used.filter((u) => isSameModelEndpoint(judge, u.ep)).map((u) => u.who))];
  }, [judge, sideA, sideB, responseA, responseB]);

  const start = () => onJudge({ endpoint: judge, swapCheck: perspective ? false : swapCheck, mode });
  useEffect(()=>{
    if(finished&&!stopped&&!judging&&!experiment.judge&&!judgeError&&plan?.preferences.mode==='template'&&plan.preferences.template&&plan.preferences.automatic&&enabled&&!invalid&&!duplicateWith.length&&!perspective)start();
  },[finished,stopped,judging,experiment.judge,judgeError,plan,enabled,invalid,duplicateWith.length,perspective]);


  const renderColumn = (side: 'a' | 'b', msg: ChatMessage, durationMs: number | undefined, sideSettings: GatewaySettings) => {
    const isA = side === 'a';
    return (
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden min-w-0">
        <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/75 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                isA ? 'bg-blue-50 text-blue-700 border border-blue-200' : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
              }`}
            >
              组合 {isA ? 'A' : 'B'}
            </span>
            <span className="font-mono text-xs text-slate-700 truncate">{msg.activeModel || sideSettings.lightweight.modelId}</span>
            {msg.executionPath && msg.executionPath.length > 0 && (
              <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 shrink-0">
                {msg.executionPath.join('→')}
              </span>
            )}
            {msg.routingDegraded && (
              <span
                className="rounded bg-amber-100 border border-amber-200 px-1.5 py-0.5 text-[10px] text-amber-800 shrink-0"
                title={msg.routingDegraded}
              >
                已降级
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5 text-[11px] text-slate-500 shrink-0 tabular-nums">
            {msg.firstOutputMs !== undefined && (
              <span className="font-mono text-slate-400" title="首字延迟">
                首字 {(msg.firstOutputMs / 1000).toFixed(2)}s
              </span>
            )}
            {durationMs !== undefined && (
              <span className="inline-flex items-center gap-1 font-mono">
                <Clock className="w-3 h-3 text-slate-400" strokeWidth={1.5} />
                {(durationMs / 1000).toFixed(2)}s
              </span>
            )}
            {msg.usage && msg.usage.totalTokens > 0 && <span className="font-mono">{fmtNum(msg.usage.totalTokens)} tok</span>}
            <button
              type="button"
              onClick={() => onAdopt(side)}
              disabled={!finished || Boolean(msg.error) || Boolean(msg.stopped) || (!msg.content.trim() && (msg.surfaces?.length ?? 0) === 0)}
              title={
                !finished
                  ? '两侧都跑完后才能采用'
                  : msg.error || msg.stopped || (!msg.content.trim() && (msg.surfaces?.length ?? 0) === 0)
                    ? '这一侧没有可继续的回答'
                    : `以组合 ${isA ? 'A' : 'B'} 的回答和设置新建一个普通会话继续聊；本实验保留，另一侧丢弃`
              }
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <span>{experiment.adopted?.side === side ? '再次采用并继续' : '采用并继续'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCollapsedSide(collapsedSide === side ? null : isA ? 'b' : 'a')}
              title={collapsedSide === side ? '恢复等宽并排' : `扩展本栏，收起${isA ? '组合 B' : '组合 A'}`}
              aria-label={collapsedSide === side ? '恢复等宽并排' : `扩展组合 ${isA ? 'A' : 'B'}，收起${isA ? '组合 B' : '组合 A'}`}
              className="inline-flex items-center justify-center p-1 rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              {collapsedSide === side ? <Columns2 className="w-3.5 h-3.5" strokeWidth={1.5} /> : <PaneFocusIcon side={side} />}
            </button>
          </div>
        </div>
        <div className="p-4 min-w-0">
          {renderMessage ? renderMessage(msg, sideSettings.lightweight.modelId) : renderDefaultExperimentMessage(msg, sideSettings.lightweight.modelId)}
          {msg.error && !msg.isStreaming && !msg.stopped && onRetrySide && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onRetrySide(side)}
              title={busy ? '等当前运行结束后再重试' : '只重跑这一侧；长文档从已保存的断点继续'}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>重试组合 {side.toUpperCase()}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="space-y-3" aria-label={`实验 ${index}`}>
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
        <span className="font-semibold text-slate-900">实验 {index}</span>
        <span className="mx-2 text-slate-300">|</span>
        <span className="break-words">{describeExperiment(spec)}</span>
      </div>

      {experiment.adopted && (
        <div className="text-[11px] text-emerald-700" data-testid="adopted-chip">
          已采用组合 {experiment.adopted.side.toUpperCase()} 继续（在新会话中）
        </div>
      )}

      {/* 共享的提示（各侧追加的内容已写在摘要里） */}
      <div className="flex justify-end">
        <div className="max-w-[82%] rounded-2xl bg-[#EEF3FB] border border-blue-100/80 px-4 py-2.5 text-sm text-slate-900 leading-relaxed whitespace-pre-wrap">
          {experiment.userMessage.attachments && experiment.userMessage.attachments.length > 0 && (
            <div className="mb-1 text-[11px] text-slate-500">附件：{experiment.userMessage.attachments.map((a) => a.name).join('、')}</div>
          )}
          {experiment.userMessage.content}
        </div>
      </div>

      <div className={collapsedSide ? '' : 'grid grid-cols-1 md:grid-cols-2 gap-4 items-start'}>
        {collapsedSide !== 'b' && renderColumn('a', responseA, experiment.durationMsA, sideA.settings)}
        {collapsedSide !== 'a' && renderColumn('b', responseB, experiment.durationMsB, sideB.settings)}
      </div>

      {finished && !stopped && !busy && !responseA.error && !responseB.error &&
        <ComparePreference experiment={experiment} settings={settings} refresh={onTasteRefresh} />}

      {/* 对照实验里被拦下的写入：只记录、不执行，用户想保留就回普通会话重做 */}
      {(blockedWritesOf(responseA).length > 0 || blockedWritesOf(responseB).length > 0) && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 space-y-1" data-testid="blocked-writes">
          <div className="font-semibold">对照实验中被拦下的写入（未执行，不会保存）</div>
          {(['a', 'b'] as const).map((side) => {
            const items = blockedWritesOf(side === 'a' ? responseA : responseB);
            if (items.length === 0) return null;
            return (
              <div key={side}>
                <span className="font-medium">组合 {side.toUpperCase()}：</span>
                {items.join('；')}
              </div>
            );
          })}
          <div className="text-amber-700">想保留这些操作，请在普通会话里重新执行。</div>
        </div>
      )}

      {/* 1. 实测对比（上移到评审卡片之前，默认展开） */}
      {finished && (
        <div className="space-y-1.5">
          <button type="button" onClick={() => setShowMetrics((v) => !v)} className="text-xs font-semibold text-slate-800 hover:text-slate-950">
            实测对比（时间、Token、调用次数等真实记录）{showMetrics ? '▲' : '▼'}
          </button>
          {showMetrics && <MetricsTable experiment={experiment} />}
        </div>
      )}

      {finished && stopped && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700 flex flex-wrap items-center gap-3">
          <span>本次对比已终止，结果不完整，不做评审。</span>
          <button type="button" onClick={onReuse} className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-50">
            基于此再来一次
          </button>
        </div>
      )}

      {/* 2. 评审卡片（含合并后的二级「评测方案与评审选项」与三级「评审模型」低频折叠区） */}
      {!stopped && ((finished && enabled) || (plan && plan.status !== 'off' && onPlanEdit && onReplan && onStopPlan)) && (
        <div className="rounded-xl border border-violet-200 bg-violet-50/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Gavel className="w-4 h-4 text-violet-600" strokeWidth={1.5} />
              评审
              <span className="text-xs font-normal text-slate-500">
                {finished ? '核实输出与过程日志，评审时两侧身份匿名' : '等待两侧完成后开始评审，可提前调整方案'}
              </span>
            </div>
          </div>

          {plan && plan.status !== 'ready' && onPlanEdit && onReplan && onStopPlan ? (
            <EvaluationPlan embedded p={plan} edit={onPlanEdit} replan={onReplan} stop={onStopPlan} finished={finished} busy={judging} />
          ) : (
            <details className="rounded-lg border border-violet-200/80 bg-white/80 px-3 py-2 text-xs text-slate-700">
              <summary className="cursor-pointer font-medium text-violet-900 select-none">
                评测方案与评审选项 · {rubric.length} 项{perspective ? '（比视角）' : ''}
                {plan?.status === 'ready' ? ' · 可展开调整' : ''}
                {planCost > 0 ? ` · 规划 ${planCost.toLocaleString('zh-CN')} Token` : ''}
              </summary>
              <div className="mt-3 space-y-3">
                {plan && onPlanEdit && onReplan && onStopPlan ? (
                  <EvaluationPlan embedded p={plan} edit={onPlanEdit} replan={onReplan} stop={onStopPlan} finished={finished} busy={judging} />
                ) : (
                  <div className="text-[11px] text-slate-500">
                    评审指标（{rubric.length} 项{perspective ? '，不计总分' : '，总权重 100'}）：{rubric.map((d) => `${d.label}${perspective ? '' : `(${d.weight})`}`).join('、')}
                  </div>
                )}

                {variable === 'prompt' && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 space-y-1.5">
                    <div className="font-medium text-slate-700">评审口径</div>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="radio" name={`mode-${experiment.id}`} checked={mode === 'quality'} onChange={() => setMode('quality')} className="mt-0.5" />
                      <span>比优劣：判总分与胜负（默认）</span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="radio" name={`mode-${experiment.id}`} checked={mode === 'perspective'} onChange={() => setMode('perspective')} className="mt-0.5" />
                      <span>比视角：两份本来就写给不同读者，不判总分和胜负，只看各自贴合程度、互相是否矛盾、各自遗漏</span>
                    </label>
                  </div>
                )}

                {!perspective && (
                  <label className="flex items-start gap-2 text-slate-700 cursor-pointer">
                    <input type="checkbox" className="mt-0.5" checked={swapCheck} onChange={(e) => setSwapCheck(e.target.checked)} />
                    <span>
                      换位复评
                      <span className="text-slate-500">（把 A/B 顺序对调再评一次，排除评审模型的位置偏好；评审调用和 Token 约翻倍）</span>
                    </span>
                  </label>
                )}

                <details className="pt-2 border-t border-slate-100">
                  <summary className="cursor-pointer text-[11px] text-slate-500 hover:text-slate-800 select-none">
                    评审模型（低频调整）：<span className="font-mono">{judge.provider} / {judge.modelId}</span>
                  </summary>
                  <div className="mt-2">
                    <TierEditor
                      title="评审模型"
                      subtitle="从模型网关的列表中选择。建议选一个与 A、B 都不同的模型，避免对自己的输出有偏好。"
                      tierKind="large"
                      value={judge}
                      providers={providers}
                      onChange={setJudge}
                      onJumpToKeys={onJumpToKeys}
                    />
                  </div>
                </details>
              </div>
            </details>
          )}

          {finished && enabled && (
            <>
              {duplicateWith.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" strokeWidth={1.5} />
                  <span>
                    评审模型（{judge.provider} / {judge.modelId}）与「{duplicateWith.join('、')}」是同一个模型，结论可能带有自评偏好，请谨慎参考。点击「仍然使用该模型评审」即视为确认。
                  </span>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={judging || invalid}
                  onClick={start}
                  className={`inline-flex items-center gap-1.5 rounded-md text-white px-3.5 py-2 text-xs font-medium disabled:opacity-50 ${
                    duplicateWith.length > 0 ? 'bg-amber-600 hover:bg-amber-700' : 'bg-violet-600 hover:bg-violet-700'
                  }`}
                >
                  {judging ? <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} /> : <Gavel className="w-3.5 h-3.5" strokeWidth={1.5} />}
                  <span>
                    {judging ? '评审中…' : duplicateWith.length > 0 ? '仍然使用该模型评审' : plan ? '确认并开始评测' : experiment.judge ? '重新评审' : '开始评审'}
                  </span>
                </button>
                {judging && (
                  <button type="button" onClick={onCancelJudge} className="text-xs text-slate-500 hover:text-slate-800">
                    取消
                  </button>
                )}
              </div>
              {judgeError && <p className="text-xs text-red-600">{judgeError}</p>}
            </>
          )}
        </div>
      )}

      {finished && (
        <>
          {overhead > 0 && (
            <p className="text-xs text-slate-500">
              规划与历次评测已记录 {overhead.toLocaleString()} Token（独立计量）
              {responseA.usage && responseB.usage
                ? ' · 实验合计 ' + (responseA.usage.totalTokens + responseB.usage.totalTokens + overhead).toLocaleString() + ' Token'
                : ''}
            </p>
          )}
          {experiment.judge && (
            <JudgeReportView
              report={experiment.judge}
              modelAName={responseA.activeModel || sideA.settings.lightweight.modelId}
              modelBName={responseB.activeModel || sideB.settings.lightweight.modelId}
            />
          )}
          {!!experiment.pastReviews?.length && (
            <details className="text-xs">
              <summary>历史评测（{experiment.pastReviews.length}）</summary>
              {experiment.pastReviews.map((report, i) => (
                <JudgeReportView key={i} report={report} modelAName={responseA.activeModel || 'A'} modelBName={responseB.activeModel || 'B'} />
              ))}
            </details>
          )}

          {experiment.advice && <AdviceView advice={experiment.advice} onReuse={onReuse} />}
        </>
      )}
    </section>
  );
}
