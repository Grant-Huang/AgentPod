/** 长数据的代码汇总：覆盖全部行，时长按窗口截断，不替空值和非时长列编合计。 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { digestData } from '../server/exec/dataDigest.ts';

const state = (equipment_id: string, state: string | null, start_at: number, end_at: number | null) => ({ equipment_id, state, start_at, end_at, ongoing: end_at === null });

it('状态区间：按设备和状态合计窗口内的时长，没有结束的算到窗口终点', () => {
  const items = [state('A', 'running', -50, 30), state('A', 'idle', 30, 100), state('B', 'idle', 0, 60), state('B', null, 60, null), state('A', 'running', 100, 110)];
  const { summary } = digestData({ from_minute: 0, to_minute: 120, items }, 4000)!;
  const all = summary.join('\n');
  assert.match(all, /按 state：idle 2 条，共 130 分钟；空值 1 条，共 60 分钟；running 2 条，共 40 分钟/);
  assert.match(all, /equipment_id=A：state=idle 1 条，共 70 分钟；state=running 2 条，共 40 分钟/);
  assert.match(all, /窗口/);
});

it('只合计单位是分钟的列；空值单独计数；清单以外的合计值排在明细前面', () => {
  const items = [1, 2, 3].map((n) => ({ order: 'WO-' + n, stage: n < 3 ? 'wait' : 'run', quantity: n, delay: n === 3 ? null : n * 10, age: '9' + n, priority: 0 }));
  const { summary, rows } = digestData({ items, pass_rate: 0.847 }, 4000, { 'items.delay': 'min', 'items.quantity': '件' })!;
  const all = summary.join('\n');
  assert.match(all, /共 3 条，delay 合计 30（1 条为空，未计）/);
  assert.doesNotMatch(all, /quantity|按 age/);
  assert.equal(rows[0], 'pass_rate：0.847');
  assert.ok(rows.some((r) => /每条都相同：priority=0/.test(r)));
});

it('汇总放不下时说明还有几行；没有清单时不处理', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ equipment_id: 'M' + (i % 20), state: i % 2 ? 'idle' : 'run' }));
  assert.match(digestData({ items }, 200)!.summary.at(-1)!, /另有 \d+ 行汇总因篇幅没有列出/);
  assert.equal(digestData({ total: 3 }, 200), undefined);
});
