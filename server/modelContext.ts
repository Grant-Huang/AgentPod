/**
 * 模型上下文窗口：设置页里填了就用填的；本地或自定义服务没填时试着从 /models 读取。
 * 读不到返回 undefined，调用方沿用固定的默认分量。
 */
import type { StepRuntime } from '../src/shared/stepRuntime.ts';
import type { GatewaySettings, ModelEndpointConfig } from '../src/shared/types.ts';
import { resolveEndpointApiKey, resolveEndpointBaseUrl } from './gateway.ts';
import { stepThinking } from './thinking.ts';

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

/** 只读设置值和已有的探测结果（过期的也可用于展示），不发请求 */
function knownContextWindow(endpoint: ModelEndpointConfig, tier: 'lightweight' | 'escalation'): number | undefined {
  if (endpoint.contextWindow && endpoint.contextWindow > 0) return endpoint.contextWindow;
  if (endpoint.provider !== 'local' && endpoint.provider !== 'custom') return;
  return detected.get(resolveEndpointBaseUrl(endpoint, tier) + '|' + endpoint.modelId)?.value;
}

/** 收到请求时在后台预读各模型位的窗口，供后面的执行记录显示；不等待结果，不拖慢回答 */
export function warmContextWindows(settings: GatewaySettings): void {
  void resolveContextWindow(settings.lightweight, 'lightweight').catch(() => undefined);
  if (settings.native?.modelId?.trim()) void resolveContextWindow(settings.native, 'lightweight').catch(() => undefined);
  void resolveContextWindow(settings.escalation, 'escalation').catch(() => undefined);
}

/** Native 模型步骤的运行摘要：思考档位与上下文窗口（窗口未知时省略） */
export function nativeRuntime(endpoint: ModelEndpointConfig, tier: 'lightweight' | 'escalation'): StepRuntime {
  return { agent: 'native', thinking: stepThinking(endpoint, tier), window: knownContextWindow(endpoint, tier) };
}
