/**
 * 可选的桌面设计模型位（settings.desktop）：
 *  - 未配置或模型名为空时跟随复杂任务模型（行为不变）；
 *  - 配置后设计对话实际使用它，思考强度仍强制为 high，已配置的 max 保留。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GatewaySettings, ModelEndpointConfig } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS, desktopDesignEndpoint } from '../src/shared/types.ts';
import { runDesignTurn } from '../server/desktopDesigner.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const escalation: ModelEndpointConfig = { provider: 'gemini', modelId: 'gemini-4-hydrogen' };
const desktop: ModelEndpointConfig = { provider: 'local', modelId: 'qwen4-35b-a3b', thinking: 'low' };
const base: GatewaySettings = { ...DEFAULT_GATEWAY_SETTINGS, escalation };

/** 跑一轮设计对话（模型桩），返回首次调用实际收到的端点 */
async function usedEndpoint(settings: GatewaySettings) {
  const seen: ModelEndpointConfig[] = [];
  await runDesignTurn({
    messages: [{ role: 'user', text: '做工单看板' }],
    endpoint: desktopDesignEndpoint(settings),
    reg: new WorldRegistry(),
    invokeModel: async (req) => {
      seen.push(req.endpoint);
      return { text: JSON.stringify({ reply: '好', spec: { goal: '工单看板' } }), toolCalls: [] };
    },
  });
  assert.ok(seen.length > 0, '应调用模型');
  return seen[0];
}

describe('桌面设计模型位', () => {
  it('未指定或模型名为空时跟随复杂任务模型', () => {
    assert.equal(desktopDesignEndpoint(base), escalation);
    assert.equal(desktopDesignEndpoint({ ...base, desktop: { ...desktop, modelId: ' ' } }), escalation);
  });

  it('指定后设计对话使用它，低思考强度提升到 high', async () => {
    const used = await usedEndpoint({ ...base, desktop });
    assert.equal(used.modelId, desktop.modelId);
    assert.equal(used.thinking, 'high');
  });

  it('已配置的 max 保留', async () => {
    assert.equal((await usedEndpoint({ ...base, desktop: { ...desktop, thinking: 'max' } })).thinking, 'max');
  });
});
