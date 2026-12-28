/** 引用型必填参数由服务端从上游接口带入（#434）：试读、预览、固化后的页面和刷新用同一套规则。 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, it } from 'node:test';
import express from 'express';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { reviewDesktopScope } from '../server/desktopDataCheck.ts';
import { listDesktopWorldOptions, normalizeSpec } from '../server/desktopDesigner.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { MAX_SOURCE_CALLS_PER_MINUTE, resetDesktopThrottleForTests } from '../server/desktopThrottle.ts';
import { DesktopStore, invokeManifestOperation } from '../server/desktops.ts';
import { WorldError } from '../server/world/errors.ts';
import { WorldRegistry } from '../server/world/registry.ts';
import { reviewed, withEvidence } from './desktopReviewFixture.ts';

// 三层：按工单号找引用 → 按引用读批次 → 按批次读明细。工单号是用户确认的参数，没有区块带着它
const FIND = { id: 'mes.order.find', label: '找工单', parameters: [{ name: 'order_number', type: 'string', required: true }],
  fields: [{ name: 'matches.reference', type: 'string', meaning: '引用' }] };
const LOT = { id: 'mes.lot.read', label: '读批次', parameters: [{ name: 'reference', type: 'string', required: true, from: { operation: FIND.id, field: 'matches.reference' } }],
  fields: [{ name: 'lot', type: 'string', meaning: '批次' }] };
const ROWS = { id: 'mes.rows.read', label: '读明细', parameters: [{ name: 'lot', type: 'string', required: true, from: { operation: LOT.id, field: 'lot' } }],
  fields: [{ name: 'items.qty', type: 'integer', meaning: '数量' }] };

let now = 1_000_000;
let calls: Array<[string, unknown]> = [];
let refs = ['ref-A'];
let reg: WorldRegistry;
let store: DesktopStore;
let base = '';
let close = () => {};

type Answer = (operation: string, args: any) => Record<string, unknown>;
const defaultAnswer: Answer = (operation, args) => operation === FIND.id ? { matches: refs.map((reference) => ({ reference })) }
  : operation === LOT.id ? { lot: `lot-${args.reference}` }
  : { items: [{ qty: 3, from_lot: args.lot }] };

function registry(ops: unknown[] = [FIND, LOT, ROWS], answer = defaultAnswer) {
  const r = new WorldRegistry();
  r.register({ worldId: 'mes', label: 'MES', backend: {
    async capabilities() {
      return { accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: { cardVersion: '1.2', cardRevision: 'r1', domain: { id: 'mes', label: '制造' }, identifiers: [],
          source: { system: 'test', label: 'MES', instance: 'a', version: '1', mappingVersion: '1' },
          operations: ops.map((o: any) => ({ capability: 'production', kind: 'query', status: 'enabled', ...o })) as never } };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) {
      calls.push([req.operation, req.arguments]);
      return { operation: req.operation, truncated: false, data: answer(req.operation, req.arguments) };
    },
    async close() {},
  } });
  return r;
}

const RAW = {
  goal: '看工单明细', sections: ['明细'],
  bindings: [{ worldId: 'mes', operationId: FIND.id, reason: '', arguments: { order_number: 'WO-1' } },
    ...[LOT, ROWS].map((o) => ({ worldId: 'mes', operationId: o.id, reason: '' }))],
  blocks: [{ id: 'rows', label: '明细', worldId: 'mes', operationId: ROWS.id, type: 'list', path: 'data.items', columns: [{ key: 'qty', label: '数量' }] }],
};
/** 模型给的 Manifest：只有绑定，没有已确认参数 */
const modelManifest = (): DesktopManifest => ({ worldIds: ['mes'], intents: [], acceptsParams: [],
  operations: [FIND, LOT, ROWS].map((o) => ({ id: o.id, worldId: 'mes', operationId: o.id, label: o.label, mode: 'query', access: 'read' })) });
const confirmed = (): DesktopManifest => {
  const m = modelManifest();
  m.operations[0].confirmedArguments = { order_number: 'WO-1' };
  return m;
};
const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}/api/desktops${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
};
const invoke = (m: DesktopManifest, over = {}) => invokeManifestOperation(m, reg, { bindingId: ROWS.id, mode: 'runtime', params: {}, runSessionId: 's1', ...over }, 'd:v');

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/desktops', desktopRouter({ get store() { return store; }, get registry() { return reg; } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => close());
beforeEach(() => {
  now += 3600_000;
  resetDesktopThrottleForTests(() => now);
  calls = []; refs = ['ref-A'];
  reg = registry();
  store = new DesktopStore(null);
});

