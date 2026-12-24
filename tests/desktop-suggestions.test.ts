/** 设计会话的分析建议：只由已接入、已启用、未被关闭的读取推出。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DESKTOP_TOPICS, formatSuggestionsForPrompt, suggestDesktopTopics } from '../src/shared/desktopSuggestions.ts';
import type { DesktopWorldOperation, DesktopWorldOption } from '../src/shared/desktopTypes.ts';

const op = (id: string, over: Partial<DesktopWorldOperation> = {}): DesktopWorldOperation =>
  ({ id, label: id, capability: 'x', kind: 'query', status: 'enabled', ...over });
const world = (worldId: string, operations: DesktopWorldOperation[], over: Partial<DesktopWorldOption> = {}): DesktopWorldOption =>
  ({ worldId, label: worldId.toUpperCase(), operations, ...over });
const ids = (worlds: DesktopWorldOption[]) => suggestDesktopTopics(worlds).ready.map((r) => r.id);

it('按操作编号或产出契约匹配，并带上已接入的补充读取', () => {
  const s = suggestDesktopTopics([world('mes', [
    op('vendor.yield', { produces: 'quality_yield@1' }), op('mes.quality.read_disposition_queue'), op('mes.planning.read_orders'),
  ])]);
  assert.deepEqual(s.ready.map((r) => [r.id, r.operationIds]), [
    ['late-orders:mes', ['mes.planning.read_orders']],
    ['defect-focus:mes', ['vendor.yield', 'mes.quality.read_disposition_queue']],
  ]);
  const handover = s.missing.find((m) => m.id === 'shift-handover');
  assert.deepEqual(handover?.needs, ['mes.equipment.read_state_intervals']);
});

it('未接入、被关闭、写入操作和不可用来源都不算能力', () => {
  const need = 'mes.planning.read_orders';
  assert.deepEqual(ids([world('a', [op(need, { status: 'not_connected' })])]), []);
  assert.deepEqual(ids([world('a', [op(need, { disabledByPolicy: true })])]), []);
  assert.deepEqual(ids([world('a', [op(need, { kind: 'write' })])]), []);
  assert.deepEqual(ids([world('a', [op(need)], { unavailable: true })]), []);
  assert.deepEqual(suggestDesktopTopics([]), { ready: [], missing: [] });
});

it('所需读取分散在两个来源时不拼成一条建议', () => {
  const s = suggestDesktopTopics([
    world('a', [op('mes.warehouse.read_inventory_window')]),
    world('b', [op('mes.warehouse.read_inventory_cycle_count')]),
  ]);
  assert.equal(s.ready.some((r) => r.id.startsWith('stock-accuracy')), false);
  assert.ok(s.missing.some((m) => m.id === 'stock-accuracy'));
});

it('不认识的来源只给中性建议，不列与它无关的缺项', () => {
  const s = suggestDesktopTopics([world('crm', [op('lead_list', { label: '线索列表' })])]);
  assert.deepEqual(s.ready.map((r) => [r.group, r.operationIds]), [['其他', ['lead_list']]]);
  assert.match(s.ready[0].prompt, /线索列表/);
  assert.deepEqual(s.missing, []);
});

it('主题编号唯一；给模型的清单与界面同源，并写明接入不等于有数据', () => {
  assert.equal(new Set(DESKTOP_TOPICS.map((t) => t.id)).size, DESKTOP_TOPICS.length);
  const text = formatSuggestionsForPrompt(suggestDesktopTopics([world('mes', [op('mes.planning.read_orders')])]));
  assert.match(text, /哪些工单会迟交：mes · mes\.planning\.read_orders/);
  assert.match(text, /不等于有数据/);
  assert.equal(formatSuggestionsForPrompt({ ready: [], missing: [] }), '');
});

it('VSM：能在对话里补的，只在来源收这些参数时才提；其余写明要先登记', () => {
  const vsm = (params: string[]) => suggestDesktopTopics([world('mes', [
    op('mes.lean.read_value_stream', { produces: 'lean_value_stream@1', parameters: params.map((name) => ({ name, type: 'number' })) }),
  ])]).ready.find((r) => r.id === 'value-stream:mes')!;
  const all = vsm(['net_available_minutes', 'demand_quantity', 'value_add_stages']);
  assert.deepEqual(all.unlocks?.filter((u) => u.via === 'chat').map((u) => u.params), [
    ['net_available_minutes', 'demand_quantity'], ['value_add_stages'],
  ]);
  // 只收需求量、不收可用时间时算不出节拍，不能承诺
  assert.deepEqual(vsm(['demand_quantity']).unlocks?.filter((u) => u.via === 'chat'), []);
  const text = formatSuggestionsForPrompt({ ready: [all], missing: [] });
  assert.match(text, /如果用户能提供客户需求量.*填入参数 net_available_minutes、demand_quantity/);
  assert.match(text, /产品族.*对话里给出不算系统数据/);
  for (const t of DESKTOP_TOPICS) for (const u of t.unlocks ?? []) assert.equal(u.via === 'chat', !!u.params?.length, u.provide);
});
