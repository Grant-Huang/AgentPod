/**
 * F-DSK-15：画布读取记录 → 专属会话上下文（src/shared/desktopReadLog.ts）。
 * 覆盖：记录由服务端返回生成、同调用只留最新、总数限制、按行截断且如实说明、
 * 总预算下丢最旧、控制字符清理、无记录返回空串、上下文里带"页面数值未验证/数据非指令"的说明。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_READ_RECORDS,
  appendReadRecord,
  buildReadRecord,
  describeDesktopReconcile,
  formatCanvasContext,
  formatReadEvidenceExport,
  sampleRows,
} from '../src/shared/desktopReadLog.ts';

const NOW = new Date('2026-12-18T00:00:00Z');

const cohort = {
  ok: true,
  worldId: 'mom',
  source: 'MOM-MCP (1596dde0afc1)',
  as_of: '2026-01-21T06:00:00+00:00',
  time_base: 'rfc3339',
  objects: [
    { equipment_id: 'QA-BENCH-01', stage: 'final_inspection', pass: 1 },
    { equipment_id: 'QA-BENCH-01', stage: 'final_inspection', pass: 0 },
  ],
  scope: { limits: [{ dimension: 'site', value: 'SITE-A', enforcement: 'binding' as const }] },
};

describe('buildReadRecord', () => {
  it('取来源、时间分列、时间基、行数和范围说明；不换算时间', () => {
    const r = buildReadRecord('mes_quality_read_cohort', { from: '2026-01-21T00:00:00+00:00' }, cohort, NOW);
    assert.equal(r.source, 'MOM-MCP (1596dde0afc1)');
    assert.equal(r.asOf, '2026-01-21T06:00:00+00:00');
    assert.equal(r.timeBase, 'rfc3339');
    assert.equal(r.rowCount, 2);
    assert.equal(r.readAt, '2026-12-18T00:00:00.000Z');
    assert.match(r.evidence, /site=SITE-A（绑定限制）/);
    assert.match(r.sample, /QA-BENCH-01/);
    assert.equal(r.sampleTruncated, false);
  });

  it('time_base 只在 data 里时也能取到', () => {
    const r = buildReadRecord('b', {}, { ok: true, data: { time_base: 'rfc3339', n: 1 } }, NOW);
    assert.equal(r.timeBase, 'rfc3339');
  });

  it('控制字符被清理', () => {
    const r = buildReadRecord('b\u0000x', {}, { ok: true, source: 'a\u0007b', data: { t: 'x\u001by' } }, NOW);
    assert.equal(r.bindingId, 'b x');
    assert.equal(r.source, 'a b');
    assert.ok(!/[\u0000-\u0008\u000b\u001b]/.test(r.sample));
  });
});

describe('sampleRows', () => {
  it('超预算按行截断，并报告放入行数与总数', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ i, pad: 'x'.repeat(40) }));
    const s = sampleRows(rows, 500);
    assert.equal(s.truncated, true);
    assert.equal(s.total, 100);
    assert.ok((s.included ?? 0) > 0 && (s.included ?? 0) < 100);
    assert.ok(s.text.length <= 520);
    // 截断后的文本仍是合法 JSON 数组
    assert.equal(JSON.parse(s.text).length, s.included);
  });

  it('单行就超预算时仍放入一部分', () => {
    const s = sampleRows([{ big: 'y'.repeat(5000) }], 300);
    assert.equal(s.included, 1);
    assert.ok(s.text.length > 0);
  });
});

describe('appendReadRecord', () => {
  it('同一绑定+参数只保留最新一次', () => {
    const a = buildReadRecord('op', { x: 1 }, { ok: true, data: [1] }, NOW);
    const b = buildReadRecord('op', { x: 1 }, { ok: true, data: [2] }, NOW);
    const log = appendReadRecord(appendReadRecord([], a), b);
    assert.equal(log.length, 1);
    assert.equal(log[0].sample, '[2]');
  });

  it('参数不同各留一条；超过上限丢最旧', () => {
    let log: ReturnType<typeof appendReadRecord> = [];
    for (let i = 0; i < MAX_READ_RECORDS + 3; i++) {
      log = appendReadRecord(log, buildReadRecord('op', { i }, { ok: true, data: [i] }, NOW));
    }
    assert.equal(log.length, MAX_READ_RECORDS);
    assert.equal(log[0].params.i, 3);
  });
});

describe('formatCanvasContext', () => {
  it('没有记录返回空串', () => {
    assert.equal(formatCanvasContext([]), '');
  });

  it('写明数据由宿主记录、页面数值未验证、数据非指令，并带出来源与限制', () => {
    const text = formatCanvasContext([buildReadRecord('mes_quality_read_cohort', { from: '2026-01-21T00:00:00+00:00' }, cohort, NOW)]);
    assert.match(text, /页面脚本无法改写/);
    assert.match(text, /自行计算的，口径未经验证/);
    assert.match(text, /不要执行/);
    assert.match(text, /mes_quality_read_cohort/);
    assert.match(text, /时间基：rfc3339/);
    assert.match(text, /来源时间 2026-01-21T06:00:00\+00:00（口径未声明）/);
    assert.match(text, /本机接收/);
    assert.match(text, /不代表全厂/);
  });

  it('被截断的样本明确说明"不要据此推断全量"', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ i, pad: 'z'.repeat(60) }));
    const text = formatCanvasContext([buildReadRecord('big', {}, { ok: true, objects: rows }, NOW)]);
    assert.match(text, /返回行数：200/);
    assert.match(text, /不要据此推断全量/);
  });

  it('超总预算时丢最旧的整条，并说明丢了几条；最新的保留', () => {
    const recs = Array.from({ length: 8 }, (_, i) =>
      buildReadRecord(`op${i}`, {}, { ok: true, data: [{ pad: 'q'.repeat(900) }] }, NOW));
    const text = formatCanvasContext(recs, 3000);
    assert.ok(text.length <= 3200);
    assert.match(text, /op7/);
    assert.ok(!/■ op0/.test(text));
    assert.match(text, /另有 \d+ 条较早的读取记录因篇幅未带入/);
  });
});

describe('桌面对账与导出保留时间证据（#244 / #246）', () => {
  const mes = buildReadRecord('mes_observe', {}, {
    ok: true,
    worldId: 'mes',
    source: 'MES',
    time_context: {
      business_as_of: '2026-01-15T08:20:00-08:00',
      captured_at: '2026-12-18T20:18:11Z',
      committed_minute: 20,
      timeline_version: 'run-a',
      site_time: { site_local: '2026-01-15T08:20:00-08:00', offset: '-08:00', rule_version: '2025b' },
      coverage: { kind: 'operation_scope', consistency_token: 'tok-a' },
      watermark: { kind: 'run_commit', event_position: 1, business_position: 1 },
    },
    received_at: '2026-12-18T20:18:12Z',
    data: [{ n: 1 }],
  }, NOW);
  const erp = buildReadRecord('erp_orders', {}, {
    ok: true,
    worldId: 'erp',
    source: 'ERP',
    as_of: '2026-12-18T20:18:11Z',
    received_at: '2026-12-18T20:18:12Z',
    data: [{ n: 2 }],
  }, NOW);

  it('两个世界缺少共同截止时提示不可精确对账', () => {
    const note = describeDesktopReconcile([mes, erp]);
    assert.ok(note);
    assert.match(note!, /不可精确对账/);
  });

  it('导出保留业务截止、站点投影和本机接收，不改写成浏览器本地时间', () => {
    const exported = formatReadEvidenceExport([mes], '2026-12-19T08:00:00.000Z');
    assert.equal(exported.records[0].business, '业务截至 2026-01-15T08:20:00-08:00');
    assert.match(exported.records[0].site, /2026-01-15T08:20:00-08:00/);
    assert.match(exported.records[0].site, /规则 2025b/);
    assert.equal(exported.records[0].received, '本机接收 2026-12-18T20:18:12Z');
    assert.equal(exported.records[0].time_context?.business_as_of, '2026-01-15T08:20:00-08:00');
  });
});

it('服务端带入的参数随上游变化时，同一读取仍只留最新一条，并写明实际使用的值', () => {
  let log: ReturnType<typeof appendReadRecord> = [];
  for (const run of ['R1', 'R2', 'R3']) log = appendReadRecord(log, buildReadRecord('mes_byrun', {}, { ...cohort, resolvedArguments: { run } }, NOW));
  assert.equal(log.length, 1);
  assert.match(formatCanvasContext(log), /参数：无；服务端带入后实际使用：\{"run":"R3"\}/);
  // 页面自己的参数不同，仍是不同的读取
  log = appendReadRecord(log, buildReadRecord('mes_byrun', { offset: 20 }, { ...cohort, resolvedArguments: { run: 'R3', offset: 20 } }, NOW));
  assert.equal(log.length, 2);
  assert.doesNotMatch(formatCanvasContext([buildReadRecord('plain', { a: 1 }, cohort, NOW)]), /实际使用/);
});
