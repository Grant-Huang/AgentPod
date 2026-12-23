import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../shared/types';
import type { DesktopSummary } from '../shared/desktopTypes';
import type { CollectedSnapshot, ComponentDraft } from '../shared/componentDraft';

export function useComponentDraft(target: string, enabled = true) {
  const [draft, setDraft] = useState<ComponentDraft>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const sync = useCallback(
    async (body?: unknown) => {
      const ticket = ++request.current;
      setBusy(true);
      setError('');
      try {
        const response = await fetch(
          '/api/desktops/component-draft?target=' + encodeURIComponent(target),
          body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {},
        );
        const data = await response.json();
        if (request.current !== ticket) return;
        if (!response.ok) throw Error(data.error || '草稿读取失败');
        setDraft(data);
        return data as ComponentDraft;
      } catch (e) {
        if (request.current === ticket) setError(e instanceof Error ? e.message : '草稿更新失败');
      } finally {
        if (request.current === ticket) setBusy(false);
      }
    },
    [target],
  );
  useEffect(() => {
    if (enabled) void sync();
    return () => {
      request.current++;
    };
  }, [sync, enabled]);
  const current = draft?.target === target ? draft : undefined;
  return {
    draft: current,
    busy,
    error,
    reload: () => sync(),
    change: (delta: { add?: CollectedSnapshot[]; remove?: string[] }) =>
      current && !busy ? sync({ revision: current.revision, base: current.base, ...delta }) : undefined,
  };
}

export function CollectComponents({
  messages,
  sessionId,
  workbookId,
  desktops,
  messageId,
  onDraftChanged,
}: {
  messages: ChatMessage[];
  sessionId: string;
  workbookId?: string;
  desktops: Pick<DesktopSummary, "id" | "name" | "activeVersionId" | "archived">[];
  onDraftChanged?: () => void;
  messageId: string;
}) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        className="mt-2 text-xs text-blue-700 hover:underline"
        onClick={() => setOpen(true)}
      >
        加入工作桌面
      </button>
    );
  return (
    <Picker {...{ messages, sessionId, workbookId, desktops, messageId, onDraftChanged }} close={() => setOpen(false)} />
  );
}

function Picker({
  messages,
  sessionId,
  workbookId,
  desktops,
  messageId,
  onDraftChanged,
  close,
}: Parameters<typeof CollectComponents>[0] & { close: () => void }) {
  const targets = desktops.filter((d) => d.activeVersionId && !d.archived);
  const [target, setTarget] = useState(targets.length === 1 ? targets[0].id : '');
  const { draft, busy, error, reload, change } = useComponentDraft(target);
  const options = messages
    .filter((m) => m.role === 'assistant' && !m.isStreaming)
    .flatMap((m) =>
      (m.surfaces ?? []).flatMap((s) =>
        s.components.map((component, i) => ({
          key: JSON.stringify([m.id, s.surfaceId, i]),
          messageId: m.id,
          component,
        })).filter((o) => o.component.kind !== 'figure'), // 图示不进工作桌面
      ),
    );
  const [selected, setSelected] = useState(() =>
    options.filter((o) => o.messageId === messageId).map((o) => o.key),
  );
  const [object, setObject] = useState('');
  const [windowLabel, setWindow] = useState('');
  const [grain, setGrain] = useState('');
  const [added, setAdded] = useState<string[]>();
  async function save() {
    const updated = await change({
      add: options
        .filter((o) => selected.includes(o.key))
        .map((o) => ({
          messageId: o.messageId,
          component: o.component,
          sessionId,
          workbookId,
          object,
          grain,
          window: windowLabel,
        })),
    });
    if (updated) onDraftChanged?.();
    if (updated)
      setAdded(
        updated.items.filter((item) => !draft?.items.some((i) => i.id === item.id)).map((item) => item.id),
      );
  }
  return (
    <section className="mt-3 rounded-xl border border-slate-200 p-4 text-sm space-y-3 bg-white">
      <div className="flex justify-between">
        <strong>收集会话组件</strong>
        <button onClick={close}>收起</button>
      </div>
      {targets.length > 0 && (
        <select
          aria-label="目标桌面"
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            setAdded(undefined);
          }}
        >
          {targets.length > 1 && <option value="">请选择目标桌面</option>}
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}
      <div className="max-h-48 overflow-auto space-y-1">
        {options.map((o) => (
          <label key={o.key} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selected.includes(o.key)}
              onChange={(e) =>
                setSelected(e.target.checked ? [...selected, o.key] : selected.filter((k) => k !== o.key))
              }
            />
            {o.component.title || '指标组'}
            {o.messageId === messageId ? ' · 本条' : ''}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['对象或筛选', object, setObject],
            ['时间窗口', windowLabel, setWindow],
            ['统计粒度', grain, setGrain],
          ] as const
        ).map(([name, value, set]) => (
          <input
            key={name}
            className="border rounded p-1 w-32"
            aria-label={name}
            placeholder={name}
            value={value}
            maxLength={256}
            onChange={(e) => set(e.target.value)}
          />
        ))}
      </div>
      <p className="text-xs text-slate-500">保存为静态快照，不会自动查询或更改运行桌面。</p>
      <button
        className="rounded-lg bg-blue-700 text-white px-3 py-1.5 disabled:opacity-40"
        disabled={!draft || busy || !selected.length || (targets.length > 0 && !target)}
        onClick={save}
      >
        加入草稿 · {selected.length}
      </button>
      {added && (
        <div role="status">
          {added.length ? '已收进桌面草稿' : '已在草稿中'} · 共 {draft?.items.length} 项
          {added.length > 0 && (
            <button
              disabled={busy}
              className="ml-2 text-blue-700"
              onClick={async () => {
                if (await change({ remove: added })) { setAdded(undefined); onDraftChanged?.(); }
              }}
            >
              撤销
            </button>
          )}
        </div>
      )}
      {error && <button onClick={() => void reload()}>{error} · 重新读取</button>}
    </section>
  );
}

export function DraftList({
  preview,
  state,
  close,
}: {
  preview:()=>void;
  state: ReturnType<typeof useComponentDraft>;
  close: () => void;
}) {
  const { draft, error, busy, change, reload } = state;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-5">
      <section
        role="dialog"
        aria-label="桌面草稿"
        className="bg-white shadow-xl rounded-2xl w-full max-w-lg max-h-[80vh] overflow-auto p-6 space-y-4"
      >
        <div className="flex justify-between">
          <strong>桌面草稿 · {draft?.items.length ?? 0}</strong>
          <button disabled={!draft?.items.length} onClick={preview}>自动布局</button>
          <button onClick={close}>关闭</button>
        </div>
        {draft?.stale && <p>运行版已变更，请移除旧组件并重新确认。</p>}
        {draft?.items.map((item) => (
          <div key={item.id} className="border-t pt-3 text-sm">
            <button
              disabled={busy}
              className="float-right text-blue-700"
              onClick={() => void change({ remove: [item.id] })}
            >
              移除
            </button>
            <strong>{item.title}</strong>
            <p className="text-xs text-slate-500">
              {[item.source, item.object, item.grain, item.window, item.unit].filter(Boolean).join(' · ')}
            </p>
            <p className="text-xs">{item.issue || '静态快照 · 不自动刷新'}</p>
          </div>
        ))}
        {error && <button onClick={() => void reload()}>{error} · 重新读取</button>}
      </section>
    </div>
  );
}
