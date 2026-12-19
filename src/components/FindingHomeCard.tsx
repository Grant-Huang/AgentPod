import { useEffect, useState } from 'react';
import type { FindingRecord, FindingSuggestion } from '../shared/findingMonitor';

interface FindingHome {
  finding: FindingRecord | null;
  suggestion: FindingSuggestion | null;
  sourceLabel: string;
}

export function FindingHomeCard({ onFollow }: { onFollow: (draft: string) => void }) {
  const [home, setHome] = useState<FindingHome | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/findings')
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || '发现读取失败');
        if (!cancelled) setHome(body as FindingHome);
      })
      .catch(() => {
        if (!cancelled) setHome(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!home?.finding && !home?.suggestion) return null;

  if (home.finding) {
    const finding = home.finding;
    return (
      <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-4" data-testid="finding-home">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">查看最近发现</h3>
          <span className="text-[11px] text-slate-600" data-testid="finding-data-time">数据时间 {finding.dataAsOf}</span>
        </div>
        <p className="mt-2 text-xs text-slate-700">
          {finding.scope} 在窗口 {finding.windowId} 有工单落后。来源 {finding.source}。
        </p>
        <p className="mt-1 text-xs text-slate-600">对照基准：{finding.baseline}</p>
        <p className="mt-1 text-xs text-slate-600">待验证原因：{finding.causeHypothesis}</p>
        <button
          type="button"
          data-testid="finding-follow"
          className="mt-3 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
          onClick={() => onFollow(finding.followUp)}
        >
          带上证据继续追问
        </button>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4" data-testid="finding-suggestion">
      <h3 className="text-sm font-semibold text-slate-900">仅有建议</h3>
      <p className="mt-2 text-xs text-slate-600">{home.suggestion?.text}</p>
      <p className="mt-1 text-[11px] text-slate-500">数据时间 {home.suggestion?.dataAsOf}</p>
    </section>
  );
}
