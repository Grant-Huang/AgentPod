import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

it('部署监控每四次跳过重报停摆，独立探测网关漂移，新提交清除停摆', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agentpod-deploy-monitor-'));
  const state = path.join(directory, 'failure.json');
  const commit = 'a'.repeat(40);
  const next = 'b'.repeat(40);
  let provider = 'local';
  let probes = 0;
  const server = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/api/gateway/providers');
    probes += 1;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      defaults: {
        lightweight: { provider, modelId: 'small' },
        escalation: { provider: 'local', modelId: 'heavy' },
      },
    }));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const monitor = path.resolve(import.meta.dirname, '../scripts/deploy-monitor.mjs');
    const run = async (action: string, sha = commit, ...args: string[]) =>
      (await execFile(process.execPath, [monitor, action, '--state', state, '--commit', sha, '--port', String(address.port), ...args])).stderr;

    assert.equal(await run('tick'), '');
    assert.match(await run('fail', commit, '--step', '构建'), /a{40}.*构建.*0 分钟/);
    assert.equal(await run('fail', commit, '--step', '构建'), '');
    assert.equal(await run('tick'), '');
    assert.equal(await run('tick'), '');
    provider = 'gemini';
    const drift = await run('tick');
    assert.match(drift, /档位漂移.*lightweight=gemini\/small.*escalation=local\/heavy/);
    assert.doesNotMatch(drift, /停摆/);
    provider = 'local';
    assert.match(await run('tick'), /停摆.*构建/);
    assert.equal(await run('tick'), '');
    assert.equal(await run('tick', next), '');
    assert.match(await run('fail', commit, '--step', '验证'), /停摆.*验证/);
    assert.equal(probes, 7);
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
