import { useEffect, useState, useRef } from "react";
import { type Watch, evidence } from "../shared/watch";
async function endpoint(body?: object): Promise<Watch | null> {
  const r = await fetch(
    "/api/watch",
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!r.ok) throw Error("请核对规则版本、来源、授权和预算，或刷新订阅");
  return r.json();
}
export function WatchPanel({ follow }: { follow: (text: string) => void }) {
  const [w, set] = useState<Watch | null>(null);
  const [error, fail] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    let active = true;
    async function refresh() {
      const before = revision.current;
      try {
        const current = await endpoint();
        if (!active || before !== revision.current) return;
        const next =
          current && !current.paused && current.next <= Date.now()
            ? await endpoint({ id: current.id, action: "tick" })
            : current;
        if (active && before === revision.current) {
          set(next);
          fail("");
        }
      } catch {
        if (active) fail("检查不可用，可继续对话");
      }
    }
    void refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  async function act(action: string, options = {}) {
    revision.current++;
    try {
      set(await endpoint({ action, id: w?.id ?? null, ...options }));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      revision.current++;
    }
  }
  return (
    <section className="text-sm space-y-2">
      {w?.finding && (
        <article className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <strong>发现一项超限</strong>
          <p className="my-2 break-words">{evidence(w)}</p>
          <div className="flex gap-3">
            <button
              onClick={() =>
                follow("请核对以下发现，区分事实和推测：" + evidence(w))
              }
            >
              带证据追问
            </button>
            <button onClick={() => act("useful")}>有用</button>
            <button onClick={() => act("irrelevant")}>不相关</button>
            <button onClick={() => act("dismiss")}>关闭</button>
          </div>
        </article>
      )}
      {w?.advice && <p>{w.advice}</p>}
      {error && <p role="alert">{error}</p>}
      <details className="p-3 rounded-xl bg-slate-50">
        <summary className="cursor-pointer">
          只读检查 · {w ? w.paused || "剩余 " + w.remaining + " 次" : "未授权"}
        </summary>
        {w && !w.paused && (
          <button className="mt-3 text-red-700" onClick={() => act("stop")}>
            停用检查
          </button>
        )}
        <form
          key={w?.id}
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void act("start", {
              world: form.get("world"),
              operation: form.get("operation"),
              ruleId: form.get("ruleId"),
              version: Number(form.get("version")),
              minutes: Number(form.get("minutes")),
              budget: Number(form.get("budget")),
              consent: form.has("consent"),
            });
          }}
        >
          <p>
            仅在会话首页打开时定期读取一个无参数查询。超时、过期、撤权或用完预算后暂停。重新授权将替换原检查。
          </p>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                "world",
                "operation",
                "ruleId",
                "version",
                "minutes",
                "budget",
              ] as const
            ).map((name, i) => (
              <label key={name}>
                {
                  [
                    "来源 ID",
                    "只读操作 ID",
                    "已批准规则 ID",
                    "规则版本",
                    "间隔（分钟）",
                    "最多查询次数",
                  ][i]
                }
                <input
                  className="block rounded border w-full p-2"
                  required
                  name={name}
                  type={i >= 3 ? "number" : "text"}
                  min={1}
                  defaultValue={w?.[name] ?? ["", "", "", 1, 15, 4][i]}
                />
              </label>
            ))}
          </div>
          <label>
            <input required name="consent" type="checkbox" />{" "}
            同意按以上范围只读检查，仅站内显示
          </label>
          <button className="ml-3 bg-slate-900 text-white px-3 py-2 rounded-lg">
            授权并开始
          </button>
        </form>
      </details>
    </section>
  );
}
