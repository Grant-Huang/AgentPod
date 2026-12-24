/** 执行记录的运行摘要：格式、用量回填、总耗时，以及原文写作步骤带出的执行器与思考档位 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { reduceMessageWithStreamEvent } from '../src/shared/chatStreamReducer.ts';
import { formatElapsed, formatStepRuntime, formatStepUsage, formatTitleActor, formatTokenBreakdown, runsDurationMs } from '../src/shared/stepRuntime.ts';
import { settledPatch } from '../src/shared/taskRecovery.ts';
import { stepThinking } from '../server/thinking.ts';
import type { AgentRunRecord, ChatMessage, ChatTraceItem, StreamEvent } from '../src/shared/types.ts';

it('摘要按执行器、模型、思考排列', () => {
  assert.equal(formatStepRuntime({ agent: 'pi', thinking: 'off' }, 'glm-5.3-flash'), '(pi, glm-5.3-flash, 无思考)');
  assert.equal(
    formatStepRuntime({ agent: 'native', thinking: 'low' }, 'm'),
    '(native, m, 思考低)');
});

it('用量括号：输入、缓存命中、输出、任务累计；未知项写“—”或省略', () => {
  const usage = { promptTokens: 7421, completionTokens: 1549, totalTokens: 8970 };
  assert.equal(formatStepUsage({ ...usage, cacheReadTokens: 5120 }, { used: 351_998, limit: 676_067 }), '（输入 7421 缓存命中 5120 · 输出 1549 · 预算 676.1k 已用 52.1%）');
  assert.equal(formatStepUsage(usage), '（输入 7421 缓存命中 — · 输出 1549）');
});

it('折叠标题的括号：当前模型，Pi 加执行器名，不重复也不误标', () => {
  const step = (item: Partial<ChatTraceItem>): ChatTraceItem => ({ id: 'x', kind: 'model', label: '审核大纲', status: 'running', ...item });
  const native = { agent: 'native', thinking: 'off' } as const;
  const pi = { agent: 'pi', thinking: 'off' } as const;
  // 以标题对应的步骤为准，不用旧的 activeModel
  assert.equal(formatTitleActor('审核大纲', [step({ modelId: 'strong', runtime: native })], 'light'), '(strong)');
  // Pi 的工具步骤不带 runtime，沿用前面步骤的执行器
  assert.equal(formatTitleActor('读取文件', [step({ status: 'done', modelId: 'm', runtime: pi }), step({ label: '读取文件', modelId: 'm' })]), '(pi, m)');
  // 不调用模型的步骤不沿用上一步的模型；工具步骤显示发起它的模型
  assert.equal(formatTitleActor('停止后续审核', [step({ label: '停止后续审核' })], 'm'), '');
  assert.equal(formatTitleActor('查询订单', [step({ kind: 'sql', label: '查询订单' })], 'm'), '(m)');
  // 标题里已有模型名时不重复；结束后用整条回复的模型
  assert.equal(formatTitleActor('正在路由（m）', [step({ kind: 'route', label: '正在路由（m）', modelId: 'm' })], 'm'), '');
  assert.equal(formatTitleActor('通用问答', [step({ status: 'done', modelId: 'a' })], 'm'), '(m)');
});

it('缓存命中：没有返回写“—”，返回 0 写 0k；很小的非零值不显示成 0', () => {
  const usage = { promptTokens: 1000, completionTokens: 20, totalTokens: 1020 };
  assert.equal(formatTokenBreakdown(usage), '输入1k/输出<0.1k/缓存命中—');
  assert.equal(formatTokenBreakdown({ ...usage, cacheReadTokens: 0 }), '输入1k/输出<0.1k/缓存命中0k');
});

it('耗时以秒显示，满一分钟带分钟', () => {
  assert.equal(formatElapsed(6046), '6.0s');
  assert.equal(formatElapsed(59_990), '59.9s');
  assert.equal(formatElapsed(65_000), '1m 05s');
});

it('步骤结束后回填本次用量；路由步骤保留实际做路由的模型', () => {
  let message = { id: 'm', role: 'assistant', content: '' } as ChatMessage;
  const apply = (event: StreamEvent) => { message = reduceMessageWithStreamEvent(message, event); };
  const usage = { promptTokens: 39_377, completionTokens: 424, totalTokens: 39_801 };
  apply({ type: 'step', step: 1, maxSteps: 2, status: '全文通读', traceId: 't', phase: 'model', modelId: 'm', runtime: { agent: 'native', thinking: 'off' } });
  apply({ type: 'step_done', traceId: 't', durationMs: 1, usage, budget: { used: 50_000, limit: 80_000 } });
  assert.deepEqual(message.traces![0].usage, usage);
  assert.deepEqual(message.traces![0].budget, { used: 50_000, limit: 80_000 });
  apply({ type: 'step', step: 0, maxSteps: 2, status: '正在路由', traceId: 'trace_route', phase: 'route', modelId: 'light', runtime: { agent: 'native', thinking: 'off' } });
  apply({ type: 'route', intent: 'general_qa', tier: 'escalation', provider: 'custom', modelId: 'strong', reason: '', usage, durationMs: 5 });
  const route = message.traces!.find((t) => t.id === 'trace_route')!;
  assert.equal(route.modelId, 'light');
  assert.equal(route.runtime?.agent, 'native');
});

it('总耗时 = Direct 分派用时 + 任务各次运行之和；断流后核对任务得到同样结果', () => {
  const runs = [
    { startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:02.000Z' },
    // 两次运行之间空闲一小时，不计入
    { startedAt: '2026-01-01T01:00:00.000Z', endedAt: '2026-01-01T01:00:03.000Z' },
  ];
  assert.equal(runsDurationMs(runs), 5000);
  let message = { id: 'm', role: 'assistant', content: '', traces: [{ id: 'trace_direct_route', kind: 'route', label: 'r', durationMs: 700 }] } as unknown as ChatMessage;
  const settled = settledPatch(message, { state: 'completed', runs: runs as AgentRunRecord[] });
  message = reduceMessageWithStreamEvent(message, { type: 'task_update', taskId: 'k', state: 'completed', tier: 'native', durationMs: 5000 });
  assert.equal(message.durationMs, 5700);
  assert.equal(settled.durationMs, 5700);
});

it('Direct 直接回答用 done 事件的总耗时；后台任务未结束时不提前写入', () => {
  const done = { type: 'done', totalSteps: 0, sqlExecutions: 0, escalated: false, activeProvider: 'custom', activeModel: 'm', durationMs: 900 } as StreamEvent;
  const base = { id: 'm', role: 'assistant', content: 'ok' } as ChatMessage;
  assert.equal(reduceMessageWithStreamEvent(base, done).durationMs, 900);
  assert.equal(reduceMessageWithStreamEvent({ ...base, taskId: 'k', taskState: 'running' }, done).durationMs, undefined);
});

it('未收录的模型记为思考默认', () => {
  assert.equal(stepThinking({ provider: 'custom', modelId: 'unknown-model' }, 'lightweight'), 'auto');
});
