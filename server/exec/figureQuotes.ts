/**
 * 画图时逐处交原句：关系图的每条连线、对照表的每一格，都要附上正文原句，由代码在收图之前比对。
 *
 * 只靠画完之后请模型核对不稳定（实测：同一格这次判为没有依据，下次又放行）。
 * 代码只比对字面：原句在不在正文里、有没有提到连线两端、和格子的用词对不对得上；意思仍由后面的核对判断。
 */
import { figureType, type FigureSpec, type FigureType } from '../../src/shared/figureLayout.ts';
import { inChapter, UNSAID } from './figureEvidence.ts';
import { dropEchoes, dropHoles } from './figureRepair.ts';
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

/** 先后、连线没有依据时，重画要换成对照表 */
export const USE_COMPARE = '这次用 compare 逐项对照正文写明的内容，不要再画关系图、阶段图或循环图';
/** 原句对不上：同一章里别的图不受影响 */
export class QuoteError extends Error {}

/** 正文写明结果回到前面的说法 */
export const RETURNS = /回到|返回|回流|反馈|循环|闭环|反复|周而复始|下一轮|新一轮|再次|重新|迭代|又(?:从|会|进入|开始)/;

/** 只列允许的图型时，说明怎样附原句 */
export const quoteGuide = (types: FigureType[]) => '只能用上面列出的图型，别的不收。\n' +
  '每一处都要附正文原句，由代码核对，对不上的不收：compare 每行加 "sources"，与 cells 一一对应，逐字抄写着这一格内容的那句正文；一格概括了几句的，这一项写成数组，每句一条，最多 4 句，都要是说这一格的；格子尽量用原句里的词，正文没说的格子 sources 留空；原句说的必须是这一行、这一列的对象，格子里的数字要在原句里；每一行每一列都要有行名、列名以外的内容，有一格正文没说的维度就不要放；同一行各格说同一件事，每格单独读也完整，不写半句话，不以“这”“它”“又”开头，不把行名、列名换个说法再说一遍；副标题点到的维度都要在表里；' +
  (types.includes('relation') ? 'relation 每条 edges 加 "source"，逐字抄写明这个关系的那句正文，句子里要同时提到起点和终点，label 用句子里的词；每个节点都要有连线，要么每条线都写 label，要么都不写。抄不出原句的连线，说明不该画 relation。' : '') + '原句不改写、不概括，太长的只抄相关的一句。\n';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** 文字里有多少个字出现在原句里；缩写后相邻的字会变，所以不只看连着的两个字 */
const charsIn = (text: string, quote: string) => {
  const own = [...new Set(normalizeQuote(text))];
  return own.length ? own.filter((c) => quote.includes(c)).length / own.length : 0;
};
const about = (text: string, quote: string) => sharedIn(text, quote) >= 0.34 || charsIn(text, normalizeQuote(quote)) >= 0.7;

/** 句子点了别的行名或列名，却没提这一格自己的行和列：说的是别的对象。提到其中一个就算，维度名常常不写在句子里 */
function otherObject(quote: string, row: string, column: string, names: string[]): boolean {
  const text = normalizeQuote(quote);
  // 用代词指前文对象的，字面上看不出说的是谁，交给后面的核对
  if (/它|后者|前者|另一|其他|其余|两者/.test(quote)) return false;
  if ([row, column].some((x) => text.includes(normalizeQuote(x)) || sharedIn(x, quote) > 0.5)) return false;
  return names.map(normalizeQuote).some((x) => x.length >= 2 && ![row, column].some((y) => normalizeQuote(y).includes(x)) && text.includes(x));
}
const digitsMissing = (cell: string, quote: string) => (cell.match(/\d+(?:\.\d+)?/g) ?? []).some((x) => !(quote.match(/\d+(?:\.\d+)?/g) as string[] | null)?.includes(x));

