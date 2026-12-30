import { useRef, useState } from 'react';
import { formatInstant } from '../shared/instant';
import {
  FMEA_BASIS_LABEL,
  FMEA_KIND_LABEL,
  FMEA_VERDICT_LABEL,
  type FmeaCheckReport,
  type FmeaFieldKind,
  type FmeaRowResult,
  type FmeaVerdict,
} from '../shared/fmeaEvidence';

/** 频率跨度大：小于 10 保留一位小数，其余取整 */
const show = (value: number) => (value === 0 ? '0' : value < 0.1 ? '<0.1' : value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('zh-CN'));

const TONE: Partial<Record<FmeaVerdict, string>> = {
  higher: 'text-red-700',
  unmatched: 'text-amber-700',
  no_rating: 'text-amber-700',
  uncertain: 'text-amber-700',
  consistent: 'text-emerald-700',
};

function measured(row: FmeaRowResult): string {
  if (row.rate === null || row.count === null) return '—';
  return `${row.count} 次，${show(row.rate)}（${show(row.low!)}–${show(row.high!)}）`;
}

function rated(row: FmeaRowResult): string {
  if (!row.band) return '—';
  return row.band.upper === null ? `高于 ${row.band.lower}` : `${row.band.lower}–${row.band.upper}`;
}

/** FMEA 现场证据核对：选文件或用模拟样例，服务端读取现场数据并逐条对照。判定都由服务端给出，这里只展示。 */
export function FmeaCheckPanel() {
  const input = useRef<HTMLInputElement>(null);
  const [report, setReport] = useState<FmeaCheckReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async (file: File | null) => {
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      const body = new FormData();
      if (file) body.append('file', file);
      const response = await fetch(file ? '/api/fmea/check' : '/api/fmea/check?sample=1', { method: 'POST', ...(file && { body }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'FMEA 核对失败');
      setReport(result as FmeaCheckReport);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'FMEA 核对失败');
    } finally {
      setRunning(false);
    }
  };

  const button = 'h-7 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';
  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid="fmea-check">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">FMEA 现场证据核对</h3>
        <p className="mt-1 text-xs text-slate-600">频度评分和现场实际发生的次数对得上吗？有没有发生过却没写进 FMEA 的失效？</p>
        <p className="mt-1 text-[11px] text-slate-500">文件只用于这次核对，不保存，也不发给模型。S 和 D 只照抄，不评分。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept=".xlsx" className="hidden" aria-label="选择 FMEA 文件" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = ''; // 允许改完后再选同一个文件
          if (file) void run(file);
        }} />
        <button type="button" disabled={running} className={button} onClick={() => input.current?.click()}>选择 FMEA 文件</button>
        <button type="button" disabled={running} className={button} data-testid="fmea-sample" onClick={() => void run(null)}>用模拟样例试一次</button>
        <a href="/api/fmea/sample" className="text-xs text-slate-600 underline">下载样例</a>
        {running && <span role="status" className="text-xs text-slate-500">正在读取现场数据并核对</span>}
      </div>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {report && <FmeaReport report={report} />}
    </section>
  );
}

function FmeaReport({ report }: { report: FmeaCheckReport }) {
  const higher = report.rows.filter((row) => row.verdict === 'higher').length;
  return (
    <div className="space-y-4 border-t border-slate-100 pt-3 text-xs text-slate-700" data-testid="fmea-report">
      {report.sample && <p className="font-medium text-amber-700">文件带有“模拟数据”标记，评分和分档都是编的，不能用于实际质量决策。</p>}
      <p className="text-sm font-medium text-slate-900">
        {report.rows.length} 条里有 {higher} 条现场比评分更频繁；另有 {report.uncovered.length} 种现场失效 FMEA 没有覆盖。
      </p>
      <ul className="space-y-0.5 text-[11px] text-slate-500">
        <li>文件：{report.fileName}；来源：{report.source}</li>
        {(Object.keys(report.windows) as FmeaFieldKind[]).map((kind) => {
          const { from, to, reason } = report.windows[kind];
          return <li key={kind}>{FMEA_KIND_LABEL[kind]}：{reason ?? `${from ? formatInstant(from) : '未知'} 至 ${to ? formatInstant(to) : '未知'}，按${FMEA_BASIS_LABEL[kind]}计`}</li>;
        })}
      </ul>
      {report.warnings.length > 0 && <ul className="list-disc pl-4 text-amber-700">{report.warnings.map((text) => <li key={text}>{text}</li>)}</ul>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left">
          <thead className="text-[11px] text-slate-500">
            <tr>{['条目', '结果', 'S / O / D', '评分对应频率', '现场次数和频率（95% 区间）'].map((text) => <th key={text} className="py-1 pr-3 font-medium">{text}</th>)}</tr>
          </thead>
          <tbody>
            {report.rows.map((row, i) => (
              <tr key={`${row.id}-${i}`} className="border-t border-slate-100 align-top" data-verdict={row.verdict}>
                <td className="py-1.5 pr-3">
                  <span className="font-medium text-slate-900">{row.id} {row.mode}</span>
                  <span className="block text-[11px] text-slate-500">{[row.process, row.matchedName && `现场：${row.matchedName}`, row.scope].filter(Boolean).join(' · ')}</span>
                </td>
                <td className="py-1.5 pr-3">
                  <span className={`font-medium ${TONE[row.verdict] ?? ''}`}>{FMEA_VERDICT_LABEL[row.verdict]}</span>
                  {row.note && <span className="block text-[11px] text-slate-500">{row.note}</span>}
                </td>
                <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{[row.severity, row.occurrence, row.detection].map((value) => value ?? '—').join(' / ')}</td>
                <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{rated(row)}</td>
                <td className="py-1.5 pr-3 tabular-nums whitespace-nowrap">{measured(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div data-testid="fmea-uncovered">
        <h4 className="font-semibold text-slate-900">发生过但 FMEA 没覆盖</h4>
        {report.uncovered.length === 0
          ? <p>{Object.values(report.windows).some((window) => window.reason) ? '读到的现场数据里没有发现；有一类数据没读到，不能算全部核对过。' : '没有发现。'}</p>
          : <ul className="list-disc pl-4">{report.uncovered.map((item) => (
            <li key={`${item.kind}-${item.code}`}>{FMEA_KIND_LABEL[item.kind]}「{item.name}」{item.count} 次，涉及 {item.scopes.join('、')}；现场代码 {item.code}</li>
          ))}</ul>}
      </div>
      <div data-testid="fmea-controls">
        <h4 className="font-semibold text-slate-900">控制计划缺口</h4>
        {report.controlGaps === null ? <p>文件里没有控制计划表，这一项没有核对。</p>
          : report.controlGaps.length === 0 ? <p>没有发现。</p>
            : <ul className="list-disc pl-4">{report.controlGaps.map((text, i) => <li key={i}>{text}</li>)}</ul>}
      </div>
      {report.fieldCodes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-slate-600">现场出现过的代码（填到“现场代码”列）</summary>
          <ul className="mt-1 pl-4">{report.fieldCodes.map((item) => <li key={`${item.kind}-${item.code}`}>{FMEA_KIND_LABEL[item.kind]}：{item.code}（{item.name}）</li>)}</ul>
        </details>
      )}
    </div>
  );
}
