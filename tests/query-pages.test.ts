/** 必需区块的续页读取：读全、同一水位、有上限、读不完不冒充读完。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { invokeManifestOperation } from '../server/desktops.ts';
import { resetDesktopThrottleForTests } from '../server/desktopThrottle.ts';
import { WorldRegistry } from '../server/world/registry.ts';
import { MAX_PAGES, pagedListKey, readRemainingPages } from '../server/queryPages.ts';

const page = (items: number[], next: string | null, minute = 9) =>
  ({ data: { committed_minute: minute, items, next_cursor: next } as Record<string, unknown>, readSession: 's' });
type P = ReturnType<typeof page>;
const pages = (map: Record<string, P>) => {
  const calls: unknown[] = [];
  return { calls, read: async (a: Record<string, unknown>) => {
    calls.push(a);
    const p = map[String(a.cursor)];
    if (!p) throw new Error('限流');
    return p;
  } };
};

it('按游标读完并沿用原筛选条件', async () => {
  const src = pages({ a: page([3, 4], 'b'), b: page([5], null) });
  const r = await readRemainingPages(page([1, 2], 'a'), { line: 'L1' }, 'items', src.read);
  assert.deepEqual(r.data.items, [1, 2, 3, 4, 5]);
  assert.equal(r.data.next_cursor, null);
  assert.deepEqual(src.calls, [{ line: 'L1', cursor: 'a' }, { line: 'L1', cursor: 'b' }]);
});

it('水位变化、续页失败、游标不前进、触顶时停下并保留游标', async () => {
  const drift = await readRemainingPages(page([1], 'a'), {}, 'items', pages({ a: page([2], null, 10) }).read);
  assert.deepEqual([drift.data.items, drift.data.next_cursor], [[1], 'a']);
  const failed = await readRemainingPages(page([1], 'a'), {}, 'items', pages({ a: page([2], 'x') }).read);
  assert.deepEqual([failed.data.items, failed.data.next_cursor], [[1, 2], 'x']);
  const stuck = await readRemainingPages(page([1], 'a'), {}, 'items', pages({ a: page([2], 'a') }).read);
  assert.deepEqual([stuck.data.items, stuck.data.next_cursor], [[1, 2], 'a']);
  let n = 0;
  const endless = await readRemainingPages(page([0], 'c0'), {}, 'items', async () => page([++n], `c${n}`));
  assert.equal((endless.data.items as number[]).length, MAX_PAGES);
  assert.ok(endless.data.next_cursor);
});

it('读到时长上限即停', async () => {
  let t = 0;
  const r = await readRemainingPages(page([1], 'a'), {}, 'items', async () => { t += 20_000; return page([2], `n${t}`); }, () => t);
  assert.deepEqual([r.data.items, r.data.next_cursor], [[1, 2], 'n20000']);
});

it('页面自己带游标翻页时不插手；只有实参一致的列表区块才续页', async () => {
  const src = pages({});
  const own = page([1], 'a');
  assert.equal(await readRemainingPages(own, { cursor: 'z' }, 'items', src.read), own);
  assert.equal(src.calls.length, 0);
  const block = { id: 'b', label: 'b', worldId: 'w', operationId: 'q', type: 'list', path: 'data.items', arguments: { a: 1, b: 2 } } as DesktopRequiredBlock;
  assert.equal(pagedListKey([block], 'w', 'q', { b: 2, a: 1 }), 'items');
  assert.equal(pagedListKey([block], 'w', 'q', { a: 1 }), undefined);
  assert.equal(pagedListKey([block, { ...block, path: 'data.other' }], 'w', 'q', { a: 1, b: 2 }), undefined);
  assert.equal(pagedListKey(undefined, 'w', 'q', {}), undefined);
});

it('经真实调用链：声明了列表区块的读取返回全部记录，其他读取仍只有首页', async () => {
  resetDesktopThrottleForTests();
  const reg = new WorldRegistry();
  const seen: unknown[] = [];
  reg.register({ worldId: 'mes', label: 'MES', backend: {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1', domain: { id: 'mes', label: '制造' },
          source: { system: 'test', label: 'MES', instance: 'line-01', version: '1', mappingVersion: '1' },
          identifiers: [], operations: [{ id: 'states', label: '状态', capability: 'equipment', kind: 'query', status: 'enabled',
            parameters: [{ name: 'limit', type: 'integer' }, { name: 'cursor', type: 'string' }] }],
        },
      };
    },
    async observe() { throw new Error('unexpected'); },
    async query(req) {
      seen.push(req.arguments);
      const last = req.arguments?.cursor === 'p2';
      return { operation: req.operation, truncated: false,
        data: { committed_minute: 9, items: [{ equipment_id: last ? 'M2' : 'M1' }], next_cursor: last ? null : 'p2' } };
    },
    async close() {},
  } });
  const manifest = {
    worldIds: ['mes'], intents: [], acceptsParams: [],
    operations: [{ id: 's', worldId: 'mes', operationId: 'states', label: '状态', mode: 'query', access: 'read' }],
    blocks: [{ id: 'b', label: '状态', worldId: 'mes', operationId: 'states', type: 'list', path: 'data.items',
      arguments: { limit: 1 }, columns: [{ key: 'equipment_id', label: '设备' }] }],
  } as unknown as DesktopManifest;
  const call = async (params: Record<string, unknown>) =>
    (await invokeManifestOperation(manifest, reg, { bindingId: 's', params, mode: 'runtime', runSessionId: 'r' })).body.data as Record<string, unknown>;
  const all = await call({ limit: 1 });
  assert.deepEqual([all.items, all.next_cursor], [[{ equipment_id: 'M1' }, { equipment_id: 'M2' }], null]);
  assert.deepEqual(seen, [{ limit: 1 }, { limit: 1, cursor: 'p2' }]);
  assert.equal((await call({ limit: 2 })).next_cursor, 'p2');
});

it('游标翻的是另一张列表时不重复拼接，本列表按已读完处理', async () => {
  const src = pages({ a: page([1, 2], 'b') });
  const r = await readRemainingPages(page([1, 2], 'a'), {}, 'items', src.read);
  assert.deepEqual(r.data.items, [1, 2]);
  assert.equal(r.data.next_cursor, undefined);
});
