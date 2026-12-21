// Run with node --import tsx. Baseline must be a trusted pre-change checkout.
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
const env = process.env;
const live = process.argv.includes('--live');
env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS = '180000';
if (!env.LECTURE_BASELINE || (live && !(env.LECTURE_URL && env.LECTURE_MODEL)))
  throw Error('需要 LECTURE_BASELINE，实测还需 LECTURE_URL 和 LECTURE_MODEL');
const root = path.resolve(env.LECTURE_BASELINE);
if (root === process.cwd()) throw Error('基线不能使用当前工作区');
const encode = live
  ? null
  : createRequire(import.meta.url)(env.LECTURE_TOKENIZER || 'js-tiktoken').getEncoding('o200k_base');
const file = fs.readFileSync('datasets/chat/files/agentnexus-review.md', 'utf8');
const prompt = JSON.parse(fs.readFileSync('datasets/chat/cases.json')).cases.find(
  (c) => c.id === 'nexus-lecture-native',
).turns[0].prompt;
const outline = [
  { heading: '评审与同源性', line: 161 },
  { heading: '振动故障与知识学习', line: 2784 },
  { heading: 'L1 到 L5', line: 4404 },
];
const sections = outline.map(({ line }, i) => ({
  paragraphs: [
    file
      .split('\n')
      .slice(line - 1, line + 50)
      .join('\n')
      .slice(0, 560),
  ],
  takeaway: ['盲审检验同源偏好', '示意数据不能证明因果', '知识需要验证'][i],
  flow: ['观察', '验证', '改进'],
}));
const scenarios = ['clean', 'trailing', 'length', 'multiple', 'missing'];
let group, scenario, call;
function fixture() {
  const n = ++call;
  const retry =
    ['length', 'multiple', 'missing'].includes(scenario) || (group === 'D' && scenario === 'trailing');
  const fail = n === 2;
  if (fail && scenario === 'length') return { content: '截断片段', finish: 'length' };
  const index = n - 2 - (retry && n > 2 ? 1 : 0);
  if (group === 'D') {
    const idx = n - 1 - (retry && n > 2 ? 1 : 0);
    if (fail && scenario === 'missing') return { content: '' };
    if (fail && scenario === 'multiple') return { content: '{"paragraphs":["一"]}{"paragraphs":["二"]}' };
    if (fail && scenario === 'trailing') return { content: JSON.stringify(sections[0]) + ' 以上是第一章。' };
    if (idx > 2) return { content: '完成' };
    const data = sections[idx];
    const content =
      (idx === 0 ? '<html><body><h1>AgentNexus</h1>' : '') +
      '<section><h2>' +
      outline[idx].heading +
      '</h2><p>' +
      data.paragraphs.join('').replaceAll('<', '&lt;') +
      '</p><ol><li>观察</li><li>验证</li></ol></section>' +
      (idx === 2 ? '</body></html>' : '');
    return {
      tool_calls: [
        {
          index: 0,
          id: 'c' + n,
          type: 'function',
          function: { name: 'file_append', arguments: JSON.stringify({ path: 'talk.html', content }) },
        },
      ],
    };
  }
  if (n === 1) return { content: JSON.stringify({ title: 'AgentNexus 分享', outline }) };
  if (fail && scenario === 'missing') return { content: '' };
  if (fail && scenario === 'multiple') return { content: '{"paragraphs":["一"]}{"paragraphs":["二"]}' };
  const data = sections[index];
  if (!data) return { content: '' };
  if (group === 'B' && !(fail && scenario === 'trailing'))
    return {
      content: data.paragraphs.join('\n\n') + '\n\n> 结论：' + data.takeaway + '\n图示：观察 → 验证 → 改进',
    };
  return { content: JSON.stringify(data) + (fail && scenario === 'trailing' ? ' 以上是第一章。' : '') };
}
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  const body = JSON.parse(raw);
  const { finish, ...output } = fixture();
  const message = { role: 'assistant', ...output };
  const finish_reason = finish || (message.tool_calls ? 'tool_calls' : 'stop');
  const prompt_tokens = encode.encode(JSON.stringify([body.messages, body.tools])).length;
  const completion_tokens = encode.encode(message.content ?? JSON.stringify(message.tool_calls)).length;
  const usage = {
    prompt_tokens,
    completion_tokens,
    total_tokens: prompt_tokens + completion_tokens,
    prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  };
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message, finish_reason }], usage }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const chunk of [
    { choices: [{ index: 0, delta: message }] },
    { choices: [{ index: 0, delta: {}, finish_reason }], usage },
  ])
    res.write('data: ' + JSON.stringify(chunk) + '\n\n');
  res.end('data: [DONE]\n\n');
});
if (!live) await new Promise((r) => server.listen(0, '127.0.0.1', r));
const endpoint = {
  provider: live ? env.LECTURE_PROVIDER || 'local' : 'local',
  modelId: live ? env.LECTURE_MODEL : 'replay',
  baseUrl: live ? env.LECTURE_URL : 'http://127.0.0.1:' + server.address().port + '/v1',
};
const results = [];
async function run() {
  const dir = 'AC'.includes(group) ? root : process.cwd();
  const load = (f) => import(path.join(dir, f + '.ts'));
  const { TaskManager } = await load('server/exec/tasks');
  const { NativeRunner } = await load('server/exec/runners');
  const { PiRunner } = await load('server/exec/piRunner');
  const { createManualDocumentContext } = await load('server/docParser');
  const { getStoredArtifact } = await load('server/artifacts');
  const { DEFAULT_GATEWAY_SETTINGS } = await load('src/shared/types');
  const tier = 'AB'.includes(group) ? 'native' : 'pi';
  const manager = new TaskManager({
    file: null,
    getRunner: () => (tier === 'native' ? new NativeRunner() : new PiRunner()),
  });
  const settings = {
    ...DEFAULT_GATEWAY_SETTINGS,
    lightweight: endpoint,
    agent: endpoint,
    escalation: endpoint,
    maxSteps: 12,
  };
  const doc = createManualDocumentContext(
    'ChatGPT-评审agent通常倾向于在评审中过度赞美ai的成果，这个跟模型之间的同根关系有关吗？-20261220-2103',
    file,
  );
  const start = performance.now();
  call = 0;
  const { task } = manager.create({
    conversationId: group,
    messageId: scenario,
    tier,
    prompt,
    budget: { maxTokens: 80000, timeoutMs: 180000, maxSteps: 12 },
    input: { prompt, settings, docIds: [doc.docId], history: [] },
  });
  const events = [];
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  const ms = Math.round(performance.now() - start);
  const art = events.find((e) => e.type === 'artifact' && /\.html?$/i.test(e.artifact.fileName));
  const html = art ? getStoredArtifact(art.artifact.artifactId).buffer.toString() : '';
  const text = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>|\s/g, '');
  const checks = [
    /<\/html>/i.test(html),
    text.length >= 700,
    Math.max(...['section', 'h2'].map((t) => (html.match(new RegExp('<' + t + '\\b', 'gi')) || []).length)) >=
      2,
    /<(svg|img|ol|canvas)\b/i.test(html),
    /AgentNexus/i.test(text),
    /同源|同根/.test(text),
    /盲审/.test(text),
    /振动/.test(text),
    /L1/.test(text) && /L5/.test(text),
    /知识/.test(text),
  ];
  const ok = task.state === 'completed' && checks.slice(0, 4).every(Boolean);
  const usage = task.runs.at(-1)?.usage;
  const row = {
    group,
    scenario,
    ok,
    ms,
    score: checks.filter(Boolean).length * 10,
    checks,
    tokens: task.tokens,
    ...Object.fromEntries(
      ['newInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'completionTokens'].map((k) => [
        k,
        usage?.[k] ?? null,
      ]),
    ),
  };
  console.error(group, scenario, ok, ms, task.error?.slice(0, 70) ?? '');
  results.push(row);
}
try {
  for (const [i, s] of scenarios.entries()) {
    scenario = live ? 'repeat-' + (i + 1) : s;
    for (group of 'ABCD'.slice(i % 4) + 'ABCD'.slice(0, i % 4)) await run();
  }
  const summary = {};
  for (const key of 'ABCD') {
    const rows = results.filter((r) => r.group === key);
    const avg = (k) =>
      rows.every((r) => Number.isFinite(r[k]))
        ? Math.round(rows.reduce((s, r) => s + r[k], 0) / rows.length)
        : null;
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    summary[key] = {
      delivered: rows.filter((r) => r.ok).length,
      attempts: rows.length,
      score: avg('score'),
      p50: times[2],
      p95: times[4],
      ...Object.fromEntries(
        ['tokens', 'newInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'completionTokens'].map((k) => [
          k,
          avg(k),
        ]),
      ),
    };
  }
  console.log(
    JSON.stringify(
      { mode: live ? 'live' : 'fixture-o200k', model: endpoint.modelId, summary, results },
      null,
      2,
    ),
  );
} finally {
  server.closeAllConnections();
  server.close();
}