/** 一格最多交几句原句；再多，凑字就容易了 */
const MAX_QUOTES = 4;
/** 一格的原句拆成一句一条：可以是数组，也可以是用句号或省略号连着写的一串 */
export const quotesOf = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map(str).flatMap((x) => x.split(/[。！？；\n]|…+|\.{3,}/)).map((x) => x.trim()).filter((x) => normalizeQuote(x));
/** 这一格的原句。行列可能对调过，名称列也可能被去掉，所以按名称找 */
function sourceOf(raw: any, row: string, column: string): string[] {
  const names: string[] = (Array.isArray(raw?.columns) ? raw.columns : []).map(str);
  for (const [r, c] of [[row, column], [column, row]]) {
    const line = (Array.isArray(raw?.rows) ? raw.rows : []).find((x: any) => str(x?.title) === r);
    const at = names.indexOf(c);
    if (line && at >= 0 && Array.isArray(line.sources)) return quotesOf(line.sources[at + line.sources.length - names.length]);
  }
  return [];
}
/** 一格的原句有什么问题；没有问题时为空。几句原句都要在正文里、都不是说别的对象，合起来和格子比对 */
export function cellProblem(cell: string, quotes: string[], row: string, column: string, names: string[], paragraphs: string[]): string {
  if (!quotes.length) return '没有抄原句';
  if (quotes.length > MAX_QUOTES) return '原句超过 ' + MAX_QUOTES + ' 句';
  // 太短的半句单独看不出出处，连同别的句子一起要求
  const lost = quotes.find((x) => !(inChapter(x, paragraphs) || (quotes.some((y) => normalizeQuote(y).length >= 6) && paragraphs.some((p) => normalizeQuote(p).includes(normalizeQuote(x))))));
  if (lost) return '正文里没有「' + lost.slice(0, 20) + '」';
  const other = quotes.find((x) => otherObject(x, row, column, names));
  if (other) return '「' + other.slice(0, 20) + '」说的是别的对象';
  const all = quotes.join('。');
  if (digitsMissing(cell, all)) return '数字不在原句里';
  return normalizeQuote(cell).length < 2 || about(cell, all) ? '' : '和原句的用词对不上';
}

/** 比对原句。对照表对不上的格子去掉所在的行或列；关系图有一条连线不过就不收 */
export function checkQuotes(spec: FigureSpec, raw: any, paragraphs: string[]): FigureSpec {
  if ('rows' in spec) {
    const sentences = paragraphs.flatMap((x) => x.split(/[。！？；\n]/)).filter(Boolean);
    const names = [...spec.columns, ...spec.rows.map((r) => r.title)];
    const bad = spec.rows.map((r) => r.cells.map((cell, i) => {
      if (cell === UNSAID) return '';
      const why = cellProblem(cell, sourceOf(raw, r.title, spec.columns[i]), r.title, spec.columns[i], names, paragraphs);
      // 原句说的是别的对象、数字对不上的，不再找别的句子替它说话
      if (!why || /别的对象|数字/.test(why)) return why;
      // 原句漏抄或抄错，但正文里确实有一句几乎就是这一格的，也算
      return sentences.some((x) => sharedIn(cell, x) >= 0.7 && !digitsMissing(cell, x) && !otherObject(x, r.title, spec.columns[i], names)) ? '' : why;
    }));
    if (!bad.some((r) => r.some(Boolean))) return spec;
    const next = dropHoles(spec, (r, c) => bad[r][c] !== '');
    if (next) return next;
    throw new QuoteError('这几格的原句对不上，去掉后又撑不起一张表：' + bad.flatMap((r, i) => r.flatMap((x, k) => (x ? ['「' + spec.rows[i].title + '」×「' + spec.columns[k] + '」' + spec.rows[i].cells[k] + '（' + x + '）'] : []))).slice(0, 6).join('；') + '。补上这几格的原句；正文确实没说的，换一个逐项都说到的维度');
  }
  if (!('edges' in spec)) return spec;
  const nodes = spec.zones.flatMap((z) => z.nodes.map((n) => ({ ...n, zone: z.id })));
  const fail = (why: string) => new QuoteError(why + '。' + USE_COMPARE);
  const alone = nodes.find((n) => !spec.edges.some((e) => [n.id, n.zone].some((id) => e.from === id || e.to === id)));
  if (alone) throw fail('「' + alone.title + '」没有任何连线');
  /** 连到分区的，提到分区名或里面任何一个节点都算 */
  const names = (id: string) => { const zone = spec.zones.find((z) => z.id === id); return zone ? [zone.title, ...zone.nodes.map((n) => n.title)] : nodes.filter((n) => n.id === id).map((n) => n.title); };
  const some = spec.edges.some((e) => e.label);
  for (const e of spec.edges) {
    const line = '连线「' + names(e.from)[0] + '」→「' + names(e.to)[0] + '」';
    const quote = str((Array.isArray(raw?.edges) ? raw.edges : []).find((x: any) => str(x?.from) === e.from && str(x?.to) === e.to)?.source);
    if (!quote || !inChapter(quote, paragraphs)) throw fail(line + '没有抄出正文原句');
    if (![e.from, e.to].every((id) => names(id).some((x) => x && sharedIn(x, quote) > 0.5))) throw fail(line + '的原句没有同时提到两端');
    if (e.kind === 'feedback' && !RETURNS.test(quote)) throw fail(line + '画成了反馈，原句没有说结果回到前面');
    if (some && !e.label && e.kind === 'main') throw fail(line + '没有说明，别的线都有，读者看不懂是什么关系');
    if (e.label && !about(e.label, quote)) throw fail(line + '的说明「' + e.label + '」不在原句里');
  }
  return spec;
}

