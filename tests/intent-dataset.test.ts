import assert from 'node:assert/strict';
import { it } from 'node:test';
import { cases, score, taxonomy } from '../datasets/intent/score.mjs';
import { isKnownWorldDomain } from '../src/shared/worldDomains.ts';

const intents = new Map<string, any>(taxonomy.intents.map((i: any) => [i.id, i]));

it('意图数据集：字段、标签、业务域合法，问句与编号不重复', () => {
  assert.equal(new Set(cases.map((c: any) => c.id)).size, cases.length);
  assert.equal(new Set(cases.map((c: any) => c.utterance)).size, cases.length);
  for (const c of cases as any[]) {
    assert.ok(c.utterance.trim(), c.id);
    assert.ok(intents.has(c.intent), c.id);
    for (const s of c.secondary_intents) assert.ok(intents.has(s) && s !== c.intent, c.id);
    assert.ok(isKnownWorldDomain(c.domain), c.id);
    assert.ok(['easy', 'medium', 'hard'].includes(c.difficulty), c.id);
    assert.ok(['dev', 'test'].includes(c.split), c.id);
    if (c.source) {
      assert.ok(['bird23-train-filtered', 'spider2-lite', 'workbench', 'maintie-gold'].includes(c.source.dataset), c.id);
      assert.ok(['adapted', 'seeded'].includes(c.source.relation) && c.source.id && c.source.text, c.id);
    }
    // “信息不足”必须写明缺什么，否则无从追问
    if (c.intent === 'ambiguous') assert.ok(c.missing.length > 0, c.id);
  }
});

it('意图数据集：每类在两个切分里都有样本，同一来源不跨切分', () => {
  for (const id of intents.keys())
    for (const split of ['dev', 'test'])
      assert.ok(cases.some((c: any) => c.intent === id && c.split === split), `${id}/${split}`);
  const seen = new Map<string, string>();
  for (const c of cases as any[]) {
    if (!c.source) continue;
    const key = c.source.dataset + c.source.id;
    assert.equal(seen.get(key) ?? c.split, c.split, c.id);
    seen.set(key, c.split);
  }
});

it('意图评分器：全对、误写、漏写与缺失预测都按约定计分', () => {
  const gold = ['metric_query', 'fault_report'].map((i) => cases.find((c: any) => c.intent === i));
  const run = (a?: string, b?: string) =>
    score(gold, [{ id: gold[0].id, intent: a }, ...(b ? [{ id: gold[1].id, intent: b }] : [])]);
  assert.equal(run('metric_query', 'fault_report').macroF1, 1);
  const swapped = run('fault_report', 'metric_query');
  assert.deepEqual([swapped.accuracy, swapped.falseWriteRate, swapped.missedWriteRate], [0, 1, 1]);
  const missing = run('不存在的意图');
  assert.deepEqual([missing.accuracy, missing.falseWriteRate, missing.missedWriteRate, missing.errors.length], [0, 0, 1, 2]);
});
