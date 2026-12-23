/**
 * 会议词典管理面板（设置中心 →「记忆与词典 → 会议词典」）。
 *
 * 核心规则（界面里也明说）：
 *  - 只有「已确认」的词条会参与转写标注；「待确认」的永远不参与，所以确认是把词放行的唯一入口；
 *  - 疑似 ASR 谐音必须填写标准写法才能确认，存疑词会自动变成该标准写法的别名；
 *  - 同一个别名不能同时指向两个标准写法，冲突时服务端拒绝，错误原样展示。
 * 数据全部来自 /api/meeting/glossary*，校验与冲突判断都在服务端，这里只负责展示与操作。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { GlossaryEntry, GlossaryKind, GlossaryStoreData } from '../shared/meeting';

interface GlossaryPanelProps {
  onFeedback: (fb: { type: 'ok' | 'err'; text: string } | null) => void;
}

const KIND_LABELS: Record<GlossaryKind, string> = {
  system: '系统/简称',
  department: '部门',
  line: '产线',
  term: '术语',
  asr_homophone: '疑似谐音',
  other: '其他',
};
const KINDS = Object.keys(KIND_LABELS) as GlossaryKind[];

/** 别名输入：支持逗号、顿号、分号、换行分隔 */
const parseAliases = (raw: string): string[] =>
  [...new Set(raw.split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean))];

async function call<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
  return data as T;
}

type ScopeId = 'global' | string;

