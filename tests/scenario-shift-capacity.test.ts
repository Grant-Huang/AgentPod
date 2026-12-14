/**
 * Issue #104 · A2UI scenario / shift_capacity 确定性计算内核验收。
 * 固定数据来自 issue 的验收用例：需求 130，每人每台设备 420 个有效分钟；
 * 前道 2 台并行设备 6 分钟/件、1 人可同时照看 2 台；装配 4 人分钟/件；包装 3 人分钟/件；4 位合格人员。
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import { createShiftCapacityEngine } from '../src/shared/scenarioShiftCapacityCore.js';
import {
  compareResults,
  computeShiftCapacity,
  createResultGate,
  deriveScenario,
  isStale,
  type ShiftCapacityParams,
  type ShiftCapacitySnapshot,
} from '../src/shared/scenarioShiftCapacity.ts';

/** 班次 08:00–16:00（480 分钟窗口），12:00–13:00 午休 → 每人每台设备有效 420 分钟 */
const LUNCH = [{ start: '2026-12-14T12:00:00+08:00', end: '2026-12-14T13:00:00+08:00', kind: 'break', reason: '午休' }];

function snapshot(over: Partial<ShiftCapacitySnapshot> = {}): ShiftCapacitySnapshot {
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

const BASELINE: ShiftCapacityParams = {
  processes: { front: { headcount: 1 }, asm: { headcount: 1 }, pack: { headcount: 2 } },
};
const ADJUSTED: ShiftCapacityParams = {
  processes: { front: { headcount: 1 }, asm: { headcount: 2 }, pack: { headcount: 1 } },
};

const cap = (r: ReturnType<typeof computeShiftCapacity>, id: string) => r.processes.find((p) => p.id === id)?.capacity;

describe('验收用例：105 → 140 件（总人数 4 人不变）', () => {
  it('基线：各工序 140 / 105 / 280，整线 105，缺 25 件，瓶颈装配', () => {
    const r = computeShiftCapacity(snapshot(), BASELINE);
    assert.deepEqual([cap(r, 'front'), cap(r, 'asm'), cap(r, 'pack')], [140, 105, 280]);
    assert.equal(r.lineCapacity, 105);
    assert.equal(r.gap, 25);
    assert.equal(r.shortfall, 25);
    assert.equal(r.surplus, 0);
    assert.deepEqual(r.bottlenecks, ['asm']);
    assert.equal(r.status, 'feasible_short', '可行但未达需求，不是不可行');
    assert.equal(r.verification, 'verified');
  });

  it('调整方案：各工序 140 / 210 / 140，整线 140，余 10 件，前道和包装并列瓶颈', () => {
    const r = computeShiftCapacity(snapshot(), ADJUSTED);
    assert.deepEqual([cap(r, 'front'), cap(r, 'asm'), cap(r, 'pack')], [140, 210, 140]);
    assert.equal(r.lineCapacity, 140);
    assert.equal(r.gap, -10);
    assert.equal(r.surplus, 10);
    assert.deepEqual(r.bottlenecks, ['front', 'pack']);
    assert.equal(r.status, 'feasible_meets');
  });

  it('选中装配可追溯：4 人分钟/件、420 有效分钟、人数 1→2、产能 105→210', () => {
    const base = computeShiftCapacity(snapshot(), BASELINE);
    const adj = computeShiftCapacity(snapshot(), ADJUSTED);
    const b = base.processes.find((p) => p.id === 'asm')!;
    const a = adj.processes.find((p) => p.id === 'asm')!;
    assert.equal(b.laborMinPerUnit, 4);
    assert.deepEqual(b.terms.map((t) => t.validMinutes), [420]);
    assert.deepEqual(a.terms.map((t) => t.validMinutes), [420, 420]);
    assert.equal(b.headcount, 1);
    assert.equal(a.headcount, 2);
    assert.equal(b.capacity, 105);
    assert.equal(a.capacity, 210);
    const { overrides } = deriveScenario(BASELINE, { processes: { asm: { headcount: 2 }, pack: { headcount: 1 } } });
    assert.deepEqual(overrides, [
      { path: 'processes.asm.headcount', original: 1, value: 2 },
      { path: 'processes.pack.headcount', original: 2, value: 1 },
    ], '覆盖值保留原值');
  });

  it('方案对比：整线 +35，缺口 25 → 余 10', () => {
    const cmp = compareResults(computeShiftCapacity(snapshot(), BASELINE), computeShiftCapacity(snapshot(), ADJUSTED));
    assert.equal(cmp.lineCapacityDelta, 35);
    assert.equal(cmp.gapDelta, -35);
    assert.equal(cmp.processes.find((p) => p.id === 'asm')?.delta, 105);
  });

  it('恢复基线可复现 105 件，且结果指纹与首次一致', () => {
    const first = computeShiftCapacity(snapshot(), BASELINE);
    computeShiftCapacity(snapshot(), ADJUSTED);
    const again = computeShiftCapacity(snapshot(), BASELINE);
    assert.equal(again.lineCapacity, 105);
    assert.equal(again.resultId, first.resultId);
  });
});

describe('确定性与版本', () => {
  it('相同快照、参数、模型版本 → 完全相同的结果', () => {
    assert.deepEqual(computeShiftCapacity(snapshot(), BASELINE), computeShiftCapacity(snapshot(), BASELINE));
  });

  it('结果带模型版本与快照信息：站点、时间范围、数据时点、计划版本、标准工时来源、资格依据、原始参数', () => {
    const r = computeShiftCapacity(snapshot(), BASELINE);
    assert.equal(r.modelVersion, 'shift_capacity@1.0.0');
    const ev = r.evidence as Record<string, any>;
    assert.equal(ev.snapshotId, 'snap-001');
    assert.equal(ev.site, 'WA');
    assert.equal(ev.shift.windowMinutes, 480);
    assert.equal(ev.asOf, '2026-12-14T07:30:00+08:00');
    assert.equal(ev.planVersion, 'PLAN-12');
    assert.equal(ev.qualificationBasis, 'HR-skill-matrix-2026-12');
    assert.deepEqual(ev.parameters, BASELINE);
    assert.equal(ev.standardTimeSources[0].source, 'MES 工艺 R3');
    assert.ok(ev.assumptions.some((a: string) => a.includes('稳态')), '必须声明稳态估算的模型边界');
  });

  it('参数一变，结果指纹变；isStale 能识别旧结果', () => {
    const r = computeShiftCapacity(snapshot(), BASELINE);
    assert.equal(isStale(r, snapshot(), BASELINE), false);
    assert.equal(isStale(r, snapshot(), ADJUSTED), true);
    assert.equal(isStale(null, snapshot(), BASELINE), true);
  });

  it('不改变输入对象', () => {
    const s = snapshot();
    const before = JSON.stringify(s);
    const p = JSON.stringify(BASELINE);
    computeShiftCapacity(s, BASELINE);
    assert.equal(JSON.stringify(s), before);
    assert.equal(JSON.stringify(BASELINE), p);
  });

  it('同一工厂函数注入隔离的 vm 上下文（桌面沙箱做法），结果与宿主逐位一致', () => {
    const ctx = vm.createContext({});
    const engine = vm.runInContext(`(${createShiftCapacityEngine.toString()})()`, ctx) as ReturnType<typeof createShiftCapacityEngine>;
    const inSandbox = JSON.parse(JSON.stringify(engine.computeShiftCapacity(snapshot(), BASELINE)));
    assert.deepEqual(inSandbox, JSON.parse(JSON.stringify(computeShiftCapacity(snapshot(), BASELINE))));
  });
});

describe('有效分钟：重叠扣减只扣一次', () => {
  it('午休与计划停机重叠 30 分钟，只扣一次', () => {
    const s = snapshot();
    s.devices = [
      {
        id: 'D-A',
        calendar: {
          deductions: [
            { start: '2026-12-14T12:00:00+08:00', end: '2026-12-14T13:00:00+08:00', kind: 'break' },
            { start: '2026-12-14T12:30:00+08:00', end: '2026-12-14T13:30:00+08:00', kind: 'planned_downtime' },
          ],
        },
      },
      { id: 'D-B', calendar: { deductions: LUNCH } },
    ];
    const r = computeShiftCapacity(s, BASELINE);
    const front = r.processes.find((p) => p.id === 'front')!;
    // 480 − 并集 90 分钟 = 390；另一台 420
    assert.deepEqual(front.terms.map((t) => t.validMinutes).sort(), [390, 420]);
  });
});

describe('可行性约束：指出工序、时段与原因', () => {
  it('同一人在同一时段被安排到两道工序 → 不可行，指出时段', () => {
    const r = computeShiftCapacity(snapshot(), {
      processes: { front: { headcount: 1 }, asm: { headcount: 1 }, pack: { headcount: 1 } },
      assignments: [
        { personId: 'P1', processId: 'asm', start: '2026-12-14T08:00:00+08:00', end: '2026-12-14T11:00:00+08:00' },
        { personId: 'P1', processId: 'pack', start: '2026-12-14T10:00:00+08:00', end: '2026-12-14T12:00:00+08:00' },
        { personId: 'P2', processId: 'front' },
      ],
    });
    assert.equal(r.status, 'infeasible');
    const c = r.constraints.find((x) => x.code === 'person_double_booked')!;
    assert.ok(c, '应报同时段占用');
    assert.equal(c.window?.start, '2026-12-14T02:00:00.000Z');
    assert.equal(c.window?.end, '2026-12-14T03:00:00.000Z');
    assert.match(c.message, /装配/);
    assert.match(c.message, /包装/);
  });

  it('使用停机设备 → 不可行，指出设备、时段与原因', () => {
    const s = snapshot();
    s.devices = [
      {
        id: 'D-A',
        name: '前道设备A',
        calendar: { deductions: [...LUNCH, { start: '2026-12-14T09:00:00+08:00', end: '2026-12-14T10:00:00+08:00', kind: 'outage', reason: '主轴维修' }] },
      },
      { id: 'D-B', calendar: { deductions: LUNCH } },
    ];
    const r = computeShiftCapacity(s, {
      ...BASELINE,
      deviceUse: [{ deviceId: 'D-A', processId: 'front', start: '2026-12-14T09:30:00+08:00', end: '2026-12-14T10:30:00+08:00' }],
    });
    assert.equal(r.status, 'infeasible');
    const c = r.constraints.find((x) => x.code === 'device_downtime')!;
    assert.equal(c.processId, 'front');
    assert.match(c.message, /主轴维修/);
    assert.equal(c.window?.start, '2026-12-14T01:30:00.000Z');
    assert.equal(c.window?.end, '2026-12-14T02:00:00.000Z');
  });

  it('人员没有该工序资格 → 不可行', () => {
    const r = computeShiftCapacity(snapshot(), {
      processes: { front: { headcount: 1 }, asm: { headcount: 1 }, pack: { headcount: 1 } },
      assignments: [
        { personId: 'P3', processId: 'front' },
        { personId: 'P1', processId: 'asm' },
        { personId: 'P2', processId: 'pack' },
      ],
    });
    assert.equal(r.status, 'infeasible');
    assert.ok(r.constraints.some((c) => c.code === 'qualification' && c.processId === 'front'));
  });

  it('人数不够 → 不可行：说明哪道工序缺几个人', () => {
    const r = computeShiftCapacity(snapshot(), { processes: { front: { headcount: 2 }, asm: { headcount: 2 }, pack: { headcount: 2 } } });
    assert.equal(r.status, 'infeasible');
    assert.ok(r.constraints.some((c) => c.code === 'staffing_shortage'));
  });

  it('只有两人会前道，却要求三人 → 不可行（资格约束参与匹配）', () => {
    const r = computeShiftCapacity(snapshot(), { processes: { front: { headcount: 3 }, asm: { headcount: 0 }, pack: { headcount: 0 } } });
    assert.equal(r.status, 'infeasible');
    assert.ok(r.constraints.some((c) => c.code === 'staffing_shortage' && c.processId === 'front'));
  });
});

describe('缺证据：无法核验，但保留带假设的估算', () => {
  it('移除资格记录 → 人员可行性「无法核验」，产能估算仍在', () => {
    const s = snapshot();
    s.personnel!.roster = s.personnel!.roster!.map((p) => ({ id: p.id, name: p.name, calendar: p.calendar }));
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.verification, 'unverifiable');
    assert.ok(r.constraints.some((c) => c.severity === 'unverifiable'));
    assert.equal(r.lineCapacity, 105, '条件性估算仍然给出');
    assert.equal(r.status, 'feasible_short');
  });

  it('没有人员名册，只有人数 → 无法核验，按默认日历估算', () => {
    const s = snapshot();
    s.personnel = { defaultCalendar: { deductions: LUNCH } };
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.verification, 'unverifiable');
    assert.equal(r.lineCapacity, 105);
    assert.ok((r.evidence as any).assumptions.some((a: string) => a.includes('未提供人员名册')));
  });

  it('「每人照看 2 台」没有核验依据 → 无法核验', () => {
    const s = snapshot();
    s.processes[0].devicesPerPerson = { value: 2 };
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.verification, 'unverifiable');
    assert.ok(r.constraints.some((c) => c.code === 'attend_unverified'));
  });
});

