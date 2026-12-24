/**
 * Issue #101 & #102 全量验收测试：
 *  - #101：会话报告 (a2uiCharts / A2UIRichMessageBody / normalizeA2UIComponents) 与
 *          G-UI 桌面沙箱 (desktopWidgetRuntime) 共用同一确定性统计引擎、缺失值规则、
 *          样本标准差 (n-1)、Nelson Rule 2 (连续7点严格同侧)、规格限 lsl/usl 分离、
 *          以及全量样本分析与展示抽样解耦。
 *  - #102：五类制造运营分析预设 (energy_flow / production_attainment / resource_load /
 *          state_timeline / correlation_matrix) 在会话与沙箱两端独立可跑、口径正确，
 *          并校验未知 preset 显式告警、metadata 透传及缺失/异常边界行为。
 */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  analyzeEnergyFlow,
  analyzeProductionAttainment,
  analyzeResourceLoad,
  analyzeSpcSeries,
  buildChartAnalysisSnapshot,
  buildCorrelationMatrix,
  buildHistogramAnalysis,
  buildStateTimeline,
  downsampleSpcDataForDisplay,
  resolveA2UIChartSpec,
  toFiniteNumber,
} from '../src/shared/a2uiCharts.ts';
import { wrapDesktopHtmlWithBridge } from '../src/shared/desktopTypes.ts';
import { A2UIRichMessageBody } from '../src/components/A2UISurfaceRenderer.tsx';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';

interface MockEl {
  nodeType: number;
  id: string;
  className: string;
  innerHTML: string;
  children: MockEl[];
  appendChild: (ch: MockEl) => MockEl;
  querySelector: (sel: string) => MockEl | null;
}

function makeMockElement(): MockEl {
  const el: MockEl = {
    nodeType: 1,
    id: '',
    className: '',
    innerHTML: '',
    children: [],
    appendChild(ch: MockEl) {
      el.children.push(ch);
      return ch;
    },
    querySelector(sel: string) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of el.children) {
          if (c.className.split(/\s+/).includes(cls)) return c;
        }
      }
      return null;
    },
  };
  return el;
}

function bootSandboxSdk() {
  const wrapped = wrapDesktopHtmlWithBridge('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    desktopId: 'desk_parity',
    bridgeToken: 'tok_parity',
    mode: 'preview',
  });
  const m = wrapped.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, 'wrapDesktopHtmlWithBridge 应注入脚本');
  const headEl = makeMockElement();
  const docEl = makeMockElement();
  const mockDocument = {
    head: headEl,
    documentElement: docEl,
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => makeMockElement(),
  };
  const sandbox: Record<string, unknown> = {
    window: undefined as unknown,
    document: mockDocument,
    parent: { postMessage: () => {} },
    addEventListener: () => {},
    Math,
    Number,
    String,
    Array,
    Object,
    Date,
    JSON,
    RegExp,
    Error,
    isFinite: Number.isFinite,
    RTCPeerConnection: function () {},
    webkitRTCPeerConnection: function () {},
  };
  sandbox.window = sandbox;
  vm.runInNewContext(m[1], sandbox);
  return (sandbox.window as any).AgentPodDesktop;
}