it('试读通过的区块，在预览、固化后的页面和刷新时都能读到数据，并取到上游的新值', async () => {
  const spec = await reviewed(reg, RAW);
  const html = '<!DOCTYPE html><html><body><div data-ap-block="rows"></div></body></html>';
  // 预览：宿主把服务端生成的 Manifest 原样带回
  const preview = await post('/preview-invoke', { manifest: { ...confirmed(), blocks: spec.blocks }, bindingId: ROWS.id, params: {}, runSessionId: 'p1' });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.data.items, [{ qty: 3, from_lot: 'lot-ref-A' }]);
  // 上游没有区块，页面不会单独读它；带回它的绑定，前端据此认为它已在预览里读过
  assert.deepEqual(new Set(preview.body.upstreamReads), new Set([FIND.id, LOT.id]));
  assert.deepEqual(preview.body.resolvedArguments, { lot: 'lot-ref-A' });

  // 固化：模型或页面写的参数不算数，以已确认的规格为准
  const forged = modelManifest();
  forged.operations[0].confirmedArguments = { order_number: 'WO-FORGED' };
  const saved = await post('/solidify-round', await withEvidence(base, reg, { spec, html, manifest: forged, name: '明细', prompt: 'x' }));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const ops = saved.body.desktop.versions[0].manifest.operations;
  assert.deepEqual(ops.map((o: any) => o.confirmedArguments), [{ order_number: 'WO-1' }, undefined, undefined]);

  const run = () => post(`/${saved.body.desktop.id}/invoke`, { bindingId: ROWS.id, params: {}, runSessionId: 'r1' });
  assert.deepEqual((await run()).body.data.items, [{ qty: 3, from_lot: 'lot-ref-A' }]);
  refs = ['ref-B'];
  now += 10_000;
  assert.deepEqual((await run()).body.data.items, [{ qty: 3, from_lot: 'lot-ref-B' }]);
});

it('上游没有值或有多个值时不猜，试读和运行时说同一个原因', async () => {
  const worlds = await listDesktopWorldOptions(reg);
  for (const [values, reason] of [[[], /没有返回可用的值/], [['ref-A', 'ref-B'], /返回了多个值，无法确定用哪一个/]] as const) {
    refs = [...values];
    now += 10_000;
    const review = await reviewDesktopScope(normalizeSpec(RAW, worlds), worlds, reg);
    assert.equal(review.state, 'blocked');
    assert.match(review.blockers.join('；'), reason);
    calls = [];
    const r = await invoke(confirmed());
    assert.equal(r.status, 400);
    assert.match(r.body.error ?? '', reason);
    assert.ok(!calls.some(([id]) => id === ROWS.id || id === LOT.id));
  }
});

it('上游必须在白名单里；页面自己给了参数时不覆盖，仍按引用规则核对', async () => {
  const without = confirmed();
  without.operations.shift();
  const r = await invoke(without);
  assert.deepEqual([r.status, r.body.error], [400, '上游「读批次」：缺少必填参数「reference」']);
  assert.equal(calls.length, 0);

  const forged = await invoke(confirmed(), { params: { lot: 'lot-made-up' } });
  assert.equal(forged.status, 400);
  assert.match(forged.body.error ?? '', /不能自己编造/);
  assert.equal(calls.length, 0);
});

it('刚读过的上游共用结果；读上游计入来源总量，超出时按限频返回', async () => {
  const m = confirmed();
  assert.equal((await invoke(m, { bindingId: FIND.id, params: { order_number: 'WO-1' } })).status, 200);
  assert.equal((await invoke(m)).status, 200);
  assert.deepEqual(calls.map(([id]) => id), [FIND.id, LOT.id, ROWS.id]);

  now += 3600_000;
  for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE; i += 1) {
    await invoke(m, { bindingId: FIND.id, params: { order_number: `X-${i}` }, runSessionId: `page-${i}` });
  }
  calls = [];
  const limited = await invoke(m, { runSessionId: 'late' });
  assert.deepEqual([limited.status, limited.body.code], [429, 'RATE_LIMITED']);
  assert.equal(calls.length, 0);
});

const query = (id: string, from: Record<string, [string, string]>, fields: string[]) => ({ id, label: id,
  parameters: Object.entries(from).map(([name, [operation, field]]) => ({ name, type: 'string', required: true, from: { operation, field } })),
  fields: fields.map((name) => ({ name, type: 'string', meaning: name })) });
