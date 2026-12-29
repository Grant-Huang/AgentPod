import { extractTables } from './pdfFinance.ts';
import crypto from 'crypto';
import path from 'path';
import JSZip from 'jszip';
import { extractText, getDocumentProxy } from 'unpdf';
import type {
  UploadedDocumentContext,
  UploadedDocumentSummary,
} from '../src/shared/types.ts';

import { loadAttachment, loadAttachmentJson, removeAttachment, saveAttachment } from './attachmentStore.ts';

/** 内存缓存；内容同时存盘（attachmentStore.ts），不在内存时从磁盘读回 */
const documentStore = new Map<string, UploadedDocumentContext>();
const pdfBuffers = new Map<string, Buffer>();
const MAX_PDF_BYTES = 64 * 1024 * 1024;
let storedPdfBytes = 0;

function forgetPdf(docId: string) {
  storedPdfBytes -= pdfBuffers.get(docId)?.length ?? 0;
  pdfBuffers.delete(docId);
}

export function getDocumentPdf(docId: string): Buffer | undefined {
  return pdfBuffers.get(docId) ?? loadAttachment(docId, 'pdf');
}

/** 放进内存缓存，超出份数时移出最旧的（磁盘上仍保留） */
function cacheDocument(doc: UploadedDocumentContext) {
  if (!documentStore.has(doc.docId) && documentStore.size >= MAX_STORED_DOCS) {
    const oldestKey = documentStore.keys().next().value;
    if (oldestKey) {
      documentStore.delete(oldestKey);
      forgetPdf(oldestKey);
    }
  }
  documentStore.set(doc.docId, doc);
}

function storeDocument(doc: UploadedDocumentContext) {
  cacheDocument(doc);
  saveAttachment(doc.docId, 'doc.json', JSON.stringify(doc));
}

function findDocument(docId: string): UploadedDocumentContext | undefined {
  const cached = documentStore.get(docId);
  if (cached) return cached;
  const saved = loadAttachmentJson<UploadedDocumentContext>(docId, 'doc.json');
  if (saved) cacheDocument(saved);
  return saved;
}

// Keep an 80-page site batch available even with attachment persistence disabled.
const MAX_STORED_DOCS = 120;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function extractXmlTextRuns(xml: string, tagName: string): string[] {
  // 标签名后面必须是空白或“>”：否则 w:t 会把 w:top、w:tab、w:tbl 当成文字开头，把整段 XML 读进正文；自闭合标签没有内容，跳过
  const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?(?<!/)>([\\s\\S]*?)<\\/${tagName}>`, 'g');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const cleaned = decodeXmlEntities(match[1]).trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

async function parseDocxBuffer(buffer: Buffer): Promise<{ text: string; sectionCount: number }> {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('DOCX 文件缺少 word/document.xml 正文结构。');
  }
  const xml = await docFile.async('string');

  const paragraphs: string[] = [];
  const rawChunks = xml.split('</w:p>');
  for (const chunk of rawChunks) {
    const startIdx = chunk.lastIndexOf('<w:p');
    if (startIdx === -1) continue;
    const pXml = chunk.slice(startIdx);
    const runs = extractXmlTextRuns(pXml, 'w:t');
    const line = runs.join('').trim();
    if (line) {
      const isHeading = /<w:pStyle\b[^>]*w:val="Heading\d*"/i.test(pXml);
      paragraphs.push(isHeading ? `## ${line}` : line);
    }
  }

  const text = paragraphs.join('\n\n').trim();
  return {
    text: text || '（未能从 DOCX 中提取到可读文字内容）',
    sectionCount: paragraphs.length,
  };
}

