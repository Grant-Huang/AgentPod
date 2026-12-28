import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DEFAULT_GATEWAY_SETTINGS as settings } from '../src/shared/types.ts';
import { getDocumentContexts } from '../server/docParser.ts';
import { documentCommand, documentLink, sitePages, siteRequest, siteServices } from '../server/exec/documentSite.ts';
import { publicAddress, scoped, UnsafeAddress } from '../server/exec/publicDocs.ts';
import { handleUserMessage, taskManager } from '../server/exec/orchestrator.ts';

const root = new URL('https://orca.dev/docs');
const content = 'Choose Add Account and finish the login in your browser. ';
const index = Array.from(
  { length: 10 },
  (_, i) => '- [Chapter ' + i + '](/docs/' + i + ') ([raw markdown](/docs/' + i + '.md))',
).join('\n');

it('限制协议、站点、目录、查询参数和私网地址', async () => {
  assert.equal(documentLink('请读 [目录](https://orca.dev/docs/#intro)')?.href, root.href);
  assert.equal(documentLink('https://example.com/news'), undefined);
  for (const url of [
    'http://orca.dev/docs',
    'https://orca.dev.evil.com/docs',
    '/docs2',
    '/docs/../admin',
    '/docs/%2fadmin',
    '/docs?a=b',
    'https://user@orca.dev/docs',
  ])
    assert.equal(scoped(root, url), undefined);
  for (const ip of ['127.0.0.1', '10.2.3.4', '169.254.169.254', '192.168.1.1', '100.64.0.1', '::1', '::ffff:127.0.0.1'])
    assert.equal(publicAddress(ip), false);
  assert.ok(publicAddress('104.21.16.1'));
  assert.equal(await sitePages('local', new URL('https://127.0.0.1/docs'), 'test', settings), undefined);
  await assert.rejects(sitePages('abort', root, 'test', settings, AbortSignal.abort()), { name: 'AbortError' });
});

it('目录选页、缓存、切换主题、刷新和清除，模型只能返回目录编号', async (t) => {
  const reads: string[] = [];
  t.mock.method(siteServices, 'read', async (url: URL) => {
    reads.push(url.pathname);
    return url.pathname.endsWith('llms.txt') ? index : content;
  });
  t.mock.method(siteServices, 'choose', async () => ({ text: '{"ids":[999,"https://evil.example",8]}' }));
  const run = (prompt: string) => sitePages('case', root, prompt, settings);
  const first = await run('登录');
  assert.equal(first?.docs[0].url, root.href + '/8');
  assert.equal(first?.docs.length, 5);
  assert.ok(reads.includes('/docs/8.md'));
  assert.equal(siteRequest('case', '继续', true)?.href, root.href);
  assert.equal(siteRequest('other', '继续', true), undefined);
  assert.equal((await run('全部章节培训'))?.docs.length, 10);
  assert.equal(reads.length, 11);
  await run('刷新文档');
  assert.equal(reads.length, 17);
  assert.equal(siteRequest('case', '清除文档源', true), undefined);
});

it('HTML 导航、相对路径、递归与去重，过滤脚本、外站和失败页面', async (t) => {
  const reads: string[] = [];
  t.mock.method(siteServices, 'read', async (url: URL) => {
    reads.push(url.href);
    if (url.href === root.href)
      return (
        '<html><nav><a href="child">Child</a><a href="/docs/missing">Missing</a><a href="//other.org/">Other</a></nav><main>' +
        content +
        '<script>secret</script></main></html>'
      );
    if (url.pathname === '/docs/child') return '<article>' + content + '<a href="/docs/sub">Nested</a></article>';
    if (url.pathname === '/docs/sub') return content + '[Root](/docs)';
    throw Error();
  });
  const result = await sitePages('html', root, 'test', settings);
  assert.equal(result?.docs.length, 3);
  assert.ok(reads.every((url) => url.startsWith(root.href)));
  assert.ok(!result.docs[0].text.includes('secret'));
  assert.match(result.notice, /部分页面/);
});

