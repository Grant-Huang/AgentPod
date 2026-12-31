/**
 * 对照表逐格修补：核对后只有少数格子不对时，只请模型改那几格，其余内容由代码原样保留。
 *
 * 以前一格不对只能删掉所在的行或列，删完撑不起表就整张作废（实测：一章因为一格填错而没有图）。
 * 改过的格子要重新交原句，由代码比对，再单独核对一次；仍不对的才删行列。
 */
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { figureTalk, parseChapterFigure, placeHedge } from './chapterFigure.ts';
import { figureClaims, lostHedge, type Claim } from './figureEvidence.ts';
import { cellProblem, quotedAs, quotesOf } from './figureQuotes.ts';
import { danglingCell, tidyCell } from './figureRepair.ts';
import { normalizeQuote } from './sourceFidelity.ts';

type Table = Extract<FigureSpec, { type: 'compare' }>;
/** 要改的一格和原因 */
export type CellFault = { claim: Claim; why: string };
export const cellName = (spec: Table, claim: Claim): string => '「' + spec.rows[claim.at[1]]?.title + '」×「' + spec.columns[claim.at[2]] + '」';

/** 只改点名的几格；同一行的其他格子和本章全文一并给出，免得改对一格又和同一行对不上 */
export const cellRequest = (spec: Table, faults: CellFault[], paragraphs: string[], takeaway: string): string =>
  '这张对照表只有下面几格不对，只改这几格，别的格子不动。返回单个 JSON 对象 {"cells":[{"id":1,"text":"这一格的新内容","sources":["正文原句"]}]}，每个编号都要答。\n' +
  'text 写这一行、这一列的对象在正文里的情况，和同一行其他格子说同一件事，长短相近，单独读也完整：不写半句话，不以“这”“它”“又”开头；正文写“可能”“理论上”的要保留。只写正文写明的，不补充新事实，不写“正文”“本章”这类谈稿子的话。' +
  'sources 逐字抄写着这一格内容的正文原句，每句一条，最多 4 句，都要是说这一格的。正文确实没说这一格的，text 和 sources 留空。\n要改的格子\n' +
  faults.map(({ claim, why }, i) => (i + 1) + '. ' + cellName(spec, claim) + '，现在写的是「' + claim.value + '」。问题：' + why + '。同一行其他格子：' +
    spec.columns.flatMap((c, k) => (k === claim.at[2] ? [] : ['「' + c + '」' + spec.rows[claim.at[1]].cells[k]])).join('；')).join('\n') +
  '\n整张表\n' + JSON.stringify(spec) + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;

/** 把模型给的新内容逐格放回去：每格先由代码把关，不过关的留在 left，不影响别的格子 */
export function applyCells(spec: Table, faults: CellFault[], data: any, paragraphs: string[], takeaway: string): { spec: Table; done: { fault: CellFault; text: string; quotes: string[] }[]; left: CellFault[] } {
  if (!Array.isArray(data?.cells)) throw Error('缺少 cells');
  const own = [...paragraphs, takeaway];
  const chapter = own.join('\n');
  const names = [...spec.columns, ...spec.rows.map((r) => r.title)];
  const done: { fault: CellFault; text: string; quotes: string[] }[] = [];
  const left: CellFault[] = [];
  let next = spec;
  faults.forEach((fault, i) => {
    const [, r, c] = fault.claim.at;
    const answer = data.cells.find((x: any) => Number(x?.id) === i + 1);
    const quotes = quotesOf(answer?.sources);
    let text = tidyCell(typeof answer?.text === 'string' ? answer.text.trim() : '');
    const lost = text && lostHedge(text, quotes.join('……'), own);
    if (lost) text = placeHedge(text, lost.word, [lost.clause]) || text;
    const fail = (why: string) => { left.push({ claim: fault.claim, why: why + (text ? '；改的是「' + text + '」' + quotedAs(quotes) : '') }); };
    if (!text) return fail('正文没说这一格');
    if (normalizeQuote(text) === normalizeQuote(fault.claim.value)) return fail('没有改动');
    if (danglingCell(text)) return fail('改后仍是半句话或指代不清');
    if (lostHedge(text, quotes.join('……'), own)) return fail('改后仍漏了限定');
    const wrong = cellProblem(text, quotes, spec.rows[r].title, spec.columns[c], names, own);
    if (wrong) return fail(wrong);
    const tried = { ...next, rows: next.rows.map((x, k) => (k === r ? { ...x, cells: x.cells.map((y, n) => (n === c ? text : y)) } : x)) };
    const talk = figureTalk(tried, chapter);
    if (talk) return fail(talk);
    // 字数、数字等仍按画图时的规则查
    try { next = parseChapterFigure(tried, chapter) as Table; } catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
    done.push({ fault, text, quotes });
  });
  return { spec: next, done, left };
}

/** 改过的格子对应的核对编号 */
export const claimsAt = (spec: Table, done: { fault: CellFault }[]): Claim[] =>
  figureClaims([spec]).filter((x) => done.some(({ fault }) => String(fault.claim.at) === String(x.at)));
/** 核对改过的格子时只给有关的段落 */
export const paragraphsFor = (quotes: string[], paragraphs: string[]): string[] =>
  paragraphs.filter((p) => quotes.some((q) => normalizeQuote(p).includes(normalizeQuote(q))));
