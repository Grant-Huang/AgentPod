/**
 * 缺口记录在主循环里的接线：假模型（脚本化的 OpenAI 兼容端点）驱动真实的 runHarnessSession，
 * 世界用真实的 stdio 假世界服务。验证 harness 里的几处接线：
 *  - 配了世界时，模型拿到 record_gap 和 world 工具，提示词里有记录规则；
 *  - 证据来自本轮真实的世界调用：没查过就记 → 被拒；查过再记 → 成功，事件里带结构化的 gap；
 *  - 每次分析的证据彼此独立：第二次分析同一缺口 → 合并计数 +1；
 *  - 对照实验里 record_gap 被拦截，不落账本。
 * 不访问网络；所有文件写在临时目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

// 各模块按 cwd 固定文件位置，所以先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gapharness-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', INSTANCE: 'plant-a' } }] }),
);
const { runHarnessSession } = await import('../server/harness.ts');
const { withSharedRun } = await import('../server/sharedResults.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { getGapLedger, setGapLedgerForTests, GapLedger } = await import('../server/world/gaps.ts');

type Call = { name: string; args: Record<string, unknown> };
/** 脚本化的假模型：第 n 次请求依次返回一个工具调用，脚本用完后返回最终回答。 */
async function scriptedModel(script: Call[]) {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      bodies.push(body);
      const step = bodies.length - 1;
      res.setHeader('content-type', 'application/json');
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
      if (step < script.length) {
        const c = script[step];
        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: `call_${step}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] } }], usage }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '已按现有数据回答，并说明了缺什么。' } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

const run = (url: string, events: StreamEvent[]) =>
  runHarnessSession({
    prompt: '上周哪台设备停机最多？为什么？',
    history: [],
    settings: {
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: url },
      escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: url },
      maxSteps: 8,
      sqlErrorThreshold: 2,
      autoEscalate: false,
    },
    emit: (e) => events.push(e),
  });

const GAP = { kind: 'supply', world_id: 'mes', need: '设备停机原因（按班次）', question: '上周哪台设备停机最多？为什么？', closest_operation_id: 'mes.downtime.read' };
const gapResults = (events: StreamEvent[]) => events.filter((e): e is Extract<StreamEvent, { type: 'tool_result' }> => e.type === 'tool_result' && e.tool === 'record_gap');

describe('record_gap 在主循环里的接线', () => {
  before(() => setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json'))));
  afterEach(() => {
    // 每个用例从空账本开始（世界连接可复用，不用每次重启子进程）
    setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json')));
    fs.rmSync(path.join(dir, '.agentpod_gaps.json'), { force: true });
    setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json')));
  });
  after(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('配了世界：模型拿到 record_gap 和 world 工具，提示词里有记录规则', async () => {
    const ep = await scriptedModel([]);
    try {
      await run(ep.url, []);
    } finally {
      ep.close();
    }
    const first = JSON.stringify(ep.bodies[0]);
    for (const t of ['world_list', 'world_describe', 'world_observe', 'world_poll', 'record_gap']) {
      assert.ok(first.includes(`"name":"${t}"`), `${t} 应在工具清单里`);
    }
    assert.match(first, /record_gap/);
    assert.match(first, /不要为了「最好能有」而记/);
  });

  it('查过卡片再记：成功，事件里带结构化的 gap，账本里有一条', async () => {
    const ep = await scriptedModel([
      { name: 'world_list', args: {} },
      { name: 'world_describe', args: { world_id: 'mes' } },
      { name: 'record_gap', args: GAP },
    ]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events);
    } finally {
      ep.close();
    }
    const r = gapResults(events);
    assert.equal(r.length, 1);
    assert.equal(r[0].ok, true);
    assert.deepEqual(
      { ...r[0].gap, id: typeof r[0].gap?.id },
      { id: 'string', kind: 'supply', need: '设备停机原因（按班次）', recorded: 'new', blockedCount: 1 },
    );
    assert.equal(getGapLedger().list().length, 1);
    assert.equal(getGapLedger().list()[0].closestOperationId, 'mes.downtime.read');
    // 工具调用事件是 record_gap 自己的类型，不会被当成 SQL
    assert.ok(events.some((e) => e.type === 'tool_call' && e.tool === 'record_gap'));
  });

  it('world_id 带首尾空格：读取成功后按去空格的编号登记，能照常记缺口', async () => {
    const ep = await scriptedModel([{ name: 'world_describe', args: { world_id: ' mes ' } }, { name: 'record_gap', args: GAP }]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events);
    } finally {
      ep.close();
    }
    assert.equal(gapResults(events)[0]?.ok, true, String(gapResults(events)[0]?.error));
  });

  it('没查过就记：被拒绝，事件里没有 gap，账本为空；模型收到原因', async () => {
    const ep = await scriptedModel([{ name: 'record_gap', args: GAP }]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events);
    } finally {
      ep.close();
    }
    const r = gapResults(events);
    assert.equal(r.length, 1);
    assert.equal(r[0].ok, false);
    assert.equal(r[0].gap, undefined);
    assert.match(String(r[0].error), /world_describe/);
    assert.equal(getGapLedger().list().length, 0);
    // 原因回给了模型（下一次请求里的 tool 消息）
    assert.match(JSON.stringify(ep.bodies[1]), /world_describe/);
  });

  it('每次分析的证据彼此独立：第二次分析记同一缺口 → 合并，次数 +1', async () => {
    const script = [{ name: 'world_describe', args: { world_id: 'mes' } }, { name: 'record_gap', args: GAP }];
    const all: StreamEvent[][] = [];
    for (let i = 0; i < 2; i++) {
      const ep = await scriptedModel(script);
      const events: StreamEvent[] = [];
      try {
        await run(ep.url, events);
      } finally {
        ep.close();
      }
      all.push(events);
    }
    assert.deepEqual(gapResults(all[0])[0].gap?.recorded, 'new');
    assert.equal(gapResults(all[1])[0].gap?.recorded, 'merged');
    assert.equal(gapResults(all[1])[0].gap?.blockedCount, 2);
    assert.equal(getGapLedger().list().length, 1);
    assert.equal(getGapLedger().list()[0].occurrences.length, 2);
  });

  it('同一次分析里重复记同一缺口：不重复计数', async () => {
    const ep = await scriptedModel([{ name: 'world_describe', args: { world_id: 'mes' } }, { name: 'record_gap', args: GAP }, { name: 'record_gap', args: GAP }]);
    const events: StreamEvent[] = [];
    try {
      await run(ep.url, events);
    } finally {
      ep.close();
    }
    const r = gapResults(events);
    assert.equal(r.length, 2);
    assert.equal(r[1].gap?.recorded, 'already_recorded_this_analysis');
    assert.equal(r[1].gap?.blockedCount, 1);
    assert.equal(getGapLedger().list()[0].blockedCount, 1);
  });

  it('对照实验里：record_gap 被拦截，不落账本，事件里记下本想做什么', async () => {
    const ep = await scriptedModel([{ name: 'world_describe', args: { world_id: 'mes' } }, { name: 'record_gap', args: GAP }]);
    const events: StreamEvent[] = [];
    try {
      await withSharedRun('run-compare', () => run(ep.url, events));
    } finally {
      ep.close();
    }
    assert.equal(getGapLedger().list().length, 0, '对照实验里不应写账本');
    const blocked = events.filter((e) => e.type === 'tool_result' && (e as any).blockedWrite);
    assert.equal(blocked.length, 1);
    assert.equal((blocked[0] as any).gap, undefined);
  });
});
