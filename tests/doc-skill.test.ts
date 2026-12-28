/**
 * 「多格式文档深度解析与交叉问答」技能：支持 md / txt / docx / pdf / json。
 *
 * 技能指令里写的"定位规则"必须建立在解析器真实产出的文本上——否则模型会被要求引用并不存在的
 * 页码、标题或路径。所以这里一边检查技能声明（描述、触发词、指令覆盖各格式），
 * 一边用真实解析器核对指令里承诺的每个定位锚点确实出现在注入文本里。
 * 技能存储文件按 cwd 在模块加载时定位，所以先切到临时目录再动态导入，避免污染仓库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const origCwd = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docskill-'));
process.chdir(tmp);
const { listAllSkills } = await import('../server/skills.ts');
const { ingestDocumentBuffer, getDocumentContexts } = await import('../server/docParser.ts');
const { buildDocumentsPrompt } = await import('../server/harness/prompts.ts');
after(() => {
  process.chdir(origCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const skill = () => listAllSkills().find((s) => s.id === 'doc-context-reader')!;
const ingest = async (buf: Buffer | string, name: string) => {
  const sum = await ingestDocumentBuffer(Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8'), name);
  return getDocumentContexts([sum.docId])[0];
};

/** 最小 docx：Heading1 + Heading2 + 正文 + 一个 2x2 表格 */
async function makeDocx(): Promise<Buffer> {
  const p = (t: string, style?: string) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`;
  const cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
  const row = (a: string, b: string) => `<w:tr>${cell(a)}${cell(b)}</w:tr>`;
  const xml =
    `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>` +
    p('采购合同', 'Heading1') +
    p('付款条款', 'Heading2') +
    p('甲方应在验收后三十日内付款。') +
    `<w:tbl>${row('阶段', '比例')}${row('预付款', '30%')}</w:tbl>` +
    `</w:body></w:document>`;
  const zip = new JSZip();
  zip.file('word/document.xml', xml);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('技能声明：覆盖 md / txt / docx / pdf / json', () => {
  it('描述、触发词都点名这五种格式，并保留原有的 pptx', () => {
    const s = skill();
    for (const kw of ['TXT', 'Markdown', 'docx', 'PDF', 'JSON']) {
      assert.ok(s.description.includes(kw), `描述缺少 ${kw}`);
    }
    for (const t of ['md', 'markdown', 'txt', 'docx', 'pdf', 'json', 'pptx']) {
      assert.ok(s.triggers.includes(t), `触发词缺少 ${t}`);
    }
    assert.match(s.description, /PowerPoint/, '不能因为新增格式而丢掉 pptx');
    assert.match(s.description, /不支持扫描件 OCR/, '要如实声明能力边界');
  });

  it('指令按格式分别给出定位规则，且仍保留原有的对比矩阵与归档能力', () => {
    const ins = skill().instructions;
    assert.match(ins, /PDF：.*第 N 页.*没有 OCR/s);
    assert.match(ins, /DOCX：.*## 标题.*没有页码/s);
    assert.match(ins, /Markdown：/);
    assert.match(ins, /TXT：.*不要写行号/s);
    assert.match(ins, /JSON：.*JSONPath.*\$\.orders\[2\]\.amount/s);
    assert.match(ins, /\[一致\].*\[差异\].*\[待补充\]/s);
    assert.match(ins, /create_artifact/);
    assert.deepEqual(skill().tools, ['create_artifact', 'emit_report_ui']);
  });

  it('指令明确禁止编造定位信息，并要求披露片段/截断', () => {
    const ins = skill().instructions;
    assert.match(ins, /不得编造页码、行号或章节号/);
    assert.match(ins, /按相关性提取 x\/y 段/);
    assert.match(ins, /已截断/);
  });
});

describe('指令里承诺的定位锚点，真实解析器确实产出', () => {
  it('PDF：按「### 第 N 页」分块（有页码可引用）', async () => {
    const doc = await ingest(fs.readFileSync(path.join(fixtures, 'meeting-text.pdf')), 'm.pdf');
    assert.match(doc.fullText, /### 第 1 页/);
    assert.match(doc.fullText, /### 第 2 页/);
  });

  it('DOCX：标题是「## 标题」且层级被压平，没有页码；表格按单元格拆成独立段落（行列关系丢失）', async () => {
    const doc = await ingest(await makeDocx(), 'c.docx');
    const lines = doc.fullText.split('\n').filter(Boolean);
    assert.ok(lines.includes('## 采购合同'));
    assert.ok(lines.includes('## 付款条款'), 'Heading2 与 Heading1 都是 ## ，层级没有保留');
    assert.doesNotMatch(doc.fullText, /第 ?\d+ ?页/);
    // 表格：每个单元格各占一段，看不出"预付款 ↔ 30%"是同一行
    for (const cell of ['阶段', '比例', '预付款', '30%']) assert.ok(lines.includes(cell), `单元格 ${cell} 应单独成段`);
    assert.doesNotMatch(doc.fullText, /预付款\s*[|\t]\s*30%/);
  });

  it('Markdown：保留 # 标题；TXT：没有任何章节标记', async () => {
    const md = await ingest('# 总览\n\n正文\n\n## 细则\n\n更多', 'a.md');
    assert.match(md.fullText, /^# 总览/m);
    assert.match(md.fullText, /^## 细则/m);
    const txt = await ingest('第一行\n第二行\n第三行', 'a.txt');
    assert.doesNotMatch(txt.fullText, /^#{1,4}\s/m);
    assert.doesNotMatch(txt.fullText, /第 ?\d+ ?页/);
  });

  it('JSON：按两空格缩进格式化，路径可由缩进结构推出；不合法 JSON 退回原文', async () => {
    const doc = await ingest('{"orders":[{"id":1,"amount":10},{"id":2,"amount":20},{"id":3,"amount":30}]}', 'o.json');
    assert.equal(doc.fullText, JSON.stringify(JSON.parse(doc.fullText), null, 2), '就是 JSON.stringify(_, null, 2) 的结果');
    assert.match(doc.fullText, /^ {2}"orders": \[/m);
    assert.match(doc.fullText, /^ {6}"amount": 30/m);
    const bad = await ingest('{"a": 1,, }', 'bad.json');
    assert.equal(bad.fullText, '{"a": 1,, }');
  });

  it('超长文档：解析和存储保留末尾', async () => {
    const big = JSON.stringify({ rows: Array.from({ length: 6000 }, (_, i) => ({ id: i, name: `项目${i}` })) });
    const doc = await ingest(big, 'big.json');
    assert.equal(doc.fullText.length, doc.charCount);
    assert.equal(JSON.parse(doc.fullText).rows.at(-1).id, 5999);
  });
});

describe('注入提示：完整注入与片段注入的标题行不同（指令据此判断能不能给确定统计）', () => {
  it('短文档完整注入：标题行没有「按相关性提取」', async () => {
    const doc = await ingest('{"a":1,"b":[1,2,3]}', 'small.json');
    const prompt = buildDocumentsPrompt([doc], '有几个元素', 'document_qa');
    assert.match(prompt, /### 文档: small\.json \(JSON, \d+字\)/);
    assert.doesNotMatch(prompt, /按相关性提取/);
  });

  it('长文档片段注入：标题行写明「按相关性提取 x/y 段」', async () => {
    const big = JSON.stringify({ rows: Array.from({ length: 800 }, (_, i) => ({ id: i, name: `项目${i}`, note: '说明文字'.repeat(5) })) });
    const doc = await ingest(big, 'mid.json');
    const prompt = buildDocumentsPrompt([doc], '项目 12 的说明', 'document_qa');
    assert.match(prompt, /按相关性提取 \d+\/\d+ 段/);
  });
});

describe('片段注入附带完整章节大纲，并均匀覆盖全文（避免生成产物时只覆盖少数章节）', () => {
  /** 合成约 4.3 万字、40 个章节的 Markdown：每章 1 个标题 + 若干段落。 */
  async function longMarkdownDoc() {
    const chapters = Array.from({ length: 40 }, (_, i) => {
      const body = `第${i + 1}章的正文内容。`.repeat(90); // 每章约 1000 字
      return `## 章节${i + 1}标题\n\n${body}`;
    });
    return ingest(chapters.join('\n\n'), 'long.md');
  }

  it('大纲列出全部章节标题，并标注载入状态', async () => {
    const doc = await longMarkdownDoc();
    const prompt = buildDocumentsPrompt([doc], '帮我看看这份文档', 'document_qa');
    assert.match(prompt, /#### 文档大纲/);
    for (let i = 1; i <= 40; i++) assert.ok(prompt.includes(`章节${i}标题 〔`), `缺少章节${i}`);
    assert.match(prompt, /〔正文未载入〕/); // 普通问答只取部分片段，必有未载入章节
    assert.match(prompt, /〔已载入〕|〔部分载入〕/);
  });

  it('产物生成任务：片段均匀铺开，已载入章节分布在全文各处', async () => {
    const doc = await longMarkdownDoc();
    const prompt = buildDocumentsPrompt([doc], '基于文档生成交互式 HTML 报告', 'artifact_creation');
    // 取大纲里状态非「正文未载入」的章节序号
    const loaded = [...prompt.matchAll(/章节(\d+)标题 〔(已载入|部分载入)〕/g)].map((m) => Number(m[1]));
    assert.ok(loaded.length >= 6, `已载入章节过少：${loaded.length}`);
    assert.ok(Math.min(...loaded) <= 5, '前部章节应被覆盖');
    assert.ok(Math.max(...loaded) >= 36, '后部章节应被覆盖');
    // 任意相邻已载入章节的间隔不应过大（均匀铺开）
    const sorted = [...new Set(loaded)].sort((a, b) => a - b);
    const maxGap = Math.max(...sorted.slice(1).map((v, i) => v - sorted[i]));
    assert.ok(maxGap <= 12, `已载入章节出现大空洞：${maxGap}`);
  });

  it('提示词含「完整」时，大纲仍保留全部章节标题', async () => {
    const doc = await longMarkdownDoc();
    const prompt = buildDocumentsPrompt([doc], '请完整总结这份文档', 'document_qa');
    for (let i = 1; i <= 40; i++) assert.ok(prompt.includes(`章节${i}标题 〔`), `缺少章节${i}`);
  });

  it('无标题的纯文本长文档不生成大纲', async () => {
    const doc = await ingest('没有任何标题的长段落内容。'.repeat(1500), 'plain.md');
    const prompt = buildDocumentsPrompt([doc], '总结', 'document_qa');
    assert.doesNotMatch(prompt, /文档大纲/);
    assert.match(prompt, /按相关性提取 \d+\/\d+ 段/);
  });

  it('短文档完整注入时不加大纲', async () => {
    const doc = await ingest('## 一\n\n短内容\n\n## 二\n\n短内容', 'tiny.md');
    const prompt = buildDocumentsPrompt([doc], '总结', 'document_qa');
    assert.doesNotMatch(prompt, /文档大纲/);
  });

  it('产物生成技能要求：只展开已载入章节，未载入的如实标注，不得编造', () => {
    const artifactSkill = listAllSkills().find((x) => x.id === 'artifact-md-html');
    assert.ok(artifactSkill);
    assert.match(artifactSkill.instructions, /正文未载入/);
    assert.match(artifactSkill.instructions, /严禁编造/);
  });
});

