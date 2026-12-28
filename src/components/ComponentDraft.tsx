import { createPortal } from 'react-dom';
import {
  factoryWindows,
  type FactoryWindow,
  HOME_ID,
  workspaceCapabilities as can,
} from '../shared/componentDraft';
import { A2UIComponentGroup } from './A2UISurfaceRenderer';

import { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../shared/types';
import type { DesktopSummary } from '../shared/desktopTypes';
import type { CollectedSnapshot, ComponentDraft } from '../shared/componentDraft';
import type { VerifiedComponentSeed } from '../shared/desktopEligibility';

export function useComponentDraft(target: string, enabled = true, runtime = false, version?: string) {
  const [draft, setDraft] = useState<ComponentDraft>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const current = draft?.target === target && (!version || draft.base === version) ? draft : undefined;
  const dynamic = !!version || !!current?.items.some((i) => i.binding);
  const [paused, setPaused] = useState(false);
  useEffect(() => setPaused(false), [target]);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  const sync = useCallback(
    async (body?: unknown) => {
      const ticket = ++request.current;
      setBusy(true);
      try {
        const response = await fetch(
          '/api/desktops/component-draft?target=' + encodeURIComponent(target),
          body
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(version ? { refresh: true, version } : body),
              }
            : {}
        );
        const data = await response.json();
        if (request.current !== ticket) return;
        if (!response.ok) throw Error(data.error || '草稿读取失败');
        setError('');
        setDraft(data);
        return data as ComponentDraft;
      } catch (e) {
        if (request.current === ticket) setError(e instanceof Error ? e.message : '草稿更新失败');
      } finally {
        if (request.current === ticket) setBusy(false);
      }
    },
    [target, version]
  );
  useEffect(() => {
    if (enabled && !(version && document.hidden))
      void sync(runtime && !document.hidden ? { refresh: true } : undefined);
    return () => {
      request.current++;
    };
  }, [sync, enabled, runtime, version]);
  useEffect(() => {
    if (!enabled || !runtime || !dynamic || paused || !visible || busy || current?.stale) return;
    const timer = setTimeout(() => void sync({ refresh: true }), 60000);
    return () => clearTimeout(timer);
  }, [enabled, runtime, dynamic, paused, visible, busy, sync, current]);
  useEffect(() => {
    if (!enabled || !runtime) return;
    const wake = () => {
      if (dynamic && !document.hidden && !busy && !paused) void sync({ refresh: true });
    };
    document.addEventListener('visibilitychange', wake);
    return () => document.removeEventListener('visibilitychange', wake);
  }, [enabled, runtime, dynamic, paused, busy, sync]);
  return {
    draft: current,
    busy,
    error,
    clearError: () => setError(''),
    dynamic,
    paused,
    setPaused,
    reload: () => sync(runtime ? { refresh: true } : undefined),
    change: (delta: { add?: CollectedSnapshot[]; remove?: string[]; order?: string[]; insertAt?: number }) =>
      current && !busy
        ? sync({ revision: current.revision, base: current.base, ...delta, refreshAfter: runtime })
        : undefined,
  };
}

export const ComponentActions = createContext<{
  open: (messageId: string) => void;
  home: () => void;
  layout?: () => void;
  design: (prompt: string, seeds?: VerifiedComponentSeed[]) => void;
  save: (items: CollectedSnapshot[]) => void;
  busy: boolean;
  homeState: ReturnType<typeof useComponentDraft>;
  savedSelection?: { keys: string[]; all: boolean };
  saveSelection: (keys: string[], all: boolean) => void;
} | null>(null);

interface CollectionProps {
  messages: ChatMessage[];
  sessionId: string;
  workbookId?: string;
  desktops: Pick<DesktopSummary, 'id' | 'name' | 'activeVersionId' | 'archived'>[];
  messageId: string;
  onDraftChanged?: () => void;
}

