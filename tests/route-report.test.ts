import { ROUTING_RULE_VERSION } from '../src/shared/routingReport.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { buildRouteReport, exportRouteReport, parseRouteReportFilters } from '../server/exec/routeReport.ts';
import type { RouteLogEntry } from '../src/shared/types.ts';

test('路由报表使用有效样本计算分位数，导出逐字段去除运行标识和自由文本', () => {
  const sample: RouteLogEntry = {
    at: '2026-01-11T05:02:03.000Z', conversationId: 'private-conversation',
    messageId: 'private-message', traceId: 'private-trace', taskId: 'private-task',
    reason: 'private-free-text', ruleVersion: '2', ruleId: 'svg', target: 'native',
    source: 'heuristic', outcome: 'failed', resultCode: 'TIMEOUT', modelCalls: 0,
    tokens: 8, routeMs: 10, totalMs: 201, executionPath: ['native'],
  };
  const report = buildRouteReport([sample, { ...sample, totalMs: 12 }, { ...sample, totalMs: undefined }], {
    from: '2026-01-11', to: '2026-01-11', ruleVersion: '2', executionPath: 'native', errorCode: 'TIMEOUT',
  }, 1, 1);
  assert.equal(report.total, 3);
  assert.equal(report.entries.length, 1);
  assert.deepEqual(report.summary.latency.totalMs, { count: 2, p50: 12, p95: 201 });
  assert.deepEqual(report.summary.latency.queueMs, { count: 0, p50: null, p95: null });
  assert.equal(parseRouteReportFilters({ to: '2026-02-30' }), null);
  assert.equal(parseRouteReportFilters({ from: '2026-01-12', to: '2026-01-11' }), null);
  const exported = exportRouteReport([sample], { errorCode: 'TIMEOUT' });
  assert.equal(exported.entries[0].day, '2026-01-11');
  assert.doesNotMatch(JSON.stringify(exported), /private-|05:02:03|traceId|reason|taskId|messageId|conversationId/);
});

const scenarios = [
  { id: 'plain', prompt: '请解释什么是排队。', rule: 'plain_text', target: 'complete', path: 'direct', outcome: 'completed' },
  { id: 'svg', prompt: '请生成一张 SVG 流程图 [replay-svg]', rule: 'svg', target: 'native', path: 'native', outcome: 'completed' },
  { id: 'world', prompt: '查询 MES 工单汇总 [replay-world]', rule: 'world_query', target: 'native', path: 'native', outcome: 'completed' },
  { id: 'pi', prompt: '修复仓库里的代码 bug 并运行测试 [replay-pi]', rule: 'complex', target: 'pi', path: 'native', outcome: 'completed' },
  { id: 'timeout', prompt: '请生成一张 SVG 流程图 [replay-timeout]', rule: 'svg', target: 'native', path: 'native', outcome: 'failed' },
] as const;

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

