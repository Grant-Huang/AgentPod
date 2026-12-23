import { useState } from 'react';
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
export function ShiftAttainmentRunner() {
  const [scope, setScope] = useState<Partial<AttainmentScope>>({});
  const [report, setReport] = useState<AttainmentReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    if (!scopeComplete(scope) || running) return;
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
    </div>
  );
}

export function AttainmentReportView({ report }: { report: AttainmentReport }) {
  return (
    <section className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="attainment-report">
      <p className="text-[11px] text-slate-500">
        {report.scope.line} · {report.scope.shift} · {report.scope.local_date}
        {report.source ? ` · 来源 ${report.source}` : ''} · {formatWindow(report.window)}
        {report.shiftEnded === false ? ' · 班次未结束' : ''}
      </p>

      <div>
        <h4 className="mb-1 font-semibold text-slate-800">事实</h4>
        <table className="w-full text-left">
          <tbody>
            {report.facts.map((fact) => (
              <tr key={fact.key} className="border-t border-slate-200" data-testid={`attainment-fact-${fact.key}`}>
                <td className="py-1 pr-2 text-slate-700">{fact.label}</td>
                <td className="py-1 pr-2 font-medium text-slate-900">{formatFactValue(fact)}</td>
                <td className="py-1 pr-2 text-slate-500">{COVERAGE_LABEL[fact.coverage]}</td>
                <td className="py-1 font-mono text-[10px] text-slate-400">证据 {fact.evidence}</td>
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
