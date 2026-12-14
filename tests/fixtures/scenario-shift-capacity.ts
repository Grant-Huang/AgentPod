/**
 * issue #104 验收夹具：需求 130，每人每台设备 420 个有效分钟；
 * 前道 2 台并行设备 6 分钟/件、1 人可同时照看 2 台；装配 4 人分钟/件；包装 3 人分钟/件；4 位合格人员。
 * 供计算内核测试与会话报告渲染测试共用，保证两边验的是同一份数据。
 */
import type { ShiftCapacityParams, ShiftCapacitySnapshot } from '../../src/shared/scenarioShiftCapacity.ts';

/** 班次 08:00–16:00（480 分钟窗口），12:00–13:00 午休 → 每人每台设备有效 420 分钟 */
export const LUNCH = [{ start: '2026-12-14T12:00:00+08:00', end: '2026-12-14T13:00:00+08:00', kind: 'break', reason: '午休' }];

export function snapshot(over: Partial<ShiftCapacitySnapshot> = {}): ShiftCapacitySnapshot {
  const person = (id: string, skills?: string[]) => ({
    id,
    name: id,
    ...(skills ? { skills } : {}),
    calendar: { deductions: LUNCH },
  });
  return {
    snapshotId: 'snap-001',
    site: 'WA',
    line: 'L1',
    product: { id: 'P-1', routingVersion: 'R3', unit: '件' },
    shift: { id: 'D1', start: '2026-12-14T08:00:00+08:00', end: '2026-12-14T16:00:00+08:00', timezone: 'Asia/Shanghai' },
    demand: { quantity: 130, unit: '件', planVersion: 'PLAN-12' },
    asOf: '2026-12-14T07:30:00+08:00',
    devices: [
      { id: 'D-A', name: '前道设备A', calendar: { deductions: LUNCH } },
      { id: 'D-B', name: '前道设备B', calendar: { deductions: LUNCH } },
    ],
    personnel: {
      qualificationSource: 'HR-skill-matrix-2026-12',
      roster: [
        person('P1', ['front', 'asm', 'pack']),
        person('P2', ['front', 'asm', 'pack']),
        person('P3', ['asm', 'pack']),
        person('P4', ['asm', 'pack']),
      ],
    },
    processes: [
      {
        id: 'front',
        name: '前道',
        kind: 'machine',
        cycleTime: { value: 6, unit: 'min/件' },
        deviceIds: ['D-A', 'D-B'],
        devicesPerPerson: { value: 2, evidence: 'SOP-114 §3.2 已核验' },
        standardTimeSource: 'MES 工艺 R3',
      },
      { id: 'asm', name: '装配', kind: 'labor', laborTime: { value: 4, unit: '人分钟/件' }, standardTimeSource: 'MES 工艺 R3' },
      { id: 'pack', name: '包装', kind: 'labor', laborTime: { value: 3, unit: '人分钟/件' }, standardTimeSource: 'MES 工艺 R3' },
    ],
    ...over,
  };
}

export const BASELINE: ShiftCapacityParams = {
  processes: { front: { headcount: 1 }, asm: { headcount: 1 }, pack: { headcount: 2 } },
};
export const ADJUSTED: ShiftCapacityParams = {
  processes: { front: { headcount: 1 }, asm: { headcount: 2 }, pack: { headcount: 1 } },
};

