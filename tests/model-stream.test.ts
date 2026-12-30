/**
 * 模型调用的流式读取与“无响应”看门狗：
 *  - readChatCompletionStream：分块累积正文 / 思考 / 工具参数 / 用量；中途断流不当成完整结果；
 *  - IdleGuard：首字与块间两种空闲上限；
 *  - invokeGatewayModel：对回环假服务验证——流式、服务端忽略 stream、不认 stream_options、
 *    半路卡住、工具参数被截断；
 *  - 产物生成类任务才放宽总超时。
 * 全部用本机回环假服务，不依赖真实模型。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel, GatewayHttpError } from '../server/gateway.ts';
import {
  IdleGuard,
  createStreamProgress,
  describeStreamProgress,
  readChatCompletionStream,
  StreamIdleError,
} from '../server/modelStream.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import type { AgentRunner, RunnerContext, RunnerResult } from '../server/exec/runner.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sse = (...events: unknown[]): string =>
  events.map((e) => (typeof e === 'string' ? e : `data: ${JSON.stringify(e)}\n\n`)).join('');
const sseResponse = (text: string): Response =>
  new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('readChatCompletionStream', () => {
  it('分块累积：正文、思考、被拆成多块的工具参数、用量、结束原因', async () => {
    const out = await readChatCompletionStream(sseResponse(sse(
      { choices: [{ delta: { reasoning_content: '先想' } }] },
      { choices: [{ delta: { reasoning_content: '一下' } }] },
      ': keep-alive\n\n',
      { choices: [{ delta: { content: '你' } }] },
      { choices: [{ delta: { content: '好' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'create_', arguments: '{"title":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'artifact', arguments: '"报告"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'web_search', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 } },
      'data: [DONE]\n\n'
    )));
    const m = out.choices[0].message;
    assert.equal(m.content, '你好');
    assert.equal(m.reasoning_content, '先想一下');
    assert.equal(m.tool_calls.length, 2);
    assert.deepEqual(m.tool_calls[0], { id: 'c1', function: { name: 'create_artifact', arguments: '{"title":"报告"}' } });
    assert.equal(m.tool_calls[1].function.name, 'web_search');
    assert.equal(out.choices[0].finish_reason, 'tool_calls');
    assert.equal(out.usage?.total_tokens, 8);
  });

  it('按块回调进度；非 JSON 行被忽略；没有换行结尾的最后一行也会处理', async () => {
    const seen: number[] = [];
    const body = sse({ choices: [{ delta: { content: 'a' } }] }, 'data: 不是json\n\n') +
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'b' }, finish_reason: 'stop' }] })}`;
    const out = await readChatCompletionStream(sseResponse(body), (n) => seen.push(n));
    assert.equal(out.choices[0].message.content, 'ab');
    assert.ok(seen.length >= 1 && seen[seen.length - 1] > 0);
  });

  it('收到 [DONE] 就返回并释放连接，不等服务端关闭（部分代理会一直保持连接）', { timeout: 3000 }, async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')); },
      cancel() { cancelled = true; },
    });
    const r = await readChatCompletionStream(new Response(body), () => {});
    assert.equal(r.choices?.[0]?.message?.content, '好');
    assert.equal(cancelled, true);
  });

  it('中途断流（没有结束原因也没有 [DONE]）直接报错，不把半截内容当完整结果', async () => {
    await assert.rejects(
      readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'create_artifact', arguments: '{"content":"<html>半截' } }] } }] }))),
      /中途断开/
    );
  });

  it('流里出现 error 块：只给归类后的提示，不转发原文', async () => {
    await assert.rejects(
      readChatCompletionStream(sseResponse(sse({ error: { message: 'org-secret at http://10.0.0.8' } }))),
      (e: Error) => /输出过程中返回错误/.test(e.message) && !/org-secret|10\.0\.0\.8/.test(e.message),
    );
    await assert.rejects(readChatCompletionStream(sseResponse(sse({ error: { message: '额度不足' } }))), /额度不足/);
    // 智谱内容审核：错误行不带 data: 前缀（真实返回的形状）
    await assert.rejects(
      readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { content: '半截' } }] }, '{"error":{"code":"1301","message":"系统检测到输入或生成内容可能包含不安全或敏感内容"}}'))),
      (e: Error) => /内容审核/.test(e.message) && !/断开/.test(e.message),
    );
    // error 前面带别的键，或排成多行，也要认出来
    const blocked = { contentFilter: [{ level: 1, role: 'assistant' }], error: { code: '1301', message: '可能包含不安全或敏感内容' } };
    for (const text of [JSON.stringify(blocked), JSON.stringify(blocked, null, 2)]) {
      await assert.rejects(readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { content: '半截' } }] }, text))), /内容审核/);
    }
    // 先有一行残缺的裸 JSON，不能让后面的错误行也认不出来
    await assert.rejects(readChatCompletionStream(sseResponse(sse('{"a":1\n\n', { choices: [{ delta: { content: '半截' } }] }, 'event: error\n' + JSON.stringify(blocked)))), /内容审核/);
    await assert.rejects(readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { content: '半截' } }] }, '{"a":1\n' + JSON.stringify(blocked)))), /内容审核/);
    // 多行错误里夹着一行完整的小对象；前面还有残行
    const inner = '{\n"contentFilter": [\n{"level":1,"role":"assistant"}\n],\n"error": {"code":"1301","message":"敏感内容"}\n}';
    for (const lead of ['', '{"a":1\n']) {
      await assert.rejects(readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { content: '半截' } }] }, lead + inner))), /内容审核/);
    }
    // 夹杂的非错误裸行仍然忽略，不影响正常结果
    const fine = await readChatCompletionStream(sseResponse(sse('{"ping":1}\n\n', { choices: [{ delta: { content: '好' }, finish_reason: 'stop' }] })));
    assert.equal(fine.choices[0].message.content, '好');
  });

  it('只有 [DONE]、没有 finish_reason 也算正常结束（个别服务商如此）', async () => {
    const out = await readChatCompletionStream(sseResponse(sse({ choices: [{ delta: { content: 'x' } }] }, 'data: [DONE]\n\n')));
    assert.equal(out.choices[0].message.content, 'x');
  });
});

describe('进度快照：说明被中止时是“没有数据”还是“一直有数据但太慢”', () => {
  it('readChatCompletionStream 边读边记：数据块数、正文、思考、工具参数字数', async () => {
    const p = createStreamProgress();
    await readChatCompletionStream(sseResponse(sse(
      { choices: [{ delta: { reasoning_content: '先想一想' } }] },
      { choices: [{ delta: { content: '你好' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'x', arguments: '{"a":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      'data: [DONE]\n\n'
    )), () => {}, p);
    assert.ok(p.chunks >= 1);
    assert.equal(p.contentChars, 2);
    assert.equal(p.reasoningChars, 4);
    assert.equal(p.toolArgChars, '{"a":'.length + '1}'.length);
    assert.ok(p.firstChunkAt && p.lastChunkAt && p.lastChunkAt >= p.firstChunkAt);
  });

  it('describeStreamProgress：四种情形都是固定句式，只含秒数和字数', () => {
    const now = 1_000_000;
    // 没发出过请求：不返回内容，调用方据此不拼接
    assert.equal(describeStreamProgress(createStreamProgress(), now), '');
    // 一次性请求：说明无法得知进度
    const single = { ...createStreamProgress(), mode: 'single' as const, startedAt: now - 30_000 };
    assert.match(describeStreamProgress(single, now), /已等待 30 秒.*未使用流式/);
    // 流式但始终没有数据
    const none = { ...createStreamProgress(), mode: 'stream' as const, startedAt: now - 480_000 };
    assert.match(describeStreamProgress(none, now), /已等待 480 秒，始终没有收到任何数据/);
    // 流式且一直有数据（例如思考内容）
    const slow = {
      ...createStreamProgress(), mode: 'stream' as const, startedAt: now - 480_000,
      chunks: 1320, contentChars: 0, reasoningChars: 9800, toolArgChars: 0,
      firstChunkAt: now - 470_000, lastChunkAt: now - 3_000,
    };
    const text = describeStreamProgress(slow, now);
    assert.match(text, /已等待 480 秒，共收到 1320 个数据块/);
    assert.match(text, /正文 0 字、思考 9800 字、工具参数 0 字/);
    assert.match(text, /首个数据块在发出请求 10 秒后到达，最近一个在 3 秒前到达/);
    // 固定句式里不得出现地址、端口、环境变量等细节
    assert.doesNotMatch(text, /https?:|localhost|127\.0\.0\.1|_KEY|_TOKEN/i);
  });
});

describe('IdleGuard', () => {
  it('首字等待上限：到点用 StreamIdleError 中止', async () => {
    const g = new IdleGuard();
    g.arm(30, 'first_byte');
    await sleep(80);
    assert.ok(g.signal.aborted && g.tripped instanceof StreamIdleError);
    assert.equal(g.tripped?.phase, 'first_byte');
    assert.match(g.tripped!.message, /没有开始返回/);
  });

  it('块间空闲上限：持续续命就不会触发；停下后才触发', async () => {
    const g = new IdleGuard();
    for (let i = 0; i < 4; i++) { g.arm(60, 'idle'); await sleep(25); }
    assert.equal(g.tripped, null);
    await sleep(120);
    const tripped = g.tripped as StreamIdleError | null; // 经由定时器回调赋值，TypeScript 看不到
    assert.equal(tripped?.phase, 'idle');
    assert.match(tripped!.message, /没有返回新内容/);
  });

  it('≤0 表示关闭；clear 后不再触发', async () => {
    const g = new IdleGuard();
    g.arm(0, 'idle'); await sleep(40);
    assert.equal(g.tripped, null);
    g.arm(20, 'idle'); g.clear(); await sleep(60);
    assert.equal(g.tripped, null);
  });
});

describe('invokeGatewayModel：流式与无响应超时（回环假服务）', () => {
  let server: http.Server;
  let url = '';
  let mode = 'stream';
  let lastBody: Record<string, unknown> = {};
  let hits = 0;

  before(async () => {
    server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        hits++;
        lastBody = JSON.parse(b || '{}');
        if (mode === 'json-stall') {
          // 一次性响应：发了响应头和半截正文后不再出声
          res.setHeader('content-type', 'application/json');
          res.write('{"choices":[');
          return;
        }
        if (mode === 'json') {
          // 服务端忽略 stream，直接回一次性 JSON
          res.setHeader('content-type', 'application/json');
          return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '一次性回复' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        }
        if (mode === 'reject-stream' && lastBody.stream) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: { message: 'unknown field stream_options' } }));
        }
        if (mode === 'reject-stream') {
          res.setHeader('content-type', 'application/json');
          return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '降级成功' } }] }));
        }
        res.setHeader('content-type', 'text/event-stream');
        if (mode === 'stall') {
          // 发出响应头和一个数据块后一直不再出声（模拟卡死）
          res.write(sse({ choices: [{ delta: { content: '开头' } }] }));
          return;
        }
        if (mode === 'silent') return; // 连响应头都不发
        if (mode === 'ping-only' || mode === 'ping-then-reply') {
          // 只发心跳注释；ping-then-reply 在几次心跳后正常作答（模拟排队或读长提示词）
          let n = 0;
          const timer = setInterval(() => {
            if (mode === 'ping-then-reply' && ++n > 4) {
              clearInterval(timer);
              return res.end(sse({ choices: [{ delta: { content: '等到了' }, finish_reason: 'stop' }] }, 'data: [DONE]\n\n'));
            }
            res.write(': ping\n\n');
          }, 50);
          res.on('close', () => clearInterval(timer));
          return;
        }
        if (mode === 'slow-reasoning') {
          // 一直有数据、只有思考内容、永远不结束（模拟本地模型长时间“思考”）
          const timer = setInterval(() => res.write(sse({ choices: [{ delta: { reasoning_content: '想' } }] })), 25);
          res.on('close', () => clearInterval(timer));
          return;
        }
        if (mode === 'truncated-args') {
          res.write(sse(
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'create_artifact', arguments: '{"format":"html","title":"报告","content":"<html>' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'length' }] }, 'data: [DONE]\n\n'
          ));
          return res.end();
        }
        res.write(sse(
          { choices: [{ delta: { content: '流式' } }] },
          { choices: [{ delta: { content: '回复' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } },
          'data: [DONE]\n\n'
        ));
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  });
  after(() => { server.closeAllConnections?.(); server.close(); });

  const call = (signal?: AbortSignal) =>
    invokeGatewayModel({
      endpoint: { provider: 'local', modelId: 'm', baseUrl: url },
      tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }],
      allowTools: true, enabledTools: ['create_artifact'], signal,
    });
  const withEnv = async (env: Record<string, string>, fn: () => Promise<void>) => {
    const prev: Record<string, string | undefined> = {};
    for (const k of Object.keys(env)) { prev[k] = process.env[k]; process.env[k] = env[k]; }
    try { await fn(); } finally { for (const k of Object.keys(env)) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; } }
  };

  it('默认走流式：请求带 stream 与 include_usage，结果与一次性响应同形', async () => {
    mode = 'stream';
    const r = await call();
    assert.equal(r.text, '流式回复');
    assert.equal(r.usage?.totalTokens, 5);
    assert.equal(lastBody.stream, true);
    assert.deepEqual(lastBody.stream_options, { include_usage: true });
  });

  it('AGENTPOD_MODEL_STREAM=0 关闭流式：请求里不带 stream', async () => {
    mode = 'json';
    await withEnv({ AGENTPOD_MODEL_STREAM: '0' }, async () => {
      const r = await call();
      assert.equal(r.text, '一次性回复');
      assert.equal(lastBody.stream, undefined);
    });
  });

  it('服务端忽略 stream、回一次性 JSON：照常解析', async () => {
    mode = 'json';
    assert.equal((await call()).text, '一次性回复');
  });

  it('服务端不认 stream_options：自动关掉流式重试一次并成功', async () => {
    mode = 'reject-stream'; hits = 0;
    const r = await call();
    assert.equal(r.text, '降级成功');
    assert.equal(hits, 2);
    assert.equal(lastBody.stream, undefined);
  });

  it('流到一半卡住：块间空闲上限到点中止，抛 504 与固定文案（不含地址）', async () => {
    mode = 'stall';
    await withEnv({ AGENTPOD_MODEL_IDLE_MS: '150', AGENTPOD_MODEL_FIRST_BYTE_MS: '2000' }, async () => {
      const t0 = Date.now();
      await assert.rejects(call(), (e: unknown) => {
        assert.ok(e instanceof GatewayHttpError);
        assert.equal(e.status, 504);
        assert.equal(e.code, 'model_idle_timeout');
        assert.match(e.message, /没有返回新内容/);
        assert.ok(!e.message.includes('127.0.0.1'));
        return true;
      });
      assert.ok(Date.now() - t0 < 1500, '应在空闲上限附近就中止，而不是等任务总超时');
    });
  });

  it('连响应头都不给：首字等待上限中止', async () => {
    mode = 'silent';
    await withEnv({ AGENTPOD_MODEL_FIRST_BYTE_MS: '150', AGENTPOD_MODEL_IDLE_MS: '5000' }, async () => {
      await assert.rejects(call(), (e: unknown) => e instanceof GatewayHttpError && /没有开始返回/.test(e.message));
    });
  });

  it('一次性响应的正文读到一半卡住：同样按时中止，之后的请求不受影响（#474）', { timeout: 5000 }, async () => {
    await withEnv({ AGENTPOD_MODEL_FIRST_BYTE_MS: '150', AGENTPOD_MODEL_IDLE_MS: '150' }, async () => {
      mode = 'json-stall';
      await assert.rejects(call(), (e: unknown) => e instanceof GatewayHttpError && e.code === 'model_idle_timeout');
      mode = 'json';
      assert.equal((await call()).text, '一次性回复');
    });
  });

  it('只有心跳、没有内容：最多等到上限的 3 倍就中止，之后的请求不受影响（#474）', { timeout: 5000 }, async () => {
    await withEnv({ AGENTPOD_MODEL_FIRST_BYTE_MS: '200', AGENTPOD_MODEL_IDLE_MS: '5000' }, async () => {
      mode = 'ping-only';
      const t0 = Date.now();
      await assert.rejects(call(), (e: unknown) => e instanceof GatewayHttpError && /没有开始返回/.test(e.message));
      const ms = Date.now() - t0;
      assert.ok(ms >= 500 && ms < 2000, `应在约 600 毫秒时中止，实际 ${ms}`);
      mode = 'stream';
      assert.equal((await call()).text, '流式回复');
    });
  });

  it('心跳期间等得比上限久、但没到 3 倍就有内容：正常作答', { timeout: 5000 }, async () => {
    mode = 'ping-then-reply';
    await withEnv({ AGENTPOD_MODEL_FIRST_BYTE_MS: '150', AGENTPOD_MODEL_IDLE_MS: '5000' }, async () => {
      assert.equal((await call()).text, '等到了');
    });
  });

  it('被中止时进度快照分得清两种情形：一直有思考数据 / 始终没有数据', async () => {
    // 情形一：持续输出思考内容，块间空闲上限不会触发，最终被外部总超时中止
    mode = 'slow-reasoning';
    const p1 = createStreamProgress();
    const ctl1 = new AbortController();
    setTimeout(() => ctl1.abort(new Error('总超时')), 300);
    await withEnv({ AGENTPOD_MODEL_IDLE_MS: '5000' }, async () => {
      await assert.rejects(
        invokeGatewayModel({
          endpoint: { provider: 'local', modelId: 'm', baseUrl: url },
          tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }],
          allowTools: true, enabledTools: ['create_artifact'], signal: ctl1.signal, progress: p1,
        }),
        /总超时/
      );
    });
    assert.equal(p1.mode, 'stream');
    assert.ok(p1.chunks >= 3, `应收到多个数据块，实际 ${p1.chunks}`);
    assert.ok(p1.reasoningChars >= 3);
    assert.equal(p1.contentChars, 0);
    assert.match(describeStreamProgress(p1), /共收到 \d+ 个数据块.*正文 0 字、思考 \d+ 字/);

    // 情形二：连响应头都不给，被外部中止
    mode = 'silent';
    const p2 = createStreamProgress();
    const ctl2 = new AbortController();
    setTimeout(() => ctl2.abort(new Error('总超时')), 200);
    await withEnv({ AGENTPOD_MODEL_FIRST_BYTE_MS: '5000' }, async () => {
      await assert.rejects(
        invokeGatewayModel({
          endpoint: { provider: 'local', modelId: 'm', baseUrl: url },
          tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }],
          allowTools: true, enabledTools: ['create_artifact'], signal: ctl2.signal, progress: p2,
        }),
        /总超时/
      );
    });
    assert.equal(p2.chunks, 0);
    assert.match(describeStreamProgress(p2), /始终没有收到任何数据/);
  });

  it('任务自己的取消信号仍然优先：中止原因保持原样，不被说成“无响应”', async () => {
    mode = 'stall';
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(new Error('用户取消')), 80);
    await withEnv({ AGENTPOD_MODEL_IDLE_MS: '5000' }, async () => {
      await assert.rejects(call(ctl.signal), /用户取消/);
    });
  });

  it('工具参数被长度上限截断：不再静默当空参数，带上 argsError', async () => {
    mode = 'truncated-args';
    const r = await call();
    assert.equal(r.toolCalls.length, 1);
    assert.deepEqual(r.toolCalls[0].args, {});
    assert.match(r.toolCalls[0].argsError || '', /截断/);
    assert.equal(r.finishReason, 'length');
  });
});

describe('产物生成任务才放宽总超时', () => {
  class Runner implements AgentRunner {
    readonly tier = 'native' as const;
    private fn: (ctx: RunnerContext) => Promise<RunnerResult | void>;
    constructor(fn: (ctx: RunnerContext) => Promise<RunnerResult | void>) { this.fn = fn; }
    isAvailable() { return true; }
    async run(ctx: RunnerContext): Promise<RunnerResult> { return (await this.fn(ctx)) ?? { outcome: 'completed' }; }
  }
  const input = () => ({ prompt: 'p', workbookId: undefined, docIds: [], history: [], settings: {} } as never);
  const waitFor = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('等待超时'); await sleep(10); } };
  const route = (intent: string) => ({ type: 'route', intent, tier: 'lightweight', provider: 'local', modelId: 'm', reason: 'r', matchedSkills: [], durationMs: 1 }) as never;

  it('路由命中 artifact_creation：总超时放宽，原先会超时的任务能跑完', async () => {
    process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS = '600';
    try {
      const m = new TaskManager({ file: null, getRunner: () => new Runner(async (ctx) => { ctx.emit(route('artifact_creation')); await sleep(150); ctx.emit({ type: 'artifact', artifact: { artifactId: 'a1' } } as never); }) });
      const { task } = m.create({ conversationId: 'c', messageId: 'a', prompt: 'p', tier: 'native', input: input(), budget: { timeoutMs: 60 } });
      await waitFor(() => ['completed', 'failed'].includes(m.get(task.taskId)!.state));
      assert.equal(m.get(task.taskId)!.state, 'completed');
      assert.equal(m.get(task.taskId)!.budget.timeoutMs, 600);
    } finally { delete process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS; }
  });

  it('其他路由不放宽：同样的耗时仍然超时失败', async () => {
    process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS = '600';
    try {
      const m = new TaskManager({ file: null, getRunner: () => new Runner(async (ctx) => { ctx.emit(route('general_qa')); await sleep(150); const { throwIfAborted } = await import('../server/exec/abort.ts'); throwIfAborted(ctx.signal); }) });
      const { task } = m.create({ conversationId: 'c', messageId: 'b', prompt: 'p', tier: 'native', input: input(), budget: { timeoutMs: 60 } });
      await waitFor(() => ['completed', 'failed'].includes(m.get(task.taskId)!.state));
      assert.equal(m.get(task.taskId)!.state, 'failed');
      assert.match(m.get(task.taskId)!.error || '', /超时/);
    } finally { delete process.env.AGENTPOD_NATIVE_ARTIFACT_TIMEOUT_MS; }
  });
});
