import { readFileSync } from 'node:fs';
import { getStoredArtifact } from '../server/artifacts.ts';
import { buildAck } from '../server/exec/router.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { createManualDocumentContext } from '../server/docParser.ts';
import { shouldBypassSmallModelRouter } from '../server/harness/route.ts';
import { chapterBudget, documentOutput, deliveryPhase, writingPlan } from '../server/exec/documentPlan.ts';
import { fastRoute } from '../server/exec/router.ts';
import { PiRunner } from '../server/exec/piRunner.ts';
import { NativeRunner } from '../server/exec/runners.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { DEFAULT_GATEWAY_SETTINGS, type StreamEvent } from '../src/shared/types.ts';

const prompt = '帮我根据这个讨论整理一个对AgentNexus团队分享讲座的讲稿，html格式，图文并貌';
const title =
  'ChatGPT-评审agent通常倾向于在评审中过度赞美ai的成果，这个跟模型之间的同根关系有关吗？-20261220-2103';
const content = '<html><body><h1>评审偏见</h1><svg><circle r="2"/></svg>双循环与知识资产</body></html>';
it('交付格式优先于材料、历史、表格与图示，排除否定和概念提问', () => {
  for (const text of [
    prompt,
    '总结历史会话，生成HTML报告',
    '根据 PPT 整理成 HTML 网页',
    '生成包含 SVG 的 HTML 报告',
    '用 HTML 格式输出',
    '整理成 HTML，不要 PPT',
    '根据附件整理讲稿，HTML 格式',
  ]) {
    assert.equal(documentOutput(text), 'html', text);
    assert.equal(fastRoute({ prompt: text, tables: [], docs: [] })?.target, 'native');
    assert.deepEqual(
      shouldBypassSmallModelRouter(text, [{} as never], [{} as never], [], 2)?.matchedSkillIds,
      ['artifact-md-html'],
    );
  }
  for (const text of [
    '解释附件中的 HTML 标签',
    '不要生成 HTML，只总结',
    '如何生成 HTML',
    '解释 SVG',
    '整理 HTML 文档中的关键点',
    '总结附件中的最新订单',
  ]) {
    assert.notEqual(
      shouldBypassSmallModelRouter(text, [], [{} as never], [], 0)?.workflow,
      'artifact_creation',
      text,
    );
  }
  assert.equal(
    shouldBypassSmallModelRouter('解释附件中的 HTML 标签', [], [{} as never], [], 0)?.workflow,
    'document_qa',
  );
  assert.equal(
    shouldBypassSmallModelRouter('根据最新订单生成 HTML 报告', [{} as never], [], [], 0)?.workflow,
    'artifact_creation',
  );
  assert.equal(deliveryPhase(54, 100), 'prepare');
  assert.equal(deliveryPhase(55, 100), 'write');
  assert.equal(deliveryPhase(90, 100), 'finish');
});