describe('Issue #101：会话报告与 G-UI 沙箱统计计算一致性及分析/展示解耦', () => {
  it('样本标准差使用 n-1，SPC 检测 Nelson 规则 2（7点严格同侧偏移），两端零偏差', () => {
    const sdk = bootSandboxSdk();
    const runSamples = [11, 11, 11, 11, 11, 11, 11].map((v, i) => ({ seq: `P${i + 1}`, val: v }));
    const sessionSpc = analyzeSpcSeries(runSamples, 'seq', 'val', { target: 10, lcl: 0, ucl: 20 });
    const vmSpc = sdk.__stats.analyzeSpcSeries(runSamples, 'seq', 'val', { target: 10, lcl: 0, ucl: 20 });

    assert.equal(sessionSpc.outOfControlCount, 0);
    assert.equal(sessionSpc.runRule7Count, 7);
    assert.equal(vmSpc.outOfControlCount, 0);
    assert.equal(vmSpc.runRule7Count, 7);
    assert.equal(sessionSpc.sigma, 0);
    assert.equal(sessionSpc.status, 'ok');

    // 未传显式控制限时，恒定数列应报 zero_variance
    const autoZeroSpc = analyzeSpcSeries(runSamples, 'seq', 'val');
    assert.equal(autoZeroSpc.status, 'zero_variance');

    // 等于中心线应打断连续同侧连串
    const brokenRun = [11, 11, 11, 10, 11, 11, 11, 11].map((v, i) => ({ seq: `P${i + 1}`, val: v }));
    assert.equal(analyzeSpcSeries(brokenRun, 'seq', 'val', { target: 10, lcl: 0, ucl: 20 }).runRule7Count, 0);

    // 检验 n-1 样本标准差（[2, 4, 4, 4, 5, 5, 7, 9] -> 样本方差 = 32/7 => std ≈ 2.138）
    const stdRows = [2, 4, 4, 4, 5, 5, 7, 9].map((v, i) => ({ id: `S${i}`, v }));
    const spcStd = analyzeSpcSeries(stdRows, 'id', 'v');
    const vmStd = sdk.__stats.analyzeSpcSeries(stdRows, 'id', 'v');
    assert.equal(spcStd.sigma, vmStd.sigma);
    assert.ok(Math.abs(spcStd.sigma - 2.138) < 0.005, `期望样本标准差 ~2.138，实际 ${spcStd.sigma}`);

    // G-UI renderChart 输出 7 点同侧偏移预警（不误报为超限）
    const el = makeMockElement();
    assert.equal(
      sdk.renderChart(el, {
        chartType: 'spc_control',
        title: '7点偏移测试',
        xKey: 'seq',
        series: [{ dataKey: 'val', name: '尺寸' }],
        thresholds: { target: 10, lcl: 0, ucl: 20 },
        data: runSamples,
      }),
      true
    );
    assert.ok(el.innerHTML.includes('超限点数 0'));
    assert.ok(el.innerHTML.includes('连续 7 点同侧偏移预警 (7点)'));
  });

  it('缺失值/null/空串不静默转为 0，准确统计 excludedCount 与 insufficient_data 边界', () => {
    assert.equal(toFiniteNumber(null), null);
    assert.equal(toFiniteNumber(''), null);
    assert.equal(toFiniteNumber('N/A'), null);
    assert.equal(toFiniteNumber('0'), 0);
    assert.equal(toFiniteNumber(0), 0);

    const rows = [
      { seq: 'S1', val: 10 },
      { seq: 'S2', val: null },
      { seq: 'S3', val: '' },
      { seq: 'S4', val: 'NaN' },
      { seq: 'S5', val: 12 },
    ];
    const spc = analyzeSpcSeries(rows, 'seq', 'val');
    assert.equal(spc.totalCount, 5);
    assert.equal(spc.validCount, 2);
    assert.equal(spc.excludedCount, 3);
    assert.equal(spc.mean, 11);

    const single = analyzeSpcSeries([{ seq: 'S1', val: 10 }, { seq: 'S2', val: null }], 'seq', 'val');
    assert.equal(single.status, 'insufficient_data');
    assert.equal(single.validCount, 1);
    assert.equal(single.excludedCount, 1);

    const empty = analyzeSpcSeries([{ seq: 'S1', val: null }], 'seq', 'val');
    assert.equal(empty.status, 'empty');
  });

  it('Histogram 只认规格限 lsl/usl（只传控制限 = 没有规格限），并支持单边规格与预分箱态', () => {
    const raw = [9.9, 10.0, 10.1, 9.95, 10.05, 10.0, 9.98, 10.02, 10.04, 9.96].map((v, i) => ({ id: `${i}`, v }));

    const twoSided = buildHistogramAnalysis(raw, 'id', 'v', '尺寸', { lsl: 9.5, usl: 10.5 });
    assert.equal(twoSided.limitSource, 'explicit_spec');
    assert.equal(twoSided.lsl, 9.5);
    assert.equal(twoSided.usl, 10.5);
    assert.ok(twoSided.cp !== undefined && twoSided.cpk !== undefined);

    // 仅传控制限 lcl/ucl：控制限不是规格限，按没有规格限处理（不算 Cp / Cpk）
    const controlOnly = buildHistogramAnalysis(raw, 'id', 'v', '尺寸', { lcl: 9.5, ucl: 10.5 });
    assert.equal(controlOnly.limitSource, 'none');
    assert.equal(controlOnly.lsl, undefined);
    assert.equal(controlOnly.usl, undefined);
    assert.equal(controlOnly.cp, undefined);
    assert.equal(controlOnly.cpk, undefined);

    // 单边上限仅算 Cpk，不输出双边 Cp
    const upperOnly = buildHistogramAnalysis(raw, 'id', 'v', '尺寸', { usl: 10.5 });
    assert.equal(upperOnly.cp, undefined);
    assert.ok(upperOnly.cpk !== undefined && upperOnly.cpk > 0);
    assert.equal(upperOnly.limitSource, 'explicit_spec');

    // 预分箱明确标 unavailable_pre_binned
    const pre = buildHistogramAnalysis(
      [{ range: '0~10', cnt: 12 }, { range: '10~20', cnt: 18 }],
      'range',
      'cnt',
      '频数',
      { lsl: 0, usl: 20 }
    );
    assert.equal(pre.isPreBinned, true);
    assert.equal(pre.capabilityStatus, 'unavailable_pre_binned');
    assert.equal(pre.cpk, undefined);
  });

  it('超过 200 行时先全量计算冻结统计快照再对展示行保异常下采样（服务端与内联解析一致）', () => {
    const raw260 = Array.from({ length: 260 }, (_, idx) => ({
      seq: `S${idx + 1}`,
      val: idx === 245 ? 19.5 : 10 + ((idx % 5) - 2) * 0.1,
    }));

    const fullSpc = analyzeSpcSeries(raw260, 'seq', 'val', { target: 10, lcl: 9, ucl: 11 });
    assert.equal(fullSpc.validCount, 260);
    assert.equal(fullSpc.outOfControlCount, 1);

    // 服务端 normalizeA2UIComponents 验证
    const normalized = normalizeA2UIComponents(
      [
        {
          id: 'spc_long',
          kind: 'chart',
          chartType: 'spc_control',
          title: '全量SPC监控',
          xKey: 'seq',
          series: [{ dataKey: 'val', name: '直径' }],
          thresholds: { target: 10, lcl: 9, ucl: 11 },
          data: raw260,
        },
      ],
      [],
      []
    );
    assert.equal(normalized.length, 1);
    const comp = normalized[0];
    assert.equal(comp.kind, 'chart');
    if (comp.kind === 'chart') {
      assert.ok(comp.data.length <= 200, `展示点数应被限制在 <=200，实际 ${comp.data.length}`);
      assert.ok(comp.data.some((r) => r.seq === 'S246' && r.val === 19.5), '保异常下采样必须保留第246条超限点');
      assert.equal(comp.meta?.totalRows, 260);
      assert.equal(comp.meta?.truncatedForDisplay, true);
      assert.equal(comp.analysis?.spc?.sigma, fullSpc.sigma);
      assert.equal(comp.analysis?.spc?.mean, fullSpc.mean);
      assert.equal(comp.analysis?.spc?.outOfControlCount, 1);
    }

    // 保异常下采样直调验证
    const dsRows = downsampleSpcDataForDisplay(raw260, 'seq', 'val', fullSpc, 60);
    assert.ok(dsRows.length <= 60);
    assert.ok(dsRows.some((r) => r.seq === 'S246'), '60 点预算内同样必须保留离群异常点');

    // 前端内联 JSON 代码块 (A2UIRichMessageBody) 验证：260 行内联 ```chart 同样先算全量再展示抽样
    const inlineJson = JSON.stringify({
      chartType: 'spc_control',
      title: '内联全量SPC',
      xKey: 'seq',
      series: [{ dataKey: 'val', name: '直径' }],
      thresholds: { target: 10, lcl: 9, ucl: 11 },
      data: raw260,
    });
    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, { content: `\`\`\`chart\n${inlineJson}\n\`\`\`` })
    );
    assert.ok(html.includes('内联全量SPC'));
    assert.ok(html.includes('超限异常 1 点'), '内联渲染头部应反映全量超限点数 1');
    assert.ok(html.includes('260'), '应显示总分析样本数 260');
  });

  it('normalizeA2UIComponents 保留 null 与语义预设元字段，不将 null 强转为 0', () => {
    const normalized = normalizeA2UIComponents(
      [
        {
          id: 'pa_norm',
          kind: 'chart',
          preset: 'production_attainment',
          title: '计划达成',
          xKey: 'bucket',
          series: [
            { dataKey: 'plan', name: '计划' },
            { dataKey: 'actual', name: '实际' },
          ],
          data: [
            { bucket: 'B1', plan: 100, actual: 0, shift: '早班', plan_version: 'V1' },
            { bucket: 'B2', plan: 100, actual: null, shift: '晚班', plan_version: 'V2' },
          ],
        },
      ],
      [],
      []
    );
    const c = normalized[0];
    assert.equal(c.kind, 'chart');
    if (c.kind === 'chart') {
      assert.equal(c.data[0].actual, 0);
      assert.equal(c.data[1].actual, null);
      assert.equal(c.data[0].shift, '早班');
      assert.equal(c.data[1].plan_version, 'V2');
      assert.equal(c.analysis?.preset?.preset, 'production_attainment');
    }
  });
});

