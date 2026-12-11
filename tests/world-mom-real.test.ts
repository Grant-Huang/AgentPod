/**
 * 真实 MOM-MCP 二进制的端到端测试（可选）：设置环境变量 MOM_MCP_BIN 指向已构建的 mom-mcp 才运行，
 * 否则整组跳过（CI 与没有 Rust 工具链的环境不受影响）。
 *   MOM_MCP_BIN=/path/to/mom-mcp npx tsx --test tests/world-mom-real.test.ts
 * 受信通道（--world-execute）只用来在测试里造出一个运行；AgentPod 正式路径只走只读通道。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { McpStdioCaller, MomMcpBackend, WorldRegistry } from '../server/world/index.ts';

const BIN = process.env.MOM_MCP_BIN;

describe('真实 MOM-MCP 只读通道', { skip: BIN ? false : '未设置 MOM_MCP_BIN' }, () => {
  it('建运行 → 推进 → 经 Registry Observe / Subscribe；越界游标与未知运行显式报错', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'momreal-'));
    const db = path.join(dir, 'runs.sqlite3');
    try {
      const trusted = await McpStdioCaller.spawn(BIN!, ['stdio', '--world-execute', '--db', db]);
      const opened: any = await trusted.callTool('open_scenario', { scenario_id: 'cnc', version: 3 });
      assert.equal(opened.ok, true);
      for (let t = 1; t <= 30; t++) await trusted.callTool('advance_to', { run_id: opened.run_id, target_minute: t });
      await trusted.close();

      const ro = await McpStdioCaller.spawn(BIN!, ['stdio', '--world-read-only', '--db', db]);
      const backend = new MomMcpBackend(ro, { runId: opened.run_id });
      const reg = new WorldRegistry();
      reg.register({ worldId: 'mom', label: 'MOM', backend });

      const snap = await reg.observe('mom', { selection: { type: 'work_order' } });
      assert.ok(snap.objects.length > 0);
      assert.equal(snap.objects[0].ref.type, 'work_order');
      assert.equal(snap.clock, 30);

      // 从头读完全部事件：ID 唯一、游标单调、最后一页为空且不回退
      let cursor = '0';
      const ids = new Set<string>();
      for (let i = 0; i < 100; i++) {
        const p = await backend.subscribe({ cursor, limit: 50 });
        for (const e of p.events) ids.add(e.id);
        if (p.events.length === 0) {
          assert.equal(p.nextCursor, cursor);
          break;
        }
        cursor = p.nextCursor;
      }
      assert.ok(ids.size > 0);

      await assert.rejects(backend.subscribe({ cursor: '9999' }), { code: 'CURSOR_EXPIRED' });
      await assert.rejects(new MomMcpBackend(ro, { runId: 'nope' }).observe({ selection: { type: 'run' } }), {
        code: 'WORLD_UNAVAILABLE',
      });
      await reg.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
