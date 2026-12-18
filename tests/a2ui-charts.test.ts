import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeQuadrantData,
  analyzeSpcSeries,
  buildAndonTiles,
  buildBoxplotGroups,
  buildDumbbellRows,
  buildGanttBars,
  buildGaugeItems,
  buildHeatmapMatrix,
  buildHistogramAnalysis,
  buildParetoRows,
  buildSankeyGraph,
  buildTornadoRows,
  buildTreemapNodes,
  buildVsmAnalysis,
  buildWaterfallRows,
  buildYamazumiData,
  isGanttTimeString,
  normalizeA2UIChartType,
  parseA2UIChartThresholds,
} from '../src/shared/a2uiCharts.ts';

describe('A2UI 制造运营图表计算与归一化', () => {
  it('normalizeA2UIChartType 支持全部 16 类制造/精益图表及常见别名', () => {
    assert.equal(normalizeA2UIChartType('pareto'), 'pareto');
    assert.equal(normalizeA2UIChartType('80_20'), 'pareto');
    assert.equal(normalizeA2UIChartType('waterfall'), 'waterfall');
    assert.equal(normalizeA2UIChartType('oee_waterfall'), 'waterfall');
    assert.equal(normalizeA2UIChartType('spc_control'), 'spc_control');
    assert.equal(normalizeA2UIChartType('xbar'), 'spc_control');
    assert.equal(normalizeA2UIChartType('heatmap'), 'heatmap');
    assert.equal(normalizeA2UIChartType('matrix'), 'heatmap');
    assert.equal(normalizeA2UIChartType('gauge'), 'gauge');
    assert.equal(normalizeA2UIChartType('bullet'), 'gauge');
    assert.equal(normalizeA2UIChartType('yamazumi'), 'yamazumi');
    assert.equal(normalizeA2UIChartType('line_balance'), 'yamazumi');
    assert.equal(normalizeA2UIChartType('takt'), 'yamazumi');
    assert.equal(normalizeA2UIChartType('histogram'), 'histogram');
    assert.equal(normalizeA2UIChartType('cpk'), 'histogram');
    assert.equal(normalizeA2UIChartType('dumbbell'), 'dumbbell');
    assert.equal(normalizeA2UIChartType('before_after'), 'dumbbell');
    assert.equal(normalizeA2UIChartType('kaizen'), 'dumbbell');
    assert.equal(normalizeA2UIChartType('boxplot'), 'boxplot');
    assert.equal(normalizeA2UIChartType('whisker'), 'boxplot');
    assert.equal(normalizeA2UIChartType('quadrant'), 'quadrant');
    assert.equal(normalizeA2UIChartType('2x2'), 'quadrant');
    assert.equal(normalizeA2UIChartType('gantt'), 'gantt');
    assert.equal(normalizeA2UIChartType('schedule'), 'gantt');
    assert.equal(normalizeA2UIChartType('treemap'), 'treemap');
    assert.equal(normalizeA2UIChartType('hierarchy'), 'treemap');
    assert.equal(normalizeA2UIChartType('tornado'), 'tornado');
    assert.equal(normalizeA2UIChartType('sensitivity'), 'tornado');
    assert.equal(normalizeA2UIChartType('vsm'), 'vsm');
    assert.equal(normalizeA2UIChartType('value_stream'), 'vsm');
    assert.equal(normalizeA2UIChartType('andon'), 'andon');
    assert.equal(normalizeA2UIChartType('status_grid'), 'andon');
    assert.equal(normalizeA2UIChartType('sankey'), 'sankey');
    assert.equal(normalizeA2UIChartType('material_flow'), 'sankey');
    assert.equal(normalizeA2UIChartType('unknown_chart'), 'bar');
  });

  it('parseA2UIChartThresholds 规整数值字符串、xTarget/yTarget 与百分号并忽略空对象', () => {
    assert.equal(parseA2UIChartThresholds(null), undefined);
    assert.equal(parseA2UIChartThresholds({}), undefined);
    assert.deepEqual(
      parseA2UIChartThresholds({
        target: '85%',
        xTarget: '12.5',
        yTarget: 80,
        ucl: 98.5,
        lcl: '70',
        unit: '%',
      }),
      { target: 85, xTarget: 12.5, yTarget: 80, ucl: 98.5, lcl: 70, unit: '%' }
    );
  });

  it('buildParetoRows 降序排列并计算累计百分比', () => {
    const rows = buildParetoRows(
      [
        { reason: '换型调试', minutes: 40 },
        { reason: '设备故障', minutes: 120 },
        { reason: '缺料等待', minutes: 30 },
        { reason: '点检校准', minutes: 10 },
      ],
      'reason',
      'minutes'
    );
    assert.deepEqual(
      rows.map((r) => r.label),
      ['设备故障', '换型调试', '缺料等待', '点检校准']
    );
    assert.equal(rows[0].sharePct, 60);
    assert.equal(rows[0].cumPct, 60);
    assert.equal(rows[1].cumPct, 80);
    assert.equal(rows[3].cumPct, 100);
  });

  it('buildWaterfallRows 正确拆解 OEE 损耗阶梯与末尾净汇总柱', () => {
    const { rows, netTotal } = buildWaterfallRows(
      [
        { stage: '理论负荷', mins: 480 },
        { stage: '计划停机', mins: -40 },
        { stage: '故障换型', mins: -55 },
        { stage: '净有效产出', mins: 385 },
      ],
      'stage',
      'mins'
    );
    assert.equal(netTotal, 385);
    assert.equal(rows[0].kind, 'start');
    assert.equal(rows[0].base, 0);
    assert.equal(rows[0].magnitude, 480);

    assert.equal(rows[1].kind, 'negative');
    assert.equal(rows[1].base, 440);
    assert.equal(rows[1].magnitude, 40);

    assert.equal(rows[2].kind, 'negative');
    assert.equal(rows[2].base, 385);
    assert.equal(rows[2].magnitude, 55);

    assert.equal(rows[3].kind, 'total');
    assert.equal(rows[3].base, 0);
    assert.equal(rows[3].magnitude, 385);
  });

  it('analyzeSpcSeries 自动计算控制限并检出超限点与连续 7 点同侧偏移', () => {
    const samples = [
      { seq: 'S1', val: 10.2 },
      { seq: 'S2', val: 10.3 },
      { seq: 'S3', val: 10.1 },
      { seq: 'S4', val: 10.2 },
      { seq: 'S5', val: 10.4 },
      { seq: 'S6', val: 10.2 },
      { seq: 'S7', val: 10.3 },
      { seq: 'S8', val: 10.1 },
      { seq: 'S9', val: 12.8 },
    ];
    const res = analyzeSpcSeries(samples, 'seq', 'val', {
      target: 10,
      ucl: 11,
      lcl: 9,
    });
    assert.equal(res.cl, 10);
    assert.equal(res.ucl, 11);
    assert.equal(res.lcl, 9);
    assert.equal(res.outOfControlCount, 1);
    assert.equal(res.points[8].outOfControl, true);
    assert.equal(res.runRule7Count, 9);
    assert.equal(res.points[0].runRule7, true);
    assert.equal(res.points[7].runRule7, true);
    assert.equal(res.points[8].runRule7, true);
  });

  it('buildHeatmapMatrix 同时支持长表维度交叉与宽透视表', () => {
    const longMatrix = buildHeatmapMatrix(
      [
        { shift: '早班', line: 'A线', rate: 1.2 },
        { shift: '晚班', line: 'A线', rate: 2.8 },
        { shift: '早班', line: 'B线', rate: 0.9 },
      ],
      'shift',
      'line',
      [{ dataKey: 'rate', name: '不良率' }]
    );
    assert.deepEqual(longMatrix.rowLabels, ['A线', 'B线']);
    assert.deepEqual(longMatrix.colLabels, ['早班', '晚班']);
    assert.equal(longMatrix.cells[0][1], 2.8);
    assert.equal(longMatrix.cells[1][1], null);

    const wideMatrix = buildHeatmapMatrix(
      [
        { line: 'A线', 早班: 98.1, 晚班: 95.4 },
        { line: 'B线', 早班: 96.0, 晚班: 97.2 },
      ],
      'line',
      undefined,
      [
        { dataKey: '早班', name: '早班' },
        { dataKey: '晚班', name: '晚班' },
      ]
    );
    assert.deepEqual(wideMatrix.rowLabels, ['A线', 'B线']);
    assert.deepEqual(wideMatrix.colLabels, ['早班', '晚班']);
    assert.equal(wideMatrix.min, 95.4);
    assert.equal(wideMatrix.max, 98.1);
  });

  it('buildGaugeItems 支持单仪表盘与多产线子弹对比状态判定', () => {
    const items = buildGaugeItems(
      [
        { line: '冲压1线', oee: 88, target: 85 },
        { line: '冲压2线', oee: 78, target: 85 },
        { line: '冲压3线', oee: 65, target: 85 },
      ],
      'line',
      undefined,
      [
        { dataKey: 'oee', name: 'OEE' },
        { dataKey: 'target', name: '目标' },
      ],
      { min: 0, max: 100, unit: '%' }
    );
    assert.equal(items.length, 3);
    assert.equal(items[0].status, 'good');
    assert.equal(items[1].status, 'warn');
    assert.equal(items[2].status, 'critical');
    assert.equal(items[0].targetPct, 85);
  });

  it('buildYamazumiData 汇总工位作业时间并计算线平衡率与瓶颈工位', () => {
    const res = buildYamazumiData(
      [
        { station: 'OP10', va: 20, nva: 5 },
        { station: 'OP20', va: 35, nva: 15 },
        { station: 'OP30', va: 25, nva: 0 },
      ],
      'station',
      [
        { dataKey: 'va', name: '增值' },
        { dataKey: 'nva', name: '非增值' },
      ],
      { target: 40, unit: 's' }
    );
    assert.equal(res.bottleneckStation, 'OP20');
    assert.equal(res.bottleneckValue, 50);
    assert.equal(res.overTaktCount, 1);
    assert.equal(res.taktTime, 40);
    assert.equal(res.lineBalanceRate, 66.7);
  });

  it('buildHistogramAnalysis 同时支持原始观测值分箱算 Cp/Cpk 与已分箱频数表', () => {
    const rawValues = [
      9.8, 9.9, 10.0, 10.0, 10.1, 10.2, 9.95, 10.05, 10.0, 10.1,
      9.85, 10.15, 10.0, 10.02, 9.98, 10.03,
    ].map((val, idx) => ({ id: `S${idx + 1}`, val }));
    // 规格限用 lsl / usl；lcl / ucl 是控制图的控制限，不会被当作规格限
    const rawHist = buildHistogramAnalysis(rawValues, 'id', 'val', '尺寸', {
      lsl: 9.5,
      usl: 10.5,
      target: 10.0,
    });
    assert.equal(rawHist.isPreBinned, false);
    assert.equal(rawHist.sampleCount, 16);
    assert.ok(rawHist.bins.length >= 5);
    assert.ok(rawHist.cp !== undefined && rawHist.cp > 1);
    assert.ok(rawHist.cpk !== undefined && rawHist.cpk > 1);

    const preBinned = buildHistogramAnalysis(
      [
        { range: '0~10', count: 12 },
        { range: '10~20', count: 28 },
        { range: '20~30', count: 9 },
      ],
      'range',
      'count',
      '频数'
    );
    assert.equal(preBinned.isPreBinned, true);
    assert.equal(preBinned.sampleCount, 49);
    assert.equal(preBinned.bins[1].count, 28);
  });

  it('buildDumbbellRows 计算改善前后差值并支持目标值兜底', () => {
    const twoSeries = buildDumbbellRows(
      [
        { line: '注塑1线', before: 45, after: 27 },
        { line: '注塑2线', before: 30, after: 30 },
      ],
      'line',
      [
        { dataKey: 'before', name: '改善前' },
        { dataKey: 'after', name: '改善后' },
      ],
      { unit: 'min' }
    );
    assert.equal(twoSeries.beforeName, '改善前');
    assert.equal(twoSeries.afterName, '改善后');
    assert.equal(twoSeries.rows[0].delta, -18);
    assert.equal(twoSeries.rows[0].deltaPct, -40);
    assert.equal(twoSeries.rows[1].delta, 0);

    const vsTarget = buildDumbbellRows(
      [{ line: '总装A', actual: 80 }],
      'line',
      [{ dataKey: 'actual', name: '当前' }],
      { target: 90 }
    );
    assert.equal(vsTarget.afterName, '目标值');
    assert.equal(vsTarget.rows[0].delta, 10);
  });

  it('buildBoxplotGroups 支持预聚合五数与按组原始明细（含离群点检出）', () => {
    const rawGrouped = buildBoxplotGroups(
      [
        { machine: 'M1', ct: 10 },
        { machine: 'M1', ct: 11 },
        { machine: 'M1', ct: 12 },
        { machine: 'M1', ct: 12 },
        { machine: 'M1', ct: 13 },
        { machine: 'M1', ct: 30 },
      ],
      'machine',
      [{ dataKey: 'ct', name: '节拍' }]
    );
    assert.equal(rawGrouped.groups.length, 1);
    assert.equal(rawGrouped.groups[0].count, 6);
    assert.deepEqual(rawGrouped.groups[0].outliers, [30]);
    assert.equal(rawGrouped.groups[0].whiskerHigh, 13);

    const preAgg = buildBoxplotGroups(
      [{ machine: 'M2', min: 8, q1: 10, median: 12, q3: 14, max: 18 }],
      'machine',
      [{ dataKey: 'median', name: '中位数' }]
    );
    assert.equal(preAgg.groups[0].q1, 10);
    assert.equal(preAgg.groups[0].median, 12);
    assert.equal(preAgg.groups[0].q3, 14);
  });

  it('analyzeQuadrantData 按均值或显式 xTarget/yTarget 划分四象限并统计点数', () => {
    const res = analyzeQuadrantData(
      [
        { item: 'P1', cost: 80, impact: 90 },
        { item: 'P2', cost: 20, impact: 85 },
        { item: 'P3', cost: 30, impact: 40 },
        { item: 'P4', cost: 70, impact: 30 },
      ],
      'cost',
      'impact',
      'item',
      { xTarget: 50, yTarget: 60 }
    );
    assert.equal(res.xMid, 50);
    assert.equal(res.yMid, 60);
    assert.equal(res.points[0].quadrant, 'q1');
    assert.equal(res.points[1].quadrant, 'q2');
    assert.equal(res.points[2].quadrant, 'q3');
    assert.equal(res.points[3].quadrant, 'q4');
    assert.deepEqual(res.counts, { q1: 1, q2: 1, q3: 1, q4: 1 });
  });

  it('buildGanttBars 支持 HH:mm 起止时刻、起点+时长与数值时间轴计算', () => {
    assert.equal(isGanttTimeString('08:30'), true);
    assert.equal(isGanttTimeString('2026-12-13 08:00'), true);
    assert.equal(isGanttTimeString('WO-101'), false);

    const timeRes = buildGanttBars(
      [
        { order: 'WO-1', status: '运行', start: '08:00', end: '10:00' },
        { order: 'WO-2', status: '换型', start: '10:00', end: '12:00' },
      ],
      'order',
      'status',
      [
        { dataKey: 'start', name: '开始' },
        { dataKey: 'end', name: '结束' },
      ]
    );
    assert.equal(timeRes.mode, 'time');
    assert.equal(timeRes.minDisplay, '08:00');
    assert.equal(timeRes.maxDisplay, '12:00');
    assert.equal(timeRes.bars[0].startPct, 0);
    assert.equal(timeRes.bars[0].widthPct, 50);
    assert.equal(timeRes.bars[1].startPct, 50);

    const durRes = buildGanttBars(
      [{ task: 'T1', start: '09:00', duration: 90 }],
      'task',
      undefined,
      [
        { dataKey: 'start', name: '开始' },
        { dataKey: 'duration', name: '耗时分钟' },
      ]
    );
    assert.equal(durRes.bars[0].endDisplay, '10:30');
    assert.equal(durRes.bars[0].durationDisplay, '1.5h');
  });

  it('buildTreemapNodes 支持扁平占比与二级分组层级结构', () => {
    const grouped = buildTreemapNodes(
      [
        { dept: '冲压', part: '门板', wip: 50 },
        { dept: '冲压', part: '侧围', wip: 30 },
        { dept: '焊装', part: '白车身', wip: 20 },
      ],
      'part',
      'dept',
      'wip'
    );
    assert.equal(grouped.grouped, true);
    assert.equal(grouped.total, 100);
    assert.equal(grouped.topLabel, '门板');
    assert.equal(grouped.topSharePct, 50);
    assert.equal(grouped.nodes.length, 2);
    assert.equal(grouped.nodes[0].name, '冲压');
    assert.equal(grouped.nodes[0].children?.length, 2);
  });

  it('buildTornadoRows 按波动幅度降序排列并计算双向基线占比', () => {
    const res = buildTornadoRows(
      [
        { factor: '能耗单价', low: -5, high: 8 },
        { factor: '停机率', low: -25, high: 15 },
      ],
      'factor',
      [
        { dataKey: 'low', name: '悲观' },
        { dataKey: 'high', name: '乐观' },
      ],
      { target: 0, unit: '%' }
    );
    assert.equal(res.rows[0].label, '停机率');
    assert.equal(res.rows[0].swing, 40);
    assert.equal(res.rows[1].label, '能耗单价');
    assert.ok(res.rows[0].leftWidthPct > 0);
    assert.ok(res.rows[0].rightWidthPct > 0);
  });

  it('buildVsmAnalysis 计算总前置时间、VA/NVA、PCE 与等待瓶颈', () => {
    const res = buildVsmAnalysis(
      [
        { step: '裁剪', va: 10, nva: 30, wip: 40 },
        { step: '焊接', va: 20, nva: 80, wip: 120 },
        { step: '总装', va: 30, nva: 30, wip: 15 },
      ],
      'step',
      undefined,
      [
        { dataKey: 'va', name: 'VA' },
        { dataKey: 'nva', name: 'NVA' },
        { dataKey: 'wip', name: 'WIP' },
      ],
      { unit: '分' }
    );
    assert.equal(res.totalVa, 60);
    assert.equal(res.totalNva, 140);
    assert.equal(res.totalLeadTime, 200);
    assert.equal(res.totalWip, 175);
    assert.equal(res.pcePct, 30);
    assert.equal(res.bottleneckStep, '焊接');
  });

  it('buildAndonTiles 同时支持状态文本归类与阈值自动判定', () => {
    const res = buildAndonTiles(
      [
        { machine: 'CNC-01', state: '正常运行', oee: 91 },
        { machine: 'CNC-02', state: '换型调试', oee: 76 },
        { machine: 'CNC-03', state: '故障停机', oee: 40 },
        { machine: 'CNC-04', state: '计划待机', oee: 0 },
      ],
      'machine',
      'state',
      [{ dataKey: 'oee', name: 'OEE' }],
      { unit: '%' }
    );
    assert.deepEqual(res.counts, { good: 1, warn: 1, critical: 1, idle: 1 });
    assert.equal(res.tiles[2].status, 'critical');

    const numericFallback = buildAndonTiles(
      [
        { line: 'L1', oee: 88 },
        { line: 'L2', oee: 79 },
        { line: 'L3', oee: 60 },
      ],
      'line',
      undefined,
      [{ dataKey: 'oee', name: 'OEE' }],
      { target: 85 }
    );
    assert.deepEqual(numericFallback.counts, { good: 1, warn: 1, critical: 1, idle: 0 });
  });

  it('buildSankeyGraph 基于平铺边表完成拓扑分层与流量比例计算', () => {
    const graph = buildSankeyGraph(
      [
        { source: '原料投入', target: '冲压良品', qty: 900 },
        { source: '原料投入', target: '冲压报废', qty: 100 },
        { source: '冲压良品', target: '终检入库', qty: 870 },
        { source: '冲压良品', target: '返工区', qty: 30 },
      ],
      'source',
      'target',
      'qty'
    );
    assert.equal(graph.layerCount, 3);
    assert.equal(graph.totalFlow, 1000);
    assert.equal(graph.nodes.length, 5);
    assert.equal(graph.links.length, 4);
    const scrapNode = graph.nodes.find((n) => n.id === '冲压报废');
    assert.equal(scrapNode?.color, '#DC2626');
  });

  it('A2UIChartType 全量图型均在指南文档与内置 Skill 中有说明', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const typesSrc = fs.readFileSync(path.join(root, 'src/shared/types.ts'), 'utf8');
    const match = typesSrc.match(/export type A2UIChartType =([\s\S]*?);/);
    assert.ok(match, '未找到 A2UIChartType 定义');
    const chartTypes = Array.from(match[1].matchAll(/'([a-z0-9_]+)'/g)).map((m) => m[1]);
    assert.equal(chartTypes.length, 26);

    const guide = fs.readFileSync(path.join(root, 'docs/A2UI_CHARTS_GUIDE.md'), 'utf8');
    const skillsSrc = fs.readFileSync(path.join(root, 'server/skills.ts'), 'utf8');
    const gatewaySrc = fs.readFileSync(path.join(root, 'server/gateway.ts'), 'utf8');

    for (const ct of chartTypes) {
      assert.ok(guide.includes(`\`${ct}\``), `docs/A2UI_CHARTS_GUIDE.md 缺少 ${ct}`);
      assert.ok(skillsSrc.includes(ct), `server/skills.ts 缺少 ${ct}`);
      assert.ok(gatewaySrc.includes(ct), `server/gateway.ts 缺少 ${ct}`);
    }
  });
});

