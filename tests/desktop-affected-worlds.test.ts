/**
 * 已固化桌面绑定的世界不可用时，桌面列表要把原因带出来（issue #121）：
 * 只做标注，不改任何调用行为；读不到总览时不能影响桌面列表本身。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import type { DesktopManifest, DesktopSummary } from '../src/shared/desktopTypes.ts';
import { DesktopStore, toDesktopSummary, withAffectedWorlds } from '../server/desktops.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import type { WorldRegistry } from '../server/world/registry.ts';

type Overview = Awaited<ReturnType<WorldRegistry['overview']>>;
const fakeReg = (overview: () => Promise<Overview>) => ({ overview }) as Pick<WorldRegistry, 'overview'>;

const summary = (id: string, worldIds: string[]): DesktopSummary => ({
  id, name: id, description: '', category: 'mes_form', activeVersionId: 'v', activeVersionNumber: 1, activeVersionStarred: false,
  hasWriteOps: false, worldIds, intents: [], acceptsParams: [], versionCount: 1, updatedAt: '2030-01-01T00:00:00Z',
});
const world = (worldId: string, status: 'ok' | 'conflict' | 'unavailable', reason?: string) =>
  ({ worldId, label: `世界 ${worldId}`, status, ...(reason ? { reason } : {}), operations: [] }) as unknown as Overview[number];

describe('withAffectedWorlds：标注绑定的世界当前不可用', () => {
  it('冲突、不可用、已移出配置的世界都被标出，并带上固定说明；可用的世界不标', async () => {
    const reg = fakeReg(async () => [
      world('world-a', 'conflict', '业务域「mes」被多个世界声明（world-a、world-b），已全部拒绝使用'),
      world('world-b', 'unavailable'),
      world('odoo', 'ok'),
    ]);
    const out = await withAffectedWorlds([summary('d1', ['world-a', 'odoo', 'world-b', 'gone']), summary('d2', ['odoo'])], reg);
    assert.deepEqual(out[0].affectedWorlds?.map((w) => [w.worldId, w.reason]), [
      ['world-a', '业务域「mes」被多个世界声明（world-a、world-b），已全部拒绝使用'],
      ['world-b', '世界服务当前不可用'],
      ['gone', '该世界已不在外部世界配置中'],
    ]);
    assert.equal(out[1].affectedWorlds, undefined, '绑定的世界都可用：不带该字段');
  });

  it('没有任何桌面绑定世界时不探测世界', async () => {
    let called = 0;
    const reg = fakeReg(async () => { called += 1; return []; });
    const list = [summary('d1', [])];
    assert.equal(await withAffectedWorlds(list, reg), list);
    assert.equal(called, 0);
  });

  it('读总览失败：原样返回桌面列表，不让标注影响列表', async () => {
    const list = [summary('d1', ['world-a'])];
    const out = await withAffectedWorlds(list, fakeReg(async () => { throw new Error('boom'); }));
    assert.deepEqual(out, list);
  });

  it('读总览太慢：超时后原样返回，不拖住桌面列表', { timeout: 10_000 }, async () => {
    const list = [summary('d1', ['world-a'])];
    const started = Date.now();
    const out = await withAffectedWorlds(list, fakeReg(() => new Promise<Overview>(() => {})));
    assert.deepEqual(out, list);
    assert.ok(Date.now() - started < 6000, '约 3 秒内返回');
  });
});

describe('GET /api/desktops：列表带 affectedWorlds', () => {
  let dir = '';
  let server: import('node:http').Server;
  let baseUrl = '';

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskaffected-'));
    const store = new DesktopStore(path.join(dir, '.agentpod_desktops.json'));
    const manifest: DesktopManifest = {
      worldIds: ['world-a'],
      operations: [{ id: 'op1', worldId: 'world-a', operationId: 'mes.work_order.find', label: '查工单', mode: 'query', access: 'read' }],
      intents: [], acceptsParams: [],
    };
    store.createActive({ name: '工单桌面', description: 'd', category: 'mes_form', prompt: 'p', summary: 's', html: '<html></html>', manifest });
    const app = express();
    const registry = fakeReg(async () => [world('world-a', 'conflict', '业务域冲突说明')]) as unknown as WorldRegistry;
    app.use('/api/desktops', desktopRouter({ store, registry }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('桌面列表里受影响的桌面带说明；存储里不保存该字段', async () => {
    const body = await (await fetch(`${baseUrl}/api/desktops`)).json() as { desktops: DesktopSummary[] };
    assert.equal(body.desktops.length, 1);
    assert.deepEqual(body.desktops[0].affectedWorlds, [{ worldId: 'world-a', label: '世界 world-a', reason: '业务域冲突说明' }]);
    // 标注只在列表接口里按当时的世界状态计算，不写进存储
    const stored = new DesktopStore(path.join(dir, '.agentpod_desktops.json'));
    assert.equal(stored.list()[0].affectedWorlds, undefined);
    assert.equal(toDesktopSummary(stored.get(stored.list()[0].id)!).affectedWorlds, undefined);
  });
});
