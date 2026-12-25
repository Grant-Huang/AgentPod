/** 证据清单的纯函数：指纹稳定、空值统计、引用编号。取材到成稿的整条流程见 data-materials.test.ts */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildManifest, digestOf, emptyColumns, emptyFields } from '../server/exec/evidenceManifest.ts';
import type { UploadedDocumentContext } from '../src/shared/types.ts';

const doc = (docId: string, extra: Partial<UploadedDocumentContext> = {}): UploadedDocumentContext => ({
  docId, fileName: docId + '.txt', fileType: 'txt', sizeBytes: 1, charCount: 1, excerpt: '机密正文', fullText: '机密正文' + docId, uploadedAt: '2026-12-01T00:00:00.000Z', ...extra,
});

it('指纹只看数据：字段顺序不影响，值、行序和类型变了就不同', () => {
  assert.equal(digestOf([{ a: 1, b: { c: 2, d: 3 } }]), digestOf([{ b: { d: 3, c: 2 }, a: 1 }]));
  assert.notEqual(digestOf([{ a: 1 }]), digestOf([{ a: 2 }]));
  assert.notEqual(digestOf([{ a: 1 }, { a: 2 }]), digestOf([{ a: 2 }, { a: 1 }]));
  assert.notEqual(digestOf([{ a: 1 }]), digestOf([{ a: '1' }]));
});

it('空值统计：0 不算空；嵌套结构也查', () => {
  assert.equal(emptyColumns([{ a: null, b: 0 }, { a: 1, b: '' }, { b: 3 }]), 'a 2/3 行、b 1/3 行');
  assert.deepEqual(emptyFields({ cause: null, n: 0, rows: [{ x: null }, { x: 1 }] }), ['cause', 'x 1/2 行']);
  assert.deepEqual(emptyFields([]), []);
});

it('成稿后标出引用编号；不含正文；没有用户要求时不列', () => {
  const web = doc('web_1', { web: { url: 'https://a.com/x', domain: 'a.com' } });
  const file = doc('up');
  const m = buildManifest({ docs: [file, web], citing: true, cited: [web] });
  assert.equal(m.status, 'delivered');
  assert.deepEqual(m.items.map((x) => [x.kind, x.ref]), [['attachment', undefined], ['web', 1]]);
  assert.deepEqual(m.items[1].checks, ['没有发布时间']);
  assert.doesNotMatch(JSON.stringify(m), /机密正文/);
  assert.equal(buildManifest({ docs: [file], citing: false, prompt: '产量 500' }).items.at(-1)!.kind, 'prompt');
});
