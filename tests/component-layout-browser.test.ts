import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import type { Composition } from '../src/shared/componentDraft.ts';

// Mount the production editor and runtime. Only the surrounding desktop store and HTTP replies are fixtures.
const entry = `
import { createRoot } from 'react-dom/client';
import { LayoutPreview, RuntimeGrid } from './src/components/LayoutPreview';
import { useComponentDraft } from './src/components/ComponentDraft';
const root = createRoot(document.querySelector('main'));
function Live({version}) {
  const state = useComponentDraft('desk', true, true, version.id);
  return <RuntimeGrid version={version} state={state}><div>整页内容</div></RuntimeGrid>;
}
window.mount = ({draft, version, runtime}) => {
  const desk = {
    desktopDetails: {desk: {id:'desk', name:'测试桌面', activeVersionId:version.id, versions:[version]}},
    desktops: [], refreshDesktops:async()=>{}, loadDesktopDetail:async()=>{}
  };
  root.render(runtime ? <Live version={version}/> :
    <LayoutPreview draft={draft} desk={desk} manage={()=>{}} close={()=>root.render(null)}/>);
};
`;

test('桌面混排、班次刷新、暂停与恢复、窄屏和整页重新固化', async (t) => {
  const require = createRequire(import.meta.url);
  try {
    require.resolve('playwright');
  } catch {
    return t.skip('未安装可选依赖 Playwright');
  }
  const { chromium } = require('playwright');
  const executablePath = [chromium.executablePath(), '/usr/bin/chromium'].find(existsSync);
  if (!executablePath) return t.skip('未安装 Chromium');
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => { errors.push(e.message); });
  const bundle = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const blocks = ['产量', '合格数'].map((title, i) => ({
    id: 'block:b' + i, title, modes: ['currentShift', 'previousShift'],
  }));
  const manifest = { operations: [], worldIds: ['line'], blocks: blocks.map(({ title }, i) => ({
    id: 'b' + i, label: title, type: 'number', worldId: 'line', operationId: 'qty', path: 'data.qty',
  })) };
  const item = { id: 'chat', title: '会话指标', source: 'line', binding: 'fixture', kind: 'metric_grid' };
  const draft = { target: 'desk', base: 'v1', revision: 1, items: [item], blocks };
  let reads = 0;
  let failed = false;
  const requests: (Omit<Composition, 'items' | 'draftBase'> & {
    layoutAction: 'verify' | 'publish';
    proof?: string;
  })[] = [];
  const versions: string[] = [];
  await page.route('**/*', async (route: any) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/') return route.fulfill({
      contentType: 'text/html', body: '<!doctype html><style>.grid{display:grid}</style><main></main>',
    });
    if (url.pathname !== '/api/desktops/component-draft') return route.abort();
    const body = req.postDataJSON();
    if (body.refresh) {
      versions.push(body.version);
      reads++;
    } else requests.push(body);
    if (failed) return route.fulfill({ status: 409, json: { error: '来源变化' } });
    const snapshot = { kind: 'metric_grid', items: [{ label: '会话读数', value: String(800 + reads) }] };
    return route.fulfill({ json: body.layoutAction === 'publish' ? { version: body.split ? 'v2' : 'v3' } : {
      ...draft, base: body.version ?? draft.base, proof: 'checked-' + requests.length,
      items: [{ ...item, snapshot, live: { snapshot, checkedAt: Date.now(), note: '会话指标' } }],
      blocks: blocks.map((b, i) => ({ ...b, windowLabel: reads < 2 ? '夜班' : '早班',
        result: { ok: true, visible: [String(500 + reads + i)] } })),
    } });
  });
  await page.clock.install();
  await page.goto('http://layout.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const mount = (id: string, composition?: object, runtime = false) =>
    page.evaluate((props: unknown) => (window as any).mount(props), {
      draft: { ...draft, base: id, layout: composition },
      version: { id, manifest, html: '<main>测试</main>', composition }, runtime,
    });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const shown = (text: string) => page.getByText(text, { exact: true }).first().waitFor();
  const publish = async () => {
    await click('验证当前布局');
    await click('固化为新版本并归档原版');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const { layoutAction, proof, ...payload } = requests.at(-1)!;
    assert.equal(layoutAction, 'publish');
    assert.equal(proof, 'checked-' + (requests.length - 1));
    assert.deepEqual(requests.at(-2), { ...payload, layoutAction: 'verify' });
    return { ...payload, items: [item] };
  };
  await mount('v1');
  await click('拆为 2 个业务组件');
  const select = page.getByLabel('产量时间窗口');
  await select.selectOption('previousShift');
  await click('验证当前布局');
  await shown('固化为新版本并归档原版');
  await select.selectOption('currentShift');
  const grid = await publish();
  assert.deepEqual(grid.windows, { 'block:b0': 'currentShift' });
  assert.deepEqual(grid.tiles.map((tile) => tile.id), ['block:b0', 'block:b1', 'chat']);
  await mount('v2', grid, true);
  const metric = (value: string) => page.frameLocator('iframe[title="产量"]').getByText(value).waitFor();
  await metric('501');
  await page.frameLocator('iframe[title="合格数"]').getByText('502').waitFor();
  await shown('801');
  await click('每分钟刷新 · 暂停');
  await shown('恢复自动刷新');
  await page.clock.fastForward(61000);
  assert.equal(reads, 1);
  await click('恢复自动刷新');
  await shown('每分钟刷新 · 暂停');
  await page.clock.fastForward(61000);
  await metric('502');
  await shown('802');
  await page.getByText(/早班/).first().waitFor();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForFunction(() => {
    const grid = document.querySelector('.grid');
    return grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === 1;
  });
  failed = true;
  await click('立即刷新');
  await page.getByText(/来源变化/).first().waitFor();
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(await page.getByText('802').count(), 0);
  failed = false;
  await click('立即刷新');
  await metric('504');
  await mount('v2', grid);
  await click('恢复整页');
  const whole = await publish();
  assert.equal(whole.split, false);
  assert.deepEqual(whole.windows, {});
  assert.deepEqual(whole.tiles.map((tile) => tile.id), ['desktop-page', 'chat']);
  await mount('v3', whole, true);
  await shown('整页内容');
  await shown('805');
  assert.deepEqual(versions, ['v2', 'v2', 'v2', 'v2', 'v3']);
  assert.deepEqual(errors, []);
});
