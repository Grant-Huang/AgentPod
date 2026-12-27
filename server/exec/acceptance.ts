/**
 * 交付前验收：查出“该讲的没讲全”，补写后再验，而不是只列进核对清单。
 * 这里放请求、解析和能由代码判定的部分；补写的内容由 chapterWriter 逐句核对过才放进正文。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { normalizeQuote, toNumber } from './sourceFidelity.ts';
import { bodyText } from './polish.ts';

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

/** 必讲清单里全文连名字都没出现的，不用模型就能判定；记在负责的那一章 */
export const absentItems = (outline: Item[], sections: Section[]): Shortfall[] => {
  const whole = normalizeQuote(sections.map(bodyText).join('\n'));
  return outline.flatMap((c, chapter) => {
    const names = (c.must ?? []).filter((x) => !whole.includes(normalizeQuote(x)));
    return names.length ? [{ chapter, kind: 'missing' as const, text: '', need: '没有讲到：' + names.join('、'), names }] : [];
  });
};

const ORDINAL = /^[\s*#>-]*第([一二三四五六七八九十]|\d{1,2})(?:个|种|类|项|点|篇|步|层|条|[，、：:])/;
const LEAD_IN = /(?:以下|下面)[^。！？\n]{0,12}(?:展开|说明|介绍|讲|列出)/;
/** 序号倒着来、跳号、没有“第一”就从“第二”讲起，或连着两句引出语：删改之后最常见的断裂 */
export function orderProblems(section: Section, chapter: number): Shortfall[] {
  const out: Shortfall[] = [];
  const broken = (text: string, need: string) => out.push({ chapter, kind: 'broken', text: text.trim().slice(0, 200), need, names: [] });
  let last = 0;
  let before = '';
  for (const line of section.paragraphs.flatMap((p) => p.split('\n'))) {
    if (/^\s*#{1,6}\s/.test(line) && !ORDINAL.test(line)) last = 0;
    const mark = ORDINAL.exec(line)?.[1];
    if (mark) {
      const n = toNumber(mark);
      if (last && n !== 1 && n !== last + 1 && n !== last) broken(line, '序号接不上：前面是第 ' + last + '，这里是第 ' + n);
      else if (!last && n > 1 && !/第一|首先|其一|第1/.test(before)) broken(line, '没有第一就从第 ' + n + ' 讲起');
      last = n;
    }
    const parts = line.split(/(?<=[。！？：:])/);
    const twice = parts.findIndex((x, i) => i > 0 && LEAD_IN.test(x) && LEAD_IN.test(parts[i - 1]));
    if (twice > 0 || (LEAD_IN.test(parts[0] ?? '') && LEAD_IN.test(before.trimEnd().split(/(?<=[。！？：:])\s*/).filter(Boolean).at(-1) ?? ''))) broken(parts[Math.max(0, twice)], '连着两句引出语，只留一句');
    before += line + '\n';
  }
  return out;
}

export function acceptRequest(outline: Item[], sections: Section[]) {
  return '交付前验收：从头到尾看下面整篇成稿，只查内容是否讲全、读不读得通，不评价观点和文风，也不查事实真假。查三类问题：\n' +
    '1 missing：正文、章名或结论说了有几项（几篇、几个方向、几种、几步），或本章必讲清单列了某项，实际没有逐项讲到，或只有名字、没说是什么。先数一数再报；写明“此处只列其中几项”、列出的也讲全了的不算。\n' +
    '2 undefined：某个名称、案例或概念在后文或结论里当作已经讲过来用，全文却没有介绍过。chapter 写最该介绍它的那一章。\n' +
    '3 broken：句子不完整、有错字或读不通、前言不搭后语、前后两句自相矛盾；说有两项而两项内容其实相同；说上一章讲过或留了什么问题，与那一章实际写的不一致（need 里写明实际是什么）。\n' +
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

export function repairRequest(n: number, heading: string, section: Section, gaps: Shortfall[], source: string, rejected: string[] = []) {
  return '改写第 ' + n + ' 章「' + heading + '」没讲全或断开的地方。返回单个 JSON 对象 {"blocks":[{"from":3,"to":5,"text":"改写后的完整小节"}],"takeaway":""}。\n' +
    'from、to 是稿件里方括号中的段落编号（含两端），text 整体替换这几段，所以要写成读得通的完整小节：原有的事实、数字、限定和小标题照样保留，把缺的内容补在合适的位置，引出语、序号和承接重新理顺。范围取能解决问题的最小一节，几处问题挨着的合成一节，各节不重叠。\n' +
    '缺项逐项补：说清它是什么、怎么做、说明了什么，与已讲各项的详略相当。字数不够的，展开依据里还没讲到的论据、机制、例子和限定，写够所差的字数，不重复稿件已有的话。依据里确实没有的，不要编，把“有几项”那句话改成与实际讲到的一致；依据里没有解释的名称，换成不用这个名称的说法。章末结论有问题时把改好的写进 takeaway，没有问题就留空。\n' +
    '只写依据里有的事实，保留限定词，每句事实在句末标出依据所在行，写成 {L5}；不写“资料没有提供”“原文提到”这类交代写作过程的话。引用文字用「」，不要用英文双引号。\n要处理的问题\n' +
    gaps.map((g, k) => '[' + (k + 1) + '] ' + gapNote(g) + (g.names.length ? '（名称：' + g.names.join('、') + '）' : '')).join('\n') +
    (rejected.length ? '\n上次写的这些句子在依据里找不到，去掉或改成依据里的说法，并理顺上下文：\n' + rejected.map((x) => '- ' + x).join('\n') : '') +
    '\n\n现在的稿件\n' + section.paragraphs.map((x, k) => '[' + (k + 1) + '] ' + x).join('\n\n') + '\n结论：' + section.takeaway + '\n\n依据\n' + source;
}

/** 改写后的一节；from、to 从 0 数，含两端 */
export type Block = { from: number; to: number; text: string };
export function parseRepairs(data: any, section: Section): { blocks: Block[]; takeaway: string } {
  if (!Array.isArray(data?.blocks)) throw Error('缺少 blocks');
  const blocks: Block[] = [];
  for (const x of data.blocks.slice(0, 8)) {
    const from = Number(x?.from) - 1;
    const to = Number(x?.to) - 1;
    const text = str(x?.text, 9000);
    if (!text || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= section.paragraphs.length) continue;
    // 明显变短的多半是把原有内容丢了
    if (normalizeQuote(text).length < normalizeQuote(section.paragraphs.slice(from, to + 1).join('')).length * 0.7) continue;
    if (!blocks.some((b) => from <= b.to && to >= b.from)) blocks.push({ from, to, text });
  }
  return { blocks, takeaway: str(data?.takeaway, 300) };
}
/** 从后往前替换，前面的编号不受影响 */
export const replaceBlocks = (paragraphs: string[], blocks: { from: number; to: number; paragraphs: string[] }[]) =>
  [...blocks].sort((a, b) => b.from - a.from).reduce((out, b) => [...out.slice(0, b.from), ...b.paragraphs, ...out.slice(b.to + 1)], paragraphs);
/** 一章还差多少，用来比较改写前后；差的字数折算成分 */
export const shortfallScore = (gaps: Shortfall[], chapter: number) =>
  gaps.filter((g) => g.chapter === chapter).reduce((n, g) => n + (g.kind === 'short' ? (g.words ?? 0) / 1000 : 1), 0);

/** 没有关系图时由代码取图的内容：每项用“名称：正文里说明它的一句”，都是核对过的原句 */
export function figureItems(paragraphs: string[], must: string[] = []): string[] {
  const lines = paragraphs.flatMap((p) => p.split('\n'));
  const bare = (s: string) => s.replace(/\*\*|`/g, '').replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.、)]\s+|>\s*)/, '').trim();
  const heading = (l: string) => /^\s*(?:#{3,6}\s+\S|\*\*[^*\n]{2,40}\*\*\s*$)/.test(l);
  const first = (s: string) => bare(s).match(/[^。！？!?]+[。！？!?]?/)?.[0].trim() ?? '';
  // 太长的一句放不进框里，半句又可能丢掉限定，宁可只写名称
  const item = (name: string, text: string) => name.replace(/[：:。]$/, '') + (text && text.length <= 90 && normalizeQuote(text) !== normalizeQuote(name) ? '：' + text : '');
  const byHeading = lines.flatMap((l, i) => {
    if (!heading(l)) return [];
    const next = lines.slice(i + 1).find((x) => x.trim());
    return [item(bare(l), next && !heading(next) && !/^\s*(?:\||`{3})/.test(next) && !/[：:]\s*$/.test(next) ? first(next) : '')];
  });
  const byTerm = lines.flatMap((l) => {
    const m = /^\s*(?:[-*+]|\d+[.、)])\s+\*\*([^*\n]{2,30})\*\*[：:]?\s*(.*)$/.exec(l);
    return m ? [item(m[1], first(m[2]))] : [];
  });
  const sentences = lines.filter((l) => !heading(l) && !/^\s*\|/.test(l)).flatMap((l) => bare(l).match(/[^。！？!?]+[。！？!?]?/g) ?? []);
  const used = new Set<string>();
  const byName = must.flatMap((name) => {
    const hit = sentences.find((s) => !used.has(s) && normalizeQuote(s).includes(normalizeQuote(name)) && s.trim().length <= 90 && s.trim().length > name.length + 6);
    if (!hit) return [];
    used.add(hit);
    return [item(name, hit.trim())];
  });
  // 带说明的多的优先，光列名称等于重抄小标题
  const told = (xs: string[]) => xs.filter((x) => /：./.test(x)).length;
  const best = [byName, byTerm, byHeading].filter((x) => x.length > 1).sort((a, b) => told(b) - told(a))[0];
  return best && told(best) ? best.slice(0, 7) : [];
}

/** 图里的名称和归属是否与正文一致；画图的模型常把相邻两项的内容标混 */
export const figureCheckRequest = (specs: (FigureSpec | { steps: string[] })[], paragraphs: string[], takeaway: string) =>
  '核对图示与正文是否一致。返回单个 JSON 对象 {"checks":[{"item":"图里的一项","source":"正文里对应的原句","ok":true}],"problems":["问题"]}。逐项对照：每一项的名称、说明、所属的列或分区、先后和箭头方向，是否与正文说的一致；把甲的内容标在乙名下的、少了改变意思的限定词的、方向或先后反了的，缩写之后意思变了或相反的，写进 problems，说明图里写的是什么、正文是什么。只是缩写或省略次要内容不算问题。没有问题 problems 返回空数组。引用文字用「」，不要用英文双引号。\n图示\n' +
  specs.map((x, i) => '图 ' + (i + 1) + ' ' + JSON.stringify(x)).join('\n') + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;
export function parseFigureCheck(data: any): string {
  if (!Array.isArray(data?.problems)) throw Error('缺少 problems');
  return strings(data.problems, 200).slice(0, 6).join('；');
}
