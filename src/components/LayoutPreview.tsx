import { layoutCommand, type LayoutCommand } from "../shared/desktopIntent";
import { useEffect, useState } from "react";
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
  close,
  manage,
  command,
}: {
  draft: ComponentDraft;
  close: () => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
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
      key={cols}
      cols={cols}
      draft={draft}
      close={close}
    />
  );
}

function Canvas({
  draft,
  cols,
  close,
  manage,
  command,
}: {
  draft: ComponentDraft;
  cols: Columns;
  close: () => void;
  manage: () => void;
  command?: LayoutCommand;
}) {
  const key = JSON.stringify([
    "agentpod_layout_v1",
    draft.target,
    draft.base,
    cols,
  ]);
  const input = specs(draft.items);
  const [initial] = useState(() => {
    try {
      return {
        tiles: arrange(
          input,
          cols,
          JSON.parse(localStorage.getItem(key) || "[]"),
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
          .concat(
            input.filter((s) => tiles.some((a) => a.fixed && a.id === s.id)),
          ),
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
            width:
              a === t ? (a.w === cols ? Math.min(cols, s.min) : cols) : a.w,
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
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-white p-4 [&_button:disabled]:opacity-40">
        <strong className="mr-auto">
          布局预览 · 尚未应用 {command && command.action + command.title}
        </strong>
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
      {draft.target && (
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
          const item = draft.items.find((i) => i.id === t.id)!;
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
                <strong className="mr-auto">{item.title}</strong>
                <button disabled={t.fixed} onClick={() => move(t, -1)}>
                  前移
                </button>
                <button disabled={t.fixed} onClick={() => move(t, 1)}>
                  后移
                </button>
                <button
                  disabled={
                    t.fixed || cols <= input.find((i) => i.id === t.id)!.min
                  }
                  onClick={() => resize(t)}
                >
                  缩放
                </button>
                <button
                  onClick={() =>
                    edit(() =>
                      tiles.map((a) =>
                        a === t ? { ...a, fixed: !a.fixed } : a,
                      ),
                    )
                  }
                >
                  {t.fixed ? "解除固定" : "固定"}
                </button>
              </div>
              {item.snapshot ? (
                <A2UIComponentGroup components={[item.snapshot]} />
              ) : (
                <p>{item.issue}</p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
