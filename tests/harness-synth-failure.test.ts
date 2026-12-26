/**
 * 最终总结失败不能冒充完成：
 * 主循环没有产出图表、文件或正文时，要单独调一次模型写最终回答。
 * 这次调用失败（如限流 429）或返回空文本时，任务应如实失败，带上原因，而不是用“请查看上方生成结果”收尾。
 * 假模型端点，不访问网络。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { runHarnessSession } from '../server/harness.ts';

type Synth = (res: http.ServerResponse) => void;

const sse = (res: http.ServerResponse, content: string) => {
  res.setHeader('content-type', 'text/event-stream');
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\n`);
  res.end('data: [DONE]\n\n');
};

/** 第一次调用（主循环）返回空正文，迫使进入最终总结；第二次调用由 synth 决定 */
async function withEndpoint(synth: Synth, body: (url: string) => Promise<void>) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => (++hits === 1 ? sse(res, '') : synth(res)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await body(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1`);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}

const run = (url: string, events: StreamEvent[]) =>
  runHarnessSession({
    // 普通问答：规则直达 general_qa，不调路由小模型
    prompt: '解释一下什么是 TCP 三次握手',
    history: [],
    settings: {
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: url },
      escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: url },
      maxSteps: 4,
      sqlErrorThreshold: 2,
      autoEscalate: false,
    },
    emit: (e) => events.push(e),
  });

const synthFailures = (events: StreamEvent[]) =>
  events.filter((e) => e.type === 'step_done' && e.ok === false && /最终回答生成失败/.test(e.detail ?? ''));

describe('最终总结失败：任务如实失败', () => {
  it('总结调用被限流（429）：任务失败并带原因，不出现“请查看上方生成结果”', async () => {
    await withEndpoint((res) => {
      // 要等很久：不原地重试，直接失败
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '120' });
      res.end('{"error":{"message":"rate limited"}}');
    }, async (url) => {
      const events: StreamEvent[] = [];
      await assert.rejects(run(url, events), /前面的步骤已完成，但最终回答生成失败：.*429/);
      assert.equal(synthFailures(events).length, 1);
      assert.doesNotMatch(JSON.stringify(events), /请查看上方生成结果/);
    });
  });

  it('总结调用返回空文本：同样按失败处理', async () => {
    await withEndpoint((res) => sse(res, '   '), async (url) => {
      const events: StreamEvent[] = [];
      await assert.rejects(run(url, events), /模型没有给出最终回答/);
      assert.equal(synthFailures(events).length, 1);
    });
  });

  it('总结调用正常：照常完成，不发失败步骤', async () => {
    await withEndpoint((res) => sse(res, 'TCP 三次握手是建立连接的过程。'), async (url) => {
      const events: StreamEvent[] = [];
      await run(url, events);
      assert.equal(synthFailures(events).length, 0);
      assert.match(JSON.stringify(events), /TCP 三次握手是建立连接的过程/);
    });
  });
});
