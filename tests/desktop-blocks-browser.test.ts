import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

// Mount the actual live host and mock only its HTTP boundary. No page script or message bridge.
const entry = `
import { createRoot } from 'react-dom/client';
import { DeclarativeLiveDesktop } from './src/components/DeclarativeLiveDesktop';
const root = createRoot(document.querySelector('main'));
const manifest = {
  worldIds:['mes'], intents:[], acceptsParams:[],
  operations:[{id:'read',label:'产量',worldId:'mes',operationId:'qty',mode:'query',access:'read'}],
  blocks:[{id:'qty',label:'产量',worldId:'mes',operationId:'qty',type:'number',path:'data.qty'}],
};
const noop = () => {};
const desktop = {id:'desk',name:'产量看板',description:''};
const version = {id:'v1',manifest,html:'<script>window.injected = true</script>'};
window.quotes = [];
window.mount = (seq, preview) => root.render(
  <DeclarativeLiveDesktop traceId="78200000-0000-4000-8000-000000000000" desktop={desktop} tabState={{desktopId:'desk'}} version={version}
    previewManifest={preview ? manifest : undefined} allDesktops={[]} refreshSeq={seq}
    onStatusUpdate={patch => { window.lastStatus = {...window.lastStatus, ...patch}; }} onNavigateDesktop={noop} onPickNavigationCandidate={noop} onNavigateError={noop}
    onQuote={preview ? undefined : (q => window.quotes.push(q))}/>
);
`;

test('声明式桌面在 Chromium 中直接读数，限流重试、失败隐藏、重新读取和预览隔离', async (t) => {
  const require = createRequire(import.meta.url);
  try { require.resolve('playwright'); } catch { return t.skip('未安装可选依赖 Playwright'); }
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
  if (!executablePath) return t.skip('未安装 Chromium');
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.message));
  const bundle = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, jsx: 'automatic', write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const calls: string[] = [];
  const sessions: string[] = [];
  let disconnect!: () => void;
  const offline = new Promise<void>(resolve => { disconnect = resolve; });
  const replies = [
    { ok: false, code: 'RATE_LIMITED', retry_after_sec: 0 },
    { ok: true, data: { qty: 782 } },
    { ok: false, error: '测试来源读取失败' },
    { ok: true, data: { qty: 0 } },
    { ok: true, data: { qty: 964 }, upstreamReads: ['upstream'] },
    null,
    { ok: true, data: { qty: 963 } },
  ];
  await page.route('**/*', async (route: any) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' });
    if (!path.endsWith('invoke')) return route.abort();
    sessions.push(request.postDataJSON().runSessionId);
    calls.push(path + ':' + request.postDataJSON().bindingId);
    const reply = replies.shift();
    if (reply === null) {
      await offline;
      return route.abort();
    }
    return route.fulfill({ json: reply ?? { ok: false } });
  });
  await page.clock.install();
  await page.goto('http://desktop.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const mount = (seq: number, preview = false) =>
    page.evaluate(([n, p]: [number, boolean]) => (window as any).mount(n, p), [seq, preview]);
  // 诊断栏的追踪编号也包含 782；只在业务卡片中精确查找读数。
  const value = (s: string) => page.locator('[data-ap-declarative]').getByText(s, { exact: true });
  const visible = (s: string) => value(s).waitFor();
  await mount(0);
  await visible('782');
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await page.evaluate(() => (window as any).injected), undefined);
  await page.clock.fastForward(61000);
  await mount(1);
  await visible('测试来源读取失败');
  assert.equal(await value('782').count(), 0);
  await mount(2);
  await visible('0');
  // 引用：点组件上的入口，以及划选文字后的浮动入口（#477）
  const quotes = () => page.evaluate(() => (window as any).quotes);
  await page.getByTestId('desktop-ask-component').click();
  assert.deepEqual((await quotes())[0], { kind: 'component', label: '产量', text: '0', truncated: false, originalLength: 1, bindingId: 'read' });
  assert.equal(await page.getByTestId('desktop-ask-selection').count(), 0);
  await page.evaluate(() => window.getSelection()!.selectAllChildren(document.querySelector('article h4')!));
  await page.getByTestId('desktop-ask-selection').click();
  assert.deepEqual((await quotes()).slice(1), [{ kind: 'selection', label: '划选文字', text: '产量', truncated: false, originalLength: 2 }]);
  await page.getByTestId('desktop-ask-selection').waitFor({ state: 'detached' });
  await mount(3, true);
  await visible('964');
  assert.equal(await page.getByTestId('desktop-ask-component').count(), 0, '预览不能引用');
  assert.equal(await value('0').count(), 0);
  assert.deepEqual(calls, [...Array(4).fill('/api/desktops/desk/invoke:read'), '/api/desktops/preview-invoke:read']);
  assert.ok(sessions[0]);
  assert.equal(new Set(sessions.slice(0, 4)).size, 1);
  assert.notEqual(sessions[4], sessions[0]);
  const status = () => page.evaluate(() => (window as any).lastStatus);
  assert.deepEqual((await status()).previewReads, ['read', 'upstream']);
  assert.equal((await status()).blockChecks.qty.ok, true);
  await page.clock.fastForward(61000);
  await Promise.all([page.waitForRequest('**/preview-invoke'), mount(4, true)]);
  assert.deepEqual((await status()).previewReads, []);
  assert.deepEqual((await status()).blockChecks, {});
  disconnect();
  await visible('无法连接 AgentPod 读取接口');
  assert.deepEqual((await status()).previewReads, []);
  assert.deepEqual((await status()).blockChecks, {});
  assert.equal(await value('964').count(), 0);
  // 父组件重绘会产生新回调，不能因此重试失败的请求。
  await mount(4, true);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(calls.length, 6);
  await mount(5, true);
  await visible('963');
  assert.deepEqual((await status()).previewReads, ['read']);
  assert.equal((await status()).blockChecks.qty.ok, true);
  assert.equal(calls.length, 7);
  assert.deepEqual(errors, []);
});
