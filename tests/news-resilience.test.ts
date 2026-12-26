/** 联网新闻链路的韧性回归：429 重试 / 输出上限参数名 / 文档类不加时间过滤 / 运行时日期 / 新闻直达路由 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { describeToday, localDateInfo } from '../server/clock.ts';
import { GatewayHttpError, invokeGatewayModel, parseRetryAfterMs, PROVIDER_CATALOG, rateLimitWaitMs } from '../server/gateway.ts';
import { shouldBypassSmallModelRouter } from '../server/harness/route.ts';
import { inferSearchOptions } from '../server/search.ts';

/** 启动一个按脚本依次应答的假 OpenAI 兼容端点 */
async function fakeEndpoint(script: Array<{ status: number; headers?: Record<string, string>; body: unknown }>) {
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

describe('429 该等多久', () => {
  const zhipu = (code: string, message: string) => JSON.stringify({ error: { code, message } });
  it('服务商写了就按它的；没写时 2 秒起翻倍', () => {
    assert.equal(rateLimitWaitMs('7', '', 3), 7000);
    // 智谱的真实返回：只有错误码，没有等待时间
    const body = zhipu('1302', '您的账户已达到速率限制，请您控制请求频率');
    assert.deepEqual([0, 1, 2, 3].map((n) => rateLimitWaitMs(null, body, n)), [2000, 4000, 8000, 16000]);
    assert.equal(rateLimitWaitMs(null, zhipu('1305', '该模型当前访问量过大，请您稍后再试'), 0), 2000);
    assert.equal(rateLimitWaitMs(null, '', 0), 2000);
  });
  it('欠费、额度到上限、套餐无权限：等也没用，不重试', () => {
    for (const body of [zhipu('1113', '您的账户已欠费，请充值后重试'), zhipu('1308', '已达到 5 小时的使用上限'), zhipu('1311', '当前订阅套餐暂未开放该模型权限'),
      JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } })])
      assert.equal(rateLimitWaitMs(null, body, 0), undefined, body);
  });
});

describe('OpenAI 兼容通道：429 / 404 / 输出上限', () => {
  it('429 没写等待时间：等一会儿再试并成功；额度用完只请求一次', async () => {
    const limited = (code: string, message: string) => ({ status: 429, body: { error: { code, message } } });
    const ep = await fakeEndpoint([limited('1302', '您的账户已达到速率限制'), { status: 200, body: OK }]);
    const broke = await fakeEndpoint([limited('1113', '您的账户已欠费'), { status: 200, body: OK }]);
    try {
      assert.equal((await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl })).text, 'ok');
      assert.equal(ep.seen.length, 2);
      await assert.rejects(call({ provider: 'local', modelId: 'm', baseUrl: broke.baseUrl }), GatewayHttpError);
      assert.equal(broke.seen.length, 1);
    } finally {
      ep.close();
      broke.close();
    }
  });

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
    const ep = await fakeEndpoint([{ status: 429, headers: { 'retry-after': '120' }, body: { error: { message: 'org-secret at http://10.0.0.8 ' + 'x'.repeat(500) } } }]);
    try {
      await assert.rejects(call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }), (e: any) => {
        assert.ok(e instanceof GatewayHttpError);
        assert.equal(e.isRateLimited, true);
        assert.equal(e.retryAfterMs, 120_000);
        assert.match(e.message, /请求过于频繁.*建议 120\.0s 后重试/);
        assert.doesNotMatch(e.message, /org-secret|10\.0\.0\.8|xxx/, '上游正文不得转发');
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

  it('等待期间收到取消信号：立即结束，不睡满 Retry-After', async () => {
    const ep = await fakeEndpoint([{ status: 429, headers: { 'retry-after': '15' }, body: { error: { message: 'rl' } } }]);
    try {
      const ac = new AbortController();
      const t0 = Date.now();
      const p = call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }, { signal: ac.signal });
      setTimeout(() => ac.abort(new Error('用户取消')), 100);
      await assert.rejects(p, /用户取消/);
      assert.ok(Date.now() - t0 < 3000, '应在取消后立即返回');
    } finally {
      ep.close();
    }
  });

  it('404 model_not_found：不重试，标记为模型不可用', async () => {
    const ep = await fakeEndpoint([{ status: 404, body: { error: { message: 'The model `x` does not exist', code: 'model_not_found' } } }]);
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

  it('输出上限：groq 用 max_completion_tokens，其余用 max_tokens；不传则不带', async () => {
    const prev = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = 'gk';
    const ep = await fakeEndpoint([{ status: 200, body: OK }]);
    try {
      await call({ provider: 'groq', modelId: 'openai/gpt-oss-20b', baseUrl: ep.baseUrl }, { maxOutputTokens: 300 });
      assert.equal(ep.seen[0].max_completion_tokens, 300);
      assert.equal(ep.seen[0].max_tokens, undefined);
      await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl }, { maxOutputTokens: 300 });
      assert.equal(ep.seen[1].max_tokens, 300);
      assert.equal(ep.seen[1].max_completion_tokens, undefined);
      await call({ provider: 'local', modelId: 'm', baseUrl: ep.baseUrl });
      assert.equal(ep.seen[2].max_tokens, undefined);
    } finally {
      ep.close();
      if (prev === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prev;
    }
  });

  it('Groq 推荐模型不含已停服的模型', () => {
    const all = [...PROVIDER_CATALOG.groq.suggestedSmallModels, ...PROVIDER_CATALOG.groq.suggestedLargeModels];
    for (const dead of ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b']) {
      assert.ok(!all.includes(dead), `${dead} 已停服，不应再推荐`);
    }
  });
});

