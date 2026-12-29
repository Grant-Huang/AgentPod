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
import { readingBlocks, dropLineMarks, headingCountProblems, unsourcedNumbers, unverifiedQuotes } from '../server/exec/sourceFidelity.ts';
import { assignOnce, chapterContractText, contractProblems, fitWords, lengthNote } from '../server/exec/outlineContract.ts';
import { dropRepeats, applyCuts, applyMends, applySeams, dropClaims, dropProcessTalk, processTalk, promises, quotesDropped, numberHints, seams, stripNotes, termHints } from '../server/exec/polish.ts';
import { parseRewrites, markCoined, mustRemove, parseFacts } from '../server/exec/factCheck.ts';
import { concernLines } from '../server/exec/deliveryNotes.ts';
import { doubtCautions, doubtNotes, parseSourceDoubts } from '../server/exec/sourceDoubts.ts';
import { applySentences, applySupport, correctedUnits, findEchoes, isOwnView, narrowedThesis, parseEchoes, parseSentences, parseSupport, replaceSentence, sentenceUnits, settleCorrections, wordsPerCard } from '../server/exec/grounding.ts';
import { draftSentences, groundingReply } from './grounding-fake.ts';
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
async function fakeModel(t: { after: (fn: () => void) => void }, firstChapterExtra = '', plans: string[] = [], ground: (text: string) => string | undefined = groundingReply, polish?: { body: string; seams: string; cuts: string; edits?: string }, facts: string[] = [], cards: string[] = [], sourceDoubts = '{"doubts":[]}') {
  const calls: { model: string; text: string; system: string }[] = [];
  const server = createServer(async (req, res) => {
    // 窗口探测请求：这个假服务不提供窗口信息
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const text = body.messages.at(-1).content as string;
    calls.push({ model: body.model, text, system: String(body.messages[0].content) });
    const reply = ground(text) ?? groundingReply(text) ?? (
      text.includes('"alternatives"') ? '{"audience":"研发团队","purpose":"建立共识","thesis":"评审要靠独立证据","thread":"评审案例","alternatives":[{"label":"面向业务","thesis":"先讲落地步骤"}]}'
      : text.includes('检查资料本身有没有问题') ? sourceDoubts
      : text.includes('通读以上全文') ? '{"gist":"评审需要独立证据"}'
      : text.includes('通读下面这一段原文')
        ? cards.shift() ?? JSON.stringify({ cards: [{ claim: '要用独立证据', quote: '所以要用独立证据来校验结论', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[{"type":"因果","from":1,"to":2,"note":"同源导致偏好一致"},{"type":"因果","from":1,"to":99,"note":"无出处"}]}'
      : text.includes('对照原文检查大纲') ? '{"problems":[]}'
      : text.includes('定稿核对') ? facts.shift() ?? '{"issues":[],"cleared":[]}'
      : text.includes('{"seams"') ? polish?.seams ?? '{"seams":[]}'
      : text.includes('{"edits"') ? polish?.edits ?? '{"edits":[]}'
      : text.includes('{"cuts"') ? polish?.cuts ?? '{"cuts":[]}'
      : /只列大纲|\n原大纲 /.test(text) && plans.length ? plans.shift()!
      : text.includes('只列大纲') ? '{"title":"评审偏见","outline":[{"heading":"问题","focus":"提出问题","claim":"同源评审不可信","doc":1,"line":1,"cards":[1]' + (text.includes('旧章 1') ? firstChapterExtra : '') + '},{"heading":"办法","focus":"给出办法","claim":"要靠独立证据","because":"同源评审不可信","doc":1,"line":500,"cards":[2]}]}'
      : polish ? '本章是第' + (/只写第 (\d+) 章/.exec(text)?.[1] ?? '') + '章的内容。' + polish.body + '\n\n> 结论：需要独立证据。'
      : '这一章说明第' + calls.length + '步得到的内容。\n\n> 结论：需要独立证据。');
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

it('通读、关系、大纲审核、依据核对、分章、逐句核对依次执行，不整章重写', async (t) => {
  // 第 1 章的第一句被判没有依据
  const { calls, endpoint } = await fakeModel(t, '', [], (text) => text.includes('逐句核对下面稿件')
    ? JSON.stringify({ sentences: draftSentences(text).map((x) => ({ n: x.n, kind: x.text.includes('编的一句') ? 'none' : 'fact', quote: '评审和生成共享同一套偏好' })) })
    : text.includes('只写第 1 章') ? '编的一句话。这一章说明得到的内容。\n\n> 结论：需要独立证据。' : undefined);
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
  const order = ['全文通读', '通读资料 1/', '补提要点', '查找最终说法', '提取必讲清单', '建立逻辑关系', '检查原文存疑处', '确定讲述主线', '规划创作大纲', '审核大纲', '核对大纲依据', '撰写第 1 章', '撰写第 2 章', '核对第 1 章依据', '核对第 2 章依据', '全文核对', '缝合章间过渡'];
  let at = -1;
  for (const name of order) {
    const next = steps.findIndex((s, i) => i > at && s.startsWith(name));
    assert.ok(next > at, '缺少或顺序错误：' + name + '\n' + steps.join('\n'));
    at = next;
  }
  // 审核走强模型，其余走轻量模型
  for (const c of calls) assert.equal(c.model, /已经提取的要点：|从头到尾找出下面三类事项|必讲清单：从头到尾找出|还没有安排到任何一章|"problems"|核对大纲依据：|逐句核对下面稿件|\{"cuts"|定稿核对|交付事实核验：|检查资料本身|交付前验收：|读者验收：/.test(c.text) ? 'strong' : 'light', c.text.slice(0, 80));
  assert.equal(used.length, calls.length);
  // 大纲请求带上主线和有出处的关系，无出处的关系丢弃
  const outlineCall = calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(outlineCall, /评审需要独立证据/);
  assert.match(outlineCall, /因果/);
  assert.doesNotMatch(outlineCall, /\[99\]/);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  // 资料长时只看到部分原文：没找到依据的先当疑点，由全文核对裁定，不直接删
  assert.match(calls.find((c) => c.text.includes('定稿核对'))!.text, /\[1\] 第1章：没有找到依据：「编的一句话。」/);
  assert.match(delta, /- 第 1 章：没有找到依据：「编的一句话。」/);
  // 每章只写一次，任何审核结论都不触发整章重写
  assert.equal(calls.filter((c) => /只写第 \d 章/.test(c.text)).length, 2);
  assert.match(checkpoint, /"factsDone":true/);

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

it('上下文窗口：llama.cpp 读 meta.n_ctx，别名和 GGUF 路径都能对上，认不准就不猜', async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [
      // llama.cpp：id 与 alias 一致，meta.n_ctx 是每个 slot 的实际窗口
      { id: 'qwen4-35b-a3b', aliases: ['qwen4-35b-a3b'], meta: { n_ctx: 262144, n_ctx_train: 1048576 } },
      // llama.cpp 不给 alias 时直接把 GGUF 路径当 id
      { id: './qwen3.8-9b/Qwen3.8-9B-Q5_K_M.gguf', meta: { n_ctx: 32768, n_ctx_train: 262144 } },
      // 路径片段也含 35B 的名字：id 完全对上的优先
      { id: './qwen4-35b-a3b/other.gguf', meta: { n_ctx: 4096 } },
      // 只在 alias 里出现
      { id: 'real-model-id', aliases: ['my-alias'], meta: { n_ctx: 65536 } },
      // vLLM 风格
      { id: 'vllm-model', max_model_len: 8192 },
      // 两个条目都靠路径片段对上同一个标识，但窗口不一致 → 认不准
      { id: './shared/model-a.gguf', meta: { n_ctx: 4096 } },
      { id: './shared/model-b.gguf', meta: { n_ctx: 16384 } },
      // 只有训练窗口，没有实际窗口 → 不该被当成可用额度
      { id: 'train-only', context_length: 1048576, meta: { n_ctx_train: 1048576 } },
    ] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const probe = (modelId: string) => resolveContextWindow({ provider: 'local', modelId, baseUrl }, 'lightweight');
  // 35B：直接读到 256K
  assert.equal(await probe('qwen4-35b-a3b'), 262144);
  // 9B：id 是 GGUF 路径，靠路径片段对上，仍然读到 32K
  assert.equal(await probe('qwen3.8-9b'), 32768);
  // 别名
  assert.equal(await probe('my-alias'), 65536);
  // vLLM 仍走 max_model_len
  assert.equal(await probe('vllm-model'), 8192);
  // 同层多个候选且窗口不一致 → 不猜，返回 undefined
  assert.equal(await probe('shared'), undefined);
  // 只有训练窗口 → 不采用
  assert.equal(await probe('train-only'), undefined);
  // 认不出的标识
  assert.equal(await probe('nope'), undefined);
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
    if (text.includes('逐句核对下面稿件') && ++audits === 1) { reply = ''; finish = 'length'; }
    else if (groundingReply(text)) reply = groundingReply(text)!;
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
  const audit = calls.filter((c) => c.text.includes('逐句核对下面稿件'));
  assert.ok(audit[0].max >= 8_000, '开思考时应放大输出上限：' + audit[0].max);
  assert.ok(events.some((e) => e.type === 'step' && e.status === '核对第 1 章依据（降低思考）'));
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

    if (/"problems"|核对大纲依据：|逐句核对下面稿件/.test(text)) {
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
  assert.ok(audits <= 4, '两章各失败一次（含补查）后不再尝试：' + audits);
  assert.ok(events.some((e) => e.type === 'artifact'));
  assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''),
    limited ? /已停止后续审核（服务商限流/ : /已停止后续审核（请检查强推理模型/);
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

it('核对结果夹着未转义引号也能用；章号不重复、结论不截断', async (t) => {
  const conclusion = '结论很长'.repeat(80) + '到此为止。';
  const fake = await fakeModel(t, '', [], (text) =>
    text.includes('逐句核对下面稿件') && text.includes('必然如此')
      ? '{"sentences":[{"n":1,"quote":"评审和生成共享同一套偏好","kind":"wrong","new":"评审"可能"如此。"},{"n":2,"quote":"评审和生成共享同一套偏好","kind":"fact","new":""},{"n":3,"quote":"评审和生成共享同一套偏好","kind":"fact"}]}'
    : text.includes('只列大纲') ? '{"title":"评审","outline":[{"heading":"第一章 问题","focus":"提出问题","doc":1,"line":1,"cards":[1]},{"heading":"2. 办法","focus":"给出办法","doc":1,"line":500,"cards":[2]}]}'
    : text.includes('只写第') ? (text.includes('只写第 1 章') ? '评审必然如此。后一句照旧。' : '第二章的正文。') + '\n\n> 结论：' + conclusion : undefined);
  let checkpoint = '';
  await runOnce(fake, { save: (x) => (checkpoint = x) });
  const draft = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
  assert.equal(draft.sections[0].paragraphs[0], '评审"可能"如此。后一句照旧。');
  assert.deepEqual(draft.outline.map((c: { heading: string }) => c.heading), ['问题', '办法']);
  assert.equal(draft.sections[0].takeaway, conclusion);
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
  const review = shared.find((c) => c.text.includes('逐句核对下面稿件'))!.text;
  assert.ok(review.indexOf('原文段落') < review.indexOf('待核对的稿件'));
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
    const fake = await fakeModel(t, '', [barePlan], undefined, undefined, [], cards);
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
  assert.equal(calls.filter((c) => c.text.includes('只写第 1 章')).length, 2);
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
  // 写作时标的依据行号不进成稿；普通花括号不动
  assert.deepEqual(markdownChapter('甲 {L5}。乙{资料2 L5-7，L21}。{x}\n\n> 结论：丙{L3, L4}。').paragraphs, ['甲。乙。{x}']);
  assert.deepEqual(markdownChapter('**第一章 现状如何？**\n\n正文。').paragraphs, ['正文。']);
  assert.deepEqual(markdownChapter('提升密度 {L3}更关键的是隔膜{L3}和阴极。').paragraphs, ['提升密度。更关键的是隔膜和阴极。']);
  // 章末的代码块保留收尾围栏；没有收尾的围栏按普通文字处理
  assert.equal(renderBlock(markdownChapter('正文\n\n```yaml\na: 1\n```').paragraphs[1]), '<pre>a: 1</pre>');
  assert.ok(!renderBlock('```yaml\na: 1').includes('<pre>'));
});

it('修正关系和本章要点同时交给写作与逐句核对', async (t) => {
  const fake = await fakeModel(t);
  // 第 2 章的要点修正了第 1 章的要点
  const draft = 'chapters-v1\n' + JSON.stringify({
    gist: '主线', readDone: readingBlocks([long]).length, relations: ['[2](L500) 修正 [1](L1) 换了分层'],
    cards: [
      { id: 1, doc: 1, line: 1, claim: '早期分层', quote: '所以要用独立证据来校验结论', caveat: '' },
      { id: 2, doc: 1, line: 500, claim: '最终分层', quote: '所以要用独立证据来校验结论', caveat: '' },
    ],
  });
  await runOnce(fake, { draft });
  const write = fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text;
  const review = fake.calls.find((c) => c.text.includes('逐句核对下面稿件'))!.text;
  for (const text of [write, review]) {
    assert.match(text, /以 L500「最终分层」为准，取代 L1「早期分层」/);
    assert.match(text, /本章要点与原文引文\n- L1 早期分层/);
    // 修正方不属于本章，也要给出它的原文
    assert.match(text, /\nL500 第500行/);
  }
});

it('修正方在原文里更靠前的关系是说反了，不采用；修正方又被最终说法取代的也不采用', async (t) => {
  // 真实出现过：模型让第 921 行去“修正”第 1153 行，写作和核对都把中间说法当成了最终口径
  const cards = [{ id: 1, doc: 1, line: 1, claim: '早说法', quote: long.fullText.split('\n')[0], caveat: '' }, { id: 2, doc: 1, line: 9, claim: '晚说法', quote: long.fullText.split('\n')[8], caveat: '' }];
  const relate = async (relations: object[]) => {
    const fake = await fakeModel(t, '', [], (text) => text.includes('找出要点之间的关系') ? JSON.stringify({ relations }) : undefined);
    let checkpoint = '';
    // 换一份资料名，避免取到缓存的通读成果
    await runOnce(fake, { docs: [{ ...long, docId: 'd_rel' + relations.length + JSON.stringify(relations).length, fullText: long.fullText + '\n' + JSON.stringify(relations) }],
      draft: 'chapters-v1\n' + JSON.stringify({ gist: '主线', readDone: readingBlocks([long]).length, cards }), save: (x) => (checkpoint = x) });
    return JSON.parse(checkpoint.slice('chapters-v1\n'.length)).relations as string[];
  };
  assert.deepEqual(await relate([{ type: '修正', from: 1, to: 2, note: '说反' }, { type: '因果', from: 1, to: 2, note: '照留' }]), ['[1](L1) 因果 [2](L9) 照留']);
  assert.deepEqual(await relate([{ type: '修正', from: 2, to: 1, note: '改口' }]), ['[2](L9) 修正 [1](L1) 改口']);

  const fake = await fakeModel(t);
  const old = long.fullText.split('\n')[8];
  await runOnce(fake, { draft: 'chapters-v1\n' + JSON.stringify({
    gist: '主线', readDone: readingBlocks([long]).length, cards, relations: ['[2](L9) 修正 [1](L1) 改口'],
    settled: [{ subject: '口径', final: '第三种说法', quote: '最后一句', doc: 1, line: 20, older: [old], stale: [2] }],
  }) });
  assert.doesNotMatch(fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text, /以 L9「晚说法」为准/);
});

it('写作过程的话不进正文：改写里带的按没找到依据处理，稿件自己写的定稿前清理', () => {
  const source = doc('d_p', '班车路线下个月再定，旧站牌要拆掉');
  const section = { paragraphs: ['班车路线待定。旧站牌怎么处理，给出的段落里未提及。行政给出的依据是乘车人数下降。'], takeaway: '' };
  const units = sentenceUnits(section);
  const quote = '班车路线下个月再定';
  const verdicts = parseSentences({ sentences: [
    { n: 1, kind: 'wrong', quote, new: '班车路线在给出的段落里没有说明。' }, { n: 2, kind: 'fact', quote }, { n: 3, kind: 'fact', quote },
  ] }, units, [source]);
  assert.deepEqual(verdicts[0], { n: 1, kind: 'none', next: '' });
  const out = applySentences(section, units, verdicts, [source], '', { whole: false, strict: true });
  assert.equal(dropProcessTalk(out.section, [source.fullText]).length, 1);
  assert.deepEqual(out.section.paragraphs, ['班车路线待定。行政给出的依据是乘车人数下降。']);
  assert.match(out.doubts[0], /班车路线待定/, '留给全文核对');
  assert.equal(replaceSentence({ paragraphs: ['班车路线待定。'], takeaway: '' }, '班车路线待定。', '所给段落没有提到班车路线。'), false);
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

const sec = (...paragraphs: string[]) => ({ paragraphs, takeaway: '结论' });
it('用词和数量线索：旧称、各章数量不一致', () => {
  const sections = [sec('共有十二类痕迹，按知识沉淀来分。'), sec('前面说的十类痕迹。旧说法叫记忆层。')];
  assert.deepEqual(termHints([{ use: '记录层', avoid: '记忆层、记录' }], sections), ['第 2 章出现「记忆层」，约定用「记录层」']);
  assert.deepEqual(termHints([{ use: '固态电池', avoid: 'SSB' }], [sec('固态电池（SSB）用固体电解质。')]), []);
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
  const fake = await fakeModel(t, '', [], undefined, {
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
const reportOutline = (answers: number[][], third = '反感点') => JSON.stringify({ title: '报告', outline: ['结论', '目标', third, '行动'].map((heading, i) => ({
  heading, focus: heading, claim: heading + '成立', doc: 1, line: 1, cards: [i + 1], answers: answers[i], handoff: '悬念', thread: '案例' })) });
const runReport = async (t: Parameters<typeof fakeModel>[0], plans: string[], facts: string[] = [], ground?: (text: string) => string | undefined) => {
  const fake = await fakeModel(t, '', plans, ground, { body: '会议只开了一个小时。\n\n' + '逐项核对原文里的依据。'.repeat(20) + '第二段讲清依据。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[{"n":2,"text":"第二段讲清依据。"}]}' }, facts);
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

it('报告结论先行：不要承接和过渡，第一章最后写；没写字数时短稿也精简', async (t) => {
  const run = await runReport(t, [covered]);
  const plan = run.fake.calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(plan, /结论先行、分项展开、行动收尾/);
  assert.match(plan, /提问点名要写这些事：1 目标；2 反感点/);
  assert.match(plan, /共提取出 \d+ 条要点，建议全文约/);
  const first = run.fake.calls.filter((c) => c.text.includes('只写第 1 章'));
  assert.equal(first.length, 1, '只写一次');
  assert.match(first[0].text, /这是一页结论/);
  // 其余各章写完并核对过才写第一章，依据是它们的定稿结论
  assert.match(first[0].text, /其余各章已定稿，本章只概括它们[^\n]*\n第2章 目标：需要独立证据/);
  assert.ok(run.steps.findIndex((s) => s.startsWith('核对第 4 章')) < run.steps.findIndex((s) => s.startsWith('撰写第 1 章')));
  const second = run.fake.calls.find((c) => c.text.includes('只写第 2 章'))!.text;
  assert.match(second, /本章直接回答提问点名的：目标\n/);
  assert.doesNotMatch(second, /结尾引出|贯穿案例推进/);
  assert.doesNotMatch(run.steps.join(), /缝合章间过渡/);
  assert.ok(run.steps.indexOf('全文核对') < run.steps.findIndex((s) => s === '精简重复与空话'));
  assert.match(run.log, /删去 1 句重复或空话/, '没写字数时，不拿默认篇幅挡住精简');
  assert.doesNotMatch(run.delta, /没有单独成章/);
});

it('大纲改后超过章数上限：重试时写明上限；仍改不成就把没落实的意见写进交付说明', async (t) => {
  const missing = reportOutline([[2], [1], [], []], '现场情况');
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
  const missing = reportOutline([[2], [1], [], []], '现场情况');
  // 第一次大纲漏了“反感点”（写在第一章不算）；修改时先给出多余的 JSON，重试后补上
  const fixed = await runReport(t, [missing, covered + '{"x":1}', covered]);
  assert.ok(fixed.steps.includes('按审核意见修改大纲（重试）'));
  assert.ok(fixed.fake.calls.some((c) => c.text.includes('没有一章直接回答：反感点') && c.text.includes('上次输出不可用')));
  assert.doesNotMatch(fixed.delta, /没有单独成章|沿用原大纲/);
  const still = await runReport(t, [missing, missing]);
  assert.match(still.delta, /提问点名的这些事没有单独成章：反感点/);
  // 章名已写着这件事、只是漏填 answers 的，不误报；“反感点”和“反感与顾虑”算同一件事
  for (const heading of ['反感点', '反感与顾虑'])
    assert.doesNotMatch((await runReport(t, [reportOutline([[], [], [], []], heading)])).delta, /没有单独成章/);
});

it('全文核对：只换有问题的那一句；没有改法的删掉，归属问题只说明', async (t) => {
  const issue = (chapter: number, type: string, next = '') => ({ chapter, type, text: '会议只开了一个小时', evidence: '评审和生成共享同一套偏好', fix: '两个多小时', new: next });
  const run = await runReport(t, [covered], [
    JSON.stringify({ issues: [issue(2, 'unsupported'), issue(3, 'speaker'), issue(4, 'conflict', '会议开了多久没有记录。')], cleared: [] }),
  ]);
  const checks = run.fake.calls.filter((c) => c.text.includes('定稿核对'));
  assert.equal(checks.length, 1, '只核对一次');
  assert.equal(checks[0].model, 'strong');
  assert.match(checks[0].text, /第900行/, '带着资料全文');
  const text = (i: number) => run.draft.sections[i].paragraphs.join('');
  assert.doesNotMatch(text(1), /一个小时/);
  assert.match(text(2), /一个小时/);
  assert.match(text(3), /第4章的内容。会议开了多久没有记录。/, '同段的其他句子不动');
  assert.match(run.log, /查出 3 处问题；已改正：第 4 章[^；]*；已从成稿删掉：第 2 章全文没有依据「会议只开了一个小时」/);
  assert.match(run.delta, /- 第 3 章：发言归属没有依据「会议只开了一个小时」/);
  assert.ok(!run.fake.calls.some((c) => c.text.includes('当前稿件')), '不整章重写');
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

it('逐句核对的疑点由全文裁定：有依据的排除，没裁定的写进交付说明', async (t) => {
  const run = async (cleared: number[]) => {
    const fake = await fakeModel(t, '', [], (text) => text.includes('逐句核对下面稿件') && text.includes('第1章的内容')
      ? JSON.stringify({ sentences: draftSentences(text).map((x) => ({ n: x.n, kind: x.text.includes('热部署') ? 'none' : 'link' })) }) : undefined,
    { body: '热部署已经上线。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' }, [JSON.stringify({ issues: [], cleared })]);
    const events: StreamEvent[] = [];
    await runOnce(fake, { emit: (e) => events.push(e) });
    assert.match(fake.calls.find((c) => c.text.includes('定稿核对'))!.text, /\[1\] 第1章：没有找到依据：「热部署已经上线。」/);
    return { log: logOf(events), delta: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('') };
  };
  const ok = await run([1]);
  assert.match(ok.log, /有 1 处在全文里找到了依据，已排除/);
  assert.doesNotMatch(ok.delta, /热部署/);
  assert.match((await run([])).delta, /- 第 1 章：没有找到依据：「热部署已经上线。」/);
});

it('找出资料里没有的数字，换算、序号、型号和提问里的数字不算', () => {
  const source = doc('数字', '2024 年营收 1,234.56 million，占比 0.305；产量 125000 件，单价 80 元。');
  const flagged = (text: string) => unsourcedNumbers(text, [source], '约 3000 字').length;
  for (const fine of ['2024 年', '营收 1234.6', '营收 12.3 亿', '占比 30.5%', '产量 12.5 万件', '分 3 步', '12. 小标题', 'Li10GeP2S12 与 LTO-20', '3000 字', '见[资料12]'])
    assert.equal(flagged(fine), 0, fine);
  for (const bad of ['成本 150 USD/kWh', '投资 1–2 亿元', '良率 85%', '2028 年量产', '区间 30-45%', '低于 10⁻⁴ S cm⁻¹']) assert.ok(flagged(bad) > 0, bad);
  assert.equal(unsourcedNumbers('2028 年', []).length, 0, '没有资料时不核对');
  // 单位要对得上；化学式里的数字不能给编造的数量作证
  const chem = doc('化学', '电解质为 Li10GeP2S12 和 Li7Al0.5La3，2011 年容量 30kWh，占百分之二十，耗资三十万元。');
  const missing = (text: string) => unsourcedNumbers(text, [chem]).length;
  for (const bad of ['电导率 10 mS cm⁻¹', '0.5 kWh 模块', '预算 30%', '30 天', '工作 11 小时']) assert.ok(missing(bad) > 0, bad);
  for (const fine of ['30 kWh', '2011 年', '20%', '30 万元', 'Li10GeP2S12']) assert.equal(missing(fine), 0, fine);
  // 读取时刻的秒数带小数，碰巧相同时不能替编造的数字作证；照抄整个时间仍算有出处
  const stamped = { ...source, fullText: '读取于 2026-12-25T22:27:43.728Z，共 12 单' };
  assert.equal(unsourcedNumbers('拖期率 43.7%', [stamped]).length, 1);
  assert.equal(unsourcedNumbers('读取于 2026-12-25T22:27:43.728Z', [stamped]).length, 0);
});

it('短附件：核对时看到资料全文；数字没有出处的句子由代码删掉，不靠模型判断', async (t) => {
  const { endpoint, calls } = await fakeModel(t, '', [], undefined, { body: '良率为 87%。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' });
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
  assert.match(asked('逐句核对下面稿件')[0].text, /资料全文/);
  // 假模型说每句都有依据，代码查不到 87% 照样删
  assert.match(logOf(events), /第 2 章逐句核对 \d+ 句：删掉 1 句没有依据的话。删掉的是：「良率为 87%。」/);
  assert.doesNotMatch(said, /87%/);
});

it('原文在图里时按名称逐项核对：同处出现才算证据，不用来删句', () => {
  const box = (x: string) => '<rect rx="6"/><text x="1" fill="#64748b">' + x + '</text>';
  const source = doc('带图的资料', '架构分四个模块。\n```svg\n<svg>' + ['快速思考系统', '深度思考系统', '元认知与表达控制系统', '语言与行动输出系统'].map(box).join('') + '</svg>\n```\n' + '无关内容。'.repeat(400) + '表达生成单元');
  const claim = '四个模块是信息输入与理解、深度推理、元认知与表达控制、表达生成。';
  const parse = (x: object) => parseFacts({ issues: [{ chapter: 1, type: 'conflict', text: claim, evidence: '', fix: '', ...x }] }, [sec(claim)], [source], 0);
  const names = '快速思考系统、深度思考系统、元认知与表达控制系统、语言与行动输出系统';
  const found = parse({ evidence: names }).issues[0];
  assert.deepEqual([found.evidence, found.listed, mustRemove(found)], [names, true, false]);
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

it('全文核对删句后修补上下文，并去掉写作备注', async (t) => {
  const issue = { chapter: 2, type: 'conflict', text: '会议只开了一个小时', evidence: '评审和生成共享同一套偏好', fix: '两个多小时', new: '' };
  const fake = await fakeModel(t, '', [covered], undefined, {
    body: '会议只开了一个小时。\n\n这个时长说明准备充分，安排合理。（原文未标注说话人，据上下文推断）\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}',
    edits: '{"edits":[{"n":2,"old":"这个时长说明准备充分，安排合理。","new":"会前准备充分，安排合理。"}]}',
  }, [JSON.stringify({ issues: [issue], cleared: [] })]);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, plan: matchSourceWriting({ prompt: reportPrompt, docs: [long], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  const text = JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[1].paragraphs.join('');
  assert.doesNotMatch(text, /一个小时|这个时长|未标注/);
  assert.match(text, /会前准备充分/);
  assert.match(logOf(events), /修补了 1 处删改后断开、矛盾或重复的上下文/);
  assert.match(delta, /写作备注已从正文去掉，归属请核对：原文未标注说话人/);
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

it('自拟的名单由代码注明，交付说明写清楚，说同一件事的疑点不再列', async (t) => {
  const text = '评审有三种做法：逐条打分、整体排序、交叉复核。';
  const issue = { chapter: 2, type: 'conflict', text, evidence: '', fix: '资料没有列出三种做法是哪些' };
  const source = { ...long, fullText: long.fullText + '\n评审有三种做法，团队还没有选定。' };
  const reply = JSON.stringify({ issues: [issue], cleared: [] });
  const fake = await fakeModel(t, '', [covered], undefined, { body: text + '\n\n第二段。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' }, [reply, reply]);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, docs: [source], plan: matchSourceWriting({ prompt: reportPrompt, docs: [source], tables: 0 })!.plan, emit: (e) => events.push(e), save: (s) => (checkpoint = s) });
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[1].paragraphs.join(''), /交叉复核（名单为本文归纳）。/);
  assert.match(delta, /原文没有列出「三种做法」是哪些，名单已注明为本文归纳/);
  assert.match(logOf(events), /原文没有的名单已注明为本文归纳：第 2 章「三种做法」/);
  assert.doesNotMatch(delta, /审核认为应改为/);
});

it('大纲依据核对：没有依据的章节撤掉，部分有依据的收窄，至少留一章', () => {
  const item = (heading: string, extra = {}) => ({ heading, focus: heading + '？', claim: heading + '成立', cards: [1], ...extra });
  const d = { hooks: [{ text: 'a', raise: 1, close: 3 }, { text: 'b', raise: 1, close: 2 }], outline: [item('现状'), item('投资时间表', { claim: '2028 年量产' }), item('难点')] };
  const support = parseSupport({ chapters: [
    { n: 1, support: 'part', heading: '实验室现状', focus: '实验室做到哪一步？', claim: '实验室已有样品', missing: '量产数据' },
    { n: '2', support: 'none', missing: '时间表和预算' }, { n: 3, support: 'full' }] }, [0, 1, 2]);
  const bad = (x: string) => x.includes('2028');
  const { draft, gaps } = applySupport(d, support, bad);
  assert.deepEqual(draft.outline.map((c) => [c.heading, c.claim]), [['实验室现状', '实验室已有样品'], ['难点', '难点成立']]);
  assert.deepEqual(draft.hooks, [{ text: 'a', raise: 1, close: 2 }], '章号跟着变');
  assert.deepEqual(gaps, [{ topic: '现状', missing: '量产数据' }, { topic: '投资时间表', missing: '时间表和预算' }]);
  // 缺料说明给用户看，写作流程的用语换成大白话
  const inner = [{ ...support[0], missing: '分到的依据推不出预定结论' }, { ...support[1], missing: '' }];
  assert.deepEqual(applySupport(d, inner, bad).gaps.map((x) => x.missing), ['资料只够说明其中一部分', '资料没有谈到']);
  // 核对没做成时，也不带着查不到出处的数字去写
  assert.equal(applySupport(d, [], bad).draft.outline[1].claim, undefined);
  // 全都没有依据时至少留一章；沿用的旧章不动
  const none = [1, 2, 3].map((n) => ({ n, level: 'none' as const, heading: '', focus: '', claim: '', missing: '' }));
  assert.equal(applySupport(d, none, bad).draft.outline.length, 1);
  assert.equal(applySupport({ outline: [item('旧', { keep: 0 }), item('新')] }, none, bad).draft.outline[0].heading, '旧');
  assert.throws(() => parseSupport({ chapters: [{ n: 1, support: 'full' }] }, [0, 1]), /逐章/);
  assert.throws(() => parseSupport({ chapters: [{ n: 1, support: 'part' }] }, [0], true), /第 1 章没有写收窄后的内容/);
});

it('逐句核对：没有依据的删掉，说错的只换那一句，建议要标明，数字以代码为准', () => {
  const source = doc('电池', '第一行。\n2011 年发现的材料室温电导率超过液态电解质。\n目前样品仍在实验室。');
  const section = { paragraphs: ['### 现状', '样品已经量产。市场很看好。良率达到 87%。', '- 建议先做小试\n- 建议再做中试', '| 项 | 值 |\n|---|---|\n| 预算 | 60% |', '### 前景', '前景广阔。'], takeaway: '还在实验室。' };
  const units = sentenceUnits(section);
  assert.deepEqual(units.map((u) => u.text), ['样品已经量产。', '市场很看好。', '良率达到 87%。', '- 建议先做小试', '- 建议再做中试', '| 预算 | 60% |', '前景广阔。', '还在实验室。']);
  const row = (n: number, kind: string, x = {}) => ({ n, kind, quote: '', ...x });
  const verdicts = parseSentences({ sentences: [
    row(1, 'wrong', { quote: '目前样品仍在实验室', new: '目前样品仍在实验室。' }), row(2, 'none'), row(3, 'fact', { quote: '材料室温电导率超过液态电解质' }), row(4, 'advice'), row(5, 'advice'),
    row(6, 'fact', { quote: '材料室温电导率超过液态电解质' }), row(7, 'none'), row(8, 'fact', { quote: '资料里没有的一句话' })] }, units, [source]);
  assert.equal(verdicts.find((v) => v.n === 8)!.kind, 'none', '抄不出真实原文，不算有依据');
  const out = applySentences(section, units, verdicts, [source], '', { whole: true, strict: true });
  assert.deepEqual(out.section.paragraphs, ['### 现状', '目前样品仍在实验室。', '以下为本文建议：', '- 建议先做小试\n- 建议再做中试']);
  assert.deepEqual(out.removed, ['市场很看好。', '良率达到 87%。', '| 预算 | 60% |', '前景广阔。', '还在实验室。']);
  assert.deepEqual([out.replaced, out.labelled], [1, 1]);
  // 只看过部分原文时，没找到依据的先存疑，不删
  const part = applySentences(section, units, verdicts, [source], '', { whole: false, strict: true });
  assert.match(part.section.paragraphs[1], /市场很看好/);
  // 改过的句子再核对一次，仍站不住的直接删；只在原句后面补话的不算改正
  assert.deepEqual(correctedUnits(units, verdicts).map((u) => [u.n, u.text]), [[1, '目前样品仍在实验室。']]);
  const settled = settleCorrections(verdicts, [{ n: 1, kind: 'none', next: '' }], true);
  assert.equal(applySentences(section, units, settled, [source], '', { whole: true, strict: true }).removed[0], '样品已经量产。');
  assert.equal(settleCorrections(verdicts, [{ n: 1, kind: 'none', next: '' }], false)[0].next, '目前样品仍在实验室。');
  const padded = verdicts.map((v) => (v.n === 1 ? { ...v, next: '样品已经量产。仍需克服挑战。' } : v));
  assert.equal(applySentences(section, units, padded, [source], '', { whole: true, strict: true }).removed[0], '样品已经量产。');
  const view = applySentences({ paragraphs: ['落差来自工程化能力。'], takeaway: '' }, [{ ...units[0], p: 0, text: '落差来自工程化能力。', end: 10 }], [{ n: 1, kind: 'advice', next: '' }], [source], '', { whole: true, strict: true });
  assert.deepEqual(view.section.paragraphs, ['本文判断：落差来自工程化能力。']);
  // 改写后带进新数字的不采用
  const sneaky = applySentences({ paragraphs: ['样品已经量产。'], takeaway: '' }, [{ ...units[0], p: 0 }], [{ n: 1, kind: 'wrong', next: '样品 2028 年量产。' }], [source], '', { whole: true, strict: true });
  assert.deepEqual(sneaky.section.paragraphs, []);
});

it('按句替换：认不准是哪一句就不动，来源标注保留', () => {
  const make = () => ({ paragraphs: ['甲乙丙丁戊己庚辛[资料2]。后一句照旧。', '重复的一句话在这里。重复的一句话在这里。'], takeaway: '' });
  const s = make();
  assert.equal(replaceSentence(s, '甲乙丙丁戊己庚辛', '改好的一句话。'), true);
  assert.equal(s.paragraphs[0], '改好的一句话[资料2]。后一句照旧。');
  assert.equal(replaceSentence(make(), '重复的一句话在这里。', '改'), false, '出现两次');
  assert.equal(replaceSentence(make(), '甲乙', '改'), false, '只抄了半句');
  const own = { paragraphs: ['本文建议：先做小试。再看良率。', '市场前景广阔。'], takeaway: '' };
  assert.deepEqual(['再看良率。', '市场前景广阔。'].map((x) => isOwnView(own, x)), [true, false]);
  // 疑点带整句，不截短：截断处会被全文核对当成没写完
  const whole = { paragraphs: ['长'.repeat(200) + '。'], takeaway: '' };
  assert.match(applySentences(whole, sentenceUnits(whole), [], [], '', { whole: true, strict: true }).doubts[0], /长。」$/);
});

it('长资料判缺之前先查全文：找到的补进这一章再判，不误报资料不够', async (t) => {
  let round = 0;
  const fake = await fakeModel(t, '', [], (text) =>
    text.includes('资料补查：') ? JSON.stringify({ found: [{ n: 2, cards: [1, 999], quotes: [{ claim: '两者偏好相同', quote: '评审和生成共享同一套偏好' }, { claim: '编的', quote: '资料里没有的一句原文' }] }] })
    : text.includes('核对大纲依据：') && !round++ ? '{"chapters":[{"n":1,"support":"full"},{"n":2,"support":"none","missing":"没有实施步骤"}]}' : undefined);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { docs: [long], emit: (e) => events.push(e), save: (x) => (checkpoint = x) });
  const look = fake.calls.find((c) => c.text.includes('资料补查：'))!;
  assert.match(look.text, /第2章 [\s\S]*初步判断缺少：没有实施步骤[\s\S]*全部要点\n\[1\][\s\S]*第900行/);
  const saved = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
  const added = saved.cards.at(-1);
  assert.equal(added.claim, '两者偏好相同');
  assert.ok(long.fullText.split('\n')[added.line - 1].includes(added.quote), '行号指向原文');
  assert.ok(saved.outline[1].cards.includes(added.id) && !saved.outline[1].cards.includes(999));
  assert.equal(saved.outline.length, 2);
  assert.deepEqual(saved.gaps, []);
  assert.doesNotMatch(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), /资料不够/);
});

it('章末结论被删空：按留下的句子重拟并改章名；重拟不成时不留空的结论', async (t) => {
  const body = '评审和生成偏好相同。\n\n> 结论：市场一定会爆发。';
  const run = async (conclusion: string | undefined, written = body) => {
    const fake = await fakeModel(t, '', [], (text) => text.includes('重拟本章结论') ? conclusion ?? '{}'
      : text.includes('逐句核对下面稿件') ? JSON.stringify({ sentences: draftSentences(text).map((x) => ({ n: x.n, kind: x.text.includes('爆发') ? 'none' : 'fact', quote: '评审和生成共享同一套偏好' })) })
      : text.includes('只写第 1 章') ? written : undefined);
    let checkpoint = '';
    await runOnce(fake, { docs: [doc('d_mid', '评审和生成共享同一套偏好\n所以要用独立证据来校验结论')], save: (x) => (checkpoint = x) });
    const d = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
    return [d.outline[0].heading, d.sections[0].takeaway];
  };
  assert.deepEqual(await run('{"from":[1],"takeaway":"评审和生成偏好相同，不能互相证明。","heading":"偏好相同"}'), ['偏好相同', '评审和生成偏好相同，不能互相证明。']);
  // 带进资料没有的数字、或没写出自哪几句的不采用
  assert.deepEqual(await run('{"from":[1],"takeaway":"2031 年会爆发。","heading":""}'), ['问题', '']);
  assert.deepEqual(await run('{"from":[],"takeaway":"凭空一句。","heading":""}'), ['问题', '']);
  assert.deepEqual(await run(undefined), ['问题', '']);
  // 写作时就漏了结论的，同样补上；正文里的内部行号由代码去掉
  assert.deepEqual(await run('{"from":[1],"takeaway":"评审和生成偏好相同（L921）。","heading":""}', '评审和生成偏好相同。'), ['问题', '评审和生成偏好相同。']);
  // “结论”小标题底下删空后，小标题也不留
  const s = { paragraphs: ['前文照旧。', '**结论**', '市场一定会爆发。'], takeaway: '' };
  const units = sentenceUnits(s);
  assert.deepEqual(applySentences(s, units, units.map((u) => ({ n: u.n, kind: u.text.includes('爆发') ? 'none' as const : 'fact' as const, next: '' })), [short], '', { whole: true, strict: true }).section.paragraphs, ['前文照旧。']);
});

it('重拟的结论先核对：有问题重写一次，仍有问题就不写', async (t) => {
  const run = async (good: boolean) => {
    const fake = await fakeModel(t, '', [], (text) => text.includes('重拟本章结论') ? JSON.stringify({ from: [1], takeaway: text.includes('上次写的结论有问题') && good ? '两者偏好相同。' : '偏好可能只是未必相同。', heading: '' })
      : text.includes('检查重拟的结论：') ? JSON.stringify(text.includes('只是未必') ? { ok: false, problem: '读不通' } : { ok: true, problem: '' })
      : text.includes('只写第 1 章') ? '评审和生成偏好相同。' : undefined);
    let checkpoint = '';
    await runOnce(fake, { docs: [doc('d_mid', '评审和生成共享同一套偏好\n所以要用独立证据来校验结论')], save: (x) => (checkpoint = x) });
    return JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[0].takeaway;
  };
  assert.equal(await run(true), '两者偏好相同。');
  assert.equal(await run(false), '');
});

it('只错几个字的只换那几个字，不删整句；紧挨着的重复句只留一句', () => {
  const s = { paragraphs: ['模型先看首 token 的耗时，再看整体吞吐。'], takeaway: '' };
  assert.ok(replaceSentence(s, '先看首 token 的耗时', '先看首个非思考 token 的耗时'));
  assert.deepEqual(s.paragraphs, ['模型先看首个非思考 token 的耗时，再看整体吞吐。']);
  assert.deepEqual([...parseRewrites({ fixes: [{ n: 1, new: '改好了。' }, { n: 9, new: '越界' }, { n: 2, new: '' }] }, 2)], [[0, '改好了。']]);
  const twice = { paragraphs: ['慢下来是一种能力。慢下来是一种能力。', '慢下来是一种能力。', '| 慢下来是一种能力 |'], takeaway: '' };
  assert.equal(dropRepeats(twice), 2);
  assert.deepEqual(twice.paragraphs, ['慢下来是一种能力。', '| 慢下来是一种能力 |']);
});

it('提问和过渡句不列入没有依据的疑点', () => {
  const s = { paragraphs: ['为什么会这样？接下来看第二个原因。市场已经饱和。'], takeaway: '' };
  const units = sentenceUnits(s);
  const out = applySentences(s, units, units.map((u) => ({ n: u.n, kind: 'none' as const, next: '' })), [short], '', { whole: false, strict: true });
  assert.deepEqual(out.doubts, ['没有找到依据：「市场已经饱和。」']);
});

it('改正一个数量后，全文里同一处错误一并改；另一件事的相同数量不动', () => {
  const sections = [
    { paragraphs: ['上线要三到五天。培训要 3-5 天。'], takeaway: '上线需要3到5天。' },
    { paragraphs: ['上线要五到八天。'], takeaway: '' },
  ];
  const echoes = findEchoes(sections, [{ text: '上线要三到五天。', next: '上线要五到八天。' }]);
  assert.deepEqual(echoes.map((x) => [x.chapter, x.text]), [[0, '上线要三到五天。'], [0, '培训要 3-5 天。'], [0, '上线需要3到5天。']]);
  assert.deepEqual(findEchoes(sections, [{ text: '进展很快。', next: '进展较快。' }]), [], '没有改数量的不查');
  const judged = parseEchoes({ edits: [{ n: 1, same: true, new: '上线要五到八天。' }, { n: 2, same: false }, { n: 3, same: true, new: '上线还是 3-5 天。' }] }, echoes, () => false);
  assert.deepEqual([...judged], [[0, '上线要五到八天。'], [2, '']], '没改掉错误数量的不采用');
  assert.throws(() => parseEchoes({ edits: [{ n: 1, same: true }] }, echoes, () => false), /逐句/);
  assert.equal(narrowedThesis('中心论点在资料支撑范围内，无需收窄。'), '');
  assert.equal(narrowedThesis('评审要看证据'), '评审要看证据');
});

it('全文核对改正数量后，别章同样的错误也改掉', async (t) => {
  const source = { ...long, fullText: long.fullText + '\n会上定的是上线要五到八天。' };
  const fact = JSON.stringify({ issues: [{ chapter: 2, type: 'conflict', text: '上线要三到五天。', evidence: '会上定的是上线要五到八天', fix: '五到八天', new: '上线要五到八天。' }], cleared: [] });
  const fake = await fakeModel(t, '', [covered], (text) => text.includes('同错排查：')
    ? JSON.stringify({ edits: [...text.matchAll(/^\[(\d+)\]/gm)].map((m) => ({ n: Number(m[1]), same: true, new: '上线要五到八天。' })) }) : undefined,
  { body: '上线要三到五天。\n\n第二段讲清依据。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' }, [fact]);
  let checkpoint = '';
  await runOnce(fake, { prompt: reportPrompt, docs: [source], plan: matchSourceWriting({ prompt: reportPrompt, docs: [source], tables: 0 })!.plan, save: (s) => (checkpoint = s) });
  const body = JSON.stringify(JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections);
  assert.doesNotMatch(body, /三到五天/);
  assert.equal(body.match(/五到八天/g)!.length, 4);
});

it('精简不删分项的引出句；修补断点时只删以指代开头的句子', () => {
  const make = () => [{ paragraphs: ['首段。', '问题分三类。第三类是口径不一致。各部门说法不同。', '这是会上提出的目标。其余照旧。', '尾段。'], takeaway: '' }];
  assert.equal(applyCuts({ cuts: [{ n: 1, text: '第三类是口径不一致。' }] }, make(), 1000, () => false).sentences, 0);
  const mend = (old: string) => { const s = make(); return [applyMends({ edits: [{ n: 1, old, new: '' }] }, s, [{ chapter: 0, text: '目标是年底上线试运行。' }]), s[0].paragraphs[2]]; };
  assert.deepEqual(mend('这是会上提出的目标。'), [1, '其余照旧。']);
  assert.deepEqual(mend('各部门说法不同。'), [0, '这是会上提出的目标。其余照旧。']);
});

it('正文里的内部行号由代码去掉，资料里本来就有的编号不动', () => {
  const source = doc('d_line', '产线 L12 停机。');
  const clean = (s: string) => dropLineMarks(s, [source]);
  assert.equal(clean('L921 的说法不作为现行口径。'), '资料里的说法不作为现行口径。');
  assert.equal(clean('口径已定（L921、L930）。依据 L45-L47 可知。'), '口径已定。依据资料可知。');
  assert.equal(clean('产线 L12 停机，型号 XL200。'), '产线 L12 停机，型号 XL200。');
  // 连写和省略写法不留下短横
  for (const mark of ['[L21]-[L25]', '[L21-25]', '[资料L21-25]', '[L5]', '（L21、L23）', '[资料2 L5-7]']) assert.equal(clean('慢是能力' + mark + '。'), '慢是能力。', mark);
  assert.deepEqual(markdownChapter('慢是能力{L21}-{L25}。\n\n##小标题\n\n正文。').paragraphs, ['慢是能力。', '### 小标题', '正文。']);
});

it('长资料反查：补提的要点动笔前分到各章，旧说法先注明再写', async (t) => {
  const source = { ...long, fullText: '试点先上 50 台终端。\n' + long.fullText + '\n终端数量最后就按 20 台来。\n夜班切换时必须有人值守，否则会丢数据。\n盘点放到明年再做。' };
  const quotes = ['夜班切换时必须有人值守', '试点先上 50 台终端', '盘点放到明年再做'];
  const fake = await fakeModel(t, '', [], (text) => {
    if (text.includes('已经提取的要点：')) return JSON.stringify({ cards: quotes.map((quote) => ({ claim: '补提：' + quote, quote, caveat: '' })) });
    if (text.includes('从头到尾找出下面三类事项')) return JSON.stringify({ settled: [{ subject: '终端数量', final: '20 台', quote: '终端数量最后就按 20 台来', older: ['试点先上 50 台终端'], scope: '', done: false }] });
    // 存疑检查把改口当成了矛盾：已有最终说法的不再列为存疑
    if (text.includes('检查资料本身')) return JSON.stringify({ doubts: [{ type: 'conflict', quotes: ['试点先上 50 台终端', '终端数量最后就按 20 台来'], issue: '数量说法不同' }] });
    if (text.includes('还没有安排到任何一章')) {
      const id = (q: string) => Number(new RegExp('\\[(\\d+)\\] 第 \\d+ 行 补提：' + q).exec(text)?.[1] ?? 0);
      return JSON.stringify({ place: [{ card: id(quotes[0]), chapter: 2 }, { card: id(quotes[2]), chapter: 0 }] });
    }
  });
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { docs: [source], emit: (e) => events.push(e), save: (x) => (checkpoint = x) });
  const d = JSON.parse(checkpoint.slice('chapters-v1\n'.length));
  assert.equal(new Set(d.cards.map((c: any) => c.id)).size, d.cards.length, '编号不重复');
  const night = d.cards.find((c: any) => c.quote === quotes[0]);
  assert.ok(d.outline[1].cards.includes(night.id));
  assert.match(fake.calls.find((c) => c.text.includes('只写第 2 章'))!.text, /本章要点能帮助回答读者问题的都要写到[\s\S]*本章要点与原文引文[\s\S]*补提：夜班切换时必须有人值守/, '写作时就拿到');
  const place = fake.calls.find((c) => c.text.includes('还没有安排到任何一章'))!;
  assert.doesNotMatch(place.text, /补提：试点先上 50 台/, '旧说法不必安排');
  assert.match(fake.calls.find((c) => c.text.includes('只列大纲'))!.text, /补提：试点先上 50 台终端（限定：旧说法，已被替换，最终是：20 台）/);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.deepEqual(d.sourceDoubts, []);
  assert.doesNotMatch(delta, /原文存疑/);
  assert.match(delta, /没有写进正文的重要内容：补提：盘点放到明年再做/);
  assert.match(logOf(events), /各章依据和目标字数：第 1 章 \d+ 条/);
  // 大纲、写作、逐句核对和全文核对都拿到同一份最终说法
  for (const mark of ['只列大纲', '只写第 1 章', '逐句核对下面稿件', '定稿核对'])
    assert.match(fake.calls.find((c) => c.text.includes(mark))!.text, /终端数量：20 台/, mark);
  const before = fake.calls.length;
  await runOnce(fake, { docs: [source], draft: checkpoint });
  assert.equal(fake.calls.length, before, '续跑不重复反查');
});

it('改过两次的说法以最后一次为准，中间说法不当定论', async (t) => {
  const source = { ...long, fullText: ['先按甲做一版。', '后来改成按乙做。', '最终定下按丙做。'].join('\n') + '\n' + long.fullText };
  const card = (claim: string) => ({ claim, quote: claim, caveat: '' });
  let first = true;
  const fake = await fakeModel(t, '', [], (text) => {
    if (text.includes('通读下面这一段原文') && first) { first = false; return JSON.stringify({ cards: ['先按甲做一版', '后来改成按乙做', '最终定下按丙做'].map(card) }); }
    if (text.includes('找出要点之间的关系')) return JSON.stringify({ relations: [{ type: '修正', from: 2, to: 1, note: '' }, { type: '修正', from: 3, to: 2, note: '' }] });
  });
  await runOnce(fake, { docs: [source] });
  const write = fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text;
  assert.match(write, /以 L3「最终定下按丙做」为准，取代 L1「先按甲做一版」/);
  assert.doesNotMatch(write, /以 L2「/);
});

it('写作过程用语由代码查出并去掉，资料原话不算', () => {
  const s = { paragraphs: ['夜班要有人值守，给出的段落里未提及人数。其余照旧。', '- 此处列全四项'], takeaway: '先小范围试点。' };
  assert.equal(dropProcessTalk(s, []).length, 2);
  assert.deepEqual(s.paragraphs, ['夜班要有人值守。其余照旧。']);
  assert.deepEqual(processTalk('合同原文没有列出附件。', ['我看原文没有列出附件']), []);
  assert.deepEqual(processTalk('这种材料未经处理，资料没有写明单价。', []), []);
});

it('“五篇逐一说明”这类许诺交给全文核对数一数', () => {
  assert.deepEqual(promises('下面把五篇论文逐一说明。第一篇讲速度。'), ['下面把五篇论文逐一说明。']);
  assert.equal(promises('原文共五篇，此处列出其中四篇。').length, 1);
  assert.equal(promises('可延伸的至少有五个方向。').length, 1);
  assert.deepEqual(promises('共有五篇论文。分别负责不同模块。看见第一次结果后再定。'), []);
  assert.equal(promises('其余三场的建议时长见各讲座末尾。').length, 1);
});

it('没用到的要点不占篇幅名额，写明“不少于”时允许讲得更细', () => {
  assert.ok(wordsPerCard([long], 80) > wordsPerCard([long], 100));
  assert.ok(wordsPerCard([long], 100, true) > wordsPerCard([long], 100));
});

it('以后再选的、紧接着说出各项的，不算名单缺失', () => {
  const miss = (text: string, quote: string) => parseSourceDoubts({ doubts: [], counts: [{ quote, n: 3, items: [], listed: false }] }, [doc('会议', text)]).length;
  assert.equal(miss('先放三个方案，到时再选。\n下一个话题。', '先放三个方案，到时再选'), 0);
  assert.equal(miss('一共三类单据。\n就是入库单、出库单、退货单。', '一共三类单据'), 0);
  assert.equal(miss('一共三类单据。\n第一是入库，第二是出库，第三是退货。', '一共三类单据'), 0);
  assert.equal(miss('一共三类单据。\n下一个话题。', '一共三类单据'), 1);
});

it('短资料不做长资料的反查', async (t) => {
  const fake = await fakeModel(t);
  await runOnce(fake, { docs: [doc('d_mid', '评审和生成共享同一套偏好\n所以要用独立证据来校验结论')] });
  assert.ok(!fake.calls.some((c) => /已经提取的要点：|从头到尾找出下面三类事项|还没有安排到任何一章/.test(c.text)));
});

it('依据不够时写短，并说明缺什么；撤掉的章节续跑时不影响校验', async (t) => {
  assert.ok(wordsPerCard([short], 2) > wordsPerCard([short], 200));
  const fake = await fakeModel(t, '', [], (text) => text.includes('核对大纲依据：')
    ? '{"chapters":[{"n":1,"support":"full"},{"n":2,"support":"none","missing":"没有实施步骤"}],"thesis":"评审要看证据"}' : undefined);
  const events: StreamEvent[] = [];
  let checkpoint = '';
  await runOnce(fake, { emit: (e) => events.push(e), save: (x) => (checkpoint = x) });
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(delta, /\*\*资料不够，没有写或只写了一部分\*\*\n- 办法：没有实施步骤\n/);
  assert.match(delta, /资料里的依据只够写这么多/);
  assert.ok(!fake.calls.some((c) => c.text.includes('只写第 2 章')));
  assert.match(fake.calls.find((c) => c.text.includes('只写第 1 章'))!.text, /评审要看证据/, '收窄后的主线交给写作');
  const before = fake.calls.length;
  await runOnce(fake, { draft: checkpoint });
  assert.equal(fake.calls.length, before);
});

it('整章都没有依据时只留核对过的要点；报告第一章没写完时不当旧章沿用', async (t) => {
  const fake = await fakeModel(t, '', [], (text) => text.includes('逐句核对下面稿件')
    ? JSON.stringify({ sentences: draftSentences(text).map(({ n }) => ({ n, kind: 'none' })) }) : undefined);
  let checkpoint = '';
  await runOnce(fake, { docs: [short], plan: matchSourceWriting({ prompt, docs: [short], tables: 0 })!.plan, save: (x) => (checkpoint = x) });
  assert.deepEqual(JSON.parse(checkpoint.slice('chapters-v1\n'.length)).sections[0].paragraphs, ['关于问题，资料里能直接用的只有：', '- 要用独立证据']);
  const half = 'chapters-v1\n' + JSON.stringify({ outline: [{ heading: '结论' }, { heading: '目标' }], reviewed: ['s1'], sections: [{ paragraphs: [], pending: true }, { paragraphs: ['正文'] }] });
  const next = JSON.parse(reusableDraft({ docs: [long], draft: half }, { docs: [long] })!.slice('chapters-v1\n'.length)).previous;
  assert.deepEqual([next.outline.length, next.outline[0].heading, next.reviewed], [1, '目标', [0]]);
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
    const fake = await fakeModel(t, '', [covered], undefined, undefined, [], [], reply);
    const events: StreamEvent[] = [];
    await runOnce(fake, { prompt: reportPrompt, docs: [source], plan: matchSourceWriting({ prompt: reportPrompt, docs: [source], tables: 0 })!.plan, emit: (e) => events.push(e) });
    assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), expected);
    if (reply !== doubt) continue;
    for (const key of ['只列大纲', '只写第 1 章', '逐句核对下面稿件', '定稿核对'])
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

it('章名与正文数量不一致：交给全文核对，改不掉的请用户核对', async (t) => {
  const plan = JSON.stringify({ title: '评审', outline: [
    { heading: '五种评审做法', focus: '有哪些做法', claim: '同源评审不可信', doc: 1, line: 1, cards: [1] },
    { heading: '办法', focus: '给出办法', claim: '要靠独立证据', because: '同源评审不可信', doc: 1, line: 500, cards: [2] }] });
  const fake = await fakeModel(t, '', [plan], undefined, { body: '做法可以归为六类：甲、乙、丙。\n\n这六类做法各有侧重。\n\n第三段收尾。', seams: '{"seams":[]}', cuts: '{"cuts":[]}' });
  const events: StreamEvent[] = [];
  await runOnce(fake, { emit: (e) => events.push(e) });
  assert.match(fake.calls.find((c) => c.text.includes('定稿核对'))!.text, /章名「五种评审做法」写的是 5，正文总说是 6/);
  assert.match(events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join(''), /第 1 章.*章名「五种评审做法」写的是 5，正文总说是 6/);
});
