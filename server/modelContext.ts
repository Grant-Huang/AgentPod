/**
 * 模型上下文窗口：设置页里填了就用填的；本地或自定义服务没填时试着从 /models 读取。
 * 读不到返回 undefined，调用方沿用固定的默认分量。
 */
import type { ModelEndpointConfig } from '../src/shared/types.ts';
import { resolveEndpointApiKey, resolveEndpointBaseUrl } from './gateway.ts';

/** 读取结果缓存十分钟，读不到也缓存，避免每一步都去探测 */
const TTL_MS = 10 * 60_000;
const detected = new Map<string, { at: number; value?: number }>();

/** /models 里一个模型条目的形状：vLLM 给 max_model_len，llama.cpp 给 meta.n_ctx */
type ModelsEntry = {
  id?: string;
  aliases?: string[];
  max_model_len?: unknown;
  meta?: { n_ctx?: unknown };
};

/** 匹配强度：id 完全对上 > alias 完全对上 > 路径片段对上 */
type MatchTier = 'exact' | 'alias' | 'segment';
const TIER_RANK: Record<MatchTier, number> = { exact: 3, alias: 2, segment: 1 };

/** 归一化模型标识：去掉前导 ./ 和结尾的 .gguf，方便按路径/文件名比对 */
function normalizeModelId(raw: string): string {
  return raw.trim().replace(/^\.\//, '').replace(/\.gguf$/i, '').toLowerCase();
}

/** 把模型 id 拆成路径片段；llama.cpp 不带 alias 时会用 GGUF 路径当 id */
function modelIdSegments(raw: string): string[] {
  return raw
    .split(/[\\/]+/)
    .map((s) => s.trim().replace(/\.gguf$/i, '').toLowerCase())
    .filter((s) => s && s !== '.');
}

/**
 * 这个模型条目对应的「单次请求可用窗口」。
 * - max_model_len：vLLM 明确给出的单请求上限。
 * - meta.n_ctx：llama.cpp 当前每个 slot 的实际窗口（统一 KV 池时也是每 slot 的额度）。
 * 刻意不用 context_length / meta.n_ctx_train：那是训练窗口，不是当前服务实际能给的额度。
 */
function entryContextWindow(entry: ModelsEntry): number | undefined {
  const maxLen = Number(entry.max_model_len);
  if (Number.isFinite(maxLen) && maxLen > 0) return Math.floor(maxLen);
  const nCtx = Number(entry.meta?.n_ctx);
  if (Number.isFinite(nCtx) && nCtx > 0) return Math.floor(nCtx);
  return undefined;
}

/**
 * 模型标识与某个 /models 条目的匹配强度。
 * 片段匹配用于 llama.cpp 直接把 GGUF 路径当 id 的情况：
 * qwen3.8-9b ↔ ./qwen3.8-9b/Qwen3.8-9B-Q5_K_M.gguf
 */
function matchTier(entry: ModelsEntry, target: string): MatchTier | undefined {
  const id = typeof entry.id === 'string' ? entry.id : undefined;
  const aliases = Array.isArray(entry.aliases) ? entry.aliases.filter((v): v is string => typeof v === 'string') : [];
  const ids = id ? [id] : [];
  if (id) {
    // id 本身就是最权威的标识
    if (normalizeModelId(id) === target) return 'exact';
  }
  for (const alias of aliases) {
    if (normalizeModelId(alias) === target) return 'alias';
  }
  const targetIsPath = target.includes('/');
  for (const candidate of [...ids, ...aliases]) {
    const segments = modelIdSegments(candidate);
    if (targetIsPath) {
      if (segments.join('/') === target) return 'segment';
    } else if (segments.includes(target)) {
      return 'segment';
    }
  }
  return undefined;
}

export async function resolveContextWindow(
  endpoint: ModelEndpointConfig,
  tier: 'lightweight' | 'escalation',
): Promise<number | undefined> {
  if (endpoint.contextWindow && endpoint.contextWindow > 0) return endpoint.contextWindow;
  if (endpoint.provider !== 'local' && endpoint.provider !== 'custom') return;
  const base = resolveEndpointBaseUrl(endpoint, tier);
  const key = base + '|' + endpoint.modelId;
  const hit = detected.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let value: number | undefined;
  try {
    const apiKey = resolveEndpointApiKey(endpoint.provider);
    const res = await fetch(base + '/models', {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(3000),
    });
    const data = res.ok ? ((await res.json()) as { data?: ModelsEntry[] }) : undefined;
    const entries = Array.isArray(data?.data) ? data.data : [];
    const target = normalizeModelId(endpoint.modelId);
    // 只在匹配强度最高的一层里挑；同层给出的窗口不一致说明认不准，不猜。
    let bestTier: MatchTier | undefined;
    let best: ModelsEntry[] = [];
    for (const entry of entries) {
      const tierOf = matchTier(entry, target);
      if (!tierOf) continue;
      if (bestTier === undefined || TIER_RANK[tierOf] > TIER_RANK[bestTier]) {
        bestTier = tierOf;
        best = [entry];
      } else if (tierOf === bestTier) {
        best.push(entry);
      }
    }
    const windows = new Set<number>();
    for (const entry of best) {
      const w = entryContextWindow(entry);
      if (w !== undefined) windows.add(w);
    }
    if (windows.size === 1) value = [...windows][0];
  } catch {
    // 探测失败不影响正常调用
  }
  detected.set(key, { at: Date.now(), value });
  return value;
}