async function parsePptxBuffer(buffer: Buffer): Promise<{ text: string; sectionCount: number }> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const numA = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      const numB = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      return numA - numB;
    });

  if (slidePaths.length === 0) {
    throw new Error('PPTX 文件中未找到幻灯片页面。');
  }

  const slideBlocks: string[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const slideNum = slidePath.match(/slide(\d+)\.xml/i)?.[1] || String(i + 1);
    const slideXml = await zip.file(slidePath)!.async('string');

    const rawParas = slideXml.split('</a:p>');
    const lines: string[] = [];
    for (const chunk of rawParas) {
      const startIdx = chunk.lastIndexOf('<a:p');
      if (startIdx === -1) continue;
      const pXml = chunk.slice(startIdx);
      const runs = extractXmlTextRuns(pXml, 'a:t');
      const line = runs.join('').trim();
      if (line) lines.push(line);
    }

    const notesFile = zip.file(`ppt/notesSlides/notesSlide${slideNum}.xml`);
    let notesText = '';
    if (notesFile) {
      const notesXml = await notesFile.async('string');
      const noteRuns = extractXmlTextRuns(notesXml, 'a:t').filter(
        (t) => t !== slideNum && t.length > 1
      );
      if (noteRuns.length > 0) {
        notesText = `\n[演讲备注] ${noteRuns.join(' ')}`;
      }
    }

    slideBlocks.push(
      `### 第 ${slideNum} 页\n${lines.length > 0 ? lines.join('\n') : '（无文字内容）'}${notesText}`
    );
  }

  return {
    text: slideBlocks.join('\n\n'),
    sectionCount: slidePaths.length,
  };
}

/**
 * 解析 PDF：逐页抽取文本层，按「### 第 N 页」分块（与 pptx 的分页格式一致，便于后续切片/引用页码）。
 *
 * 诚实边界：
 *  - 只读取 PDF 自带的文本层，不做 OCR。扫描件/纯图片 PDF 没有文本层，会明确报错，
 *    而不是返回空内容或让后续模型"编"出内容；
 *  - 加密（需密码）或损坏的文件会给出可读的中文错误。
 */
const PDF_MIN_CHARS_PER_PAGE = 5; // 平均每页少于此字数，视为"几乎没有文本层"（疑似扫描件）

