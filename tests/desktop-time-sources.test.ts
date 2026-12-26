/**
 * 同一组桌面区块分别用仿真来源和实时来源读取：业务数据相同，画出来的必须相同；只有数据性质的标识不同。
 * 覆盖跨午夜、夏令时结束时重复的钟点、仍在持续的状态，以及开始时刻缺失。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { desktopBlockEngine, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import { extractTimeBasis, formatTimeBases } from '../src/shared/desktopTypes.ts';
import { formatInstant } from '../src/shared/instant.ts';

const SOURCES = {
  仿真: { label: '仿真数据', time: { kind: 'run', timeline_version: 'v1', committed_minute: 180, business_as_of: '2026-11-01T01:30:00-08:00',
    captured_at: '2026-12-24T09:00:00Z', coverage: { consistency_token: 'v1:7:1:180' } } },
  // 实时来源没有时间线、提交标记和业务截止
  实时: { label: '实时数据', time: { kind: 'live_source', captured_at: '2026-11-01T01:30:00-08:00' } },
};
const block = (chart: DesktopRequiredBlock['chart']): DesktopRequiredBlock =>
  ({ id: 'b', label: '区块', worldId: 'mes', operationId: 'q', type: 'list', path: 'data.items', chart }) as DesktopRequiredBlock;
const TIMELINE = block({ kind: 'timeline', label: 'eq', state: 'st', start: 'start_at', end: 'end_at', alert: ['down'] });

for (const [name, source] of Object.entries(SOURCES)) describe(`桌面区块读取${name}来源`, () => {
  const run = (b: DesktopRequiredBlock, data: Record<string, unknown>) =>
    desktopBlockEngine.evaluateBlock(b, desktopBlockEngine.buildRoot({ time_context: source.time, data }));
  const items = [
    // 跨午夜；温哥华 11 月 1 日 02:00 夏令时结束，01:30 会出现两次
    { eq: 'A', st: 'running', start_at: '2026-10-31T23:00:00-07:00', end_at: '2026-11-01T00:30:00-07:00' },
    { eq: 'A', st: 'down', start_at: '2026-11-01T01:30:00-07:00', end_at: '2026-11-01T01:30:00-08:00' },
    { eq: 'B', st: 'running', start_at: '2026-11-01T00:30:00-07:00', end_at: null },
    { eq: 'C', st: 'running', start_at: null, end_at: '2026-11-01T01:00:00-07:00' },
  ];

  it('时间轴：时长按真实间隔算，持续中画到来源的“现在”，缺开始时刻的不猜', () => {
    // 不给 snapshot_time 时，仿真取业务截止，实时取采集时刻；两者在样例里是同一刻
    for (const data of [{ items }, { items, snapshot_time: '2026-11-01T01:30:00-08:00' }]) {
      const r = run(TIMELINE, data);
      assert.equal(r.ok, true, r.reason);
      assert.deepEqual(r.chart!.axis, ['2026-10-31 23:00 -07:00', '2026-11-01 01:30 -08:00']);
      // 01:30 到 01:30 隔着夏令时切换，是 60 分钟而不是 0
      assert.deepEqual(r.chart!.legend.map((l: { text: string }) => l.text), ['running 210 分钟', 'down 60 分钟']);
      assert.match(r.chart!.notes.join(), /1 行未画出/);
    }
  });

  it('趋势：重复的钟点按偏移区分先后，不当成同一个横坐标', () => {
    const r = run(block({ kind: 'trend', label: 'at', series: [{ key: 'q', label: '产量' }] }), { items: [
      { at: '2026-11-01T01:30:00-08:00', q: 3 }, { at: '2026-11-01T01:30:00-07:00', q: 1 }, { at: '2026-10-31T23:30:00-07:00', q: 2 },
    ] });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.chart!.series[0].text, '产量 最新 3');
  });

  it('外壳标明数据性质：时刻写法相同，仿真与实时不能只靠日期区分', () => {
    const basis = extractTimeBasis({ ok: true, source: 'MES', time_base: 'rfc3339', time_context: source.time, data: { items } });
    assert.equal(formatTimeBases([basis!]), `时间基 MES：${source.label} · 带时区时刻`);
  });
});

it('仿真的采集时刻不当作“现在”：缺业务截止时不把持续中的状态画到采集那天', () => {
  const root = desktopBlockEngine.buildRoot({ time_context: { kind: 'run', captured_at: '2026-12-24T09:00:00Z' }, data: { items: [
    { eq: 'A', st: 'running', start_at: '2026-11-01T00:00:00-07:00', end_at: '2026-11-01T01:00:00-07:00' },
    { eq: 'A', st: 'down', start_at: '2026-11-01T01:00:00-07:00', end_at: null },
  ] } });
  const r = desktopBlockEngine.evaluateBlock(TIMELINE, root);
  assert.deepEqual(r.chart!.axis, ['2026-11-01 00:00 -07:00', '2026-11-01 01:00 -07:00']);
});

it('区块内核与页面外壳的时刻写法一致', () => {
  for (const at of ['2026-12-24T15:00:00-08:00', '2026-12-24T15:00:05.250+08:00', '2026-12-24T15:00Z', '2026-12-24T15:00:00.000Z', '2026-12-24', 'WO-1']) {
    const r = desktopBlockEngine.evaluateBlock(
      { ...block(undefined), columns: [{ key: 'at', label: '时刻' }] } as DesktopRequiredBlock,
      desktopBlockEngine.buildRoot({ data: { items: [{ at }] } }));
    assert.ok(JSON.stringify(r).includes(JSON.stringify(formatInstant(at))), JSON.stringify([at, r]));
  }
});