describe('Issue #102：五类制造运营分析预设语义、异常边界与两端同构', () => {
  it('1) energy_flow：区分未平衡量与损耗，支持混合单位与缺失表计告警，两端结果一致', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      preset: 'energy_flow' as const,
      title: '车间电能流向',
      xKey: 'source',
      labelKey: 'target',
      series: [{ dataKey: 'kwh', name: '电量' }],
      meta: { totalInput: 100, energyType: '电力', energyBasis: 'kWh', coverage: '总进线+2分表' },
      data: [
        { source: '总表', target: '冲压线', kwh: 50, unit: 'kWh', missing_meter: true },
        { source: '总表', target: '焊装线', kwh: 30, unit: 'm3', estimated: true },
      ],
    };

    const ef = analyzeEnergyFlow(spec.data, spec.xKey, spec.labelKey, spec.series, undefined, spec.meta);
    const vmEf = sdk.__stats.analyzeEnergyFlow(spec.data, spec.xKey, spec.labelKey, spec.series, undefined, spec.meta);
    assert.deepEqual(ef.unbalancedResidual, vmEf.unbalancedResidual);
    assert.equal(ef.totalInput, 100);
    assert.equal(ef.allocatedOutput, 80);
    assert.equal(ef.unbalancedResidual, 20);
    assert.equal(ef.unbalancedPct, 20);
    assert.equal(ef.explicitLoss, 0);
    assert.equal(ef.mixedUnits, true);
    assert.ok(ef.notes.some((n) => n.includes('多种能量单位')));
    assert.ok(ef.notes.some((n) => n.includes('未平衡量')));

    // 验证会话渲染与 G-UI 沙箱都不把未平衡量标为“损耗”
    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, { content: `\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`` })
    );
    assert.ok(html.includes('未平衡量'));
    assert.ok(!html.includes('电表损耗 20'));

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('未平衡量 20'));
    assert.ok(el.innerHTML.includes('(20%)'));
  });

  it('2) production_attainment：cumActual 在最近观测桶截断，区分确认 0 与 null，plan=0 标不可用', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      chartType: 'production_attainment',
      title: '日达成进度',
      xKey: 'bucket',
      series: [
        { dataKey: 'plan', name: '计划' },
        { dataKey: 'actual', name: '实际' },
      ],
      meta: { asOf: '2026-12-14 14:00', timezone: 'Asia/Shanghai', unit: '件' },
      data: [
        { bucket: 'D1', plan: 100, actual: 80, shift: '早班', plan_version: 'V1' },
        { bucket: 'D2', plan: 0, actual: 0, shift: '晚班', plan_version: 'V2' },
        { bucket: 'D3', plan: 100, actual: null },
      ],
    };

    const resolved = resolveA2UIChartSpec(spec);
    assert.equal(resolved.preset, 'production_attainment');
    assert.equal(resolved.chartType, 'combo');

    const pa = analyzeProductionAttainment(spec.data, spec.xKey, spec.series, undefined, spec.meta);
    const vmPa = sdk.__stats.analyzeProductionAttainment(spec.data, spec.xKey, spec.series, undefined, spec.meta);
    assert.equal(pa.observedActualTotal, 80);
    assert.equal(pa.observedPlanTotal, 100);
    assert.equal(pa.fullWindowPlanTotal, 200);
    assert.equal(pa.variance, -20);
    assert.equal(pa.attainmentPct, 80);
    assert.equal(pa.confirmedZeroCount, 1);
    assert.equal(pa.unreportedCount, 1);
    assert.equal(pa.planZeroUnavailable, false);
    assert.equal(pa.points[0].cumActual, 80);
    assert.equal(pa.points[1].attainmentPct, null);
    assert.equal(pa.points[2].cumActual, null);
    assert.equal(pa.points[2].cumPlan, 200);
    assert.equal(pa.points[2].isAfterCutoff, true);
    assert.deepEqual(pa.attainmentPct, vmPa.attainmentPct);

    // 当观测窗口内总计划为 0 时，整体达成率明确标为不可用
    const zeroPlanPa = analyzeProductionAttainment(
      [{ bucket: 'D1', plan: 0, actual: 12 }],
      'bucket',
      spec.series,
      undefined,
      spec.meta
    );
    assert.equal(zeroPlanPa.planZeroUnavailable, true);
    assert.equal(zeroPlanPa.attainmentPct, null);

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('80%'));
    assert.ok(el.innerHTML.includes('累计偏差 -20件'));
  });

  it('3) resource_load：7h vs 6h 同轴显示超载与 116.7%，capacity=null 时隐藏利用率', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      preset: 'resource_load' as const,
      title: 'CNC 负荷与可用产能',
      xKey: 'machine',
      series: [
        { dataKey: 'run_h', name: '加工' },
        { dataKey: 'setup_h', name: '换型' },
        { dataKey: 'capacity', name: '可用产能' },
      ],
      meta: { capacityKey: 'capacity', unit: 'h' },
      data: [
        { machine: 'CNC-1', run_h: 5.5, setup_h: 1.5, capacity: 6 },
        { machine: 'CNC-2', run_h: 4.0, setup_h: 1.0, capacity: null },
        { machine: 'CNC-3', run_h: 0, setup_h: 0, capacity: 0, planned_downtime: true },
      ],
    };

    const rl = analyzeResourceLoad(spec.data, spec.xKey, spec.series, undefined, spec.meta);
    const vmRl = sdk.__stats.analyzeResourceLoad(spec.data, spec.xKey, spec.series, undefined, spec.meta);
    assert.equal(rl.buckets[0].load, 7);
    assert.equal(rl.buckets[0].capacity, 6);
    assert.equal(rl.buckets[0].overload, 1);
    assert.equal(rl.buckets[0].utilizationPct, 116.7);
    assert.equal(rl.buckets[0].status, 'overloaded');
    assert.equal(rl.buckets[1].utilizationPct, null);
    assert.equal(rl.buckets[1].status, 'missing_capacity');
    assert.equal(rl.buckets[2].status, 'planned_downtime');
    assert.equal(rl.yMax, vmRl.yMax);

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('116.7%'));
    assert.ok(el.innerHTML.includes('超载 1h'));
    assert.ok(el.innerHTML.includes('可用产能 (h, 同左轴)'));
  });

  it('4) state_timeline：单设备单轨状态轴、空档补未知、as_of 封口、重叠仲裁与时间窗裁剪', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      preset: 'state_timeline' as const,
      title: '注塑机状态轴',
      xKey: 'equipment',
      labelKey: 'state',
      series: [
        { dataKey: 'start', name: '开始' },
        { dataKey: 'end', name: '结束' },
      ],
      meta: { windowStart: '08:00', windowEnd: '12:00', asOf: '11:30' },
      data: [
        // 越过左边界应被裁剪至 08:00
        { equipment: 'M1', state: '运行', start: '07:30', end: '09:30' },
        // 与运行重叠的故障应按优先级胜出覆盖 [09:00, 09:30]
        { equipment: 'M1', state: '故障停机', start: '09:00', end: '09:30' },
        // [09:30, 10:30] 空白应补「未知」
        // 未闭合区间应按 asOf=11:30 封口
        { equipment: 'M1', state: '计划停机', start: '10:30', end: null },
      ],
    };

    const tl = buildStateTimeline(spec.data, spec.xKey, spec.labelKey, spec.series, undefined, spec.meta);
    const vmTl = sdk.__stats.buildStateTimeline(spec.data, spec.xKey, spec.labelKey, spec.series, undefined, spec.meta);
    assert.equal(tl.tracks.length, 1);
    assert.equal(tl.tracks[0].segments.length, vmTl.tracks[0].segments.length);
    assert.equal(tl.overlapResolvedCount >= 1, true);
    assert.equal(tl.openIntervalsClosedCount, 1);

    const segStates = tl.tracks[0].segments.map((s) => s.state);
    assert.deepEqual(segStates, ['运行', '故障停机', '未知', '计划停机', '截至后未知']);
    assert.equal(tl.tracks[0].segments[0].startDisplay, '08:00');
    assert.equal(tl.tracks[0].segments[3].endDisplay, '11:30');
    assert.equal(tl.tracks[0].segments[3].category, 'planned_downtime');

    // SSR 与 G-UI 均包含设备单轨与 as_of 线
    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, { content: `\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`` })
    );
    assert.ok(html.includes('as_of 11:30'));
    assert.ok(html.includes('未知'));

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('as_of 11:30'));
  });

  it('5) correlation_matrix：Pearson r (+1 / -1 / 不可用)、固定 [-1, +1] 对称色阶与因果提示', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      chartType: 'correlation_matrix',
      title: '参数相关性矩阵',
      series: [
        { dataKey: 'a', name: '温度' },
        { dataKey: 'b', name: '正比' },
        { dataKey: 'c', name: '反比' },
        { dataKey: 'constCol', name: '恒定值' },
        { dataKey: 'fewCol', name: '样本少' },
      ],
      data: [
        { a: 1, b: 2, c: 10, constCol: 5, fewCol: 1 },
        { a: 2, b: 4, c: 8, constCol: 5, fewCol: 2 },
        { a: 3, b: 6, c: 6, constCol: 5, fewCol: null },
        { a: 4, b: 8, c: 4, constCol: 5, fewCol: null },
      ],
    };

    const cm = buildCorrelationMatrix(spec.data, '', undefined, spec.series);
    const vmCm = sdk.__stats.buildCorrelationMatrix(spec.data, '', undefined, spec.series);
    assert.equal(cm.cells[0][1], 1);
    assert.equal(cm.cells[0][2], -1);
    assert.equal(cm.cells[0][3], null);
    assert.equal(cm.statuses[0][3], 'zero_variance');
    assert.equal(cm.cells[0][4], null);
    assert.equal(cm.statuses[0][4], 'insufficient_pairs');
    assert.equal(cm.min, -1);
    assert.equal(cm.max, 1);
    assert.ok(cm.notes.some((n) => n.includes('不代表因果')));
    assert.deepEqual(JSON.parse(JSON.stringify(cm.cells)), JSON.parse(JSON.stringify(vmCm.cells)));

    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, { content: `\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`` })
    );
    assert.ok(html.includes('n=4'));
    assert.ok(html.includes('不可用'));
    assert.ok(html.includes('[-1, +1]'));

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('不可用'));
    assert.ok(el.innerHTML.includes('n=4'));
  });

  it('未知 preset 在服务端、SSR 会话渲染与 G-UI 沙箱均显式发出警告并降级渲染', () => {
    const sdk = bootSandboxSdk();
    const spec = {
      preset: 'future_magic_preset' as any,
      chartType: 'bar' as const,
      title: '未知预设降级检查',
      xKey: 'k',
      series: [{ dataKey: 'v', name: '值' }],
      data: [{ k: 'A', v: 12 }],
    };

    const resolved = resolveA2UIChartSpec(spec);
    assert.equal(resolved.presetStatus, 'unknown_preset');
    assert.ok(resolved.presetWarning && resolved.presetWarning.includes('future_magic_preset'));

    const html = renderToStaticMarkup(
      React.createElement(A2UIRichMessageBody, { content: `\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`` })
    );
    assert.ok(html.includes('future_magic_preset'));
    assert.ok(html.includes('降级'));

    const el = makeMockElement();
    assert.equal(sdk.renderChart(el, spec), true);
    assert.ok(el.innerHTML.includes('apw-warn-banner'));
    assert.ok(el.innerHTML.includes('future_magic_preset'));
  });

  it('buildChartAnalysisSnapshot 与服务端/前端契约一致输出 methodVersion', () => {
    const snap = buildChartAnalysisSnapshot({
      chartType: 'spc_control',
      xKey: 'id',
      series: [{ dataKey: 'v', name: '直径' }],
      thresholds: { target: 10, lcl: 9, ucl: 11 },
      data: [{ id: '1', v: 10 }, { id: '2', v: 10.2 }, { id: '3', v: 9.8 }],
    });
    assert.ok(snap?.methodVersion);
    assert.equal(snap?.spc?.validCount, 3);
  });
});
