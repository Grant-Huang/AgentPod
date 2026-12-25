import { useEffect, useMemo, useState } from 'react';
import {
  analysisStatusLabel,
  filterAnalysisCatalog,
  type AnalysisCatalogItem,
  type AnalysisStatus,
} from '../shared/analysisCatalog';
import { pickSuggestions } from '../shared/desktopSuggestions';
import { useDesktopSuggestions } from '../app/useDesktopSuggestions';
import { DesktopSuggestionPicker, type SuggestionPick } from './DesktopSuggestionPicker';
import { ShiftAttainmentRunner } from './ShiftAttainmentRunner';
import type { GatewaySettings } from '../shared/types';

export function AnalysisCatalogPanel({
  onStartAnalysis,
  onStartSuggestion,
  onPostToChat,
  settings,
}: {
  onStartAnalysis: (draft: string) => void;
  /** 选中一条按已接入数据核对过的建议，做成工作桌面 */
  onStartSuggestion: (text: string, pick: SuggestionPick) => void;
  /** 班次达成的叙述写入当前会话 */
  onPostToChat?: (markdown: string) => void;
  settings?: GatewaySettings;
}) {
  const [items, setItems] = useState<AnalysisCatalogItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [domain, setDomain] = useState('all');
  const [showRest, setShowRest] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch('/api/analyses')
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || '分析目录读取失败');
        if (!cancelled) setItems(Array.isArray(body.items) ? body.items : []);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '分析目录读取失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 与设计会话首屏同一份清单：随已接入的来源变化，每条都用真实数据试读过
  const suggestions = useDesktopSuggestions();
  const domains = useMemo(() => {
    const fromSources = typeof suggestions === 'string' ? [] : suggestions.ready.flatMap((s) => s.domain ?? []);
    return ['all', ...new Set([...items.map((item) => item.domain), ...fromSources])];
  }, [items, suggestions]);
  const available = filterAnalysisCatalog(items, { text, domain, status: 'available' });
  const rest = filterAnalysisCatalog(items, { text, domain, status: 'all' }).filter((item) => item.status !== 'available');

  const renderItem = (item: AnalysisCatalogItem) => (
    <article key={item.id} className="rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid={`analysis-${item.id}`} data-status={item.status}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">{item.title}</h3>
          <p className="mt-1 text-xs text-slate-600">{item.question}</p>
          <p className="mt-1 text-[11px] text-slate-500">{item.reason}</p>
        </div>
        <span className="shrink-0 text-[11px] font-medium text-slate-600">{analysisStatusLabel(item.status as AnalysisStatus)}</span>
      </div>
      {/* 班次达成由服务端直接读取并给出结构化结论，不经过会话草稿 */}
      {item.id === 'shift-attainment' && item.status === 'available' && (
        <ShiftAttainmentRunner settings={settings} onPostToChat={onPostToChat} />
      )}
      {item.id !== 'shift-attainment' && (item.status === 'available' || item.status === 'partial') && (
        <button
          type="button"
          className="mt-3 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
          data-testid={`start-analysis-${item.id}`}
          onClick={() => onStartAnalysis(item.draft)}
        >
          {item.draft.includes('仅可读快照') ? '读取快照' : '开始分析'}
        </button>
      )}
    </article>
  );

  return (
    <section className="space-y-3" data-testid="analysis-catalog">
      <div className="flex flex-wrap gap-2">
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="按业务问题搜索"
          aria-label="搜索可做的分析"
          className="min-w-[180px] flex-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs"
        />
        <select
          value={domain}
          onChange={(event) => setDomain(event.target.value)}
          aria-label="按业务域筛选"
          className="rounded-md border border-slate-200 px-2 py-1.5 text-xs"
        >
          {domains.map((item) => (
            <option key={item} value={item}>{item === 'all' ? '全部业务域' : item}</option>
          ))}
        </select>
      </div>
      <section className="space-y-2 rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid="analysis-suggestions">
        <h3 className="text-sm font-semibold text-slate-900">可以做成工作桌面</h3>
        <DesktopSuggestionPicker data={suggestions} text={text} domain={domain} onStart={onStartSuggestion} />
        {typeof suggestions !== 'string' && pickSuggestions(suggestions, { text, domain }).total === 0 && (
          <p className="text-xs text-slate-500">
            {text.trim() || domain !== 'all' ? '没有符合筛选条件的可用分析。' : '已接入的数据还不能做成工作桌面。接入业务系统后，这里会列出能做的分析。'}
          </p>
        )}
      </section>
      <h3 className="text-sm font-semibold text-slate-900">直接在会话里分析</h3>
      {loading && <p className="text-xs text-slate-500">正在读取当前可做的分析</p>}
      {error && <p className="text-xs text-red-600">{error}</p>}
      {!loading && !error && available.length === 0 && (
        <p className="text-xs text-slate-500" data-testid="analysis-empty">当前没有已验证可用的分析。普通会话仍可继续。</p>
      )}
      <div className="space-y-2">{available.map(renderItem)}</div>
      {rest.length > 0 && (
        <div>
          <button type="button" className="text-xs text-slate-600 underline" onClick={() => setShowRest((value) => !value)}>
            {showRest ? '收起未就绪的分析' : `查看未就绪的分析（${rest.length}）`}
          </button>
          {showRest && <div className="mt-2 space-y-2">{rest.map(renderItem)}</div>}
        </div>
      )}
    </section>
  );
}
