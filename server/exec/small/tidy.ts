/**
 * 小模型写作流程的定稿收尾，全部由代码完成，不经任何模型。
 * 1 审核模型指出自相矛盾、改过仍留在稿件里的句子删掉；
 * 2 “本章只承担……的论据”“此处不再复述”这类写作过程用语删掉。
 * 3 内容被删光、只剩标题的小节，连标题一起删掉。
 * 宁可漏删，不误删：句子里有别处没写过的对象或数字时一律保留，留给交付说明提示人工核对。
 */
import { stripCitations } from '../citations.ts';

type Prose = { paragraphs: string[] };
const ENTITY = /(?<![A-Za-z0-9-])[A-Z0-9]*[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+(?![A-Za-z0-9-])/g;
const flat = (s: string) => stripCitations(s).replace(/[\s*]/g, '');

/** 句子里读者会用到的事实：对象编号、小数、两位以上的数，以及带单位的一位数（“3 天”） */
export const factsIn = (s: string): string[] => {
  const text = stripCitations(s);
  return [...new Set([...(text.match(ENTITY) ?? []), ...(text.replace(ENTITY, ' ').match(/\d+\.\d+|\d{2,}|(?<!\d)\d\s*(?:天|件|张|台|种|小时|分钟|个运行日)/g) ?? []).map((x) => x.replace(/\s/g, ''))])];
};

/** 只取写明了对象的句子里的事实：这些是报告的答案，压缩时不能丢 */
export const objectFacts = (s: string): string[] =>
  [...new Set(s.split(/(?<=[。！？\n])/).filter((x) => x.match(ENTITY)).flatMap(factsIn))];

/** 按句过滤；表格和标题行不动。删空的段落一并去掉，但不把整章删空 */
function filterSentences(body: Prose, drop: (sentence: string) => boolean): string[] {
  const removed: string[] = [];
  const next = body.paragraphs.map((p) => p.split('\n').map((line) => (/^\s*(?:\||#)/.test(line) ? line
    : line.split(/(?<=[。！？])/).filter((s) => { const hit = drop(s); if (hit) removed.push(stripCitations(s).trim()); return !hit; }).join(''))).join('\n'))
    // 只剩列表符号或空白的段落没有内容
    .filter((p) => p.replace(/[\s*\-\d.]/g, ''));
  if (!next.length) return [];
  body.paragraphs = next;
  return removed;
}

const CONTRADICTION = /矛盾|写反|逻辑(?:错误|不通)|说反|相反/;
const SETTLED = /已(?:改正|修正|解决|消除|删)|不矛盾|无矛盾|无遗留|基本一致|没有矛盾/;

/** 审核意见里点名自相矛盾的原句，仍原样留在本章时删掉。rest 是报告其余文字，用来判断删了会不会丢事实 */
export function dropContradictions(body: Prose, opinions: string[], rest: string): string[] {
  const quotes = opinions.filter((x) => CONTRADICTION.test(x) && !SETTLED.test(x))
    // 只取第一处引文：后面的多是建议改成的写法
    .flatMap((x) => { const q = /「([^「」]{8,})/.exec(x)?.[1]; return q ? [flat(q)] : []; });
  if (!quotes.length) return [];
  const all = body.paragraphs.join('\n');
  return filterSentences(body, (s) => {
    const f = flat(s);
    if (!quotes.some((q) => f.includes(q) || (f.length >= 8 && q.includes(f)))) return false;
    const elsewhere = new Set(factsIn(all.replace(s, '') + '\n' + rest));
    return factsIn(s).every((x) => elsewhere.has(x));
  });
}

const PROCESS = /本章只承担|(?:此处|本章|这里)(?:均)?不再(?:复述|重复|赘述)|的总口径在第\s*\d+\s*章/;
/** 写作过程用语；带对象编号的句子可能有实际内容，不删 */
export const dropProcessTalk = (body: Prose): string[] =>
  filterSentences(body, (s) => PROCESS.test(s) && !s.match(ENTITY));

const level = (line: string) => /^\s*(#{1,6})\s/.exec(line)?.[1].length ?? 0;
/** 下面没有任何内容的小节标题：后面紧跟同级或更高级的标题，或已到本章末尾 */
export function emptyHeadings(paragraphs: string[]): string[] {
  const lines = paragraphs.join('\n').split('\n').filter((x) => x.trim());
  return lines.filter((x, i) => level(x) && (i + 1 === lines.length || (level(lines[i + 1]) > 0 && level(lines[i + 1]) <= level(x))));
}
/** 删掉空小节的标题；删掉下级标题后上级可能也空了，所以重复到没有为止 */
export function dropEmptyHeadings(body: Prose): string[] {
  const removed: string[] = [];
  for (let empty = emptyHeadings(body.paragraphs); empty.length; empty = emptyHeadings(body.paragraphs)) {
    // 只删空的那一处：同名标题在别处有内容时要保留
    const all = body.paragraphs.flatMap((p, k) => p.split('\n').map((text) => ({ k, text })));
    const solid = all.filter((x) => x.text.trim());
    const gone = new Set(solid.filter((x, i) => level(x.text) && (i + 1 === solid.length || (level(solid[i + 1].text) > 0 && level(solid[i + 1].text) <= level(x.text)))));
    const next = body.paragraphs.map((_, k) => all.filter((x) => x.k === k && !gone.has(x)).map((x) => x.text).join('\n').trim()).filter(Boolean);
    if (!next.length) break; // 不把整章删空
    removed.push(...empty.map((x) => x.replace(/^\s*#+\s*/, '')));
    body.paragraphs = next;
  }
  return removed;
}
