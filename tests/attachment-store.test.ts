/** 附件落盘：在全新进程里读回文档与工作簿（等同服务重启），以及占用提醒、路径和对外访问限制 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createServer } from 'vite';
import { attachmentWarning, initAttachmentStore, loadAttachment, saveAttachment } from '../server/attachmentStore.ts';
import { createManualDocumentContext, ingestDocumentBuffer, missingDocumentIds, updateDocumentContent } from '../server/docParser.ts';
import { createSampleWorkbook } from '../server/excelToSql.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attach-store-'));
after(() => {
  initAttachmentStore('');
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('附件落盘', () => {
  it('新进程能读回编辑后的文档和可查询的工作簿', async () => {
    initAttachmentStore(dir);
    const doc = await ingestDocumentBuffer(Buffer.from('原文'), '资料.md');
    updateDocumentContent(doc.docId, '改过的正文');
    const wb = await createSampleWorkbook('ecommerce');
    const script = `
      const { initAttachmentStore } = await import('./server/attachmentStore.ts');
      const { getDocumentContexts } = await import('./server/docParser.ts');
      const { prepareWorkbookEngine, executeReadOnlySql, getWorkbookSession } = await import('./server/excelToSql.ts');
      initAttachmentStore(${JSON.stringify(dir)});
      await prepareWorkbookEngine();
      console.log(JSON.stringify({
        text: getDocumentContexts([${JSON.stringify(doc.docId)}])[0]?.fullText,
        rows: (await executeReadOnlySql(${JSON.stringify(wb.workbookId)}, 'SELECT count(*) AS n FROM orders')).rows[0]?.n,
        tables: getWorkbookSession(${JSON.stringify(wb.workbookId)})?.tables.length,
      }));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, encoding: 'utf8' });
    const got = JSON.parse(out.trim().split('\n').at(-1)!);
    assert.equal(got.text, '改过的正文');
    assert.equal(got.rows, wb.tables[0].rowCount);
    assert.equal(got.tables, wb.tables.length);
    for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600);
  });

  it('非 UUID 的 ID 不读写磁盘；损坏的文档按失效处理', () => {
    initAttachmentStore(dir);
    fs.writeFileSync(path.join(dir, '..', 'outside.pdf'), 'x');
    assert.equal(loadAttachment('../outside', 'pdf'), undefined);
    fs.rmSync(path.join(dir, '..', 'outside.pdf'));
    const id = '00000000-0000-4000-8000-000000000001';
    fs.writeFileSync(path.join(dir, id + '.doc.json'), '{坏的');
    assert.deepEqual(missingDocumentIds([id]), [id]);
  });

  it('超过提醒线只提示，不删除任何附件', () => {
    const small = path.join(dir, 'small');
    initAttachmentStore(small, 25);
    const ids = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
    saveAttachment(ids[0], 'pdf', '0123456789');
    saveAttachment(ids[1], 'pdf', '0123456789');
    assert.equal(attachmentWarning(), undefined);
    saveAttachment(ids[2], 'pdf', '0123456789');
    assert.match(attachmentWarning() ?? '', /不会自动删除/);
    assert.deepEqual(ids.map((id) => Boolean(loadAttachment(id, 'pdf'))), [true, true, true]);
  });

  it('关闭落盘时照常只用内存', () => {
    initAttachmentStore('');
    const doc = createManualDocumentContext('便签', '正文');
    assert.deepEqual(missingDocumentIds([doc.docId]), []);
  });

  it('Vite 开发中间件不对外提供运行时文件', async () => {
    const vite = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'silent',
      optimizeDeps: { noDiscovery: true }, server: { port: 0, host: '127.0.0.1', hmr: false, ws: false, watch: null } });
    const runtimeDir = fs.mkdtempSync(path.join(ROOT, '.agentpod_test_'));
    const runtimeFile = path.join(ROOT, `.agentpod_test_${process.pid}.json`);
    fs.writeFileSync(path.join(runtimeDir, 'a.json'), '"secret"');
    fs.writeFileSync(runtimeFile, '"secret"');
    try {
      await vite.listen();
      const { port } = vite.httpServer!.address() as import('node:net').AddressInfo;
      for (const file of [path.join(runtimeDir, 'a.json'), runtimeFile]) {
        for (const url of ['/' + path.relative(ROOT, file), '/@fs' + file]) {
          for (const query of ['', '?raw', '?url', '?import&raw']) {
            const res = await fetch(`http://127.0.0.1:${port}${url}${query}`);
            assert.doesNotMatch(await res.text(), /secret/, url + query);
          }
        }
      }
      // 正常源码仍可访问
      assert.equal((await fetch(`http://127.0.0.1:${port}/src/main.tsx`)).status, 200);
    } finally {
      await vite.close();
      fs.rmSync(runtimeDir, { recursive: true });
      fs.rmSync(runtimeFile);
    }
  });
});
