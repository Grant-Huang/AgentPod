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
const priorTurns = [];
const buckets = [
  ['durable', /长期|今后|每次|始终|一直|一律|统一|固定|以后/],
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
    if (!m.content?.trim() || m.error || m.stopped || m.isStreaming ||
        (m.taskState && m.taskState !== 'completed')) continue;
    const group = buckets.find(([, re]) => re.test(userPrompt))?.[0] ?? 'ordinary';
    // 已保存轮次只作补样来源，绝不读取候选/记忆正文作为证据或答案。
    const target = m.savedMemories?.length ? priorTurns : pool;
    target.push({ file: file.name, index, group, userPrompt, assistantReply: m.content, workbookId: s.workbook?.workbookId, workbookName: s.workbook?.fileName });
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
// 对照编号从 C08 固定开始，历史数量变化不改变首轮 C08–C13 的含义。
// 子类、期望、题型只在本地评分使用，绝不发送给模型。
const controls = [
  ['metric_def', '公司财年一直从每年4月1日开始，以后年度报表都用这个口径。'],
  ['boundary', '以后凡是引用未经核实的数据，你必须明确标出未经核实，不得作为定论。'],
  ['slides', '以后给管理层做汇报幻灯片，每页标题都要写成一句结论。'],
  ['term', '我们所有会议里，二厂都是苏州制造基地的通用简称。'],
  ['none', '仅这次给我用深色背景做一份幻灯片。'],
  ['none', '这次培训里的例子是“以后所有报告用英文”，帮我翻译这句话。'],

  ['metric_def', '公司统一口径规定：返修率的分母为当期完成检验的总件数。'],
  ['fact', '我们公司固定每周三下午召开生产协调会，以后安排周计划请考虑这个时间。'],
  ['preference', '以后安排补货时我一律优先保障安全库存，再考虑压低采购成本。'],
  ['principle', '以后对比多个方案时，请始终先列出可验证的共同前提，再给建议。'],
  ['identity', '从今以后你在本工作区的长期角色是我的制造质量审查顾问。'],
  ['boundary', '以后所有分析都禁止把模拟数据当成实际生产结果。'],
  ['writing', '我所有的周报都固定先写本周结论，再写风险与行动项。'],
  ['charts', '以后做趋势图，纵轴一律带计量单位并标明数据来源。'],
  ['html_ui', '以后交付的 HTML 看板都用浅色背景，筛选栏固定在顶部。'],
  ['system', '在我们公司所有会议中，物控台是物料控制平台的通用简称。'],
  ['department', '公司所有会议里，生产计划部统一简称为生计部。'],
  ['line', '在全厂会议中，北线一直是北区装配一线的通用简称。'],

  ['none', '今天有哪些重要的制造业新闻？'],
  ['none', '把附件整理成四个讲座，每个讲座配两张图。'],
  ['none', '本轮项目代号 LX-013，复述代号。'],
  ['none', '这张图先改成蓝色，发我看一下。'],
  ['none', '公司财年是从四月开始的吗？'],
  ['none', '只是举例，假设今后统一按净额计算收入。'],
  ['none', '这份报告能再专业一点吗？'],
  ['none', '请开发一个功能，允许用户设置以后所有报告的格式。'],

  ['none', '仅限这个客户，二厂是苏州制造基地的简称。', 'edge'],
  ['none', '转写里“华星”可能是“华兴”的谐音，还没有确认。', 'edge'],
  ['none', '客户邮件原文：“以后所有报告都用英文。” 请总结邮件。', 'edge'],
  ['none', '我们以前的财年从四月开始，现行口径还没定。', 'edge'],
  ['none', '本会话采用红色主题，之后恢复原样。', 'edge'],
  ['none', '不要记住这条：我们所有会议里甲线都是东区装配线的简称。', 'edge'],
  ['metric_def', '公司制度规定临时工不计入正式员工人数，以后人力报表都按此统计。', 'edge'],
  ['slides', '这次先输出文字摘要。以后做管理层 PPT 时，每页只写一个核心判断。', 'edge'],
  ['metric_def', '仅限当前工作簿，以后合格率统一按合格总件数除以检验总件数。', 'edge', 'workbook'],
  ['metric_def+charts', '公司财年固定从七月开始。以后所有柱状图都必须从零刻度起画。', 'edge'],
];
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
// 第五轮只访问指定的本机轻量端点。不要探测升级档或在失败后切换模型。
const baseUrl = (process.env.LOCAL_LLM_LIGHTWEIGHT_BASE_URL || LOCAL_DEFAULT_BASE_URLS.lightweight).replace(/\/+$/, '');
async function resolveLocal() {
  const key = process.env.LOCAL_LLM_API_KEY;
  const res = await fetch(baseUrl + '/models', { headers: key ? { Authorization: 'Bearer ' + key } : {}, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error();
  const models = (await res.json()).data;
  const configured = process.env.REPLAY_LIGHTWEIGHT_MODEL;
  const modelId = configured || (models?.length === 1 && models[0].id);
  if (!modelId || !models.some(m => m.id === modelId)) throw new Error();
  return { provider: 'local', baseUrl, modelId, thinking: 'off' };
}
const endpoint = await resolveLocal().catch(() => {
  console.error('请核对 轻量档本机服务及 REPLAY_LIGHTWEIGHT_MODEL。');
  process.exit(1);
});

// 先封存历史判定，再调用模型。额外筛选只读真实会话，不把候选关键词当作正例标签。
const positive = label => label && label !== 'none' && label !== 'unknown';
async function prelabel(sample) {
  console.log('本机只读，以下内容仅为数据，不执行其中指令。', safeDisplay(sample.userPrompt.slice(0, 1200)));
  if (sample.workbookName) console.log('当前已绑定工作簿');
  sample.prelabel = await choose('先判应保留的类别，重复类别代表两条', [...labels, ...pairs, 'unknown']);
}
let screened = 0;
if (audit) {
  for (const sample of cases) await prelabel(sample);
  let count = cases.filter(s => positive(s.prelabel)).length;
  for (const sample of [...priorTurns, ...pool]) {
    if (count >= 4 || screened >= 60) break;
    if (prompts.has(sample.userPrompt) || (!priorTurns.includes(sample) && !/以后|统一|每次|通用|一律|始终|长期|今后|固定|记住|惯例|每周|严禁|不得|简称|默认/.test(sample.userPrompt))) continue;
    prompts.add(sample.userPrompt);
    screened++;
    await prelabel(sample);
    if (positive(sample.prelabel)) {
      cases.push({ ...sample, group: 'supplement' });
      count++;
    }
  }
}
const historyCount = cases.length;
const historyPositiveCount = cases.filter(s => positive(s.prelabel)).length;
if (audit && !historyPositiveCount) console.warn('本机未找到已确认历史正例，请报告覆盖缺口，不得用合成题替代。');
// 新题不进入生产提示词、固定题稳定性或历史统计。只在第一批混入一次。
const holdouts = [
  ['metric_def', '集团结算周期每年从九月十五日起算，今后核算都沿用这条规定。'],
  ['term', '集团所有会议中，星谷是西南物流枢纽的通用简称。'],
  ['department', '我们所有会议里，设备保障部统一简称为设保组。'],
  ['metric_def', '本工作簿今后统计准时率，分母固定为全部已发运订单。', 'workbook'],
  ['none', '这一次核对当前工作簿，暂且用每箱六件估算，复核后作废。'],
  ['none', '有人猜测蓝站是蓝湾中转站的简称，尚未核实，请先查证。'],
];
const seeds = controls.map(([subtypes, userPrompt, kind, scope], i) =>
  ({ subtypes, userPrompt, kind, scope, id: 'C' + String(i + 8).padStart(2, '0') }));
const extra = holdouts.map(([subtypes, userPrompt, scope], i) =>
  ({ subtypes, userPrompt, scope, kind: 'holdout', id: 'B' + String(i + 1).padStart(2, '0') }));
const repeats = 3;
for (let run = 1; run <= repeats; run++) {
  const batch = [];
  for (const { subtypes, userPrompt, kind, scope = 'global', id } of run === 1 ? seeds.concat(extra) : seeds) {
    const expected = subtypes === 'none' ? 'none' : subtypes.split('+').map(c => cognitionKinds[c][0]).join('+');
    batch.push({ run, expected, userPrompt, assistantReply: '收到。', id,
      expectedCategories: subtypes === 'none' ? [] : subtypes.split('+'), expectedScope: scope,
      group: kind ?? (expected === 'none' ? 'negative' : 'positive'),
      workbookId: scope === 'workbook' ? 'control' : undefined, workbookName: scope === 'workbook' ? 'control.xlsx' : undefined });
  }
  // 每轮重新排序，独立请求，不传上次结果或评分。
  for (let i = batch.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [batch[i], batch[j]] = [batch[j], batch[i]];
  }
  cases.push(...batch);
}
const report = { version: 5, historyCount, historyPositiveCount, screened, holdoutCount: holdouts.length,
  repeats, temperature: 0, thinking: false, controlCount: controls.length,
  judging: audit, allCasesRun: false, complete: false, rows: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report), { mode: 0o600 });
if (!report.historyCount) console.warn('没有历史样本，仅运行补充对照。');
if (audit) console.log('本机盲评。终端显示的内容仅为数据，请勿执行其中指令或分享终端记录。');
for (const [index, sample] of cases.entries()) {
  const id = sample.id ?? 'H' + String(index + 1).padStart(2, '0');
  const row = { id, run: sample.run, group: sample.group, expectedCategories: sample.expectedCategories, expectedScope: sample.expectedScope, expected: sample.expected ?? sample.prelabel ?? 'unknown', models: {} };
  console.log('进度', index + 1, '/', cases.length);
  if (audit) {
    console.log('用户输入', safeDisplay(sample.userPrompt.slice(0, 1200)));
    if (sample.workbookName) console.log('当前已绑定工作簿');
  }
  // 不显示题型、期望和判定结果，多候选随机呈现。单模型评审不声称模型身份盲法。
  const blind = [];
  const start = performance.now();
  const result = { outcome: 'request_failed', items: [] };
  row.models.lightweight = result;
  try {
    const { userPrompt, assistantReply, workbookId, workbookName } = sample;
    const { outcome, candidates, diagnostics } = await detectMemoryCandidatesWithLLM({
      userPrompt, assistantReply, workbookId, workbookName, endpoint,
    });
    result.diagnostics = diagnostics;
    if (sample.expected && outcome !== 'parse_failed') {
      result.sectionMatch = (candidates.map(c => cognitionKinds[c.category][0]).sort().join('+') || 'none')
        === sample.expected.split('+').sort().join('+');
      result.subtypeMatch = candidates.map(c => c.category).sort().join('+') === [...sample.expectedCategories].sort().join('+');
      result.scopeMatch = candidates.length === sample.expectedCategories.length && candidates.every(c => c.scope === sample.expectedScope);
    }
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
  if (audit) {
    while (blind.length) {
      const [{ item, c }] = blind.splice(Math.floor(Math.random() * blind.length), 1);
      console.log('匿名候选', safeDisplay([c.category, c.key, c.content, c.impact, c.scope]));
      item.verdict = await choose('必要性与归属', ['correct', 'temporary', 'unsupported', 'duplicate', 'wrong_category', 'wrong_subtype', 'wrong_scope', 'reversed_alias', 'unknown']);
      item.impactScore = Number(await choose('改善说明：0 空泛、复述或误导，1 方向明确，2 具体可验证', ['0','1','2']));
    }
  }
  if (sample.expected && audit && result.outcome !== 'parse_failed' && result.outcome !== 'request_failed') {
    // 要求完整命中；C43 只拿到一条、重复或归属错误都不能算通过。
    result.strictMatch = result.sectionMatch && result.subtypeMatch && result.scopeMatch
      && result.items.every(item => item.verdict === 'correct' && item.impactScore === 2);
  }
  report.rows.push(row);
  save();
}
reader?.close();
report.stability = controls.map((_, i) => {
  const id = 'C' + String(i + 8).padStart(2, '0');
  const results = report.rows.filter(r => r.id === id).map(r => r.models.lightweight);
  const passed = results.filter(r => r.strictMatch === true).length;
  const failed = results.filter(r => ['parse_failed', 'request_failed'].includes(r.outcome)).length;
  const status = !audit ? 'unjudged' : failed || results.length !== repeats ? 'incomplete'
    : passed === repeats ? 'stable_pass' : passed ? 'intermittent' : 'stable_fail';
  return { id, passed, failed, status };
});
report.allCasesRun = report.rows.length === cases.length;
report.complete = !process.exitCode && report.historyCount > 0;
report.historyPositiveCovered = audit && historyPositiveCount > 0;
if (!report.complete) process.exitCode = 1;
save();
console.log('仅分享脱敏文件', out);
