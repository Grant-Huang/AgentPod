/** 联网检索链路回归：429 重试 / 参数名 / Tavily 选项 / 检索策略 / 日期 / 路由直达 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import { localDateInfo, describeToday } from '../server/clock.ts';
import {
  GatewayHttpError,
  invokeGatewayModel,
  parseRetryAfterMs,
  PROVIDER_CATALOG,
  runTavilyWebSearch,
  supportsReasoningNone,
} from '../server/gateway.ts';
import { shouldBypassSmallModelRouter } from '../server/harness.ts';
import {
  inferSearchOptions,
  relaxSearchOptions,
  resolveSearchOptions,
  sanitizeSearchOptions,
} from '../server/searchPolicy.ts';

/** 启动一个按脚本依次应答的假 OpenAI 兼容端点 */
async function fakeEndpoint(
  script: Array<{ status: number; headers?: Record<string, string>; body: unknown }>
) {
  const seen: any[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      seen.push(JSON.parse(b));
      const step = script[Math.min(seen.length - 1, script.length - 1)];
      res.statusCode = step.status;
      res.setHeader('content-type', 'application/json');
      for (const [k, v] of Object.entries(step.headers || {})) res.setHeader(k, v);
      res.end(JSON.stringify(step.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  return { seen, baseUrl, close: () => server.close() };
}

const OK = { choices: [{ message: { content: 'ok' } }] };
const call = (endpoint: any, extra: Record<string, unknown> = {}) =>
  invokeGatewayModel({
    endpoint,
    tier: 'lightweight',
    systemInstruction: 's',
    messages: [{ role: 'user', text: 'hi' }],
    allowTools: false,
    ...extra,
  });

describe('parseRetryAfterMs', () => {
  it('Retry-After 头：秒数与 HTTP 日期', () => {
    assert.equal(parseRetryAfterMs('14', ''), 14_000);
    assert.equal(parseRetryAfterMs('0.5', ''), 500);
    const now = Date.parse('2026-12-11T00:00:00Z');
    assert.equal(parseRetryAfterMs('Fri, 11 Dec 2026 00:00:10 GMT', '', now), 10_000);
  });
  it('正文里的 "try again in ..."：s / ms / 复合单位', () => {
    assert.equal(parseRetryAfterMs(null, 'Please try again in 14.5s.'), 14_500);
    assert.equal(parseRetryAfterMs(null, 'try again in 1m2.5s'), 62_500);
    assert.equal(parseRetryAfterMs(null, 'try again in 250ms'), 250);
  });
  it('被截断（"in 14."）或无信息时返回 undefined，头优先于正文', () => {
    assert.equal(parseRetryAfterMs(null, 'Please try again in 14.'), undefined);
    assert.equal(parseRetryAfterMs(null, 'nothing here'), undefined);
    assert.equal(parseRetryAfterMs('3', 'try again in 99s'), 3000);
  });
});

describe('OpenAI 兼容通道：429 / 404 / 参数', () => {
  it('429 且建议等待很短：原地等待后重试同一模型并成功', async () => {
    const ep = await fakeEndpoint([
      { status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'rate limit', code: 'rate_limit_exceeded' } } },
      { status: 200, body: OK },
    ]);
    try {
      const r = await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl });
      assert.equal(r.text, 'ok');
      assert.equal(ep.seen.length, 2);
    } finally {
      ep.close();
    }
  });

  it('429 且等待过久：不原地等，立即抛出带建议等待时间的 GatewayHttpError', async () => {
    const ep = await fakeEndpoint([
      { status: 429, headers: { 'retry-after': '120' }, body: { error: { message: 'x'.repeat(500) } } },
    ]);
    try {
      await assert.rejects(call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }), (e: any) => {
        assert.ok(e instanceof GatewayHttpError);
        assert.equal(e.status, 429);
        assert.equal(e.isRateLimited, true);
        assert.equal(e.retryAfterMs, 120_000);
        assert.match(e.message, /建议 120\.0s 后重试/); // 正文被截断后提示仍在
        return true;
      });
      assert.equal(ep.seen.length, 1);
    } finally {
      ep.close();
    }
  });

  it('429 持续出现：最多重试 2 次后抛出（共 3 次请求）', async () => {
    const ep = await fakeEndpoint([{ status: 429, headers: { 'retry-after': '0' }, body: { error: { message: 'rl' } } }]);
    try {
      await assert.rejects(call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }), GatewayHttpError);
      assert.equal(ep.seen.length, 3);
    } finally {
      ep.close();
    }
  });

  it('404 model_not_found：不重试，标记为模型不可用', async () => {
    const ep = await fakeEndpoint([
      { status: 404, body: { error: { message: 'The model `x` does not exist', code: 'model_not_found' } } },
    ]);
    try {
      await assert.rejects(call({ provider: 'local', modelId: 'x', baseUrl: ep.baseUrl }), (e: any) => {
        assert.ok(e instanceof GatewayHttpError);
        assert.equal(e.isModelUnavailable, true);
        assert.equal(e.code, 'model_not_found');
        return true;
      });
      assert.equal(ep.seen.length, 1);
    } finally {
      ep.close();
    }
  });

  it('输出上限：groq 用 max_completion_tokens，其余用 max_tokens；reasoning_effort 仅 groq+qwen3 才发送', async () => {
    const prev = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = 'gk';
    const ep = await fakeEndpoint([{ status: 200, body: OK }]);
    try {
      await call({ provider: 'groq', modelId: 'qwen/qwen3.8-27b', baseUrl: ep.baseUrl }, { maxOutputTokens: 300, reasoningEffort: 'none' });
      assert.equal(ep.seen[0].max_completion_tokens, 300);
      assert.equal(ep.seen[0].max_tokens, undefined);
      assert.equal(ep.seen[0].reasoning_effort, 'none');

      // groq 上不支持 none 的模型（gpt-oss）：必须不发，否则会被 400 拒绝
      await call({ provider: 'groq', modelId: 'openai/gpt-oss-20b', baseUrl: ep.baseUrl }, { maxOutputTokens: 300, reasoningEffort: 'none' });
      assert.equal(ep.seen[1].reasoning_effort, undefined);

      await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }, { maxOutputTokens: 300, reasoningEffort: 'none' });
      assert.equal(ep.seen[2].max_tokens, 300);
      assert.equal(ep.seen[2].max_completion_tokens, undefined);
      assert.equal(ep.seen[2].reasoning_effort, undefined);

      // 不传则不带任何限制字段
      await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl });
      assert.equal(ep.seen[3].max_tokens, undefined);
    } finally {
      ep.close();
      if (prev === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prev;
    }
  });

  it('supportsReasoningNone / Groq 推荐模型不再包含已停服的模型', () => {
    assert.equal(supportsReasoningNone({ provider: 'groq', modelId: 'qwen/qwen3.8-27b' }), true);
    assert.equal(supportsReasoningNone({ provider: 'groq', modelId: 'openai/gpt-oss-120b' }), false);
    assert.equal(supportsReasoningNone({ provider: 'openrouter', modelId: 'qwen/qwen3-32b' }), false);
    const all = [...PROVIDER_CATALOG.groq.suggestedSmallModels, ...PROVIDER_CATALOG.groq.suggestedLargeModels];
    for (const dead of ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b']) {
      assert.ok(!all.includes(dead), `${dead} 已停服，不应再推荐`);
    }
  });
});

