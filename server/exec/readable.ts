/**
 * 整篇写作的排版整理：拆开过长的段落、补小标题、清理落单的星号。只动排版，不改文字。
 */
import { bodyText } from './polish.ts';

type Section = { paragraphs: string[]; takeaway: string };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const numbersIn = (s: string): string[] => s.match(/\d+(?:\.\d+)?/g) ?? [];
const FENCE = /^\s*(?:`{3,}|~{3,})/;
/** 小标题、列表、表格、引用和代码块：不拆，也不在它们前面直接加小标题 */
const BLOCK = /^\s*(?:`{3,}|~{3,}|\||#{1,6}\s|>|[-*+]\s|\d+[.、)]\s?)/;
const isHeading = (p: string) => /^\s*#{3,6}\s+\S[^\n]*$/.test(p.trim());

/** 单段最多这么多字；每章至少这么多个小标题 */
export const MAX_PARAGRAPH = 250;
export const MIN_HEADINGS = 2;

/** 过长的段落在句末拆开，一个字都不改；列表、表格和代码块不动。返回拆了几段 */
export function splitLong(section: Section, max = MAX_PARAGRAPH): number {
  let split = 0;
  section.paragraphs = section.paragraphs.flatMap((p) => {
    if (FENCE.test(p) || p.length <= max) return [p];
    const out: string[] = [];
    let held: string[] = [];
    const flush = () => { if (held.length) out.push(held.join('\n')); held = []; };
    for (const line of p.split('\n')) {
      if (BLOCK.test(line) || line.length <= max) { held.push(line); continue; }
      const parts = cutLine(line, max);
      if (parts.length < 2) { held.push(line); continue; }
      split++;
      // 小标题跟着第一小段走
      held.push(parts[0]);
      flush();
      out.push(...parts.slice(1));
    }
    flush();
    return out;
  });
  return split;
}
/** 尽量均匀地分成几段，只在句末断开；引号和括号里的句号不算句末 */
function cutLine(line: string, max: number): string[] {
  const units: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if ('“「『（《('.includes(line[i])) depth++;
    else if ('”」』）》)'.includes(line[i])) depth = Math.max(0, depth - 1);
    if (depth || !/[。！？]/.test(line[i])) continue;
    // 句末的来源标注和加粗的收尾跟着这一句
    const tail = /^(?:[。！？]|\*\*|\[(?:资料|数据)\d+\])*/.exec(line.slice(i + 1))![0];
    // 加粗还没收尾，断开会让星号落单
    if ((line.slice(start, i + 1 + tail.length).match(/\*\*/g)?.length ?? 0) % 2) continue;
    i += tail.length;
    units.push(line.slice(start, i + 1));
    start = i + 1;
  }
  if (line.slice(start).trim()) units.push(line.slice(start));
  const goal = line.length / Math.ceil(line.length / max);
  const out: string[] = [];
  for (const u of units) {
    const last = out.at(-1);
    if (last !== undefined && last.length + u.length <= max && last.length < goal * 0.9) out[out.length - 1] = last + u;
    else out.push(u);
  }
  // 末尾剩一小句的并回上一段，宁可略长
  if (out.length > 1 && out.at(-1)!.length < 40) out.splice(-2, 2, out.at(-2)! + out.at(-1)!);
  return out.map((x) => x.trim());
}

const headingCount = (s: Section) => s.paragraphs.filter((p) => !FENCE.test(p)).flatMap((p) => p.split('\n')).filter((l) => /^\s*#{3,6}\s+\S/.test(l)).length;
/** 小标题不够的章；太短、分不出两节的不算 */
export const lacksHeadings = (sections: Section[]): number[] => sections.flatMap((s, i) => (headingCount(s) < MIN_HEADINGS && s.paragraphs.filter((p) => !isHeading(p)).length >= 3 ? [i] : []));

export const headingsRequest = (headings: string[], sections: Section[], chapters: number[]) =>
  '给下面各章加小标题，正文一个字都不改。每章分成 2 到 4 节，在每一节的第一段前面加一个；已有小标题的只补缺的。小标题写出这一节讲什么，不超过 16 字，不带序号，不重复章名，不写正文里没有的内容和数字。\n' +
  '返回单个 JSON 对象，before 是加在第几段前面：{"heads":[{"chapter":1,"before":1,"title":"小标题"}]}\n\n' +
  chapters.map((i) => '第 ' + (i + 1) + ' 章 ' + headings[i] + '\n' + sections[i].paragraphs.map((p, k) => '[' + (k + 1) + '] ' + p).join('\n')).join('\n\n');

/** 位置不合适、标题过长或带新数字的不要；返回各章要加的小标题 */
export function parseHeadings(data: any, sections: Section[], chapters: number[]): Map<number, { before: number; title: string }[]> {
  if (!Array.isArray(data?.heads)) throw Error('缺少 heads');
  const out = new Map<number, { before: number; title: string }[]>();
  for (const x of data.heads) {
    const chapter = Number(x?.chapter) - 1;
    const before = Number(x?.before);
    const title = str(x?.title, 60).replace(/^#+\s*/, '').replace(/^\*\*|\*\*$/g, '').replace(/[。：:]$/, '');
    const own = sections[chapter]?.paragraphs;
    if (!chapters.includes(chapter) || !own?.[before - 1] || !title || title.length > 24 || title.includes('\n')) continue;
    const list = out.get(chapter) ?? [];
    // 不隔开引出语和它引出的内容，不放在小标题旁边，也不插进列表和表格
    if (BLOCK.test(own[before - 1]) || (before > 1 && (/[：:]\**$/.test(own[before - 2].trim()) || isHeading(own[before - 2])))) continue;
    if (list.some((y) => y.before === before || y.title === title) || bodyText(sections[chapter]).includes('### ' + title)) continue;
    if (numbersIn(title).some((n) => !numbersIn(bodyText(sections[chapter])).includes(n))) continue;
    out.set(chapter, [...list, { before, title }]);
  }
  if (!out.size) throw Error('没有可用的小标题');
  return out;
}
export function applyHeadings(section: Section, heads: { before: number; title: string }[]): void {
  section.paragraphs = section.paragraphs.flatMap((p, k) => [...heads.filter((h) => h.before === k + 1).map((h) => '### ' + h.title), p]);
}

/** 落单的加粗符号和没有渲染的斜体星号：只去掉星号，不动文字；代码不处理。返回改了几行 */
export function tidyStars(section: Section): number {
  let changed = 0;
  const line = (s: string) => {
    const codes: string[] = [];
    let out = s.replace(/`[^`]*`/g, (x) => '\u0000' + (codes.push(x) - 1) + '\u0000');
    const marks = out.match(/\*\*/g)?.length ?? 0;
    // 数目是单数，或收尾符号跑到了下一处的开头（中间夹着空格），分不清原来框的是哪几个字
    if (marks % 2 || /\*\*\s+[^*]*\s+\*\*/.test(out.replace(/\*\*(?!\s)[^*]+(?<!\s)\*\*/g, ''))) out = out.replaceAll('**', '');
    out = out.replace(/(?<![*\w])\*(?![*\s])([^*\n]+?)(?<!\s)\*(?![*\w])/g, '$1');
    out = out.replace(/\u0000(\d+)\u0000/g, (_, n) => codes[Number(n)]);
    if (out !== s) changed++;
    return out;
  };
  section.paragraphs = section.paragraphs.map((p) => (FENCE.test(p) ? p : p.split('\n').map(line).join('\n')));
  section.takeaway = section.takeaway.split('\n').map(line).join('\n');
  return changed;
}
