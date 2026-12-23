/**
 * 附件失效（服务重启、超出保留份数）时，聊天接口必须停下并说明，不能在缺附件的情况下照常写作。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { registerApiRoutes } from '../server/appRoutes.ts';

describe('附件失效核对', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';
  const post = (route: string, body: unknown) =>
    fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  before(async () => {
    // 路由会按 cwd 落盘，切到临时目录
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-'));
    process.chdir(dir);
    const app = express();
    app.use(express.json());
    const router = express.Router();
    registerApiRoutes(router);
    app.use(router);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('状态接口只列出已失效的附件', async () => {
    const doc = (await (await post('/api/document/manual', { title: '资料', content: '正文' })).json()) as { docId: string };
    const res = await post('/api/document/status', { docIds: [doc.docId, 'gone'] });
    assert.deepEqual(await res.json(), { missing: ['gone'] });
  });

  it('发送时缺附件返回 409，不进入执行', async () => {
    const res = await post('/api/chat/stream', { prompt: '根据附件写讲稿，html格式', docIds: ['gone'] });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { error: string; missingDocIds: string[] };
    assert.deepEqual(body.missingDocIds, ['gone']);
    assert.match(body.error, /重新上传/);
  });

  it('本轮不使用企业资产时不核对附件', async () => {
    const res = await post('/api/chat/stream', { prompt: '你好', docIds: ['gone'], enterpriseAssets: 'none',
      settings: { lightweight: { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:9/v1' } } });
    assert.equal(res.status, 200);
    await res.text();
  });
});
