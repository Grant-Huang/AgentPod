// Run after npm run build. The temporary server owns its working directory and has no external credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { chromium } = createRequire(import.meta.url)('playwright');
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const { port } = probe.address();
await new Promise(resolve => probe.close(resolve));
const url = 'http://127.0.0.1:' + port;
const api = url + '/api/cognition/writing-style';
const cwd = mkdtempSync(join(tmpdir(), 'writing-ui-'));
const child = spawn(process.execPath, [join(import.meta.dirname, '../server.ts')], {
  cwd, env: { HOME: cwd, PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'production' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const closed = once(child, 'close');
let browser;
try {
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    if (await fetch(url + '/api/health').then(r => r.ok, () => false)) break;
    await delay(200);
  }
  assert.equal(child.exitCode, null);
  browser = await chromium.launch();
  const page = await browser.newPage();
  const click = text => page.getByText(text, { exact: true }).last().click();
  const get = async () => (await (await page.request.get(api)).json()).profile;
  const open = async () => {
    await page.goto(url);
    await page.locator('[title^="工作台系统设置"]').click();
    await click('记忆与偏好');
    await click('输出品味');
  };
  await open();
  assert.equal(await get(), null);
  await click('图表');
  assert.equal(await page.getByText('开始校准', { exact: true }).count(), 0);
  await click('写作');
  await click('开始校准');
  const pick = page.locator('button[aria-pressed]').filter({ hasText: /^[AB]/ }).first();
  const choose = async () => {
    const title = await page.locator('h5[aria-live]').innerText();
    const start = Date.now();
    await pick.click();
    assert.equal(await pick.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(t => document.querySelector('h5[aria-live]').innerText !== t, title);
    assert.ok(Date.now() - start >= 950);
  };
  await choose();
  await click('上一题');
  for (let i = 0; i < 5; i++) await choose();
  await pick.click();
  await click('提交');
  await page.getByText('已生效', { exact: true }).last().waitFor();
  await open();
  await click('查看与修改');
  const replay = page.getByText('风格锚点 · 回看所选样稿', { exact: true });
  await replay.click();
  const items = replay.locator('..').locator('details > summary');
  assert.equal(await items.count(), 6);
  await items.first().click();
  const before = await get();
  await click('重新校准');
  await click('取消');
  assert.deepEqual(await get(), before);
  await page.getByText(/ · 修改$/).first().click();
  await page.locator('button[aria-pressed=false]').filter({ hasText: /^[AB]/ }).first().click();
  await click('保存并启用');
  await page.getByText('收起详情', { exact: true }).waitFor();
  const after = await get();
  assert.notEqual(after.result.input.answers[0], before.result.input.answers[0]);
  const stale = await page.request.post(api, { data: { action: 'disable', expectedRevision: before.revision } });
  assert.equal(stale.status(), 409);
  assert.deepEqual(await get(), after);
  await click('修改详略、样稿与禁用项');
  await page.getByLabel('参考样稿').selectOption('1');
  await click('保存并启用');
  await click('停用偏好');
  await click('启用偏好');
  await page.getByText('停用偏好', { exact: true }).waitFor();
  assert.equal((await get()).maxAnchors, 1);
  page.on('dialog', d => d.accept());
  await click('删除偏好');
  await page.getByText('开始校准', { exact: true }).waitFor();
  assert.equal(await get(), null);
  console.log('写作校准浏览器回归通过');
} finally {
  child.kill();
  await closed;
  await browser?.close();
  rmSync(cwd, { recursive: true, force: true });
}
