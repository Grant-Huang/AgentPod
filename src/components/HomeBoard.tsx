import { useState } from 'react';
import { GripVertical, House, ArrowUp, ArrowDown, X } from 'lucide-react';
import { workspaceCapabilities as can, type DraftItem } from '../shared/componentDraft';
import type { useComponentDraft } from './ComponentDraft';
import { A2UIComponentGroup } from './A2UISurfaceRenderer';

export function HomeBoard({
  state,
  onHistory,
  onChat,
}: {
  state: ReturnType<typeof useComponentDraft>;
  onHistory: () => void;
  onChat: () => void;
}) {
  const { draft, busy, error, change, reload } = state;
  const [order, setOrder] = useState<string[]>();
  const [removed, setRemoved] = useState<{ item: DraftItem; index: number }>();
  const items = draft?.items ?? [];
  const visible = order ? order.flatMap((id) => items.filter((i) => i.id === id)) : items;
  function move(from: number, to: number) {
    if (!order || from < 0 || from >= order.length || to < 0 || to >= order.length || busy) return;
    const next = order.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
  }
  async function undo() {
    if (!removed?.item.snapshot) return;
    const { snapshot, ...rest } = removed.item;
    if (await change({ add: [{ ...rest, component: snapshot }], insertAt: removed.index })) setRemoved(undefined);
  }
  return (
    <section className="flex-1 overflow-y-auto bg-slate-50 p-5 text-sm @container" style={{ paddingBottom: 144 }}>
      <header className="flex flex-wrap items-center gap-4 mb-5">
        <h2 className="font-semibold text-lg flex items-center gap-2 mr-auto">
          <House size={18} />
          首页
        </h2>
        {state.dynamic && (
          <>
            <button className="text-blue-700" disabled={busy} onClick={reload}>
              {busy ? '核验中…' : '立即刷新'}
            </button>
            <button aria-pressed={state.paused} onClick={() => state.setPaused(!state.paused)}>
              {state.paused ? '恢复自动刷新' : '每分钟刷新 · 暂停'}
            </button>
          </>
        )}
        {order ? (
          <>
            <button disabled={busy} onClick={() => setOrder(undefined)}>
              取消
            </button>
            <button
              disabled={busy}
              className="text-blue-700"
              onClick={async () => {
                if (await change({ order })) setOrder(undefined);
              }}
            >
              完成排序
            </button>
          </>
        ) : (
          <>
            <button className="text-blue-700" onClick={onHistory}>
              从历史会话选择
            </button>
            {can.homeOrder && items.length > 1 && (
              <button
                onClick={() => {
                  setRemoved(undefined);
                  setOrder(items.map((i) => i.id));
                }}
              >
                排序
              </button>
            )}
          </>
        )}
      </header>
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            onClick={() => {
              setOrder(undefined);
              setRemoved(undefined);
              reload();
            }}
          >
            重新读取
          </button>
        </p>
      )}
      {removed && (
        <p role="status" className="mb-3">
          已移除 {removed.item.title}{' '}
          {removed.item.snapshot && (
            <button disabled={busy} className="text-blue-700" onClick={undo}>
              撤销
            </button>
          )}
        </p>
      )}
      {!draft && busy && '正在读取首页…'}
      {draft && !items.length && (
        <div className="text-center mt-24 space-y-4">
          <h3 className="font-semibold text-xl">建立你的个人首页</h3>
          <p className="text-slate-500">从会话加入指标、图表和表格。选择组件时可为符合条件的结果开启自动刷新。</p>
          <button className="bg-blue-700 text-white rounded-lg px-4 py-2" onClick={onChat}>
            去会话中分析
          </button>
        </div>
      )}
      <div className="grid gap-4 grid-cols-1 @3xl:grid-cols-2">
        {visible.map((item, index) => (
          <article
            key={item.id}
            className={
              'min-w-0 overflow-auto bg-white border border-slate-200 rounded-xl p-4 ' +
              (['table', 'scenario', 'composite'].includes((item.live?.snapshot ?? item.snapshot)?.kind ?? '')
                ? 'col-span-full'
                : '')
            }
            onDragOver={(e) => {
              if (order) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              move(order?.indexOf(e.dataTransfer.getData('application/x-home-item')) ?? -1, index);
            }}
          >
            <div className="flex items-center gap-2 text-xs text-slate-500 mb-3">
              {order && (
                <span
                  draggable
                  className="cursor-grab"
                  onDragStart={(e) => e.dataTransfer.setData('application/x-home-item', item.id)}
                >
                  <GripVertical size={17} />
                </span>
              )}
              <span className="mr-auto truncate" title={item.source}>
                {item.binding
                  ? item.live && !error
                    ? '动态 · 核验于 ' + new Date(item.live.checkedAt).toLocaleTimeString()
                    : '动态 · 未通过核验'
                  : '快照'}{' '}
                · {item.savedAt && '保存于 ' + new Date(item.savedAt).toLocaleString()} · {item.source}
              </span>
              {order ? (
                <>
                  <button title="前移" disabled={!index} onClick={() => move(index, index - 1)}>
                    <ArrowUp size={16} />
                  </button>
                  <button
                    title="后移"
                    disabled={index === items.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDown size={16} />
                  </button>
                </>
              ) : (
                can.homeRemove && (
                  <button
                    disabled={busy}
                    title="从首页移除"
                    onClick={async () => {
                      if (await change({ remove: [item.id] })) setRemoved({ item, index });
                    }}
                  >
                    <X size={16} />
                  </button>
                )
              )}
            </div>
            {item.binding ? (
              item.live && !error ? (
                <>
                  <p className="mb-2 text-xs text-slate-500">{item.live.note}</p>
                  <A2UIComponentGroup components={[item.live.snapshot]} />
                </>
              ) : (
                <p className="text-amber-800">
                  {item.title} · {error || item.issue || '正在核验'}
                </p>
              )
            ) : item.snapshot ? (
              <A2UIComponentGroup components={[item.snapshot]} />
            ) : (
              item.issue
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
