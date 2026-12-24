/**
 * 桌面读调用的服务端频率限制：纯逻辑（假时钟）+ 经 invokeManifestOperation / HTTP 的集成。
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { DESKTOP_WRITE_NOT_ENABLED_CODE, type DesktopManifest } from '../src/shared/desktopTypes.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import {
  DesktopInvokeThrottle,
  MAX_CALLS_PER_MINUTE,
  MAX_REFRESH_SEC,
  MAX_SOURCE_CALLS_PER_MINUTE,
  MIN_REFRESH_FLOOR_SEC,
  effectiveMinIntervalSec,
  paramsFingerprint,
  resetDesktopThrottleForTests,
} from '../server/desktopThrottle.ts';
import { DesktopStore, invokeManifestOperation } from '../server/desktops.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

describe('effectiveMinIntervalSec / paramsFingerprint', () => {
  it('间隔不低于下限、不高于上限，Manifest 声明值夹在中间；非法值按 0 处理', () => {
    assert.equal(effectiveMinIntervalSec(undefined), MIN_REFRESH_FLOOR_SEC);
    assert.equal(effectiveMinIntervalSec(0), MIN_REFRESH_FLOOR_SEC);
    assert.equal(effectiveMinIntervalSec(1), MIN_REFRESH_FLOOR_SEC);
    assert.equal(effectiveMinIntervalSec(30), 30);
    assert.equal(effectiveMinIntervalSec(3600), MAX_REFRESH_SEC);
    assert.equal(effectiveMinIntervalSec(Number.NaN), MIN_REFRESH_FLOOR_SEC);
  });

  it('参数指纹与键顺序无关，值不同则不同', () => {
    assert.equal(paramsFingerprint({ a: 1, b: 'x' }), paramsFingerprint({ b: 'x', a: 1 }));
    assert.notEqual(paramsFingerprint({ a: 1 }), paramsFingerprint({ a: 2 }));
    assert.notEqual(paramsFingerprint({ a: 1 }), paramsFingerprint({}));
  });
});

describe('DesktopInvokeThrottle（假时钟）', () => {
  let t = 0;
  let th: DesktopInvokeThrottle;
  beforeEach(() => {
    t = 1_000_000;
    th = new DesktopInvokeThrottle(() => t);
  });

  it('相同调用在间隔内被拒绝并给出剩余秒数，到点后放行', () => {
    assert.deepEqual(th.check('i1', 'b1', 'fp', 5), { ok: true });
    t += 2000;
    const r = th.check('i1', 'b1', 'fp', 5);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.reason, 'identical');
      assert.equal(r.retryAfterSec, 3);
    }
    t += 3000;
    assert.deepEqual(th.check('i1', 'b1', 'fp', 5), { ok: true });
  });

  it('被拒绝的调用不延长封锁：反复重试也在原定时间点放行', () => {
    assert.equal(th.check('i1', 'b1', 'fp', 5).ok, true);
    for (let k = 0; k < 4; k += 1) {
      t += 1000;
      assert.equal(th.check('i1', 'b1', 'fp', 5).ok, false);
    }
    t += 1000; // 距首次调用共 5 秒
    assert.equal(th.check('i1', 'b1', 'fp', 5).ok, true);
  });

  it('不同参数、不同绑定、不同页面实例互不影响', () => {
    assert.equal(th.check('i1', 'b1', 'fpA', 5).ok, true);
    assert.equal(th.check('i1', 'b1', 'fpB', 5).ok, true);
    assert.equal(th.check('i1', 'b2', 'fpA', 5).ok, true);
    assert.equal(th.check('i2', 'b1', 'fpA', 5).ok, true);
  });

  it('每次换参数也绕不过：同一绑定每分钟总调用数有上限，窗口滑过后恢复', () => {
    for (let k = 0; k < MAX_CALLS_PER_MINUTE; k += 1) {
      assert.equal(th.check('i1', 'b1', `fp${k}`, 5).ok, true, `第 ${k + 1} 次应放行`);
    }
    const over = th.check('i1', 'b1', 'fpX', 5);
    assert.equal(over.ok, false);
    if (!over.ok) {
      assert.equal(over.reason, 'budget');
      assert.ok(over.retryAfterSec >= 1 && over.retryAfterSec <= 60);
    }
    // 其他绑定不受影响
    assert.equal(th.check('i1', 'b2', 'fpX', 5).ok, true);
    t += 61_000;
    assert.equal(th.check('i1', 'b1', 'fpX', 5).ok, true);
  });
});

describe('经 invokeManifestOperation 的集成', () => {
  let now = 0;
  /** 真正打到外部世界的查询次数 */
  let sourceCalls = 0;
  /** 不为 null 时查询先等它，用来模拟进行中的读取 */
  let hold: Promise<void> | null = null;
  const makeReg = () => {
    const reg = new WorldRegistry();
    const backend: WorldBackend = {
      async capabilities() {
        return {
          accessMode: 'writable',
          objectTypes: ['work_order'],
          eventKinds: [],
          snapshotConsistency: 'consistent',
          actions: [],
          card: {
            cardVersion: '1.2',
            cardRevision: 'rev1',
            domain: { id: 'mes', label: '制造执行' },
            source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
            identifiers: [{ kind: 'work_order', label: '工单', objectTypes: ['work_order'], field: 'order_no' }],
            operations: [
              { id: 'wo_detail', label: '查工单详情', capability: 'production', kind: 'query', status: 'enabled', maturity: 'verified', freshness: { mode: 'live' }, parameters: [{ name: 'order_no', type: 'string', required: true }] },
              { id: 'wo_report', label: '工单报工写入', capability: 'production', kind: 'write', status: 'enabled' },
            ],
          },
        };
      },
      async observe() {
        return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [] };
      },
      async query(req) {
        sourceCalls += 1;
        if (hold) await hold;
        return { operation: req.operation, asOf: '2026-12-11T10:00:01Z', data: { order_no: req.arguments.order_no }, truncated: false };
      },
      async close() {},
    };
    reg.register({ worldId: 'mes', label: '仿真 MES', backend });
    return reg;
  };
  const manifest = (refreshIntervalSec?: number): DesktopManifest => ({
    worldIds: ['mes'],
    operations: [
      { id: 'wo_detail', worldId: 'mes', operationId: 'wo_detail', label: '查工单', mode: 'query', access: 'read' },
      { id: 'wo_report', worldId: 'mes', operationId: 'wo_report', label: '报工', mode: 'write', access: 'write' },
    ],
    intents: [],
    acceptsParams: ['order_no'],
    ...(refreshIntervalSec === undefined ? {} : { refreshIntervalSec }),
  });

  beforeEach(() => {
    now = 5_000_000;
    sourceCalls = 0;
    hold = null;
    resetDesktopThrottleForTests(() => now);
  });

  const readAs = (reg: WorldRegistry, page: string, orderNo = 'WO-1') =>
    invokeManifestOperation(manifest(), reg, { bindingId: 'wo_detail', params: { order_no: orderNo }, mode: 'runtime', runSessionId: page }, 'd1:v1');

  it('多开页面：10 个页面同时做相同读取只打一次来源，都拿到结果和同一个接收时间', async () => {
    const reg = makeReg();
    let release = () => {};
    hold = new Promise((r) => { release = r; });
    const pending = Array.from({ length: 10 }, (_, k) => readAs(reg, `p${k}`));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const all = await Promise.all(pending);
    assert.deepEqual(all.map((r) => r.status), Array(10).fill(200));
    assert.equal(sourceCalls, 1);
    assert.equal(new Set(all.map((r) => r.body.received_at)).size, 1);
    // 稍后再打开的页面仍共用，接收时间不变；参数不同则另读；到 5 秒重新读
    now += 4000;
    assert.equal((await readAs(reg, 'late')).body.received_at, all[0].body.received_at);
    assert.equal(sourceCalls, 1);
    await readAs(reg, 'late', 'WO-2');
    assert.equal(sourceCalls, 2);
    now += 1000;
    await readAs(reg, 'later');
    assert.equal(sourceCalls, 3);
  });

  it('多开页面且参数各不相同：来源总量有上限，被拒后不占用页面自己的额度', async () => {
    const reg = makeReg();
    for (let k = 0; k < MAX_SOURCE_CALLS_PER_MINUTE; k += 1) assert.equal((await readAs(reg, `p${k % 10}`, `WO-${k}`)).status, 200);
    const over = await readAs(reg, 'extra', 'WO-X');
    assert.equal(over.status, 429);
    assert.equal(over.body.code, 'RATE_LIMITED');
    assert.equal(over.body.retry_after_sec, 60);
    assert.equal(sourceCalls, MAX_SOURCE_CALLS_PER_MINUTE);
    assert.match((await readAs(reg, 'extra', 'WO-X')).body.error ?? '', /同时打开的页面过多/, '重试不会变成“相同调用过于频繁”');
    now += 60_000;
    assert.equal((await readAs(reg, 'extra', 'WO-X')).status, 200);
  });

  it('断开重连后不共用旧结果；失败也不共用给后来的页面', async () => {
    const reg = makeReg();
    await readAs(reg, 'a');
    await reg.refresh('mes'); // 来源会话随之更换
    await readAs(reg, 'b');
    assert.equal(sourceCalls, 2);
    const th = resetDesktopThrottleForTests(() => now);
    await assert.rejects(th.readSource(reg, 'op', 'k', async () => { throw new Error('x'); }));
    assert.equal((await th.readSource(reg, 'op', 'k', async () => 1)).value, 1);
  });

  it('相同读调用连续两次：第二次 429 RATE_LIMITED 且带 retry_after_sec；到点后放行', async () => {
    const reg = makeReg();
    const req = { bindingId: 'wo_detail', params: { order_no: 'WO-1' }, mode: 'runtime' as const, runSessionId: 's1' };
    const a = await invokeManifestOperation(manifest(), reg, req, 'd1:v1');
    assert.equal(a.status, 200);
    const b = await invokeManifestOperation(manifest(), reg, req, 'd1:v1');
    assert.equal(b.status, 429);
    assert.equal(b.body.code, 'RATE_LIMITED');
    assert.equal(b.body.retry_after_sec, 5);
    now += 5000;
    assert.equal((await invokeManifestOperation(manifest(), reg, req, 'd1:v1')).status, 200);
  });

  it('参数不同不算相同调用；不同页面实例（runSessionId）互不影响', async () => {
    const reg = makeReg();
    const base = { bindingId: 'wo_detail', mode: 'runtime' as const };
    assert.equal((await invokeManifestOperation(manifest(), reg, { ...base, params: { order_no: 'WO-1' }, runSessionId: 's1' }, 'd1:v1')).status, 200);
    assert.equal((await invokeManifestOperation(manifest(), reg, { ...base, params: { order_no: 'WO-2' }, runSessionId: 's1' }, 'd1:v1')).status, 200);
    assert.equal((await invokeManifestOperation(manifest(), reg, { ...base, params: { order_no: 'WO-1' }, runSessionId: 's2' }, 'd1:v1')).status, 200);
  });

  it('Manifest 声明更大的 refreshIntervalSec 时按它限制；声明过大按上限夹住', async () => {
    const reg = makeReg();
    const req = { bindingId: 'wo_detail', params: { order_no: 'WO-1' }, mode: 'runtime' as const, runSessionId: 's1' };
    await invokeManifestOperation(manifest(30), reg, req, 'd1:v1');
    const b = await invokeManifestOperation(manifest(30), reg, req, 'd1:v1');
    assert.equal(b.status, 429);
    assert.equal(b.body.retry_after_sec, 30);
    now += 30_000;
    assert.equal((await invokeManifestOperation(manifest(30), reg, req, 'd1:v1')).status, 200);

    resetDesktopThrottleForTests(() => now);
    await invokeManifestOperation(manifest(3600), reg, req, 'd1:v1');
    const c = await invokeManifestOperation(manifest(3600), reg, req, 'd1:v1');
    assert.equal(c.body.retry_after_sec, MAX_REFRESH_SEC);
  });

  it('白名单拒绝、写操作拒绝与 Dry-run 都在限流之前返回，不消耗额度也不会被 429 取代', async () => {
    const reg = makeReg();
    for (let k = 0; k < 3; k += 1) {
      const denied = await invokeManifestOperation(manifest(), reg, { bindingId: 'nope', mode: 'runtime', runSessionId: 's1' }, 'd1:v1');
      assert.equal(denied.status, 403);
      const write = await invokeManifestOperation(manifest(), reg, { bindingId: 'wo_report', params: { a: 1 }, mode: 'runtime', runSessionId: 's1' }, 'd1:v1');
      assert.equal(write.status, 403);
      assert.equal(write.body.code, DESKTOP_WRITE_NOT_ENABLED_CODE);
      const dry = await invokeManifestOperation(manifest(), reg, { bindingId: 'wo_report', params: { a: 1 }, mode: 'preview', runSessionId: 's1' }, 'd1:v1');
      assert.equal(dry.status, 200);
      assert.equal(dry.body.dryRun, true);
    }
    // 这些都没占用读调用的额度
    const read = await invokeManifestOperation(manifest(), reg, { bindingId: 'wo_detail', params: { order_no: 'WO-1' }, mode: 'runtime', runSessionId: 's1' }, 'd1:v1');
    assert.equal(read.status, 200);
  });
});

