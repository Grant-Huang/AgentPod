import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mayReadWorld, planBudget } from '../server/exec/decision.ts';
import { fastRoute, parseDirectProtocol } from '../server/exec/router.ts';
import { assessRisk } from '../server/exec/guard.ts';
const ctx = { tables: [], docs: [], prompt: '分析昨天的质量异常' };
it('结构化协议拒绝非法分类、置信度和伪布尔值，不泄露 JSON', () => {
  const valid = {
    task_type: 'explore',
    text: '我会执行测试',
    confidence: 0.88,
    needs_approval: false,
    budget_class: 'XL',
    reason: '需要迭代',
  };
  assert.equal(parseDirectProtocol(JSON.stringify(valid)).target, 'pi');
  for (const patch of [
    { confidence: 2 },
    { needs_approval: 'false' },
    { task_type: 'constructor' },
    { budget_class: 'XXL' },
    { text: '' },
  ]) {
    assert.deepEqual(parseDirectProtocol(JSON.stringify({ ...valid, ...patch })), {
      target: 'native',
      text: '',
    });
  }
});
it('识别概念与动作，明确流程优先，修复与迭代保留 Pi', () => {
  for (const [prompt, target] of [
    ['解释一下运行测试', 'complete'],
    ['按模板生成日报', 'native'],
    ['修改代码并运行测试', 'pi'],
  ]) {
    assert.equal(fastRoute({ ...ctx, prompt })?.target, target);
  }
  assert.equal(fastRoute({ ...ctx, prompt: '按已有流程执行测试', dagHit: true })?.target, 'native');
  assert.equal(fastRoute({ ...ctx, prompt: '分析一下昨天的问题', hasHistory: true })?.target, 'native');
});
it('同类历史高消耗达到水位才增加预留，普通错误不增加', () => {
  const plan = (n: number, tokens: number) =>
    planBudget(
      ctx,
      'native',
      'analysis',
      Array(n).fill({
        ruleId: 'analysis',
        plannedTier: 'native',
        outcome: 'completed',
        decision: { band: 'M' },
        tokens,
      }),
    );
  assert.equal(plan(9, 29000).ceiling, 30000);
  assert.equal(plan(10, 29000).ceiling, 80000);
  assert.equal(plan(10, 100).ceiling, 30000);
  assert.equal(planBudget({ ...ctx, prompt: '生成 HTML 报告' }, 'native', 'document', []).band, 'L');
});
it('查外部世界按 L 档预留，未配置世界或与现场无关的仍按 M 档（#271 第 4 项）', () => {
  const band = (prompt: string, rule: string, worldsConfigured: boolean) =>
    planBudget({ ...ctx, prompt, worldsConfigured }, 'native', rule, []).band;
  assert.equal(band('上一班的产量达成率是多少？', 'plant_entities', true), 'L');
  assert.equal(band('今天有什么新闻？我们工厂今天做了多少件', 'web_search', true), 'L');
  assert.equal(band('LINE-A', 'direct_model', true), 'L');
  assert.equal(band('LINE-A', 'direct_failure', true), 'L'); // Direct 网关异常后的降级，查的还是同一个世界
  assert.equal(band('今天有什么新闻', 'web_search', true), 'M');
  assert.equal(band('上一班的产量达成率是多少？', 'plant_entities', false), 'M');
  assert.equal(mayReadWorld({ ...ctx, prompt: '今天有什么新闻？我们工厂今天做了多少件', worldsConfigured: true }, 'web_search'), true);
  assert.equal(mayReadWorld({ ...ctx, prompt: '今天有什么新闻', worldsConfigured: true }, 'web_search'), false);
});
it('发外部消息与写入均需审批，统计和起草不触发', () => {
  for (const prompt of ['给客户发邮件', '修改系统配置', '更新生产数据库', '生成报告并发送给客户'])
    assert.equal(assessRisk(prompt).level, 'write');
  for (const prompt of ['起草一封邮件', '统计关闭订单数']) assert.equal(assessRisk(prompt).level, 'none');
});

it('费用汇总保留真实 0，未配置价格不推算，澄清独立统计', async () => {
  const { buildRouteReport } = await import('../server/exec/routeReport.ts');
  const rows = [undefined, 0, 0.07].map((piCost, i) => ({
    piCost,
    ruleId: i ? 'complex' : 'clarify',
    at: new Date().toISOString(),
    target: 'complete',
  }));
  const result = buildRouteReport(rows as never, {}, 0);
  assert.equal(result.summary.pricedRuns, 2);
  assert.equal(result.summary.piCost, 0.07);
  assert.equal(result.summary.clarifications, 1);
});
