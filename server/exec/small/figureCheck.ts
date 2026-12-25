/**
 * 小模型写作流程的图示核对。图由写作模型从定稿画出，不经两道审核，实测出现过写错的数字和凭空加上的步骤。
 * 先由代码查数字，再由审核模型对照正文查内容；查出的图重画一次，仍不对就去掉。
 */
import { figureRequest, parseChapterFigures, type PlacedFigure } from '../chapterFigure.ts';
import { figureType } from '../../../src/shared/figureLayout.ts';
import { checkClaims } from './claimCheck.ts';

/**
 * 数据报告的配图请求。小模型爱把“几件待办”“几条现状”画成逐关检查图，
 * 图上就多出“通过 / 不通过”的箭头，读者会以为它们有先后和判定关系，所以这里不给用这种图型。
 */
export const dataFigureRequest = (...args: Parameters<typeof figureRequest>): string =>
  '本文是数据报告：优先用 compare 对照各对象的数字；不要用 checks。待办事项、数据缺口、并列的几件事之间没有先后关系，不要画成步骤、流程或循环，文字已经说清就返回 {"figures":[]}。' +
  '图题写到趋势（逐日上升、持续下降等）时，要逐个数字都符合。\n' + figureRequest(...args);

/** 与 parseChapterFigures 相同，另外不收 checks：第一次退回重选，改过仍是就去掉 */
export function parseDataFigures(data: unknown, paragraphs: string[], takeaway: string, final = false): PlacedFigure[] {
  const placed = parseChapterFigures(data, paragraphs, takeaway, final);
  const kept = placed.filter((x) => figureType(x.spec) !== 'checks');
  if (kept.length < placed.length && !final) throw Error('不要用 checks：这些内容没有“通过 / 不通过”的关系。改用 compare，或返回 {"figures":[]}');
  return kept;
}

/** 图里读者能看到的文字，一格一行；type 等结构字段不算 */
export function figureTexts(figure: PlacedFigure): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key = ''): void => {
    if (typeof v === 'string') { if (key !== 'type' && v.trim()) out.push(v.trim()); }
    else if (typeof v === 'number') out.push(String(v));
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(x, k));
  };
  walk(figure.spec);
  return out;
}

const numbersIn = (s: string) => (s.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** 代码能确定的错误：数字在本章正文里没有，或安到了别的对象上。没有问题返回空字符串 */
export function figureProblem(figure: PlacedFigure, chapter: string, source: string): string {
  const texts = figureTexts(figure);
  const known = new Set(numbersIn(chapter));
  // 一位整数多半是步骤序号或“前 3 项”，不查
  const strange = [...new Set(texts.flatMap(numbersIn))].filter((n) => !known.has(n) && !(Number.isInteger(n) && n < 10));
  const wrong = checkClaims(texts.map((x) => x + '。'), source);
  return [
    strange.length ? '图里的数字 ' + strange.slice(0, 6).join('、') + ' 在本章正文里没有' : '',
    ...wrong.slice(0, 3).map((x) => '「' + x.text + '」' + x.why),
  ].filter(Boolean).join('；');
}

export type DrawnChapter = { chapter: number; text: string; figures: PlacedFigure[] };

/** 一次请求核对全部图示 */
export function figureCheckRequest(drawn: DrawnChapter[]): string {
  return '返回单个 JSON 对象 {"wrong":[{"chapter":1,"figure":1,"why":"哪里不对"}]}，没有问题返回空数组。逐张核对图示与它所在章节的正文：' +
    '数字、日期或对象对不上；把一个对象的数安到另一个上；画出正文没有的步骤、条件、因果或先后关系；图题说的趋势与图中逐个数字不符；与正文结论相反的，都要报。' +
    '图是正文的概括，省略内容、换个说法不算错。引用文字用「」。\n' +
    drawn.map((d) => '第 ' + d.chapter + ' 章正文\n' + d.text + '\n' +
      d.figures.map((f, i) => '第 ' + d.chapter + ' 章图 ' + (i + 1) + '\n' + figureTexts(f).join('｜')).join('\n')).join('\n\n');
}

/** 模型指出的问题；编号对不上的忽略 */
export function parseFigureCheck(data: unknown, drawn: DrawnChapter[]): Map<string, string> {
  const wrong = (data as { wrong?: unknown })?.wrong;
  if (!Array.isArray(wrong)) throw Error('缺少 wrong');
  const out = new Map<string, string>();
  for (const x of wrong as { chapter?: unknown; figure?: unknown; why?: unknown }[]) {
    const chapter = Number(x?.chapter), figure = Number(x?.figure);
    if (drawn.find((d) => d.chapter === chapter)?.figures[figure - 1]) out.set(chapter + ':' + figure, String(x.why ?? '与正文不符').slice(0, 200));
  }
  return out;
}
