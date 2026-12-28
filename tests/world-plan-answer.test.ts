/**
 * 「只写计划不执行」的处理（issue #79 会话 B）。
 *
 * 弱模型面对外部系统问题，世界工具明明可用却一次不调，输出"文字版计划"甚至断言"未提供接入配置"，
 * 以前这被当成成功答案。现在：命中 → 重提示一次；仍不执行 → 如实标注"没有执行查询"。
 *
 * 单元部分是纯函数；集成部分用脚本化的假模型（OpenAI 兼容端点）驱动真实的 runHarnessSession，
 * 世界用真实的 stdio 假世界服务。不访问网络，文件写在临时目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { looksLikeSkippedWorldTools, PLAN_ANSWER_NOTICE, PLAN_ANSWER_NUDGE } from '../server/world/planAnswer.ts';

describe('looksLikeSkippedWorldTools：像"计划/否认"而不是回答', () => {
  it('命中：提到世界工具名；否认存在外部系统接入（含 issue 里的原话）', () => {
    assert.equal(looksLikeSkippedWorldTools('你可以先调用 world_list，再用 world_query 查询工单。'), true);
    assert.equal(looksLikeSkippedWorldTools('目前未提供具体的外部系统接入配置，无法查询。'), true);
    assert.equal(looksLikeSkippedWorldTools('抱歉，没有配置外部系统，所以查不到。'), true);
    assert.equal(looksLikeSkippedWorldTools('我无法访问外部系统。'), true);
  });

  it('不命中：正常的数据回答、寒暄、空文本', () => {
    assert.equal(looksLikeSkippedWorldTools('工单 WO-123 迟交 1800 秒，原因是缺料停工。'), false);
    assert.equal(looksLikeSkippedWorldTools('你好，有什么可以帮你？'), false);
    assert.equal(looksLikeSkippedWorldTools(''), false);
  });
});

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plananswer-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a' } }] })
);
const { runHarnessSession } = await import('../server/harness.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');

after(async () => {
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const PLAN = '要查询工单迟交情况，请先调用 world_list 看有哪些系统，再用 world_query 查询。目前未提供具体的外部系统接入配置。';

/** 脚本化假模型：每次请求按顺序取一个回复；text 回复无工具调用，tool 回复发起一次世界工具调用。用完后重复最后一条文本。 */
type Reply = { text: string } | { tool: string; args: Record<string, unknown> };
async function scripted(replies: Reply[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      const r = replies[Math.min(bodies.length - 1, replies.length - 1)];
      res.setHeader('content-type', 'application/json');
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
      if ('tool' in r) {
        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `call_${bodies.length}`, type: 'function', function: { name: r.tool, arguments: JSON.stringify(r.args) } }] } }], usage }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: r.text } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

async function run(prompt: string, replies: Reply[], maxSteps?: number) {
  const ep = await scripted(replies);
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt,
      history: [],
      settings: {
        lightweight: { provider: 'local', modelId: 'light-m', baseUrl: ep.url },
        escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: ep.url },
        maxSteps: maxSteps ?? 4,
        sqlErrorThreshold: 2,
        autoEscalate: maxSteps !== undefined,
      },
      emit: (e) => events.push(e),
    });
  } finally {
    ep.close();
  }
  const text = events.filter((e): e is Extract<StreamEvent, { type: 'text_delta' }> => e.type === 'text_delta').map((e) => e.delta).join('');
  const worldCalls = events.filter((e) => e.type === 'tool_call' && String(e.tool).startsWith('world_')).length;
  return { events, bodies: ep.bodies, text, worldCalls };
}

