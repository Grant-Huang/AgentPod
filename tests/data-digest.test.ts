/** 数据的代码汇总：只看结构，不认识业务字段；计数、排名、分组和没有记录的对象都由代码给出。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { absentObjects, digestData } from '../server/exec/dataDigest.ts';

const text = (value: unknown, units = {}, limit = 8000) => digestData(value, limit, units)!.summary.join('\n');
const interval = (equipment_id: string, state: string | null, start_at: number, end_at: number | null) => ({ equipment_id, state, start_at, end_at, ongoing: end_at === null });
const window = { from_minute: 0, to_minute: 120 };

it('区间：按状态给对象排名，时长按窗口截断；没有状态的单独点名，不参加排名', () => {
  const items = [interval('A', 'running', -50, 30), interval('A', 'idle', 30, 100), interval('B', 'idle', 0, 60), interval('B', null, 60, null), interval('C', null, 0, null), interval('A', 'running', 100, 110)];
  const all = text({ ...window, items });
  assert.match(all, /按 state：idle 2 条，共 130 分钟；running 2 条，共 40 分钟。另有空值 2 条，共 180 分钟，不是一种取值/);
  assert.match(all, /state=idle 的 equipment_id 排名：A 70 分钟；B 60 分钟/);
  assert.match(all, /没有任何 state 记录的 equipment_id（1 个，情况未知，不参加排名）：C/);
  assert.doesNotMatch(all, /空值 的|排名：C/);
});

it('换行业、换语言、换列名写法，规则照样成立', () => {
  const beds = [['3 床', '占用', '08:00', '12:00'], ['3 床', '清洁', '12:00', '13:00'], ['5 床', '占用', '08:00', '09:00'], ['5 床', null, '09:00', '13:00'], ['7 床', null, '08:00', '13:00']]
    .map(([床位, 情况, a, b]) => ({ 床位, 情况, 开始时间: '2026-01-05T' + a + '+08:00', 结束时间: '2026-01-05T' + b + '+08:00' }));
  const ward = text({ beds });
  assert.match(ward, /情况=占用 的 床位 排名：3 床 240 分钟；5 床 60 分钟/);
  assert.match(ward, /没有任何 情况 记录的 床位（1 个[^\n]*：7 床/);
  const trips = text({ trips: [['T1', 'late'], ['T1', 'ok'], ['T2', 'ok'], ['T2', 'ok']].map(([truck, x], i) => ({ truck, x, startAt: `2026-01-0${i + 1}T00:00:00Z`, endAt: `2026-01-0${i + 1}T01:00:00Z` })) });
  assert.match(trips, /x=ok 的 truck 排名：T2 120 分钟；T1 60 分钟/);
});

it('列名改成没有含义的代号，分组、排名和点名的结果不变', () => {
  const rows = [['P-1', 'east', 'open', 5], ['P-2', 'east', null, -7], ['P-3', 'west', 'open', 5], ['P-4', 'west', 'closed', null]];
  const named = (keys: string[]) => {
    let out = text({ list: rows.map((r) => Object.fromEntries(r.map((v, i) => [keys[i], v]))) });
    keys.forEach((k, i) => { out = out.replaceAll(k, '#' + i); });
    return out;
  };
  const a = named(['parcel', 'region', 'status', 'variance']);
  assert.equal(a, named(['k_one', 'k_two', 'k_three', 'k_four']));
  assert.match(a, /按 #2：open 2 条（P-1、P-3）；closed 1 条（P-4）。另有空值 1 条/);
  assert.match(a, /#3 从大到小：P-1、P-3 并列 5；P-2 -7；从小到大：P-2 -7；P-1、P-3 并列 5。另有 1 条空值，不参加排名/);
});

it('只合计单位是分钟的列；空值单独计数；像小计的行不混进合计；清单以外的合计值排在明细前面', () => {
  const items = [1, 2, 3].map((n) => ({ order: 'WO-' + n, stage: n < 3 ? 'wait' : 'run', quantity: n, delay: n === 3 ? null : n * 10, priority: 0 }));
  const { summary, rows } = digestData({ items, pass_rate: 0.847 }, 4000, { 'items.delay': 'min', 'items.quantity': '件' })!;
  assert.match(summary[0], /共 3 条，delay 合计 30（1 条为空，未计）/);
  assert.doesNotMatch(summary.join('\n'), /quantity 合计/);
  assert.equal(rows[0], 'pass_rate：0.847');
  assert.ok(rows.some((r) => /每条都相同：priority=0/.test(r)));
  const rollup = text({ rows: [[null, 30], ['a', 10], ['b', 20], ['a', 10], ['b', 20]].map(([site, wait_minutes]) => ({ site, wait_minutes })) });
  assert.match(rollup, /可能是小计或总计/);
  assert.doesNotMatch(rollup, /合计 \d/);
});

it('汇总放不下时说明还有几行；没有清单时不处理', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ equipment_id: 'M' + (i % 20), state: i % 2 ? 'idle' : 'run' }));
  assert.match(digestData({ items }, 200)!.summary.at(-1)!, /另有 \d+ 行汇总因篇幅没有列出/);
  assert.equal(digestData({ total: 3 }, 200), undefined);
});

it('别的数据里有、这份没有记录的对象由代码点名；没取全或同一项查询换条件时不比', () => {
  const stock = { title: '台账', source: 'a', cut: false, value: { items: ['x', 'y', 'z'].map((sku) => ({ place: { sku, area: 'A1' }, qty: 5 })) } };
  const count = { title: '抽盘', source: 'b', cut: false, value: [{ sku: 'x', area: 'A1', counted: 0 }] };
  assert.match(absentObjects(count, [stock])!, /代码比对 sku：y、z 在「台账」里有，这里没有它们的记录/);
  assert.equal(absentObjects(stock, [count]), undefined);
  assert.equal(absentObjects({ ...count, cut: true }, [stock]), undefined);
  assert.equal(absentObjects({ ...count, source: 'a' }, [stock]), undefined);
});
