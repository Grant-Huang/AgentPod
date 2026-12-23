#!/usr/bin/env node
/**
 * 意图分类评分器（无依赖，不调用模型）。
 *
 * 用法：node datasets/intent/score.mjs <预测文件.jsonl> [--split dev|test|all]
 * 预测文件每行一个 {"id": "...", "intent": "..."}；缺失或未知的 intent 按答错计。
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const parseLines = (text) => text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

export const taxonomy = JSON.parse(read('./taxonomy.json'));
export const cases = parseLines(read('./cases.jsonl'));

/** 纯函数：给定标准答案和预测，返回全部指标，便于测试直接调用 */
export function score(gold, predictions) {
  const effect = new Map(taxonomy.intents.map((i) => [i.id, i.effect]));
  const predicted = new Map(predictions.map((p) => [p.id, p.intent]));
  const stat = new Map(taxonomy.intents.map((i) => [i.id, { tp: 0, fp: 0, fn: 0 }]));
  const errors = [];
  let correct = 0;
  let strictOrSecondary = 0;
  let falseWrite = 0; // 本不该写，却判成写操作：最危险的一类错误
  let missedWrite = 0; // 该写，却判成了别的：漏报故障、漏建单

  for (const c of gold) {
    const raw = predicted.get(c.id);
    const got = effect.has(raw) ? raw : '(无效)';
    if (got === c.intent) {
      correct++;
      strictOrSecondary++;
      stat.get(c.intent).tp++;
      continue;
    }
    if (c.secondary_intents.includes(got)) strictOrSecondary++;
    stat.get(c.intent).fn++;
    if (stat.has(got)) stat.get(got).fp++;
    if (effect.get(got) === 'write' && effect.get(c.intent) !== 'write') falseWrite++;
    if (effect.get(c.intent) === 'write' && effect.get(got) !== 'write') missedWrite++;
    errors.push({ id: c.id, utterance: c.utterance, expected: c.intent, got });
  }

  // 只统计标准答案里出现过的类，避免空类把宏平均拉低
  const perIntent = [...stat]
    .filter(([, s]) => s.tp + s.fn > 0)
    .map(([id, s]) => ({
      id,
      support: s.tp + s.fn,
      precision: s.tp + s.fp ? s.tp / (s.tp + s.fp) : 0,
      recall: s.tp / (s.tp + s.fn),
      f1: (2 * s.tp) / (2 * s.tp + s.fp + s.fn),
    }));
  const writes = gold.filter((c) => effect.get(c.intent) === 'write').length;
  return {
    total: gold.length,
    accuracy: correct / gold.length,
    accuracyWithSecondary: strictOrSecondary / gold.length,
    macroF1: perIntent.reduce((sum, p) => sum + p.f1, 0) / perIntent.length,
    falseWriteRate: gold.length - writes ? falseWrite / (gold.length - writes) : 0,
    missedWriteRate: writes ? missedWrite / writes : 0,
    perIntent,
    errors,
  };
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--split');
  const split = at < 0 ? 'test' : args[at + 1];
  const file = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
  if (!file || !['dev', 'test', 'all'].includes(split)) {
    console.error('用法：node datasets/intent/score.mjs <预测文件.jsonl> [--split dev|test|all]');
    process.exit(2);
  }
  const gold = cases.filter((c) => split === 'all' || c.split === split);
  const r = score(gold, parseLines(readFileSync(file, 'utf8')));
  const pct = (v) => (v * 100).toFixed(1) + '%';
  console.log(`切分 ${split}，共 ${r.total} 条`);
  console.log(`准确率 ${pct(r.accuracy)}（次要意图也算对：${pct(r.accuracyWithSecondary)}），宏平均 F1 ${pct(r.macroF1)}`);
  console.log(`误判成写操作 ${pct(r.falseWriteRate)}，漏判写操作 ${pct(r.missedWriteRate)}`);
  console.table(r.perIntent.map((p) => ({ 意图: p.id, 条数: p.support, 精确率: pct(p.precision), 召回率: pct(p.recall), F1: pct(p.f1) })));
  for (const e of r.errors) console.log(`${e.id}  ${e.expected} → ${e.got}  ${e.utterance}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
