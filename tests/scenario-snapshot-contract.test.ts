/**
 * 试算快照契约（docs/SCENARIO_SNAPSHOT_CONTRACT.md）：快照是事实，不是模型的产物。
 *  1. 账本：只登记世界返回、且内核能用的快照；模型只拿到摘要，没法照着抄；
 *  2. 卡片：operation.produces 的格式校验（不认识的契约不报错）；
 *  3. 解析：scenario 组件只认 snapshotId，模型直接写的快照/基线一律拒绝，改动只能是人数等少数字段；
 *  4. 端到端：假世界 → world_query → 摘要 → emit_report_ui → 组件带出处；编造的引用被拒并告诉模型原因。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { parseCard } from '../server/world/validate.ts';
import { SnapshotLedger, SHIFT_CAPACITY_SNAPSHOT_CONTRACT } from '../server/world/snapshotLedger.ts';
import { parseScenarioComponent, type ResolvedSnapshot, type ScenarioComponent } from '../src/shared/scenarioShiftCapacity.ts';
import type { StreamEvent } from '../src/shared/types.ts';
import { BASELINE, snapshot } from './fixtures/scenario-shift-capacity.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const SNAP_OP = 'mes.shift_capacity.snapshot';

/** 带「当前实际分配」的完整快照（世界该返回的样子） */
const fullSnapshot = () => snapshot({ currentAllocation: BASELINE });

const register = (ledger: SnapshotLedger, data: unknown) =>
  ledger.register({ worldId: 'mes', operation: SNAP_OP, source: 'OpenMES（plant-a）', asOf: '2026-12-14T07:30:00+08:00', data });

// ───────────────────────── 1. 账本 ─────────────────────────

it('历史试算固定 A 的证据，B 同 ID 同操作不能替换，恢复报告不恢复账本权限', () => {
  const ledger = new SnapshotLedger();
  const data = fullSnapshot();
  const save = (instance: string) => ledger.register({
    worldId: 'mes', operation: SNAP_OP, source: 'MES', asOf: '2026-12-11T00:00:00Z', data,
    sourceFingerprint: { system: 'mes', instance, version: '1', mappingVersion: '1', revision: 'r1' },
  });
  const a = save('A');
  assert.ok(a.ok);
  const persisted = JSON.stringify(a.entry);
  data.site = 'B';
  const b = save('B');
  assert.ok(b.ok);
  assert.notEqual(a.entry.evidenceVersion, b.entry.evidenceVersion);
  assert.equal(JSON.stringify(ledger.get(a.entry.id)), persisted);
  assert.equal(JSON.parse(persisted).sourceFingerprint.instance, 'A');
  assert.equal(new SnapshotLedger().get(a.entry.id), null);
});

