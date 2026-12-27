/**
 * 业务数据的精简与代码合计：合计、比率、缺数据和排序都由代码算，不下判断。
 * 只验证代码，不验证模型会不会照用。
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { digestLines } from '../server/exec/dataDigest.ts';
import { shareRoom } from '../server/exec/dataMaterials.ts';

const facts = (value: unknown, partial = false) => digestLines(value, partial).filter((x) => x.startsWith('代码合计'));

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
  assert.ok(out.slice(out.findIndex((x) => x.startsWith('items 第1条'))).every((x) => !x.startsWith('代码合计')));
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
