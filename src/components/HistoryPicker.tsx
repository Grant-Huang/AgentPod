import { HOME_ID } from '../shared/componentDraft';
import { useState } from "react";
import { historyCards, historySessions } from "../shared/desktopHistory";
import type { ChatSession } from "../shared/types";
import type { useComponentDraft } from "./ComponentDraft";

export function HistoryPicker({
  sessions,
  off,
  explicit,
  close,
  preview,
  exclude,
  state,
}: {
  sessions: ChatSession[];
  off: boolean;
  explicit?: string;
  close: () => void;
  preview: () => void;
  exclude: (id: string) => void;
  state: ReturnType<typeof useComponentDraft>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const choices = () => historyCards(historySessions(sessions, off, explicit));
  const cards = choices();
  const add = cards.filter((c) => selected.includes(c.key));
  async function submit() {
    const current = choices().filter((c) => selected.includes(c.key));
    if (!current.length || current.length !== add.length) return;
    if (await state.change({ add: current.map((c) => c.item) })) preview();
  }
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/30 p-5">
      <section
        role="dialog"
        aria-label="选择桌面组件"
        className="w-full max-w-xl max-h-[80vh] overflow-auto bg-white rounded-2xl shadow-lg p-6 text-sm"
      >
        <h2 className="font-semibold text-lg">选择桌面组件</h2>
        <p className="my-3 text-slate-600">
          仅整理近 30 天的本机会话快照，按原记录展示，不自动刷新或启用。
        </p>
        {!cards.length && <p>没有符合条件的本机组件。可回到会话手动选择。</p>}
        {cards.map((c) => (
          <div className="flex items-center gap-3 py-3 border-t" key={c.key}>
            <label className="flex flex-1 items-center gap-3">
              <input
                type="checkbox"
                checked={selected.includes(c.key)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked
                      ? [...selected, c.key]
                      : selected.filter((k) => k !== c.key),
                  )
                }
              />
              <span>
                {c.item.component.title || "指标组"}
                <small className="block text-slate-500">
                  {c.source} · {new Date(c.time).toLocaleString()}
                </small>
              </span>
            </label>
            <button
              onClick={() => exclude(c.item.sessionId)}
              className="text-xs text-slate-600"
            >
              排除此会话
            </button>
          </div>
        ))}
        {state.error && (
          <p role="alert">
            {state.error}
            <button onClick={state.reload}>重新读取草稿</button>
          </p>
        )}
        <footer className="mt-4 flex justify-end gap-4">
          <button onClick={close} disabled={state.busy}>
            取消
          </button>
          <button
            disabled={!state.draft || !add.length || state.busy}
            onClick={submit}
            className="bg-blue-700 text-white rounded-lg px-3 py-2 disabled:opacity-40"
          >
            {state.draft?.target===HOME_ID?'加入首页':'加入并预览'} · {add.length}
          </button>
        </footer>
      </section>
    </div>
  );
}
