/**
 * #268：共享当班核查、固定依赖版本，以及缺参数、循环、预算、人工步骤和写入的安全退出。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findWorkflowCycle, redactWorkflowTrace } from '../src/shared/workflowTemplates.ts';
import {
  deriveWorkflow,
  disableWorkflow,
  extractWorkflowCandidate,
  loadWorkflows,
  publishWorkflow,
  runWorkflow,
  saveWorkflowTemplate,
  trialWorkflow,
} from '../server/workflowTemplates.ts';

describe('工作流模板', () => {
  const orig = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-'));
    process.chdir(dir);
    process.env.AGENTPOD_WORKFLOW_FILE = path.join(dir, '.agentpod_workflow_templates.json');
  });
  after(() => {
    process.chdir(orig);
    delete process.env.AGENTPOD_WORKFLOW_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('交班简报和延期分析共享当班核查，换工单后查询参数和输出隔离', () => {
    loadWorkflows();
    const first = runWorkflow('wf-handover-brief', 1, { line: 'L1', shift: 'A', ticket: 'WO-100' });
    const second = runWorkflow('wf-delay-analysis', 1, { line: 'L1', shift: 'A', ticket: 'WO-200' });
    assert.equal(first.status, 'completed');
    assert.equal(second.status, 'completed');
    assert.deepEqual(first.queryParams, [{ line: 'L1', shift: 'A', ticket: 'WO-100' }]);
    assert.deepEqual(second.queryParams, [{ line: 'L1', shift: 'A', ticket: 'WO-200' }]);
    assert.deepEqual((first.output as { tickets: string[] }).tickets, ['WO-100']);
    assert.deepEqual((second.output as { tickets: string[] }).tickets, []);
    const delayed = runWorkflow('wf-delay-analysis', 1, { line: 'L1', shift: 'A', ticket: 'WO-100' });
    assert.deepEqual((delayed.output as { tickets: string[] }).tickets, ['WO-100']);
    assert.equal(JSON.stringify(second.output).includes('WO-100'), false);
  });

  it('派生发布后旧模板仍固定原依赖，停用后阻断且不隐式升级', () => {
    const derivedCheck = deriveWorkflow('wf-shift-check', 1, '当班核查新口径');
    const publishedCheck = publishWorkflow(derivedCheck.id, trialWorkflow(derivedCheck.id, derivedCheck.version).version);
    assert.equal(publishedCheck.version, 2);
    const derivedBrief = deriveWorkflow('wf-handover-brief', 1, '交班简报派生');
    const publishedBrief = publishWorkflow(derivedBrief.id, trialWorkflow(derivedBrief.id, derivedBrief.version).version);
    const oldBrief = loadWorkflows().templates.find((item) => item.id === 'wf-handover-brief' && item.version === 1);
    assert.deepEqual(oldBrief?.dependencies, [{ templateId: 'wf-shift-check', version: 1, stepId: 'shift-check' }]);
    assert.deepEqual(publishedBrief.dependencies, [{ templateId: 'wf-shift-check', version: 1, stepId: 'shift-check' }]);
    const waiting = deriveWorkflow('wf-handover-brief', 1);
    trialWorkflow(waiting.id, waiting.version);
    disableWorkflow('wf-shift-check', 1);
    assert.throws(() => publishWorkflow(waiting.id, waiting.version), /停用/);
    assert.throws(() => publishWorkflow('wf-shift-check', 1), /试跑/);
    assert.throws(() => trialWorkflow('wf-shift-check', 2), /派生/);
    const blocked = runWorkflow('wf-handover-brief', 1, { line: 'L1', shift: 'A', ticket: 'WO-100' });
    assert.equal(blocked.status, 'blocked');
    assert.match(blocked.reason, /已停用，不会隐式升级/);
    const stillNew = loadWorkflows().templates.find((item) => item.id === 'wf-shift-check' && item.version === 2);
    assert.equal(stillNew?.status, 'published');
    const restored = loadWorkflows().templates.find((item) => item.id === 'wf-shift-check' && item.version === 1)!;
    saveWorkflowTemplate({ ...restored, status: 'published' });
  });

  it('缺参数、循环、超预算、人工步骤和写入请求都安全退出，轨迹已脱敏', () => {
    const missing = runWorkflow('wf-handover-brief', 1, { shift: 'A' });
    assert.equal(missing.status, 'blocked');
    assert.match(missing.reason, /缺少参数/);

    const base = loadWorkflows().templates.find((item) => item.id === 'wf-shift-check' && item.version === 1)!;
    const cyclicTemplate = {
      ...base,
      id: 'wf-cycle',
      version: 1,
      name: '循环样例',
      status: 'published' as const,
      steps: [
        { ...base.steps[0], id: 'a', dependsOn: ['b'] },
        { ...base.steps[0], id: 'b', dependsOn: ['a'] },
      ],
    };
    assert.equal(findWorkflowCycle(cyclicTemplate.steps), 'a');
    assert.throws(() => saveWorkflowTemplate(cyclicTemplate), /循环依赖/);
    const stored = loadWorkflows();
    stored.templates.push(cyclicTemplate);
    fs.writeFileSync(process.env.AGENTPOD_WORKFLOW_FILE!, JSON.stringify(stored, null, 2));
    const cyclic = runWorkflow('wf-cycle', 1, { line: 'L1', shift: 'A' });
    assert.equal(cyclic.status, 'blocked');
    assert.match(cyclic.reason, /循环依赖/);

    saveWorkflowTemplate({
      ...base,
      id: 'wf-budget',
      version: 1,
      name: '预算样例',
      status: 'published',
      budget: { maxSteps: 1, maxQueries: 1 },
      steps: [
        { ...base.steps[0], id: 'one', dependsOn: [] },
        { ...base.steps[0], id: 'two', dependsOn: ['one'] },
      ],
    });
    const budget = runWorkflow('wf-budget', 1, { line: 'L1', shift: 'A' });
    assert.equal(budget.status, 'blocked');
    assert.match(budget.reason, /预算/);

    const extracted = extractWorkflowCandidate({
      source: 'sop',
      name: '人工交班',
      text: '1. 核对当班计划与报工（SOP §4.1）\n2. 现场确认交接事项\n密钥 sk-secretvalue 临时 /tmp/shift.json',
    });
    assert.equal(extracted.candidate.steps[1].kind, 'manual');
    assert.equal(extracted.candidate.steps.some((step) => step.source.excerpt.includes('sk-secretvalue')), false);
    assert.ok(extracted.similar.length > 0);
    trialWorkflow(extracted.candidate.id, extracted.candidate.version);
    publishWorkflow(extracted.candidate.id, extracted.candidate.version);
    const manual = runWorkflow(extracted.candidate.id, extracted.candidate.version, { line: 'L1', shift: 'A' });
    assert.equal(manual.status, 'needs_manual');
    assert.equal(manual.writes, 0);

    const task = extractWorkflowCandidate({
      source: 'task',
      name: '成功任务',
      steps: [
        { name: '查询工单', status: 'success', args: { ticket: 'WO-100', token: 'sk-secretvalue', tempFile: '/tmp/a.json' }, result: '一次结论' },
        { name: '失败重试', status: 'failed', args: { ticket: 'WO-100' } },
      ],
    });
    assert.equal(task.candidate.steps.length, 1);
    assert.match(task.candidate.steps[0].source.excerpt, /\{\{ticket\}\}/);
    assert.equal(JSON.stringify(task.candidate).includes('sk-secretvalue'), false);
    assert.equal(JSON.stringify(task.candidate).includes('一次结论'), false);

    assert.throws(() => extractWorkflowCandidate({ source: 'expert', name: '未确认', condition: '换型停机不计入', confirmed: false }), /已确认/);
    const expert = extractWorkflowCandidate({ source: 'expert', name: '停机口径', condition: '换型停机不计入故障停机', confirmed: true, locator: '访谈 i1' });
    assert.equal(expert.candidate.steps[0].kind, 'branch');
    assert.equal(expert.candidate.steps[0].source.locator, '访谈 i1');

    saveWorkflowTemplate({
      ...base,
      id: 'wf-branch',
      version: 1,
      name: '失败分支样例',
      status: 'published',
      steps: [
        { ...base.steps[0], id: 'unknown', name: '无法自动执行的计算', kind: 'compute', query: undefined, compute: undefined, onFailure: 'recover' },
        { ...base.steps[0], id: 'recover', name: '记录失败', kind: 'compute', query: undefined, compute: 'record_failure', dependsOn: ['unknown'] },
      ],
    });
    const branched = runWorkflow('wf-branch', 1, { line: 'L1', shift: 'A' });
    assert.equal(branched.status, 'completed');
    assert.equal(branched.trace.some((step) => step.detail.includes('失败分支')), true);

    saveWorkflowTemplate({
      ...base,
      id: 'wf-write',
      version: 1,
      name: '写入样例',
      status: 'published',
      fullyAutomatic: false,
      steps: [{ ...base.steps[0], id: 'write', name: '写入排产', kind: 'write', query: undefined }],
    });
    const write = runWorkflow('wf-write', 1, { line: 'L1', shift: 'A' });
    assert.equal(write.status, 'blocked');
    assert.equal(write.writes, 0);
    const refresh = runWorkflow('wf-write', 1, { line: 'L1', shift: 'A' }, 'desktop_refresh');
    assert.equal(refresh.writes, 0);
    assert.match(refresh.reason, /未触发写入/);
    assert.equal(redactWorkflowTrace('token=sk-secretvalue /tmp/a.json').includes('sk-secretvalue'), false);
    assert.equal(manual.trace.every((step) => !step.detail.includes('sk-secretvalue')), true);
  });
});
