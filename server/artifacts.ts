import { checkArtifactFacts, type ArtifactSource } from './exec/artifactFacts.ts';
import { currentTraceId, traceStage } from './observability.ts';
import crypto from 'crypto';
import path from 'path';
import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { buildEditorialDeck, type CompositionBar, type EditorialSlideInput } from './editorialDeck.ts';
import { parsePptxInput, type PptxRequest } from './pptxRequest.ts';
import { figureToSvg } from '../src/shared/figureLayout.ts';
import { sanitizeSvg } from '../src/shared/svgSanitize.ts';
import { checkMarkdownSvgs, inlineSvgsIntoHtml, sanitizeDataUriSvgs, type InlineSvgInput } from './svgSanitize.ts';
import type { GeneratedArtifact } from '../src/shared/types.ts';

interface StoredArtifact {
  meta: GeneratedArtifact;
  buffer: Buffer;
  mimeType: string;
}

const artifactStore = new Map<string, StoredArtifact>();
const MAX_ARTIFACTS = 80;
/** 存入产物；满了先去掉最早的一份 */
function store(item: StoredArtifact) {
  if (artifactStore.size >= MAX_ARTIFACTS) {
    const oldest = artifactStore.keys().next().value;
    if (oldest) artifactStore.delete(oldest);
  }
  artifactStore.set(item.meta.artifactId, item);
}

interface DocxSectionInput {
  heading?: string;
  /** 1 为章标题，2 为小标题 */
  level?: 1 | 2;
  paragraphs?: string[];
  bullets?: string[];
  table?: {
    headers: string[];
    rows: string[][];
  };
}

function sanitizeFileBase(name: string): string {
  return (
    name
      .replace(/\.(md|markdown|html|htm|svg|docx|pptx|xlsx)$/i, '')
      .replace(/[^\p{L}\p{N}_\- ]/gu, '_')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 60) || `artifact_${Date.now()}`
  );
}

function markdownToDocxSections(md: string): DocxSectionInput[] {
  const lines = md.split(/\r?\n/);
  const sections: DocxSectionInput[] = [];
  let current: DocxSectionInput = { paragraphs: [], bullets: [] };

  const pushCurrent = () => {
    if (
      current.heading ||
      (current.paragraphs && current.paragraphs.length > 0) ||
      (current.bullets && current.bullets.length > 0)
    ) {
      sections.push(current);
    }
    current = { paragraphs: [], bullets: [] };
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const hMatch = /^#{1,3}\s+(.+)$/.exec(line);
    if (hMatch) {
      pushCurrent();
      current.heading = hMatch[1].trim();
      continue;
    }
    const bMatch = /^[-*+]\s+(.+)$/.exec(line) || /^\d+\.\s+(.+)$/.exec(line);
    if (bMatch) {
      current.bullets = current.bullets || [];
      current.bullets.push(bMatch[1].replace(/\*\*/g, '').trim());
      continue;
    }
    current.paragraphs = current.paragraphs || [];
    current.paragraphs.push(line.replace(/\*\*/g, ''));
  }
  pushCurrent();
  return sections.length > 0 ? sections : [{ paragraphs: [md] }];
}