it('站点地图发现，合并文档和 Tavily 站内回退', async (t) => {
  let mode = 'map';
  t.mock.method(siteServices, 'read', async (url: URL) => {
    if (mode === 'blocked') throw new UnsafeAddress();
    if (mode === 'full' && url.pathname.endsWith('llms-full.txt')) return content;
    if (mode === 'map' && url.pathname === '/sitemap.xml') return '<loc>https://orca.dev/docs/how</loc>';
    if (url.pathname === '/docs/how') return content;
    return '';
  });
  const search = t.mock.method(siteServices, 'search', async (q: string) => {
    assert.ok(!q.includes('private'));
    return {
      pages: ['/docs/login', '/outside'].map((path) => ({
        source: { title: 'Login', url: root.origin + path },
        content: content.repeat(3),
      })),
    };
  });
  const run = () => sitePages(mode, root, 'private', settings);
  assert.equal((await run())?.docs[0].url, root.href + '/how');
  mode = 'full';
  assert.equal((await run())?.docs[0].text, content.trim());
  mode = 'blocked';
  assert.equal(await run(), undefined);
  mode = 'fallback';
  assert.equal((await run())?.docs.length, 1);
  assert.equal(search.mock.callCount(), 1);
});

it('Native 和 Pi 同一会话跨轮问答与创作只收到已读页面，失败时不生成', async (t) => {
  t.mock.method(siteServices, 'read', async (url: URL) => {
    if (url.hostname !== root.hostname) return '';
    return url.pathname.endsWith('llms.txt') ? '[Login](/docs/login)' : content;
  });
  t.mock.method(siteServices, 'search', async () => ({ pages: [] }));
  const stop = new Error('captured');
  const tiers: string[] = [];
  t.mock.method(taskManager, 'create', (p: Parameters<typeof taskManager.create>[0]) => {
    tiers.push(p.tier);
    assert.deepEqual(p.input.siteDocIds, p.input.docIds);
    const doc = getDocumentContexts(p.input.docIds)[0];
    assert.equal(doc.web?.url, root.href + '/login');
    assert.match(doc.fullText, /Add Account/);
    throw stop;
  });
  let text = '';
  const run = (prompt: string, routingStrategy: 'pi' | 'auto') =>
    handleUserMessage({
      conversationId: 'doc-site',
      messageId: prompt,
      prompt,
      settings: { ...settings, routingStrategy },
      history: [],
      detach: true,
      enterpriseAssets: 'none',
      docIds: ['ignored'],
      emit(e) {
        if (e.type === 'text_delta') text += e.delta;
      },
    });
  await assert.rejects(run(root.href, 'auto'), stop);
  await assert.rejects(run('怎么登录？', 'pi'), stop);
  await assert.rejects(run('制作培训 PPT', 'auto'), stop);
  await run('https://example.org/docs', 'pi');
  assert.match(text, /未能取得/);
  assert.deepEqual(tiers, ['native', 'pi', 'native']);
});

it('单页超过六万和总量超过十八万时保存正文尾部；通读无需选页，进度和续读沿用相同版本', async t => {
  let calls = 0;
  t.mock.method(siteServices, 'read', async (url: URL) => {
    calls++;
    return url.pathname.endsWith('llms.txt') ? index : ('原文'.repeat(35000) + '尾款' + url.pathname);
  });
  const run = (q: string) => sitePages('long-site',root,q,settings);
  const first = await run('请通读全文');
  assert.equal(first?.complete,true);
  assert.equal(first?.docs.length,10);
  const ids = first!.docs.map(p => p.docId!);
  assert.ok(getDocumentContexts(ids).every(d => d.fullText.includes('尾款')));
  assert.deepEqual((await run('查看阅读进度'))?.docs.map(p => p.docId),ids);
  assert.deepEqual((await run('继续阅读'))?.docs.map(p => p.docId),ids);
  assert.equal(calls,11);
});

it('首轮证据触发补读，未授权编号和外部地址不能被请求', async t => {
  const urls: string[] = [];
  t.mock.method(siteServices,'read',async (url:URL) => {
    urls.push(url.href);
    return url.pathname.endsWith('llms.txt') ? index : 'See chapter 9 for configuration and detailed setup instructions.';
  });
  t.mock.method(siteServices,'choose', async (p: {systemInstruction:string}) => ({
    text: p.systemInstruction.includes('补读') ? '{"ids":[9,9,99,"https://evil.example"]}' : '{"ids":[0]}',
  }));
  const result = await sitePages('supplement',root,'怎么配置？',settings);
  assert.equal(result?.docs.length,6);
  assert.ok(result?.docs.some(p => p.url.endsWith('/9')));
  assert.ok(urls.every(url => url.startsWith(root.href)));
});

