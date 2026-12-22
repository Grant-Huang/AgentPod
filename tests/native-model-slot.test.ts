/**
 * 可选的 Native 模型位（settings.native）：
 *  - 未配置时 Native 沿用轻量档（行为不变）；
 *  - 配置后意图路由仍走轻量小模型，执行走 Native 模型；
 *  - A/B 对照以两档模型或思考强度为变量时，不能被 native 盖掉。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { resolveSide } from '../src/shared/experiment.ts';
import { runHarnessSession } from '../server/harness.ts';

/** 假模型端点：记录每次请求使用的模型名，固定返回纯文本（不调用工具） */
async function run(native?: string) {
  const models: string[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      models.push(JSON.parse(b).model);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '好的。' } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const endpoint = (modelId: string) => ({ provider: 'local' as const, modelId, baseUrl: url });
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt: '搜索今日 AI 领域最新重要新闻并附参考来源',
      history: [],
      settings: {
        lightweight: endpoint('small'),
        escalation: endpoint('large'),
        ...(native ? { native: endpoint(native) } : {}),
        maxSteps: 3,
        sqlErrorThreshold: 2,
        autoEscalate: false,
      },
      emit: (e) => events.push(e),
    });
  } finally {
    server.close();
  }
  const route = events.find((e) => e.type === 'route') as Extract<StreamEvent, { type: 'route' }>;
  return { models, route };
}

describe('Native 模型位', () => {
  it('未配置时沿用轻量档', async () => {
    const r = await run();
    assert.equal(r.route.modelId, 'small');
    assert.ok(r.models.every((m) => m === 'small'));
  });

  it('配置后执行走 Native 模型', async () => {
    const r = await run('medium');
    assert.equal(r.route.modelId, 'medium');
    assert.equal(r.models.at(-1), 'medium');
    assert.ok(!r.models.includes('large'));
  });

  it('A/B 以模型或思考强度为变量时清掉 native，其他变量保留', () => {
    const base: GatewaySettings = { ...DEFAULT_GATEWAY_SETTINGS, native: DEFAULT_GATEWAY_SETTINGS.escalation };
    const { lightweight, escalation } = DEFAULT_GATEWAY_SETTINGS;
    const model = { variable: 'model' as const, lightweight, escalation };
    const thinking = { variable: 'thinking' as const, lightweight: 'low' as const, escalation: 'high' as const };
    for (const v of [model, thinking]) {
      assert.equal(resolveSide({ base, a: v, b: v } as never, 'a').settings.native, undefined);
    }
    const skill = { variable: 'skill' as const, enabled: false };
    assert.deepEqual(resolveSide({ base, a: skill, b: skill } as never, 'a').settings.native, base.native);
  });
});
