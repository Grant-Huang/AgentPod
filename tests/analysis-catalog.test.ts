/**
 * #263：分析目录按验证结果给状态；技能和文档不能单独变成可用；
 * 限定范围运行班次分析；关闭查询后拒绝；排除企业资产时不带入历史回答。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import {
  applyAnalysisDraft,
  buildAnalysisCatalog,
  filterAnalysisCatalog,
  historyForEnterpriseScope,
} from '../src/shared/analysisCatalog.ts';
import { analysisRouter, listAnalyses, runAnalysis } from '../server/analysisCatalog.ts';
import { selectToolsForWorkflow } from '../server/harness.ts';
import { recordAccessVerification, resetCallBudgetForTests } from '../server/world/callBudget.ts';
import { getWorldRegistry } from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { testWorldConnection } from '../server/world/connectionTest.ts';
import { BASELINE, snapshot } from './fixtures/scenario-shift-capacity.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

describe('分析目录判定', () => {
  it('只安装技能或只有文档时不可用，验证后只出现一条', () => {
    const skillOnly = buildAnalysisCatalog({
      skillInstalled: true,
      documentCount: 0,
      worlds: [{
        worldId: 'mes',
        label: 'MES',
        domain: 'mes',
        status: 'ok',
        verification: 'passed',
        calendarConfigured: true,
        operations: [],
      }],
    });
    assert.equal(skillOnly.length, 1);
    assert.equal(skillOnly[0]?.status, 'unavailable');
    assert.match(skillOnly[0]?.reason ?? '', /技能只提供方法/);

    const documentsOnly = buildAnalysisCatalog({ skillInstalled: false, documentCount: 2, worlds: [] });
    assert.equal(documentsOnly[0]?.status, 'unavailable');
    assert.match(documentsOnly[0]?.reason ?? '', /只有文档/);

    const pending = buildAnalysisCatalog({
      skillInstalled: true,
      documentCount: 0,
      worlds: [{
        worldId: 'mes',
        label: 'MES',
        domain: 'mes',
        status: 'ok',
        verification: 'untested',
        calendarConfigured: true,
        operations: [{ id: 'mes.shift_capacity.snapshot', label: '快照', produces: 'shift_capacity_snapshot@1', disabledByPolicy: false, status: 'enabled' }],
      }],
    });
    assert.equal(pending[0]?.status, 'pending');

    const readyFacts = {
      skillInstalled: true,
      documentCount: 0,
      worlds: [{
        worldId: 'mes',
        label: 'MES',
        domain: 'mes',
        status: 'ok' as const,
        verification: 'passed' as const,
        calendarConfigured: true,
        operations: [{ id: 'mes.shift_capacity.snapshot', label: '快照', produces: 'shift_capacity_snapshot@1', disabledByPolicy: false, status: 'enabled' }],
      }],
    };
    const ready = buildAnalysisCatalog(readyFacts);
    assert.equal(ready.length, 1);
    assert.equal(ready[0]?.status, 'available');
    assert.equal(filterAnalysisCatalog(ready, { status: 'available', domain: 'mes', text: '班次' }).length, 1);
    assert.equal(buildAnalysisCatalog(readyFacts).filter((item) => item.id === 'shift-capacity').length, 1);
  });

  it('已有草稿不被分析问题覆盖，排除企业资产时丢掉助手历史', () => {
    assert.deepEqual(applyAnalysisDraft('未发送的草稿', '班次问题'), { text: '未发送的草稿', preserved: true });
    assert.equal(applyAnalysisDraft('  ', '班次问题').preserved, false);
    const history = [
      { role: 'user' as const, content: '上一问' },
      { role: 'assistant' as const, content: '上次班次产量 120' },
    ];
    assert.deepEqual(historyForEnterpriseScope(history, 'none'), []);
    assert.equal(historyForEnterpriseScope(history, 'auto').length, 2);
  });
});

describe('分析目录接口与限定范围运行', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyses-'));
    process.chdir(dir);
    const app = express();
    app.use(express.json());
    app.use('/api/analyses', analysisRouter());
    server = await new Promise((resolve) => {
      const started = app.listen(0, '127.0.0.1', () => resolve(started));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    resetCallBudgetForTests();
    for (const file of ['.agentpod_worlds.json', '.agentpod_world_policy.json', '.agentpod_site_calendar.json']) {
      fs.rmSync(path.join(dir, file), { force: true });
    }
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeWorld = (snapshotOn: boolean, scoped = false) => {
    fs.writeFileSync(path.join(dir, '.agentpod_worlds.json'), JSON.stringify({
      worlds: [{
        id: 'mes',
        label: 'MES',
        type: 'mcp-world',
        command: process.execPath,
        args: [FAKE],
        env: {
          SCOPED_SNAPSHOT: scoped ? 'on' : 'off',
          CARD: 'on',
          QUERY: 'on',
          SNAPSHOT: snapshotOn ? 'on' : 'off',
          SNAPSHOT_JSON: JSON.stringify(snapshot({ currentAllocation: BASELINE })),
          INSTANCE: 'plant-a',
        },
      }],
    }));
  };

  it('空中心没有可用分析；补上并验证快照后条目出现，关闭查询后运行被拒绝', async () => {
    const empty = await fetch(`${url}/api/analyses`).then((response) => response.json()) as { items: Array<{ status: string }> };
    assert.equal(empty.items.every((item) => item.status !== 'available'), true);

    writeWorld(false);
    const missing = await listAnalyses();
    assert.equal(missing[0]?.status, 'unavailable');

    writeWorld(true);
    resetWorldRegistryForTests();
    const untested = await listAnalyses();
    assert.equal(untested[0]?.status, 'pending');
    assert.equal(untested.filter((item) => item.id === 'shift-capacity').length, 1);

    const report = await testWorldConnection('mes');
    assert.equal(report?.ok, true);
    const partial = await listAnalyses();
    assert.equal(partial[0]?.status, 'partial');

    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), JSON.stringify({
      sites: [{
        siteId: 'WA',
        worldIds: ['mes'],
        offset: '+08:00',
        productionDayStart: '06:00',
        shifts: [{ id: 'D1', label: '白班', start: '08:00', end: '16:00' }],
      }],
    }));
    const available = await listAnalyses();
    assert.equal(available[0]?.status, 'available');

    const ran = await runAnalysis('shift-capacity', { line: 'L1', shift: 'D1' });
    assert.equal(ran.source, 'OpenMES（plant-a）');
    assert.equal((ran.time as { asOf: string | null }).asOf, '2026-12-11T00:00:00Z');
    assert.equal((ran.details as { line: string; processCount: number }).line, 'L1');
    assert.ok((ran.details as { processCount: number }).processCount > 0);
    await assert.rejects(runAnalysis('shift-capacity', { line: 'L9' }), /限定范围/);

    await getWorldRegistry().setOperationEnabled('mes', 'mes.shift_capacity.snapshot', false);
    const blocked = await fetch(`${url}/api/analyses/shift-capacity/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line: 'L1' }),
    });
    assert.equal(blocked.status, 403);

    const tools = selectToolsForWorkflow('general_qa', [], false, '看看 L1 产线班次产能', 'none');
    assert.equal(tools.includes('world_query'), false);
    const autoTools = selectToolsForWorkflow('general_qa', [], false, '看看 L1 产线班次产能', 'auto');
    assert.equal(autoTools.includes('world_query'), true);
  });

  it('按 MOM-MCP 三个必填参数查询，拒绝日期错配、资产排除和失效的验证', async () => {
    writeWorld(true, true);
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const run = (body: Record<string, unknown>) => fetch(`${url}/api/analyses/shift-capacity/run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const scope = { line: 'L1', shift: 'D1', local_date: '2026-12-14' };
    assert.equal((await run({ ...scope, enterpriseAssets: 'none' })).status, 403);
    assert.equal((await run({ ...scope, shift: 2 })).status, 400);
    assert.equal((await run({ ...scope, local_date: undefined })).status, 400);
    assert.equal((await run({ ...scope, local_date: '2026-12-15' })).status, 400);
    const response = await run(scope);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.scope, scope);
    assert.equal(result.capacity.lineCapacity, 105);
    assert.equal(result.capacity.gap, 25);
    const registry = getWorldRegistry();
    recordAccessVerification('mes', false, registry.verificationKey('mes'));
    assert.equal((await run(scope)).status, 403);
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    assert.equal((await run(scope)).status, 200);
    await registry.refresh('mes');
    assert.equal((await listAnalyses())[0].status, 'pending');
  });
});
