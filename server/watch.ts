import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  fingerprintOf,
  getWorldRegistry,
  ReferenceLedger,
  type QueryResult,
} from "./world/index.ts";
import { getEnabledToolIds } from "./skills.ts";
import { isToolIsolated } from "./world/callBudget.ts";
import { loadKnowledge } from "./knowledgeStore.ts";
import {
  evaluateKnowledge,
  type KnowledgeRule,
} from "../src/shared/knowledgeRules.ts";
import type { Watch, WatchConfig } from "../src/shared/watch.ts";

export function validateWatch(c: WatchConfig, consent: unknown) {
  if (
    consent !== true ||
    ![c.world, c.operation, c.ruleId].every(
      (x) => typeof x === "string" && x.trim() && x.length <= 128,
    ) ||
    !Number.isInteger(c.version) ||
    c.version < 1 ||
    !Number.isInteger(c.minutes) ||
    c.minutes < 1 ||
    c.minutes > 1440 ||
    !Number.isInteger(c.budget) ||
    c.budget < 1 ||
    c.budget > 100
  )
    throw Error("请确认授权、对象、频率与次数");
}
function approved(c: WatchConfig, rules: KnowledgeRule[]) {
  const r = rules.find(
    (x) =>
      x.id === c.ruleId && x.version === c.version && x.status === "approved",
  );
  if (!r) throw Error("规则已失效");
  return r;
}
export function observe(
  w: Watch,
  r: QueryResult,
  rules: KnowledgeRule[],
  now: number,
) {
  const rule = approved(w, rules);
  const at = r.timeContext?.businessAsOf ?? r.asOf;
  const time = Date.parse(at ?? "");
  const d = r.data;
  if (
    !at ||
    !Number.isFinite(time) ||
    time > now ||
    now - time > w.minutes * 60000 ||
    time < (w.lastAt ?? 0) ||
    r.operation !== w.operation ||
    r.truncated ||
    r.timeContext?.committedMinute !== undefined
  )
    throw Error("证据过期或时间基不适用");
  if (
    typeof d.value !== "number" ||
    !Number.isFinite(d.value) ||
    d.unit !== rule.unit ||
    d.metric !== rule.metric ||
    d.scope !== rule.appliesTo ||
    typeof d.window !== "string" ||
    !d.window.trim() ||
    d.window.length > 128
  ) {
    w.advice = "请核对数据、单位、窗口与适用对象";
    delete w.finding;
    return;
  }
  const result = evaluateKnowledge(rules, {
    at: new Date(now).toISOString(),
    mode: "realtime",
    metric: d.metric,
    value: d.value,
    unit: d.unit,
    appliesTo: d.scope,
    fieldData: true,
  });
  if (
    result.ruleId !== w.ruleId ||
    result.version !== w.version ||
    !["over", "within"].includes(result.decision)
  )
    throw Error("规则不再适用");
  w.lastAt = time;
  delete w.advice;
  if (result.decision === "within") {
    delete w.activeWindow;
    delete w.finding;
    return;
  }
  if (w.activeWindow === d.window) return;
  w.activeWindow = d.window;
  delete w.feedback;
  w.finding = {
    at,
    window: d.window,
    scope: d.scope,
    metric: d.metric,
    value: d.value,
    unit: d.unit,
    threshold: rule.threshold,
    reason: result.reason,
  };
}

async function source(c: WatchConfig) {
  if (
    !getEnabledToolIds().has("world_query") ||
    isToolIsolated(c.world, c.operation)
  )
    throw Error("读取未授权");
  const reg = getWorldRegistry();
  const card = await reg.card(c.world);
  if (
    !card?.source.instance ||
    !card.operations.some(
      (o) =>
        o.id === c.operation && o.kind === "query" && o.status === "enabled",
    )
  )
    throw Error("请选择有实例标识的只读查询");
  return JSON.stringify(fingerprintOf(card.source, card.cardRevision));
}

export async function check(
  w: Watch,
  read: () => Promise<QueryResult>,
  rules: () => KnowledgeRule[],
  save: () => void,
  now = Date.now(),
  timeout = 8000,
) {
  if (w.paused || w.next > now) return;
  if (w.remaining <= 0) {
    w.paused = "预算耗尽";
    save();
    return;
  }
  w.remaining--;
  w.next = now + w.minutes * 60000;
  save();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    approved(w, rules());
    const result = await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("timeout")), timeout);
      }),
    ]);
    if (w.paused) return;
    observe(w, result, rules(), Math.max(now, Date.now()));
    if (!w.remaining) w.paused = "预算耗尽";
  } catch {
    w.paused = "来源、授权、时效或规则异常，请重新核对";
    delete w.finding;
  } finally {
    clearTimeout(timer);
    save();
  }
}

export function watchRouter() {
  const router = express.Router();
  const file = path.resolve(".agentpod_watch.json");
  let state: Watch | undefined;
  function load() {
    if (!state && fs.existsSync(file))
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    return state;
  }
  function save() {
    if (!state) return;
    const tmp = file + "." + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  function view() {
    const w = load();
    if (!w?.finding) return w ?? null;
    const { finding, ...hidden } = w;
    try {
      approved(w, loadKnowledge().rules);
      if (
        Date.now() - Date.parse(finding.at) > w.minutes * 60000 ||
        isToolIsolated(w.world, w.operation) ||
        !getEnabledToolIds().has("world_query")
      )
        return hidden;
      return w;
    } catch {
      return hidden;
    }
  }
  router.get("/", (_req, res) => res.json(view()));
  router.post("/", async (req, res) => {
    try {
      const { action, id } = req.body ?? {};
      const w = load();
      if ((w?.id ?? null) !== id)
        return void res.status(409).json({ error: "订阅已变化，请刷新" });
      if (action === "start") {
        const { world, operation, ruleId, version, minutes, budget } = req.body;
        const config = { world, operation, ruleId, version, minutes, budget };
        validateWatch(config, req.body.consent);
        approved(config, loadKnowledge().rules);
        const fingerprint = await source(config);
        if (state !== w) throw Error("订阅已变化");
        state = {
          ...config,
          source: fingerprint,
          id: randomUUID(),
          next: 0,
          remaining: budget,
          paused: "",
        };
        try {
          save();
        } catch (e) {
          state = w;
          throw e;
        }
      } else if (w && action === "tick") {
        await check(
          w,
          async () => {
            if ((await source(w)) !== w.source || state !== w || w.paused)
              throw Error();
            const reg = getWorldRegistry();
            const result = await reg.query(
              w.world,
              { operation: w.operation, arguments: {} },
              { refs: new ReferenceLedger() },
            );
            if (reg !== getWorldRegistry() || (await source(w)) !== w.source)
              throw Error();
            return result;
          },
          () => loadKnowledge().rules,
          save,
        );
      } else if (
        w &&
        ["stop", "dismiss", "useful", "irrelevant"].includes(action)
      ) {
        if (action === "stop") w.paused = "已停用";
        else w.feedback = action;
        delete w.finding;
        save();
      } else throw Error();
      res.json(view());
    } catch {
      res
        .status(400)
        .json({ error: "未保存，请核对授权、规则版本、来源、频率与预算" });
    }
  });
  return router;
}
