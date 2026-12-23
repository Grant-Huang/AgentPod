/** 执行记录的运行摘要：格式、上下文回填，以及原文写作步骤带出的执行器与思考档位 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { reduceMessageWithStreamEvent } from '../src/shared/chatStreamReducer.ts';
import { formatStepRuntime } from '../src/shared/stepRuntime.ts';
import { stepThinking } from '../server/thinking.ts';
import type { ChatMessage, StreamEvent } from '../src/shared/types.ts';

it('摘要按执行器、模型、思考、上下文排列；未知项省略', () => {
  assert.equal(formatStepRuntime({ agent: 'pi', thinking: 'off' }, 'glm-5.3-flash', 32_000), '(pi, glm-5.3-flash, 无思考, 上下文32k)');
  assert.equal(formatStepRuntime({ agent: 'native', thinking: 'auto' }, 'm', 850), '(native, m, 思考默认, 上下文850)');
  assert.equal(formatStepRuntime({ agent: 'native', thinking: 'high' }, 'm'), '(native, m, 思考高)');
  // 一步里多次调用时，合计用量不当作上下文
  assert.equal(formatStepRuntime({ agent: 'native', thinking: 'low', aggregate: true }, 'm', 9000), '(native, m, 思考低)');
});

it('步骤结束后用本次输入 Token 回填上下文', () => {
  let message = { id: 'm', role: 'assistant', content: '' } as ChatMessage;
  const apply = (event: StreamEvent) => { message = reduceMessageWithStreamEvent(message, event); };
  apply({ type: 'step', step: 1, maxSteps: 2, status: '全文通读', traceId: 't', phase: 'model', modelId: 'm', runtime: { agent: 'native', thinking: 'off' } });
  apply({ type: 'step_done', traceId: 't', durationMs: 1, usage: { promptTokens: 39_377, completionTokens: 424, totalTokens: 39_801 } });
  const trace = message.traces![0];
  assert.equal(formatStepRuntime(trace.runtime!, trace.modelId, trace.contextTokens), '(native, m, 无思考, 上下文39.4k)');
});

it('未收录的模型记为思考默认', () => {
  assert.equal(stepThinking({ provider: 'custom', modelId: 'unknown-model' }, 'lightweight'), 'auto');
});
