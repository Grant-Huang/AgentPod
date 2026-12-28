import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Code2,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  DESKTOP_CATEGORY_LABELS,
  type DesktopSummary,
  type OperationsDesktop,
} from '../shared/desktopTypes';
import { HeaderToast } from './HeaderToast';

interface DesktopArchiveModalProps {
  onRestore: (desktopId: string, openAfterRestore: boolean) => Promise<void>;
  onDeletePermanent: (desktopId: string) => Promise<void>;
  onClose: () => void;
}

function formatArchivedTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function DesktopArchiveModal({
  onRestore,
  onDeletePermanent,
  onClose,
}: DesktopArchiveModalProps) {
  const [items, setItems] = useState<DesktopSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [inspectDesktop, setInspectDesktop] = useState<OperationsDesktop | null>(null);
  const [inspectLoadingId, setInspectLoadingId] = useState<string | null>(null);

  const loadArchived = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/desktops/archived');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '加载历史桌面库失败');
      setItems(Array.isArray(data.desktops) ? (data.desktops as DesktopSummary[]) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载历史桌面库失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadArchived();
  }, [loadArchived]);

  const handleToggleInspect = async (id: string) => {
    if (inspectDesktop?.id === id) {
      setInspectDesktop(null);
      return;
    }
    setInspectLoadingId(id);
    try {
      const res = await fetch(`/api/desktops/${encodeURIComponent(id)}`);
      const data = await res.json();
      if (res.ok && data.desktop) {
        setInspectDesktop(data.desktop as OperationsDesktop);
      }
    } finally {
      setInspectLoadingId(null);
    }
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await onRestore(id, true);
      setItems((prev) => prev.filter((d) => d.id !== id));
      if (inspectDesktop?.id === id) setInspectDesktop(null);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '恢复桌面失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await onDeletePermanent(id);
      setItems((prev) => prev.filter((d) => d.id !== id));
      setConfirmDeleteId(null);
      if (inspectDesktop?.id === id) setInspectDesktop(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '彻底删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const q = query.trim().toLowerCase();
  const filtered = items.filter(
    (d) =>
      !q ||
      d.name.toLowerCase().includes(q) ||
      d.description.toLowerCase().includes(q) ||
      d.worldIds.some((w) => w.toLowerCase().includes(q)),
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="个人历史桌面库"
    >
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden flex flex-col max-h-[84vh]">
        {/* Header */}
        <div className="relative shrink-0 px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <HeaderToast
            message={error ? { type: 'err', text: error } : null}
            onClose={() => setError(null)}
            testId="archive-header-toast"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-slate-700 shrink-0" strokeWidth={1.75} />
              <h2 className="text-sm font-semibold text-slate-900">个人历史桌面库</h2>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500">
              仅自己可见 · 归档桌面平时不在工作区清单中显示，需要时可随时捞回使用
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 shrink-0"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search */}
        <div className="shrink-0 px-5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3">
          <div className="flex-1 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 h-8 focus-within:border-blue-500">
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索已归档桌面名称、描述或绑定的 World…"
              className="flex-1 min-w-0 bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} className="text-slate-400 hover:text-slate-700">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <span className="text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
            共 {items.length} 个归档
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-200/80">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              <span>正在读取历史桌面库…</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-1.5">
              <div className="text-xs font-medium text-slate-600">
                {q ? '没有匹配的归档桌面' : '历史桌面库为空'}
              </div>
              <p className="text-[11px] text-slate-400">
                {q
                  ? '请尝试更换关键词检索。'
                  : '当你把桌面归档，或在更新已有桌面时选择「归档旧桌面」后，它们会集中存放在这里。'}
              </p>
            </div>
          ) : (
            filtered.map((d) => {
              const isInspecting = inspectDesktop?.id === d.id;
              const inspectVer =
                isInspecting && inspectDesktop
                  ? inspectDesktop.versions.find((v) => v.id === inspectDesktop.activeVersionId) ??
                    inspectDesktop.versions[0] ??
                    null
                  : null;
              const confirming = confirmDeleteId === d.id;
              const busy = busyId === d.id;

              return (
                <div key={d.id} className="px-5 py-3.5 hover:bg-slate-50/60 transition-colors">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-sm font-semibold text-slate-900 truncate">{d.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 tabular-nums">
                        <span>{DESKTOP_CATEGORY_LABELS[d.category]}</span>
                        {d.worldIds.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{d.worldIds.join(', ')}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{d.hasWriteOps ? '含写入操作' : '只读看板'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{d.archiveReason === 'replaced' ? '更新前归档' : '手动归档'}</span>
                        {d.archivedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">归档于 {formatArchivedTime(d.archivedAt)}</span>
                          </>
                        )}
                      </div>
                      {d.description && (
                        <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">{d.description}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleInspect(d.id)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs whitespace-nowrap transition-colors ${
                          isInspecting
                            ? 'border-slate-400 bg-slate-100 text-slate-900'
                            : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                        }`}
                      >
                        {inspectLoadingId === d.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Code2 className="w-3.5 h-3.5" />
                        )}
                        <span>{isInspecting ? '收起详情' : '查看详情'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRestore(d.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                        <span>捞回工作区</span>
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (!confirming) {
                            setConfirmDeleteId(d.id);
                            return;
                          }
                          void handleDelete(d.id);
                        }}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs whitespace-nowrap transition-colors ${
                          confirming
                            ? 'border-red-500 bg-red-600 text-white font-medium'
                            : 'border-slate-200 bg-white text-slate-500 hover:text-red-700 hover:border-red-300'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{confirming ? '确认彻底删除' : '删除'}</span>
                      </button>
                    </div>
                  </div>

                  {isInspecting && inspectVer && (
                    <div className="mt-3 pt-3 border-t border-slate-200/80 space-y-2 text-[11px]">
                      {inspectVer.prompt && (
                        <div className="text-slate-600">
                          <span className="font-medium text-slate-800">当时需求：</span>
                          <span>{inspectVer.prompt}</span>
                        </div>
                      )}
                      <div>
                        <div className="font-medium text-slate-800 mb-1">Manifest 权限绑定</div>
                        <pre className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] overflow-x-auto max-h-40">
                          {JSON.stringify(inspectVer.manifest, null, 2)}
                        </pre>
                      </div>
                      <div>
                        <div className="font-medium text-slate-800 mb-1">声明式布局清单</div>
                        <pre className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] overflow-x-auto max-h-52">
                          {JSON.stringify(
                            {
                              blocks: inspectVer.manifest.blocks ?? [],
                              intents: inspectVer.manifest.intents,
                              acceptsParams: inspectVer.manifest.acceptsParams,
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
