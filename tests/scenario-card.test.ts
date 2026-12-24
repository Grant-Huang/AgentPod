/**
 * Issue #104 第二步 · `scenario` 组件进入会话报告：
 *  1. 服务端 normalizeA2UIComponents（emit_report_ui 的归一化）：只认 snapshotId，保留输入、不携带结果，
 *     被拒绝的原因按固定短句收集（含嵌套在 composite 里的）；引用/契约本身的测试见 scenario-snapshot-contract.test.ts；
 *  2. 会话报告 SSR 渲染：基线 105 / 缺 25 / 装配瓶颈 / 状态与只读声明 / 数据来源都在页面上；
 *  3. 输入有误时如实列出错误，不输出任何产能数字。
 * 交互（改参数 → 已过期 → 重算 → 恢复基线）需要真实 DOM，由浏览器实测覆盖，见 docs/A2UI_SCENARIO_GUIDE.md §10。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { A2UISurfaceRenderer } from '../src/components/A2UISurfaceRenderer.tsx';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';
import { SnapshotLedger } from '../server/world/snapshotLedger.ts';
import type { ScenarioComponent } from '../src/shared/scenarioShiftCapacity.ts';
import { ADJUSTED, BASELINE, snapshot } from './fixtures/scenario-shift-capacity.ts';

const PROVENANCE = { snapshotId: 'snap_1', worldId: 'mes', operation: 'mes.shift_capacity.snapshot', source: 'OpenMES（plant-a）', asOf: '2026-12-14T07:30:00+08:00' };

/** 渲染端收到的组件：快照、事实基线和出处都已由服务端填好 */
const makeComp = (over: Partial<ScenarioComponent> = {}): ScenarioComponent => ({
  id: 'sc1',
  kind: 'scenario',
  scenarioType: 'shift_capacity',
  title: 'L1 班次产能试算',
  layout: 'full',
  snapshot: snapshot(),
  baseline: BASELINE,
  provenance: PROVENANCE,
  ...over,
});

const render = (c: ScenarioComponent) =>
  renderToStaticMarkup(React.createElement(A2UISurfaceRenderer, { surface: { surfaceId: 's', components: [c] } }));

describe('服务端 emit_report_ui 归一化', () => {
  const ledger = new SnapshotLedger();
  ledger.register({ worldId: 'mes', operation: PROVENANCE.operation, source: PROVENANCE.source, asOf: PROVENANCE.asOf, data: snapshot({ currentAllocation: BASELINE }) });
  const resolveSnapshot = (id: string) => {
    const e = ledger.get(id);
    return e ? { snapshot: e.snapshot, baseline: e.baseline, provenance: { snapshotId: e.id, worldId: e.worldId, operation: e.operation, source: e.source, asOf: e.asOf } } : null;
  };
  const raw = (over: Record<string, unknown> = {}) => ({ id: 'sc1', kind: 'scenario', scenarioType: 'shift_capacity', title: 'L1 试算', snapshotId: 'snap_1', ...over });

  it('scenario 项被保留，和其他组件并存；不携带结果', () => {
    const rejections: string[] = [];
    const out = normalizeA2UIComponents(
      [raw(), { id: 'in1', kind: 'insight', title: '结论', summary: '见上' }, raw({ id: 'bad', scenarioType: 'nope' })],
      [],
      [],
      undefined,
      { resolveSnapshot, rejections }
    );
    assert.deepEqual(out.map((c) => c.kind), ['scenario', 'insight'], '未注册类型被丢弃，其余保留');
    assert.deepEqual(rejections, ['未注册的试算类型']);
    const c = out[0] as unknown as Record<string, unknown>;
    for (const k of ['result', 'lineCapacity', 'status']) assert.equal(k in c, false, `不应带 ${k}`);
    assert.equal((out[0] as ScenarioComponent).provenance?.snapshotId, 'snap_1');
  });

  it('没有解析器（或引用不存在）：一律不出组件，原因被收集', () => {
    const rejections: string[] = [];
    assert.equal(normalizeA2UIComponents([raw()], [], [], undefined, { rejections }).length, 0);
    assert.equal(normalizeA2UIComponents([raw({ snapshotId: 'snap_9' })], [], [], undefined, { resolveSnapshot, rejections }).length, 0);
    assert.equal(normalizeA2UIComponents([raw()], [], []).length, 0, '不传上下文也不放行');
    assert.equal(rejections.length, 2);
    assert.ok(rejections.every((r) => /没有这份快照/.test(r)));
  });

  it('嵌套在 composite 里的 scenario 同样走引用校验，被拒原因同样被收集', () => {
    const rejections: string[] = [];
    const out = normalizeA2UIComponents(
      [{ id: 'cp', kind: 'composite', title: '看板', children: [raw({ id: 'ok' }), raw({ id: 'forged', snapshotId: 'snap_77' }), raw({ id: 'inline', snapshotId: undefined, snapshotJson: '{}' })] }],
      [],
      [],
      undefined,
      { resolveSnapshot, rejections }
    );
    assert.equal(out.length, 1);
    const children = (out[0] as { children: { id: string }[] }).children;
    assert.deepEqual(children.map((c) => c.id), ['ok']);
    assert.equal(rejections.length, 2);
  });
});