const manifestOf = (...ids: string[]): DesktopManifest => ({ worldIds: ['mes'], intents: [], acceptsParams: [],
  operations: ids.map((id) => ({ id, worldId: 'mes', operationId: id, label: id, mode: 'query', access: 'read' })) });

it('一次读取里同一上游只读一次：上游耗时超过共用时间，也不会拼出它没给过的组合', async () => {
  // 每读一次上游耗时 6 秒（共用时间是 5 秒），并且下一次的值已经变了
  let n = 0;
  reg = registry([query('up', {}, ['run', 'lot']), query('down', { run: ['up', 'run'], lot: ['up', 'lot'] }, ['v'])], (op, args) => {
    if (op !== 'up') return { v: `${args.run}/${args.lot}` };
    n += 1; now += 6000;
    return { run: `R${n}`, lot: `L${n}` };
  });
  const two = await invoke(manifestOf('up', 'down'), { bindingId: 'down' });
  assert.deepEqual([two.status, (two.body.data as any).v, calls.length], [200, 'R1/L1', 2]);

  // 多层：c 直接用 a，也通过 b 间接用 a
  let a = 'A';
  calls = [];
  reg = registry([query('a', {}, ['ref']), query('b', { ref: ['a', 'ref'] }, ['lot']), query('c', { lot: ['b', 'lot'], ref: ['a', 'ref'] }, ['v'])], (op, args) => {
    if (op === 'a') return { ref: a };
    if (op === 'b') { now += 6000; a = 'B'; return { lot: `lot-of-${args.ref}` }; }
    return { v: `${args.lot}/${args.ref}` };
  });
  const three = await invoke(manifestOf('a', 'b', 'c'), { bindingId: 'c' });
  assert.deepEqual([three.status, (three.body.data as any).v], [200, 'lot-of-A/A']);
});

it('值不在列表里时，与分页无关：后面还有记录也照常带入，试读与运行时一致', async () => {
  const ops = [query('top.up', {}, ['run', 'items.id']), query('top.down', { run: ['top.up', 'run'] }, ['v'])];
  reg = registry(ops, (op, args) => op === 'top.up' ? { run: 'R1', items: [{ id: 'x' }], next_cursor: 'c' } : { v: `v-${args.run}` });
  const r = await invoke(manifestOf('top.up', 'top.down'), { bindingId: 'top.down' });
  assert.deepEqual([r.status, (r.body.data as any)?.v], [200, 'v-R1'], JSON.stringify(r.body));
  const worlds = await listDesktopWorldOptions(reg);
  const review = await reviewDesktopScope(normalizeSpec({ goal: 'g', sections: ['s'], bindings: ops.map((o) => ({ worldId: 'mes', operationId: o.id })),
    blocks: [{ id: 'v', label: '值', worldId: 'mes', operationId: 'top.down', type: 'string', path: 'data.v' }] }, worlds), worlds, reg);
  assert.equal(review.state, 'ready', review.blockers.join('；'));
});

it('后续页临时没读到时提示稍后重试，不叫用户重新固化；碰到总量上限时按限频返回', async () => {
  const up = { ...query('tmp.up', {}, ['items.run']), parameters: [{ name: 'cursor', type: 'string' }, { name: 'tag', type: 'string' }] };
  let broken = true;
  reg = registry([up, query('tmp.down', { run: ['tmp.up', 'items.run'] }, ['v'])], (op, args) => {
    if (op !== 'tmp.up') return { v: 'x' };
    if (args.cursor && broken) throw new Error('来源断开');
    return { items: [{ run: 'R1' }], ...(args.cursor ? {} : { next_cursor: 'p2' }) };
  });
  const blocks = [{ id: 'u', label: '上游', worldId: 'mes', operationId: 'tmp.up', type: 'list' as const, path: 'data.items', columns: [{ key: 'run' }] }];
  const m = { ...manifestOf('tmp.up', 'tmp.down'), blocks };
  const failed = await invoke(m, { bindingId: 'tmp.down' });
  assert.equal(failed.status, 502);
  assert.match(failed.body.error ?? '', /稍后重试/);
  assert.doesNotMatch(failed.body.error ?? '', /重新固化/);
  // 来源恢复后刷新即可
  broken = false; now += 10_000;
  assert.equal((await invoke(m, { bindingId: 'tmp.down' })).status, 200);
  // 首页读到后正好用完总量：返回 429，页面会自动重试
  now += 3600_000;
  for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke({ ...m, blocks: [] }, { bindingId: 'tmp.up', params: { tag: `t${i}` }, runSessionId: `page-${i}` });
  const limited = await invoke(m, { bindingId: 'tmp.down', runSessionId: 'late' });
  assert.deepEqual([limited.status, limited.body.code], [429, 'RATE_LIMITED']);
  assert.ok((limited.body.retry_after_sec ?? 0) > 0);
});

