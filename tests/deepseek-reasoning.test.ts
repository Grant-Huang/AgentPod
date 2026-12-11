// DeepSeek 思考模式：reasoning_content 的采集 / 回传 / 隔离，以及按档位的 thinking 默认值。
// 用本地假 DeepSeek 服务（按官方文档的规则：思考模式 + 工具调用，缺 reasoning_content 就返回 400）。
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel } from '../server/gateway.ts';
import { resolveThinking } from '../server/thinking.ts';

type Req = Record<string, any>;
let server: http.Server;
let baseUrl = '';
const seen: Req[] = [];
let replyReasoning: string | null = 'step-by-step thoughts';
const prevKey = process.env.DEEPSEEK_API_KEY;

before(async () => {
  process.env.DEEPSEEK_API_KEY = 'test-key';
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body: Req = JSON.parse(raw);
      seen.push(body);
      // 模拟官方行为：思考开启（默认开启）+ 带 tools，且历史里有带 tool_calls 却没有 reasoning_content 的 assistant → 400
      const thinkingOn = body.thinking?.type !== 'disabled';
      const missing = (body.messages as Req[]).some(
        (m) => m.role === 'assistant' && m.tool_calls?.length && !m.reasoning_content
      );
      // 只对 DeepSeek 模型执行这条规则（groq 用例复用同一个假服务）
      if (String(body.model).startsWith('deepseek') && body.tools && thinkingOn && missing) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'reasoning_content must be passed back' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'final answer',
                reasoning_content: replyReasoning,
                tool_calls: [
                  { id: 'call_1', function: { name: 'run_sql', arguments: '{"sql":"select 1","purpose":"x"}' } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
});

after(() => {
  server.close();
  if (prevKey === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = prevKey;
});

const call = (extra: Partial<Parameters<typeof invokeGatewayModel>[0]> = {}) =>
  invokeGatewayModel({
    endpoint: { provider: 'deepseek', modelId: 'deepseek-v4-pro', baseUrl },
    tier: 'escalation',
    systemInstruction: 's',
    messages: [{ role: 'user', text: 'q' }],
    allowTools: true,
    enabledTools: ['run_sql'],
    ...extra,
  } as any);

describe('DeepSeek reasoning_content', () => {
  it('响应里的 reasoning_content 被采集，且不混进给用户的 text', async () => {
    seen.length = 0;
    const r = await call();
    assert.deepEqual(r.reasoning, { provider: 'deepseek', text: 'step-by-step thoughts' });
    assert.equal(r.text, 'final answer');
  });

  it('下一轮请求把它随 tool_calls 原样回传，不再触发 400', async () => {
    seen.length = 0;
    const first = await call();
    const second = await call({
      messages: [
        { role: 'user', text: 'q' },
        { role: 'assistant', text: first.text, assistantToolCalls: first.toolCalls, assistantReasoning: first.reasoning },
        { role: 'tool', toolCallId: 'call_1', toolName: 'run_sql', toolResult: { ok: true } },
      ],
    } as any);
    assert.equal(second.text, 'final answer');
    const assistant = (seen[1].messages as Req[]).find((m) => m.role === 'assistant')!;
    assert.equal(assistant.reasoning_content, 'step-by-step thoughts');
    assert.equal(seen[1].thinking?.type, 'enabled');
    assert.equal(seen[1].reasoning_effort, 'high');
  });

  it('别家产生的推理内容不会发给 DeepSeek；缺本家推理时自动关闭思考而不是 400', async () => {
    seen.length = 0;
    const r = await call({
      messages: [
        { role: 'user', text: 'q' },
        {
          role: 'assistant',
          text: '',
          assistantToolCalls: [{ id: 'call_1', name: 'run_sql', args: { sql: 'select 1', purpose: 'x' } }],
          assistantReasoning: { provider: 'local', text: 'SECRET-FROM-LOCAL-MODEL' },
        },
        { role: 'tool', toolCallId: 'call_1', toolName: 'run_sql', toolResult: { ok: true } },
      ],
    } as any);
    assert.equal(r.text, 'final answer'); // 没有 400
    assert.ok(!JSON.stringify(seen[0]).includes('SECRET-FROM-LOCAL-MODEL'), '别家的推理内容不得外发');
    assert.equal(seen[0].thinking?.type, 'disabled');
    assert.equal(seen[0].reasoning_effort, undefined);
  });

  it('其它服务商不采集、也不回传 reasoning_content', async () => {
    seen.length = 0;
    process.env.GROQ_API_KEY = 'g';
    try {
      const r = await invokeGatewayModel({
        endpoint: { provider: 'groq', modelId: 'openai/gpt-oss-20b', baseUrl },
        tier: 'lightweight',
        systemInstruction: 's',
        messages: [
          { role: 'user', text: 'q' },
          { role: 'assistant', text: '', assistantToolCalls: [{ id: 'c', name: 'run_sql', args: {} }], assistantReasoning: { provider: 'groq', text: 'G-THOUGHT' } },
          { role: 'tool', toolCallId: 'c', toolName: 'run_sql', toolResult: {} },
        ],
        allowTools: true,
        enabledTools: ['run_sql'],
      } as any);
      assert.equal(r.reasoning, undefined);
      assert.ok(!JSON.stringify(seen[0]).includes('G-THOUGHT'));
    } finally {
      delete process.env.GROQ_API_KEY;
    }
  });

  it('没有 reasoning_content 的响应不产生 reasoning', async () => {
    replyReasoning = null;
    try {
      assert.equal((await call()).reasoning, undefined);
    } finally {
      replyReasoning = 'step-by-step thoughts';
    }
  });
});

describe('DeepSeek thinking 默认值', () => {
  it('轻量档默认显式关闭（DeepSeek 默认开启思考）', () => {
    const r = resolveThinking({ provider: 'deepseek', modelId: 'deepseek-flash' }, 'lightweight');
    assert.deepEqual(r.patch, { thinking: { type: 'disabled' } });
  });
  it('重推理档默认 enabled + high；medium 降级为 high', () => {
    const r = resolveThinking({ provider: 'deepseek', modelId: 'deepseek-v4-pro' }, 'escalation');
    assert.deepEqual(r.patch, { thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    const m = resolveThinking({ provider: 'deepseek', modelId: 'deepseek-v4-pro', thinking: 'medium' } as any, 'escalation');
    assert.equal((m.patch as any).reasoning_effort, 'high');
  });
});
