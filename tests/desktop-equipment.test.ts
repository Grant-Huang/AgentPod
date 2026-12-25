import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readEquipmentSnapshot } from '../server/desktopEquipment.ts';

type Row = Record<string, unknown>;
const device = { equipment_id: 'M1', line_id: 'L1', equipment_type: 'CNC', current_state: 'running' };
/** 同一份业务数据的两种来源：仿真运行带时间线和提交标记，实时来源只有采集时刻 */
const CONTEXT: Record<'仿真' | '实时', Row> = {
  仿真: { kind: 'run', timeline_version: 'v1', committed_minute: 6, coverage: { consistency_token: 'v1:7:1:6' } },
  实时: { kind: 'live_source', captured_at: '2026-12-24T23:00:05Z' },
};

for (const [kind, context] of Object.entries(CONTEXT)) describe(`C2 同一来源设备快照（${kind}）`, () => {
  const page = (items: unknown[], patch: Row = {}, envelope: Row = {}): Row => ({
    ok: true, source: 'MES', time_context: context, ...envelope,
    data: { snapshot_time: '2026-12-24T15:00:00-08:00', event_cursor: 7, from: '2026-12-24T00:00:00-08:00',
      to: '2026-12-24T15:01:00-08:00', next_cursor: null, items, ...patch },
  });
  const first = page([device], { next_cursor: 'n' });
  const last = { equipment_id: 'M2', current_state: null };
  const join = (second: Row) => readEquipmentSnapshot(async (args) => (args.cursor ? second : first));

  it('读完全部分页；没有状态证据保持为空，仿真与否随来源声明', async () => {
    const sent: Row[] = [];
    const result = await readEquipmentSnapshot(async (args) => { sent.push(args); return args.cursor ? page([last]) : first; });
    assert.deepEqual(result, { rows: [device, last], time: '2026-12-24T15:00:00-08:00', simulated: kind === '仿真', source: 'MES', unverified: false });
    // 时间窗由来源取默认值，续页只带游标
    assert.deepEqual(sent, [{ limit: 5 }, { limit: 5, cursor: 'n' }]);
  });

  for (const [name, invalid] of Object.entries<Row>({
    事件变化: page([last], { event_cursor: 8 }),
    截面时刻变化: page([last], { snapshot_time: '2026-12-24T15:01:00-08:00' }),
    // 夏令时结束时同一钟点出现两次，只有偏移不同也是另一个时刻
    时区偏移变化: page([last], { snapshot_time: '2026-12-24T15:00:00-07:00' }),
    窗口变化: page([last], { from: '2026-12-23T00:00:00-08:00' }),
    截面时刻没有偏移: page([last], { snapshot_time: '2026-12-24T15:00:00' }),
    旧分钟契约: page([last], { snapshot_time: undefined, committed_minute: 6 }),
    缺少末页标记: page([last], { next_cursor: undefined }),
    游标重复: page([last], { next_cursor: 'n' }),
    来源种类变化: page([last], {}, { time_context: CONTEXT[kind === '仿真' ? '实时' : '仿真'] }),
    来源指纹变化: page([last], {}, { source_fingerprint: 'other' }),
    来源变化: page([last], {}, { source_changed: true }),
    截断: page([last], {}, { truncated: true }),
    权限拒绝: { ok: false, code: 'ACCESS_DENIED' },
    重复设备编号: page([device]),
    缺少当前状态字段: page([{ equipment_id: 'M2' }]),
  })) it(name + '不得生成表格', async () => assert.ok('error' in await join(invalid)));

  it('来源变化未确认时，告诉用户去哪里确认', async () => {
    const result = await join(page([last], {}, { source_changed: true }));
    assert.ok('error' in result && /来源已变化.*资产与能力 → 接入管理 → 外部世界与业务域管理.*确认/.test(result.error), JSON.stringify(result));
  });

  it('空总览只查一次', async () => {
    let count = 0;
    const empty = await readEquipmentSnapshot(async () => { count++; return page([]); });
    assert.equal(count, 1);
    assert.ok('rows' in empty && empty.rows.length === 0);
  });
});

it('仿真运行缺少提交证据、或时间线与一致性标记不同时不合并', async () => {
  const read = (contexts: Row[]) => readEquipmentSnapshot(async (args) => ({
    ok: true, time_context: contexts[args.cursor ? 1 : 0],
    data: { snapshot_time: '2026-12-24T15:00:00-08:00', next_cursor: args.cursor ? null : 'n',
      items: [{ equipment_id: args.cursor ? 'M2' : 'M1', current_state: 'idle' }] },
  }));
  const run = CONTEXT.仿真;
  assert.ok('rows' in await read([run, run]));
  for (const other of [{ ...run, timeline_version: 'v2' }, { ...run, coverage: { consistency_token: 'x' } }]) {
    assert.ok('error' in await read([run, other]));
  }
  for (const lacking of [{ kind: 'run' }, { ...run, coverage: undefined }, { ...run, latest_commit: 9 }]) {
    assert.ok('error' in await read([lacking, lacking]));
  }
});
