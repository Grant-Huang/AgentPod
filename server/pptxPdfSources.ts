import { execFile } from 'node:child_process';
import { extractImages, extractTextItems, getDocumentProxy, type StructuredTextItem } from 'unpdf';

export interface PptxPdfPage {
  page: number;
  text: string;
  metrics: Array<{ label: string; value: string }>;
  logos: Array<{ label: string; images: string[] }>;
}

function layoutText(buffer: Buffer, page: number): Promise<string> {
  return new Promise(resolve => {
    const child = execFile('pdftotext', ['-layout', '-f', String(page), '-l', String(page), '-', '-'],
      { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(buffer);
  });
}

function cells(line: string) {
  return line.trim().split(/ {2,}/);
}

function metricsFromLayout(text: string): PptxPdfPage['metrics'] {
  const lines = text.split('\n').filter(line => line.trim());
  for (let i = 0; i + 1 < lines.length; i++) {
    const values = cells(lines[i]);
    if (values.length < 3 || values.length > 6 || !values.every(value =>
      /^[+-]?\d[\d,.]*\s*\+?(?:\s*(?:[%％万亿大项家台件人]|[KMGTP]B))?$/i.test(value))) continue;
    const labels = cells(lines[i + 1]);
    if (labels.length !== values.length || !labels.every(label => /[\p{L}]/u.test(label))) continue;
    return values.map((value, index) => ({ value, label: labels[index] }));
  }
  return [];
}

function headingRuns(items: StructuredTextItem[], width: number) {
  const headings: StructuredTextItem[] = [];
  for (const item of items.filter(item => item.str.trim() && item.fontSize >= width * 0.0075)) {
    const prior = headings.at(-1);
    const gap = prior ? item.x - (prior.x + prior.width) : 0;
    if (prior && Math.abs(item.y - prior.y) < 0.6 && Math.abs(item.fontSize - prior.fontSize) < 0.4
        && gap >= -1 && gap <= item.fontSize * 0.55) {
      prior.str += item.str;
      prior.width = item.x + item.width - prior.x;
    } else headings.push({ ...item });
  }
  return headings.filter(item => item.width < width * 0.17 && item.str.length <= 24 && /[\p{L}]/u.test(item.str));
}

export async function readPptxPdfPages(buffer: Buffer, pages: number[]): Promise<PptxPdfPage[]> {
  const pdf = await getDocumentProxy(Uint8Array.from(buffer), { maxImageSize: 1_000_000 });
  try {
    const result: PptxPdfPage[] = [];
    for (const page of pages) {
      const text = (await layoutText(buffer, page)).trim();
      const metrics = metricsFromLayout(text);
      const { view } = await pdf.getPage(page);
      const width = view[2] - view[0];
      const height = view[3] - view[1];
      const all = await extractImages(pdf, page, { format: 'png' }).catch(() => []);
      const images = all.filter(({ bounds: b, data }) => b.y > view[1] + height * 0.1 &&
        b.y < view[1] + height * 0.9 && b.width <= width * 0.16 && b.height <= height * 0.12 &&
        b.width >= 5 && b.height >= 4 && data.byteLength < 140_000).slice(0, 50);
      const logos: PptxPdfPage['logos'] = [];
      if (images.length >= 8) {
        const { items } = await extractTextItems(pdf, { pages: [page] });
        const left = Math.min(...images.map(image => image.bounds.x));
        const headings = headingRuns(items[0] ?? [], width).filter(item => item.x >= left - width * 0.04);
        const anchors = headings.filter(item => headings.filter(other =>
          Math.abs(other.x - item.x) < width * 0.003 && Math.abs(other.fontSize - item.fontSize) < 0.35).length >= 3);
        const groups = new Map<StructuredTextItem, typeof images>();
        for (const image of images) {
          const { x, y, height: h } = image.bounds;
          const candidates = anchors.filter(item => item.x <= x + width * 0.023 &&
            item.y - y - h > height * 0.004 && item.y - y - h < height * 0.075);
          candidates.sort((a, b) => a.y - b.y || b.x - a.x);
          const anchor = candidates[0];
          if (!anchor) continue;
          const group = groups.get(anchor) ?? [];
          group.push(image);
          groups.set(anchor, group);
        }
        if (groups.size >= 3 && groups.size <= 10 && [...groups.values()].reduce((n, group) => n + group.length, 0) >= 8) {
          for (const [anchor, group] of [...groups].sort(([a], [b]) => b.y - a.y || a.x - b.x)) {
            logos.push({
              label: anchor.str.replace(/[\u2E80-\u2FDF]/g, char => char.normalize('NFKC')).trim(),
              images: group.sort((a, b) => a.bounds.x - b.bounds.x).slice(0, 5)
                .map(image => `data:image/png;base64,${Buffer.from(image.data).toString('base64')}`),
            });
          }
        }
      }
      result.push({ page, text: text.replace(/\f/g, ''), metrics, logos });
    }
    return result;
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}
