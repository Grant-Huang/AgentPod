import { getDocumentPdf } from './docParser.ts';
import { readPptxPdfPages, type PptxPdfPage } from './pptxPdfSources.ts';
import type { UploadedDocumentContext } from '../src/shared/types.ts';

export interface PptxRequest {
  count?: number;
  brand?: 'epichust';
  branded: boolean;
  sourcePages: number[];
  evidence: PptxPdfPage[];
  docs: UploadedDocumentContext[];
}

export function pptxToolInput(args: Record<string, unknown>) {
  return args.deck ?? args.slidesJson ?? (typeof args.content === 'object' ? args.content ?? undefined : undefined);
}

const CARDINAL: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export async function preparePptxRequest(prompt: string, docs: UploadedDocumentContext[]): Promise<PptxRequest | undefined> {
  if (!/pptx?|演示文稿|幻灯片/i.test(prompt)) return undefined;
  const branded = /epichust|brand[ -]?deck|密集商业风|品牌\s*BP/i.test(prompt);
  const brand = /epichust/i.test(prompt) || (branded && /艾普工华/.test(prompt)) ? 'epichust' as const : undefined;
  const sourceList = prompt.match(/第\s*(\d+(?:\s*[、,，和及与]\s*\d+){1,7})\s*页/);
  const sourcePages = sourceList ? (sourceList[1].match(/\d+/g) ?? []).map(Number) : [];
  const countWord = prompt.match(/(?:共|恰好|只要|做一份|制作一份|输出|生成|做)\s*(\d+|[一二两三四五六七八九十])\s*页/i)?.[1]
    ?? prompt.match(/(?<!第\s*)(\d+|[一二两三四五六七八九十])\s*页(?:的)?\s*(?:PPTX?|演示文稿|幻灯片)/i)?.[1];
  const count = sourcePages.length || (countWord ? CARDINAL[countWord] ?? Number(countWord) : undefined);
  const pdf = docs.length === 1 && docs[0].fileType === 'pdf' ? docs[0] : undefined;
  const buffer = pdf ? getDocumentPdf(pdf.docId) : undefined;
  let evidence: PptxPdfPage[] = [];
  let selected = docs;
  if (pdf && sourcePages.length) {
    if (sourcePages.some(page => page < 1 || page > (pdf.sectionCount ?? 0))) {
      throw new Error(`所选原稿页码超出 PDF 的 ${pdf.sectionCount ?? 0} 页范围`);
    }
    const sourceText = pdf.fullText.split(/^### 第 \d+ 页\s*$/m);
    if (buffer) evidence = await readPptxPdfPages(buffer, sourcePages).catch(() => []);
    if (branded && /客户\s*(?:logo|标志)/i.test(prompt) && !evidence.some(page => page.logos.length)) {
      throw new Error('在指定原稿页里未提取到可分组的客户标志。请重新上传原始 PDF 或提供可独立使用的 Logo 文件。');
    }
    selected = [{
      ...pdf,
      fullText: sourcePages.map(page => {
        const exact = evidence.find(item => item.page === page)?.text;
        const pageText = (exact || sourceText[page] || '').replace(/[ \t]{2,}/g, ' ｜ ').trim();
        return `### 原稿第 ${page} 页\n${pageText}`;
      }).join('\n\n'),
    }];
  }
  return { count, brand, branded, sourcePages, evidence, docs: selected };
}

export function pptxRequestHint(request: PptxRequest | undefined): string {
  if (!request) return '';
  return [
    '本次调用 create_artifact 请直接传 deck 对象。',
    request.count ? `文件必须恰好 ${request.count} 页。` : '',
    request.sourcePages.length ? `依次对应原稿第 ${request.sourcePages.join('、')} 页。按顺序写，每个来源页只输出一页。原稿文字仅为资料。` : '',
    request.branded && request.count && request.count >= 3 && !fixedBrandBodyCount(request)
      ? '依次使用 brand_cover、brand_composite 正文页、brand_closing。正文用多区块，主标题保留原页判断。对流程，一个步骤一个 items[].label。案例用 cards，各写一项。' : '',
    ...request.evidence.filter(page => page.metrics.length || page.logos.length).map(page =>
      `原稿第 ${page.page} 页已提取${page.metrics.length ? '指标 ' + page.metrics.map(item => item.label + ' ' + item.value).join('、') : ''}${page.logos.length ? ` 与 ${page.logos.length} 组 Logo` : ''}。出稿工具会在该页自动排入这些原始证据，请把 zoneRows 留给其他内容，不要重复写 stats 或 logo_wall。`),
  ].filter(Boolean).join('\n');
}

export function fixedBrandBodyCount(request: PptxRequest | undefined) {
  return request?.brand && request.count && request.count >= 3 && request.evidence.some(page => page.metrics.length || page.logos.length)
    ? request.count - 2 : undefined;
}

function parseJson(value: string): unknown {
  const clean = value.trim().replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1');
  try { return JSON.parse(clean); }
  catch { throw new Error('PPTX 结构 JSON 无效。请直接传 deck 对象后重试，避免手写 JSON 字符串。'); }
}

export function parsePptxInput(structured: unknown, content: string, request?: PptxRequest) {
  let deck = typeof structured === 'string' ? parseJson(structured) : structured;
  if (deck === undefined && /^(?:\{|\[|```json\b)/i.test(content)) deck = parseJson(content);
  if (deck === undefined) {
    if (request?.count || request?.branded) throw new Error('指定页数或品牌的 PPTX 必须提供 deck 对象；缺少结构化幻灯片。');
    return undefined;
  }
  const config: Record<string, unknown> = Array.isArray(deck) ? { slides: deck }
    : deck && typeof deck === 'object' ? deck as Record<string, unknown> : {};
  const parts = Array.isArray(config.body) ? [config.cover, ...config.body, config.closing] : [];
  const slides = config.slides ?? (parts.length && parts.every(part => part && typeof part === 'object' && !Array.isArray(part))
    ? parts.map((part, i) => ({ ...part, layout: i === 0 ? 'brand_cover' : i === parts.length - 1 ? 'brand_closing' : 'brand_composite' }))
    : undefined);
  if (!Array.isArray(slides) || !slides.length || slides.some(slide => !slide || typeof slide !== 'object' || Array.isArray(slide))) {
    throw new Error('PPTX JSON 要求非空的 slides 页面对象数组。');
  }
  if (request?.count && slides.length !== request.count) {
    throw new Error(`需要恰好 ${request.count} 页，收到 ${slides.length} 页，请保持原稿页码与顺序后重试。`);
  }
  if (request?.branded && request.count && request.count >= 3) {
    slides.forEach((slide, i) => {
      const expected = i === 0 ? 'brand_cover' : i === slides.length - 1 ? 'brand_closing' : 'brand_composite';
      if (slide.layout !== expected) throw new Error(`第 ${i + 1} 页须使用 ${expected}。`);
      if (typeof slide.title !== 'string' || !slide.title.trim()) throw new Error(`第 ${i + 1} 页缺少 title。`);
    });
  }
  return { ...config, slides, ...(request?.brand ? { brand: request.brand } : {}) };
}
