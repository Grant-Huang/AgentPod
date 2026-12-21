import { useEffect, useRef, useState } from 'react';
import { ROUTING_RULES, routeLatencyKeys, type RouteLatencyKey, type RoutingReport } from '../shared/routingReport';
import type { RouteLogEntry } from '../shared/types';

const stateLabels: Record<string, string> = {
  completed: '完成', failed: '失败', cancelled: '取消', queued: '排队', running: '执行中', awaiting_approval: '待审批',
};
const latencyLabels: Record<RouteLatencyKey, string> = {
  totalMs: '总耗时', firstOutputMs: '首输出', queueMs: '排队', executionMs: '执行',
  modelMs: '模型', toolMs: '工具', worldMs: '外部来源',
};
const ruleLabel = (id?: string) => id && Object.hasOwn(ROUTING_RULES, id) ? ROUTING_RULES[id as keyof typeof ROUTING_RULES] : '未知规则';
const pathLabel = (path: string) => path === 'unknown' ? '未记录运行路径' : path;
const field = 'rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 disabled:opacity-40';
const link = 'text-blue-600 hover:text-blue-800 hover:underline underline-offset-2';
const ms = (value?: number | null) => value == null ? '—' : `${value.toLocaleString()} ms`;
const rate = (count: number, total: number) => total ? `${(count * 100 / total).toFixed(1)}%` : '—';