describe('主循环：只写计划不执行', () => {
  it('产量未查即弃答只纠正一次，仍无读数则不转述空结果', async () => {
    const r = await run('SITE-A 产线今日产量', [{ text: '暂无产量数据。' }]);
    assert.equal(r.bodies.length, 2);
    assert.match(JSON.stringify(r.bodies[1]), /本轮还没有实际读取/);
    assert.match(r.text, /未实际读取/);
    assert.doesNotMatch(r.text, /暂无产量数据/);
  });

  it('只列能力不能证明没有记录，纠正后按实际读数回答', async () => {
    const r = await run('查询工单 WO-1', [
      { tool: 'world_list', args: {} },
      { text: '未找到工单记录。' },
      { tool: 'world_query', args: { world_id: 'mes', operation: 'mes.work_order.find',
        arguments_json: JSON.stringify({order_number:'WO-1'}) } },
      { text: '查询到工单。' },
    ]);
    assert.equal(r.worldCalls, 2);
    assert.match(r.text, /查询到工单/);
  });

  it('缺条件追问、禁止查询和已读后答空不追加调用', async () => {
    assert.equal((await run('产线今日产量', [{ text: '请提供产线编号。' }])).bodies.length, 1);
    assert.equal((await run('不要查 MES，润色这句：暂无产量数据', [{ text: '暂无产量数据。' }])).bodies.length, 1);
    const r = await run('查询工单 WO-X', [
      { tool: 'world_query', args: {world_id:'mes',operation:'mes.work_order.find',arguments_json:'{"order_number":"WO-X"}'} },
      { text: '未查到工单记录。' },
    ]);
    assert.equal(r.bodies.length, 2);
  });

  it('第一次写计划 → 重提示一次 → 模型改为调用世界工具并正常回答，不加警告', async () => {
    const r = await run('查询工单 WO-123 的迟交情况', [
      { text: PLAN },
      { tool: 'world_list', args: {} },
      { text: '已查询：该世界有工单数据。' },
    ]);
    assert.equal(r.bodies.length, 3);
    assert.ok(JSON.stringify(r.bodies[1]).includes(PLAN_ANSWER_NUDGE.slice(0, 20)), '第二次请求带着重提示');
    assert.equal(r.worldCalls, 1, '真的调用了世界工具');
    assert.ok(!r.text.includes(PLAN_ANSWER_NOTICE), '执行了就不加警告');
    assert.match(r.text, /已查询/);
  });

  it('重提示后仍然只写计划：只提示这一次，并在回答前如实标注"没有执行查询"', async () => {
    const r = await run('查询工单 WO-123 的迟交情况', [{ text: PLAN }]);
    assert.equal(r.bodies.length, 2, '只重提示一次，不循环');
    assert.equal(r.worldCalls, 0);
    assert.ok(r.text.startsWith(PLAN_ANSWER_NOTICE), r.text);
    assert.ok(r.text.includes('world_query'), '原文保留，只是前面加了标注');
  });

  it('提问与外部系统无关：回答里恰好提到"外部系统"也不重提示', async () => {
    const r = await run('你好，介绍一下你自己', [{ text: '我没有配置外部系统的权限，只能聊天回答问题。' }]);
    assert.equal(r.bodies.length, 1);
    assert.ok(!r.text.includes(PLAN_ANSWER_NOTICE));
  });

  it('已经调用过世界工具：之后的回答里提到工具名不算"写计划"', async () => {
    const r = await run('查询工单 WO-123 的迟交情况', [
      { tool: 'world_list', args: {} },
      { text: '我先用 world_list 看了系统清单，下一步可以再用 world_query 查具体工单。' },
    ]);
    assert.equal(r.bodies.length, 2, '没有重提示');
    assert.equal(r.worldCalls, 1);
    assert.ok(!r.text.includes(PLAN_ANSWER_NOTICE));
  });
});

it('步数耗尽切换强模型时，保留世界工具定义和已取得的结果（#79）', async () => {
  const prompt = '查询工单 WO-123 的迟交情况';
  const r = await run(prompt, [
    { tool: 'world_list', args: {} },
    { tool: 'world_describe', args: { world_id: 'mes' } },
    { text: '已查到制造执行系统的能力清单。' },
  ], 1);
  assert.deepEqual(r.bodies.map((body) => body.model), ['light-m', 'heavy-m', 'heavy-m']);
  const resumed = r.bodies[1];
  assert.ok(resumed.tools.some((tool: { function: { name: string } }) => tool.function.name === 'world_query'));
  assert.ok(resumed.messages.some((message: { role: string; content: string }) => message.role === 'user' && message.content.includes(prompt)));
  const previousResult = resumed.messages.find((message: { role: string }) => message.role === 'tool');
  assert.equal(previousResult?.tool_call_id, 'call_1');
  assert.match(previousResult?.content, /制造执行/);
  assert.equal(r.worldCalls, 2);
});
