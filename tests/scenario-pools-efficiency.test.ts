/**
 * 班次产能试算 shift_capacity@1.1.0 新增能力的测试：
 *  1. 人数池（班组汇总，无姓名）：与个人名册同一套资格 / 缺人 / 无法核验逻辑，不涉及个人信息；
 *  2. 效率系数（良率、速度损失折减）：缺省按名义节拍并在假设里明说，给了就折减；
 *  3. 输入有误时逐条报错，不输出数字。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeShiftCapacity, deriveScenario } from '../src/shared/scenarioShiftCapacity.ts';
import { ADJUSTED, BASELINE, LUNCH, snapshot } from './fixtures/scenario-shift-capacity.ts';

/** 把夹具里的 4 位具名人员换成两个班组汇总（2 人全能 + 2 人只能装配和包装） */
/** skillsOfPool2 = null 表示第二个班组「没有资格记录」（不能用 undefined：会触发默认值） */
function pooledSnapshot(skillsOfPool2: string[] | null = ['asm', 'pack']) {
  const base = snapshot();
  return snapshot({
    personnel: {
      qualificationSource: 'HR-skill-matrix-2026-12',
      pools: [
        { id: 'G1', name: '全能班组', headcount: 2, skills: ['front', 'asm', 'pack'], calendar: { deductions: LUNCH } },
        { id: 'G2', name: '装配包装班组', headcount: 2, ...(skillsOfPool2 ? { skills: skillsOfPool2 } : {}), calendar: { deductions: LUNCH } },
      ],
    },
    devices: base.devices,
  });
}

