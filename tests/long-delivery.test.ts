import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { it } from 'node:test';
import { createManualDocumentContext } from '../server/docParser.ts';
import { shouldBypassSmallModelRouter } from '../server/harness.ts';
import { documentOutput, deliveryPhase } from '../server/exec/documentPlan.ts';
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

for (const tier of ['native', 'pi'] as const)
  it(tier + ' 4400 行讨论交付 HTML', async (t) => {
    const doc = createManualDocumentContext(
      title,
      Array.from({ length: 4400 }, (_, i) =>
        i === 0 ? '评审偏见' : i === 4399 ? '知识资产终章' : '双循环讨论第' + i + '行',
      ).join('\n'),
    );
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw);
      const n = requests.push(body);
      const tokens = tier === 'pi' && n <= 3 ? 94000 : tier === 'native' && n === 1 ? 45000 : 30;
      const usage = { prompt_tokens: tokens - 10, completion_tokens: 10, total_tokens: tokens };
      const tool =
        tier === 'native'
          ? n <= 2
            ? ['create_artifact', { format: n === 1 ? 'markdown' : 'html', title: '讲稿', content }]
            : undefined
          : n <= 3
            ? ['read', { path: 'inputs/' + title + '.md', offset: 1 + (n - 1) * 800, limit: 800 }]
            : n === 4
              ? ['write', { path: '讲稿.html', content }]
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
    const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, agent: endpoint, escalation: endpoint };
    const manager = new TaskManager({
      file: null,
      getRunner: () => (tier === 'native' ? new NativeRunner() : new PiRunner()),
    });
    const events: StreamEvent[] = [];
    const { task } = manager.create({
      conversationId: tier,
      messageId: 'doc',
      tier,
      prompt,
      input: { prompt, settings, docIds: [doc.docId], history: [] },
    });
    await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
    assert.equal(task.state, 'completed', task.error);
    assert.ok(events.some((e) => e.type === 'route' && e.intent === 'artifact_creation'));
    assert.deepEqual(
      events.filter((e) => e.type === 'artifact').map((e) => e.artifact.fileName.endsWith('.html')),
      [true],
    );
    const first = JSON.stringify(requests[0].messages);
    assert.match(first, /评审偏见/);
    assert.ok(first.includes('知识资产终章'), '尾部材料未覆盖');
    if (tier === 'native') {
      assert.equal(requests.length, 2);
      assert.deepEqual(
        requests[1].tools.map((t: any) => t.function.name),
        ['create_artifact'],
      );
    }
    if (tier === 'pi') {
      assert.equal(requests.length, 6);
      assert.ok(events.some(e => e.type === 'step_done' && e.ok === false && e.detail?.includes('工具 edit 返回错误 · ')));
      assert.ok(events.some(e => e.type === 'step_done' && e.detail?.includes('缓存读取') && e.detail.includes('本次累计')));
      assert.ok(task.tokens > 275000);
      assert.ok(JSON.stringify(requests[3].messages).includes('准备预算已用完'));
      const results = JSON.stringify(requests[3].messages.filter((m: any) => m.role === 'tool'));
      assert.ok(results.includes('较早资料已压缩') && results.length < 7500, results.slice(0, 250));
    }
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
  assert.equal(defaultBudget('pi', 4, { timeoutMinutes: 5 } as import('../src/shared/types.ts').PiConfig).timeoutMs, 300000);
  assert.equal(defaultBudget('pi', 4, { timeoutMinutes: 5 } as import('../src/shared/types.ts').PiConfig).maxTokens, 500000);
});

it('小模型路由超时后沿用规则，执行请求仍能完成', { timeout: 10000 }, async (t) => {
  const { runHarnessSession } = await import('../server/harness.ts');
  const doc = createManualDocumentContext('路由回退测试', '重要的第三段');
  let calls = 0;
  const server = createServer(async (req, res) => {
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