test('固定五场景两轮 HTTP 回放，按报表汇总追到终态并核对脱敏导出', { timeout: 40_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agentpod-route-replay-'));
  let app: ChildProcess | undefined;
  let logs = '';
  const fakeModel = createServer(async (req, res) => {
    // 上下文窗口探测（GET /models）：假服务不提供
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let text = '';
    for await (const chunk of req) text += chunk;
    const { messages } = JSON.parse(text);
    const prompt = messages.filter((m: { role: string }) => m.role === 'user')
      .map((m: { content: unknown }) => JSON.stringify(m.content)).join(' ');
    if (prompt.includes('[replay-timeout]')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"working"}}]}\n\n');
      const timer = setTimeout(() => res.end(), 1_000);
      res.once('close', () => clearTimeout(timer));
      return;
    }

    const called = messages.some((m: { role: string }) => m.role === 'tool');
    const tool = !called && (prompt.includes('[replay-svg]') ? {
      name: 'create_artifact', arguments: JSON.stringify({
        format: 'svg', title: 'private-svg-title',
        content: '<svg viewBox="0 0 480 320"><rect x="20" y="20" width="300" height="200" fill="#345678"/></svg>',
      }),
    } : prompt.includes('[replay-world]') ? {
      name: 'world_query', arguments: JSON.stringify({
        world_id: 'replay_mes', operation: 'mes.work_order.read_summary', arguments_json: '{}',
      }),
    } : undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ finish_reason: tool ? 'tool_calls' : 'stop', message: {
        role: 'assistant', content: tool ? '' : '固定回放结果',
        tool_calls: tool ? [{ id: 'replay-tool-1', type: 'function', function: tool }] : undefined,
      } }],
      usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
    }));
  });
  t.after(async () => {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    fakeModel.closeAllConnections();
    fakeModel.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const modelPort = await listen(fakeModel);
  const reservation = createServer();
  const port = await listen(reservation);
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const modelBase = `http://127.0.0.1:${modelPort}/v1`;
  const worlds = path.join(dir, 'worlds.json');
  const routeFile = path.join(dir, 'routes.json');
  writeFileSync(worlds, JSON.stringify({ worlds: [{
    id: 'replay_mes', label: 'private-world-label', type: 'mcp-world', command: process.execPath,
    args: [path.resolve('tests/fixtures/fake-world-server.mjs')], env: { CARD: 'on', QUERY: 'on' },
  }] }));
  app = spawn(process.execPath, [path.resolve('server.ts')], {
    cwd: dir,
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(port), AGENTPOD_HOST: '127.0.0.1',
      AGENTPOD_USER: '', AGENTPOD_PASSWORD_HASH: '', AGENTPOD_DIRECT_FIRST: '1', AGENTPOD_PI_ENABLED: '0',
      AGENTPOD_TASKS_FILE: path.join(dir, 'tasks.json'), AGENTPOD_ROUTE_LOG_FILE: routeFile,
      AGENTPOD_WORLDS_FILE: worlds, AGENTPOD_MODEL_FIRST_BYTE_MS: '2000', AGENTPOD_MODEL_IDLE_MS: '150',
      LOCAL_LLM_LIGHTWEIGHT_BASE_URL: modelBase, LOCAL_LLM_ESCALATION_BASE_URL: modelBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout?.on('data', (chunk) => { logs = (logs + chunk).slice(-20_000); });
  app.stderr?.on('data', (chunk) => { logs = (logs + chunk).slice(-20_000); });
  const base = `http://127.0.0.1:${port}`;
  const started = performance.now();
  while (true) {
    const ready = await fetch(base + '/api/routing/report', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (ready?.ok) break;
    assert.ok(performance.now() - started < 10_000 && app.exitCode === null, logs);
    await delay(100);
  }

  const endpoint = { provider: 'local', modelId: 'fixture-model' };
  const get = async (url: string) => {
    const res = await fetch(base + url, { signal: AbortSignal.timeout(4000) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const resolved: Record<string, string> = {};
  for (const round of [1, 2]) {
    for (const s of scenarios) {
      const res = await fetch(base + '/api/chat/stream', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ prompt: s.prompt, conversationId: 'private-replay-conversation', messageId: `${round}-${s.id}`,
          compareRunId: s.id === 'plain' ? 'private-comparison' : undefined,
          settings: { lightweight: endpoint, escalation: endpoint } }),
      });
      assert.equal(res.status, 200);
      const trace = res.headers.get('x-trace-id');
      assert.ok(trace);
      const events = (await res.text()).split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
      const { entries } = await get(`/api/routing/log?traceId=${trace}`);
      assert.equal(entries.length, 1);
      const row = entries[0] as RouteLogEntry;
      assert.deepEqual([row.ruleId, row.target, row.executionPath?.join(' → '), row.outcome],
        [s.rule, s.target, s.path, s.outcome], JSON.stringify({ row, errors: events.filter((e) => e.type === 'error' || e.type === 'tool_result') }));
      assert.ok(row.endedAt && row.metrics && row.metrics.modelCalls >= 1 && row.metrics.modelRequests >= row.metrics.modelCalls);
      if (s.id === 'svg') {
        assert.equal(row.metrics.artifacts, 1);
        assert.equal(row.metrics.toolCalls, 1);
        const artifact = events.find((e) => e.type === 'artifact')?.artifact;
        assert.ok(artifact?.downloadUrl);
        const svg = await fetch(base + artifact.downloadUrl);
        assert.ok(svg.ok && (await svg.text()).includes('<rect'));
      }
      if (s.id === 'world') {
        assert.equal(row.metrics.worldCalls, 1);
        assert.ok(events.some((e) => e.type === 'tool_result' && e.tool === 'world_query' && e.ok));
      }
      if (s.id === 'pi') assert.ok(row.transitions?.includes('pi_unavailable'));
      if (s.id === 'timeout') assert.equal(row.resultCode, 'TIMEOUT');
      resolved[s.id] = trace;
      t.diagnostic(`第 ${round} 轮 ${s.id}: ${s.target} / ${s.path} / ${row.resultCode ?? row.outcome}`);
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const feedback = await fetch(base + '/api/routing/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ traceId: resolved.plain, action: 'adopted' }),
    });
    assert.equal(feedback.status, 204);
  }
  const report = await get('/api/routing/report');
  assert.deepEqual([report.total, report.summary.failed, report.summary.timedOut], [10, 2, 2]);
  const subset = await get('/api/routing/report?ruleVersion=' + ROUTING_RULE_VERSION + '&executionPath=native&ruleId=svg&errorCode=TIMEOUT');
  assert.equal(subset.total, 2);
  assert.equal(subset.groups[0].latency.totalMs.count, 2);
  const hit = await get(`/api/routing/log?traceId=${subset.entries[0].traceId}`);
  assert.deepEqual(hit.entries[0], subset.entries[0]);
  const exported = await get('/api/routing/export?executionPath=native');
  assert.equal(exported.entries.length, 8);
  assert.doesNotMatch(JSON.stringify(exported), /private-|traceId|taskId|reason|fixture-model|replay_mes/);
  assert.equal((await get(`/api/routing/log?traceId=${resolved.plain}`)).entries[0].adopted, true);
  if (process.env.AGENTPOD_REPLAY_ROUTE_OUTPUT) copyFileSync(routeFile, process.env.AGENTPOD_REPLAY_ROUTE_OUTPUT);
});
