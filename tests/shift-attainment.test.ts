/**
 * 班次达成偏差分析（docs/SHIFT_ATTAINMENT_SCENARIO.md §9 的验收样例）。
 * 纯逻辑测门禁与结论分类；集成部分用假世界子进程，按契约名发现查询、翻页、裁剪时间窗、对齐截面。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { buildAnalysisCatalog } from '../src/shared/analysisCatalog.ts';
import { listAnalyses, runAnalysis } from '../server/analysisCatalog.ts';
import { checkScope, composeReport, num, type AttainmentScope, type EvidenceRef } from '../server/shiftAttainment.ts';
import { resetCallBudgetForTests } from '../server/world/callBudget.ts';
import { getWorldRegistry } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { testWorldConnection } from '../server/world/connectionTest.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const SCOPE: AttainmentScope = { line: 'LINE-A', shift: 'SHIFT-0', local_date: '2026-03-08' };

/** 开班后第 m 分钟的站点时刻（与假服务的样例运行同一起点） */
const at = (m: number) => new Date(Date.parse('2026-03-08T08:00:00Z') + m * 60_000).toISOString().replace('.000Z', '+08:00');

/** 来源回包样例：计划 100、合格 80、待检 10（与 MOM-MCP 的 P25-68 一致） */
function attainmentData(over: Record<string, unknown> = {}) {
  return {
    line: 'LINE-A',
    shift: { id: 'SHIFT-0', local_date: '2026-03-08' },
    plan_quantity: 100, qualified_quantity: 80, pending_inspection_quantity: 10,
    attainment_rate: 0.8, gap_quantity: 20,
    from: at(0), to: at(480), snapshot_time: at(600),
    delivery: { overdue_open: 1, completed_late: 2 },
    gaps: ['customer_receipt'],
    orders: [],
    ...over,
  };
}

const ev = (id: string, snapshotTime: string | null = at(600)): EvidenceRef => ({
  id, contract: 'x@1', operation: 'op', snapshotTime, truncated: false, pages: 1,
});

const report = (data: Record<string, unknown>, extra: Partial<Parameters<typeof composeReport>[0]> = {}) => composeReport({
  scope: SCOPE,
  attainment: { data, evidence: ev('A', data.snapshot_time as string), simulated: false },
  losses: null,
  quality: null,
  missing: [],
  window: { from: at(0), to: at(480) },
  sameCut: true,
  ...extra,
});

const fact = (r: ReturnType<typeof report>, key: string) => r.facts.find((f) => f.key === key);

