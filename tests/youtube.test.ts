import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DEFAULT_GATEWAY_SETTINGS as settings } from '../src/shared/types.ts';
import { videoSource, videoPrompt, youtubeId } from '../server/exec/youtube.ts';
import { handleUserMessage, taskManager } from '../server/exec/orchestrator.ts';
import { getDocumentContexts } from '../server/docParser.ts';

const id = 'LZlbXApG60E';
const watch = 'https://www.youtube.com/watch?v=' + id;
const baseUrl = 'https://www.youtube.com/api/timedtext?v=' + id;
const html = JSON.stringify({ videoDetails: { title: 'Example Talk' }, captionTracks: [
  { baseUrl: baseUrl + '&lang=en', kind: 'asr' }, { baseUrl }, { baseUrl: 'https://example.com/' },
] });
const captions = JSON.stringify({ events: [{ tStartMs: 62000, segs: [{ utf8: 'hello' }] }] });

it('识别视频链接，拒绝伪造域名', () => {
  for (const url of [watch, 'https://youtu.be/' + id, 'https://youtube.com/shorts/' + id])
    assert.equal(youtubeId('总结 (' + url + ')'), id);
  assert.equal(youtubeId(watch.replace('www.', 'fake.')), undefined);
});

it('人工字幕优先，失效后读取自动字幕，不访问外站字幕地址', async t => {
  let manual = true;
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url.href);
    return new Response(url.href === watch ? html : manual || url.searchParams.has('lang') ? captions : '');
  });
  const first = await videoSource(id, settings);
  assert.match(first!.notice, /人工字幕/);
  assert.match(first!.content, /01:02.*hello/);
  assert.equal(requests.length, 2);
  manual = false;
  assert.match((await videoSource(id, settings))!.notice, /自动字幕/);
  assert.equal(requests.length, 5);
});

it('字幕失败时按标题搜索，仅接受可关联的公开资料', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(html));
  let title = 'Example Talk';
  const search: NonNullable<Parameters<typeof videoSource>[3]> = async q => {
    assert.match(q, /Example Talk/);
    return { summary: '', shared: false, sources: [], meta: { topic: 'general', relaxed: false, resultCount: 1, duplicatesDropped: 0 },
      pages: [{ source: { title, url: 'https://example.org/article' }, content: '正文'.repeat(100) }] };
  };
  assert.match((await videoSource(id, settings, undefined, search))!.notice, /替代资料.*\nhttps:/);
  title = 'Unrelated';
  assert.equal(await videoSource(id, settings, undefined, search), undefined);
  await assert.rejects(videoSource(id, settings, AbortSignal.abort(), search), { name: 'AbortError' });
});

it('普通会话 Native 和 Pi 在创建任务前收到字幕文档', async t => {
  t.mock.method(globalThis, 'fetch', async (url: URL) => new Response(url.href === watch ? html : captions));
  const stop = new Error('captured');
  const tiers: string[] = [];
  t.mock.method(taskManager, 'create', (p: Parameters<typeof taskManager.create>[0]) => {
    tiers.push(p.tier);
    assert.match(getDocumentContexts(p.input.docIds)[0].fullText, /hello/);
    throw stop;
  });
  for (const routingStrategy of ['auto', 'pi'] as const) {
    await assert.rejects(handleUserMessage({ conversationId: 'yt-' + routingStrategy, messageId: id,
      settings: { ...settings, routingStrategy }, prompt: watch, history: [], detach: true, emit() {} }), stop);
  }
  assert.deepEqual(tiers, ['native', 'pi']);
});

it('无法取得资料时如实提示，不创建生成任务', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const create = t.mock.method(taskManager, 'create');
  let text = '';
  await handleUserMessage({ conversationId: 'yt-fail', messageId: id, settings, prompt: watch, history: [], detach: true,
    emit(e) { if (e.type === 'text_delta') text += e.delta; } });
  assert.match(text, /未能获取 YouTube 字幕.*Tavily.*上传/);
  assert.equal(create.mock.callCount(), 0);
});

it('紧接的追问沿用视频文档，不重新请求 YouTube', async t => {
  const { createManualDocumentContext } = await import('../server/docParser.ts');
  const doc = createManualDocumentContext('YouTube', 'test transcript');
  t.mock.method(taskManager, 'latestVideo', () => doc.docId);
  const stop = new Error('captured');
  t.mock.method(taskManager, 'create', (p: Parameters<typeof taskManager.create>[0]) => {
    assert.deepEqual(p.input.docIds, [doc.docId]);
    throw stop;
  });
  await assert.rejects(handleUserMessage({ conversationId: 'yt-follow', messageId: id, settings,
    prompt: '总结刚才的视频', history: [], detach: true, emit() {} }), stop);
});

it('视频全文进入用户消息，保留长字幕末尾且不混入其他附件', () => {
  const fullText = '[00:00:00] 开头\n' + '字幕'.repeat(12000) + '\n[01:30:00] 结尾';
  const docs = [{ docId: 'other', fullText: '其他附件' }, { docId: id, fullText }];
  const prompt = videoPrompt(watch, docs, id);
  assert.equal(JSON.parse(prompt.split('\n\n')[2]).youtube, fullText);
  assert.ok(prompt.startsWith(watch));
  assert.ok(!prompt.includes('其他附件'));
  assert.equal(videoPrompt(watch, docs), watch);
  assert.throws(() => videoPrompt(watch, [], id), /失效/);
});

it('深入分析和分章报告追问复用同一份完整字幕', async t => {
  const { createManualDocumentContext } = await import('../server/docParser.ts');
  const { writingPlan } = await import('../server/exec/documentPlan.ts');
  const text = '[00:00:01] 生产成本与质量分析。\n'.repeat(1800) + '[01:00:00] 结论';
  const doc = createManualDocumentContext('YouTube', text);
  t.mock.method(taskManager, 'latestVideo', () => doc.docId);
  const stop = new Error('captured');
  t.mock.method(taskManager, 'create', (p: Parameters<typeof taskManager.create>[0]) => {
    const docs = getDocumentContexts(p.input.docIds);
    assert.equal(p.input.videoDocId, doc.docId);
    assert.equal(docs[0].fullText, text);
    if (p.input.prompt.includes('分章')) assert.ok(writingPlan(p.input.prompt, docs, 0));
    throw stop;
  });
  for (const prompt of ['深入分析成本变化的原因', '根据附件分章写一份5000字报告，html格式']) {
    await assert.rejects(handleUserMessage({ conversationId: 'yt-analysis', messageId: id, settings,
      prompt, history: [], detach: true, emit() {} }), stop);
  }
});
