/**
 * 只读调用预算：鉴权失败不重试，限流最多再试两次，连续失败隔离，禁用工具不碰后端。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import {
  classifyWorldFailure,
  clearWorldIsolation,
  describeConnectionStages,
  ISOLATE_COOLDOWN_MS,
  isToolIsolated,
  inspectReadSample,
  listLogicalCalls,
  recordAccessVerification,
  resetCallBudgetForTests,
  runReadWithBudget,
  summarizeCallMetrics,
} from '../server/world/callBudget.ts';
import { WorldError } from '../server/world/errors.ts';
import { FileWorldPolicy, McpStdioCaller, McpWorldClient, WorldRegistry, type WorldBackend } from '../server/world/index.ts';
import { ReferenceLedger } from '../server/world/queryGuard.ts';

afterEach(() => resetCallBudgetForTests());

describe('只读调用预算', () => {
  it('401 立即停止，429 后成功只再试，持续超时记为超时', async () => {
    let authCalls = 0;
    await assert.rejects(
      runReadWithBudget({
        worldId: 'w',
        operation: 'read',
        version: 'r1',
        retryDelayMs: 0,
        call: async () => {
          authCalls += 1;
          throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务拒绝了访问凭据（HTTP 401）：请核对 tokenEnv 指向的令牌值与目标服务一致');
        },
      }),
    );
    assert.equal(authCalls, 1);
    assert.equal(classifyWorldFailure(new WorldError('WORLD_UNAVAILABLE', 'HTTP 401')), 'auth');

    let rateCalls = 0;
    const value = await runReadWithBudget({
      worldId: 'w',
      operation: 'read',
      version: 'r1',
      retryDelayMs: 0,
      call: async () => {
        rateCalls += 1;
        if (rateCalls < 3) throw new WorldError('WORLD_UNAVAILABLE', '来源限流 HTTP 429');
        return { items: [{ id: '1' }] };
      },
      isEmpty: (row) => row.items.length === 0,
    });
    assert.equal(rateCalls, 3);
    assert.equal(value.items.length, 1);

    let timeoutCalls = 0;
    await assert.rejects(
      runReadWithBudget({
        worldId: 'w',
        operation: 'slow',
        version: 'r1',
        retryDelayMs: 0,
        call: async () => {
          timeoutCalls += 1;
          throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务超过 1000 毫秒没有回应');
        },
      }),
    );
    assert.equal(timeoutCalls, 3);

    const rows = listLogicalCalls();
    assert.equal(rows[0]?.attempts, 1);
    assert.equal(rows[0]?.finalOutcome, 'auth');
    assert.equal(rows[1]?.firstOutcome, 'rate_limit');
    assert.equal(rows[1]?.finalOutcome, 'success');
    assert.equal(rows[1]?.attempts, 3);
    assert.equal(rows[2]?.finalOutcome, 'timeout');
    const text = JSON.stringify(rows);
    assert.equal(text.includes('token'), false);
    assert.equal(text.includes('http://'), false);
  });

  it('合法空集单列，字段变更与单位不一致判失败', async () => {
    const empty = inspectReadSample({
      expectedFields: ['order_id'],
      fields: ['order_id'],
      rows: [],
      unit: '件',
      expectedUnit: '件',
      paginated: true,
      cursor: null,
    });
    assert.equal(empty.ok, true);
    assert.equal(empty.empty, true);

    const changed = inspectReadSample({
      expectedFields: ['order_id', 'qty'],
      fields: ['order_id'],
      rows: [{ order_id: 'A' }],
      unit: 'kg',
      expectedUnit: '件',
    });
    assert.equal(changed.ok, false);
    assert.ok(changed.problems.some((item) => item.includes('qty')));
    assert.ok(changed.problems.some((item) => item.includes('单位')));

    await runReadWithBudget({
      worldId: 'w',
      operation: 'empty',
      version: 'r1',
      call: async () => ({ items: [] as unknown[] }),
      isEmpty: (row) => row.items.length === 0,
    });
    const metrics = summarizeCallMetrics();
    assert.equal(metrics.samples, 1);
    assert.equal(metrics.emptyRate, 1);
    assert.equal(metrics.finalSuccessRate, 1);
  });

  it('连续失败三次后隔离该工具，成功验证后恢复', async () => {
    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(
        runReadWithBudget({
          worldId: 'w',
          operation: 'flaky',
          version: 'r1',
          retryDelayMs: 0,
          call: async () => {
            throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务超过 1000 毫秒没有回应');
          },
        }),
      );
    }
    let called = 0;
    await assert.rejects(
      runReadWithBudget({
        worldId: 'w',
        operation: 'flaky',
        version: 'r1',
        call: async () => {
          called += 1;
          return 1;
        },
      }),
      (error: unknown) => error instanceof WorldError && error.code === 'WORLD_UNAVAILABLE' && error.message.includes('已暂停'),
    );
    assert.equal(called, 0);
    clearWorldIsolation('w');
    const restored = await runReadWithBudget({
      worldId: 'w',
      operation: 'flaky',
      version: 'r1',
      call: async () => {
        called += 1;
        return 1;
      },
    });
    assert.equal(restored, 1);
    assert.equal(called, 1);
  });

  it('冷却期满后自动试探：失败只打一次并重新冷却，并发只放行一个，成功即恢复', async () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    try {
      let calls = 0;
      let down = true;
      const read = () => runReadWithBudget({
        worldId: 'w', operation: 'auto', version: 'r1', retryDelayMs: 0,
        call: async () => {
          calls += 1;
          if (down) throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务超过 1000 毫秒没有回应');
          return 'ok';
        },
      });
      for (let i = 0; i < 3; i += 1) await assert.rejects(read());
      assert.equal(isToolIsolated('w', 'auto'), true);

      // 来源仍未恢复：试探只发一次请求（不重试），随后重新冷却
      mock.timers.tick(ISOLATE_COOLDOWN_MS);
      assert.equal(isToolIsolated('w', 'auto'), false);
      calls = 0;
      await assert.rejects(read(), /没有回应/);
      assert.equal(calls, 1);
      await assert.rejects(read(), /已暂停/);
      assert.equal(calls, 1);

      // 来源恢复：并发的两次调用只放行一个试探，成功后全部恢复，不需要人工操作
      mock.timers.tick(ISOLATE_COOLDOWN_MS);
      down = false;
      const [first, second] = await Promise.allSettled([read(), read()]);
      assert.equal(first.status, 'fulfilled');
      assert.equal(second.status, 'rejected');
      assert.equal(await read(), 'ok');
      assert.equal(isToolIsolated('w', 'auto'), false);
    } finally {
      mock.timers.reset();
    }
  });

  it('刷新世界后立即解除暂停，不必等冷却', async () => {
    let down = true;
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', domain: 'mes', backend: {
      capabilities: async () => ({ accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [] }),
      observe: async () => {
        if (down) throw new WorldError('WORLD_UNAVAILABLE', '来源已断开');
        return { asOf: '2026-12-11T00:00:00Z', consistency: 'consistent', cursor: null, objects: [] };
      },
      close: async () => {},
    } });
    const read = () => reg.observe('w', { selection: { type: 'work_order' } });
    for (let i = 0; i < 3; i += 1) await assert.rejects(read());
    down = false;
    await assert.rejects(read(), /已暂停/);
    await reg.refresh('w');
    assert.deepEqual((await read()).objects, []);
    await reg.close();
  });

  it('连通失败时工具验证未做，工具失败时能力不可用', () => {
    assert.deepEqual(
      describeConnectionStages({ ok: false, checks: [{ id: 'C01', status: 'fail' }] }),
      { connectivity: 'fail', toolVerification: 'skip', capabilityAvailability: 'unavailable' },
    );
    assert.deepEqual(
      describeConnectionStages({ ok: false, checks: [{ id: 'C01', status: 'pass' }, { id: 'C07', status: 'fail' }] }),
      { connectivity: 'pass', toolVerification: 'fail', capabilityAvailability: 'unavailable' },
    );
  });
});

describe('禁用工具后的旧调用', () => {
  it('关闭一项查询后旧会话被拒绝且不改用其他工具，未关闭的查询仍可用', async () => {
    const fake = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
    const caller = await McpStdioCaller.spawn(process.execPath, [fake], { env: { CARD: 'on', QUERY: 'on' } });
    const client = new McpWorldClient(caller);
    const policy = new FileWorldPolicy(null);
    const reg = new WorldRegistry(policy);
    reg.register({ worldId: 'w', label: 'W', backend: client });
    const refs = new ReferenceLedger();
    try {
      policy.setOpEnabled('w', 'mes.work_order.find', false);
      let findCalls = 0;
      const original = client.query.bind(client);
      client.query = async (req) => {
        if (req.operation === 'mes.work_order.find') findCalls += 1;
        return original(req);
      };
      await assert.rejects(
        reg.query('w', { operation: 'mes.work_order.find', arguments: { order_number: 'WO-1' } }, { refs }),
        (error: unknown) => error instanceof WorldError && error.code === 'ACCESS_DENIED',
      );
      assert.equal(findCalls, 0);
      const other = await reg.query('w', { operation: 'mes.work_order.read_summary', arguments: {} }, { refs });
      assert.ok(other.data);
    } finally {
      await reg.close();
    }
  });
});

describe('假世界只读故障', () => {
  it('401 不重试，429 后成功，持续超时三次，空列表与缺字段分开，指标不含地址', async () => {
    const fake = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
    const caller = await McpStdioCaller.spawn(process.execPath, [fake], { env: { CARD: 'on', QUERY: 'on' } });
    const inner = new McpWorldClient(caller);
    const counts = { observe: 0, query: 0 };
    let mode: 'auth' | 'rate' | 'timeout' | 'empty' | 'fields' | 'ok' = 'ok';
    let rateLeft = 2;
    const backend: WorldBackend = {
      capabilities: () => inner.capabilities(),
      observe: async (req) => {
        counts.observe += 1;
        if (mode === 'auth') throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务拒绝了访问凭据（HTTP 401）：请核对 tokenEnv 指向的令牌值与目标服务一致');
        if (mode === 'rate') {
          if (rateLeft > 0) {
            rateLeft -= 1;
            throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务返回 HTTP 429');
          }
        }
        if (mode === 'timeout') throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务超过 1000 毫秒没有回应');
        const result = await inner.observe(req);
        if (mode === 'empty') return { ...result, objects: [] };
        return result;
      },
      query: async (req) => {
        counts.query += 1;
        const result = await inner.query(req);
        if (mode === 'fields') return { ...result, data: {} };
        if (mode === 'empty') return { ...result, data: { items: [] } };
        return result;
      },
      close: () => inner.close(),
    };
    const reg = new WorldRegistry();
    reg.register({ worldId: 'w', label: 'W', backend });
    const refs = new ReferenceLedger();
    try {
      mode = 'auth';
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }), (error: unknown) => error instanceof WorldError && /401/.test(error.message));
      assert.equal(counts.observe, 1);

      mode = 'rate';
      rateLeft = 2;
      const recovered = await reg.observe('w', { selection: { type: 'work_order' } });
      assert.ok(recovered.objects.length > 0);
      assert.equal(counts.observe, 4);

      mode = 'timeout';
      const beforeTimeout = counts.observe;
      await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }), (error: unknown) => error instanceof WorldError && /没有回应/.test(error.message));
      assert.equal(counts.observe - beforeTimeout, 3);

      mode = 'empty';
      const empty = await reg.observe('w', { selection: { type: 'work_order' } });
      assert.equal(empty.objects.length, 0);
      const emptyQuery = await reg.query('w', { operation: 'mes.work_order.read_summary', arguments: {} }, { refs });
      assert.deepEqual(emptyQuery.data.items, []);

      mode = 'ok';
      const baseline = await reg.query('w', { operation: 'mes.work_order.read_summary', arguments: {} }, { refs });
      assert.equal(baseline.data.total, 3);
      mode = 'fields';
      const beforeFields = counts.query;
      await assert.rejects(
        reg.query('w', { operation: 'mes.work_order.read_summary', arguments: {} }, { refs }),
        (error: unknown) => error instanceof WorldError && error.code === 'INVALID_SOURCE_RESPONSE' && /total/.test(error.message),
      );
      assert.equal(counts.query - beforeFields, 1);

      recordAccessVerification('w', true);
      const metrics = summarizeCallMetrics();
      assert.equal(metrics.firstAccessPassRate, 1);
      assert.equal(metrics.analysisCompletionRate, null);
      assert.ok(metrics.samples >= 6);
      assert.ok(metrics.emptyRate > 0);
      assert.ok(metrics.suggestedGates.minSamples === 30);
      const dumped = JSON.stringify({ metrics, calls: listLogicalCalls() });
      assert.equal(dumped.includes('token'), false);
      assert.equal(dumped.includes('http://'), false);
      assert.equal(dumped.includes('127.0.0.1'), false);
    } finally {
      await reg.close();
    }
  });
});

it('共享时限截断未返回的调用，不用迟到结果更新字段基线', async () => {
  let release!: () => void;
  let checks = 0;
  const late = new Promise<void>(resolve => { release = resolve; });
  await assert.rejects(runReadWithBudget({
    worldId: 'late', operation: 'query', version: '1', deadlineMs: 15,
    call: () => late, validate: () => { checks++; },
  }), /超时/);
  release();
  await late;
  assert.equal(checks, 0);
  assert.equal(listLogicalCalls()[0].attempts, 1);
});

it('固定 HTTP 404 错误和超出剩余预算的退避均不重试', async () => {
  for (const code of [404, 429]) {
    let calls = 0;
    await assert.rejects(runReadWithBudget({
      worldId: 'test', operation: 'read', version: '1', deadlineMs: 100,
      retryDelayMs: code === 404 ? 0 : 500,
      call: async () => { calls++; throw new WorldError('WORLD_UNAVAILABLE', 'HTTP ' + code); },
    }));
    assert.equal(calls, 1);
  }
});
