import crypto from 'crypto';
import path from 'path';
import JSZip from 'jszip';
import type {
  UploadedDocumentContext,
  UploadedDocumentSummary,
} from '../src/shared/types.ts';

const documentStore = new Map<string, UploadedDocumentContext>();

const MAX_STORED_DOCS = 60;
const MAX_DOC_TEXT_CHARS = 80_000;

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
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'g');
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

export async function ingestDocumentBuffer(
  buffer: Buffer,
  rawFileName: string
): Promise<UploadedDocumentSummary> {
  const safeFileName = path.basename(rawFileName || 'document.txt');
  const ext = path.extname(safeFileName).toLowerCase().replace(/^\./, '');

  let fileType: UploadedDocumentContext['fileType'] = 'txt';
  let extractedText = '';
  let sectionCount: number | undefined;

  if (ext === 'docx') {
    fileType = 'docx';
    const parsed = await parseDocxBuffer(buffer);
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
      `暂不支持 .${ext || '未知'} 格式，请上传 .xlsx、.docx、.pptx、.md、.txt、.csv、.json 或 .html 文件。`
    );
  }

  const trimmed = extractedText.trim();
  if (!trimmed) {
    throw new Error(`文件 ${safeFileName} 未提取到有效文本内容。`);
  }

  const fullText =
    trimmed.length > MAX_DOC_TEXT_CHARS
      ? `${trimmed.slice(0, MAX_DOC_TEXT_CHARS)}\n\n...（文档较长，已截断保留前 ${MAX_DOC_TEXT_CHARS} 字符）`
      : trimmed;

  const docId = crypto.randomUUID();
  const docCtx: UploadedDocumentContext = {
    docId,
    fileName: safeFileName,
    fileType,
    sizeBytes: buffer.length,
    charCount: trimmed.length,
    sectionCount,
    excerpt: trimmed.slice(0, 240).replace(/\s+/g, ' '),
    fullText,
    uploadedAt: new Date().toISOString(),
  };

  if (documentStore.size >= MAX_STORED_DOCS) {
    const oldestKey = documentStore.keys().next().value;
    if (oldestKey) documentStore.delete(oldestKey);
  }
  documentStore.set(docId, docCtx);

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
    const doc = documentStore.get(id);
    if (doc) list.push(doc);
  }
  return list;
}

export function getDocumentSummary(docId: string): UploadedDocumentSummary | null {
  const doc = documentStore.get(docId);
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
  return documentStore.get(docId) || null;
}

export function updateDocumentContent(
  docId: string,
  nextText: string,
  nextFileName?: string
): UploadedDocumentSummary | null {
  const doc = documentStore.get(docId);
  if (!doc) return null;
  const trimmed = nextText.trim();
  const fullText =
    trimmed.length > MAX_DOC_TEXT_CHARS
      ? `${trimmed.slice(0, MAX_DOC_TEXT_CHARS)}\n\n...（文档较长，已截断保留前 ${MAX_DOC_TEXT_CHARS} 字符）`
      : trimmed;

  doc.fullText = fullText;
  doc.charCount = trimmed.length;
  doc.sizeBytes = Buffer.byteLength(trimmed, 'utf8');
  doc.excerpt = trimmed.slice(0, 240).replace(/\s+/g, ' ');
  if (nextFileName && nextFileName.trim()) {
    doc.fileName = path.basename(nextFileName.trim());
  }
  documentStore.set(docId, doc);
  return getDocumentSummary(docId);
}

export function createManualDocumentContext(
  title: string,
  content: string
): UploadedDocumentSummary {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error('自定义上下文文本不能为空。');
  }
  const safeName = (title.trim() || '自定义文本上下文').replace(/[/\\]/g, '_') + '.md';
  const docId = crypto.randomUUID();
  const fullText =
    trimmed.length > MAX_DOC_TEXT_CHARS
      ? `${trimmed.slice(0, MAX_DOC_TEXT_CHARS)}\n\n...（内容较长，已截断保留前 ${MAX_DOC_TEXT_CHARS} 字符）`
      : trimmed;

  const docCtx: UploadedDocumentContext = {
    docId,
    fileName: safeName,
    fileType: 'md',
    sizeBytes: Buffer.byteLength(trimmed, 'utf8'),
    charCount: trimmed.length,
    sectionCount: trimmed.split(/\n#{1,4}\s+/).length,
    excerpt: trimmed.slice(0, 240).replace(/\s+/g, ' '),
    fullText,
    uploadedAt: new Date().toISOString(),
  };

  if (documentStore.size >= MAX_STORED_DOCS) {
    const oldestKey = documentStore.keys().next().value;
    if (oldestKey) documentStore.delete(oldestKey);
  }
  documentStore.set(docId, docCtx);
  return getDocumentSummary(docId)!;
}

