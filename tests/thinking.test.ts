/** Thinking 配置测试：能力声明、降级规则、各模型实际请求体（含 Qwen3.8-9B / Qwen4） */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { invokeGatewayModel } from '../server/gateway.ts';
import { clampThinking, deepMerge, loadCapabilityEntries, resolveThinking } from '../server/thinking.ts';

// 默认不使用开发机上的覆盖文件，避免干扰
const prevOverride = process.env.AGENTPOD_MODEL_OVERRIDES_FILE;
beforeEach(() => {
  process.env.AGENTPOD_MODEL_OVERRIDES_FILE = '';
});
afterEach(() => {
  if (prevOverride === undefined) delete process.env.AGENTPOD_MODEL_OVERRIDES_FILE;
  else process.env.AGENTPOD_MODEL_OVERRIDES_FILE = prevOverride;
});

describe('clampThinking', () => {
  it('支持的等级原样返回；非 off 不降成 off；等距取更高档', () => {
    assert.equal(clampThinking('high', ['off', 'low', 'high', 'max']), 'high');
    assert.equal(clampThinking('medium', ['off', 'low', 'high', 'max']), 'high', 'medium 等距于 low/high，取更高');
    assert.equal(clampThinking('low', ['off', 'high']), 'high', '开/关模型上选“低”应为开，而不是关');
    assert.equal(clampThinking('max', ['low', 'medium', 'high']), 'high');
    assert.equal(clampThinking('off', ['low', 'medium', 'high']), 'low', '不能关闭的模型取最低档');
  });
});

