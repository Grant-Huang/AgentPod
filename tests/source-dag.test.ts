/**
 * 原文写作 DAG：匹配条件、节点配置到模型调用的映射，以及一次完整执行的步骤顺序。
 * 模型用本地假服务代替，不验证写作质量。
 */
import { reusableDraft } from '../server/exec/reuse.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { matchDagForPrompt, getEnabledDags } from '../server/dagEngine.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';
import { chapterBudget, writingPlan } from '../server/exec/documentPlan.ts';
import { markdownChapter, passages, renderBlock, writeChapters } from '../server/exec/chapterWriter.ts';
import { matchSourceWriting, stagesFromDag, SOURCE_WRITING_DAG_ID } from '../server/exec/sourceDag.ts';
import { headingCountProblems, unsourcedNumbers, unverifiedQuotes } from '../server/exec/sourceFidelity.ts';
import { assignOnce, chapterContractText, contractProblems, fitWords, lengthNote } from '../server/exec/outlineContract.ts';
import { applyCuts, applyMends, applySeams, dropClaims, quotesDropped, numberHints, seams, stripNotes, termHints } from '../server/exec/polish.ts';
import { factProblem, markCoined, mustRemove, parseFacts } from '../server/exec/factCheck.ts';
import { concernLines } from '../server/exec/deliveryNotes.ts';
import { doubtCautions, doubtNotes, parseSourceDoubts } from '../server/exec/sourceDoubts.ts';
import { expandStorylineRequest } from '../server/exec/storyline.ts';
import { resolveContextWindow } from '../server/modelContext.ts';
import { withSharedRun, _resetSharedResultsForTest } from '../server/sharedResults.ts';
import { NativeRunner } from '../server/exec/runners.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent } from '../src/shared/types.ts';

const prompt = '根据附件整理一篇团队分享讲稿，html格式，约2000字';
const lines = Array.from({ length: 900 }, (_, i) => '第' + (i + 1) + '行：评审和生成共享同一套偏好，所以要用独立证据来校验结论。');
const doc = (title: string, text: string) => getDocumentContexts([createManualDocumentContext(title, text).docId])[0];
const long = doc('讨论记录', lines.join('\n'));
const short = doc('短材料', lines.slice(0, 50).join('\n'));

it('有附件并要求成稿就匹配，不论附件长短', () => {
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 });
  assert.equal(match?.dag.id, SOURCE_WRITING_DAG_ID);
  assert.equal(match?.plan.audit, long.fullText.length);
  // 预算要把通读和两道审核算进去
  assert.ok(chapterBudget(match!.plan).maxTokens > chapterBudget(writingPlan(prompt, [long], 0)!).maxTokens);
  const small = matchSourceWriting({ prompt, docs: [short], tables: 0 });
  assert.equal(small?.dag.id, SOURCE_WRITING_DAG_ID, '短附件也审核');
  assert.equal(small?.plan.blocks, 1, '短附件也要提取要点');
  assert.equal(matchSourceWriting({ prompt: '根据附件写一份报告，html格式', docs: [short], tables: 0 }), undefined, '没要求长文或深度的短报告走原流程');
  assert.equal(matchSourceWriting({ prompt: '这份附件讲了什么', docs: [long], tables: 0 }), undefined, '没有交付意图');
  assert.equal(matchSourceWriting({ prompt: prompt + '，不要分章', docs: [long], tables: 0 }), undefined);
  assert.equal(matchSourceWriting({ prompt, docs: [long], tables: 0, disabled: true }), undefined);
  assert.equal(matchSourceWriting({ prompt, docs: [], tables: 0 }), undefined);
  // 旧的 DAG 执行器不接手这类流程，即使提问里点名
  assert.notEqual(matchDagForPrompt('用原文写作（通读·审核）总结', [], [long])?.id, SOURCE_WRITING_DAG_ID);
});

it('节点配置决定每一步用哪个模型和思考强度', () => {
  const dag = getEnabledDags().find((d) => d.id === SOURCE_WRITING_DAG_ID)!;
  const base = DEFAULT_GATEWAY_SETTINGS.lightweight;
  const stages = stagesFromDag(dag, DEFAULT_GATEWAY_SETTINGS, base);
  assert.equal(stages.cards.endpoint.modelId, base.modelId);
  assert.equal(stages.cards.endpoint.thinking, 'off');
  assert.equal(stages.outline.endpoint.thinking, 'low');
  assert.equal(stages.outline.review?.endpoint.modelId, DEFAULT_GATEWAY_SETTINGS.escalation.modelId);
  assert.equal(stages.sections.review?.endpoint.thinking, 'low');
});

/** 执行轨迹里的完整审核记录；交付说明只列要点 */
const logOf = (events: StreamEvent[]) => {
  const step = events.find((e) => e.type === 'step' && e.status === '交付检查明细') as { traceId?: string } | undefined;
  return events.flatMap((e) => (e.type === 'step_done' && e.traceId === step?.traceId ? [e.detail ?? ''] : [])).join('');
};
/** 按请求内容回固定结果的假模型服务；calls 记录每次用的模型和用户消息 */
async function fakeModel(t: { after: (fn: () => void) => void }, firstChapterExtra = '', plans: string[] = [], coherence = '{"problems":[]}', verdict = '{"fixed":["已改"],"added":[],"remaining":[]}', polish?: { body: string; seams: string; cuts: string; edits?: string }, facts: string[] = [], cards: string[] = [], sourceDoubts = '{"doubts":[]}') {
  const calls: { model: string; text: string; system: string }[] = [];
  const server = createServer(async (req, res) => {
    // 窗口探测请求：这个假服务不提供窗口信息
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const text = body.messages.at(-1).content as string;
    calls.push({ model: body.model, text, system: String(body.messages[0].content) });
    const reply =
      text.includes('"alternatives"') ? '{"audience":"研发团队","purpose":"建立共识","thesis":"评审要靠独立证据","thread":"评审案例","alternatives":[{"label":"面向业务","thesis":"先讲落地步骤"}]}'
      : text.includes('检查资料本身有没有问题') ? sourceDoubts
      : text.includes('通读以上全文') ? '{"gist":"评审需要独立证据"}'
      : text.includes('通读下面这一段原文')
        ? cards.shift() ?? JSON.stringify({ cards: [{ claim: '要用独立证据', quote: '所以要用独立证据来校验结论', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[{"type":"因果","from":1,"to":2,"note":"同源导致偏好一致"},{"type":"因果","from":1,"to":99,"note":"无出处"}]}'
      : text.includes('对照原文检查大纲') ? '{"problems":[]}'
      : text.includes('对照原文检查这一章') ? (calls.filter((c) => c.text.includes('对照原文检查这一章')).length === 1 ? '{"problems":["丢了限定词"]}' : '{"problems":[]}')
      : text.includes('比较同一章的修改前和修改后') ? verdict
      : text.includes('定稿核对') ? facts.shift() ?? '{"issues":[],"cleared":[]}'
      : text.includes('{"seams"') ? polish?.seams ?? '{"seams":[]}'
      : text.includes('{"edits"') ? polish?.edits ?? '{"edits":[]}'
      : text.includes('{"cuts"') ? polish?.cuts ?? '{"cuts":[]}'
      : text.includes('这一章实际得出的结论') ? '{"chapters":[{"n":1,"claim":"评审会偏袒","from":"无","points":["偏好"]},{"n":2,"claim":"换个模型就行","from":"无","points":["换模型"]}]}'
      : text.includes('检查章节之间的重复') ? coherence
      : /只列大纲|\n原大纲 /.test(text) && plans.length ? plans.shift()!
      : text.includes('只列大纲') ? '{"title":"评审偏见","outline":[{"heading":"问题","focus":"提出问题","claim":"同源评审不可信","doc":1,"line":1,"cards":[1]' + (text.includes('旧章 1') ? firstChapterExtra : '') + '},{"heading":"办法","focus":"给出办法","claim":"要靠独立证据","because":"同源评审不可信","doc":1,"line":500,"cards":[2]}]}'
      : polish ? '本章是第' + (/只写第 (\d+) 章/.exec(text)?.[1] ?? '') + '章的内容。' + polish.body + '\n\n> 结论：需要独立证据。'
      : '这一章说明第' + calls.length + '步得到的内容。\n\n> 结论：需要独立证据。';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const endpoint = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: url });
  return { calls, endpoint };
}

it('通读、关系、大纲审核、分章、章节审核依次执行，审核意见触发一次重写', async (t) => {
  const { calls, endpoint } = await fakeModel(t);
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  const used: string[] = [];
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await writeChapters({
    plan: match.plan, prompt, docs: [long], settings,
    stages: stagesFromDag(match.dag, settings, endpoint('light')),
    context: '', emit: (e) => events.push(e), save: (s) => (checkpoint = s),
    record: (_u, e) => used.push(e.modelId), remaining: () => 1_000_000,
  });
  const steps = events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : []));
  const order = ['全文通读', '通读资料 1/', '建立逻辑关系', '检查原文存疑处', '确定讲述主线', '规划创作大纲', '审核大纲', '撰写第 1 章', '撰写第 2 章', '审核第 1 章', '按审核意见重写第 1 章', '复审第 1 章', '审核第 2 章', '倒推成稿大纲', '审核全篇衔接', '全文核对', '缝合章间过渡'];
  let at = -1;
  for (const name of order) {
    const next = steps.findIndex((s, i) => i > at && s.startsWith(name));
    assert.ok(next > at, '缺少或顺序错误：' + name + '\n' + steps.join('\n'));
    at = next;
  }
  // 审核走强模型，其余走轻量模型
  for (const c of calls) assert.equal(c.model, /"problems"|这一章实际得出的结论|比较同一章的修改前和修改后|\{"cuts"|定稿核对|检查资料本身/.test(c.text) ? 'strong' : 'light', c.text.slice(0, 80));
  assert.equal(used.length, calls.length);
  // 大纲请求带上主线和有出处的关系，无出处的关系丢弃
  const outlineCall = calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(outlineCall, /评审需要独立证据/);
  assert.match(outlineCall, /因果/);
  assert.doesNotMatch(outlineCall, /\[99\]/);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(logOf(events), /第 1 章按审核意见重写一次，复审通过/);
  assert.doesNotMatch(delta, /重写一次|使用前请核对/, '都解决了就不罗列过程');
  // 返工带上当前稿件，按意见局部修改，不凭空重写
  const written = calls.find((c) => c.text.includes('只写第 1 章'))!;
  const rework = calls.find((c) => c.text.includes('审核发现以下问题：丢了限定词'))!;
  assert.match(rework.text, new RegExp('当前稿件\\n这一章说明第' + (calls.indexOf(written) + 1) + '步得到的内容'));
  assert.match(checkpoint, /"coherenceDone":true/);

  // 续跑：已完成的步骤不重复调用
  const before = calls.length;
  await writeChapters({
    plan: match.plan, prompt, docs: [long], settings,
    stages: stagesFromDag(match.dag, settings, endpoint('light')),
    context: '', emit: () => {}, draft: checkpoint, record: () => {}, remaining: () => 1_000_000,
  });
  assert.equal(calls.length, before);
});

it('追问重做：复用通读要点，标记沿用的章节原文照搬', async (t) => {
  const { calls, endpoint } = await fakeModel(t, ',"reuse":1');
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  const run = (draft: string | undefined, save: (s: string) => void, emit: (e: StreamEvent) => void) =>
    writeChapters({
      plan: match.plan, prompt, docs: [long], settings,
      stages: stagesFromDag(match.dag, settings, endpoint('light')),
      context: '', emit, save, draft, record: () => {}, remaining: () => 1_000_000,
    });
  let first = '';
  await run(undefined, (s) => (first = s), () => {});
  const before = calls.length;
  const events: StreamEvent[] = [];
  await run(reusableDraft({ docs: [long], draft: first }, { docs: [long] }), () => {}, (e) => events.push(e));
  const again = calls.slice(before).map((c) => c.text);
  // 通读不重做；大纲请求里列出旧章节；第 1 章沿用，只写第 2 章
  assert.ok(!again.some((c) => c.includes('通读下面这一段原文')));
  assert.ok(again.some((c) => c.includes('只列大纲') && c.includes('旧章 1 问题')));
  const steps = events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : []));
  assert.ok(!steps.some((s) => s.startsWith('撰写第 1 章')), steps.join('\n'));
  assert.ok(steps.some((s) => s.startsWith('撰写第 2 章')));
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(delta, /第 1 章沿用上一版原文/);
});

