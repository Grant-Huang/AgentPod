/**
 * 新闻检索流程的来源约束：没有检索到来源，就不能把带日期、带引用的“新闻”当结果给出。
 * 规则部分是纯函数；集成部分用脚本化的假模型和本地假搜索服务驱动真实的 runHarnessSession，不访问外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { GroundSource, StreamEvent } from '../src/shared/types.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newsevidence-'));
process.chdir(dir);
const { cleanCitations, dropUnsourced, looksSourced, NEWS_NUDGE, OFFLINE_NEWS_NOTICE, planNews } = await import('../server/harness/newsEvidence.ts');
const { createManualDocumentContext } = await import('../server/docParser.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { shouldBypassSmallModelRouter } = await import('../server/harness/route.ts');
const { fastRoute } = await import('../server/exec/router.ts');

const ASK = '最近半导体设备行业有什么新闻？';
const FAKE = '1. 2026年12月28日，甲公司发布新一代光刻机 [1]\n2. 2026年12月27日，乙公司扩产 [2]\n\n来源：\n[1] 某某财经\n[2] 某某日报';
const src = (n: number): GroundSource => ({ title: `新闻${n}`, url: `https://news.example/${n}`, index: n });

describe('规则：能否联网、是否必须有来源', () => {
  const plan = (p: string, files = false, history = false) => planNews(p, 'news_search', files, history);
  it('问新闻必须有来源，检索词不带本厂内容', () => {
    for (const p of [ASK, '今天有什么 AI 资讯', '联网查一下 OpenAI 的动态', '总结以下领域的最新新闻：AI、芯片', '总结这段时间的半导体新闻', '不要搜索体育新闻，只看科技新闻',
      '写一份最近半导体新闻的摘要', '搜一下今天的英伟达新闻，翻译成英文']) {
      const r = plan(p);
      assert.deepEqual([r.offline, r.guard, r.explicit], [false, 'whole', true], p);
      assert.ok(r.query, p);
    }
    assert.equal(plan('行业最近动态，我们工厂今天产量多少').query.includes('工厂'), false);
  });
  it('头条和英文问法也走新闻流程，不交给没有工具的单次直答', () => {
    for (const p of ['今天科技头条有哪些', '最近有什么头条', 'latest AI news', "What are today's top headlines?"]) {
      assert.equal(fastRoute({ prompt: p, tables: [], docs: [] } as any)?.target, 'native', p);
      assert.equal(shouldBypassSmallModelRouter(p, [], [], [], 0)?.workflow, 'news_search', p);
      const r = plan(p);
      assert.deepEqual([r.guard, r.explicit, !!r.query], ['whole', true, true], p);
    }
    for (const p of ['有哪些头条标题技巧', 'write a news article about our picnic']) assert.notEqual(shouldBypassSmallModelRouter(p, [], [], [], 0)?.workflow, 'news_search', p);
  });
  it('只是名称里带“新闻”：不强制检索，检索失败也不替换回答；同时在问新闻的照常约束', () => {
    for (const p of ['新闻网站有哪些', '有什么好的新闻App推荐', '新闻的五要素有哪些', '知识库里找一下新闻发布流程', '查一下新闻联播几点播']) {
      assert.deepEqual([plan(p).guard, plan(p).explicit], ['mark', false], p);
    }
    for (const p of ['新闻联播今天有什么新闻', '各大新闻网站最近的新闻', '新闻发布会上的最新动态']) assert.equal(plan(p).guard, 'whole', p);
  });
  it('翻译润色、要求不联网、问附件：不联网，也没有检索词', () => {
    for (const p of ['把这段新闻翻译成英文：甲公司 12 月 1 日发布新品', '润色：甲公司今日发布新闻', '翻译成英文 甲公司今天宣布的新闻', '下面这条新闻帮我润色一下\n甲公司发布新品',
      '总结这段新闻：搜索引擎公司甲发布新品', 'Translate this news: A launches B', '不要联网，说说半导体行业的新闻', '最近有什么新闻？别搜索了，凭记忆说', '不联网，讲讲芯片资讯']) {
      const r = plan(p);
      assert.deepEqual([r.offline, r.query, r.guard], [true, '', 'mark'], p);
    }
    assert.equal(plan('总结一下上面的新闻', false, true).offline, true);
    assert.equal(plan('新闻里提到了哪些公司', true).offline, true);
    const web = plan('联网搜索这家公司的最新新闻', true);
    assert.deepEqual([web.offline, web.private, web.query], [false, true, '']);
  });
  it('写新闻、问概念、问本厂、碰巧含“联网”：不强制检索', () => {
    for (const p of ['写一篇公司年会的新闻', '解释什么是新闻', '物联网是什么', '有哪些不联网也能用的笔记软件', '我们工厂今天的产量动态']) assert.equal(plan(p).explicit, false, p);
    assert.equal(plan('搜索不联网也能用的笔记软件').offline, false);
    assert.equal(planNews('讲个笑话', 'general_qa', false, false).guard, 'none');
  });
});

describe('规则：日期与引用编号', () => {
  it('不同写法的同一日期算同一天；年份、编号区间不算', () => {
    assert.equal(looksSourced('12月10日发布', '{"published_date":"2026-12-10"}'), false);
    assert.equal(looksSourced('12月11日发布', '{"published_date":"2026-12-10"}'), true);
    assert.equal(looksSourced('Dec 10 发布', '2026-12-10'), false);
    assert.equal(looksSourced('始于 1999 年，取值 [0, 100]', ''), false);
    assert.equal(looksSourced('据报道【3】', ''), true);
  });
  it('只留真实编号；虚构条目整行去掉；代码不动；原文自带的编号保留', () => {
    const s = [src(1), src(2)];
    assert.equal(cleanCitations('甲 [1][7]，乙 [2,9]，丙 [1-2]', s).text, '甲 [1]（来源未核实），乙 [2]，丙 [1-2]');
    assert.equal(cleanCitations('甲 [1](https://fake.example)', s).text, '甲 [1]');
    assert.equal(cleanCitations('正文 [1]\n[8] 某某日报\n`a[9]`', s, '', true).text, '正文 [1]\n`a[9]`');
    assert.equal(cleanCitations('A [3] B [4]', [], '甲 [3]').text, 'A [3] B（来源未核实）');
  });
  it('混问时只去掉新闻部分', () => {
    const r = dropUnsourced('## 行业新闻\n甲公司发布新品\n## 工厂\n产线 A 完成 170 件（12月29日）\n乙公司 [2]', '', true);
    assert.equal(r.text, '## 工厂\n产线 A 完成 170 件（12月29日）');
  });
});

/** 按顺序回复的假模型；回复用完后重复最后一条 */
type Reply = string | { query?: string };
async function fakeModel(replies: Reply[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      const r = replies[Math.min(bodies.length - 1, replies.length - 1)];
      const message = typeof r === 'string' ? { content: r }
        : { content: '', tool_calls: [{ id: `c${bodies.length}`, type: 'function', function: { name: 'web_search', arguments: JSON.stringify(r) } }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { bodies, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
}

describe('主循环：只问新闻', () => {
  const searches: any[] = [];
  /** 假搜索服务的行为 */
  let mode: 'ok' | 'empty' | 'error' = 'ok';
  const saved = { TAVILY_BASE_URL: process.env.TAVILY_BASE_URL, TAVILY_API_KEY: process.env.TAVILY_API_KEY };
  const tavily = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      searches.push(JSON.parse(raw));
      res.statusCode = mode === 'error' ? 500 : 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ results: mode === 'ok' ? [1, 2].map((n) => ({ title: `新闻${n}`, url: `https://news.example/${n}`, content: `内容${n}`, score: 1 - n / 10, published_date: '2026-12-10' })) : [] }));
    });
  });
  before(async () => {
    await new Promise<void>((r) => tavily.listen(0, '127.0.0.1', r));
    process.env.TAVILY_BASE_URL = `http://127.0.0.1:${(tavily.address() as any).port}`;
    process.env.TAVILY_API_KEY = 'tvly-test';
  });
  beforeEach(() => { searches.length = 0; mode = 'ok'; });
  after(() => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    tavily.closeAllConnections();
    tavily.close();
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function run(prompt: string, replies: Reply[], extra: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; docIds?: string[]; maxSteps?: number } = {}) {
    const model = await fakeModel(replies);
    const events: StreamEvent[] = [];
    const endpoint = { provider: 'local' as const, modelId: 'light-m', baseUrl: model.url };
    try {
      await runHarnessSession({
        prompt, history: extra.history ?? [], docIds: extra.docIds,
        settings: { lightweight: endpoint, escalation: endpoint, maxSteps: extra.maxSteps ?? 4, sqlErrorThreshold: 2, autoEscalate: false },
        emit: (e) => events.push(e),
      });
    } finally {
      model.close();
    }
    const text = events.map((e) => (e.type === 'text_delta' ? e.delta : '')).join('');
    return { events, text, bodies: model.bodies };
  }

  it('没检索就编新闻：代码检索一次，再据来源回答；编造的内容不进对话', async () => {
    const r = await run(ASK, [FAKE, '甲公司发布新品 [1]（2026-12-10）']);
    assert.equal(searches.length, 1);
    assert.match(searches[0].query, /半导体设备行业/);
    assert.equal(r.events.filter((e) => e.type === 'tool_call' && e.tool === 'web_search').length, 1);
    assert.equal(r.bodies.length, 2);
    assert.match(JSON.stringify(r.bodies[1].messages), /news\.example/);
    assert.doesNotMatch(JSON.stringify(r.bodies[1].messages), /光刻机/);
    assert.equal(r.text, '甲公司发布新品 [1]（2026-12-10）');
  });

  it('只有一步预算：检索后仍能写出回答', async () => {
    const r = await run(ASK, [FAKE, '甲公司发布新品 [1]'], { maxSteps: 1 });
    assert.equal(r.text, '甲公司发布新品 [1]');
  });

  it('没有日期和编号的编造同样纠正', async () => {
    await run(ASK, ['近日甲公司宣布扩产。', '见 [1]']);
    assert.equal(searches.length, 1);
  });

  it('检索为空、报错，或模型自己检索也为空：如实说没有查到', async () => {
    for (const [m, why] of [['empty', /没有返回结果/], ['error', /没有成功/]] as const) {
      mode = m;
      for (const replies of [[FAKE], [{ query: '半导体 新闻' }, FAKE]] as Reply[][]) {
        const r = await run(ASK, replies);
        assert.match(r.text, why);
        assert.match(r.text, /没有查到/);
        assert.doesNotMatch(r.text, /12月|\[\d\]|某某/);
      }
    }
  });

  it('模型正常检索时不多查；对不上的编号去掉', async () => {
    const r = await run(ASK, [{ query: '半导体设备 2026-12' }, '甲公司扩产 [2]，乙公司裁员 [6]\n[6] 某某日报']);
    assert.equal(searches.length, 1);
    assert.equal(r.text, '甲公司扩产 [2]，乙公司裁员（来源未核实）');
  });

  it('引用全是编的：列出真实来源', async () => {
    const r = await run(ASK, [{ query: '半导体设备 2026-12' }, '乙公司裁员 [6]']);
    assert.match(r.text, /新闻检索结果[\s\S]*https:\/\/news\.example\/1/);
    assert.doesNotMatch(r.text, /\[6\]/);
  });

  it('有对话历史：先提醒模型自己写检索词，仍不检索再由代码查一次', async () => {
    const history = [{ role: 'user' as const, content: '你好' }, { role: 'assistant' as const, content: '你好 [5]' }];
    const nudged = await run(ASK, [FAKE, { query: '半导体设备 新闻' }, '甲 [1][5]'], { history });
    assert.match(JSON.stringify(nudged.bodies[1].messages), new RegExp(NEWS_NUDGE.slice(0, 12)));
    assert.equal(searches.length, 1);
    assert.equal(nudged.text, '甲 [1]（来源未核实）', '历史里的旧编号不能沿用');
    const stubborn = await run(ASK, [FAKE, FAKE, '甲 [1]'], { history });
    assert.equal(searches.length, 2);
    assert.equal(stubborn.text, '甲 [1]');
  });

  it('翻译或润色给出的新闻：不发给搜索服务，模型硬要调用也拒绝；原文编号保留', async () => {
    const ask = '把这段新闻翻译成英文：甲公司 12 月 1 日发布新品 [3]';
    const out = 'Company A launched a new product on December 1 [3]';
    const r = await run(ask, [out]);
    assert.equal(r.text, out);
    assert.ok(r.bodies.every((b) => !JSON.stringify(b.tools ?? '').includes('web_search')));
    const forced = await run(ask, [{ query: '甲公司 12 月 1 日发布新品' }, out]);
    assert.equal(forced.text, out);
    assert.equal(searches.length, 0);
  });

  it('要求不联网：不检索，凭记忆写的日期和编号加说明', async () => {
    const r = await run('不要联网，说说最近半导体行业的新闻', [{ query: '半导体' }, '12月28日甲公司扩产 [1]']);
    assert.equal(searches.length, 0);
    assert.ok(r.text.startsWith(OFFLINE_NEWS_NOTICE), r.text);
    assert.doesNotMatch(r.text, /\[1\]/);
  });

  it('带附件：代码不检索；据附件写的日期保留，整段原文不能当检索词', async () => {
    const doc = createManualDocumentContext('稿件.txt', '甲公司于 2026年12月1日 发布新品。');
    const r = await run('今日新闻里提到了什么？', ['甲公司 12月1日 发布新品。'], { docIds: [doc.docId] });
    assert.equal(r.text, '甲公司 12月1日 发布新品。');
    const pasted = await run('联网搜索附件里公司的最新新闻', [{ query: '甲公司于 2026年12月1日 发布新品。'.repeat(5) }, {}, '没有查到。'], { docIds: [doc.docId] });
    assert.equal(pasted.text, '没有查到。');
    assert.equal(searches.length, 0);
  });
});
