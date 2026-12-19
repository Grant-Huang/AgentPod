// #263. Only for MOM-MCP's isolated check_analysis_read_contract.py positive fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

if (process.argv.length !== 4) throw new Error('需要 MOM-MCP 可执行文件和隔离仿真绑定路径');
const command = fs.realpathSync(process.argv[2]);
const binding = fs.realpathSync(process.argv[3]);
const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-263-'));
try {
  process.chdir(dir);
  process.env.AGENTPOD_WORLDS_FILE = path.join(dir, '.agentpod_worlds.json');
  process.env.AGENTPOD_WORLD_POLICY_FILE = path.join(dir, '.agentpod_world_policy.json');
  process.env.AGENTPOD_SITE_CALENDAR_FILE = path.join(dir, '.agentpod_site_calendar.json');
  fs.writeFileSync(process.env.AGENTPOD_WORLDS_FILE, JSON.stringify({
    worlds: [{ id: 'mes', label: 'MOM', type: 'mcp-world', command, args: ['world-adapter', '--binding', binding] }],
  }));
  const { analysisRouter } = await import('../server/analysisCatalog.ts');
  const { getWorldRegistry } = await import('../server/world/config.ts');
  const { testWorldConnection } = await import('../server/world/connectionTest.ts');
  const app = express();
  app.use(express.json());
  app.use('/api/analyses', analysisRouter());
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/analyses`;
    const scope = { line: 'LINE-A', shift: 'SHIFT-0', local_date: '2026-03-08' };
    const run = (body) => fetch(`${url}/shift-capacity/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const { items } = await (await fetch(url)).json();
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'partial');
    assert.equal(items[0].operationId, 'mes.production.read_shift_capacity_snapshot');
    const response = await run(scope);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.scope, scope);
    assert.ok(data.details.processCount > 0);
    assert.equal(data.capacity.status, 'cannot_compute');
    assert.equal(data.verified, false);
    assert.equal(data.time.businessAsOf, '2026-03-08T00:36:00-08:00');
    assert.equal((await run({ ...scope, enterpriseAssets: 'none' })).status, 403);
    await getWorldRegistry().setOperationEnabled('mes', items[0].operationId, false);
    assert.equal((await run(scope)).status, 403);
    console.log(JSON.stringify({ scope, processes: data.details.processCount, businessAsOf: data.time.businessAsOf,
      capacity: data.capacity.status, excluded: 403, disabled: 403 }));
  } finally {
    server.close();
    await getWorldRegistry().close();
  }
} finally {
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
}