/** 上游 items 里取 run，并有自己的列表区块（会续页） */
const paged = (id: string, answer: Answer, upFields = ['run', 'items.run']) => {
  const up = { ...query(`${id}.up`, {}, upFields), parameters: ['cursor', 'tag'].map((name) => ({ name, type: 'string' as string })).concat({ name: 'limit', type: 'integer' }) };
  const ops = [up, query(`${id}.down`, { run: [`${id}.up`, upFields[0] === 'run' ? 'run' : 'items.run'] }, ['v'])];
  reg = registry(ops, answer);
  const block = (args?: Record<string, number>) => ({ id: 'u', label: '上游', worldId: 'mes', operationId: up.id, type: 'list' as const, path: 'data.items', columns: [{ key: 'run' }], ...(args ? { arguments: args } : {}) });
  const manifest = (args?: Record<string, number>): DesktopManifest => {
    const m = { ...manifestOf(up.id, `${id}.down`), blocks: [block(args)] };
    if (args) m.operations[0].confirmedArguments = args;
    return m;
  };
  const review = async (args?: Record<string, number>) => {
    const worlds = await listDesktopWorldOptions(reg);
    return reviewDesktopScope(normalizeSpec({ goal: 'g', sections: ['s'], bindings: ops.map((o) => ({ worldId: 'mes', operationId: o.id, ...(args && o === up ? { arguments: args } : {}) })),
      blocks: [block(), { id: 'v', label: '值', worldId: 'mes', operationId: `${id}.down`, type: 'string', path: 'data.v' }] }, worlds), worlds, reg);
  };
  return { manifest, review, down: `${id}.down`, up: up.id };
};

it('来源明确拒绝续页时不说稍后重试；每次读取都换水位时，提示里写明一直这样该怎么办', async () => {
  const refused = paged('refuse', (op, args) => {
    if (op !== 'refuse.up') return { v: 'x' };
    if (args.cursor) throw new WorldError('INVALID_ARGUMENT', '不接受 cursor');
    return { items: [{ run: 'R1' }], next_cursor: 'p2' };
  }, ['items.run']);
  const r = await invoke(refused.manifest(), { bindingId: refused.down });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error ?? '', /还有没读完的记录.*重新固化/);
  assert.doesNotMatch(r.body.error ?? '', /稍后重试/);
  assert.match((await refused.review()).blockers.join('；'), /还有没读完的记录/);

  now += 10_000;
  let minute = 0;
  const drifting = paged('drift', (op, args) => op !== 'drift.up' ? { v: 'x' }
    : { items: [{ run: 'R1' }], snapshot_time: `2026-03-08T08:${String(10 + (minute += 1))}:00+08:00`, ...(args.cursor ? {} : { next_cursor: 'p2' }) }, ['items.run']);
  const d = await invoke(drifting.manifest(), { bindingId: drifting.down });
  assert.equal(d.status, 502, JSON.stringify(d.body));
  assert.match(d.body.error ?? '', /稍后重试；如果一直这样，请回到设计会话/);
  assert.match((await drifting.review()).blockers.join('；'), /如果一直这样/);
});

it('上游续页碰到总量上限、但参数已带入时，下游自己的错误照实返回，不报限频', async () => {
  const p = paged('budget', (op) => {
    if (op === 'budget.up') return { run: 'R1', items: [{ run: 'x' }], next_cursor: 'p2' };
    throw new WorldError('NOT_VISIBLE', '目标不存在或无权查看');
  });
  for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke({ ...p.manifest(), blocks: [] }, { bindingId: p.up, params: { tag: `t${i}` }, runSessionId: `page-${i}` });
  const r = await invoke(p.manifest(), { bindingId: p.down, runSessionId: 'late' });
  assert.deepEqual([r.status, r.body.code], [502, 'NOT_VISIBLE'], JSON.stringify(r.body));
});