// 典型失败案例，提问取自评测清单（用户原话）：曾被当成附件问答，180 秒超时、0 字正文
const splitLectures: string = JSON.parse(readFileSync('datasets/chat/cases.json', 'utf8')).cases.find(
  (c: { id: string }) => c.id === 'nexus-lectures-split',
).turns[0].prompt;
const longDoc = { fileName: '讨论.md', fullText: '一段讨论内容。\n'.repeat(4000) } as never;
it('典型案例：格式单独成句的四讲座长文走分章写作，不当成附件问答', () => {
  assert.equal(documentOutput(splitLectures), 'html');
  assert.equal(fastRoute({ prompt: splitLectures, tables: [], docs: [longDoc] })?.ruleId, 'document');
  assert.equal(shouldBypassSmallModelRouter(splitLectures, [], [longDoc], [], 0)?.workflow, 'artifact_creation');
  const plan = writingPlan(splitLectures, [longDoc], 0)!;
  assert.equal(plan.words, 20000, '每个讲座 5000 字，共 4 个');
  assert.deepEqual(plan.wordRange, [1, 1.25], '“不少于”是下限');
  assert.equal(plan.visual, true, '“svg图”算配图要求');
  assert.deepEqual(plan.pieces, { count: 4, name: '讲座', words: 5000, chapters: 2 });
  assert.equal(plan.minChapters, 8);
  assert.ok(chapterBudget(plan).timeoutMs > 180_000);
  assert.match(buildAck('native', splitLectures, false, undefined, { docs: [longDoc], tables: 0 }), /分章撰写.*HTML/);
});
it('单独成句的格式：前面有肯定的写作要求才算交付', () => {
  for (const [text, want] of [
    ['整理附件要点。html格式', 'html'],
    ['总结附件，需要配图，html格式', 'html'],
    ['写一篇文章。\n格式：Word', 'word'],
    ['梳理成分享材料。输出格式为markdown。', 'markdown'],
    ['整理附件要点。源文件是html格式', undefined],
    ['如何整理附件？html格式', undefined],
    ['不要整理附件。html格式', undefined],
    ['整理附件要点。不要html格式', undefined],
    ['这是什么文件？html格式', undefined],
  ] as const)
    assert.equal(documentOutput(text), want, text);
});
it('篇幅按单篇给出时乘以篇数，写了总字数的以总字数为准', () => {
  const plan = (text: string) => writingPlan('根据附件' + text + '，html格式', [longDoc], 0)!;
  const words = (text: string) => plan(text).words;
  assert.equal(words('整理四个讲座，每个讲座5000字'), 20000);
  assert.equal(words('整理3篇文章，每篇不超过2000字'), 6000);
  assert.equal(words('对照2份报告，整理3个讲座，每个讲座2000字'), 6000);
  assert.equal(words('整理4个讲座，每个讲座1万字'), 28000, '受单次上限约束');
  assert.equal(words('整理4个讲座，每个讲座约2000字，全文10000字'), 10000);
  assert.equal(words('整理一个讲座，2个小时，每个部分1000字'), 1000, '时长不是篇数');
  assert.equal(words('整理讲座，约8000字'), 8000);
  assert.equal(plan('写报告，共5章，每章2000字').pieces, undefined, '按章计数不再分篇');
  assert.equal(plan('写报告，共5章，每章2000字').minChapters, 5);
});
it('“不少于”按下限、“少于”按上限；否定的配图要求不算', () => {
  const plan = (text: string) => writingPlan('根据附件写一份报告，html格式，' + text, [longDoc], 0)!;
  for (const text of ['不少于8000字', '不得少于8000字', '不低于8000字', '不能低于8000字'])
    assert.deepEqual(plan(text).wordRange, [1, 1.25], text);
  for (const text of ['少于8000字', '不超过8000字']) assert.deepEqual(plan(text).wordRange, [0.75, 1], text);
  for (const text of ['需要有svg图', '带 SVG', '每章配图']) assert.equal(plan(text).visual, true, text);
  for (const text of ['不需要配图', '不要svg图', '主题是svg技术演进']) assert.equal(plan(text).visual, false, text);
});