it('目录缺页时保留成功页面，续读只重取缺页，不让 Tavily 代替原文', async t => {
  let missing = true;
  let good = 0;
  t.mock.method(siteServices,'read',async (url:URL) => {
    if (url.pathname.endsWith('llms.txt')) return '[OK](/docs/ok)\n[Retry](/docs/retry)';
    if (url.pathname.endsWith('ok')) good++;
    else if (missing) return '';
    return content;
  });
  const run = (q:string) => sitePages('retry-site',root,q,settings);
  const partial = await run('通读所有子页面');
  assert.equal(partial?.complete,false);
  assert.deepEqual(partial?.missing,[root.href + '/retry']);
  missing = false;
  const resumed = await run('继续阅读');
  assert.equal(resumed?.complete,true);
  assert.equal(resumed?.previous,'通读所有子页面');
  assert.equal(good,1);
});

it('写作以本章主题补读第 24 段后的原文，保留 URL 和行号', async t => {
  const { chapterReading } = await import('../server/exec/chapterReading.ts');
  const { readBlocks } = await import('../server/exec/sourceFidelity.ts');
  t.mock.method(siteServices,'read',async (url:URL) => url.pathname.endsWith('llms.txt') ?
    '[Billing](/docs/billing)' : ('general words '.repeat(100) + '\n').repeat(160) + '异常结算规则 TAIL42');
  const result = await sitePages('writing-tail',root,'写结算说明',settings);
  const docs = getDocumentContexts([result!.docs[0].docId!]);
  const blocks = readBlocks(docs);
  assert.ok(blocks.length > 24);
  const reader = chapterReading(docs,blocks,'异常结算规则');
  assert.ok(reader.read.some(b => b.text.includes('TAIL42')));
  const evidence = reader.supplement('异常结算规则');
  assert.match(evidence,/TAIL42/);
  assert.match(evidence,/L\d+-\d+ https:\/\/orca.dev\/docs\/billing/);
});

it('超过单轮八十页时下一轮只抓剩余页，目录覆盖完整后才允许通读', async t => {
  const directory = Array.from({length:81},(_,i) => '[Item](/docs/p'+i+')').join('\n');
  let reads = 0;
  t.mock.method(siteServices,'read',async (url:URL) => {
    if (url.pathname.endsWith('llms.txt')) return directory;
    reads++;
    return content;
  });
  const first = await sitePages('many',root,'通读全文',settings);
  assert.equal(first?.complete,false);
  assert.equal(first?.missing.length,1);
  const next = await sitePages('many',root,'继续阅读',settings);
  assert.equal(next?.complete,true);
  assert.equal(next?.docs.length,81);
  assert.equal(reads,81);
});