describe('检索策略 searchPolicy', () => {
  it('新闻类问题：推断 topic=news；"今日"收紧到 day，其余默认 week', () => {
    assert.deepEqual(inferSearchOptions('搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源'), { topic: 'news', timeRange: 'day' });
    assert.deepEqual(inferSearchOptions('最近有什么 AI 行业资讯'), { topic: 'news', timeRange: 'week' });
    assert.deepEqual(inferSearchOptions('本月的芯片新闻'), { topic: 'news', timeRange: 'month' });
  });
  it('文档/技术资料类：不加任何过滤（避免丢掉发布日期很旧的页面）', () => {
    assert.deepEqual(inferSearchOptions('查一下 Tavily 最新的 API 文档'), {});
    assert.deepEqual(inferSearchOptions('找 React 最新版本的官方文档'), {});
    assert.deepEqual(inferSearchOptions('什么是向量数据库'), {});
  });
  it('强新闻词优先于文档词', () => {
    assert.equal(inferSearchOptions('OpenAI API 最新新闻').topic, 'news');
  });
  it('模型显式参数优先；非法值被丢弃；只要模型传了合法字段就不再叠加推断', () => {
    assert.deepEqual(sanitizeSearchOptions({ topic: 'NEWS', time_range: 'week' }), { topic: 'news', timeRange: 'week' });
    assert.deepEqual(sanitizeSearchOptions({ topic: 'finance', time_range: 'decade' }), {});
    assert.deepEqual(resolveSearchOptions({ topic: 'general' }, '今天的新闻'), { topic: 'general' });
    assert.deepEqual(resolveSearchOptions({ topic: 'bogus' }, '今天的新闻'), { topic: 'news', timeRange: 'day' });
    assert.deepEqual(resolveSearchOptions({}, '解释一下 TCP'), {});
  });
  it('放宽：day→week；week/month/year 或仅 topic→去掉限制；本来无限制→null', () => {
    assert.deepEqual(relaxSearchOptions({ topic: 'news', timeRange: 'day' }), { topic: 'news', timeRange: 'week' });
    assert.deepEqual(relaxSearchOptions({ topic: 'news', timeRange: 'week' }), {});
    assert.deepEqual(relaxSearchOptions({ topic: 'news' }), {});
    assert.equal(relaxSearchOptions({}), null);
    assert.equal(relaxSearchOptions({ topic: 'general' }), null);
  });
});

