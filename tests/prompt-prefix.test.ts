/**
 * 同一轮里，后一步的请求必须以前一步的请求为前缀（系统提示词、工具说明、已有消息都不变），
 * 模型服务才能复用已读过的部分。实测：前缀一变，本地 9B 每步要从头重读 7,000 到 15,000 词元，多花 20 到 60 秒，
 * “新闻 + 工厂”混问因此撞上 420 秒总时限。用假模型和假世界服务驱动真实主循环，不访问外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptprefix-'));
process.chdir(dir);
fs.writeFileSync(
  path.join(dir, '.agentpod_worlds.json'),
  JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a' } }] }),
);
const { runHarnessSession } = await import('../server/harness.ts');
const { withStatusNotes } = await import('../server/harness/modelCall.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');

after(async () => {
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('请求前缀保持不变', () => {
  it('多步查询：系统提示词和工具不变，消息只追加；进度附在最新一条上，旧的不改', async () => {
    const order = { world_id: 'mes', operation: 'mes.work_order.find', arguments_json: JSON.stringify({ order_number: 'WO-1' }) };
    const script = [{ name: 'world_list', args: {} }, { name: 'world_query', args: order }, { name: 'world_list', args: {} }, undefined];
    const bodies: any[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        bodies.push(JSON.parse(raw));
        const call = script[Math.min(bodies.length, script.length) - 1];
        const message = call
          ? { content: '', tool_calls: [{ id: `c${bodies.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
          : { content: '查询到工单。' };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` };
    let tick = 0;
    try {
      await runHarnessSession({
        prompt: '查询工单 WO-1', history: [], tokenLimit: 200_000,
        // 每次调用都返回不同的进度，和真实计时一样
        feedback: (step) => `已用 ${++tick} 秒 · ${step}`,
        settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 6, sqlErrorThreshold: 2, autoEscalate: false },
        emit: () => {},
      });
    } finally {
      server.closeAllConnections();
      server.close();
    }

    assert.equal(bodies.length, 4);
    for (let i = 1; i < bodies.length; i++) {
      const [prev, next] = [bodies[i - 1], bodies[i]];
      assert.deepEqual(next.tools, prev.tools, `第 ${i + 1} 步的工具说明变了`);
      assert.deepEqual(next.messages.slice(0, prev.messages.length), prev.messages, `第 ${i + 1} 步改动了已发送的内容`);
      assert.match(next.messages.at(-1).content, new RegExp(`run_status.*第 ${i + 1} 步`), '模型仍要看到当前进度');
    }
    assert.doesNotMatch(bodies[0].messages[0].content, /已用 \d+ 秒/);
  });

  it('进度只写在副本上；提醒消息接在正文后，数组结果和其他消息不动', () => {
    const conversation = [
      { role: 'user' as const, text: '请查询' },
      { role: 'tool' as const, toolResult: { ok: true } },
      { role: 'tool' as const, toolResult: [1] },
    ];
    const statusNotes = new WeakMap<object, string>(conversation.map((m) => [m, '第 2 步']));
    const out = withStatusNotes({ conversation, statusNotes }, conversation);
    assert.equal(out[0].text, '请查询\n\n【运行状态】第 2 步');
    assert.deepEqual(out[1].toolResult, { ok: true, run_status: '第 2 步' });
    assert.deepEqual(out[2].toolResult, [1]);
    assert.deepEqual(conversation[1].toolResult, { ok: true });
  });
});
