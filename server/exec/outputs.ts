/**
 * 输出层：把同一份定稿转成演示文稿和 Excel。html、Markdown、Word 直接共用正文（chapterWriter 的 renderChapters）。
 *
 * 两种格式都不重新创作：演示文稿按页重组定稿，页上文字可由模型压缩，但数字必须在本章定稿里找得到，压缩失败就用正文原句；
 * Excel 只写结构化的数据（取材时的原始行列、正文里的表格）和要点、来源清单，不从叙述文字里推数。
 */
import ExcelJS from 'exceljs';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { citationIndex, stripCitations } from './citations.ts';

/** 定稿里输出层用到的部分 */
export interface FinalDraft {
  title: string;
  outline: { heading: string; cards: number[] }[];
  sections: { paragraphs: string[]; flow: string[]; takeaway: string; slides?: SlidePage[] }[];
  cards: { id: number; doc: number; line: number; claim: string; quote: string; caveat: string }[];
}
export interface SlidePage { title: string; points: string[] }

const inline = (s: string) => stripCitations(s).replace(/\*\*|`/g, '').trim();
/** 再去掉行首的标题、引用和列表标记；“91.63%”“-5”是数值，不是标记 */
const strip = (s: string) => inline(s).replace(/^(?:#{1,6}|>|[-*+](?!\d)|\d+(?:\.(?!\d)|[)、]))\s*/, '').trim();
const NUMBERS = /\d+(?:[.,]\d+)*%?/g;
const FENCE = /^\s*(`{2,}|~{3,})/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** 单元格里没有列表和引用，开头的“-、+、>、数字.”都属于数值本身 */
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(inline);

/** 正文段落里的 Markdown 表格；代码块里的不算 */
export function draftTables(paragraphs: string[]): { headers: string[]; rows: string[][] }[] {
  const lines = paragraphs.join('\n\n').split('\n');
  const out: { headers: string[]; rows: string[][] }[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) { fenced = !fenced; continue; }
    if (fenced || !lines[i].includes('|') || !TABLE_RULE.test(lines[i + 1] ?? '') || !lines[i + 1].includes('|')) continue;
    const headers = cells(lines[i]);
    const rows: string[][] = [];
    for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(headers.map((_, k) => cells(lines[i])[k] ?? ''));
    i--;
    if (rows.length) out.push({ headers, rows });
  }
  return out;
}

// ───────────── 演示文稿 ─────────────

export const SLIDE_TOKENS = 1500;
export const slideRequest = (n: number, heading: string, chapter: string) =>
  '把第 ' + n + ' 章「' + heading + '」的定稿压缩成演示页，只返回单个 JSON 对象：{"pages":[{"title":"","points":[""]}]}。\n' +
  '1 到 3 页。每页 title 是一句完整判断，不超过 24 字；points 3 到 5 条，每条不超过 40 字，读者只看这一条也能懂。' +
  '只用本章定稿里的内容和数字，保留限定条件（范围、时间、可能、仅见于某来源等），不补充新事实，不写引用编号。\n本章定稿\n' + chapter;

/** 校验压缩后的页面：带有定稿里没有的数字的句子直接去掉 */
export function parseSlidePages(data: unknown, chapter: string): SlidePage[] {
  const known = new Set(chapter.match(NUMBERS) ?? []);
  const honest = (s: string) => (s.match(NUMBERS) ?? []).every((x) => known.has(x));
  const clean = (v: unknown, max: number) => {
    const s = typeof v === 'string' ? strip(v) : '';
    // 过长的不截断：截掉后半句可能丢掉限定条件
    return s && s.length <= max && honest(s) ? s : '';
  };
  const raw = (data as { pages?: unknown } | null)?.pages;
  const pages = (Array.isArray(raw) ? raw : []).slice(0, 3).flatMap((p) => {
    const points = (Array.isArray(p?.points) ? p.points : []).map((x: unknown) => clean(x, 80)).filter(Boolean).slice(0, 6) as string[];
    return points.length ? [{ title: clean(p.title, 48), points }] : [];
  });
  if (!pages.length) throw Error('没有可用的演示页，或页面里的数字在定稿中找不到');
  return pages;
}

