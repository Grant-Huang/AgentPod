/** 交付需求填表：题库结构、解析校验、旁路记录。不调用真实模型。 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { after, before, it } from 'node:test';
import { decodeDelivery, deliveryDiff, targetWords } from '../server/exec/deliveryIntent.ts';
import { deliveryRules } from '../server/exec/documentPlan.ts';
import { assessRisk } from '../server/exec/guard.ts';
import { getRouteLog, getRouteStats } from '../server/exec/routelog.ts';
import { fastRoute } from '../server/exec/router.ts';
import { DEFAULT_GATEWAY_SETTINGS, type DeliveryIntent, type GatewaySettings, type StreamEvent } from '../src/shared/types.ts';

const { cases } = JSON.parse(readFileSync('datasets/routing/cases.json', 'utf8')) as {
  cases: { id: string; suite: string; prompt: string; route?: string; approval?: boolean; context?: any; delivery?: DeliveryIntent }[];
};

it('题库结构完整：编号与提问不重复，标注能通过填表校验', () => {
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  // 路由题允许同一句话配不同上下文；需求题不允许，否则调试集会泄漏到保留集
  const labelled = cases.filter((c) => c.suite === 'dev' || c.suite === 'holdout');
  assert.equal(new Set(labelled.map((c) => c.prompt)).size, labelled.length);
  const count = (suite: string) => cases.filter((c) => c.suite === suite).length;
  assert.deepEqual([count('regression'), count('paraphrase')], [34, 16], '原有 50 条全部保留');
  assert.ok(count('holdout') >= 30);
  for (const suite of ['dev', 'holdout'])
    assert.ok(labelled.some((c) => c.suite === suite && !c.delivery!.deliver), suite + ' 要有不该生成文件的反例');
  for (const c of cases.filter((x) => x.delivery)) assert.deepEqual(decodeDelivery(JSON.stringify(c.delivery)), c.delivery, c.id);
});

it('原有 50 条路由题：执行器与审批判断不回退', () => {
  for (const c of cases.filter((x) => x.route)) {
    const { longDoc, table, ...extra } = c.context ?? {};
    const hit = fastRoute({
      prompt: c.prompt, tables: table ? [{} as never] : [], docs: longDoc ? [{ fullText: '讨论内容\n'.repeat(4400) } as never] : [], ...extra,
    });
    const write = assessRisk(c.prompt).level === 'write';
    const route = write && (!hit || hit.target === 'complete') ? 'native' : hit?.ruleId === 'clarify' ? 'clarify' : (hit?.target ?? 'model');
    assert.equal(route, c.route, c.prompt.slice(0, 40));
    assert.equal(write, c.approval, c.prompt.slice(0, 40));
  }
});

it('填表结果严格校验：越界、未知取值和截断整份作废', () => {
  const ok = { deliver: true, format: 'html', pieces: 4, wordsPerPiece: 5000, totalWords: null, bound: 'min', figures: true };
  assert.deepEqual(decodeDelivery(JSON.stringify(ok)), ok);
  for (const patch of [{ deliver: 'true' }, { format: 'exe' }, { pieces: 0 }, { pieces: 1.5 }, { wordsPerPiece: '5000' }, { bound: '至少' }, { figures: null }])
    assert.equal(decodeDelivery(JSON.stringify({ ...ok, ...patch })), undefined, JSON.stringify(patch));
  assert.equal(decodeDelivery(JSON.stringify(ok).slice(0, -5)), undefined);
  // 不要文件时其余字段清空；没有字数时上下限没有意义
  assert.deepEqual(decodeDelivery(JSON.stringify({ ...ok, deliver: false })), {
    deliver: false, format: null, pieces: null, wordsPerPiece: null, totalWords: null, bound: null, figures: false,
  });
  assert.equal(decodeDelivery(JSON.stringify({ ...ok, wordsPerPiece: null }))!.bound, null);
});

it('总字数由代码计算，写法不同但意思相同不算差异', () => {
  const rules = deliveryRules('整理4个讲座，每个讲座不少于5000字。html格式');
  assert.equal(targetWords(rules), 20000);
  assert.deepEqual(deliveryDiff(rules, { ...rules, pieces: null, wordsPerPiece: null, totalWords: 20000 }), []);
  assert.deepEqual(deliveryDiff(rules, { ...rules, bound: 'about', figures: true }), ['bound', 'figures']);
  assert.deepEqual(deliveryDiff(rules, deliveryRules('你好')), ['deliver']);
});

let server: http.Server;
let settings: GatewaySettings;
let fills = 0;
let fill = () => '';
before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const filling = raw.includes('填一张表');
      if (filling) fills++;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: filling ? fill() : '分析完成。' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = { provider: 'local' as const, modelId: 'fake', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
  settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint, autoEscalate: false };
});
after(() => { server.close(); delete process.env.AGENTPOD_DELIVERY_SHADOW; });

const SECRET = '分析一下青岚三号项目的风险';
// 任务会存盘；编号固定的话，在同一目录再跑一次会被当成重复提交，接回上次的旧任务
const conversationId = 'shadow-' + Date.now() + '-' + process.pid;
async function ask(messageId: string) {
  const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
  const events: StreamEvent[] = [];
  await handleUserMessage({ conversationId, messageId, prompt: SECRET, history: [], settings, detach: false, emit: (e: StreamEvent) => events.push(e) } as never);
  for (let i = 0; i < 100 && process.env.AGENTPOD_DELIVERY_SHADOW === '1' && !entry(messageId)?.deliveryShadow; i++) await new Promise((r) => setTimeout(r, 20));
  return events;
}
const entry = (messageId: string) => getRouteLog(100).find((e) => e.conversationId === conversationId && e.messageId === messageId);

it('旁路填表默认关闭，不多发请求', async () => {
  delete process.env.AGENTPOD_DELIVERY_SHADOW;
  await ask('off');
  assert.equal(fills, 0);
  assert.equal(entry('off')!.deliveryShadow, undefined);
});

it('开启后只记录差异：路由和回答不变，不计入任务用量，不存提问原文', async () => {
  const before = await ask('base');
  process.env.AGENTPOD_DELIVERY_SHADOW = '1';
  fill = () => JSON.stringify({ deliver: true, format: 'word', pieces: null, wordsPerPiece: null, totalWords: 3000, bound: 'max', figures: false });
  const after = await ask('on');
  const row = entry('on')!;
  assert.deepEqual(row.deliveryShadow!.diff, ['deliver']);
  assert.equal(row.deliveryShadow!.model!.format, 'word');
  assert.equal(row.deliveryShadow!.tokens, 15);
  const shape = (events: StreamEvent[]) => events.filter((e) => e.type !== 'conversation_state').map((e) => e.type);
  assert.deepEqual(shape(after), shape(before));
  assert.equal(row.target, entry('base')!.target);
  assert.equal(row.tokens, entry('base')!.tokens);
  assert.equal(row.metrics?.modelRequests, entry('base')!.metrics?.modelRequests);
  assert.ok(!JSON.stringify(row).includes('青岚'));
});

it('填表失败只记原因，任务照常完成', async () => {
  process.env.AGENTPOD_DELIVERY_SHADOW = '1';
  fill = () => '我不知道';
  const events = await ask('bad');
  assert.equal(entry('bad')!.deliveryShadow!.error, 'invalid');
  assert.ok(!events.some((e) => e.type === 'error'));
  const { deliveryShadow } = getRouteStats();
  assert.ok(deliveryShadow.total >= 2 && deliveryShadow.failed >= 1);
});
