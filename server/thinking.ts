/**
 * Thinking（推理）强度的统一解析。
 *
 * 用户/档位给出统一等级（off/low/medium/high/max），本模块按 model-capabilities.json
 * （及可选的 .agentpod_model_overrides.json）把它翻译成该模型实际需要的请求参数。
 * 原则：
 *  - 轻量档默认 off，重推理档默认 high（条目可用 defaults 覆盖）；
 *  - 模型不支持的等级就近降级，绝不发送模型会报错的值；非 off 的请求不会降成 off；
 *  - 未收录的模型不发送任何思考参数（由模型自行决定）；
 *  - applyOnDefault=false 的条目只在用户手动选择时才发送。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StepRuntime } from '../src/shared/stepRuntime.ts';
import type { ModelEndpointConfig, ThinkingEffort, ThinkingSetting } from '../src/shared/types.ts';

export type Tier = 'lightweight' | 'escalation';
export const THINKING_ORDER: ThinkingEffort[] = ['off', 'low', 'medium', 'high', 'max'];
const GEMINI_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH']);

export interface CapabilityEntry {
  id: string;
  providers: string[];
  match: string;
  style?: 'patch' | 'gemini';
  /** patch 风格：等级 → 请求体补丁；gemini 风格：等级 → ThinkingLevel 名 */
  levels: Partial<Record<ThinkingEffort, Record<string, unknown> | string>>;
  applyOnDefault?: boolean;
  defaults?: Partial<Record<Tier, ThinkingEffort>>;
  note?: string;
}

export interface ThinkingResolution {
  known: boolean;
  entryId?: string;
  supported: ThinkingEffort[];
  /** 该档位的默认等级（未经能力约束） */
  defaultLevel: ThinkingEffort;
  /** 实际采用的等级（经降级）；未收录模型为 undefined */
  applied?: ThinkingEffort;
  clamped: boolean;
  /** 本次请求是否真的会发送思考参数 */
  willSend: boolean;
  patch?: Record<string, unknown>;
  geminiLevel?: string;
  note?: string;
}

const DEFAULT_LEVEL: Record<Tier, ThinkingEffort> = { lightweight: 'off', escalation: 'high' };

// ───────────────────────── 加载与校验 ─────────────────────────

function validateEntry(raw: any, source: string): CapabilityEntry | null {
  const fail = (why: string) => {
    console.warn(`[thinking] 忽略无效条目（${source}）：${why}`);
    return null;
  };
  if (!raw || typeof raw !== 'object') return fail('不是对象');
  if (typeof raw.id !== 'string' || !raw.id) return fail('缺少 id');
  if (!Array.isArray(raw.providers) || raw.providers.length === 0) return fail(`${raw.id}: providers 无效`);
  try {
    new RegExp(raw.match, 'i');
  } catch {
    return fail(`${raw.id}: match 不是合法正则`);
  }
  if (!raw.levels || typeof raw.levels !== 'object') return fail(`${raw.id}: 缺少 levels`);
  const style = raw.style === 'gemini' ? 'gemini' : 'patch';
  const levels: CapabilityEntry['levels'] = {};
  for (const [k, v] of Object.entries(raw.levels)) {
    if (!THINKING_ORDER.includes(k as ThinkingEffort)) return fail(`${raw.id}: 未知等级 ${k}`);
    if (style === 'gemini') {
      if (typeof v !== 'string' || !GEMINI_LEVELS.has(v)) return fail(`${raw.id}: ${k} 不是合法的 Gemini 等级`);
    } else if (!v || typeof v !== 'object' || Array.isArray(v)) {
      return fail(`${raw.id}: ${k} 的补丁必须是对象`);
    }
    levels[k as ThinkingEffort] = v as any;
  }
  if (Object.keys(levels).length === 0) return fail(`${raw.id}: levels 为空`);
  return {
    id: raw.id,
    providers: raw.providers.map(String),
    match: raw.match,
    style,
    levels,
    applyOnDefault: raw.applyOnDefault !== false,
    defaults: raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : undefined,
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

function readEntries(file: string, source: string): CapabilityEntry[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : parsed?.entries;
    if (!Array.isArray(list)) return [];
    return list.map((e: unknown) => validateEntry(e, source)).filter((e): e is CapabilityEntry => Boolean(e));
  } catch (err: any) {
    if (err?.code !== 'ENOENT') console.warn(`[thinking] 读取 ${source} 失败：${err?.message}`);
    return [];
  }
}

const BUILTIN_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'model-capabilities.json');
let builtinCache: CapabilityEntry[] | null = null;
let overrideCache: { file: string; mtime: number; entries: CapabilityEntry[] } | null = null;

