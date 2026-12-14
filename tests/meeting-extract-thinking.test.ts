/**
 * 会议抽取步的思考策略与"额度耗尽"兜底（issue #86 / #87）。
 *
 * 用假的 OpenAI 兼容端点复现实测现象：DeepSeek 一旦开启思考，3500 的输出额度会被思考吃光，
 * 返回 content 为空、finish_reason=length；显式关闭思考则正常出 JSON。
 * 断言：① 轻量档默认就发 disabled（根因）；② 用户显式开了思考而被耗尽时，自动关思考重试一次；
 * ③ 关不掉思考的模型不重试，也不升级强模型，失败原因如实写明。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { ModelEndpointConfig } from '../src/shared/types.ts';
import { extractChunk, meetingExtractChunkLimit } from '../server/meeting/extract.ts';

const LINE = '我们设备部每周要手工导出三次报表，大概耗时两个小时。';
const GOOD = JSON.stringify({
  facts: [{ basis: 'stated', topic: '报表导出', content: '设备部每周手工导出三次报表', quote: '每周要手工导出三次报表' }],
  signals: [], actions: [], disagreements: [], suspects: [],
});
const chunk = { id: 'c001', text: LINE, rawText: LINE, timeStart: '00:01:00', timeEnd: '00:02:00' } as never;

interface Req { thinking?: { type?: string }; reasoning_effort?: string }
let server: http.Server;
let url = '';
let requests: Req[] = [];
/** 当请求没有显式关闭思考时的表现：额度耗尽（content 空、length）；关闭了才正常出结果 */
let behavior: 'think-eats-budget' | 'always-length' = 'think-eats-budget';

const saved: Record<string, string | undefined> = {};
before(async () => {
  for (const k of ['DEEPSEEK_API_KEY', 'GROQ_API_KEY']) { saved[k] = process.env[k]; process.env[k] = 'test-key'; }
  server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b) as Req;
      requests.push(body);
      const disabled = body.thinking?.type === 'disabled';
      const exhausted = behavior === 'always-length' || !disabled;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        choices: [{
          finish_reason: exhausted ? 'length' : 'stop',
          message: { content: exhausted ? '' : GOOD, reasoning_content: exhausted ? '思考…'.repeat(50) : null },
        }],
        usage: { prompt_tokens: 100, completion_tokens: exhausted ? 3500 : 400, total_tokens: exhausted ? 3600 : 500, completion_tokens_details: { reasoning_tokens: exhausted ? 3500 : 0 } },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => {
  server.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const run = (ep: ModelEndpointConfig) => {
  requests = [];
  return extractChunk({ chunk, endpoint: ep });
};

describe('抽取步：思考策略与额度耗尽兜底', () => {
  it('3500 输出预算下按模型实际思考设置区分切片上限', () => {
    const light = { provider: 'deepseek', modelId: 'deepseek-flash' } as const;
    assert.equal(meetingExtractChunkLimit(light), 1900);
    assert.equal(meetingExtractChunkLimit({ ...light, thinking: 'high' }), 800);
    assert.equal(meetingExtractChunkLimit({ provider: 'custom', modelId: 'unknown' }), 800);
  });

  it('DeepSeek 轻量档：第一次请求就显式 disabled，一次成功（根因：不能再强制 low）', async () => {
    behavior = 'think-eats-budget';
    const r = await run({ provider: 'deepseek', modelId: 'deepseek-flash', baseUrl: url });
    assert.equal(requests.length, 1, '不需要重试');
    assert.deepEqual(requests[0].thinking, { type: 'disabled' });
    assert.equal(r.extraction.failed, undefined);
    assert.equal(r.extraction.items.length, 1);
  });

  it('用户显式开了思考而额度被耗尽：自动关思考重试一次并成功，用量两次相加', async () => {
    behavior = 'think-eats-budget';
    const r = await run({ provider: 'deepseek', modelId: 'deepseek-flash', baseUrl: url, thinking: 'high' });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].thinking?.type, 'enabled');
    assert.deepEqual(requests[1].thinking, { type: 'disabled' });
    assert.equal(r.extraction.failed, undefined);
    assert.equal(r.extraction.items.length, 1);
    assert.equal(r.usage?.completionTokens, 3500 + 400, '第一次耗尽的用量也要如实计入');
    assert.deepEqual(r.attempts.map(({ finishReason, completionTokens, reasoningTokens }) =>
      [finishReason, completionTokens, reasoningTokens]), [['length', 3500, 3500], ['stop', 400, 0]]);
  });

  it('重试后仍然耗尽：只重试一次，失败原因写明是额度耗尽而不是"无法解析 JSON"', async () => {
    behavior = 'always-length';
    const r = await run({ provider: 'deepseek', modelId: 'deepseek-flash', baseUrl: url, thinking: 'high' });
    assert.equal(requests.length, 2, '最多重试一次');
    assert.match(r.extraction.failed ?? '', /输出额度被耗尽/);
    assert.equal(r.extraction.items.length, 0);
  });

  it('关不掉思考的模型（gpt-oss-120b）：额度耗尽也不重试，原因如实写明', async () => {
    behavior = 'always-length';
    const r = await run({ provider: 'groq', modelId: 'openai/gpt-oss-120b', baseUrl: url });
    assert.equal(requests.length, 1, '没有可关的思考，重试没有意义');
    assert.match(r.extraction.failed ?? '', /输出额度被耗尽/);
  });
});
