// Groq 的 thinking 参数（依据 Groq 官方 reasoning 文档）：qwen3.8 需 reasoning_format=parsed，gpt-oss 不发。
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel, stripThinkBlocks } from '../server/gateway.ts';
import { resolveThinking } from '../server/thinking.ts';

const g = (modelId: string, tier: 'lightweight' | 'escalation', thinking?: string) =>
  resolveThinking({ provider: 'groq', modelId, ...(thinking ? { thinking } : {}) } as any, tier);

describe('Groq thinking 参数', () => {
  it('qwen3.8：轻量 none（不发 reasoning_format）；开启推理时发 reasoning_format=parsed', () => {
    assert.deepEqual(g('qwen/qwen3.8-27b', 'lightweight').patch, { reasoning_effort: 'none' });
    assert.deepEqual(g('qwen/qwen3.8-27b', 'escalation').patch, { reasoning_effort: 'high', reasoning_format: 'parsed' });
    assert.deepEqual(g('qwen/qwen3.8-27b', 'escalation', 'low').patch, { reasoning_effort: 'low', reasoning_format: 'parsed' });
    // max 不在 Groq 支持集合里，就近降级为 high
    assert.equal(g('qwen/qwen3.8-27b', 'escalation', 'max').applied, 'high');
  });

  it('gpt-oss-20b / 120b：不能关闭（off 降级为 low），且绝不发 reasoning_format（文档说这两个型号不支持）', () => {
    for (const id of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
      const light = g(id, 'lightweight');
      assert.equal(light.applied, 'low', id);
      assert.deepEqual(light.patch, { reasoning_effort: 'low' }, id);
      assert.equal(JSON.stringify(g(id, 'escalation', 'high').patch).includes('reasoning_format'), false, id);
    }
  });

  it('gpt-oss-safeguard 等文档没写 effort 取值的型号：保持“由模型决定”', () => {
    const r = g('openai/gpt-oss-safeguard-20b', 'escalation');
    assert.equal(r.known, false);
    assert.equal(r.patch, undefined);
  });

  it('兜底：Groq 回答里混进的 <think> 块会被剥掉，其它服务商不动', () => {
    assert.equal(stripThinkBlocks('<think>内部推理</think>\n结论', 'groq'), '结论');
    assert.equal(stripThinkBlocks('<think>x</think>y', 'deepseek'), '<think>x</think>y');
  });
});

describe('Groq 请求体', () => {
  const seen: any[] = [];
  let server: http.Server;
  let baseUrl = '';
  const prev = process.env.GROQ_API_KEY;
  before(async () => {
    process.env.GROQ_API_KEY = 'gk';
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '<think>T</think>answer', reasoning: 'R' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}/openai/v1`;
  });
  after(() => {
    server.close();
    if (prev === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prev;
  });
  const call = (modelId: string, tier: 'lightweight' | 'escalation') =>
    invokeGatewayModel({ endpoint: { provider: 'groq', modelId, baseUrl } as any, tier, systemInstruction: 's', messages: [{ role: 'user', text: 'q' }] } as any);

  it('qwen3.8 重推理：请求带 reasoning_effort + reasoning_format；回答里的 <think> 被剥掉', async () => {
    const r = await call('qwen/qwen3.8-27b', 'escalation');
    assert.equal(seen[0].reasoning_effort, 'high');
    assert.equal(seen[0].reasoning_format, 'parsed');
    assert.equal(r.text, 'answer');
    assert.equal(r.reasoning, undefined); // Groq 文档没有回传要求，不采集
  });

  it('gpt-oss 与 qwen3.8 轻量：请求里没有 reasoning_format', async () => {
    seen.length = 0;
    await call('openai/gpt-oss-120b', 'escalation');
    await call('qwen/qwen3.8-27b', 'lightweight');
    assert.equal('reasoning_format' in seen[0], false);
    assert.equal(seen[1].reasoning_effort, 'none');
    assert.equal('reasoning_format' in seen[1], false);
  });
});
