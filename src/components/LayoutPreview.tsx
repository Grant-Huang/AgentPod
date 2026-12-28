import { DesktopCanvas } from "./DesktopCanvas";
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
  close: () => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
  const composable =
    !!draft.base && !!(draft.items.some((i) => i.binding) || draft.layout);
  const [compose, setCompose] = useState(composable);
  useEffect(() => {
    if (compose && desk.desktopDetails[draft.target]?.activeVersionId !== draft.base)
      void desk.loadDesktopDetail(draft.target);
  }, [compose, draft.target, draft.base, desk.loadDesktopDetail]);
  const [cols, setCols] = useState(() => widthOf(window.innerWidth));
  useEffect(() => {
    function resize() {
      setCols(widthOf(window.innerWidth));
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return (
    <Canvas
      manage={manage}
      command={command}
      key={JSON.stringify([cols, compose, draft.target, draft.base, draft.revision])}
      desk={desk}
      compose={compose}
      toggle={composable ? () => setCompose(!compose) : undefined}
      cols={cols}
      draft={compose ? { ...draft, items: draft.items.filter((i) => i.binding) } : draft}
      close={close}
    />
  );
}

function Canvas({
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
  compose: boolean;
  toggle?: () => void;
  close: () => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
  const key = JSON.stringify([
    compose ? "agentpod_composition_v1" : "agentpod_layout_v1",
    draft.target,
    draft.base,
    cols,
  ]);
  const input = compose ? compositionSpecs(draft.items) : specs(draft.items);
  const desktop = desk.desktopDetails[draft.target];
  const version = desktop?.versions.find((v) => v.id === draft.base);
  const [preview, setPreview] = useState<{
    proof: string;
    items: ComponentDraft["items"];
    key: string;
  }>();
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
            base: draft.base,
            revision: draft.revision,
            columns: cols,
            tiles,
            proof: preview?.proof,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "核验失败");
      if (layoutAction === "verify") setPreview({ ...data, key: JSON.stringify(tiles) });
      else {
        await Promise.all([desk.refreshDesktops(), desk.loadDesktopDetail(draft.target)]);
        close();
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
                compose && draft.layout?.columns === cols ? draft.layout.tiles : [],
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
      const target = draft.items.filter((i) => i.title === command.title);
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
  const verified = preview?.key === JSON.stringify(tiles) && !pageError;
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
    <section
      className="fixed inset-0 z-50 overflow-auto bg-slate-50 text-sm"
      role="dialog"
      aria-label="布局预览"
      data-testid="layout-preview"
    >
      <fieldset disabled={busy} className="contents">
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-white p-4 [&_button:disabled]:opacity-40">
          <strong className="mr-auto">
            布局预览 · 尚未应用 {command && command.action + command.title}
          </strong>
          {toggle && (
            <button onClick={toggle}>{compose ? "仅预览草稿" : "设计运行布局"}</button>
          )}
          {compose && (
            <button
              className="bg-indigo-700 text-white rounded-lg px-3 py-2"
              disabled={
                busy || !!error || !!pageError || !version || draft.stale || !tiles.length
              }
              onClick={() => void submit(verified ? "publish" : "verify")}
            >
              {busy ? "处理中…" : verified ? "固化为新版本并归档原版" : "验证当前布局"}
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
          <button onClick={close}>取消</button>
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
            {verified
              ? "已核验，固化时将再次试读。"
              : "调整原页面和动态组件的位置与宽度，验证后查看最新数据。"}{" "}
            仅发布当前 {cols} 列布局，窄屏按顺序堆叠。静态快照不发布。
          </p>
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
                  <strong className="mr-auto">{item?.title || "原桌面页面"}</strong>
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
                {t.id === pageTile ? (
                  desktop && version ? (
                    <div className="h-[calc(100%-32px)]">
                      <DesktopCanvas
                        desktop={desktop}
                        version={version}
                        previewManifest={version.manifest}
                        tabState={{ desktopId: desktop.id }}
                        allDesktops={desk.desktops}
                        refreshSeq={0}
                        onStatusUpdate={() => {}}
                        onNavigateDesktop={() => {}}
                        onPickNavigationCandidate={() => {}}
                        onNavigateError={() => {}}
                        onRuntimeError={setPageError}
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
  children,
}: {
  version: import("../shared/desktopTypes").DesktopVersion | null;
  state: ReturnType<typeof useComponentDraft>;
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
  if (!grid?.items.length) return <>{children}</>;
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
              {t.id === pageTile ? (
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