async function parsePdfBuffer(buffer: Buffer, fileName: string) {
  const financialTables: NonNullable<UploadedDocumentContext['financialTables']> = [];
  let pages: string[];
  try {
    // pdf.js 会接管并"分离"传入的 ArrayBuffer，所以必须拷贝一份，避免影响调用方持有的 buffer。
    const data = new Uint8Array(buffer.length);
    data.set(buffer);
    const pdf = await getDocumentProxy(data);
    try {
      const res = await extractText(pdf, { mergePages: false });
      pages = res.text;
      for (let i = 0; i < pages.length; i++) {
        if (!/\d/.test(pages[i])) continue;
        financialTables.push(...await extractTables(pdf, i + 1));
      }
    } finally {
      // 释放 pdf.js 的 worker/内存：销毁加载任务（PDFDocumentProxy 本身没有 destroy 方法）
      await pdf.loadingTask.destroy().catch(() => undefined);
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new Error(`PDF 文件 ${fileName} 已加密，需要密码才能读取，请先解除加密后再上传。`);
    }
    throw new Error(`PDF 文件 ${fileName} 无法解析（文件可能已损坏或不是有效的 PDF）：${msg.slice(0, 120)}`);
  }

  // 每页规整空白：行内多空格压缩，连续空行最多保留一个
  const cleaned = pages.map((t) =>
    normalizeCjkRadicals(t)
      .replace(/[ \t\u00a0]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
  const totalChars = cleaned.reduce((n, t) => n + t.replace(/\s+/g, '').length, 0);
  if (cleaned.length === 0 || totalChars < Math.max(1, cleaned.length) * PDF_MIN_CHARS_PER_PAGE) {
    throw new Error(
      `PDF 文件 ${fileName} 没有可提取的文本层（共 ${cleaned.length} 页，仅 ${totalChars} 个字符），疑似扫描件或纯图片 PDF。` +
        '当前不支持 OCR，请先用 OCR 工具转成可复制文字的 PDF，或直接上传 .docx / .txt。'
    );
  }

  const blocks = cleaned.map((t, i) => `### 第 ${i + 1} 页\n${t || '（本页无文字）'}`);
  return { text: blocks.join('\n\n'), sectionCount: cleaned.length, financialTables };
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|li|tr|section)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 把"康熙部首 / 部首补充"区的字符换回常用汉字（如 ⾃→自、⾔→言、⼈→人）。
 *
 * 为什么需要：不少 PDF 导出工具（含会议转写软件）用的是部首区的兼容字形，肉眼看不出区别，
 * 但字符码不同，会让"发言人"识别、词典匹配、引文核对和关键词检索全部失效。
 * 只处理 U+2E80–U+2FDF：全角标点（，：（））也是 NFKC 不稳定字符，但它们正是中文文本该有的写法，不能动。
 */
export function normalizeCjkRadicals(text: string): string {
  return text.replace(/[\u2E80-\u2FDF]/g, (c) => c.normalize('NFKC'));
}

export async function ingestDocumentBuffer(
  buffer: Buffer,
  rawFileName: string
): Promise<UploadedDocumentSummary> {
  const safeFileName = path.basename(rawFileName || 'document.txt');
  const ext = path.extname(safeFileName).toLowerCase().replace(/^\./, '');

  let fileType: UploadedDocumentContext['fileType'] = 'txt';
  let financialTables: UploadedDocumentContext['financialTables'];
  let extractedText = '';
  let sectionCount: number | undefined;

  if (ext === 'docx') {
    fileType = 'docx';
    const parsed = await parseDocxBuffer(buffer);
    extractedText = parsed.text;
    sectionCount = parsed.sectionCount;
  } else if (ext === 'pdf') {
    fileType = 'pdf';
    const parsed = await parsePdfBuffer(buffer, safeFileName);
    financialTables = parsed.financialTables;
    extractedText = parsed.text;
    sectionCount = parsed.sectionCount;
  } else if (ext === 'pptx') {
    fileType = 'pptx';
    const parsed = await parsePptxBuffer(buffer);
    extractedText = parsed.text;
    sectionCount = parsed.sectionCount;
  } else if (ext === 'md' || ext === 'markdown') {
    fileType = 'md';
    extractedText = buffer.toString('utf8');
    sectionCount = extractedText.split(/\n#{1,4}\s+/).length;
  } else if (ext === 'csv') {
    fileType = 'csv';
    extractedText = buffer.toString('utf8');
    sectionCount = extractedText.split(/\r?\n/).filter(Boolean).length;
  } else if (ext === 'json') {
    fileType = 'json';
    const raw = buffer.toString('utf8');
    try {
      extractedText = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      extractedText = raw;
    }
  } else if (ext === 'html' || ext === 'htm') {
    fileType = 'html';
    extractedText = stripHtmlToText(buffer.toString('utf8'));
  } else if (ext === 'txt' || ext === 'log' || ext === 'yaml' || ext === 'yml') {
    fileType = 'txt';
    extractedText = buffer.toString('utf8');
    sectionCount = extractedText.split(/\r?\n/).filter(Boolean).length;
  } else {
    throw new Error(
      `暂不支持 .${ext || '未知'} 格式，请上传 .xlsx、.docx、.pptx、.pdf、.md、.txt、.csv、.json 或 .html 文件。`
    );
  }

  const trimmed = extractedText.trim();
  if (!trimmed) {
    throw new Error(`文件 ${safeFileName} 未提取到有效文本内容。`);
  }

  const docId = crypto.randomUUID();
  const docCtx: UploadedDocumentContext = {
    docId,
    fileName: safeFileName,
    fileType,
    sizeBytes: buffer.length,
    charCount: trimmed.length,
    sectionCount,
    excerpt: trimmed.slice(0, 240).replace(/\s+/g, ' '),
    financialTables,
    fullText: trimmed,
    uploadedAt: new Date().toISOString(),
  };

  storeDocument(docCtx);
  if (fileType === 'pdf' && buffer.length <= MAX_PDF_BYTES) {
    saveAttachment(docId, 'pdf', buffer);
    while (storedPdfBytes + buffer.length > MAX_PDF_BYTES) {
      const oldest = pdfBuffers.keys().next().value;
      if (!oldest) break;
      forgetPdf(oldest);
    }
    pdfBuffers.set(docId, buffer);
    storedPdfBytes += buffer.length;
  }

  return {
    docId: docCtx.docId,
    fileName: docCtx.fileName,
    fileType: docCtx.fileType,
    sizeBytes: docCtx.sizeBytes,
    charCount: docCtx.charCount,
    sectionCount: docCtx.sectionCount,
    excerpt: docCtx.excerpt,
    uploadedAt: docCtx.uploadedAt,
  };
}

export function getDocumentContexts(docIds: string[]): UploadedDocumentContext[] {
  const list: UploadedDocumentContext[] = [];
  for (const id of docIds) {
    const doc = findDocument(id);
    if (doc) list.push(doc);
  }
  return list;
}

/** 找出服务端已找不到内容的附件（超出磁盘上限被清理、文件损坏，或关闭落盘后重启），调用方据此要求重新上传 */
export function missingDocumentIds(docIds: string[]): string[] {
  return docIds.filter((id) => !findDocument(id));
}

export function getDocumentSummary(docId: string): UploadedDocumentSummary | null {
  const doc = findDocument(docId);
  if (!doc) return null;
  return {
    docId: doc.docId,
    fileName: doc.fileName,
    fileType: doc.fileType,
    sizeBytes: doc.sizeBytes,
    charCount: doc.charCount,
    sectionCount: doc.sectionCount,
    excerpt: doc.excerpt,
    uploadedAt: doc.uploadedAt,
  };
}

export function getDocumentDetail(docId: string): UploadedDocumentContext | null {
  return findDocument(docId) || null;
}

export function updateDocumentContent(
  docId: string,
  nextText: string,
  nextFileName?: string
): UploadedDocumentSummary | null {
  const doc = findDocument(docId);
  if (!doc) return null;
  // 正文改过后，PDF 原件与内容不再一致
  forgetPdf(docId);
  removeAttachment(docId, 'pdf');
  removeAttachment(docId, 'reading.json');
  removeAttachment(docId, 'evidence.json');
  removeAttachment(docId, 'review.json');
  removeAttachment(docId, 'chapter-evidence.json');
  delete doc.financialTables;
  const trimmed = nextText.trim();

  doc.fullText = trimmed;
  doc.charCount = trimmed.length;
  doc.sizeBytes = Buffer.byteLength(trimmed, 'utf8');
  doc.excerpt = trimmed.slice(0, 240).replace(/\s+/g, ' ');
  if (nextFileName && nextFileName.trim()) {
    doc.fileName = path.basename(nextFileName.trim());
  }
  storeDocument(doc);
  return getDocumentSummary(docId);
}

export function createManualDocumentContext(
  title: string,
  content: string,
  web?: UploadedDocumentContext['web']
): UploadedDocumentSummary {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('自定义上下文文本不能为空。');
  }
  const safeName = (title.trim() || '自定义文本上下文').replace(/[/\\]/g, '_') + '.md';
  const docId = crypto.randomUUID();

  const docCtx: UploadedDocumentContext = {
    docId,
    ...(web ? { web } : {}),
    fileName: safeName,
    fileType: 'md',
    sizeBytes: Buffer.byteLength(trimmed, 'utf8'),
    charCount: trimmed.length,
    sectionCount: trimmed.split(/\n#{1,4}\s+/).length,
    excerpt: trimmed.slice(0, 240).replace(/\s+/g, ' '),
    fullText: trimmed,
    uploadedAt: new Date().toISOString(),
  };

  storeDocument(docCtx);
  return getDocumentSummary(docId)!;
}