it('淘汰会话热缓存后按磁盘目录恢复阅读快照，清除后不再恢复', async t => {
  const { initAttachmentStore } = await import('../server/attachmentStore.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tmp = mkdtempSync(join(tmpdir(), 'site-reading-'));
  initAttachmentStore(tmp);
  try {
    let requests = 0;
    t.mock.method(siteServices,'read',async (url:URL) => {
      requests++;
      return url.pathname.endsWith('llms.txt') ? '[Install](/docs/install)' : content;
    });
    const first = await sitePages('cold',root,'通读全文',settings);
    for (let i = 0; i < 24; i++) await sitePages('evict-'+i,root,'test',settings);
    const before = requests;
    assert.equal(siteRequest('cold','继续阅读',true)?.href,root.href);
    const next = await sitePages('cold',root,'继续阅读',settings);
    assert.equal(next?.docs[0].docId,first?.docs[0].docId);
    assert.equal(requests,before);
    assert.equal(siteRequest('cold','清除文档源',true),undefined);
    assert.equal(siteRequest('cold','继续阅读',true),undefined);
  } finally {
    initAttachmentStore('');
    rmSync(tmp,{recursive:true,force:true});
  }
});

it('通读缺页时在分派模型前报告缺口，不会产出伪完整报告', async t => {
  t.mock.method(siteServices,'read',async (url:URL) => {
    if (url.pathname.endsWith('llms.txt')) return '[First](/docs/a)\n[Missing](/docs/b)';
    return url.pathname.endsWith('/a') ? content : '';
  });
  const start = t.mock.method(taskManager,'create',() => { throw Error('不可启动写作'); });
  let output = '';
  await handleUserMessage({
    conversationId:'site-incomplete',messageId:'missing',prompt:'通读全文并生成报告 '+root.href,
    settings,history:[],detach:true,emit(e) { if (e.type === 'text_delta') output += e.delta; },
  });
  assert.equal(start.mock.callCount(),0);
  assert.match(output,/目录原文尚未取齐/);
  assert.ok(output.includes(root.href+'/b'));
  assert.doesNotMatch(output,/100%/);
});

it('Sphinx 导航用于发现链接，正文保留 main 内所有文章', async t => {
  t.mock.method(siteServices, 'read', async (url: URL) => {
    if (url.href === root.href) return '<html><body><div><a href="next">导航</a></div>' +
      '<div role="main"><article>第一部分</article><article>第二部分</article></div><div>页脚</div></body></html>';
    return url.pathname.endsWith('/next') ? content : '';
  });
  const result = await sitePages('sphinx', root, '通读全文', settings);
  assert.equal(result?.total, 2);
  assert.equal(result?.complete, true);
  assert.match(result.docs[0].text, /第一部分[\s\S]*第二部分/);
  assert.doesNotMatch(result.docs[0].text, /导航|页脚/);
});

it('写作补读跨块续到同页句末，保留限定条件和准确行号', async t => {
  const { chapterReading } = await import('../server/exec/chapterReading.ts');
  const { readBlocks } = await import('../server/exec/sourceFidelity.ts');
  t.mock.method(siteServices, 'read', async (url: URL) => url.pathname.endsWith('llms.txt') ?
    '[Types](/docs/types)' : 'x'.repeat(610) + '\nBaseException is the parent of\nException, with specific exclusions.\nUnrelated.');
  const result = await sitePages('sentence', root, 'BaseException', settings);
  const docs = getDocumentContexts(result!.docs.map(d => d.docId!));
  const text = chapterReading(docs, readBlocks(docs), 'BaseException').supplement('BaseException');
  assert.match(text, /L1-3 /);
  assert.match(text, /parent of\nException, with specific exclusions\./);
  assert.doesNotMatch(text, /Unrelated/);
});

it('中文提问与 Markdown 自动链接不污染文档路径，保留中文子页和查询限制', () => {
  const prompt = root.href + '公开文档，帮我制作指南';
  for (const text of ['根据' + prompt, '[' + prompt + '](' + prompt + ')', root.href + '为什么你访问不到？'])
    assert.equal(documentLink(text)?.href, root.href);
  assert.equal(documentCommand(root.href + '为什么你访问不到？'), '为什么你访问不到？');
  assert.equal(decodeURI(documentLink(root.href + '/公开文档')!.pathname), '/docs/公开文档');
  assert.ok(documentLink(root.href + '?q=为什么')?.search);
});

it('普通读取失败不残留磁盘入口，报告正文 HTTP 而非索引错误', async t => {
  const { initAttachmentStore } = await import('../server/attachmentStore.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tmp = mkdtempSync(join(tmpdir(), 'site-failed-'));
  initAttachmentStore(tmp);
  t.after(() => {
    initAttachmentStore('');
    rmSync(tmp, { recursive: true, force: true });
  });
  t.mock.method(siteServices, 'read', async (url: URL) => {
    throw Object.assign(Error('secret'), { status: url.href === root.href ? 403 : 404 });
  });
  t.mock.method(siteServices, 'search', async () => ({ pages: [] }));
  let output = '';
  await handleUserMessage({
    conversationId: 'failed-doc', messageId: 'one', prompt: root.href + '公开文档，帮我做指南',
    settings, history: [], detach: true,
    emit(e) { if (e.type === 'text_delta') output += e.delta; },
  });
  assert.match(output, /HTTP 403/);
  assert.doesNotMatch(output, /secret|404/);
  assert.equal(siteRequest(JSON.stringify(['failed-doc', false, false]), '你有网页 skill？', true), undefined);
});

it('首批全失败时仅允许模型补选未读目录页', async t => {
  t.mock.method(siteServices, 'read', async (url: URL) =>
    url.pathname.endsWith('llms.txt') ? index : url.pathname === '/docs/9' ? content : '');
  let calls = 0;
  t.mock.method(siteServices, 'choose', async () => ({ text: ++calls === 1 ? '{"ids":[0,1,2,3,4]}' : '{"ids":[9,99]}' }));
  const result = await sitePages('retry-empty', root, '登录', settings);
  assert.equal(calls, 2);
  assert.equal(result?.docs[0].url, root.href + '/9');
});