for (const mode of ['native', 'single', 'pi', 'resume', 'truncated', 'network', 'piCut', 'piResume'] as const)
  it(mode + ' 4400 行讨论交付 HTML', async (t) => {
    const lecturePath = mode === 'piCut' || mode === 'piResume';
    const tier = lecturePath || mode === 'pi' || mode === 'network' ? 'pi' : 'native';
    const chaptered = lecturePath || mode === 'native' || mode === 'resume' || mode === 'truncated';
    // Native 分章用例只看断点与截断恢复，提问写明约 2000 字，让两章的假大纲满足篇幅要求
    const taskPrompt =
      (mode === 'piResume'
        ? JSON.parse(readFileSync('datasets/chat/cases.json', 'utf8')).cases.find(
            (c: { id: string }) => c.id === 'pi-lecture',
          ).turns[0].prompt
        : tier === 'pi' && !lecturePath
          ? '根据附件生成 HTML 网页，图文并茂'
          : mode === 'single'
            ? prompt + '，一次生成'
            : prompt) + (tier === 'native' && chaptered ? '，约2000字' : '');
    const doc = createManualDocumentContext(
      title,
      lecturePath
        ? readFileSync('datasets/chat/files/agentnexus.md', 'utf8')
        : Array.from({ length: 4400 }, (_, i) =>
            i === 0 ? '评审偏见' : i === 4399 ? '知识资产终章' : '双循环讨论第' + i + '行',
          ).join('\n'),
    );
    const requests: any[] = [];
    const reads: any[] = [];
    const server = createServer(async (req, res) => {
      // 上下文窗口探测（GET /models）：假服务不提供
      if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw);
      if (mode === 'single' && JSON.stringify(body.messages).includes('审阅整批原文')) {
        reads.push(body);
        const content = JSON.stringify({ summary: '讨论', quote: '双循环讨论' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }));
        return;
      }
      // Native 长资料先分段通读：单独记录，不占用下面按序号编排的脚本
      if (tier === 'native' && JSON.stringify(body.messages).includes('通读下面这一段原文')) {
        reads.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"cards":[]}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 2 } },
        }));
        return;
      }
      // 交付核验另计入读原文用量。模拟服务没有返回有效判定，不能覆盖断点恢复的正文。
      if (tier === 'native' && body.messages.at(-1).content.startsWith('交付事实核验：')) {
        reads.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 2 } },
        }));
        return;
      }
      // 章节关系图同样单独应答：这里只看正文交付，回答“不画”
      if (tier === 'native' && JSON.stringify(body.messages).includes('配图，只返回')) {
        reads.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: '{"skip":true}' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 2 } },
        }));
        return;
      }
      const index = requests.push(body);
      if (mode === 'network' && index === 4) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          'data: ' +
            JSON.stringify({
              choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: 'network_error' }],
            }) +
            '\n\ndata: [DONE]\n\n',
        );
        return;
      }
      const n = mode === 'network' && index > 4 ? index - 1 : index;
      const cut = mode === 'truncated' && n === 1;
      const tokens = tier === 'pi' && n <= 3 ? 94000 : tier === 'native' && n === 1 ? 45000 : 30;
      const usage = cut
        ? { prompt_tokens: 4764, completion_tokens: 1400, total_tokens: 6164 }
        : mode === 'network'
          ? { prompt_tokens: 7890, completion_tokens: 10, total_tokens: 7900 }
          : { prompt_tokens: tokens - 10, completion_tokens: 10, total_tokens: tokens };
      if (lecturePath) {
        const truncated = n === 2 || (mode === 'piResume' && n === 3);
        const finish = n === (mode === 'piCut' ? 4 : 5);
        const fragment =
          n === 1
            ? '<html><body><svg><circle r="3"/></svg>' + '评审案例'.repeat(60)
            : (mode === 'piResume' ? '<html><body><svg><circle r="3"/></svg>' + '重试正文'.repeat(60) : '') +
              '收尾</body></html>';
        const delta =
          truncated || finish
            ? { role: 'assistant', content: truncated ? '截断残片' : '完成' }
            : {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_' + n,
                    type: 'function',
                    function: {
                      name: 'file_append',
                      arguments: JSON.stringify({ path: 'talk.html', content: fragment }),
                    },
                  },
                ],
              };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const chunk of [
          { choices: [{ index: 0, delta }] },
          {
            choices: [
              { index: 0, delta: {}, finish_reason: truncated ? 'length' : finish ? 'stop' : 'tool_calls' },
            ],
            usage: truncated
              ? { prompt_tokens: 11984, completion_tokens: 16384, total_tokens: 28368 }
              : { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          },
        ])
          res.write('data: ' + JSON.stringify(chunk) + '\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      if (chaptered) {
        const data =
          n === 1
            ? {
                title: '评审讨论',
                outline: [
                  { heading: '偏见', line: 1 },
                  { heading: '资产', line: 4400 },
                ],
              }
            : mode === 'resume' && (n === 3 || n === 4)
              ? {}
              : {
                  paragraphs: ['第' + n + '次独立正文<script>'],
                  flow: ['提出', '验证'],
                  takeaway: '结论' + n,
                };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: cut ? '{"title":"讲稿","outline":[{"heading":"评审' : JSON.stringify(data),
                },
                finish_reason: cut ? 'length' : 'stop',
              },
            ],
            usage: { ...usage, prompt_tokens_details: { cached_tokens: 5, cache_write_tokens: 2 } },
          }),
        );
        return;
      }
      const tool =
        tier === 'native'
          ? n <= 2
            ? ['create_artifact', { format: n === 1 ? 'markdown' : 'html', title: '讲稿', content }]
            : undefined
          : n <= 3
            ? ['read', { path: 'inputs/' + title + '.md', offset: 1 + (n - 1) * 800, limit: 800 }]
            : n === 4
              ? [
                  'write',
                  {
                    path: '讲稿.html',
                    content: content.replace('</body>', '超长正文'.repeat(1000) + '</body>'),
                  },
                ]
              : n === 5
                ? ['edit', { path: '缺失.html', oldText: 'a', newText: 'b' }]
                : undefined;
      const message = tool
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call_' + n,
                type: 'function',
                function: { name: tool[0], arguments: JSON.stringify(tool[1]) },
              },
            ],
          }
        : { role: 'assistant', content: '完成' };
      const finish_reason = tool ? 'tool_calls' : 'stop';
      if (tier === 'native') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message, finish_reason }], usage }));
      } else {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const chunk of [
          { choices: [{ index: 0, delta: message }] },
          { choices: [{ index: 0, delta: {}, finish_reason }], usage },
        ])
          res.write('data: ' + JSON.stringify(chunk) + '\n\n');
        res.end('data: [DONE]\n\n');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const endpoint = {
      provider: 'local' as const,
      modelId: 'scripted',
      baseUrl: 'http://127.0.0.1:' + (server.address() as any).port + '/v1',
    };
    const settings = {
      ...DEFAULT_GATEWAY_SETTINGS,
      lightweight: endpoint,
      agent: endpoint,
      escalation: endpoint,
      // 这组用例看普通分章写作的断点与截断恢复；原文写作 DAG 在 source-dag.test.ts
      disableDag: true,
    };
    const manager = new TaskManager({
      file: null,
      getRunner: () => (tier === 'native' ? new NativeRunner() : new PiRunner()),
    });
    const events: StreamEvent[] = [];
    const { task } = manager.create({
      conversationId: tier,
      messageId: 'doc',
      tier,
      prompt: taskPrompt,
      input: {
        prompt: taskPrompt,
        settings,
        docIds: [doc.docId],
        history: [],
      },
    });
    await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
    if (mode === 'resume' || mode === 'piResume') {
      assert.equal(task.state, 'failed');
      assert.match(task.error || '', lecturePath ? /截断/ : /正文为空/);
      const afterSeq = task.lastEventSeq;
      manager.retry(task.taskId);
      await manager.follow(task.taskId, { afterSeq, emit: (e) => events.push(e.event) });
    }
    assert.equal(task.state, 'completed', task.error);
    assert.ok(events.some((e) => e.type === 'route' && e.intent === 'artifact_creation'));
    assert.deepEqual(
      events.filter((e) => e.type === 'artifact').map((e) => e.artifact.fileName.endsWith('.html')),
      [true],
    );
    const first = JSON.stringify(requests[0].messages);
    assert.match(first, /评审偏见/);
    if (lecturePath) assert.match(first, /START-013.*MID-482.*END-776/);
    else assert.ok(JSON.stringify(reads.length ? reads : first).includes('知识资产终章'), '尾部材料未覆盖');
    if (chaptered) {
      if (!lecturePath) assert.equal(requests.length, mode === 'resume' ? 5 : 3);
      const artifact = events.find((e) => e.type === 'artifact');
      assert.ok(artifact?.type === 'artifact');
      const raw = getStoredArtifact(artifact.artifact.artifactId)!.buffer.toString();
      if (lecturePath) {
        assert.equal(requests.length, mode === 'piCut' ? 4 : 5);
        assert.match(raw, /收尾<\/body>/);
        assert.ok(requests.every((r) => r.tools.some((t: any) => t.function.name === 'file_append')));
        assert.ok(!JSON.stringify(requests).includes('截断残片'));
        if (mode === 'piResume') assert.match(JSON.stringify(requests[3].messages), /断点草稿/);
        assert.ok(
          events.some((e) => e.type === 'step_done' && e.ok === false && e.usage?.completionTokens === 16384),
        );
        if (mode === 'piCut') assert.equal(task.tokens, 28458);
        return;
      }
      assert.ok(reads.some(r => r.messages.at(-1).content.startsWith('交付事实核验：')));
      assert.match(raw, /第2次独立正文/);
      assert.match(raw, /&lt;script&gt;/);
      assert.match(raw, /<text[^>]*>提出<\/text>/);
      assert.ok(!JSON.stringify(requests.at(-1).messages).includes('第2次独立正文'));
      const last = events.filter((e) => e.type === 'task_update').at(-1);
      // 通读请求同样计入任务用量
      const calls = requests.length + reads.length;
      assert.equal(last?.usage?.cacheReadTokens, calls * 5);
      assert.equal(last?.usage?.cacheWriteTokens, calls * 2);
      assert.equal(last?.usage?.totalTokens, task.tokens);
      assert.equal(last?.usage?.completionTokens, 10 * calls + (mode === 'truncated' ? 1390 : 0));
      if (mode === 'truncated') {
        assert.equal(task.tokens, 6224 + reads.length * 30);
        assert.ok(events.some((e) => e.type === 'step_done' && e.detail?.includes('已使用本地分章计划')));
      }
    }
    if (mode === 'single') {
      assert.ok(reads.some(r => JSON.stringify(r.messages).includes('知识资产终章')));
      assert.equal(requests.length, 2);
      assert.deepEqual(
        requests[1].tools.map((t: any) => t.function.name),
        ['create_artifact'],
      );
    }
    if (mode === 'network') {
      assert.equal(requests.length, 7);
      assert.deepEqual(requests[3].tools.map((t: any) => t.function.name).sort(), [
        'document_outline',
        'edit',
        'grep',
        'read',
        'write',
      ]);
      assert.deepEqual(requests[4].tools.map((t: any) => t.function.name).sort(), [
        'document_outline',
        'edit',
        'grep',
        'read',
        'write',
      ]);
      assert.ok(task.tokens < 60000);
      assert.ok(
        events.some(
          (e) => e.type === 'step_done' && (e.usage?.totalTokens ?? 0) > 0 && (e.budget?.used ?? 0) > 0 && e.budget?.limit === task.budget.maxTokens,
        ),
      );
      assert.ok(
        events.some((e) => e.type === 'step_done' && e.ok === false && e.traceId.startsWith('pi_model_')),
      );
      return;
    }
    if (tier === 'pi') {
      assert.equal(requests.length, 6);
      const usage = events.find((e) => e.type === 'done')?.usage;
      assert.equal(usage?.totalTokens, task.tokens);
      assert.equal(usage?.completionTokens, 60);
      assert.ok(!JSON.stringify(requests[4].messages).includes('超长正文'.repeat(10)));
      assert.ok(!requests[0].tools.some((t: any) => ['bash', 'ls', 'find'].includes(t.function.name)));
      assert.ok(
        events.some(
          (e) => e.type === 'step_done' && e.ok === false && e.detail?.includes('工具 edit 返回错误 · '),
        ),
      );
      assert.ok(
        events.some(
          (e) => e.type === 'step_done' && e.usage?.cacheReadTokens !== undefined && (e.budget?.limit ?? 0) > 0,
        ),
      );
      assert.ok(task.tokens > 275000);
      assert.ok(JSON.stringify(requests[3].messages).includes('已用 Token 282000/500000'));
      const results = JSON.stringify(requests[3].messages.filter((m: any) => m.role === 'tool'));
      assert.ok(results.includes('较早资料已压缩') && results.length < 7500, results.slice(0, 250));
    }
  });