describe('检索选项推断：文档类不加时间过滤', () => {
  it('"最新文档"类问题不被推断成 news + 时间窗口', () => {
    for (const q of ['查一下 Tavily 最新的文档', '找 React 最新版本的官方 documentation', '最近的 Qwen 技术论文']) {
      const o = inferSearchOptions(q);
      assert.equal(o.topic, undefined, q);
      assert.equal(o.timeRange, undefined, q);
    }
  });
  it('强新闻词优先于文档词；模型显式参数始终优先', () => {
    assert.equal(inferSearchOptions('OpenAI 文档更新的最新新闻').topic, 'news');
    const o = inferSearchOptions('查文档', { topic: 'news', time_range: 'week' });
    assert.equal(o.topic, 'news');
    assert.equal(o.timeRange, 'week');
  });
  it('普通新闻问题仍按原逻辑推断（今日→day）', () => {
    assert.deepEqual(
      { t: inferSearchOptions('搜索今日 AI 最新新闻').topic, r: inferSearchOptions('搜索今日 AI 最新新闻').timeRange },
      { t: 'news', r: 'day' }
    );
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
  const route = (p: string, tables: any[] = [], docs: any[] = []) => shouldBypassSmallModelRouter(p, tables, docs, [], 0);

  it('线上日志里那条问题直达 news_search（不再多走一次小模型路由）', () => {
    assert.equal(route('搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源')?.workflow, 'news_search');
  });
  it('其他常见说法', () => {
    for (const p of ['联网查一下 OpenAI 的动态', '今天有什么 AI 资讯', '最新发布的开源大模型有哪些，搜索一下近期动态']) {
      assert.equal(route(p)?.workflow, 'news_search', p);
    }
  });
  it('不误伤：有表格时的"最新"、新闻稿写作、普通问答', () => {
    const tables = [{ tableName: 't' }];
    assert.notEqual(route('最新订单的金额汇总', tables)?.workflow, 'news_search');
    assert.equal(route('今日新闻', tables)?.workflow, 'news_search'); // 严格规则仍无条件直达
    assert.notEqual(route('帮我润色这篇新闻稿')?.workflow, 'news_search');
    assert.notEqual(route('解释一下什么是 TCP 三次握手')?.workflow, 'news_search');
  });
});

describe('Groq qwen3.8 的思考参数（经 model-capabilities.json）', () => {
  it('轻量档默认关闭推理（none），升级档为 high；其他 Groq 模型不发送', async () => {
    const { resolveThinking } = await import('../server/thinking.ts');
    assert.deepEqual(resolveThinking({ provider: 'groq', modelId: 'qwen/qwen3.8-27b' }, 'lightweight').patch, { reasoning_effort: 'none' });
    assert.deepEqual(resolveThinking({ provider: 'groq', modelId: 'qwen/qwen3.8-27b' }, 'escalation').patch, { reasoning_effort: 'high', reasoning_format: 'parsed' });
    // 开启推理时必须同时发 reasoning_format=parsed：Groq 默认是 raw，思考会以 <think> 混进用户可见的回答
    // gpt-oss 不支持 none（真实请求实测：none/minimal 返回 400，只接受 low/medium/high）。
    // 它不能关闭推理，所以轻量档的 off 降级为 low，绝不发送 none；推理 token 计入输出额度，限额紧时必须用 low
    const ossLight = resolveThinking({ provider: 'groq', modelId: 'openai/gpt-oss-20b' }, 'lightweight').patch as { reasoning_effort?: string };
    assert.deepEqual(ossLight, { reasoning_effort: 'low' });
    assert.notEqual(ossLight.reasoning_effort, 'none');
    assert.deepEqual(resolveThinking({ provider: 'groq', modelId: 'openai/gpt-oss-120b' }, 'escalation').patch, { reasoning_effort: 'high' });
    // 其他未收录的 Groq 模型仍然不发送任何值
    assert.equal(resolveThinking({ provider: 'groq', modelId: 'llama-unknown-model' }, 'lightweight').patch, undefined);
  });
});
