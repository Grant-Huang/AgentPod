import {
  factoryWindows,
  type FactoryWindow,
  type BusinessTile,
} from "../shared/componentDraft";
import type { DesktopVersion } from "../shared/desktopTypes";
import type { DesktopQuote } from "../shared/desktopQuote";
import { deriveLayoutManifestFromDesktopManifest } from "../shared/desktopLayoutManifest";
import { DeclarativeDesktopView } from "./DeclarativeDesktopView";
import { DeclarativeLiveDesktop } from "./DeclarativeLiveDesktop";
import type { DesktopStore } from "../app/useDesktopStore";
import { compositionSpecs, pageTile } from "../shared/componentLayout";
import { layoutCommand, type LayoutCommand } from "../shared/desktopIntent";
import type { useComponentDraft } from "./ComponentDraft";
import { useEffect, useState, useRef, type ReactNode } from "react";
import {
  arrange,
  specs,
  widthOf,
  type Columns,
  type Tile,
} from "../shared/componentLayout";
import type { ComponentDraft } from "../shared/componentDraft";
import { A2UIComponentGroup } from "./A2UISurfaceRenderer";

export function LayoutPreview({
  draft,
  desk,
  close,
  manage,
  command,
}: {
  draft: ComponentDraft;
  desk: DesktopStore;
  close: (desktopId?: string, cleanupFailed?: boolean) => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
  const composable =
    (!!draft.base || !draft.target) &&
    !!(draft.items.some((i) => i.binding) || draft.layout || draft.blocks?.length);
  const [split, setSplit] = useState(!!draft.layout?.split);
  const [compose, setCompose] = useState(composable);
  useEffect(() => {
    if (compose && draft.target && desk.desktopDetails[draft.target]?.activeVersionId !== draft.base)
      void desk.loadDesktopDetail(draft.target);
  }, [compose, draft.target, draft.base, desk.loadDesktopDetail]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState<Columns>(() =>
    widthOf(typeof window !== "undefined" ? window.innerWidth : 1280),
  );
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = (width: number) => {
      if (width > 0) setCols(widthOf(width));
    };
    measure(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50"
      role="dialog"
      aria-label="布局预览"
      data-testid="layout-preview"
      data-cols={cols}
    >
      <Canvas
        manage={manage}
        command={command}
        key={JSON.stringify([
          cols,
          compose,
          split,
          draft.target,
          draft.base,
          draft.revision,
        ])}
        desk={desk}
        compose={compose}
        split={compose && split}
        toggleSplit={() => setSplit(!split)}
        toggle={composable ? () => setCompose(!compose) : undefined}
        cols={cols}
        draft={compose ? { ...draft, items: draft.items.filter((i) => i.binding) } : draft}
        close={close}
      />
    </div>
  );
}

function Canvas({
  split,
  toggleSplit,
  compose,
  toggle,
  draft,
  desk,
  cols,
  close,
  manage,
  command,
}: {
  draft: ComponentDraft;
  desk: DesktopStore;
  cols: Columns;
  split: boolean;
  toggleSplit: () => void;
  compose: boolean;
  toggle?: () => void;
  close: (desktopId?: string, cleanupFailed?: boolean) => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
  const key = JSON.stringify([
    split
      ? "agentpod_split_v1"
      : compose
        ? "agentpod_composition_v1"
        : "agentpod_layout_v1",
    draft.target,
    draft.base,
    cols,
  ]);
  const creating = !draft.target;
  const componentsOnly = creating || !!draft.layout?.componentQueries;
  const [name, setName] = useState(() => (draft.items[0]?.title || "我的桌面").slice(0, 64));
  const input = compose && !componentsOnly
    ? compositionSpecs(draft.items, split ? draft.blocks : undefined)
    : specs(draft.items);
  const desktop = desk.desktopDetails[draft.target];
  const version = desktop?.versions.find((v) => v.id === draft.base);
  const [preview, setPreview] = useState<{
    blocks?: BusinessTile[];
    proof: string;
    items: ComponentDraft["items"];
    key: string;
  }>();
  const [windows, setWindows] = useState<Record<string, FactoryWindow>>(() =>
    split ? (draft.layout?.windows ?? {}) : {},
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [pageError, setPageError] = useState("");
  async function submit(layoutAction: "verify" | "publish") {
    setBusy(true);
    setFailure("");
    try {
      const res = await fetch(
        "/api/desktops/component-draft?target=" + encodeURIComponent(draft.target),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            layoutAction,
            name: creating ? name.trim() : undefined,
            split,
            windows,
            base: draft.base,
            revision: draft.revision,
            columns: cols,
            tiles,
            proof: layoutAction === "publish" ? preview?.proof : undefined,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "核验失败");
      if (layoutAction === "verify")
        setPreview({ ...data, key: JSON.stringify([tiles, windows, name]) });
      else {
        await Promise.all([desk.refreshDesktops(), desk.loadDesktopDetail(data.desktopId || draft.target)]);
        close(data.desktopId, data.cleanupFailed);
      }
    } catch (e) {
      setPreview(undefined);
      setFailure(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  const [initial] = useState(() => {
    try {
      return {
        tiles: arrange(
          input,
          cols,
          JSON.parse(
            localStorage.getItem(key) ||
              JSON.stringify(
                compose &&
                  split === !!draft.layout?.split &&
                  draft.layout?.columns === cols
                  ? draft.layout.tiles
                  : [],
              ),
          ),
        ),
        error: "",
      };
    } catch {
      return {
        tiles: [] as Tile[],
        error: "已保存的位置冲突。可取消，或重新排列全部。",
      };
    }
  });
  const [requested] = useState(() => {
    if (!command || initial.error) return initial;
    try {
      const target = [...draft.items, ...(split ? (draft.blocks ?? []) : [])].filter(
        (i) => i.title === command.title,
      );
      if (target.length !== 1) throw Error("请指定唯一组件");
      return {
        tiles: layoutCommand(command, target[0].id, input, cols, initial.tiles),
        error: "",
      };
    } catch (e) {
      return { ...initial, error: e instanceof Error ? e.message : "布局冲突" };
    }
  });
  const [tiles, setTiles] = useState(requested.tiles);
  const [past, setPast] = useState<Tile[][]>(
    command && !requested.error ? [initial.tiles] : [],
  );
  const [future, setFuture] = useState<Tile[][]>([]);
  const [error, setError] = useState(requested.error);
  const verified = preview?.key === JSON.stringify([tiles, windows, name]) && !pageError;
  function edit(fn: () => Tile[]) {
    try {
      const next = fn();
      setPast([...past.slice(-49), tiles]);
      setFuture([]);
      setTiles(next);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "布局冲突");
    }
  }
  function move(t: Tile, step: number) {
    const free = tiles.filter((a) => !a.fixed);
    const i = free.indexOf(t);
    if (!free[i + step]) return;
    free.splice(i, 1);
    free.splice(i + step, 0, t);
    edit(() =>
      arrange(
        free
          .map((a) => ({
            ...input.find((s) => s.id === a.id)!,
            width: a.w,
            height: a.h,
          }))
          .concat(input.filter((s) => tiles.some((a) => a.fixed && a.id === s.id))),
        cols,
        tiles.filter((a) => a.fixed),
        false,
        true,
      ),
    );
  }
  function resize(t: Tile) {
    edit(() =>
      arrange(
        tiles.map((a) => {
          const s = input.find((s) => s.id === a.id)!;
          return {
            ...s,
            width: a === t ? (a.w === cols ? Math.min(cols, s.min) : cols) : a.w,
            height: a.h,
          };
        }),
        cols,
        tiles.filter((a) => a.fixed),
        false,
        true,
      ),
    );
  }
  function keep() {
    try {
      localStorage.setItem(key, JSON.stringify(tiles));
      close();
    } catch {
      setError("浏览器无法保存草稿");
    }
  }
  return (
    <section className="h-full w-full overflow-auto bg-slate-50 text-sm">
      <fieldset disabled={busy} className="contents">
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-white p-4 [&_button:disabled]:opacity-40">
          <strong className="mr-auto">
            布局预览 · 尚未应用 {command && command.action + command.title}
          </strong>
          {compose && !!draft.blocks?.length && (
            <button className="text-blue-700" onClick={toggleSplit}>
              {split ? "恢复整页" : "拆为 " + draft.blocks.length + " 个业务组件"}
            </button>
          )}
          {toggle && (
            <button onClick={toggle}>{compose ? "仅预览草稿" : "设计运行布局"}</button>
          )}
          {compose && creating && (
            <label>桌面名称 <input className="rounded border p-1" maxLength={64} value={name}
              onChange={e => setName(e.target.value)} /></label>
          )}
          {compose && !componentsOnly && !draft.blocks?.length && (
            <span className="text-xs text-slate-500">
              缺少一一对应的只读区块，保留原页面
            </span>
          )}
          {compose && (
            <button
              className="bg-indigo-700 text-white rounded-lg px-3 py-2"
              disabled={
                busy ||
                (!split && !draft.items.length && !draft.layout) ||
                !!error ||
                !!pageError ||
                (creating ? !name.trim() : !version) ||
                draft.stale ||
                !tiles.length
              }
              onClick={() => void submit(verified ? "publish" : "verify")}
            >
              {busy ? "处理中…" : verified ? (creating ? "创建并固化桌面" : "固化为新版本并归档原版") : "验证当前布局"}
            </button>
          )}
          <button onClick={manage}>管理组件</button>
          <button onClick={() => edit(() => arrange(input, cols, tiles, true))}>
            重新排列全部
          </button>
          <button
            disabled={!past.length}
            onClick={() => {
              setFuture([tiles, ...future]);
              setTiles(past.at(-1)!);
              setPast(past.slice(0, -1));
              setError("");
            }}
          >
            撤销
          </button>
          <button
            disabled={!future.length}
            onClick={() => {
              setPast([...past, tiles]);
              setTiles(future[0]);
              setFuture(future.slice(1));
              setError("");
            }}
          >
            重做
          </button>
          <button onClick={() => close()}>取消</button>
          <button
            disabled={!!error || !tiles.length || draft.stale}
            className="rounded-lg bg-blue-700 px-3 py-2 text-white"
            onClick={keep}
          >
            保留本机布局
          </button>
        </header>
        {error && (
          <p role="alert" className="p-4 text-red-700">
            {error}
          </p>
        )}
        {(failure || pageError) && (
          <p role="alert" className="text-red-700 p-3">
            {failure || pageError}
          </p>
        )}
        {compose && (
          <p className="p-3 text-slate-600">
            {split && (
              <strong>
                拆分后只展示确认过的业务区块，原页脚本、筛选和导航不运行。可恢复整页。{" "}
              </strong>
            )}
            {verified
              ? "已核验，固化时将再次试读。"
              : "调整布局，验证后查看最新数据。"}{" "}
            仅发布当前 {cols} 列布局，窄屏按顺序堆叠。静态快照不发布。
          </p>
        )}
        {creating && !draft.items.some(i => i.binding) && (
          <p className="p-4">静态快照仅供预览。请回到会话「选择组件」，选择新桌面并勾选「验证并绑定只读查询」后加入。</p>
        )}
        {!compose && draft.target && (
          <p className="p-4">原桌面整页保留，以下仅预览待加入组件。</p>
        )}
        <div
          className="grid gap-3 p-4"
          style={{
            gridTemplateColumns: "repeat(" + cols + ", minmax(0, 1fr))",
            gridAutoRows: "112px",
          }}
        >
          {tiles.map((t) => {
            const block = split
              ? (verified ? preview?.blocks : draft.blocks)?.find((b) => b.id === t.id)
              : undefined;
            const item = (verified ? preview!.items : draft.items).find(
              (i) => i.id === t.id,
            );
            return (
              <article
                key={t.id}
                style={{
                  gridColumn: t.x + 1 + " / span " + t.w,
                  gridRow: t.y + 1 + " / span " + t.h,
                }}
                className="overflow-auto rounded-xl border border-slate-200 bg-white p-3"
              >
                <div className="flex flex-wrap gap-3 mb-2 text-xs text-slate-600 [&_button:disabled]:opacity-40">
                  <strong className="mr-auto">
                    {block?.title || item?.title || "原桌面页面"}
                  </strong>
                  {block && (!!block.modes?.length || windows[t.id]) && (
                    <select
                      aria-label={block.title + "时间窗口"}
                      value={windows[t.id] || ""}
                      onChange={(e) => {
                        const next = { ...windows };
                        if (e.target.value) next[t.id] = e.target.value as FactoryWindow;
                        else delete next[t.id];
                        setWindows(next);
                      }}
                    >
                      <option value="">原查询参数</option>
                      {block.modes?.map((m) => (
                        <option key={m} value={m}>
                          {factoryWindows[m]}
                        </option>
                      ))}
                    </select>
                  )}
                  <button disabled={t.fixed} onClick={() => move(t, -1)}>
                    前移
                  </button>
                  <button disabled={t.fixed} onClick={() => move(t, 1)}>
                    后移
                  </button>
                  <button
                    disabled={t.fixed || cols <= input.find((i) => i.id === t.id)!.min}
                    onClick={() => resize(t)}
                  >
                    缩放
                  </button>
                  <button
                    onClick={() =>
                      edit(() =>
                        tiles.map((a) => (a === t ? { ...a, fixed: !a.fixed } : a)),
                      )
                    }
                  >
                    {t.fixed ? "解除固定" : "固定"}
                  </button>
                </div>
                {block ? (
                  <BusinessCard tile={block} version={version} />
                ) : t.id === pageTile ? (
                  desktop && version ? (
                    <div className="h-[calc(100%-32px)]">
                      <DeclarativeLiveDesktop
                        desktop={desktop}
                        version={version}
                        previewManifest={version.manifest}
                        tabState={{ desktopId: desktop.id }}
                        allDesktops={desk.desktops}
                        refreshSeq={0}
                        onStatusUpdate={() => {}}
                        onNavigateDesktop={() => {}}
                        onPickNavigationCandidate={() => {}}
                        onNavigateError={setPageError}
                      />
                    </div>
                  ) : (
                    "读取原版中…"
                  )
                ) : item?.snapshot ? (
                  <>
                    {item.live && (
                      <p className="text-xs text-slate-500">{item.live.note}</p>
                    )}
                    <A2UIComponentGroup
                      components={[item.live?.snapshot ?? item.snapshot]}
                    />
                  </>
                ) : (
                  <p>{item?.issue || "待验证"}</p>
                )}
              </article>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}

export function RuntimeGrid({
  version,
  state,
  onQuote,
  children,
}: {
  version: import("../shared/desktopTypes").DesktopVersion | null;
  state: ReturnType<typeof useComponentDraft>;
  onQuote?: (quote: DesktopQuote) => void;
  children: ReactNode;
}) {
  const grid = version?.composition;
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !grid) return;
    const observer = new ResizeObserver(([entry]) =>
      setNarrow(entry.contentRect.width < grid.columns * 75),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [grid]);
  if (!grid?.items.length && !grid?.split) return <>{children}</>;
  return (
    <div ref={ref} className="flex-1 min-h-0 h-full overflow-auto bg-slate-50">
      <div className="flex justify-end gap-3 px-4 pt-2 text-xs text-slate-600">
        <button onClick={() => state.setPaused(!state.paused)}>
          {state.paused ? "恢复自动刷新" : "每分钟刷新 · 暂停"}
        </button>
        <button disabled={state.busy} onClick={state.reload}>
          {state.busy ? "核验中…" : "立即刷新"}
        </button>
      </div>
      <div
        className="grid gap-3 p-3 pb-32"
        style={{
          gridTemplateColumns:
            "repeat(" + (narrow ? 1 : grid.columns) + ",minmax(0,1fr))",
          gridAutoRows: "112px",
        }}
      >
        {grid.tiles.map((t) => {
          const block = state.draft?.blocks?.find((b) => b.id === t.id);
          const item = state.draft?.items.find((i) => i.id === t.id);
          return (
            <div
              key={t.id}
              className="min-w-0 overflow-auto rounded-xl bg-white border border-slate-200"
              style={{
                gridColumn: narrow ? "1" : t.x + 1 + " / span " + t.w,
                gridRow: narrow ? "span " + t.h : t.y + 1 + " / span " + t.h,
              }}
            >
              {t.id.startsWith("block:") ? (
                state.error || !block ? (
                  <p>{state.error || "正在核验"}</p>
                ) : (
                  <BusinessCard tile={block} version={version} onQuote={onQuote} />
                )
              ) : t.id === pageTile ? (
                children
              ) : (
                <div className="p-3">
                  {item?.live && !state.error ? (
                    <>
                      <p className="mb-2 text-xs text-slate-500">
                        {item.live.note} · 核验于{" "}
                        {new Date(item.live.checkedAt).toLocaleTimeString()}
                      </p>
                      <A2UIComponentGroup components={[item.live.snapshot]} />
                    </>
                  ) : (
                    <p className="text-amber-800">
                      {grid.items.find((i) => i.id === t.id)?.title} ·{" "}
                      {state.error || item?.issue || "正在核验"}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BusinessCard({
  tile,
  version,
  onQuote,
}: {
  tile: BusinessTile;
  version?: DesktopVersion | null;
  onQuote?: (quote: DesktopQuote) => void;
}) {
  const block = version?.manifest.blocks?.find((b) => "block:" + b.id === tile.id);
  if (!block || !tile.result)
    return (
      <p className="p-3 text-slate-600">
        {tile.title} · {tile.issue || "待验证"}
      </p>
    );
  const singleLayout = deriveLayoutManifestFromDesktopManifest(
    {
      worldIds: [block.worldId],
      operations: (version?.manifest.operations ?? []).filter(
        (op) => op.worldId === block.worldId && op.operationId === block.operationId,
      ),
      intents: [],
      acceptsParams: [],
      blocks: [block],
    },
    { title: tile.title },
  );
  return (
    <div className="h-full flex flex-col overflow-auto">
      <p className="px-2 pt-1 text-xs text-slate-500">
        {tile.windowLabel} {block.worldId} ·{" "}
        {tile.checkedAt && "核验于 " + new Date(tile.checkedAt).toLocaleTimeString()}
      </p>
      <div className="flex-1 min-h-0">
        <DeclarativeDesktopView layout={singleLayout} blockResults={{ [block.id]: tile.result }} onQuote={onQuote} />
      </div>
    </div>
  );
}
