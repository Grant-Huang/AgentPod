/**
 * 分析建议的服务端核验：每条建议先按配方组成规格，再走与生成、固化相同的 reviewDesktopScope。
 * 通过的才标为 verified；“如果你能提供 X”也用示例值真实算一次，算不出结果的不展示。
 */
import type { DesktopDesignSpec, SpecReadiness } from '../src/shared/desktopSpec.ts';
import {
  findOperation, matchDesktopTopics, readable, type DesktopSuggestion, type DesktopSuggestions, type SuggestionInput, type TopicBlock, type TopicInput, type TopicMatch,
} from '../src/shared/desktopSuggestions.ts';
import type { DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { reviewDesktopScope } from './desktopDataCheck.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import type { WorldRegistry } from './world/registry.ts';

type Args = Record<string, string | number | string[]>;
type Normalize = (raw: unknown, worlds: DesktopWorldOption[]) => DesktopDesignSpec;
const MAX_OPTIONS = 8;
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const PARALLEL = 3;

export class SuggestionInputError extends Error {}

/** 用户填的文字 → 来源参数；填错就说清楚怎么填，不猜 */
export function parseInputs(inputs: TopicInput[], values: Record<string, unknown>): Args {
  const out: Args = {};
  for (const input of inputs) {
    const raw = values[input.name];
    const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim().slice(0, 200) : '';
    if (!text) throw new SuggestionInputError(`请填写${input.label}，例如 ${input.example}`);
    if (input.kind === 'number') {
      const n = Number(text.replace(/,/g, ''));
      if (!Number.isFinite(n) || n <= 0) throw new SuggestionInputError(`${input.label}要填大于 0 的数字，例如 ${input.example}`);
      out[input.name] = n;
    } else if (input.kind === 'list') {
      out[input.name] = text.split(/[、,，\s]+/).filter(Boolean).slice(0, 10);
    } else out[input.name] = text;
  }
  return out;
}

/** 配方 → 规格。extra 是用户给的参数，按读取归属合并进去 */
function buildSpec(m: TopicMatch, extra: Array<{ read: string; args: Args }>, added: TopicBlock[], worlds: DesktopWorldOption[], normalize: Normalize): DesktopDesignSpec {
  const { topic, world, operations } = m;
  const blocks = [...added, ...topic.blocks];
  const labels = Object.fromEntries([topic.required, ...(topic.unlocks ?? [])].flatMap((g) => g?.inputs ?? []).map((i) => [i.name, i.label]));
  const used = extra.flatMap((e) => Object.entries(e.args).map(([k, v]) => `${labels[k] ?? k} ${Array.isArray(v) ? v.join('、') : v}`));
  return normalize({
    goal: topic.goal,
    sections: blocks.map((b) => b.label),
    metrics: [],
    bindings: Object.entries(topic.reads).map(([read, args]) => ({
      worldId: world.worldId, operationId: operations[read], reason: topic.label,
      arguments: Object.assign({}, args, ...extra.filter((e) => e.read === read).map((e) => e.args)),
    })),
    blocks: blocks.map((b) => ({
      id: b.id, label: b.label, worldId: world.worldId, operationId: operations[b.read], type: b.type, path: b.path,
      ...(b.columns ? { columns: Object.entries(b.columns).map(([key, label]) => ({ key, label })) } : {}),
      ...(b.derived ? { derived: b.derived } : {}), ...(b.chart ? { chart: b.chart } : {}),
    })),
    assumptions: used.length ? [`按用户提供的信息计算：${used.join('，')}`] : [],
  }, worlds);
}

/** 取嵌套数组里的编号或数值：`lots.lot_id` 表示逐项取 lots[].lot_id */
function collect(value: unknown, parts: string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => collect(v, parts));
  if (!parts.length) return (typeof value === 'string' && value.trim()) || typeof value === 'number' ? [String(value)] : [];
  return value && typeof value === 'object' ? collect((value as Record<string, unknown>)[parts[0]], parts.slice(1)) : [];
}

async function describeInputs(reg: WorldRegistry, m: TopicMatch, inputs: TopicInput[]): Promise<SuggestionInput[]> {
  return Promise.all(inputs.map(async ({ name, label, kind, example, optionsFrom }) => {
    if (!optionsFrom) return { name, label, kind, example };
    const operation = findOperation(m.world.operations.filter(readable), optionsFrom.read)?.id;
    const r = operation ? await reg.query(m.world.worldId, { operation, arguments: { ...m.topic.reads[optionsFrom.read] } }, { refs: new ReferenceLedger() }).catch(() => undefined) : undefined;
    const all = r && r.data.ok !== false ? [...new Set(collect(r.data, optionsFrom.path.split('.')))] : [];
    // 时点取最近的作首选
    const options = (kind === 'number' ? all.sort((a, b) => Number(b) - Number(a)) : all).slice(0, MAX_OPTIONS);
    return { name, label, kind, example: options[0] ?? example, ...(options.length ? { options } : {}) };
  }));
}

const exampleValues = (inputs: SuggestionInput[]) => Object.fromEntries(inputs.map((i) => [i.name, i.example]));