describe('SnapshotLedger：只登记世界返回的、能用的快照', () => {
  it('登记成功：给模型的是摘要和引用，不含任何逐项数据，没法照着抄', () => {
    const ledger = new SnapshotLedger();
    const r = register(ledger, fullSnapshot());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.summary.snapshot_id, 'snap_1');
    assert.deepEqual(r.summary.processes.map((p) => p.id), ['front', 'asm', 'pack']);
    assert.equal(r.summary.has_current_allocation, true);
    const text = JSON.stringify(r.summary);
    for (const leaked of ['laborTime', 'cycleTime', 'standardTimeSource', 'calendar', '"roster":', '420', 'P1', 'HR-skill-matrix']) {
      assert.ok(!text.includes(leaked), `摘要不应含「${leaked}」`);
    }
    assert.ok(ledger.get('snap_1'), '服务端保存了完整快照');
    assert.equal(ledger.get('snap_1')!.snapshot.processes.length, 3);
  });

  it('没有当前实际分配：登记但标明不能试算（没有可信基线）', () => {
    const ledger = new SnapshotLedger();
    const r = register(ledger, snapshot());
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.summary.has_current_allocation, false);
    assert.match(r.summary.note, /没有可信基线/);
    assert.equal(ledger.get('snap_1')!.baseline, null);
  });

  it('快照自身有输入错误：不登记，原样给出固定短句错误（最多 5 条）', () => {
    const ledger = new SnapshotLedger();
    const bad = fullSnapshot();
    bad.processes[1].laborTime = { value: 4, unit: '块钱/件' };
    const r = register(ledger, bad);
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.match(r.reason, /输入错误/);
    assert.ok(r.errors && r.errors.length >= 1 && r.errors.length <= 5);
    assert.equal(ledger.size(), 0);
  });

  it('不是对象 / 空对象 / 超大：都不登记', () => {
    const ledger = new SnapshotLedger();
    assert.equal(register(ledger, null).ok, false);
    assert.equal(register(ledger, [1, 2]).ok, false);
    assert.equal(register(ledger, 'x').ok, false);
    assert.equal(register(ledger, {}).ok, false, '空对象没有工序，内核报输入错误');
    const huge = fullSnapshot() as unknown as Record<string, unknown>;
    huge.blob = 'x'.repeat(400_001);
    const r = register(ledger, huge);
    assert.equal(r.ok, false);
    assert.equal(ledger.size(), 0);
  });

  it('引用只认登记过的：编造的、非字符串的都取不到；超过 8 份挤掉最早的', () => {
    const ledger = new SnapshotLedger();
    assert.equal(ledger.get('snap_1'), null);
    assert.equal(ledger.get(undefined), null);
    assert.equal(ledger.get({ id: 'snap_1' }), null);
    for (let i = 0; i < 9; i++) register(ledger, fullSnapshot());
    assert.equal(ledger.size(), 8);
    assert.equal(ledger.get('snap_1'), null, '最早的被挤掉');
    assert.ok(ledger.get('snap_9'));
  });

  it('人员模型如实标出：人数池 / 个人名册 / 只有人数', () => {
    const ledger = new SnapshotLedger();
    const model = (s: ReturnType<typeof fullSnapshot>) => {
      const r = register(ledger, s);
      return r.ok ? r.summary.people_model : null;
    };
    assert.equal(model(fullSnapshot()), 'roster');
    const pooled = fullSnapshot();
    pooled.personnel = { pools: [{ id: 'G', headcount: 4, skills: ['front', 'asm', 'pack'] }] };
    assert.equal(model(pooled), 'pools');
    const none = fullSnapshot();
    none.personnel = {};
    assert.equal(model(none), 'headcount_only');
  });
});

// ───────────────────────── 2. 卡片 produces ─────────────────────────

describe('卡片 operation.produces', () => {
  const card = (produces: unknown) => ({
    cardVersion: '1.2',
    cardRevision: 'r1',
    domain: { id: 'mes', label: '制造执行' },
    source: { system: 'openmes', label: 'OpenMES', version: '1', mappingVersion: '1' },
    identifiers: [],
    operations: [
      {
        id: SNAP_OP, label: '读快照', capability: 'shift_capacity', kind: 'query', status: 'enabled', tool: 't',
        parameters: [], ...(produces === undefined ? {} : { produces }),
      },
    ],
  });

  it('合法标识保留；不认识的契约名也保留（客户端不认识就当普通查询）', () => {
    for (const v of [SHIFT_CAPACITY_SNAPSHOT_CONTRACT, 'other_thing@2']) {
      const c = parseCard(card(v));
      assert.equal(c.operations.length, 1, v);
      assert.equal(c.operations[0].produces, v);
    }
  });

  it('格式不对：只丢这一项并记警告，不连累整张卡片', () => {
    for (const bad of ['', 'Shift@1', 'no_version', 'a@x', 123, 'x'.repeat(60) + '@1']) {
      const c = parseCard(card(bad));
      assert.equal(c.operations.length, 0, String(bad));
      assert.ok(c.ignoredOperations?.some((g) => g.id === SNAP_OP && /produces/.test(g.reason ?? '')), String(bad));
    }
  });
});

// ───────────────────────── 3. 解析：只认引用 ─────────────────────────

