import { test } from "node:test";
import assert from "node:assert/strict";
import { arrange, widthOf } from "../src/shared/componentLayout.ts";
const items = Array.from({ length: 30 }, (_, i) => ({
  id: String(i),
  group: String(i % 3),
  priority: i % 2,
  min: i % 3 ? 4 : 8,
  width: i % 3 ? 4 : 12,
  height: 2 + (i % 3),
}));
for (const cols of [4, 8, 12] as const)
  for (const n of [1, 5, 30]) {
    test("layout " + n + " cards at " + cols, () => {
      const input = items.slice(0, n);
      const tiles = arrange(input, cols);
      assert.deepEqual(
        tiles.map((t) => t.id).sort(),
        input.map((t) => t.id).sort(),
      );
      const cells = new Set();
      for (const t of tiles) {
        assert.ok(
          t.x >= 0 &&
            t.y >= 0 &&
            t.x + t.w <= cols &&
            t.w >= Math.min(cols, items[Number(t.id)].min),
        );
        for (let x = t.x; x < t.x + t.w; x++)
          for (let y = t.y; y < t.y + t.h; y++) {
            assert.ok(!cells.has(y * cols + x));
            cells.add(y * cols + x);
          }
      }
      tiles[0].fixed = true;
      const added = [...input, { ...items[0], id: "new" }];
      const next = arrange(added, cols, tiles);
      for (const t of tiles)
        assert.deepEqual(
          next.find((a) => a.id === t.id),
          t,
        );
      assert.deepEqual(
        arrange(added, cols, next, true).find((a) => a.fixed),
        tiles[0],
      );
    });
  }
test("reject overlapping pins and duplicates without mutation", () => {
  const pin = { id: "0", x: 0, y: 0, w: 12, h: 2, fixed: true };
  const pins = [pin, { ...pin, id: "1" }];
  const saved = structuredClone(pins);
  assert.throws(() => arrange(items, 12, pins), /冲突/);
  assert.deepEqual(pins, saved);
  assert.throws(() => arrange([...items, items[0]], 12), /重复/);
  assert.deepEqual([390, 700, 1100].map(widthOf), [4, 8, 12]);
  assert.deepEqual(
    arrange(items, 4, [], false, true).map((t) => t.id),
    items.map((t) => t.id),
  );
});
