import type { TokenUsage } from './types.ts';

export const tokenBuckets = [
  'newInputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'completionTokens',
] as const;
export const tokenLabels = ['新增输入', '缓存命中', '缓存写入', '模型输出'] as const;
export type TokenPrices = Partial<Record<(typeof tokenBuckets)[number], number>>;

/** A missing cache counter in any call makes that aggregate unknown. */
export function sumUsage(a: TokenUsage | undefined, b: TokenUsage): TokenUsage {
  if (!a?.totalTokens) return { ...b };
  const result: TokenUsage = {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
  for (const key of tokenBuckets) {
    if (a[key] !== undefined && b[key] !== undefined) result[key] = a[key] + b[key];
    else if (key !== 'completionTokens' && key in a) result[key] = undefined;
  }
  return result;
}

export function estimatedCost(usage: TokenUsage, prices?: TokenPrices) {
  let total = 0;
  for (const key of tokenBuckets) {
    const price = prices?.[key];
    const count = usage[key];
    if (count === undefined || typeof price !== 'number' || !Number.isFinite(price) || price < 0)
      return undefined;
    total += count * price;
  }
  return total / 1_000_000;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** OpenAI prompt_tokens includes cached tokens. Anthropic input_tokens excludes cache reads and writes. */
export function gatewayUsage(raw: Record<string, any>): TokenUsage {
  const input = count(raw.prompt_tokens);
  const separate = input === undefined && count(raw.input_tokens) !== undefined && !raw.input_tokens_details;
  const hit = count(
    raw.prompt_tokens_details?.cached_tokens ??
      raw.prompt_cache_hit_tokens ??
      raw.cache_read_input_tokens ??
      raw.cached_tokens ??
      raw.input_tokens_details?.cached_tokens,
  );
  const write = count(raw.cache_creation_input_tokens ?? raw.prompt_tokens_details?.cache_write_tokens);
  const promptTokens = input ?? (count(raw.input_tokens) ?? 0) + (separate ? (hit ?? 0) + (write ?? 0) : 0);
  const completionTokens = count(raw.completion_tokens ?? raw.output_tokens) ?? 0;
  const usage: TokenUsage = {
    promptTokens,
    completionTokens,
    totalTokens: count(raw.total_tokens) || promptTokens + completionTokens,
  };
  if (hit !== undefined) usage.cacheReadTokens = hit;
  if (write !== undefined) usage.cacheWriteTokens = write;
  const fresh = separate
    ? count(raw.input_tokens)
    : (count(raw.prompt_cache_miss_tokens) ??
      (hit === undefined ? undefined : promptTokens - hit - (write ?? 0)));
  if (fresh !== undefined && fresh >= 0) usage.newInputTokens = fresh;
  return usage;
}
