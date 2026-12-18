/**
 * 主循环的模型调用透传取消信号：
 *  - 用户点"停止"时，进行中的模型请求被中止（不再白白等到响应、消耗 Token）；
 *  - 取消不会被当成 provider 错误：不触发熔断升级、不回退、不发 error 事件，
 *    而是按原 signal.reason 抛出 TaskAbortedError（升级交接的 handoff 也因此保留）；
 *  - 429 的 Retry-After 等待期间取消，立即结束而不是睡满。
 * 假模型端点，不访问网络。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { TaskAbortedError } from '../server/exec/abort.ts';
import { runHarnessSession } from '../server/harness.ts';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void;

async function endpoint(handler: Handler) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => handler(req, res, ++hits));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    hits: () => hits,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

const run = (light: string, heavy: string, signal: AbortSignal, events: StreamEvent[]) =>
  runHarnessSession({
    // 普通问答：规则直达 general_qa，不调路由小模型，第一次模型调用就是主循环
    prompt: '解释一下什么是 TCP 三次握手',
    history: [],
    settings: {
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light },
      escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: heavy },
      maxSteps: 4,
      sqlErrorThreshold: 2,
      autoEscalate: true,
    },
    emit: (e) => events.push(e),
    signal,
  });

describe('主循环：总超时中止时，失败原因带上最后一次模型调用的进度', () => {
  it('一直有思考数据却太慢：错误里写明数据块数与思考字数，并发出带同样说明的 step_done', async () => {
    const slow = await endpoint((_req, res) => {
      res.setHeader('content-type', 'text/event-stream');
      const timer = setInterval(
        () => res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '想' } }] })}\n\n`),
        25
      );
      res.on('close', () => clearInterval(timer));
    });
    const events: StreamEvent[] = [];
    const ac = new AbortController();
    try {
      const p = run(slow.url, slow.url, ac.signal, events);
      // 模拟任务总超时：和 TaskManager 的做法一致，用 reason 为 timeout 的 TaskAbortedError 中止
      setTimeout(() => ac.abort(new TaskAbortedError('timeout', '执行超时（>480s）')), 400);
      await assert.rejects(p, (e: any) => {
        assert.ok(e instanceof TaskAbortedError);
        assert.equal(e.reason, 'timeout');
        assert.match(e.message, /^执行超时（>480s）；最后一次模型调用已等待 \d+ 秒，共收到 \d+ 个数据块/);
        assert.match(e.message, /正文 0 字、思考 \d+ 字/);
        return true;
      });
      const done = events.filter((e) => e.type === 'step_done' && /总超时中止/.test(e.detail ?? ''));
      assert.equal(done.length, 1, '步骤记录里应有一条说明');
    } finally {
      slow.close();
    }
  });

  it('用户点“停止”（cancelled）不拼接进度：原因保持原样', async () => {
    const slow = await endpoint(() => {});
    const events: StreamEvent[] = [];
    const ac = new AbortController();
    try {
      const p = run(slow.url, slow.url, ac.signal, events);
      setTimeout(() => ac.abort(new TaskAbortedError('cancelled')), 150);
      await assert.rejects(p, (e: any) => e instanceof TaskAbortedError && e.reason === 'cancelled' && !/最后一次模型调用/.test(e.message));
    } finally {
      slow.close();
    }
  });
});

describe('主循环模型调用透传取消信号', () => {
  it('模型请求进行中被取消：立即结束，抛出原 TaskAbortedError，不升级、不报 error', async () => {
    // 轻量端点永远不应答（模拟慢请求）；升级端点若被调用说明取消被误当成了 provider 错误
    const light = await endpoint(() => {});
    const heavy = await endpoint((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '不应被调用' } }] }));
    });
    const events: StreamEvent[] = [];
    const ac = new AbortController();
    try {
      const t0 = Date.now();
      const p = run(light.url, heavy.url, ac.signal, events);
      setTimeout(() => ac.abort(new TaskAbortedError('upgrade', '交接', 'handoff-ctx')), 150);
      await assert.rejects(p, (e: any) => {
        assert.ok(e instanceof TaskAbortedError);
        assert.equal(e.reason, 'upgrade'); // signal.reason 原样保留
        assert.equal(e.handoff, 'handoff-ctx');
        return true;
      });
      assert.ok(Date.now() - t0 < 3000, '应在取消后立即返回，而不是等请求超时');
      assert.equal(heavy.hits(), 0, '取消不应触发熔断升级');
      assert.equal(events.some((e) => e.type === 'escalation'), false);
      assert.equal(events.some((e) => e.type === 'error'), false);
    } finally {
      light.close();
      heavy.close();
    }
  });

  it('429 的 Retry-After 等待期间取消：立即结束，不睡满', async () => {
    const light = await endpoint((_req, res) => {
      res.statusCode = 429;
      res.setHeader('retry-after', '15');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Rate limit reached' } }));
    });
    const heavy = await endpoint((_req, res) => res.end('{}'));
    const events: StreamEvent[] = [];
    const ac = new AbortController();
    try {
      const t0 = Date.now();
      const p = run(light.url, heavy.url, ac.signal, events);
      setTimeout(() => ac.abort(), 200);
      await assert.rejects(p, TaskAbortedError);
      assert.ok(Date.now() - t0 < 3000, '不应等满 15 秒');
      assert.equal(light.hits(), 1);
      assert.equal(heavy.hits(), 0);
      assert.equal(events.some((e) => e.type === 'escalation'), false);
    } finally {
      light.close();
      heavy.close();
    }
  });

  it('没有取消信号时行为不变（正常返回答案）', async () => {
    const light = await endpoint((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'TCP 三次握手…' } }] }));
    });
    const heavy = await endpoint((_req, res) => res.end('{}'));
    const events: StreamEvent[] = [];
    try {
      await run(light.url, heavy.url, new AbortController().signal, events);
      const text = events.filter((e: any) => e.type === 'text_delta').map((e: any) => e.delta).join('');
      assert.match(text, /TCP/);
    } finally {
      light.close();
      heavy.close();
    }
  });
});