describe('班次达成：门禁与结论分类', () => {
  it('A1 计划 100、合格 80、待检 10：达成 80%、差额 20，每条事实带证据编号', () => {
    const r = report(attainmentData());
    assert.equal(fact(r, 'attainment_rate')?.value, 0.8);
    assert.equal(fact(r, 'gap_quantity')?.value, 20);
    assert.equal(fact(r, 'qualified_quantity')?.coverage, 'line');
    // 待检量来源不按班次过滤，一律标为运行级
    assert.equal(fact(r, 'pending_inspection_quantity')?.coverage, 'run');
    assert.ok(r.facts.every((f) => f.evidence === 'A'));
    assert.equal(r.shiftEnded, true);
  });

  it('A2 计划为 0：不显示达成率；实测合格 0 保持 0；-0.0 归一', () => {
    const r = report(attainmentData({ plan_quantity: 0, attainment_rate: null, qualified_quantity: -0 }));
    assert.equal(fact(r, 'attainment_rate'), undefined);
    assert.equal(Object.is(fact(r, 'qualified_quantity')?.value, -0), false);
    assert.equal(fact(r, 'qualified_quantity')?.value, 0);
    assert.equal(num(-0), 0);
    assert.equal(num(null), null);
  });

  it('来源无法按产线归属时，合格量标为运行级，不给本线达成率和差额', () => {
    const r = report(attainmentData({ gaps: ['work_order_line_alias'] }));
    assert.equal(fact(r, 'qualified_quantity')?.coverage, 'run');
    assert.equal(fact(r, 'attainment_rate'), undefined);
    assert.equal(fact(r, 'gap_quantity'), undefined);
    assert.ok(r.gaps.includes('work_order_line_alias'));
    assert.ok(r.notes.some((n) => /整个运行/.test(n)));
  });

  it('单产线确认：确认的产线与查询一致才按本线计算；待检量仍是运行级', () => {
    const at = '2026-12-23T00:00:00.000Z';
    const ok = report(attainmentData({ gaps: ['work_order_line_alias'] }), { singleLine: { line: 'LINE-A', at } });
    assert.equal(fact(ok, 'qualified_quantity')?.coverage, 'line');
    assert.match(fact(ok, 'qualified_quantity')?.label ?? '', /部署方确认/);
    assert.equal(fact(ok, 'attainment_rate')?.value, 0.8);
    assert.equal(fact(ok, 'pending_inspection_quantity')?.coverage, 'run');
    assert.deepEqual(ok.singleLine, { line: 'LINE-A', at, applied: true });
    assert.ok(ok.notes.some((n) => n.includes(at)));

    const other = report(attainmentData({ gaps: ['work_order_line_alias'] }), { singleLine: { line: 'LINE-B', at } });
    assert.equal(fact(other, 'attainment_rate'), undefined);
    assert.equal(other.singleLine?.applied, false);

    // 来源本身能按产线归属时，确认与否不影响结果
    const clean = report(attainmentData(), { singleLine: { line: 'LINE-A', at } });
    assert.equal(clean.lineAttributionMissing, false);
    assert.equal(clean.singleLine?.applied, false);
  });

  it('A5 班次进行中：差额标“班次未结束”，并说明不是最终结果', () => {
    const r = report(attainmentData({ snapshot_time: at(100) }));
    assert.equal(r.shiftEnded, false);
    assert.match(fact(r, 'gap_quantity')?.label ?? '', /班次未结束/);
    assert.ok(r.notes.some((n) => /尚未结束/.test(n)));
  });

  it('A6 截面不一致：不出设备与质量线索，并说明原因', () => {
    const losses = { data: { items: [{ equipment_id: 'VMC-01', losses: { fault_minutes: 40 } }] }, evidence: ev('L', at(601)), simulated: false };
    const r = report(attainmentData(), { losses, sameCut: false });
    assert.equal(r.clues.length, 0);
    assert.ok(r.notes.some((n) => /不是同一截面/.test(n)));
  });

  it('设备线索按损失分钟排序，不换算成件数；读满 100 台时提示可能不完整', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ equipment_id: `D-${i}`, losses: { fault_minutes: i === 7 ? 40 : 0 } }));
    const r = report(attainmentData(), { losses: { data: { items }, evidence: ev('L'), simulated: false } });
    assert.equal(r.clues.length, 1);
    assert.equal(r.clues[0]?.subject, 'D-7');
    assert.equal(r.clues[0]?.evidence, 'L');
    assert.ok(r.notes.some((n) => /100 台/.test(n)));
    assert.ok(r.notes.some((n) => /不是根因/.test(n)));
  });

  it('G1 回包范围与限定范围不一致时拒绝', () => {
    assert.throws(() => checkScope(attainmentData({ line: 'LINE-B' }), SCOPE), /限定范围/);
    assert.doesNotThrow(() => checkScope(attainmentData(), SCOPE));
  });

  it('目录：只有声明 shift_attainment@2 才可用，不依赖本机班历', () => {
    const items = buildAnalysisCatalog({
      skillInstalled: false,
      documentCount: 0,
      worlds: [{
        worldId: 'mes', label: 'MES', domain: 'mes', status: 'ok', verification: 'passed', calendarConfigured: false,
        operations: [{ id: 'any.name', label: '达成', produces: 'shift_attainment@2', disabledByPolicy: false, status: 'enabled' }],
      }],
    });
    assert.equal(items.find((i) => i.id === 'shift-attainment')?.status, 'available');
    assert.equal(items.find((i) => i.id === 'shift-capacity')?.status, 'unavailable');
  });
});

