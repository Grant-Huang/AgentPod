/**
 * 用真实 MOM-MCP 二进制验证“同一业务域只绑定一个外部来源”（可选，与 world-http-real 用同样的开关）。
 *
 * 设置 MOM_MCP_HTTP_BIN（已构建的 analysis_snapshot 示例）和 MOM_MCP_HTTP_SNAPSHOT（授权快照）才运行，否则整组跳过：
 *   cd <mom-mcp 仓库> && cargo build --locked --example analysis_snapshot
 *   MOM_MCP_HTTP_BIN=<mom-mcp>/target/debug/examples/analysis_snapshot \
 *   MOM_MCP_HTTP_SNAPSHOT=<mom-mcp>/fixtures/work-order-delay-demo.json \
 *   npx tsx --test tests/world-domain-real.test.ts
 *
 * 和 tests/world-domain-declare.test.ts（假世界）的区别：这里的世界都是真实 MOM-MCP 进程，业务域来自真实卡片
 * （`mes` / 制造执行），验证的是 AgentPod 对**真实卡片**的判定，而不是对着自己写的假服务。
 *
 * 范围与局限（务必看清，不要外推）：
 * - 两个世界是同一个二进制、同一份快照起的两个进程，操作集相同（mes.work_order.find / read_delay，均为 query）。
 *   它们不是部署里的两个不同来源（工单快照与班次产能分析），后者需要带站点的模拟运行库，这里没有搭。
 * - 没有经过设置页或桌面界面，只走注册表接口。
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { McpStdioCaller, McpWorldClient, ReferenceLedger, WorldError, WorldRegistry } from '../server/world/index.ts';

const BIN = process.env.MOM_MCP_HTTP_BIN;
const SNAPSHOT = process.env.MOM_MCP_HTTP_SNAPSHOT;

const code = (c: string) => (e: unknown) => e instanceof WorldError && e.code === c;

const open: WorldRegistry[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

/** 起一个真实 MOM-MCP 世界（stdio，显式开 v1.2 卡片）。 */
async function realWorld() {
  const caller = await McpStdioCaller.spawn(BIN!, [SNAPSHOT!, '--world-card-v1-2'], { env: {} });
  return new McpWorldClient(caller);
}

/** 两个真实世界：mom 与 mom2，都声明业务域 mes。 */
async function pair() {
  const reg = new WorldRegistry();
  open.push(reg);
  reg.register({ worldId: 'mom', label: '真实世界 A', backend: await realWorld() });
  reg.register({ worldId: 'mom2', label: '真实世界 B', backend: await realWorld() });
  return reg;
}

/** 两步查询：先 find 拿引用，再 read_delay；返回迟交秒数。 */
async function lateSeconds(reg: WorldRegistry, worldId: string) {
  const refs = new ReferenceLedger();
  const found: any = await reg.query(worldId, { operation: 'mes.work_order.find', arguments: { order_number: 'WO-123' } }, { refs });
  const delay: any = await reg.query(worldId, { operation: 'mes.work_order.read_delay', arguments: { reference: found.data.reference } }, { refs });
  return delay.data.evidence.late_seconds as number;
}

describe('真实 MOM-MCP：同一业务域只绑定一个外部来源', { skip: BIN && SNAPSHOT ? false : '未设置 MOM_MCP_HTTP_BIN / MOM_MCP_HTTP_SNAPSHOT' }, () => {
  it('真实卡片声明的业务域是 mes；两个都在线时，双双被拒绝，一个数据也读不到', async () => {
    const reg = await pair();
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => [w.worldId, w.status, w.domain?.id]), [['mom', 'conflict', 'mes'], ['mom2', 'conflict', 'mes']]);
    assert.deepEqual(ov[0].conflictWorlds, ['mom', 'mom2']);
    assert.match(ov[0].reason ?? '', /业务域「mes」被多个世界声明/);
    for (const id of ['mom', 'mom2']) {
      await assert.rejects(lateSeconds(reg, id), code('ACCESS_DENIED'), id);
    }
  });

  it('只注册一个世界时正常：数据来自真实进程', async () => {
    const reg = new WorldRegistry();
    open.push(reg);
    reg.register({ worldId: 'mom', label: '真实世界', backend: await realWorld() });
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => [w.worldId, w.status, w.domain?.id]), [['mom', 'ok', 'mes']]);
    assert.equal(await lateSeconds(reg, 'mom'), 1800);
  });
});