describe('parseScenarioComponent：快照只认引用', () => {
  const ledger = new SnapshotLedger();
  register(ledger, fullSnapshot());
  register(ledger, snapshot()); // snap_2：没有基线
  const resolve = (id: string): ResolvedSnapshot | null => {
    const e = ledger.get(id);
    return e ? { snapshot: e.snapshot, baseline: e.baseline, provenance: { snapshotId: e.id, worldId: e.worldId, operation: e.operation, source: e.source, asOf: e.asOf } } : null;
  };
  const item = (over: Record<string, unknown> = {}) => ({ id: 'sc', kind: 'scenario', scenarioType: 'shift_capacity', snapshotId: 'snap_1', ...over });
  const ok = (r: ReturnType<typeof parseScenarioComponent>): ScenarioComponent => {
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as { ok: true; component: ScenarioComponent }).component;
  };
  const why = (r: ReturnType<typeof parseScenarioComponent>) => {
    assert.equal(r.ok, false);
    return (r as { ok: false; reason: string }).reason;
  };

  it('只给 snapshotId：组件带上服务端保存的快照、事实基线和出处，不带结果', () => {
    const c = ok(parseScenarioComponent(item(), 'sc', resolve));
    assert.deepEqual(c.baseline, BASELINE);
    assert.equal(c.snapshot.snapshotId, 'snap-001');
    assert.deepEqual(c.provenance, { snapshotId: 'snap_1', worldId: 'mes', operation: SNAP_OP, source: 'OpenMES（plant-a）', asOf: '2026-12-14T07:30:00+08:00' });
    assert.equal(c.scenario, undefined);
    for (const k of ['result', 'lineCapacity', 'status']) assert.equal(k in c, false);
  });

  it('要试的改动：只改人数，由服务端在事实基线上推出方案；基线本身不变', () => {
    const c = ok(parseScenarioComponent(item({ scenarioJson: JSON.stringify({ processes: { asm: { headcount: 2 }, pack: { headcount: 1 } } }) }), 'sc', resolve));
    assert.deepEqual(c.scenario?.processes, { front: { headcount: 1 }, asm: { headcount: 2 }, pack: { headcount: 1 } });
    assert.deepEqual(c.baseline, BASELINE);
    const d = ok(parseScenarioComponent(item({ scenario: { demandQuantity: 150 } }), 'sc', resolve));
    assert.equal(d.scenario?.demandQuantity, 150);
  });

  it('模型直接写快照 / 基线（对象或 JSON 字符串）：一律拒绝，哪怕同时给了合法 snapshotId', () => {
    for (const extra of [{ snapshot: fullSnapshot() }, { snapshotJson: JSON.stringify(fullSnapshot()) }, { baseline: BASELINE }, { baselineJson: JSON.stringify(BASELINE) }]) {
      assert.match(why(parseScenarioComponent(item(extra), 'sc', resolve)), /不接受直接写入/);
    }
    assert.match(why(parseScenarioComponent({ id: 'sc', scenarioType: 'shift_capacity', snapshotJson: JSON.stringify(fullSnapshot()), baselineJson: JSON.stringify(BASELINE) }, 'sc', resolve)), /不接受直接写入/);
  });

  it('引用问题：缺失、编造、没有基线，各给固定短句原因', () => {
    assert.match(why(parseScenarioComponent(item({ snapshotId: undefined }), 'sc', resolve)), /缺少 snapshotId/);
    assert.match(why(parseScenarioComponent(item({ snapshotId: 'snap_99' }), 'sc', resolve)), /没有这份快照/);
    assert.match(why(parseScenarioComponent(item({ snapshotId: 7 }), 'sc', resolve)), /缺少 snapshotId/);
    assert.match(why(parseScenarioComponent(item({ snapshotId: 'snap_2' }), 'sc', resolve)), /没有可信基线/);
    assert.match(why(parseScenarioComponent(item(), 'sc')), /没有这份快照/, '没有解析器时同样不放行');
  });

  it('未注册的试算类型、被拒原因不回显模型给的内容', () => {
    assert.match(why(parseScenarioComponent(item({ scenarioType: 'line_balance' }), 'sc', resolve)), /未注册/);
    const reason = why(parseScenarioComponent(item({ scenarioJson: JSON.stringify({ processes: { 'evil<script>': { headcount: 1 } } }) }), 'sc', resolve));
    assert.ok(!reason.includes('evil'), '原因里不能回显模型给的工序名');
  });

  it('改动越界：不存在的工序、不支持的字段（指派/设备时段）、坏 JSON、超长、非对象都拒绝', () => {
    const bad = (scenarioJson: unknown) => parseScenarioComponent(item({ scenarioJson }), 'sc', resolve);
    assert.match(why(bad(JSON.stringify({ processes: { nope: { headcount: 1 } } }))), /不存在的工序/);
    assert.match(why(bad(JSON.stringify({ processes: { asm: { efficiency: 1 } } }))), /不支持的字段/);
    assert.match(why(bad(JSON.stringify({ assignments: [{ personId: 'P1', processId: 'asm' }] }))), /不支持的字段/);
    assert.match(why(bad(JSON.stringify({ deviceUse: [] }))), /不支持的字段/);
    assert.match(why(bad('{bad')), /形状不对/);
    assert.match(why(bad(JSON.stringify([1]))), /形状不对/);
    assert.match(why(bad(' '.repeat(8_001))), /形状不对/);
    assert.match(why(parseScenarioComponent(item({ scenario: [1] }), 'sc', resolve)), /形状不对/);
  });
});