describe('班次达成：假世界集成', () => {
  const origCwd = process.cwd();
  let dir = '';
  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attainment-'));
    process.chdir(dir);
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    resetCallBudgetForTests();
    fs.rmSync(path.join(dir, '.agentpod_worlds.json'), { force: true });
    fs.rmSync(path.join(dir, '.agentpod_world_policy.json'), { force: true });
  });
  after(() => {
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const orders = Array.from({ length: 120 }, (_, i) => ({ work_order: `WO-${i}` }));
  const writeWorld = (env: Record<string, string> = {}) => {
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({
      worlds: [{
        id: 'mes', label: 'MES', type: 'mcp-world', command: process.execPath, args: [FAKE],
        env: {
          CARD: 'on', QUERY: 'on', ATTAINMENT: 'on', INSTANCE: 'plant-a', COMMITTED_MINUTE: '600',
          ATTAINMENT_JSON: JSON.stringify(attainmentData({ orders })),
          LOSSES_JSON: JSON.stringify({ items: [{ equipment_id: 'VMC-01', losses: { fault_minutes: 40, repair_minutes: 5 } }] }),
          QUALITY_JSON: JSON.stringify({ inspected_quantity: 90, defective_quantity: 4, gaps: ['sigma_level'] }),
          ...env,
        },
      }],
    }));
  };
  const ready = async () => {
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const item = (await listAnalyses()).find((i) => i.id === 'shift-attainment');
    assert.equal(item?.status, 'available', item?.reason);
  };

  it('按契约名发现、翻完订单页、读同窗设备与质量，结论带来源与证据', async () => {
    writeWorld();
    await ready();
    const r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report> & { source: string };
    assert.equal(r.source, 'OpenMES（plant-a）');
    assert.equal(r.evidence[0]?.pages, 3);
    assert.equal(r.evidence[0]?.truncated, false);
    assert.equal(r.evidence.length, 3);
    assert.equal(fact(r, 'attainment_rate')?.value, 0.8);
    assert.deepEqual(r.window, { from: at(0), to: at(480) });
    assert.ok(r.clues.some((c) => c.kind === 'equipment' && c.subject === 'VMC-01'));
    assert.ok(r.clues.some((c) => c.kind === 'quality'));
    assert.ok(r.gaps.includes('quality:sigma_level'));
  });

  it('A4 质量读取未接入：结论照出，说明缺质量数据', async () => {
    writeWorld({ QUALITY: 'off' });
    await ready();
    const r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.equal(fact(r, 'attainment_rate')?.value, 0.8);
    assert.ok(r.gaps.includes('未接入质量良率读取'));
    assert.ok(r.clues.every((c) => c.kind !== 'quality'));
  });

  // 仿真按整分钟提交，第 100 分钟已经完整，可以读到第 101 分钟；实时来源只能读到截面时刻
  for (const [kind, end] of [['run', 101], ['live_source', 100]] as const) it(`A5 班次进行中（${kind}）：补充读取的时间窗裁到已有数据，来源不报参数错误`, async () => {
    writeWorld({ TIME_CONTEXT: 'on', TIME_KIND: kind, COMMITTED_MINUTE: '100', ATTAINMENT_JSON: JSON.stringify(attainmentData({ snapshot_time: at(100) })) });
    await ready();
    const r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.deepEqual(r.window, { from: at(0), to: at(end) });
    assert.equal(r.shiftEnded, false);
    assert.ok(r.clues.some((c) => c.kind === 'equipment'));
  });

  it('A6 两次读取之间来源推进：重读一次后仍不一致就不做对照', async () => {
    writeWorld({ LOSSES_COMMITTED: '601' });
    await ready();
    const registry = getWorldRegistry();
    let queries = 0;
    const original = registry.query.bind(registry);
    registry.query = async (...args) => { queries += 1; return original(...args); };
    const r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.equal(queries, 10);
    assert.equal(r.clues.length, 0);
    assert.ok(r.notes.some((n) => /不是同一截面/.test(n)));
  });

  it('缺少开班日期就不查询；回包范围不符时拒绝', async () => {
    writeWorld();
    await ready();
    const registry = getWorldRegistry();
    let queries = 0;
    const original = registry.query.bind(registry);
    registry.query = async (...args) => { queries += 1; return original(...args); };
    await assert.rejects(runAnalysis('shift-attainment', { line: 'LINE-A', shift: 'SHIFT-0' }), /缺少开班日期/);
    assert.equal(queries, 0);
    await assert.rejects(runAnalysis('shift-attainment', { ...SCOPE, line: 'LINE-B' }), /限定范围/);
  });

  it('单产线确认落盘并绑定来源：确认后按本线算，换实例后失效，撤销后恢复', async () => {
    const aliased = { ATTAINMENT_JSON: JSON.stringify(attainmentData({ orders, gaps: ['work_order_line_alias'] })) };
    writeWorld(aliased);
    await ready();
    let r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.equal(fact(r, 'attainment_rate'), undefined);
    assert.equal(r.lineAttributionMissing, true);

    await getWorldRegistry().setSingleLine('mes', 'LINE-A');
    r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.equal(r.singleLine?.applied, true);
    assert.equal(fact(r, 'attainment_rate')?.value, 0.8);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, '.agentpod_world_policy.json'), 'utf8'));
    assert.equal(saved.singleLine.mes.line, 'LINE-A');
    assert.equal(saved.singleLine.mes.fingerprint.instance, 'plant-a');

    // 换到另一个实例：同一个世界编号，来源指纹变了，确认不再生效
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    writeWorld({ ...aliased, INSTANCE: 'plant-b' });
    await ready();
    r = await runAnalysis('shift-attainment', SCOPE) as unknown as ReturnType<typeof report>;
    assert.equal(r.singleLine, null);
    assert.equal(fact(r, 'attainment_rate'), undefined);

    await getWorldRegistry().setSingleLine('mes', null);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.agentpod_world_policy.json'), 'utf8')).singleLine.mes, undefined);
  });
});

describe('班次达成：界面展示辅助', () => {
  it('达成率按百分比，空值写“无数据”而不是 0，时间窗按来源时刻原样展示', async () => {
    const { formatFactValue, formatWindow, scopeComplete } = await import('../src/shared/shiftAttainment.ts');
    assert.equal(formatFactValue({ key: 'attainment_rate', value: 0.8 }), '80%');
    assert.equal(formatFactValue({ key: 'attainment_rate', value: 0.8125 }), '81.3%');
    assert.equal(formatFactValue({ key: 'plan_quantity', value: null }), '无数据');
    assert.equal(formatFactValue({ key: 'qualified_quantity', value: 0 }), '0');
    assert.equal(formatFactValue({ key: 'overdue_open', value: 2, unit: '张' }), '2 张');
    assert.equal(formatWindow({ from: at(0), to: at(101) }), '2026-03-08 08:00 +08:00 至 2026-03-08 09:41 +08:00（不含结束时刻）');
    assert.match(formatWindow(null), /尚未开始/);
    assert.equal(scopeComplete({ line: 'L', shift: 'S', local_date: ' ' }), false);
    assert.equal(scopeComplete(SCOPE), true);
  });
});
