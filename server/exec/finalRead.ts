/**
 * 整篇写作的成稿整理：查换了说法的跨章重复和病句，把段落和小标题整理到好读，清理残留的星号。
 *
 * 模型只指出位置、给出短句，由代码核实后执行；不重写段落，也不带进新的数字和引语。
 */
import { normalizeQuote } from './sourceFidelity.ts';
import { bodyText, safeRewrite } from './polish.ts';
import { replaceSentence, sentenceUnits } from './grounding.ts';

type Section = { paragraphs: string[]; takeaway: string };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const FENCE = /^\s*(?:`{3,}|~{3,})/;
/** 小标题、列表、表格、引用和代码块：不拆，也不在它们前面直接加小标题 */
const BLOCK = /^\s*(?:`{3,}|~{3,}|\||#{1,6}\s|>|[-*+]\s|\d+[.、)]\s?)/;
const isHeading = (p: string) => /^\s*#{3,6}\s+\S[^\n]*$/.test(p.trim());

// —— 跨章重复与病句 ——

export const finalReadRequest = (headings: string[], sections: Section[]) =>
  '通读成稿，段落前是编号。只查两件事：\n' +
  '一、换了说法的重复：不同章节把同一个研究、概念、原因或例子各完整讲了一遍，读者读到后面会觉得“前面讲过了”。先写的保留，后写的那几段换成一句话带过。' +
  '后文只是简短回顾、换个角度得出新结论、或是在前文基础上往下讲的，都不算。\n' +
  '二、读不通的句子：语病、缺字多字、搭配不当，以及没有交代是谁的个人经历（例如“最初以为……”“有一个习惯”却没说是谁），改成通顺的一般说法。只改这一句，意思、数字、引语和限定词不变。\n' +
  '拿不准的不报，措辞和文风不报。\n' +
  '返回单个 JSON 对象，没有就返回空数组：{"repeats":[{"chapter":7,"from":3,"to":5,"first":1,"brief":"代替这几段的一句话，接得上前后文，不写“前面讲过”"}],"edits":[{"chapter":2,"old":"原句，逐字复制整句","new":"改正后的整句"}]}。' +
  'repeats 最多 6 处，edits 最多 12 处。引用文字用「」，不要用英文双引号。\n\n' +
  sections.map((s, i) => '第 ' + (i + 1) + ' 章 ' + headings[i] + '\n' + s.paragraphs.map((p, k) => '[' + (k + 1) + '] ' + p).join('\n')).join('\n\n');

export type Repeat = { chapter: number; from: number; to: number; first: number; brief: string };
export type FinalRead = { repeats: Repeat[]; edits: { chapter: number; old: string; next: string }[] };

const pairsOf = (s: string) => { const t = normalizeQuote(s); return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2))); };
const numbersIn = (s: string): string[] => s.match(/\d+(?:\.\d+)?/g) ?? [];
/** 说是重复的几段，用字至少要有这么多在前面那一章出现过；完全讲别的事的不删 */
const MIN_SHARED = 0.25;

export function parseFinalRead(data: any, sections: Section[]): FinalRead {
  if (!Array.isArray(data?.repeats) || !Array.isArray(data?.edits)) throw Error('缺少 repeats 或 edits');
  const repeats = data.repeats.slice(0, 6).flatMap((x: any): Repeat[] => {
    const r = { chapter: Number(x?.chapter) - 1, from: Number(x?.from), to: Number(x?.to), first: Number(x?.first) - 1, brief: str(x?.brief, 200) };
    const own = sections[r.chapter]?.paragraphs;
    if (!own || !sections[r.first] || r.first >= r.chapter || !(Number.isInteger(r.from) && Number.isInteger(r.to) && r.from >= 1 && r.to >= r.from && r.to <= own.length)) return [];
    const gone = own.slice(r.from - 1, r.to).join('\n');
    // 带小标题的一起换掉没关系，但不能只删小标题，也不能把整章换成一句话
    if (!r.brief || r.brief.includes('\n') || r.to - r.from + 1 >= own.length || normalizeQuote(gone).length < r.brief.length) return [];
    if (numbersIn(r.brief).some((n) => !numbersIn(gone).includes(n))) return [];
    const [mine, before] = [pairsOf(gone), pairsOf(bodyText(sections[r.first]))];
    return [...mine].filter((p) => before.has(p)).length >= mine.size * MIN_SHARED ? [r] : [];
  });
  const edits = data.edits.slice(0, 12).flatMap((x: any) => {
    const e = { chapter: Number(x?.chapter) - 1, old: str(x?.old, 600), next: str(x?.new, 900) };
    return sections[e.chapter] && e.old.length >= 6 && e.next && e.next !== e.old && safeRewrite(e.old, e.next) ? [e] : [];
  });
  return { repeats, edits };
}

/**
 * 先改病句，再把重复的几段换成一句话（段落编号按原稿，所以同一章从后往前换）。
 * allowed 判断换掉之后行不行，例如会不会丢掉必讲内容；返回做了哪些、哪些没做
 */
export function applyFinalRead(found: FinalRead, sections: Section[], allowed: (chapter: number, next: Section, removed: string) => boolean) {
  let edited = 0;
  for (const e of found.edits) if (replaceSentence(sections[e.chapter], e.old, e.next)) edited++;
  const cut: Repeat[] = [];
  const left: Repeat[] = [];
  const touched = new Map<number, number>();
  for (const r of [...found.repeats].sort((a, b) => a.chapter - b.chapter || b.from - a.from)) {
    const s = sections[r.chapter];
    // 两处重叠时只换后面的一处
    if (r.to >= (touched.get(r.chapter) ?? Infinity)) continue;
    const removed = s.paragraphs.slice(r.from - 1, r.to);
    // 这几段开头的小标题留着，免得后面的内容归到上一节
    const paragraphs = [...s.paragraphs.slice(0, r.from - 1), ...(isHeading(removed[0]) ? [removed[0]] : []), r.brief, ...s.paragraphs.slice(r.to)];
    if (!allowed(r.chapter, { ...s, paragraphs }, removed.join('\n'))) { left.push(r); continue; }
    s.paragraphs = paragraphs;
    touched.set(r.chapter, r.from);
    cut.push(r);
  }
  return { edited, cut, left };
}

/** 改正后的句子里，有没有一段话在本章别处原来就有：改句时看不到上下文，容易把旁边的话又说一遍 */
export function echoedPhrase(section: Section, old: string, next: string, min = 8): string {
  const rest = normalizeQuote(sentenceUnits(section).map((u) => u.text).filter((t) => normalizeQuote(t) !== normalizeQuote(next)).join('\n'));
  const [own, before] = [normalizeQuote(next), normalizeQuote(old)];
  let best = '';
  for (let i = 0; i + min <= own.length; i++)
    for (let len = Math.max(min, best.length + 1); i + len <= own.length; len++) {
      const part = own.slice(i, i + len);
      if (!rest.includes(part) || before.includes(part)) break;
      best = part;
    }
  return best;
}

// —— 好读 ——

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
