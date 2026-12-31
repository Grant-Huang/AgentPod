/**
 * 整篇写作的最后一遍：所有补写、改写和校对都做完之后，对整稿统一再查一次。
 *
 * 这一遍只由代码删句、删分句、拆段，不再请模型改写：改写总会带进新问题，而它后面已经没有人再看。
 * 删不得的（必讲项、表格行、引出列表的句子、删了前后就断开的）留在原处，返回原因，由调用处写进“未达标”。
 */
import { sentenceUnits } from './grounding.ts';
import { copiedPassages, coverage, repeatedInside, restated, type Owned } from './overlap.ts';
import { ARRANGE } from './polish.ts';
import { splitLong } from './readable.ts';
import { normalizeQuote } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
/** 这一章改成 next 行不行；不行时返回原因 */
export type Guard = (chapter: number, next: Section) => string;
export type Swept = { chapter: number; text: string; why: string };
/** cut 是删掉或改短的，kept 是该删却不能删的；why 分别写删的理由和不能删的原因 */
export type SweepResult = { cut: Swept[]; kept: Swept[]; split: number };

const HEADING = /^\s*#{1,6}\s/;
const bare = (p: string | undefined) => p !== undefined && p.split('\n').every((l) => !l.trim() || HEADING.test(l));
/** 靠前一句才成立的开头：去掉连接词仍成句的，和离了前一句就不知所指的 */
const LINK = /^(?:因此|所以|于是|可见|但是|但|不过|然而|而且|并且|此外|另外|同时|换句话说|换言之|也就是说)[，,]?/;
const POINTING = /^(?:(?:因此|所以|但是|但|不过|然而|而且|同时)[，,]?)?(?:这|该|此(?!外)|其(?!他|它|余|实)|上述|前者|后者|它)/;

/** 删掉一句，返回新的一章；不能删时返回原因。只删叙述句和列表项 */
export function cutSentence(section: Section, quote: string): Section | string {
  const key = normalizeQuote(quote);
  if (key.length < 6) return '句子太短，认不准';
  const units = sentenceUnits(section);
  const at = units.findIndex((u) => { const k = normalizeQuote(u.text); return k === key || (k.length >= 8 && (k.includes(key) || key.includes(k))); });
  if (at < 0) return '在正文里找不到这一句';
  const u = units[at];
  if (u.row) return '是表格的一行';
  if (/[：:]\s*$/.test(u.text)) return '后面的内容靠它引出';
  if (u.p < 0) {
    const rest = (section.takeaway.slice(0, u.start) + section.takeaway.slice(u.end)).trim();
    return rest ? { paragraphs: [...section.paragraphs], takeaway: rest } : '是本章唯一的结论';
  }
  const lines = section.paragraphs[u.p].split('\n');
  const line = lines[u.line];
  const before = line.slice(0, u.start);
  let after = line.slice(u.end).trimStart();
  if (after) {
    const next = units[at + 1];
    // 后一句靠“这”“它”指着被删的这句：短的一起删，长的不敢动
    if (next && next.p === u.p && next.line === u.line && POINTING.test(after)) {
      if (normalizeQuote(next.text).length > 40 || /\d/.test(next.text)) return '后一句接着它说，删了就不知所指';
      after = line.slice(next.end).trimStart();
      if (POINTING.test(after)) return '后面几句都接着它说，删了就不知所指';
    }
    after = after.replace(LINK, '');
  }
  const rest = (before + after).trim();
  // 加粗符号被拆开时整行去掉，避免露出星号
  const clean = (rest.match(/\*\*/g)?.length ?? 0) % 2 ? rest.replaceAll('**', '') : rest;
  if (/[\p{L}\p{N}]/u.test(clean.replace(/^\s*(?:[-*+]|\d+[.、)])\s*/, ''))) lines[u.line] = clean; else lines.splice(u.line, 1);
  const paragraphs = [...section.paragraphs];
  if (lines.some((l) => l.trim())) paragraphs[u.p] = lines.join('\n'); else paragraphs.splice(u.p, 1);
  // 一节删空了，小标题一起去掉
  const kept = paragraphs.filter((p, i) => !bare(p) || (paragraphs[i + 1] !== undefined && !bare(paragraphs[i + 1])));
  if (!kept.some((p) => !bare(p))) return '删了这一章就没有正文了';
  // 整段删掉时，下一段也可能以“这”开头
  const follower = paragraphs.length < section.paragraphs.length ? paragraphs[u.p] : undefined;
  if (follower && !HEADING.test(follower) && POINTING.test(follower.trim())) return '下一段接着它说，删了就不知所指';
  return { paragraphs: kept, takeaway: section.takeaway };
}

