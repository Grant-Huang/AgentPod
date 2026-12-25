import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EQUIPMENT_OVERVIEW, readEquipmentSnapshot } from '../server/desktopEquipment.ts';

const device = { equipment_id: 'M1', line_id: 'L1', equipment_type: 'CNC' };
const active = { equipment_id: 'M1', start_minute: 4, end_minute: null, ongoing: true, state: 'running' };
function page(items: unknown[], patch: Record<string, unknown> = {}) {
  return { ok: true, data: { run_id: 'r', event_cursor: 7, committed_minute: 6, from_minute: 5,
    to_minute: 7, next_cursor: null, items, ...patch } };
}
const first = page([device], { from_minute: 0 });
const join = (second: Record<string, unknown>) =>
  readEquipmentSnapshot(async op => op === EQUIPMENT_OVERVIEW ? first : second);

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

  it('来源变化未确认时，告诉用户去哪里确认', async () => {
    const result = await join({ ...page([active]), source_changed: true });
    assert.ok('error' in result && /来源已变化.*资产与能力 → 接入管理 → 外部世界与业务域管理.*确认/.test(result.error), JSON.stringify(result));
  });

  it('时间线或一致性标记不同不能关联', async () => {
    for (const [timeline, token] of [['b', 'same'], ['a', 'other']]) {
      const result = await readEquipmentSnapshot(async op => ({
        ...(op === EQUIPMENT_OVERVIEW ? first : page([active])),
        time_context: { timeline_version: op === EQUIPMENT_OVERVIEW ? 'a' : timeline, committed_minute: 6,
          coverage: { consistency_token: op === EQUIPMENT_OVERVIEW ? 'same' : token } },
      }));
      assert.ok('error' in result);
    }
  });

  it('起点默认交给来源决定，翻页参数不变且窗口必须一致', async () => {
    const sent: unknown[] = [];
    const read = (drift: number) => readEquipmentSnapshot(async (op, args) => {
      if (op !== EQUIPMENT_OVERVIEW) return page([active]);
      sent.push(args.from_minute);
      return args.cursor ? page([{ equipment_id: 'M2' }], { from_minute: 3 + drift })
        : page([device], { from_minute: 3, next_cursor: 'n' });
    });
    const ok = await read(0);
    assert.ok('rows' in ok && ok.rows.length === 2, JSON.stringify(ok));
    assert.deepEqual(sent, [undefined, undefined]);
    assert.ok('error' in await read(1));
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
  const only = { required: true, enum: ['r'] };
  const scope = equipmentRunScope(only, only);
  assert.deepEqual(scope, { id: 'r', overview: true, intervals: true });
  assert.deepEqual(equipmentRunScope(undefined, undefined), { overview: false, intervals: false });
  assert.equal(equipmentRunScope(only, { enum: ['other'] }), null);
  assert.equal(equipmentRunScope({ required: true }, { required: true }), null);
  assert.equal(equipmentRunScope({ required: true, enum: ['r', 's'] }, { required: true }), null);
  assert.equal(equipmentRunScope({ from_operation: 'other' }, only), null);
  let calls = 0;
  const result = await readEquipmentSnapshot(async (_, args) => {
    calls++;
    assert.equal(args.run_id, 'r');
    return page([device], { from_minute: 0, run_id: 'other' });
  }, scope!);
  assert.equal(calls, 1);
  assert.ok('error' in result);
});
