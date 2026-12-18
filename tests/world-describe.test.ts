/**
 * world_describe 工具与 world_observe 的来源标注（docs/WORLD_CARD_V1_1.md §5）。
 * 用真实的 stdio 假世界服务，经配置文件和进程内单例走完整路径。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { getWorldRegistry, runWorldTool, WORLD_TOOL_NAMES } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { listAllTools } from '../server/skills.ts';

const FAKE_WORLD = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

describe('world_describe', () => {
  const origCwd = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worlddescribe-'));
    process.chdir(dir);
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    for (const f of ['.agentpod_worlds.json', '.agentpod_world_policy.json']) fs.rmSync(path.join(dir, f), { force: true });
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeCfg = (env: Record<string, string> = { CARD: 'on' }, id = 'w') =>
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [{ id, label: 'W', type: 'mcp-world', command: process.execPath, args: [FAKE_WORLD], env, ...(env.CARD === 'off' ? { domain: 'mes' } : {}) }] }));

  it('已登记为内置工具，并在 world 工具清单里', () => {
    assert.ok(WORLD_TOOL_NAMES.includes('world_describe'));
    assert.ok(listAllTools().some((t) => t.id === 'world_describe'));
  });

  it('world_list 带业务域与来源标签', async () => {
    writeCfg({ CARD: 'on', INSTANCE: 'plant-a' });
    const r: any = await runWorldTool('world_list', {});
    assert.deepEqual(r.worlds, [{ world_id: 'w', label: 'W', access_mode: 'evented', domain: 'MES', source: 'OpenMES（plant-a）' }]);
  });

  it('默认只给紧凑的操作清单：not_connected 也列出，不带字段明细，不泄露内部原因与版本', async () => {
    writeCfg();
    const r: any = await runWorldTool('world_describe', { world_id: 'w' });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'OpenMES');
    assert.equal(r.domain, 'MES');
    const byId = Object.fromEntries(r.operations.map((o: any) => [o.id, o]));
    assert.equal(byId['mes.downtime.read'].status, 'not_connected', '没接入的数据要让模型看到');
    assert.equal(byId['mes.work_order.read_status'].field_count, 3);
    assert.equal(byId['mes.work_order.read_status'].fields, undefined, '默认不展开字段');
    const text = JSON.stringify(r);
    for (const leaked of ['source_lacks_capability', 'mapping', '"reason"', 'v1']) assert.ok(!text.includes(leaked), `不应泄露 ${leaked}`);
    assert.deepEqual(r.identifiers, [{ kind: 'work_order_no', label: '工单号', object_types: ['work_order'], field: 'order_no' }]);
  });

  it('指定 capability 才展开字段：含义、单位、null 的含义、标识符类型、未验证的范围', async () => {
    writeCfg();
    const r: any = await runWorldTool('world_describe', { world_id: 'w', capability: 'work_order' });
    const op = r.operations.find((o: any) => o.id === 'mes.work_order.read_status');
    assert.equal(r.operations.length, 2);
    const qty = op.fields.find((f: any) => f.name === 'completed_qty');
    assert.deepEqual(qty, { name: 'completed_qty', type: 'integer', unit: '件', meaning: '车间报工累计完成数量，不代表财务已过账', nullable: true, null_means: '缺少报工证据' });
    assert.equal(op.fields.find((f: any) => f.name === 'order_no').identifier_kind, 'work_order_no');
    assert.deepEqual(op.scope.limits, [
      { dimension: 'site', value: 'SITE-A', enforcement: 'binding' },
      { dimension: 'line', enforcement: 'unverified' },
      { dimension: 'run', enforcement: 'binding' },
      { dimension: 'time_window', value: '08:00-12:00', enforcement: 'source' },
    ]);
    assert.doesNotMatch(JSON.stringify(r), /internal-123|private|secret/);
    assert.equal(op.maturity, undefined, 'verified 不单独标注');
  });

  it('operation_id 取单个操作；不存在时明确说明', async () => {
    writeCfg();
    const one: any = await runWorldTool('world_describe', { world_id: 'w', operation_id: 'mes.work_order.read_list' });
    assert.deepEqual(one.operations.map((o: any) => o.id), ['mes.work_order.read_list']);
    const none: any = await runWorldTool('world_describe', { world_id: 'w', operation_id: 'mes.nope.read' });
    assert.equal(none.count, 0);
    assert.ok(none.note);
  });

  it('被 AgentPod 策略关掉的操作，模型看不到；not_connected 的仍然可见', async () => {
    writeCfg();
    fs.writeFileSync(path.join(dir, '.agentpod_world_policy.json'), JSON.stringify({ disabledOps: { w: ['mes.work_order.read_status'] } }));
    const r: any = await runWorldTool('world_describe', { world_id: 'w' });
    const ids = r.operations.map((o: any) => o.id);
    assert.ok(!ids.includes('mes.work_order.read_status'));
    assert.ok(ids.includes('mes.work_order.read_list'));
    assert.ok(ids.includes('mes.downtime.read'));
  });

  it('旧世界（只有基础卡片）：给最简清单并明说没有详细信息', async () => {
    writeCfg({ CARD: 'off' });
    const r: any = await runWorldTool('world_describe', { world_id: 'w' });
    assert.equal(r.ok, true);
    assert.ok(r.note.includes('未提供详细能力卡片'));
    assert.ok(r.operations.every((o: any) => o.status === 'enabled' && o.field_count === undefined));
    assert.equal(r.source, undefined);
  });

  it('未注册的世界：ACCESS_DENIED，不抛异常', async () => {
    writeCfg();
    const r: any = await runWorldTool('world_describe', { world_id: 'nope' });
    assert.deepEqual([r.ok, r.code], [false, 'ACCESS_DENIED']);
  });

  it('world_observe 标明来源；读取操作未验证时提醒别说成已验证', async () => {
    writeCfg();
    // 单个读取（read_status）声明了 verified：只带来源
    const one: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order', object_id: 'WO-1' });
    assert.equal(one.source, 'OpenMES');
    assert.equal(one.maturity, undefined);
    // 列表读取没声明成熟度：按 unknown 处理并提醒
    const list: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'work_order' });
    assert.equal(list.source, 'OpenMES');
    assert.equal(list.maturity, 'unknown');
    assert.ok(list.maturity_note.includes('未经验证'));
  });

  it('被拦截的读取（not_connected）返回 UNSUPPORTED_CAPABILITY，不带来源信息', async () => {
    writeCfg();
    const r: any = await runWorldTool('world_observe', { world_id: 'w', object_type: 'downtime' });
    assert.deepEqual([r.ok, r.code], [false, 'UNSUPPORTED_CAPABILITY']);
    assert.equal(r.source, undefined);
  });
});
