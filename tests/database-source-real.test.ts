/**
 * AgentPod 与 MOM-MCP 数据库来源的双端联调（可选）：同一个设备桌面读取两套表结构不同的仿客户库。
 * 没设置变量时整组跳过，CI 不受影响。数据是模拟的，不能代替真实客户库的验收。
 *
 *   cd <mom-mcp 仓库> && cargo build --locked --bin mom-mcp
 *   python3 -B scripts/check_database_connector.py export --output <空目录>
 *   cd <agentpod 仓库> && MOM_MCP_ADAPTER_BIN=<mom-mcp>/target/debug/mom-mcp \
 *     MOM_MCP_DATABASE_FIXTURE=<空目录> npx tsx --test tests/database-source-real.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { desktopDeviceList } from '../server/desktopDeviceList.ts';
import { readEquipmentSnapshot } from '../server/desktopEquipment.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { runConformance } from '../server/world/conformance.ts';
import { getWorldRegistry, McpStdioCaller, ReferenceLedger } from '../server/world/index.ts';
import { DEFAULT_GATEWAY_SETTINGS, type StreamEvent } from '../src/shared/types.ts';

const BIN = process.env.MOM_MCP_ADAPTER_BIN;
const FIXTURE = process.env.MOM_MCP_DATABASE_FIXTURE;
type Json = Record<string, any>;

describe('MOM-MCP 数据库来源双端联调', { skip: BIN && FIXTURE ? false : '未设置 MOM_MCP_ADAPTER_BIN / MOM_MCP_DATABASE_FIXTURE' }, () => {
  const cwd = process.cwd();
  let dir = '';

  /** 把一套仿客户库配置成当前唯一的制造来源 */
  function connect(name: string) {
    dir = mkdtempSync(path.join(tmpdir(), 'database-real-'));
    const args = ['world-adapter', '--binding', path.join(path.resolve(cwd, FIXTURE!), `binding-${name}.json`)];
    writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({ worlds: [{ id: 'mes', label: '客户库', type: 'mcp-world', command: BIN, args }] }));
    process.chdir(dir);
    resetWorldRegistryForTests();
    return args;
  }

  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    process.chdir(cwd);
    resetWorldRegistryForTests();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  /** 设备桌面显示的表格 */
  async function deviceTable(): Promise<{ rows: Json[]; text: string }> {
    const events: StreamEvent[] = [];
    assert.equal(await desktopDeviceList({ prompt: '生成设备列表', contextConfig: { desktopWorldIds: ['mes'] } as never,
      emit: (e) => events.push(e), settings: DEFAULT_GATEWAY_SETTINGS }), true);
    const table = events.flatMap((e) => (e.type === 'a2ui_surface' ? e.surface.components : []))[0] as Json;
    assert.ok(table, JSON.stringify(events));
    return { rows: table.rows, text: events.map((e) => (e.type === 'text_delta' ? e.delta : '')).join('') };
  }

  it('两套库都符合协议，设备桌面显示的设备和状态相同', async () => {
    const shown: Json[] = [];
    for (const name of ['a', 'b']) {
      const args = connect(name);
      const caller = await McpStdioCaller.spawn(BIN!, args);
      try {
        const report = await runConformance(caller);
        assert.deepEqual(report.checks.filter((c) => c.status === 'fail'), []);
      } finally { await caller.close(); }
      const { rows, text } = await deviceTable();
      assert.ok(rows.length > 5 && rows.some((r) => r.当前状态 !== '未提供'), JSON.stringify(rows));
      assert.match(text, /模拟数据/); // 来源名写明是模拟数据，不能被当成真实客户
      assert.doesNotMatch(text, /未能读取/); // 走的是设备总览，不是退回清单
      shown.push(rows.map((r) => [r.设备编号 ?? '', r.当前状态, r.所属产线]).map((r) => r.slice(1)));
      await getWorldRegistry().close();
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
    assert.deepEqual(shown[0], shown[1]);
  });

  it('续页沿用首页的截面时刻，逐页读到的总览能合并；窗口产量带完整性说明', async () => {
    connect('b'); // 这套库没有声明完整截止时刻，截面取采集时刻，每次读取都不同
    const refs = new ReferenceLedger();
    const query = async (operation: string, args: Json) => await getWorldRegistry().query('mes', { operation, arguments: args }, { refs });
    let pages = 0;
    const snapshot = await readEquipmentSnapshot(async (args) => {
      if (pages++) await new Promise((r) => setTimeout(r, 300)); // 让采集时刻走过至少一秒
      const r = await query('mes.equipment.read_overview', args);
      return { ok: true, data: r.data, time_context: { kind: r.timeContext?.kind }, truncated: r.truncated };
    });
    assert.ok(!('error' in snapshot), JSON.stringify(snapshot));
    assert.ok(pages > 3);
    assert.equal(snapshot.simulated, false); // 直连数据库按实时来源处理，由来源名说明这是模拟库

    const output = await query('mes.production.read_output', { from: '2026-03-09T06:00:00-07:00', to: '2026-03-10T00:00:00-07:00' });
    assert.equal(output.data.complete, true);
    assert.ok(Number(output.data.good_quantity) > 0 && Number(output.data.scrap_quantity) > 0);
  });
});
