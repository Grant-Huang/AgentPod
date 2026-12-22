import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverCompareTask, type CompareRecoveryIO } from '../src/shared/compareRecovery.ts';
import { connectionError } from '../server/gateway.ts';
import type { TaskProbe } from '../src/shared/taskRecovery.ts';

const frame = (seq: number, delta: string) => `id: ${seq}\ndata: ${JSON.stringify({ type: 'text_delta', delta })}\n\n`;
const probeAs = (state: string): TaskProbe => ({ status: 'ok', task: { state, lastEventSeq: 9 } as never });

/** 假读取器：依次给出数据块，可在末尾模拟连接断开 */
function fakeReader(chunks: string[], fail = false) {
  return {
    async read() {
      const next = chunks.shift();
      if (next !== undefined) return { done: false, value: new TextEncoder().encode(next) };
      if (fail) throw new TypeError('network error');
      return { done: true };
    },
    async cancel() {},
  };
}

function harness(probes: TaskProbe[], readers: ReturnType<typeof fakeReader>[]) {
  const log: string[] = [];
  const io: CompareRecoveryIO = {
    probe: async () => (probes.length > 1 ? probes.shift()! : probes[0]),
    open: async (after) => {
      log.push('open:' + after);
      return readers.shift()!;
    },
    sleep: async () => {},
    reset: () => log.push('reset'),
    onEvent: (e) => log.push(e.type === 'text_delta' ? e.delta : e.type),
  };
  return { io, log };
}

test('对照断流恢复：先复位再从头回放，二次断线按序号续传且不重复复位', async () => {
  const h = harness(
    [probeAs('running'), probeAs('running'), probeAs('completed')],
    [fakeReader([': ping\n\n', frame(1, 'a')], true), fakeReader([frame(2, 'b')])],
  );
  const result = await recoverCompareTask(h.io);
  assert.equal(result.kind, 'settled');
  assert.deepEqual(h.log, ['reset', 'open:0', 'a', 'open:1', 'b']);
});

test('对照断流恢复：早期事件被裁掉时标记 truncated', async () => {
  const h = harness([probeAs('completed')], [fakeReader([frame(401, 'z')])]);
  const result = await recoverCompareTask(h.io);
  assert.equal(result.kind === 'settled' && result.truncated, true);
});

test('对照断流恢复：任务不存在时不动已显示的内容', async () => {
  const h = harness([{ status: 'missing' }], []);
  assert.equal((await recoverCompareTask(h.io)).kind, 'missing');
  assert.deepEqual(h.log, []);
});

test('模型服务连接失败：提示带错误码，不带地址', () => {
  const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8200'), { code: 'ECONNREFUSED' });
  const message = connectionError('本地推理', Object.assign(new TypeError('fetch failed'), { cause })).message;
  assert.match(message, /fetch failed：ECONNREFUSED/);
  assert.doesNotMatch(message, /127\.0\.0\.1|8200/);
});
