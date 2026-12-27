/**
 * 会话侧的「时间基」规则（issue #150，部署复测 #143 的观察）。
 *
 * 背景：仿真和实时来源的时刻写法相同（带偏移的 RFC 3339），也有来源仍按「运行虚拟分钟」计。桌面设计器已有同类规则（#145），
 * 这里守住会话这一侧：
 *  - 会话提示词里有规则（不写死具体时间基名称，对任何来源通用）；
 *  - world_query 的工具说明里同步有一句，让模型读结果时就留意 time_base；
 *  - 回包里的 data.time_base 原样交到模型手里（不被裁剪、不被改写），卡片字段里的时间基说明也送到。
 * 提示词只能压低误读，不保证；真实模型是否照做要在部署环境用真实会话验收（#150）。
 * 不访问网络；所有文件写在临时目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const FIND = 'mes.work_order.find';
const DELAY = 'mes.work_order.read_delay';

// 各模块按 cwd 固定文件位置，所以先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timebasis-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', TIME_BASE: 'on', INSTANCE: 'plant-a' } }] }),
);
const { runHarnessSession } = await import('../server/harness.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { capQueryData } = await import('../server/world/tools.ts');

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
        res.end(JSON.stringify({ choices: [{ message: { content: '已按现有数据回答。' } }], usage }));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as any).port}/v1`, bodies, close: () => { server.closeAllConnections?.(); server.close(); } };
}

async function one(script: Call[]) {
  const ep = await scriptedModel(script);
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt: '工单 WO-1 是否迟交、迟了多久？',
      history: [],
      settings: {
        lightweight: { provider: 'local', modelId: 'light-m', baseUrl: ep.url },
        escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: ep.url },
        maxSteps: 8,
        sqlErrorThreshold: 2,
        autoEscalate: false,
      },
      emit: (e) => events.push(e),
    });
  } finally {
    ep.close();
  }
  return { events, bodies: ep.bodies };
}

const find = (n: string): Call => ({ name: 'world_query', args: { world_id: 'mes', operation: FIND, arguments_json: JSON.stringify({ order_number: n }) } });
const delay = (reference: string): Call => ({ name: 'world_query', args: { world_id: 'mes', operation: DELAY, arguments_json: JSON.stringify({ reference }) } });

describe('会话侧：外部数据的时间基', () => {
  after(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('会话提示词要求按来源钟点说明时间、标明仿真、不重算时区、不编造日期', async () => {
    const { bodies } = await one([]);
    const system = String(bodies[0].messages.find((m: any) => m.role === 'system')?.content ?? '');
    assert.match(system, /time_base/);
    assert.match(system, /原样写出这个时间基/);
    assert.match(system, /不要换算成日期或钟点/);
    assert.match(system, /不要用本机或浏览器时区规则重算/);
    assert.match(system, /time_context\.kind 为 run 时必须说明是仿真数据/);
    assert.match(system, /不得编造/);
    assert.ok(!system.includes('run_virtual_minute'), '规则要对任何来源通用，具体时间基由来源在回包或字段说明里给');
  });

  it('world_query 的工具说明里同步有这条规则', async () => {
    const { bodies } = await one([]);
    const tool = (bodies[0].tools as any[]).find((t) => t.function?.name === 'world_query');
    assert.ok(tool, 'world_query 应在工具清单里');
    assert.match(String(tool.function.description), /time_base/);
    assert.match(String(tool.function.description), /you must say the data is simulated/);
    assert.match(String(tool.function.description), /never reproject it with the client tzdb/);
  });

  it('回包里的 data.time_base 原样交到模型手里；卡片字段里的时间基说明也送到', async () => {
    const { events, bodies } = await one([{ name: 'world_describe', args: { world_id: 'mes', operation_id: DELAY } }, find('WO-1'), delay('ref-WO-1')]);
    assert.ok(events.some((e) => e.type === 'tool_result' && e.tool === 'world_query' && e.ok === true));
    assert.ok(events.some((e) => e.type === 'tool_result' && e.tool === 'world_query' &&
      /plant-a.*r-1.*来源时间.*口径未声明.*证据 [a-f0-9]{16}.*未重新核验/.test(e.detail ?? '')));
    const sent = bodies[bodies.length - 1].messages as any[];
    // 精确取 read_delay 那条工具回包（不能只在整段请求里找词：提示词、字段说明里也有这些词，会让断言空转）
    const toolMsgs = sent.filter((m) => m.role === 'tool').map((m) => JSON.parse(String(m.content)));
    const delayResult = toolMsgs.find((m) => m.operation === DELAY);
    assert.ok(delayResult, '模型收到了 read_delay 的结果');
    assert.equal(delayResult.time_base, 'rfc3339');
    assert.equal(delayResult.data.time_base, 'rfc3339', '回包里的时间基没有被裁剪或改写');
    assert.equal(delayResult.data.evidence.late_seconds, 3600, '其余数据照常');
    // world_describe 带 operation_id 看字段详情时，字段说明里的时间基也送到了模型手里
    const described = toolMsgs.find((m) => m.operations?.some?.((o: any) => o.id === DELAY && o.fields));
    assert.ok(described, 'world_describe 返回了字段详情');
    assert.match(JSON.stringify(described), /时间基；时刻都带站点时区偏移，固定为 rfc3339/);
  });

  it('结果超长被裁剪时，time_base 这类标量字段仍保留（只缩短数组）', () => {
    const big = { time_base: 'rfc3339', rows: Array.from({ length: 4000 }, (_, i) => ({ i, pad: 'x'.repeat(40) })) };
    const r = capQueryData(big);
    assert.equal(r.truncated, true);
    assert.equal(r.omitted, false);
    assert.equal(r.data.time_base, 'rfc3339');
  });
});