export function GlossaryPanel({ onFeedback }: GlossaryPanelProps) {
  const [store, setStore] = useState<GlossaryStoreData | null>(null);
  const [warnings, setWarnings] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [scope, setScope] = useState<ScopeId>('global');
  const [view, setView] = useState<'pending' | 'confirmed'>('pending');
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | GlossaryKind>('all');

  // 新增词条
  const [showAdd, setShowAdd] = useState(false);
  const [addTerm, setAddTerm] = useState('');
  const [addAliases, setAddAliases] = useState('');
  const [addKind, setAddKind] = useState<GlossaryKind>('term');
  const [addNote, setAddNote] = useState('');

  // 行内操作：同一时刻只展开一个
  const [editing, setEditing] = useState<{ id: string; term: string; aliases: string; kind: GlossaryKind; note: string } | null>(null);
  const [confirming, setConfirming] = useState<{ id: string; term: string } | null>(null);
  const [moving, setMoving] = useState<{ id: string; to: ScopeId } | null>(null);
  const [deletingEntryId, setDeletingEntryId] = useState<string | null>(null);
  const [confirmDeleteCustomer, setConfirmDeleteCustomer] = useState(false);

  // 客户词表的新建/重命名
  const [customerForm, setCustomerForm] = useState<{ mode: 'create' | 'rename'; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await call<{ glossary: GlossaryStoreData; warnings: Record<string, string[]> }>('GET', '/api/meeting/glossary');
      setStore(data.glossary);
      setWarnings(data.warnings || {});
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '词典加载失败' });
    } finally {
      setLoading(false);
    }
  }, [onFeedback]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 统一包装：成功后刷新并提示，失败原样展示服务端错误 */
  const act = async (fn: () => Promise<unknown>, okText: string) => {
    setBusy(true);
    try {
      await fn();
      onFeedback({ type: 'ok', text: okText });
      await load();
      return true;
    } catch (err) {
      onFeedback({ type: 'err', text: err instanceof Error ? err.message : '操作失败' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const customers = useMemo(
    () => Object.entries(store?.customers || {}).map(([id, c]) => ({ id, name: c.name, count: c.entries.length })),
    [store]
  );

  // 当前客户被删除后，回到全局
  useEffect(() => {
    if (scope !== 'global' && store && !store.customers[scope]) {
      setScope('global');
      setConfirmDeleteCustomer(false);
    }
  }, [scope, store]);

  const scopeEntries: GlossaryEntry[] = useMemo(() => {
    if (!store) return [];
    return scope === 'global' ? store.global.entries : store.customers[scope]?.entries || [];
  }, [store, scope]);

  const pendingCount = scopeEntries.filter((e) => e.status === 'pending').length;
  const confirmedCount = scopeEntries.length - pendingCount;
  const otherPending = useMemo(() => {
    if (!store) return 0;
    const all = [...store.global.entries, ...Object.values(store.customers).flatMap((c) => c.entries)];
    return all.filter((e) => e.status === 'pending').length - pendingCount;
  }, [store, pendingCount]);

  const visible = scopeEntries
    .filter((e) => e.status === view)
    .filter((e) => kindFilter === 'all' || e.kind === kindFilter)
    .filter((e) => {
      const q = query.trim().toLowerCase();
      return !q || e.term.toLowerCase().includes(q) || e.aliases.some((a) => a.toLowerCase().includes(q));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const customerQuery = scope === 'global' ? undefined : scope;
  const scopeName = scope === 'global' ? '全局词表' : store?.customers[scope]?.name || '';

  const submitAdd = async () => {
    const ok = await act(
      () =>
        call('POST', '/api/meeting/glossary/entries', {
          customerId: customerQuery,
          term: addTerm,
          aliases: parseAliases(addAliases),
          kind: addKind,
          note: addNote,
          status: 'confirmed',
        }),
      `已添加到${scopeName}（已确认）`
    );
    if (ok) {
      setAddTerm('');
      setAddAliases('');
      setAddNote('');
    }
  };

  if (loading) return <div className="text-xs text-slate-500 py-8 text-center">加载词典中…</div>;
  // 读取失败时不显示空词表，免得被误认为词条都没了
  if (!store) return <div className="text-xs text-slate-500 py-8 text-center">词典暂时无法读取，原因见提示。</div>;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-900 leading-relaxed">
        会议词典用于给转写里的 ASR 谐音、系统简称加上 <code className="font-mono">⟦原词→标准词⟧</code> 标注（只标注，不替换原文）。
        <strong>只有「已确认」的词条参与标注，「待确认」的永远不参与</strong>——纪要流水线发现的存疑词会先进待确认区，由您确认后才生效。
      </div>

      {/* 词表选择 */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
            setEditing(null);
            setConfirming(null);
            setMoving(null);
            setDeletingEntryId(null);
            setConfirmDeleteCustomer(false);
          }}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
        >
          <option value="global">全局词表（{store?.global.entries.length ?? 0}）</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              客户：{c.name}（{c.count}）
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setConfirmDeleteCustomer(false);
            setCustomerForm({ mode: 'create', name: '' });
          }}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap"
        >
          <Plus className="w-3 h-3" strokeWidth={1.5} />
          新建客户词表
        </button>
        {scope !== 'global' && (
          <>
            <button
              type="button"
              onClick={() => {
                setConfirmDeleteCustomer(false);
                setCustomerForm({ mode: 'rename', name: scopeName });
              }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              重命名
            </button>
            {!confirmDeleteCustomer ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (scopeEntries.length === 0) {
                    void act(
                      () => call('DELETE', `/api/meeting/glossary/customers/${scope}?force=false`),
                      `已删除客户词表「${scopeName}」`
                    );
                  } else {
                    setConfirmDeleteCustomer(true);
                  }
                }}
                className="rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs text-red-700 hover:bg-red-50 whitespace-nowrap"
              >
                删除该词表
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-xs text-red-800">
                <span>含 {scopeEntries.length} 条词条，一并删除？</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    const ok = await act(
                      () => call('DELETE', `/api/meeting/glossary/customers/${scope}?force=true`),
                      `已删除客户词表「${scopeName}」`
                    );
                    if (ok) setConfirmDeleteCustomer(false);
                  }}
                  className="rounded bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-700"
                >
                  确认删除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteCustomer(false)}
                  className="text-[11px] text-slate-600 hover:text-slate-900"
                >
                  取消
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {customerForm && (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            value={customerForm.name}
            onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })}
            placeholder="客户名称"
            className="w-56 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={busy || !customerForm.name.trim()}
            onClick={async () => {
              const form = customerForm;
              const ok = await act(
                async () => {
                  if (form.mode === 'create') {
                    const r = await call<{ customer: { id: string } }>('POST', '/api/meeting/glossary/customers', { name: form.name });
                    setScope(r.customer.id);
                  } else {
                    await call('PATCH', `/api/meeting/glossary/customers/${scope}`, { name: form.name });
                  }
                },
                form.mode === 'create' ? '已新建客户词表' : '已重命名'
              );
              if (ok) setCustomerForm(null);
            }}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs text-white disabled:opacity-50"
          >
            {customerForm.mode === 'create' ? '创建' : '保存'}
          </button>
          <button type="button" onClick={() => setCustomerForm(null)} className="text-xs text-slate-500 hover:text-slate-800">
            取消
          </button>
        </div>
      )}

      {/* 待确认 / 已确认 */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200">
        {(['pending', 'confirmed'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={`px-3 py-2 text-xs font-medium border-b-2 whitespace-nowrap ${view === v ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
          >
            {v === 'pending' ? '待确认' : '已确认'}
            <span className="ml-1 tabular-nums text-slate-400">({v === 'pending' ? pendingCount : confirmedCount})</span>
          </button>
        ))}
        {otherPending > 0 && <span className="text-[11px] text-amber-700">其他词表还有 {otherPending} 条待确认</span>}
        <div className="ml-auto flex items-center gap-2 pb-1">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标准写法或别名" className="w-44 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs" />
          <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as 'all' | GlossaryKind)} className="rounded-md border border-slate-300 bg-white px-1.5 py-1 text-xs">
            <option value="all">全部类别</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 新增 */}
      <div>
        <button type="button" onClick={() => setShowAdd((v) => !v)} className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline">
          <Plus className="w-3 h-3" strokeWidth={1.5} />
          {showAdd ? '收起' : `向「${scopeName}」新增已确认词条`}
        </button>
        {showAdd && (
          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <input value={addTerm} onChange={(e) => setAddTerm(e.target.value)} placeholder="标准写法，如 MES" className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
            <select value={addKind} onChange={(e) => setAddKind(e.target.value as GlossaryKind)} className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
              {KINDS.filter((k) => k !== 'asr_homophone').map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <input value={addAliases} onChange={(e) => setAddAliases(e.target.value)} placeholder="别名/ASR 谐音，用顿号或逗号分隔，如 慢死、慢斯" className="sm:col-span-2 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
            <input value={addNote} onChange={(e) => setAddNote(e.target.value)} placeholder="备注（可选）" className="sm:col-span-2 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
            <div className="sm:col-span-2 flex justify-end">
              <button type="button" disabled={busy || !addTerm.trim()} onClick={() => void submitAdd()} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                添加
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 列表 */}
      {visible.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white py-8 text-center text-xs text-slate-500">
          {view === 'pending'
            ? '没有待确认的词条。整理会议纪要时发现的存疑词和新术语会出现在这里。'
            : scopeEntries.length === 0
              ? '这个词表还是空的，可以在上方新增，或在纪要流水线发现存疑词后从「待确认」里确认。'
              : '没有符合筛选条件的词条。'}
        </div>
      ) : (
        <ul className="space-y-2">
          {visible.map((e) => {
            const isEditing = editing?.id === e.id;
            const isConfirming = confirming?.id === e.id;
            const isMoving = moving?.id === e.id;
            const isConfirmingDelete = deletingEntryId === e.id;
            const warns = warnings[e.id] || [];
            const needsStandard = e.status === 'pending' && e.kind === 'asr_homophone';
            return (
              <li key={e.id} className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-2">
                {isEditing ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input value={editing.term} onChange={(ev) => setEditing({ ...editing, term: ev.target.value })} className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <select value={editing.kind} onChange={(ev) => setEditing({ ...editing, kind: ev.target.value as GlossaryKind })} className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs">
                      {KINDS.map((k) => (
                        <option key={k} value={k}>
                          {KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                    <input value={editing.aliases} onChange={(ev) => setEditing({ ...editing, aliases: ev.target.value })} placeholder="别名，顿号或逗号分隔" className="sm:col-span-2 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <input value={editing.note} onChange={(ev) => setEditing({ ...editing, note: ev.target.value })} placeholder="备注" className="sm:col-span-2 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs" />
                    <div className="sm:col-span-2 flex justify-end gap-2">
                      <button type="button" onClick={() => setEditing(null)} className="text-xs text-slate-500 hover:text-slate-800">
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={busy || !editing.term.trim()}
                        onClick={async () => {
                          const ed = editing;
                          const ok = await act(
                            () => call('PATCH', `/api/meeting/glossary/entries/${ed.id}`, { term: ed.term, aliases: parseAliases(ed.aliases), kind: ed.kind, note: ed.note }),
                            '已保存'
                          );
                          if (ok) setEditing(null);
                        }}
                        className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 break-all">{e.term}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs text-slate-500">{KIND_LABELS[e.kind]}</span>
                        {e.status === 'pending' && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="text-xs font-medium text-amber-700">待确认</span>
                          </>
                        )}
                      </div>
                      {e.aliases.length > 0 && (
                        <div className="text-[11px] text-slate-600">
                          <span className="text-slate-400">别名 / 谐音：</span>
                          <span className="font-mono text-slate-700">{e.aliases.join(' · ')}</span>
                        </div>
                      )}
                      {e.note && <div className="text-[11px] text-slate-500">{e.note}</div>}
                      {e.source && (e.source.meeting || e.source.quote) && (
                        <div className="text-[11px] text-slate-500">
                          出处：{e.source.meeting || '未知会议'}
                          {e.source.quote ? <span className="text-slate-700">「{e.source.quote}」</span> : null}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {e.status === 'pending' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setDeletingEntryId(null);
                            if (needsStandard) setConfirming(isConfirming ? null : { id: e.id, term: '' });
                            else void act(() => call('POST', `/api/meeting/glossary/entries/${e.id}/confirm`, {}), `已确认「${e.term}」，之后的转写会按它标注`);
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Check className="w-3 h-3" strokeWidth={1.5} />
                          确认
                        </button>
                      )}
                      <button
                        type="button"
                        title="编辑"
                        onClick={() => {
                          setDeletingEntryId(null);
                          setEditing({ id: e.id, term: e.term, aliases: e.aliases.join('、'), kind: e.kind, note: e.note || '' });
                        }}
                        className="rounded p-1.5 text-slate-500 hover:bg-slate-100"
                      >
                        <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        title="移到其他词表"
                        onClick={() => {
                          setDeletingEntryId(null);
                          setMoving(isMoving ? null : { id: e.id, to: scope === 'global' ? customers[0]?.id ?? 'global' : 'global' });
                        }}
                        className="rounded p-1.5 text-slate-500 hover:bg-slate-100"
                      >
                        <ArrowRightLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                      {!isConfirmingDelete ? (
                        <button
                          type="button"
                          title="删除"
                          disabled={busy}
                          onClick={() => setDeletingEntryId(e.id)}
                          className="rounded p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[11px]">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const ok = await act(() => call('DELETE', `/api/meeting/glossary/entries/${e.id}`), '已删除');
                              if (ok) setDeletingEntryId(null);
                            }}
                            className="font-medium text-red-700 hover:underline whitespace-nowrap"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingEntryId(null)}
                            className="text-slate-500 hover:text-slate-800 whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {isConfirming && confirming && (
                  <div className="flex flex-wrap items-center gap-2 rounded-md bg-emerald-50 p-2">
                    <span className="text-[11px] text-emerald-900">「{e.term}」对应的标准写法：</span>
                    <input autoFocus value={confirming.term} onChange={(ev) => setConfirming({ ...confirming, term: ev.target.value })} placeholder="如 MES" className="w-40 rounded-md border border-emerald-300 bg-white px-2 py-1 text-xs" />
                    <button
                      type="button"
                      disabled={busy || !confirming.term.trim()}
                      onClick={async () => {
                        const c = confirming;
                        const ok = await act(() => call('POST', `/api/meeting/glossary/entries/${c.id}/confirm`, { term: c.term }), `已确认：「${e.term}」→「${c.term.trim()}」`);
                        if (ok) setConfirming(null);
                      }}
                      className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white disabled:opacity-50"
                    >
                      确认并生效
                    </button>
                    <button type="button" onClick={() => setConfirming(null)} className="text-xs text-slate-500">
                      <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                    </button>
                  </div>
                )}

                {isMoving && moving && (
                  <div className="flex flex-wrap items-center gap-2 rounded-md bg-slate-50 p-2">
                    <span className="text-[11px] text-slate-600">移到：</span>
                    <select value={moving.to} onChange={(ev) => setMoving({ ...moving, to: ev.target.value })} className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs">
                      {scope !== 'global' && <option value="global">全局词表</option>}
                      {customers
                        .filter((c) => c.id !== scope)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            客户：{c.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || moving.to === scope}
                      onClick={async () => {
                        const m = moving;
                        const ok = await act(() => call('POST', `/api/meeting/glossary/entries/${m.id}/move`, { customerId: m.to === 'global' ? '' : m.to }), '已移动');
                        if (ok) setMoving(null);
                      }}
                      className="rounded-md bg-blue-600 px-2.5 py-1 text-xs text-white disabled:opacity-50"
                    >
                      移动
                    </button>
                    {customers.length === 0 && scope === 'global' && <span className="text-[11px] text-slate-500">还没有客户词表，请先新建。</span>}
                  </div>
                )}

                {warns.length > 0 && (
                  <ul className="space-y-0.5">
                    {warns.map((w) => (
                      <li key={w} className="flex items-start gap-1 text-[11px] text-amber-800">
                        <AlertTriangle className="mt-0.5 w-3 h-3 shrink-0" strokeWidth={1.5} />
                        <span>{w}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
