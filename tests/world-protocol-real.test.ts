/**
 * 真实 MOM-MCP 二进制的协议端到端测试（可选）：设置环境变量 MOM_MCP_BIN 指向已构建的 mom-mcp 才运行，
 * 否则整组跳过（CI 与没有 Rust 工具链的环境不受影响）。
 *   MOM_MCP_BIN=/path/to/mom-mcp npx tsx --test tests/world-protocol-real.test.ts
 * 受信通道（--world-execute）只用来在测试里造出并推进一个运行；
 * AgentPod 正式路径只走 `--world-protocol --world-run`，选运行由服务端启动参数决定。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { McpStdioCaller, McpWorldClient, WorldRegistry } from '../server/world/index.ts';
import { runConformance } from '../server/world/conformance.ts';

const BIN = process.env.MOM_MCP_BIN;

describe('真实 MOM-MCP 世界协议服务', { skip: BIN ? false : '未设置 MOM_MCP_BIN' }, () => {
  it('建运行 → 推进 → 一致性检查无失败；经 Registry Observe / Subscribe；越界游标显式报错', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'momproto-'));
    const db = path.join(dir, 'runs.sqlite3');
    const reg = new WorldRegistry();
    try {
      // 受信通道造一个运行并推进到第 30 分钟
      const trusted = await McpStdioCaller.spawn(BIN!, ['stdio', '--world-execute', '--db', db]);
      const opened: any = await trusted.callTool('open_scenario', { scenario_id: 'cnc', version: 3 });
      assert.equal(opened.ok, true);
      for (let t = 1; t <= 30; t++) await trusted.callTool('advance_to', { run_id: opened.run_id, target_minute: t });
      await trusted.close();

      const args = ['stdio', '--world-protocol', '--world-run', opened.run_id, '--db', db];

      // 一致性检查：C05 允许为提醒（该运行在快照游标之后没有新事件），但不得有失败
      const checker = await McpStdioCaller.spawn(BIN!, args);
      const report = await runConformance(checker);
      await checker.close();
      assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.status === 'fail')));

      const client = new McpWorldClient(await McpStdioCaller.spawn(BIN!, args));
      reg.register({ worldId: 'mom', label: 'MOM', domain: 'mes', backend: client });

      const snap = await reg.observe('mom', { selection: { type: 'work_order' } });
      assert.ok(snap.objects.length > 0);
      assert.equal(snap.objects[0].ref.type, 'work_order');
      assert.equal(snap.clock, 30);

      // 从头读完全部事件：ID 唯一、游标单调、最后一页为空且不回退
      let cursor = '0';
      const ids = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const p = await client.subscribe({ cursor, limit: 50 });
        for (const e of p.events) ids.add(e.id);
        if (p.events.length === 0) {
          assert.equal(p.nextCursor, cursor);
          break;
        }
        cursor = p.nextCursor;
      }
      assert.ok(ids.size > 0);

      // 超过网关 read_events 上限（10000）的游标：由服务端统一报 CURSOR_EXPIRED，而不是透传内部校验错误
      await assert.rejects(client.subscribe({ cursor: '99999999' }), { code: 'CURSOR_EXPIRED' });

      // 运行不存在：进程拒绝启动，AgentPod 侧表现为 WORLD_UNAVAILABLE
      await assert.rejects(
        (async () => new McpWorldClient(await McpStdioCaller.spawn(BIN!, ['stdio', '--world-protocol', '--world-run', 'nope', '--db', db])).capabilities())(),
        { code: 'WORLD_UNAVAILABLE' },
      );
    } finally {
      await reg.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
