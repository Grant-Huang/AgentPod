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
  let localDefaults = { lightweight: true, escalation: true };
  let includeTiers = true;
  let probes = 0;
  const server = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/api/health?tiers=1');
    assert.equal(req.headers.cookie, undefined);
    probes += 1;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      ok: true,
      ...(includeTiers ? { localDefaults } : {}),
    }));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    const monitor = path.resolve(import.meta.dirname, '../scripts/deploy-monitor.mjs');
    const run = async (action: string, sha = commit, ...args: string[]) =>
      (await execFile(process.execPath, [monitor, action, '--state', state, '--commit', sha, '--port', String(address.port), ...args], {
        env: { ...process.env, AGENTPOD_DEPLOY_PROBE_COOKIE: 'old-setting=test-only' },
      })).stderr;

    assert.equal(await run('tick'), '');
    assert.match(await run('fail', commit, '--step', '构建'), /a{40}.*构建.*0 分钟/);
    assert.equal(await run('fail', commit, '--step', '构建'), '');
    assert.equal(await run('tick'), '');
    assert.equal(await run('tick'), '');
    localDefaults = { lightweight: false, escalation: true };
    const drift = await run('tick');
    assert.match(drift, /档位漂移.*lightweight/);
    assert.doesNotMatch(drift, /escalation/);
    assert.doesNotMatch(drift, /停摆/);
    localDefaults = { lightweight: true, escalation: true };
    assert.match(await run('tick'), /停摆.*构建/);
    assert.equal(await run('tick'), '');
    assert.equal(await run('tick', next), '');
    assert.match(await run('fail', commit, '--step', '验证'), /停摆.*验证/);
    includeTiers = false;
    const unavailable = await run('tick');
    assert.match(unavailable, /无法检查网关默认档位/);
    assert.doesNotMatch(unavailable, /档位漂移/);
    assert.equal(probes, 8);
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('状态文件父目录不存在时 deploy-monitor fail 自动创建目录并写入状态', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agentpod-deploy-monitor-mkdir-'));
  const nestedState = path.join(directory, 'nested', 'logs', 'failure.json');
  const monitor = path.resolve(import.meta.dirname, '../scripts/deploy-monitor.mjs');
  const commit = 'c'.repeat(40);
  try {
    const { stderr } = await execFile(process.execPath, [
      monitor,
      'fail',
      '--state',
      nestedState,
      '--commit',
      commit,
      '--step',
      '构建',
    ]);
    assert.match(stderr, /c{40}.*构建/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
