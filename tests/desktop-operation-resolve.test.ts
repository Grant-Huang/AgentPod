/**
 * 绑定的操作名必须对得上世界卡片（issue #139）。
 *
 * 现象：卡片里的操作是「mes.analysis.read_work_order_flow」（带域前缀），模型落进规格绑定时写成了
 * 裸名「read_work_order_flow」。规格阶段没拦，固化后运行态按卡片 ID 精确匹配，才在最后一步报
 * 「该世界没有这项查询操作」，用户无法自己修复。
 *
 * 这里守住：
 *  - 对账规则：唯一的点号边界后缀才归一；多个对应就不猜；对不上只给"最近似"提示、不自动采用；
 *  - 规格阶段：归一并写进假设 / 歧义变成必须回答的问题 / 对不上转成带提示的数据缺口；
 *  - Manifest 阶段：运行态真正用的 operationId 被改成完整 ID，页面用的绑定 ID 不变；
 *  - 端到端：改写后的 Manifest 在运行态调用，后端收到的是卡片里的完整 ID。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptySpec, evaluateSpecReadiness, resolveOperationId } from '../src/shared/desktopSpec.ts';
import { normalizeSpec, verifyAndNormalizeManifest } from '../server/desktopDesigner.ts';
import { invokeManifestOperation } from '../server/desktops.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const FLOW = 'mes.analysis.read_work_order_flow';
const CARD_IDS = [FLOW, 'mes.production.read_shift_capacity_snapshot', 'mes.quality.read_defect_summary'];

describe('resolveOperationId：对账规则', () => {
  it('卡片里就有：exact', () => {
    assert.deepEqual(resolveOperationId(FLOW, CARD_IDS), { kind: 'exact', id: FLOW });
  });
  it('裸名只对应一个：resolved，返回完整 ID', () => {
    assert.deepEqual(resolveOperationId('read_work_order_flow', CARD_IDS), { kind: 'resolved', id: FLOW });
  });
  it('部分前缀（域.操作）同样按点号边界归一', () => {
    assert.deepEqual(resolveOperationId('analysis.read_work_order_flow', CARD_IDS), { kind: 'resolved', id: FLOW });
  });
  it('边界必须是点号：只是名字的后半截不匹配', () => {
    const r = resolveOperationId('work_order_flow', CARD_IDS);
    assert.equal(r.kind, 'missing', '`work_order_flow` 不是任何 ID 的点号后缀，不能当成 read_work_order_flow');
  });
  it('多个操作以它结尾：ambiguous，列出全部候选，不替用户猜', () => {
    const ids = ['mes.a.read_flow', 'mes.b.read_flow', 'mes.c.other'];
    assert.deepEqual(resolveOperationId('read_flow', ids), { kind: 'ambiguous', candidates: ['mes.a.read_flow', 'mes.b.read_flow'] });
  });
  it('对不上：missing，只给名字相近的提示，且不会把它当成可采用的结果', () => {
    const r = resolveOperationId('read_workorder_flow', CARD_IDS);
    assert.equal(r.kind, 'missing');
    assert.ok(r.kind === 'missing' && r.suggestions.includes(FLOW), '提示里应有最接近的操作');
  });
  it('毫不相干的名字：没有提示，不凑数', () => {
    const r = resolveOperationId('launch_rocket', CARD_IDS);
    assert.deepEqual(r, { kind: 'missing', suggestions: [] });
  });
  it('空名字：missing，不抛错', () => {
    assert.deepEqual(resolveOperationId('  ', CARD_IDS), { kind: 'missing', suggestions: [] });
  });
});

// ───────────────────────── 规格阶段 ─────────────────────────

const world = (ids: string[], extra: Record<string, unknown> = {}) => ({
  worldId: 'mom-mgr',
  operations: ids.map((id) => ({ id, label: `标签:${id}` })),
  ...extra,
});
const specOf = (bindings: unknown[], extra: Record<string, unknown> = {}) => ({
  ...emptySpec(),
  goal: '精益流动看板',
  sections: ['流动'],
  metrics: ['在制'],
  bindings,
  // 区块沿用绑定里的原始写法（可能是裸名），用来同时覆盖区块来源的归一
  blocks: bindings.length
    ? [{ id: 'flow', label: '流转', worldId: 'mom-mgr', operationId: (bindings[0] as { operationId: string }).operationId, type: 'number', path: 'data.qty' }]
    : [],
  ...extra,
});
const bind = (operationId: string, worldId = 'mom-mgr') => ({ worldId, operationId, label: 'x', reason: '看工单流转' });

describe('normalizeSpec：规格阶段对账', () => {
  it('保留阶段筛选到区块，拒绝无效数组以免静默扩大查询范围', () => {
    const plan = (value_add_stages: unknown) => normalizeSpec(specOf([
      { ...bind(FLOW), arguments: { value_add_stages } },
    ]), [world(CARD_IDS)]);
    const spec = plan(['processing']);
    assert.deepEqual(spec.bindings[0].arguments, { value_add_stages: ['processing'] });
    assert.deepEqual(spec.blocks?.[0].arguments, spec.bindings[0].arguments);
    assert.throws(() => plan([1]), /查询列表参数/);
  });
  it('裸名被改成卡片里的完整 ID，并如实写进假设', () => {
    const spec = normalizeSpec(specOf([bind('read_work_order_flow')]), [world(CARD_IDS)]);
    assert.deepEqual(spec.bindings.map((b) => b.operationId), [FLOW]);
    assert.ok(spec.assumptions.some((a) => a.includes('read_work_order_flow') && a.includes(FLOW)), '归一必须对用户可见');
    assert.equal(evaluateSpecReadiness(spec).state, 'ready', '归一成功后不应再有阻止项');
  });
  it('已经是完整 ID：原样保留，不产生多余的假设', () => {
    const spec = normalizeSpec(specOf([bind(FLOW)]), [world(CARD_IDS)]);
    assert.deepEqual(spec.bindings.map((b) => b.operationId), [FLOW]);
    assert.deepEqual(spec.assumptions, []);
  });
  it('裸名与完整 ID 同时出现：归一后只剩一个绑定', () => {
    const spec = normalizeSpec(specOf([bind(FLOW), bind('read_work_order_flow')]), [world(CARD_IDS)]);
    assert.equal(spec.bindings.length, 1);
  });
  it('已被归一的规格再规整一次结果不变（客户端每轮都会回传规格）', () => {
    const once = normalizeSpec(specOf([bind('read_work_order_flow')]), [world(CARD_IDS)]);
    const twice = normalizeSpec(once, [world(CARD_IDS)]);
    assert.deepEqual(twice.bindings, once.bindings);
  });
  it('名字对应多个操作：变成必须回答的问题，规格被阻止，不替用户选', () => {
    const spec = normalizeSpec(specOf([bind('read_flow')]), [world(['mes.a.read_flow', 'mes.b.read_flow'])]);
    assert.equal(spec.bindings.length, 0);
    const q = spec.questions.find((x) => x.text.includes('read_flow'));
    assert.ok(q?.decisive, '必须是关键问题');
    assert.deepEqual(q!.options.map((o) => o.detail).sort(), ['mes.a.read_flow', 'mes.b.read_flow']);
    const r = evaluateSpecReadiness(spec);
    assert.equal(r.state, 'blocked');
    assert.ok(r.blockers.some((b) => b.includes('read_flow')));
  });
  it('对不上的名字：转成数据缺口，并带上最接近的操作（仍不自动采用）', () => {
    const spec = normalizeSpec(specOf([bind('read_workorder_flow')]), [world(CARD_IDS)]);
    assert.equal(spec.bindings.length, 0);
    const gap = spec.dataGaps.find((g) => g.includes('看工单流转'));
    assert.ok(gap, '缺口里仍用"为什么要用它"指认');
    assert.ok(gap!.includes(`卡片里名字最接近的操作：${FLOW}`));
  });
  it('毫不相干的名字：缺口里没有"最接近"提示', () => {
    const spec = normalizeSpec(specOf([bind('launch_rocket')]), [world(CARD_IDS)]);
    assert.ok(spec.dataGaps.some((g) => g.includes('看工单流转') && !g.includes('最接近')));
  });
  it('世界不可用：不做对账，照旧当成缺口（行为不变）', () => {
    const spec = normalizeSpec(specOf([bind('read_work_order_flow')]), [world(CARD_IDS, { unavailable: true })]);
    assert.equal(spec.bindings.length, 0);
    assert.ok(spec.dataGaps.length > 0);
  });
  it('操作名写在别的世界上：不会跨世界借用', () => {
    const spec = normalizeSpec(specOf([bind('read_work_order_flow', 'other')]), [world(CARD_IDS)]);
    assert.equal(spec.bindings.length, 0);
  });
});

// ───────────────────────── Manifest 阶段 + 端到端 ─────────────────────────

const makeRegistry = (calls: string[]) => {
  const reg = new WorldRegistry();
  const backend: WorldBackend = {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: [], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1',
          domain: { id: 'mes', label: '制造执行' },
          source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
          identifiers: [],
          operations: CARD_IDS.map((id) => ({ id, label: id, capability: 'analysis', kind: 'query', status: 'enabled', maturity: 'verified', freshness: { mode: 'live' }, parameters: [] })),
        },
      };
    },
    async observe() { return { asOf: '2026-12-15T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [] }; },
    async query(req) {
      calls.push(req.operation);
      return { operation: req.operation, asOf: '2026-12-15T10:00:01Z', data: { ok: true }, truncated: false };
    },
    async close() {},
  };
  reg.register({ worldId: 'mom-mgr', label: '精益世界', backend });
  return reg;
};
const manifestWith = (operationId: string) => ({
  worldIds: ['mom-mgr'],
  operations: [{ id: 'read_work_order_flow', worldId: 'mom-mgr', operationId, mode: 'query' }],
  intents: [],
  acceptsParams: [],
});

describe('verifyAndNormalizeManifest：运行态用的 operationId 对得上卡片', () => {
  it('保留阶段筛选到区块，拒绝无效数组以免静默扩大查询范围', () => {
    const plan = (value_add_stages: unknown) => normalizeSpec(specOf([
      { ...bind(FLOW), arguments: { value_add_stages } },
    ]), [world(CARD_IDS)]);
    const spec = plan(['processing']);
    assert.deepEqual(spec.bindings[0].arguments, { value_add_stages: ['processing'] });
    assert.deepEqual(spec.blocks?.[0].arguments, spec.bindings[0].arguments);
    assert.throws(() => plan([1]), /查询列表参数/);
  });
  it('裸名被改成完整 ID；页面调用用的绑定 id 不变；有一条说明', async () => {
    const { manifest, warnings } = await verifyAndNormalizeManifest(manifestWith('read_work_order_flow'), makeRegistry([]));
    assert.equal(manifest.operations[0].operationId, FLOW);
    assert.equal(manifest.operations[0].id, 'read_work_order_flow', '页面里写死的绑定 ID 不能变');
    assert.ok(warnings.some((w) => w.includes('已对应到') && w.includes(FLOW)));
    assert.ok(!warnings.some((w) => w.includes('未在世界')), '已经说明归一，不再重复报"未找到"');
  });
  it('已经是完整 ID：没有任何提示', async () => {
    const { manifest, warnings } = await verifyAndNormalizeManifest(manifestWith(FLOW), makeRegistry([]));
    assert.equal(manifest.operations[0].operationId, FLOW);
    assert.deepEqual(warnings, []);
  });
  it('只去掉本世界多写的一层前缀，调用仍使用原绑定 ID', async () => {
    const calls: string[] = [];
    const reg = makeRegistry(calls);
    const { manifest, warnings } = await verifyAndNormalizeManifest(manifestWith(`mom-mgr.${FLOW}`), reg);
    const { id, operationId } = manifest.operations[0];
    assert.equal(id, 'read_work_order_flow');
    assert.equal(operationId, FLOW);
    assert.deepEqual(warnings, [], '换算没有歧义，不打扰用户');
    const result = await invokeManifestOperation(manifest, reg, { bindingId: id, mode: 'runtime' });
    assert.equal(result.status, 200);
    assert.deepEqual(calls, [FLOW]);

    for (const mismatch of [`other.${FLOW}`, `mom-mgr.mom-mgr.${FLOW}`, 'mom-mgr.read_work_order_flow']) {
      const { manifest: unresolved } = await verifyAndNormalizeManifest(manifestWith(mismatch), reg);
      assert.equal(unresolved.operations[0].operationId, mismatch);
    }
  });
  it('对不上但有相近操作：警告里写出"最近似"，不自动改写', async () => {
    const { manifest, warnings } = await verifyAndNormalizeManifest(manifestWith('read_workorder_flow'), makeRegistry([]));
    assert.equal(manifest.operations[0].operationId, 'read_workorder_flow');
    assert.ok(warnings.some((w) => w.includes('最近似') && w.includes(FLOW)));
  });
  it('完全对不上：沿用原来的"未找到"提示（行为不变）', async () => {
    const { warnings } = await verifyAndNormalizeManifest(manifestWith('launch_rocket'), makeRegistry([]));
    assert.ok(warnings.some((w) => w.includes('launch_rocket') && w.includes('未在世界')));
  });
  it('端到端：改写后的 Manifest 在运行态调用，后端收到的是完整 ID（修复前这里是 400）', async () => {
    const calls: string[] = [];
    const reg = makeRegistry(calls);
    // 对照：未经对账的裸名 Manifest，运行态被注册表精确匹配拒绝（复现 issue 的现象）
    const bare = await invokeManifestOperation(
      { ...manifestWith('read_work_order_flow'), operations: manifestWith('read_work_order_flow').operations.map((o) => ({ ...o, label: 'x', access: 'read' as const })) } as never,
      reg,
      { bindingId: 'read_work_order_flow', mode: 'runtime', params: {}, runSessionId: 'before' },
      'd:v1',
    );
    assert.equal(bare.status, 400, '前提：裸名确实会让运行态失败');
    assert.deepEqual(calls, []);

    const { manifest } = await verifyAndNormalizeManifest(manifestWith('read_work_order_flow'), reg);
    const fixed = await invokeManifestOperation(manifest, reg, { bindingId: 'read_work_order_flow', mode: 'runtime', params: {}, runSessionId: 'after' }, 'd:v1');
    assert.equal(fixed.status, 200);
    assert.deepEqual(calls, [FLOW]);
  });
});