// ───────────────────────── 4. 端到端 ─────────────────────────

const route = {
  route_id: 'RT-72', revision: 'V5', status: 'approved', complete: true, effective: true, start: 'a',
  nodes: [{ id: 'b', title: '气密检验' }, { id: 'a', title: '装配' }, { id: 'c', title: '包装' }],
  edges: [
    { from: 'a', to: 'b', kind: 'main', label: '送检' },
    { from: 'b', to: 'a', kind: 'feedback', label: '不合格返修' },
    { from: 'b', to: 'c', kind: 'main', label: '合格放行' },
  ],
};
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapcontract-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({
    worlds: [
      {
        id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE],
        env: { ROUTE_JSON: JSON.stringify(route), CARD: 'on', QUERY: 'on', SNAPSHOT: 'on', SNAPSHOT_JSON: JSON.stringify(fullSnapshot()), INSTANCE: 'plant-a' },
      },
    ],
  }),
);
const { runHarnessSession } = await import('../server/harness.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { setGapLedgerForTests, GapLedger } = await import('../server/world/gaps.ts');
const http = await import('node:http');

type Call = { name: string; args: Record<string, unknown> };
/** 脚本化的假模型：第 n 次请求依次返回一个工具调用，脚本用完后返回最终回答。 */
async function scriptedModel(script: Call[]) {
  const bodies: unknown[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      const step = bodies.length - 1;
      res.setHeader('content-type', 'application/json');
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
      if (step < script.length) {
        const c = script[step];
        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `call_${step}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] } }], usage }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '已按现有数据回答。' } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

async function one(script: Call[], prompt?: string, enterpriseAssets?: 'none') {
  const ep = await scriptedModel(script);
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      enterpriseAssets,
      prompt: prompt ?? '把装配加一个人、包装减一个人，产能会怎样？外部系统工单数据请直接查。',
      history: [],
      settings: {
        lightweight: { provider: 'local', modelId: 'light-m', baseUrl: ep.url },
        escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: ep.url },
        maxSteps: 8,
        sqlErrorThreshold: 2,
        autoEscalate: false,
      },
      emit: (e) => events.push(e),
    });
  } finally {
    ep.close();
  }
  return { events, bodies: ep.bodies };
}

const getSnap: Call = { name: 'world_query', args: { world_id: 'mes', operation: SNAP_OP, arguments_json: '{}' } };
const emit = (component: Record<string, unknown>): Call => ({ name: 'emit_report_ui', args: { components: [{ id: 'sc1', kind: 'scenario', scenarioType: 'shift_capacity', ...component }] } });
const surfaces = (events: StreamEvent[]) => events.filter((e): e is Extract<StreamEvent, { type: 'a2ui_surface' }> => e.type === 'a2ui_surface');

describe('端到端：世界 → 摘要 → 试算组件', () => {
  before(() => setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json'))));
  afterEach(() => fs.rmSync(path.join(dir, '.agentpod_gaps.json'), { force: true }));
  after(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const draw = '为 RT-72 V5 生成 SVG 工艺路线图，突出返修';
  const readRoute = { name: 'world_query', args: { world_id: 'mes', operation: 'mes.route.read', arguments_json: '{"route_id":"RT-72","revision":"V5"}' } };
  const fakeDrawing = { name: 'create_artifact', args: { format: 'svg', title: '直接包装', content: '<svg>直接包装</svg>',
    diagram: { edges: [{ from: 'a', to: 'c' }], views: [{ focusEdges: [1], note: '直接包装' }] } } };

  it('已批准路线只接受高亮，保留返修和放行，丢弃模型伪造的捷径和文字', async () => {
    const { events, bodies } = await one([readRoute, fakeDrawing], draw);
    const svg = events.find(e => e.type === 'artifact')?.artifact.previewContent;
    assert.ok(svg, JSON.stringify(events));
    assert.match(JSON.stringify(bodies[1]), /不合格返修/);
    for (const word of ['RT-72', 'V5', '气密检验', '不合格返修', '合格放行', 'opacity="0.32"']) assert.ok(svg.includes(word), word);
    assert.doesNotMatch(svg, /直接包装/);
  });

  it('线束仿真仅接受显式演示请求，禁止正式回退和跳过复检', async () => {
    const config = path.join(dir, '.agentpod_worlds.json');
    const original = fs.readFileSync(config);
    const fixture = path.join(origCwd, 'tests/fixtures/wire-harness-route.json');
    const demo = JSON.parse(fs.readFileSync(fixture, 'utf8'));
    const worlds = JSON.parse(original.toString()).worlds;
    Object.assign(worlds[0].env, { BINDING: 'run_virtual_minute', SIM_ROUTE: 'on', ROUTE_JSON: JSON.stringify(demo) });
    const read = { name: 'world_query', args: { ...readRoute.args, arguments_json: '{"route_id":"wire-harness","revision":"1"}' } };
    const ask = '为 wire-harness 版本 1 画线束工艺路线图';
    const reset = async () => { await getWorldRegistry().close(); resetWorldRegistryForTests(); };
    await reset();
    try {
      fs.writeFileSync(config, JSON.stringify({ worlds }));
      const { events } = await one([read, fakeDrawing], '仿真演示，' + ask);
      const file = events.find(e => e.type === 'artifact')?.artifact;
      assert.ok(file?.previewContent, JSON.stringify(events));
      assert.match(file.fileName, /仿真/);
      for (const label of ['仿真工艺', '禁止用于生产', '必须复检', '合格且无质量冻结', '合格后抽样不合格', '复检前抽样不合格', '放行后抽样不合格'])
        assert.ok(file.previewContent.includes(label), label);
      assert.doesNotMatch(file.previewContent, /已批准|直接包装/);
      for (const prefix of ['', '不要仿真，', '正式工艺，不用模拟，']) {
        const formal = await one([read, fakeDrawing], prefix + ask);
        assert.equal(formal.bodies.length, 0);
        assert.ok(!formal.events.some(e => e.type === 'artifact'));
      }
      const { processRoute } = await import('../server/world/approvedRoute.ts');
      const reply = { operation: 'mes.route.read', truncated: false, data: demo };
      assert.equal(processRoute('mes', reply), undefined);
      assert.equal(processRoute('mes', { ...reply, data: route }, true), undefined);
      assert.equal(processRoute('mes', { ...reply, data: route, timeBase: 'run_virtual_minute' }), undefined);
      const cli = path.join(origCwd, 'scripts/check-process-route.ts');
      const args = ['mes', 'mes.route.read', fixture];
      assert.equal(spawnSync(process.execPath, [cli, ...args], { cwd: dir }).status, 1);
      const result = spawnSync(process.execPath, [cli, '--simulation', ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /仿真演示/);
    } finally {
      await reset();
      fs.writeFileSync(config, original);
    }
  });

  it('现场核验使用独立样本，不依赖排列顺序，漏返修、绕检、换条件和起点变化都失败', () => {
    const cli = path.join(origCwd, 'scripts/check-process-route.ts');
    const sample = path.join(dir, 'approved.json');
    const preview = path.join(dir, 'approved.svg');
    const check = (change: Record<string, unknown>) => {
      fs.writeFileSync(sample, JSON.stringify({ ...route, ...change }));
      return spawnSync(process.execPath, [cli, 'mes', 'mes.route.read', sample, preview], { cwd: dir, encoding: 'utf8' });
    };
    const [send, repair, release] = route.edges;
    for (const change of [{ start: 'b' }, { edges: [send, release] },
      { edges: [...route.edges, { ...send, to: 'c' }] }, { edges: [send, repair, { ...release, label: '直接放行' }] }]) {
      const result = check(change);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /不一致/);
      assert.equal(fs.existsSync(preview), false);
    }
    const result = check({ edges: [repair, send, release], nodes: [...route.nodes].reverse() });
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(preview, 'utf8'), /不合格返修/);
  });

  it('样本不变、来源返回错误路线时，现场核验失败且不出图', () => {
    const cli = path.join(origCwd, 'scripts/check-process-route.ts');
    const sample = path.join(dir, 'baseline.json');
    const worlds = path.join(dir, 'tampered-worlds.json');
    const preview = path.join(dir, 'tampered.svg');
    fs.writeFileSync(sample, JSON.stringify(route));
    const [send, repair, release] = route.edges;
    // 只改来源。前三项（漏返修、绕检捷径、条件对调）由样本对比发现，
    // 后三项（版本不符、未批准、已失效）在查询校验时就被拒绝。
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ edges: [send, release] }, /不一致/],
      [{ edges: [...route.edges, { ...send, to: 'c' }] }, /不一致/],
      [{ edges: [send, { ...repair, label: release.label }, { ...release, label: repair.label }] }, /不一致/],
      [{ revision: 'V4' }, /校验未通过/],
      [{ status: 'draft' }, /校验未通过/],
      [{ effective: false }, /校验未通过/],
    ];
    for (const [change, reason] of cases) {
      fs.writeFileSync(worlds, JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE],
        env: { ROUTE_JSON: JSON.stringify({ ...route, ...change }), CARD: 'on', QUERY: 'on' } }] }));
      const result = spawnSync(process.execPath, [cli, 'mes', 'mes.route.read', sample, preview],
        { cwd: dir, encoding: 'utf8', env: { ...process.env, AGENTPOD_WORLDS_FILE: worlds } });
      assert.equal(result.status, 1, JSON.stringify(change));
      assert.match(result.stderr, reason, JSON.stringify(change));
      assert.equal(fs.existsSync(preview), false);
    }
  });

  it('隔离模式没有可靠来源，不调用模型或查询，也不降级为手绘', async () => {
    const { events, bodies } = await one([readRoute, fakeDrawing], draw, 'none');
    assert.equal(bodies.length, 0);
    assert.ok(!events.some(e => e.type === 'artifact' || e.type === 'tool_call'));
    assert.match(JSON.stringify(events), /未生成工艺图/);
  });

  it('不借用上轮路线，不接收其他契约、错误版本或模型自行指定的版本', async () => {
    for (const script of [[fakeDrawing], [getSnap, fakeDrawing], [readRoute, fakeDrawing]]) {
      const { events } = await one(script, draw.replace('V5', 'V50'));
      assert.ok(!events.some(e => e.type === 'artifact'));
      assert.match(JSON.stringify(events), /未生成工艺图/);
    }
  });

  it('查询回显版本不符时不交付，普通流程图、否定和说明请求不进入工艺绘图', async () => {
    const other = { ...readRoute, args: { ...readRoute.args, arguments_json: readRoute.args.arguments_json.replace('V5', 'V6') } };
    const { events } = await one([other, fakeDrawing], draw.replace('V5', 'V6'));
    assert.ok(events.some(e => e.type === 'tool_result' && !e.ok));
    assert.ok(!events.some(e => e.type === 'artifact'));
    const { isProcessRouteDrawing } = await import('../server/exec/router.ts');
    for (const prompt of ['画采购流程图', '不要画工艺路线图', '解释这张工艺图', '工艺路线图不用画', '用 Mermaid 画工艺流程图'])
      assert.equal(isProcessRouteDrawing(prompt), false, prompt);
    assert.ok(isProcessRouteDrawing('不要表格，请画工序关系图'));
  });

  it('拒绝截断、未生效、孤立工序和被通用布局静默修正的关系', async () => {
    const { processRoute, routeArtifact } = await import('../server/world/approvedRoute.ts');
    const check = (change: Record<string, unknown>, truncated = false) =>
      processRoute('mes', { operation: 'mes.route.read', truncated, data: { ...route, ...change } });
    const valid = check({});
    assert.ok(valid);
    assert.deepEqual(valid.edges, route.edges);
    assert.equal(routeArtifact(valid, { views: [{ focusEdges: [1, 99] }] }).content, routeArtifact(valid, {}).content);
    assert.equal(check({}, true), undefined);
    for (const change of [{ status: 'draft' }, { effective: false }, { complete: false }, { start: 'c' }, { revision: '' },
      { edges: [] }, { edges: route.edges.slice(0, 2) }, { edges: [...route.edges, route.edges[0]] },
      ...[{ kind: 'invalid' }, { to: 'missing' }, { label: '' }].map(extra => ({ edges: [{ ...route.edges[0], ...extra }, ...route.edges.slice(1)] }))])
      assert.equal(check(change), undefined);
  });

  it('模型只拿到摘要和 snapshot_id；用引用出的组件带事实基线和来源，方案由服务端推出', async () => {
    const { events, bodies } = await one([getSnap, emit({ snapshotId: 'snap_1', title: 'L1 试算', scenarioJson: JSON.stringify({ processes: { asm: { headcount: 2 }, pack: { headcount: 1 } } }) })]);

    // 发给模型的内容里有摘要与引用，没有逐项数据
    const afterQuery = JSON.stringify(bodies[1]);
    assert.match(afterQuery, /snap_1/);
    assert.match(afterQuery, /has_current_allocation/);
    for (const leaked of ['laborTime', 'standardTimeSource', 'HR-skill-matrix', 'currentAllocation"']) {
      assert.ok(!afterQuery.includes(leaked), `模型不应看到「${leaked}」`);
    }

    const s = surfaces(events);
    assert.equal(s.length, 1);
    const comp = s[0].surface.components[0] as ScenarioComponent;
    assert.equal(comp.kind, 'scenario');
    assert.equal(comp.snapshot.processes.length, 3);
    assert.deepEqual(comp.baseline, BASELINE);
    assert.deepEqual(comp.scenario?.processes.asm, { headcount: 2 });
    assert.equal(comp.provenance?.snapshotId, 'snap_1');
    assert.match(comp.provenance?.evidenceVersion ?? '', /^[a-f0-9]{64}$/);
    assert.equal(comp.provenance?.sourceFingerprint?.revision, 'r-1');
    assert.equal(comp.provenance?.worldId, 'mes');
    assert.equal(comp.provenance?.asOf, '2026-12-11T00:00:00Z', '时点取世界返回的 as_of，不是模型写的');
    assert.match(String(comp.provenance?.source), /OpenMES|制造|MES/);
  });

  it('编造的 snapshotId：不出组件，原因回给模型（它才知道要如实说明）', async () => {
    const { events, bodies } = await one([getSnap, emit({ snapshotId: 'snap_42' })]);
    assert.equal(surfaces(events).length, 0);
    const last = JSON.stringify(bodies[bodies.length - 1]);
    assert.match(last, /rejected/);
    assert.match(last, /没有这份快照/);
  });

  it('没先查世界就直接引用：同样拒绝', async () => {
    const { events, bodies } = await one([emit({ snapshotId: 'snap_1' })]);
    assert.equal(surfaces(events).length, 0);
    assert.match(JSON.stringify(bodies[bodies.length - 1]), /没有这份快照/);
  });

  it('模型自己写一份快照塞进组件：拒绝并说明原因，哪怕数字和世界返回的一模一样', async () => {
    const { events, bodies } = await one([getSnap, emit({ snapshotJson: JSON.stringify(fullSnapshot()), baselineJson: JSON.stringify(BASELINE) })]);
    assert.equal(surfaces(events).length, 0);
    assert.match(JSON.stringify(bodies[bodies.length - 1]), /不接受直接写入/);
  });
});
