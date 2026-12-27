// 智谱 GLM / MiniMax 的 thinking 参数（依据官方文档）与 MiniMax 的 reasoning_content 回传。
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel } from '../server/gateway.ts';
import { resolveThinking } from '../server/thinking.ts';

const z = (modelId: string, tier: 'lightweight' | 'escalation', thinking?: string) =>
  resolveThinking({ provider: 'zhipu', modelId, ...(thinking ? { thinking } : {}) } as any, tier);
const m = (modelId: string, tier: 'lightweight' | 'escalation', thinking?: string) =>
  resolveThinking({ provider: 'minimax', modelId, ...(thinking ? { thinking } : {}) } as any, tier);

describe('智谱 GLM thinking', () => {
  it('GLM-5.2：轻量 disabled；重推理 enabled + high；可手动选 max', () => {
    assert.deepEqual(z('glm-5.2', 'lightweight').patch, { thinking: { type: 'disabled' } });
    assert.deepEqual(z('glm-5.2', 'escalation').patch, { thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    assert.equal((z('glm-5.2', 'escalation', 'max').patch as any).reasoning_effort, 'max');
  });

  it('GLM-5.4 / 5.3：不能关闭，off 降级为 low，且不会发送 disabled', () => {
    const r = z('glm-5.4', 'lightweight');
    assert.equal(r.applied, 'low');
    assert.equal(r.clamped, true);
    assert.deepEqual(r.patch, { thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    assert.equal(JSON.stringify(r.patch).includes('disabled'), false);
    assert.equal((z('glm-5.3-flash', 'escalation').patch as any).reasoning_effort, 'high');
    // medium 不在 low/high/max 里，等距取更高档
    assert.equal((z('glm-5.4', 'escalation', 'medium').patch as any).reasoning_effort, 'high');
  });

  it('GLM-4.7 / 4.5V：强制思考，默认不下发任何参数，手动选择才发 enabled，永远不发 disabled', () => {
    const d = z('glm-4.7', 'lightweight');
    assert.equal(d.known, true);
    assert.equal(d.willSend, false);
    assert.equal(d.patch, undefined);
    assert.deepEqual(z('glm-4.7', 'lightweight', 'off').patch, { thinking: { type: 'enabled' } });
  });

  it('GLM-5 / 5.1 / 4.6 等：只有开/关，没有强度参数', () => {
    for (const id of ['glm-5', 'glm-5.1', 'glm-5-turbo', 'glm-4.6']) {
      assert.deepEqual(z(id, 'lightweight').patch, { thinking: { type: 'disabled' } }, id);
      const heavy = z(id, 'escalation', 'max').patch as any;
      assert.deepEqual(heavy, { thinking: { type: 'enabled' } }, id);
      assert.equal('reasoning_effort' in heavy, false, id);
    }
  });

  it('GLM-4.5-Air（实测）：轻量档关闭思考，重推理档开启', () => {
    assert.deepEqual(z('glm-4.5-air', 'lightweight').patch, { thinking: { type: 'disabled' } });
    assert.deepEqual(z('glm-4.5-air', 'escalation').patch, { thinking: { type: 'enabled' } });
  });

  it('文档未收录的型号不发送任何思考参数', () => {
    assert.equal(z('glm-4.5-airx', 'escalation').known, false);
    assert.equal(z('glm-4.5-airx', 'escalation').patch, undefined);
  });
});

describe('MiniMax thinking', () => {
  it('M3.1-Flash / M4：强制开启，off 降级为 low，不发 disabled；重推理 high', () => {
    const l = m('MiniMax-M3.1-Flash', 'lightweight');
    assert.equal(l.applied, 'low');
    assert.equal(l.clamped, true);
    assert.deepEqual(l.patch, { thinking: { type: 'adaptive' }, reasoning_effort: 'low' });
    assert.deepEqual(m('MiniMax-M3.1-Flash', 'escalation').patch, { thinking: { type: 'adaptive' }, reasoning_effort: 'high' });
    assert.equal((m('MiniMax-M4', 'escalation', 'max').patch as any).reasoning_effort, 'max');
    for (const id of ['MiniMax-M3.1-Flash', 'MiniMax-M4']) {
      assert.equal(JSON.stringify(m(id, 'lightweight', 'off').patch).includes('disabled'), false, id);
    }
  });

  it('M3：可关闭，没有强度参数', () => {
    assert.deepEqual(m('MiniMax-M3', 'lightweight').patch, { thinking: { type: 'disabled' } });
    assert.deepEqual(m('MiniMax-M3', 'escalation').patch, { thinking: { type: 'adaptive' } });
  });

  it('文档未收录的 M2 系列不发送任何思考参数', () => {
    assert.equal(m('MiniMax-M2.7', 'escalation').known, false);
  });
});

// ───────── 请求体与回传（假服务）─────────
type Req = Record<string, any>;
let server: http.Server;
let baseUrl = '';
const seen: Req[] = [];
const prev = { MINIMAX_API_KEY: process.env.MINIMAX_API_KEY, ZHIPU_API_KEY: process.env.ZHIPU_API_KEY };

before(async () => {
  process.env.MINIMAX_API_KEY = 'mk';
  process.env.ZHIPU_API_KEY = 'zk';
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'answer',
                reasoning_content: 'T-H-O-U-G-H-T',
                tool_calls: [{ id: 'c1', function: { name: 'run_sql', arguments: '{"sql":"select 1","purpose":"x"}' } }],
              },
            },
          ],
        })
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
});

