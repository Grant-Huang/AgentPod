/**
 * 分析建议的服务端核验：每条建议先按配方组成规格，再走与生成、固化相同的 reviewDesktopScope。
 * 通过的才标为 verified；“如果你能提供 X”也用示例值真实算一次，算不出结果的不展示。
 */
import type { DesktopDesignSpec, SpecReadiness } from '../src/shared/desktopSpec.ts';
import {
  findOperation, matchDesktopTopics, readable, type DesktopSuggestion, type PickedOption, type DesktopSuggestions, type SuggestionInput, type TopicBlock, type TopicInput, type TopicMatch,
} from '../src/shared/desktopSuggestions.ts';
import type { DesktopWorldOption } from '../src/shared/desktopTypes.ts';
import { formatInstant } from '../src/shared/instant.ts';
import { reviewDesktopScope } from './desktopDataCheck.ts';
import { readRemainingPages, type Args as QueryArgs } from './queryPages.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import type { WorldRegistry } from './world/registry.ts';

type Args = Record<string, string | number | string[]>;
/** 用户给的信息：归属哪项读取、换成的来源参数，以及写进假设里的原话 */
interface Given { read: string; args: Args; facts: string[] }
export type Normalize = (raw: unknown, worlds: DesktopWorldOption[]) => DesktopDesignSpec;
const MAX_OPTIONS = 8;
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 30_000;
const PARALLEL = 3;

export class SuggestionInputError extends Error {}
const fail = (message: string): never => { throw new SuggestionInputError(message); };

/** 用户填的时刻 → 来源参数。接受界面显示的写法和 RFC 3339；没写偏移就不猜时区 */
function parseInstantInput(text: string): string | undefined {
  const hit = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?\s*(Z|UTC|[+-]\d{2}:\d{2})$/i.exec(text);
  if (!hit) return undefined;
  const at = `${hit[1]}T${hit[2]}${hit[3] ?? ':00'}${/^(?:Z|UTC)$/i.test(hit[4]) ? 'Z' : hit[4]}`;
  return Number.isFinite(Date.parse(at)) ? at : undefined;
}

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
    } else if (input.kind === 'instant') {
      out[input.name] = parseInstantInput(text) ?? fail(`${input.label}要写明日期、钟点和时区偏移，例如 ${input.example}`);
    } else if (input.kind === 'list') {
      out[input.name] = text.split(/[、,，\s]+/).filter(Boolean).slice(0, 10);
    } else out[input.name] = text;
  }
  return out;
}

/** 配方 → 规格。extra 是用户给的参数，按读取归属合并进去 */
function buildSpec(m: TopicMatch, extra: Given[], added: TopicBlock[], worlds: DesktopWorldOption[], normalize: Normalize): DesktopDesignSpec {
  const { topic, world, operations } = m;
  const blocks = [...added, ...topic.blocks];
  const used = extra.flatMap((e) => e.facts);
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
      ...(b.expand ? { expand: b.expand } : {}),
      ...(b.columns ? { columns: Object.entries(b.columns).map(([key, label]) => ({ key, label, ...(b.values?.[key] ? { values: b.values[key] } : {}) })) } : {}),
      ...(b.derived ? { derived: b.derived } : {}), ...(b.chart ? { chart: b.chart } : {}),
    })),
    assumptions: used.length ? [`按用户提供的信息计算：${used.join('，')}`] : [],
  }, worlds);
}

/** 取嵌套数组里的编号：`lots.lot_id` 表示逐项取 lots[].lot_id */
function collect(value: unknown, parts: string[]): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => collect(v, parts));
  if (!parts.length) return typeof value === 'string' && value.trim() ? [value] : [];
  return value && typeof value === 'object' ? collect((value as Record<string, unknown>)[parts[0]], parts.slice(1)) : [];
}

const segments = (path: string) => path.split('.').filter(Boolean);

/** 读出候选所在的回包；没有这项读取、读取失败或来源拒绝时为空。给出 listKey 时续读该列表的后续各页，免得漏掉后面的候选 */
async function readOptions(reg: WorldRegistry, m: TopicMatch, read: string, listKey?: string): Promise<Record<string, unknown> | undefined> {
  const op = findOperation(m.world.operations.filter(readable), read);
  if (!op) return undefined;
  const refs = new ReferenceLedger();
  const args = { ...m.topic.reads[read] };
  const query = (a: QueryArgs) => reg.query(m.world.worldId, { operation: op.id, arguments: a }, { refs });
  const r = await query(args).then((first) => (listKey ? readRemainingPages(first, args, listKey, query, Date.now, op.parameters) : first)).catch(() => undefined);
  return r && r.data.ok !== false ? r.data as Record<string, unknown> : undefined;
}

/** 整行候选：取出数组并换成“显示文字 + 参数” */
async function pickedOptions(reg: WorldRegistry, m: TopicMatch, input: TopicInput): Promise<PickedOption[]> {
  const { read, path, pick } = input.optionsFrom!;
  const rows = segments(path).reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), await readOptions(reg, m, read, segments(path)[0]));
  return Array.isArray(rows) ? pick!(rows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')) : [];
}

