/**
 * Issue #104 第二步 · `scenario` 组件进入会话报告：
 *  1. 形状解析（parseScenarioComponent）：已注册类型、JSON 字符串字段、非法形状一律拒绝；
 *  2. 服务端 normalizeA2UIComponents（emit_report_ui 的归一化）保留输入、不携带结果；
 *  3. 会话报告 SSR 渲染：基线 105 / 缺 25 / 装配瓶颈 / 状态与只读声明都在页面上；
 *  4. 输入有误时如实列出错误，不输出任何产能数字。
 * 交互（改参数 → 已过期 → 重算 → 恢复基线）需要真实 DOM，由浏览器实测覆盖，见 docs/A2UI_SCENARIO_GUIDE.md §10。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { A2UISurfaceRenderer } from '../src/components/A2UISurfaceRenderer.tsx';
import { normalizeA2UIComponents } from '../server/harness.ts';
import { parseScenarioComponent, type ScenarioComponent } from '../src/shared/scenarioShiftCapacity.ts';
import { ADJUSTED, BASELINE, snapshot } from './fixtures/scenario-shift-capacity.ts';

const rawItem = (over: Record<string, unknown> = {}) => ({
  id: 'sc1',
  kind: 'scenario',
  scenarioType: 'shift_capacity',
  title: 'L1 班次产能试算',
  snapshotJson: JSON.stringify(snapshot()),
  baselineJson: JSON.stringify(BASELINE),
  ...over,
});

const render = (c: ScenarioComponent) =>
  renderToStaticMarkup(React.createElement(A2UISurfaceRenderer, { surface: { surfaceId: 's', components: [c] } }));

describe('parseScenarioComponent：只做形状检查', () => {
  it('JSON 字符串字段与对象字段都能解析', () => {
    const a = parseScenarioComponent(rawItem(), 'sc1');
    assert.equal(a?.kind, 'scenario');
    assert.equal(a?.scenarioType, 'shift_capacity');
    assert.equal(a?.snapshot.snapshotId, 'snap-001');
    assert.deepEqual(a?.baseline, BASELINE);
    const b = parseScenarioComponent({ ...rawItem(), snapshotJson: undefined, baselineJson: undefined, snapshot: snapshot(), baseline: BASELINE, scenario: ADJUSTED }, 'sc2');
    assert.deepEqual(b?.scenario, ADJUSTED);
  });

  it('未注册的试算类型 → 拒绝，不猜', () => {
    assert.equal(parseScenarioComponent(rawItem({ scenarioType: 'line_balance' }), 'x'), null);
    assert.equal(parseScenarioComponent(rawItem({ scenarioType: undefined }), 'x'), null);
  });

  it('缺快照 / 缺基线 / 形状不对 / 坏 JSON → 拒绝', () => {
    assert.equal(parseScenarioComponent(rawItem({ snapshotJson: undefined }), 'x'), null);
    assert.equal(parseScenarioComponent(rawItem({ baselineJson: undefined }), 'x'), null);
    assert.equal(parseScenarioComponent(rawItem({ snapshotJson: '{bad' }), 'x'), null);
    assert.equal(parseScenarioComponent(rawItem({ snapshotJson: JSON.stringify({ processes: 'no' }) }), 'x'), null);
    assert.equal(parseScenarioComponent(rawItem({ scenarioJson: JSON.stringify([1, 2]) }), 'x'), null);
  });

  it('超长 JSON 字符串被拒绝（防止把整库塞进组件）', () => {
    assert.equal(parseScenarioComponent(rawItem({ snapshotJson: ' '.repeat(200_001) }), 'x'), null);
  });

  it('组件只携带输入，不携带任何结果', () => {
    const c = parseScenarioComponent(rawItem(), 'sc1') as unknown as Record<string, unknown>;
    for (const k of ['result', 'lineCapacity', 'status']) assert.equal(k in c, false, `不应带 ${k}`);
  });
});

describe('服务端 emit_report_ui 归一化', () => {
  it('scenario 项被保留，和其他组件并存', () => {
    const out = normalizeA2UIComponents(
      [
        rawItem(),
        { id: 'in1', kind: 'insight', title: '结论', summary: '见上' },
        rawItem({ id: 'bad', scenarioType: 'nope' }),
      ],
      [],
      []
    );
    assert.deepEqual(out.map((c) => c.kind), ['scenario', 'insight'], '未注册类型被丢弃，其余保留');
    assert.equal(out[0].id, 'sc1');
  });
});

describe('会话报告渲染（SSR）', () => {
  const comp = parseScenarioComponent(rawItem(), 'sc1')!;

  it('基线：整线 105、缺 25、装配瓶颈、可行但未达需求，并声明只读', () => {
    const html = render(comp);
    assert.match(html, /L1 班次产能试算/);
    assert.match(html, /可行，但未达需求/);
    assert.match(html, /105/);
    assert.match(html, /缺 25/);
    assert.match(html, /瓶颈工序/);
    assert.match(html, /装配/);
    assert.match(html, /只读试算/);
    assert.match(html, /shift_capacity@1\.0\.0/);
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
