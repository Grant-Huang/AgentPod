import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createServer } from 'node:http';
import {
  defaultContract,
  distribute,
  metrics,
  originalScores,
  validateContract,
} from '../src/shared/evaluation.ts';
import { planEvaluation, reviewSide } from '../server/evaluation.ts';
import { createArtifactFile } from '../server/artifacts.ts';
import { judgeAbPair } from '../server/judge.ts';
const c = defaultContract('给团队撰写讲稿');
const endpoint = { provider: 'local' as const, modelId: 'fixture' };
it('83 项独立指标，锁定项保留，拒绝重复、越界与资源分混入', () => {
  assert.equal(new Set(metrics.map((m) => m.id)).size, 83);
  const [a, b] = c.items;
  const one = { ...a, locked: true, weight: 80 };
  const extra = { ...b, id: 'X1', label: '试点可证伪性' };
  const contract = validateContract({ ...c, items: distribute([one, extra]) });
  assert.deepEqual(
    contract.items.map((r) => r.weight),
    [80, 20],
  );
  for (const items of [
    [a, a],
    [
      { ...one, weight: 79 },
      { ...extra, weight: 21 },
    ],
    [{ ...one, weight: 100, id: 'H01' }],
    [{ ...one, weight: 99 }],
  ])
    assert.throws(() => validateContract({ ...c, items }));
});
it('规划白名单与确定性降级；取消不会触发回退', async () => {
  const signal = new AbortController().signal;
  const input = {
    endpoint,
    prompt: '讲稿',
    focus: '可讲述性',
    sideA: 'SECRET',
    cost: 'SECRET',
    responseB: 'SECRET',
  };
  const plan = await planEvaluation(input, signal, async (req) => {
    assert.doesNotMatch(JSON.stringify(req), /SECRET/);
    assert.match(JSON.stringify(req), /可讲述性/);
    return { text: JSON.stringify(c) } as never;
  });
  assert.equal(plan.fallback, undefined);
  const local = await planEvaluation(input, signal, async () => {
    throw Error('offline');
  });
  assert.ok(local.fallback);
  await assert.rejects(
    planEvaluation(input, AbortSignal.abort(), async () => {
      throw Error();
    }),
  );
});
it('文件评价读取 HTML 正文，忽略脚本', async () => {
  const art = await createArtifactFile({
    format: 'html',
    title: '报告',
    content: '<html><body>第一个论点<script>hidden()</script></body></html>',
  });
  const side = await reviewSide({ content: '已完成', artifactIds: [art.artifactId] });
  assert.match(side.content, /第一个论点/);
  assert.doesNotMatch(side.content, /hidden/);
});
it('动态量表两轮复用、分列用量、视觉缺证据；仅权重变化可复算', async (t) => {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    requests.push(raw);
    const dimensions = c.items.map((r) => ({ id: r.id, scoreA: 5, scoreB: 4, note: '证据' }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: { role: 'assistant', content: JSON.stringify({ dimensions, summary: '好' }) },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const report = await judgeAbPair({
    endpoint: { ...endpoint, baseUrl: 'http://127.0.0.1:' + (server.address() as any).port + '/v1' },
    contract: c,
    userPrompt: '写讲稿',
    experiment: { variable: 'model', a: 'a', b: 'b', attributable: true },
    sideA: { content: '一' },
    sideB: { content: '二' },
    hasLoadedContext: false,
    swapCheck: true,
  });
  assert.equal(requests.length, 2);
  for (const raw of requests) assert.match(raw, /现场|可讲述性/);
  assert.equal(report.dimensions.find((r) => r.id === 'F04')?.scoreA, null);
  assert.equal(report.firstUsage?.totalTokens, 70);
  assert.equal(report.swapUsage?.totalTokens, 70);
  assert.equal(report.usage?.totalTokens, 140);
  const scores = c.items.map((r) => ({ id: r.id, scoreA: 5, scoreB: 4 }));
  assert.deepEqual(
    originalScores(
      c,
      { ...c, items: c.items.map((r, i) => ({ ...r, weight: r.weight + (i === 0 ? 1 : i === 1 ? -1 : 0) })) },
      scores,
    ),
    [100, 80],
  );
  assert.equal(originalScores(c, { ...c, goal: '不同的目标' }, scores), undefined);
});
it('交付文件缺失时不接受对话中的成功声明', async () => {
  const side = await reviewSide({ content: '已经交付完整 HTML' }, '生成 HTML 讲稿');
  assert.match(side.error ?? '', /未交付/);
});
