// 「能力与启用」页的纯逻辑：状态判定、汇总、筛选、分组与默认展开。
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defaultGroupOpen,
  filterOps,
  groupByKind,
  isFiltering,
  opNeedsAttention,
  opState,
  producesLabel,
  reasonLabel,
  summarizeOps,
  type OpView,
} from '../src/shared/worldOpsView.ts';

const op = (over: Partial<OpView> & { id: string }): OpView => ({
  label: over.id,
  capability: 'work_order',
  kind: 'observe',
  status: 'enabled',
  maturity: 'verified',
  disabledByPolicy: false,
  ...over,
});

describe('opState', () => {
  it('写入永远锁定，优先于其他状态', () => {
    assert.equal(opState(op({ id: 'w', kind: 'write', disabledByPolicy: true })), 'write_locked');
  });
  it('被管理员关闭 → closed；优先于未接入', () => {
    assert.equal(opState(op({ id: 'a', disabledByPolicy: true, status: 'not_connected' })), 'closed');
  });
  it('未接入、来源不可用、正常', () => {
    assert.equal(opState(op({ id: 'a', status: 'not_connected' })), 'not_connected');
    assert.equal(opState(op({ id: 'a', status: 'source_unavailable' })), 'unavailable');
    assert.equal(opState(op({ id: 'a' })), 'on');
  });
});

describe('opNeedsAttention', () => {
  it('已验证、范围都已执行的正常操作不需要关注', () => {
    assert.equal(opNeedsAttention(op({ id: 'a', scope: { limits: [{ enforcement: 'source' }] } })), false);
  });
  it('不可用、成熟度非已验证、范围未验证都需要关注', () => {
    assert.equal(opNeedsAttention(op({ id: 'a', status: 'not_connected' })), true);
    assert.equal(opNeedsAttention(op({ id: 'a', maturity: 'prototype' })), true);
    assert.equal(opNeedsAttention(op({ id: 'a', scope: { limits: [{ enforcement: 'unverified' }] } })), true);
  });
  it('没有写成熟度的操作不算需要关注（界面也不显示成熟度标记）', () => {
    assert.equal(opNeedsAttention({ ...op({ id: 'a' }), maturity: undefined }), false);
  });
});

describe('summarizeOps', () => {
  it('各状态互斥计数，合计等于总数', () => {
    const ops = [
      op({ id: '1' }),
      op({ id: '2' }),
      op({ id: '3', disabledByPolicy: true }),
      op({ id: '4', status: 'not_connected' }),
      op({ id: '5', status: 'source_unavailable' }),
      op({ id: '6', kind: 'write' }),
      op({ id: '7', maturity: 'prototype' }),
    ];
    const s = summarizeOps(ops);
    assert.deepEqual(
      { total: s.total, on: s.on, closed: s.closed, unusable: s.unusable, writeLocked: s.writeLocked, attention: s.attention },
      { total: 7, on: 3, closed: 1, unusable: 2, writeLocked: 1, attention: 3 },
    );
    assert.equal(s.on + s.closed + s.unusable + s.writeLocked, s.total);
  });
  it('空列表全为 0', () => {
    assert.deepEqual(summarizeOps([]), { total: 0, on: 0, closed: 0, unusable: 0, writeLocked: 0, attention: 0 });
  });
});

describe('filterOps / isFiltering', () => {
  const ops = [
    op({ id: 'work_order.list', label: '读取work_order（列表）' }),
    op({ id: 'mes.equipment.list', label: '设备清单', kind: 'query', capability: 'equipment', objectType: 'equipment' }),
    op({ id: 'mes.production.read_archive_trend', label: '归档趋势', kind: 'query', status: 'not_connected' }),
    op({ id: 'events.subscribe', label: '订阅事件', kind: 'subscribe', disabledByPolicy: true }),
  ];
  it('不筛选时原样返回', () => {
    assert.equal(filterOps(ops, { query: '', status: 'all' }).length, 4);
    assert.equal(isFiltering({ query: '  ', status: 'all' }), false);
  });
  it('搜索不区分大小写，匹配名称、ID、对象类型', () => {
    assert.deepEqual(filterOps(ops, { query: 'EQUIPMENT', status: 'all' }).map((o) => o.id), ['mes.equipment.list']);
    assert.deepEqual(filterOps(ops, { query: '趋势', status: 'all' }).map((o) => o.id), ['mes.production.read_archive_trend']);
    assert.deepEqual(filterOps(ops, { query: 'work_order.list', status: 'all' }).map((o) => o.id), ['work_order.list']);
  });
  it('按状态筛选', () => {
    assert.deepEqual(filterOps(ops, { query: '', status: 'closed' }).map((o) => o.id), ['events.subscribe']);
    assert.deepEqual(filterOps(ops, { query: '', status: 'unusable' }).map((o) => o.id), ['mes.production.read_archive_trend']);
    assert.equal(filterOps(ops, { query: '', status: 'on' }).length, 2);
  });
  it('搜索与状态同时生效', () => {
    assert.deepEqual(filterOps(ops, { query: 'list', status: 'on' }).map((o) => o.id), ['work_order.list', 'mes.equipment.list']);
    assert.equal(isFiltering({ query: 'x', status: 'all' }), true);
    assert.equal(isFiltering({ query: '', status: 'on' }), true);
  });
});

describe('groupByKind / defaultGroupOpen', () => {
  it('固定顺序：读取 → 查询 → 订阅 → 写入，空组不出现', () => {
    const groups = groupByKind([
      op({ id: 'w', kind: 'write' }),
      op({ id: 's', kind: 'subscribe' }),
      op({ id: 'o', kind: 'observe' }),
    ]);
    assert.deepEqual(groups.map((g) => g.kind), ['observe', 'subscribe', 'write']);
  });
  it('写入组始终默认折叠', () => {
    assert.equal(defaultGroupOpen('write', 2, [op({ id: 'w', kind: 'write' })]), false);
  });
  it('操作不多时默认展开', () => {
    assert.equal(defaultGroupOpen('observe', 8, [op({ id: 'a' })]), true);
  });
  it('操作多时只展开含需要关注项的组', () => {
    assert.equal(defaultGroupOpen('observe', 9, [op({ id: 'a' })]), false);
    assert.equal(defaultGroupOpen('query', 9, [op({ id: 'a', maturity: 'prototype' })]), true);
  });
});

describe('文案映射', () => {
  it('已知原因代码转人话，未知代码原样显示', () => {
    assert.equal(reasonLabel('source_lacks_capability'), '来源没有这项能力');
    assert.equal(reasonLabel('something_new'), 'something_new');
  });
  it('班次产能快照有专门名称，其余契约原样显示', () => {
    assert.equal(producesLabel('shift_capacity_snapshot@1'), '班次产能快照');
    assert.equal(producesLabel('other@2'), 'other@2');
  });
});