/** 成品里不露出“正文未说明”，也不留只重复行名、列名的列和行；去掉后撑不起来的退回，说清要补什么 */
export function solidTable(spec: FigureSpec): FigureSpec {
  const next = dropEchoes(spec);
  if (Array.isArray(next)) throw new QuoteError('「' + next.join('」「') + '」只是把行名或列名又说了一遍，去掉后撑不起一张表。换成正文写到的、有内容的维度');
  if ('rows' in next && next.rows.some((r) => r.cells.includes(UNSAID)))
    throw new QuoteError('表里还有正文没说的格子：' + next.rows.flatMap((r) => r.cells.flatMap((x, i) => (x === UNSAID ? ['「' + r.title + '」×「' + next.columns[i] + '」'] : []))).slice(0, 6).join('、') + '。只留正文逐项都说到的行和列');
  return next;
}
/** 说一个对象作用于另一个对象的句子 */
const RELATES = /决定|导致|引起|触发|依赖|取决于|约束|推动|支撑|传给|传到|交给|送到|汇总到|汇入|流向|转成|变成/;
/**
 * 这一章可以画哪几种图：默认只有对照表和阶段图。
 * 正文有三句以上写关系的才给关系图，写明回头的才给循环图，写明逐关通过的才给逐项检查
 */
export function allowedTypes(paragraphs: string[]): FigureType[] {
  const sentences = paragraphs.flatMap((x) => x.split(/[。！？；\n]/));
  const count = (re: RegExp) => sentences.filter((x) => re.test(x)).length;
  return ['compare', 'timeline',
    ...(count(RELATES) >= 3 ? ['relation' as const] : []),
    ...(count(/回到|循环|闭环|周而复始|下一轮|新一轮/) ? ['cycle' as const] : []),
    ...(count(/不通过|未通过|通过后|逐关|过关|放行|退回/) >= 2 ? ['checks' as const] : [])];
}
/** 不在允许范围里的图型不收 */
export function wrongType(spec: FigureSpec, types: FigureType[]): string {
  const type = figureType(spec);
  return types.includes(type) ? '' : (types.length > 1 ? '本章正文撑不起 ' : '仍画成了 ') + type + '。' + USE_COMPARE;
}
