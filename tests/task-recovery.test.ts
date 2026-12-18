import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  INTERRUPTED_HINT,
  StreamIdleTimeoutError,
  TASK_LOST_HINT,
  convergeTask,
  interruptedPatch,
  lostTaskPatch,
  readWithIdleTimeout,
  settledPatch,
  type TaskProbe,
} from '../src/shared/taskRecovery.ts';
import type { ChatMessage } from '../src/shared/types.ts';

function msg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'a_1',
    role: 'assistant',
    content: '',
    createdAt: '2026-12-18T06:17:34.799Z',
    isStreaming: true,
    taskId: 't_1',
    taskState: 'running',
    ...overrides,
  };
}

/** 按顺序依次返回预设结果的假“核对”函数，并记录等待间隔 */
function scripted(results: TaskProbe[]) {
  const waits: number[] = [];
  let i = 0;
  return {
    waits,
    probe: async () => results[Math.min(i++, results.length - 1)],
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

describe('convergeTask：断流后核对任务真实状态', () => {
  it('第一次就联系上且任务仍在跑 → 续传，并带回最后事件序号', async () => {
    const s = scripted([{ status: 'ok', task: { state: 'running', lastEventSeq: 7 } }]);
    const out = await convergeTask(s.probe, s.sleep);
    assert.deepEqual(out, { kind: 'active', lastEventSeq: 7 });
    assert.deepEqual(s.waits, []);
  });

  it('断网期间联系不上，恢复后核对到已完成 → 落定，期间按退避间隔等待', async () => {
    const s = scripted([
      { status: 'unreachable' },
      { status: 'unreachable' },
      { status: 'ok', task: { state: 'completed', lastEventSeq: 9 } },
    ]);
    const out = await convergeTask(s.probe, s.sleep, [10, 20, 40]);
    assert.equal(out.kind, 'settled');
    assert.deepEqual(s.waits, [10, 20]);
  });

  it('服务明确说没有这条任务 → missing，不再重试', async () => {
    const s = scripted([{ status: 'missing' }]);
    const out = await convergeTask(s.probe, s.sleep, [10, 20]);
    assert.deepEqual(out, { kind: 'missing' });
    assert.deepEqual(s.waits, []);
  });

  it('一直联系不上 → 用完重试次数后返回 unreachable，且次数有上限', async () => {
    let calls = 0;
    const waits: number[] = [];
    const out = await convergeTask(
      async () => {
        calls++;
        return { status: 'unreachable' };
      },
      async (ms) => {
        waits.push(ms);
      },
      [1, 2, 3]
    );
    assert.deepEqual(out, { kind: 'unreachable' });
    assert.equal(calls, 4, '1 次首测 + 3 次退避后重测');
    assert.deepEqual(waits, [1, 2, 3]);
  });

  it('等待审批属于已落定状态，不应当作“仍在跑”去续传', async () => {
    const s = scripted([{ status: 'ok', task: { state: 'awaiting_approval', lastEventSeq: 3 } }]);
    const out = await convergeTask(s.probe, s.sleep);
    assert.equal(out.kind, 'settled');
  });
});

describe('收口补丁：消息状态与提示文案', () => {
  it('任务已失败：清掉“进行中”、带出原因，进行中的步骤标为失败', () => {
    const m = msg({
      content: '内容',
      traces: [{ id: 'x', label: '正在生成', status: 'running', startedAt: 1 } as never],
    });
    const p = settledPatch(m, { state: 'failed', error: '执行超时' });
    assert.equal(p.isStreaming, false);
    assert.equal(p.liveStatus, undefined);
    assert.equal(p.taskState, 'failed');
    assert.equal(p.error, '执行超时');
    assert.equal(p.traces?.[0].status, 'error');
  });

  it('任务已完成：清掉错误，保留已显示内容', () => {
    const p = settledPatch(msg({ content: '已有正文', error: '旧错误' }), { state: 'completed' });
    assert.equal(p.error, undefined);
    assert.equal(p.content, '已有正文');
    assert.equal(p.taskState, 'completed');
  });

  it('任务记录丢失：用固定文案，状态置为失败', () => {
    const p = lostTaskPatch(msg());
    assert.equal(p.taskState, 'failed');
    assert.equal(p.error, TASK_LOST_HINT);
    assert.equal(p.isStreaming, false);
  });

  it('重试用尽仍联系不上：给固定提示，任务状态保持不动（任务多半还在跑）', () => {
    const p = interruptedPatch(msg());
    assert.equal(p.error, INTERRUPTED_HINT);
    assert.equal(p.isStreaming, false);
    assert.equal('taskState' in p, false);
    // 固定文案里不得出现地址、端口、环境变量等细节
    assert.doesNotMatch(INTERRUPTED_HINT, /https?:|localhost|127\.0\.0\.1|:\d{2,5}|_KEY|_TOKEN/i);
  });
});

describe('readWithIdleTimeout：识别假死连接', () => {
  it('超时内收到数据：原样返回，并清掉定时器', async () => {
    const reader = {
      read: async () => ({ done: false, value: 'x' }),
      cancel: async () => undefined,
    };
    assert.deepEqual(await readWithIdleTimeout(reader, 50), { done: false, value: 'x' });
  });

  it('长时间没有任何字节：抛出空闲超时错误，并主动取消读取器', async () => {
    let cancelled = false;
    const reader = {
      read: () => new Promise<{ done: boolean; value?: string }>(() => undefined),
      cancel: async () => {
        cancelled = true;
      },
    };
    await assert.rejects(readWithIdleTimeout(reader, 20), (e: unknown) => e instanceof StreamIdleTimeoutError);
    assert.equal(cancelled, true);
  });

  it('读取自身出错（断网）：原样抛出，不当作空闲超时', async () => {
    const reader = {
      read: async () => {
        throw new TypeError('network error');
      },
      cancel: async () => undefined,
    };
    await assert.rejects(readWithIdleTimeout(reader, 50), (e: unknown) => e instanceof TypeError);
  });
});