it('从任务入口命中原文写作 DAG 并交付文件', async (t) => {
  const { calls, endpoint } = await fakeModel(t);
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong') };
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({
    conversationId: 'source', messageId: 'doc', tier: 'native', prompt,
    input: { prompt, settings, docIds: [long.docId], history: [] },
  });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  assert.equal(task.state, 'completed', task.error);
  assert.ok(events.some((e) => e.type === 'artifact'));
  assert.ok(calls.some((c) => c.model === 'strong' && c.text.includes('对照原文检查大纲')));
  assert.ok(task.budget.timeoutMs >= chapterBudget(matchSourceWriting({ prompt, docs: [long], tables: 0 })!.plan).timeoutMs);
});

it('换主线接回原提问，复用通读结果只重写大纲和正文', async (t) => {
  const { calls, endpoint } = await fakeModel(t);
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong') };
  const run = async (text: string) => {
    const match = matchSourceWriting({ prompt: text, docs: [long], tables: 0 })!;
    assert.ok(match, text);
    const events: StreamEvent[] = [];
    await writeChapters({
      plan: match.plan, prompt: text, docs: [long], settings,
      stages: stagesFromDag(match.dag, settings, endpoint('light')),
      context: '', emit: (e) => events.push(e), record: () => {}, remaining: () => 1_000_000,
    });
    return events;
  };
  const first = await run(prompt);
  assert.ok(first.some((e) => e.type === 'suggestions' && e.items[0].startsWith('换主线：面向业务')));
  assert.match(first.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), /本次按：受众「研发团队」/);
  const history = [{ role: 'user', content: prompt }, { role: 'assistant', content: '已生成' }];
  const switched = expandStorylineRequest('换主线：面向业务，不需要联网搜索', history);
  assert.equal(switched, prompt + '\n换主线：面向业务，不需要联网搜索');
  // 连续换两次仍接回最初的提问
  assert.equal(expandStorylineRequest('换主线：面向管理层', [...history, { role: 'user', content: '换主线：面向业务' }]), prompt + '\n换主线：面向管理层');
  assert.equal(expandStorylineRequest('换主线：x', []), '换主线：x');
  const before = calls.length;
  await run(switched);
  const again = calls.slice(before).map((c) => c.text);
  assert.ok(!again.some((c) => c.includes('通读下面这一段原文') || c.includes('通读以上全文') || c.includes('找出要点之间的关系')), '不应重新通读');
  assert.ok(again.some((c) => c.includes('用户要求换主线，以此为准：面向业务')));
});

it('上下文窗口：手动优先，本地服务自动读取，窗口小时不尝试全文通读', async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'light', max_model_len: 8192 }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  assert.equal(await resolveContextWindow({ provider: 'local', modelId: 'light', baseUrl }, 'lightweight'), 8192);
  assert.equal(await resolveContextWindow({ provider: 'local', modelId: 'light', baseUrl, contextWindow: 32000 }, 'lightweight'), 32000);
  assert.equal(await resolveContextWindow({ provider: 'local', modelId: 'other', baseUrl }, 'lightweight'), undefined);

  const fake = await fakeModel(t);
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: fake.endpoint('strong') };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  const events: StreamEvent[] = [];
  await writeChapters({
    plan: match.plan, prompt: prompt + '（小窗口）', docs: [long], settings,
    stages: stagesFromDag(match.dag, settings, { ...fake.endpoint('light'), contextWindow: 8192 }),
    context: '', emit: (e) => events.push(e), record: () => {}, remaining: () => 1_000_000,
  });
  const steps = events.flatMap((e) => (e.type === 'step' ? [e.status] : []));
  assert.ok(!steps.includes('全文通读') && steps.includes('归纳全文主线'), steps.join(' '));
  // 分段按窗口调小：段数多于默认的按 8000 字符分段
  assert.ok(Number(/通读资料 1\/(\d+)/.exec(steps.join(' '))![1]) > Math.ceil(long.fullText.length / 8000));
});

it('审核回复被思考占满时降低思考重试；数量问题的修复带上原稿', async (t) => {
  const calls: { model: string; text: string; max: number }[] = [];
  let audits = 0;
  let chapters = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const text = body.messages.at(-1).content as string;
    calls.push({ model: body.model, text, max: body.max_tokens ?? body.max_completion_tokens });
    let finish = 'stop';
    let reply: string;
    if (text.includes('对照原文检查这一章') && ++audits === 1) { reply = ''; finish = 'length'; }
    else if (text.includes('"problems"')) reply = '{"problems":[]}';
    else if (text.includes('只列大纲')) reply = '{"title":"评审","outline":[{"heading":"问题","focus":"提出问题","doc":1,"line":400,"cards":[]},{"heading":"办法","focus":"给出办法","doc":1,"line":500,"cards":[]}]}';
    else if (text.includes('撰写') || text.includes('直接写 Markdown'))
      reply = (++chapters === 1 ? '分为三层：\n\n- 甲\n- 乙' : '第' + chapters + '段正文。') + '\n\n> 结论：需要独立证据。';
    else reply = '{"cards":[]}';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: finish }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  // 用不能关闭思考的模型名，验证降到最低档
  const strong: ModelEndpointConfig = { provider: 'zhipu', modelId: 'glm-5.3', baseUrl };
  process.env.ZHIPU_API_KEY = 'test';
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: strong };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  const events: StreamEvent[] = [];
  await writeChapters({
    plan: match.plan, prompt, docs: [long], settings,
    stages: stagesFromDag(match.dag, settings, { provider: 'local', modelId: 'light', baseUrl }),
    context: '', emit: (e) => events.push(e), record: () => {}, remaining: () => 1_000_000,
  });
  const audit = calls.filter((c) => c.text.includes('对照原文检查这一章'));
  assert.ok(audit[0].max >= 10_000, '开思考时应放大输出上限：' + audit[0].max);
  assert.ok(events.some((e) => e.type === 'step' && e.status === '审核第 1 章（降低思考）'));
  // 撞过一次之后，同一模型后面的审核不再重复撞
  assert.equal(events.filter((e) => e.type === 'step' && e.status?.includes('降低思考')).length, 1);
  const repair = calls.find((c) => c.text.includes('上次稿件'))!;
  assert.match(repair.text, /上次稿件\n分为三层：\n\n- 甲\n- 乙/);
  assert.doesNotMatch(repair.text, /请精简重写/);
});

it('带省略号的引文按两侧分别核对', () => {
  const source = [doc('引文', '整体设计非常优秀，架构清晰，充分体现了良好的工程实践。不过还有一些小的优化空间。')];
  assert.deepEqual(unverifiedQuotes('评语常是「整体设计非常优秀……不过还有一些小的优化空间」。', source), []);
  assert.equal(unverifiedQuotes('评语是「整体设计非常糟糕……不过还有一些小的优化空间」。', source).length, 1);
  assert.equal(unverifiedQuotes('评语是「不过还有一些小的优化空间……整体设计非常优秀」。', source).length, 1, '顺序颠倒');
});

for (const limited of [false, true]) it('审核连续失败后停掉后续审核，照常交付' + (limited ? '；因限流失败的不说成设置问题' : ''), async (t) => {
  let audits = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const text = JSON.parse(raw).messages.at(-1).content as string;
    let reply = '第几段正文' + raw.length + '。\n\n> 结论：需要独立证据。';
    if (text.includes('"problems"')) {
      audits++;
      reply = '不是 JSON';
      // 要等很久：不原地重试
      if (limited) { res.writeHead(429, { 'retry-after': '300' }); res.end('{"error":{"code":"1302"}}'); return; }
    }
    else if (text.includes('通读下面这一段原文')) reply = '{"cards":[]}';
    else if (text.includes('只列大纲'))
      reply = JSON.stringify({ title: '评审', outline: Array.from({ length: 8 }, (_, i) => ({ heading: '章' + i, focus: '回答' + i, doc: 1, line: i * 100 + 1, cards: [] })) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint: ModelEndpointConfig = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint };
  const ask = prompt + '，分章写 8 章';
  const match = matchSourceWriting({ prompt: ask, docs: [long], tables: 0 })!;
  const events: StreamEvent[] = [];
  await writeChapters({
    plan: match.plan, prompt: ask, docs: [long], settings, stages: stagesFromDag(match.dag, settings, endpoint),
    context: '', emit: (e) => events.push(e), record: () => {}, remaining: () => 1_000_000,
  });
  assert.equal(audits, 2, '大纲审核和第 1 章审核失败后不再尝试');
  assert.ok(events.some((e) => e.type === 'artifact'));
  assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    limited ? /已停止后续审核与返工（服务商限流/ : /已停止后续审核与返工（请检查强推理模型/);
});