/** 用户填的内容 → 来源参数。整行候选要重新读一遍来源再对上，不解析用户的文字、也不信前端传来的参数 */
async function resolveInputs(reg: WorldRegistry, m: TopicMatch, read: string, inputs: TopicInput[], values: Record<string, unknown>): Promise<Given> {
  const args = parseInputs(inputs, values);
  const facts = inputs.map((i) => { const v = args[i.name]; return `${i.label} ${Array.isArray(v) ? v.join('、') : v}`; });
  for (const input of inputs) {
    if (!input.optionsFrom?.pick) continue;
    const hit = (await pickedOptions(reg, m, input)).find((o) => o.label === args[input.name]);
    if (!hit) throw new SuggestionInputError(`${input.label}请从列出的选项里选`);
    delete args[input.name];
    Object.assign(args, hit.args);
  }
  return { read, args, facts };
}

async function describeInputs(reg: WorldRegistry, m: TopicMatch, inputs: TopicInput[]): Promise<SuggestionInput[]> {
  return Promise.all(inputs.map(async ({ name, label, kind, example, optionsFrom }) => {
    if (!optionsFrom) return { name, label, kind, example };
    if (kind === 'instant') {
      // 示例用来源当前窗口的起点，保证照填就读得到；不当成候选列出，用户可以填更早的时刻
      const from = collect(await readOptions(reg, m, optionsFrom.read), segments(optionsFrom.path))[0];
      return { name, label, kind, example: from ? formatInstant(from) : example, ...(from ? { exampleArgs: { [name]: from } } : {}) };
    }
    const options = [...new Set(collect(await readOptions(reg, m, optionsFrom.read), segments(optionsFrom.path)))].slice(0, MAX_OPTIONS);
    return { name, label, kind, example: options[0] ?? example, ...(options.length ? { options } : {}) };
  }));
}

const exampleValues = (inputs: SuggestionInput[]) => Object.fromEntries(inputs.map((i) => [i.name, i.example]));

async function check(reg: WorldRegistry, worlds: DesktopWorldOption[], normalize: Normalize, m: TopicMatch): Promise<DesktopSuggestion> {
  const { topic, world } = m;
  const base = { id: `${topic.id}:${world.worldId}`, group: topic.group, label: topic.label, goal: topic.goal, worldId: world.worldId, worldLabel: world.label, ...(world.domainId ? { domain: world.domainId } : {}) };
  const review = async (extra: Given[], added: TopicBlock[] = []) => reviewDesktopScope(buildSpec(m, extra, added, worlds, normalize), worlds, reg);
  let required: SuggestionInput[] | undefined;
  let fixed: Given[] = [];
  let note: string | undefined;
  const segment = topic.required?.inputs.find((i) => i.optionsFrom?.pick);
  if (topic.required && segment) {
    // 整行候选逐个试算，只列算得出的；没列入的写明，免得用户以为来源没有
    const { read } = topic.required;
    const { name, label, kind } = segment;
    const options = await pickedOptions(reg, m, segment);
    if (!options.length) return { ...base, status: 'no_data', reason: `来源没有给出可选的${label}` };
    const good: PickedOption[] = [];
    const bad: string[] = [];
    let blocker: string | undefined;
    for (const o of options) {
      const r = await review([{ read, args: o.args, facts: [`${label} ${o.label}`] }]);
      if (r.state === 'ready') good.push(o); else { bad.push(o.label); blocker ??= r.blockers[0]; }
    }
    if (!good.length) return { ...base, status: 'no_data', reason: blocker };
    required = [{ name, label, kind, example: good[0].label, options: good.map((o) => o.label), exampleArgs: good[0].args }];
    if (bad.length) note = `现在算不出、没有列入：${bad.join('；')}`;
    fixed = [{ read, args: good[0].args, facts: [`${label} ${good[0].label}`] }];
  } else if (topic.required) {
    required = await describeInputs(reg, m, topic.required.inputs);
    // 没有来源里的真实候选值就无从试读：如实标明，不拿示例值冒充
    if (required.some((i) => !i.options)) return { ...base, status: 'needs_input', required };
    fixed = [await resolveInputs(reg, m, topic.required.read, topic.required.inputs, exampleValues(required))];
  }
  // 整行候选上面已经逐个试算过，不重复读
  const readiness = segment ? undefined : await review(fixed);
  if (readiness && readiness.state !== 'ready') return { ...base, status: 'no_data', reason: readiness.blockers[0], ...(required ? { required } : {}) };
  const unlocks: NonNullable<DesktopSuggestion['unlocks']> = [];
  for (const u of topic.unlocks ?? []) {
    const inputs = await describeInputs(reg, m, u.inputs);
    const proof = await review([...fixed, await resolveInputs(reg, m, u.read, u.inputs, exampleValues(inputs))], u.blocks);
    if (proof.state === 'ready') unlocks.push({ id: u.id, provide: u.provide, gain: u.gain, inputs });
  }
  return { ...base, status: 'verified', ...(required ? { required } : {}), ...(note ? { note } : {}), ...(unlocks.length ? { unlocks } : {}) };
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
  const extra: Given[] = [];
  const added: TopicBlock[] = [];
  if (topic.required) extra.push(await resolveInputs(reg, match, topic.required.read, topic.required.inputs, values));
  for (const u of topic.unlocks ?? []) {
    if (!req.unlocks?.includes(u.id)) continue;
    extra.push(await resolveInputs(reg, match, u.read, u.inputs, values));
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