function candidates(messages: ChatMessage[]) {
  return messages
    .filter(
      (m) =>
        m.role === 'assistant' &&
        !m.error &&
        !m.isStreaming &&
        !m.stopped &&
        (!m.taskState || m.taskState === 'completed')
    )
    .flatMap((m) =>
      (m.surfaces ?? []).flatMap((s) =>
        s.components.flatMap((component, i) =>
          component.kind === 'figure'
            ? []
            : [
                {
                  key: JSON.stringify([m.id, s.surfaceId, i]),
                  messageId: m.id,
                  component,
                  binding: s.bindings?.[i],
                  dateWindow: s.dateWindows?.[i],
                  factory: s.factoryWindows?.[i],
                },
              ]
        )
      )
    );
}

export function CollectComponents(props: CollectionProps) {
  const actions = useContext(ComponentActions);
  const [open, setOpen] = useState(false);
  const options = candidates(props.messages.filter((m) => m.id === props.messageId));
  if (!options.length) return null;
  return (
    <div className="mt-2 text-xs flex flex-wrap gap-4 text-blue-700">
      <button onClick={() => (actions ? actions.open(props.messageId) : setOpen(true))}>
        选择组件 · {options.length}
        {options.some((o) => o.binding) ? ' · 可动态绑定' : ''}
      </button>
      {actions && can.homeAdd && (
        <button
          disabled={actions.busy}
          onClick={() =>
            actions.save(
              options.map(({ component, messageId }) => ({
                component,
                messageId,
                sessionId: props.sessionId,
                workbookId: props.workbookId,
                object: '',
                window: '',
                grain: '',
              }))
            )
          }
        >
          ＋ {options.length > 1 ? '全部加入首页' : '加入首页'}
        </button>
      )}
      {open &&
        createPortal(
          <div
            data-component-picker
            className="fixed inset-y-0 right-0 w-full max-w-lg z-50 overflow-auto bg-white shadow-xl text-slate-800 p-4"
          >
            <Picker {...props} close={() => setOpen(false)} />
          </div>,
          document.body
        )}
    </div>
  );
}