it('通读连续失败时中止任务，不带着缺口继续写', async (t) => {
  const server = createServer((req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '不是 JSON' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint: ModelEndpointConfig = { provider: 'local', modelId: 'broken', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  let checkpoint = '';
  await assert.rejects(writeChapters({
    plan: match.plan, prompt: prompt + '（坏模型）', docs: [long], settings: DEFAULT_GATEWAY_SETTINGS,
    stages: stagesFromDag(match.dag, DEFAULT_GATEWAY_SETTINGS, endpoint),
    context: '', emit: () => {}, save: (s) => (checkpoint = s), record: () => {}, remaining: () => 1_000_000,
  }), /通读连续 3 段失败/);
  // 断点停在失败之前，换模型重试时这几段会重读
  assert.match(checkpoint, /"readDone":0/);
});

it('审核意见夹着未转义引号也能用；衔接修改保留前一轮的改动；章号不重复、结论不截断', async (t) => {
  const calls: string[] = [];
  const conclusion = '结论很长'.repeat(80) + '到此为止。';
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const text = JSON.parse(raw).messages.at(-1).content as string;
    calls.push(text);
    const chapter = /只写第 (\d+) 章/.exec(text)?.[1];
    const reply =
      text.includes('对照原文检查这一章') ? (text.includes('第1章初稿') ? '{"problems":["把"可能"写成了"必然"", "漏了例外"]}' : '{"problems":[]}')
      : text.includes('检查章节之间的重复') ? '{"problems":[{"chapter":"第1章","issue":"与第2章脱节"}]}'
      : text.includes('"problems"') ? '{"problems":[]}'
      : text.includes('只列大纲') ? '{"title":"评审","outline":[{"heading":"第一章 问题","focus":"提出问题","doc":1,"line":1,"cards":[]},{"heading":"第二章：办法","focus":"给出办法","doc":1,"line":500,"cards":[]}]}'
      : chapter ? '第' + chapter + '章' + (text.includes('脱节') ? '衔接稿' : text.includes('漏了例外') ? '修正稿' : '初稿') + '。\n\n> 结论：' + conclusion
      : '{"cards":[]}';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint: ModelEndpointConfig = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await writeChapters({
    plan: match.plan, prompt: prompt + '（引号）', docs: [long], settings, stages: stagesFromDag(match.dag, settings, endpoint),
    context: '', emit: (e) => events.push(e), save: (s) => (checkpoint = s), record: () => {}, remaining: () => 1_000_000,
  });
  assert.ok(calls.some((c) => c.includes('审核发现以下问题：把"可能"写成了"必然"；漏了例外')));
  // 大纲没有契约时不倒推，按各段开头核对
  assert.ok(calls.some((c) => c.includes('检查章节之间的重复') && c.includes('｜各段开头：第1章修正稿')));
  // 衔接修改基于已修正的稿件，而不是从头重写
  assert.ok(calls.some((c) => c.includes('脱节') && c.includes('当前稿件\n第1章修正稿')));
  const draft = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
  assert.deepEqual(draft.outline.map((c: { heading: string }) => c.heading), ['问题', '办法']);
  assert.equal(draft.sections[0].takeaway, conclusion);
  assert.doesNotMatch(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), /审核未完成/);
});

it('请求顺序对照：内容相同只换位置，两侧带不同运行标记', async (t) => {
  const run = async (order?: 'task_first' | 'shared_first') => {
    const { calls, endpoint } = await fakeModel(t);
    const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: endpoint('strong'), writingPromptOrder: order };
    const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
    await writeChapters({
      plan: match.plan, prompt, docs: [long], settings, stages: stagesFromDag(match.dag, settings, endpoint('light')),
      context: '', emit: () => {}, record: () => {}, remaining: () => 1_000_000,
    });
    return calls;
  };
  const plain = await run();
  const old = await run('task_first');
  const shared = await run('shared_first');
  assert.doesNotMatch(plain[0].system, /运行标记/);
  assert.match(old[0].system, /^运行标记/);
  assert.notEqual(old[0].system, shared[0].system);
  assert.equal(new Set(shared.map((c) => c.system)).size, 1, '同一次运行内标记不变，否则自己也命中不了');
  const writes = (list: typeof plain) => list.filter((c) => c.text.includes('直接写 Markdown'));
  const sorted = (s: string) => s.split('\n').filter(Boolean).sort().join('\n');
  assert.equal(sorted(writes(shared)[0].text), sorted(writes(old)[0].text));
  assert.ok(writes(old)[0].text.indexOf('只写第') < writes(old)[0].text.indexOf('原文段落'));
  assert.ok(writes(shared)[0].text.indexOf('只写第') > writes(shared)[0].text.indexOf('原文段落'));
  // 返工第 1 章：到本章原文为止与首次撰写完全相同，可以整段复用
  const rework = writes(shared).find((c) => c.text.includes('当前稿件'))!;
  const head = writes(shared)[0].text.split('\n只写第')[0].trimEnd();
  assert.ok(rework.text.startsWith(head));
  const review = shared.find((c) => c.text.includes('对照原文检查这一章'))!.text;
  assert.ok(review.indexOf('原文段落') < review.indexOf('待审章节') && review.indexOf('待审章节') < review.indexOf('返回单个 JSON'));
});

const goodPlan = '{"title":"评审偏见","outline":[{"heading":"问题","focus":"提出问题","claim":"同源评审不可信","doc":1,"line":1,"cards":["[1]"]},{"heading":"办法","focus":"给出办法","claim":"要靠独立证据","because":"同源评审不可信","doc":1,"line":500,"cards":["2"]}]}';
const barePlan = '{"title":"评审偏见","outline":[{"heading":"问题","focus":"提出问题"},{"heading":"办法","focus":"给出办法"}]}';
const runOnce = (fake: Awaited<ReturnType<typeof fakeModel>>, extra: Partial<Parameters<typeof writeChapters>[0]> = {}) => {
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, escalation: fake.endpoint('strong'), ...extra.settings };
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 })!;
  return writeChapters({
    plan: match.plan, prompt, docs: [long], stages: stagesFromDag(match.dag, settings, fake.endpoint('light')),
    context: '', emit: () => {}, record: () => {}, remaining: () => 1_000_000, ...extra, settings,
  });
};

it('大纲没挂要点时带着原因重试一次，字符串编号也能识别', async (t) => {
  const fake = await fakeModel(t, '', [barePlan, goodPlan]);
  const events: StreamEvent[] = [];
  await runOnce(fake, { emit: (e) => events.push(e) });
  const plans = fake.calls.filter((c) => c.text.includes('只列大纲'));
  assert.equal(plans.length, 2);
  assert.match(plans[1].text, /上次输出不可用：第 1、2 章没有用 cards 列出有效的要点编号/);
  // 章节请求拿到的是挂上的要点，不是按行号截的节选
  assert.match(fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text, /本章要点与原文引文/);
  assert.ok(events.some((e) => e.type === 'step_done' && /将重试一次/.test(e.detail ?? '')));
});

it('通读的引文多数对不上时说明原因重读一次；短资料列大纲时附上全文，要点比章节少也能写', async (t) => {
  const quoted = (quote: string) => ({ claim: '要点', quote, caveat: '' });
  const real = '所以要用独立证据来校验结论';
  const run = async (cards: string[]) => {
    const fake = await fakeModel(t, '', [barePlan], undefined, undefined, undefined, [], cards);
    const match = matchSourceWriting({ prompt, docs: [short], tables: 0 })!;
    await runOnce(fake, { plan: match.plan, docs: [short] });
    return fake.calls;
  };
  // 三条里只有一条是原句：重读，取核对上更多的一次
  const calls = await run([
    JSON.stringify({ cards: [quoted('概括过的话'), quoted('另一句概括'), quoted(real)] }),
    JSON.stringify({ cards: [quoted(real), quoted('评审和生成共享同一套偏好')] }),
  ]);
  const reads = calls.filter((c) => c.text.includes('通读下面这一段原文'));
  assert.equal(reads.length, 2);
  assert.match(reads[1].text, /上次多数 quote 在原文里找不到/);
  const plan = calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(plan, /\[2\] 资料1/);
  assert.match(plan, /资料全文，供核对要点和补充依据/);
  assert.ok(plan.includes(short.fullText.split('\n')[49]), '全文要完整');
  // 只提取到一条要点、大纲有两章：各章写作都有全文，不因没挂要点而停下
  const one = await run([JSON.stringify({ cards: [quoted(real)] })]);
  assert.equal(one.filter((c) => c.text.includes('只列大纲')).length, 1);
  assert.match(one.find((c) => c.text.includes('只写第 2 章'))!.text, /资料全文/);
});

it('大纲两次都不可用时停止写作，通读结果留在断点里', async (t) => {
  const fake = await fakeModel(t, '', [barePlan, '{"title":']);
  let checkpoint = '';
  await assert.rejects(runOnce(fake, { save: (s) => (checkpoint = s) }), /大纲连续两次不可用/);
  assert.ok(!fake.calls.some((c) => c.text.includes('只写第')));
  const before = fake.calls.length;
  await runOnce(fake, { draft: checkpoint });
  assert.ok(!fake.calls.slice(before).some((c) => c.text.includes('通读下面这一段原文')), '重试不应重新通读');
});

