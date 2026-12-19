/**
 * #267：按事件时间选规范版本；冲突、单位和阈值边界；纠错默认不入库；SOP 不能单独给出合规结论。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { draftChecklist, evaluateKnowledge, type KnowledgeRule } from '../src/shared/knowledgeRules.ts';
import {
  addCandidate,
  evaluateStored,
  recordCorrection,
  loadKnowledge,
  setRuleStatus,
  startInterview,
  updateInterview,
} from '../server/knowledgeStore.ts';

const rule = (over: Partial<KnowledgeRule>): KnowledgeRule => ({
  id: 'temp',
  version: 1,
  clause: '温度上限',
  sourceFragment: 'SOP 温度',
  effectiveFrom: '2026-01-01',
  effectiveTo: '2026-06-01',
  appliesTo: 'L1',
  status: 'approved',
  metric: 'temperature',
  unit: 'C',
  threshold: 80,
  boundary: 'inclusive',
  approvedBy: '本人',
  ...over,
});

describe('规范判定', () => {
  it('历史事件用当时版本，实时判断用当前版本，并覆盖阈值相等、超限和单位不一致', () => {
    const rules = [
      rule({ version: 1, threshold: 80, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-01' }),
      rule({ version: 2, threshold: 70, effectiveFrom: '2026-06-01', effectiveTo: null, clause: '温度上限收紧' }),
    ];
    const base = { metric: 'temperature', unit: 'C', appliesTo: 'L1', fieldData: true };
    assert.equal(evaluateKnowledge(rules, { ...base, at: '2026-03-01', mode: 'event', value: 80 }).decision, 'within');
    assert.equal(evaluateKnowledge(rules, { ...base, at: '2026-03-01', mode: 'event', value: 81 }).decision, 'over');
    assert.equal(evaluateKnowledge(rules, { ...base, at: '2026-03-01', mode: 'event', value: 75 }).version, 1);
    assert.equal(evaluateKnowledge(rules, { ...base, at: '2026-07-01', mode: 'realtime', value: 75 }).decision, 'over');
    assert.equal(evaluateKnowledge(rules, { ...base, at: '2026-07-01', mode: 'realtime', value: 75 }).version, 2);
    assert.match(evaluateKnowledge(rules, { ...base, at: '2026-07-01', mode: 'realtime', value: 60, unit: 'F' }).reason, /单位不一致/);
  });

  it('冲突条款暂停判定，只有 SOP 时不能给出合规结论', () => {
    const conflict = evaluateKnowledge([
      rule({ id: 'a', threshold: 80 }),
      rule({ id: 'b', threshold: 70 }),
    ], { at: '2026-03-01', mode: 'event', metric: 'temperature', value: 75, unit: 'C', appliesTo: 'L1', fieldData: true });
    assert.equal(conflict.decision, 'paused');
    const sopOnly = evaluateKnowledge([rule({})], { at: '2026-03-01', mode: 'realtime', metric: 'temperature', value: 10, unit: 'C', appliesTo: 'L1', fieldData: false });
    assert.equal(sopOnly.decision, 'cannot_conclude');
    const checklist = draftChecklist('核对温度\n核对转速');
    assert.deepEqual(checklist.items, ['核对温度', '核对转速']);
    assert.equal(checklist.compliance, null);
  });
});

describe('知识库写入', () => {
  const orig = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-'));
    process.chdir(dir);
    process.env.AGENTPOD_KNOWLEDGE_FILE = path.join(dir, '.agentpod_knowledge.json');
  });
  after(() => {
    process.chdir(orig);
    delete process.env.AGENTPOD_KNOWLEDGE_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('会话纠错默认不入库，确认后可判定，撤回后相关判断失效', () => {
    const correction = recordCorrection('换型停机不计入故障停机', false);
    assert.equal(correction.stored, false);
    assert.equal(fs.existsSync(process.env.AGENTPOD_KNOWLEDGE_FILE!),false);
    const submitted=recordCorrection("核对换型",true);
    assert.equal(loadKnowledge().interviews[0].id, submitted.taskId);
    assert.deepEqual(loadKnowledge().interviews[0].notes,["核对换型"]);
    assert.equal(loadKnowledge().rules.length,0);
    assert.equal(evaluateStored({ at: '2026-07-01', mode: 'realtime', metric: 'temperature', value: 90, unit: 'C', appliesTo: 'L1', fieldData: true }).decision, 'cannot_conclude');

    addCandidate({
      id: 'temp', version: 1, clause: '温度上限', sourceFragment: '访谈片段', effectiveFrom: '2026-01-01',
      appliesTo: 'L1', metric: 'temperature', unit: 'C', threshold: 80, boundary: 'inclusive',
    });
    assert.equal(evaluateStored({ at: '2026-07-01', mode: 'realtime', metric: 'temperature', value: 90, unit: 'C', appliesTo: 'L1', fieldData: true }).decision, 'cannot_conclude');
    setRuleStatus('temp', 1, 'approved');
    assert.equal(evaluateStored({ at: '2026-07-01', mode: 'realtime', metric: 'temperature', value: 90, unit: 'C', appliesTo: 'L1', fieldData: true }).decision, 'over');
    setRuleStatus('temp', 1, 'withdrawn');
    assert.equal(evaluateStored({ at: '2026-07-01', mode: 'realtime', metric: 'temperature', value: 90, unit: 'C', appliesTo: 'L1', fieldData: true }).decision, 'cannot_conclude');

    const task = startInterview('停机口径', '核对换型停机是否计入故障');
    const resumed = updateInterview(task.id, 'paused', '反例：计划换型');
    assert.equal(resumed.status, 'paused');
    assert.equal(updateInterview(task.id, 'confirmed', '本人确认').status, 'confirmed');
  });
});
