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
import { selectToolsForWorkflow } from '../server/harness/toolSelection.ts';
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
    assert.equal(skillOnly.length, 2);
    assert.equal(skillOnly.every((item) => item.status === 'unavailable'), true);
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
        operations: [{ id: 'mes.shift_capacity.snapshot', label: '快照', produces: 'shift_capacity_snapshot@2', disabledByPolicy: false, status: 'enabled' }],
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
        operations: [{ id: 'mes.shift_capacity.snapshot', label: '快照', produces: 'shift_capacity_snapshot@2', disabledByPolicy: false, status: 'enabled' }],
      }],
    };
    const ready = buildAnalysisCatalog(readyFacts);
    assert.equal(ready.length, 2);
    assert.equal(ready[0]?.status, 'available');
    // 达成分析的查询没有声明，不能因为班次产能可用就跟着可用
    assert.equal(ready.find((item) => item.id === 'shift-attainment')?.status, 'unavailable');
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
    assert.match(partial[0]?.reason ?? '', /班历文件不存在/);
    assert.match(partial[0]?.draft ?? '', /仅可读快照/);
    assert.doesNotMatch(partial[0]?.draft ?? '', /请先确认产线、班次/);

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
    // 一句话同时问新闻和工厂：两边的工具都要给（#271 第 4 项）；只问新闻时不带工厂工具
    const mixed = selectToolsForWorkflow('news_search', [], false, '今天有什么制造业新闻？我们工厂今天做了多少件，上一班怎么样？', 'auto');
    assert.equal(mixed.includes('world_query') && mixed.includes('web_search'), true);
    assert.equal(mixed.includes('emit_report_ui'), false, '看板会提前结束回答，新闻部分会丢');
    assert.equal(selectToolsForWorkflow('news_search', [], false, '今天有什么热搜？我们工厂上一班产量达成多少？', 'auto').includes('emit_report_ui'), false);
    assert.equal(selectToolsForWorkflow('news_search', [], false, '今天AI行业最新动态，我们工厂上一班产量达成多少', 'auto').includes('emit_report_ui'), false);
    assert.equal(selectToolsForWorkflow('news_search', [], false, '今天产线进展怎么样，画个柱状图', 'auto').includes('emit_report_ui'), true);
    assert.equal(selectToolsForWorkflow('news_search', [], false, '搜索一下 A 产线今天的停机记录，做个仪表盘', 'auto').includes('emit_report_ui'), true);
    assert.equal(selectToolsForWorkflow('news_search', [], false, '搜索一下 A 产线今天的停机记录', 'auto').includes('emit_report_ui'), true, '只问工厂时照常给看板');
    assert.equal(selectToolsForWorkflow('excel_sql_analysis', [], true, '按班次汇总这张表，取前 5 个', 'auto').includes('world_query'), false);
    assert.equal(selectToolsForWorkflow('session_summary', [], false, '总结刚才关于各班次产能的对话', 'auto').includes('emit_report_ui'), false);
    assert.equal(selectToolsForWorkflow('document_qa', [], false, '总结这份文档里的产量达成情况', 'auto', true).includes('world_query'), false);
    assert.equal(selectToolsForWorkflow('artifact_creation', [], false, '做一份班次交接要点的 PPT', 'auto').includes('emit_report_ui'), false, '看板会提前结束，文件就没有了');
    assert.equal(selectToolsForWorkflow('excel_sql_analysis', [], true, '这张表里的不良率按月汇总', 'auto').includes('world_query'), false);
    assert.equal(selectToolsForWorkflow('news_search', [], false, '今天产线进展怎么样，做个看板', 'auto').includes('emit_report_ui'), true, '没有问新闻时照常给看板');
    assert.equal(selectToolsForWorkflow('news_search', [], false, '今天有什么制造业新闻？', 'auto').includes('world_query'), false);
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

  it('缺班历、冲突和无效配置分开说明，缺产线不查询，同轮快照不重复读取', async () => {
    writeWorld(true, true);
    assert.equal((await testWorldConnection('mes'))?.ok, true);
    const missing = await listAnalyses();
    assert.equal(missing[0]?.status, 'partial');
    assert.match(missing[0]?.reason ?? '', /班历文件不存在/);

    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), '{');
    assert.match((await listAnalyses())[0]?.reason ?? '', /配置无效/);

    const site = {
      siteId: 'WA', worldIds: ['mes'], offset: '+08:00', productionDayStart: '06:00',
      shifts: [{ id: 'D1', label: '白班', start: '08:00', end: '16:00' }],
    };
    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), JSON.stringify({ sites: [{ ...site, offset: 'bad' }] }));
    assert.match((await listAnalyses())[0]?.reason ?? '', /配置无效/);

    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), JSON.stringify({ sites: [{ ...site, worldIds: ['other'] }] }));
    assert.match((await listAnalyses())[0]?.reason ?? '', /没有匹配/);

    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), JSON.stringify({ sites: [site, { ...site, siteId: 'WB' }] }));
    assert.match((await listAnalyses())[0]?.reason ?? '', /多份/);

    const registry = getWorldRegistry();
    let queries = 0;
    const original = registry.query.bind(registry);
    registry.query = async (...args) => {
      queries += 1;
      return original(...args);
    };
    await assert.rejects(runAnalysis('shift-capacity', { shift: 'D1', local_date: '2026-12-14' }), /缺少产线/);
    assert.equal(queries, 0);
    await assert.rejects(runAnalysis('shift-capacity', { line: 'L1' }), /班次判断不可用|多份/);
    assert.equal(queries, 0);

    const snap = await runAnalysis('shift-capacity', { line: 'L1', shift: 'D1', local_date: '2026-12-14' });
    assert.equal(queries, 1);
    assert.match(String(snap.shiftNote ?? ''), /多份/);
    assert.equal((snap.details as { line: string }).line, 'L1');

    const { runWorldTool, ReferenceLedger } = await import('../server/world/index.ts');
    const { SnapshotLedger } = await import('../server/world/snapshotLedger.ts');
    const stops = new Set<string>();
    const ctx = { refs: new ReferenceLedger(), snapshots: new SnapshotLedger(), calendarStops: stops };
    const call = { world_id: 'mes', operation: 'mes.shift_capacity.snapshot', arguments_json: JSON.stringify({ line: 'L1', shift: 'D1', local_date: '2026-12-14' }) };
    const first: any = await runWorldTool('world_query', call, ctx);
    assert.equal(first.ok, true);
    assert.equal(first.retry, false);
    assert.equal(queries, 2);
    const second: any = await runWorldTool('world_query', call, ctx);
    assert.equal(second.retry, false);
    assert.equal(second.ok, false);
    assert.equal('snapshot' in second, false);
    const reordered = await runWorldTool('world_query', {
      ...call, arguments_json: JSON.stringify({ shift: 'D1', local_date: '2026-12-14', line: 'L1' }),
    }, ctx);
    assert.deepEqual(reordered, second);
    assert.equal(stops.size, 1);
    assert.match(String(second.note ?? ''), /不再重复查询/);
    assert.equal(queries, 2);

    const excluded = selectToolsForWorkflow('general_qa', [], false, '看看 L1 产线班次产能', 'none');
    assert.equal(excluded.includes('world_query'), false);
    assert.deepEqual(applyAnalysisDraft('未发送的草稿', missing[0]?.draft ?? ''), { text: '未发送的草稿', preserved: true });

    fs.writeFileSync(path.join(dir, '.agentpod_site_calendar.json'), JSON.stringify({ sites: [site] }));
    const restored = await listAnalyses();
    assert.equal(restored[0]?.status, 'available');
    assert.match(restored[0]?.draft ?? '', /请先确认产线、班次/);
    const again: any = await runWorldTool('world_query', call, { refs: new ReferenceLedger(), snapshots: new SnapshotLedger(), calendarStops: new Set() });
    assert.equal(again.ok, true);
    assert.equal(again.retry, undefined);
    assert.equal(queries, 3);
  });
});
