/**
 * 设置页的世界接口：总览、开关（只能收窄）、确认来源变化、连接测试、模型视图。
 * 用真实 express 与真实 stdio 假世界服务，经配置文件和进程内单例走完整路径。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import { getWorldRegistry, runWorldTool } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { testWorldConnection } from '../server/world/connectionTest.ts';
import { worldRouter } from '../server/world/routes.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

describe('/api/world 设置页接口', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldroutes-'));
    process.chdir(dir);
    const app = express();
    app.use('/api/world', worldRouter());
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    for (const f of ['.agentpod_worlds.json', '.agentpod_world_policy.json']) fs.rmSync(path.join(dir, f), { force: true });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeCfg = (worlds: Array<{ id: string; env?: Record<string, string> }>) =>
    fs.writeFileSync(
      path.join(dir, '.agentpod_worlds.json'),
      JSON.stringify({ worlds: worlds.map((w) => ({ id: w.id, label: w.id.toUpperCase(), type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', ...(w.env ?? {}) } })) }),
    );
  const get = async (p: string) => fetch(url + p).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const send = async (method: string, p: string, body?: unknown) =>
    fetch(url + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  it('总览：状态、业务域、来源、操作清单；不含任何连接信息', async () => {
    writeCfg([{ id: 'w', env: { INSTANCE: 'plant-a' } }]);
    const { status, body } = await get('/api/world/overview');
    assert.equal(status, 200);
    const w = body.worlds[0];
    assert.equal(w.status, 'ok');
    assert.equal(w.caps.card.domain.id, 'mes');
    assert.equal(w.caps.card.source.instance, 'plant-a');
    assert.deepEqual(w.operations.map((o: any) => o.id).sort(), ['mes.downtime.read', 'mes.events.subscribe', 'mes.work_order.read_list', 'mes.work_order.read_status']);
    assert.ok(w.operations.every((o: any) => o.disabledByPolicy === false));
    const text = JSON.stringify(body);
    for (const leaked of [process.execPath, 'fake-world-server', 'envFromHost', '"command"', '"args"']) assert.ok(!text.includes(leaked), `不应泄露 ${leaked}`);
  });

  it('开关：关闭后总览反映、模型视图里消失、读取被拒（ACCESS_DENIED）；重新打开后恢复', async () => {
    writeCfg([{ id: 'w' }]);
    const off = await send('PUT', '/api/world/w/operations/mes.work_order.read_status', { enabled: false });
    assert.equal(off.status, 200);
    const ov = (await get('/api/world/overview')).body.worlds[0];
    assert.equal(ov.operations.find((o: any) => o.id === 'mes.work_order.read_status').disabledByPolicy, true);
    const mv = (await get('/api/world/model-view')).body;
    assert.ok(!mv.worlds.w.operations.some((o: any) => o.id === 'mes.work_order.read_status'));
    const blocked: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order', object_id: 'WO-1' });
    assert.deepEqual([blocked.ok, blocked.code], [false, 'ACCESS_DENIED']);
    // 持久化到策略文件，且文件里只有"关掉了什么"
    const file = JSON.parse(fs.readFileSync(path.join(dir, '.agentpod_world_policy.json'), 'utf8'));
    assert.deepEqual(file.disabledOps, { w: ['mes.work_order.read_status'] });
    await send('PUT', '/api/world/w/operations/mes.work_order.read_status', { enabled: true });
    const ok: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order', object_id: 'WO-1' });
    assert.equal(ok.ok, true);
  });

  it('只能收窄：不存在的操作 / 不存在的世界 / 非法请求体一律被拒，策略文件不被污染', async () => {
    writeCfg([{ id: 'w' }]);
    assert.equal((await send('PUT', '/api/world/w/operations/no.such.op', { enabled: false })).status, 404);
    assert.equal((await send('PUT', '/api/world/nope/operations/mes.work_order.read_list', { enabled: false })).status, 404);
    assert.equal((await send('PUT', '/api/world/w/operations/mes.work_order.read_list', { enabled: 'no' })).status, 400);
    assert.equal((await send('PUT', '/api/world/w/operations/mes.work_order.read_list', {})).status, 400);
    // 策略文件里可能有首次见到时登记的来源基线，但不能有任何被关闭的操作
    const f = path.join(dir, '.agentpod_world_policy.json');
    const disabled = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).disabledOps : {};
    assert.deepEqual(disabled, {});
  });

  it('没有任何新增 / 修改 / 删除世界的接口（连接只读）', async () => {
    writeCfg([{ id: 'w' }]);
    for (const [m, p] of [['POST', '/api/world'], ['PUT', '/api/world/w'], ['DELETE', '/api/world/w'], ['POST', '/api/world/w/config'], ['PATCH', '/api/world/w']] as const) {
      const r = await fetch(url + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(r.status, 404, `${m} ${p}`);
    }
  });

  it('部署锁：连接 / 断开 / 切换、新增世界、发现探测在服务端直接 403，状态不变；收窄类入口照常可用', async () => {
    writeCfg([{ id: 'w' }]);
    // 没锁时总览说明没锁
    assert.equal((await get('/api/world/overview')).body.bindingLocked, false);
    process.env.AGENTPOD_WORLD_LOCK = '1';
    try {
      const ov = await get('/api/world/overview');
      assert.equal(ov.body.bindingLocked, true);
      assert.equal(ov.body.worlds[0].status, 'ok');
      // 策略文件在读取能力时就会记下来源基线，所以不能断言“文件不存在”，而是断言被拒绝的请求没有改动它
      const policyFile = path.join(dir, '.agentpod_world_policy.json');
      const policyBefore = fs.existsSync(policyFile) ? fs.readFileSync(policyFile, 'utf8') : null;
      // 会改变“谁和 AgentPod 对接”的入口：全部 403 + 固定短语
      const attempts: Array<[string, string, unknown]> = [
        ['PUT', '/api/world/w/connection', { connected: false }],
        ['POST', '/api/world/probe', { url: 'http://127.0.0.1:1/mcp' }],
        ['POST', '/api/world/mom/connect', { worlds: [] }],
        ['POST', '/api/world/mom/discover', { url: 'http://127.0.0.1:1/mcp' }],
        ['POST', '/api/world/mcp/discover', { url: 'http://127.0.0.1:1/mcp' }],
      ];
      for (const [m, pth, body] of attempts) {
        const r = await send(m, pth, body);
        assert.equal(r.status, 403, `${m} ${pth}`);
        assert.equal(r.body.locked, true, `${m} ${pth}`);
        assert.match(r.body.error, /部署已锁定外部世界的绑定/);
        assert.ok(!JSON.stringify(r.body).includes('127.0.0.1'), '提示里不带地址');
      }
      assert.equal(fs.existsSync(policyFile) ? fs.readFileSync(policyFile, 'utf8') : null, policyBefore, '被拒绝的请求不改策略文件');
      assert.equal((await get('/api/world/overview')).body.worlds[0].status, 'ok', '世界仍是已连接');
      // 只收窄、不改变对接对象的入口不受影响：操作开关、测试连接、刷新、总览
      assert.equal((await send('PUT', '/api/world/w/operations/mes.work_order.read_status', { enabled: false })).status, 200);
      assert.equal((await send('POST', '/api/world/w/test')).status, 200);
      const refreshed = await send('POST', '/api/world/refresh');
      assert.equal(refreshed.status, 200);
      assert.equal(refreshed.body.bindingLocked, true);
    } finally {
      delete process.env.AGENTPOD_WORLD_LOCK;
    }
    // 解锁后恢复：同一个断开请求可以执行
    assert.equal((await send('PUT', '/api/world/w/connection', { connected: false })).status, 200);
  });

  it('部署锁只认 AGENTPOD_WORLD_LOCK=1：其他取值（0 / true / 空）都不算锁定', async () => {
    writeCfg([{ id: 'w' }]);
    for (const v of ['0', 'true', '']) {
      process.env.AGENTPOD_WORLD_LOCK = v;
      try {
        assert.equal((await get('/api/world/overview')).body.bindingLocked, false, `值 ${JSON.stringify(v)}`);
      } finally {
        delete process.env.AGENTPOD_WORLD_LOCK;
      }
    }
  });

  it('业务域冲突：总览标为 conflict 并说明，两个世界都不可用', async () => {
    writeCfg([{ id: 'a' }, { id: 'b', env: { SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo' } }]);
    const { body } = await get('/api/world/overview');
    assert.deepEqual(body.worlds.map((w: any) => w.status), ['conflict', 'conflict']);
    assert.ok(body.worlds[0].reason.includes('业务域「mes」'));
    assert.equal((await send('PUT', '/api/world/a/operations/mes.work_order.read_list', { enabled: false })).status, 404);
  });

  it('子进程起不来：状态 unavailable，不带原始错误', async () => {
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [{ id: 'dead', label: 'Dead', type: 'mcp-world', command: '/no/such/bin', args: [] }] }));
    const { body } = await get('/api/world/overview');
    assert.equal(body.worlds[0].status, 'unavailable');
    // 联调要能看出"为什么不可用"：给固定短语（#76），但绝不带命令路径等原始错误
    assert.equal(body.worlds[0].reason, 'MCP 服务已退出');
    assert.ok(!JSON.stringify(body).includes('/no/such/bin'));
  });

  it('来源变化：总览带出变化，确认后消失', async () => {
    writeCfg([{ id: 'w' }]);
    await get('/api/world/overview'); // 第一次见到：登记基线
    await getWorldRegistry().close();
    resetWorldRegistryForTests();
    writeCfg([{ id: 'w', env: { SYSTEM: 'carbon', SYSTEM_LABEL: 'Carbon' } }]);
    const ov = (await get('/api/world/overview')).body.worlds[0];
    assert.ok(ov.change.changed.includes('system'));
    assert.equal(ov.change.cursorsInvalidated, true);
    assert.equal((await send('POST', '/api/world/w/acknowledge-source')).status, 200);
    assert.equal((await get('/api/world/overview')).body.worlds[0].change, undefined);
    assert.equal((await send('POST', '/api/world/nope/acknowledge-source')).status, 404);
  });

  it('测试连接：合规世界全部通过；不存在的世界 404；同一世界同时只允许一次', async () => {
    writeCfg([{ id: 'w' }]);
    const r = await send('POST', '/api/world/w/test');
    assert.equal(r.status, 200);
    assert.equal(r.body.report.ok, true, JSON.stringify(r.body.report.checks.filter((c: any) => c.status === 'fail')));
    assert.ok(r.body.report.checks.some((c: any) => c.id === 'C14' && c.status === 'pass'));
    assert.equal((await send('POST', '/api/world/nope/test')).status, 404);
    const [a, b] = await Promise.all([send('POST', '/api/world/w/test'), send('POST', '/api/world/w/test')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('测试连接：不合规的世界给出失败项；起不来的世界给出失败报告而不是 500', async () => {
    writeCfg([{ id: 'w', env: { BREAK: 'card_revision_flaps' } }]);
    const bad = await send('POST', '/api/world/w/test');
    assert.equal(bad.body.report.ok, false);
    assert.equal(bad.body.report.checks.find((c: any) => c.id === 'C13').status, 'fail');
    await getWorldRegistry().close();
    resetWorldRegistryForTests();
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [{ id: 'dead', label: 'D', type: 'mcp-world', command: '/no/such/bin', args: [] }] }));
    const dead = await send('POST', '/api/world/dead/test');
    assert.equal(dead.status, 200);
    assert.equal(dead.body.report.ok, false);
    assert.ok(!JSON.stringify(dead.body).includes('/no/such/bin'), '不得透传子进程路径');
  });

  it('测试连接超时：中止并给出失败报告，不留子进程', async () => {
    writeCfg([{ id: 'w' }]);
    const report = await testWorldConnection('w', 1); // 1ms：必然超时
    assert.equal(report?.ok, false);
    assert.ok(report?.checks[0].detail?.includes('已中止'));
    // 超时后同一世界可以再测（运行标记已清掉）
    const again = await testWorldConnection('w');
    assert.equal(again?.ok, true);
  });

  it('刷新全部适配器：重读 .agentpod_worlds.json 并热接入多角色外部系统，不泄露连接信息', async () => {
    writeCfg([{ id: 'odoo-mes', env: { SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', DOMAIN: 'mes', REVISION: 'r-1' } }]);
    const initial = await get('/api/world/overview');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.worlds.length, 1);
    assert.equal(initial.body.worlds[0].caps.card.cardRevision, 'r-1');

    // 修改配置文件：同一外部系统 Odoo 升级卡片版本并新增 ERP 角色
    writeCfg([
      { id: 'odoo-mes', env: { SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', DOMAIN: 'mes', REVISION: 'r-2' } },
      { id: 'odoo-erp', env: { SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', DOMAIN: 'erp', REVISION: 'r-2' } },
    ]);

    const refreshed = await send('POST', '/api/world/refresh');
    assert.equal(refreshed.status, 200);
    assert.equal(typeof refreshed.body.refreshedAt, 'string');
    assert.equal(refreshed.body.configError, null);
    assert.equal(refreshed.body.worlds.length, 2);
    assert.deepEqual(refreshed.body.worlds.map((w: any) => w.status), ['ok', 'ok']);
    assert.deepEqual(refreshed.body.worlds.map((w: any) => w.domain.id), ['mes', 'erp']);
    assert.deepEqual(refreshed.body.worlds.map((w: any) => w.caps.card.cardRevision), ['r-2', 'r-2']);

    const text = JSON.stringify(refreshed.body);
    for (const leaked of [process.execPath, 'fake-world-server', '"command"', '"args"']) {
      assert.ok(!text.includes(leaked), `刷新返回不应泄露 ${leaked}`);
    }

    // 配置文件格式错误时返回 configError，不抛 500
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), '{bad json');
    const broken = await send('POST', '/api/world/refresh');
    assert.equal(broken.status, 200);
    assert.equal(broken.body.worlds.length, 0);
    assert.ok(typeof broken.body.configError === 'string' && broken.body.configError.length > 0);
  });

  it('刷新单个适配器：清缓存重连；不存在的世界返回 404；冲突对端下线后恢复可用', async () => {
    writeCfg([{ id: 'a', env: { DOMAIN: 'mes' } }, { id: 'b', env: { DOMAIN: 'mes', SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo' } }]);
    const conflicted = await get('/api/world/overview');
    assert.deepEqual(conflicted.body.worlds.map((w: any) => w.status), ['conflict', 'conflict']);

    // 把 b 改成不可启动进程后刷新：b 不可用时不应阻塞 a 恢复为 ok
    fs.writeFileSync(
      path.join(dir, '.agentpod_worlds.json'),
      JSON.stringify({
        worlds: [
          { id: 'a', label: 'A', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', DOMAIN: 'mes' } },
          { id: 'b', label: 'B', type: 'mcp-world', command: '/no/such/bin', args: [] },
        ],
      }),
    );
    const afterBDown = await send('POST', '/api/world/refresh');
    assert.equal(afterBDown.status, 200);
    assert.equal(afterBDown.body.worlds.find((w: any) => w.worldId === 'a')?.status, 'ok');
    assert.equal(afterBDown.body.worlds.find((w: any) => w.worldId === 'b')?.status, 'unavailable');

    const one = await send('POST', '/api/world/a/refresh');
    assert.equal(one.status, 200);
    assert.equal(one.body.bindingLocked, false);
    assert.equal(one.body.worlds.find((w: any) => w.worldId === 'a')?.status, 'ok');
    assert.equal((await send('POST', '/api/world/nope/refresh')).status, 404);
  });
});
