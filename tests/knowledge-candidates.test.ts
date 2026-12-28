/** 知识候选：只收会话里真实出现的原话，去重不误合并，确认有把关，导出不带会话信息 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import express from 'express';
import { candidatesRouter, listCandidates, scanNext } from '../server/knowledgeCandidates.ts';
import { saveSession } from '../server/sessionStore.ts';
import { createEmptySession } from '../src/app/appStorage.ts';
import type { ChatMessage, ChatSession, ModelEndpointConfig } from '../src/shared/types.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-candidates-'));
let file = '';
/** 假模型：依次返回 replies，记下收到的会话内容 */
let replies: string[] = [];
let prompts: string[] = [];
const app = express();
app.use(express.json());
app.post('/v1/chat/completions', (req, res) => {
  prompts.push(JSON.stringify(req.body.messages));
  const content = replies.shift() ?? '{"items":[]}';
  if (!req.body.stream) return res.json({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  res.setHeader('Content-Type', 'text/event-stream');
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
app.use('/api/knowledge/candidates', candidatesRouter());
const server = app.listen(0, '127.0.0.1');
const base = await new Promise<string>((resolve) =>
  server.once('listening', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
const endpoint: ModelEndpointConfig = { provider: 'local', modelId: 'm', baseUrl: `${base}/v1` };

beforeEach(() => {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  process.env.AGENTPOD_SESSIONS_DIR = path.join(dir, 'sessions');
  file = process.env.AGENTPOD_KNOWLEDGE_CANDIDATES_FILE = path.join(dir, 'candidates.json');
  replies = [];
  prompts = [];
});
after(() => {
  server.close();
  delete process.env.AGENTPOD_SESSIONS_DIR;
  delete process.env.AGENTPOD_KNOWLEDGE_CANDIDATES_FILE;
  fs.rmSync(root, { recursive: true, force: true });
});

let clock = 0;
const message = (id: string, role: 'user' | 'assistant', content: string): ChatMessage => ({
  id, role, content, createdAt: new Date(Date.UTC(2026, 11, 1) + clock++ * 1000).toISOString(),
});
function session(id: string, ...texts: string[]): ChatSession {
  const s = { ...createEmptySession(), id, title: `会话${id}`, messages: texts.map((t, i) => message(`${id}-${i}`, 'user', t)) };
  saveSession(s);
  return s;
}
const item = (content: string, quote: string, extra: object = {}) =>
  ({ kind: 'metric', title: '停机口径', content, scope: '全厂', corrected: false, message: 1, quote, ...extra });
const reply = (...items: object[]) => replies.push(JSON.stringify({ items }));
const post = async (url: string, body: object = {}) => {
  const res = await fetch(`${base}/api/knowledge/candidates/${url}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

describe('知识候选', () => {
  it('原话不在会话里、只出现在助手回答里或类别无效的都不收', async () => {
    const s = session('a', '换型停机不计入 故障停机');
    s.messages.unshift(message('r', 'assistant', '设备 M-07 就是 3 号注塑机'));
    s.messages[0]!.createdAt = '2026-01-01T00:00:00.000Z';
    saveSession(s);
    reply(
      item('换型停机不计入故障停机', '换型停机不计入故障停机', { message: 9 }),
      item('计划保养不计入停机', '计划保养不计入停机'),
      item('M-07 是 3 号注塑机', '设备 M-07 就是 3 号注塑机'),
      item('无效类别', '换型停机不计入', { kind: 'preference' }),
    );
    assert.deepEqual(await scanNext(endpoint), { added: 1, merged: 0, remaining: 0, failedSessionId: null });
    const [only] = listCandidates().candidates;
    assert.equal(only!.sources[0]!.messageId, 'a-0');
    assert.match(prompts[0]!, /仅供理解/);
  });

  it('整理过的不再送模型，会话有新内容时只送新的；对照会话不参与', async () => {
    const s = session('a', '第一句话');
    saveSession({ ...session('b', '对照问题'), mode: 'compare' });
    await scanNext(endpoint);
    assert.equal(listCandidates().unscanned, 0);
    saveSession({ ...s, messages: [...s.messages, message('a-new', 'user', '后来补充的')] });
    assert.equal(listCandidates().unscanned, 1);
    await scanNext(endpoint);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1]!, /后来补充的/);
    assert.doesNotMatch(prompts[1]!, /第一句话|对照问题/);
  });

  it('桌面设计会话的说明也会整理；长会话分段，不漏后面的内容', async () => {
    const turn = message('t', 'user', '');
    saveSession({ ...session('d'), desktopDesignTurns: [{ id: 't', role: 'user', text: '良率按首检算', createdAt: turn.createdAt }] });
    await scanNext(endpoint);
    assert.match(prompts[0]!, /良率按首检算/);
    session('long', '甲'.repeat(3500), '乙'.repeat(3500));
    assert.equal((await scanNext(endpoint)).remaining, 1);
    assert.equal((await scanNext(endpoint)).remaining, 0);
    assert.match(prompts[2]!, /乙/);
  });

  it('同样的说法合并来源；数字、肯定否定或适用范围不同的不合并', async () => {
    const say: Array<[text: string, scope: string]> = [
      ['停机超过30分钟算重大停机', '全厂'],
      ['停机超过30分钟，算重大停机', '全厂'],
      ['停机超过50分钟算重大停机', '全厂'],
      ['停机超过30分钟不算重大停机', '全厂'],
      ['停机超过30分钟算重大停机', '2 号线'],
    ];
    for (const [i, [text, scope]] of say.entries()) {
      session(`s${i}`, text);
      reply(item(text, text, { kind: 'rule', scope }));
      await scanNext(endpoint);
    }
    const { candidates } = listCandidates();
    assert.equal(candidates.length, 4);
    assert.equal(candidates[0]!.sessionCount, 2, '多个会话提到的排在前面');
    assert.equal(candidates[0]!.related.length, 2, '同主题的不同说法要提示，其他产线的不算');
    assert.deepEqual(candidates.find((c) => c.scope === '2 号线')!.related, []);
  });

  it('忽略过的说法再次出现时不重新提出', async () => {
    session('a', '换型停机不计入故障停机');
    reply(item('换型停机不计入故障停机', '换型停机不计入故障停机'));
    await scanNext(endpoint);
    await post(`${listCandidates().candidates[0]!.id}/dismiss`);
    session('b', '换型停机不计入故障停机');
    reply(item('换型停机不计入故障停机', '换型停机不计入故障停机'));
    assert.equal((await scanNext(endpoint)).merged, 1);
    assert.deepEqual(listCandidates().candidates.map((c) => c.status), ['dismissed']);
  });

  it('模型输出坏了重试一次，仍失败则保留待整理，跳过后能继续下一个', async () => {
    session('a', '第一个会话');
    replies.push('不是 JSON', '还不是');
    const failed = await scanNext(endpoint);
    assert.equal(failed.failedSessionId, 'a');
    assert.equal(prompts.length, 2);
    assert.equal(listCandidates().unscanned, 1);
    session('b', '第二个会话');
    assert.equal((await scanNext(endpoint, ['a'])).failedSessionId, null);
    assert.equal(listCandidates().unscanned, 1);
  });

  it('确认须有适用范围；与已确认的同主题要再次确认；导出只含已确认内容', async () => {
    session('a', '换型停机不计入故障停机，换型停机要计入故障停机');
    reply(
      item('换型停机不计入故障停机', '换型停机不计入故障停机', { scope: '' }),
      item('换型停机要计入故障停机', '换型停机要计入故障停机', { scope: '' }),
    );
    await scanNext(endpoint);
    const [first, second] = listCandidates().candidates;
    const body = { kind: 'metric', title: first!.title, content: first!.content };
    assert.equal((await post(`${first!.id}/confirm`, body)).status, 400);
    assert.equal((await post(`${first!.id}/confirm`, { ...body, scope: '全厂' })).status, 200);
    const other = { ...body, content: second!.content, scope: '全厂' };
    assert.equal((await post(`${second!.id}/confirm`, other)).status, 409);
    assert.equal(listCandidates().candidates.find((c) => c.id === second!.id)!.status, 'pending');
    assert.equal((await post(`${second!.id}/confirm`, { ...other, acceptRelated: true })).status, 200);
    await post(`${second!.id}/reopen`);

    const exported = await (await fetch(`${base}/api/knowledge/candidates/export`)).json();
    assert.equal(exported.items.length, 1);
    assert.deepEqual(Object.keys(exported.items[0]).sort(), ['confirmedAt', 'content', 'id', 'kind', 'scope', 'title']);
    // 带引号比对：随机 UUID 里可能恰好含有 a-0（例如 838a-0515）
    assert.doesNotMatch(JSON.stringify(exported), /会话a|"a-0"/);
  });

  it('候选文件损坏时报错并保留原件', async () => {
    session('a', '一句话');
    fs.writeFileSync(file, '{坏');
    assert.equal((await fetch(`${base}/api/knowledge/candidates`)).status, 503);
    assert.equal((await post('scan', { settings: { lightweight: endpoint } })).status, 503);
    assert.equal(fs.readFileSync(file, 'utf8'), '{坏');
  });
});
