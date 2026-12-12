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
const { buildDocumentsPrompt } = await import('../server/harness.ts');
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

  it('超长文档：解析阶段写入「已截断」标记（指令要求披露它）', async () => {
    const big = JSON.stringify({ rows: Array.from({ length: 6000 }, (_, i) => ({ id: i, name: `项目${i}` })) });
    const doc = await ingest(big, 'big.json');
    assert.match(doc.fullText, /已截断保留前 80000 字符/);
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