export function Picker({
  messages,
  sessionId,
  workbookId,
  desktops,
  messageId,
  onDraftChanged,
  close,
}: CollectionProps & { close: () => void }) {
  const actions = useContext(ComponentActions);
  const targets = desktops.filter((d) => can.compose && d.activeVersionId && !d.archived);
  const [target, setTarget] = useState(HOME_ID);
  const home = target === HOME_ID;
  const local = useComponentDraft(target, !home || !actions);
  const { draft, busy, error, reload, change } = home && actions ? actions.homeState : local;
  const [all, setAll] = useState(actions?.savedSelection?.all ?? false);
  const options = candidates(messages).filter((o) => all || o.messageId === messageId);
  const [selected, select] = useState(() => actions?.savedSelection?.keys ?? options.map((o) => o.key));
  const setSelected = (keys: string[]) => {
    setAdded(undefined);
    setRolling(undefined);
    select(keys);
    actions?.saveSelection(keys, all);
  };
  const chosen = options.filter((o) => selected.includes(o.key));
  const [rolling, setRolling] = useState<CollectedSnapshot['rolling']>();
  const [wantLive, setWantLive] = useState(false);
  const eligible = chosen.filter((o) => o.binding).length;
  const bound = chosen.filter((o) => o.binding);
  const modes = (Object.keys(factoryWindows) as FactoryWindow[]).filter((m) =>
    bound.every((o) => o.factory?.includes(m))
  );
  const fixed = bound.some((o) => o.dateWindow === 'fixed');
  const single = bound.some((o) => o.dateWindow === 'single');
  const live = wantLive && eligible > 0;
  const [object, setObject] = useState('');
  const [windowLabel, setWindow] = useState('');
  const [grain, setGrain] = useState('');
  const [added, setAdded] = useState<string[]>();
  async function save() {
    setAdded(undefined);
    const updated = await change({
      add: options
        .filter((o) => selected.includes(o.key))
        .map((o) => ({
          messageId: o.messageId,
          component: o.component,
          binding: live ? o.binding : undefined,
          rolling: live && o.binding ? rolling : undefined,
          sessionId,
          workbookId,
          object: home || live ? '' : object,
          grain: home || live ? '' : grain,
          window: home || live ? '' : windowLabel,
        })),
    });
    if (updated) onDraftChanged?.();
    if (updated)
      setAdded(updated.items.filter((item) => !draft?.items.some((i) => i.id === item.id)).map((item) => item.id));
  }
  return (
    <section className="space-y-4 text-sm p-4">
      <div className="flex justify-between items-center">
        <strong>成果 · 组件</strong>
        <button onClick={close}>关闭</button>
      </div>
      <div className="flex items-center justify-between">
        <select
          aria-label="组件范围"
          value={all ? 'all' : 'reply'}
          onChange={(e) => {
            setAdded(undefined);
            setRolling(undefined);
            setAll(e.target.value === 'all');
            actions?.saveSelection(selected, e.target.value === 'all');
          }}
        >
          <option value="reply">本次回复</option>
          <option value="all">本次会话</option>
        </select>
        <button onClick={() => setSelected(chosen.length === options.length ? [] : options.map((o) => o.key))}>
          {chosen.length === options.length ? '取消全选' : '全选'}
        </button>
      </div>
      {options.map((o) => (
        <div key={o.key} className="rounded-xl border border-slate-200 p-3 overflow-auto">
          <label className="flex gap-2 items-center mb-2">
            <input
              type="checkbox"
              checked={selected.includes(o.key)}
              onChange={(e) =>
                setSelected(e.target.checked ? [...selected, o.key] : selected.filter((k) => k !== o.key))
              }
            />
            {o.component.title || '指标组'}
            <span className="ml-auto text-xs text-slate-500">{o.binding ? '可动态绑定' : '仅快照'}</span>
          </label>
          <A2UIComponentGroup components={[o.component]} />
        </div>
      ))}
      <div className="sticky bottom-0 bg-white py-3 border-t border-slate-200 space-y-3">
        <select
          aria-label="目标桌面"
          className="w-full p-2 bg-slate-50 rounded"
          disabled={busy}
          value={target}
          onChange={(e) => {
            setRolling(undefined);
            setWantLive(false);
            setTarget(e.target.value);
            setAdded(undefined);
          }}
        >
          <option value={HOME_ID}>首页</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} · 工作桌面
            </option>
          ))}
          {can.compose && <option value="">新桌面 · 组件草稿</option>}
        </select>
        {eligible > 0 && (
          <label className="block text-blue-800">
            <input
              type="checkbox"
              checked={wantLive}
              onChange={(e) => {
                setWantLive(e.target.checked);
                setAdded(undefined);
              }}
            />{' '}
            验证并绑定只读查询 · {eligible} 项
          </label>
        )}
        {live && fixed && !modes.length && (
          <p className="text-xs">所选查询缺少站点日期或可滚动的日期参数，沿用原参数。可单独选择其他组件。</p>
        )}
        {live && (!fixed || modes.length > 0) && (
          <label className="block">
            日期窗口
            <select
              className="ml-2 rounded border p-1"
              value={rolling || ''}
              onChange={(e) => {
                setAdded(undefined);
                setRolling((e.target.value || undefined) as CollectedSnapshot['rolling']);
              }}
            >
              <option value="">原查询参数</option>
              {modes.map((m) => (
                <option key={m} value={m}>
                  {factoryWindows[m]}
                </option>
              ))}
              {!fixed && (
                <>
                  <option value="today">站点今天</option>
                  <option value="yesterday">站点昨天</option>
                </>
              )}
              {!fixed && !single && (
                <>
                  <option value="7d">近 7 天（含今天）</option>
                  <option value="30d">近 30 天（含今天）</option>
                </>
              )}
            </select>
            {rolling && (
              <p className="text-xs">
                以来源业务时刻与站点班历为准。生产日按配置的起点切换，工作日按休假和补班规则回溯。
              </p>
            )}
          </label>
        )}
        {!home && !live && (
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
        )}
        <p className="text-xs text-slate-500">
          {live
            ? '运行时每分钟按选定窗口重查。' +
              (chosen.length > eligible ? '其余组件仅保存快照。' : '') +
              (!home ? '先加入目标桌面草稿，在布局预览中验证并固化后生效。' : '')
            : '保存为静态快照，不会自动查询。'}
        </p>
        <button
          className="rounded-lg bg-blue-700 text-white px-3 py-1.5 disabled:opacity-40"
          disabled={!draft || busy || !chosen.length}
          onClick={save}
        >
          {live ? '验证并加入' : home ? '加入首页' : '加入草稿'} · {chosen.length}
        </button>
        {can.design && actions && (
          <button
            className="ml-3 text-blue-700"
            disabled={!chosen.length}
            onClick={async () => {
              const prompt =
                '请设计工作桌面，先核实数据来源和统计口径。参考以下候选组件（仅提供名称、类型、操作引用与口径，历史数值不能作为实时数据）：' +
                chosen.map((o) => o.component.title || o.component.kind).join('、');
              const fallbackSeeds: VerifiedComponentSeed[] = chosen.map((o) => ({
                sourceSessionId: sessionId,
                sourceMessageId: o.messageId,
                suggestedTitle: o.component.title || '未命名指标',
                componentKind:
                  o.component.kind === 'metric_grid' ||
                  o.component.kind === 'chart' ||
                  o.component.kind === 'table' ||
                  o.component.kind === 'insight' ||
                  o.component.kind === 'scenario'
                    ? o.component.kind
                    : 'chart',
                metadataOnly: {
                  sourceLabel: o.component.kind === 'chart' ? o.component.meta?.source : undefined,
                  unit: o.component.kind === 'chart' ? o.component.meta?.unit : undefined,
                },
              }));
              let seeds = fallbackSeeds;
              if (chosen.some((o) => !!o.binding)) {
                try {
                  const res = await fetch('/api/desktops/resolve-seed-refs', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      items: chosen.map((o, i) => ({
                        ...fallbackSeeds[i],
                        binding: o.binding,
                        component: o.binding ? o.component : undefined,
                      })),
                    }),
                  });
                  const data = await res.json().catch(() => null);
                  if (res.ok && Array.isArray(data?.seeds)) seeds = data.seeds as VerifiedComponentSeed[];
                } catch {
                  // 网络失败时回退为仅保留口径元信息的种子，绝不带入历史数值
                }
              }
              actions.design(prompt, seeds);
            }}
          >
            以选中指标发起设计
          </button>
        )}
        {added && (
          <div role="status">
            {live
              ? home
                ? '动态绑定已验证'
                : '已验证并加入草稿，待布局固化'
              : home
                ? added.length
                  ? '已加入首页'
                  : '已在首页'
                : added.length
                  ? '已收进桌面草稿'
                  : '已在草稿中'}{' '}
            · 共 {draft?.items.length} 项
            {!target && live && actions?.layout && (
              <button className="ml-2 text-blue-700" onClick={() => { close(); actions.layout?.(); }}>
                自动布局并创建桌面
              </button>
            )}
            {home && actions && (
              <button className="ml-2 text-blue-700" onClick={actions.home}>
                查看首页
              </button>
            )}
            {added.length > 0 && (
              <button
                disabled={busy}
                className="ml-2 text-blue-700"
                onClick={async () => {
                  if (await change({ remove: added })) {
                    setAdded(undefined);
                    onDraftChanged?.();
                  }
                }}
              >
                撤销
              </button>
            )}
          </div>
        )}
        {error && <button onClick={() => void reload()}>{error} · 重新读取</button>}
      </div>
    </section>
  );
}

export function DraftList({
  preview,
  state,
  close,
}: {
  preview: () => void;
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
          <button disabled={!draft?.items.length && !draft?.layout && !draft?.blocks?.length} onClick={preview}>
            自动布局
          </button>
          <button onClick={close}>关闭</button>
        </div>
        {!!draft?.blocks?.length && <p>原页面含 {draft.blocks.length} 个可拆分的业务区块，进入自动布局管理。</p>}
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
            <p className="text-xs">
              {item.issue || (item.binding ? '动态绑定 · 每分钟核验' : '静态快照 · 不自动刷新')}
            </p>
          </div>
        ))}
        {error && <button onClick={() => void reload()}>{error} · 重新读取</button>}
      </section>
    </div>
  );
}
