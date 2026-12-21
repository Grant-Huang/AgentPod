import assert from 'node:assert/strict';
import { it } from 'node:test';
import { estimatedCost, gatewayUsage, sumUsage } from '../src/shared/tokenUsage.ts';
import { compareMetrics, computeSideMetrics } from '../src/shared/metrics.ts';
import {
  DEFAULT_GATEWAY_SETTINGS,
  DEFAULT_PI_CONFIG,
  type ChatMessage,
  type StreamEvent,
} from '../src/shared/types.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { documentContext } from '../server/exec/piContext.ts';

const usage = gatewayUsage({
  prompt_tokens: 1000,
  completion_tokens: 100,
  prompt_tokens_details: { cached_tokens: 600, cache_write_tokens: 100 },
});
const prices = { newInputTokens: 10, cacheReadTokens: 1, cacheWriteTokens: 12, completionTokens: 20 };
it('新增输入扣除缓存，写入与命中独立；多轮、缺失字段与零值', () => {
  assert.deepEqual(usage, {
    promptTokens: 1000,
    completionTokens: 100,
    totalTokens: 1100,
    newInputTokens: 300,
    cacheReadTokens: 600,
    cacheWriteTokens: 100,
  });
  assert.deepEqual(
    gatewayUsage({
      input_tokens: 300,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 100,
      output_tokens: 100,
    }),
    usage,
  );
  assert.equal(
    gatewayUsage({ prompt_tokens: 100, prompt_cache_hit_tokens: 20, prompt_cache_miss_tokens: 80 })
      .newInputTokens,
    80,
  );
  assert.equal(gatewayUsage({ prompt_tokens: 100, cached_tokens: 50 }).newInputTokens, 50);
  const two = sumUsage(usage, usage);
  assert.equal(two.cacheReadTokens, 1200);
  assert.equal(two.totalTokens, 2200);
  const unknown = sumUsage(two, gatewayUsage({ prompt_tokens: 5, completion_tokens: 2 }));
  assert.equal(unknown.cacheReadTokens, undefined);
  assert.equal(unknown.newInputTokens, undefined);
  assert.equal(estimatedCost(unknown, prices), undefined);
  assert.equal(estimatedCost(usage, prices), 0.0068);
  const side = (data: ReturnType<typeof gatewayUsage>) => computeSideMetrics({ usage: data } as ChatMessage);
  const rows = compareMetrics(side(usage), side({ ...two, cacheReadTokens: 0 }));
  const table = rows.filter((r) => r.unit === 'tok').map((r) => [r.label, r.a, r.b]);
  assert.deepEqual(table, [
    ['总 Token', 1100, 2200],
    ['新增输入', 300, 600],
    ['缓存命中', 600, 0],
    ['缓存写入', 100, 200],
    ['模型输出', 100, 200],
  ]);
  assert.equal(rows.find((r) => r.id === 'cacheReadTokens')?.better, null);
});

it('Pi 的费用限制与总 Token 独立，失败任务保留 Direct 和 Pi 的四项累计', async () => {
  const m = new TaskManager({
    file: null,
    getRunner: () => ({
      tier: 'pi',
      isAvailable: () => true,
      async run(ctx) {
        ctx.emit({ type: 'step_done', traceId: 'pi_model_1', usage, durationMs: 1 });
        ctx.signal.throwIfAborted();
        return { outcome: 'completed' };
      },
    }),
  });
  const { task } = m.create({
    tier: 'pi',
    prompt: 'x',
    conversationId: 'c',
    messageId: 'm',
    input: {
      docIds: [],
      history: [],
      prompt: 'x',
      directUsage: usage,
      settings: { ...DEFAULT_GATEWAY_SETTINGS, pi: { ...DEFAULT_PI_CONFIG, prices, maxCost: 0.006 } },
    },
  });
  const events: StreamEvent[] = [];
  await m.follow(task.taskId, { emit: (e) => events.push(e.event) });
  assert.match(task.error || '', /费用预算耗尽/);
  assert.equal(task.tokens, 1100);
  assert.equal(task.runs[0].piCost, estimatedCost(usage, prices));
  assert.deepEqual(events.filter((e) => e.type === 'task_update').at(-1)?.usage, sumUsage(usage, usage));
});

it('Pi 压缩大段写入和编辑，保留工具配对；可见读取区间去重，失效后允许重读', () => {
  const handlers: Record<string, (e: any) => any> = {};
  documentContext(() => 'prepare')({ on: (k: string, h: any) => (handlers[k] = h) });
  const input = { path: 'inputs/a.txt', offset: 10, limit: 20 };
  const read = { toolName: 'read', toolCallId: 'r', input, content: [{ type: 'text', text: '原始证据' }] };
  const call = handlers.tool_call;
  handlers.tool_result({ ...read, isError: true });
  assert.equal(call(read), undefined);
  handlers.tool_result(read);
  const calls = ['write', 'edit'].map((name, i) => ({
    type: 'toolCall',
    id: 'w' + i,
    name,
    arguments: { path: 'draft', content: 'z'.repeat(20000) },
  }));
  const messages = [
    { role: 'toolResult', ...read },
    { role: 'assistant', content: calls },
  ];
  const result = handlers.context({ messages });
  assert.ok(JSON.stringify(result).length < 1000);
  assert.equal(calls[0].arguments.content.length, 20000);
  assert.equal(result.messages[1].content[1].id, 'w1');
  assert.equal(call({ ...read, input: { ...input, offset: 12, limit: 2 } }).block, true);
  assert.equal(call({ ...read, input: { ...input, offset: 25 } }), undefined);
  handlers.context({ messages: [] });
  assert.equal(call(read), undefined);
  handlers.tool_result(read);
  call({ toolName: 'write' });
  assert.equal(call(read), undefined);
});
