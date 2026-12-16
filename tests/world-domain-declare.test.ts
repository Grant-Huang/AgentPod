/**
 * 业务域声明：基础卡片的世界也要能参加“每个业务域只有一个权威来源”的检查。
 * 规则按业务域而不是按外部系统：同一个外部系统（如 Odoo）可以用两个身份接入，只要业务域不同。
 * 用假世界服务（tests/fixtures/fake-world-server.mjs）：CARD=off 是基础卡片，CARD=on 是 v1.1 详细卡片。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { parseWorldConfig } from '../server/world/config.ts';
import { McpStdioCaller, McpWorldClient, WorldError, WorldRegistry, type WorldBackend } from '../server/world/index.ts';
import { isKnownWorldDomain, orderWithComparisons, summarizeDomainAuthorities, summarizeMultiRoleSystems, worldDomainLabel } from '../src/shared/worldDomains.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;

const open: WorldRegistry[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

/** 起一个假世界，并数它的 observe 调用次数（被拒绝的调用不能碰后端）。 */
async function world(env: Record<string, string>) {
  const caller = await McpStdioCaller.spawn(process.execPath, [FAKE], { env });
  const inner = new McpWorldClient(caller);
  const calls = { observe: 0 };
  const backend: WorldBackend = {
    capabilities: () => inner.capabilities(),
    observe: (r) => ((calls.observe += 1), inner.observe(r)),
    close: () => inner.close(),
  };
  return { backend, calls };
}
const basic = (env: Record<string, string> = {}) => world({ CARD: 'off', ...env });
const carded = (env: Record<string, string> = {}) => world({ CARD: 'on', ...env });
const registryOf = () => {
  const reg = new WorldRegistry();
  open.push(reg);
  return reg;
};

describe('业务域声明：配置解析', () => {
  const entry = (extra: Record<string, unknown>) => ({ worlds: [{ id: 'w', label: 'W', type: 'mcp-world', command: 'x', args: [], ...extra }] });

  it('domain 可选；写了就必须是目录里的业务域', () => {
    assert.equal(parseWorldConfig(entry({}))[0].domain, undefined);
    assert.equal(parseWorldConfig(entry({ domain: 'erp' }))[0].domain, 'erp');
    assert.throws(() => parseWorldConfig(entry({ domain: 'manufacturing' })), /domain 须为 mes \/ erp/);
    assert.throws(() => parseWorldConfig(entry({ domain: 5 })), /domain 须为/);
  });

  it('业务域目录：八项；人读名称；目录外的 id 原样显示', () => {
    for (const id of ['mes', 'erp', 'scm', 'crm', 'qms', 'wms', 'plm', 'other']) assert.ok(isKnownWorldDomain(id), id);
    assert.equal(worldDomainLabel('mes'), 'MES/MOM');
    assert.equal(worldDomainLabel('custom-x'), 'custom-x');
  });
});

