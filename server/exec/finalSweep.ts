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

const PLACE = '(?:前文|(?<!以)上文|后文|(?<!上)下文|(?:上|下|前|后)一个?(?:章|讲|节|部分)|(?:前|后|下|上)面?(?:几|[二两三四五])(?:章|讲|节|个部分)|第[一二三四五六七八九十]+(?:章|讲|部分))';
/** 只在分句开头或“是”后面去掉：“对应上一节讨论的情况”去掉定语就成了半句“对应情况”。只是名词前面的定语：“前文讨论的六种误差”“用于讲座说明的模型”，去掉定语，内容一字不动 */
const MODIFIER = new RegExp('(?<=^|[，,。；;：:！!？?、（(\\n]|是)(?:' + PLACE + '(?:中|里)?(?:会|将|要|所|再|还|已经|已|曾)*(?:讨论|讲|提|介绍|说|展开|分析|回答|解释|列出|列|述|给出|谈)?(?:过|到|清)?的|用于(?:这[场个次])?(?:讲座|演讲稿?|本讲|课程)(?:的)?(?:说明|讲解|展示)的)(?!(?:内容|问题|话题|主题|重点|任务|部分|事|例子)?(?:[，,。；;！!？?]|是|$))(?=[\\p{Script=Han}「“A-Za-z])', 'gu');
/** 必要的限定：连着谈安排的话也不能跟着删 */
const LIMIT = /并非|不是|简化|仅(?:为|是|供)|只是|不代表|不等于|近似|假设|推测|可能|未必|\d/;
/** 成对的说法缺了一半就不成句 */
const PAIR = /不仅|不只|不但|不是|既(?!然)|虽然|尽管|与其|一方面|如果|因为|由于|只要|只有|无论|除了|当[^，]*时/;
const ALL_ARRANGE = new RegExp(ARRANGE.source, 'g');
/** 去掉谈安排的词之后几乎不剩内容，也没有带着限定 */
const empty = (s: string) => !LIMIT.test(s) && normalizeQuote(s.replace(ALL_ARRANGE, '')).length <= 8;

/**
 * 去掉一句里谈章节安排的话。先只去掉定语；再看能不能去掉只谈安排的分句，剩下的必须仍是完整的句子；
 * 整句都只在谈安排的返回空，表示可以整句删。没有把握的返回 undefined，原句保留：宁可留一句谈安排的话，也不留残句
 */
export function withoutArrangement(sentence: string): string | undefined {
  const s = sentence.replace(MODIFIER, '').replace(/（[^（）]*）/g, (x) => (ARRANGE.test(x) && empty(x) ? '' : x));
  // 去掉定语后只剩几个字（“这是主线。”），没头没尾，整句删
  if (!ARRANGE.test(s)) return s !== sentence && normalizeQuote(s).length < 8 && !LIMIT.test(s) ? '' : s;
  const end = /[。！？!?][”’」』）)]*$/.exec(s)?.[0] ?? '';
  const parts = s.slice(0, s.length - end.length).split(/(?<=[，,；;])/);
  const talk = parts.map((x) => ARRANGE.test(x));
  if (parts.every((x) => empty(x)) && normalizeQuote(s.replace(ALL_ARRANGE, '')).length <= 12) return '';
  // 谈安排的分句里还有别的内容，去掉就丢了
  if (parts.some((x, i) => talk[i] && !empty(x))) return undefined;
  const first = talk.indexOf(true);
  // 只去掉句首或句末连着的几个分句，夹在中间的不动
  const tail = talk.slice(first).every(Boolean);
  const head = !tail && talk.slice(0, talk.lastIndexOf(true) + 1).every(Boolean);
  if (!tail && !head) return undefined;
  let rest = parts.filter((_, i) => !talk[i]).join('').replace(/[，,；;]\s*$/, '').trim();
  // “虽然甲很重要，但这里不展开”：两半的连接词一起去掉
  rest = tail ? rest.replace(/^((?:[-*+]|\d+[.、)])?\s*)(?:虽然|尽管)/, '$1') : rest.replace(LINK, '');
  const core = normalizeQuote(rest);
  const broken = core.length < 10 || PAIR.test(rest) || /(?:的|是|把|将|和|与|在|对|——|[：:、])$/.test(rest) || /^(?:关于|对于|至于|如何|怎么|为什么)/.test(core) || (head && /^(?:都|也|才|就|却|最终|必须|应当|并|而|是)/.test(core));
  return broken ? undefined : rest + end;
}

/** 只是回指前面讲过的内容，读得通：提示用户即可，不算未达标 */
export const looksBack = (s: string) => /前文|上文|(?:上|前)一|前面|第[一二三四五六七八九十]+(?:章|讲|部分)/.test(s);
/** 带着必要限定的句子，不能因为口吻删掉 */
export const limited = (s: string) => LIMIT.test(s);

/** 谈章节安排的话：能只去掉几个字的只去掉几个字，整句都在谈安排的才整句删 */
export function dropArrangements(sections: Section[], chapters: number[], guard: Guard): { cut: Swept[]; kept: Swept[] } {
  const out = { cut: [] as Swept[], kept: [] as Swept[] };
  for (const chapter of chapters) for (const u of sentenceUnits(sections[chapter])) {
    if (!ARRANGE.test(u.text) || u.row) continue;
    const item = { chapter, text: u.text, why: '谈章节安排' };
    const short = withoutArrangement(u.text);
    const s = sections[chapter];
    if (short === undefined) { out.kept.push({ ...item, why: '里面还有别的内容，去掉会留下半句话' }); continue; }
    if (short) {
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