describe('缺关键数据：明确无法计算，不按 0 处理', () => {
  it('缺设备节拍 → 该工序产能 null，整线「无法计算」', () => {
    const s = snapshot();
    s.processes[0].cycleTime = undefined;
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.status, 'cannot_compute');
    assert.equal(cap(r, 'front'), null);
    assert.equal(r.lineCapacity, null);
    assert.equal(r.gap, null);
    assert.deepEqual(r.processes[0].missing, ['cycleTime']);
    assert.ok(r.processes[0].notes.some((n) => n.includes('不按 0')));
    assert.equal(cap(r, 'asm'), 105, '其他工序照常算出');
  });

  it('缺人工工时同理', () => {
    const s = snapshot();
    s.processes[1].laborTime = { value: null };
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.status, 'cannot_compute');
    assert.equal(cap(r, 'asm'), null);
  });
});

describe('输入校验：单位、范围、必填、日历时间窗', () => {
  const invalid = (r: ReturnType<typeof computeShiftCapacity>, path: RegExp) => {
    assert.equal(r.status, 'cannot_compute');
    assert.equal(r.lineCapacity, null);
    assert.ok(r.inputErrors.some((e) => path.test(e.path)), `应指出 ${path}：${JSON.stringify(r.inputErrors)}`);
  };

  it('人数不是非负整数 → 报错，不出数字', () => {
    invalid(computeShiftCapacity(snapshot(), { processes: { ...BASELINE.processes, asm: { headcount: 1.5 } } }), /asm\.headcount/);
    invalid(computeShiftCapacity(snapshot(), { processes: { ...BASELINE.processes, asm: { headcount: -1 } } }), /asm\.headcount/);
  });

  it('启用设备数超过设备总数 → 报错', () => {
    invalid(computeShiftCapacity(snapshot(), { processes: { ...BASELINE.processes, front: { headcount: 1, enabledDevices: 3 } } }), /enabledDevices/);
  });

  it('节拍缺单位或单位不认识 → 报错', () => {
    const a = snapshot();
    a.processes[0].cycleTime = { value: 6 };
    invalid(computeShiftCapacity(a, BASELINE), /cycleTime/);
    const b = snapshot();
    b.processes[1].laborTime = { value: 4, unit: '块钱/件' };
    invalid(computeShiftCapacity(b, BASELINE), /laborTime/);
  });

  it('秒与分钟单位换算：6 分钟/件 == 360 秒/件', () => {
    const s = snapshot();
    s.processes[0].cycleTime = { value: 360, unit: 'sec/件' };
    assert.equal(cap(computeShiftCapacity(s, BASELINE), 'front'), 140);
  });

  it('节拍 ≤ 0 → 报错', () => {
    const s = snapshot();
    s.processes[0].cycleTime = { value: 0, unit: 'min/件' };
    invalid(computeShiftCapacity(s, BASELINE), /cycleTime/);
  });

  it('班次时间没有时区偏移 → 报错（站点时区必须显式）', () => {
    const s = snapshot();
    s.shift.start = '2026-12-14T08:00:00';
    invalid(computeShiftCapacity(s, BASELINE), /^shift$/);
  });

  it('日历时间窗止不晚于起 → 报错', () => {
    const s = snapshot();
    s.devices![0].calendar = { deductions: [{ start: '2026-12-14T13:00:00+08:00', end: '2026-12-14T12:00:00+08:00' }] };
    invalid(computeShiftCapacity(s, BASELINE), /devices\[0\]/);
  });

  it('需求单位与产品计量单位不一致 → 报错', () => {
    const s = snapshot();
    s.demand.unit = '箱';
    invalid(computeShiftCapacity(s, BASELINE), /demand\.unit/);
  });

  it('缺少某道工序的参数 → 报错', () => {
    invalid(computeShiftCapacity(snapshot(), { processes: { front: { headcount: 1 } } }), /asm\.headcount/);
  });
});