describe('/api/desktops/:id/invoke 与 /preview-invoke 的 429 与 Retry-After 头', () => {
  let server: import('node:http').Server;
  let baseUrl = '';
  let deskId = '';

  before(async () => {
    const reg = new WorldRegistry();
    const backend: WorldBackend = {
      async capabilities() {
        return {
          accessMode: 'read_only',
          objectTypes: ['work_order'],
          eventKinds: [],
          snapshotConsistency: 'consistent',
          actions: [],
          card: {
            cardVersion: '1.2',
            cardRevision: 'rev1',
            domain: { id: 'mes', label: '制造执行' },
            source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
            identifiers: [{ kind: 'work_order', label: '工单', objectTypes: ['work_order'], field: 'order_no' }],
            operations: [
              { id: 'wo_detail', label: '查工单详情', capability: 'production', kind: 'query', status: 'enabled', maturity: 'verified', freshness: { mode: 'live' }, parameters: [{ name: 'order_no', type: 'string', required: true }] },
            ],
          },
        };
      },
      async observe() {
        return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [] };
      },
      async query(req) {
        return { operation: req.operation, asOf: '2026-12-11T10:00:01Z', data: { order_no: req.arguments.order_no }, truncated: false };
      },
      async close() {},
    };
    reg.register({ worldId: 'mes', label: '仿真 MES', backend });
    const store = new DesktopStore(null);
    const desk = store.createActive({
      name: '限流校验',
      description: '',
      category: 'custom',
      prompt: 'p',
      summary: 's',
      html: '<html></html>',
      manifest: {
        worldIds: ['mes'],
        operations: [{ id: 'wo_detail', worldId: 'mes', operationId: 'wo_detail', label: '查工单', mode: 'query', access: 'read' }],
        intents: [],
        acceptsParams: ['order_no'],
      },
    });
    deskId = desk.id;
    const app = express();
    app.use(express.json());
    app.use('/api/desktops', desktopRouter({ store, registry: reg }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    resetDesktopThrottleForTests();
  });

  after(async () => {
    await new Promise((r) => server.close(r));
  });

  const post = (p: string, body: unknown) =>
    fetch(baseUrl + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({
      status: r.status,
      retryAfter: r.headers.get('retry-after'),
      body: (await r.json()) as any,
    }));

  it('运行态：相同调用第二次 429，响应头 Retry-After 与 body.retry_after_sec 一致', async () => {
    const req = { bindingId: 'wo_detail', params: { order_no: 'WO-1' }, runSessionId: 'sx' };
    const a = await post(`/api/desktops/${deskId}/invoke`, req);
    assert.equal(a.status, 200);
    const b = await post(`/api/desktops/${deskId}/invoke`, req);
    assert.equal(b.status, 429);
    assert.equal(b.body.code, 'RATE_LIMITED');
    assert.ok(b.body.retry_after_sec >= 1 && b.body.retry_after_sec <= 5);
    assert.equal(b.retryAfter, String(b.body.retry_after_sec));
  });

  it('伪造 mode 也绕不过：请求体写 mode: preview 同样受限（版本与模式由服务端决定）', async () => {
    const req = { bindingId: 'wo_detail', params: { order_no: 'WO-1' }, runSessionId: 'sy', mode: 'preview' };
    assert.equal((await post(`/api/desktops/${deskId}/invoke`, req)).status, 200);
    assert.equal((await post(`/api/desktops/${deskId}/invoke`, req)).status, 429);
  });

  it('设计会话预览（/preview-invoke）的读调用同样受限', async () => {
    const manifest = {
      worldIds: ['mes'],
      operations: [{ id: 'wo_detail', worldId: 'mes', operationId: 'wo_detail', label: '查工单', mode: 'query', access: 'read' }],
      intents: [],
      acceptsParams: ['order_no'],
    };
    const req = { manifest, bindingId: 'wo_detail', params: { order_no: 'WO-9' }, runSessionId: 'sz' };
    assert.equal((await post('/api/desktops/preview-invoke', req)).status, 200);
    const b = await post('/api/desktops/preview-invoke', req);
    assert.equal(b.status, 429);
    assert.equal(b.body.code, 'RATE_LIMITED');
  });
});
