/**
 * 用真实 MOM-MCP 二进制验证“同业务域两个世界”与 comparisonOf 对照源（可选，与 world-http-real 用同样的开关）。
 *
 * 设置 MOM_MCP_HTTP_BIN（已构建的 analysis_snapshot 示例）和 MOM_MCP_HTTP_SNAPSHOT（授权快照）才运行，否则整组跳过：
 *   cd <mom-mcp 仓库> && cargo build --locked --example analysis_snapshot
 *   MOM_MCP_HTTP_BIN=<mom-mcp>/target/debug/examples/analysis_snapshot \
 *   MOM_MCP_HTTP_SNAPSHOT=<mom-mcp>/fixtures/work-order-delay-demo.json \
 *   npx tsx --test tests/world-comparison-real.test.ts
 *
 * 和 tests/world-domain-declare.test.ts（假世界）的区别：这里两个世界都是真实 MOM-MCP 进程，业务域来自真实卡片
 * （`mes` / 制造执行），验证的是 AgentPod 对**真实卡片**的判定，而不是对着自己写的假服务。
 *
 * 范围与局限（务必看清，不要外推）：
 * - 两个世界是同一个二进制、同一份快照起的两个进程，操作集相同（mes.work_order.find / read_delay，均为 query）。
 *   它们不是部署里的 mom（工单快照）和 mom-sc（班次产能分析），后者需要带站点的模拟运行库，这里没有搭。
 * - 因为两边操作都是 query，“对照源去掉订阅”这一条在这里看不出来，仍只由假世界测试覆盖。
 * - 没有经过设置页或桌面界面，只走注册表接口。
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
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

/** 两个真实世界：mom（权威）与 mom2（可选 comparisonOf: mom）。 */
async function pair(comparison: boolean) {
  const reg = new WorldRegistry();
  open.push(reg);
  const authority = await realWorld();
  reg.register({ worldId: 'mom', label: '真实世界 A', backend: authority });
  reg.register({ worldId: 'mom2', label: '真实世界 B', backend: await realWorld(), comparisonOf: comparison ? 'mom' : undefined });
  return Object.assign(reg, { authority });
}

/** 两步查询：先 find 拿引用，再 read_delay；返回迟交秒数。 */
async function lateSeconds(reg: WorldRegistry, worldId: string, scope?: 'desktop') {
  const refs = new ReferenceLedger();
  const found: any = await reg.query(worldId, { operation: 'mes.work_order.find', arguments: { order_number: 'WO-123' } }, { refs, scope });
  const delay: any = await reg.query(worldId, { operation: 'mes.work_order.read_delay', arguments: { reference: found.data.reference } }, { refs, scope });
  return delay.data.evidence.late_seconds as number;
}

describe('真实 MOM-MCP：同业务域与 comparisonOf', { skip: BIN && SNAPSHOT ? false : '未设置 MOM_MCP_HTTP_BIN / MOM_MCP_HTTP_SNAPSHOT' }, () => {
  it('真实卡片声明的业务域是 mes；两个都在线且都不是对照源时，双双被拒绝', async () => {
    const reg = await pair(false);
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => [w.worldId, w.status, w.domain?.id]), [['mom', 'conflict', 'mes'], ['mom2', 'conflict', 'mes']]);
    assert.deepEqual(ov[0].conflictWorlds, ['mom', 'mom2']);
    assert.match(ov[0].reason ?? '', /业务域「mes」被多个世界声明/);
    for (const id of ['mom', 'mom2']) {
      await assert.rejects(lateSeconds(reg, id), code('ACCESS_DENIED'), id);
    }
  });

  it('把 mom2 配成 mom 的对照源：两个都恢复，权威世界在会话与桌面里都能查，数据来自真实进程', async () => {
    const reg = await pair(true);
    const ov = await reg.overview();
    assert.deepEqual(ov.map((w) => [w.worldId, w.status]), [['mom', 'ok'], ['mom2', 'ok']]);
    assert.equal(ov.find((w) => w.worldId === 'mom2')?.comparisonOf, 'mom');
    assert.equal(await lateSeconds(reg, 'mom'), 1800);
    assert.equal(await lateSeconds(reg, 'mom', 'desktop'), 1800);
  });

  it('对照源：只能在桌面里读；会话里被拒绝；权威世界下线（缓存过期）后对照源一并不可用', async () => {
    const reg = await pair(true);
    // 桌面：能读，且读到真实数据
    assert.equal(await lateSeconds(reg, 'mom2', 'desktop'), 1800);
    // 会话（不带 desktop 范围）：拒绝，且没有任何数据泄露
    await assert.rejects(lateSeconds(reg, 'mom2'), code('ACCESS_DENIED'), '会话里查对照源');
    await assert.rejects(reg.capabilities('mom2'), code('ACCESS_DENIED'), '会话里取对照源能力卡片');
    // 权威世界下线（关掉它的后端）：对照源依附于它。注意判定用的是能力卡片缓存（60 秒），
    // 所以下线后的 60 秒内对照源仍可读；缓存过期、重新探测失败之后才一并不可用。这里用模拟时钟跳过缓存期。
    await reg.authority.close();
    assert.equal(await lateSeconds(reg, 'mom2', 'desktop'), 1800, '缓存期内对照源仍可读（已知行为，见 docs/WORLD_ADAPTER.md §9.1）');
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
    try {
      await assert.rejects(lateSeconds(reg, 'mom2', 'desktop'), (e: unknown) => e instanceof WorldError, '缓存过期后查对照源');
    } finally {
      mock.timers.reset();
    }
  });
});
