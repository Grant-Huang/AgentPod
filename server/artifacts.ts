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
import PptxGenJS from 'pptxgenjs';
import type { GeneratedArtifact } from '../src/shared/types.ts';

interface StoredArtifact {
  meta: GeneratedArtifact;
  buffer: Buffer;
  mimeType: string;
}

const artifactStore = new Map<string, StoredArtifact>();
const MAX_ARTIFACTS = 80;

interface DocxSectionInput {
  heading?: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: {
    headers: string[];
    rows: string[][];
  };
}

interface PptSlideInput {
  title: string;
  subtitle?: string;
  bullets?: string[];
  notes?: string;
  table?: {
    headers: string[];
    rows: string[][];
  };
}

function sanitizeFileBase(name: string): string {
  return (
    name
      .replace(/\.(md|markdown|html|htm|docx|pptx)$/i, '')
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

function markdownToSlides(title: string, md: string): PptSlideInput[] {
  const sections = markdownToDocxSections(md);
  const slides: PptSlideInput[] = [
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
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        })
      );
      previewLines.push(`\n## ${sec.heading}`);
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

async function buildPptxBuffer(
  title: string,
  slides: PptSlideInput[]
): Promise<{ buffer: Buffer; previewText: string }> {
  const PptxCtor =
    (PptxGenJS as unknown as { default?: typeof PptxGenJS }).default || PptxGenJS;
  const pptx = new PptxCtor();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = title;
  pptx.author = 'SheetFlow';

  const previewLines: string[] = [];

  slides.forEach((slideSpec, idx) => {
    const slide = pptx.addSlide();
    const isCover = idx === 0 && (!slideSpec.bullets || slideSpec.bullets.length === 0) && !slideSpec.table;

    if (isCover) {
      slide.background = { color: '0F172A' };
      slide.addShape(pptx.ShapeType.rect, {
        x: 0.7,
        y: 1.5,
        w: 0.12,
        h: 2.8,
        fill: { color: '2563EB' },
      });
      slide.addText(slideSpec.title || title, {
        x: 1.05,
        y: 1.6,
        w: 11.2,
        h: 1.4,
        fontSize: 34,
        bold: true,
        color: 'FFFFFF',
        fontFace: 'Microsoft YaHei',
      });
      if (slideSpec.subtitle) {
        slide.addText(slideSpec.subtitle, {
          x: 1.05,
          y: 3.2,
          w: 10.8,
          h: 0.8,
          fontSize: 16,
          color: 'CBD5E1',
          fontFace: 'Microsoft YaHei',
        });
      }
      previewLines.push(`### 第 ${idx + 1} 页（封面）：${slideSpec.title || title}`);
      if (slideSpec.subtitle) previewLines.push(slideSpec.subtitle);
    } else {
      slide.background = { color: 'FFFFFF' };
      slide.addShape(pptx.ShapeType.rect, {
        x: 0,
        y: 0,
        w: 13.33,
        h: 0.1,
        fill: { color: '2563EB' },
      });

      slide.addText(slideSpec.title || `第 ${idx + 1} 页`, {
        x: 0.7,
        y: 0.45,
        w: 11.8,
        h: 0.65,
        fontSize: 24,
        bold: true,
        color: '0F172A',
        fontFace: 'Microsoft YaHei',
      });

      let contentTop = 1.25;
      if (slideSpec.subtitle) {
        slide.addText(slideSpec.subtitle, {
          x: 0.7,
          y: 1.12,
          w: 11.8,
          h: 0.4,
          fontSize: 13,
          color: '64748B',
          fontFace: 'Microsoft YaHei',
        });
        contentTop = 1.65;
      }

      if (slideSpec.bullets && slideSpec.bullets.length > 0) {
        const textRuns = slideSpec.bullets.map((b) => ({
          text: b,
          options: { bullet: true, breakLine: true, paraSpaceAfter: 10 },
        }));
        slide.addText(textRuns, {
          x: 0.8,
          y: contentTop,
          w: slideSpec.table ? 5.6 : 11.6,
          h: 4.8,
          fontSize: 16,
          color: '1E293B',
          valign: 'top',
          fontFace: 'Microsoft YaHei',
        });
      }

      if (slideSpec.table && slideSpec.table.headers.length > 0) {
        const tableRows = [
          slideSpec.table.headers.map((h) => ({
            text: String(h),
            options: { bold: true, fill: { color: 'F1F5F9' }, color: '0F172A' },
          })),
          ...(slideSpec.table.rows || []).map((r) =>
            slideSpec.table!.headers.map((_h, cIdx) => ({
              text: String(r[cIdx] ?? ''),
              options: { color: '334155' },
            }))
          ),
        ];
        slide.addTable(tableRows, {
          x: slideSpec.bullets && slideSpec.bullets.length > 0 ? 6.6 : 0.7,
          y: contentTop,
          w: slideSpec.bullets && slideSpec.bullets.length > 0 ? 6.0 : 11.8,
          fontSize: 12,
          border: { pt: 0.75, color: 'CBD5E1' },
          fontFace: 'Microsoft YaHei',
        });
      }

      slide.addText(`${idx + 1} / ${slides.length}`, {
        x: 11.8,
        y: 6.95,
        w: 1.0,
        h: 0.3,
        fontSize: 10,
        color: '94A3B8',
        align: 'right',
      });

      if (slideSpec.notes) {
        slide.addNotes(slideSpec.notes);
      }

      previewLines.push(`\n### 第 ${idx + 1} 页：${slideSpec.title}`);
      if (slideSpec.subtitle) previewLines.push(`*${slideSpec.subtitle}*`);
      for (const b of slideSpec.bullets || []) {
        previewLines.push(`- ${b}`);
      }
      if (slideSpec.notes) {
        previewLines.push(`> 备注：${slideSpec.notes}`);
      }
    }
  });

  const arrayBuffer = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  return { buffer: Buffer.from(arrayBuffer), previewText: previewLines.join('\n') };
}

export async function createArtifactFile(params: {
  format: 'markdown' | 'html' | 'docx' | 'pptx';
  title: string;
  fileName?: string;
  content?: string;
  sectionsJson?: string;
  slidesJson?: string;
}): Promise<GeneratedArtifact> {
  const artifactId = crypto.randomUUID();
  const baseName = sanitizeFileBase(params.fileName || params.title);
  const content = (params.content || '').trim();

  let buffer: Buffer;
  let mimeType: string;
  let finalFileName: string;
  let previewContent: string;

  if (params.format === 'markdown') {
    finalFileName = `${baseName}.md`;
    mimeType = 'text/markdown; charset=utf-8';
    previewContent = content || `# ${params.title}\n`;
    buffer = Buffer.from(previewContent, 'utf8');
  } else if (params.format === 'html') {
    finalFileName = `${baseName}.html`;
    mimeType = 'text/html; charset=utf-8';
    const rawHtml =
      content ||
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${params.title}</title></head><body><h1>${params.title}</h1></body></html>`;
    previewContent = rawHtml;
    buffer = Buffer.from(rawHtml, 'utf8');
  } else if (params.format === 'docx') {
    finalFileName = `${baseName}.docx`;
    mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    let sections: DocxSectionInput[] = [];
    if (params.sectionsJson) {
      try {
        const parsed = JSON.parse(params.sectionsJson);
        if (Array.isArray(parsed)) sections = parsed;
      } catch {
        sections = [];
      }
    }
    if (sections.length === 0) {
      sections = markdownToDocxSections(content || params.title);
    }
    const built = await buildDocxBuffer(params.title, sections);
    buffer = built.buffer;
    previewContent = built.previewText;
  } else {
    finalFileName = `${baseName}.pptx`;
    mimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    let slides: PptSlideInput[] = [];
    if (params.slidesJson) {
      try {
        const parsed = JSON.parse(params.slidesJson);
        if (Array.isArray(parsed)) slides = parsed;
      } catch {
        slides = [];
      }
    }
    if (slides.length === 0) {
      slides = markdownToSlides(params.title, content || params.title);
    }
    const built = await buildPptxBuffer(params.title, slides);
    buffer = built.buffer;
    previewContent = built.previewText;
  }

  const meta: GeneratedArtifact = {
    artifactId,
    format: params.format,
    title: params.title,
    fileName: finalFileName,
    sizeBytes: buffer.length,
    previewContent,
    downloadUrl: `/api/artifacts/${artifactId}/download`,
    createdAt: new Date().toISOString(),
  };

  if (artifactStore.size >= MAX_ARTIFACTS) {
    const oldest = artifactStore.keys().next().value;
    if (oldest) artifactStore.delete(oldest);
  }
  artifactStore.set(artifactId, { meta, buffer, mimeType });

  return meta;
}

const FILE_MIME: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json', '.py': 'text/plain; charset=utf-8', '.ts': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8', '.html': 'text/plain; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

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
  if (artifactStore.size >= MAX_ARTIFACTS) {
    const oldest = artifactStore.keys().next().value;
    if (oldest) artifactStore.delete(oldest);
  }
  artifactStore.set(artifactId, { meta, buffer: params.buffer, mimeType });
  return meta;
}

function sanitizeDownloadName(name: string): string {
  return name.replace(/[\\\r\n"]/g, '_').slice(0, 200) || 'file';
}

export function getStoredArtifact(artifactId: string): StoredArtifact | null {
  return artifactStore.get(artifactId) || null;
}
