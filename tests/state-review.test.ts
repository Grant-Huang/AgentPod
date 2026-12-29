import { renderActionSection } from '../server/meeting/render.ts';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileAction, reviewAction, stateEvidence, reviewContext } from '../server/stateReview.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { DagBudget, currentDagBudget, startDagBudget } from '../server/exec/dagBudget.ts';
import { withSharedRun } from '../server/sharedResults.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';

it('跨段状态核对保留范围、来源和后续变更，不能用内部签字关闭合同', () => {
  const rows = stateEvidence([{ id: 'a', text: '请各部门签字。' }, { id: 'b', text: '在场的都已经签字签好了。采购设备已取消。' }]);
  assert.match(reviewAction('各部门签字', rows, 0)!.label, /待核实/);
  assert.equal(reviewAction('采购设备', rows, 0)?.label, '已取消');
  assert.equal(reviewAction('合同签字', rows, 0), undefined);
  assert.equal(reviewAction('采购设备', rows, 2), undefined);
  assert.match(reviewContext(rows), /在场的都已经签字/);
});

it('明确交付与部分完成分开，不能自动关闭其他负责人的任务', () => {
  const rows = stateEvidence([{ id: '1', text: '请提交报告' }, { id: '2', text: '张三提交报告已经完成。' }]);
  assert.equal(reviewAction('提交报告', rows, 0, '张三')?.label, '已完成');
  assert.equal(reviewAction('提交报告', rows, 0, '李四'), undefined);
  assert.equal(reviewAction('采购设备', rows, 0), undefined);
});

it('复合行动项保留文档和盖章工作，内部签字独立复核', () => {
  const rows = stateEvidence([{ id: 'c011', text: '在场的都已经签字签好了。' }]);
  const review = reconcileAction('需求摘出为单独文档，内部各业务部门签字确认（与盖章不同，盖章清单项目需调整）', rows, 0);
  assert.equal(review?.subject, '内部各业务部门签字确认');
  assert.equal(review?.remaining, '需求摘出为单独文档；盖章清单项目需调整');
});

for (const mode of ['daily', 'strict', 'compare', 'compare-strict']) {
  it(mode + ' 日常与 A/B 默认弹性，显式预算和严格模式不扩容，关闭共享不改变策略', async () => {
    const manager = new TaskManager({ file: null, getRunner: () => ({
      tier: 'native', isAvailable: () => true,
      async run() {
        startDagBudget();
        const budget = currentDagBudget()!;
        budget.progress('项目验收完成', '第1段');
        budget.provision(200000);
        await budget.call(90000, 512, async () => ({ text: '完成' }));
        return { outcome: 'completed' };
      },
    }) });
    const { task } = withSharedRun(mode.startsWith('compare') ? 'ab' : undefined, () => manager.create({
      tier: 'native', conversationId: 'c', messageId: 'm', prompt: 'x',
      budget: mode === 'strict' ? { maxTokens: 80000 } : undefined,
      input: { prompt: 'x', history: [], docIds: [], settings: mode === 'compare-strict'
        ? { ...DEFAULT_GATEWAY_SETTINGS, tokenPolicy: { mode: 'strict', target: 80000, cap: 240000 } } : DEFAULT_GATEWAY_SETTINGS },
    }), { share: false });
    await manager.follow(task.taskId, { emit: () => {} });
    const elastic = mode === 'daily' || mode === 'compare';
    assert.equal(task.budget.maxTokens, mode === 'daily' ? 160000 : mode === 'compare' ? 200000 : 80000);
    if (mode === 'compare') assert.equal(task.budget.hardTokens, 240000);
    assert.equal(task.state, elastic ? 'completed' : 'failed');
    if (!elastic) assert.match(JSON.stringify(task.outputs), /项目验收完成/);
  });
}

it('长文的修订原文即使不在最后十八条中，也按待办关联带入汇总', () => {
  const rows = stateEvidence([{ id: 'a', text: '要求采购设备' }, { id: 'b', text: '采购设备已取消。' + '已完成部署。'.repeat(25) }]);
  assert.match(reviewContext(rows, ['待办：采购设备']), /采购设备已取消/);
});

it('不同范围的签署和盖章保留各自状态，不能错把共用动词当作相同任务', () => {
  const rows = stateEvidence([{ id: '1', text: '在场的都已经签字签好了，签好了，那我们？按需提供设备说明书。' }]);
  const r = reconcileAction('会议结束内部签署需求确认表单，与盖章区分，商务盖章后续另行办理', rows, 0);
  assert.equal(r?.remaining, '商务盖章后续另行办理');
  assert.match(r!.label, /已签字/);
  assert.equal(reconcileAction('提供产品测试记录', rows, 0), undefined);
});

it('语序变化可核对，问题不是事实，明确重新提交后不沿用旧的完成记录', () => {
  const source = [{id:'1',text:'请提交报告'}, {id:'2',text:'报告已提交。'}];
  assert.equal(reviewAction('提交报告', stateEvidence(source), 0)?.label, '已完成');
  assert.equal(reviewAction('提交报告', stateEvidence([{id:'1', text:'报告已提交？'}]), 0), undefined);
  assert.equal(reviewAction('提交报告', stateEvidence([...source, {id:'3',text:'请重新提交报告。'}]), 0), undefined);
});

it('复核后的表只列剩余工作，原编号及逐字证据留在核对记录', () => {
  const item = '整理文档，内部各部门签字确认，商务盖章后续另行办理';
  const rows = stateEvidence([{ id: 'c02', text: '在场人员已经签字。' }]);
  const review = reconcileAction(item, rows, 0);
  const result = renderActionSection({
    clusters: [], disagreements: [], suspects: [], quoteStats: { total: 0, verified: 0, demoted: 0 },
    actions: [{ id: 'A1', item, review, owner: '待认领', ownerAssigned: false, deliverable: '文档',
      dependency: '', due: '', missing: ['owner'], refs: [] }],
  });
  const [pending, reviewed] = result.split('### 状态核对记录');
  assert.doesNotMatch(pending, /签字/);
  assert.match(pending, /整理文档；商务盖章后续另行办理/);
  assert.match(reviewed, /A1.*c02.*在场人员已经签字/);
});

it('重复结果不连续追加，保留给最终输出的额度不能被中间调用占用', async () => {
  let left = 5000;
  let growth = 0;
  const b = new DagBudget({
    remaining: () => left, charge: u => { left -= u.totalTokens; },
    stop: e => { throw e; }, extend() {}, grow() { growth++; },
  });
  b.keep = 2000;
  b.progress('');
  b.progress('第一批有效证据');
  b.progress('第一批有效证据');
  assert.equal(growth, 1);
  await b.call(1000, 5000, async limit => {
    assert.equal(limit, 2000);
    return { text: '第一批有效证据' };
  });
  assert.equal(growth, 1);
  assert.equal(left, 2000);
  b.keep = 0;
  assert.equal(b.available(), 2000);
});
