import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { currentTraceId, traceStage, withTrace } from '../server/observability.ts';

test('nested asynchronous stages share the trace and omit raw errors', async (t) => {
  const records: Array<Record<string, unknown>> = [];
  t.mock.method(console, 'info', (line: string) => records.push(JSON.parse(line)));
  await assert.rejects(withTrace('desktop-test', () =>
    traceStage('desktop.child', async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(currentTraceId(), 'desktop-test');
      return traceStage('desktop.world.query', () => {
        throw new DOMException('sensitive text', 'TimeoutError');
      });
    })));
  assert.equal(currentTraceId(), undefined);
  assert.deepEqual(records.map(({ traceId, outcome, code }) => [traceId, outcome, code]),
    [['desktop-test', 'timeout', 'TIMEOUT'], ['desktop-test', 'timeout', 'TIMEOUT']]);
  assert.equal(records[0].parentSpanId, records[1].spanId);
  assert.equal(JSON.stringify(records).includes('sensitive text'), false);
});

test('route decision and final actual path are queryable in a fresh process', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'route-trace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (source: string) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      env: { ...process.env, AGENTPOD_ROUTE_LOG_FILE: path.join(dir, 'routes.json') },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run(`
    import { logRoute, patchRoute } from './server/exec/routelog.ts';
    logRoute({at: new Date().toISOString(), traceId: 'svg-test', conversationId: 'c', messageId: 'm',
      taskId: 'task', target: 'pi', plannedTier: 'native', source: 'heuristic', reason: 'test',
      routeMs: 1, modelCalls: 0, tokens: 0, executionPath: [], outcome: 'queued'});
    patchRoute('task', {endedAt: new Date().toISOString(), outcome: 'failed', resultCode: 'TIMEOUT',
      totalMs: 20, executionPath: ['native']});
  `);
  const records = JSON.parse(run(`
    import { getRouteLog } from './server/exec/routelog.ts';
    console.log(JSON.stringify(getRouteLog(1, 'svg-test')));
  `));
  assert.equal(records.length, 1);
  const [entry] = records;
  assert.equal(entry.target, 'pi');
  assert.deepEqual(entry.executionPath, ['native']);
  assert.equal(entry.outcome, 'failed');
  assert.equal(entry.resultCode, 'TIMEOUT');
  assert.equal(entry.totalMs, 20);
});
