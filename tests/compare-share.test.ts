/**
 * A/B 对照共用工具结果的端到端验证（假模型端点 + 假 Tavily，不访问网络）：
 *  1. 联网检索：同一轮对照里两侧用相同查询只真正请求一次 Tavily；复用的一侧不再计摘要用量；
 *  2. 会议纪要流水线：两侧只差视角时，抽取与归并只跑一次，只有渲染各跑各的；
 *  3. 变量不同（转写文本不同）时不共用；
 *  4. 非对照运行不受影响。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent, UploadedDocumentContext } from '../src/shared/types.ts';
import { runSharedTavilyWebSearch } from '../server/gateway.ts';
import { runMeetingMinutes } from '../server/meeting/pipeline.ts';
import { _resetSharedResultsForTest, withSharedRun } from '../server/sharedResults.ts';

afterEach(() => _resetSharedResultsForTest());

describe('联网检索：对照两侧共用', () => {
  const realFetch = globalThis.fetch;
  const prevKey = process.env.TAVILY_API_KEY;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevKey;
  });

  function mockTavily() {
    const bodies: any[] = [];
    process.env.TAVILY_API_KEY = 'tk';
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url).includes('api.tavily.com')) {
        bodies.push(JSON.parse(init.body));
        // 每次请求返回不同内容（带序号），这样"两侧拿到同一份"能被断言区分开
        const results = [{ title: `页面${bodies.length}`, url: `https://s.example/${bodies.length}`, content: `内容${bodies.length}`, score: 0.9 }];
        return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    return bodies;
  }
  const endpoint = { provider: 'local', modelId: 'light-m', baseUrl: 'http://127.0.0.1:1/v1' } as const;

  it('同一轮里两侧并发检索相同内容：只请求一次 Tavily，两侧拿到同一份来源', async () => {
    const tavily = mockTavily();
    const opts = { summarize: false } as const; // 不跑摘要模型，只验证检索共用
    const [a, b] = await Promise.all([
      withSharedRun('r1', () => runSharedTavilyWebSearch('开源大模型 新闻', endpoint, opts)),
      withSharedRun('r1', () => runSharedTavilyWebSearch('开源大模型 新闻', endpoint, opts)),
    ]);
    assert.equal(tavily.length, 1, '只真正请求一次');
    assert.deepEqual(a.sources, b.sources);
    assert.deepEqual([a.shared, b.shared].sort(), [false, true]);
  });

  it('查询词不同 / 已知来源不同（引用编号起点不同）/ 不同轮次：不共用', async () => {
    const tavily = mockTavily();
    const opts = { summarize: false } as const;
    await withSharedRun('r2', () => runSharedTavilyWebSearch('查询甲', endpoint, opts));
    const diffQuery = await withSharedRun('r2', () => runSharedTavilyWebSearch('查询乙', endpoint, opts));
    const known = [{ index: 1, title: 't', url: 'https://old.example/x' }] as never;
    const diffKnown = await withSharedRun('r2', () => runSharedTavilyWebSearch('查询甲', endpoint, { ...opts, knownSources: known }));
    const diffRun = await withSharedRun('r3', () => runSharedTavilyWebSearch('查询甲', endpoint, opts));
    for (const r of [diffQuery, diffKnown, diffRun]) assert.equal(r.shared, false);
    assert.equal(tavily.length, 4);
  });

  it('非对照运行：每次都真实检索', async () => {
    const tavily = mockTavily();
    const r1 = await runSharedTavilyWebSearch('同一个词', endpoint, { summarize: false });
    const r2 = await runSharedTavilyWebSearch('同一个词', endpoint, { summarize: false });
    assert.equal(tavily.length, 2);
    assert.equal(r1.shared || r2.shared, false);
  });
});

// ───────────────────────── 会议纪要流水线 ─────────────────────────

const LINE_A = '我们设备部每周要手工导出三次报表，这块特别费时间。';
const LINE_B = '质量部希望首件检验的结果能自动回写系统，不要再人工录入了。';
const filler = (n: number) => `这一段是${n}号补充说明，围绕流程对齐口径继续讨论并补充材料，` + '内容比较长'.repeat(60);

function transcript(extra = ''): string {
  const turns = [
    `张三 00:00:10\n${LINE_A}`,
    ...Array.from({ length: 8 }, (_, i) => `李四 00:0${i + 1}:00\n${filler(i)}`),
    `王五 00:20:00\n${LINE_B}`,
    ...Array.from({ length: 8 }, (_, i) => `赵六 00:3${i}:00\n${filler(i + 20)}`),
  ];
  return turns.join('\n\n') + extra;
}
const mkDoc = (text: string): UploadedDocumentContext => ({
  docId: `doc_${text.length}`, fileName: 'meeting.txt', fileType: 'txt', sizeBytes: text.length,
  charCount: text.length, excerpt: text.slice(0, 80), fullText: text, uploadedAt: '2026-12-11T00:00:00.000Z',
});

interface Fake { url: string; calls: Array<{ system: string; user: string }>; close: () => void }
async function fake(respond: (system: string, user: string) => string): Promise<Fake> {
  const calls: Fake['calls'] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b);
      const system = String(body.messages.find((m: any) => m.role === 'system')?.content ?? '');
      const user = String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? '');
      calls.push({ system, user });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: respond(system, user) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, calls, close: () => server.close() };
}
const isExtract = (s: string) => s.includes('事实与信号抽取器');
const isMerge = (s: string) => s.includes('归并器');
const isRender = (s: string) => s.includes('调研纪要撰写者');

describe('会议纪要：对照两侧只差视角时共用事实库', () => {
  const prevGlossary = process.env.AGENTPOD_GLOSSARY_FILE;
  let tmpDir = '';
  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-share-'));
    process.env.AGENTPOD_GLOSSARY_FILE = path.join(tmpDir, 'g.json');
  });
  after(() => {
    if (prevGlossary === undefined) delete process.env.AGENTPOD_GLOSSARY_FILE;
    else process.env.AGENTPOD_GLOSSARY_FILE = prevGlossary;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const makeFakes = async () => {
    const light = await fake((_s, u) =>
      JSON.stringify({
        facts: u.includes(LINE_A) ? [{ basis: 'stated', topic: '报表导出', content: '设备部每周手工导出三次报表', quote: LINE_A, speaker: '张三' }] : [],
        signals: [], actions: [], disagreements: [], suspects: [],
      })
    );
    const big = await fake((s, u) => {
      if (isMerge(s)) {
        const ids = [...u.matchAll(/\[(c\d+-[fs]\d+)\]/g)].map((m) => m[1]);
        return JSON.stringify({ clusters: [{ title: '报表导出', summary: '手工导出报表且耗时', itemIds: ids }] });
      }
      return /售前/.test(s.split('本次视角')[1]?.slice(0, 40) ?? '') ? '## 1. 结论\n- 售前侧重 ROI〔F1〕' : '## 1. 结论\n- 架构侧重数据源〔F1〕';
    });
    const settings = (): GatewaySettings => ({
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: light.url },
      escalation: { provider: 'local', modelId: 'big-m', baseUrl: big.url },
      maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false,
    });
    return { light, big, settings };
  };

  const runSide = (text: string, lens: 'presales' | 'arch', settings: GatewaySettings, events: StreamEvent[]) =>
    runMeetingMinutes({ docs: [mkDoc(text)], prompt: '整理纪要', settings, emit: (e) => events.push(e), lens, maxChunkChars: 2000 });

  it('两侧同一份转写、不同视角：抽取与归并只执行一次，渲染各一次，且两侧事实库一致', async () => {
    const { light, big, settings } = await makeFakes();
    const evA: StreamEvent[] = [];
    const evB: StreamEvent[] = [];
    try {
      const text = transcript();
      const [a, b] = await Promise.all([
        withSharedRun('mr1', () => runSide(text, 'presales', settings(), evA)),
        withSharedRun('mr1', () => runSide(text, 'arch', settings(), evB)),
      ]);
      const extractCalls = light.calls.filter((c) => isExtract(c.system)).length;
      // 不共用时两侧各抽取一遍 = 2 倍；共用时恰好是单侧的次数
      assert.ok(extractCalls >= 2 && extractCalls < 30, `抽取调用数 ${extractCalls}`);
      assert.equal(big.calls.filter((c) => isMerge(c.system)).length, 1, '归并只执行一次');
      assert.equal(big.calls.filter((c) => isRender(c.system)).length, 2, '渲染各侧各一次');
      assert.match(a.markdown, /售前侧重 ROI/);
      assert.match(b.markdown, /架构侧重数据源/);

      // 复用的一侧：轨迹里明确标注，且不计 Token
      const reusedDetails = [...evA, ...evB].filter((e: any) => e.type === 'step_done' && /复用对照另一侧的事实库/.test(e.detail || ''));
      assert.equal(reusedDetails.length, 1, '恰有一侧复用');
      assert.match((reusedDetails[0] as any).detail, /0 Token/);
      const doneEvents = [...evA, ...evB].filter((e: any) => e.type === 'done') as any[];
      const lightUsed = doneEvents.filter((d) => d.usageBreakdown?.some((u: any) => u.tier === 'lightweight')).length;
      assert.equal(lightUsed, 1, '轻量档的抽取用量只计在执行的那一侧');
      // 步骤数：执行的一侧 = 预处理 + 共用事实库 + 抽取 + 归并 + 渲染 = 5；复用的一侧没有抽取和归并 = 3
      assert.deepEqual([evA, evB].map((ev) => ev.filter((e) => e.type === 'step').length).sort(), [3, 5]);
    } finally {
      light.close();
      big.close();
    }
  });

  it('两侧转写文本不同（变量不止视角）：不共用，各自完整执行', async () => {
    const { light, big, settings } = await makeFakes();
    try {
      await Promise.all([
        withSharedRun('mr2', () => runSide(transcript(), 'presales', settings(), [])),
        withSharedRun('mr2', () => runSide(transcript('\n\n钱七 00:59:00\n多出来的一句话。'), 'arch', settings(), [])),
      ]);
      assert.equal(big.calls.filter((c) => isMerge(c.system)).length, 2, '输入不同，各自归并');
    } finally {
      light.close();
      big.close();
    }
  });

  it('非对照运行：与以前一样是 4 个步骤，没有"共用"步骤', async () => {
    const { light, big, settings } = await makeFakes();
    const ev: StreamEvent[] = [];
    try {
      await runSide(transcript(), 'arch', settings(), ev);
      assert.equal(ev.filter((e) => e.type === 'step').length, 4);
      assert.ok(!ev.some((e: any) => e.type === 'step_done' && /对照/.test(e.detail || '')));
    } finally {
      light.close();
      big.close();
    }
  });
});
