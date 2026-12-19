import { test } from "node:test";
import assert from "node:assert/strict";
import {
  historySessions,
  historyCards,
  wantsDesktop,
} from "../src/shared/desktopHistory.ts";
import { decideDesktopEntry } from "../src/shared/desktopEntry.ts";
import type { ChatSession } from "../src/shared/types.ts";
const time = "2026-01-01T00:00:00Z";
const now = Date.parse(time);
const session = (id: string): ChatSession => ({
  id,
  title: "产量",
  updatedAt: time,
  workbook: null,
  documents: [],
  messages: [
    {
      role: "assistant",
      id,
      createdAt: time,
      content: "",
      surfaces: [
        {
          surfaceId: "s",
          components: [{ kind: "insight", title: "趋势", summary: "1件", id }],
        },
      ],
    },
  ],
});
test("摘要选择不读消息，关闭、排除和过期不推荐", () => {
  const a = session("a");
  const b = session("b");
  Object.defineProperty(a, "messages", {
    get() {
      throw Error("scanned");
    },
  });
  assert.deepEqual(
    historySessions([a, b], false, undefined, now).map((s) => s.id),
    ["a", "b"],
  );
  for (const change of [
    { archived: true },
    { excludeDesktopHistory: true },
    { updatedAt: "2020-01-01" },
  ])
    assert.equal(
      historySessions([{ ...b, ...change }, a], false, undefined, now).length,
      0,
    );
  assert.equal(historySessions([a, b], true, undefined, now).length, 0);
  assert.equal(historySessions([a, b], true, "b", now).length, 1);
  assert.ok(wantsDesktop("帮我创建一个工作桌面"));
  assert.ok(!wantsDesktop("为什么创建桌面失败"));
});
test("仅同意后读快照，合并重复、过滤外部调用及失效记录", () => {
  const a = session("a"),
    b = session("b");
  assert.equal(historyCards([a, b], now).length, 1);
  a.messages[0].traces = [{ kind: "world", id: "w", label: "受限" }];
  b.messages[0].stopped = true;
  assert.equal(historyCards([a, b], now).length, 0);
  assert.equal(historyCards([], now).length, 0);
});
test("五类摘要只返回一个入口，草稿优先", () => {
  for (const [drafts, expected] of [
    [{ historyAvailable: true }, "organize"],
    [{}, "start_chat"],
    [{ usableAssets: true }, "assets"],
    [{ historyAvailable: true, personalizationOff: true }, "start_chat"],
    [{ componentCount: 1, historyAvailable: true }, "layout"],
  ] as const) {
    const result = decideDesktopEntry({
      listStatus: "ready",
      desktops: [],
      drafts,
    });
    assert.equal(result.kind === "suggest" && result.suggestion, expected);
  }
});
