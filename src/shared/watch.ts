export type WatchConfig = {
  world: string;
  operation: string;
  ruleId: string;
  version: number;
  minutes: number;
  budget: number;
};
export type Finding = {
  at: string;
  window: string;
  scope: string;
  metric: string;
  value: number;
  unit: string;
  threshold: number;
  reason: string;
};
export type Watch = WatchConfig & {
  id: string;
  source: string;
  next: number;
  remaining: number;
  paused: string;
  activeWindow?: string;
  finding?: Finding;
  feedback?: string;
  advice?: string;
  lastAt?: number;
};
export function evidence(w: Watch) {
  const f = w.finding;
  return f
    ? [
        w.world,
        w.operation,
        w.ruleId + "@" + w.version,
        f.scope,
        f.window,
        f.at,
        f.metric + " " + f.value + " " + f.unit,
        "基准 " + f.threshold + " " + f.unit,
        f.reason,
        "原因尚未核实",
      ].join(" · ")
    : "";
}
