/**
 * PDF 上传解析（server/docParser.ts 的 pdf 分支，基于 unpdf/pdf.js）。
 *
 * fixture 说明（tests/fixtures/）：
 *  - meeting-text.pdf        ：2 页，含中文 / 英文 / 数字，有文本层（Playwright 生成）
 *  - scanned-image-only.pdf  ：1 页，只有一张图片、没有文本层（模拟扫描件）
 *  - encrypted.pdf           ：需要用户密码才能打开（reportlab 生成）
 *
 * 关注的是"诚实"：能读的要读对（含页码分块），读不了的必须明确报错，不能返回空内容。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getDocumentContexts, ingestDocumentBuffer } from '../server/docParser.ts';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const load = (name: string) => fs.readFileSync(path.join(dir, name));

describe('PDF 解析', () => {
  it('提取中英文文本，并按「### 第 N 页」分块', async () => {
    const summary = await ingestDocumentBuffer(load('meeting-text.pdf'), 'meeting-text.pdf');
    assert.equal(summary.fileType, 'pdf');
    assert.equal(summary.sectionCount, 2, '2 页 PDF 应记为 2 段/页');
    const doc = getDocumentContexts([summary.docId])[0];
    assert.match(doc.fullText, /### 第 1 页/);
    assert.match(doc.fullText, /### 第 2 页/);
    // 中文、英文、数字、标点都要保真
    assert.match(doc.fullText, /设备部每周手工导出三次报表/);
    assert.match(doc.fullText, /ACME-2026/);
    assert.match(doc.fullText, /预算 120000 元/);
    // 页面归属正确：第二页的内容不能出现在第一页的块里
    const [p1, p2] = doc.fullText.split('### 第 2 页');
    assert.ok(p1.includes('设备部') && !p1.includes('质量部'));
    assert.ok(p2.includes('质量部'));
  });

  it('不会"吃掉"调用方持有的 buffer（pdf.js 会分离传入的 ArrayBuffer）', async () => {
    const buf = load('meeting-text.pdf');
    const before = buf.length;
    await ingestDocumentBuffer(buf, 'a.pdf');
    assert.equal(buf.length, before);
    // 同一份 buffer 可以再次解析
    const again = await ingestDocumentBuffer(buf, 'b.pdf');
    assert.equal(again.sectionCount, 2);
  });

  it('扫描件（无文本层）明确报错并说明需要 OCR，而不是返回空内容', async () => {
    await assert.rejects(
      () => ingestDocumentBuffer(load('scanned-image-only.pdf'), 'scan.pdf'),
      (err: Error) => {
        assert.match(err.message, /没有可提取的文本层/);
        assert.match(err.message, /OCR/);
        return true;
      }
    );
  });

  it('加密 PDF 给出需要密码的提示', async () => {
    await assert.rejects(
      () => ingestDocumentBuffer(load('encrypted.pdf'), 'enc.pdf'),
      /已加密，需要密码/
    );
  });

  it('损坏文件 / 伪装成 pdf 的文本给出"无法解析"，不抛出内部堆栈', async () => {
    await assert.rejects(
      () => ingestDocumentBuffer(Buffer.from('this is not a pdf'), 'fake.pdf'),
      /无法解析/
    );
    await assert.rejects(() => ingestDocumentBuffer(Buffer.alloc(0), 'empty.pdf'), /无法解析|没有可提取/);
  });

  it('扩展名大小写不敏感（.PDF）', async () => {
    const summary = await ingestDocumentBuffer(load('meeting-text.pdf'), 'REPORT.PDF');
    assert.equal(summary.fileType, 'pdf');
  });

  it('未支持格式的报错里列出了 .pdf（用户能看到现在支持什么）', async () => {
    await assert.rejects(
      () => ingestDocumentBuffer(Buffer.from('x'), 'a.rar'),
      /\.pdf/
    );
  });
});
