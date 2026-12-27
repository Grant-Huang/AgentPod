/**
 * 交付前验收：查出“该讲的没讲全”，补写后再验，而不是只列进核对清单。
 * 这里放请求、解析和能由代码判定的部分；补写的内容由 chapterWriter 逐句核对过才放进正文。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { normalizeQuote } from './sourceFidelity.ts';
import { bodyText } from './polish.ts';
import { replaceSentence } from './grounding.ts';

type Section = { paragraphs: string[]; takeaway: string };
type Item = { heading: string; must?: string[] };
/** missing：说了几项却没讲全；undefined：别处用到、全文没介绍过；broken：读不通；short：字数不够 */
export type Shortfall = { chapter: number; kind: 'missing' | 'undefined' | 'broken' | 'short'; text: string; need: string; names: string[]; words?: number };
const KINDS = ['missing', 'undefined', 'broken'];
/** 补写并复验的最多轮数 */
export const MAX_REPAIRS = 2;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean) : []);

export const gapNote = (g: Shortfall) => (g.text ? '「' + g.text.slice(0, 60) + '」' : '') + g.need;

/** 必讲清单只留资料里确实有的名称：资料没有的列进去，等于逼模型编 */
export const keepKnown = (must: string[] | undefined, docs: UploadedDocumentContext[]) =>
  (must ?? []).filter((x) => normalizeQuote(x).length >= 2 && docs.some((d) => normalizeQuote(d.fullText).includes(normalizeQuote(x))));

/** 必讲清单里连名字都没出现的，不用模型就能判定 */
export const absentItems = (outline: Item[], sections: Section[]): Shortfall[] =>
  outline.flatMap((c, chapter) => {
    const body = normalizeQuote(bodyText(sections[chapter]));
    const names = (c.must ?? []).filter((x) => !body.includes(normalizeQuote(x)));
    return names.length ? [{ chapter, kind: 'missing' as const, text: '', need: '没有讲到：' + names.join('、'), names }] : [];
  });

export function acceptRequest(outline: Item[], sections: Section[]) {
  return '交付前验收：从头到尾看下面整篇成稿，只查内容是否讲全、读不读得通，不评价观点和文风，也不查事实真假。查三类问题：\n' +
    '1 missing：正文、章名或结论说了有几项（几篇、几个方向、几种、几步），或本章必讲清单列了某项，实际没有逐项讲到，或只有名字、没说是什么。先数一数再报；写明“此处只列其中几项”、列出的也讲全了的不算。\n' +
    '2 undefined：某个名称、案例或概念在后文或结论里当作已经讲过来用，全文却没有介绍过。chapter 写最该介绍它的那一章。\n' +
    '3 broken：句子不完整、前言不搭后语，或前后两句自相矛盾。\n' +
    '返回单个 JSON 对象 {"counts":[{"chapter":1,"said":"稿件里说有几项的原句","listed":["实际讲到的各项"]}],"gaps":[{"chapter":1,"kind":"missing|undefined|broken","text":"有问题的原句，逐字复制一句","need":"缺什么、该补什么，一句话","names":["缺的那几项的名称，资料里可能用到的中英文叫法都写上"]}]}。先在 counts 里逐处数清，再写 gaps；没有问题 gaps 返回空数组，最多 12 条。引用文字用「」，不要用英文双引号。\n\n' +
    outline.map((c, i) => '第' + (i + 1) + '章 ' + c.heading + (c.must?.length ? '\n（本章必讲清单：' + c.must.join('、') + '）' : '') + '\n' +
      sections[i].paragraphs.join('\n') + '\n结论：' + sections[i].takeaway).join('\n\n');
}

/** 模型的意见先核实：所引的原句要在稿件里，缺项要写得出名称 */
export function parseGaps(data: any, sections: Section[]): Shortfall[] {
  if (!Array.isArray(data?.gaps)) throw Error('缺少 gaps');
  const bodies = sections.map((s) => normalizeQuote(s.paragraphs.join('\n') + '\n' + s.takeaway));
  return data.gaps.slice(0, 12).flatMap((x: any): Shortfall[] => {
    const chapter = Number(x?.chapter) - 1;
    const gap: Shortfall = { chapter, kind: x?.kind, text: str(x?.text, 300), need: str(x?.need, 200), names: strings(x?.names, 60).slice(0, 8) };
    if (!bodies[chapter] || !KINDS.includes(gap.kind) || !gap.need) return [];
    const key = normalizeQuote(gap.text);
    const quoted = key.length >= 4 && bodies.some((b, i) => (gap.kind === 'undefined' || i === chapter) && b.includes(key));
    // 章名里的数量没有原句可抄，写明缺哪几项也算
    if (gap.kind === 'broken' ? !quoted : !gap.names.length) return [];
    return [{ ...gap, text: quoted ? gap.text : '' }];
  });
}

