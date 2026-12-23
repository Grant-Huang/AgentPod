/**
 * 模型上下文窗口：设置页里填了就用填的；本地或自定义服务没填时试着从 /models 读取。
 * 读不到返回 undefined，调用方沿用固定的默认分量。
 */
import type { ModelEndpointConfig } from '../src/shared/types.ts';
import { resolveEndpointApiKey, resolveEndpointBaseUrl } from './gateway.ts';

/** 读取结果缓存十分钟，读不到也缓存，避免每一步都去探测 */
const TTL_MS = 10 * 60_000;
const detected = new Map<string, { at: number; value?: number }>();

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
    const data = res.ok ? ((await res.json()) as { data?: { id?: string; max_model_len?: unknown }[] }) : undefined;
    // vLLM 在模型条目里给 max_model_len；其他服务没有这个字段时按读不到处理
    const length = Number(data?.data?.find((m) => m.id === endpoint.modelId)?.max_model_len);
    if (Number.isFinite(length) && length > 0) value = length;
  } catch {
    // 探测失败不影响正常调用
  }
  detected.set(key, { at: Date.now(), value });
  return value;
}