describe('业务域声明：重复检查', () => {
  it('两个基础卡片世界都声明 mes：都拒绝使用，说明点名同域世界，被拒的调用不碰后端', async () => {
    const a = await basic();
    const b = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend, domain: 'mes' });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend, domain: 'mes' });
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => w.status), ['conflict', 'conflict']);
    assert.deepEqual(ov[0].conflictWorlds, ['a', 'b']);
    assert.deepEqual(ov[0].domain, { id: 'mes', label: 'MES/MOM', from: 'config' });
    assert.ok(ov[0].reason?.includes('业务域「mes」'));
    const listed = await reg.list();
    assert.ok(listed.every((w) => 'unavailable' in w && w.reason?.includes('业务域「mes」')));
    await assert.rejects(reg.observe('a', { selection: { type: 'work_order' } }), code('ACCESS_DENIED'));
    assert.equal(a.calls.observe + b.calls.observe, 0);
  });

  it('基础卡片世界与详细卡片世界声明同一个域也冲突', async () => {
    const a = await carded({ DOMAIN: 'mes' });
    const b = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend, domain: 'mes' });
    assert.deepEqual((await reg.overview()).map((w) => w.status), ['conflict', 'conflict']);
  });

  it('同一个外部系统两个身份：erp 一条、mes 一条，两条都正常', async () => {
    const erp = await carded({ SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', DOMAIN: 'erp' });
    const mes = await carded({ SYSTEM: 'odoo', SYSTEM_LABEL: 'Odoo', DOMAIN: 'mes' });
    const reg = registryOf();
    reg.register({ worldId: 'odoo-erp', label: 'Odoo（ERP）', backend: erp.backend });
    reg.register({ worldId: 'odoo-mes', label: 'Odoo（MES）', backend: mes.backend });
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => w.status), ['ok', 'ok']);
    assert.deepEqual(ov.map((w) => w.domain?.id), ['erp', 'mes']);
    assert.ok(ov.every((w) => w.domain?.from === 'card'));
    assert.deepEqual((await reg.list()).map((w) => ('unavailable' in w ? 'x' : w.domain?.id)), ['erp', 'mes']);
  });

  it('基础卡片世界也能以两个身份接入：配置声明 erp 与 mes', async () => {
    const erp = await basic();
    const mes = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'odoo-erp', label: 'Odoo（ERP）', backend: erp.backend, domain: 'erp' });
    reg.register({ worldId: 'odoo-mes', label: 'Odoo（MES）', backend: mes.backend, domain: 'mes' });
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => w.status), ['ok', 'ok']);
    assert.deepEqual(ov.map((w) => w.domain?.from), ['config', 'config']);
  });

  it('没声明业务域的基础卡片世界仍放行（无法检查重复），总览里没有 domain', async () => {
    const a = await basic();
    const b = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend });
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => w.status), ['ok', 'ok']);
    assert.ok(ov.every((w) => w.domain === undefined));
  });

  it("'other' 不参加重复检查：两个都声明 other 也正常", async () => {
    const a = await basic();
    const b = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: a.backend, domain: 'other' });
    reg.register({ worldId: 'b', label: 'B', backend: b.backend, domain: 'other' });
    assert.deepEqual((await reg.overview()).map((w) => w.status), ['ok', 'ok']);
  });
});

describe('业务域声明：与卡片不一致', () => {
  it('配置声明 erp、卡片说 mes：拒绝使用，说明两边各说了什么，不碰后端', async () => {
    const w = await carded({ DOMAIN: 'mes' });
    const reg = registryOf();
    reg.register({ worldId: 'w', label: 'W', backend: w.backend, domain: 'erp' });
    const [ov] = await reg.overview();
    assert.equal(ov.status, 'conflict');
    assert.ok(ov.reason?.includes('「erp」') && ov.reason.includes('「mes」') && ov.reason.includes('不一致'));
    await assert.rejects(reg.observe('w', { selection: { type: 'work_order' } }), code('ACCESS_DENIED'));
    await assert.rejects(reg.visibleOperations('w'), code('ACCESS_DENIED'));
    assert.equal(w.calls.observe, 0);
    const [l] = await reg.list();
    assert.ok('unavailable' in l && l.reason?.includes('不一致'));
  });

  it('不一致的世界不占用业务域：另一个同域世界不受牵连', async () => {
    const bad = await carded({ DOMAIN: 'mes' });
    const good = await carded({ DOMAIN: 'mes' });
    const reg = registryOf();
    reg.register({ worldId: 'bad', label: 'Bad', backend: bad.backend, domain: 'erp' });
    reg.register({ worldId: 'good', label: 'Good', backend: good.backend });
    const ov = await reg.overview();
    assert.equal(ov.find((w) => w.worldId === 'bad')?.status, 'conflict');
    assert.equal(ov.find((w) => w.worldId === 'good')?.status, 'ok');
  });
});

