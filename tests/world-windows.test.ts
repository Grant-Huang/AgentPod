// 统一时间段的完整取材流程。单独一个文件：来源配置在同一进程里只加载一次
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldwindows-'));
after(async () => {
  await (await import('../server/world/index.ts')).getWorldRegistry().close().catch(() => {});
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('取材走完整流程：默认时间段不同的重读成同一段；起点取整被拒的自动改好；重复的一份去掉；提问说了时间就不动', async () => {
  const fake = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
  process.chdir(dir);
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [fake], env: { CARD: 'on', QUERY: 'on', ATTAINMENT: 'on', WINDOWS: 'on' } }] }));
  const { gatherWorld } = await import('../server/exec/dataMaterials.ts');
  const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');
  const run = async (prompt: string, calls: [string, object][]) => {
    const left = [...calls];
    const server = createServer(async (req, res) => {
      for await (const _ of req) { /* 读完请求 */ }
      if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
      const next = left.shift();
      const tool_calls = next && [{ id: 'c' + left.length, type: 'function', function: { name: 'world_query', arguments: JSON.stringify({ world_id: 'mes', operation: next[0], arguments_json: JSON.stringify(next[1]) }) } }];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: tool_calls ? '' : '完成', ...(tool_calls ? { tool_calls } : {}) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
    try {
      const g = await gatherWorld({ prompt, docs: [], settings: DEFAULT_GATEWAY_SETTINGS, endpoint, toolEndpoint: endpoint, tables: [], disabledTables: [], schema: '', emit: () => {}, record: () => {} } as unknown as Parameters<typeof gatherWorld>[0]);
      assert.equal(new Set(g.docs.map((d) => d.docId)).size, g.docs.length, '素材编号不能重复');
      return { problems: g.problems, docs: g.docs.map((d) => d.fullText), reads: g.reads!.map((r) => r.args.operation) };
    } finally { server.closeAllConnections(); server.close(); }
  };
  const [yields, losses] = ['mes.quality.yield', 'mes.equipment.losses'];
  const same = await run('从MES取数写设备报告', [[yields, {}], [losses, {}]]);
  assert.deepEqual(same.reads, [yields, losses]);
  assert.ok(same.docs.every((d) => /M2.*seen=390/.test(d) && !d.includes('时间段不同')), same.docs.join('\n'));
  const rounded = await run('从MES取数写设备报告', [[yields, {}], [losses, { from: '2026-12-20T17:00:00Z' }]]);
  assert.deepEqual(rounded.problems, []);
  assert.match(rounded.docs[1], /seen=390/);
  const twice = await run('从MES取数写设备报告', [[yields, {}], [losses, {}], [losses, { from: '2026-12-20T17:01:00.000Z' }]]);
  assert.deepEqual(twice.reads, [yields, losses]);
  assert.match(twice.docs[1], /seen=390/);
  const asked = await run('从MES取近1天的数据写设备报告', [[yields, {}], [losses, {}]]);
  assert.match(asked.docs[1], /seen=60/);
  assert.match(asked.docs[1], /时间段不同/);
});
