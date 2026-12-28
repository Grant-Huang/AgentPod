import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DraftStore, checkDraft } from '../server/componentDraft.ts';
import type { CollectedSnapshot } from '../src/shared/componentDraft.ts';
import type { WorldRegistry } from '../server/world/registry.ts';

const sample: CollectedSnapshot = {
  messageId: 'm',
  sessionId: 's',
  object: 'A',
  grain: '班次',
  window: '2026-01-01',
  component: {
    kind: 'chart',
    title: '产量',
    chartType: 'bar',
    xKey: 'x',
    series: [],
    data: [],
    id: 'c',
    meta: { unit: '件', source: '工厂' },
  },
};
test('跨会话去重、不同对象和窗口并列、重启恢复与修订冲突', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'draft.json');
  const store = new DraftStore(file);
  const first = store.change('', null, 0, [
    sample,
    { ...sample, sessionId: 's2', component: { ...sample.component, id: 'different' } },
    { ...sample, object: 'B' },
    { ...sample, window: '当前班次' },
  ])!;
  assert.equal(first.items.length, 3);
  assert.equal(store.change('', null, 0, [sample]), null);
  const reopened = new DraftStore(file);
  assert.deepEqual(
    reopened.read('', null).items.map((i) => i.id),
    first.items.map((i) => i.id),
  );
  const empty = reopened.change(
    '',
    null,
    1,
    undefined,
    first.items.map((i) => i.id),
  )!;
  assert.equal(empty.items.length, 0);
  assert.equal(empty.revision, 2);
});
test('按目标隔离，版本切换拒绝覆盖，临时工作簿无实时能力', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DraftStore(join(dir, 'draft.json'));
  const draft = store.change('desktop', 'v1', 0, [{ ...sample, workbookId: 'excel' }])!;
  assert.equal(draft.items[0].source, 'excel');
  assert.equal(store.read('another', 'v1').items.length, 0);
  assert.equal(store.read('desktop', 'v2').stale, true);
  assert.equal(store.change('desktop', 'v2', 1, [sample]), null);
  assert.equal(store.read('desktop', 'v1').base, 'v1');
});
test('撤权后仅返回占位，持久化快照不作为查询授权', async () => {
  const hidden = await checkDraft(
    {
      target: '',
      base: null,
      revision: 1,
      items: [
        {
          id: 'a',
          title: '班次',
          sessionId: 's',
          messageId: 'm',
          source: 'mes',
          unit: '件',
          window: '当前',
          grain: '班次',
          object: 'A',
          snapshot: {
            kind: 'scenario',
            provenance: { worldId: 'mes', operation: 'read' },
          } as CollectedSnapshot['component'],
        },
      ],
    },
    { overview: async () => [] } as unknown as WorldRegistry,
  );
  assert.ok(hidden.items[0].issue);
  assert.equal(hidden.items[0].snapshot, undefined);
});

test('个人首页独立保存快照；排序必须是完整排列，不能写入设计桌面', async (t) => {
  const { HOME_ID } = await import('../src/shared/componentDraft.ts');
  const dir = mkdtempSync(join(tmpdir(), 'home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'draft.json');
  const store = new DraftStore(file);
  const first = store.change(HOME_ID, null, 0, [sample, sample, { ...sample, object: 'B' }])!;
  assert.equal(first.items.length, 2);
  assert.ok(first.items.every((i) => i.savedAt));
  assert.deepEqual(store.read('', null).items, []);
  const [a, b] = first.items.map((i) => i.id);
  for (const order of [[a], [a, a], [a, 'foreign']]) {
    assert.throws(() => store.change(HOME_ID, null, 1, undefined, undefined, order));
  }
  assert.throws(() => store.change('other', null, 0, undefined, undefined, []));
  assert.equal(store.change(HOME_ID, null, 0, undefined, undefined, [b, a]), null);
  store.change(HOME_ID, null, 1, undefined, undefined, [b, a]);
  assert.deepEqual(
    new DraftStore(file).read(HOME_ID, null).items.map((i) => i.id),
    [b, a]
  );
  store.change(HOME_ID, null, 2, undefined, [b]);
  const restored = store.change(HOME_ID, null, 3, [{ ...sample, object: 'B' }], undefined, undefined, 0)!;
  assert.deepEqual(
    restored.items.map((i) => i.id),
    [b, a]
  );
});