/** 逐句删；guard 不同意的不删。直接改 sections，返回删了哪些、哪些没能删 */
export function cutAll(items: Swept[], sections: Section[], guard: Guard): { cut: Swept[]; kept: Swept[] } {
  const cut: Swept[] = [];
  const kept: Swept[] = [];
  for (const x of items) {
    const next = cutSentence(sections[x.chapter], x.text);
    const reason = typeof next === 'string' ? next : guard(x.chapter, next);
    if (reason) { kept.push({ ...x, why: reason }); continue; }
    Object.assign(sections[x.chapter], next);
    cut.push(x);
  }
  return { cut, kept };
}

/** 去掉“暂不展开”“后文再说”这样的分句后剩下的话；剩下的不成句时返回空 */
export function withoutArrangement(sentence: string): string {
  const end = /[。！？!?][”’」』）)]*$/.exec(sentence)?.[0] ?? '';
  const parts = sentence.slice(0, sentence.length - end.length).replace(/（[^（）]*）/g, (x) => (ARRANGE.test(x) ? '' : x)).split(/(?<=[，,；;])/);
  const talk = parts.map((x) => ARRANGE.test(x));
  if (!talk.includes(true)) return parts.join('') + end;
  let rest = parts.filter((_, i) => !talk[i]).join('').replace(/[，,；;]\s*$/, '').trim();
  // 另一半去掉了，“虽然”“但”就没有着落
  rest = talk[0] ? rest.replace(LINK, '') : rest.replace(/^((?:[-*+]|\d+[.、)])?\s*)(?:虽然|尽管)/, '$1');
  const core = normalizeQuote(rest);
  return core.length < 10 || /^(?:关于|对于|至于|如果|因为|由于|如何|怎么|为什么)/.test(core) ? '' : rest + (end || '');
}

/** 谈章节安排的话：能只去掉半句的去掉半句，否则整句删 */
export function dropArrangements(sections: Section[], chapters: number[], guard: Guard): { cut: Swept[]; kept: Swept[] } {
  const out = { cut: [] as Swept[], kept: [] as Swept[] };
  for (const chapter of chapters) for (const u of sentenceUnits(sections[chapter])) {
    if (!ARRANGE.test(u.text) || u.row) continue;
    const item = { chapter, text: u.text, why: '谈章节安排' };
    const short = withoutArrangement(u.text);
    const s = sections[chapter];
    if (short && short !== u.text) {
      const swap = (p: string) => p.replace(u.text, () => short);
      const next = { paragraphs: s.paragraphs.map(swap), takeaway: swap(s.takeaway) };
      const reason = guard(chapter, next);
      if (!reason) { Object.assign(s, next); out.cut.push(item); } else out.kept.push({ ...item, why: reason });
      continue;
    }
    const result = cutAll([item], sections, guard);
    out.cut.push(...result.cut);
    out.kept.push(...result.kept);
  }
  return out;
}