/** 转 Word 用：段落、列表、表格各成一段，保持原文先后次序 */
function markdownToDocxBlocks(md: string): DocxSectionInput[] {
  const lines = md.split(/\r?\n/);
  const out: DocxSectionInput[] = [];
  const plain = (s: string) => s.replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1（$2）').trim();
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(plain);
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^(`{3,}|~{3,})/.test(line)) { fenced = !fenced; continue; }
    if (!line) continue;
    if (fenced) { out.push({ paragraphs: [lines[i]] }); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const bullet = /^[-*+]\s+(.+)$/.exec(line);
    if (heading) out.push({ heading: plain(heading[2]), level: heading[1].length > 2 ? 2 : 1 });
    else if (line.includes('|') && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(lines[i + 1]?.trim() ?? '') && lines[i + 1].includes('|')) {
      const headers = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push({ table: { headers, rows } });
    } else if (bullet) out.push({ bullets: [plain(bullet[1])] });
    // 编号列表保留原文的数字，与正文引用编号对得上
    else out.push({ paragraphs: [plain(line.replace(/^>\s?/, ''))] });
  }
  return out;
}

function markdownToSlides(title: string, md: string): EditorialSlideInput[] {
  const sections = markdownToDocxSections(md);
  const slides: EditorialSlideInput[] = [
    {
      title,
      subtitle: `由 SheetFlow 工作台自动生成 · ${new Date().toLocaleDateString('zh-CN')}`,
    },
  ];
  for (const sec of sections.slice(0, 12)) {
    const bullets = [
      ...(sec.bullets || []),
      ...(sec.paragraphs || []).slice(0, 4),
    ].slice(0, 6);
    slides.push({
      title: sec.heading || title,
      bullets: bullets.length > 0 ? bullets : ['详见正文分析'],
    });
  }
  return slides;
}

async function buildDocxBuffer(
  title: string,
  sections: DocxSectionInput[]
): Promise<{ buffer: Buffer; previewText: string }> {
  const children: (Paragraph | Table)[] = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 240 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `生成时间：${new Date().toLocaleString('zh-CN')}`,
          color: '64748B',
          size: 20,
        }),
      ],
      spacing: { after: 320 },
    }),
  ];

  const previewLines: string[] = [`# ${title}`];

  for (const sec of sections) {
    if (sec.heading) {
      children.push(
        new Paragraph({
          text: sec.heading,
          heading: sec.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        })
      );
      previewLines.push(`\n${sec.level === 2 ? '###' : '##'} ${sec.heading}`);
    }
    for (const p of sec.paragraphs || []) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: p, size: 22 })],
          spacing: { after: 140 },
        })
      );
      previewLines.push(p);
    }
    for (const b of sec.bullets || []) {
      children.push(
        new Paragraph({
          text: b,
          bullet: { level: 0 },
          spacing: { after: 80 },
        })
      );
      previewLines.push(`- ${b}`);
    }
    if (sec.table && sec.table.headers.length > 0) {
      const headerRow = new TableRow({
        children: sec.table.headers.map(
          (h) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: [new TextRun({ text: String(h), bold: true, size: 20 })],
                }),
              ],
            })
        ),
      });
      const bodyRows = (sec.table.rows || []).map(
        (r) =>
          new TableRow({
            children: sec.table!.headers.map(
              (_h, idx) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: String(r[idx] ?? ''), size: 20 })],
                    }),
                  ],
                })
            ),
          })
      );
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            bottom: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            left: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            right: { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
            insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'E2E8F0' },
          },
          rows: [headerRow, ...bodyRows],
        })
      );
      previewLines.push(
        `\n| ${sec.table.headers.join(' | ')} |\n| ${sec.table.headers.map(() => '---').join(' | ')} |`
      );
      for (const r of sec.table.rows || []) {
        previewLines.push(`| ${sec.table.headers.map((_h, idx) => r[idx] ?? '').join(' | ')} |`);
      }
    }
  }

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });

  const buffer = await Packer.toBuffer(doc);
  return { buffer, previewText: previewLines.join('\n') };
}

/** 图里没写标题时沿用产物标题 */
function withTitle(diagram: unknown, title: string): unknown {
  if (!diagram || typeof diagram !== 'object' || Array.isArray(diagram) || (diagram as { title?: unknown }).title) return diagram;
  return { ...diagram, title: Array.from(title).slice(0, 40).join('') };
}