describe('内置能力声明', () => {
  it('条目都通过校验并可加载', () => {
    const ids = loadCapabilityEntries().map((e) => e.id);
    for (const id of ['gemini-lite', 'gemini-4-xhigh', 'gemini-3-4', 'qwen3.8-9b', 'qwen4-35b-a3b', 'openrouter-unified']) {
      assert.ok(ids.includes(id), id);
    }
  });

  it('Gemini：默认行为与 XHIGH 能力（lite→MINIMAL，hydrogen/neon 支持 max=XHIGH，carbon/argon 降级为 HIGH）', () => {
    const g = (modelId: string, tier: 'lightweight' | 'escalation') =>
      resolveThinking({ provider: 'gemini', modelId }, tier).geminiLevel;
    assert.equal(g('gemini-3.5-flash-lite', 'lightweight'), 'MINIMAL');
    assert.equal(g('gemini-3.5-flash', 'lightweight'), 'LOW');
    assert.equal(g('gemini-4-hydrogen', 'escalation'), 'HIGH');
    assert.equal(resolveThinking({ provider: 'gemini', modelId: 'gemini-3.5-flash', thinking: 'medium' }, 'lightweight').geminiLevel, 'MEDIUM');
    assert.equal(resolveThinking({ provider: 'gemini', modelId: 'gemini-4-hydrogen', thinking: 'max' }, 'escalation').geminiLevel, 'XHIGH');
    assert.equal(resolveThinking({ provider: 'gemini', modelId: 'gemini-4-neon', thinking: 'max' }, 'escalation').geminiLevel, 'XHIGH');
    assert.equal(resolveThinking({ provider: 'gemini', modelId: 'gemini-4-carbon', thinking: 'max' }, 'escalation').geminiLevel, 'HIGH');
    assert.equal(resolveThinking({ provider: 'gemini', modelId: 'gemini-4-argon', thinking: 'max' }, 'escalation').geminiLevel, 'HIGH');
  });

  it('默认：轻量 off、重推理 high；未收录的模型不发送任何参数', () => {
    const light = resolveThinking({ provider: 'local', modelId: 'qwen4-35b-a3b' }, 'lightweight');
    const heavy = resolveThinking({ provider: 'local', modelId: 'qwen4-35b-a3b' }, 'escalation');
    assert.equal(light.applied, 'off');
    assert.equal(heavy.applied, 'high');
    const unknown = resolveThinking({ provider: 'minimax', modelId: 'MiniMax-M2.7' }, 'escalation');
    assert.equal(unknown.known, false);
    assert.equal(unknown.willSend, false);
    assert.equal(unknown.patch, undefined);
  });

  it('智谱 GLM 默认：轻量 GLM-4.7-FlashX 发 thinking disabled；强推理 GLM-5.4 默认 high 且不能关', () => {
    const light = resolveThinking({ provider: 'zhipu', modelId: 'glm-4.7-flashx' }, 'lightweight');
    assert.equal(light.entryId, 'zhipu-glm-4.7-flashx', '必须命中 FlashX 专用条目，而不是 GLM-4.7 的强制思考条目');
    assert.equal(light.applied, 'off');
    assert.equal(light.willSend, true, '默认就要下发 disabled，不能像 GLM-4.7 那样什么都不发');
    assert.deepEqual(light.patch, { thinking: { type: 'disabled' } });
    // 大小写不敏感：界面里按 GLM-4.7-FlashX 书写同样命中
    assert.equal(resolveThinking({ provider: 'zhipu', modelId: 'GLM-4.7-FlashX' }, 'lightweight').entryId, 'zhipu-glm-4.7-flashx');

    const heavy = resolveThinking({ provider: 'zhipu', modelId: 'glm-5.4' }, 'escalation');
    assert.equal(heavy.applied, 'high');
    assert.deepEqual(heavy.patch, { thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    // GLM-5.4 官方文档：不再支持关闭思考，off 必须降到最低档 low，绝不能发 disabled
    const forcedOff = resolveThinking({ provider: 'zhipu', modelId: 'glm-5.4', thinking: 'off' }, 'lightweight');
    assert.equal(forcedOff.applied, 'low');
    assert.deepEqual(forcedOff.patch, { thinking: { type: 'enabled' }, reasoning_effort: 'low' });
  });

  it('智谱 GLM-5.3-Flash（套餐轻量默认）：不能关闭思考，轻量档默认降到 low 而不是发 disabled', () => {
    const r = resolveThinking({ provider: 'zhipu', modelId: 'glm-5.3-flash' }, 'lightweight');
    assert.equal(r.entryId, 'zhipu-glm-5.3-5.4');
    assert.equal(r.applied, 'low', '官方文档：GLM-5.3-FLASH 不再支持关闭思考，off 降级为最低档');
    assert.deepEqual(r.patch, { thinking: { type: 'enabled' }, reasoning_effort: 'low' });
    assert.ok(!JSON.stringify(r.patch).includes('disabled'));
  });

  it('智谱 GLM-4.7（非 FlashX）保持原规则：强制思考，默认不下发任何参数', () => {
    const r = resolveThinking({ provider: 'zhipu', modelId: 'glm-4.7' }, 'lightweight');
    assert.equal(r.entryId, 'zhipu-glm-forced');
    assert.equal(r.willSend, false);
    assert.equal(r.patch, undefined);
  });

  it('OpenRouter：默认不下发，手动选择才下发', () => {
    assert.equal(resolveThinking({ provider: 'openrouter', modelId: 'x/y' }, 'lightweight').patch, undefined);
    assert.deepEqual(
      resolveThinking({ provider: 'openrouter', modelId: 'x/y', thinking: 'high' }, 'lightweight').patch,
      { reasoning: { effort: 'high' } }
    );
  });
});

describe('覆盖文件', () => {
  it('覆盖条目优先于内置条目；无效条目被忽略', () => {
    const file = path.join(os.tmpdir(), `agentpod-overrides-${process.pid}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify([
        { id: 'my-qwen4', providers: ['local'], match: 'qwen4', levels: { off: { custom_off: true }, high: { custom_high: true } } },
        { id: 'bad-regex', providers: ['local'], match: '(', levels: { off: {} } },
        { id: 'bad-level', providers: ['local'], match: 'x', levels: { turbo: {} } },
      ])
    );
    process.env.AGENTPOD_MODEL_OVERRIDES_FILE = file;
    try {
      const r = resolveThinking({ provider: 'local', modelId: 'qwen4-35b-a3b' }, 'escalation');
      assert.equal(r.entryId, 'my-qwen4');
      assert.deepEqual(r.patch, { custom_high: true });
      assert.ok(!loadCapabilityEntries().some((e) => e.id === 'bad-regex' || e.id === 'bad-level'));
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe('deepMerge', () => {
  it('递归合并对象并保留已有字段', () => {
    const body: Record<string, any> = { model: 'm', chat_template_kwargs: { a: 1 } };
    deepMerge(body, { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'off' });
    assert.deepEqual(body, { model: 'm', chat_template_kwargs: { a: 1, enable_thinking: false }, reasoning_effort: 'off' });
  });
});

describe('实际请求体（本地 OpenAI 兼容假服务）', () => {
  async function capture(modelId: string, tier: 'lightweight' | 'escalation', thinking?: any) {
    let seen: any;
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen = JSON.parse(b);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      await invokeGatewayModel({
        endpoint: { provider: 'local', modelId, baseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1`, thinking },
        tier,
        systemInstruction: 's',
        messages: [{ role: 'user', text: 'hi' }],
        allowTools: false,
      });
    } finally {
      srv.close();
    }
    return seen;
  }

  it('Qwen3.8-9B：只发 enable_thinking，且不发 reasoning_effort', async () => {
    const off = await capture('qwen3.8-9b', 'lightweight');
    assert.deepEqual(off.chat_template_kwargs, { enable_thinking: false });
    assert.equal(off.reasoning_effort, undefined);
    const on = await capture('qwen3.8-9b', 'escalation');
    assert.deepEqual(on.chat_template_kwargs, { enable_thinking: true });
    assert.equal(on.reasoning_effort, undefined);
    // 在开/关模型上选“低”应为开
    const low = await capture('qwen3.8-9b', 'lightweight', 'low');
    assert.deepEqual(low.chat_template_kwargs, { enable_thinking: true });
  });

  it('Qwen4：reasoning_effort 与 enable_thinking 总是成对发送，且只会是 off/low/high/xhigh', async () => {
    const cases: Array<[any, string, boolean]> = [
      [undefined, 'off', false], // 轻量默认
      ['off', 'off', false],
      ['low', 'low', true],
      ['medium', 'high', true], // 模板不接受 medium：降级，避免 500
      ['high', 'high', true],
      ['max', 'xhigh', true],
    ];
    for (const [setting, effort, enabled] of cases) {
      const body = await capture('qwen4', 'lightweight', setting);
      assert.equal(body.reasoning_effort, effort, `setting=${setting}`);
      assert.deepEqual(body.chat_template_kwargs, { enable_thinking: enabled }, `setting=${setting}`);
    }
    const heavy = await capture('qwen4', 'escalation');
    assert.equal(heavy.reasoning_effort, 'high');
    assert.deepEqual(heavy.chat_template_kwargs, { enable_thinking: true });
  });

  it('未收录的模型：请求体里没有任何思考字段', async () => {
    const body = await capture('llama-3.1-8b', 'escalation');
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.chat_template_kwargs, undefined);
  });
});