const DIGITS = '一二三四五六七八九十';
const ROW = /(?:表(?:格)?(?:的|中|里)?的?)?(?:第\s*(\d+|[一二三四五六七八九十])|(最后一|末|最末一)|(首))行(?:的|是|即|就是|那个|里的?)?/g;
/** “最后一行「甲」”与它前面那张表对不上：表里有甲的只去掉“最后一行”，没有的整句要删。返回要改的句子 */
export function wrongRows(section: Section): { text: string; next: string }[] {
  let rows: string[] = [];
  const found: { text: string; next: string }[] = [];
  const units = sentenceUnits(section);
  for (const [k, u] of units.entries()) {
    if (u.row) {
      const last = units[k - 1];
      if (!last?.row || last.p !== u.p || last.line !== u.line - 1) rows = [];
      rows.push(normalizeQuote(u.text));
      continue;
    }
    if (!rows.length || u.p < 0) continue;
    let gone = false;
    const names = rows.map((r) => r);
    const next = u.text.replace(ROW, (whole, n: string | undefined, end: string | undefined, _first: string | undefined, at: number) => {
      const index = n ? (/^\d+$/.test(n) ? Number(n) : DIGITS.indexOf(n) + 1) - 1 : end ? rows.length - 1 : 0;
      const said = /^\s*[「“"]([^」”"]{2,40})[」”"]/.exec(u.text.slice(at + whole.length))?.[1];
      if (index >= rows.length) { gone = true; return whole; }
      if (!said || names[index].includes(normalizeQuote(said))) return whole;
      if (names.some((r) => r.includes(normalizeQuote(said)))) return '';
      gone = true;
      return whole;
    });
    // “前五行”比整张表还多
    const many = /前\s*(\d+|[二三四五六七八九十])\s*行/.exec(u.text)?.[1];
    if (many && (/^\d+$/.test(many) ? Number(many) : DIGITS.indexOf(many) + 1) > rows.length) gone = true;
    if (gone) found.push({ text: u.text, next: '' });
    else if (next !== u.text) found.push({ text: u.text, next });
  }
  return found;
}

/** 重复段落里具体是哪几句：大半的字在归属处原样出现，或换了几个字又说一遍 */
export function repeatedSentences(sections: Section[], owned: Owned[]): Swept[] {
  const from = (chapter: number, paragraph: number, source: string, why: string): Swept[] =>
    sentenceUnits({ paragraphs: [sections[chapter].paragraphs[paragraph - 1]], takeaway: '' }).filter((u) => !u.row && coverage(u.text, source) >= 0.6).map((u) => ({ chapter, text: u.text, why }));
  const list = [
    ...copiedPassages(sections, owned).flatMap((x) => from(x.chapter, x.paragraph, sections[x.owner].paragraphs.join('\n'), '与第 ' + (x.owner + 1) + ' 章重复')),
    ...repeatedInside(sections).flatMap((x) => from(x.chapter, x.paragraph, sections[x.chapter].paragraphs.slice(0, x.paragraph - 1).join('\n'), '与本章前面重复')),
    ...restated(sections).map((x) => ({ chapter: x.chapter, text: x.text, why: '与本章前面说的一样' })),
  ];
  return [...new Map(list.map((x) => [x.chapter + '\n' + x.text, x])).values()];
}

/** 一轮删改可能露出新的问题，最多做这么多轮；全部由代码做，不用模型 */
const ROUNDS = 3;
/** 只查 chapters 这几章；talk 为假（用户要的就是策划方案）时不查谈安排的话 */
export function sweep(sections: Section[], chapters: number[], owned: Owned[], guard: Guard, talk: boolean): SweepResult {
  const out: SweepResult = { cut: [], kept: [], split: 0 };
  for (let round = 0; round < ROUNDS; round++) {
    const before = out.cut.length;
    // 没能删的每轮都会再碰到，以最后一轮为准
    out.kept = [];
    const add = (x: { cut: Swept[]; kept: Swept[] }) => { out.cut.push(...x.cut); out.kept.push(...x.kept); };
    if (talk) add(dropArrangements(sections, chapters, guard));
    for (const chapter of chapters) for (const x of wrongRows(sections[chapter])) {
      const item = { chapter, text: x.text, why: '说的第几行与表格不符' };
      if (!x.next) { add(cutAll([item], sections, guard)); continue; }
      sections[chapter].paragraphs = sections[chapter].paragraphs.map((p) => p.replace(x.text, () => x.next));
      out.cut.push(item);
    }
    add(cutAll(repeatedSentences(sections, owned).filter((x) => chapters.includes(x.chapter)), sections, guard));
    if (out.cut.length === before) break;
  }
  out.split = chapters.reduce((n, i) => n + splitLong(sections[i]), 0);
  return out;
}
