/**
 * 世界时间口径（#244 / #245 / #246）：
 *  - 绑定时间基与 time_context 解码保留；
 *  - 业务 / 采集 / 接收分列文案；
 *  - 站点投影固定偏移、不对账缺口；
 *  - describeToday / 提示词区分现实日与世界相对日。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { describeToday } from '../server/clock.ts';
import { decodeDescribe, decodeObserve, decodeQuery, McpStdioCaller, McpWorldClient } from '../server/world/index.ts';
import { WorldError } from '../server/world/errors.ts';
import { parseTimeContext } from '../server/world/validate.ts';
import {
  assessCrossWorldReconcile,
  checkSiteProjectionInstant,
  describeTimeColumns,
  formatInstantWithSampleOffset,
} from '../src/shared/worldTime.ts';
import { createShiftCapacityEngine } from '../src/shared/scenarioShiftCapacityCore.js';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const okEnv = { ok: true, protocol_version: 1 };

describe('binding.time_basis 解码（#244）', () => {
  it('保留 run_virtual_minute / per_request / snapshot，旧服务无 binding 仍可解码', () => {
    const base = {
      access_mode: 'evented',
      object_types: ['work_order'],
      event_kinds: [],
      snapshot_consistency: 'per_source',
      actions: [],
    };
    assert.equal(decodeDescribe({ ...okEnv, capabilities: base }).binding, undefined);

    const virtual = decodeDescribe({
      ...okEnv,
      capabilities: {
        ...base,
        binding: { id: 'plant-a', access: 'read_only', time_basis: { mode: 'run_virtual_minute' } },
      },
    });
    assert.deepEqual(virtual.binding, {
      id: 'plant-a',
      access: 'read_only',
      timeBasis: { mode: 'run_virtual_minute' },
    });

    const perReq = decodeDescribe({
      ...okEnv,
      capabilities: {
        ...base,
        binding: { id: 'odoo-1', access: 'read_only', time_basis: { mode: 'per_request' } },
      },
    });
    assert.equal(perReq.binding?.timeBasis.mode, 'per_request');

    const snap = decodeDescribe({
      ...okEnv,
      capabilities: {
        ...base,
        binding: {
          id: 'snap-1',
          access: 'read_only',
          time_basis: { mode: 'snapshot', as_of: '2026-01-15T16:20:00Z' },
        },
      },
    });
    assert.equal(snap.binding?.timeBasis.asOf, '2026-01-15T16:20:00Z');
  });

  it('无法识别的 time_basis.mode 拒收', () => {
    assert.throws(
      () =>
        decodeDescribe({
          ...okEnv,
          capabilities: {
            access_mode: 'read_only',
            object_types: [],
            event_kinds: [],
            snapshot_consistency: 'consistent',
            actions: [],
            binding: { id: 'x', access: 'read_only', time_basis: { mode: 'wall_clock' } },
          },
        }),
      (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE',
    );
  });

  it('stdio 假服务 BINDING=on 时 describe 带回 binding', async () => {
    const caller = await McpStdioCaller.spawn(process.execPath, [FAKE], {
      env: { BINDING: 'on', CARD: 'on' },
    });
    try {
      const client = new McpWorldClient(caller);
      const caps = await client.capabilities();
      assert.equal(caps.binding?.timeBasis.mode, 'run_virtual_minute');
      assert.equal(caps.binding?.id, 'plant-a');
    } finally {
      await caller.close();
    }
  });
});

describe('time_context 分列（#244）', () => {
  it('observe / query 解码保留业务截止与采集时间；冲突站点投影拒收', () => {
    const obs = decodeObserve({
      ...okEnv,
      objects: [],
      as_of: '2026-12-18T20:18:11Z',
      cursor: null,
      consistency: 'consistent',
      time_base: 'run_virtual_minute',
      clock: 20,
      time_context: {
        timeline_version: 'run-1',
        committed_minute: 20,
        business_as_of: '2026-01-15T16:20:00Z',
        captured_at: '2026-12-18T20:18:11Z',
        site_time: {
          site_local: '2026-01-15T08:20:00-08:00',
          offset: '-08:00',
          time_zone: 'America/Vancouver',
          rule_version: '2025b',
        },
      },
    });
    assert.equal(obs.asOf, '2026-12-18T20:18:11Z');
    assert.equal(obs.timeContext?.businessAsOf, '2026-01-15T16:20:00Z');
    assert.equal(obs.timeContext?.capturedAt, '2026-12-18T20:18:11Z');
    assert.equal(obs.timeContext?.siteTime?.siteLocal, '2026-01-15T08:20:00-08:00');

    const q = decodeQuery(
      {
        ...okEnv,
        operation: 'mes.equipment.read_overview',
        data: { n: 1 },
        as_of: '2026-01-15T16:20:00Z',
        time_context: {
          business_as_of: '2026-01-15T16:20:00Z',
          captured_at: '2026-12-18T20:18:12Z',
        },
      },
      'mes.equipment.read_overview',
    );
    assert.equal(q.timeContext?.capturedAt, '2026-12-18T20:18:12Z');

    assert.throws(
      () =>
        parseTimeContext({
          businessAsOf: '2026-01-15T16:20:00Z',
          siteTime: { siteLocal: '2026-01-15T09:20:00-08:00' },
        }),
      (e: unknown) => e instanceof WorldError && e.code === 'INVALID_SOURCE_RESPONSE',
    );
  });

  it('口径未声明时文案标明；有业务截止时不把采集当成业务新鲜度', () => {
    const undeclared = describeTimeColumns({ asOf: '2026-12-18T20:18:11Z', receivedAt: '2026-12-18T20:18:12Z' });
    assert.match(undeclared.business, /口径未声明/);
    assert.equal(undeclared.ambiguous, true);

    const typed = describeTimeColumns({
      asOf: '2026-12-18T20:18:11Z',
      timeContext: {
        businessAsOf: '2026-01-15T16:20:00Z',
        capturedAt: '2026-12-18T20:18:11Z',
        siteTime: { siteLocal: '2026-01-15T08:20:00-08:00' },
      },
      receivedAt: '2026-12-18T20:18:12Z',
    });
    assert.match(typed.business, /业务截至/);
    assert.match(typed.captured, /采集/);
    assert.match(typed.site, /08:20:00-08:00/);
    assert.equal(typed.ambiguous, false);
  });
});

describe('站点投影不经本机 tzdb 重算（#245）', () => {
  it('固定偏移格式化与瞬间校验', () => {
    // 2026-11-01T10:00:00Z 在 -08:00 下是 02:00，与 chrono-tz 2025b 一致；不得变成 Node 新规则的 03:00
    const ms = Date.parse('2026-11-01T10:00:00Z');
    assert.equal(formatInstantWithSampleOffset(ms, '2026-01-15T08:20:00-08:00'), '2026-11-01T02:00:00-08:00');
    assert.equal(checkSiteProjectionInstant('2026-11-01T02:00:00-08:00', '2026-11-01T10:00:00Z'), 'match');
    assert.equal(checkSiteProjectionInstant('2026-11-01T03:00:00-07:00', '2026-11-01T10:00:00Z'), 'match');
    assert.equal(checkSiteProjectionInstant('2026-11-01T03:00:00-08:00', '2026-11-01T10:00:00Z'), 'conflict');
  });

  it('班次约束窗口沿用 shift.start 的偏移，不输出 Z', () => {
    const { computeShiftCapacity } = createShiftCapacityEngine();
    const shiftStart = '2026-11-01T02:00:00-08:00';
    const shiftEnd = '2026-11-01T10:00:00-08:00';
    const result = computeShiftCapacity(
      {
        shift: { id: 'SHIFT-0', start: shiftStart, end: shiftEnd, timezone: 'America/Vancouver' },
        demand: { quantity: 10, unit: 'each' },
        product: { unit: 'each' },
        devices: [{ id: 'D1', name: 'D1', calendar: { deductions: [{ start: 0, end: 60, kind: 'breakdown', reason: 'fault' }] } }],
        processes: [{
          id: 'p1', name: '机加', kind: 'machine', cycleTime: { value: 1, unit: 'min/件' },
          deviceIds: ['D1'],
        }],
        currentAllocation: { processes: { p1: { headcount: 1, enabledDevices: 1 } } },
      },
      {
        processes: { p1: { headcount: 1, enabledDevices: 1 } },
        deviceUse: [{ deviceId: 'D1', processId: 'p1', start: 0, end: 30 }],
      },
    );
    const downtime = (result.constraints || []).find((c: { code?: string; window?: { start: string } }) => c.code === 'device_downtime');
    assert.ok(downtime, '应检出设备停机约束');
    assert.match(String(downtime!.window!.start), /-08:00$/);
    assert.ok(!String(downtime!.window!.start).endsWith('Z'));
  });
});

describe('相对日期与跨源对账（#246）', () => {
  it('describeToday 不再要求世界问题一律用服务端日期', () => {
    const text = describeToday(new Date('2026-12-18T12:00:00Z'), 'UTC');
    assert.match(text, /现实世界/);
    assert.match(text, /外部世界数据的相对日期不要用这一行/);
    assert.ok(!/一律以此日期为准/.test(text));
  });

  it('无共同截止则不可精确对账；共享业务截止可对账', () => {
    const gap = assessCrossWorldReconcile([
      { worldId: 'mes', committedMinute: 20 },
      { worldId: 'erp', businessAsOf: '2026-12-18T12:00:00Z' },
    ]);
    assert.equal(gap.status, 'incomparable');

    const ok = assessCrossWorldReconcile([
      { worldId: 'mes', businessAsOf: '2026-01-15T16:20:00Z', coverageComplete: true },
      { worldId: 'erp', businessAsOf: '2026-01-15T16:20:00Z', coverageComplete: true },
    ]);
    assert.equal(ok.status, 'comparable');
    assert.equal(ok.sharedCutoff, '2026-01-15T16:20:00Z');

    const incomplete = assessCrossWorldReconcile([
      { worldId: 'mes', businessAsOf: '2026-01-15T16:20:00Z', coverageComplete: false },
      { worldId: 'erp', businessAsOf: '2026-01-15T16:20:00Z', coverageComplete: true },
    ]);
    assert.equal(incomplete.status, 'incomparable');
  });
});
