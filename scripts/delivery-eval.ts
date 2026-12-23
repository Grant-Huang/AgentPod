/**
 * 用同一份题目对比“现有规则”和“小模型填表”对交付需求的理解。
 *
 *   npx tsx scripts/delivery-eval.ts                                  只测规则，不调用模型
 *   npx tsx scripts/delivery-eval.ts --suite holdout --provider groq --model openai/gpt-oss-20b
 *
 * 可选：--base-url 地址  --thinking low  --limit 40  --pace 7000（两次请求的最小间隔毫秒，避开按分钟限额）  --out 结果.json
 * 每题一次模型请求，会消耗额度。holdout 只用来报分，不要照着它改规则或提示词。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { deliveryDiff, readDelivery } from '../server/exec/deliveryIntent.ts';
import { deliveryRules } from '../server/exec/documentPlan.ts';
import type { DeliveryIntent, ModelEndpointConfig } from '../src/shared/types.ts';

const { values: o } = parseArgs({ options: {
  suite: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, 'base-url': { type: 'string' },
  thinking: { type: 'string' }, limit: { type: 'string' }, pace: { type: 'string' }, out: { type: 'string' },
} });
type Row = { id: string; suite: string; prompt: string; delivery?: DeliveryIntent };
const all: Row[] = JSON.parse(readFileSync(new URL('../datasets/routing/cases.json', import.meta.url), 'utf8')).cases;
const rows = all.filter((r) => r.delivery && (!o.suite || r.suite === o.suite)).slice(0, Number(o.limit) || undefined);

type Result = { id: string; got?: DeliveryIntent; diff: string[]; ms?: number; tokens?: number; error?: string };
const pct = (n: number, d: number) => n + '/' + d + (d ? '（' + Math.round((n / d) * 100) + '%）' : '');

function report(name: string, results: Result[]) {
  const want = new Map(rows.map((r) => [r.id, r.delivery!]));
  const positive = results.filter((r) => want.get(r.id)!.deliver);
  const negative = results.filter((r) => !want.get(r.id)!.deliver);
  // 没认出交付或没有结果时，后面的字段都不算对
  const right = (r: Result, field: string) => !!r.got && !r.diff.includes('deliver') && !r.diff.includes(field);
  const worded = positive.filter((r) => want.get(r.id)!.bound);
  console.log('\n## ' + name);
  console.log('全部字段正确 ' + pct(results.filter((r) => r.got && !r.diff.length).length, results.length));
  console.log('认出要文件 ' + pct(positive.filter((r) => right(r, 'deliver')).length, positive.length) +
    '，误判为要文件 ' + pct(negative.filter((r) => r.got?.deliver).length, negative.length));
  console.log('格式 ' + pct(positive.filter((r) => right(r, 'format')).length, positive.length) +
    '，字数 ' + pct(worded.filter((r) => right(r, 'words')).length, worded.length) +
    '，上下限 ' + pct(worded.filter((r) => right(r, 'bound')).length, worded.length) +
    '，配图 ' + pct(positive.filter((r) => right(r, 'figures')).length, positive.length));
  const times = results.flatMap((r) => r.ms ?? []).sort((a, b) => a - b);
  if (times.length) {
    const at = (p: number) => times[Math.max(0, Math.ceil(times.length * p) - 1)];
    console.log('耗时 P50 ' + at(0.5) + ' 毫秒，P95 ' + at(0.95) + ' 毫秒；平均 ' +
      Math.round(results.reduce((n, r) => n + (r.tokens ?? 0), 0) / times.length) + ' Token；无有效结果 ' + results.filter((r) => !r.got).length);
  }
}

const rules = rows.map((r): Result => { const got = deliveryRules(r.prompt); return { id: r.id, got, diff: deliveryDiff(r.delivery!, got) }; });
report('现有规则', rules);

if (o.provider && o.model) {
  const endpoint = { provider: o.provider, modelId: o.model, baseUrl: o['base-url'], thinking: o.thinking } as ModelEndpointConfig;
  const results: Result[] = [];
  const queue = rows.map((row) => ({ row, retried: false }));
  for (const { row: r, retried } of queue) {
    const t = Date.now();
    try {
      const { intent, tokens } = await readDelivery({ prompt: r.prompt, endpoint, timeoutMs: 60_000, rateLimitMaxWaitMs: 0 });
      results.push({ id: r.id, got: intent, diff: intent ? deliveryDiff(r.delivery!, intent) : [], ms: Date.now() - t, tokens, error: intent ? undefined : 'invalid' });
    } catch (err) {
      // 被限流不是答错：排到最后重试一次，耗时只计成功的那次
      if ((err as { status?: number }).status === 429 && !retried) queue.push({ row: r, retried: true });
      else
      results.push({ id: r.id, diff: [], error: (err as Error).message.slice(0, 160) });
    }
    if (o.out) writeFileSync(o.out, JSON.stringify({ model: o.model, results }, null, 1));
    const rest = Number(o.pace ?? 0) - (Date.now() - t);
    if (rest > 0) await new Promise((done) => setTimeout(done, rest));
  }
  report('小模型填表 ' + o.model, results);
  for (const r of results.filter((x) => x.diff.length || x.error))
    console.log(r.id, r.error ?? r.diff.join('、'), '｜', rows.find((x) => x.id === r.id)!.prompt.slice(0, 60));
}
