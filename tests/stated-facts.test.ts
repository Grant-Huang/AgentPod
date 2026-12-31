/** 提问里说明的情况：哪些算、分句拆分、取出原话、追问时只看新增部分。整条写作流程见 data-materials.test.ts */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { reusableDraft } from '../server/exec/reuse.ts';
import { clausesOf, gatherStated, mayState, parseStated, statedDocument, type StatedFacts } from '../server/exec/statedFacts.ts';
import { FOLLOW_UP_MARK } from '../src/shared/followUpMerge.ts';
import { DEFAULT_GATEWAY_SETTINGS, type StreamEvent } from '../src/shared/types.ts';

it('只有问题和写作要求时不必问模型；夹着事实的要问', () => {
  for (const no of ['请根据附件写一份报告，2000字，HTML格式。', '哪台设备最忙？各班次产量多少？', '根据这个讨论整理一份讲稿，html格式，图文并茂，约2000字', '从系统读取数据，写一份分析报告。先给结论，再给依据。不要编造。'])
    assert.equal(mayState(no), false, no);
  for (const yes of ['写一份报告。3号炉昨天停了两小时。', '仓库上周换了系统，发货变慢了吗？', '从上周起停了两台设备，写一份影响分析。', '写报告，我们厂只有白班。', '日产能 1,200 件，写一份报告', 'Write a report. Line 3 was shut for two days. Why?'])
    assert.equal(mayState(yes), true, yes);
});

/** 按分句内容给出判断：facts 里的算事实，其余算写作要求 */
const judge = (prompt: string, ...facts: string[]) => ({ items: clausesOf(prompt).map((c, i) => ({ n: i + 1, kind: facts.some((f) => prompt.slice(c.start, c.end).includes(f)) ? 'fact' : 'write' })) });

it('原话由代码取出：相邻的事实分句连成一条，数字和时间里的标点不拆，问句不收', () => {
  const prompt = '写一份报告。仓库上周换了系统，日处理 1,200 单。\n发货为什么慢？冷库 8:30 开门。';
  assert.deepEqual(clausesOf(prompt).map((c) => prompt.slice(c.start, c.end).trim()), ['写一份报告。', '仓库上周换了系统，', '日处理 1,200 单。', '发货为什么慢？', '冷库 8:30 开门。']);
  assert.deepEqual(parseStated(judge(prompt, '系统', '1,200', '为什么', '冷库'), prompt), ['仓库上周换了系统，日处理 1,200 单', '冷库 8:30 开门']);
  assert.deepEqual(parseStated(judge(prompt), prompt), []);
  // 模型把写作要求误判成事实也不收；代词开头的带上前一个分句
  const other = '从系统读取数据，写一份报告。不要写 2 号炉，它已经报废了。';
  assert.deepEqual(parseStated(judge(other, '读取', '报废'), other), ['不要写 2 号炉，它已经报废了']);
});

it('漏判了分句就报错，不当成没有事实', () => {
  const prompt = '写一份报告。仓库上周换了系统。';
  assert.throws(() => parseStated({ items: [{ n: 1, kind: 'write' }] }, prompt), /第 2 个分句没有判断/);
  assert.throws(() => parseStated({}, prompt), /缺少 items/);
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
  const { asked, run } = await gather(t, ['{"items":[{"n":1,"kind":"write"},{"n":2,"kind":"fact"}]}', '{"items":[{"n":1,"kind":"fact"}]}', '{"items":[{"n":1,"kind":"write"}]}']);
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

it('写坏了重问一次，仍失败时不记成看过，下次再试；说明的情况只增加时沿用旧要点，改了就不能沿用', async (t) => {
  const { run } = await gather(t, ['坏的', '坏的', '坏的', '{"items":[{"n":1,"kind":"write"},{"n":2,"kind":"fact"}]}']);
  const prompt = '写一份报告。仓库上周换了系统。';
  const a = await run(prompt);
  assert.equal(a.failed, true);
  const b = await run(prompt, a.stated);
  assert.equal(b.stated.doc?.fullText, '仓库上周换了系统');
  const draft = 'chapters-v1\n' + JSON.stringify({ cards: [], readDone: 1 });
  const other = { prompt, doc: statedDocument(['仓库没有换系统']) };
  assert.ok(reusableDraft({ docs: [], stated: b.stated, draft }, { docs: [], stated: b.stated }));
  assert.equal(reusableDraft({ docs: [], stated: b.stated, draft }, { docs: [], stated: other }), undefined);
  // 只是多说了一件，或原来没有说明：原来的编号和行号都不变
  const more = { prompt, doc: statedDocument(['仓库上周换了系统', '昨天又停了一小时']) };
  assert.ok(reusableDraft({ docs: [], stated: b.stated, draft }, { docs: [], stated: more }));
  assert.ok(reusableDraft({ docs: [], draft }, { docs: [], stated: more }));
  assert.equal(reusableDraft({ docs: [], stated: more, draft }, { docs: [], stated: b.stated }), undefined);
});

it('更正自己说过的情况：只认用户话里有的新内容，不把对系统数据的修改记到用户说明上', async () => {
  const { correctPrompt, correctStated, parseCorrections } = await import('../server/exec/statedFacts.ts');
  const doc = statedDocument(['班长说 T-31 已经领走 45 套', 'T-32 昨天退回 12 套'])!;
  const change = (asked: string, n: number, to: string) => parseCorrections({ changes: [{ n, new: to }] }, doc, asked).map((c) => c.to);
  const right = '班长说 T-31 已经领走 54 套';
  assert.deepEqual(change('我之前说错了，T-31 领走的是 54 套', 1, right + '。'), [right]);
  assert.deepEqual(change('把报告里 T-31 领走的 45 套改成 54 套', 1, right), [right], '没说“说错了”，但点明了旧数字');
  assert.deepEqual(change('T-31 是 54 套', 1, right), [], '旧数字没提到、也没说自己说错了');
  assert.deepEqual(change('我说错了，改成 50 套', 1, right), [], '新数字不是用户说的');
  assert.deepEqual(change('T-40 的 45 套改成 54 套', 1, right), [], '说的是另一个对象');
  assert.deepEqual(change('我说错了，T-31 是 54 套', 5, right), []);
  assert.deepEqual(change('我记错了，T-32 是前天退回的', 2, 'T-32 前天退回 12 套'), ['T-32 前天退回 12 套']);
  const prompt = '写一份报告。班长说 T-31 已经领走  45 套；T-32 昨天退回 12 套。';
  const next = correctStated({ prompt, doc }, [{ line: 1, from: doc.fullText.split('\n')[0], to: right }]);
  assert.equal(next.doc!.fullText, right + '\nT-32 昨天退回 12 套');
  assert.equal(next.prompt, '写一份报告。' + right + '；T-32 昨天退回 12 套。');
  assert.equal(next.prompt, correctPrompt(prompt, [{ line: 1, from: doc.fullText.split('\n')[0], to: right }]), '原提问和识别记录改得一样，追问时才接得上');
});