it('对照两侧共用通读与大纲，只有写作阶段各自执行', async (t) => {
  t.after(_resetSharedResultsForTest);
  const front = (calls: { text: string }[]) => calls.filter((c) => /通读|只列大纲|找出要点之间的关系|"alternatives"|检查大纲/.test(c.text)).length;
  const compare = async (share: boolean, serial: boolean) => {
    _resetSharedResultsForTest();
    const fake = await fakeModel(t);
    const events: StreamEvent[][] = [[], []];
    const side = (i: number) => withSharedRun('run-front', () => runOnce(fake, {
      emit: (e) => events[i].push(e),
      settings: { ...DEFAULT_GATEWAY_SETTINGS, escalation: fake.endpoint('strong'), writingPromptOrder: i ? 'shared_first' : 'task_first' },
    }), { share });
    if (serial) { await side(0); await side(1); } else await Promise.all([side(0), side(1)]);
    return { calls: fake.calls, events };
  };
  const separate = await compare(false, true);
  for (const serial of [true, false]) {
    const { calls, events } = await compare(true, serial);
    assert.equal(front(calls) * 2, front(separate.calls), serial ? '串行' : '并行');
    // 两侧都写了两章
    assert.equal(calls.filter((c) => c.text.includes('只写第 2 章')).length, 2);
    assert.ok(events[1].some((e) => e.type === 'step_done' && /复用对照另一侧的通读与大纲（约 \d+ Token/.test(e.detail ?? '')));
    assert.ok(!events[0].some((e) => e.type === 'step_done' && /复用对照另一侧/.test(e.detail ?? '')));
  }
});

it('两侧的用时和已用 Token 不同，仍共用通读与大纲', async (t) => {
  t.after(_resetSharedResultsForTest);
  _resetSharedResultsForTest();
  const fake = await fakeModel(t);
  // 进度提示每一侧都不同：它只是运行状态，不是写作输入
  for (const seconds of [0, 1]) {
    await withSharedRun('run-progress', () => runOnce(fake, { feedback: () => `已用 ${seconds} 秒，已用 Token ${seconds * 100}` }));
  }
  assert.equal(fake.calls.filter((c) => c.text.includes('只列大纲')).length, 1);
});

it('等待对照另一侧时可以单独终止，不影响另一侧', async (t) => {
  t.after(_resetSharedResultsForTest);
  _resetSharedResultsForTest();
  const fake = await fakeModel(t);
  const stop = new AbortController();
  const lead = withSharedRun('run-stop', () => runOnce(fake));
  const wait = withSharedRun('run-stop', () => runOnce(fake, { signal: stop.signal }));
  stop.abort();
  await assert.rejects(wait);
  await lead;
});

it('从任务入口发起对照时，两侧同样共用通读与大纲', async (t) => {
  t.after(_resetSharedResultsForTest);
  _resetSharedResultsForTest();
  const { calls, endpoint } = await fakeModel(t);
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  for (const order of ['task_first', 'shared_first'] as const) {
    const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong'), writingPromptOrder: order };
    const { task } = withSharedRun('run-task', () => manager.create({
      conversationId: 'cmp_' + order, messageId: order, tier: 'native', prompt,
      input: { prompt, settings, docIds: [long.docId], history: [] },
    }));
    await manager.follow(task.taskId, { emit: () => {} });
    assert.equal(task.state, 'completed', task.error);
  }
  assert.equal(calls.filter((c) => c.text.includes('只列大纲')).length, 1);
  assert.equal(calls.filter((c) => c.text.includes('只写第 1 章') && !c.text.includes('审核发现')).length, 2);
});

it('取原文段落时表格和清单给全，放不下就标明', () => {
  const rows = Array.from({ length: 14 }, (_, i) => '| 偏差' + (i + 1) + ' | 典型表现' + '说明'.repeat(20) + ' |');
  const list = Array.from({ length: 8 }, (_, i) => '- 维度' + (i + 1) + '\n');
  const source = [{ fullText: ['共有这些问题', '', '| 名称 | 表现 |', '|---|---|', ...rows, '', '调度维度', '', ...list, '结尾'].join('\n') }] as Parameters<typeof passages>[0];
  const full = passages(source, [{ doc: 1, line: 1 }], 1200);
  for (let i = 1; i <= 14; i++) assert.ok(full.includes('偏差' + i + ' '), '缺少偏差' + i);
  assert.ok(!full.includes('未给全'));
  const items = passages(source, [{ doc: 1, line: 20 }], 700);
  for (let i = 1; i <= 8; i++) assert.ok(items.includes('维度' + i), '缺少维度' + i);
  assert.match(passages(source, [{ doc: 1, line: 1 }], 600), /未给全，不要据此写总数/);
});

it('代码块原样显示，流程图不丢步骤', () => {
  const chapter = markdownChapter('开头\n\n``text\nA\n\n  └─ <B>\n``\n\n结尾\n\n图示：一 → 二 → 三 → 四 → 五 → 六 → 七');
  assert.equal(chapter.paragraphs.length, 3);
  assert.equal(renderBlock(chapter.paragraphs[1]), '<pre>A\n\n  └─ &lt;B&gt;</pre>');
  assert.equal(chapter.flow.length, 7);
  // 章末的代码块保留收尾围栏；没有收尾的围栏按普通文字处理
  assert.equal(renderBlock(markdownChapter('正文\n\n```yaml\na: 1\n```').paragraphs[1]), '<pre>a: 1</pre>');
  assert.ok(!renderBlock('```yaml\na: 1').includes('<pre>'));
});

it('修正关系和本章要点同时交给写作与审核，衔接审核看得到各段', async (t) => {
  const fake = await fakeModel(t);
  // 第 2 章的要点修正了第 1 章的要点
  const draft = 'chapters-v1\n' + JSON.stringify({
    gist: '主线', readDone: 99, relations: ['[2](L500) 修正 [1](L1) 换了分层'],
    cards: [
      { id: 1, doc: 1, line: 1, claim: '早期分层', quote: '所以要用独立证据来校验结论', caveat: '' },
      { id: 2, doc: 1, line: 500, claim: '最终分层', quote: '所以要用独立证据来校验结论', caveat: '' },
    ],
  });
  await runOnce(fake, { draft });
  const write = fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text;
  const review = fake.calls.find((c) => c.text.includes('对照原文检查这一章'))!.text;
  for (const text of [write, review]) {
    assert.match(text, /以 L500「最终分层」为准，取代 L1「早期分层」/);
    assert.match(text, /本章要点与原文引文\n- L1 早期分层/);
    // 修正方不属于本章，也要给出它的原文
    assert.match(text, /\nL500 第500行/);
  }
  assert.match(review, /遗漏：要点/);
  assert.match(fake.calls.find((c) => c.text.includes('检查章节之间的重复'))!.text, /实际结论：评审会偏袒｜承接：无｜讲到：偏好/);
});

it('大纲契约：重复论据由代码归一章，缺结论和承接会报出来', () => {
  const chapter = (heading: string, cards: number[], extra = {}) => ({ heading, focus: '', cards, claim: '结论' + heading, because: '承接', ...extra });
  const d = { shared: [9], outline: [chapter('一', [1, 2, 9]), chapter('二', [2, 3, 9]), chapter('三', [3], { claim: '', because: '' })] };
  const problems = contractProblems(d).join('。');
  assert.match(problems, /第 3 章缺少结论句/);
  assert.match(problems, /第 3 章没有写明为什么接在上一章之后/);
  assert.match(problems, /\[2\] 在第 1、2 章；\[3\] 在第 2、3 章/);
  assert.doesNotMatch(problems, /\[9\]/);
  // 贯穿案例可以多章用；第 3 章只剩一条，归它而不归先出现的第 2 章
  assert.deepEqual(assignOnce(d).outline.map((c) => c.cards), [[1, 2, 9], [9], [3]]);
  // 沿用的旧章已写完，要点归它
  const kept = assignOnce({ outline: [chapter('一', [1, 2]), chapter('旧', [2], { keep: 0 })] });
  assert.deepEqual(kept.outline.map((c) => c.cards), [[1], [2]]);
  const text = chapterContractText({ hooks: [{ text: '谁来发现', raise: 1, close: 3 }], outline: d.outline }, 2);
  assert.match(text, /要回应第 1 章提出的：谁来发现/);
});

it('字数按约定上下浮动，差距大时说明原因', () => {
  const plan = (p: string) => writingPlan('根据附件写一份报告，html格式，' + p, [long], 0)!;
  assert.deepEqual(plan('约20000字').wordRange, [0.75, 1.25]);
  assert.deepEqual(plan('不超过20000字').wordRange, [0.75, 1]);
  assert.deepEqual(plan('8000字以内').wordRange, [0.75, 1]);
  assert.deepEqual(plan('至少8000字').wordRange, [1, 1.25]);
  assert.deepEqual(plan('8000～10000字').wordRange, [0.8, 1]);
  // 字数写在格式前面也要认得出交付格式
  for (const amount of ['约20000字', '2万字左右', '不超过8000字', '8000～10000字'])
    assert.equal(writingPlan('根据附件整理一篇讲稿，' + amount + '，html格式', [long], 0)?.format, 'html', amount);
  const size = { words: 1000, chapterWords: 1000, asked: 1000 };
  const item = (words?: number) => ({ heading: '', focus: '', cards: [], words });
  assert.deepEqual(fitWords([item(900), item(900)], size).map((c) => c.words), [625, 625], '超出范围的折回上限');
  assert.deepEqual(fitWords([item(900), item()], size).map((c) => c.words), [undefined, undefined]);
  const d = { lengthReason: '论据较多', outline: [item(625), item(625)] };
  assert.match(lengthNote(size, d, ['字'.repeat(500), '字'.repeat(520)]), /^全文约 1020 字，约定 1000 字。$/);
  const longer = lengthNote(size, d, ['字'.repeat(625), '字'.repeat(900)]);
  assert.match(longer, /多了 53%。原因：规划时调整为约 1250 字，理由是：论据较多；实际写作比规划长，主要是第 2 章（规划 625、实写 900）/);
  // 约定超过单次上限时要说明，不能悄悄缩短
  assert.match(lengthNote({ words: 28000, chapterWords: 3000, asked: 50000 }, { outline: [item()] }, ['字'.repeat(27000)]), /少了 46%。原因：单次写作上限为 28000 字/);
});