describe('人数池（班组汇总）', () => {
  it('同一验收用例：基线 105 件、调整后 140 件，和具名名册结果一致', () => {
    const snap = pooledSnapshot();
    const base = computeShiftCapacity(snap, BASELINE);
    const adj = computeShiftCapacity(snap, ADJUSTED);
    assert.equal(base.lineCapacity, 105);
    assert.equal(base.gap, 25);
    assert.equal(adj.lineCapacity, 140);
    assert.equal(adj.gap, -10);
    assert.equal(base.verification, 'verified');
  });

  it('结果里只有匿名成员 id（班组#序号），没有个人姓名', () => {
    const r = computeShiftCapacity(pooledSnapshot(), ADJUSTED);
    const text = JSON.stringify(r);
    assert.match(text, /G1#1|G2#1/);
    assert.doesNotMatch(text, /"P1"|"P2"/);
    assert.ok(r.evidence && JSON.stringify(r.evidence).includes('人数池'), '假设里要说明按班组汇总建模');
  });

  it('池里人不够：返回不可行并指出工序与人数', () => {
    const snap = pooledSnapshot();
    snap.personnel!.pools![1].headcount = 0; // 只剩 2 人，方案需要 4 人
    const r = computeShiftCapacity(snap, ADJUSTED);
    assert.equal(r.status, 'infeasible');
    assert.ok(r.constraints.some((c) => c.code === 'staffing_shortage'));
  });

  it('班组没有该工序的资格：不可行；没有资格记录：无法核验而不是不可行', () => {
    // 两个班组都只有装配/包装资格，前道没人能上
    const noFront = pooledSnapshot(['asm', 'pack']);
    noFront.personnel!.pools![0].skills = ['asm', 'pack'];
    const bad = computeShiftCapacity(noFront, BASELINE);
    assert.equal(bad.status, 'infeasible');
    assert.ok(bad.constraints.some((c) => c.severity === 'infeasible' && c.processId === 'front'));

    // 第二个班组完全没有资格记录：既不能说能上也不能说不能上
    const unknown = pooledSnapshot(null);
    const r = computeShiftCapacity(unknown, BASELINE);
    assert.equal(r.verification, 'unverifiable');
    assert.ok(r.constraints.some((c) => c.severity === 'unverifiable'));
    assert.notEqual(r.status, 'infeasible');
  });

  it('输入有误：负数、小数、过大、缺 id、重复 id 都逐条报错且不出数字', () => {
    const cases: [string, (s: ReturnType<typeof pooledSnapshot>) => void, RegExp][] = [
      ['负数', (s) => { s.personnel!.pools![0].headcount = -1; }, /headcount/],
      ['小数', (s) => { s.personnel!.pools![0].headcount = 1.5; }, /headcount/],
      ['过大', (s) => { s.personnel!.pools![0].headcount = 501; }, /500/],
      ['缺 id', (s) => { (s.personnel!.pools![0] as { id?: string }).id = ''; }, /pools\[0\]\.id/],
      ['重复 id', (s) => { s.personnel!.pools![1].id = 'G1'; }, /重复/],
    ];
    for (const [label, mutate, want] of cases) {
      const s = pooledSnapshot();
      mutate(s);
      const r = computeShiftCapacity(s, BASELINE);
      assert.equal(r.status, 'cannot_compute', label);
      assert.equal(r.lineCapacity, null, label);
      assert.ok(r.inputErrors.some((e) => want.test(`${e.path} ${e.message}`)), `${label}：${JSON.stringify(r.inputErrors)}`);
    }
  });
});

describe('效率系数与名义节拍声明', () => {
  it('缺省按名义节拍：假设里明说不含良率与速度损失，并列出未给系数的工序', () => {
    const r = computeShiftCapacity(snapshot(), BASELINE);
    const assumptions = (r.evidence?.assumptions ?? []) as string[];
    const line = assumptions.find((a) => a.includes('名义'));
    assert.ok(line, '必须有名义节拍声明');
    for (const name of ['前道', '装配', '包装']) assert.ok(line!.includes(name), `${name} 应在声明里`);
    assert.equal(r.lineCapacity, 105, '缺省系数不改变验收结果');
    assert.ok(r.processes.every((p) => p.efficiency === 1));
  });

  it('给了效率系数就折减并向下取整，原因写进工序备注', () => {
    const snap = snapshot();
    snap.processes[1].efficiency = 0.8;
    snap.processes[1].efficiencySource = 'MES 近 30 天 OEE';
    const r = computeShiftCapacity(snap, BASELINE);
    const asm = r.processes.find((p) => p.id === 'asm')!;
    assert.equal(asm.rawUnits, 84); // 420 ÷ 4 × 0.8
    assert.equal(asm.capacity, 84);
    assert.equal(asm.efficiency, 0.8);
    assert.ok(asm.notes.some((n) => n.includes('0.8') && n.includes('MES 近 30 天 OEE')));
    assert.equal(r.lineCapacity, 84);
    assert.deepEqual(r.bottlenecks, ['asm']);
  });

  it('没给来源的系数照样折减，但备注明说「未注明来源」', () => {
    const snap = snapshot();
    snap.processes[2].efficiency = 0.9;
    const r = computeShiftCapacity(snap, BASELINE);
    const pack = r.processes.find((p) => p.id === 'pack')!;
    assert.ok(pack.notes.some((n) => n.includes('未注明来源')));
  });

  it('所有工序都给了系数时不再出现名义声明', () => {
    const snap = snapshot();
    for (const p of snap.processes) p.efficiency = 0.95;
    const r = computeShiftCapacity(snap, BASELINE);
    assert.ok(!((r.evidence?.assumptions ?? []) as string[]).some((a) => a.includes('名义')));
  });

  it('系数不在 (0, 1]：逐条报错，不出数字', () => {
    for (const bad of [0, -0.5, 1.2, Number.NaN, '0.9' as unknown as number]) {
      const snap = snapshot();
      snap.processes[1].efficiency = bad;
      const r = computeShiftCapacity(snap, BASELINE);
      assert.equal(r.status, 'cannot_compute', String(bad));
      assert.ok(r.inputErrors.some((e) => e.path === 'processes[1].efficiency'), String(bad));
    }
  });

  it('结果版本号随语义扩展升级，相同输入仍得到相同结果版本', () => {
    const a = computeShiftCapacity(snapshot(), BASELINE);
    const b = computeShiftCapacity(snapshot(), BASELINE);
    assert.equal(a.modelVersion, 'shift_capacity@1.1.0');
    assert.equal(a.resultId, b.resultId);
    // 同一快照下改系数 → 结果版本必须不同（否则旧结果会被误判为最新）
    const snap = snapshot();
    snap.processes[1].efficiency = 0.9;
    assert.notEqual(computeShiftCapacity(snap, BASELINE).resultId, a.resultId);
    // 覆盖值保留原值的行为不受影响
    assert.equal(deriveScenario(BASELINE, { processes: { asm: { headcount: 2 } } }).overrides[0].original, 1);
  });
});
