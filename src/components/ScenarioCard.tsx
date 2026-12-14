/**
 * A2UI `scenario` 结构组件的会话报告渲染（issue #104，首版只有 shift_capacity）。
 *
 * 分工：
 *  - 计算全部来自 `src/shared/scenarioShiftCapacity.ts` 的确定性内核（与桌面沙箱同一份代码、同一个模型版本）；
 *    本组件只做「改参数 → 重算 → 展示」，不自己算任何一个数。
 *  - 结果区复用现有的指标卡、图表、表格、提示组件（由 A2UISurfaceRenderer 通过 `views` 注入，
 *    避免两个文件互相 import）。
 *  - 试算只读：这里没有任何写人员排班、设备日历或 MES 的调用。
 *
 * 状态模型：
 *  - `draft`   用户正在改的参数草案（输入框直接改它）。
 *  - `applied` 最近一次「重算」得到的参数和结果。展示的数字永远来自 `applied`，
 *              所以草案一改、结果不变但打上「已过期」，点「重算」才一次性切到同一个结果版本。
 *  - 重算走「最新者胜」闸门：连续点击时只有最近一次发起的结果会被采纳，迟到的旧结果被丢弃。
 */
import { useCallback, useMemo, useState } from 'react';
import type { ComponentType } from 'react';
import type { A2UIComponent } from '../shared/types';
import {
  compareResults,
  computeShiftCapacity,
  createResultGate,
  shiftCapacityEngine,
  type ScenarioComponent,
  type ShiftCapacityParams,
  type ShiftCapacityProcessResult,
  type ShiftCapacityResult,
} from '../shared/scenarioShiftCapacity';

/** 由 A2UISurfaceRenderer 注入的现有结果区组件 */
export interface ScenarioViews {
  MetricGrid: ComponentType<{ component: Extract<A2UIComponent, { kind: 'metric_grid' }> }>;
  Chart: ComponentType<{ component: Extract<A2UIComponent, { kind: 'chart' }>; compact?: boolean; linkingEnabled?: boolean }>;
  Table: ComponentType<{ component: Extract<A2UIComponent, { kind: 'table' }>; linkingEnabled?: boolean }>;
  Insight: ComponentType<{ component: Extract<A2UIComponent, { kind: 'insight' }> }>;
}

const STATUS_TEXT: Record<ShiftCapacityResult['status'], string> = {
  feasible_meets: '可行，满足需求',
  feasible_short: '可行，但未达需求',
  infeasible: '不可行',
  cannot_compute: '无法计算',
};
const STATUS_CLASS: Record<ShiftCapacityResult['status'], string> = {
  feasible_meets: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  feasible_short: 'bg-amber-50 text-amber-700 border-amber-200',
  infeasible: 'bg-red-50 text-red-700 border-red-200',
  cannot_compute: 'bg-slate-100 text-slate-600 border-slate-200',
};

const cloneParams = (p: ShiftCapacityParams): ShiftCapacityParams => JSON.parse(JSON.stringify(p));
const fmt = (n: number | null | undefined, unit = ''): string => (n === null || n === undefined ? '无法计算' : `${n}${unit}`);
const signed = (n: number | null): string => (n === null ? '-' : n > 0 ? `+${n}` : String(n));
const totalHeadcount = (r: ShiftCapacityResult): number => r.processes.reduce((n, p) => n + p.headcount, 0);