/** 不靠模型的兜底：取各段第一句原文，太长的跳过 */
function plainPages(paragraphs: string[]): SlidePage[] {
  const points = paragraphs.flatMap((p) => {
    if (/^\s*(?:\||`{2,}|~{3,}|#)/.test(p)) return [];
    const first = /^[^。！？\n]+[。！？]?/.exec(strip(p))?.[0] ?? '';
    return first && first.length <= 90 ? [first] : [];
  });
  return points.length ? [{ title: '', points: points.slice(0, 6) }] : [];
}

/** 交给 editorialDeck 的一页，字段见那里的 normalize */
type Page = { title: string; layout: string } & Record<string, unknown>;

/** 一页最多放几列；再多字就小到看不清 */
const MAX_COLUMNS = 7;

export function buildSlides(d: FinalDraft, docs: UploadedDocumentContext[], thesis = ''): { slides: Page[]; notes: string[]; plain: number[] } {
  const cites = citationIndex(docs);
  const slides: Page[] = [{ layout: 'cover', title: d.title, subtitle: thesis }];
  const notes: string[] = [];
  const plain: number[] = [];
  for (let i = 0; i < d.outline.length; i += 10)
    slides.push({ layout: 'content', title: i ? '目录（续）' : '目录', bullets: d.outline.slice(i, i + 10).map((c, k) => i + k + 1 + '. ' + c.heading) });
  d.sections.forEach((s, i) => {
    const { heading } = d.outline[i];
    const used = new Set<string>();
    const show = (x: string) => cites.renumber(x, (k) => { used.add('[' + k + ']'); return '[' + k + ']'; });
    // 完整正文放进备注：页上只有要点，讲的时候仍能看到原文和引用编号
    const full = [...s.paragraphs, s.takeaway && '结论：' + s.takeaway].filter(Boolean).map((x) => show(x)).join('\n\n');
    const quote = used.size ? '本章来源：' + [...used].join('') + '，见末页' : '';
    if (!s.slides) plain.push(i + 1);
    const pages = s.slides ?? plainPages(s.paragraphs);
    const takeaway = strip(s.takeaway);
    // 结论太长时放不进大字位置，改作第一条要点
    const big = takeaway.length <= 70 ? takeaway : '';
    if (!pages.length) pages.push({ title: '', points: [] });
    pages.forEach((p, k) => {
      const first = !k;
      const points = first && takeaway && !big ? [takeaway, ...p.points] : p.points;
      slides.push({
        layout: first && big ? 'viewpoint' : 'content',
        title: first ? heading : p.title || heading + '（续）', subtitle: first ? (p.title === heading ? '' : p.title) : heading,
        ...(first && big ? { statement: big } : {}), bullets: points, quote, notes: first ? full : '',
      });
    });
    const steps = s.flow.map(strip).filter(Boolean);
    if (steps.length > 1 && steps.length <= 7) slides.push({ layout: 'flow', title: heading + '：关键环节', items: steps.map((label) => ({ label })), quote });
    draftTables(s.paragraphs).forEach((t, k) => {
      if (t.headers.length > MAX_COLUMNS) { notes.push('第 ' + (i + 1) + ' 章有一张 ' + t.headers.length + ' 列的表太宽，没有放进 PPT'); return; }
      slides.push({ layout: 'table', title: heading + '：数据表' + (k ? ' ' + (k + 1) : ''), table: t, quote });
    });
  });
  const cited = cites.list();
  for (let i = 0; i < cited.length; i += 8)
    slides.push({ layout: 'content', title: i ? '参考来源（续）' : '参考来源', bullets: cited.slice(i, i + 8).map((doc, k) => '[' + (i + k + 1) + '] ' + sourceLine(doc)) });
  return { slides, notes, plain };
}
const sourceLine = (d: UploadedDocumentContext) => d.fileName + (d.web ? '，' + (d.web.domain ?? d.web.url) + (d.web.publishedDate ? '，发布 ' + d.web.publishedDate : '') : '');

// ───────────── Excel ─────────────

/** 工作表名不能含这些字符、不能超过 31 个字、不能重名 */
function sheetName(wanted: string, used: Set<string>): string {
  const base = wanted.replace(/[\\/?*[\]:：]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim() || '数据';
  let name = base.slice(0, 31);
  for (let n = 2; used.has(name.toLowerCase()); n++) name = base.slice(0, 31 - String(n).length - 1) + '_' + n;
  used.add(name.toLowerCase());
  return name;
}

/** 正文表格里的纯数字转成数值；带单位、百分号、前导零或位数过多的编号照原样留作文字 */
const numeric = (s: string) => (/^-?(?:0|[1-9]\d{0,14}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/.test(s) && s.replace(/\D/g, '').length <= 15 ? Number(s.replaceAll(',', '')) : s);
// 单元格最多 32767 个字符；控制字符会让文件打不开
const cellText = (v: string) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 32_000);

export async function buildWorkbook(d: FinalDraft, docs: UploadedDocumentContext[], cited: UploadedDocumentContext[]): Promise<{ buffer: Buffer; preview: string; tables: number }> {
  const book = new ExcelJS.Workbook();
  book.creator = 'AgentPod';
  const used = new Set<string>();
  const index: [string, string, string, string][] = [];
  // 说明页放最前，内容要等其他表建好才知道
  const about = book.addWorksheet(sheetName('说明', used));
  const sheet = (name: string, headers: string[], rows: (string | number | null)[][]) => {
    const ws = book.addWorksheet(sheetName(name, used), { views: [{ state: 'frozen', ySplit: 1 }] });
    // 只写值，不写公式：以 = 开头的内容也只是文字，打开时不会执行
    const value = (v: string | number | null) => (typeof v === 'string' ? cellText(v) : v);
    ws.addRow(headers.map(value));
    rows.forEach((r) => ws.addRow(r.map(value)));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCF2EC' } };
    if (headers.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
    headers.forEach((h, i) => {
      // 汉字约占两个字符宽
      const width = (v: unknown) => [...String(v ?? '')].reduce((n, c) => n + (c > '\u00ff' ? 2 : 1), 0);
      const column = ws.getColumn(i + 1);
      column.width = Math.min(60, Math.max(8, width(h) + 4, ...rows.slice(0, 100).map((r) => width(r[i]) + 2)));
      column.alignment = { vertical: 'top', wrapText: true };
    });
    return ws.name;
  };
  let tables = 0;
  for (const doc of docs) for (const t of doc.data?.tables ?? []) {
    tables++;
    index.push([sheet(t.name, t.columns, t.rows), '取材数据，' + t.rows.length + ' 行', doc.data!.about, t.cut ?? '']);
  }
  d.sections.forEach((s, i) => draftTables(s.paragraphs).forEach((t, k) => {
    tables++;
    index.push([sheet('第' + (i + 1) + '章 表' + (k + 1), t.headers, t.rows.map((r) => r.map(numeric))), '正文表格，' + t.rows.length + ' 行', '第 ' + (i + 1) + ' 章「' + d.outline[i].heading + '」', '']);
  }));
  const points = d.outline.flatMap((c, i) => c.cards.flatMap((id) => {
    const card = d.cards.find((x) => x.id === id);
    return card ? [[i + 1, c.heading, card.claim, card.quote, card.caveat, docs[card.doc - 1]?.fileName ?? '', card.line]] : [];
  }));
  if (points.length) index.push([sheet('要点', ['章', '章节', '要点', '原文引文', '限定', '出处', '行号'], points), '写作时使用的要点，' + points.length + ' 条', '从素材原文提取', '']);
  index.push([sheet('章节结论', ['章', '章节', '结论'], d.outline.map((c, i) => [i + 1, c.heading, strip(d.sections[i].takeaway)])), '各章结论', '定稿正文', '']);
  if (cited.length) index.push([sheet('来源', ['编号', '名称', '网址', '说明', '获取时间'], cited.map((x, i) => [i + 1, x.fileName, x.web?.url ?? '',
    x.web ? (x.web.publishedDate ? '发布 ' + x.web.publishedDate : '发布时间未知') : x.data?.about ?? (x.userStated ? '用户在提问里说明的情况，未核对' : '上传的附件'), x.uploadedAt])), '编号与文稿引用一致', '', '']);
  about.addRow([cellText(d.title)]).font = { bold: true, size: 14 };
  about.addRow([tables ? '数据表照取材结果和正文表格导出，未换算、未补数。' : '本次没有取得结构化数据，正文里也没有表格，因此只列要点、结论和来源。']);
  about.addRow([]);
  about.addRow(['工作表', '内容', '出处、时间与范围', '限制']).font = { bold: true };
  index.forEach((r) => about.addRow(r.map(cellText)));
  [24, 30, 70, 40].forEach((width, i) => { about.getColumn(i + 1).width = width; });
  about.eachRow((r, n) => { if (n > 3) r.alignment = { vertical: 'top', wrapText: true }; });
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  const preview = '# ' + d.title + '\n\n| 工作表 | 内容 | 出处、时间与范围 | 限制 |\n| --- | --- | --- | --- |\n' + index.map((r) => '| ' + r.map(cell).join(' | ') + ' |').join('\n');
  return { buffer: Buffer.from(await book.xlsx.writeBuffer()), preview, tables };
}

/** 与文稿相同的引用编号：按正文和结论首次出现的顺序 */
export function citedDocs(d: FinalDraft, docs: UploadedDocumentContext[]): UploadedDocumentContext[] {
  const cites = citationIndex(docs);
  for (const s of d.sections) for (const x of [...s.paragraphs, s.takeaway]) cites.renumber(x, () => '');
  return cites.list();
}
