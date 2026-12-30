import { useEffect, useMemo, useState } from 'react';
import {
  analysisStatusLabel,
  filterAnalysisCatalog,
  type AnalysisCatalogItem,
  type AnalysisStatus,
} from '../shared/analysisCatalog';
import { pickSuggestions, type DesktopProposals } from '../shared/desktopSuggestions';
import { useDesktopSuggestions } from '../app/useDesktopSuggestions';
import { DesktopSuggestionPicker, type SuggestionPick } from './DesktopSuggestionPicker';
import { FmeaCheckPanel } from './FmeaCheckPanel';
import { ShiftAttainmentRunner } from './ShiftAttainmentRunner';
import type { GatewaySettings } from '../shared/types';

export function AnalysisCatalogPanel({
  onStartAnalysis,
  onStartSuggestion,
  onPropose,
  onPostToChat,
  settings,
}: {
  onStartAnalysis: (draft: string) => void;
  /** 选中一条按已接入数据核对过的建议，做成工作桌面 */
  onStartSuggestion: (text: string, pick: SuggestionPick) => void;
  /** 让模型补充预设主题之外的分析，服务端逐条试读后返回 */
  onPropose: () => Promise<DesktopProposals>;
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
  const loaded = useDesktopSuggestions();
  // 刚生成的提议直接并入清单；服务端也已缓存，重新打开时由清单接口带回
  const [fresh, setFresh] = useState<DesktopProposals | null>(null);
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState<string | null>(null);
  const suggestions = useMemo(
    () => (typeof loaded === 'string' || !fresh ? loaded : { ...loaded, proposals: fresh }),
    [loaded, fresh],
  );
  const proposals = typeof suggestions === 'string' ? undefined : suggestions.proposals;
  const propose = async () => {
    setProposing(true);
    setProposeError(null);
    try {
      setFresh(await onPropose());
    } catch (reason) {
      setProposeError(reason instanceof Error ? reason.message : 'AI 提议失败，请稍后再试');
    } finally {
      setProposing(false);
    }
  };
  const domains = useMemo(() => {
    const fromSources = typeof suggestions === 'string' ? [] : [...suggestions.ready, ...(suggestions.proposals?.items ?? [])].flatMap((s) => s.domain ?? []);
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
        {typeof suggestions !== 'string' && (
          <div className="space-y-1 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={proposing} onClick={() => void propose()} data-testid="propose-analyses"
                className="h-7 rounded-md border border-slate-200 bg-white px-3 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                {proposals ? '重新让 AI 提议' : '让 AI 再想几项'}
              </button>
              <span role="status">
                {proposing
                  ? '正在根据接口说明提出分析并逐条试读，可能要几分钟，本地模型更久。可以先离开，完成后重新打开这里就能看到。'
                  : proposals
                    ? `上次生成于 ${new Date(proposals.generatedAt).toLocaleString('zh-CN')}，${proposals.items.length} 项通过试读`
                    : '用桌面设计模型，只发送接口说明，不发送业务数据；会消耗 Token。'}
              </span>
            </div>
            {proposeError && <p className="text-red-600">{proposeError}</p>}
            {!proposing && proposals && proposals.rejected.length > 0 && (
              <details>
                <summary className="cursor-pointer">没通过核验、未列出的 {proposals.rejected.length} 项</summary>
                <ul className="mt-1 space-y-0.5 pl-4">
                  {proposals.rejected.map((r) => <li key={r.label}>{r.label}：{r.reason}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>
      <FmeaCheckPanel />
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
