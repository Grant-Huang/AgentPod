import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { overviewId, readEquipmentSnapshot } from '../server/desktopEquipment.ts';

const device = { equipment_id: 'M1', line_id: 'L1', equipment_type: 'CNC' };
const active = { equipment_id: 'M1', start_minute: 4, end_minute: null, ongoing: true, state: 'running' };
function page(items: unknown[], patch: Record<string, unknown> = {}) {
  return { ok: true, data: { run_id: 'r', event_cursor: 7, committed_minute: 6, from_minute: 5,
    to_minute: 7, next_cursor: null, items, ...patch } };
}
const first = page([device], { from_minute: 0 });
const join = (second: Record<string, unknown>) =>
  readEquipmentSnapshot(async op => op === overviewId ? first : second);

describe('C2 同一来源设备快照', () => {
  for (const [name, invalid] of Object.entries({
    运行变化: page([active], { run_id: 'another' }),
    事件变化: page([active], { event_cursor: 8 }),
    分钟变化: page([active], { committed_minute: 7, to_minute: 8 }),
    缺少水位: page([active], { event_cursor: null }),
    缺少末页标记: page([active], { next_cursor: undefined }),
    游标重复: page([active], { next_cursor: 'loop' }),
    时间基改变: page([active], { time_base: 'utc' }),
    来源变化: { ...page([active]), source_changed: true },
    截断: { ...page([active]), truncated: true },
    权限拒绝: { ok: false, code: 'ACCESS_DENIED' },
    重叠状态: page([active, active]),
    未来状态: page([{ ...active, start_minute: 7 }]),
    不同编号: page([{ ...active, equipment_id: 'm1' }]),
  })) {
    it(name + '不得生成表格', async () => assert.ok('error' in await join(invalid)));
  }

  it('时间线或一致性标记不同不能关联', async () => {
    for (const [timeline, token] of [['b', 'same'], ['a', 'other']]) {
      const result = await readEquipmentSnapshot(async op => ({
        ...(op === overviewId ? first : page([active])),
        time_context: { timeline_version: op === overviewId ? 'a' : timeline, committed_minute: 6,
          coverage: { consistency_token: op === overviewId ? 'same' : token } },
      }));
      assert.ok('error' in result);
    }
  });

  it('重复设备编号不能覆盖', async () => {
    assert.ok('error' in await readEquipmentSnapshot(async () => page([device, device], { from_minute: 0 })));
  });

  it('空总览只查一次，区间缺证不能猜状态', async () => {
    let count = 0;
    const empty = await readEquipmentSnapshot(async () => { count++; return page([], { from_minute: 0 }); });
    assert.equal(count, 1);
    assert.ok('rows' in empty && empty.rows.length === 0);
    const result = await join(page([{ equipment_id: 'M1', gap_reason: 'STATE_EVIDENCE_UNAVAILABLE' }]));
    assert.ok('rows' in result);
    assert.equal(result.rows[0].current_state, undefined);
    assert.equal(result.rows[0].equipment_name, undefined);
  });
});

it('C2 uses only a single bound run, rejects conflicts and mismatched replies', async () => {
  const { equipmentRunScope } = await import('../server/desktopEquipment.ts');
  const required = { required: true };
  const scope = equipmentRunScope(['mes-world', '--world-run', 'r'], required, required);
  assert.deepEqual(scope, { id: 'r', overview: true, intervals: true });
  assert.equal(equipmentRunScope(['--world-run=r'], required, { enum: ['other'] }), null);
  assert.equal(equipmentRunScope(['--world-run', '--db'], required, required), null);
  assert.equal(equipmentRunScope([], required, required), null);
  assert.equal(equipmentRunScope(['--world-run=r'], { from_operation: 'other' }, required), null);
  let calls = 0;
  const result = await readEquipmentSnapshot(async (_, args) => {
    calls++;
    assert.equal(args.run_id, 'r');
    return page([device], { from_minute: 0, run_id: 'other' });
  }, scope!);
  assert.equal(calls, 1);
  assert.ok('error' in result);
});
