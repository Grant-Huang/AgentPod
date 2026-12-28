/** 网关回归测试：部署团队反馈的问题 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { changeLightweightLocalModel, DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import {
  getKeyStatuses,
  getProviderStatuses,
  invokeGatewayModel,
  localBaseUrlForTier,
  markKeyVerified,
  normalizeSchemaForOpenAi,
  resolveEndpointBaseUrl,
  resolveKeyValue,
  updateRuntimeKeys,
  verifyRuntimeKey,
} from '../server/gateway.ts';
import { resolveThinking } from '../server/thinking.ts';

describe('normalizeSchemaForOpenAi', () => {
  it('深拷贝并把 type 转小写，不修改原对象', () => {
    const src = { type: 'OBJECT', properties: { a: { type: 'ARRAY', items: { type: 'STRING' } }, n: { type: 'NUMBER' } } };
    const out = normalizeSchemaForOpenAi(src);
    assert.deepEqual(out, { type: 'object', properties: { a: { type: 'array', items: { type: 'string' } }, n: { type: 'number' } } });
    assert.equal(src.type, 'OBJECT');
  });
  it('名为 type 的属性（值是对象）不被误改，枚举值/描述保持原样', () => {
    const out: any = normalizeSchemaForOpenAi({
      type: 'OBJECT',
      properties: { type: { type: 'STRING', enum: ['BAR', 'LINE'], description: 'TYPE OBJECT' } },
      required: ['type'],
    });
    assert.equal(out.properties.type.type, 'string');
    assert.deepEqual(out.properties.type.enum, ['BAR', 'LINE']);
    assert.equal(out.properties.type.description, 'TYPE OBJECT');
    assert.deepEqual(out.required, ['type']);
  });
});

describe('OpenAI 兼容请求（local provider）', () => {
  let server: http.Server;
  let seen: { auth?: string; body: any };
  let url = '';
  before(async () => {
    server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen = { auth: req.headers.authorization, body: JSON.parse(b) };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  });
  after(() => server.close());

  const call = () =>
    invokeGatewayModel({
      endpoint: { provider: 'local', modelId: 'm', baseUrl: url },
      tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }],
      allowTools: true, enabledTools: ['run_sql', 'emit_report_ui', 'web_search', 'create_artifact'],
    });

  it('tools[] 中不含任何大写 JSON Schema type', async () => {
    await call();
    assert.ok(seen.body.tools.length > 0);
    assert.equal(seen.body.tools[0].function.parameters.type, 'object');
    assert.equal(/"type":"(OBJECT|STRING|ARRAY|NUMBER|INTEGER|BOOLEAN)"/.test(JSON.stringify(seen.body.tools)), false);
  });

  it('LOCAL_LLM_BASE_URL 不会被当作 API Key 发出', async () => {
    const prev = { b: process.env.LOCAL_LLM_BASE_URL, k: process.env.LOCAL_LLM_API_KEY };
    process.env.LOCAL_LLM_BASE_URL = url;
    delete process.env.LOCAL_LLM_API_KEY;
    try {
      await call();
      assert.equal(seen.auth, undefined);
      process.env.LOCAL_LLM_API_KEY = 'sk-strict-vllm';
      await call();
      assert.equal(seen.auth, 'Bearer sk-strict-vllm');
    } finally {
      for (const [n, v] of [['LOCAL_LLM_BASE_URL', prev.b], ['LOCAL_LLM_API_KEY', prev.k]] as const) {
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });
});

describe('浏览器共享模块不得使用 Node 全局', () => {
  it('src/ 下没有 process.env / import.meta.env（否则前端白屏）', () => {
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name) && /\bprocess\.env\b/.test(fs.readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(path.resolve('src'));
    assert.deepEqual(offenders, []);
  });
});

describe('local 按档位区分 Base URL', () => {
  const keys = ['LOCAL_LLM_BASE_URL', 'LOCAL_LLM_LIGHTWEIGHT_BASE_URL', 'LOCAL_LLM_ESCALATION_BASE_URL'] as const;
  const withEnv = async (env: Partial<Record<(typeof keys)[number], string>>, fn: () => Promise<void> | void) => {
    const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    try {
      await fn();
    } finally {
      for (const k of keys) (prev[k] === undefined ? delete process.env[k] : (process.env[k] = prev[k]));
    }
  };

  it('各档读各自的变量；未设置回退通用变量，再回退 Ollama 默认', async () => {
    await withEnv({ LOCAL_LLM_LIGHTWEIGHT_BASE_URL: 'http://a:8081/v1', LOCAL_LLM_ESCALATION_BASE_URL: 'http://b:8082/v1' }, () => {
      assert.equal(localBaseUrlForTier('lightweight'), 'http://a:8081/v1');
      assert.equal(localBaseUrlForTier('escalation'), 'http://b:8082/v1');
    });
    await withEnv({ LOCAL_LLM_BASE_URL: 'http://c:9000/v1', LOCAL_LLM_ESCALATION_BASE_URL: 'http://b:8082/v1' }, () => {
      assert.equal(localBaseUrlForTier('lightweight'), 'http://c:9000/v1');
      assert.equal(localBaseUrlForTier('escalation'), 'http://b:8082/v1');
    });
    // 都没设置：按档位用内置默认（轻量 8201 / 重推理 8200），未指定档位才回退 Ollama 端口
    await withEnv({}, () => {
      assert.equal(localBaseUrlForTier('lightweight'), 'http://localhost:8201/v1');
      assert.equal(localBaseUrlForTier('escalation'), 'http://localhost:8200/v1');
      assert.equal(localBaseUrlForTier(undefined), 'http://localhost:11434/v1');
    });
  });

  it('设置里显式填写的 baseUrl 优先；非 local 不受影响', async () => {
    await withEnv({ LOCAL_LLM_ESCALATION_BASE_URL: 'http://b:8082/v1' }, () => {
      assert.equal(resolveEndpointBaseUrl({ provider: 'local', modelId: 'm' }, 'escalation'), 'http://b:8082/v1');
      assert.equal(resolveEndpointBaseUrl({ provider: 'local', modelId: 'm', baseUrl: 'http://x/v1/' }, 'escalation'), 'http://x/v1');
      assert.equal(resolveEndpointBaseUrl({ provider: 'groq', modelId: 'm' }, 'escalation'), 'https://api.groq.com/openai/v1');
    });
  });

  it('请求真正发往对应档位的端口', async () => {
    const hits: string[] = [];
    const mk = (name: string) =>
      new Promise<http.Server>((resolve) => {
        const s = http.createServer((req, res) => {
          hits.push(name);
          req.resume();
          req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
          });
        });
        s.listen(0, '127.0.0.1', () => resolve(s));
      });
    const [light, heavy] = await Promise.all([mk('light'), mk('heavy')]);
    const u = (s: http.Server) => `http://127.0.0.1:${(s.address() as any).port}/v1`;
    await withEnv({ LOCAL_LLM_LIGHTWEIGHT_BASE_URL: u(light), LOCAL_LLM_ESCALATION_BASE_URL: u(heavy) }, async () => {
      const base = { systemInstruction: 's', messages: [{ role: 'user' as const, text: 'hi' }], allowTools: false };
      await invokeGatewayModel({ ...base, endpoint: { provider: 'local', modelId: 'small' }, tier: 'lightweight' });
      await invokeGatewayModel({ ...base, endpoint: { provider: 'local', modelId: 'big' }, tier: 'escalation' });
    });
    light.close();
    heavy.close();
    assert.deepEqual(hits, ['light', 'heavy']);
  });
});

it('已移除的服务商提示重新选择', () => {
  assert.throws(() => resolveEndpointBaseUrl({ provider: 'removed' as never, modelId: 'old' }, 'lightweight'), /重新选择/);
});

describe('大陆模型服务商（智谱 / DeepSeek / MiniMax）', () => {
  it('密钥页：不再有 Gemini / 自定义网关 Key，新增三家', async () => {
    const { getKeyStatuses } = await import('../server/gateway.ts');
    const ids = getKeyStatuses().map((k) => k.keyId);
    assert.ok(!ids.includes('GEMINI_API_KEY' as any));
    assert.ok(!ids.includes('CUSTOM_LLM_API_KEY' as any));
    for (const id of ['ZHIPU_API_KEY', 'DEEPSEEK_API_KEY', 'MINIMAX_API_KEY']) assert.ok(ids.includes(id as any), id);
  });

  it('provider 目录：官方 Base URL 与密钥变量', async () => {
    const { PROVIDER_CATALOG, resolveEndpointBaseUrl } = await import('../server/gateway.ts');
    const codingPlan = 'https://open.bigmodel.cn/api/coding/paas/v4';
    assert.equal(PROVIDER_CATALOG.zhipu.defaultBaseUrl, codingPlan);
    assert.equal(PROVIDER_CATALOG.deepseek.defaultBaseUrl, 'https://api.deepseek.com');
    assert.equal(PROVIDER_CATALOG.minimax.defaultBaseUrl, 'https://api.minimaxi.com/v1');
    assert.equal(PROVIDER_CATALOG.zhipu.envVarName, 'ZHIPU_API_KEY');
    assert.deepEqual(PROVIDER_CATALOG.zhipu.suggestedSmallModels, ['glm-5.3-flash']);
    assert.deepEqual(PROVIDER_CATALOG.zhipu.suggestedLargeModels, ['glm-5.4', 'glm-5.3-flash']);
    const zhipuLightweight = { provider: 'zhipu', modelId: 'glm-5.3-flash' } as const;
    const zhipuEscalation = { provider: 'zhipu', modelId: 'glm-5.4' } as const;
    assert.equal(resolveEndpointBaseUrl(zhipuLightweight, 'lightweight'), codingPlan);
    assert.equal(resolveEndpointBaseUrl(zhipuEscalation, 'escalation'), codingPlan);
  });

  it('请求带对应 Bearer；MiniMax 附带 reasoning_split 并剥离 <think>；custom 仍可用环境变量密钥', async () => {
    let seen: { auth?: string; url?: string; body: any } = { body: {} };
    const srv = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen = { auth: req.headers.authorization, url: req.url, body: JSON.parse(b) };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '<think>内部推理</think>\n最终答案' } }] }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(srv.address() as any).port}/v1`;
    const env = { ZHIPU_API_KEY: 'zk', DEEPSEEK_API_KEY: 'dk', MINIMAX_API_KEY: 'mk', CUSTOM_LLM_API_KEY: 'ck' };
    const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      const call = (provider: any, modelId: string) =>
        invokeGatewayModel({ endpoint: { provider, modelId, baseUrl }, tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }], allowTools: false });
      for (const [provider, key] of [['zhipu', 'zk'], ['deepseek', 'dk'], ['custom', 'ck']] as const) {
        const r = await call(provider, 'm');
        assert.equal(seen.auth, `Bearer ${key}`, provider);
        assert.equal(seen.url, '/v1/chat/completions');
        assert.equal(seen.body.reasoning_split, undefined, `${provider} 不应带 reasoning_split`);
        assert.match(r.text, /<think>/, `${provider} 的内容不应被改写`);
      }
      const mm = await call('minimax', 'MiniMax-M2.7');
      assert.equal(seen.auth, 'Bearer mk');
      assert.equal(seen.body.reasoning_split, true);
      assert.equal(mm.text, '最终答案');
    } finally {
      for (const [k, v] of Object.entries(prev)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
      srv.close();
    }
  });

  it('未配置密钥时给出明确提示', async () => {
    // resolveKeyValue 先读环境变量，再读运行时密钥文件；两个来源都要隔离，
    // 否则开发机上文件里有真实 key 时请求会真的发出去（返回 400 而非预期提示）
    const prevEnv = process.env.DEEPSEEK_API_KEY;
    const prevFile = process.env.AGENTPOD_RUNTIME_KEYS_FILE;
    delete process.env.DEEPSEEK_API_KEY;
    process.env.AGENTPOD_RUNTIME_KEYS_FILE = path.join(os.tmpdir(), `agentpod-no-such-keys-${process.pid}.json`);
    try {
      await assert.rejects(
        invokeGatewayModel({ endpoint: { provider: 'deepseek', modelId: 'm' }, tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'x' }], allowTools: false }),
        /DEEPSEEK_API_KEY/
      );
    } finally {
      if (prevEnv !== undefined) process.env.DEEPSEEK_API_KEY = prevEnv;
      if (prevFile === undefined) delete process.env.AGENTPOD_RUNTIME_KEYS_FILE;
      else process.env.AGENTPOD_RUNTIME_KEYS_FILE = prevFile;
    }
  });

  it('密钥文件里有 key 时能被读到（证明上面的隔离是必要的）', async () => {
    const file = path.join(os.tmpdir(), `agentpod-keys-${process.pid}.json`);
    fs.writeFileSync(file, JSON.stringify({ DEEPSEEK_API_KEY: 'sk-from-file' }));
    const prevEnv = process.env.DEEPSEEK_API_KEY;
    const prevFile = process.env.AGENTPOD_RUNTIME_KEYS_FILE;
    delete process.env.DEEPSEEK_API_KEY;
    process.env.AGENTPOD_RUNTIME_KEYS_FILE = file;
    try {
      assert.deepEqual(resolveKeyValue('DEEPSEEK_API_KEY'), { value: 'sk-from-file', source: 'settings' });
    } finally {
      if (prevEnv !== undefined) process.env.DEEPSEEK_API_KEY = prevEnv;
      if (prevFile === undefined) delete process.env.AGENTPOD_RUNTIME_KEYS_FILE;
      else process.env.AGENTPOD_RUNTIME_KEYS_FILE = prevFile;
      fs.rmSync(file, { force: true });
    }
  });
});

describe('Groq / NVIDIA 预设模型', () => {
  const get = (id: string) => getProviderStatuses().find((p) => p.provider === id)!;
  it('全局默认模型是内置 Gemini（轻量 gemini-3.5-flash-lite / 重推理 gemini-4-hydrogen），且不在浏览器模块里写死地址', () => {
    assert.equal(DEFAULT_GATEWAY_SETTINGS.lightweight.provider, 'gemini');
    assert.equal(DEFAULT_GATEWAY_SETTINGS.lightweight.modelId, 'gemini-3.5-flash-lite');
    assert.equal(DEFAULT_GATEWAY_SETTINGS.escalation.provider, 'gemini');
    assert.equal(DEFAULT_GATEWAY_SETTINGS.escalation.modelId, 'gemini-4-hydrogen');
    assert.equal(DEFAULT_GATEWAY_SETTINGS.lightweight.baseUrl, undefined);
    assert.equal(DEFAULT_GATEWAY_SETTINGS.escalation.baseUrl, undefined);
    // local 端点的地址仍交给服务端按档位解析，这样分档环境变量才能生效
    assert.equal(resolveEndpointBaseUrl({ provider: 'local', modelId: 'qwen3.8-9b' }, 'lightweight'), localBaseUrlForTier('lightweight'));
    assert.equal(resolveEndpointBaseUrl({ provider: 'local', modelId: 'qwen4-35b-a3b' }, 'escalation'), localBaseUrlForTier('escalation'));
  });

  it('内置 Gemini：预设包含轻量与推理模型（3.5-flash-lite / 4-hydrogen / 4-neon / 4-carbon / 4-argon）', () => {
    const gem = get('gemini');
    assert.deepEqual(gem.suggestedSmallModels, ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']);
    assert.deepEqual(gem.suggestedLargeModels, ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-argon']);
  });

  it('DeepSeek / MiniMax 预设：轻量 deepseek-flash、重推理 deepseek-v4-pro；MiniMax 轻量 MiniMax-M3.1-Flash、重推理 MiniMax-M4', () => {
    const all = getProviderStatuses();
    const ds = all.find((p) => p.provider === 'deepseek')!;
    assert.equal(ds.suggestedSmallModels[0], 'deepseek-flash');
    assert.equal(ds.suggestedLargeModels[0], 'deepseek-v4-pro');
    const mm = all.find((p) => p.provider === 'minimax')!;
    assert.deepEqual(mm.suggestedSmallModels, ['MiniMax-M3.1-Flash']);
    assert.deepEqual(mm.suggestedLargeModels, ['MiniMax-M4', 'MiniMax-M3.1-Flash']);
    // Flash 强制开启思考，轻量档使用最低强度。
    const light = resolveThinking({ provider: 'minimax', modelId: mm.suggestedSmallModels[0] } as any, 'lightweight');
    assert.deepEqual(light.patch, { thinking: { type: 'adaptive' }, reasoning_effort: 'low' });
    assert.equal(light.clamped, true);
  });

  it('轻量本地模型双向切换默认地址，保留自定义地址', () => {
    const urls = getProviderStatuses().find((p) => p.provider === 'local')!.defaultBaseUrls!;
    const small = { provider: 'local', modelId: 'qwen3.8-9b', baseUrl: urls.lightweight } as const;
    const large = changeLightweightLocalModel(small, 'qwen4-35b-a3b', urls);
    assert.equal(resolveEndpointBaseUrl(large, 'lightweight'), urls.escalation);
    const back = changeLightweightLocalModel({ ...large, baseUrl: urls.escalation }, small.modelId, urls);
    assert.equal(resolveEndpointBaseUrl(back, 'lightweight'), urls.lightweight);
    const baseUrl = 'http://localhost:9000/v1';
    const custom = changeLightweightLocalModel({ ...small, baseUrl }, large.modelId, urls);
    assert.equal(resolveEndpointBaseUrl(custom, 'lightweight'), baseUrl);
  });

  it('本地模型：默认(第一项)轻量 qwen3.8-9b / 重推理 qwen4-35b-a3b，并带分档默认端口', () => {
    const l = getProviderStatuses().find((p) => p.provider === 'local')!;
    assert.deepEqual(l.suggestedSmallModels, ['qwen3.8-9b', 'qwen4-35b-a3b']);
    assert.deepEqual(l.suggestedLargeModels, ['qwen4-35b-a3b']);
    // 未设置任何本地环境变量时：轻量 8201、重推理 8200
    if (!process.env.LOCAL_LLM_BASE_URL && !process.env.LOCAL_LLM_LIGHTWEIGHT_BASE_URL && !process.env.LOCAL_LLM_ESCALATION_BASE_URL) {
      assert.equal(l.defaultBaseUrls?.lightweight, 'http://localhost:8201/v1');
      assert.equal(l.defaultBaseUrls?.escalation, 'http://localhost:8200/v1');
    }
  });

  it('Groq：默认(第一项)是 gpt-oss；预设里不含 prompt-guard 分类器（非对话模型）', () => {
    const g = get('groq');
    assert.deepEqual(g.suggestedSmallModels, ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
    assert.deepEqual(g.suggestedLargeModels, ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
    for (const m of [...g.suggestedSmallModels, ...g.suggestedLargeModels]) assert.ok(!m.includes('prompt-guard'), m);
  });
  it('NVIDIA：Nemotron 系列', () => {
    const n = get('nvidia');
    assert.deepEqual(n.suggestedSmallModels, ['nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3-nano']);
    assert.deepEqual(n.suggestedLargeModels, ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-super-vl-120b-a12b']);
  });
});

describe('verifyRuntimeKey 与验证状态持久化', () => {
  let server: http.Server;
  let baseUrl = '';
  let tmpDir = '';
  const prevKeysFile = process.env.AGENTPOD_RUNTIME_KEYS_FILE;
  const prevTavilyBase = process.env.TAVILY_BASE_URL;
  const prevTavilyEnv = process.env.TAVILY_API_KEY;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentpod-key-verify-'));
    process.env.AGENTPOD_RUNTIME_KEYS_FILE = path.join(tmpDir, 'keys.json');
    delete process.env.TAVILY_API_KEY;
    server = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      res.setHeader('content-type', 'application/json');
      if (auth === 'Bearer tvly-valid-key-123456') {
        res.statusCode = 200;
        res.end(JSON.stringify({ results: [] }));
      } else {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'unauthorized' }));
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
    process.env.TAVILY_BASE_URL = baseUrl;
  });

  after(() => {
    server.close();
    if (prevKeysFile === undefined) delete process.env.AGENTPOD_RUNTIME_KEYS_FILE;
    else process.env.AGENTPOD_RUNTIME_KEYS_FILE = prevKeysFile;
    if (prevTavilyBase === undefined) delete process.env.TAVILY_BASE_URL;
    else process.env.TAVILY_BASE_URL = prevTavilyBase;
    if (prevTavilyEnv === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevTavilyEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('有效密钥通过测活并记录 verified；变更或清除后自动失效', async () => {
    const valid = 'tvly-valid-key-123456';
    const okRes = await verifyRuntimeKey('TAVILY_API_KEY', valid);
    assert.equal(okRes.ok, true);

    updateRuntimeKeys({ TAVILY_API_KEY: valid });
    markKeyVerified('TAVILY_API_KEY', valid);
    let tavily = getKeyStatuses().find((k) => k.keyId === 'TAVILY_API_KEY')!;
    assert.equal(tavily.configured, true);
    assert.equal(tavily.verified, true);
    assert.ok(tavily.verifiedAt);

    // 密钥内容被替换但未重新标记验证时，verified 自动失效
    updateRuntimeKeys({ TAVILY_API_KEY: 'tvly-other-unverified-key' });
    tavily = getKeyStatuses().find((k) => k.keyId === 'TAVILY_API_KEY')!;
    assert.equal(tavily.verified, false);
    assert.equal(tavily.verifiedAt, undefined);

    // 清除后恢复未配置且未验证
    updateRuntimeKeys({ TAVILY_API_KEY: '' });
    tavily = getKeyStatuses().find((k) => k.keyId === 'TAVILY_API_KEY')!;
    assert.equal(tavily.configured, false);
    assert.equal(tavily.verified, false);
  });

  it('无效密钥返回失败且错误消息不泄露明文密钥', async () => {
    const bad = 'tvly-bad-secret-999999';
    const res = await verifyRuntimeKey('TAVILY_API_KEY', bad);
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('401'));
    assert.ok(!res.message.includes(bad));
  });
});
