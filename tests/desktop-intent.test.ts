import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopIntent, layoutCommand } from "../src/shared/desktopIntent.ts";
import { arrange } from "../src/shared/componentLayout.ts";

test("follow-up, isolated redesign and ambiguous commands", () => {
  assert.equal(desktopIntent("为什么下降"), "chat");
  assert.equal(desktopIntent("修改统计口径"), "design");
  assert.equal(desktopIntent("切换数据源"), "design");
  assert.equal(desktopIntent("放大"), "clarify");
  assert.deepEqual(desktopIntent("放大趋势图"), {
    action: "放大",
    title: "趋势图",
  });
});

test("only geometry changes, invalid target and fixed resize rejected", () => {
  const input = ["a", "b"].map((id) => ({
    id,
    group: "L1",
    width: 4,
    min: 4,
    height: 2,
    priority: 1,
    filter: "早班",
    unit: "件",
  }));
  const source = structuredClone(input);
  const original = arrange(input, 12);
  const cmd = { action: "放大", title: "趋势图" } as const;
  const wide = layoutCommand(cmd, "a", input, 12, original);
  assert.equal(wide[0].w, 12);
  assert.equal(original[0].w, 4);
  assert.deepEqual(input, source);
  assert.throws(() => layoutCommand(cmd, "bad", input, 12, wide));
  assert.throws(() =>
    layoutCommand({ ...cmd, action: "write" as never }, "a", input, 12, wide),
  );
  const pinned = layoutCommand(
    { ...cmd, action: "固定" },
    "a",
    input,
    12,
    original,
  );
  assert.throws(() => layoutCommand(cmd, "a", input, 12, pinned), /固定/);
});