export async function createArtifactFile(params: {
  format: 'markdown' | 'html' | 'svg' | 'docx' | 'pptx';
  title: string;
  fileName?: string;
  content?: string;
  /** 仅 html：用占位符 <!--svg:id--> 放进页面的 SVG，服务端校验后内联 */
  svgs?: InlineSvgInput[];
  /** 仅 svg：分区、节点和关系，由服务端自动排版；给了就忽略 content */
  diagram?: unknown;
  sectionsJson?: string;
  slidesJson?: unknown;
  factSource?: ArtifactSource;
  bar?: CompositionBar;
  pptxRequest?: PptxRequest;
}): Promise<GeneratedArtifact> {
  const artifactId = crypto.randomUUID();
  const baseName = sanitizeFileBase(params.fileName || params.title);
  const content = (params.content || '').trim();

  let buffer: Buffer;
  let mimeType: string;
  let finalFileName: string;
  let previewContent: string;
  /** svg、带内联图的 html、含图示代码块的 markdown：净化时发现的布局 / 属性问题，随结果返回给模型，不拒绝 */
  let warnings: string[] | undefined;

  if (params.format === 'markdown') {
    finalFileName = `${baseName}.md`;
    mimeType = 'text/markdown; charset=utf-8';
    previewContent = content || `# ${params.title}\n`;
    buffer = Buffer.from(previewContent, 'utf8');
    // 预览会把 ```svg / ```diagram 代码块画成图：画不出来的提前告诉模型，但不改写正文
    const svgWarnings = checkMarkdownSvgs(previewContent);
    if (svgWarnings.length > 0) warnings = svgWarnings;
  } else if (params.format === 'html') {
    finalFileName = `${baseName}.html`;
    mimeType = 'text/html; charset=utf-8';
    const rawHtml =
      content ||
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${params.title}</title></head><body><h1>${params.title}</h1></body></html>`;
    let finalHtml = rawHtml;
    // 带 svgs 时：占位符替换成校验过的内联 SVG；不合格抛 SvgRejectedError，原因退给模型一次改完
    if (params.svgs && params.svgs.length > 0) {
      const figures = params.svgs;
      const inlined = await traceStage('artifact.svg.inline', () => inlineSvgsIntoHtml(rawHtml, figures), { figures: figures.length });
      finalHtml = inlined.html;
      if (inlined.warnings.length > 0) warnings = inlined.warnings;
    }
    // 无论有没有 svgs：HTML 里以 data:image/svg+xml 嵌入的图片也要解码、净化、重新编码（issue #236），
    // 坏的 base64 / 残缺 viewBox 抛 SvgRejectedError 退给模型重试
    const dataUri = sanitizeDataUriSvgs(finalHtml);
    finalHtml = dataUri.html;
    if (dataUri.warnings.length > 0) warnings = [...(warnings ?? []), ...dataUri.warnings];
    previewContent = finalHtml;
    buffer = Buffer.from(finalHtml, 'utf8');
  } else if (params.format === 'svg') {
    // 不是“检查一下”：解析后按白名单重建再序列化，产物里只可能有白名单内的元素和属性。
    // 不合格抛 SvgRejectedError，原因由调用方原样退给模型让它改了重试。
    const cleaned = await traceStage('artifact.svg.validate', () => sanitizeSvg(params.diagram ? figureToSvg(withTitle(params.diagram, params.title)) : content), { inputChars: content.length });
    finalFileName = `${baseName}.svg`;
    mimeType = 'image/svg+xml; charset=utf-8';
    previewContent = cleaned.svg;
    buffer = Buffer.from(cleaned.svg, 'utf8');
    if (cleaned.warnings.length > 0) warnings = cleaned.warnings;
  } else if (params.format === 'docx') {
    finalFileName = `${baseName}.docx`;
    mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    let sections: DocxSectionInput[] = [];
    let invalidSections = false;
    if (params.sectionsJson) {
      try {
        const parsed = JSON.parse(params.sectionsJson);
        if (Array.isArray(parsed)) sections = parsed;
        else invalidSections = true;
      } catch {
        invalidSections = true;
      }
    }
    if (sections.length === 0) {
      sections = markdownToDocxBlocks(content);
      // 正文开头重复的总标题去掉，文档标题已经写过
      if (sections[0]?.heading === params.title) sections.shift();
    }
    // 结构损坏时不能用一张摘要表替代明确要求按顺序叙述的正文。
    if (invalidSections && /先[^。]*再/.test(params.factSource?.prompt ?? '') &&
        sections.length && sections.every(s => s.table && !s.paragraphs?.length && !s.bullets?.length))
      throw Error('DOCX sectionsJson 无效，不能只用摘要表替代指定顺序的正文，请用 content 提交完整内容');
    // 检查实际送入渲染器的段落、列表和表格，自动标题和时间不能充当正文。
    const distinct = (s: string) => s.trim() && s.trim() !== params.title.trim();
    if (!sections.some(s => s.paragraphs?.some(distinct) || s.bullets?.some(distinct) ||
        (s.table?.headers.length && s.table.rows?.some(row => s.table!.headers.some((_, i) => distinct(String(row[i] ?? ''))))))) {
      if (invalidSections) throw Error('DOCX sectionsJson 不是有效的 JSON 数组，请检查数组结构和尾部多余内容，或改用 content 传完整正文。');
      throw Error('DOCX 缺少有效正文，请补充段落、列表或表格数据后重试。');
    }
    const built = await buildDocxBuffer(params.title, sections);
    buffer = built.buffer;
    previewContent = built.previewText;
  } else {
    finalFileName = `${baseName}.pptx`;
    mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    const deck = parsePptxInput(params.slidesJson, content, params.pptxRequest);
    const built = await buildEditorialDeck(params.title, deck, markdownToSlides(params.title, content || params.title), params.pptxRequest, params.bar);
    buffer = built.buffer;
    previewContent = built.previewText;
  }

  if (params.factSource && params.format !== 'svg') {
    const notes = checkArtifactFacts(params.factSource, params.title + '\n' + previewContent, params.format === 'html', finalFileName);
    if (notes.length) warnings = [...notes, ...(warnings ?? [])];
  }
  const meta: GeneratedArtifact = {
    artifactId,
    traceId: currentTraceId(),
    format: params.format,
    title: params.title,
    fileName: finalFileName,
    sizeBytes: buffer.length,
    previewContent,
    downloadUrl: `/api/artifacts/${artifactId}/download`,
    createdAt: new Date().toISOString(),
    ...(warnings ? { warnings } : {}),
  };

  await traceStage('artifact.register', () => store({ meta, buffer, mimeType }), { artifactId, format: params.format, bytes: buffer.length });

  return meta;
}

const FILE_MIME: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json', '.py': 'text/plain; charset=utf-8', '.ts': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8', '.html': 'text/plain; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** 登记由定稿导出的 Excel（内容见 server/exec/outputs.ts） */
export function registerWorkbook(params: { title: string; buffer: Buffer; preview: string }): GeneratedArtifact {
  const artifactId = crypto.randomUUID();
  const meta: GeneratedArtifact = {
    artifactId, traceId: currentTraceId(), format: 'xlsx', title: params.title, fileName: sanitizeFileBase(params.title) + '.xlsx',
    sizeBytes: params.buffer.length, previewContent: params.preview, downloadUrl: `/api/artifacts/${artifactId}/download`, createdAt: new Date().toISOString(),
  };
  store({ meta, buffer: params.buffer, mimeType: FILE_MIME['.xlsx'] });
  return meta;
}

/**
 * 登记任意产出文件（Pi / 沙箱工作目录回收）。仅提供下载：html/svg 一律按 text/plain 提供，
 * 避免不可信内容在本站源下被当作页面执行；文本类文件附带 ≤20KB 预览。
 */
export function registerFileArtifact(params: { fileName: string; buffer: Buffer; title?: string }): GeneratedArtifact {
  const artifactId = crypto.randomUUID();
  const ext = path.extname(params.fileName).toLowerCase();
  const mimeType = FILE_MIME[ext] || 'application/octet-stream';
  const isText = mimeType.startsWith('text/') || mimeType === 'application/json';
  const meta: GeneratedArtifact = {
    artifactId,
    format: 'file',
    title: params.title || params.fileName,
    fileName: sanitizeDownloadName(params.fileName),
    sizeBytes: params.buffer.length,
    previewContent: isText ? params.buffer.subarray(0, 20 * 1024).toString('utf8') : undefined,
    downloadUrl: `/api/artifacts/${artifactId}/download`,
    createdAt: new Date().toISOString(),
  };
  store({ meta, buffer: params.buffer, mimeType });
  return meta;
}

function sanitizeDownloadName(name: string): string {
  return name.replace(/[\\\r\n"]/g, '_').slice(0, 200) || 'file';
}

export function getStoredArtifact(artifactId: string): StoredArtifact | null {
  return artifactStore.get(artifactId) || null;
}
