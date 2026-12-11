/**
 * 端到端（假模型端点 + 假 Tavily）：复现线上日志里的两类故障并验证新行为。
 *  A. 最后一步 429（Retry-After 很短）→ 原地重试同一模型，不升级、不重跑检索；
 *  B. 最后一步 429（要等很久）→ 升级模型；升级模型已下线(404) → 回退轻量模型，整轮仍能给出答案。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { runHarnessSession } from '../server/harness.ts';

type Step = { status: number; headers?: Record<string, string>; body: unknown };

async function scripted(name: string, script: Step[], log: string[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      log.push(name);
      const step = script[Math.min(bodies.length - 1, script.length - 1)];
      res.statusCode = step.status;
      res.setHeader('content-type', 'application/json');
      for (const [k, v] of Object.entries(step.headers || {})) res.setHeader(k, v);
      res.end(JSON.stringify(step.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { bodies, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, close: () => server.close() };
}

const toolCall = (args: Record<string, unknown>) => ({
  status: 200,
  body: {
    choices: [{ message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: JSON.stringify(args) } }] } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  },
});
const answer = (text: string): Step => ({
  status: 200,
  body: { choices: [{ message: { content: text } }], usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 } },
});

describe('新闻对话端到端', () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.TAVILY_API_KEY;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevKey;
  });

  /** 只拦截 Tavily，其余请求（假模型端点）走真实 fetch */
  function mockTavily() {
    const bodies: any[] = [];
    process.env.TAVILY_API_KEY = 'tk';
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url).includes('api.tavily.com')) {
        bodies.push(JSON.parse(init.body));
        const results = [1, 2, 3].map((n) => ({
          title: `新闻${n}`,
          url: `https://news.example/${n}`,
          content: `内容${n}`,
          published_date: '2026-12-10',
        }));
        return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    return bodies;
  }

  async function run(light: { url: string }, heavy: { url: string }) {
    const events: StreamEvent[] = [];
    await runHarnessSession({
      prompt: '搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源',
      history: [],
      settings: {
        lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light.url },
        escalation: { provider: 'local', modelId: 'dead-big-m', baseUrl: heavy.url },
        maxSteps: 4,
        sqlErrorThreshold: 2,
        autoEscalate: true,
      },
      emit: (e) => events.push(e),
    });
    return events;
  }

  it('A. 429 且 Retry-After 很短：原地重试成功，不升级，只检索一次', async () => {
    const log: string[] = [];
    const light = await scripted(
      'light',
      [
        toolCall({ query: '2026-12 AI 开源大模型 新闻' }),
        { status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } } },
        answer('今日要点 [1]'),
      ],
      log
    );
    const heavy = await scripted('heavy', [answer('不应被调用')], log);
    const tavily = mockTavily();
    try {
      const events = await run(light, heavy);
      assert.deepEqual(log, ['light', 'light', 'light']); // 没有路由调用；429 在同一模型上重试
      assert.equal(tavily.length, 1);
      assert.equal(tavily[0].topic, 'news'); // 按"今日…新闻"推断
      assert.equal(tavily[0].time_range, 'day');
      assert.equal(events.some((e) => e.type === 'escalation'), false);
      assert.equal(events.some((e) => e.type === 'error'), false);
      const text = events.filter((e: any) => e.type === 'text_delta').map((e: any) => e.delta).join('');
      assert.match(text, /今日要点/);

      // 日期已注入系统提示；检索结果以带编号的原始片段交给回答步骤（没有独立摘要调用）
      const sys = light.bodies[0].messages[0].content as string;
      assert.match(sys, /当前日期：\d{4}-\d{2}-\d{2}/);
      const toolMsg = light.bodies[1].messages.find((m: any) => m.role === 'tool');
      assert.match(toolMsg.content, /\[1\] 新闻1/);
      assert.match(toolMsg.content, /发布日期: 2026-12-10/);
      assert.match(toolMsg.content, /instruction/);
    } finally {
      light.close();
      heavy.close();
    }
  });

  it('B. 429 要等很久 → 升级模型 404（已下线）→ 回退轻量模型，仍给出答案', async () => {
    const log: string[] = [];
    const light = await scripted(
      'light',
      [
        toolCall({ query: 'AI 开源大模型 新闻' }),
        { status: 429, headers: { 'retry-after': '300' }, body: { error: { message: 'Rate limit reached' } } },
        answer('回退后的答案'),
      ],
      log
    );
    const heavy = await scripted(
      'heavy',
      [{ status: 404, body: { error: { message: 'The model `dead-big-m` does not exist', code: 'model_not_found' } } }],
      log
    );
    mockTavily();
    try {
      const events = await run(light, heavy);
      assert.deepEqual(log, ['light', 'light', 'heavy', 'light']);
      const esc = events.filter((e: any) => e.type === 'escalation') as any[];
      assert.equal(esc.length, 2); // 升级 + 回退
      assert.equal(esc[0].toModel, 'dead-big-m');
      assert.equal(esc[1].toModel, 'light-m');
      assert.equal(events.some((e) => e.type === 'error'), false);
      const text = events.filter((e: any) => e.type === 'text_delta').map((e: any) => e.delta).join('');
      assert.match(text, /回退后的答案/);
    } finally {
      light.close();
      heavy.close();
    }
  });
});