it('倒推成稿大纲后按契约核对，偏离的章节重写，全篇问题写进交付说明', async (t) => {
  const fake = await fakeModel(t, '', [], '{"problems":["第2章：实际结论偏离计划","全篇：两章可以对调"]}');
  const events: StreamEvent[] = [];
  await runOnce(fake, { emit: (e) => events.push(e) });
  const reverse = fake.calls.find((c) => c.text.includes('这一章实际得出的结论'))!;
  assert.equal(reverse.model, 'strong');
  assert.doesNotMatch(reverse.text, /要靠独立证据/, '倒推时不能看到计划，否则会照着计划填');
  const check = fake.calls.find((c) => c.text.includes('检查章节之间的重复'))!.text;
  assert.match(check, /计划结论：要靠独立证据｜计划承接：同源评审不可信｜实际结论：换个模型就行/);
  assert.ok(fake.calls.some((c) => c.text.includes('只写第 2 章') && c.text.includes('实际结论偏离计划')));
  assert.match(fake.calls.find((c) => c.text.includes('只写第 2 章'))!.text, /本章必须论证出：要靠独立证据/);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(delta, /\*\*使用前请核对\*\*\n[\s\S]*- 全篇结构：两章可以对调/);
  assert.match(logOf(events), /全篇结构问题（未自动修改）：两章可以对调/);
  assert.match(delta, /全文约 \d+ 字，约定 2000 字，少了 \d+%。原因：/);
});

it('返工变差时退回旧稿，并在交付说明里写明', async (t) => {
  const fake = await fakeModel(t, '', [], undefined, '{"fixed":[],"added":["新编了一处"],"remaining":["丢了限定词"]}');
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const review = fake.calls.find((c) => c.text.includes('比较同一章的修改前和修改后'))!;
  assert.equal(review.model, 'strong');
  const before = /修改前\n([\s\S]*?)\n结论：/.exec(review.text)![1];
  const after = /修改后\n(这一章[\s\S]*?)\n结论：/.exec(review.text)![1];
  assert.notEqual(before, after);
  assert.equal(JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[0].paragraphs[0], before);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(delta, /- 第 1 章：丢了限定词/);
  assert.match(logOf(events), /第 1 章按审核意见修改后没有更好，已退回原稿；换审核模型修改后没有更好，已退回原稿，未解决：丢了限定词/);
  // 写作模型改差了，换审核模型再改一次，只换一次；带着同样的意见，从原稿改起
  const tries = fake.calls.filter((c) => c.text.includes('审核发现以下问题：丢了限定词'));
  assert.deepEqual(tries.map((c) => c.model), ['light', 'strong']);
  assert.ok(tries[1].text.includes('当前稿件\n' + before));
});

it('问题解决了一部分、还有遗留时采用修改稿，不因为没全改好就退回', async (t) => {
  const fake = await fakeModel(t, '', [], undefined, '{"fixed":["删了编造的数字","补了要点"],"added":["多了一句推论"],"remaining":["引用不完整"]}');
  const events: StreamEvent[] = [];
  await runOnce(fake, { emit: (e) => events.push(e) });
  assert.match(logOf(events), /第 1 章按审核意见重写一次，复审仍有 2 处疑点；换审核模型重写一次，复审仍有 2 处疑点/);
  assert.match(fake.calls.find((c) => c.text.includes('当前稿件'))!.text, /以资料为准改写结论/);
});

const sec = (...paragraphs: string[]) => ({ paragraphs, takeaway: '结论' });
it('用词和数量线索：旧称、各章数量不一致', () => {
  const sections = [sec('共有十二类痕迹，按知识沉淀来分。'), sec('前面说的十类痕迹。旧说法叫记忆层。')];
  assert.deepEqual(termHints([{ use: '记录层', avoid: '记忆层、记录' }], sections), ['第 2 章出现「记忆层」，约定用「记录层」']);
  assert.deepEqual(numberHints(sections), ['「痕迹」的数量：第 1 章写 12，第 2 章写 10']);
  assert.deepEqual(numberHints([sec('十二类痕迹'), sec('12 类痕迹')]), []);
});

it('缝合只改章首章尾，冒出新数字、丢限定或篇幅突变的不采用', () => {
  const make = () => [sec('开头。', '这一点可能成立，但还缺证据。'), sec('痕迹从哪里来？先看专家的操作。', '正文。')];
  const run = (seam: object) => {
    const s = make();
    return { changed: applySeams({ seams: [{ n: 2, ...seam }] }, s, seams(s, () => false)), s };
  };
  const ok = run({ ending: '这一点可能成立，但证据从哪里来？', opening: '证据就在专家的操作里，先看痕迹。' });
  assert.equal(ok.changed, 2);
  assert.equal(ok.s[0].paragraphs[1], '这一点可能成立，但证据从哪里来？');
  assert.equal(ok.s[1].paragraphs[1], '正文。');
  assert.equal(run({ ending: '这一点成立，证据从哪里来？' }).changed, 0, '丢了限定词');
  assert.equal(run({ opening: '专家有 72 小时的操作，先看痕迹。' }).changed, 0, '新数字');
  assert.equal(run({ opening: '痕迹。' }).changed, 0, '过短');
  // 列表不能当过渡改；沿用的旧章不动
  assert.deepEqual(seams([sec('甲。', '- 列表'), sec('## 小标题')], () => false), []);
  assert.deepEqual(seams(make(), () => true), []);
});

it('去水只删完整的原句，保留首尾段、限定句和被承接的句子', () => {
  const filler = '这件事情非常重要值得大家认真对待。';
  const body = '专家会先看曲线。' + filler + '随后再检查轴承温度。'.repeat(20);
  const make = () => [sec('首段。' + filler, body, '结果可能不同。' + '补充说明。'.repeat(10), '末段。')];
  const run = (text: string, allowance = 1000, locked = false) => {
    const s = make();
    return { ...applyCuts({ cuts: [{ n: 1, text }] }, s, allowance, () => locked), s };
  };
  const ok = run(filler);
  assert.equal(ok.sentences, 1);
  assert.equal(ok.s[0].paragraphs[0], '首段。' + filler, '首段不动');
  assert.ok(!ok.s[0].paragraphs[1].includes(filler));
  assert.equal(run('结果可能不同。').sentences, 0, '限定句');
  assert.equal(run('值得大家认真对待。').sentences, 0, '半句');
  assert.equal(run('原文没有的一句话。').sentences, 0);
  assert.equal(run(filler, 5).sentences, 0, '超过可删字数');
  assert.equal(run(filler, 1000, true).sentences, 0, '沿用的旧章');
});

