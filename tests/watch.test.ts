import { test } from "node:test";
import assert from "node:assert/strict";
import { check, validateWatch } from "../server/watch.ts";
import { evidence, type Watch } from "../src/shared/watch.ts";
import type { KnowledgeRule } from "../src/shared/knowledgeRules.ts";
const make = (): Watch => ({
  id: "w1",
  world: "lab",
  operation: "read",
  source: "instance",
  ruleId: "temp",
  version: 1,
  minutes: 2,
  budget: 6,
  remaining: 6,
  paused: "",
  next: 0,
});
const rule: KnowledgeRule = {
  id: "temp",
  version: 1,
  status: "approved",
  metric: "t",
  unit: "C",
  threshold: 30,
  appliesTo: "L1",
  boundary: "inclusive",
  sourceFragment: "SOP",
  effectiveFrom: "2020-01-01",
  effectiveTo: null,
  clause: "temperature",
  approvedBy: "本人",
};
const result = (value = 32, asOf = new Date().toISOString()) => ({
  operation: "read",
  asOf,
  truncated: false,
  data: { value, scope: "L1", unit: "C", metric: "t", window: "早班" },
});
const save = () => {};
test("subscription requires consent and bounded budget", () => {
  assert.throws(() => validateWatch(make(), false));
  assert.throws(() => validateWatch({ ...make(), budget: 101 }, true));
  assert.throws(() => validateWatch({ ...make(), minutes: 0 }, true));
  validateWatch(make(), true);
});
test("deduplicates a window, resets on recovery, keeps source and evidence for follow-up", async () => {
  const w = make();
  const tick = async (value: number) => {
    w.next = 0;
    await check(
      w,
      async () => result(value),
      () => [rule],
      save,
    );
  };
  await tick(32);
  assert.match(evidence(w), /lab · read · temp@1 · L1 · 早班/);
  assert.ok(evidence(w).includes(w.finding!.at));
  delete w.finding;
  await tick(32);
  assert.equal(evidence(w), "");
  await tick(30);
  await tick(34);
  assert.match(evidence(w), /34 C/);
  await tick(NaN);
  assert.ok(w.advice);
  assert.equal(evidence(w), "");
});
test("disabled, exhausted or revoked subscriptions do not read", async () => {
  for (const patch of [{ paused: "已停用" }, { remaining: 0 }, {}]) {
    const w = { ...make(), ...patch };
    let calls = 0;
    await check(
      w,
      async () => {
        calls++;
        return result();
      },
      () => [],
      save,
    );
    assert.equal(calls, 0);
    assert.ok(w.paused);
    assert.equal(evidence(w), "");
  }
});
test("failed, stale or timed-out reads pause, no overlapping checks", async () => {
  for (const read of [
    async () => result(80, "2020-01-01"),
    async () => {
      throw Error("revoked");
    },
    () => new Promise<ReturnType<typeof result>>(() => {}),
  ]) {
    const w = make();
    const run = () => check(w, read, () => [rule], save, Date.now(), 10);
    await Promise.all([run(), run()]);
    assert.equal(w.remaining, 5);
    assert.ok(w.paused);
    assert.equal(evidence(w), "");
  }
});
test("stop during pending read discards late result", async () => {
  const w = make();
  const p = check(
    w,
    async () => result(),
    () => [rule],
    save,
  );
  w.paused = "已停用";
  await p;
  assert.equal(evidence(w), "");
});
