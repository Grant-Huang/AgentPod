/** 终止（停止）测试：中止信号能取消进行中的模型请求，且 Direct 阶段被停止后不会创建后台任务 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { invokeGatewayModel } from '../server/gateway.ts';

process.env.AGENTPOD_TASKS_FILE = '';
process.env.AGENTPOD_ROUTE_LOG_FILE = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 假的慢速 OpenAI 兼容服务：延迟 delayMs 后才应答；记录请求是否被客户端中途断开 */
async function slowServer(delayMs: number, content: string) {
  const state = { requests: 0, closedEarly: 0 };
  const srv = http.createServer((req, res) => {
    // 上下文窗口探测（GET /models）：假服务不提供
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    state.requests++;
    req.resume();
    const timer = setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }, delayMs);
    res.on('close', () => {
      if (!res.writableEnded) {
        state.closedEarly++;
        clearTimeout(timer);
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, state, baseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1` };
}

describe('invokeGatewayModel 的取消信号', () => {
  it('abort 后立刻拒绝，并断开到模型的连接', async () => {
    const { srv, state, baseUrl } = await slowServer(3000, 'late');
    const ctrl = new AbortController();
    const t0 = Date.now();
    const p = invokeGatewayModel({
      endpoint: { provider: 'local', modelId: 'm', baseUrl },
      tier: 'lightweight',
      systemInstruction: 's',
      messages: [{ role: 'user', text: 'x' }],
      allowTools: false,
      signal: ctrl.signal,
    });
    setTimeout(() => ctrl.abort(), 100);
    await assert.rejects(p);
    assert.ok(Date.now() - t0 < 1500, '应在 abort 后立即返回，而不是等模型 3 秒');
    await sleep(50);
    assert.equal(state.closedEarly, 1, '服务端应看到连接被提前关闭');
    srv.close();
  });
});

describe('Direct 阶段被停止', () => {
  it('用户在 Direct 判定期间停止：不创建任务、不发 task_created', async () => {
    // 模型会回答“需要 native”——如果没有停止，本应创建后台任务
    const { srv, state, baseUrl } = await slowServer(400, '@@ROUTE native | 我来处理。');
    const settings: GatewaySettings = {
      ...DEFAULT_GATEWAY_SETTINGS,
      lightweight: { provider: 'local', modelId: 'm', baseUrl },
    };
    const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
    const events: StreamEvent[] = [];
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 100);
    await handleUserMessage({
      conversationId: 'stop-direct',
      messageId: 'm1',
      prompt: '随便聊聊最近的心情吧', // fastRoute 无法判定 → 走 Direct 单次调用
      history: [],
      settings,
      docIds: [],
      detach: true,
      emit: (e) => events.push(e),
      clientSignal: ctrl.signal,
    });
    const created = taskManager.list({ conversationId: 'stop-direct' }).length;
    const sawTask = events.some((e) => e.type === 'task_created');
    const sawText = events.some((e) => e.type === 'text_delta');
    if (created || sawTask) srv.close();
    assert.equal(created, 0, '不应创建任务');
    assert.ok(!sawTask);
    assert.ok(!sawText, '不应再输出确认语');
    await sleep(80); // 给服务端一点时间观察到连接断开
    srv.close();
    assert.equal(state.closedEarly, 1, '到模型的请求应被取消');
  });

  it('对照：不停止时同样的请求会创建后台任务', async () => {
    const { srv, baseUrl } = await slowServer(50, '@@ROUTE native | 我来处理。');
    const settings: GatewaySettings = {
      ...DEFAULT_GATEWAY_SETTINGS,
      lightweight: { provider: 'local', modelId: 'm', baseUrl },
      escalation: { provider: 'local', modelId: 'm', baseUrl },
    };
    const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
    const events: StreamEvent[] = [];
    await handleUserMessage({
      conversationId: 'no-stop',
      messageId: 'm1',
      prompt: '随便聊聊最近的心情吧',
      history: [],
      settings,
      docIds: [],
      detach: true,
      emit: (e) => events.push(e),
    });
    const created = events.find((e) => e.type === 'task_created') as any;
    assert.ok(created, '应创建任务');
    taskManager.cancel(created.task.taskId); // 清理，避免后台继续执行
    srv.close();
  });
});