describe('会话报告渲染（SSR）', () => {
  const comp = makeComp();

  it('基线：整线 105、缺 25、装配瓶颈、可行但未达需求，并声明只读', () => {
    const html = render(comp);
    assert.match(html, /L1 班次产能试算/);
    assert.match(html, /可行，但未达需求/);
    assert.match(html, /105/);
    assert.match(html, /缺 25/);
    assert.match(html, /瓶颈工序/);
    assert.match(html, /装配/);
    assert.match(html, /只读试算/);
    assert.match(html, /shift_capacity@1\.1\.0/);
    assert.doesNotMatch(html, /已过期/, '刚渲染时不应有过期提示');
  });

  it('带初始方案（调整人数）：整线 140、余 10、并列瓶颈', () => {
    const html = render({ ...comp, scenario: ADJUSTED });
    assert.match(html, /可行，满足需求/);
    assert.match(html, /140/);
    assert.match(html, /余 10/);
    assert.match(html, /并列瓶颈/);
    assert.match(html, /基线 105/, '要显示相对基线的变化');
  });

  it('保留历史试算的来源站点时刻和规则版本', () => {
    const html = render(makeComp({ provenance: { ...PROVENANCE,
      timeContext: {
        businessAsOf: '2026-11-01T02:00:00-08:00',
        capturedAt: '2026-12-18T20:18:11Z',
        siteTime: { siteLocal: '2026-11-01T02:00:00-08:00', ruleVersion: '2025b' },
      },
      receivedAt: '2026-12-18T20:18:12Z',
    }}));
    assert.match(html, /业务截至 2026-11-01T02:00:00-08:00/);
    assert.match(html, /规则 2025b/);
    assert.match(html, /采集 2026-12-18T20:18:11Z/);
    assert.match(html, /本机接收 2026-12-18T20:18:12Z/);
  });

  it('显示数据来源、观测时间和快照引用；基线标明来自来源而非人工填写', () => {
    const html = render(comp);
    assert.match(html, /数据来源：OpenMES（plant-a）/);
    assert.match(html, /来源时间 2026-12-14T07:30:00\+08:00（口径未声明）/);
    assert.match(html, /snap_1/);
    assert.match(html, /不是人工填写/);
    const noTime = render(makeComp({ provenance: { ...PROVENANCE, asOf: null } }));
    assert.match(noTime, /业务截至未提供/);
    assert.doesNotMatch(render(makeComp({ provenance: undefined })), /数据来源：/, '桌面页面代码自己传入时没有出处行');
  });

  it('名义节拍声明在证据里可见；给了效率系数时公式带上折减', () => {
    const nominal = render(comp);
    assert.match(nominal, /不含良率、速度损失/);
    const snap = snapshot();
    snap.processes[1].efficiency = 0.8;
    snap.processes[1].efficiencySource = 'MES 近 30 天 OEE';
    const html = render(makeComp({ snapshot: snap }));
    assert.match(html, /× 效率 0\.8/);
    assert.match(html, /84/);
  });

  it('名义节拍提示常显在结果旁（不折叠）：未给效率系数时出现，全部给了就不出现，输入有误时不出现', () => {
    // 默认夹具没有任何效率系数 → 全部工序按名义节拍
    const all = render(comp);
    assert.match(all, /data-testid="scenario-nominal-note"/);
    assert.match(all, /全部工序按名义节拍/);
    // 只给一部分 → 提示数量，不是"全部"
    const part = snapshot();
    part.processes[1].efficiency = 0.8;
    part.processes[1].efficiencySource = 'MES 近 30 天 OEE';
    const partial = render(makeComp({ snapshot: part }));
    assert.match(partial, /data-testid="scenario-nominal-note"/);
    assert.doesNotMatch(partial, /全部工序按名义节拍/);
    // 全部给了 → 不再提示
    const full = snapshot();
    for (const p of full.processes) { p.efficiency = 0.9; p.efficiencySource = '工艺评审'; }
    assert.doesNotMatch(render(makeComp({ snapshot: full })), /data-testid="scenario-nominal-note"/);
    // 输入有误 → 没有产能数字，也就不挂这条数字说明
    const bad = snapshot();
    bad.processes[1].laborTime = { value: -1, unit: '人分钟/件' } as never; // 非法工时 → 输入有误
    assert.doesNotMatch(render(makeComp({ snapshot: bad })), /data-testid="scenario-nominal-note"/);
  });

  it('提供参数输入、重算和恢复基线', () => {
    const html = render(comp);
    assert.match(html, /重算/);
    assert.match(html, /恢复基线/);
    assert.match(html, /aria-label="装配分配人数"/);
    assert.match(html, /aria-label="前道启用设备数"/);
    assert.match(html, /aria-label="需求目标"/);
  });

  it('选中装配可追溯：标准工时、来源、人数与产能', () => {
    const html = render({ ...comp, scenario: ADJUSTED });
    // 默认选中瓶颈；方案下瓶颈是前道/包装，这里直接断言证据区存在并含来源
    assert.match(html, /查看证据/);
    assert.match(html, /MES 工艺 R3/);
    assert.match(html, /∑有效分钟/);
  });

  it('不可行：列出冲突原因', () => {
    const c: ScenarioComponent = {
      ...comp,
      scenario: { processes: { front: { headcount: 3 }, asm: { headcount: 0 }, pack: { headcount: 0 } } },
    };
    const html = render(c);
    assert.match(html, /不可行/);
    assert.match(html, /需要 3 人/);
  });

  it('输入有误：逐条列出错误，页面上没有整线产能数字', () => {
    const bad = snapshot();
    bad.processes[1].laborTime = { value: 4, unit: '块钱/件' };
    const html = render({ ...comp, snapshot: bad });
    assert.match(html, /输入有误，无法计算/);
    assert.match(html, /laborTime/);
    assert.match(html, /无法计算/);
    assert.doesNotMatch(html, /缺 25/);
  });
});
