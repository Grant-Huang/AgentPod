import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChartMetaSummary,
  axisNumberFormatter,
  controlLimitFormatter,
  formatAxisNumber,
  formatShortAxisLabel,
  getAdaptiveTickMaxLen,
  sanitizeExportFilename,
} from '../src/shared/a2uiFormat.ts';

describe('A2UI 图表可读性格式化与导出工具 (a2uiFormat)', () => {
  it('axisNumberFormatter：数值大、跨度小时各刻度能分清，其余沿用紧凑格式', () => {
    const f = axisNumberFormatter(9976.9, 10026.7);
    assert.deepEqual([9978.7, 9993.7, 10008.7, 10023.7].map(f), ['9,979', '9,994', '10,009', '10,024']);
    const small = axisNumberFormatter(50000.01, 50000.05);
    assert.equal(new Set([50000.01, 50000.02, 50000.03, 50000.04].map(small)).size, 4);
    assert.equal(axisNumberFormatter(0, 240000)(120000), '12万');
    assert.equal(axisNumberFormatter(5, 5)(12500), '1.25万');
  });

  it('controlLimitFormatter：按上下限间距取小数位', () => {
    const f = controlLimitFormatter(9979.948435243923, 10025.45533834099);
    assert.deepEqual([10002.701886792456, 10025.45533834099, 9979.948435243923].map(f), ['10002.7', '10025.46', '9979.95']);
    assert.equal(controlLimitFormatter(0.0101, 0.0123)(0.01124567), '0.011246');
    assert.equal(controlLimitFormatter(5, 5)(5), '5');
  });

  it('formatAxisNumber 紧凑格式化大数值、小数与负数', () => {
    assert.equal(formatAxisNumber(0), '0');
    assert.equal(formatAxisNumber(42), '42');
    assert.equal(formatAxisNumber(12.345), '12.35');
    assert.equal(formatAxisNumber(1250), '1,250');
    assert.equal(formatAxisNumber(12500), '1.25万');
    assert.equal(formatAxisNumber(240000), '24万');
    assert.equal(formatAxisNumber(-35000), '-3.5万');
    assert.equal(formatAxisNumber(150000000), '1.5亿');
    assert.equal(formatAxisNumber('未知'), '未知');
  });

  it('formatShortAxisLabel 与 getAdaptiveTickMaxLen 按点数智能截断', () => {
    assert.equal(getAdaptiveTickMaxLen(4), 14);
    assert.equal(getAdaptiveTickMaxLen(7), 10);
    assert.equal(getAdaptiveTickMaxLen(11), 8);
    assert.equal(getAdaptiveTickMaxLen(20), 7);
    assert.equal(formatShortAxisLabel('一号线早班', 10), '一号线早班');
    assert.equal(formatShortAxisLabel('总装车间第一产线白班', 8), '总装车间第一产…');
  });

  it('sanitizeExportFilename 安全保留中英文并兜底空白标题', () => {
    assert.equal(sanitizeExportFilename('OEE 趋势/产线:A', 'png'), 'OEE_趋势_产线_A.png');
    assert.equal(sanitizeExportFilename('  !!!  ', 'csv'), 'chart.csv');
    assert.equal(sanitizeExportFilename('良率分析-2026', 'csv'), '良率分析-2026.csv');
  });

  it('buildChartMetaSummary 汇总精简元信息', () => {
    const summary = buildChartMetaSummary(
      {
        source: 'MES 工单',
        timeRange: { start: '08:00', end: '16:00' },
        totalRows: 120,
        validRows: 118,
      },
      '件'
    );
    assert.equal(summary, '来源 MES 工单 · 单位 件 · 时间窗 08:00 ~ 16:00 · 样本 120 (有效 118)');
    assert.equal(buildChartMetaSummary(undefined, undefined), '');
  });
});
