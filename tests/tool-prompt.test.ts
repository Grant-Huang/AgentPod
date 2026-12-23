/**
 * 系统提示只能提到本次请求真正提供的工具。
 * 线上现象：问“配图说明来料检验……”时没有提供 web_search，提示里却写着“查新闻先调 web_search”，
 * 模型照着调用，服务商以“tool was not in request.tools”拒绝整次请求，用户看到任务失败。
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { it } from 'node:test';
import type { GatewaySettings } from '../src/shared/types.ts';

process.chdir(mkdtempSync(`${tmpdir()}/tool-prompt-`));
const { runHarnessSession } = await import('../server/harness.ts');

/** 用本机假服务跑一轮，返回发给模型的最后一次请求 */
async function lastRequest(prompt: string): Promise<{ system: string; tools: string[] }> {
  let body: any;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      body = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '好的。' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const ep = { provider: 'local' as const, modelId: 'fake', label: 'fake', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
    const settings: GatewaySettings = { lightweight: ep, escalation: ep, maxSteps: 2, sqlErrorThreshold: 2, autoEscalate: false };
    await runHarnessSession({ prompt, history: [], tables: [], docs: [], settings, emit: () => {} } as unknown as Parameters<typeof runHarnessSession>[0]);
  } finally {
    server.close();
  }
  return { system: body.messages[0].content, tools: (body.tools ?? []).map((t: any) => t.function.name) };
}

it('没有提供的工具不出现在系统提示里；提供了的写明用法', async () => {
  const plain = await lastRequest('配图说明来料检验要依次过哪几关，每一关不通过怎么办？');
  assert.ok(!plain.tools.includes('web_search') && !plain.tools.includes('create_artifact'));
  assert.match(plain.system, /没有可用工具/);
  assert.doesNotMatch(plain.system, /web_search|create_artifact/);

  const news = await lastRequest('联网搜索最新的固态电池新闻');
  assert.ok(news.tools.includes('web_search'));
  assert.match(news.system, /查新闻先调 `web_search`/);
});
