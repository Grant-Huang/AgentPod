import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cwd = process.cwd();
const tmp = mkdtempSync(join(tmpdir(), 'finance-test-'));
process.chdir(tmp);
const { initAttachmentStore } = await import('../server/attachmentStore.ts');
const { getDocumentContexts, ingestDocumentBuffer, updateDocumentContent } = await import('../server/docParser.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { comparePage } = await import('../server/harness/pageCheck.ts');
initAttachmentStore(tmp);
after(() => {
  initAttachmentStore('');
  process.chdir(cwd);
  rmSync(tmp, { recursive: true, force: true });
});

// One text object per cell, right-aligned amounts. No external PDF tooling.
function statement() {
  const text = [['Account','2024','2025'],['Water','123.45','(50.00)'],['Power','','100.00']]
    .flatMap((row,i) => row.map((s,j) => s ? `BT /F1 10 Tf ${j ? 150*j+100-s.length*6 : 50} ${720-20*i} Td (${s}) Tj ET` : '')).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',`<< /Length ${text.length} >>\nstream\n${text}\nendstream`];
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  objects.forEach((obj,i) => {
    xref += String(pdf.length).padStart(10,'0') + ' 00000 n \n';
    pdf += `${i+1} 0 obj\n${obj}\nendobj\n`;
  });
  return Buffer.from(pdf + xref + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + pdf.length + '\n%%EOF');
}

async function model(reply: (body: string) => string, test: (run: (id: string, prompt: string, siteReview?: import('../server/exec/runner.ts').ChatInput['siteReview']) => Promise<string>) => Promise<void>) {
  const server = createServer((req,res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: reply(body) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const ep = { provider: 'local' as const, modelId: 'vision', contextWindow: 32000, baseUrl: 'http://127.0.0.1:' + address.port + '/v1' };
    await test(async (id,prompt,siteReview) => {
      let text = '';
      await runHarnessSession({ prompt, siteReview, docIds:[id], history:[], tokenLimit:80000,
        settings:{ lightweight:ep, escalation:ep, maxSteps:4, sqlErrorThreshold:2, autoEscalate:false },
        emit: e => { if (e.type === 'text_delta') text += e.delta; } });
      return text;
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it('PDF 坐标恢复空栏和负数，独立发送 PNG 核验，冲突进入最终提示', async () => {
  const doc = await ingestDocumentBuffer(statement(), 'statement.pdf');
  const tables = getDocumentContexts([doc.docId])[0].financialTables!;
  assert.deepEqual(tables[0].columns, ['2024','2025']);
  assert.equal(tables[0].rows[0].cells[1]?.value, -50);
  assert.equal(tables[0].rows[1].cells[0], null);
  const visual = JSON.stringify({rows:[['Water','123.45','(50.00)'],['Power',null,'200.00']]});
  assert.deepEqual(comparePage(tables,visual).checks.map(c => c[1]), ['金额按列一致','读数冲突']);
  let image = '', final = '';
  await model(body => {
    if (body.includes('image_url')) { image = body; return visual; }
    final = body;
    return '完成';
  }, async run => {
    const result = await run(doc.docId,'请分析附件财报并视觉核验第1页');
    assert.match(result,/原页识别返回 1\/1/);
    assert.match(image,/data:image\/png;base64,iVBOR/);
    assert.doesNotMatch(image,/123\.45/);
    assert.match(final,/读数冲突/);
  });
});

it('中断后在新会话查进度和续读，跳过正确批次，编辑后失效', async () => {
  const { docId } = await ingestDocumentBuffer(Buffer.from('甲'.repeat(12000)+'尾款'), 'a.txt');
  let first = 0, second = 0;
  await model(body => {
    if (body.includes('重新审阅整批原文')) return JSON.stringify({segment:999,summary:'段号错误'});
    if (body.includes('审阅整批原文')) {
      if (body.includes('甲'.repeat(500))) { first++; return JSON.stringify({summary:'前文',quote:'甲'}); }
      return JSON.stringify({summary:'后文',quote: ++second === 1 ? '错误' : '尾款'});
    }
    return '完成';
  }, async run => {
    assert.match(await run(docId,'通读全文并核对尾款'),/未完成/);
    initAttachmentStore(tmp);
    assert.match(await run(docId,'查看阅读进度'),/1\/2/);
    assert.match(await run(docId,'继续阅读'),/100%.*2\/2/);
    assert.equal(first,1);
    assert.equal(second,2);
    updateDocumentContent(docId, '修订内容');
    assert.match(await run(docId,'断点续读'),/没有匹配/);
  });
});

it('网页子页面的 URL 进入证据，来源改变使断点失效', async () => {
  const { partition, review } = await import('../server/harness/reading.ts');
  const { journal } = await import('../server/harness/readingJournal.ts');
  const { docId } = await ingestDocumentBuffer(Buffer.from('文档正文'), 'guide.html');
  const page = { ...getDocumentContexts([docId])[0], web: { domain:'example.org', url:'https://example.org/guide/install' } };
  const result = await review(partition([page],12000), true, async () => JSON.stringify({summary:'安装',quote:'正文'}),12000);
  assert.ok(result.notes.includes(page.web.url));
  journal([page]).save({prompt:'通读',size:12000,total:1,findings:[]});
  assert.ok(journal([page]).read());
  page.web.url += '/another';
  assert.equal(journal([page]).read(), undefined);
});

it('财报长表按科目或下半部分选取整行，缺值不补零', async () => {
  const { tableEvidence } = await import('../server/harness/pageCheck.ts');
  const tables = [{ page:2, columns:['2025'], rows:Array.from({length:80},(_,i) => ({label:'费用项'+i,cells:[null]})) }];
  assert.match(tableEvidence(tables,'费用项71',140),/费用项71/);
  assert.match(tableEvidence(tables,'下半部分',140),/费用项79.*null,null/);
});

it('视觉读数不完整或格式错误时不宣称原图已核验', async () => {
  const { docId } = await ingestDocumentBuffer(statement(), 'conflict.pdf');
  await model(body => body.includes('image_url') ? '{"rows":[]}' : '仅有文本证据', async run => {
    const result = await run(docId,'请分析附件财报并视觉核验第1页');
    assert.match(result,/原页识别返回 0\/1/);
    assert.doesNotMatch(result,/按列一致/);
  });
});

it('网页材料即使全部读完，也不标成全站或原网页全文覆盖', async () => {
  const { docId } = await ingestDocumentBuffer(Buffer.from('网页节选'), 'guide.html');
  getDocumentContexts([docId])[0].web = {domain:'example.org', url:'https://example.org/docs'};
  await model(body => body.includes('审阅整批原文') ? JSON.stringify({summary:'正文',quote:'网页节选'}) : '总结',
    async run => {
      const answer = await run(docId,'通读全文');
      assert.match(answer,/仅覆盖已取得的材料/);
      assert.doesNotMatch(answer,/100%/);
    });
});

it('已取齐的网站进入 Native 审阅，断点恢复只补最后一批，覆盖限定到发现的目录', async t => {
  const { sitePages, siteServices } = await import('../server/exec/documentSite.ts');
  const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');
  t.mock.method(siteServices, 'read', async (url: URL) =>
    url.pathname.endsWith('llms.txt') ? '[Guide](/docs/install)' : '甲'.repeat(12000) + '安装秘笈');
  const url = new URL('https://example.org/docs');
  const first = await sitePages('resume-scope', url, '通读全文', DEFAULT_GATEWAY_SETTINGS);
  assert.ok(first?.complete);
  const id = first.docs[0].docId!;
  let calls = 0;
  await model(body => {
    if (body.includes('重新审阅整批原文')) return JSON.stringify({segment:999,summary:'段号错误'});
    if (!body.includes('审阅整批原文')) return '总结';
    calls++;
    return JSON.stringify({summary:'安装',quote: calls === 1 ? '甲' : calls === 2 ? '错引' : '安装秘笈'});
  }, async run => {
    const scope = {total:first.total, resume:false, status:false};
    assert.match(await run(id,'通读全文',scope),/未完成/);
    const next = await sitePages('resume-scope', url, '继续阅读', DEFAULT_GATEWAY_SETTINGS);
    assert.equal(next?.docs[0].docId,id);
    assert.match(await run(id,'查看阅读进度',{...scope,status:true}),/1\/2/);
    assert.match(await run(id,'继续阅读',{...scope,resume:true}), /已发现目录正文覆盖率 100%.*2\/2/);
    assert.equal(calls,3);
  });
});

it('进度查询重新核对总批数和逐批引文，拒绝损坏的断点', async () => {
  const { journal } = await import('../server/harness/readingJournal.ts');
  const { docId } = await ingestDocumentBuffer(Buffer.from('第一段原文'), 'audit.txt');
  const store = journal(getDocumentContexts([docId]));
  await model(() => { throw Error('查询进度不应调用模型'); }, async run => {
    for (const [total, quote] of [[2, '原文'], [1, '虚构']] as const) {
      store.save({ prompt: '通读全文', size: 12000, total, findings: [{ summary: '摘要', quote }] });
      assert.match(await run(docId, '查看阅读进度'), /没有匹配/);
      assert.match(await run(docId, '继续阅读'), /没有匹配/);
    }
  });
});
