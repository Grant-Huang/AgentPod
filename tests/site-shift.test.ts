/**
 * #262：站点 01:00 属于前晚夜班；浏览器时区不参与；缺配置停止班次判断；报告窗口不随之后的时刻漂移。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { analysisClockNow } from '../server/world/siteCalendar.ts';
import {
  parseSiteCalendar,
  previousShiftWindow,
  resolveShiftWindow,
  siteLocalFromUtc,
  type SiteCalendar,
} from '../src/shared/siteShift.ts';
import { relativeWindowToWire, resolveWorldRelativeWindow } from '../src/shared/worldTime.ts';

const plantA: SiteCalendar = {
  siteId: 'plant-a',
  worldIds: ['mes'],
  offset: '-08:00',
  productionDayStart: '06:00',
  shifts: [
    { id: 'day', label: '白班', start: '06:00', end: '14:00' },
    { id: 'swing', label: '中班', start: '14:00', end: '22:00' },
    { id: 'night', label: '夜班', start: '22:00', end: '06:00' },
  ],
};

const plantB: SiteCalendar = {
  ...plantA,
  siteId: 'plant-b',
  worldIds: ['erp'],
  offset: '+08:00',
};

describe('站点班次', () => {
  it('01:00 属于前晚夜班，换进程时区结果不变', () => {
    const local = siteLocalFromUtc('2026-01-16T09:00:00Z', '-08:00');
    assert.equal(local, '2026-01-16T01:00:00-08:00');
    const shift = resolveShiftWindow(local!, plantA, 'configured_offset');
    assert.equal(shift.kind, 'resolved');
    if (shift.kind !== 'resolved') return;
    assert.equal(shift.label, '夜班');
    assert.equal(shift.shiftDate, '2026-01-15');
    assert.equal(shift.productionDate, '2026-01-15');
    assert.equal(shift.startLocal, '2026-01-15T22:00:00-08:00');
    assert.equal(shift.endLocal, '2026-01-16T06:00:00-08:00');
    const previous = previousShiftWindow(shift, plantA);
    assert.equal(previous.kind === 'resolved' ? previous.label : '', '中班');
    // 03:00 同样归前一日夜班（#271 第 4 项的验收样本）
    const three = resolveShiftWindow('2026-01-16T03:00:00-08:00', plantA, 'configured_offset');
    assert.deepEqual(three.kind === 'resolved' ? [three.label, three.shiftDate, three.productionDate] : three.kind, ['夜班', '2026-01-15', '2026-01-15']);
  });

  it('05:59 仍是夜班，06:01 切到白班；已保存的报告窗口保持原样', () => {
    const before = resolveWorldRelativeWindow({
      bindingMode: 'per_request',
      calendar: plantA,
      serverNow: '2026-01-16T13:59:00Z',
    });
    const after = resolveWorldRelativeWindow({
      bindingMode: 'per_request',
      calendar: plantA,
      serverNow: '2026-01-16T14:01:00Z',
    });
    assert.equal(before.currentShift.kind === 'resolved' ? before.currentShift.label : '', '夜班');
    assert.equal(after.currentShift.kind === 'resolved' ? after.currentShift.label : '', '白班');
    const report = relativeWindowToWire(before);
    const later = relativeWindowToWire(after);
    assert.equal((report.current_shift as { label: string }).label, '夜班');
    assert.equal((later.current_shift as { label: string }).label, '白班');
    assert.equal((report.current_shift as { label: string }).label, '夜班');
  });

  it('跨厂同一时刻窗口不同；缺配置、仿真缺站点时刻、延迟截止分别标明', () => {
    const now = '2026-01-16T09:00:00Z';
    const a = resolveWorldRelativeWindow({ bindingMode: 'per_request', calendar: plantA, serverNow: now });
    const b = resolveWorldRelativeWindow({ bindingMode: 'per_request', calendar: plantB, serverNow: now });
    assert.equal(a.currentShift.kind === 'resolved' ? a.currentShift.label : '', '夜班');
    assert.equal(b.currentShift.kind === 'resolved' ? b.currentShift.siteLocal : '', '2026-01-16T17:00:00+08:00');
    assert.equal(b.currentShift.kind === 'resolved' ? b.currentShift.label : '', '中班');

    const missing = resolveWorldRelativeWindow({ bindingMode: 'per_request', serverNow: now });
    assert.equal(missing.currentShift.kind, 'unavailable');
    assert.match(missing.currentShift.kind === 'unavailable' ? missing.currentShift.reason : '', /维护者/);

    const replay = resolveWorldRelativeWindow({
      bindingMode: 'run_virtual_minute',
      calendar: plantA,
      serverNow: now,
      timeContext: { committedMinute: 20 },
    });
    assert.equal(replay.currentShift.kind, 'unavailable');
    assert.match(replay.timeBaseNote ?? '', /仿真/);

    const delayed = resolveWorldRelativeWindow({
      bindingMode: 'per_request',
      calendar: plantA,
      serverNow: now,
      timeContext: { businessAsOf: '2026-01-16T08:00:00Z', siteTime: { siteLocal: '2026-01-16T01:00:00-08:00' } },
    });
    assert.equal(delayed.currentShift.kind === 'resolved' ? delayed.currentShift.label : '', '夜班');
    assert.equal(delayed.dataCutoffNote, '数据截至 2026-01-16T08:00:00Z');
  });

  it('冻结时钟文件决定 05:59 与 06:01 的班次，不读进程时区', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-shift-clock-'));
    const file = path.join(dir, 'now.txt');
    const previous = process.env.AGENTPOD_FIXED_NOW_FILE;
    process.env.AGENTPOD_FIXED_NOW_FILE = file;
    try {
      fs.writeFileSync(file, '2026-01-16T13:59:00Z\n');
      const before = resolveWorldRelativeWindow({
        bindingMode: 'per_request',
        calendar: plantA,
        serverNow: analysisClockNow().toISOString(),
      });
      fs.writeFileSync(file, '2026-01-16T14:01:00Z\n');
      const after = resolveWorldRelativeWindow({
        bindingMode: 'per_request',
        calendar: plantA,
        serverNow: analysisClockNow().toISOString(),
      });
      assert.equal(before.currentShift.kind === 'resolved' ? before.currentShift.label : '', '夜班');
      assert.equal(before.currentShift.kind === 'resolved' ? before.currentShift.shiftDate : '', '2026-01-15');
      assert.equal(after.currentShift.kind === 'resolved' ? after.currentShift.label : '', '白班');
      assert.equal(after.currentShift.kind === 'resolved' ? after.currentShift.shiftDate : '', '2026-01-16');
    } finally {
      if (previous === undefined) delete process.env.AGENTPOD_FIXED_NOW_FILE;
      else process.env.AGENTPOD_FIXED_NOW_FILE = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('上班次按钟面排序并独立计算跨年生产日和单班日期', () => {
  for (const shifts of [[...plantA.shifts].reverse(), plantA.shifts.slice(0, 1)]) {
    const calendar = { ...plantA, shifts };
    const current = resolveShiftWindow('2026-01-01T06:01:00-08:00', calendar, 'configured_offset');
    assert.ok(current.kind === 'resolved');
    const previous = previousShiftWindow(current, calendar);
    assert.ok(previous.kind === 'resolved');
    assert.equal(previous.shiftId, shifts.length === 1 ? 'day' : 'night');
    assert.equal(previous.shiftDate, '2025-12-31');
    assert.equal(previous.productionDate, '2025-12-31');
  }
});

it('拒绝重叠、重名和零时长班次', () => {
  assert.ok(parseSiteCalendar(plantA));
  for (const patch of [{ start: '05:59' }, { id: 'night' }, { end: '06:00' }]) {
    assert.equal(parseSiteCalendar({ ...plantA, shifts: [{ ...plantA.shifts[0], ...patch }, ...plantA.shifts.slice(1)] }), null);
  }
});

it('组件窗口按生产日跨夜，跳过休假、保留调休班，时区冲突停止', async () => {
  const { factoryRequest } = await import('../server/componentBinding.ts');
  const workCalendar = { weekdays: [1, 2, 3, 4, 5], holidays: ['2026-01-05'], makeupDays: ['2026-01-03'] };
  const site = parseSiteCalendar({ ...plantA, workCalendar })!;
  assert.ok(site);
  assert.equal(
    parseSiteCalendar({ ...plantA, workCalendar: { ...workCalendar, makeupDays: workCalendar.holidays } }),
    null
  );
  const local = '2026-01-06T01:00:00-08:00';
  const day = { operation: 'yield', arguments: { date: '2025-12-30', line: 'A' } };
  const shift = { ...day, arguments: { ...day.arguments, shift_id: 'day' } };
  assert.equal(factoryRequest(day, 'productionDay', site, local).request.arguments.date, '2026-01-05');
  assert.equal(factoryRequest(day, 'previousProductionDay', site, local).request.arguments.date, '2026-01-04');
  assert.equal(factoryRequest(day, 'workday', site, local).request.arguments.date, '2026-01-03');
  assert.equal(
    factoryRequest(day, 'previousWorkday', site, '2026-01-03T07:00:00-08:00').request.arguments.date,
    '2026-01-02'
  );
  assert.throws(() => factoryRequest(shift, 'currentShift', site, local));
  const at = '2026-01-06T06:00:00-08:00';
  assert.deepEqual(factoryRequest(shift, 'currentShift', site, at).request.arguments, {
    date: '2026-01-06',
    line: 'A',
    shift_id: 'day',
  });
  assert.equal(factoryRequest(shift, 'previousShift', site, at).request.arguments.date, '2026-01-03');
  const moments = { operation: 'events', arguments: { start_time: local, end_time: at } };
  const night = factoryRequest(moments, 'currentShift', plantA, local);
  assert.equal(night.request.arguments.start_time, '2026-01-05T22:00:00-08:00');
  assert.equal(night.request.arguments.end_time, at);
  assert.throws(() => factoryRequest(day, 'currentShift', site, at));
  assert.throws(() => factoryRequest(day, 'workday', plantA, at));
  assert.throws(() => factoryRequest(day, 'productionDay', site, at.replace('-08:00', '+08:00')));
});
