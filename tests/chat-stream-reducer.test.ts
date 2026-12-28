import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  closeRunningTraces,
  reduceMessageWithStreamEvent,
  stripProvisionalTaskAck,
} from '../src/shared/chatStreamReducer.ts';
import type { ChatMessage } from '../src/shared/types.ts';

function baseMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'a_1',
    role: 'assistant',
    content: '',
    createdAt: '2026-12-18T06:17:34.799Z',
    isStreaming: true,
    ...overrides,
  };
}

describe('chatStreamReducer：任务终态与过程轨迹对齐', () => {
  it('任务超时失败时收口进行中步骤、停止计时并清除临时“后台执行中”占位语', () => {
    let msg = baseMessage();
    msg = reduceMessageWithStreamEvent(msg, {
      type: 'text_delta',
      delta: '我来处理：「帮我根据这个会话整理一个html的报告」。后台执行中，你可以继续提问，完成后结果会回到本会话。\n\n',
    });
    msg = reduceMessageWithStreamEvent(msg, {
      type: 'task_created',
      detached: true,
      task: {
        taskId: 'task_1',
        conversationId: 'c1',
        messageId: 'u1',
        title: 't',
        prompt: 'p',
        tier: 'native',
        state: 'queued',
        budget: { maxSteps: 4, maxTokens: 80000, timeoutMs: 180000 },
        runs: [],
        createdAt: '2026-12-18T06:17:34.799Z',
        updatedAt: '2026-12-18T06:17:34.799Z',
        outputs: [],
        audit: [],
        tokens: 0,
        lastEventSeq: 1,
      },
    });
    msg = reduceMessageWithStreamEvent(msg, {
      type: 'step',
      step: 1,
      maxSteps: 4,
      traceId: 'trace_model_1',
      phase: 'model',
      modelId: 'MiniMax-M3',
      status: '正在编排并生成文档产物（MiniMax-M3）',
    });

    assert.equal(msg.traces?.[0]?.status, 'running');
    assert.ok(msg.traces?.[0]?.startedAt !== undefined);

    msg = reduceMessageWithStreamEvent(msg, {
      type: 'task_update',
      taskId: 'task_1',
      state: 'failed',
      tier: 'native',
      detail: '执行超时（>180s）',
      tokens: 627,
    });

    assert.equal(msg.isStreaming, false);
    assert.equal(msg.liveStatus, undefined);
    assert.equal(msg.taskState, 'failed');
    assert.equal(msg.error, '执行超时（>180s）');
    assert.equal(msg.content, '');
    assert.equal(msg.traces?.[0]?.status, 'error');
    assert.equal(msg.traces?.[0]?.ok, false);
    assert.equal(msg.traces?.[0]?.label, '编排并生成文档产物（MiniMax-M3） · 超时');
    assert.equal(msg.traces?.[0]?.detail, '执行超时（>180s）');
    assert.ok(typeof msg.traces?.[0]?.durationMs === 'number');
  });

  it('任务成功产出正文后去掉临时“后台执行中”占位前缀，并保留真实输出', () => {
    let msg = baseMessage({
      taskId: 'task_2',
      taskState: 'running',
      content: '我来处理：「整理报告」。后台执行中，你可以继续提问，完成后结果会回到本会话。\n\n已完成 HTML 报告生成。',
      traces: [
        {
          id: 'trace_model_1',
          kind: 'model',
          label: '正在编排并生成文档产物（MiniMax-M3）',
          status: 'running',
          startedAt: Date.now() - 1000,
        },
      ],
    });

    msg = reduceMessageWithStreamEvent(msg, {
      type: 'task_update',
      taskId: 'task_2',
      state: 'completed',
      tier: 'native',
      tokens: 1200,
    });

    assert.equal(msg.isStreaming, false);
    assert.equal(msg.content, '已完成 HTML 报告生成。');
    assert.equal(msg.traces?.[0]?.status, 'done');
    assert.equal(msg.traces?.[0]?.label, '编排并生成文档产物（MiniMax-M3）');
  });

  it('stripProvisionalTaskAck 与 closeRunningTraces 保留真实部分输出并在加载旧消息时不伪造耗时', () => {
    const kept = stripProvisionalTaskAck('自定义确认语（后台执行中，你可以继续提问）\n\n部分正文输出');
    assert.equal(kept, '部分正文输出');

    const closed = closeRunningTraces(
      [{ id: 't1', kind: 'model', label: '正在推理（MiniMax-M3）', status: 'running', startedAt: 1000 }],
      false,
      '服务重启导致任务中断',
      false
    );
    assert.equal(closed?.[0]?.status, 'error');
    assert.equal(closed?.[0]?.durationMs, undefined);
    assert.equal(closed?.[0]?.label, '推理（MiniMax-M3） · 失败');
  });

  it('direct_route 携带 ack 时保留在路由轨迹中，即使正文确认语被清理也不丢失', () => {
    let msg = baseMessage({ content: '我来处理：「分析方案」。后台执行中，你可以继续提问，完成后结果会回到本会话。\n\n' });
    msg = reduceMessageWithStreamEvent(msg, {
      type: 'direct_route',
      target: 'native',
      source: 'heuristic',
      reason: '涉及详细/分析/方案等较复杂要求',
      routeMs: 2,
      modelCalls: 0,
      executionPath: ['direct', 'native'],
      ack: '我来处理：「分析方案」。后台执行中，你可以继续提问，完成后结果会回到本会话。',
    });
    // 第一行是确认语原文（不加标题和引号），第二行是路由说明
    const [ackLine, routeLine] = (msg.traces?.[0]?.detail || '').split('\n');
    assert.equal(ackLine, '我来处理：「分析方案」。后台执行中，你可以继续提问，完成后结果会回到本会话。');
    assert.equal(routeLine, '分派依据：涉及详细/分析/方案等较复杂要求 · 分派用时 2 毫秒，未调用模型');
    msg = reduceMessageWithStreamEvent(msg, { type: 'text_delta', delta: '正式结果正文。' });
    msg = reduceMessageWithStreamEvent(msg, {
      type: 'task_update',
      taskId: 't_ack',
      state: 'completed',
      tier: 'native',
      tokens: 100,
    });
    assert.equal(msg.content, '正式结果正文。');
    assert.match(msg.traces?.[0]?.detail || '', /^我来处理：「分析方案」/);
  });

  it('pi 模式跳过 Direct 时轨迹不再显示 Direct 路由，保留确认语', () => {
    const msg = reduceMessageWithStreamEvent(baseMessage(), {
      type: 'direct_route',
      target: 'pi',
      source: 'heuristic',
      reason: '按配置直接交由 Pi Agent 处理（跳过 Direct 与 Native）',
      routeMs: 5,
      modelCalls: 0,
      executionPath: ['pi'],
      ack: '收到，我在后台处理。',
    });
    assert.equal(msg.traces?.[0]?.label, '由 Pi Agent 处理');
    assert.match(msg.traces?.[0]?.detail || '', /^收到，我在后台处理。\n/);
  });

  it('日常弹性预算分开显示目标和硬上限', () => {
    const msg = reduceMessageWithStreamEvent(baseMessage(), {
      type: 'direct_route', target: 'native', source: 'heuristic', reason: '全文', routeMs: 1, modelCalls: 0,
      decision: { kind: 'workflow', band: 'L', ceiling: 80000, hardTokens: 160000, samples: 0, approval: false },
    });
    assert.match(msg.traces?.[0]?.detail ?? '', /弹性预算目标 80,000，Token 上限 160,000/);
  });

  it('direct_route 的决策字段写成带名称的中文说明', () => {
    const msg = reduceMessageWithStreamEvent(baseMessage(), {
      type: 'direct_route',
      target: 'native',
      source: 'heuristic',
      reason: '明确要求生成文件',
      routeMs: 22,
      modelCalls: 0,
      decision: { kind: 'workflow', band: 'L', ceiling: 420000, samples: 0, deliverable: 'html', approval: false },
    });
    assert.equal(
      msg.traces?.[0]?.detail,
      '处理方式：工作流（分多个步骤完成） · 任务规模：大（L 档，Token 上限 420,000） · 交付物：HTML 文件 · 分派依据：明确要求生成文件 · 分派用时 22 毫秒，未调用模型'
    );
  });

  it('重试复用同 traceId 的 step 时清空上一轮的失败详情与旧计时', () => {
    const failedMsg = baseMessage({
      isStreaming: false,
      traces: [
        {
          id: 'step_1',
          kind: 'model',
          label: '编排并生成文档产物（MiniMax-M3） · 超时',
          status: 'error',
          ok: false,
          detail: '执行超时（>180s）',
          durationMs: 180000,
          startedAt: 1000,
          tokens: 627,
        },
      ],
    });

    const retried = reduceMessageWithStreamEvent(failedMsg, {
      type: 'step',
      step: 1,
      maxSteps: 4,
      traceId: 'step_1',
      phase: 'model',
      modelId: 'MiniMax-M3',
      status: '正在编排并生成文档产物（MiniMax-M3）',
    });

    assert.equal(retried.traces?.[0]?.status, 'running');
    assert.equal(retried.traces?.[0]?.detail, undefined);
    assert.equal(retried.traces?.[0]?.durationMs, undefined);
    assert.equal(retried.traces?.[0]?.ok, undefined);
    assert.equal(retried.traces?.[0]?.tokens, undefined);
    assert.ok((retried.traces?.[0]?.startedAt ?? 0) > 1000);
  });
});