/** 覆盖文件路径：AGENTPOD_MODEL_OVERRIDES_FILE 优先（空字符串表示不使用） */
function overrideFile(): string {
  const env = process.env.AGENTPOD_MODEL_OVERRIDES_FILE;
  return env !== undefined ? env : path.resolve(process.cwd(), '.agentpod_model_overrides.json');
}

/** 覆盖条目优先于内置条目；覆盖文件按 mtime 热加载 */
export function loadCapabilityEntries(): CapabilityEntry[] {
  builtinCache ??= readEntries(BUILTIN_FILE, 'model-capabilities.json');
  const file = overrideFile();
  let overrides: CapabilityEntry[] = [];
  if (file) {
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (!overrideCache || overrideCache.file !== file || overrideCache.mtime !== mtime) {
        overrideCache = { file, mtime, entries: readEntries(file, path.basename(file)) };
      }
      overrides = overrideCache.entries;
    } catch {
      overrideCache = null; // 文件不存在
    }
  }
  return [...overrides, ...builtinCache];
}

// ───────────────────────── 解析 ─────────────────────────

/** 把请求的等级就近降级到模型支持的集合：非 off 不降成 off；等距取更高档；off 不支持时取最低档 */
export function clampThinking(level: ThinkingEffort, supported: ThinkingEffort[]): ThinkingEffort {
  if (supported.includes(level)) return level;
  const idx = (l: ThinkingEffort) => THINKING_ORDER.indexOf(l);
  let pool = supported;
  if (level !== 'off' && supported.some((l) => l !== 'off')) pool = supported.filter((l) => l !== 'off');
  if (level === 'off') return [...pool].sort((a, b) => idx(a) - idx(b))[0];
  return [...pool].sort((a, b) => {
    const da = Math.abs(idx(a) - idx(level));
    const db = Math.abs(idx(b) - idx(level));
    return da - db || idx(b) - idx(a); // 等距取更高档
  })[0];
}

function findEntry(endpoint: ModelEndpointConfig): CapabilityEntry | undefined {
  return loadCapabilityEntries().find(
    (e) =>
      (e.providers.includes('*') || e.providers.includes(endpoint.provider)) &&
      new RegExp(e.match, 'i').test(endpoint.modelId || '')
  );
}

export function resolveThinking(endpoint: ModelEndpointConfig, tier: Tier): ThinkingResolution {
  const entry = findEntry(endpoint);
  if (!entry) {
    return { known: false, supported: [], defaultLevel: DEFAULT_LEVEL[tier], clamped: false, willSend: false };
  }
  const supported = THINKING_ORDER.filter((l) => entry.levels[l] !== undefined);
  const defaultLevel = entry.defaults?.[tier] ?? DEFAULT_LEVEL[tier];
  const setting: ThinkingSetting = endpoint.thinking ?? 'default';
  const usedDefault = setting === 'default';
  const requested: ThinkingEffort = usedDefault ? defaultLevel : setting;
  const applied = clampThinking(requested, supported);
  const willSend = !usedDefault || entry.applyOnDefault !== false;
  const value = entry.levels[applied]!;
  return {
    known: true,
    entryId: entry.id,
    supported,
    defaultLevel,
    applied,
    clamped: applied !== requested,
    willSend,
    note: entry.note,
    ...(willSend
      ? entry.style === 'gemini'
        ? { geminiLevel: value as string }
        : { patch: value as Record<string, unknown> }
      : {}),
  };
}

/** 执行记录用：这次调用实际下发的思考档位；没有下发参数时为 'auto' */
export function stepThinking(endpoint: ModelEndpointConfig, tier: Tier): ThinkingEffort | 'auto' {
  const r = resolveThinking(endpoint, tier);
  return r.willSend && r.applied ? r.applied : 'auto';
}

/** Native 模型步骤的运行摘要 */
export function nativeRuntime(endpoint: ModelEndpointConfig, tier: Tier): StepRuntime {
  return { agent: 'native', thinking: stepThinking(endpoint, tier) };
}

/** 把补丁深度合并进请求体（对象递归合并，其余覆盖） */
export function deepMerge(target: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      deepMerge(target[k], v);
    } else {
      target[k] = v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
    }
  }
  return target;
}
