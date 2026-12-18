/**
 * 真实 MOM-MCP 二进制的协议端到端测试（可选）：设置环境变量 MOM_MCP_BIN 指向已构建的 mom-mcp 才运行，
 * 否则整组跳过（CI 与没有 Rust 工具链的环境不受影响）。
 *   MOM_MCP_BIN=/path/to/mom-mcp npx tsx --test tests/world-protocol-real.test.ts
 * 订阅段经 `WorldRegistry.subscribe`（不是直接调后端客户端）：Registry 会把后端游标重新包装，
 * 连续续读走的正是这条包装后的链路。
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
  it('建运行 → 推进 → 一致性检查无失败；经 Registry Observe / Subscribe 连续读完；游标越界、跨世界显式报错', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'momproto-'));
    const db = path.join(dir, 'runs.sqlite3');
    const reg = new WorldRegistry();
    try {
      // 受信通道造一个运行：只推进 1 分钟就启动协议服务并 observe，之后再推进到第 45 分钟，
      // 这样 observe 给出的游标之后才有事件可读（游标在运行头部时订阅只会得到空页）。
      // 场景版本取 cnc 的最高版本：旧版本（如 v3）整个运行里只有 2 个事件，不够翻出 3 个有事件的页
      const trusted = await McpStdioCaller.spawn(BIN!, ['stdio', '--world-execute', '--db', db]);
      const listed: any = await trusted.callTool('list_scenarios', {});
      const version = Math.max(...listed.scenarios.filter((x: any) => x.scenario_id === 'cnc').map((x: any) => x.version));
      const opened: any = await trusted.callTool('open_scenario', { scenario_id: 'cnc', version });
      assert.equal(opened.ok, true);
      await trusted.callTool('advance_to', { run_id: opened.run_id, target_minute: 1 });

      const args = ['stdio', '--world-protocol', '--world-run', opened.run_id, '--db', db];

      // 一致性检查直接对原始调用器跑（不经过 Registry）：C05 允许为提醒，但不得有失败
      const checker = await McpStdioCaller.spawn(BIN!, args);
      const report = await runConformance(checker);
      await checker.close();
      assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => c.status === 'fail')));

      const client = new McpWorldClient(await McpStdioCaller.spawn(BIN!, args));
      reg.register({ worldId: 'mom', label: 'MOM', domain: 'mes', backend: client });

      const snap = await reg.observe('mom', { selection: { type: 'work_order' } });
      assert.equal(snap.clock, 1);
      assert.ok(snap.cursor, 'observe 必须给出可续读的游标');

      for (let t = 2; t <= 45; t++) await trusted.callTool('advance_to', { run_id: opened.run_id, target_minute: t });
      await trusted.close();

      // 经 Registry 从 observe 的游标起连续订阅：每一轮都用上一轮返回的 nextCursor 原样续读，
      // 不重新 observe、不修补游标。Registry 会把后端游标重新包装一次，这里验证的正是这条包装后的链路
      let cursor = snap.cursor!;
      const ids = new Set<string>();
      let pagesWithEvents = 0;
      for (let i = 0; i < 200; i++) {
        // limit=1：每个事件一页，页数就等于事件数，能稳定凑出多个有事件的页
        const p = await reg.subscribe('mom', { cursor, limit: 1 });
        assert.ok(p.nextCursor, '每一页（含空页）都必须返回 nextCursor');
        for (const e of p.events) ids.add(e.id);
        if (p.events.length === 0) {
          // 空页：游标不回退、不报错，并且还能继续用它再读一次
          const again = await reg.subscribe('mom', { cursor: p.nextCursor, limit: 1 });
          assert.equal(again.events.length, 0, '到头之后再读仍是空页');
          assert.ok(again.nextCursor, '空页之后续读也要返回 nextCursor');
          break;
        }
        pagesWithEvents += 1;
        assert.notEqual(p.nextCursor, cursor, '有事件的页，游标必须前进');
        cursor = p.nextCursor;
      }
      assert.ok(pagesWithEvents >= 3, `应至少连续读到 3 个有事件的页，实际 ${pagesWithEvents}`);
      assert.equal(ids.size, pagesWithEvents, 'limit=1 时每页一个事件，事件 ID 应当唯一');

      // 连续订阅之后 observe 仍然正常：运行已推进到第 45 分钟，且能看到工单
      const after = await reg.observe('mom', { selection: { type: 'work_order' } });
      assert.equal(after.clock, 45);
      assert.ok(after.objects.length > 0);
      assert.equal(after.objects[0].ref.type, 'work_order');

      // 跨世界使用游标：Registry 在碰后端之前就拒绝（ACCESS_DENIED），不依赖服务端
      const other = new McpWorldClient(await McpStdioCaller.spawn(BIN!, args));
      reg.register({ worldId: 'mom-b', label: 'MOM-B', domain: 'mes', backend: other });
      await assert.rejects(reg.subscribe('mom-b', { cursor: snap.cursor! }), { code: 'ACCESS_DENIED' });
      await assert.rejects(reg.subscribe('mom', { cursor: 'not-a-cursor' }), { code: 'ACCESS_DENIED' });

      // 超过网关 read_events 上限（10000）的游标：由服务端统一报 CURSOR_EXPIRED，而不是透传内部校验错误。
      // 这一条直接调原始客户端——Registry 的游标是包装过的，没法在它上面伪造一个越界的后端游标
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