/** 资料里写到这些名称的行，每个名称取内容最多的几行 */
export function linesAbout(docs: UploadedDocumentContext[], names: string[], each = 4): { doc: number; line: number }[] {
  const out = new Map<string, { doc: number; line: number }>();
  for (const name of names) {
    const key = normalizeQuote(name);
    if (key.length < 2) continue;
    const hits = docs.flatMap((d, i) => d.fullText.split('\n').flatMap((l, k) => (normalizeQuote(l).includes(key) ? [{ doc: i + 1, line: k + 1, size: l.length }] : [])));
    for (const { doc, line } of hits.sort((a, b) => b.size - a.size).slice(0, each)) out.set(doc + ':' + line, { doc, line });
  }
  return [...out.values()];
}

export function repairRequest(n: number, heading: string, section: Section, gaps: Shortfall[], source: string) {
  const mark = '每句事实在句末标出依据所在行，写成 {L5}';
  return '补写第 ' + n + ' 章「' + heading + '」没讲全的地方。返回单个 JSON 对象 {"adds":[{"n":1,"after":"插在稿件哪一句后面，逐字复制那一句","text":"补写的正文"}],"replaces":[{"n":1,"old":"要改的原句，逐字复制","new":"改写后的整句"}]}。\n' +
    '只处理下面编号的问题，其余内容不动。缺项用 adds 逐项补：说清它是什么、怎么做、说明了什么，与已讲各项的详略相当，放在同类内容旁边；字数不够的，用 adds 展开依据里还没讲到的论据、机制、例子和限定，分成几段放到相关内容后面，写够所差的字数，不重复稿件已有的话。' +
    '读不通的用 replaces 改。依据里确实没有的，不要编，用 replaces 把那句话改成与实际讲到的一致。\n' +
    '只写依据里有的事实，保留限定词，' + mark + '；不写“原文提到”“依据中未说明”这类交代写作过程的话，不写小标题以外的格式说明。引用文字用「」，不要用英文双引号。\n要处理的问题\n' +
    gaps.map((g, k) => '[' + (k + 1) + '] ' + gapNote(g) + (g.names.length ? '（名称：' + g.names.join('、') + '）' : '')).join('\n') +
    '\n\n现在的稿件\n' + section.paragraphs.join('\n\n') + '\n结论：' + section.takeaway + '\n\n依据\n' + source;
}

export type Repair = { add: true; after: string; text: string } | { add: false; old: string; text: string };
export function parseRepairs(data: any, count: number): Repair[] {
  if (!Array.isArray(data?.adds) && !Array.isArray(data?.replaces)) throw Error('缺少 adds 和 replaces');
  const known = (x: any) => Number(x?.n) >= 1 && Number(x?.n) <= count;
  return [
    ...(data.adds ?? []).filter(known).slice(0, 12).map((x: any): Repair => ({ add: true, after: str(x.after, 400), text: str(x.text, 4000) })),
    ...(data.replaces ?? []).filter(known).slice(0, 8).map((x: any): Repair => ({ add: false, old: str(x.old, 400), text: str(x.new, 600) })),
  ].filter((x) => x.text && (x.add || x.old));
}

/** 把核对过的补写放进正文；找不到位置的放在章末 */
export function applyRepair(section: Section, r: Repair, paragraphs: string[]): boolean {
  if (!paragraphs.length) return false;
  if (!r.add) return replaceSentence(section, r.old, paragraphs.join(''));
  // 换个说法重写一遍的不算补写
  const body = normalizeQuote(section.paragraphs.join('\n'));
  const fresh = paragraphs.filter((x) => !body.includes(normalizeQuote(x)));
  if (!fresh.length) return false;
  const key = normalizeQuote(r.after);
  let at = key.length >= 6 ? section.paragraphs.findIndex((x) => normalizeQuote(x).includes(key)) : -1;
  if (at < 0) at = section.paragraphs.length - 1;
  // 引出语（以冒号结尾）和它引出的内容不拆开
  while (at + 1 < section.paragraphs.length && /[：:]\**$/.test(section.paragraphs[at].trim())) at++;
  section.paragraphs.splice(at + 1, 0, ...fresh);
  return true;
}

/** 图里的名称和归属是否与正文一致；画图的模型常把相邻两项的内容标混 */
export const figureCheckRequest = (specs: FigureSpec[], paragraphs: string[], takeaway: string) =>
  '核对图示与正文是否一致。返回单个 JSON 对象 {"checks":[{"item":"图里的一项","source":"正文里对应的原句","ok":true}],"problems":["问题"]}。逐项对照：每一项的名称、说明、所属的列或分区、先后和箭头方向，是否与正文说的一致；把甲的内容标在乙名下的、少了改变意思的限定词的、方向或先后反了的，写进 problems，说明图里写的是什么、正文是什么。只是缩写或省略次要内容不算问题。没有问题 problems 返回空数组。引用文字用「」，不要用英文双引号。\n图示\n' +
  specs.map((x, i) => '图 ' + (i + 1) + ' ' + JSON.stringify(x)).join('\n') + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;
export function parseFigureCheck(data: any): string {
  if (!Array.isArray(data?.problems)) throw Error('缺少 problems');
  return strings(data.problems, 200).slice(0, 6).join('；');
}