export function ScenarioCard({ component, views }: { component: ScenarioComponent; views: ScenarioViews }) {
  const { snapshot, baseline } = component;
  const initial = component.scenario ?? baseline;
  const unit = snapshot.product?.unit || snapshot.demand?.unit || '';

  // 基线结果：同一份快照 + 基线参数，整个生命周期不变（「恢复基线」就是回到它）
  const baseResult = useMemo(() => computeShiftCapacity(snapshot, baseline), [snapshot, baseline]);

  const [draft, setDraft] = useState<ShiftCapacityParams>(() => cloneParams(initial));
  const [applied, setApplied] = useState(() => ({ params: cloneParams(initial), result: computeShiftCapacity(snapshot, initial) }));
  const [gate] = useState(() => createResultGate());
  const [selected, setSelected] = useState<string | null>(null);

  const stale = shiftCapacityEngine.stableStringify(draft) !== shiftCapacityEngine.stableStringify(applied.params);
  const result = applied.result;
  const isBaseline = shiftCapacityEngine.stableStringify(applied.params) === shiftCapacityEngine.stableStringify(baseline);

  /**
   * 重算：计算本身是同步的，放进微任务再提交，是为了让「最新者胜」闸门真正生效——
   * 以后换成 Worker 或远程计算，调用方不用改；连续触发时旧结果被 gate.accept 拒掉。
   */
  const recalc = useCallback(
    (params: ShiftCapacityParams) => {
      const token = gate.begin();
      const snap = cloneParams(params);
      Promise.resolve().then(() => {
        const next = computeShiftCapacity(snapshot, snap);
        if (gate.accept(token)) setApplied({ params: snap, result: next });
      });
    },
    [gate, snapshot]
  );

  const restoreBaseline = useCallback(() => {
    const b = cloneParams(baseline);
    setDraft(b);
    recalc(b);
  }, [baseline, recalc]);

  const setField = (pid: string, field: 'headcount' | 'enabledDevices' | 'overtimeMinutes', raw: string) => {
    setDraft((d) => {
      const next = cloneParams(d);
      next.processes = next.processes || {};
      const row = (next.processes[pid] = next.processes[pid] || ({} as ShiftCapacityParams['processes'][string]));
      // 空输入 = 未填：交给内核报「必须是非负整数」，不在这里悄悄补 0
      (row as Record<string, unknown>)[field] = raw === '' ? undefined : Number(raw);
      return next;
    });
  };
  const setDemand = (raw: string) => {
    setDraft((d) => ({ ...cloneParams(d), demandQuantity: raw === '' ? undefined : Number(raw) }));
  };

  const processes = snapshot.processes || [];
  const selectedId = selected && processes.some((p) => p.id === selected) ? selected : (result.bottlenecks[0] ?? processes[0]?.id ?? null);

  // ───────────── 结果区（复用现有指标卡 / 图表 / 表格 / 提示）─────────────
  const cmp = useMemo(() => (result.status === 'cannot_compute' ? null : compareResults(baseResult, result)), [baseResult, result]);
  const canShowNumbers = result.inputErrors.length === 0;
  const nominalRateIds: string[] = canShowNumbers && Array.isArray((result.evidence as any)?.nominalRateProcessIds) ? (result.evidence as any).nominalRateProcessIds : [];

  const metricComponent: Extract<A2UIComponent, { kind: 'metric_grid' }> = {
    id: `${component.id}-metrics`,
    kind: 'metric_grid',
    title: isBaseline ? '基线结果' : '方案结果（相对基线）',
    items: [
      {
        label: '整线产能',
        value: canShowNumbers ? fmt(result.lineCapacity, ` ${unit}`) : '无法计算',
        delta: !isBaseline && cmp && cmp.lineCapacityDelta !== null ? `基线 ${fmt(baseResult.lineCapacity)} → ${signed(cmp.lineCapacityDelta)}` : undefined,
        tone: !isBaseline && cmp?.lineCapacityDelta ? (cmp.lineCapacityDelta > 0 ? 'positive' : 'negative') : 'neutral',
      },
      {
        label: '相对需求',
        value:
          result.gap === null
            ? '无法计算'
            : result.gap > 0
              ? `缺 ${result.gap} ${unit}`
              : result.gap < 0
                ? `余 ${-result.gap} ${unit}`
                : '刚好满足',
        delta: result.demand ? `需求 ${result.demand.quantity} ${unit}` : undefined,
        tone: result.gap === null ? 'neutral' : result.gap > 0 ? 'negative' : 'positive',
      },
      {
        label: '总人数',
        value: canShowNumbers ? `${totalHeadcount(result)} 人` : '-',
        delta: !isBaseline && canShowNumbers && baseResult.processes.length ? `基线 ${totalHeadcount(baseResult)} 人` : undefined,
        tone: 'neutral',
      },
      {
        label: '瓶颈工序',
        value: result.bottlenecks.length ? result.bottlenecks.map((id) => result.processes.find((p) => p.id === id)?.name ?? id).join('、') : '-',
        delta: result.bottlenecks.length > 1 ? '并列瓶颈' : undefined,
        tone: 'neutral',
      },
    ],
  };

  const chartComponent: Extract<A2UIComponent, { kind: 'chart' }> | null =
    canShowNumbers && result.processes.length
      ? {
          id: `${component.id}-chart`,
          kind: 'chart',
          title: `各工序班次产能（${unit}/班）`,
          subtitle: isBaseline ? '当前为基线' : '基线 vs 方案；整线产能取各工序最小值',
          chartType: 'bar',
          layout: 'full',
          xKey: 'process',
          series: isBaseline
            ? [{ dataKey: 'scenario', name: '基线' }]
            : [
                { dataKey: 'base', name: '基线' },
                { dataKey: 'scenario', name: '方案' },
              ],
          data: result.processes.map((p) => ({
            process: p.name,
            base: baseResult.processes.find((b) => b.id === p.id)?.capacity ?? null,
            scenario: p.capacity,
          })),
        }
      : null;

  const tableComponent: Extract<A2UIComponent, { kind: 'table' }> | null =
    canShowNumbers && result.processes.length
      ? {
          id: `${component.id}-table`,
          kind: 'table',
          title: '工序与人员配置明细',
          columns: ['工序', '基线人数', '方案人数', '基线产能', '方案产能', '方案有效分钟', '说明'],
          rows: result.processes.map((p) => {
            const b = baseResult.processes.find((x) => x.id === p.id);
            return {
              工序: p.name,
              基线人数: b?.headcount ?? null,
              方案人数: p.headcount,
              基线产能: b?.capacity ?? null,
              方案产能: p.capacity,
              方案有效分钟: p.effectiveMinutes ?? null,
              说明: p.missing.length ? `缺 ${p.missing.join('、')}` : p.notes.join('；'),
            };
          }),
        }
      : null;

  const bottleneckNames = result.bottlenecks.map((id) => result.processes.find((p) => p.id === id)?.name ?? id);
  const insightSummary = !canShowNumbers
    ? '输入有误，没有输出任何产能数字。请先修正下方列出的问题。'
    : result.status === 'cannot_compute'
      ? '缺少关键节拍或标准工时，无法计算对应工序的产能，整线产能也无法给出（缺失值不会按 0 处理）。'
      : [
          bottleneckNames.length ? `瓶颈：${bottleneckNames.join('、')}${bottleneckNames.length > 1 ? '（并列）' : ''}，整线产能 ${result.lineCapacity} ${unit}。` : '',
          result.gap !== null && result.gap > 0 ? `距离需求还差 ${result.gap} ${unit}。` : result.gap !== null ? `满足需求，余 ${-result.gap} ${unit}。` : '',
          result.verification === 'unverifiable' ? '部分条件缺少证据，下面是带假设的估算，人员可行性无法核验。' : '',
        ]
          .filter(Boolean)
          .join('');
  const insightComponent: Extract<A2UIComponent, { kind: 'insight' }> = {
    id: `${component.id}-insight`,
    kind: 'insight',
    title: `结论：${STATUS_TEXT[result.status]}`,
    summary: insightSummary,
    tone: result.status === 'feasible_meets' ? 'positive' : result.status === 'feasible_short' ? 'info' : 'warning',
    layout: 'full',
  };

  // ───────────── 选中工序的证据 ─────────────
  const selProc = processes.find((p) => p.id === selectedId) || null;
  const selResult = result.processes.find((p) => p.id === selectedId) || null;
  const selBase = baseResult.processes.find((p) => p.id === selectedId) || null;
  const selConstraints = result.constraints.filter((c) => !c.processId || c.processId === selectedId);

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden" data-testid="scenario-card">
      <div className="px-4 py-2.5 border-b border-slate-100 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-slate-800">{component.title}</span>
        <span className={`text-[11px] px-2 py-0.5 rounded-full border ${STATUS_CLASS[result.status]}`} data-testid="scenario-status">
          {STATUS_TEXT[result.status]}
        </span>
        {result.verification === 'unverifiable' && canShowNumbers && (
          <span className="text-[11px] px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">人员可行性无法核验</span>
        )}
        <span className="ml-auto text-[10.5px] text-slate-400 font-mono">{result.modelVersion}</span>
      </div>
      {component.subtitle && <div className="px-4 pt-2 text-xs text-slate-500">{component.subtitle}</div>}
      <div className="px-4 pt-2 text-[11px] text-slate-500">只读试算：调整人数、设备或加班参数不会修改人员排班、设备日历或 MES。</div>
      {component.provenance && (
        <div className="px-4 pt-1 text-[11px] text-slate-500" data-testid="scenario-provenance">
          数据来源：{component.provenance.source ?? component.provenance.worldId}
          <span className="mx-1.5 text-slate-300">·</span>
          {component.provenance.asOf ? `数据截至 ${component.provenance.asOf}` : '观测时间未提供'}
          <span className="mx-1.5 text-slate-300">·</span>
          <span className="font-mono">{component.provenance.snapshotId}</span>
          <span className="ml-1.5 text-slate-400">（基线是来源给出的当前实际分配，不是人工填写）</span>
        </div>
      )}

      {/* 参数草案 */}
      <div className="px-4 py-3">
        <div className="overflow-x-auto rounded-md border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">工序</th>
                <th className="px-3 py-1.5 text-left font-medium">分配人数</th>
                <th className="px-3 py-1.5 text-left font-medium">启用设备数</th>
                <th className="px-3 py-1.5 text-left font-medium">加班（分钟）</th>
              </tr>
            </thead>
            <tbody>
              {processes.map((p) => {
                const row = draft.processes?.[p.id] ?? ({} as ShiftCapacityParams['processes'][string]);
                const base = baseline.processes?.[p.id];
                const deviceTotal = p.deviceIds?.length ?? 0;
                return (
                  <tr key={p.id} className="border-t border-slate-100">
                    <td className="px-3 py-1.5 text-slate-700">{p.name || p.id}</td>
                    <td className="px-3 py-1.5">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        aria-label={`${p.name || p.id}分配人数`}
                        value={row.headcount ?? ''}
                        onChange={(e) => setField(p.id, 'headcount', e.target.value)}
                        className="w-20 rounded border border-slate-300 px-1.5 py-0.5 text-xs"
                      />
                      {base && base.headcount !== row.headcount && <span className="ml-1.5 text-[10.5px] text-slate-400">基线 {base.headcount}</span>}
                    </td>
                    <td className="px-3 py-1.5">
                      {p.kind === 'machine' ? (
                        <input
                          type="number"
                          min={0}
                          max={deviceTotal}
                          step={1}
                          aria-label={`${p.name || p.id}启用设备数`}
                          value={row.enabledDevices ?? ''}
                          placeholder={String(deviceTotal)}
                          onChange={(e) => setField(p.id, 'enabledDevices', e.target.value)}
                          className="w-20 rounded border border-slate-300 px-1.5 py-0.5 text-xs"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-3 py-1.5">
                      <input
                        type="number"
                        min={0}
                        step={5}
                        aria-label={`${p.name || p.id}加班分钟`}
                        value={row.overtimeMinutes ?? ''}
                        placeholder="0"
                        onChange={(e) => setField(p.id, 'overtimeMinutes', e.target.value)}
                        className="w-20 rounded border border-slate-300 px-1.5 py-0.5 text-xs"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 text-slate-600">
            需求目标（{unit}）
            <input
              type="number"
              min={0}
              aria-label="需求目标"
              value={draft.demandQuantity ?? snapshot.demand?.quantity ?? ''}
              onChange={(e) => setDemand(e.target.value)}
              className="w-24 rounded border border-slate-300 px-1.5 py-0.5 text-xs"
            />
          </label>
          <button
            type="button"
            onClick={() => recalc(draft)}
            className={`rounded px-2.5 py-1 text-xs font-medium ${stale ? 'bg-blue-600 text-white hover:bg-blue-700' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
          >
            重算
          </button>
          <button type="button" onClick={restoreBaseline} className="rounded px-2.5 py-1 text-xs bg-slate-100 text-slate-600 hover:bg-slate-200">
            恢复基线
          </button>
          {stale && (
            <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-0.5" data-testid="scenario-stale">
              参数已改动，下方仍是上一次的计算结果（已过期），点「重算」更新
            </span>
          )}
        </div>
      </div>

      {/* 输入有误：逐条列出，不输出数字 */}
      {result.inputErrors.length > 0 && (
        <div className="mx-4 mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="scenario-errors">
          <div className="font-medium mb-1">输入有误，无法计算：</div>
          <ul className="list-disc pl-4 space-y-0.5">
            {result.inputErrors.map((e, i) => (
              <li key={i}>
                <span className="font-mono text-[11px]">{e.path}</span>：{e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 结果：复用现有组件，一次切到同一个结果版本 */}
      <div className={`px-4 pb-3 space-y-3 ${stale ? 'opacity-60' : ''}`} data-testid="scenario-results" data-result-id={result.resultId ?? ''}>
        {nominalRateIds.length > 0 && (
          // 常显：产能数字是名义节拍估算，不含良率/速度损失/计划外停线，实际通常更低；不折叠，避免被当成预测
          <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5" data-testid="scenario-nominal-note">
            {nominalRateIds.length === result.processes.length ? '全部工序' : `${nominalRateIds.length} 道工序`}按名义节拍 / 标准工时估算，不含良率、速度损失与计划外停线，实际产出通常低于该数字。
          </div>
        )}
        <views.MetricGrid component={metricComponent} />
        {chartComponent && <views.Chart component={chartComponent} linkingEnabled={false} />}
        {tableComponent && <views.Table component={tableComponent} linkingEnabled={false} />}
        <views.Insight component={insightComponent} />

        {result.constraints.length > 0 && (
          <ul className="rounded-md border border-slate-200 divide-y divide-slate-100 text-xs" data-testid="scenario-constraints">
            {result.constraints.map((c, i) => (
              <li key={i} className="px-3 py-1.5 flex gap-2">
                <span className={`shrink-0 text-[10.5px] px-1.5 py-0.5 rounded ${c.severity === 'infeasible' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                  {c.severity === 'infeasible' ? '不可行' : '无法核验'}
                </span>
                <span className="text-slate-700">
                  {c.processId && <span className="text-slate-500">[{result.processes.find((p) => p.id === c.processId)?.name ?? c.processId}] </span>}
                  {c.message}
                  {c.window && <span className="text-slate-400"> · {c.window.start} ～ {c.window.end}（UTC）</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 证据：选中工序联动；切换选中只改变查看范围，不改变整线计算 */}
      {canShowNumbers && result.processes.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-3" data-testid="scenario-evidence">
          <div className="flex flex-wrap items-center gap-1.5 mb-2 text-xs">
            <span className="text-slate-500">查看证据：</span>
            {processes.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelected(p.id)}
                className={`rounded px-2 py-0.5 border ${p.id === selectedId ? 'bg-blue-50 border-blue-300 text-blue-700' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {p.name || p.id}
              </button>
            ))}
          </div>
          {selProc && selResult && <ProcessEvidence proc={selProc} cur={selResult} base={selBase} unit={unit} constraints={selConstraints.map((c) => c.message)} />}
          <details className="mt-3 text-xs text-slate-600">
            <summary className="cursor-pointer text-slate-500">本次结果的数据来源与假设</summary>
            <EvidenceBlock result={result} />
          </details>
        </div>
      )}
    </div>
  );
}

function ProcessEvidence({
  proc,
  cur,
  base,
  unit,
  constraints,
}: {
  proc: { id: string; name?: string; kind: 'machine' | 'labor'; cycleTime?: { value?: number | null; unit?: string }; laborTime?: { value?: number | null; unit?: string }; standardTimeSource?: string };
  cur: ShiftCapacityProcessResult;
  base: ShiftCapacityProcessResult | null;
  unit: string;
  constraints: string[];
}) {
  const std = proc.kind === 'labor' ? proc.laborTime : proc.cycleTime;
  const stdText = std && std.value !== undefined && std.value !== null ? `${std.value} ${std.unit ?? ''}` : '缺失';
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50/50 px-3 py-2 text-xs space-y-1.5">
      <div className="font-medium text-slate-700">{proc.name || proc.id}</div>
      <div className="text-slate-600">
        标准工时 / 节拍：<span className="font-mono">{stdText}</span>
        {proc.standardTimeSource && <span className="text-slate-400">（来源：{proc.standardTimeSource}）</span>}
      </div>
      <div className="text-slate-600">
        人数：<span className="font-mono">{base ? base.headcount : '-'} → {cur.headcount}</span>
        <span className="mx-2 text-slate-300">|</span>
        产能：<span className="font-mono">{fmt(base?.capacity ?? null)} → {fmt(cur.capacity)}</span> {unit}
      </div>
      {cur.terms.length > 0 && (
        <div className="text-slate-600">
          有效分钟：
          {cur.terms.map((t, i) => (
            <span key={i} className="inline-block mr-3 font-mono">
              {t.resource} {t.validMinutes}
              {t.effectiveMinutes !== undefined && t.effectiveMinutes !== t.validMinutes ? `（有效产出 ${t.effectiveMinutes}）` : ''}
            </span>
          ))}
        </div>
      )}
      {cur.effectiveMinutes !== undefined && (
        <div className="text-slate-500 font-mono">
          ∑有效分钟 {cur.effectiveMinutes}
          {cur.efficiency !== undefined && cur.efficiency !== 1 ? ` × 效率 ${cur.efficiency}` : ''} ÷ {cur.laborMinPerUnit ?? cur.cycleMinPerUnit} = {cur.rawUnits} → 向下取整 {cur.capacity}
        </div>
      )}
      {cur.notes.map((n, i) => (
        <div key={i} className="text-amber-700">{n}</div>
      ))}
      {constraints.map((m, i) => (
        <div key={i} className="text-red-700">{m}</div>
      ))}
    </div>
  );
}

function EvidenceBlock({ result }: { result: ShiftCapacityResult }) {
  const ev = (result.evidence ?? {}) as Record<string, any>;
  const line = (label: string, v: unknown) =>
    v === undefined || v === null || v === '' ? null : (
      <div key={label}>
        <span className="text-slate-400">{label}：</span>
        {String(v)}
      </div>
    );
  return (
    <div className="mt-2 space-y-0.5">
      {line('快照', ev.snapshotId)}
      {line('站点 / 产线', [ev.site, ev.line].filter(Boolean).join(' / '))}
      {line('班次', ev.shift ? `${ev.shift.start} ～ ${ev.shift.end}（${ev.shift.timezone}，窗口 ${ev.shift.windowMinutes} 分钟）` : null)}
      {line('数据截至', ev.asOf)}
      {line('计划版本', ev.planVersion)}
      {line('日历版本', ev.calendarVersion)}
      {line('资格依据', ev.qualificationBasis)}
      {Array.isArray(ev.sources) && ev.sources.length > 0 && line('来源', ev.sources.map((s: { name: string; ref?: string }) => s.name + (s.ref ? `（${s.ref}）` : '')).join('；'))}
      {line('模型版本', result.modelVersion)}
      {line('结果版本', result.resultId)}
      {Array.isArray(ev.assumptions) && (
        <ul className="list-disc pl-4 pt-1 text-slate-500">
          {ev.assumptions.map((a: string, i: number) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
