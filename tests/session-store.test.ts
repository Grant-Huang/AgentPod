/** 会话留存：服务端逐个存文件，浏览器只暂存没存上去的；换浏览器、重启、断网和删除都不丢不复活 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { sessionRouter } from '../server/sessionStore.ts';
import { SESSIONS_STORAGE_KEY, createEmptySession } from '../src/app/appStorage.ts';
import { SessionSync } from '../src/app/sessionSync.ts';
import type { ChatSession } from '../src/shared/types.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-store-'));
let dir = '';
const app = express();
app.use('/api/sessions', sessionRouter());
const server = app.listen(0, '127.0.0.1');
const base = await new Promise<string>((resolve) =>
  server.once('listening', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const realFetch = globalThis.fetch;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(root, 'case-'));
  process.env.AGENTPOD_SESSIONS_DIR = dir;
});
after(() => {
  server.close();
  delete process.env.AGENTPOD_SESSIONS_DIR;
  fs.rmSync(root, { recursive: true, force: true });
});

/** 一个浏览器：独立的本地存储，可以断网 */
function browser() {
  const data = new Map<string, string>();
  const state = { offline: false, puts: 0 };
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  const open = () => new SessionSync({
    storage,
    fetch: (url, init) => {
      if (init?.method === 'PUT') state.puts += 1;
      return state.offline ? Promise.reject(new TypeError('offline')) : realFetch(base + String(url), init);
    },
  });
  return { state, open, stashed: () => data.has(SESSIONS_STORAGE_KEY) };
}

const files = () => fs.readdirSync(dir).sort();
async function until(ok: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!ok()) {
    assert.ok(Date.now() < deadline, '等待保存超时');
    await new Promise((r) => setTimeout(r, 20));
  }
}
const say = (s: ChatSession, content: string, at = new Date().toISOString()): ChatSession => ({
  ...s, updatedAt: at, messages: [...s.messages, { id: 'm' + s.messages.length, role: 'user', content, createdAt: at }],
});
const put = (id: string, body: unknown) => realFetch(`${base}/api/sessions/${id}`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

describe('会话留存', () => {
  it('超过 30 个会话也全量保存，换浏览器能看到；再次打开不重复保存', async () => {
    const a = browser();
    const sync = a.open();
    const { sessions } = await sync.load();
    assert.equal(sessions.length, 3, '首次使用给出空会话和两个示例');
    const many = Array.from({ length: 35 }, (_, i) => say(createEmptySession(`会话${i}`), `口头数字 ${i}`));
    sync.update(many);
    assert.ok(a.stashed(), '存上去之前先暂存在浏览器');
    await until(() => files().length === 35 && !a.stashed());
    assert.equal(fs.statSync(path.join(dir, files()[0])).mode & 0o777, 0o600);

    const b = browser();
    const again = b.open();
    const loaded = (await again.load()).sessions;
    assert.equal(loaded.length, 35);
    assert.ok(loaded.some((s) => s.messages[0].content === '口头数字 34'));
    again.update(loaded);
    assert.equal(b.stashed(), false);
    assert.equal(b.state.puts, 0);
    sync.stop();
    again.stop();
  });

  it('断网时留在浏览器并提示一次，下次打开补存', async () => {
    const a = browser();
    const sync = a.open();
    await sync.load();
    a.state.offline = true;
    const problems: string[] = [];
    sync.onProblem = (text) => problems.push(text);
    const s = say(createEmptySession('离线'), '还没存上');
    sync.update([s]);
    await until(() => problems.length === 1);
    assert.match(problems[0], /自动重试/);
    sync.stop();
    assert.deepEqual(files(), []);

    a.state.offline = false;
    const next = a.open();
    const { sessions } = await next.load();
    assert.deepEqual(sessions.map((x) => x.title), ['离线']);
    next.update(sessions);
    await until(() => files().length === 1 && !a.stashed());
    next.stop();
  });

  it('同一会话两边都有时用较新的一版', async () => {
    const s = createEmptySession('两边');
    const a = browser();
    const first = a.open();
    await first.load();
    a.state.offline = true;
    first.update([say(s, '浏览器里的旧内容', '2026-01-01T00:00:00.000Z')]);
    first.stop();
    a.state.offline = false;
    await put(s.id, say(s, '服务端的新内容', '2026-01-02T00:00:00.000Z'));
    const { sessions } = await a.open().load();
    assert.equal(sessions[0].messages[0].content, '服务端的新内容');
  });

  it('删除会同步到服务端，其他浏览器不会让它复活', async () => {
    const a = browser();
    const b = browser();
    const [syncA, syncB] = [a.open(), b.open()];
    await syncA.load();
    const [keep, drop] = [createEmptySession('留下'), createEmptySession('删除')];
    syncA.update([keep, drop]);
    await until(() => files().length === 2 && !a.stashed());
    syncB.update((await syncB.load()).sessions);
    syncA.update([keep]);
    await until(() => files().length === 1);
    assert.deepEqual((await b.open().load()).sessions.map((s) => s.title), ['留下']);
    syncA.stop();
    syncB.stop();
  });

  it('读取失败时报错，不当成没有会话', async () => {
    const a = browser();
    a.state.offline = true;
    await assert.rejects(a.open().load());
  });

  it('损坏的文件跳过并提示，原件不动', async () => {
    fs.writeFileSync(path.join(dir, 'sess_bad.json'), '{坏的');
    const { notice } = await browser().open().load();
    assert.match(notice ?? '', /1 个会话文件损坏/);
    assert.equal(fs.readFileSync(path.join(dir, 'sess_bad.json'), 'utf8'), '{坏的');
  });

  it('编号不合法或与内容不符时拒绝，超过 4MB 的会话能保存', async () => {
    const s = createEmptySession('大');
    assert.equal((await put('..%2Foutside', { ...s, id: '../outside' })).status, 400);
    assert.equal((await put('other', s)).status, 400);
    assert.equal((await put(s.id, { id: s.id })).status, 400);
    assert.equal((await realFetch(`${base}/api/sessions/..%2Foutside`, { method: 'DELETE' })).status, 400);
    assert.deepEqual(files(), []);
    assert.equal((await put(s.id, say(s, 'x'.repeat(5 * 1024 * 1024)))).status, 200);
  });
});