describe('参数影响：加班、启用设备数、需求目标', () => {
  it('前道只启用 1 台：产能减半到 70', () => {
    const r = computeShiftCapacity(snapshot(), { processes: { ...BASELINE.processes, front: { headcount: 1, enabledDevices: 1 } } });
    assert.equal(cap(r, 'front'), 70);
    assert.equal(r.lineCapacity, 70);
  });

  it('人手只够看一台：另一台启用的设备不计产能，并说明', () => {
    const s = snapshot();
    s.processes[0].devicesPerPerson = { value: 1 };
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(cap(r, 'front'), 70);
    assert.ok(r.processes[0].notes.some((n) => n.includes('没有人看管')));
  });

  it('装配加班 60 分钟：产能 (420+60)/4 = 120，并声明加班时段未按日历核验', () => {
    const r = computeShiftCapacity(snapshot(), { processes: { ...BASELINE.processes, asm: { headcount: 1, overtimeMinutes: 60 } } });
    assert.equal(cap(r, 'asm'), 120);
    assert.ok(r.processes.find((p) => p.id === 'asm')!.notes.some((n) => n.includes('加班')));
  });

  it('需求目标改为 100：整线 105 → 达成，余 −（100−105）', () => {
    const r = computeShiftCapacity(snapshot(), { ...BASELINE, demandQuantity: 100 });
    assert.equal(r.status, 'feasible_meets');
    assert.equal(r.surplus, 5);
  });

  it('产能取整口径：向下取整到整件', () => {
    const s = snapshot();
    // 420 ÷ 4.05 = 103.7037…：向下取整是 103，四舍五入会错成 104
    s.processes[1].laborTime = { value: 4.05, unit: '人分钟/件' };
    const r = computeShiftCapacity(s, BASELINE);
    assert.equal(r.processes.find((p) => p.id === 'asm')!.rawUnits, 103.703704);
    assert.equal(cap(r, 'asm'), 103);
  });

  it('零人分配：产能为 0（不是缺数据）', () => {
    const r = computeShiftCapacity(snapshot(), { processes: { front: { headcount: 0 }, asm: { headcount: 1 }, pack: { headcount: 2 } } });
    assert.equal(cap(r, 'front'), 0);
    assert.equal(r.lineCapacity, 0);
    assert.equal(r.status, 'feasible_short');
  });
});

describe('连续重算：最新者胜', () => {
  it('迟到的旧回包不会被接受', () => {
    const gate = createResultGate();
    const t1 = gate.begin();
    const t2 = gate.begin();
    assert.equal(gate.accept(t1), false, '旧请求的回包必须丢弃');
    assert.equal(gate.accept(t2), true);
    const t3 = gate.begin();
    assert.equal(gate.accept(t2), false, '又有新请求后，t2 也变旧');
    assert.equal(gate.accept(t3), true);
  });
});
