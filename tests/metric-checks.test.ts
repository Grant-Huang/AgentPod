/** 指标口径核对：候选只来自真实卡片，试读不落盘，来源变了核对就失效，导出能被 MOM-MCP 登记。世界是 stdio 假服务，模型是假的 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import express from 'express';
import type { MetricCheckView, MetricSearchResult, MetricTrial } from '../src/shared/metricChecks.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'metric-checks-'));
const origCwd = process.cwd();
process.chdir(root);
const file = process.env.AGENTPOD_METRIC_CHECKS_FILE = path.join(root, 'checks.json');
const world = (id: string, label: string, env: object = {}) => ({
  id, label, type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', BINDING: 'on', INSTANCE: 'plant-a', EVIDENCE: 'on', ...env },
});
const connect = (...worlds: object[]) => {
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds }));
  resetWorldRegistryForTests();
};

const { metricChecksRouter, samplesOf } = await import('../server/metricChecks.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');

/** 假模型：依次返回 replies，记下收到的清单 */
let replies: string[] = [];
let prompts: string[] = [];
const app = express();
app.use(express.json());
app.post('/v1/chat/completions', (req, res) => {
  prompts.push(req.body.messages.at(-1).content);
  const content = replies.shift() ?? '';
  if (!req.body.stream) return res.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  res.setHeader('Content-Type', 'text/event-stream');
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
app.use('/api/knowledge/metric-checks', metricChecksRouter());
const server = app.listen(0, '127.0.0.1');
const base = await new Promise<string>((resolve) =>
  server.once('listening', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const settings = { lightweight: { provider: 'local', modelId: 'm', baseUrl: `${base}/v1` } };

beforeEach(() => {
  fs.rmSync(file, { force: true });
  replies = [];
  prompts = [];
  connect(world('mes', '制造执行'));
});
after(async () => {
  server.close();
  await resetWorldRegistryForTests();
  delete process.env.AGENTPOD_METRIC_CHECKS_FILE;
  process.chdir(origCwd);
  fs.rmSync(root, { recursive: true, force: true });
});

async function api<T>(url: string, body?: object, method = body ? 'POST' : 'GET'): Promise<{ status: number; body: T & { error?: string } }> {
  const res = await fetch(`${base}/api/knowledge/metric-checks${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() };
}
const search = (metric = '工单总数', definition = '当天全部工单') => api<MetricSearchResult>('/search', { metric, definition, settings });
/** 清单里含某段文字的那一行的序号 */
const numberOf = (prompt: string, s: string) => Number(prompt.split('\n').find((line) => /^\d+\. /.test(line) && line.includes(s))!.split('.')[0]);
const picks = (...n: number[]) => JSON.stringify({ picks: n.map((x) => ({ n: x, reason: '含工单总数' })) });

const target = { worldId: 'mes', operation: 'mes.work_order.read_summary', field: 'total' };
const check = (extra: object = {}) => api<MetricCheckView>('', {
  ...target, metric: '工单总数', definition: '当天全部工单', filter: '不含返工单', result: 'match', difference: '', checkedBy: 'FDE-7', ...extra,
});

describe('指标口径核对', () => {
  it('分两步让模型按序号挑，候选取自卡片，编造的序号不算', async () => {
    // 先跑一次拿到清单里的序号
    replies = [picks(1), picks(1)];
    await search();
    const op = numberOf(prompts[0]!, '读工单汇总');
    prompts = [];
    replies = [picks(op, 999), picks(1, 1)];
    const { body } = await search();
    assert.equal(body.by, 'model');
    assert.deepEqual(body.candidates.map((c) => [c.worldId, c.operation, c.field.name, c.reason]), [['mes', target.operation, 'total', '含工单总数']]);
    assert.equal(body.candidates[0]!.inEvidencePack, true);
    assert.equal(body.connectorTask, null);
    assert.ok(!prompts[1]!.includes('按工单号找工单'), '第二步只给入选的查询');
  });

  it('模型输出不可信时按文字相似度找并说明；模型明确说没有才生成连接器任务', async () => {
    replies = ['不是 JSON'];
    const fallback = (await search()).body;
    assert.equal(fallback.by, 'text');
    assert.equal(fallback.candidates[0]!.field.name, 'total');
    replies = [picks(999)];
    assert.equal((await search()).body.by, 'text');

    replies = ['{"picks":[]}'];
    const none = (await search('客户投诉数', '售后系统登记的投诉')).body;
    assert.deepEqual([none.by, none.candidates.length], ['model', 0]);
    assert.match(none.connectorTask!, /客户投诉数[\s\S]*没有合适的字段/);
  });

  it('来源发布的业务知识不是数据，不当候选', async () => {
    connect(world('mes', '制造执行', { KNOWLEDGE: path.join(root, 'knowledge.json') }));
    await search();
    assert.ok(prompts[0]!.includes('读工单汇总'));
    assert.ok(!prompts[0]!.includes('业务知识'));
  });

  it('读不到的来源要列出来', async () => {
    connect(world('mes', '制造执行'), { ...world('erp', '订单系统'), command: '/no/such/program' });
    replies = ['{"picks":[]}'];
    const { body } = await search();
    assert.deepEqual(body.unavailable, ['订单系统']);
    assert.match(body.connectorTask!, /订单系统/);
  });

  it('试读返回字段值和出处，不写入文件；参数不对时给出原因', async () => {
    const ok = await api<MetricTrial>('/trial', { ...target, arguments: { detail: 'summary' } });
    assert.equal(ok.status, 200, ok.body.error);
    assert.equal(ok.body.samples.length, 1);
    assert.match(ok.body.samples[0]!.value, /^\d+$/);
    assert.match(ok.body.source, /OpenMES/);
    assert.ok(ok.body.times.length > 0);
    assert.equal(fs.existsSync(file), false);
    const bad = await api('/trial', { ...target, arguments: { detail: 'everything' } });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error!, /试读失败/);
    assert.equal((await api('/trial', { ...target, field: 'none' })).status, 400);
  });

  it('按路径取值：数组逐条展开，带上同一条记录的其他内容', () => {
    const data = { site: 'A', items: [{ id: 'M1', state: 'down', window: { issued: 3 } }, { id: 'M2', gap: true, window: { issued: 0 } }, { id: 'M3', state: null }] };
    const state = samplesOf(data, 'items.state');
    assert.deepEqual([state.records, state.withField, state.samples.map((s) => s.value)], [3, 2, ['down', '空值']]);
    assert.match(state.samples[0]!.context, /id=M1/);
    assert.deepEqual(samplesOf(data, 'items.window.issued').samples.map((s) => s.value), ['3', '0']);
    assert.deepEqual(samplesOf(data, 'items.none').samples, []);
    assert.deepEqual(samplesOf({ items: [] }, 'items.state'), { records: 0, withField: 0, samples: [] });
    // 一种取值占满前几条时，别的取值也要看得到
    const many = { items: [...Array.from({ length: 10 }, () => ({ s: 'running' })), { s: 'fault' }] };
    assert.deepEqual(samplesOf(many, 'items.s').samples.map((s) => s.value), ['running', 'fault', 'running', 'running', 'running']);
  });

  it('必填项把关；再次核对沿用编号；导出带筛选条件和字段说明', async () => {
    for (const bad of [{ checkedBy: '' }, { result: 'maybe' }, { result: 'mismatch' }, { definition: 'x'.repeat(201) }, { field: 'none' }]) {
      assert.equal((await check(bad)).status, 400, JSON.stringify(bad));
    }
    const first = await check();
    assert.equal(first.status, 200, first.body.error);
    const second = await check({ result: 'mismatch', difference: '来源含返工单' });
    assert.equal(second.body.id, first.body.id);
    const list = (await api<MetricCheckView[]>('')).body;
    assert.deepEqual(list.map((c) => [c.result, c.state]), [['mismatch', 'current']]);

    const { body } = await api<{ format: string; records: Array<Record<string, unknown>> }>('/export');
    assert.equal(body.format, 'agentpod-metric-checks');
    const { confirmed_at, ...row } = body.records[0]!;
    assert.ok(confirmed_at);
    assert.deepEqual(row, {
      record_id: first.body.id, operation: target.operation, field: 'total', metric: '工单总数',
      definition: '当天全部工单；筛选条件：不含返工单；与来源的差异：来源含返工单', status: 'mismatch', binding: 'plant-a',
      mapping_version: '0.1', field_definition: { name: 'total', type: 'integer', meaning: '工单总数' }, confirmed_by: 'FDE-7',
    });
    await api(`/${first.body.id}`, undefined, 'DELETE');
    assert.deepEqual((await api<MetricCheckView[]>('')).body, []);
  });

  it('绑定变了就失效且不导出；读不到来源时说无法判断', async () => {
    await check();
    connect(world('mes', '制造执行', { BINDING_ID: 'plant-b' }));
    assert.equal((await api<MetricCheckView[]>('')).body[0]!.state, 'stale');
    assert.deepEqual((await api<{ records: unknown[] }>('/export')).body.records, []);
    connect({ ...world('mes', '制造执行'), command: '/no/such/program' });
    assert.equal((await api<MetricCheckView[]>('')).body[0]!.state, 'unknown');
  });

  it('证据包用不到的查询可以记录，但不导出', async () => {
    const res = await check({ operation: 'mes.work_order.find', field: 'reference' });
    assert.equal(res.status, 200, res.body.error);
    const [item] = (await api<MetricCheckView[]>('')).body;
    assert.deepEqual([item!.state, item!.exportable], ['current', false]);
    assert.deepEqual((await api<{ records: unknown[] }>('/export')).body.records, []);
  });

  it('来源没有公开绑定编号时不能登记', async () => {
    connect(world('mes', '制造执行', { BINDING: 'off' }));
    const res = await check();
    assert.equal(res.status, 400);
    assert.match(res.body.error!, /绑定编号/);
  });
});
