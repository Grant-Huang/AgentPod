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
import { writeChapters } from '../server/exec/chapterWriter.ts';
import { matchSourceWriting, stagesFromDag, SOURCE_WRITING_DAG_ID } from '../server/exec/sourceDag.ts';
import { NativeRunner } from '../server/exec/runners.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { DEFAULT_GATEWAY_SETTINGS, type ModelEndpointConfig, type StreamEvent } from '../src/shared/types.ts';

const prompt = '根据附件整理一篇团队分享讲稿，html格式，约2000字';
const lines = Array.from({ length: 900 }, (_, i) => '第' + (i + 1) + '行：评审和生成共享同一套偏好，所以要用独立证据来校验结论。');
const doc = (title: string, text: string) => getDocumentContexts([createManualDocumentContext(title, text).docId])[0];
const long = doc('讨论记录', lines.join('\n'));
const short = doc('短材料', lines.slice(0, 50).join('\n'));

it('按附件长度和交付意图匹配', () => {
  const match = matchSourceWriting({ prompt, docs: [long], tables: 0 });
  assert.equal(match?.dag.id, SOURCE_WRITING_DAG_ID);
  assert.equal(match?.plan.audit, long.fullText.length);
  // 预算要把通读和两道审核算进去
  assert.ok(chapterBudget(match!.plan).maxTokens > chapterBudget(writingPlan(prompt, [long], 0)!).maxTokens);
  assert.equal(matchSourceWriting({ prompt, docs: [short], tables: 0 }), undefined, '附件太短');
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
  assert.equal(stages.sections.review?.endpoint.thinking, 'high');
});

/** 按请求内容回固定结果的假模型服务；calls 记录每次用的模型和用户消息 */
async function fakeModel(t: { after: (fn: () => void) => void }, firstChapterExtra = '') {
  const calls: { model: string; text: string }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const text = body.messages.at(-1).content as string;
    calls.push({ model: body.model, text });
    const reply =
      text.includes('通读以上全文') ? '{"gist":"评审需要独立证据"}'
      : text.includes('通读下面这一段原文')
        ? JSON.stringify({ cards: [{ claim: '要用独立证据', quote: '所以要用独立证据来校验结论', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[{"type":"因果","from":1,"to":2,"note":"同源导致偏好一致"},{"type":"因果","from":1,"to":99,"note":"无出处"}]}'
      : text.includes('对照原文检查大纲') ? '{"problems":[]}'
      : text.includes('对照原文检查这一章') ? (calls.filter((c) => c.text.includes('对照原文检查这一章')).length === 1 ? '{"problems":["丢了限定词"]}' : '{"problems":[]}')
      : text.includes('检查章节之间的重复') ? '{"problems":[]}'
      : text.includes('只列大纲') ? '{"title":"评审偏见","outline":[{"heading":"问题","focus":"提出问题","doc":1,"line":1,"cards":[1]' + (text.includes('旧章 1') ? firstChapterExtra : '') + '},{"heading":"办法","focus":"给出办法","doc":1,"line":500,"cards":[2]}]}'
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
  const order = ['全文通读', '通读资料 1/', '建立逻辑关系', '规划创作大纲', '审核大纲', '撰写第 1 章', '撰写第 2 章', '审核第 1 章', '按审核意见重写第 1 章', '审核第 2 章', '审核全篇衔接'];
  let at = -1;
  for (const name of order) {
    const next = steps.findIndex((s, i) => i > at && s.startsWith(name));
    assert.ok(next > at, '缺少或顺序错误：' + name + '\n' + steps.join('\n'));
    at = next;
  }
  // 审核走强模型，其余走轻量模型
  for (const c of calls) assert.equal(c.model, /"problems"/.test(c.text) ? 'strong' : 'light', c.text.slice(0, 80));
  assert.equal(used.length, calls.length);
  // 大纲请求带上主线和有出处的关系，无出处的关系丢弃
  const outlineCall = calls.find((c) => c.text.includes('只列大纲'))!.text;
  assert.match(outlineCall, /评审需要独立证据/);
  assert.match(outlineCall, /因果/);
  assert.doesNotMatch(outlineCall, /\[99\]/);
  const delta = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
  assert.match(delta, /第 1 章按审核意见重写一次/);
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
  await run(reusableDraft({ docs: [long], draft: first }, [long]), () => {}, (e) => events.push(e));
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