async function check(reg: WorldRegistry, worlds: DesktopWorldOption[], normalize: Normalize, m: TopicMatch): Promise<DesktopSuggestion> {
  const { topic, world } = m;
  const base = { id: `${topic.id}:${world.worldId}`, group: topic.group, label: topic.label, goal: topic.goal, worldId: world.worldId, worldLabel: world.label };
  const review = async (extra: Parameters<typeof buildSpec>[1], added: TopicBlock[] = []) => reviewDesktopScope(buildSpec(m, extra, added, worlds, normalize), worlds, reg);
  let required: SuggestionInput[] | undefined;
  let fixed: Parameters<typeof buildSpec>[1] = [];
  if (topic.required) {
    required = await describeInputs(reg, m, topic.required.inputs);
    // 没有来源里的真实候选值就无从试读：如实标明，不拿示例值冒充
    if (required.some((i) => !i.options)) return { ...base, status: 'needs_input', required };
    fixed = [{ read: topic.required.read, args: parseInputs(topic.required.inputs, exampleValues(required)) }];
  }
  const readiness = await review(fixed);
  if (readiness.state !== 'ready') return { ...base, status: 'no_data', reason: readiness.blockers[0], ...(required ? { required } : {}) };
  const unlocks: NonNullable<DesktopSuggestion['unlocks']> = [];
  for (const u of topic.unlocks ?? []) {
    const inputs = await describeInputs(reg, m, u.inputs);
    const proof = await review([...fixed, { read: u.read, args: parseInputs(u.inputs, exampleValues(inputs)) }], u.blocks);
    if (proof.state === 'ready') unlocks.push({ id: u.id, provide: u.provide, gain: u.gain, inputs });
  }
  return { ...base, status: 'verified', ...(required ? { required } : {}), ...(unlocks.length ? { unlocks } : {}) };
}

const cache = new WeakMap<WorldRegistry, { key: string; until: number; value: Promise<DesktopSuggestions> }>();

/** 带短缓存的核验清单。来源、操作开关或卡片变化会改变 key，立即重查 */
export function verifiedSuggestions(reg: WorldRegistry, worlds: DesktopWorldOption[], normalize: Normalize): Promise<DesktopSuggestions> {
  const key = JSON.stringify(worlds.map((w) => [w.worldId, w.source, w.unavailable, w.operations.map((o) => [o.id, o.status, o.disabledByPolicy, o.produces])]));
  const hit = cache.get(reg);
  if (hit && hit.key === key && Date.now() < hit.until) return hit.value;
  const value = (async () => {
    const { matches, missing } = matchDesktopTopics(worlds);
    const ready: DesktopSuggestion[] = new Array(matches.length);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let i = next++; i < matches.length; i = next++) ready[i] = await check(reg, worlds, normalize, matches[i]);
    }));
    return { ready, missing };
  })();
  const entry = { key, until: Date.now() + CACHE_MS, value };
  cache.set(reg, entry);
  // 有没通过的就早点重查，来源恢复或补数后能很快出现
  value.then((v) => { if (v.ready.some((r) => r.status === 'no_data')) entry.until = Date.now() + RETRY_MS; }, () => undefined);
  value.catch(() => { if (cache.get(reg)?.value === value) cache.delete(reg); });
  return value;
}

export interface SuggestionRequest { id: string; inputs?: Record<string, unknown>; unlocks?: string[] }

/** 点开建议：按用户给的信息组规格并重新试读，不经过模型 */
export async function startSuggestion(reg: WorldRegistry, worlds: DesktopWorldOption[], normalize: Normalize, req: SuggestionRequest, signal?: AbortSignal): Promise<{ reply: string; spec: DesktopDesignSpec; readiness: SpecReadiness }> {
  const match = matchDesktopTopics(worlds).matches.find((m) => `${m.topic.id}:${m.world.worldId}` === req.id);
  if (!match) throw new SuggestionInputError('这条建议依赖的接口已变化，请重新选择');
  const { topic } = match;
  const values = req.inputs ?? {};
  const extra: Parameters<typeof buildSpec>[1] = [];
  const added: TopicBlock[] = [];
  if (topic.required) extra.push({ read: topic.required.read, args: parseInputs(topic.required.inputs, values) });
  for (const u of topic.unlocks ?? []) {
    if (!req.unlocks?.includes(u.id)) continue;
    extra.push({ read: u.read, args: parseInputs(u.inputs, values) });
    added.push(...u.blocks);
  }
  const spec = buildSpec(match, extra, added, worlds, normalize);
  const readiness = await reviewDesktopScope(spec, worlds, reg, signal);
  const names = spec.blocks.map((b) => b.label).join('、');
  const reply = readiness.state === 'ready'
    ? `已用当前来源的数据试读通过：${names}。可以直接生成，也可以告诉我要增减什么。`
    : `这次没有通过试读：${readiness.blockers.slice(0, 3).join('；')}。请核对填写的内容，或换一个范围再试。`;
  return { reply, spec, readiness };
}

