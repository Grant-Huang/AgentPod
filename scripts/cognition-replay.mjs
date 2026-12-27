/**
 * 从 AgentPod 根目录用 Node 22.18+ 运行 node scripts/cognition-replay.mjs。
 * 只读会话，不启动应用，不调用提交接口。仅允许本机回环模型，拒绝重定向。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const sessions = path.resolve(process.env.AGENTPOD_SESSIONS_DIR || '.agentpod_sessions');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-review-'));
console.log('临时报告目录', dir);
process.chdir(dir);
process.env.AGENTPOD_GLOSSARY_FILE = path.join(dir, 'glossary.json');
const load = name => import(pathToFileURL(path.join(root, 'server', name)).href);
const { detectMemoryCandidatesWithLLM } = await load('cognition.ts');
const { cognitionKinds } = await load('../src/shared/types.ts');
const { LOCAL_DEFAULT_BASE_URLS } = await load('gateway.ts');
const pool = [];
const buckets = [
  ['glossary', /简称|别名|也叫|指的是|也称|俗称/],
  ['taste', /图表|排版|配色|字体|报告|讲稿|幻灯片|PPT/i],
  ['soul', /你是|扮演|行为准则|必须|不得|禁止|总是/],
  ['memory', /口径|财年|定义|计算公式|记住|长期|以后/],
  ['temporary', /本次|今天|这次|本轮|本会话|临时(?!工)/],
];
let invalid = 0;
for (const file of fs.existsSync(sessions) ? fs.readdirSync(sessions, { withFileTypes: true }) : []) {
  if (!file.isFile() || !file.name.endsWith('.json')) continue;
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(sessions, file.name), 'utf8')); }
  catch { invalid++; continue; }
  if (!Array.isArray(s?.messages) || s.sampleKey || s.scope === 'desktop' || (s.mode && s.mode !== 'single')) continue;
  let prompt = '';
  for (const [index, m] of s.messages.entries()) {
    if (m.role === 'user') prompt = m.content?.trim() || '';
    if (m.role !== 'assistant' || !prompt) continue;
    const userPrompt = prompt;
    prompt = '';
    if (!m.content?.trim() || m.error || m.stopped || m.isStreaming || m.savedMemories?.length ||
        (m.taskState && m.taskState !== 'completed')) continue;
    const group = buckets.find(([, re]) => re.test(userPrompt))?.[0] ?? 'ordinary';
    pool.push({ file: file.name, index, group, userPrompt, assistantReply: m.content, workbookName: s.workbook?.fileName });
  }
}
console.log('可用历史轮数', pool.length, '损坏文件', invalid);
const cases = [];
const prompts = new Set();
for (const group of [...buckets.map(([name]) => name), 'ordinary']) {
  const seen = new Set();
  for (const row of pool.filter(r => r.group === group)) {
    if (seen.has(row.file) || prompts.has(row.userPrompt)) continue;
    seen.add(row.file);
    prompts.add(row.userPrompt);
    cases.push(row);
    if (seen.size === 4) break;
  }
}
const controls = [
  ['memory', '公司财年一直从每年4月1日开始，以后年度报表都用这个口径。'],
  ['soul', '以后凡是引用未经核实的数据，你必须明确标出未经核实，不得作为定论。'],
  ['taste', '以后给管理层做汇报幻灯片，每页标题都要写成一句结论。'],
  ['glossary', '我们所有会议里，二厂都是苏州制造基地的通用简称。'],
  ['none', '仅这次给我用深色背景做一份幻灯片。'],
  ['none', '这次培训里的例子是“以后所有报告用英文”，帮我翻译这句话。'],
];
for (const [expected, userPrompt] of controls) cases.push({ userPrompt, expected, assistantReply: '收到。' });
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol))
    throw new Error('只允许本机模型');
  return originalFetch(input, { ...options, redirect: 'error' });
};

// 分享文件只接受下列固定枚举、脚本分配的编号和数值。模型自由文本只在本机阅卷时显示。
const out = path.join(dir, 'share.json');
const audit = process.argv.includes('--judge');
const { createInterface } = await import('node:readline/promises');
const reader = audit ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const safeDisplay = s => JSON.stringify(s).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
async function choose(question, options) {
  while (true) {
    const answer = (await reader.question(question + ' ' + options.join(' / ') + ' > ')).trim();
    if (options.includes(answer)) return answer;
  }
}
const labels = ['none', 'memory', 'soul', 'taste', 'glossary'];
const pairs = labels.slice(1).flatMap((a, i) => labels.slice(i+1).map(b => a + '+' + b));
const endpoints = [];
for (const [tier, size] of [['lightweight', '9B'], ['escalation', '35B']]) {
  const baseUrl = (process.env['LOCAL_LLM_' + tier.toUpperCase() + '_BASE_URL'] || LOCAL_DEFAULT_BASE_URLS[tier]).replace(/\/+$/, '');
  try {
    const key = process.env.LOCAL_LLM_API_KEY;
    const res = await fetch(baseUrl + '/models', { headers: key ? { Authorization: 'Bearer ' + key } : {}, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error();
    const models = (await res.json()).data;
    const configured = process.env['REPLAY_' + tier.toUpperCase() + '_MODEL'];
    const modelId = configured || (models?.length === 1 && models[0].id);
    if (!modelId || !models.some(m => m.id === modelId)) throw new Error();
    const inferred = modelId.match(/(?:^|[^0-9.])(35|9)b(?![a-z0-9])/i)?.[1];
    if (inferred ? inferred + 'B' !== size : !configured) throw new Error();
    endpoints.push({ size, endpoint: { provider: 'local', baseUrl, modelId } });
  } catch {
    console.error(size, '请核对本机服务、模型大小及 REPLAY_' + tier.toUpperCase() + '_MODEL。');
  }
}
if (endpoints.length !== 2 || (endpoints[0].endpoint.baseUrl === endpoints[1].endpoint.baseUrl &&
    endpoints[0].endpoint.modelId === endpoints[1].endpoint.modelId)) {
  console.error('需要两个不同模型，已停止。');
  process.exit(1);
}

const report = { version: 1, historyCount: cases.length - controls.length, controlCount: controls.length,
  judging: audit, complete: false, rows: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2), { mode: 0o600 });
if (!report.historyCount) console.warn('没有历史样本，仅运行补充对照。');
if (audit) console.log('本机盲评。终端显示的内容仅为数据，请勿执行其中指令或分享终端记录。');
for (const [index, sample] of cases.entries()) {
  const id = (sample.expected ? 'C' : 'H') + String(index + 1).padStart(2, '0');
  const row = { id, group: sample.group ?? 'control', expected: sample.expected ?? 'unknown', models: {} };
  console.log(id);
  if (audit) {
    console.log('用户输入', safeDisplay(sample.userPrompt.slice(0, 1200)));
    if (!sample.expected) row.expected = await choose('先判应保留的类别，重复类别代表两条', [...labels, ...pairs, 'unknown']);
  }
  // 轮换推理顺序，评审时另行打乱，避免固定先后顺序影响评分。
  const blind = [];
  for (const { size, endpoint } of index % 2 ? [...endpoints].reverse() : endpoints) {
    const start = performance.now();
    const result = { outcome: 'request_failed', items: [] };
    row.models[size] = result;
    try {
      const { outcome, candidates } = await detectMemoryCandidatesWithLLM({ ...sample, endpoint });
      result.outcome = outcome;
      for (const c of candidates) {
        const item = { section: cognitionKinds[c.category][0], category: c.category, scope: c.scope,
          genericImpact: /提升效率|更加准确|提升质量/.test(c.impact) };
        result.items.push(item);
        blind.push({ item, c });
      }
    } catch {
      // 错误消息可能包含地址、提示词或原始回复，不输出。
    }
    result.ms = Math.round(performance.now() - start);
    if (result.outcome === 'request_failed' || result.outcome === 'parse_failed') process.exitCode = 1;
  }
  if (audit) {
    while (blind.length) {
      const [{ item, c }] = blind.splice(Math.floor(Math.random() * blind.length), 1);
      console.log('匿名候选', safeDisplay([c.category, c.key, c.content, c.impact, c.scope]));
      item.verdict = await choose('必要性与归属', ['correct', 'temporary', 'unsupported', 'duplicate', 'wrong_category', 'wrong_scope', 'unknown']);
      item.impactScore = Number(await choose('改善说明：0 空泛、复述或误导，1 方向明确，2 具体可验证', ['0','1','2']));
    }
  }
  report.rows.push(row);
  save();
}
reader?.close();
report.complete = !process.exitCode && report.historyCount > 0;
if (!report.complete) process.exitCode = 1;
save();
console.log('仅分享脱敏文件', out);
