/** 提问里说明的情况：哪些算、原话核对、补全分句、追问时只看新增部分。整条写作流程见 data-materials.test.ts */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { reusableDraft } from '../server/exec/reuse.ts';
import { gatherStated, mayState, parseStated, statedDocument, type StatedFacts } from '../server/exec/statedFacts.ts';
import { FOLLOW_UP_MARK } from '../src/shared/followUpMerge.ts';
import { DEFAULT_GATEWAY_SETTINGS, type StreamEvent } from '../src/shared/types.ts';

it('只有问题和写作要求时不必问模型；夹着事实的要问', () => {
  for (const no of ['请根据附件写一份报告，2000字，HTML格式。', '哪台设备最忙？各班次产量多少？', '根据这个讨论整理一份讲稿，html格式，图文并茂，约2000字', '从系统读取数据，写一份分析报告。先给结论，再给依据。不要编造。'])
    assert.equal(mayState(no), false, no);
  for (const yes of ['写一份报告。3号炉昨天停了两小时。', '仓库上周换了系统，发货变慢了吗？', '从上周起停了两台设备，写一份影响分析。', '写报告，我们厂只有白班。', '日产能 1,200 件，写一份报告'])
    assert.equal(mayState(yes), true, yes);
});

it('只留提问原话：编的、改写的、问句不要；重复和被包含的合并，按原文先后排', () => {
  const prompt = '写一份报告。仓库上周换了系统，\n日处理 1,200 单。发货为什么慢？冷库 8:30 开门。';
  assert.deepEqual(parseStated({ facts: ['冷库 8:30 开门。', '日处理 1,200 单', '仓库上周换了系统', '仓库上周换了', '仓库换过系统', '发货为什么慢？', '发货为什么慢', 3] }, prompt),
    ['仓库上周换了系统', '日处理 1,200 单', '冷库 8:30 开门']);
  assert.throws(() => parseStated({}, prompt));
});

it('模型截短时补全分句，不丢掉“不是、估计”', () => {
  const prompt = '停机不是因为缺料，估计是模具坏了。写一份报告';
  assert.deepEqual(parseStated({ facts: ['因为缺料', '是模具坏了'] }, prompt), ['停机不是因为缺料', '估计是模具坏了']);
});

/** 每次请求依次返回 replies；asked 记录发给模型的内容 */
async function gather(t: { after: (fn: () => void) => void }, replies: string[]) {
  const asked: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    asked.push(JSON.parse(raw).messages.at(-1).content);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: replies.shift() }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const run = (prompt: string, previous?: StatedFacts) => gatherStated({ prompt, previous, endpoint: { provider: 'local', modelId: 'm', baseUrl },
    settings: DEFAULT_GATEWAY_SETTINGS, emit: (_e: StreamEvent) => {}, record: () => {} });
  return { asked, run };
}

it('重试不重看；补充要求只看新增部分，没有新事实就原样沿用', async (t) => {
  const { asked, run } = await gather(t, ['{"facts":["仓库上周换了系统"]}', '{"facts":["昨天又停了一小时"]}', '{"facts":[]}']);
  const first = '写一份报告。仓库上周换了系统。';
  const a = (await run(first)).stated;
  assert.equal(a.doc?.fullText, '仓库上周换了系统');
  assert.equal((await run(first, a)).stated.doc, a.doc);
  assert.equal((await run(first + '\n换主线：先讲仓库现在的问题', a)).stated.doc, a.doc);
  assert.equal(asked.length, 1);
  const more = first + '\n' + FOLLOW_UP_MARK + '昨天又停了一小时。';
  const b = (await run(more, a)).stated;
  assert.equal(b.doc?.fullText, '仓库上周换了系统\n昨天又停了一小时');
  assert.doesNotMatch(asked[1], /仓库上周换了系统/);
  assert.equal((await run(more + '\n第二章有点长了', b)).stated.doc, b.doc);
});

it('识别失败时不记成看过，下次再试；说明的情况变了，旧要点不能沿用', async (t) => {
  const { run } = await gather(t, ['坏的', '{"facts":["仓库上周换了系统"]}']);
  const prompt = '写一份报告。仓库上周换了系统。';
  const a = await run(prompt);
  assert.equal(a.failed, true);
  const b = await run(prompt, a.stated);
  assert.equal(b.stated.doc?.fullText, '仓库上周换了系统');
  const draft = 'chapters-v1\n' + JSON.stringify({ cards: [], readDone: 1 });
  const other = { prompt, doc: statedDocument(['仓库没有换系统']) };
  assert.ok(reusableDraft({ docs: [], stated: b.stated, draft }, { docs: [], stated: b.stated }));
  assert.equal(reusableDraft({ docs: [], stated: b.stated, draft }, { docs: [], stated: other }), undefined);
});
