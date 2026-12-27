import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DEFAULT_GATEWAY_SETTINGS as settings } from '../src/shared/types.ts';
import { getDocumentContexts } from '../server/docParser.ts';
import { documentLink, sitePages, siteRequest, siteServices } from '../server/exec/documentSite.ts';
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
