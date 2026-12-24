/** 给用户的错误提示：上游原文、密钥、路径都不得出现（设计宪章第 4 条）。 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import { invokeGatewayModel, runTavilyWebSearch } from '../server/gateway.ts';
import { JsonFileError } from '../server/jsonFile.ts';
import { publicErrorHandler, redactSecrets, upstreamHint } from '../server/publicErrors.ts';

/** 临时屏蔽并收集日志 */
async function captureLogs(run: () => Promise<void>): Promise<string> {
  const { warn, error } = console;
  const lines: string[] = [];
  console.warn = console.error = (...args: unknown[]) => void lines.push(args.join(' '));
  try {
    await run();
  } finally {
    Object.assign(console, { warn, error });
  }
  return lines.join('\n');
}

async function serve(app: http.RequestListener, run: (url: string) => Promise<void>) {
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

describe('错误提示不外泄', () => {
  it('按状态码和正文归类，返回的都是固定短语', () => {
    assert.match(upstreamHint(401, 'Incorrect API key sk-abc'), /密钥无效/);
    assert.match(upstreamHint(400, "This model's maximum context length is 8192 tokens"), /上下文长度/);
    assert.match(upstreamHint(429, '{"code":"insufficient_quota"}'), /额度不足/);
    assert.match(upstreamHint(503, 'x'), /暂时不可用/);
    for (const status of [undefined, 400, 401, 403, 404, 418, 500]) assert.doesNotMatch(upstreamHint(status, 'secret-host'), /secret-host/);
  });

  it('日志脱敏：已知密钥与常见密钥写法都抹掉', () => {
    const out = redactSecrets('key my-own-key, sk-proj-abc123456, Bearer abc.def, AIzaSyA1234567890, 普通文字', 'my-own-key', '');
    assert.doesNotMatch(out, /my-own-key|abc123456|abc\.def|AIza/);
    assert.match(out, /普通文字/);
  });

  it('模型与搜索接口：上游正文不进错误提示，密钥不进日志', async () => {
    const names = ['TAVILY_API_KEY', 'TAVILY_BASE_URL', 'LOCAL_LLM_API_KEY'] as const;
    const saved = names.map((n) => process.env[n]);
    process.env.TAVILY_API_KEY = 'my-tavily-key';
    process.env.LOCAL_LLM_API_KEY = 'my-llm-key';
    try {
      await serve((req, res) => {
        res.statusCode = 400;
        res.end(`bad request from 10.0.0.8 with ${req.headers.authorization?.slice(7)}`);
      }, async (url) => {
        process.env.TAVILY_BASE_URL = url;
        const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: url };
        const safe = (e: Error) => /（400）：请求被拒绝/.test(e.message) && !/10\.0\.0\.8|my-/.test(e.message);
        const logs = await captureLogs(async () => {
          await assert.rejects(
            invokeGatewayModel({ endpoint, tier: 'lightweight', systemInstruction: 's', messages: [{ role: 'user', text: 'hi' }], allowTools: false }),
            safe,
          );
          await assert.rejects(runTavilyWebSearch('q', endpoint, { summarize: false }), safe);
        });
        assert.match(logs, /10\.0\.0\.8/, '排障原文留在日志');
        assert.doesNotMatch(logs, /my-tavily-key|my-llm-key/);
      });
    } finally {
      names.forEach((n, i) => {
        if (saved[i] === undefined) delete process.env[n];
        else process.env[n] = saved[i];
      });
    }
  });

  it('全局兜底：未知异常只给固定短语，自己的文案照常返回', async () => {
    const app = express();
    app.use(express.json({ limit: '1kb' }));
    app.post('/boom', () => { throw new Error("ENOENT: open '/srv/secret.json'"); });
    app.post('/file', () => { throw new JsonFileError('会议词典文件损坏'); });
    app.use(publicErrorHandler);
    await serve(app, async (url) => {
      const post = async (path: string, body = '{}') => {
        const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
        return [r.status, ((await r.json()) as { error: string }).error] as const;
      };
      const logs = await captureLogs(async () => {
        const [status, error] = await post('/boom');
        assert.equal(status, 500);
        assert.doesNotMatch(error, /ENOENT|secret/);
        assert.deepEqual(await post('/file'), [400, '会议词典文件损坏']);
        assert.deepEqual(await post('/file', '{"password": oops'), [400, '请求内容不是有效的 JSON']);
        assert.equal((await post('/file', JSON.stringify(['x'.repeat(2000)])))[0], 413);
      });
      assert.match(logs, /ENOENT/);
    });
  });
});
