/**
 * 业务数据的精简与代码合计：合计、比率、缺数据和排序都由代码算，不下判断。
 * 只验证代码，不验证模型会不会照用。
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { digestData, fitFacts } from '../server/exec/worldDigest.ts';
import { shareRoom } from '../server/exec/dataMaterials.ts';

const facts = (value: unknown, partial = false) => digestData(value, { partial }).facts;
const digestLines = (value: unknown) => { const d = digestData(value); return [...d.facts, ...d.lines]; };

it('按分组重算比率，不取各行平均；合计排在明细前面', () => {
  const rows = [
    { day: 'D1', shift: 'A', known_quantity: 100, passed_quantity: 90, pass_rate: 0.9 },
    { day: 'D2', shift: 'A', known_quantity: 300, passed_quantity: 210, pass_rate: 0.7 },
    { day: 'D1', shift: 'B', known_quantity: 80, passed_quantity: 78, pass_rate: 0.975 },
    { day: 'D2', shift: 'B', known_quantity: 20, passed_quantity: 13, pass_rate: 0.65 },
  ];
  const out = digestLines({ items: rows });
  assert.ok(out.some((x) => x.includes('shift=A 共 2 行') && x.includes('known_quantity 合计 400') && x.includes('pass_rate=300÷400=0.75（75%）')), out.join('\n'));
  assert.ok(out.some((x) => x.includes('day=D2 共 2 行') && x.includes('pass_rate=223÷320=0.6969（69.69%）')));
  assert.ok(out.slice(out.findIndex((x) => x.startsWith('items 第1条'))).every((x) => !x.startsWith('合计 ')));
});

it('缺数据的对象逐个点名，空值不当成 0，也不参与排序', () => {
  const items = ['M1', 'M2', 'G1', 'G2'].map((equipment_id, i) => ({ equipment_id, state: { availability: i < 2 ? 0.5 + i / 10 : null, running_minutes: i < 2 ? 50 : null } }));
  const out = facts({ items });
  assert.ok(out.some((x) => x.includes('没有数据（空值，不是 0）的有 2 个（G1、G2），缺 state{availability、running_minutes}')), out.join('\n'));
  assert.ok(out.some((x) => x.endsWith('state.availability 从高到低 M2 60%，M1 50%')));
  assert.ok(!out.join().includes('瓶颈'), '只算数，不下结论');
});

it('来源给的汇总行不再与明细相加', () => {
  const groups = [
    { center: null, area: null, done_quantity: 60, planned_minutes: 600 },
    { center: 'C1', area: 'X', done_quantity: 10, planned_minutes: 100 },
    { center: 'C2', area: 'X', done_quantity: 20, planned_minutes: 200 },
    { center: 'C3', area: 'Y', done_quantity: 30, planned_minutes: 300 },
  ];
  const out = digestLines({ groups });
  assert.ok(out.some((x) => x.includes('area=X 共 2 行，done_quantity 合计 30')), out.join('\n'));
  assert.ok(out.some((x) => x.startsWith('groups 第1条（汇总行，已包含其他行，不能再相加）')));
});

it('没有意义的不相加、不换算：等待时长不求和，单件用电不写成百分比', () => {
  const items = [
    { line: 'L1', type: 'a', age_minutes: 30, energy_kwh: 45, output_quantity: 100, kwh_per_unit: 0.45 },
    { line: 'L2', type: 'a', age_minutes: 50, energy_kwh: 60, output_quantity: 80, kwh_per_unit: 0.75 },
    { line: 'L3', type: 'b', age_minutes: 70, energy_kwh: 10, output_quantity: 40, kwh_per_unit: 0.25 },
  ];
  const out = digestLines({ items }).join('\n');
  assert.doesNotMatch(out, /age_minutes 合计/);
  assert.match(out, /type=a 共 2 行，energy_kwh 合计 105，output_quantity 合计 180，kwh_per_unit=105÷180=0.5833(?!（)/);
  assert.match(out, /kwh_per_unit=0.45；|kwh_per_unit=0.45\n/);
});

it('分页或截断的数据，合计写明不是全部', () => {
  const items = [{ id: 'a', kind: 'x', done_count: 1 }, { id: 'b', kind: 'x', done_count: 2 }, { id: 'c', kind: 'y', done_count: 3 }];
  assert.ok(facts({ items }, true).every((x) => x.includes('只算本次返回的 3 行，不是全部')));
  assert.ok(facts({ items }).every((x) => !x.includes('不是全部')));
});

it('嵌套字段保留上级名，全空和全相同的列只写一次', () => {
  const items = [{ id: 'a', site: 'S', rework: { quantity: 1 }, note: null }, { id: 'b', site: 'S', rework: { quantity: 2 }, note: null }];
  const out = digestLines({ items }).join('\n');
  assert.match(out, /items 第1条：id=a；rework\{quantity=1\}/);
  assert.equal(out.match(/site=S/g)?.length, 1);
  assert.match(out, /各行都没有数据（空值，不是 0）：note/);
});

it('篇幅先满足短素材，省下的留给长的，总数不超', () => {
  assert.deepEqual(shareRoom([1000, 30_000, 5000], 48_000), [1000, 30_000, 5000]);
  assert.deepEqual(shareRoom([1000, 90_000, 60_000], 49_000), [1000, 24_000, 24_000]);
  assert.deepEqual(shareRoom([], 100), []);
});

const state = (equipment_id: string, state: string | null, start_at: number, end_at: number | null) => ({ equipment_id, state, start_at, end_at, ongoing: end_at === null });
it('状态区间：按设备和状态合计窗口内的时长，没有结束的算到窗口终点', () => {
  const items = [state('A', 'running', -50, 30), state('A', 'idle', 30, 100), state('B', 'idle', 0, 60), state('B', null, 60, null), state('A', 'running', 100, 110)];
  const all = facts({ from_minute: 0, to_minute: 120, items }).join('\n');
  assert.match(all, /共 5 行，时长 230 分钟（时长只算查询窗口内的部分/);
  assert.match(all, /state=idle 共 2 行，时长 130 分钟/);
  assert.match(all, /state=（空值） 共 1 行，时长 60 分钟/);
  assert.match(all, /equipment_id=A 按 state 分：running 2 行，时长 40 分钟；idle 1 行，时长 70 分钟/);
});

it('整张清单给出总计，来源的汇总行不重复相加', () => {
  const items = [{ line: 'L1', energy_kwh: 100 }, { line: 'L2', energy_kwh: 50 }];
  assert.match(facts({ items })[0], /共 2 行，energy_kwh 合计 150$/);
  const groups = [{ center: null, planned_minutes: 300, done_minutes: 60 }, { center: 'C1', planned_minutes: 100, done_minutes: 20 }, { center: 'C2', planned_minutes: 200, done_minutes: 40 }];
  assert.match(facts({ groups })[0], /共 2 行（不含 1 行汇总行），planned_minutes 合计 300/);
});

it('一组里混着不同物料、单位或工序时，件数不相加，时长照算', () => {
  const items = [{ id: 'a', shift: 'S1', material_id: 'M1', scrap_quantity: 3, stop_minutes: 10 }, { id: 'b', shift: 'S1', material_id: 'M2', scrap_quantity: 4, stop_minutes: 20 },
    { id: 'c', shift: 'S2', material_id: 'M1', scrap_quantity: 5, stop_minutes: 30 }, { id: 'd', shift: 'S2', material_id: 'M1', scrap_quantity: 6, stop_minutes: 40 }];
  const all = facts({ items }).join('\n');
  assert.match(all, /：共 4 行，stop_minutes 合计 100$/m);
  assert.match(all, /shift=S1 共 2 行，stop_minutes 合计 30$/m);
  assert.match(all, /shift=S2 共 2 行，scrap_quantity 合计 11，stop_minutes 合计 70/);
});

it('字段名看不出时按来源写明的单位合计分钟；清单以外的值排在明细前面', () => {
  const items = [1, 2, 3].map((n) => ({ order: 'WO-' + n, stage: n < 3 ? 'wait' : 'run', delay: n === 3 ? null : n * 10 }));
  const d = digestData({ items, pass_rate: 0.847 }, { units: { 'items.delay': 'min' } });
  assert.match(d.facts.join('\n'), /共 3 行，delay 合计 30（另有 1 行没有数据）/);
  assert.match(d.lines[0], /^pass_rate：0.847/);
});

it('合计放不下时写明还有几行；没有清单时没有合计', () => {
  assert.deepEqual(fitFacts(['12345', '67890', 'abc'], 7), ['12345', '合计：另有 2 行因篇幅没有列出']);
  assert.deepEqual(facts({ total: 3 }), []);
});

it('写明哪些数字列没有合计；全都合计了或一条合计也没有时不写', () => {
  const items = [{ site: 'A', boxes: 4, weight_quantity: 10, fill_rate: 0.5 }, { site: 'B', boxes: 6, weight_quantity: 20, fill_rate: 0.7 }];
  const got = facts({ items });
  assert.match(got[0], /weight_quantity 合计 30/);
  assert.match(got[1], /以下数字列代码没有算总计：boxes。.*按下面的明细计算/);
  assert.doesNotMatch(facts({ items: items.map(({ site, weight_quantity }) => ({ site, weight_quantity })) }).join('\n'), /没有算总计/);
  assert.deepEqual(facts({ items: items.map(({ site, boxes }) => ({ site, boxes })) }), []);
  assert.deepEqual(facts({ items: [{ site: 'A', rated_load: 5 }, { site: 'B', rated_load: 8 }] }), []); // 额定值不是比率，不排序
});

it('业务合计和结构排名都剔除来源总计，分页说明覆盖两者', () => {
  const groups = [
    { center: null, planned_minutes: 43200, running_minutes: 15000 },
    { center: 'A', planned_minutes: 21600, running_minutes: 9000 },
    { center: 'B', planned_minutes: 21600, running_minutes: 6000 },
  ];
  const { facts, rankings } = digestData({ groups }, { partial: true });
  assert.match(facts[0], /planned_minutes 合计 43200/);
  assert.ok(rankings.every((line) => line.includes('只算本次返回的 2 行')));
  assert.match(rankings.join('\n'), /running_minutes 从大到小：A 9000；B 6000/);
  assert.doesNotMatch(rankings.join('\n'), /15000|86400/);
});
