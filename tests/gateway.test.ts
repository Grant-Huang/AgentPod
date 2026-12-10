/** 网关回归测试：部署团队反馈的问题 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { invokeGatewayModel, normalizeSchemaForOpenAi } from '../server/gateway.ts';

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