it('Pi 讲稿：figure_append 的关系图在交付文件里排版成 SVG，历史参数压缩', async (t) => {
  const diagram = {
    title: '评审需要外部视角',
    zones: [{ id: 'z', title: '评审', nodes: [
      { id: 'a', title: '生成', detail: '同一模型产出内容并自我检查' }, { id: 'b', title: '评审', detail: '换用不同来源的模型复核' },
      { id: 'c', title: '修订', detail: '按评审意见逐条修改' }, { id: 'd', title: '归档', detail: '把结论存成知识资产' },
      { id: 'e', title: '复用', detail: '下一次评审直接引用已经验证过的结论' }, { id: 'f', title: '质疑', detail: '发现新证据时重新打开旧结论' },
    ] }],
    edges: [{ from: 'a', to: 'b', label: '提交' }, { from: 'b', to: 'c', label: '意见' }, { from: 'c', to: 'a', label: '重做', kind: 'feedback' }, { from: 'c', to: 'd', label: '定稿' }, { from: 'd', to: 'e' }, { from: 'f', to: 'd' }],
  };
  const script: [string, object][] = [
    ['file_append', { path: 'talk.html', content: '<html><head></head><body><h1>讲稿</h1><p>' + '评审案例'.repeat(60) + '</p>' }],
    ['figure_append', { path: 'talk.html', diagram }],
    ['file_append', { path: 'talk.html', content: '<p>收尾</p></body></html>' }],
  ];
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const n = requests.push(JSON.parse(raw));
    const step = script[n - 1];
    const delta = step
      ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + n, type: 'function', function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }
      : { role: 'assistant', content: '完成' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: step ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = { provider: 'local' as const, modelId: 'scripted', baseUrl: 'http://127.0.0.1:' + (server.address() as any).port + '/v1' };
  const doc = createManualDocumentContext(title, '评审案例材料\n'.repeat(3000));
  const taskPrompt = '根据附件生成一份团队分享讲稿，图文并茂，交付 HTML 文件';
  const manager = new TaskManager({ file: null, getRunner: () => new PiRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({
    conversationId: 'fig', messageId: 'fig', tier: 'pi', prompt: taskPrompt,
    input: { prompt: taskPrompt, settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, agent: endpoint, escalation: endpoint }, docIds: [doc.docId], history: [] },
  });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  assert.equal(task.state, 'completed', task.error);
  assert.equal(requests.length, 4);
  assert.match(JSON.stringify(requests[0].messages), /图示用 figure_append/);
  assert.equal(requests[0].tools.find((x: any) => x.function.name === 'figure_append').function.parameters.properties.diagram.type, 'object');
  // 下一轮请求里不再带整份规格
  assert.ok(!JSON.stringify(requests[3].messages).includes('按评审意见逐条修改'));
  const artifact = events.find((e) => e.type === 'artifact');
  assert.ok(artifact?.type === 'artifact');
  const html = getStoredArtifact(artifact.artifact.artifactId)!.buffer.toString();
  assert.equal(html.match(/<figure class="auto-diagram"><svg/g)?.length, 1);
  assert.ok(html.includes('按评审意见逐条修改') && !html.includes('<pre'));
});

it('重启后重试恢复材料与草稿，独立计算尝试预算，完成后删除断点', async (t) => {
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync((await import('node:os')).tmpdir() + '/agentpod-resume-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = dir + '/tasks.json';
  const doc = createManualDocumentContext(title, '长文档断点材料'.repeat(3000));
  let resumed = false;
  const make = () =>
    new TaskManager({
      file,
      getRunner: () => ({
        tier: 'pi',
        isAvailable: () => true,
        async run(ctx) {
          const n = resumed ? 20 : 101;
          if (!resumed) ctx.saveDraft?.('第一章草稿');
          else {
            assert.equal(ctx.input.checkpoint?.draft, '第一章草稿');
            assert.ok(ctx.input.checkpoint?.docs[0].fullText.startsWith('长文档断点材料'));
          }
          ctx.emit({
            type: 'step_done',
            traceId: 'test',
            durationMs: 1,
            usage: { promptTokens: n, completionTokens: 0, totalTokens: n },
          });
          ctx.signal.throwIfAborted();
          return { outcome: 'completed' };
        },
      }),
    });
  const m = make();
  const { task } = m.create({
    tier: 'pi',
    prompt,
    conversationId: 'r',
    messageId: 'r',
    input: { docIds: [doc.docId], settings: DEFAULT_GATEWAY_SETTINGS, prompt, history: [] },
    budget: { maxTokens: 100 },
  });
  await m.follow(task.taskId, { emit: () => {} });
  assert.match(task.error || '', /预算耗尽.*草稿已保存/);
  m.persistNow();
  resumed = true;
  const restored = make();
  const retry = restored.retry(task.taskId);
  await restored.follow(task.taskId, { emit: () => {} });
  assert.equal(retry.state, 'completed', retry.error);
  assert.equal(retry.tokens, 121);
  restored.persistNow();
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /第一章草稿|长文档断点材料/);
});

it('高级设置使用秒，越界值回退，预算总量不变', async () => {
  const { limitMs } = await import('../src/shared/executionLimits.ts');
  const { defaultBudget } = await import('../server/exec/tasks.ts');
  assert.equal(limitMs('route', { route: 2 }), 2000);
  assert.equal(limitMs('route', { route: -1 }), 8000);
  assert.equal(limitMs('idle', { idle: 900000 }), 60000);
  assert.equal(limitMs('first', { first: NaN }), 120000);
  assert.equal(defaultBudget('native', 4, undefined, { native: 90 }).timeoutMs, 90000);
  assert.equal(
    defaultBudget('pi', 4, { timeoutMinutes: 5 } as import('../src/shared/types.ts').PiConfig).timeoutMs,
    300000,
  );
  assert.equal(
    defaultBudget('pi', 4, { timeoutMinutes: 5 } as import('../src/shared/types.ts').PiConfig).maxTokens,
    500000,
  );
});

it('小模型路由超时后沿用规则，执行请求仍能完成', { timeout: 10000 }, async (t) => {
  const { runHarnessSession } = await import('../server/harness.ts');
  const doc = createManualDocumentContext('路由回退测试', '重要的第三段');
  let calls = 0;
  const server = createServer(async (req, res) => {
    // 上下文窗口探测（GET /models）：假服务不提供
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    for await (const _ of req) {
      /* drain */
    }
    if (++calls === 1) return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已回答' } }],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const endpoint = {
    provider: 'local' as const,
    modelId: 'fake-router',
    baseUrl: 'http://127.0.0.1:' + (server.address() as any).port + '/v1',
  };
  const events: StreamEvent[] = [];
  await runHarnessSession({
    docIds: [doc.docId],
    prompt: '第三段说了什么',
    history: [],
    settings: {
      ...DEFAULT_GATEWAY_SETTINGS,
      lightweight: endpoint,
      escalation: endpoint,
      timeouts: { route: 1 },
    },
    emit: (e) => events.push(e),
  });
  assert.ok(
    events.some((e) => e.type === 'route' && e.intent === 'document_qa' && e.reason.includes('路由超时')),
  );
  assert.ok(events.some((e) => e.type === 'done'));
  assert.equal(calls, 2);
});

it('Direct 的引导语和执行计划共用分章条件，审批优先', () => {
  const ctx = { docs: [{ fullText: 'x'.repeat(16000) } as never], tables: 0 };
  assert.match(buildAck('native', prompt, false, undefined, ctx), /讲稿大纲.*分章.*图示.*HTML/);
  assert.doesNotMatch(buildAck('pi', prompt, false, undefined, ctx), /分章/);
  assert.doesNotMatch(buildAck('pi', prompt + '，一次生成', false, undefined, ctx), /分章/);
  assert.doesNotMatch(buildAck('native', prompt, false, undefined, { ...ctx, maxSteps: 2 }), /分章/);
  assert.match(buildAck('native', prompt, true, undefined, ctx), /审批/);
  // 分章任务带预估；审批和单次生成不带
  assert.match(
    buildAck('native', prompt, false, undefined, ctx),
    /预计 6～8 章、约 6000 字，Token 约 [\d.]+～[\d.]+ 万，耗时约 \d+(～\d+)? 分钟/,
  );
  assert.doesNotMatch(buildAck('native', prompt, true, undefined, ctx), /预计/);
  assert.doesNotMatch(buildAck('native', prompt + '，一次生成', false, undefined, ctx), /预计/);
});
