/** 新闻 + 工厂混问：代码按来源登记的班次状态决定先读哪几班。不访问外网 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { asksCurrentOutput, shiftsToRead } from '../server/harness/plantPrefetch.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const row = (shift: string, local_date: string, status: string, line = 'L1') => ({ line, shift, local_date, status });
const list = (items: ReturnType<typeof row>[], previous: ReturnType<typeof row> | null, over = {}) => ({
  ok: true, relative_window: { today: { date: '2026-12-27' } },
  registered_shifts: { lines: [{ line: 'L1', current_shift: null, previous_shift: previous }] }, data: { items }, ...over,
});

it('早班进行中：读当班和昨天的晚班，不读还没开始的今天晚班', () => {
  const prev = row('B', '2026-12-26', 'ended');
  const reads = shiftsToRead(list([row('B', '2026-12-27', 'upcoming'), row('A', '2026-12-27', 'in_progress'), prev, row('A', '2026-12-26', 'ended')], prev));
  assert.deepEqual(reads.map((r) => [r.args.shift, r.args.local_date, r.label]), [
    ['A', '2026-12-27', '今天，当班（2026-12-27 A）'], ['B', '2026-12-26', '上一班（2026-12-26 B）'],
  ]);
});

it('晚班进行中：上一班就是今天早班，只读一次并写明两个身份', () => {
  const prev = row('A', '2026-12-27', 'ended');
  assert.deepEqual(shiftsToRead(list([row('B', '2026-12-27', 'in_progress'), prev], prev)).map((r) => r.label),
    ['今天，当班（2026-12-27 B）', '今天，已结束；上一班（2026-12-27 A）']);
});

it('多条产线、清单被截断、没有登记状态或没有站点日期时不替模型决定', () => {
  const prev = row('A', '2026-12-26', 'ended');
  const items = [row('A', '2026-12-27', 'in_progress'), prev];
  assert.deepEqual(shiftsToRead(list([...items, row('A', '2026-12-27', 'in_progress', 'L2')], prev)), []);
  assert.deepEqual(shiftsToRead(list(items, prev, { truncated: true })), []);
  assert.deepEqual(shiftsToRead(list(items, prev, { registered_shifts: undefined })), []);
  assert.deepEqual(shiftsToRead(list(items, prev, { relative_window: {} })), []);
  assert.deepEqual(shiftsToRead(list(items, prev, { data: { items, next_offset: 20 } })), [], '还有下一页时可能有别的产线');
  assert.equal(shiftsToRead(list(items, prev, { data: { items, next_offset: null } })).length, 2);
  assert.deepEqual(shiftsToRead(undefined), []);
});

it('只在工厂部分问今天、当班或上一班的产量时预读；新闻里的“今天”不算', () => {
  for (const q of ['今天有什么制造业新闻？另外，我们工厂今天到目前做了多少件', '我们工厂上一班达成率是多少？顺便看看半导体新闻', '今天的制造业新闻和我们工厂今天的产量'])
    assert.equal(asksCurrentOutput(q), true, q);
  for (const q of ['今天有什么制造业新闻？我们工厂昨天做了多少件', '今天有什么新闻，我们工厂上周的产量是多少', '今天有什么新闻？我们工厂今天不良率多少'])
    assert.equal(asksCurrentOutput(q), false, q);
});

/** 真实主循环 + 真实 stdio 假世界 + 假模型、假检索服务 */
it('主循环：第一次问模型时上一班已读好；直接答全不再提醒，只答新闻提醒一次', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plantprefetch-'));
  const cwd = process.cwd();
  process.chdir(dir);
  const env = { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a', ATTAINMENT: 'on', SHIFTS: 'on', TIME_CONTEXT: 'on', ATTAINMENT_JSON: '{"qualified_quantity":110,"planned_quantity":95}' };
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env }] }));
  const bodies: any[] = [];
  let replies: string[] = [];
  // 同一个服务兼作模型和联网检索：带 messages 的是模型请求
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      if (!body.messages) return res.end(JSON.stringify({ results: [{ title: '新闻甲', url: 'https://news.example/a', content: '内容', score: 0.9 }] }));
      bodies.push(body);
      res.end(JSON.stringify({ choices: [{ message: { content: replies.shift() ?? '完成' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const saved = { TAVILY_BASE_URL: process.env.TAVILY_BASE_URL, TAVILY_API_KEY: process.env.TAVILY_API_KEY };
  Object.assign(process.env, { TAVILY_BASE_URL: base, TAVILY_API_KEY: 'tvly-test' });
  const { runHarnessSession } = await import('../server/harness.ts');
  const { getWorldRegistry } = await import('../server/world/index.ts');
  const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
  const ask = async (answers: string[]) => {
    replies = [...answers];
    bodies.length = 0;
    let text = '';
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `${base}/v1` };
    await runHarnessSession({
      prompt: '今天有什么制造业新闻？我们工厂上一班产量是多少件？', history: [], tokenLimit: 200_000,
      settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
      emit: (e) => { if (e.type === 'text_delta') text += e.delta; },
    });
    return text;
  };
  try {
    const full = await ask(['新闻甲 [1]。上一班（2026-12-26 B）合格 110 件。']);
    const results = bodies[0].messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content).join('\n');
    assert.match(results, /"shift_role":"上一班（2026-12-26 B）"/);
    assert.match(results, /"line_scope":"班次清单只登记了 LINE-A 一条产线/);
    assert.match(results, /"qualified_quantity":110/);
    assert.doesNotMatch(JSON.stringify(bodies), /工厂部分还没有回答/);
    assert.match(full, /110 件/);
    assert.doesNotMatch(full, /没有执行查询|没有依据/);
    await ask(['AI 新闻甲，2026-12-26 发布 [1]。', '新闻甲 [1]。上一班合格 110 件。']);
    assert.equal(JSON.stringify(bodies).includes('工厂部分还没有回答'), true);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    server.closeAllConnections();
    server.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
