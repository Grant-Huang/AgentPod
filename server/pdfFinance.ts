import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import type { FinancialTable } from '../src/shared/types.ts';

export type Cell = { x: number; y: number; width: number; text: string };

/** 括号为会计负数。空栏、破折号和显式零分开保留。 */
export function amount(raw: string) {
  const s = raw.normalize('NFKC').replace(/[\s$¥€£]/g, '');
  if (s.includes(',') && !/^-?\(?\d{1,3}(?:,\d{3})+(?:\.\d+)?\)?$/.test(s)) return null;
  if (!/^(?:-?\d[\d,]*(?:\.\d+)?|\(\d[\d,]*(?:\.\d+)?\))$/.test(s)) return null;
  const n = Number(s.replace(/,/g, '').replace('(', '-').replace(')', ''));
  return Number.isFinite(n) ? n : null;
}

// 同一行按基线归组，以金额右边缘确定列，缺项不向左挤。
export function layoutTables(page: number, cells: Cell[]): FinancialTable[] {
  const lines: Cell[][] = [];
  for (const cell of cells.sort((a,b) => b.y - a.y || a.x - b.x)) {
    const row = lines.at(-1);
    if (!row || Math.abs(row[0].y - cell.y) > 2) lines.push([cell]);
    else row.push(cell);
  }
  const tables: FinancialTable[] = [];
  let header: Cell[] = [];
  let rows: { label: string; values: Cell[] }[] = [];
  const right = (c: Cell) => c.x + c.width;
  function flush() {
    if (!rows.length) return;
    const columns: number[] = [];
    for (const c of rows.flatMap(r => r.values)) {
      if (!columns.some(x => Math.abs(x - right(c)) < 12)) columns.push(right(c));
    }
    columns.sort((a,b) => a-b);
    const labels = columns.map((x, i) => {
      const title = header.filter(c => Math.abs(right(c)-x) < 46 &&
        columns.every(other => Math.abs(right(c)-x) <= Math.abs(right(c)-other)));
      return title.map(c => c.text).join(' ') || '列' + (i + 1);
    });
    if (rows.length > 1 || columns.length > 1 || header.length > 1) {
      tables.push({ page, columns: labels, rows: rows.map(({ label, values }) => ({
        label, cells: columns.map(x => {
          const cell = values.find(c => Math.abs(right(c)-x) < 12);
          return cell ? { raw: cell.text, value: amount(cell.text) } : null;
        }),
      })) });
    }
    rows = [];
  }
  for (const line of lines) {
    const sorted: Cell[] = [];
    for (const cell of line.sort((a,b) => a.x-b.x)) {
      const last = sorted.at(-1);
      if (last && cell.x - right(last) < 8 &&
          (/^[$¥£€(]+$/.test(last.text) || (cell.text === ')' && last.text.includes('(')))) {
        last.width = right(cell) - last.x;
        last.text += cell.text;
      } else sorted.push({ ...cell });
    }
    const first = sorted.findIndex((c,i) => i > 0 && (amount(c.text) !== null || /^[-—–]$/.test(c.text)));
    const yearHeader = first > 0 && sorted.slice(first).every(c => /^(?:19|20)\d\d$/.test(c.text));
    if (first < 1 || yearHeader) {
      flush();
      header = sorted;
      continue;
    }
    const values = sorted.slice(first).filter(c => amount(c.text) !== null || /^[-—–]$/.test(c.text));
    rows.push({ label: sorted.slice(0, first).map(c => c.text).join(' '), values });
  }
  flush();
  return tables;
}

export async function extractTables(pdf: Awaited<ReturnType<typeof getDocumentProxy>>, page: number) {
  const content = await (await pdf.getPage(page)).getTextContent();
  const cells: Cell[] = [];
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    cells.push({ x: item.transform[4], y: item.transform[5], width: item.width, text: item.str.trim() });
  }
  return layoutTables(page, cells);
}

export async function renderOriginal(buffer: Buffer, page: number) {
  const pdf = await getDocumentProxy(Uint8Array.from(buffer), { maxImageSize: 16_777_216 });
  try {
    const png = await renderPageAsImage(pdf, page, {
      width: 1440, maxCanvasPixels: 8_000_000, canvasImport: () => import('@napi-rs/canvas'),
    });
    if (png.length > 6_000_000) throw Error('原页图片过大');
    return Buffer.from(png).toString('base64');
  } finally {
    await pdf.loadingTask.destroy();
  }
}
