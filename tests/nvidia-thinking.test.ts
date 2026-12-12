// NVIDIA Nemotron 的 thinking 参数（依据 NVIDIA 官方文档）。
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel } from '../server/gateway.ts';
import { resolveThinking } from '../server/thinking.ts';

const n = (modelId: string, tier: 'lightweight' | 'escalation', thinking?: string, provider = 'nvidia') =>
  resolveThinking({ provider, modelId, ...(thinking ? { thinking } : {}) } as any, tier);

describe('NVIDIA Nemotron thinking', () => {
  it('Nano / 3.5 Lightning：只有开/关；轻量默认关，重推理默认开', () => {
    for (const id of ['nvidia/nemotron-3-nano', 'nvidia/nemotron-3.5-lightning-30b-a3b']) {
      assert.deepEqual(n(id, 'lightweight').patch, { chat_template_kwargs: { enable_thinking: false } }, id);
      assert.deepEqual(n(id, 'escalation').patch, { chat_template_kwargs: { enable_thinking: true } }, id);
      // 不支持 medium_effort：选 medium 就近降级为 high，只发 enable_thinking
      const m = n(id, 'escalation', 'medium').patch as any;
      assert.equal('medium_effort' in m.chat_template_kwargs, false, id);
    }
  });

  it('Ultra / 3.5 Super VL：支持 medium_effort（与 enable_thinking 同发），不发 reasoning_effort', () => {
    for (const id of ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-super-vl-120b-a12b']) {
      assert.deepEqual(n(id, 'lightweight').patch, { chat_template_kwargs: { enable_thinking: false } }, id);
      assert.deepEqual(n(id, 'escalation').patch, { chat_template_kwargs: { enable_thinking: true } }, id);
      const med = n(id, 'escalation', 'medium').patch as any;
      assert.deepEqual(med, { chat_template_kwargs: { enable_thinking: true, medium_effort: true } }, id);
      assert.equal(JSON.stringify(med).includes('reasoning_effort'), false, id);
    }
  });

  it('low / max 不在支持档位里，就近降级而不是发送文档没有的值', () => {
    const id = 'nvidia/nemotron-3-ultra-550b-a55b';
    assert.equal(n(id, 'escalation', 'low').applied, 'medium'); // 等距取更高档
    assert.equal(n(id, 'escalation', 'max').applied, 'high');
  });

  it('名称相近但文档未覆盖的型号保持“由模型决定”（不乱发参数）', () => {
    for (const id of ['nvidia/nemotron-3-super-120b-a12b', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning']) {
      const r = n(id, 'escalation');
      assert.equal(r.known, false, id);
      assert.equal(r.patch, undefined, id);
    }
  });
});

describe('NVIDIA 请求体', () => {
  const seen: any[] = [];
  let server: http.Server;
  let baseUrl = '';
  const prev = process.env.NVIDIA_API_KEY;

  before(async () => {
    process.env.NVIDIA_API_KEY = 'nk';
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { 'content-type': 'application/json' });
        // 即使响应里带 reasoning_content，NVIDIA 文档没有回传要求，也不应被采集
        res.end(JSON.stringify({ choices: [{ message: { content: 'answer', reasoning_content: 'NV-THOUGHT' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  });
  after(() => {
    server.close();
    if (prev === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = prev;
  });

  it('请求体带 chat_template_kwargs；不采集 reasoning_content', async () => {
    const r = await invokeGatewayModel({
      endpoint: { provider: 'nvidia', modelId: 'nvidia/nemotron-3-nano', baseUrl } as any,
      tier: 'lightweight',
      systemInstruction: 's',
      messages: [{ role: 'user', text: 'q' }],
    } as any);
    assert.deepEqual(seen[0].chat_template_kwargs, { enable_thinking: false });
    assert.equal(r.reasoning, undefined);
    assert.equal(r.text, 'answer');
  });
});