describe('业务域声明：对照源', () => {
  it('基础卡片的对照源与权威世界声明同域：可用；声明不同域：拒绝', async () => {
    const authority = await basic();
    const same = await basic();
    const other = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: authority.backend, domain: 'mes' });
    reg.register({ worldId: 'sim', label: '仿真', backend: same.backend, comparisonOf: 'a', domain: 'mes' });
    reg.register({ worldId: 'bad', label: '异域', backend: other.backend, comparisonOf: 'a', domain: 'erp' });
    const ov = await reg.overview();
    assert.equal(ov.find((w) => w.worldId === 'a')?.status, 'ok');
    assert.equal(ov.find((w) => w.worldId === 'sim')?.status, 'ok');
    const bad = ov.find((w) => w.worldId === 'bad');
    assert.equal(bad?.status, 'unavailable');
    assert.equal(bad?.reason, '对照源与权威世界须声明同一业务域');
  });

  it('没声明业务域的基础卡片对照源仍按原规则拒绝（两边都得有业务域）', async () => {
    const authority = await basic();
    const cmp = await basic();
    const reg = registryOf();
    reg.register({ worldId: 'a', label: 'A', backend: authority.backend });
    reg.register({ worldId: 'sim', label: '仿真', backend: cmp.backend, comparisonOf: 'a' });
    assert.equal((await reg.overview()).find((w) => w.worldId === 'sim')?.reason, '对照源与权威世界须声明同一业务域');
  });
});

describe('设置页展示顺序', () => {
  it('对照源紧跟它的权威世界，其余保持原顺序', () => {
    const ids = (l: Array<{ worldId: string }>) => l.map((w) => w.worldId);
    assert.deepEqual(
      ids(orderWithComparisons([{ worldId: 'a' }, { worldId: 'b' }, { worldId: 'sim', comparisonOf: 'a' }, { worldId: 'c' }])),
      ['a', 'sim', 'b', 'c'],
    );
    // 权威世界不在列表里：对照源留在原位，不丢
    assert.deepEqual(ids(orderWithComparisons([{ worldId: 'x', comparisonOf: 'gone' }, { worldId: 'b' }])), ['x', 'b']);
  });

  it('业务域权威矩阵与多角色外部系统汇总：每域 1 套权威、Odoo 可同时任 MES 与 ERP', () => {
    const sample = [
      {
        worldId: 'odoo-mes',
        label: 'Odoo（MES）',
        status: 'ok' as const,
        domain: { id: 'mes', label: 'MES/MOM', from: 'card' as const },
        source: { system: 'odoo', label: 'Odoo', instance: 'plant-1' },
      },
      {
        worldId: 'odoo-erp',
        label: 'Odoo（ERP）',
        status: 'ok' as const,
        domain: { id: 'erp', label: 'ERP', from: 'card' as const },
        source: { system: 'odoo', label: 'Odoo', instance: 'corp' },
      },
      {
        worldId: 'sim-mes',
        label: 'MES 仿真',
        status: 'ok' as const,
        comparisonOf: 'odoo-mes',
        domain: { id: 'mes', label: 'MES/MOM', from: 'card' as const },
        source: { system: 'sim', label: 'Sim' },
      },
      {
        worldId: 'crm-a',
        label: 'CRM A',
        status: 'conflict' as const,
        domain: { id: 'crm', label: 'CRM', from: 'config' as const },
        conflictWorlds: ['crm-a', 'crm-b'],
      },
      {
        worldId: 'crm-b',
        label: 'CRM B',
        status: 'conflict' as const,
        domain: { id: 'crm', label: 'CRM', from: 'config' as const },
        conflictWorlds: ['crm-a', 'crm-b'],
      },
    ];

    const authorities = summarizeDomainAuthorities(sample);
    assert.equal(authorities.find((d) => d.domainId === 'mes')?.state, 'assigned');
    assert.equal(authorities.find((d) => d.domainId === 'mes')?.comparisons.length, 1);
    assert.equal(authorities.find((d) => d.domainId === 'erp')?.state, 'assigned');
    assert.equal(authorities.find((d) => d.domainId === 'crm')?.state, 'conflict');
    assert.equal(authorities.find((d) => d.domainId === 'wms')?.state, 'unassigned');

    const multi = summarizeMultiRoleSystems(sample);
    assert.equal(multi.length, 1);
    assert.equal(multi[0].system, 'odoo');
    assert.deepEqual(multi[0].roles.map((r) => r.domainId), ['mes', 'erp']);
  });
});
