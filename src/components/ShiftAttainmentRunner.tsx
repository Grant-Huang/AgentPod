import { useState } from 'react';
import type { GatewaySettings } from '../shared/types';
import {
  COVERAGE_LABEL,
  formatFactValue,
  formatWindow,
  scopeComplete,
  type AttainmentReport,
  type AttainmentScope,
} from '../shared/shiftAttainment';

/**
 * 班次达成偏差：填范围 → 服务端读取 → 展示事实、线索、缺口和证据。
 * 数值全部来自服务端报告，这里不重算；空值写“无数据”，不当 0。
 */
export function ShiftAttainmentRunner({
  settings,
  onPostToChat,
}: {
  /** 当前模型设置，叙述用轻量档 */
  settings?: GatewaySettings;
  /** 把叙述写成当前会话里的一条助手消息 */
  onPostToChat?: (markdown: string) => void;
}) {
  const [scope, setScope] = useState<Partial<AttainmentScope>>({});
  const [report, setReport] = useState<AttainmentReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    if (!scopeComplete(scope) || running) return;
    await runWith(scope);
  };

  const runWith = async (scope: AttainmentScope) => {
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      const response = await fetch('/api/analyses/shift-attainment/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scope),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '分析运行失败');
      setReport(body as AttainmentReport);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '分析运行失败');
    } finally {
      setRunning(false);
    }
  };

  const field = (key: keyof AttainmentScope, label: string, placeholder: string) => (
    <label className="flex flex-col gap-1 text-[11px] text-slate-600">
      {label}
      <input
        value={scope[key] ?? ''}
        onChange={(event) => setScope((value) => ({ ...value, [key]: event.target.value }))}
        placeholder={placeholder}
        aria-label={label}
        data-testid={`attainment-${key}`}
        className="w-36 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-900"
      />
    </label>
  );

  return (
    <div className="mt-3 space-y-3" data-testid="attainment-runner">
      <div className="flex flex-wrap items-end gap-2">
        {field('line', '产线', '如 LINE-A')}
        {field('shift', '班次', '如 SHIFT-0')}
        {field('local_date', '开班日期', 'YYYY-MM-DD')}
        <button
          type="button"
          disabled={!scopeComplete(scope) || running}
          onClick={run}
          data-testid="attainment-run"
          className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          {running ? '正在读取' : '读取并分析'}
        </button>
      </div>
      {error && <p className="text-xs text-red-600" data-testid="attainment-error">{error}</p>}
      {report && <AttainmentReportView report={report} />}
      {report && <SingleLineControl report={report} onChanged={() => runWith(report.scope)} />}
      {report?.reportId && onPostToChat && (
        <PostToChat reportId={report.reportId} settings={settings} onPostToChat={onPostToChat} />
      )}
    </div>
  );
}

/**
 * 单产线确认：来源无法把工单归到产线时，部署方可声明“这个来源的运行里只有这条产线”。
 * 确认绑定当前来源，换源即失效；部署锁定时服务端拒绝修改。改完重新读取，数值仍以服务端为准。
 */
