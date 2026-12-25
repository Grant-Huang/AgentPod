/**
 * 缺口记录页（资产与能力 → 接入管理 → 数据缺口）。
 *
 * 缺口 = 分析时发现外部世界「没有」或「这次读不到」的数据。它们由分析过程里的 record_gap 产生
 * （服务端会核对本轮真的查过 / 真的读不到），这里只能：看、标记状态、导出给运维团队。
 * 没有「新增」入口——手写的缺口没有证据，会稀释优先级信号。
 *
 * 排序按「被它挡住的分析次数」从多到少：次数就是补上它的优先级。
 * 导出只是生成文本放进剪贴板 / 页面里，不会自动发给任何人；标记「已交付」要自己点。
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, ClipboardCopy, Loader2, RotateCcw, X } from 'lucide-react';

type Status = 'open' | 'exported' | 'dismissed';

interface GapOccurrence {
  analysisId: string;
  at: string;
  question: string;
  evidence: { tool: string; worldId: string; outcome: string; code?: string }[];
}
interface Gap {
  id: string;
  kind: 'supply' | 'availability';
  worldId: string | null;
  domainLabel: string | null;
  sourceLabel: string | null;
  need: string;
  closestOperationId: string | null;
  status: Status;
  blockedCount: number;
  occurrences: GapOccurrence[];
  firstSeenAt: string;
  lastSeenAt: string;
}

const KIND_LABEL = { supply: '供给缺口', availability: '可用性缺口' } as const;
const KIND_HINT = { supply: '能力卡片里没有这类数据', availability: '卡片里有，但这次读不到或读回为空' } as const;
const STATUS_LABEL: Record<Status, string> = { open: '待办', exported: '已交付', dismissed: '已忽略' };

async function call<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data as T;
}

export function GapLedgerPanel({ onFeedback }: { onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void }) {
  const [filter, setFilter] = useState<Status | 'all'>('open');
  const [gaps, setGaps] = useState<Gap[] | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [exported, setExported] = useState<{ count: number; markdown: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await call<{ gaps: Gap[] }>('GET', filter === 'all' ? '/api/gaps' : `/api/gaps?status=${filter}`);
      setGaps(r.gaps);
      setFailed(false);
    } catch (e) {
      setGaps(null); // 不留着上一个筛选的旧列表
      setFailed(true);
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '读取缺口失败' });
    }
  }, [filter, onFeedback]);

  useEffect(() => {
    void load();
  }, [load]);

  const setStatus = async (g: Gap, status: Status) => {
    setBusy(true);
    try {
      await call('PATCH', `/api/gaps/${g.id}`, { status });
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setBusy(false);
    }
  };

  /** 生成导出文本（待办）；只生成，不改状态、不发送。 */
  const doExport = async () => {
    setBusy(true);
    try {
      const r = await call<{ count: number; markdown: string }>('GET', '/api/gaps/export');
      setExported(r);
      try {
        await navigator.clipboard.writeText(r.markdown);
        onFeedback({ type: 'ok', text: `已把 ${r.count} 项待办缺口复制到剪贴板（没有发送给任何人）` });
      } catch {
        onFeedback({ type: 'ok', text: `已生成 ${r.count} 项待办缺口的文本，请在下方复制` });
      }
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '导出失败' });
    } finally {
      setBusy(false);
    }
  };

  /** 把导出里的待办全部标记为已交付（人交完之后点）。 */
  const markAllExported = async () => {
    setBusy(true);
    try {
      const open = (await call<{ gaps: Gap[] }>('GET', '/api/gaps?status=open')).gaps;
      for (const g of open) await call('PATCH', `/api/gaps/${g.id}`, { status: 'exported' });
      setExported(null);
      onFeedback({ type: 'ok', text: `已把 ${open.length} 项标记为已交付` });
      await load();
    } catch (e) {
      onFeedback({ type: 'err', text: e instanceof Error ? e.message : '操作失败' });
    } finally {
      setBusy(false);
    }
  };

  const chip = (id: Status | 'all', text: string) => (
    <button
      type="button"
      onClick={() => setFilter(id)}
      className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${filter === id ? 'bg-blue-50 border-blue-200 text-blue-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
    >
      {text}
    </button>
  );

  return (
    <div className="space-y-3" data-testid="gap-ledger">
      <p className="text-xs text-slate-500 leading-relaxed">
        分析时发现外部世界<strong>没有</strong>（供给缺口）或<strong>这次读不到</strong>（可用性缺口）的数据，会记在这里。
        记录要有证据：服务端核对本轮真的查过卡片、或真的读取失败，才会收录。按「被它挡住的分析次数」排序，次数就是优先级。
        这里只能查看、标记状态和导出，不会自动发给任何人。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {chip('open', '待办')}
        {chip('exported', '已交付')}
        {chip('dismissed', '已忽略')}
        {chip('all', '全部')}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => void doExport()}
          disabled={busy}
          data-testid="gap-export"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50"
        >
          <ClipboardCopy className="w-3.5 h-3.5" strokeWidth={1.5} />
          导出待办（复制文本）
        </button>
      </div>

      {exported && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3 space-y-2" data-testid="gap-export-result">
          <div className="text-xs text-slate-700">已生成 {exported.count} 项待办的文本。交给运维团队之后，可以把它们标记为已交付。</div>
          <textarea readOnly value={exported.markdown} rows={8} className="w-full text-[11px] font-mono rounded border border-slate-200 bg-white p-2" />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void markAllExported()}
              disabled={busy || exported.count === 0}
              className="px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50"
            >
              我已交付，标记为已交付
            </button>
            <button type="button" onClick={() => setExported(null)} className="px-2.5 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-md hover:bg-white">
              关闭
            </button>
          </div>
        </div>
      )}

      {!gaps && failed && <div className="text-xs text-slate-500">缺口暂时无法读取，原因见提示。</div>}
      {!gaps && !failed && (
        <div className="text-xs text-slate-400 flex items-center gap-1">
          <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          正在读取…
        </div>
      )}
      {gaps && gaps.length === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500" data-testid="gap-empty">
          {filter === 'open' ? '没有待办缺口。分析时遇到外部世界没有或读不到的数据，会自动记在这里。' : '这里没有记录。'}
        </div>
      )}

      {gaps?.map((g) => (
        <div key={g.id} className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2" data-testid={`gap-${g.id}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="text-sm font-medium text-slate-800 break-words">{g.need}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span title={KIND_HINT[g.kind]} className={`px-1.5 py-0.5 rounded border ${g.kind === 'supply' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                  {KIND_LABEL[g.kind]}
                </span>
                <span className="px-1.5 py-0.5 rounded border bg-slate-50 text-slate-600 border-slate-200">{STATUS_LABEL[g.status]}</span>
                <span className="text-slate-500">
                  {g.worldId ? `${g.domainLabel ?? g.worldId}${g.sourceLabel ? ` → ${g.sourceLabel}` : ''}` : '没有任何已连接的世界覆盖'}
                </span>
                {g.closestOperationId && <span className="font-mono text-slate-400">最接近：{g.closestOperationId}</span>}
              </div>
            </div>
            <div className="shrink-0 text-right" title="被它挡住的分析次数">
              <div className="text-lg font-semibold text-slate-800 leading-none" data-testid={`gap-count-${g.id}`}>{g.blockedCount}</div>
              <div className="text-[11px] text-slate-400">次分析</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setExpanded((e) => ({ ...e, [g.id]: !e[g.id] }))} className="text-[11px] text-blue-600 hover:underline">
              {expanded[g.id] ? '收起证据' : '查看问题与证据'}
            </button>
            <div className="flex-1" />
            {g.status === 'open' ? (
              <>
                <button type="button" disabled={busy} onClick={() => void setStatus(g, 'exported')} className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900">
                  <Check className="w-3 h-3" strokeWidth={1.5} />
                  标记已交付
                </button>
                <button type="button" disabled={busy} onClick={() => void setStatus(g, 'dismissed')} className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900">
                  <X className="w-3 h-3" strokeWidth={1.5} />
                  忽略
                </button>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => void setStatus(g, 'open')} className="inline-flex items-center gap-1 text-[11px] text-slate-600 hover:text-slate-900">
                <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                重新打开
              </button>
            )}
          </div>

          {expanded[g.id] && (
            <div className="rounded-md bg-slate-50 border border-slate-100 p-2.5 space-y-2 text-[11px] text-slate-600" data-testid={`gap-detail-${g.id}`}>
              <div className="text-slate-400">
                首次 {g.firstSeenAt.slice(0, 10)}，最近 {g.lastSeenAt.slice(0, 10)}。下面是最近 {Math.min(5, g.occurrences.length)} 次被它挡住的问题：
              </div>
              {g.occurrences.slice(-5).reverse().map((o) => (
                <div key={o.analysisId} className="space-y-0.5">
                  <div className="text-slate-700">「{o.question}」</div>
                  <div className="text-slate-400">
                    {o.at.slice(0, 16).replace('T', ' ')} · 当时的读取：
                    {o.evidence.length === 0 ? '无' : o.evidence.map((e) => `${e.tool}${e.worldId ? `(${e.worldId})` : ''}→${e.code ?? e.outcome}`).join('、')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