it('Pi 工具错误、总超时和预算耗尽不显示已完成', () => {
  for (const detail of ['工具 edit 返回错误 · 未找到文本', '模型调用被总超时中止', 'Token 预算耗尽']) {
    const message = reduceMessageWithStreamEvent(baseMessage(), {
      type: 'step', step: 1, maxSteps: 3, status: '正在执行工具', traceId: 'x',
    });
    const end = reduceMessageWithStreamEvent(message, {
      type: 'step_done', traceId: 'x', ok: false, durationMs: 12, detail,
    });
    assert.equal(end.traces?.[0].status, 'error');
    assert.doesNotMatch(end.traces![0].label, /已完成/);
    assert.equal(end.traces?.[0].detail, detail);
  }
});

it('评测断流前的最后一轮保留累计用量，重复帧不会重复计数', () => {
  const cumulativeUsage = {promptTokens:218358, completionTokens:13865, totalTokens:232223,
    newInputTokens:120438, cacheReadTokens:97920, cacheWriteTokens:0};
  const step = {type:'step_done' as const, traceId:'pi_model_15', durationMs:820, cumulativeUsage};
  const first = reduceMessageWithStreamEvent(baseMessage(), step);
  const replay = reduceMessageWithStreamEvent(first, step);
  const end = reduceMessageWithStreamEvent(replay, {type:'error', message:'network error'});
  assert.deepEqual(end.usage,cumulativeUsage);
});

it('步骤名带章节标题时，成功不拼“已完成”，未成功的结果只写在末尾', () => {
  // 名称中含冒号，且标题本身可能以“失败”结尾
  for (const label of ['按审核意见修改大纲', '撰写第 1 章 · 从嘴慢脑快说起：一个被误诊的个人问题', '撰写第 2 章 · 为什么会失败']) {
    const running = reduceMessageWithStreamEvent(baseMessage(), {
      type: 'step', step: 1, maxSteps: 3, status: label, traceId: 'c',
    });
    const done = { type: 'step_done' as const, traceId: 'c', durationMs: 12 };
    assert.equal(reduceMessageWithStreamEvent(running, done).traces?.[0].label, label);
    const failed = { ...done, ok: false, detail: '模型调用超时' };
    const once = reduceMessageWithStreamEvent(running, failed);
    assert.equal(once.traces?.[0].label, `${label} · 超时`);
    // 断线重连会重放同一帧，结果不能重复附加
    assert.equal(reduceMessageWithStreamEvent(once, failed).traces?.[0].label, `${label} · 超时`);
  }
});
