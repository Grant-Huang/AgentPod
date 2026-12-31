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
import {
  asksNewsAndPlant, asksSiteFact, newsPart, looksLikeSkippedWorldTools, PLAN_ANSWER_NOTICE, PLAN_ANSWER_NUDGE,
  UNREAD_FIGURES_NOTICE, UNREAD_FIGURES_REPLY, unsupportedFigures, inventsDataSet, statesPlantRecords,
} from '../server/world/planAnswer.ts';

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

describe('没读数据却给出数值：判断规则', () => {
  it('问自己工厂的现场算，问概念、算法、行业水平或给定文字的加工不算', () => {
    for (const p of ['我们工厂今天到目前做了多少件？', '为什么上一班的产量达成率是这个水平？', '各产线产量对比', 'LINE-A 的 OEE 是多少'])
      assert.equal(asksSiteFact(p), true, p);
    for (const p of ['OEE 怎么计算', '一般汽车厂的 OEE 是多少', '假设产线节拍 60 秒，今天能做多少件', '今天有什么新闻'])
      assert.equal(asksSiteFact(p), false, p);
  });

  it('只看带业务单位的数值和表格里的数；提问或历史里有的不算', () => {
    assert.equal(unsupportedFigures('达成率 78.3%', ''), true);
    assert.equal(unsupportedFigures('| 产量 | 1,240 |', ''), true);
    assert.equal(unsupportedFigures('达成率 78.3 %，共 1,240 件', '78.3%，1240件'), false);
    assert.equal(unsupportedFigures('给你 3 条建议：1. 先查 2026-12-27 的班次', ''), false);
    assert.equal(unsupportedFigures('| LINE-A | 2026-12-27 | 06:00 |', ''), false);
  });
});

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plananswer-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', ATTAINMENT: 'on', SHIFTS: 'on' } }] })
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
type Reply = { text: string } | { tool: string; args: Record<string, unknown>; text?: string };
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
        res.end(JSON.stringify({ choices: [{ message: { content: r.text ?? '', tool_calls: [{ id: `call_${bodies.length}`, type: 'function', function: { name: r.tool, arguments: JSON.stringify(r.args) } }] } }], usage }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: r.text } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

async function run(prompt: string, replies: Reply[], maxSteps?: number, history: Array<{ role: 'user' | 'assistant'; content: string }> = []) {
  const ep = await scripted(replies);
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt,
      history,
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
    assert.equal((await run('产线下个月产量', [{ text: '请提供产线编号。' }])).bodies.length, 1);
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

describe('主循环：没读到数据就给出数值', () => {
  // 带“产线”的提问不经路由模型，第一条脚本回复就是主循环的
  const ASK = '我们工厂各产线今日产量是多少件？';
  const MADE_UP = '根据 MES 系统数据，今天共完成 1,240 件，达成率 78.3%。';
  const summary: Reply = { tool: 'world_query', args: { world_id: 'mes', operation: 'mes.work_order.read_summary', arguments_json: '{}' } };

  it('提醒一次；仍然编造就不显示那些数字', async () => {
    const r = await run(ASK, [{ text: MADE_UP }]);
    assert.equal(r.bodies.length, 2, '只提醒一次');
    assert.equal(r.text, UNREAD_FIGURES_REPLY);
  });

  it('提醒后真的去读了，按读数回答，不加提醒', async () => {
    const r = await run(ASK, [{ text: MADE_UP }, summary, { text: '工单汇总共 3 件。' }]);
    assert.equal(r.worldCalls, 4, '代码先列系统、看说明、读班次清单，模型再读一次');
    assert.equal(r.text, '工单汇总共 3 件。');
  });

  it('看板里的编造数字同样退回，不会显示', async () => {
    const board: Reply = { tool: 'emit_report_ui', args: { components: [{ kind: 'kpi', items: [{ label: '今日产量', value: 1240 }] }] } };
    const r = await run('用看板展示：' + ASK, [board, { text: MADE_UP }]);
    assert.equal(r.events.some((e) => e.type === 'a2ui_surface'), false);
    assert.equal(r.text, UNREAD_FIGURES_REPLY);
  });

  it('关键查询缺参数没读成：点名提醒补读；仍不补就写明哪项没读成', async () => {
    const broken: Reply = { tool: 'world_query', args: { world_id: 'mes', operation: 'mes.work_order.find', arguments_json: '{}' } };
    const r = await run(ASK, [summary, broken, { text: '今天共完成 12,400 件。' }]);
    assert.match(JSON.stringify(r.bodies[3]), /mes\.work_order\.find 因参数有误没有读成/);
    assert.match(r.text, /^> ⚠️ 本轮有查询没有读成（mes\.work_order\.find）/);
  });

  it('产线、班次能自己查到却反问用户：提醒一次，并点名去哪里查', async () => {
    const describe: Reply = { tool: 'world_describe', args: { world_id: 'mes', operation_id: 'mes.production.attainment' } };
    const why = '为什么上一班的产量达成率是这个水平？';
    const r = await run(why, [describe, { text: '需要您提供以下参数：\n\n| 参数 | 类型 | 必填 |\n|---|---|---|\n| line | 产线标识 | 是 |' }, { text: '仍需您提供产线。' }]);
    assert.match(JSON.stringify(r.bodies[2]), /现在就用 world_query 查询 mes\.production\.shifts/);
    assert.equal(r.bodies.length, 3, '只提醒一次');
    // 必填参数一次列全，并给出来源
    const bare: Reply = { tool: 'world_query', args: { world_id: 'mes', operation: 'mes.production.attainment', arguments_json: '{}' } };
    const missing = await run(why, [bare, { text: '读不到。' }]);
    assert.match(JSON.stringify(missing.bodies[1]), /「line」、「shift」、「local_date」。先查询 mes\.production\.shifts/);
    const typo: Reply = { tool: 'world_query', args: { world_id: 'mes', operation: 'get_statistics', arguments_json: '{}' } };
    const listed = await run(why, [typo, { text: '读不到。' }]);
    assert.match(JSON.stringify(listed.bodies[1]), /可用的查询：.*mes\.production\.attainment（读班次达成，必填 line、shift、local_date）/);
  });

  it('写错操作名、随后读到了别的数据：不算漏读，不加提醒', async () => {
    const wrong: Reply = { tool: 'world_query', args: { world_id: 'mes', operation: 'get_statistics', arguments_json: '{}' } };
    const r = await run(ASK, [wrong, summary, { text: '工单汇总共 3 件，占比 60%。' }]);
    assert.equal(r.text, '工单汇总共 3 件，占比 60%。');
  });

  it('历史里已有数据的追问保留回答，只加提醒；沿用历史里的数字则不提醒', async () => {
    const history = [{ role: 'user' as const, content: ASK }, { role: 'assistant' as const, content: '今天完成 170 件，计划 190 件。' }];
    const derived = await run('我们工厂今天的产量达成率呢？', [{ text: '约为 89.5%。' }], undefined, history);
    assert.ok(derived.text.startsWith(UNREAD_FIGURES_NOTICE) && derived.text.endsWith('约为 89.5%。'), derived.text);
    const reused = await run('我们工厂今天的计划产量是多少？', [{ text: '计划 190 件。' }], undefined, history);
    assert.equal(reused.text, '计划 190 件。');
  });

  // 提问里没有任何现场词，只看提问认不出来
  const LIST = '把每个成品的用料、已发和在库件数列成一张表';
  const talk = [{ role: 'user' as const, content: '零件批次 PX-12 有问题，影响了 KD-801 和 KD-802，其中 100 件已退回' }, { role: 'assistant' as const, content: '报告已生成。' }];
  const TABLE = '| 成品 | 用料 | 已发 | 在库 |\n| --- | --- | --- | --- |\n| KD-801 | 350 | 210 | 140 |\n| KD-802 | 420 | 260 | 160 |';

  it('提问认不出是现场问题时看回答：给对话里的编号列出整套没依据的数量，提醒后仍编造就不显示', async () => {
    const r = await run(LIST, [{ text: TABLE }], undefined, talk);
    assert.equal(r.bodies.length, 2);
    assert.equal(r.text, UNREAD_FIGURES_REPLY, '历史里有一个数，不能当作整套数据的依据');
    const read = await run(LIST, [{ text: TABLE }, summary, { text: '工单汇总共 3 件。' }], undefined, talk);
    assert.equal(read.text, '工单汇总共 3 件。');
  });

  it('不误拦：数字来自对话、问算法或举例、没有自称来自系统的一般性对比', () => {
    const given = '| KD-801 | 350 |\n| KD-802 | 420 |';
    assert.ok(statesPlantRecords(TABLE, given) && !unsupportedFigures('| KD-801 | 350 |\n| KD-802 | 420 |', given));
    assert.ok(statesPlantRecords('根据 MES 记录，库存 88 件', ''));
    assert.ok(!statesPlantRecords('| RTX-4090 | 450 |\n| RTX-3090 | 350 |', 'RTX-4090 和 RTX-3090 怎么选'));
    assert.ok(!statesPlantRecords('库存周转一般按 12 次算，安全库存留 15%', '怎么定安全库存'));
    assert.ok(inventsDataSet(TABLE, '100 件') && !inventsDataSet('两批合计 770 件', given));
    assert.ok(inventsDataSet('系统记录显示 KD-801 在库 91 件，KD-802 在库 92 件', given) && !inventsDataSet('按上面的数，占比 45.5% 和 54.5%', given));
  });

  it('表格写在带工具调用的那一步、最后只说“上表”：补回那张表；没读数据就写的表不补', async () => {
    const early = { ...summary, text: TABLE };
    const more: Reply = { tool: 'world_list', args: {}, text: '| 工单 | 件数 |\n| --- | --- |\n| KD-801 | 3 |' };
    const back = await run(LIST, [summary, more, { text: '上表即为最终结果。' }], undefined, talk);
    assert.match(back.text, /^\| 工单 \| 件数 \|[\s\S]*上表即为最终结果。$/);
    const made = await run(LIST, [early, { text: '上表即为最终结果。' }], undefined, talk);
    assert.equal(made.text, '上表即为最终结果。');
  });

  it('只照抄“后台执行中”、没有内容：提醒一次，仍不作答就如实说明', async () => {
    const echo = '我会处理「' + LIST + '」。（后台执行中，你可以继续提问）';
    const again = await run(LIST, [{ text: echo }, { text: echo }], undefined, talk);
    assert.equal(again.bodies.length, 2);
    assert.match(again.text, /这次没有得出结果/);
    const stopped = await run(LIST, [summary, { text: '数据都已读到。现在把两个成品合并成一张表。' }, { text: '工单汇总共 3 件。' }], undefined, talk);
    assert.equal(stopped.text, '工单汇总共 3 件。', '读到了数据却停在“现在来整理”，也要补完');
    const good = await run(LIST, [{ text: echo }, summary, { text: '工单汇总共 3 件。' }], undefined, talk);
    assert.equal(good.text, '工单汇总共 3 件。');
  });

  it('用户说不要查、或问的是概念，不干预', async () => {
    const said = await run('不要查系统，估一下今天能做多少件', [{ text: '约 200 件。' }]);
    assert.equal(said.text, '约 200 件。');
    const concept = await run('OEE 怎么计算', [{ text: '例如 90% × 95% × 99% = 84.6%。' }]);
    assert.equal(concept.bodies.length, 1);
  });
});

it('同时问新闻和工厂：新闻由代码先查一次，之后只给工厂工具；漏答的一半如实补上', async () => {
  const searches: any[] = [];
  const tavily = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      searches.push(JSON.parse(raw));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ results: [{ title: '新闻甲', url: 'https://news.example/a', content: '内容', score: 0.9 }] }));
    });
  });
  await new Promise<void>((r) => tavily.listen(0, '127.0.0.1', r));
  const saved = { TAVILY_BASE_URL: process.env.TAVILY_BASE_URL, TAVILY_API_KEY: process.env.TAVILY_API_KEY };
  process.env.TAVILY_BASE_URL = `http://127.0.0.1:${(tavily.address() as any).port}`;
  process.env.TAVILY_API_KEY = 'tvly-test';
  try {
    const names = (body: any) => (body.tools ?? []).map((t: any) => t.function.name);
    const mixed = await run('今天有什么制造业新闻？我们工厂各产线今日产量是多少件？', [{ text: '稍后处理。' }]);
    assert.equal(searches.length, 1);
    assert.match(searches[0].query, /制造业新闻/);
    assert.doesNotMatch(searches[0].query, /产量|产线/, '不拿本厂内容去搜');
    const steps = mixed.bodies.filter((b) => b.tools?.length);
    assert.ok(names(steps[0]).includes('world_query') && !names(steps[0]).includes('web_search'));
    assert.match(JSON.stringify(steps[0].messages), /新闻甲/);
    // 列系统、看能力说明由代码先做，第一次问模型时就能直接查询；但这不算模型查过，只答新闻仍要提醒
    const ready = steps[0].messages.filter((x: any) => x.role === 'tool').map((x: any) => x.content).join('\n');
    assert.match(ready, /"worlds":/);
    assert.match(ready, /mes\.work_order\.find/);
    assert.match(ready, /"registered_shifts":[\s\S]*"previous_shift":\{"shift":"B"/, '问到产量时班次清单也已读好');
    assert.match(JSON.stringify(steps.at(-1)), new RegExp(PLAN_ANSWER_NUDGE.slice(0, 20)));
    assert.ok(mixed.text.startsWith(PLAN_ANSWER_NOTICE), mixed.text);
    assert.match(mixed.text, /新闻检索结果[\s\S]*\[新闻甲\]\(https:\/\/news\.example\/a\)/);
    const cited = await run('今天有什么制造业新闻？我们工厂各产线今日产量是多少件？', [{ text: '新闻甲发布 [1]。' }]);
    assert.doesNotMatch(cited.text, /新闻检索结果/);
    const before = searches.length;
    await run('我们工厂各产线今日产量是多少件？', [{ text: '请稍候。' }]);
    assert.equal(searches.length, before, '只问工厂不联网');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    tavily.close();
  }
});

it('只问行业新闻不算混问；公开的产能话题不算在问自己工厂', () => {
  for (const q of ['最近半导体设备行业有什么新闻？', '今天有哪些工业事件的新闻', '钢铁和汽车新闻有哪些']) {
    assert.equal(asksNewsAndPlant(q), false, q);
    assert.equal(asksSiteFact(q), false, q);
  }
  assert.equal(asksNewsAndPlant('今天的制造业新闻和我们工厂今天的产量'), true);
  assert.equal(newsPart('今天的制造业新闻和我们工厂今天的产量'), '今天的制造业新闻');
  for (const q of ['中国目前新能源汽车产能利用率是多少？', '目前光伏产能过剩有多严重']) assert.equal(asksSiteFact(q), false, q);
  for (const q of ['我们工厂目前产能是多少', 'LINE-A 目前产能是多少', '中国区各产线今天产量', '目前产能是多少']) assert.equal(asksSiteFact(q), true, q);
});