function SingleLineControl({ report, onChanged }: { report: AttainmentReport; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!report.worldId || !report.lineAttributionMissing) return null;
  const applied = report.singleLine?.applied === true;
  const save = async (line: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/world/${encodeURIComponent(report.worldId!)}/single-line`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ line }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '保存失败');
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900" data-testid="single-line-control">
      {applied ? (
        <p>
          已按部署方确认计算：这个来源的运行里只有 {report.singleLine!.line}（{report.singleLine!.at}）。
        </p>
      ) : (
        <p>
          来源无法把工单归到产线，合格量是整个运行的数值。如果这个来源的运行里只有 {report.scope.line} 一条产线，
          可以确认后按本线计算达成率。确认绑定当前来源，换源后失效。
          {report.singleLine && ` 当前确认的是 ${report.singleLine.line}，与本次产线不同，没有采用。`}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => save(applied ? null : report.scope.line)}
        data-testid={applied ? 'single-line-revoke' : 'single-line-confirm'}
        className="rounded-md border border-amber-300 bg-white px-3 py-1 text-xs disabled:opacity-40"
      >
        {applied ? '撤销确认' : `确认运行里只有 ${report.scope.line}`}
      </button>
      {error && <p className="text-red-600" data-testid="single-line-error">{error}</p>}
    </div>
  );
}

/** 请服务端叙述并校验后写入会话；校验不过时服务端改用模板文字，这里如实提示 */
function PostToChat({ reportId, settings, onPostToChat }: {
  reportId: string;
  settings?: GatewaySettings;
  onPostToChat: (markdown: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/analyses/shift-attainment/narrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId, settings }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || '写入会话失败');
      onPostToChat(String(body.markdown));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '写入会话失败');
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={post}
        data-testid="attainment-post"
        className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-800 disabled:opacity-40"
      >
        {busy ? '正在整理叙述' : '写入会话'}
      </button>
      <span className="text-[11px] text-slate-500">模型只复述报告；引用和数字由服务端核对，不通过就按报告原样列出</span>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}

export function AttainmentReportView({ report }: { report: AttainmentReport }) {
  const commonEvidence = report.facts.every(f => f.evidence === report.facts[0]?.evidence)
    ? report.facts[0]?.evidence : undefined;
  return (
    <section className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="attainment-report">
      <p className="text-[11px] text-slate-500">
        {report.scope.line} · {report.scope.shift} · {report.scope.local_date}
        {report.source ? ` · 来源 ${report.source}` : ''} · {formatWindow(report.window)}
        {report.shiftEnded === false ? ' · 班次未结束' : ''}
      </p>

      <div>
        <h4 className="mb-1 font-semibold text-slate-800">事实
          {commonEvidence && <span className="ml-2 text-[11px] font-normal text-slate-500">证据 {commonEvidence}</span>}
        </h4>
        <table className="w-full text-left">
          <tbody>
            {report.facts.map((fact) => (
              <tr key={fact.key} className="border-t border-slate-200" data-testid={`attainment-fact-${fact.key}`}>
                <td className="py-1 pr-2 text-slate-700">{fact.label}</td>
                <td className="py-1 pr-2 font-medium text-slate-900">{formatFactValue(fact)}</td>
                <td className="py-1 pr-2 text-slate-500">{COVERAGE_LABEL[fact.coverage]}</td>
                {!commonEvidence && <td className="py-1 font-mono text-[10px] text-slate-500">证据 {fact.evidence}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {report.clues.length > 0 && (
        <div>
          <h4 className="mb-1 font-semibold text-slate-800">线索（同一时间窗的现象，不是根因）</h4>
          <ul className="list-disc space-y-0.5 pl-4 text-slate-700">
            {report.clues.map((clue, index) => (
              <li key={`${clue.kind}-${clue.subject}-${index}`}>
                {clue.text} <span className="font-mono text-[10px] text-slate-400">证据 {clue.evidence}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.notes.length > 0 && (
        <div>
          <h4 className="mb-1 font-semibold text-slate-800">说明</h4>
          <ul className="list-disc space-y-0.5 pl-4 text-slate-700" data-testid="attainment-notes">
            {report.notes.map((note) => <li key={note}>{note}</li>)}
          </ul>
        </div>
      )}

      {report.gaps.length > 0 && (
        <div>
          <h4 className="mb-1 font-semibold text-slate-800">缺口</h4>
          <p className="text-slate-600" data-testid="attainment-gaps">{report.gaps.join('、')}</p>
        </div>
      )}

      {report.evidence.some(e => e.truncated) && <p className="text-amber-900">部分证据不完整，结论仅覆盖已读取的数据。</p>}
      <details className="text-[11px] text-slate-500">
        <summary>证据（{report.evidence.length}）</summary>
        <ul className="mt-1 space-y-0.5 font-mono">
          {report.evidence.map((item) => (
            <li key={item.id}>
              {item.id} · {item.contract} · 已提交分钟 {item.committedMinute ?? '未声明'}
              {item.pages > 1 ? ` · ${item.pages} 页` : ''}{item.truncated ? ' · 不完整' : ''}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
