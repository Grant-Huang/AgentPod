/**
 * 绑定 ID 由服务端先定、模型照用、输出后只校验不改写（issue #133）。
 *
 * 背景：设计器让模型自由给绑定起名，同一个接口在不同提示词下会产出不同 ID
 * （`shift_capacity` 与 `sc_shift_snapshot`），外部集成按预览里的 ID 调用运行态会被白名单拒绝。
 * 这里守住三件事：
 *  - 标准 ID 由规格里的 worldId + operationId 确定性派生，与出现顺序、提示词无关；
 *  - 标准 ID 写进了发给模型的提示词；
 *  - 模型没照做时只给警告，不改写 Manifest（页面里写死了模型起的名字，改了会让页面调用对不上白名单）。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canonicalBindingIds, checkBindingIds, emptySpec } from '../src/shared/desktopSpec.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { designDesktopWithLLM, unescapeWholeHtml, formatBindingIdsForPrompt } from '../server/desktopDesigner.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const b = (worldId: string, operationId: string) => ({ worldId, operationId });
const idOf = (list: ReturnType<typeof canonicalBindingIds>, w: string, o: string) =>
  list.find((x) => x.worldId === w && x.operationId === o)?.id;

describe('canonicalBindingIds：确定性派生', () => {
  it('操作 ID 规整成字母数字下划线：点、冒号、横线折成下划线', () => {
    const ids = canonicalBindingIds([b('world-b', 'mes.production.read_shift_capacity_snapshot'), b('mes', 'work_order:list')]);
    assert.equal(idOf(ids, 'world-b', 'mes.production.read_shift_capacity_snapshot'), 'mes_production_read_shift_capacity_snapshot');
    assert.equal(idOf(ids, 'mes', 'work_order:list'), 'work_order_list');
  });

  it('同一组绑定换个顺序，每个绑定得到同一个 ID', () => {
    const a = canonicalBindingIds([b('w1', 'x.read'), b('w2', 'x.read'), b('w1', 'y')]);
    const c = canonicalBindingIds([b('w1', 'y'), b('w2', 'x.read'), b('w1', 'x.read')]);
    for (const e of a) assert.equal(idOf(c, e.worldId, e.operationId), e.id);
  });

  it('两个世界出现同名操作时才加世界前缀；不冲突的不加', () => {
    const ids = canonicalBindingIds([b('world-a', 'read_plan'), b('world-b', 'read_plan'), b('world-a', 'read_calendar')]);
    assert.equal(idOf(ids, 'world-a', 'read_plan'), 'world_a_read_plan');
    assert.equal(idOf(ids, 'world-b', 'read_plan'), 'world_b_read_plan');
    assert.equal(idOf(ids, 'world-a', 'read_calendar'), 'read_calendar');
  });

  it('同一世界同一操作重复出现只算一个；规整后为空退回 op；结果里没有重复 ID', () => {
    const ids = canonicalBindingIds([b('w', 'a'), b('w', 'a'), b('w', '...'), b('w2', '???')]);
    assert.equal(ids.filter((x) => x.worldId === 'w' && x.operationId === 'a').length, 1);
    assert.equal(idOf(ids, 'w', '...'), 'w_op', '两个都规整为空，靠世界前缀区分');
    assert.equal(new Set(ids.map((x) => x.id)).size, ids.length);
  });
});

describe('checkBindingIds：只报告，不改写', () => {
  const op = (id: string, worldId: string, operationId: string) => ({ id, worldId, operationId, label: id, mode: 'query' as const, access: 'read' as const });
  const manifest = (...operations: ReturnType<typeof op>[]): Pick<DesktopManifest, 'operations'> => ({ operations });
  const expected = canonicalBindingIds([b('mes', 'wo_list')]);

  it('用了约定 ID：没有警告；模型额外加的操作也不报', () => {
    assert.deepEqual(checkBindingIds(manifest(op('wo_list', 'mes', 'wo_list'), op('extra', 'mes', 'other')), expected), []);
  });

  it('起了别名：警告里写明实际 ID 与约定 ID，Manifest 本身不被改动', () => {
    const m = manifest(op('shift_capacity', 'mes', 'wo_list'));
    const w = checkBindingIds(m, expected);
    assert.equal(w.length, 1);
    assert.match(w[0], /shift_capacity/);
    assert.match(w[0], /wo_list/);
    assert.equal(m.operations[0].id, 'shift_capacity');
  });

  it('规格里的绑定没出现在 Manifest：单独提醒', () => {
    const w = checkBindingIds(manifest(), expected);
    assert.match(w[0], /没有出现在 Manifest/);
  });
});

describe('formatBindingIdsForPrompt', () => {
  it('没有绑定时不输出这一节；有绑定时列出 ID ← 世界.操作', () => {
    assert.equal(formatBindingIdsForPrompt([]), '');
    const text = formatBindingIdsForPrompt(canonicalBindingIds([b('mes', 'wo_list')]));
    assert.match(text, /绑定 ID（固定值，必须原样使用）/);
    assert.match(text, /- wo_list ← mes\.wo_list/);
  });
});

// ───────────── 端到端：设计器把 ID 写进提示词，输出后校验 ─────────────

const makeRegistry = () => {
  const reg = new WorldRegistry();
  const backend: WorldBackend = {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1',
          domain: { id: 'mes', label: '制造执行' },
          source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
          identifiers: [],
          operations: [
            { id: 'wo_list', label: '工单列表', capability: 'production', kind: 'observe', objectType: 'work_order', mode: 'list', status: 'enabled', maturity: 'verified' },
          ],
        },
      };
    },
    async observe() { return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [] }; },
    async close() {},
  };
  reg.register({ worldId: 'mes', label: '仿真 MES', backend });
  return reg;
};
const specWith = () => ({
  ...emptySpec(), goal: '班组长看 L1 线工单进度', sections: ['KPI', '工单表'], metrics: ['完工率'],
  bindings: [{ worldId: 'mes', operationId: 'wo_list', label: '工单列表', reason: '列工单' }],
  blocks: [{ id: 'qty', label: '数量', worldId: 'mes', operationId: 'wo_list', type: 'number', path: 'data.qty' }],
});
const pageWith = (id: string) =>
  JSON.stringify({
    name: '看板', description: 'd', category: 'oee', summary: 's',
    manifest: { worldIds: ['mes'], operations: [{ id, worldId: 'mes', operationId: 'wo_list', mode: 'observe_list' }], intents: [], acceptsParams: [] },
    html: `<!DOCTYPE html><html><body><script>AgentPodDesktop.invoke('${id}')</script></body></html>`,
  });
const ENDPOINT = { provider: 'gemini' as const, modelId: 'gemini-3-flash' };

describe('designDesktopWithLLM：标准 ID 进提示词，输出后只校验', () => {
  it('提示词里带约定的绑定 ID', async () => {
    let prompt = '';
    await designDesktopWithLLM({
      prompt: '做看板', endpoint: ENDPOINT, reg: makeRegistry(), spec: specWith(),
      invokeModel: async (req) => { prompt = req.messages.map((m) => m.text).join('\n'); return { text: pageWith('wo_list'), toolCalls: [] }; },
    });
    assert.match(prompt, /- wo_list ← mes\.wo_list/);
  });

  it('模型用了约定 ID：没有 ID 警告', async () => {
    const d = await designDesktopWithLLM({
      prompt: '做看板', endpoint: ENDPOINT, reg: makeRegistry(), spec: specWith(),
      invokeModel: async () => ({ text: pageWith('wo_list'), toolCalls: [] }),
    });
    assert.ok(!d.warnings.some((w) => /约定的/.test(w)));
  });

  it('模型起了别名：给警告，Manifest 和页面都保持模型原样输出（不改写）', async () => {
    const d = await designDesktopWithLLM({
      prompt: '做看板', endpoint: ENDPOINT, reg: makeRegistry(), spec: specWith(),
      invokeModel: async () => ({ text: pageWith('my_alias'), toolCalls: [] }),
    });
    assert.ok(d.warnings.some((w) => /my_alias/.test(w) && /wo_list/.test(w)));
    assert.equal(d.manifest.operations[0].id, 'my_alias');
    assert.match(d.html, /invoke\('my_alias'\)/, '页面里的调用没有被改写，和 Manifest 保持一致');
  });
});

describe('整页 HTML 被模型多转义一层', () => {
  const page = `<!DOCTYPE html>\n<html lang="zh-CN">\n<body>\n<div data-ap-block="qty"></div>\n<script>var a = "x\\ny", b = 'say \\"hi\\"';</script>\n</body>\n</html>`;
  const escaped = (s: string) => JSON.stringify(s).slice(1, -1);

  it('生成流程里还原后占位可识别，不再报缺区块', async () => {
    const design = async (html: string) => designDesktopWithLLM({
      prompt: '做看板', endpoint: ENDPOINT, reg: makeRegistry(), spec: specWith(),
      invokeModel: async () => ({ text: JSON.stringify({ ...JSON.parse(pageWith('wo_list')), html }), toolCalls: [] }),
    });
    const d = await design(escaped(page));
    assert.equal(d.html, page);
    assert.ok(!d.warnings.some((w) => /缺少必需区块/.test(w)), d.warnings.join());
  });

  it('只还原整页被转义的情况：正常页面、单行页面、只有局部转义的都原样保留', () => {
    assert.equal(unescapeWholeHtml(escaped(page)), page);
    assert.equal(unescapeWholeHtml(escaped(page.replace(/\n/g, ''))), page.replace(/\n/g, ''), '没有换行的页面也能还原');
    for (const ok of [
      page,
      page.replace(/\n/g, ''),
      `<html><body><script>var s = 'a\\nb \\"c\\"';</script></body></html>`,
      `<html lang='zh'><body><p title='x'>1</p></body></html>`,
    ]) assert.equal(unescapeWholeHtml(ok), ok);
    const broken = `<div class=\\"a\\">\\q</div>`;
    assert.equal(unescapeWholeHtml(broken), broken, '解不开时不改');
  });
});