describe('Tavily 调用（mock fetch）', () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.TAVILY_API_KEY;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevKey;
  });

  const item = (n: number, extra: Record<string, unknown> = {}) => ({
    title: `标题${n}`,
    url: `https://example.com/${n}`,
    content: `内容${n}`,
    ...extra,
  });
  /** 按调用顺序返回预设结果，并记录请求体 */
  function mockTavily(responses: any[][]) {
    const bodies: any[] = [];
    process.env.TAVILY_API_KEY = 'tk';
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body));
      const results = responses[Math.min(bodies.length - 1, responses.length - 1)];
      return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    return bodies;
  }
  const dummyEndpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:1/v1' } as any;

  it('带上 topic=news 与 time_range；summarize=false 时不调用任何模型并保留发布日期', async () => {
    const bodies = mockTavily([[item(1, { published_date: '2026-12-10' }), item(2), item(3)]]);
    const r = await runTavilyWebSearch('q', dummyEndpoint, { topic: 'news', timeRange: 'day', summarize: false });
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].topic, 'news');
    assert.equal(bodies[0].time_range, 'day');
    assert.match(r.summary, /\[1\] 标题1/);
    assert.match(r.summary, /发布日期: 2026-12-10/);
    assert.equal(r.usage, undefined); // 没有摘要模型调用
    assert.equal(r.relaxedNote, undefined);
    assert.equal(r.sources.length, 3);
  });

  it('无选项时请求体不含 topic / time_range（保持旧行为）', async () => {
    const bodies = mockTavily([[item(1), item(2)]]);
    await runTavilyWebSearch('q', dummyEndpoint, { summarize: false });
    assert.equal('topic' in bodies[0], false);
    assert.equal('time_range' in bodies[0], false);
  });

  it('结果过少：自动放宽重查一次（day→week），并给出说明', async () => {
    const bodies = mockTavily([[item(1)], [item(1), item(2), item(3), item(4)]]);
    const r = await runTavilyWebSearch('q', dummyEndpoint, { topic: 'news', timeRange: 'day', summarize: false });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].time_range, 'week');
    assert.deepEqual(r.appliedOptions, { topic: 'news', timeRange: 'week' });
    assert.match(r.relaxedNote || '', /已放宽/);
    assert.equal(r.sources.length, 4);
  });

  it('放宽后仍不比原来多：保留原结果，不谎称放宽', async () => {
    const bodies = mockTavily([[item(1)], []]);
    const r = await runTavilyWebSearch('q', dummyEndpoint, { topic: 'news', timeRange: 'week', summarize: false });
    assert.equal(bodies.length, 2);
    assert.equal(r.relaxedNote, undefined);
    assert.equal(r.sources.length, 1);
  });

  it('没有任何过滤时结果少也不重查', async () => {
    const bodies = mockTavily([[item(1)]]);
    await runTavilyWebSearch('q', dummyEndpoint, { summarize: false });
    assert.equal(bodies.length, 1);
  });
});

describe('运行时日期', () => {
  it('按指定时区取日期（跨日边界）', () => {
    const t = new Date('2026-12-10T20:30:00Z');
    assert.equal(localDateInfo(t, 'Asia/Shanghai').isoDate, '2026-12-11'); // UTC+8 已跨日
    assert.equal(localDateInfo(t, 'UTC').isoDate, '2026-12-10');
    assert.equal(localDateInfo(t, 'Asia/Shanghai').weekday, '星期五');
  });
  it('非法时区回退而不是抛错；提示语包含日期', () => {
    const t = new Date('2026-12-11T00:00:00Z');
    assert.doesNotThrow(() => localDateInfo(t, 'Not/AZone'));
    assert.match(describeToday(t, 'UTC'), /2026-12-11/);
  });
});

describe('路由直达：新闻类措辞', () => {
  const route = (p: string, tables: any[] = [], docs: any[] = []) =>
    shouldBypassSmallModelRouter(p, tables, docs, [], 0);

  it('线上日志里那条问题现在直达 news_search（不再多走一次小模型路由）', () => {
    const r = route('搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源');
    assert.equal(r?.workflow, 'news_search');
  });
  it('其他常见说法', () => {
    for (const p of ['联网查一下 OpenAI 的动态', '今天有什么 AI 资讯', '最新发布的开源大模型有哪些，搜索一下近期动态']) {
      assert.equal(route(p)?.workflow, 'news_search', p);
    }
  });
  it('不误伤：有表格/文档时的"最新"、新闻稿写作、普通问答', () => {
    const tables = [{ tableName: 't' }];
    assert.notEqual(route('最新订单的金额汇总', tables)?.workflow, 'news_search');
    assert.equal(route('今日新闻', tables)?.workflow, 'news_search'); // 严格规则（今日新闻）仍无条件直达
    assert.notEqual(route('帮我润色这篇新闻稿')?.workflow, 'news_search');
    assert.notEqual(route('解释一下什么是 TCP 三次握手')?.workflow, 'news_search');
  });
});
