/**
 * 固化前页面脚本语法检查（#152）。
 *
 * 复现样本来自部署环境：模型写的三元表达式缺 else 分支，整块脚本不解析，页面卡在“正在初始化…”。
 * 这里钉住：能抓到这类错误并给出页面行号；不误伤合法脚本；固化路由直接拒绝且不落盘。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import { DesktopStore } from '../server/desktops.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import { checkPageScripts, describePageScriptProblems } from '../server/pageScriptCheck.ts';
import { exampleRegistry, reviewed, withEvidence } from './desktopReviewFixture.ts';

// #152 的原始写法：`?x.y.z` 之后缺了 `: 0`，逗号变成 num() 的参数分隔符
const BROKEN = `function num(v,d){return typeof v==='number'?v:d}
const state={snap:{currentAllocation:{hours:3}}};
const row={alloc:num(state.snap&&state.snap.currentAllocation?state.snap.currentAllocation.hours,0),};`;

const page = (script: string, attrs = '') =>
  `<!DOCTYPE html>\n<html>\n<body>\n<div id="app">正在初始化…</div>\n<script${attrs}>\n${script}\n</script>\n</body>\n</html>`;

describe('checkPageScripts', () => {
  it('抓到三元表达式缺 else 的语法错误，并给出整份页面里的行号', () => {
    const html = page(BROKEN);
    const problems = checkPageScripts(html);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].block, 1);
    assert.match(problems[0].message, /Unexpected token/);
    // 出错的是脚本第 3 行；脚本正文从页面第 6 行开始，所以应指向页面第 8 行
    assert.equal(problems[0].line, 8);
    assert.match(describePageScriptProblems(problems), /第 1 个脚本块（页面第 8 行）/);
  });

  it('合法脚本、没有脚本的页面都不报错', () => {
    assert.deepEqual(checkPageScripts(page('const a = 1 ? 2 : 0; console.log(a);')), []);
    assert.deepEqual(checkPageScripts('<html><body>x</body></html>'), []);
    assert.deepEqual(checkPageScripts(page('')), []);
  });

  it('只检查内联经典脚本：module、带 src、JSON 数据块都跳过', () => {
    assert.deepEqual(checkPageScripts(page(BROKEN, ' type="module"')), []);
    assert.deepEqual(checkPageScripts(page(BROKEN, ' src="/x.js"')), []);
    assert.deepEqual(checkPageScripts(page('{"a":,}', ' type="application/json"')), []);
    assert.equal(checkPageScripts(page(BROKEN, ' type="text/javascript"')).length, 1);
  });

  it('多个脚本块时分别报告，序号只数被检查的块', () => {
    const html = `<html><body><script>var a = ;</script><script type="module">oops(</script><script>var b = 1;</script><script>if (</script></body></html>`;
    const problems = checkPageScripts(html);
    assert.deepEqual(problems.map((p) => p.block), [1, 3]);
  });

  it('只解析不执行：脚本里的副作用不会在服务端发生', () => {
    const g = globalThis as unknown as { __pageScriptRan?: boolean };
    delete g.__pageScriptRan;
    checkPageScripts(page('globalThis.__pageScriptRan = true;'));
    assert.equal(g.__pageScriptRan, undefined);
  });
});

describe('solidify-round 拒绝语法错误的页面', () => {
  let dir = '';
  let server: import('node:http').Server;
  let baseUrl = '';
  let store: DesktopStore;
  const registry = exampleRegistry();
  const manifest = { worldIds: ['mes'], operations: [{ id: 'wo_list', worldId: 'mes', operationId: 'wo_list', mode: 'query' }], intents: [], acceptsParams: [] };

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagescript-'));
    store = new DesktopStore(path.join(dir, '.agentpod_desktops.json'));
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/desktops', desktopRouter({ store, registry }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const solidify = async (html: string, extra: Record<string, unknown> = {}) => {
    const r = await fetch(`${baseUrl}/api/desktops/solidify-round`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...(await withEvidence(baseUrl, registry, { spec: await reviewed(registry), html, manifest })), name: 'T', prompt: 'p', ...extra }),
    });
    return { status: r.status, body: (await r.json()) as any };
  };

  it('新建：返回 400 与位置说明，不创建桌面', async () => {
    const before = store.list().length;
    const { status, body } = await solidify(page(BROKEN));
    assert.equal(status, 400);
    assert.equal(body.code, 'PAGE_SCRIPT_SYNTAX');
    assert.match(body.error, /页面脚本有语法错误，不能固化/);
    assert.equal(body.problems[0].line, 8);
    assert.equal(store.list().length, before, '被拒绝时不能留下桌面');
  });

  it('替换：被拒绝时目标桌面的激活版本保持不变', async () => {
    const ok = await solidify(page('const a = 1;'));
    assert.equal(ok.status, 200, '合法页面照常固化');
    const id = ok.body.desktop.id as string;
    const activeBefore = ok.body.desktop.activeVersionId as string;
    const bad = await solidify(page(BROKEN), { targetDesktopId: id });
    assert.equal(bad.status, 400);
    assert.equal(store.get(id)?.activeVersionId, activeBefore, '旧版本不被替换也不被归档');
    assert.equal(store.listArchived().length, 0);
  });
});
