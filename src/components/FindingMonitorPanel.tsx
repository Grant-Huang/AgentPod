import { useEffect, useState } from 'react';
import type { FindingRecord } from '../shared/findingMonitor';

interface SubscriptionView {
  id: string;
  target: string;
  ruleId: string;
  ruleVersion: number;
  frequencyMinutes: number;
  budget: number;
  usedChecks: number;
  enabled: boolean;
  permission: string;
  pausedReason: string;
}

interface FindingHome {
  finding: FindingRecord | null;
  suggestion: { text: string; dataAsOf: string } | null;
  subscriptions: SubscriptionView[];
  sourceLabel: string;
}

export function FindingMonitorPanel({ onFollow }: { onFollow: (draft: string) => void }) {
  const [home, setHome] = useState<FindingHome | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [target, setTarget] = useState('L1');
  const [frequencyMinutes, setFrequencyMinutes] = useState('15');
  const [budget, setBudget] = useState('4');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [closedId, setClosedId] = useState('');

  const reload = () => {
    fetch('/api/findings')
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || '发现读取失败');
        setHome(body as FindingHome);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '发现读取失败'));
  };

  useEffect(() => { reload(); }, []);

  const post = async (url: string, body: unknown) => {
    setError(null);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '请求失败');
    return payload;
  };

  const save = async () => {
    try {
      await post('/api/findings/subscriptions', {
        authorized,
        target,
        ruleId: 'delay-vs-plan',
        ruleVersion: 1,
        frequencyMinutes: Number(frequencyMinutes),
        budget: Number(budget),
      });
      reload();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    }
  };

  const check = async () => {
    try {
      await post('/api/findings/check', {});
      reload();
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : '检查失败');
    }
  };

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4" data-testid="finding-monitor">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">只读发现</h3>
        <p className="mt-1 text-[11px] text-slate-500">{home?.sourceLabel || '检查来源读取中'}。真实订阅未启用。</p>
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-700">
        <input
          type="checkbox"
          checked={authorized}
          onChange={(event) => setAuthorized(event.target.checked)}
          data-testid="finding-authorize"
        />
        我授权按固定规则做站内只读检查
      </label>
      <div className="flex flex-wrap gap-2">
        <input aria-label="监测对象" value={target} onChange={(event) => setTarget(event.target.value)} className="rounded-md border border-slate-200 px-2 py-1 text-xs" />
        <input aria-label="频率分钟" value={frequencyMinutes} onChange={(event) => setFrequencyMinutes(event.target.value)} className="w-20 rounded-md border border-slate-200 px-2 py-1 text-xs" />
        <input aria-label="检查预算" value={budget} onChange={(event) => setBudget(event.target.value)} className="w-20 rounded-md border border-slate-200 px-2 py-1 text-xs" />
        <button type="button" data-testid="finding-save" onClick={() => { void save(); }} className="rounded-md bg-slate-900 px-3 py-1 text-xs font-medium text-white">保存订阅</button>
        <button type="button" data-testid="finding-check" onClick={() => { void check(); }} className="rounded-md border border-slate-300 px-3 py-1 text-xs">立即检查</button>
      </div>
      {error && <p className="text-xs text-red-600" data-testid="finding-error">{error}</p>}
      <ul className="space-y-1 text-xs text-slate-600">
        {(home?.subscriptions ?? []).map((item) => (
          <li key={item.id} data-testid={`finding-sub-${item.id}`}>
            {item.id} · {item.target} · 规则 {item.ruleId} v{item.ruleVersion} · {item.usedChecks}/{item.budget}
            {item.pausedReason ? ` · ${item.pausedReason}` : ''}
            <button type="button" className="ml-2 underline" onClick={() => { void post(`/api/findings/subscriptions/${item.id}/disable`, {}).then(reload).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '停用失败')); }}>停用</button>
            <button type="button" className="ml-2 underline" onClick={() => { void post(`/api/findings/subscriptions/${item.id}/revoke`, {}).then(reload).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '撤权失败')); }}>撤权</button>
            <button type="button" className="ml-2 underline" onClick={() => { void post(`/api/findings/subscriptions/${item.id}/restore`, {}).then(reload).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '恢复失败')); }}>恢复订阅</button>
          </li>
        ))}
      </ul>
      {home?.finding && (
        <div className="rounded-md border border-amber-200 bg-white p-3" data-testid="finding-panel-card">
          <p className="text-xs text-slate-800">查看最近发现 · 数据时间 {home.finding.dataAsOf}</p>
          <p className="mt-1 text-[11px] text-slate-600">来源 {home.finding.source} · 观察时间 {home.finding.observedAt}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="text-xs underline" data-testid="finding-panel-follow" onClick={() => onFollow(home.finding!.followUp)}>继续追问</button>
            <button type="button" className="text-xs underline" data-testid="finding-close" onClick={() => { const id = home.finding!.id; void post(`/api/findings/${id}/close`, {}).then(() => { setClosedId(id); reload(); }); }}>关闭</button>
          </div>
          <div className="mt-2 flex gap-2">
            <input aria-label="发现反馈" value={feedback} onChange={(event) => setFeedback(event.target.value)} className="flex-1 rounded-md border border-slate-200 px-2 py-1 text-xs" />
            <button type="button" className="text-xs underline" onClick={() => { void post(`/api/findings/${home.finding!.id}/feedback`, { text: feedback }).then(() => setFeedback('')); }}>反馈</button>
          </div>
        </div>
      )}
      {!home?.finding && home?.suggestion && (
        <p className="text-xs text-slate-600" data-testid="finding-panel-suggestion">{home.suggestion.text}</p>
      )}
      {closedId && !home?.finding && (
        <button type="button" className="text-xs underline" data-testid="finding-restore" onClick={() => { void post(`/api/findings/${closedId}/restore`, {}).then(reload); }}>恢复已关闭的发现</button>
      )}
    </section>
  );
}