export function RoutingReportPanel() {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<RoutingReport>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [traceId, setTraceId] = useState('');
  const [detail, setDetail] = useState<RouteLogEntry>();
  const [detailError, setDetailError] = useState('');
  const detailRef = useRef<HTMLElement>(null);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    fetch(`/api/routing/report?${query}&offset=${offset}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 400 ? '筛选条件无效，请核对日期范围。' : '无法加载路由报表。');
        setReport(await res.json());
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法加载路由报表。');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, offset, refresh]);

  useEffect(() => {
    if (!traceId) return;
    detailRef.current?.scrollIntoView({ block: 'nearest' });
    const controller = new AbortController();
    fetch(`/api/routing/log?traceId=${encodeURIComponent(traceId)}&limit=1`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error('无法加载单次记录。');
        const row = (await res.json()).entries?.[0];
        if (!row) throw new Error('这条路由记录已超出保留范围。');
        setDetail(row);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setDetailError(err instanceof Error ? err.message : '无法加载单次记录。');
      });
    return () => controller.abort();
  }, [traceId, refresh]);

  const apply = (values: Record<string, string>) => {
    setFilters((prev) => ({ ...prev, ...values }));
    setOffset(0);
    setTraceId('');
    setDetail(undefined);
    setDetailError('');
  };
  const open = (id: string) => {
    if (traceId === id) return;
    setDetail(undefined);
    setDetailError('');
    setTraceId(id);
  };
  const summary = report?.summary;
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-4 text-xs text-slate-800" aria-label="路由报表">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">路由报表</h4>
          <p className="text-xs text-slate-500 mt-0.5">日期按 UTC。模型、工具与外部来源的计时可能重叠。</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button className={field} type="button" onClick={() => setRefresh((n) => n + 1)}>刷新</button>
          {!error && !loading && report && <a className={link} href={`/api/routing/export?${query}`}>下载脱敏 JSON</a>}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className="grid gap-1 text-slate-700 font-medium">开始日期<input type="date" className={field} value={filters.from || ''} onChange={(e) => apply({ from: e.target.value })} /></label>
        <label className="grid gap-1 text-slate-700 font-medium">结束日期<input type="date" className={field} value={filters.to || ''} onChange={(e) => apply({ to: e.target.value })} /></label>
        <label className="grid gap-1 text-slate-700 font-medium">规则版本
          <select className={field} value={filters.ruleVersion || ''} onChange={(e) => apply({ ruleVersion: e.target.value })}>
            <option value="">全部</option>{report?.options.ruleVersions.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-slate-700 font-medium">路由规则
          <select className={field} value={filters.ruleId || ''} onChange={(e) => apply({ ruleId: e.target.value })}>
            <option value="">全部</option><option value="unknown">未知规则</option>
            {Object.entries(ROUTING_RULES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-slate-700 font-medium">实际执行路径
          <select className={field} value={filters.executionPath || ''} onChange={(e) => apply({ executionPath: e.target.value })}>
            <option value="">全部</option>{report?.options.executionPaths.map((value) => <option key={value} value={value}>{pathLabel(value)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-slate-700 font-medium">错误类型
          <select className={field} value={filters.errorCode || ''} onChange={(e) => apply({ errorCode: e.target.value })}>
            <option value="">全部</option>{report?.options.errorCodes.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
      </div>
      {loading && <p role="status" className="text-slate-500">正在读取路由报表…</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {!loading && !error && report && summary && (
        <>
          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700 tabular-nums">
            <p>{report.total.toLocaleString()} 条记录 · 已结束 {summary.terminal} · 失败率 {rate(summary.failed, summary.terminal)} · 超时率 {rate(summary.timedOut, summary.terminal)} · 取消 {summary.cancelled} · 澄清 {summary.clarifications ?? 0}</p>
            <p>Pi 预估费用 {summary.piCost == null ? '—' : summary.piCost.toFixed(6)} · 有价格记录的任务 {summary.pricedRuns ?? 0} 条，仅在配置币种一致时可比较</p>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" aria-label="阶段延迟">
            {routeLatencyKeys.map((stage) => {
              const value = summary.latency[stage];
              return <div key={stage} className="rounded-md border border-slate-200 bg-slate-50/50 p-2.5 tabular-nums">
                <div className="font-medium text-slate-800">{latencyLabels[stage]}</div>
                <div className="text-[11px] text-slate-700 mt-0.5">P50 {ms(value.p50)} · P95 {ms(value.p95)}</div>
                <div className="text-[11px] text-slate-500">{value.count} 个样本</div>
              </div>;
            })}
          </div>
          <div className="overflow-x-auto rounded-md border border-slate-200">
            <table className="w-full text-left tabular-nums" aria-label="按规则和路径汇总">
              <thead className="bg-slate-50 text-[11px] font-medium text-slate-600">
                <tr>
                  <th className="px-3 py-2">规则 / 版本</th>
                  <th className="px-3 py-2">运行路径</th>
                  <th className="px-3 py-2">样本</th>
                  <th className="px-3 py-2">失败率</th>
                  <th className="px-3 py-2">超时率</th>
                  <th className="px-3 py-2">总耗时 P95</th>
                </tr>
              </thead>
              <tbody>
                {report.groups.map((group) => <tr key={`${group.ruleVersion}:${group.ruleId}:${group.executionPath}`} className="border-t border-slate-200">
                  <td className="px-3 py-2"><button type="button" className={link} onClick={() => apply({
                    ruleVersion: group.ruleVersion, ruleId: group.ruleId, executionPath: group.executionPath,
                  })}>{ruleLabel(group.ruleId)} / {group.ruleVersion}</button></td>
                  <td className="px-3 py-2">{pathLabel(group.executionPath)}</td>
                  <td className="px-3 py-2">{group.count}</td>
                  <td className="px-3 py-2">{rate(group.failed, group.terminal)}</td>
                  <td className="px-3 py-2">{rate(group.timedOut, group.terminal)}</td>
                  <td className="px-3 py-2">{ms(group.latency.totalMs.p95)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {!report.total && <p className="text-slate-500">当前筛选范围没有路由记录。</p>}
          {report.total > 0 && <div className="space-y-3">
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full text-left tabular-nums" aria-label="单次路由">
                <thead className="bg-slate-50 text-[11px] font-medium text-slate-600">
                  <tr>
                    <th className="px-3 py-2">发生时间 · UTC</th>
                    <th className="px-3 py-2">决策</th>
                    <th className="px-3 py-2">实际路径</th>
                    <th className="px-3 py-2">结果</th>
                    <th className="px-3 py-2">追踪</th>
                  </tr>
                </thead>
                <tbody>{report.entries.map((row, index) => <tr key={row.traceId ?? index} className="border-t border-slate-200">
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{row.at.replace('T', ' ').slice(0, 19)}</td>
                  <td className="px-3 py-2">{row.target}</td>
                  <td className="px-3 py-2">{row.executionPath?.join(' → ') || '—'}</td>
                  <td className="px-3 py-2">{stateLabels[row.outcome ?? ''] ?? '未记录'} {row.resultCode}</td>
                  <td className="px-3 py-2">{row.traceId ? <button type="button" className={`${link} font-mono`} onClick={() => open(row.traceId!)}>{row.traceId.slice(0, 8)}</button> : '—'}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className={field} disabled={offset === 0} onClick={() => setOffset(offset - 50)}>上一页</button>
              <button type="button" className={field} disabled={offset + 50 >= report.total} onClick={() => setOffset(offset + 50)}>下一页</button>
            </div>
          </div>}
          {traceId && <section ref={detailRef} aria-label="追踪详情" className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
            <h4 className="font-semibold text-slate-900">追踪详情 <code className="break-all font-mono font-normal text-slate-600">{traceId}</code></h4>
            {detailError ? <p role="alert" className="text-red-700">{detailError}</p> : detail ? (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 tabular-nums">
                <dt className="text-slate-500">路由原因</dt><dd>{detail.reason}</dd>
                <dt className="text-slate-500">初选 / 决策 / 计划 / 实际</dt><dd>{detail.initialTarget ?? '—'} / {detail.target} / {detail.plannedTier ?? '—'} / {detail.executionPath?.join(' → ') || '—'}</dd>
                <dt className="text-slate-500">意图 / 技能数</dt><dd>{detail.intent ?? '—'} / {detail.matchedSkillCount ?? '—'}{detail.matchedBuiltinSkills?.length ? ` · ${detail.matchedBuiltinSkills.join('、')}` : ''}</dd>
                <dt className="text-slate-500">最终结果</dt><dd>{stateLabels[detail.outcome ?? ''] ?? '未记录'} {detail.resultCode}</dd>
                <dt className="text-slate-500">模型回合 / 网关请求 / 工具 / 外部读取</dt><dd>{detail.metrics?.modelCalls ?? '—'} / {detail.metrics?.modelRequests ?? '—'} / {detail.metrics?.toolCalls ?? '—'} / {detail.metrics?.worldCalls ?? '—'}</dd>
                <dt className="text-slate-500">产物 / Token</dt><dd>{detail.metrics?.artifacts ?? '—'} / {detail.tokens}</dd>
                <dt className="text-slate-500">重试 / 取消 / 采用</dt><dd>{detail.retries ?? 0} / {detail.userCancelled ? '是' : '—'} / {detail.adopted ? '是' : '—'}</dd>
                <dt className="text-slate-500">各阶段耗时</dt><dd>{routeLatencyKeys.map((key) => {
                  const value = key === 'modelMs' || key === 'toolMs' || key === 'worldMs' ? detail.metrics?.[key] : detail[key];
                  return `${latencyLabels[key]} ${ms(value)}`;
                }).join(' · ')}</dd>
              </dl>
            ) : <p role="status" className="text-slate-500">正在读取追踪详情…</p>}
          </section>}
        </>
      )}
    </section>
  );
}