after(() => {
  server.close();
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete (process.env as any)[k];
    else (process.env as any)[k] = v;
  }
});

const call = (provider: string, modelId: string, tier: 'lightweight' | 'escalation', messages: any[] = [{ role: 'user', text: 'q' }]) =>
  invokeGatewayModel({
    endpoint: { provider, modelId, baseUrl } as any,
    tier,
    systemInstruction: 's',
    messages,
    allowTools: true,
    enabledTools: ['run_sql'],
  } as any);

describe('请求体与推理内容回传', () => {
  it('MiniMax：请求带 thinking / reasoning_effort / reasoning_split，并采集 reasoning_content', async () => {
    seen.length = 0;
    const r = await call('minimax', 'MiniMax-M3.1-Flash', 'escalation');
    assert.deepEqual(seen[0].thinking, { type: 'adaptive' });
    assert.equal(seen[0].reasoning_effort, 'high');
    assert.equal(seen[0].reasoning_split, true);
    assert.deepEqual(r.reasoning, { provider: 'minimax', text: 'T-H-O-U-G-H-T' });
    assert.equal(r.text, 'answer'); // 思考内容不混进给用户的回答
  });

  it('MiniMax：推理内容随 tool_calls 回传；缺失时不会为了兜底而关闭思考（M4 / M3.1-Flash 不能关）', async () => {
    seen.length = 0;
    const first = await call('minimax', 'MiniMax-M3.1-Flash', 'escalation');
    const history = (reasoning: any) => [
      { role: 'user', text: 'q' },
      { role: 'assistant', text: first.text, assistantToolCalls: first.toolCalls, assistantReasoning: reasoning },
      { role: 'tool', toolCallId: 'c1', toolName: 'run_sql', toolResult: { ok: true } },
    ];
    await call('minimax', 'MiniMax-M3.1-Flash', 'escalation', history(first.reasoning));
    const sent = (seen[1].messages as Req[]).find((x) => x.role === 'assistant')!;
    assert.equal(sent.reasoning_content, 'T-H-O-U-G-H-T');

    // 缺失（或来自别家）：不回传，也不发送 disabled
    await call('minimax', 'MiniMax-M3.1-Flash', 'escalation', history({ provider: 'deepseek', text: 'OTHER-VENDOR' }));
    assert.ok(!JSON.stringify(seen[2]).includes('OTHER-VENDOR'), '别家的推理内容不得外发');
    assert.deepEqual(seen[2].thinking, { type: 'adaptive' });
  });

  it('智谱：请求带 thinking / reasoning_effort；文档没有回传要求，不采集、不回传 reasoning_content', async () => {
    seen.length = 0;
    const r = await call('zhipu', 'glm-5.2', 'escalation');
    assert.deepEqual(seen[0].thinking, { type: 'enabled' });
    assert.equal(seen[0].reasoning_effort, 'high');
    assert.equal(r.reasoning, undefined);
    await call('zhipu', 'glm-5.2', 'escalation', [
      { role: 'user', text: 'q' },
      { role: 'assistant', text: '', assistantToolCalls: r.toolCalls, assistantReasoning: { provider: 'zhipu', text: 'ZHIPU-THOUGHT' } },
      { role: 'tool', toolCallId: 'c1', toolName: 'run_sql', toolResult: {} },
    ]);
    assert.ok(!JSON.stringify(seen[1]).includes('ZHIPU-THOUGHT'));
  });
});
