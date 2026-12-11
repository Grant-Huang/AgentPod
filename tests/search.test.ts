/** 联网检索优化测试：参数推断、去重编号、Tavily 请求形态、放宽重试、429 重试 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { runTavilyWebSearch } from '../server/gateway.ts';
import { inferSearchOptions, normalizeUrl, rankResults } from '../server/search.ts';

describe('inferSearchOptions', () => {
  it('按关键词推断主题与时间窗口', () => {
    assert.deepEqual(
      { t: inferSearchOptions('今天 AI 芯片最新新闻').topic, r: inferSearchOptions('今天 AI 芯片最新新闻').timeRange },
      { t: 'news', r: 'day' }
    );
    assert.equal(inferSearchOptions('本周新能源汽车动态').timeRange, 'week');
    assert.equal(inferSearchOptions('近期光伏政策').timeRange, 'month');
    assert.equal(inferSearchOptions('英伟达财报 earnings').topic, 'finance');
    // 无线索：保持默认，不乱加限制
    const plain = inferSearchOptions('什么是向量数据库');
    assert.equal(plain.topic, undefined);
    assert.equal(plain.timeRange, undefined);
  });

  it('模型显式参数优先，非法值被忽略，域名被清洗', () => {
    const o = inferSearchOptions('今天的新闻', {
      topic: 'general',
      time_range: 'year',
      include_domains: ['https://www.Reuters.com/world', 'not a domain', 'xinhuanet.com'],
    });
    assert.equal(o.topic, 'general');
    assert.equal(o.timeRange, 'year');
    assert.deepEqual(o.includeDomains, ['www.reuters.com', 'xinhuanet.com']);
    assert.equal(inferSearchOptions('x', { topic: 'bogus', time_range: 'decade' }).topic, undefined);
  });
});

describe('normalizeUrl / rankResults', () => {
  it('去掉跟踪参数与片段后视为同一 URL', () => {
    assert.equal(
      normalizeUrl('https://Example.com/a/?utm_source=x&id=1#top'),
      normalizeUrl('https://example.com/a?id=1')
    );
  });

  it('去重后按相关度排序，编号连续；已知来源沿用原编号', () => {
    const known = [{ title: 'old', url: 'https://a.com/1', index: 1 }];
    const { ranked, duplicates } = rankResults(
      [
        { title: 'low', url: 'https://b.com/low', content: 'x', score: 0.2 },
        { title: 'dup', url: 'https://b.com/low?utm_medium=y', content: 'x', score: 0.2 },
        { title: 'high', url: 'https://c.com/high', content: 'y', score: 0.9, published_date: '2026-12-01' },
        { title: 'old again', url: 'https://a.com/1', content: 'z', score: 0.5 },
        { title: '', url: 'https://empty.com', content: '' },
      ],
      10,
      known
    );
    assert.equal(duplicates, 1);
    assert.deepEqual(
      ranked.map((r) => [r.source.title, r.source.index]),
      [['high', 2], ['old again', 1], ['low', 3]]
    );
    assert.equal(ranked[0].source.publishedDate, '2026-12-01');
    assert.equal(ranked[0].source.domain, 'c.com');
  });
});

describe('runTavilyWebSearch（假 Tavily + 假摘要模型）', () => {
  it('Bearer 鉴权、topic/time_range 透传、零结果放宽重搜、429 重试一次', async () => {
    const seen: any[] = [];
    let calls = 0;
    const tavily = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = JSON.parse(b);
        seen.push({ auth: req.headers.authorization, url: req.url, body });
        calls++;
        res.setHeader('content-type', 'application/json');
        if (calls === 1) {
          res.statusCode = 429;
          res.setHeader('retry-after', '0');
          return res.end('{}');
        }
        // 带 time_range 的请求返回空；放宽后才有结果
        const results = body.time_range
          ? []
          : [{ title: 'T', url: 'https://x.com/a?utm_source=z', content: 'c', score: 0.8, published_date: '2026-12-09' }];
        res.end(JSON.stringify({ results }));
      });
    });
    let summaryPrompt = '';
    const llm = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        summaryPrompt = JSON.parse(b).messages.map((m: any) => m.content).join('\n');
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '摘要 [1]' } }] }));
      });
    });
    await Promise.all([tavily, llm].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
    const port = (s: http.Server) => (s.address() as any).port;
    const prev = { k: process.env.TAVILY_API_KEY, u: process.env.TAVILY_BASE_URL, c: process.env.CUSTOM_LLM_API_KEY };
    process.env.TAVILY_API_KEY = 'tvly-test';
    process.env.TAVILY_BASE_URL = `http://127.0.0.1:${port(tavily)}`;
    process.env.CUSTOM_LLM_API_KEY = 'ck';
    try {
      const r = await runTavilyWebSearch(
        '今日 AI 新闻',
        { provider: 'custom', modelId: 'm', baseUrl: `http://127.0.0.1:${port(llm)}/v1` },
        { topic: 'news', timeRange: 'day' }
      );
      assert.equal(seen.length, 3, '429 重试 1 次 + 放宽重搜 1 次');
      assert.equal(seen[0].auth, 'Bearer tvly-test');
      assert.equal(seen[0].url, '/search');
      assert.equal(seen[0].body.api_key, undefined, '不应再把密钥放进请求体');
      assert.equal(seen[0].body.topic, 'news');
      assert.equal(seen[1].body.time_range, 'day');
      assert.equal(seen[2].body.time_range, undefined, '放宽后不再带时间窗口');
      assert.equal(r.meta.relaxed, true);
      assert.equal(r.sources.length, 1);
      assert.equal(r.sources[0].index, 1);
      assert.equal(r.sources[0].publishedDate, '2026-12-09');
      assert.match(summaryPrompt, /发布时间: 2026-12-09/);
      assert.match(summaryPrompt, /今天是 \d{4}-\d{2}-\d{2}/);
    } finally {
      for (const [k, v] of [['TAVILY_API_KEY', prev.k], ['TAVILY_BASE_URL', prev.u], ['CUSTOM_LLM_API_KEY', prev.c]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      tavily.close();
      llm.close();
    }
  });

  it('401 给出可操作提示', async () => {
    const srv = http.createServer((_q, res) => {
      res.statusCode = 401;
      res.end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const prev = { k: process.env.TAVILY_API_KEY, u: process.env.TAVILY_BASE_URL };
    process.env.TAVILY_API_KEY = 'bad';
    process.env.TAVILY_BASE_URL = `http://127.0.0.1:${(srv.address() as any).port}`;
    try {
      await assert.rejects(
        runTavilyWebSearch('q', { provider: 'custom', modelId: 'm', baseUrl: 'http://127.0.0.1:1/v1' }),
        /401.*TAVILY_API_KEY/
      );
    } finally {
      if (prev.k === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = prev.k;
      if (prev.u === undefined) delete process.env.TAVILY_BASE_URL; else process.env.TAVILY_BASE_URL = prev.u;
      srv.close();
    }
  });
});
