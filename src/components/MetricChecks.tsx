/** 资产中心的指标口径核对：按客户指标找字段、试读、对照原系统后记下是否一致，再导出 */
import { useCallback, useEffect, useState } from 'react';
import {
  METRIC_CHECK_LIMITS,
  type MetricCheckResult,
  type MetricCheckState,
  type MetricCheckView,
  type MetricFieldCandidate,
  type MetricSearchResult,
  type MetricTrial,
} from '../shared/metricChecks';
import type { GatewaySettings } from '../shared/types';

const API = '/api/knowledge/metric-checks';
const FIELD = 'rounded-md border border-slate-200 px-2 py-1.5 text-xs';
const BUTTON = 'rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs disabled:opacity-50';
const PRIMARY = 'rounded-md bg-slate-900 px-3 py-1.5 text-xs text-white disabled:opacity-50';
const STATE: Record<MetricCheckState, string> = {
  current: '有效',
  stale: '已失效：来源、映射或字段说明变了，或查询已停用，请重新核对',
  unknown: '现在读不到来源，无法判断是否仍有效',
};

async function call<T>(url: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const res = await fetch(url, body === undefined ? { method } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '操作失败');
  return data as T;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : '操作失败');

interface Metric {
  metric: string;
  definition: string;
}

/** 一个候选字段：先试读，看过数据后才出现核对表单 */
function FieldCard({ item, metric, onSaved }: { item: MetricFieldCandidate; metric: Metric; onSaved: () => Promise<void> }) {
  const [args, setArgs] = useState<Record<string, string>>({});
  const [trial, setTrial] = useState<MetricTrial | null>(null);
  const [form, setForm] = useState({ result: '' as MetricCheckResult | '', filter: '', difference: '', checkedBy: '' });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const target = { worldId: item.worldId, operation: item.operation, field: item.field.name };
  const missing = item.parameters.some((p) => p.required && !args[p.name]?.trim());

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await job();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const read = () => run(async () => {
    setTrial(null);
    setTrial(await call<MetricTrial>(`${API}/trial`, { ...target, arguments: args }));
  });
  const save = () => run(async () => {
    await call(API, { ...target, ...metric, ...form });
    setSaved(true);
    await onSaved();
  });

  return (
    <article className="space-y-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs" data-testid="metric-field">
      <div>
        <h4 className="font-semibold text-slate-900">{item.field.meaning}{item.field.unit ? `（${item.field.unit}）` : ''}</h4>
        <p className="text-slate-500">{item.worldLabel} · {item.operationLabel} · <code>{item.field.name}</code></p>
        {item.reason && <p className="text-slate-700">{item.reason}</p>}
        {!item.inEvidencePack && <p className="text-amber-700">写报告时还不会自动检查这项查询的口径，核对结果目前只留在本机，不会导出。</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.parameters.map((p) => (
          <input
            key={p.name} aria-label={p.name} title={p.description || p.name} className={FIELD} value={args[p.name] ?? ''}
            placeholder={`${p.description || p.name}${p.required ? '（必填）' : ''}`}
            onChange={(e) => setArgs({ ...args, [p.name]: e.target.value })}
          />
        ))}
        <button type="button" className={BUTTON} disabled={busy || missing} onClick={() => void read()}>试读几条</button>
      </div>
      {trial && (
        <div className="space-y-1 rounded-md bg-slate-50 px-3 py-2 text-slate-700" data-testid="metric-trial">
          <p>{trial.source} · {trial.times.join(' · ')} · 范围：{trial.scope}</p>
          {trial.notes.map((note) => <p key={note} className="text-amber-700">{note}</p>)}
          <p>读到 {trial.records} 条，其中 {trial.withField} 条有这个字段。以下优先列出不同取值。</p>
          {trial.samples.length === 0 && <p>没有读到这个字段的记录。请换个条件再试，不能据此判断口径。</p>}
          {trial.samples.map((s, i) => <p key={i}><b className="text-slate-900">{s.value}</b> · {s.context}</p>)}
        </div>
      )}
      {trial && trial.samples.length > 0 && !saved && (
        <div className="space-y-2">
          <p className="text-slate-600">请打开原系统，找到同一条记录对照。这里只记口径，不要写业务数值和客户数据。</p>
          <div className="flex gap-3">
            {([['match', '一致'], ['mismatch', '不一致']] as const).map(([value, label]) => (
              <label key={value} className="flex items-center gap-1">
                <input type="radio" name={`${item.worldId}-${item.operation}-${item.field.name}`} checked={form.result === value} onChange={() => setForm({ ...form, result: value })} />{label}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input aria-label="筛选条件" maxLength={METRIC_CHECK_LIMITS.filter} placeholder="筛选条件（选填），例如：只算故障和维修" className={`${FIELD} col-span-2`} value={form.filter} onChange={(e) => setForm({ ...form, filter: e.target.value })} />
            {form.result === 'mismatch' && <input aria-label="不一致的原因" maxLength={METRIC_CHECK_LIMITS.difference} placeholder="不一致的原因（必填）" className={`${FIELD} col-span-2`} value={form.difference} onChange={(e) => setForm({ ...form, difference: e.target.value })} />}
            <input aria-label="核对人" maxLength={METRIC_CHECK_LIMITS.by} placeholder="核对人（必填）" className={FIELD} value={form.checkedBy} onChange={(e) => setForm({ ...form, checkedBy: e.target.value })} />
          </div>
          <button type="button" className={PRIMARY} disabled={busy || !form.result || !form.checkedBy.trim() || (form.result === 'mismatch' && !form.difference.trim())} onClick={() => void save()}>记下核对结果</button>
        </div>
      )}
      {saved && <p className="text-emerald-700" role="status">已记下，见下方列表。</p>}
      {error && <p className="text-red-600" role="alert">{error}</p>}
    </article>
  );
}

export function MetricChecks({ settings }: { settings: GatewaySettings }) {
  const [draft, setDraft] = useState<Metric>({ metric: '', definition: '' });
  /** 查找时用的指标：之后改输入框不影响正在核对的内容 */
  const [found, setFound] = useState<{ metric: Metric; result: MetricSearchResult; at: number } | null>(null);
  const [checks, setChecks] = useState<MetricCheckView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => setChecks(await call<MetricCheckView[]>(API)), []);
  useEffect(() => {
    reload().catch((e) => setError(messageOf(e)));
  }, [reload]);

  const search = async () => {
    const metric = { metric: draft.metric.trim(), definition: draft.definition.trim() };
    setBusy(true);
    setError('');
    setFound(null);
    try {
      setFound({ metric, result: await call<MetricSearchResult>(`${API}/search`, { ...metric, settings }), at: Date.now() });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    setError('');
    try {
      await call(`${API}/${id}`, undefined, 'DELETE');
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  };

  const result = found?.result;
  const exportable = checks.filter((c) => c.exportable).length;
  return (
    <section className="space-y-3" data-testid="metric-checks">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">指标口径核对（FDE）</h3>
        <p className="mt-1 text-xs text-slate-500">
          写下客户说的指标，系统从已连接的业务系统里找可能对应的字段。试读几条，对照原系统界面后记下是否一致。试读的数据不保存。
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="指标名称" maxLength={METRIC_CHECK_LIMITS.metric} placeholder="指标名称，例如：停机时长" className={FIELD} value={draft.metric} onChange={(e) => setDraft({ ...draft, metric: e.target.value })} />
        <input aria-label="客户的定义" maxLength={METRIC_CHECK_LIMITS.definition} placeholder="客户怎么定义，例如：只算故障和维修，不含换型" className={`${FIELD} min-w-64 flex-1`} value={draft.definition} onChange={(e) => setDraft({ ...draft, definition: e.target.value })} />
        <button type="button" className={PRIMARY} disabled={busy || !draft.metric.trim() || !draft.definition.trim()} onClick={() => void search()}>{busy ? '正在查找…' : '找对应字段'}</button>
      </div>
      {error && <p className="text-xs text-red-600" role="alert">{error}</p>}
      {result && (
        <div className="space-y-2">
          <p className="text-xs text-slate-500" role="status">
            比较了 {result.compared} 项查询{result.skipped > 0 && `，另有 ${result.skipped} 项太多没有比较`}。
            {result.by === 'text' && '模型没有给出有效结果，以下按文字相似度查找，请仔细核对。'}
            {result.unavailable.length > 0 && `读不到：${result.unavailable.join('、')}。`}
          </p>
          {result.candidates.map((item) => (
            <FieldCard key={`${found.at}-${item.worldId}-${item.operation}-${item.field.name}`} item={item} metric={found.metric} onSaved={reload} />
          ))}
          {result.connectorTask && (
            <div className="space-y-1 text-xs">
              <p>没有找到合适的字段。可以把下面的任务说明交给开发人员：</p>
              <textarea aria-label="连接器任务" readOnly rows={7} className={`${FIELD} w-full`} value={result.connectorTask} onFocus={(e) => e.target.select()} />
            </div>
          )}
        </div>
      )}
      {checks.length > 0 && (
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <h4 className="font-semibold text-slate-900">核对记录</h4>
            {exportable > 0 && <a className={BUTTON} href={`${API}/export`} download="agentpod-metric-checks.json">导出给 MOM-MCP（{exportable}）</a>}
          </div>
          {checks.map((c) => (
            <article key={c.id} className="rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid="metric-check">
              <p className="font-semibold text-slate-900">{c.metric}：{c.result === 'match' ? '一致' : '不一致'}</p>
              <p>{c.definition}{c.filter && `；筛选条件：${c.filter}`}{c.difference && `；不一致的原因：${c.difference}`}</p>
              <p className="text-slate-500">{c.worldLabel} · {c.operationLabel} · <code>{c.field}</code> · {c.checkedBy} · {new Date(c.checkedAt).toLocaleString()}</p>
              <p className={c.state === 'current' ? 'text-emerald-700' : 'text-amber-700'}>{STATE[c.state]}{c.state === 'current' && !c.exportable && '；写报告时还用不到，不导出'}</p>
              <button type="button" className={`${BUTTON} mt-2`} onClick={() => void remove(c.id)}>删除</button>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
