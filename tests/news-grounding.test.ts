/**
 * 新闻必须有真实检索来源（实测 9B 不检索就编出 6 条带引用标号的新闻）。
 * 用本地假模型和假搜索服务驱动真实的 runHarnessSession，不访问外网。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { fastRoute } from '../server/exec/router.ts';
import { runHarnessSession } from '../server/harness.ts';
import { asksForNews } from '../server/harness/newsGrounding.ts';

const FAKE = '半导体设备出货创新高 [1]。\n\n新规发布 [6]。';
type Reply = { text?: string; search?: string };
let replies: Reply[] = [];
let bodies: any[] = [];
let searches: any[] = [];
let results: any[] = [];
let searchStatus = 200;

async function listen(handler: (body: any) => { status?: number; body: unknown }) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const out = handler(raw ? JSON.parse(raw) : {});
      res.statusCode = out.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as any).port}` };
}

let model: Awaited<ReturnType<typeof listen>>;
let tavily: Awaited<ReturnType<typeof listen>>;
const saved = { TAVILY_BASE_URL: process.env.TAVILY_BASE_URL, TAVILY_API_KEY: process.env.TAVILY_API_KEY };

before(async () => {
  model = await listen((body) => {
    bodies.push(body);
    const r = replies[Math.min(bodies.length - 1, replies.length - 1)];
    const message = r.search
      ? { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: r.search }) } }] }
      : { content: r.text };
    return { body: { choices: [{ message, finish_reason: r.search ? 'tool_calls' : 'stop' }] } };
  });
  tavily = await listen((body) => {
    searches.push(body);
    return { status: searchStatus, body: { results } };
  });
  process.env.TAVILY_BASE_URL = tavily.url;
  process.env.TAVILY_API_KEY = 'tvly-test';
});
after(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  model.server.close();
  tavily.server.close();
});

async function ask(prompt: string, script: Reply[], opts: { found?: boolean; status?: number; maxSteps?: number; history?: any[] } = {}) {
  replies = script;
  bodies = [];
  searches = [];
  searchStatus = opts.status ?? 200;
  results = opts.found === false ? [] : [{ title: '真实新闻', url: 'https://news.example/a', content: '真实内容', score: 0.9 }];
  const events: StreamEvent[] = [];
  const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: model.url };
  await runHarnessSession({
    prompt,
    history: opts.history ?? [],
    settings: { lightweight: endpoint, escalation: endpoint, maxSteps: opts.maxSteps ?? 4, sqlErrorThreshold: 2, autoEscalate: false },
    emit: (e) => events.push(e),
  });
  return events.map((e) => (e.type === 'text_delta' ? e.delta : '')).join('');
}

describe('新闻必须有检索来源', () => {
  const Q = '最近半导体设备行业有什么新闻？';

  it('没检索就作答：代码检索一次，编造的草稿不显示，也不带给下一步', async () => {
    const text = await ask(Q, [{ text: FAKE }, { text: '真实新闻摘要 [1]。' }]);
    assert.equal(searches.length, 1);
    assert.match(searches[0].query, /半导体设备/);
    assert.equal(text.trim(), '真实新闻摘要 [1]。');
    assert.match(JSON.stringify(bodies[1].messages), /真实新闻/);
    assert.doesNotMatch(JSON.stringify(bodies[1].messages), /出货创新高/);
  });

  it('只剩一步时也据来源重写，不沿用草稿', async () => {
    const text = await ask(Q, [{ text: FAKE }, { text: '真实新闻摘要 [1]。' }], { maxSteps: 1 });
    assert.match(text, /真实新闻摘要/);
    assert.doesNotMatch(text, /出货创新高/);
  });

  it('检索为空或失败：不显示编造内容，说明原因', async () => {
    const empty = await ask(Q, [{ text: FAKE }], { found: false });
    assert.match(empty, /没有找到相关来源/);
    assert.doesNotMatch(empty, /出货创新高/);
    const failed = await ask(Q, [{ text: FAKE }], { status: 400 });
    assert.match(failed, /联网检索没有成功/);
    assert.doesNotMatch(failed, /出货创新高/);
  });

  it('模型自己检索过就不再重复；对不上来源的标号去掉并说明', async () => {
    const text = await ask(Q, [{ search: '半导体设备 2026年12月' }, { text: '甲 [1]，乙 [6]，见 [2](https://x.example)，`a[7]`。' }]);
    assert.equal(searches.length, 1);
    assert.match(text, /甲 \[1\]，乙 ，见 \[2\]\(https:\/\/x\.example\)，`a\[7\]`。/);
    assert.match(text, /有 1 处引用标号/);
  });

  it('翻译、写作、追问上文和不要联网：不替用户联网，也不替换回答', async () => {
    const history = [{ role: 'user', content: '最近有什么新闻' }, { role: 'assistant', content: '甲 [1]' }];
    for (const [q, h] of [
      ['把这条新闻翻译成英文：某厂投产', []],
      ['帮我写一条今天公司开业的新闻', []],
      ['刚才第 2 条新闻是哪天的？', history],
    ] as const) {
      const text = await ask(q, [{ text: '正常回答。' }], { history: [...h] });
      assert.equal(searches.length, 0, q);
      assert.equal(text.trim(), '正常回答。', q);
    }
    const offline = await ask('不要联网，说说最近有什么新闻', [{ text: '一般性回答。' }]);
    assert.equal(searches.length, 0);
    assert.match(offline, /没有联网[\s\S]*一般性回答/);
  });

  it('热搜也能补检索；上文已有出处时，检索失败不丢掉回答', async () => {
    const hot = await ask('今天热搜有哪些', [{ text: FAKE }, { text: '真实新闻摘要 [1]。' }]);
    assert.equal(searches[0]?.query, '今天热搜有哪些');
    assert.match(hot, /真实新闻摘要/);
    const kept = await ask('今天的新闻里哪些和芯片有关', [{ text: '甲与芯片有关。' }],
      { found: false, history: [{ role: 'user', content: '今天有什么新闻' }, { role: 'assistant', content: '甲 [1]' }] });
    assert.match(kept, /没有本轮检索来源[\s\S]*甲与芯片有关/);
  });

  it('识别边界', () => {
    for (const q of [Q, '今天科技头条有哪些', '帮我查一下：今天的 AI 新闻', '搜一下本周汽车新闻', '新闻汇总', '近期资讯', '国内新闻', 'AI新闻', '给我讲讲OpenAI的新闻',
      '半导体新闻 2026年12月', 'latest AI news', '写一份最近半导体新闻的简报', '今天有什么新闻？怎么看待这些新闻', '查一下最近的芯片新闻，要求：'.padEnd(80, '详细')]) {
      assert.equal(asksForNews(q), true, q);
    }
    for (const q of ['新闻学专业好就业吗', '写新闻稿', '怎么查最新新闻', '新闻的五要素有哪些', '查一下新闻联播几点播', '知识库里找一下新闻发布流程',
      '有什么好的新闻App推荐', '这几条新闻里有哪些共同点', '什么是新闻', '有哪些头条标题技巧', 'Translate this news today', `总结：${'某厂今天发布新闻。'.repeat(8)}`]) {
      assert.equal(asksForNews(q), false, q);
    }
    // 头条、资讯也要走有联网工具的流程，不让单次直答凭空写
    for (const prompt of ['今天科技头条有哪些', 'latest AI news']) {
      assert.equal(fastRoute({ prompt, tables: [], docs: [] } as any)?.target, 'native', prompt);
    }
  });
});
