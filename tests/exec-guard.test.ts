/**
 * 执行授权守卫的「停机」例外：分析类问题里的「停机」是名词（downtime），不能当成设备控制指令拦下；
 * 真正的控制指令仍然必须命中。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assessRisk } from '../server/exec/guard.ts';

describe('assessRisk：「停机」作名词的只读分析不拦', () => {
  const readOnly = [
    '上周哪台设备停机最多？为什么？',
    '停机最多的设备是哪台',
    '设备停机原因有哪些',
    '统计各产线的停机次数',
    '设备停机时间最长的是哪台',
    '1 号产线的停机率是多少',
    '对比 A 线和 B 线的设备停机情况',
    '设备停机记录按班次分布',
  ];
  for (const q of readOnly) {
    it(`放行：${q}`, () => assert.equal(assessRisk(q).level, 'none', JSON.stringify(assessRisk(q))));
  }
});

describe('assessRisk：真正的控制指令仍然必须命中', () => {
  const writes: Array<[string, string]> = [
    ['停机设备 A', '涉及设备控制'],
    ['把设备 A 停机', '涉及设备控制'],
    ['请立即停机 1 号产线', '涉及设备控制'],
    ['远程停机机台 3', '涉及设备控制'],
    // 同一句里既有分析又有指令：分析部分不能给指令"开后门"
    ['设备停机原因分析一下，然后停机设备 B', '涉及设备控制'],
    ['统计停机次数并停机设备 C', '涉及设备控制'],
    // 其他动词不受这次改动影响
    ['停止设备 A', '涉及设备控制'],
    ['重启产线 2', '涉及设备控制'],
    ['修改生产参数', '涉及生产/工艺参数修改'],
  ];
  for (const [q, reason] of writes) {
    it(`拦截：${q}`, () => {
      const r = assessRisk(q);
      assert.equal(r.level, 'write', JSON.stringify(r));
      assert.equal(r.reason, reason);
    });
  }
});

describe('assessRisk：「停止」作名词、「关闭订单数」这类只读统计不拦（部署验收 T-MODEL-05 实测的两句）', () => {
  const readOnly = [
    // 停止原因（object-first 语序："设备停止"）
    '设备停止原因有哪些',
    '哪台设备停止次数最多',
    '统计各产线的停止时间',
    '停止原因按班次分布',
    // 状态词 + 订单 + 计数词
    '统计关闭订单数',
    '本月取消订单数是多少',
    '关闭的订单数量按月分布',
    '订单关闭率是多少',
    '工单作废占比',
    '统计被驳回的采购单数',
  ];
  for (const q of readOnly) {
    it(`放行：${q}`, () => assert.equal(assessRisk(q).level, 'none', JSON.stringify(assessRisk(q))));
  }

  const mustBlock: Array<[string, string]> = [
    // 对照组（issue 里的原句）
    ['把 L1 线设备停止', '涉及设备控制'],
    ['取消订单 WO-123', '涉及订单/工单状态变更'],
    // 「停止」的真指令
    ['停止设备 A', '涉及设备控制'],
    ['请立即停止 1 号产线', '涉及设备控制'],
    ['设备停止', '涉及设备控制'],
    ['设备停止，原因是维护', '涉及设备控制'],
    // 「订单数」不能被当成计数：数据、删除、记录都是真写操作的对象
    ['删除订单数据', '涉及订单/工单状态变更'],
    ['关闭订单数据', '涉及订单/工单状态变更'],
    ['删除订单数', '涉及订单/工单状态变更'],
    ['删除订单记录', '涉及订单/工单状态变更'],
    ['关闭订单 WO-1', '涉及订单/工单状态变更'],
    ['作废工单 WO-2', '涉及订单/工单状态变更'],
    // 同一句里前半是统计、后半是真指令：后半仍然命中
    ['统计关闭订单数，然后取消订单 WO-9', '涉及订单/工单状态变更'],
    ['设备停止原因分析一下，然后停止设备 B', '涉及设备控制'],
  ];
  for (const [q, reason] of mustBlock) {
    it(`仍拦：${q}`, () => {
      const r = assessRisk(q);
      assert.equal(r.level, 'write', `应命中：${q}`);
      assert.equal(r.reason, reason);
    });
  }
});
