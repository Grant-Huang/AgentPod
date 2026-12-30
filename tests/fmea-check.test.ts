/** FMEA 现场证据核对：区间与判定、Excel 解析、按契约读取现场证据、接口错误 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import express from 'express';
import { checkFmea, countInterval, type FieldEvidence, type FmeaRow, type FmeaWorkbook } from '../src/shared/fmeaEvidence.ts';
import { buildSampleWorkbook, fmeaRouter, parseFmeaWorkbook, readFaults, readPhenomena } from '../server/fmeaCheck.ts';
import { resetCallBudgetForTests } from '../server/world/callBudget.ts';
import { getWorldRegistry, resetWorldRegistryForTests } from '../server/world/config.ts';
import { testWorldConnection } from '../server/world/connectionTest.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

const row = (over: Partial<FmeaRow>): FmeaRow => ({
  id: 'PF-1', process: '', mode: '边缘毛刺', effect: '', cause: '', severity: 5, occurrence: 4, detection: 4,
  kind: 'phenomenon', code: 'BURR', scope: '', ...over,
});
const book = (rows: FmeaRow[], over: Partial<FmeaWorkbook> = {}): FmeaWorkbook => ({
  sample: false, rows, controls: null, warnings: [],
  bands: [{ grade: 3, kind: 'phenomenon', upper: 5 }, { grade: 4, kind: 'phenomenon', upper: 10 }, { grade: 7, kind: 'phenomenon', upper: 100 }, { grade: 8, kind: 'phenomenon', upper: null }],
  ...over,
});
const phenomenon: FieldEvidence = {
  reason: null, from: null, to: null, exposure: { A: 800, B: 200 },
  events: [{ kind: 'phenomenon', code: 'BURR', name: '毛刺', byScope: { A: 40, B: 2 } }],
};
const none: FieldEvidence = { reason: '来源没有提供设备故障', from: null, to: null, exposure: {}, events: [] };
const verdict = (over: Partial<FmeaRow>) => checkFmea(book([row(over)]), { phenomenon, fault: none }).rows[0];

describe('FMEA 判定', () => {
  it('95% 泊松区间与公开的 Garwood 数值一致', () => {
    for (const [count, low, high] of [[0, 0, 3.689], [1, 0.0253, 5.572], [5, 1.623, 11.668], [100, 81.36, 121.63]]) {
      const interval = countInterval(count);
      assert.ok(Math.abs(interval.low - low) < 0.01, `${count} 下限 ${interval.low}`);
      assert.ok(Math.abs(interval.high - high) < 0.01, `${count} 上限 ${interval.high}`);
    }
    // 次数很大时不能溢出成 NaN
    assert.ok(countInterval(5000).low > 4800 && countInterval(5000).high < 5200);
  });

  it('整个区间在档外才算不符；次数少时只说分不清', () => {
    assert.equal(verdict({ scope: 'A' }).verdict, 'higher'); // 40/800 = 50‰，档位 5–10
    assert.equal(verdict({ scope: 'A', occurrence: 7 }).verdict, 'consistent');
    assert.equal(verdict({ scope: 'A', occurrence: 8 }).verdict, 'lower');
    assert.equal(verdict({ scope: 'B', occurrence: 3 }).verdict, 'uncertain'); // 2/200 = 10‰，区间 1.2–36
    const all = verdict({ occurrence: 7 });
    assert.deepEqual([all.count, all.exposure, all.rate], [42, 1000, 42]);
  });

  it('对不上、没发生、缺评分、没读到数据各自说明，不混为一谈', () => {
    assert.equal(verdict({ code: 'burr', occurrence: 7 }).verdict, 'consistent');
    assert.equal(verdict({ code: '', mode: '毛刺', occurrence: 7 }).verdict, 'consistent');
    assert.equal(verdict({ code: '' }).verdict, 'unmatched'); // “边缘毛刺”与“毛刺”不同，不做近似匹配
    assert.equal(verdict({ code: 'CRACK' }).verdict, 'not_seen');
    assert.equal(verdict({ scope: 'C' }).verdict, 'unmatched');
    assert.equal(verdict({ occurrence: null }).verdict, 'no_rating');
    assert.equal(verdict({ occurrence: 5 }).verdict, 'no_rating');
    assert.equal(verdict({ kind: 'fault', code: 'SPINDLE/wear' }).verdict, 'no_evidence');
  });

  it('限定产品的条目只覆盖该产品；控制计划双向核对', () => {
    const result = checkFmea(book([row({ scope: 'A' })], {
      controls: [{ fmeaId: 'PF-9', method: '目视', frequency: '每班', reaction: '' }],
    }), { phenomenon, fault: none });
    assert.deepEqual(result.uncovered.map((item) => [item.code, item.count, item.scopes]), [['BURR', 2, ['B']]]);
    assert.equal(result.controlGaps?.length, 3);
    assert.equal(checkFmea(book([row({})]), { phenomenon, fault: none }).uncovered.length, 0);
    assert.equal(checkFmea(book([row({})]), { phenomenon, fault: none }).controlGaps, null);
  });

  it('没有故障历史的设备不计入分母；同一部件跨设备合并', () => {
    const fault = (component: string) => ({ component_id: component, fault_type: 'wear' });
    const evidence = readFaults([
      { equipment_id: 'VMC-01', reliability: { fault_history_available: true, operating_minutes: 600, faults: [fault('SPINDLE-01')] } },
      { equipment_id: 'VMC-02', reliability: { fault_history_available: true, operating_minutes: 1200, faults: [fault('SPINDLE-02')] } },
      { equipment_id: 'HMC-01', reliability: { fault_history_available: false, operating_minutes: 9000, faults: [] } },
    ], { from: null, to: null });
    assert.deepEqual(evidence.exposure, { 'VMC-01': 10, 'VMC-02': 20 });
    assert.deepEqual(evidence.events.map((e) => [e.code, e.byScope]), [['SPINDLE/wear', { 'VMC-01': 1, 'VMC-02': 1 }]]);
    assert.ok(readFaults([], { from: null, to: null }).reason);
    assert.ok(readPhenomena({ phenomena: null }).reason);
  });
});

async function workbook(sheets: Record<string, unknown[][]>): Promise<Buffer> {
  const file = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) file.addWorksheet(name).addRows(rows);
  return Buffer.from(await file.xlsx.writeBuffer());
}
const BANDS = [['O', '口径', '频率上限'], [1, '每千次首检', 1], [2, '每千次首检', null]];

describe('FMEA 文件解析', () => {
  it('内置样例能读回；列名带空格括号也认', async () => {
    const sample = await parseFmeaWorkbook(await buildSampleWorkbook());
    assert.deepEqual([sample.rows.length, sample.bands.length, sample.controls?.length, sample.warnings.length], [5, 20, 4, 0]);
    const parsed = await parseFmeaWorkbook(await workbook({ 甲: [['说明'], ['编号', '失效模式', '频度（O）', '现场类型'], ['1', '毛刺', 12, '其他']], 乙: BANDS }));
    assert.equal(parsed.rows[0].occurrence, null);
    assert.equal(parsed.controls, null);
    assert.equal(parsed.sample, false);
    assert.equal(parsed.warnings.length, 2);
  });

  it('缺表、分档不递增、不是 Excel 时说明原因', async () => {
    const fmea = [['编号', '失效模式', 'O'], ['1', '毛刺', 3]];
    await assert.rejects(parseFmeaWorkbook(Buffer.from('x')), /打不开/);
    await assert.rejects(parseFmeaWorkbook(await workbook({ 乙: BANDS })), /没找到 FMEA/);
    await assert.rejects(parseFmeaWorkbook(await workbook({ 甲: fmea })), /没找到频度评分表/);
    await assert.rejects(parseFmeaWorkbook(await workbook({ 甲: fmea, 乙: [BANDS[0], [1, '每千次首检', 5], [2, '每千次首检', 5]] })), /递增/);
    await assert.rejects(parseFmeaWorkbook(await workbook({ 甲: fmea, 乙: [BANDS[0], [1, '每千件', 5]] })), /口径/);
  });
});

describe('FMEA 核对接口（假世界）', () => {
  const origCwd = process.cwd();
  let dir = '';
  let base = '';
  let server: import('node:http').Server;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmea-'));
    process.chdir(dir);
    const app = express();
    app.use('/api/fmea', fmeaRouter());
    server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/fmea`;
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    resetCallBudgetForTests();
    for (const file of ['.agentpod_worlds.json', '.agentpod_world_policy.json']) fs.rmSync(path.join(dir, file), { force: true });
  });
  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const device = (id: string, faults: number) => ({
    equipment_id: id,
    reliability: { fault_history_available: true, operating_minutes: 6000, faults: Array(faults).fill({ component_id: 'SPINDLE-01', fault_type: 'wear' }) },
  });
  const writeWorld = (env: Record<string, string> = {}) => fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({
    worlds: [{
      id: 'mes', label: 'MES', type: 'mcp-world', command: process.execPath, args: [FAKE],
      env: {
        CARD: 'on', QUERY: 'on', ATTAINMENT: 'on', INSTANCE: 'plant-a', COMMITTED_MINUTE: '600',
        QUALITY_JSON: JSON.stringify({
          from: '2026-03-01T00:00:00-08:00', to: '2026-03-20T00:00:00-08:00',
          phenomena: { layers: { product: [{ key: 'WA-PART', first_inspections: 200, pareto: [{ phenomenon_code: 'BURR', phenomenon_name: '毛刺', defect_count: 20 }] }] } },
        }),
        EQUIPMENT_PAGES: JSON.stringify([[device('VMC-01', 1)], [device('VMC-02', 1)]]),
        ...env,
      },
    }],
  }));
  const check = async (init: RequestInit = {}, query = '?sample=1') => {
    const response = await fetch(`${base}/check${query}`, { method: 'POST', ...init });
    return { status: response.status, body: await response.json() };
  };

  it('未接入或未验证时拒绝；验证后翻完设备页，长窗口只取最近七天', async () => {
    assert.equal((await check()).status, 403);
    writeWorld();
    resetWorldRegistryForTests();
    assert.match((await check()).body.error, /连接验证/);
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const { status, body } = await check();
    assert.equal(status, 200, body.error);
    assert.equal(body.sample, true);
    const find = (id: string) => body.rows.find((item: { id: string }) => item.id === id);
    assert.equal(find('PF-01').verdict, 'higher');
    assert.deepEqual([find('PF-03').count, find('PF-03').exposure], [2, 200]);
    // 质量窗口 19 天，超过设备单次上限，起点移到终点前七天，时区偏移沿用来源
    assert.equal(body.windows.fault.from, '2026-03-13T00:00:00-08:00');
  });

  it('缺一类数据时另一类照常核对，并写明原因', async () => {
    writeWorld({ QUALITY: 'off' });
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const { body } = await check();
    assert.match(body.windows.phenomenon.reason, /没有提供缺陷现象/);
    assert.equal(body.rows.find((item: { id: string }) => item.id === 'PF-01').verdict, 'no_evidence');
    assert.equal(body.rows.find((item: { id: string }) => item.id === 'PF-03').count, 2);
  });

  it('没选文件、文件太大或格式不对返回 400；中文文件名不乱码；样例可下载后原样上传', async () => {
    writeWorld();
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    assert.equal((await check({}, '')).status, 400);
    const send = (content: BlobPart, name: string) => {
      const body = new FormData();
      body.append('file', new Blob([content]), name);
      return check({ body }, '');
    };
    assert.match((await send(new Uint8Array(5 * 1024 * 1024 + 1), 'a.xlsx')).body.error, /5 MB/);
    assert.equal((await send('不是表格', 'a.xlsx')).status, 400);
    const sample = await fetch(`${base}/sample`);
    const { status, body } = await send(await sample.arrayBuffer(), '铣削FMEA.xlsx');
    assert.equal(status, 200, body.error);
    assert.deepEqual([body.fileName, body.sample, body.rows.length], ['铣削FMEA.xlsx', true, 5]);
  });
});
