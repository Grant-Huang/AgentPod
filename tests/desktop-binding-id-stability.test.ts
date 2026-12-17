/**
 * 绑定 ID 在「预览规整 → 固化 → 读回」全程保持不变（issue #133）。
 *
 * 部署验收里观察到预览返回的绑定 ID 与固化后的 ID 不一致。核对服务端代码后没有找到任何改写点，
 * 这条测试把"服务端不改写绑定 ID"固定下来；若以后有人在固化路径里加规范化，会在这里被抓住。
 * 同时钉住 GET 详情的形状：激活版本要从 versions 里按 activeVersionId 取，响应里没有 activeVersion 字段。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import type { DesktopManifest, OperationsDesktop } from '../src/shared/desktopTypes.ts';
import { DesktopStore } from '../server/desktops.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { verifyAndNormalizeManifest } from '../server/desktopDesigner.ts';
import type { WorldRegistry } from '../server/world/registry.ts';

const OP = 'mes.production.read_shift_capacity_snapshot';
// 只实现规整 Manifest 与固化路由用到的两个方法
const registry = {
  visibleOperations: async () => ({ operations: [{ id: OP, kind: 'query', label: '班次快照', parameters: [] }] }),
  overview: async () => [],
} as unknown as WorldRegistry;

describe('绑定 ID 全程保持不变', () => {
  let dir = '';
  let server: import('node:http').Server;
  let baseUrl = '';

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bindid-'));
    const store = new DesktopStore(path.join(dir, '.agentpod_desktops.json'));
    const app = express();
    app.use(express.json({ limit: '5mb' }));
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

  const post = async (url: string, body: unknown) =>
    (await fetch(`${baseUrl}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;

  it('预览规整、固化响应、读回详情里的绑定 ID 一致，且都是设计器起的名字', async () => {
    const raw = { worldIds: ['world-b'], operations: [{ id: 'shift_capacity', worldId: 'world-b', operationId: OP, mode: 'query' }], intents: [], acceptsParams: [] };
    const preview: DesktopManifest = (await verifyAndNormalizeManifest(raw, registry)).manifest;
    const sol = await post('/api/desktops/solidify-round', { html: '<html><body>x</body></html>', manifest: preview, name: 'T', prompt: 'p' });
    const detail = await (await fetch(`${baseUrl}/api/desktops/${sol.desktop.id}`)).json() as { desktop: OperationsDesktop };

    const ids = (m: DesktopManifest | undefined) => (m?.operations ?? []).map((o) => o.id);
    const active = detail.desktop.versions.find((v) => v.id === detail.desktop.activeVersionId);
    assert.deepEqual(ids(preview), ['shift_capacity']);
    assert.deepEqual(ids(sol.version.manifest), ['shift_capacity'], '固化响应里的绑定 ID 不被改写');
    assert.deepEqual(ids(active?.manifest), ['shift_capacity'], '读回详情里激活版本的绑定 ID 不被改写');
  });

  it('GET 详情没有 activeVersion 字段：激活版本要按 activeVersionId 从 versions 里取', async () => {
    const m = (await verifyAndNormalizeManifest({ worldIds: ['world-b'], operations: [{ id: 'a', worldId: 'world-b', operationId: OP, mode: 'query' }], intents: [], acceptsParams: [] }, registry)).manifest;
    const sol = await post('/api/desktops/solidify-round', { html: '<html><body>x</body></html>', manifest: m, name: 'T2', prompt: 'p' });
    const detail = await (await fetch(`${baseUrl}/api/desktops/${sol.desktop.id}`)).json() as Record<string, any>;
    assert.equal('activeVersion' in detail, false);
    assert.equal('activeVersion' in detail.desktop, false);
    assert.ok(detail.desktop.versions.some((v: { id: string }) => v.id === detail.desktop.activeVersionId));
  });
});