it('docx：段落边框、制表位等 w:t 开头的标签不会被当成正文，空文字标签跳过', async () => {
  const zip = new JSZip();
  zip.file('word/document.xml',
    '<w:document xmlns:w="x"><w:body><w:p><w:pPr><w:pBdr><w:top w:val="none" w:sz="0"/><w:left w:val="none"/></w:pBdr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr>' +
    '<w:r><w:t/></w:r><w:r><w:tab/><w:t xml:space="preserve">会议记录</w:t></w:r><w:r><w:t>第一段</w:t></w:r></w:p></w:body></w:document>');
  const doc = await ingest(Buffer.from(await zip.generateAsync({ type: 'nodebuffer' })), 'border.docx');
  assert.equal(doc.fullText.trim(), '会议记录第一段');
});

describe('Native 渐进阅读', () => {
  it('手工创建与编辑的长文持久化到附件目录，保留末尾', async () => {
    const { initAttachmentStore, loadAttachmentJson } = await import('../server/attachmentStore.ts');
    const { createManualDocumentContext, updateDocumentContent } = await import('../server/docParser.ts');
    initAttachmentStore(path.join(tmp, 'attachments'));
    try {
      const body = '字'.repeat(90000);
      const { docId } = createManualDocumentContext('长文', body + '原稿');
      const saved = () => loadAttachmentJson<{ fullText: string }>(docId, 'doc.json')?.fullText;
      assert.equal(saved(), body + '原稿');
      updateDocumentContent(docId, body + '修订');
      assert.equal(saved(), body + '修订');
    } finally {
      initAttachmentStore('');
    }
  });

  it('多份文档分批后预算中断，不进入完成态', async () => {
    const { partition, review } = await import('../server/harness/reading.ts');
    const parts = partition([await ingest('第一份', '1.txt'), await ingest('第二份', '2.txt')], 12000);
    const result = await review(parts, true, async (_, text) => {
      if (text.includes('第二份')) throw Error('预算不足');
      return JSON.stringify({ summary: '已阅读', quote: '第一份' });
    }, 12000);
    assert.equal(result.complete, false);
    assert.equal(result.progress, '已审阅 1/2 批');
    assert.equal(result.missing[0].file, '2.txt');
    assert.match(result.failure, /预算不足/);
  });

  it('通读意图区分否定和定向查询', async () => {
    const { wantsFullReview } = await import('../server/exec/readingPlan.ts');
    assert.ok(wantsFullReview('请通读所有附件'));
    assert.ok(wantsFullReview('逐页核查费用'));
    assert.ok(!wantsFullReview('不用通读全文，只看第 4 页'));
    assert.ok(!wantsFullReview('全文搜索 SL42'));
  });

  it('按需搜索后读取末批，不把搜索命中算作审阅', async () => {
    const { partition, review } = await import('../server/harness/reading.ts');
    const doc = await ingest('前文'.repeat(9000) + '末尾证据', 'a.txt');
    const parts = partition([doc], 12000);
    assert.equal(parts.map(p => p.text).join(''), doc.fullText);
    const actions = [{ search: '证据' }, { read: 2 }, { summary: '发现', quote: '末尾证据' }, { done: true }];
    const seen: string[] = [];
    const result = await review(parts, false, async (_, data) => {
      seen.push(data);
      return JSON.stringify(actions.shift());
    }, 12000);
    assert.match(seen[1], /命中批号 2/);
    assert.match(result.notes, /末尾证据/);
    assert.equal(result.progress, '已审阅 1/2 批');
    assert.equal(result.complete, false);
  });

  it('引文不匹配时保留缺口', async () => {
    const { partition, review } = await import('../server/harness/reading.ts');
    const parts = partition([await ingest('甲'.repeat(12000) + '乙', 'b.txt')], 12000);
    const result = await review(parts, true, async () => JSON.stringify({ summary: '发现', quote: '甲' }), 12000);
    assert.equal(result.complete, false);
    assert.equal(result.missing[0].start, 12000);
    assert.match(result.failure, /校验失败/);
  });

  it('真实 Native 入口绕过抽样，逐批读到八万字之后并把证据交给最终模型', async () => {
    const { runHarnessSession } = await import('../server/harness.ts');
    const { createServer } = await import('node:http');
    const doc = await ingest('甲'.repeat(84000) + '尾款五元', '费用.txt');
    const calls: string[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        calls.push(body);
        const content = calls.length <= 8 ? JSON.stringify({ summary: '核查', quote: calls.length === 8 ? '尾款五元' : '甲' }) : '核查结果';
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const endpoint = { provider: 'local' as const, modelId: 'reader', contextWindow: 32000, baseUrl: 'http://127.0.0.1:' + address.port + '/v1' };
      let text = '';
      await runHarnessSession({ prompt: '请通读全文并总结', docIds: [doc.docId], history: [], tokenLimit: 150000,
        settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
        emit: e => { if (e.type === 'text_delta') text += e.delta; } });
      assert.match(text, /100%.*8\/8/);
      assert.match(calls[8], /尾款五元/);
      assert.doesNotMatch(calls[8], /甲{100}/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('附件混合检索', () => {
  it('标题、完整短语优先，散落词也能找到，金额和单号防止前缀误命中', async () => {
    const { documentSearch } = await import('../server/harness/documentSearch.ts');
    const search = documentSearch(['专项年度维修 SL420 123.450', '专项维修 SL42 123.45', '其他'].map((text, i) =>
      ({ id: i + 1, file: '账单', text, headings: i === 2 ? ['## 专项维修'] : [] })));
    assert.deepEqual(search('专项维修').map(p => p.id), [3, 2, 1]);
    assert.deepEqual(search('sl42').map(p => p.id), [2]);
    assert.deepEqual(search('123.45').map(p => p.id), [2]);
  });

  it('页码命中跨批正文，忽略正文中引用的其他页码', async () => {
    const { partition } = await import('../server/harness/reading.ts');
    const { documentSearch } = await import('../server/harness/documentSearch.ts');
    const parts = partition([await ingest('### 第 2 页\n见第 3 页' + '甲'.repeat(100), '会议.md')], 40);
    const search = documentSearch(parts);
    assert.equal(search('第2页').length, parts.length);
    assert.equal(search('第3页').length, 0);
  });
});

it('小模型重复翻当前目录时按相关性补读，重试只接受本批原文段号', async () => {
  const { partition, review } = await import('../server/harness/reading.ts');
  const parts = partition([await ingest('甲'.repeat(12000) + '前'.repeat(160) + 'zip pairs sequences', 'loop.txt')], 12000);
  for (const decision of [{ catalog: '1' }, { read: '2' }, { read: 999 }]) {
    const actions = [decision, { summary: '错误', quote: '改写' }, { segment: '2', summary: '配对' }, { done: true }];
    const result = await review(parts, false, async () => JSON.stringify(actions.shift()), 12000, undefined, 'zip');
    assert.equal(result.progress, '已审阅 1/2 批');
    assert.equal(result.failure, '');
    assert.match(result.notes, /"quote":"zip pairs sequences"/);
    assert.doesNotMatch(result.notes, /改写/);
    assert.equal(result.missing[0].id, 1);
  }
});

it('选中正确批次但摘录偏题时同时回填问题命中的原文', async () => {
  const { partition, review } = await import('../server/harness/reading.ts');
  const parts = partition([await ingest('不相关示例' + '甲'.repeat(2000) + 'zip pairs sequences', 'topic.txt')], 5000);
  const actions = [{ read: 1 }, { summary: '其他', quote: '不相关示例' }];
  const result = await review(parts, false, async () => JSON.stringify(actions.shift()), 5000, undefined, 'zip');
  assert.match(result.notes, /问题相关原文：[\s\S]*zip pairs sequences/);
});

it('整体分析、总结、精读和报告默认通读，指定范围、查找和抽样保留按需路径', async () => {
  const { wantsFullReview, readingGaps, readingBudget } = await import('../server/exec/readingPlan.ts');
  for (const prompt of ['长文精读', '分析一下这篇文章', '总结', '不要只看摘要，分析文章', '请给我一份报告', '请提炼主要观点', '基于附件写一份分析报告',
    '根据材料生成 Word 报告', '把这份资料做成 PPT', '请比较这两份合同', 'summarize this file']) {
    assert.ok(wantsFullReview(prompt), prompt);
  }
  for (const prompt of ['分析第三章', '总结第 4 页', '只看摘要', '抽样分析即可', '会议记录整理为会议纪要',
    '附件：分析报告.docx\n付款日期是什么？', '全文搜索 SL42']) assert.ok(!wantsFullReview(prompt), prompt);
  const doc = await ingest('甲'.repeat(90000), '长文.txt');
  assert.ok(readingBudget([doc]).maxTokens > 90000);
  assert.ok(readingGaps([doc], ['missing']).length);
  assert.ok(readingGaps([{ ...doc, fullText: doc.fullText.slice(0, 24000) }]).length);
});

it('21 批只成功 5 批时，Native 分析与文件交付均停止，不调用最终模型', async () => {
  const { runHarnessSession } = await import('../server/harness.ts');
  const { createServer } = await import('node:http');
  const doc = await ingest('甲'.repeat(12000 * 21), '覆盖率.txt');
  let calls = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      calls++;
      const content = calls <= 5 ? JSON.stringify({summary:'阶段结论',quote:'甲'}) : '{}';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({choices:[{message:{content}}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const endpoint = { provider: 'local' as const, modelId: 'reader', contextWindow: 32000, baseUrl: 'http://127.0.0.1:' + address.port + '/v1' };
    for (const prompt of ['分析一下这篇文章', '长文精读', '总结这份材料', '基于附件写一份分析报告', '根据附件一次生成 HTML 分析报告']) {
      calls = 0;
      let text = '', failure = '', files = 0;
      await runHarnessSession({ prompt, docIds:[doc.docId], history:[], tokenLimit:400000,
        settings:{lightweight:endpoint,escalation:endpoint,maxSteps:4,sqlErrorThreshold:2,autoEscalate:false},
        emit: e => {
          if (e.type === 'text_delta') text += e.delta;
          if (e.type === 'error') failure = e.message;
          if (e.type === 'artifact') files++;
        } });
      assert.match(text, /全文审查未完成[\s\S]*5\/21/, prompt + text.slice(0, 90));
      assert.match(text, /60000\/252000 字符/);
      assert.match(failure, /已停止成稿/);
      assert.doesNotMatch(text, /100%/);
      assert.equal(files, 0);
      assert.equal(calls, 7, '5 批成功，第 6 批失败并复核一次，不应请求成稿');
    }
  } finally { server.closeAllConnections(); server.close(); }
});

it('超出原来 24 段的分章报告也通读每一段，包括中间的独有证据', async () => {
  const { chapterReading } = await import('../server/exec/chapterReading.ts');
  const { readBlocks } = await import('../server/exec/sourceFidelity.ts');
  const doc = await ingest('甲'.repeat(15000) + '仅此一处' + '乙'.repeat(15000), '报告.txt');
  const blocks = readBlocks([doc], 1000);
  assert.ok(blocks.length > 24);
  const result = chapterReading([doc], blocks, '生成报告');
  assert.equal(result.read.map(b => b.text).join(''), doc.fullText);
});

it('旧的 24 段抽样断点不能作为通读进度，分批变化或失败也不能沿用', async () => {
  const { readingLayout, canResumeReading } = await import('../server/exec/chapterReading.ts');
  const blocks = Array.from({length: 30}, (_, i) => ({ doc: 1, start: i+1, end: i+1, text: '正文' }));
  const saved = { readDone: 24, layout: readingLayout(blocks) };
  assert.equal(canResumeReading({readDone:24}, blocks), false);
  assert.equal(canResumeReading(saved, blocks), true);
  assert.equal(canResumeReading(saved, blocks.slice(1)), false);
  assert.equal(canResumeReading({...saved,failedBlocks:1}, blocks), false);
});

it('九万字完整覆盖按实际原文区间计算，首中尾证据均进入汇总', async () => {
  const { partition, review } = await import('../server/harness/reading.ts');
  const text = Array.from({ length: 21 }, (_, n) => ('证据' + String(n + 1).padStart(2, '0')).padEnd(4400, '甲')).join('');
  const parts = partition([await ingest(text, '长文.txt')], 4400);
  assert.equal(parts.length, 21);
  const result = await review(parts, true, async (_instruction, input) => {
    const quote = input.match(/证据\d{2}/)?.[0];
    return JSON.stringify({ summary: quote, quote });
  }, 12000);
  assert.ok(result.complete);
  assert.equal(result.readChars, text.length);
  assert.equal(result.totalChars, text.length);
  assert.match(result.notes, /证据01[\s\S]*证据11[\s\S]*证据21/);
});

it('长报告按全部分片估算预算，严格额度不足以留出汇总时提前停止', async () => {
  const { writingPlan } = await import('../server/exec/documentPlan.ts');
  const { readingAllowance } = await import('../server/exec/chapterReading.ts');
  const doc = await ingest('甲'.repeat(250000), '预算.txt');
  const plan = writingPlan('根据这份附件写报告，HTML 格式', [doc], 0);
  assert.ok(plan && plan.blocks > 24);
  assert.throws(() => readingAllowance('甲'.repeat(5000), 1800, () => 8000), /全文审查未完成/);
  assert.equal(readingAllowance('甲'.repeat(5000), 1800, () => 20000), 1800);
});

it('整体分析附带章节重点、追问或同行附件名时仍要通读', async () => {
  const { wantsFullReview } = await import('../server/exec/readingPlan.ts');
  for (const q of ['分析整本书，重点讲第3章', '总结这份材料，并说明交付时间是什么时候？',
    '附件：原文.docx 请分析并生成报告', '请就附件给一份研究报告', '分析这份合同，重点核对第3条']) {
    assert.equal(wantsFullReview(q), true, q);
  }
  for (const q of ['附件：软件分析报告.docx 交付日期是什么时候？', '仅分析第3章', '只分析第3章，生成报告', '分析第三章的材料', '全文搜索 SL42']) {
    assert.equal(wantsFullReview(q), false, q);
  }
});