it('整条流程里先缝合再精简，结果写进成稿和交付说明', async (t) => {
  const filler = '这件事情非常重要值得大家认真对待。';
  const fake = await fakeModel(t, '', [], undefined, undefined, {
    body: '专家先看振动曲线。\n\n' + '接着检查轴承的温度变化。'.repeat(20) + filler + '\n\n最后记录这次判断。',
    seams: '{"seams":[{"n":2,"ending":"最后记录这次判断，谁来核对？","opening":""}]}',
    cuts: JSON.stringify({ cuts: [{ n: 1, text: filler }] }),
  });
  const short = prompt.replace('2000', '300');
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: short, plan: matchSourceWriting({ prompt: short, docs: [long], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const saved = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
  assert.equal(saved.sections[0].paragraphs.at(-1), '最后记录这次判断，谁来核对？');
  assert.doesNotMatch(saved.sections[0].paragraphs.join(''), /值得大家认真对待/);
  assert.match(saved.sections[1].paragraphs.join(''), /值得大家认真对待/, '没点名的章节不动');
  const cut = fake.calls.find((c) => c.text.includes('{"cuts"'))!;
  assert.match(cut.text, /谁来核对/, '精简看到的是缝合后的稿件');
  assert.match(logOf(events), /缝合了 1 处章间过渡/);
  assert.match(logOf(events), /删去 1 句重复或空话/);
});

const sample = [{ fullText: '老系统的追溯数据全量迁移到新系统。会议开了两个多小时。' }] as never;
it('全文核对：稿件里没有的句子、资料里没有的证据都不采用', () => {
  const sections = [sec('追溯数据不在迁移范围内。接口共四处。'), sec('接口共有五处要预留。')];
  const issue = (x: object) => ({ chapter: 1, type: 'conflict', text: '追溯数据不在迁移范围内', evidence: '老系统的追溯数据全量迁移到新系统', fix: '', ...x });
  const parse = (issues: object[], cleared: unknown[] = []) => parseFacts({ issues, cleared }, sections, sample, 2);
  assert.equal(parse([issue({})]).issues[0].chapter, 0);
  assert.equal(parse([issue({ text: '稿件里没有这句话' })]).issues.length, 0);
  // 证据查不到的不据此改稿，留作疑点
  const guess = parse([issue({ evidence: '资料里也没有这句话' })]);
  assert.deepEqual([guess.issues.length, guess.unproven.length], [0, 1]);
  assert.equal(parse([issue({ evidence: '先说了别的…老系统的追溯数据全量迁移到新系统。' })]).issues[0].evidence, '老系统的追溯数据全量迁移到新系统', '两句拼接时取能找到的那句');
  assert.equal(parse([issue({ type: 'inconsistent' })]).issues[0].type, 'conflict', '类型以证据出处为准');
  assert.equal(parse([issue({ type: 'unsupported' })]).issues.length, 1);
  assert.equal(parseFacts({ issues: [issue({ type: 'unsupported', text: '会议开了两个多小时' })] }, [sec('会议开了两个多小时。')], sample, 0).issues.length, 0, '资料里就有原句，驳回');
  assert.equal(parse([issue({ chapter: 9 }), issue({ type: 'style' })]).issues.length, 0);
  assert.equal(parse([issue({ type: 'inconsistent', text: '接口共四', evidence: '接口共有五处要预留' })]).issues.length, 0, '太短的片段定位不准');
  assert.equal(parse([issue({ type: 'inconsistent', chapter: 2, text: '接口共有五处要预留', evidence: '追溯数据不在迁移范围内' })]).issues.length, 1);
  assert.deepEqual(parse([], [1, '2', 3, 1]).cleared, [1, 2], '只认真实存在的疑点编号');
  assert.throws(() => parseFacts({}, sections, sample, 0), /issues/);
});

it('删掉站不住的说法：叙述删整句，表格删整行，空小标题一并去掉，不把整章删空', () => {
  const s = sec('### 迁移', '追溯数据不在迁移范围内。', '### 接口', '接口要预留。**重点：会议只开了一个小时。**其余照旧。', '| 项 | 值 |\n|---|---|\n| 会议时长 | 一个小时整 |\n| 接口 | 四处 |');
  assert.equal(dropClaims(s, ['追溯数据不在迁移范围内', '会议只开了一个小时', '会议时长 | 一个小时整']), 3);
  assert.deepEqual(s.paragraphs, ['### 接口', '接口要预留。其余照旧。', '| 项 | 值 |\n|---|---|\n| 接口 | 四处 |']);
  const only = sec('追溯数据不在迁移范围内。');
  assert.equal(dropClaims(only, ['追溯数据不在迁移范围内']), 0);
  assert.equal(only.paragraphs.length, 1);
});

/** 结论先行的四章报告；正文固定，便于核对问题的定位 */
const reportPrompt = '根据附件写一份详细报告，分析目标、反感点，html格式';
const reportOutline = (answers: number[][]) => JSON.stringify({ title: '报告', outline: ['结论', '目标', '反感点', '行动'].map((heading, i) => ({
  heading, focus: heading, claim: heading + '成立', doc: 1, line: 1, cards: [i + 1], answers: answers[i], handoff: '悬念', thread: '案例' })) });
const runReport = async (t: Parameters<typeof fakeModel>[0], plans: string[], facts: string[] = [], coherence?: string) => {
  const fake = await fakeModel(t, '', plans, coherence, undefined, { body: '会议只开了一个小时。\n\n' + '逐项核对原文里的依据。'.repeat(20) + '第二段讲清依据。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[{"n":2,"text":"第二段讲清依据。"}]}' }, facts);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, plan: matchSourceWriting({ prompt: reportPrompt, docs: [long], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  return {
    fake, log: logOf(events), delta: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    steps: events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : [])),
    draft: JSON.parse(checkpoint.slice('chapters-v1\n'.length)),
  };
};
const covered = reportOutline([[], [1], [2], []]);

it('报告结论先行：不要承接和过渡，第一章按定稿更新；没写字数时短稿也精简', async (t) => {
  const run = await runReport(t, [covered]);
  const plan = run.fake.calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(plan, /结论先行、分项展开、行动收尾/);
  assert.match(plan, /提问点名要写这些事：1 目标；2 反感点/);
  assert.match(plan, /共提取出 \d+ 条要点，建议全文约/);
  assert.match(run.fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text, /这是一页结论/);
  const second = run.fake.calls.find((c) => c.text.includes('只写第 2 章'))!.text;
  assert.match(second, /本章直接回答提问点名的：目标\n/);
  assert.doesNotMatch(second, /结尾引出|贯穿案例推进/);
  assert.doesNotMatch(run.steps.join(), /缝合章间过渡/);
  assert.ok(run.steps.indexOf('全文核对') < run.steps.findIndex((s) => s === '精简重复与空话'));
  assert.ok(run.fake.calls.some((c) => c.text.includes('本章是全文的一页结论，要与其余各章的定稿一致')));
  assert.match(run.log, /第 1 章按定稿更新结论：重写一次，复审通过/);
  assert.match(run.log, /删去 1 句重复或空话/, '没写字数时，不拿默认篇幅挡住精简');
  assert.doesNotMatch(run.delta, /没有单独成章/);
});

it('大纲改后超过章数上限：重试时写明上限；仍改不成就把没落实的意见写进交付说明', async (t) => {
  const missing = reportOutline([[2], [1], [], []]);
  const many = JSON.stringify({ title: '报告', outline: Array.from({ length: 40 }, (_, i) => ({ heading: '章' + i, focus: '回答' + i, claim: '成立' + i, doc: 1, line: 1, cards: [1], answers: [1] })) });
  const run = await runReport(t, [missing, many, many]);
  const [first, retry] = run.fake.calls.filter((c) => c.text.includes('\n原大纲 '));
  assert.match(first.text, /必须是 \d+ 到 \d+ 章；要拆章而章数已满时，先合并别的章节/);
  assert.match(retry.text, /上次输出不可用：大纲不符合要求：有 40 章，必须是 \d+ 到 \d+ 章，请合并/);
  assert.match(run.fake.calls.find((c) => c.text.includes('对照原文检查大纲'))!.text, /全文必须是 \d+ 到 \d+ 章，现在是 4 章/);
  assert.match(run.log, /沿用原大纲，这些意见没有落实：1\. .*反感点/);
  assert.match(run.delta, /- 大纲没有落实的审核意见：.*反感点/);
});

it('点名的事没有章节回答时改大纲；输出不可用重试一次，仍漏则写明', async (t) => {
  const missing = reportOutline([[2], [1], [], []]);
  // 第一次大纲漏了“反感点”（写在第一章不算）；修改时先给出多余的 JSON，重试后补上
  const fixed = await runReport(t, [missing, covered + '{"x":1}', covered]);
  assert.ok(fixed.steps.includes('按审核意见修改大纲（重试）'));
  assert.ok(fixed.fake.calls.some((c) => c.text.includes('没有一章直接回答：反感点') && c.text.includes('上次输出不可用')));
  assert.doesNotMatch(fixed.delta, /没有单独成章|沿用原大纲/);
  const still = await runReport(t, [missing, missing]);
  assert.match(still.delta, /提问点名的这些事没有单独成章：反感点/);
});

it('全文核对：查实的先改，复查仍在的从成稿删掉；归属问题只说明', async (t) => {
  const issue = (chapter: number, type: string) => ({ chapter, type, text: '会议只开了一个小时', evidence: '', fix: '两个多小时' });
  const run = await runReport(t, [covered], [
    JSON.stringify({ issues: [issue(2, 'unsupported'), issue(3, 'speaker')], cleared: [] }),
    JSON.stringify({ issues: [issue(2, 'unsupported'), issue(3, 'speaker')], cleared: [] }),
  ]);
  const checks = run.fake.calls.filter((c) => c.text.includes('定稿核对'));
  assert.equal(checks.length, 2);
  assert.equal(checks[0].model, 'strong');
  assert.match(checks[0].text, /第900行/, '带着资料全文');
  assert.doesNotMatch(checks[1].text, /\n第1章 结论/, '复查只看改过的章节');
  assert.doesNotMatch(run.draft.sections[1].paragraphs.join(''), /一个小时/);
  assert.match(run.draft.sections[2].paragraphs.join(''), /一个小时/);
  assert.match(run.log, /查出 2 处问题，修改了第 2、3 章并复查；改后仍站不住、已从成稿删掉：第 2 章全文没有依据「会议只开了一个小时」（问题在于：两个多小时）；没有解决，使用前请核对：第 3 章发言归属没有依据/);
  assert.match(run.delta, /- 第 3 章：发言归属没有依据「会议只开了一个小时」/);
  assert.match(run.delta, /- 全文核对：有 1 句改后仍站不住，已从成稿删掉/);
});

it('疑点引用的句子已经删掉时不再列出；句子还在、或引的本来就不是稿件时保留', () => {
  const before = '前文照旧。裁决细节——谁有权拍板——留给第 7 章。后文照旧说明。';
  const after = '前文照旧。后文照旧说明。';
  assert.ok(quotesDropped('与原文冲突：「裁决细节——谁有权拍板——留给第 7 章。」，原文是「裁决权必须显式分配」', before, after));
  assert.ok(!quotesDropped('「后文照旧说明」没有依据', before, after));
  assert.ok(!quotesDropped('原文是「裁决权必须显式分配」', before, after));
  assert.ok(!quotesDropped('谁有权拍板前后不一', before, after));
});

it('全文核对删掉的句子，交付说明里不再当疑点列出', async (t) => {
  const issue = { chapter: 2, type: 'unsupported', text: '会议只开了一个小时', evidence: '', fix: '两个多小时' };
  // 证据在资料里找不到，只当疑点留下；它引用的正是随后被删的那一句
  const vague = { chapter: 2, type: 'conflict', text: '会议只开了一个小时', evidence: '资料里没有的一句原话', fix: '' };
  const reply = JSON.stringify({ issues: [issue, vague], cleared: [] });
  const run = await runReport(t, [covered], [reply, reply]);
  assert.match(run.log, /已从成稿删掉：第 2 章全文没有依据「会议只开了一个小时」/);
  assert.doesNotMatch(run.delta, /- 第 2 章/);
});

it('全文核对没完成时如实说明，不影响交付', async (t) => {
  const run = await runReport(t, [covered], ['不是 JSON', '<!DOCTYPE html><html></html>']);
  assert.match(run.delta, /全文核对未完成，关键论断没有对照全文复查/);
  assert.equal(run.steps.filter((x) => x.startsWith('全文核对')).length, 2, '只重试一次');
});

it('全文核对答非所问时重试一次；返回 JSON 的步骤写明用户原话只是背景', async (t) => {
  const run = await runReport(t, [covered], ['<!DOCTYPE html><html></html>', JSON.stringify({ issues: [], cleared: [] })]);
  assert.ok(run.steps.includes('全文核对（重试）'));
  assert.doesNotMatch(run.delta, /全文核对未完成/);
  const check = run.fake.calls.find((c) => c.text.includes('定稿核对'))!.text;
  assert.match(check, /仅供了解，成稿由其他步骤完成[\s\S]*不要写讲稿正文或 HTML/);
  assert.doesNotMatch(run.fake.calls.find((c) => c.text.includes('只写第 2 章'))!.text, /仅供了解/);
});

it('全篇意见指向某一章的重复时，直接改那一章', async (t) => {
  const run = await runReport(t, [covered], [], '{"problems":["全篇：第3章大量复述前文，应压缩"]}');
  assert.match(run.log, /第 3 章因衔接问题重写一次/);
  assert.doesNotMatch(run.delta, /全篇结构/);
});

it('逐章审核的疑点由全文裁定：有依据的排除，没裁定的写进交付说明', async (t) => {
  const run = async (cleared: number[]) => {
    const fake = await fakeModel(t, '', [], undefined, '{"fixed":["已改"],"added":[],"remaining":["热部署没有出处"]}', undefined, [JSON.stringify({ issues: [], cleared })]);
    const events: StreamEvent[] = [];
    await runOnce(fake, { emit: (e) => events.push(e) });
    assert.match(fake.calls.find((c) => c.text.includes('定稿核对'))!.text, /\[1\] 第1章：热部署没有出处/);
    // 写作模型改完仍有疑点，换审核模型接着改剩下的
    assert.ok(fake.calls.some((c) => c.model === 'strong' && c.text.includes('审核发现以下问题：热部署没有出处')));
    return { log: logOf(events), delta: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('') };
  };
  const ok = await run([1]);
  assert.match(ok.log, /有 1 处在全文里找到了依据，已排除/);
  assert.doesNotMatch(ok.delta, /热部署/);
  assert.match((await run([])).delta, /- 第 1 章：热部署没有出处/);
});

it('找出资料里没有的数字，换算、序号、型号和提问里的数字不算', () => {
  const source = doc('数字', '2024 年营收 1,234.56 million，占比 0.305；产量 125000 件，单价 80 元。');
  const flagged = (text: string) => unsourcedNumbers(text, [source], '约 3000 字').length;
  for (const fine of ['2024 年', '营收 1234.6', '营收 12.3 亿', '占比 30.5%', '产量 12.5 万件', '分 3 步', '12. 小标题', 'Li10GeP2S12 与 LTO-20', '3000 字', '见[资料12]', '10⁻³'])
    assert.equal(flagged(fine), 0, fine);
  for (const bad of ['成本 150 USD/kWh', '投资 1–2 亿元', '良率 85%', '2028 年量产', '区间 30-45%']) assert.ok(flagged(bad) > 0, bad);
  assert.equal(unsourcedNumbers('2028 年', []).length, 0, '没有资料时不核对');
  // 读取时刻的秒数带小数，碰巧相同时不能替编造的数字作证；照抄整个时间仍算有出处
  const stamped = { ...source, fullText: '读取于 2026-12-25T22:27:43.728Z，共 12 单' };
  assert.equal(unsourcedNumbers('拖期率 43.7%', [stamped]).length, 1);
  assert.equal(unsourcedNumbers('读取于 2026-12-25T22:27:43.728Z', [stamped]).length, 0);
});

it('短附件：要点提取、两道审核都执行，审核看到资料全文和找不到出处的数字，交付时写明', async (t) => {
  const { endpoint, calls } = await fakeModel(t, '', [], undefined, undefined, { body: '良率为 87%。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' });
  const match = matchSourceWriting({ prompt, docs: [short], tables: 0 })!;
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong') };
  let said = '';
  const events: StreamEvent[] = [];
  await writeChapters({ plan: match.plan, prompt, docs: [short], settings, context: '', stages: stagesFromDag(match.dag, settings, endpoint('light')),
    emit: (e) => { events.push(e); if (e.type === 'text_delta') said += e.delta; }, record: () => {}, remaining: () => 1e6 });
  const asked = (part: string) => calls.filter((c) => c.text.includes(part));
  assert.equal(asked('通读下面这一段原文').length, 1);
  assert.equal(asked('通读以上全文').length, 0, '只有一段时不重复通读');
  assert.match(asked('对照原文检查大纲')[0].text, /资料全文/);
  assert.match(asked('对照原文检查这一章')[0].text, /是资料全文：/);
  // 审核模型对第 2 章没提意见，代码查到的数字照样要求修改
  const second = asked('审核发现以下问题').filter((c) => c.text.includes('只写第 2 章'));
  assert.match(second[0].text, /这些数字在资料里找不到[\s\S]*87%/);
  // 复审模型说通过，但代码查到数字还在：换审核模型再改
  assert.deepEqual(second.map((c) => c.model), ['light', 'strong']);
  assert.match(said, /部分数字在附件里找不到出处/);
  assert.match(logOf(events), /仍有 1 处数字没有出处/);
  assert.doesNotMatch(logOf(events), /复审通过，仍有/, '数字还在就不说通过');
  assert.match(said, /处数字在资料里没有找到[\s\S]*87%/);
});

it('原文在图里时按名称逐项核对：同处出现才算证据，只用来改稿，不用来删句', () => {
  const box = (x: string) => '<rect rx="6"/><text x="1" fill="#64748b">' + x + '</text>';
  const source = doc('带图的资料', '架构分四个模块。\n```svg\n<svg>' + ['快速思考系统', '深度思考系统', '元认知与表达控制系统', '语言与行动输出系统'].map(box).join('') + '</svg>\n```\n' + '无关内容。'.repeat(400) + '表达生成单元');
  const claim = '四个模块是信息输入与理解、深度推理、元认知与表达控制、表达生成。';
  const parse = (x: object) => parseFacts({ issues: [{ chapter: 1, type: 'conflict', text: claim, evidence: '', fix: '', ...x }] }, [sec(claim)], [source], 0);
  const names = '快速思考系统、深度思考系统、元认知与表达控制系统、语言与行动输出系统';
  const found = parse({ evidence: names }).issues[0];
  assert.deepEqual([found.evidence, found.listed, mustRemove(found)], [names, true, false]);
  assert.match(factProblem(found), /原文列出的是「快速思考系统、/);
  // 实际发生过的写法：证据空着，名称只写在改法里
  assert.equal(parse({ fix: '模块清单改为' + names + '；「外部信息持续输入」是图的输入节点' }).issues[0].evidence, names);
  for (const bad of ['快速思考系统、深度思考系统、情绪管理系统', '快速思考系统、深度思考系统', '快速思考系统、深度思考系统、表达生成单元'])
    assert.deepEqual([parse({ fix: bad }).issues.length, parse({ fix: bad }).unproven.length], [0, 1], bad);
});

it('删句后的修补：只改删过句子的章节，不许补新内容或把删掉的写回来', () => {
  const dropped = [{ chapter: 0, text: '其中被展开的是第三种和第四种架构。' }];
  const old = '第三、四种思路在一个场景里最好理解：先回应再深入。';
  const mend = (edit: object, body = [old, '也可能「边想边说」，共 3 步。']) => {
    const s = [sec(...body), sec(old)];
    return [applyMends({ edits: [{ n: 1, old, new: '这种快慢并行的思路在一个场景里最好理解：先回应再深入。', ...edit }] }, s, dropped), s[0].paragraphs[0], s[1].paragraphs[0]];
  };
  assert.deepEqual(mend({}), [1, '这种快慢并行的思路在一个场景里最好理解：先回应再深入。', old]);
  assert.equal(mend({ n: 2 })[0], 0, '没删过句子的章节不动');
  assert.equal(mend({}, [old, old])[0], 0, '出现两次时分不清改哪处');
  for (const bad of ['第五种思路在一个场景里最好理解：先回应再深入。', '这 7 种思路在一个场景里最好理解：先回应再深入。', '有人说「先回应」，这种思路最好理解。', '其中被展开的是第三种和第四种架构。先回应再深入。'])
    assert.equal(mend({ new: bad })[0], 0, bad);
  const second = '也可能「边想边说」，共 3 步。';
  assert.equal(mend({ old: second, new: '也就是「边想边说」，共 3 步。' })[0], 0, '丢了限定');
  assert.equal(mend({ old: second, new: '也可能边想边说，共 3 步。' })[0], 0, '改动引文');
});

it('写作备注从正文去掉，普通括号和代码块不动', () => {
  assert.deepEqual(stripNotes('提出新的追问。（以下引用原文未标注说话人，据上下文推断为提问者。）他的原话是'), {
    text: '提出新的追问。他的原话是', notes: ['以下引用原文未标注说话人，据上下文推断为提问者'],
  });
  for (const same of ['保留原文（含录音）即可', '元认知（Metacognition）由学者提出', '```\n（原文未标注说话人）\n```'])
    assert.deepEqual(stripNotes(same), { text: same, notes: [] });
});

it('没核实到证据的意见在复查时再要一次证据；查实后先改稿，还在的才删，删后修补并去掉写作备注', async (t) => {
  const issue = { chapter: 2, type: 'conflict', text: '会议只开了一个小时', evidence: '资料里没有的一句原话', fix: '两个多小时' };
  const fake = await fakeModel(t, '', [covered], undefined, undefined, {
    body: '会议只开了一个小时。\n\n这个时长说明准备充分，安排合理。（原文未标注说话人，据上下文推断）\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}',
    edits: '{"edits":[{"n":2,"old":"这个时长说明准备充分，安排合理。","new":"会前准备充分，安排合理。"}]}',
  }, [JSON.stringify({ issues: [issue], cleared: [] }), JSON.stringify({ issues: [{ ...issue, evidence: '评审和生成共享同一套偏好' }], cleared: [] })]);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, plan: matchSourceWriting({ prompt: reportPrompt, docs: [long], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  const checks = fake.calls.filter((c) => c.text.includes('定稿核对'));
  assert.equal(checks.length, 2, '没有查实的问题也要复查一次');
  assert.match(checks[1].text, /\[1\] 第2章：「会议只开了一个小时」，审核认为应改为：两个多小时/);
  assert.ok(fake.calls.some((c) => c.text.includes('当前稿件') && c.text.includes('与原文冲突：「会议只开了一个小时」')), '先改稿');
  const text = JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[1].paragraphs.join('');
  assert.doesNotMatch(text, /一个小时|这个时长|未标注/);
  assert.match(text, /会前准备充分/);
  const log = logOf(events);
  assert.match(log, /查出 1 处问题，复查时又查实并修改了第 2 章；改后仍站不住、已从成稿删掉/);
  assert.match(log, /修补了 1 处删句后断开的上下文/);
  assert.match(delta, /第 1 章.*写作备注已从正文去掉，归属请核对：原文未标注说话人/);
  assert.doesNotMatch(delta, /审核认为应改为/, '已经处理的疑点不再列出');
});

it('待核对清单：按章归并、去重、截短，章节在前', () => {
  const at = (where: string, text: string) => ({ where, text });
  assert.deepEqual(concernLines([
    at('审核', '全文核对未完成。'), at('第 10 章', '乙'), at('第 2 章', '「电导率仍低于液态电解质」与资料不符'),
    at('第 2 章', '仍未改：「电导率仍低于液态电解质」'), at('第 2 章', '二'), at('第 2 章', '三'), at('第 2 章', '四'), at('第 1 章', ' '),
  ]), ['第 2 章（4 处）：「电导率仍低于液态电解质」与资料不符；二；三；另有 1 处', '第 10 章：乙', '审核：全文核对未完成']);
  assert.ok(concernLines([at('第 1 章', '长'.repeat(300))])[0].length < 100);
});

it('原文只说有几种、没列名单时，稿件自拟的名单由代码查实并注明，原文列出过的不误报', () => {
  const claim = '储能有四种技术思路——抽水蓄能、压缩空气、飞轮（短时高频）、液流电池——但不分先后。';
  const fix = '资料仅说「四种技术思路」而未展开名单，名单为稿件自拟';
  const parse = (source: string, x: object = {}, text = claim) =>
    parseFacts({ issues: [{ chapter: 1, type: 'conflict', text, evidence: '', fix, ...x }] }, [sec(text)], [doc('储能', source)], 0);
  const bare = '储能可以归纳为四种技术思路，不必分先后。其中飞轮适合短时高频。';
  for (const type of ['conflict', 'inconsistent', 'unsupported']) {
    const found = parse(bare, { type }).issues[0];
    assert.deepEqual([found.type, found.coined?.head, mustRemove(found)], ['unsupported', '四种技术思路', false], type);
  }
  const s = sec(claim);
  const { coined } = parse(bare).issues[0];
  assert.equal(markCoined(s, coined!), true);
  assert.match(s.paragraphs[0], /液流电池（名单为本文归纳）——但不分先后/);
  markCoined(s, coined!);
  assert.equal(s.paragraphs[0].split('本文归纳').length, 2, '不重复注明');
  // 原文逐项展开过、原文没有这个总说、审核没说缺名单、稿件已注明：都不按自拟名单处理
  const listed = '四种技术思路如下。\n一、抽水蓄能：成熟。\n二、压缩空气：看地质。\n三、飞轮：短时。\n四、液流电池：长时。';
  assert.equal(parse(listed).issues.length, 0);
  assert.equal(parse('储能方式很多，飞轮适合短时高频。').issues.length, 0);
  assert.equal(parse(bare, { fix: '次序应当调整' }).issues.length, 0);
  assert.equal(parse(bare, {}, '本文归纳为四种技术思路：抽水蓄能、压缩空气、飞轮、液流电池。').issues.length, 0);
});

it('自拟名单改后还在的由代码注明，交付说明写清楚，说同一件事的疑点不再列', async (t) => {
  const text = '评审有三种做法：逐条打分、整体排序、交叉复核。';
  const issue = { chapter: 2, type: 'conflict', text, evidence: '', fix: '资料没有列出三种做法是哪些' };
  const source = { ...long, fullText: long.fullText + '\n评审有三种做法，团队还没有选定。' };
  const reply = JSON.stringify({ issues: [issue], cleared: [] });
  const fake = await fakeModel(t, '', [covered], undefined, undefined, { body: text + '\n\n第二段。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' }, [reply, reply]);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, docs: [source], plan: matchSourceWriting({ prompt: reportPrompt, docs: [source], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.ok(fake.calls.some((c) => c.text.includes('当前稿件') && c.text.includes('名单没有依据：')), '先改稿');
  assert.match(JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[1].paragraphs.join(''), /交叉复核（名单为本文归纳）。/);
  assert.match(delta, /原文没有列出「三种做法」是哪些，名单已注明为本文归纳/);
  assert.match(logOf(events), /原文没有的名单已注明为本文归纳：第 2 章「三种做法」/);
  assert.doesNotMatch(delta, /审核认为应改为/);
});

it('原文存疑：原句、合计和名单都由代码核实，模型的猜测只写建议核对', () => {
  const source = doc('报告.md', ['本季投诉共 100 件。', '质量 50 件，物流 30 件，服务 30 件。', '占比为 33.3%、33.3%、33.3%，合计 100%。', '## 五种处理方式', '共有三个阶段：受理、调查、回访。', '试点从 3 月开始。', '试点于 5 月启动。', '水在 50 度沸腾。'].join('\n'));
  const parse = (...doubts: object[]) => parseSourceDoubts({ doubts }, [source]);
  const sum = parse({ type: 'sum', quotes: ['本季投诉共 100 件', '质量 50 件，物流 30 件，服务 30 件'], total: 100, parts: [50, 30, 30], issue: '' });
  assert.equal(sum[0].issue, '50 + 30 + 30 = 110，原文写 100');
  // 四舍五入的尾差、原句里没有的数字都不算
  assert.equal(parse({ type: 'sum', quotes: ['占比为 33.3%、33.3%、33.3%，合计 100%'], total: 100, parts: [33.3, 33.3, 33.3] }).length, 0);
  assert.equal(parse({ type: 'sum', quotes: ['本季投诉共 100 件'], total: 100, parts: [50, 30] }).length, 0);
  // 模型只列出总数和分项，由代码重算
  const listed = (quote: string, total: number, parts: number[]) => parseSourceDoubts({ doubts: [], totals: [{ quote, total, parts }] }, [doc('月报', '退货共 1200 件，其中破损 500 件、错发 400 件、其他 200 件。\n入库共 30 件，其中 A 类 10 件、其他 20 件。')]);
  assert.equal(listed('退货共 1200 件，其中破损 500 件、错发 400 件、其他 200 件', 1200, [500, 400, 200])[0].issue, '500 + 400 + 200 = 1100，原文写 1200');
  assert.equal(listed('入库共 30 件，其中 A 类 10 件、其他 20 件', 30, [10, 20]).length, 0);
  const count = (quote: string, items: string[], listed = false) => parseSourceDoubts({ doubts: [], counts: [{ quote, n: 5, items, listed }] }, [source]);
  assert.match(count('五种处理方式', [])[0].issue, /没有找到各项的名称/);
  assert.equal(count('五种处理方式', [], true).length, 0, '模型说列全了的不报');
  // 名单在紧跟的图或列表里，模型却没看出来
  for (const after of ['```svg\n<svg>' + '<text>某模块</text>'.repeat(4) + '</svg>\n```', '- 甲\n- 乙\n- 丙\n- 丁'])
    assert.equal(parseSourceDoubts({ doubts: [], counts: [{ quote: '系统分为四个模块', items: [], listed: false }] }, [doc('图', '系统分为四个模块。\n' + after)]).length, 0);
  assert.equal(count('共有三个阶段：受理、调查、回访。', ['受理', '调查', '回访']).length, 0, '点数够了就不算缺');
  assert.equal(parse({ type: 'conflict', quotes: ['试点从 3 月开始', '试点于 6 月启动'], issue: '时间不同' }).length, 0, '第二句原文里没有');
  const all = parse(
    { type: 'suspect', quotes: ['水在 50 度沸腾'], issue: '与常识中的沸点相差较大' },
    { type: 'conflict', quotes: ['试点从 3 月开始', '试点于 5 月启动'], issue: '启动时间不同' });
  assert.deepEqual(all.map((x) => [x.type, x.line]), [['conflict', 6], ['suspect', 8]], '能由资料证明的在前');
  const notes = doubtNotes(all, [source]);
  assert.equal(notes[0], '原文存疑（两处说法不同）：第 6 行「试点从 3 月开始」与「试点于 5 月启动」，启动时间不同');
  assert.match(notes[1], /建议核对，仅为模型判断，未查证/);
  assert.match(doubtCautions(all), /不要自行改正/);
  assert.equal(doubtCautions([]), '');
  assert.throws(() => parseSourceDoubts({}, [source]));
});

it('原文存疑处告诉用户，也提醒写作和审核照原文写；检查失败时写明', async (t) => {
  const doubt = JSON.stringify({ doubts: [], counts: [{ quote: '评审有五种做法', n: 5, items: [], listed: false }] });
  const source = { ...long, fullText: long.fullText + '\n评审有五种做法。' };
  for (const [reply, expected] of [[doubt, /原文存疑（名单缺失）：第 \d+ 行「评审有五种做法」，资料里没有找到各项的名称/], ['答非所问', /原文存疑检查未完成/]] as const) {
    const fake = await fakeModel(t, '', [covered], undefined, undefined, undefined, [], [], reply);
    const events: StreamEvent[] = [];
    await runOnce(fake, { prompt: reportPrompt, docs: [source], plan: matchSourceWriting({ prompt: reportPrompt, docs: [source], tables: 0 })!.plan, emit: (e) => events.push(e) });
    assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), expected);
    if (reply !== doubt) continue;
    for (const key of ['只列大纲', '只写第 1 章', '对照原文检查这一章'])
      assert.match(fake.calls.find((c) => c.text.includes(key))!.text, /资料自身的存疑处[\s\S]*评审有五种做法/, key);
  }
});

it('章名与正文总说的数量不同才报，讲别的事的数量不报', () => {
  const body = '现有研究可以列举为六项：甲、乙、丙。\n第五项较早，第六项最新。这六项研究各有侧重。';
  assert.deepEqual(headingCountProblems('五种思考与表达架构', body), ['章名「五种思考与表达架构」写的是 5，正文总说是 6']);
  assert.deepEqual(headingCountProblems('六种误差', body), []);
  assert.deepEqual(headingCountProblems('五种思考与表达架构', body + '五种架构如下。'), []);
  assert.deepEqual(headingCountProblems('三个世界与六种误差', '三个世界、六种误差。原因可以归为五类：甲。这五类都常见。'), []);
  assert.deepEqual(headingCountProblems('五种架构', '另有两个限制。'), []);
});

it('复审失败时重试一次；全文核对之后的返工仍无法复审就退回修改前的稿子', async (t) => {
  // 第 1 章审核有意见：复审两次都失败，但后面还有全文核对，照旧采用修改稿
  const issue = { chapter: 2, type: 'conflict', text: '会议只开了一个小时', evidence: '资料里没有的一句原话', fix: '两个多小时' };
  const fake = await fakeModel(t, '', [covered], undefined, '答非所问', { body: '会议只开了一个小时。\n\n第二段。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' },
    [JSON.stringify({ issues: [issue], cleared: [] }), JSON.stringify({ issues: [{ ...issue, evidence: '评审和生成共享同一套偏好' }], cleared: [] })]);
  const events: StreamEvent[] = [];
  await runOnce(fake, { prompt: reportPrompt, plan: matchSourceWriting({ prompt: reportPrompt, docs: [long], tables: 0 })!.plan, emit: (e) => events.push(e) });
  const steps = events.flatMap((e) => (e.type === 'step' ? [e.status ?? ''] : []));
  assert.ok(steps.includes('复审第 1 章（重试）') && steps.includes('复审第 2 章（重试）'));
  assert.match(logOf(events), /第 1 章按审核意见重写一次（未复审）/);
  assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), /第 2 章.*最后一次修改未能复审，已保留修改前的稿子/);
});
