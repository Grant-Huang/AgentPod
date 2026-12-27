/**
 * 原写作流程与小模型写作流程的对照：同一道题、同一组模型、同一份虚构数据，依次跑两侧，代码检查事实。
 *
 *   node datasets/small-writing/run.mjs --url <兼容接口>/v1 --model <写作模型> --review <服务商>/<审核模型> [--cases a,b] [--flows default,small] [--rounds 1] [--out 目录] [--stop-after 分钟]
 *
 * --out 里已有结果的题目、流程、轮次不再重跑；--stop-after 到时间后跑完手上这份就停，再次运行接着跑。要重测就换一个目录。
 * 密钥沿用服务端的环境变量（见 README“密钥与环境变量配置”）。成稿和 results.json 写到 --out，不进版本库。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { startRelay } from './relay.mjs';
import { startWorld } from './world.mjs';
import { grade } from './grade.mjs';

const { values: v } = parseArgs({ options: { url: { type: 'string' }, model: { type: 'string' }, review: { type: 'string' }, cases: { type: 'string' },
  flows: { type: 'string', default: 'default,small' }, rounds: { type: 'string', default: '1' }, out: { type: 'string', default: 'small-writing-out' }, window: { type: 'string', default: '131072' }, 'stop-after': { type: 'string', default: '0' } } });
if (!v.url || !v.model || !v.review?.includes('/')) throw Error('需要 --url、--model 和 --review 服务商/模型');
const here = import.meta.dirname;
const repo = path.resolve(here, '../..');
const out = path.resolve(v.out);
fs.mkdirSync(out, { recursive: true });
const all = JSON.parse(fs.readFileSync(path.join(here, 'cases.json'), 'utf8')).cases;
const cases = v.cases ? v.cases.split(',').map((id) => all.find((c) => c.id === id) ?? (() => { throw Error('没有这道题：' + id); })()) : all;

// 自部署模型读长素材很慢；两侧用同样的等待上限
process.env.AGENTPOD_MODEL_FIRST_BYTE_MS ??= '480000';
process.env.AGENTPOD_MODEL_IDLE_MS ??= '180000';
// 状态文件都写在当前目录，换到输出目录里运行，不碰仓库
const state = path.join(out, 'state');
fs.mkdirSync(state, { recursive: true });
process.chdir(state);
const load = (f) => import(path.join(repo, f));
const { NativeRunner } = await load('server/exec/runners.ts');
const { TaskManager } = await load('server/exec/tasks.ts');
const { matchWriting } = await load('server/exec/small/flow.ts');
const { chapterBudget } = await load('server/exec/documentPlan.ts');
const { getDocumentContexts, ingestDocumentBuffer } = await load('server/docParser.ts');
const { getStoredArtifact } = await load('server/artifacts.ts');
const { getWorldRegistry } = await load('server/world/index.ts');
const { resetWorldRegistryForTests } = await load('server/world/config.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await load('src/shared/types.ts');

const relay = await startRelay(v.url);
const [provider, ...rest] = v.review.split('/');
const contextWindow = Number(v.window);
const lightweight = { provider: 'local', modelId: v.model, baseUrl: relay.url, thinking: 'off', contextWindow };
const escalation = { provider, modelId: rest.join('/'), thinking: 'low', contextWindow: 128_000 };
const file = path.join(out, 'results.json');
const results = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];

async function once(test, flow, round) {
  const world = await startWorld(test.scene);
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: 'MES 制造运营', type: 'mcp-world', url: world.url }] }));
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight, escalation, native: lightweight, ...(flow === 'small' ? { writingFlow: 'small' } : {}) };
  const plan = matchWriting(settings, { prompt: test.prompt, docs: [], tables: 0, maxSteps: settings.maxSteps })?.plan;
  if (!plan) throw Error(test.id + ' 没有进入原文写作流程，题目或设置有误');
  const limit = chapterBudget(plan);
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  const started = Date.now();
  const name = [test.id, flow, round].join('.');
  const steps = [];
  const artifacts = [];
  let summary = '';
  const { task } = manager.create({ conversationId: name, messageId: 'm', tier: 'native', prompt: test.prompt,
    budget: { maxTokens: limit.maxTokens, timeoutMs: limit.timeoutMs, maxSteps: settings.maxSteps },
    input: { prompt: test.prompt, settings, docIds: [], history: [], contextConfig: { customInstructions: '', disabledTables: [], tableNotes: {}, historyWindow: 6 } } });
  await manager.follow(task.taskId, { emit: ({ event: e }) => {
    if (e.type === 'step') { steps.push(e.status); console.log(name, Math.round((Date.now() - started) / 1000) + 's', e.status ?? ''); }
    if (e.type === 'step_done' && e.ok === false) console.log(name, '  失败：' + String(e.detail).slice(0, 200));
    if (e.type === 'artifact') artifacts.push(e.artifact);
    if (e.type === 'text_delta') summary += e.delta;
  } });
  const main = artifacts[0];
  const buffer = main && getStoredArtifact(main.artifactId)?.buffer;
  let text = '';
  if (buffer) {
    fs.writeFileSync(path.join(out, name + path.extname(main.fileName)), buffer);
    text = main.fileName.endsWith('.docx') ? getDocumentContexts([(await ingestDocumentBuffer(buffer, main.fileName)).docId])[0].fullText : String(buffer);
  }
  fs.writeFileSync(path.join(out, name + '.note.txt'), summary);
  const want = { html: '.html', markdown: '.md', word: '.docx' }[test.format];
  const row = { case: test.id, flow, round, state: task.state, error: task.error, minutes: +((Date.now() - started) / 60_000).toFixed(1), tokens: task.tokens, steps: steps.length,
    format: Boolean(main?.fileName.endsWith(want)), ...(text ? grade(test, text) : { passed: 0, total: test.checks.length, results: [] }) };
  world.close();
  return row;
}

const begun = Date.now();
const timeUp = () => Number(v['stop-after']) > 0 && Date.now() - begun > Number(v['stop-after']) * 60_000;
let left = 0;
try {
  for (let round = 1; round <= Number(v.rounds); round++) for (const [i, test] of cases.entries()) {
    const flows = v.flows.split(',');
    // 轮换先后，避免总是同一侧先跑（服务端缓存、负载会随时间变）
    for (const flow of (i + round) % 2 ? flows : flows.toReversed()) {
      // 失败的结果也算数，不重跑到成功为止，否则成绩会偏好
      if (results.some((r) => r.case === test.id && r.flow === flow && r.round === round)) continue;
      if (timeUp()) { left++; continue; }
      const row = await once(test, flow, round).catch((e) => ({ case: test.id, flow, round, state: 'failed', error: String(e), passed: 0, total: test.checks.length, results: [] }));
      results.push(row);
      fs.writeFileSync(file, JSON.stringify(results, null, 1));
      console.log('结果', JSON.stringify(row));
    }
  }
  if (left) console.log('还有 ' + left + ' 份没跑，再次运行接着跑');
  console.table(results.map((r) => ({ 题: r.case, 流程: r.flow, 状态: r.state, 事实: r.passed + '/' + r.total, 格式: r.format, 分钟: r.minutes, Token: r.tokens })));
} finally {
  relay.close();
  await getWorldRegistry().close().catch(() => {});
}
process.exit(0);
