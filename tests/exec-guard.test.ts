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