it('两个参数取自不同上游，其中一个续页碰到总量上限：不论参数先后都按限频返回；中间层自己的错误照实返回', async () => {
  const up = { ...query('two.up', {}, ['items.run']), parameters: ['cursor', 'tag'].map((name) => ({ name, type: 'string' })) };
  const blocks = [{ id: 'u', label: '上游', worldId: 'mes', operationId: 'two.up', type: 'list' as const, path: 'data.items', columns: [{ key: 'run' }] }];
  const spend = async (m: DesktopManifest) => {
    now += 3600_000;
    for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke({ ...m, blocks: [] }, { bindingId: 'two.up', params: { tag: `t${i}` }, runSessionId: `page-${i}` });
  };
  const run: [string, string] = ['two.up', 'items.run'];
  const lot: [string, string] = ['two.b', 'lot'];
  for (const [n, from] of [{ run, lot }, { lot, run }].entries()) {
    const down = `two.down${n}`;
    reg = registry([up, query('two.b', {}, ['lot']), query(down, from, ['v'])], (op) => op === 'two.up' ? { items: [{ run: 'R1' }], next_cursor: 'p2' } : op === 'two.b' ? { lot: 'L1' } : { v: 'x' });
    const m = { ...manifestOf('two.up', 'two.b', down), blocks };
    await spend(m);
    const r = await invoke(m, { bindingId: down, runSessionId: 'late' });
    assert.deepEqual([r.status, r.body.code, (r.body.retry_after_sec ?? 0) > 0], [429, 'RATE_LIMITED', true], `${Object.keys(from)} ${JSON.stringify(r.body)}`);
  }
  // 三层：最上层续页限频但值已确定（取自顶层字段），中间层自己报错，不能说成限频
  const top = { ...up, fields: [...up.fields, { name: 'run', type: 'string', meaning: 'run' }] };
  reg = registry([{ ...top, id: 'two.top' }, query('two.mid', { run: ['two.top', 'run'] }, ['lot']), query('two.end', { lot: ['two.mid', 'lot'] }, ['v'])], (op) => {
    if (op === 'two.mid') throw new WorldError('NOT_VISIBLE', '目标不存在或无权查看');
    return { run: 'R1', items: [{ run: 'x' }], next_cursor: 'p2' };
  });
  const m = { ...manifestOf('two.top', 'two.mid', 'two.end'), blocks: [{ ...blocks[0], operationId: 'two.top' }] };
  now += 3600_000;
  for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke({ ...m, blocks: [] }, { bindingId: 'two.top', params: { tag: `t${i}` }, runSessionId: `page-${i}` });
  const mid = await invoke(m, { bindingId: 'two.end', runSessionId: 'late' });
  assert.deepEqual([mid.status, mid.body.code], [502, 'NOT_VISIBLE'], JSON.stringify(mid.body));
});

it('两个上游续页都碰到总量上限：不论参数先后，都按等得最久的那个给出重试时间', async () => {
  const ups = ['far.a', 'far.b'];
  const paging = (id: string) => ({ ...query(id, {}, ['items.run']), parameters: ['cursor', 'tag'].map((name) => ({ name, type: 'string' })) });
  const blocks = ups.map((id, i) => ({ id: `u${i}`, label: id, worldId: 'mes', operationId: id, type: 'list' as const, path: 'data.items', columns: [{ key: 'run' }] }));
  for (const [n, order] of [ups, [...ups].reverse()].entries()) {
    const down = `far.down${n}`;
    const from = Object.fromEntries(order.map((id) => [id.replace('.', '_'), [id, 'items.run'] as [string, string]]));
    reg = registry([...ups.map(paging), query(down, from, ['v'])], (op) => op === down ? { v: 'x' } : { items: [{ run: 'R1' }], next_cursor: 'p2' });
    const m = { ...manifestOf(...ups, down), blocks };
    now += 3600_000;
    // 两个上游的额度相隔 45 秒用到只剩一次：far.a 还要等 15 秒，far.b 要等 60 秒
    for (const [k, id] of ups.entries()) {
      now += k * 45_000;
      for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke({ ...m, blocks: [] }, { bindingId: id, params: { tag: `t${i}` }, runSessionId: `page-${i}` });
    }
    const r = await invoke(m, { bindingId: down, runSessionId: 'late' });
    assert.deepEqual([r.status, r.body.code, r.body.retry_after_sec], [429, 'RATE_LIMITED', 60], `${order} ${JSON.stringify(r.body)}`);
  }
});

