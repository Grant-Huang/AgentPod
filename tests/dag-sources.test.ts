/**
 * DAG 研究员多次检索时的来源编号：整个 DAG 内 [n] 必须唯一且一致，
 * 并且与对话链路一样使用检索选项推断（新闻→news 主题）。
 * 假模型端点 + 假 Tavily，不访问网络。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import type { DagWorkflowDefinition, GroundSource, StreamEvent } from '../src/shared/types.ts';
import { prepareReuse, type QueryRecord } from '../server/exec/queryReuse.ts';
import { executeDagWorkflow } from '../server/dagEngine.ts';

const toolCall = (id: string, query: string) => ({
  choices: [{ message: { content: '', tool_calls: [{ id, function: { name: 'web_search', arguments: JSON.stringify({ query }) } }] } }],
});

/** 按调用顺序依次应答的假 OpenAI 兼容端点 */
async function scripted(script: unknown[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(script[Math.min(bodies.length - 1, script.length - 1)]));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { bodies, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, close: () => server.close() };
}

const DAG: DagWorkflowDefinition = {
  id: 'test-research',
  name: '测试调研',
  description: 'only a researcher',
  triggers: [],
  builtIn: false,
  enabled: true,
  updatedAt: '2026-12-11T00:00:00.000Z',
  nodes: [
    {
      id: 'researcher',
      name: 'Researcher',
      role: 'researcher',
      description: '检索',
      tier: 'lightweight',
      promptTemplate: '检索并整理证据。',
      dependsOn: [],
      tools: ['web_search'],
    },
  ],
};

describe('DAG 研究员：多次检索的来源编号', () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.TAVILY_API_KEY;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevKey;
  });

  /** 第 1 次检索返回 A/B/C；第 2 次返回 B（带跟踪参数的同一篇）/D/E */
  function mockTavily() {
    const bodies: any[] = [];
    process.env.TAVILY_API_KEY = 'tk';
    const page = (path: string, score: number, extra = '') => ({
      title: `页面${path}`,
      url: `https://site.example/${path}${extra}`,
      content: `内容${path}`,
      score,
    });
    const responses = [
      [page('a', 0.9), page('b', 0.8), page('c', 0.7)],
      [page('b', 0.95, '?utm_source=x'), page('d', 0.6), page('e', 0.5)],
    ];
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url).includes('api.tavily.com')) {
        bodies.push(JSON.parse(init.body));
        const results = responses[Math.min(bodies.length - 1, responses.length - 1)];
        return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    return bodies;
  }

  it('追问重做：沿用旧任务的检索，新来源接着编号，并继续记录', async () => {
    const light = await scripted([
      toolCall('c1', '补充检索'),
      { choices: [{ message: { content: '摘要' } }] },
      { choices: [{ message: { content: '证据整理完毕' } }] },
    ]);
    mockTavily();
    const events: StreamEvent[] = [];
    const queryLog: QueryRecord[] = [];
    const old: QueryRecord = { kind: 'search', at: Date.now(), query: '旧检索', summary: '旧摘要 [1]', sources: [{ title: '旧', url: 'https://old.example/1', index: 1 }] };
    try {
      const prompt = '深度调研开源大模型';
      const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: light.url };
      await executeDagWorkflow({
        dag: DAG, prompt, tables: [], docs: [], history: [],
        settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
        emit: (e) => events.push(e), reused: await prepareReuse([old], { prompt, world: false }), queryLog,
      });
      assert.match(JSON.stringify(light.bodies[0].messages), /旧摘要 \[1\]/);
      const last = (events.filter((e: any) => e.type === 'sources').at(-1) as any).items as GroundSource[];
      assert.deepEqual(last.map((x) => x.index), [1, 2, 3, 4]);
      assert.equal(queryLog.length, 1);
    } finally {
      light.close();
    }
  });

  it('第二次检索沿用已出现来源的编号，新来源顺延，最终列表编号唯一', async () => {
    // DAG 路径每次检索后仍会跑一次"轻量摘要"模型调用，所以脚本是：
    // 研究员(检索1) → 摘要1 → 研究员(检索2) → 摘要2 → 研究员(收尾)
    const light = await scripted([
      toolCall('c1', 'AI 开源大模型 新闻'),
      { choices: [{ message: { content: '摘要1 [1][2][3]' } }] },
      toolCall('c2', '开源大模型 发布 动态'),
      { choices: [{ message: { content: '摘要2 [2][4][5]' } }] },
      { choices: [{ message: { content: '证据整理完毕' } }] },
    ]);
    const tavily = mockTavily();
    const events: StreamEvent[] = [];
    try {
      await executeDagWorkflow({
        dag: DAG,
        prompt: '深度调研今日开源大模型动态',
        tables: [],
        docs: [],
        history: [],
        settings: {
          lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light.url },
          escalation: { provider: 'local', modelId: 'big-m', baseUrl: light.url },
          maxSteps: 4,
          sqlErrorThreshold: 2,
          autoEscalate: false,
        },
        emit: (e) => events.push(e),
      });

      // 第 2 次检索回给研究员的工具结果：b 沿用 [2]，新来源接在 [4]、[5]
      const secondResult = JSON.parse(
        light.bodies[4].messages.filter((m: any) => m.role === 'tool').at(-1).content
      );
      const idx = (path: string) => secondResult.sources.find((s: GroundSource) => s.url.includes(`/${path}`))?.index;
      assert.equal(idx('b'), 2);
      assert.equal(idx('d'), 4);
      assert.equal(idx('e'), 5);

      // 前端收到的来源总表：5 条，编号 1..5 各出现一次，跟踪参数变体没有重复入列
      const lastSources = (events.filter((e: any) => e.type === 'sources').at(-1) as any).items as GroundSource[];
      assert.equal(lastSources.length, 5);
      assert.deepEqual(lastSources.map((s) => s.index).sort(), [1, 2, 3, 4, 5]);

      // 检索选项推断生效：含"新闻/动态"的检索词走 news 主题
      assert.equal(tavily[0].topic, 'news');
      assert.equal(tavily[1].topic, 'news');
      assert.match(secondResult.citationHint, /\[n\]/);
    } finally {
      light.close();
    }
  });
});
