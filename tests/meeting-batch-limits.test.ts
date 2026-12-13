/**
 * 真实模型试跑暴露的批处理问题（Groq gpt-oss-120b，8000 TPM）的回归测试：
 *  - 重推理档默认 high 会把 3500～4000 的输出额度花在推理上：归并 JSON 被截断、渲染正文为空；
 *  - 渲染输入塞进全部簇的引文，加上请求的最大输出就超过单次上限（413）。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { ChunkExtraction, FactCluster } from '../src/shared/meeting.ts';
import { withBatchReasoning } from '../server/meeting/extract.ts';
import { resolveThinking } from '../server/thinking.ts';
import { buildFactBase } from '../server/meeting/merge.ts';
import { describeFactBaseForRender, renderMinutes } from '../server/meeting/render.ts';

function makeBase(n: number) {
  const clusters = Array.from({ length: n }, (_, i) => ({
    id: `F${i + 1}`,
    title: `主题${i + 1}`,
    summary: `摘要${i + 1}`,
    itemIds: [`c001-f${i + 1}`],
    chunkCount: 1,
    basisCounts: { stated: 1, inferred: 0 },
    signalCounts: {},
    strength: n - i,
  })) as unknown as FactCluster[];
  const extraction = {
    chunkId: 'c001',
    suspects: [],
    items: clusters.map((_, i) => ({
      id: `c001-f${i + 1}`, chunkId: 'c001', kind: 'fact', basis: 'stated', verified: true,
      quote: `原话内容${i + 1}`, topic: `主题${i + 1}`, content: `内容${i + 1}`,
    })),
  } as unknown as ChunkExtraction;
  return { base: buildFactBase([extraction], clusters, []), extractions: [extraction] };
}
const meta = { fileName: 't.pdf', speakers: ['发言人1'], hasTimestamps: true };

describe('批处理步骤的推理强度', () => {
  it('归并/渲染（强模型）：未显式设置时用 low；用户显式选了的尊重用户', () => {
    const ep = { provider: 'groq', modelId: 'openai/gpt-oss-120b' } as const;
    assert.equal(withBatchReasoning(ep, 'escalation').thinking, 'low');
    assert.equal(withBatchReasoning({ ...ep, thinking: 'default' }, 'escalation').thinking, 'low');
    assert.equal(withBatchReasoning({ ...ep, thinking: 'high' }, 'escalation').thinking, 'high');
    assert.equal(withBatchReasoning({ ...ep, thinking: 'off' }, 'escalation').thinking, 'off');
    assert.equal((ep as { thinking?: string }).thinking, undefined, '不改动传入的配置对象');
  });

  it('抽取（轻量档）：未显式设置时不覆盖，交给能力表（#86：不能再强制 low）', () => {
    const ds = { provider: 'deepseek', modelId: 'deepseek-flash' } as const;
    assert.equal(withBatchReasoning(ds, 'lightweight').thinking, undefined);
    assert.equal(withBatchReasoning({ ...ds, thinking: 'default' }, 'lightweight').thinking, 'default');
    // 落到能力表后：DeepSeek 轻量档默认 off → 显式 disabled；而不是 low（=开启思考）
    assert.deepEqual(resolveThinking(withBatchReasoning(ds, 'lightweight'), 'lightweight').patch, { thinking: { type: 'disabled' } });
    // 不能关闭思考的模型（gpt-oss-120b）由降级规则落到最低档 low，行为与以前一致
    const oss = { provider: 'groq', modelId: 'openai/gpt-oss-120b' } as const;
    assert.equal(resolveThinking(withBatchReasoning(oss, 'lightweight'), 'lightweight').applied, 'low');
    // 用户显式选择仍被尊重
    assert.equal(withBatchReasoning({ ...ds, thinking: 'high' }, 'lightweight').thinking, 'high');
  });
});

describe('渲染输入限量', () => {
  it('超出 detailed 的簇只留标题行，没有摘要和原话，但仍可被引用', () => {
    const { base, extractions } = makeBase(5);
    const text = describeFactBaseForRender(base, extractions, meta, { detailed: 2, quotesPerCluster: 1 });
    assert.match(text, /F1 主题1/);
    assert.match(text, /摘要1/);
    assert.match(text, /原话：「原话内容1」/);
    assert.match(text, /F5 主题5/, '标题行保留，仍可被引用');
    assert.doesNotMatch(text, /摘要5/);
    assert.doesNotMatch(text, /原话内容5/);
  });

  it('默认行为：40 个以内的簇全部带摘要和原话', () => {
    const { base, extractions } = makeBase(3);
    const text = describeFactBaseForRender(base, extractions, meta);
    for (const i of [1, 2, 3]) assert.match(text, new RegExp(`摘要${i}`));
  });
});

describe('渲染遇到 413 时用精简版重试', () => {
  let server: http.Server;
  let baseUrl = '';
  const seen: Array<{ len: number; effort?: string; system?: string }> = [];
  // 单次请求上限（字符数）：取完整版与精简版长度的中点，保证"完整版超限、精简版通过"，不依赖魔法数字
  let limitChars = 0;

  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        const userText: string = j.messages?.at(-1)?.content ?? '';
        seen.push({ len: userText.length, effort: j.reasoning_effort, system: j.messages?.[0]?.content });
        if (userText.length > limitChars) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Request too large for model', code: 'rate_limit_exceeded' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '### 1. 一句话结论\n- 结论〔F1〕' } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  after(() => server.close());

  it('第一次 413 → 自动改用精简事实库重试，成功并提示', async () => {
    const { base, extractions } = makeBase(30);
    const fullLen = describeFactBaseForRender(base, extractions, meta).length;
    const compactLen = describeFactBaseForRender(base, extractions, meta, { detailed: 15, quotesPerCluster: 1 }).length;
    assert.ok(compactLen < fullLen, '前提：精简版确实更短');
    limitChars = Math.floor((fullLen + compactLen) / 2);
    const notes: string[] = [];
    seen.length = 0;
    const r = await renderMinutes({
      base, extractions, lens: 'arch', meta, qualityNotes: notes,
      endpoint: { provider: 'custom', modelId: 'fake', baseUrl } as never,
    });
    assert.equal(seen.length, 2, '先完整版、再精简版');
    assert.ok(seen[1].len < seen[0].len, '第二次的输入更短');
    assert.match(r.markdown, /一句话结论/);
    assert.ok(r.warnings.some((w) => /精简版/.test(w)));
  });
});

describe('渲染提示词的防编造规则（真实试跑：模型把模板里的 YYYY-MM-DD 填成了今天的日期）', () => {
  it('明确禁止自填日期，并要求矛盾说法并列而不是自己挑一个', async () => {
    const http2 = await import('node:http');
    let system = '';
    const srv = http2.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        system = JSON.parse(body).messages?.[0]?.content ?? '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '### 1. 一句话结论\n- 结论〔F1〕' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const { base, extractions } = makeBase(2);
      await renderMinutes({
        base, extractions, lens: 'presales', meta, qualityNotes: [],
        endpoint: { provider: 'custom', modelId: 'fake', baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1` } as never,
      });
      assert.match(system, /禁止自行填写任何日期/);
      assert.match(system, /互相矛盾[\s\S]*需核实/);
      assert.match(system, /标题由系统生成/);
    } finally {
      srv.close();
    }
  });
});