it('用户只取 1 条时，取参数只看首页；上游自己的列表区块照常续页', async () => {
  const p = paged('one', (op, args) => op !== 'one.up' ? { v: `v-${args.run}` }
    : args.cursor ? { items: [{ run: 'R2' }] } : { items: [{ run: 'R1' }], next_cursor: 'p2' }, ['items.run']);
  const r = await invoke(p.manifest({ limit: 1 }), { bindingId: p.down });
  assert.deepEqual([r.status, (r.body.data as any)?.v], [200, 'v-R1'], JSON.stringify(r.body));
  const review = await p.review({ limit: 1 });
  assert.equal(review.state, 'ready', review.blockers.join('；'));
  now += 10_000;
  const own = await invoke(p.manifest({ limit: 1 }), { bindingId: p.up, params: { limit: 1 } });
  assert.deepEqual((own.body.data as any).items, [{ run: 'R1' }, { run: 'R2' }]);
  // 没有限定时仍要读完，读出两个值就不猜
  now += 10_000;
  assert.match((await invoke(p.manifest(), { bindingId: p.down })).body.error ?? '', /返回了多个值/);
});

// 字段结构按“来源 + 接口 + 修订”记忆，结构不同的用例用不同的接口名
it('上游没读完、自报失败或自己缺参数时写明原因；重复的同一个值算一个', async () => {
  const down = query('rows.down', { run: ['rows.up', 'items.run'] }, ['v']);
  const cases: Array<[Record<string, unknown>, Record<string, string | number> | undefined, number, RegExp?]> = [
    [{ items: [{ run: 'R1' }], has_more: true }, undefined, 400, /还有没读完的记录/],
    [{ items: [{ run: 'R1' }], has_more: true }, { limit: 1 }, 200],
    // 更大的 limit 只是每页条数，不表示用户只要这几条
    [{ items: [{ run: 'R1' }], has_more: true }, { limit: 50 }, 400, /还有没读完的记录/],
    // 来源只给了更大的 total：可能是别的合计，不拦
    [{ items: [{ run: 'R1' }], total: 5 }, undefined, 200],
    [{ ok: false, items: [{ run: 'R1' }] }, undefined, 400, /没有返回可用的值/],
    [{ items: [{ run: 'R1' }, { run: 'R1' }] }, undefined, 200],
  ];
  for (const [data, args, status, reason] of cases) {
    now += 3600_000;
    reg = registry([{ ...query('rows.up', {}, ['items.run']), parameters: [{ name: 'limit', type: 'integer' }] }, down], (op) => op === 'rows.up' ? data : { v: 'x' });
    const m = manifestOf('rows.up', 'rows.down');
    if (args) m.operations[0].confirmedArguments = args;
    const r = await invoke(m, { bindingId: 'rows.down' });
    assert.equal(r.status, status, JSON.stringify([data, r.body]));
    if (reason) assert.match(r.body.error ?? '', reason);
  }
  // 没有存下上游参数的旧桌面：写明缺参数的是哪个接口
  now += 3600_000;
  reg = registry();
  assert.equal((await invoke(modelManifest())).body.error, '上游「读批次」：上游「找工单」：缺少必填参数「order_number」');
});

it('上游续页时碰到总量上限、已读部分又有多个值：报真实原因，不报限频', async () => {
  reg = registry([{ ...query('page.up', {}, ['items.run']), parameters: [{ name: 'cursor', type: 'string' }, { name: 'tag', type: 'string' }] }, query('page.down', { run: ['page.up', 'items.run'] }, ['v'])],
    (op) => op === 'page.up' ? { items: [{ run: 'R1' }, { run: 'R2' }], next_cursor: 'p2' } : { v: 'x' });
  const m = { ...manifestOf('page.up', 'page.down'), blocks: [{ id: 'u', label: '上游', worldId: 'mes', operationId: 'page.up', type: 'list' as const, path: 'data.items', columns: [{ key: 'run' }] }] };
  for (let i = 0; i < MAX_SOURCE_CALLS_PER_MINUTE - 1; i += 1) await invoke(m, { bindingId: 'page.up', params: { tag: `t${i}` }, runSessionId: `page-${i}` });
  const r = await invoke(m, { bindingId: 'page.down', runSessionId: 'late' });
  assert.deepEqual([r.status, r.body.code], [400, 'INVALID_ARGUMENT']);
  assert.match(r.body.error ?? '', /返回了多个值/);
});
