/**
 * 先有依据，再写作。两道关口都由审核模型逐条指明依据，由代码核实并执行：
 * 1 大纲依据核对：写正文之前，逐章看分到的资料能不能支撑这一章要回答的问题；撑不住的不立章，只撑得住一部分的收窄题目和结论。
 * 2 逐句核对：写完一章，每句话都要归类并指明依据在资料的哪一行；没有依据的删掉，说错的只替换那一句。
 *
 * 不整章重写：重写一次就可能带进新的编造，原来对的句子也会跟着变。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { pieceGroups, type ChapterContract, type OutlineContract, type Pieces } from './outlineContract.ts';
import { normalizeQuote, unsourcedNumbers } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
type Item = ChapterContract & { heading: string; focus: string; cards: number[]; keep?: number };
type Outline = OutlineContract & { outline: Item[] };
/** 资料不够、因此没有写的内容；写进交付说明，让用户知道该补什么 */
export type Gap = { topic: string; missing: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// ———————————————— 篇幅 ————————————————

/** 每条要点能支撑的正文字数：原文越详细能展开得越多，但不超过这个范围 */
const CARD_WORDS = [80, 600] as const;
/**
 * 按资料的详细程度估算每条要点能写多少字；外文资料同样的字符数包含的内容少得多。
 * cards 只算分到各章的要点，没用到的不占名额；firm 表示用户写明“不少于”多少字，允许讲得更细
 */
export function wordsPerCard(docs: UploadedDocumentContext[], cards: number, firm = false): number {
  const all = docs.map((d) => d.fullText).join('\n');
  const chinese = (all.match(/[\u4e00-\u9fa5]/g) ?? []).length / Math.max(1, all.length);
  const each = (all.length * (chinese > 0.2 ? 0.5 : 0.25) * (firm ? 1.6 : 1)) / Math.max(1, cards);
  return Math.round(Math.max(CARD_WORDS[0], Math.min(CARD_WORDS[1], each)));
}

// ———————————————— 大纲依据核对 ————————————————

export type Support = { n: number; level: 'full' | 'part' | 'none'; heading: string; focus: string; claim: string; missing: string };

export function supportRequest(d: Outline, evidenceOf: (i: number) => string, chapters: number[], whole: string, thesis = '') {
  return '返回单个 JSON 对象 {"chapters":[{"n":1,"support":"full|part|none","heading":"","focus":"","claim":"","missing":""}],"thesis":""}，chapters 里下面每章一项。核对大纲依据：' +
    '写作时只能用资料里的内容，逐章判断资料够不够回答这一章的问题、推不推得出它的结论。\n' +
    'full：问题和结论都有依据。part：只撑得住一部分，把 heading、focus、claim 收窄到资料能直接支撑的程度，标题也不能再提资料撑不住的部分，focus 写成一个问题，claim 里不写资料没有的数字、日期、时间表、预算、指标和预测。' +
    'none：资料基本没有谈这件事，硬写只能编，例如资料只讲技术现状，章节却要给出投资时间表。part 和 none 都在 missing 里用一句话写明还缺什么资料，这句话会直接给用户看：只说缺哪方面的内容，不提章节、结论、要点、依据、稿件这些写作安排。' +
    (thesis ? '全文的中心论点是「' + thesis + '」，超出资料时在 thesis 里写收窄后的一句，没有超出就留空。' : '') +
    '资料提到过这个话题，不等于能支撑这个结论；拿不准时选低的一档。引用文字用「」，不要用英文双引号。\n' +
    chapters.map((i) => {
      const c = d.outline[i];
      return '第' + (i + 1) + '章 ' + c.heading + '\n要回答：' + c.focus + '\n预定结论：' + (c.claim ?? '无') + '\n分到的依据：\n' + (evidenceOf(i) || '（没有分到要点）');
    }).join('\n\n') + (whole ? '\n\n资料全文\n' + whole : '');
}

/** 缺料说明要给用户看，混进了写作流程用语的整句换掉 */
const INTERNAL = /预定|本章|该章|章节|成稿|稿件|要点|大纲|论断|删去|删掉|收窄|分到|依据不足|这条依据/;
const plainMissing = (x: Support) =>
  x.missing && !INTERNAL.test(x.missing) ? x.missing : x.level === 'none' ? '资料没有谈到' : '资料只够说明其中一部分';

/**
 * 长资料判缺之前先查一遍：审核模型当时只看到分给这一章的要点，资料别处可能写着。
 * whole 是带行号的资料全文；放不下时只查其余要点
 */
export function lookupRequest(d: Outline, weak: Support[], points: string, whole: string) {
  return '返回单个 JSON 对象 {"found":[{"n":1,"cards":[要点编号],"quotes":[{"claim":"转述","quote":"逐字原文"}]}]}。资料补查：下面几章初步判断资料不够，请到全部要点' + (whole ? '和资料全文' : '') + '里再找一遍。' +
    'cards 写能直接回答这一章问题的要点编号；' + (whole ? '要点里没有、资料全文里有的，写进 quotes，每章最多 6 条，quote 逐字抄同一行里的 8 到 80 个字，claim 用一句话如实转述；' : 'quotes 留空；') +
    '只是话题相近、回答不了问题的不要写，找不到就都留空。引用文字用「」，不要用英文双引号。\n' +
    weak.map((x) => { const c = d.outline[x.n - 1]; return '第' + x.n + '章 ' + c.heading + '\n要回答：' + c.focus + '\n初步判断缺少：' + (x.missing || '未说明'); }).join('\n\n') +
    '\n\n全部要点\n' + points + (whole ? '\n\n资料全文\n' + whole : '');
}
export type Lookup = { n: number; cards: number[]; quotes: { doc: number; line: number; claim: string; quote: string }[] };
/** 编号必须存在，原文必须能在某一行里找到；doc 和 line 由代码定位，从 1 起 */
export function parseLookup(data: any, chapters: number[], ids: number[], docs: UploadedDocumentContext[]): Lookup[] {
  if (!Array.isArray(data?.found)) throw Error('没有给出补查结果');
  const lines = docs.map((d) => d.fullText.split('\n').map(normalizeQuote));
  return data.found.flatMap((x: any): Lookup[] => {
    const n = Number(x?.n);
    if (!chapters.includes(n - 1)) return [];
    const quotes = (Array.isArray(x.quotes) ? x.quotes : []).slice(0, 6).flatMap((q: any) => {
      const claim = str(q?.claim, 120);
      const quote = str(q?.quote, 100);
      const key = normalizeQuote(quote);
      if (!claim || key.length < 6 || unsourcedNumbers(claim, docs, '').length) return [];
      const doc = lines.findIndex((all) => all.some((l) => l.includes(key)));
      return doc < 0 ? [] : [{ doc: doc + 1, line: lines[doc].findIndex((l) => l.includes(key)) + 1, claim, quote }];
    });
    const cards = [...new Set<number>((Array.isArray(x.cards) ? x.cards : []).map(Number))].filter((id) => ids.includes(id));
    return cards.length || quotes.length ? [{ n, cards, quotes }] : [];
  });
}

/** strict：选了 part 却没写收窄后的问题和结论，或没说缺什么，都退回重答 */
export function parseSupport(data: any, chapters: number[], strict = false): Support[] {
  const items = Array.isArray(data?.chapters) ? data.chapters : [];
  const found = chapters.flatMap((i): Support[] => {
    const x = items.find((c: any) => Number(c?.n) === i + 1);
    if (!x || !['full', 'part', 'none'].includes(x.support)) return [];
    return [{ n: i + 1, level: x.support, heading: str(x.heading, 80), focus: str(x.focus, 240), claim: str(x.claim, 160), missing: str(x.missing, 160) }];
  });
  if (found.length !== chapters.length) throw Error('没有逐章给出依据核对结果');
  const empty = found.filter((x) => (x.level === 'part' && (!x.focus || !x.claim)) || (x.level !== 'full' && !x.missing));
  if (strict && empty.length) throw Error('第 ' + empty.map((x) => x.n).join('、') + ' 章没有写收窄后的内容或缺什么资料');
  return found;
}

/**
 * 按核对结果收窄或撤掉章节。沿用的旧章不动；分篇交付时不撤掉某一篇仅有的一章；至少留一章。
 * hasNumbers：代码能查出结论里有资料没有的数字时，即使模型说依据充分也不采用这条结论
 */
export function applySupport<T extends Outline>(d: T, support: Support[], unsourced: (s: string) => boolean, pieces?: Pieces): { draft: T; gaps: Gap[] } {
  const gaps: Gap[] = [];
  const clean = (s: string) => (s && !unsourced(s) ? s : '');
  let items = d.outline.map((c, i) => {
    const x = support.find((s) => s.n === i + 1);
    if (c.keep !== undefined) return { c, from: i, drop: false };
    // 没有核对结果时，也不能带着查不到出处的数字去写
    const claim = x && x.level !== 'full' ? clean(x.claim) : clean(c.claim ?? '');
    if (x && x.level !== 'full') gaps.push({ topic: c.heading || c.focus, missing: plainMissing(x) });
    if (!x || x.level === 'full') return { c: { ...c, claim: claim || undefined }, from: i, drop: false };
    // 撤不掉的章节也不能再按原来的结论去论证
    return { c: { ...c, heading: clean(x.heading) || c.heading, focus: clean(x.focus) || c.focus, claim: claim || undefined }, from: i, drop: x.level === 'none' };
  });
  for (const x of [...items]) {
    if (!x.drop) continue;
    const rest = items.filter((y) => y !== x);
    // 撤掉后某一篇的章数会不够的不撤，只收窄
    const now = pieceGroups(pieces, items.map((y) => y.c));
    const left = pieceGroups(pieces, rest.map((y) => y.c));
    if (rest.length && (!pieces || left!.every((g, k) => g.length >= Math.min(pieces.chapters, now![k].length)))) items = rest;
  }
  // 撤掉章节后，前后呼应里的章号要跟着变
  const at = new Map(items.map((x, i) => [x.from + 1, i + 1]));
  const hooks = d.hooks?.flatMap((h) => (at.has(h.raise) && at.has(h.close) ? [{ ...h, raise: at.get(h.raise)!, close: at.get(h.close)! }] : []));
  return { draft: { ...d, ...(hooks ? { hooks } : {}), outline: items.map((x) => x.c) }, gaps };
}

// ———————————————— 逐句核对 ————————————————

/** 一句话在稿件里的位置；p 为 -1 时是章末结论 */
export type Unit = { n: number; p: number; line: number; start: number; end: number; text: string; row: boolean };
const HEADING = /^\s*#{1,6}\s/;
const RULE = /^\s*\|?[\s:|-]+\|?\s*$/;
const FENCE = /^\s*(?:`{2,}|~{3,})/;
const BULLET = /^\s*(?:>\s*)?(?:[-*+]|\d+[.、)])\s+/;
/** 建议的标记；带了它读者就知道这不是资料里的说法 */
const LABEL = '本文建议';
const LABELLED = /本文(?:建议|归纳|推断|判断)/;
/** 劝读者做什么才叫建议；其余的个人看法标成判断 */
const labelOf = (s: string) => (/应该?(?!用)|建议|需要?|务必|优先|不要|避免|可以(?:先|考虑)/.test(s) ? LABEL : '本文判断');

/** 引号里有几句话时不从中间切开：切成两半后引号不配对，原话会被当成没有依据删掉。引号一直没配上的照旧按句切 */
function keepQuotes(parts: string[]): string[] {
  const open = (s: string) => [['「', '」'], ['“', '”']].some(([l, r]) => s.split(l).length > s.split(r).length);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let end = i;
    let whole = parts[i];
    while (open(whole) && end + 1 < parts.length) whole += parts[++end];
    if (end > i && !open(whole)) { out.push(whole); i = end; } else out.push(parts[i]);
  }
  return out;
}

/** 把一章拆成可逐句核对的单位：叙述按句，列表项和表格行整行；小标题、表头和代码块不查 */
export function sentenceUnits(section: Section): Unit[] {
  const units: Unit[] = [];
  const add = (p: number, line: number, start: number, text: string, row = false) => {
    const lead = text.length - text.trimStart().length;
    const body = text.trim();
    // 单独的标点或加粗记号不成句
    if (/[\p{L}\p{N}]/u.test(body)) units.push({ n: units.length + 1, p, line, start: start + lead, end: start + lead + body.length, text: body, row });
  };
  const prose = (p: number, line: number, text: string) => {
    let at = 0;
    // 句号后面的引号、括号、来源标注归前一句
    for (const s of keepQuotes(text.match(/[^。！？!?]+(?:[。！？!?]+(?:[”’」』）)]|\s*\[(?:资料|数据)\d+\]|\*\*)*|$)/g) ?? [text])) {
      add(p, line, text.indexOf(s, at), s);
      at = text.indexOf(s, at) + s.length;
    }
  };
  section.paragraphs.forEach((paragraph, p) => {
    if (FENCE.test(paragraph)) return;
    const lines = paragraph.split('\n');
    lines.forEach((l, k) => {
      if (!l.trim() || HEADING.test(l)) return;
      if (/^\s*\|/.test(l)) {
        if (!RULE.test(l) && !RULE.test(lines[k + 1] ?? 'x')) add(p, k, 0, l, true);
      } else if (BULLET.test(l)) add(p, k, 0, l);
      else prose(p, k, l);
    });
  });
  if (section.takeaway.trim()) prose(-1, 0, section.takeaway);
  return units;
}

export function sentenceRequest(units: Unit[], whole: boolean, notes = '') {
  return '返回单个 JSON 对象 {"sentences":[{"n":1,"quote":"","kind":"fact|link|advice|wrong|none","new":""}]}。逐句核对下面稿件里编了号的每一句，一句都不能漏，按编号顺序写。\n' +
    '每句先在依据里找出直接支撑它的那句原文，逐字抄 5 到 20 个词（中文 8 到 40 字）写进 quote，不翻译、不改写、不拼接，再判断 kind；找不到就留空。只是话题相同不算支撑：把 quote 单独读一遍，得不出稿件这句话的，不能选 fact。原文只点了名（例如只说某项是难题），稿件却写出它的原因、过程、现象或后果的，多出来的部分就是没有依据；以“资料显示”“研究指出”开头的也一样要查。\n' +
    'fact：quote 能直接得出这句话，意思、范围和语气都相符。link：小标题下的引导、过渡，或只概括本章前文已有的内容，没有新事实。' +
    'advice：建议读者怎么做，或明说是作者自己判断的话。讲事物本身怎样、为什么、会导致什么的，再像推论也不是 advice，按 fact、wrong 或 none 判断。' +
    'wrong：与资料相反、夸大、丢了“可能、部分”等限定、数字或归属写错；在 new 里写改正后的整句，只用资料里的内容，保留原来的格式，quote 照写。' +
    'none：' + (whole ? '资料全文里找不到依据的事实、数字、日期、案例、因果、机理或评价；你自己知道是对的、但资料没写的，也选它。' : '给出的段落里找不到依据；段落不是全文，拿不准时也选它，稍后会对照全文再查。') +
    '资料没有写明是谁说的，稿件却写成客户、某方或某人的态度、要求或决定的，选 wrong，在 new 里去掉这个归属。一句里有一部分没有依据的，选 wrong，在 new 里只留有依据的部分。new 是给读者看的正文，不要写“给出的段落里未提及”这类核对过程的话。稿件自己说过不算依据。引用文字用「」，不要用英文双引号。' + notes + '\n待核对的稿件（不是依据）\n' +
    units.map((u) => '[' + u.n + '] ' + u.text).join('\n') + '\n';
}

/**
 * 交代写作过程的话：模型只看到部分原文，读者看不懂“给出的段落”，“没有列出”也常常不对。
 * 改句时在这里就拦下；写作时和定稿前的清理见 polish.ts
 */
export const PROCESS = /(?:给出|提供|给定)的?(?:段落|片段|引文)|资料(?:未|没有)提供[^。！？\n]{0,24}(?:的情况下|编造)|为其编造内容|所给(?:的)?(?:段落|片段|引文|依据|原文|材料|资料)|此处列全|不做补全|(?:段落|片段|引文|原文|依据[中里]|材料[中里])(?:中|里)?并?(?:未|没有?)(?:完整|逐一|全部)?(?:提及|提到|说明|写明|列出|列全|给出)/;

/** 改写后的句子漏了来源标注时，沿用原句的 */
const keepCitations = (old: string, next: string) => {
  const marks = old.match(/\[(?:资料|数据)\d+\]/g);
  return !marks || /\[(?:资料|数据)\d+\]/.test(next) || !next ? next : next.replace(/[。！？!?]?$/, (end) => marks.join('') + end);
};

/**
 * 逐句核对的回复很长，一句里有没转义的引号就会让整个 JSON 读不出来。读不出时按“{"n":”逐条取，坏掉的只丢这一条里的字段。
 */
export function sentencesObject(raw: string, parse: (s: string) => unknown): any {
  try { return parse(raw); } catch (error) {
    const items = raw.split(/(?=\{\s*"n"\s*:)/).slice(1).flatMap((x) => {
      const n = /"n"\s*:\s*"?(\d+)/.exec(x), kind = /"kind"\s*:\s*"(\w+)"/.exec(x);
      if (!n || !kind) return [];
      const quote = /"quote"\s*:\s*"([\s\S]*?)"\s*,\s*"kind"/.exec(x)?.[1] ?? '';
      return [{ n: Number(n[1]), kind: kind[1], quote, new: /"new"\s*:\s*"([\s\S]*)"\s*\}/.exec(x)?.[1] ?? '' }];
    });
    if (!items.length) throw error;
    return { sentences: items };
  }
}

/** 清单里的一项：带加粗或冒号名称的列表项、“第一种……”，或点名了必讲内容的句子。整条删掉就会漏项 */
export const isItem = (s: string, must: string[] = []): boolean => {
  const key = normalizeQuote(s);
  return /^\s*(?:[-*+]|\d+[.、)])\s+(?:\*\*[^*]{2,40}\*\*|[^：:。]{2,24}[：:])/.test(s) || /^[\s*]*第[一二三四五六七八九十\d]+(?:个|种|类|项|点|步|层|条|[，、：:])/.test(s) ||
    must.some((x) => key.includes(normalizeQuote(x)));
};
/** 清单条目删之前再要一次：只去掉没有依据的分句 */
export const trimRequest = (items: string[]) =>
  '返回单个 JSON 对象 {"edits":[{"n":1,"quote":"","new":""}]}，每条一项。下面是清单里的条目，因为有一部分没有依据，原本要整条删掉。请只去掉没有依据的分句或例子，保留名称和有依据的说明，写成通顺完整的一条，原来的列表符号和加粗照旧，写进 new；' +
  'quote 逐字抄依据里支撑它的一句原文。不添加新内容；连名称和说明都找不到依据的，new 留空。引用文字用「」，不要用英文双引号。\n条目\n' + items.map((x, k) => '[' + (k + 1) + '] ' + x).join('\n') + '\n';
/** 只收变短了、依据抄得出、没带进新数字的改法 */
export function parseTrims(data: any, items: string[], docs: UploadedDocumentContext[], prompt: string): Map<number, string> {
  if (!Array.isArray(data?.edits)) throw Error('缺少 edits');
  const sources = docs.map((d) => normalizeQuote(d.fullText));
  const out = new Map<number, string>();
  for (const x of data.edits) {
    const k = Number(x?.n) - 1;
    const next = str(x?.new, 600);
    const quote = normalizeQuote(str(x?.quote, 300));
    if (!items[k] || !next || next.includes('\n') || PROCESS.test(next) || quote.length < 6 || !sources.some((s) => s.includes(quote))) continue;
    if (normalizeQuote(next).length >= normalizeQuote(items[k]).length || unsourcedNumbers(next, docs, prompt).length) continue;
    out.set(k, next);
  }
  return out;
}

/**
 * 资料里与稿件各句用词最接近的行。只按要点行号取段落时，常漏掉句子真正的出处，
 * 有依据的话会被误当成疑点，再到全文核对里返工。
 */
export function nearestLines(docs: UploadedDocumentContext[], texts: string[], limit: number): string {
  const pairs = (s: string) => { const key = normalizeQuote(s); return new Set(Array.from({ length: Math.max(0, key.length - 1) }, (_, i) => key.slice(i, i + 2))); };
  const lines = docs.flatMap((d, doc) => d.fullText.split('\n').flatMap((text, k) => (normalizeQuote(text).length >= 6 ? [{ doc, k, text }] : [])));
  const index = new Map<string, number[]>();
  lines.forEach((l, i) => { for (const p of pairs(l.text)) index.set(p, [...(index.get(p) ?? []), i]); });
  // 每句最接近的在前，轮流取，句子再多也人人有份
  const ranked = texts.map((t) => {
    const score = new Map<number, number>();
    for (const p of pairs(t)) {
      const at = index.get(p) ?? [];
      // 到处都有的词说明不了什么
      for (const i of at) score.set(i, (score.get(i) ?? 0) + Math.log(1 + lines.length / at.length));
    }
    return [...score].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([i]) => i);
  });
  const picked = new Set<number>();
  let used = 0;
  for (const round of [0, 1]) for (const r of ranked) {
    const i = r[round];
    if (i === undefined || picked.has(i)) continue;
    const size = Math.min(400, lines[i].text.length) + 8;
    if (used + size > limit) continue;
    picked.add(i);
    used += size;
  }
  return [...picked].sort((a, b) => a - b).map((i) => (docs.length > 1 ? '资料 ' + (lines[i].doc + 1) + ' ' : '') + 'L' + (lines[i].k + 1) + ' ' + lines[i].text.slice(0, 400)).join('\n');
}

export type Verdict = { n: number; kind: 'fact' | 'link' | 'advice' | 'wrong' | 'none'; next: string };
/** 说有依据却抄不出资料里真实存在的原文，不算有依据 */
/** 模型有时把“没有超出、无需收窄”这类答话写进 thesis，不能当成论点 */
export const narrowedThesis = (s: string) => (/中心论点|无需|不需要|不用收窄|没有超出|未超出|支撑范围|资料范围/.test(s) ? '' : s);

export function parseSentences(data: any, units: Unit[], docs: UploadedDocumentContext[]): Verdict[] {
  if (!Array.isArray(data?.sentences)) throw Error('缺少 sentences');
  const sources = docs.map((d) => normalizeQuote(d.fullText));
  const real = (v: unknown) => {
    // 省略号两侧分别核对；太短的片段到处都有，不算依据
    const parts = String(v ?? '').split(/…+|\.{3,}/).map(normalizeQuote).filter(Boolean);
    return parts.join('').length >= 6 && sources.some((s) => parts.every((x) => s.includes(x)));
  };
  const known = new Set(units.map((u) => u.n));
  const out = new Map<number, Verdict>();
  for (const x of data.sentences) {
    const n = Number(x?.n);
    if (!known.has(n) || out.has(n) || !['fact', 'link', 'advice', 'wrong', 'none'].includes(x?.kind)) continue;
    const cited = real(x.quote);
    const next = x.kind === 'wrong' && cited ? str(x.new, 600) : '';
    // 改写成“给出的段落里未提及”，说的其实是没找到依据，按没找到处理
    const process = PROCESS.test(next);
    out.set(n, { n, kind: (x.kind === 'fact' && !cited) || process ? 'none' : x.kind, next: process ? '' : next });
  }
  return [...out.values()];
}

/** 改正后的句子也要核对：取出来，让审核模型再看一遍 */
export const correctedUnits = (units: Unit[], verdicts: Verdict[]): Unit[] =>
  verdicts.flatMap((v) => {
    const u = v.kind === 'wrong' && v.next && units.find((x) => x.n === v.n);
    return u ? [{ ...u, text: v.next }] : [];
  });
/** 改过仍站不住的句子不再改第二次，直接删 */
export const settleCorrections = (verdicts: Verdict[], checked: Verdict[], whole: boolean): Verdict[] =>
  verdicts.map((v) => {
    const again = v.kind === 'wrong' && v.next ? checked.find((c) => c.n === v.n)?.kind : undefined;
    return again === 'wrong' || (again === 'none' && whole) ? { ...v, next: '' } : v;
  });

export type Edited = { removed: string[]; /** 每个被删句的前一句，修补断点时用来定位 */ after: string[]; replaced: number; labelled: number; doubts: string[]; section: Section };
const NO_CLAIM = /[？?][”’」』）)]*$|^(?:下面|接下来|接着|首先|先|最后|这一(?:章|讲|节)|本(?:章|讲|节))[^，。]{0,24}(?:看|说|讲|谈|讨论|介绍|展开|回答)[^，。]{0,16}[。：:]?$/;
/** 只剩“结论：”这类字样或标点时算空 */
const solidText = (s: string) => (/[\p{L}\p{N}]/u.test(s.replace(/结论/g, '')) ? s : '');

/** 章末结论被删空后，从留下的、已核对过的句子里重拟；章名若还写着被删的论断也一并改 */
export function concludeRequest(heading: string, focus: string, units: Unit[], removed: string[], problem = '') {
  return '返回单个 JSON 对象 {"from":[句子编号],"takeaway":"","heading":""}。重拟本章结论：原来的结论' + (removed.length ? '没有依据，已删掉' : '缺失') + '。只根据下面留下的句子写一句具体的结论，不超过 120 字，from 写它出自哪几句；不添加句子里没有的内容，留下的句子回答不了本章的问题就如实说到哪一步，得不出结论时 takeaway 留空。写完通读一遍：主谓完整、读得通，与留下的每一句都不矛盾，原句有“可能、未必”等限定的照样保留。' +
    '章名里还写着已删掉的说法、留下的句子撑不住的，在 heading 里写改后的章名，不带序号；没有问题就留空。引用文字用「」，不要用英文双引号。\n章名：' + heading + '\n本章要回答：' + focus +
    '\n已删掉的说法：' + (removed.map((x) => '「' + x + '」').join('') || '无') + '\n留下的句子\n' + units.map((u) => '[' + u.n + '] ' + u.text).join('\n') + (problem ? '\n上次写的结论有问题，请重写：' + problem : '');
}
/** 重拟的结论没有经过逐句核对，单独看一遍通不通、和正文矛不矛盾 */
export const conclusionCheck = (takeaway: string, units: Unit[]) =>
  '返回单个 JSON 对象 {"ok":true,"problem":""}。检查重拟的结论：读不通、前后分句说不圆，或与正文任何一句矛盾、说得比正文更满的，ok 填 false，problem 用一句话说明。引用文字用「」，不要用英文双引号。\n结论：' + takeaway +
  '\n正文\n' + units.map((u) => u.text).join('\n');
export function parseConclusion(data: any, units: Unit[], unsourced: (s: string) => boolean): { takeaway: string; heading: string } {
  const from = (Array.isArray(data?.from) ? data.from : []).map(Number).filter((n: number) => units.some((u) => u.n === n));
  const takeaway = solidText(str(data?.takeaway, 200));
  const heading = str(data?.heading, 80);
  if (!takeaway && !heading) throw Error('没有写出结论');
  return { takeaway: from.length && !unsourced(takeaway) ? takeaway : '', heading: unsourced(heading) ? '' : heading };
}

/** 句子里带引号的原话在资料里逐字找得到：模型说“没有依据”是看漏了，不能删 */
export function quotesSource(s: string, docs: UploadedDocumentContext[]): boolean {
  const said = [...s.matchAll(/「([^」\n]{6,})(?:」|$)|“([^”\n]{6,})(?:”|$)|"([^"\n]{6,})"/g)].map((m) => normalizeQuote(m[1] ?? m[2] ?? m[3])).filter((x) => x.length >= 8);
  if (!said.length) return false;
  const sources = docs.map((d) => normalizeQuote(d.fullText));
  return said.every((x) => sources.some((t) => t.includes(x)));
}

/**
 * 按逐句核对的结论修改一章。whole 为假时只看过部分原文，没有依据的先记为疑点，留给全文核对。
 * 数字一律以代码为准：模型说有依据、改写后的句子或建议里，只要有资料里查不到的数字就删；
 * strict 为假（资料是业务数据，合计和占比常由代码查不到的计算得来）时只记疑点。
 */
export function applySentences(section: Section, units: Unit[], verdicts: Verdict[], docs: UploadedDocumentContext[], prompt: string, { whole, strict }: { whole: boolean; strict: boolean }): Edited {
  // 疑点带整句：截短了交给全文核对，模型会把截断处当成没写完
  const result: Edited = { removed: [], after: [], replaced: 0, labelled: 0, doubts: [], section };
  const byId = new Map(verdicts.map((v) => [v.n, v]));
  const invented = (s: string) => unsourcedNumbers(s, docs, prompt).length > 0;
  const edits = new Map<Unit, string>();
  const labels = new Set<string>();
  for (const u of units) {
    const v = byId.get(u.n);
    const drop = () => { edits.set(u, ''); result.removed.push(u.text); result.after.push(units[units.indexOf(u) - 1]?.text ?? ''); };
    if (invented(u.text) && !(v?.kind === 'wrong' && v.next && !invented(v.next))) {
      if (strict) drop();
      // 数字留给交付前的回查统一列出
      continue;
    }
    if (!v) result.doubts.push('没能核对依据：「' + u.text + '」');
    else if (v.kind === 'none' && quotesSource(u.text, docs)) continue;
    else if (v.kind === 'none') {
      if (whole) drop();
      // 提问和过渡句没有事实可核对，列出来只会淹没真正的疑点
      else if (!NO_CLAIM.test(u.text)) result.doubts.push('没有找到依据：「' + u.text + '」');
    } else if (v.kind === 'wrong') {
      // 改写只许收窄：明显变长多半是又添了新内容；原句整句还在、只在后面补话的，问题并没有改掉
      const next = keepCitations(u.text, v.next);
      if (next && !normalizeQuote(next).includes(normalizeQuote(u.text)) && !next.includes('\n') && !invented(next) && next.length <= u.text.length * 1.3 + 30 && (!u.row || /^\|.*\|$/.test(next))) {
        const mark = !u.row && BULLET.exec(u.text)?.[0];
        edits.set(u, mark && !BULLET.test(next) ? mark + next : next);
        result.replaced++;
      } else drop();
    } else if (v.kind === 'advice') {
      const paragraph = u.p < 0 ? section.takeaway : section.paragraphs[u.p];
      // 同一段标一次就够；列表和表格在前面单独加一行
      const key = u.p + ':' + (u.row || BULLET.test(u.text) ? 'list' : u.line);
      if (LABELLED.test(paragraph) || labels.has(key) || (u.p > 0 && LABELLED.test(section.paragraphs[u.p - 1]) && /[：:]\s*$/.test(section.paragraphs[u.p - 1]))) continue;
      labels.add(key);
      result.labelled++;
      if (!key.endsWith('list')) edits.set(u, labelOf(u.text) + '：' + u.text);
    }
  }
  const rewrite = (p: number, source: string) => {
    const lines: (string | undefined)[] = source.split('\n');
    const touched = units.filter((u) => u.p === p && edits.has(u)).sort((a, b) => b.line - a.line || b.start - a.start);
    for (const u of touched) {
      const l = lines[u.line]!;
      const next = (l.slice(0, u.start) + edits.get(u) + l.slice(u.end)).trimEnd();
      // 粗体被拆开时去掉这一行的粗体记号，避免露出星号
      const tidy = (next.match(/\*\*/g) ?? []).length % 2 ? next.replaceAll('**', '') : next;
      lines[u.line] = tidy.trim() ? tidy : undefined;
    }
    const kept = lines.filter((l) => l !== undefined) as string[];
    // 表格只剩表头时整张去掉
    const text = (kept.some((l) => /^\s*\|/.test(l)) && kept.filter((l) => /^\s*\|/.test(l)).length <= 2 && touched.some((u) => u.row) ? kept.filter((l) => !/^\s*\|/.test(l)) : kept).join('\n');
    return text.trim() ? [...(labels.has(p + ':list') ? ['以下为' + LABEL + '：'] : []), text] : [];
  };
  const paragraphs = section.paragraphs.flatMap((x, p) => rewrite(p, x));
  // 整行加粗的也当小标题：底下的内容删空后，不留孤零零的“结论”
  const bare = (x: string) => x.split('\n').every((l) => !l.trim() || HEADING.test(l) || /^\s*\*\*[^*]+\*\*[：:]?\s*$/.test(l));
  // 引出列表的那一句，列表删空后也不留
  const leads = (x: string, i: number) => !LABELLED.test(x) && /[：:]\s*$/.test(x) && result.removed.length > 0 && (paragraphs[i + 1] === undefined || HEADING.test(paragraphs[i + 1]));
  const solid = paragraphs.filter((x, i) => !leads(x, i));
  result.section = {
    paragraphs: solid.filter((x, i) => !bare(x) || (solid[i + 1] !== undefined && !bare(solid[i + 1]))),
    takeaway: solidText(section.takeaway.trim() ? rewrite(-1, section.takeaway).join('') : ''),
  };
  return result;
}

/** 这句话是不是已经标明的作者看法（本句或所在段以“本文建议 / 本文判断”开头）：资料里没有是正常的，不能按没有依据删 */
export function isOwnView(section: Section, text: string): boolean {
  const key = normalizeQuote(text);
  const opens = (s: string) => /^[\s*>]*本文(?:建议|判断)/.test(s);
  return opens(text) || (key.length > 0 && [...section.paragraphs, section.takeaway].some((p) => opens(p) && normalizeQuote(p).includes(key)));
}

const CN = '零一二三四五六七八九';
const NUM = '(?:\\d+(?:\\.\\d+)?|[一二两三四五六七八九十百千]+)';
const AMOUNT = new RegExp(NUM + '(?:\\s*(?:-|–|—|~|～|到|至)\\s*' + NUM + ')?\\s*(?:个?(?:小时|月|星期|工作日)|分钟|万元|亿元|%|％|[万亿元天周年日秒人条项次台吨米倍家层轮期])', 'g');
/** 句子里的数量，写法统一后便于比较：“三到五天”和“3-5 天”相同 */
const amounts = (s: string) => new Map([...s.matchAll(AMOUNT)].map((m) => [
  m[0].replace(/\s+/g, '').replace(/[–—~～到至]/g, '-').replace(/％/g, '%').replace(/两/g, '二')
    .replace(/(?<![一二三四五六七八九十百千])[一二三四五六七八九](?![一二三四五六七八九十百千])/g, (c) => String(CN.indexOf(c))), m[0]]));

/** 改正了一处数量后，全文里还写着同一个错误数量的句子 */
export type Echo = { chapter: number; text: string; wrong: string; fixed: string };
export function findEchoes(sections: Section[], fixes: { text: string; next: string }[]): Echo[] {
  const out: Echo[] = [];
  for (const x of fixes) {
    const [was, now] = [amounts(x.text), amounts(x.next)];
    const wrong = [...was].filter(([k]) => !now.has(k));
    if (!wrong.length || ![...now.keys()].some((k) => !was.has(k))) continue;
    sections.forEach((s, chapter) => {
      for (const u of sentenceUnits(s)) {
        const own = amounts(u.text);
        const hit = wrong.find(([k]) => own.has(k));
        if (hit && !out.some((y) => y.chapter === chapter && y.text === u.text)) out.push({ chapter, text: u.text, wrong: hit[1], fixed: x.next });
      }
    });
  }
  return out.slice(0, 30);
}
export function echoRequest(echoes: Echo[]) {
  return '返回单个 JSON 对象 {"edits":[{"n":1,"same":true,"new":""}]}，每句一项。同错排查：全文核对刚改正了一个数量，下面这些句子里还有改正前的数量。' +
    '说的是同一件事的，same 填 true，在 new 里写改正后的整句，只改这个数量和随之不通的字，其余照抄；说的是另一件事、数量本来就对的，same 填 false。引用文字用「」，不要用英文双引号。\n' +
    echoes.map((x, k) => '[' + (k + 1) + '] ' + x.text + '\n待查的数量：' + x.wrong + '\n改正后的说法：' + x.fixed).join('\n');
}
/** 返回每句的处理：改成什么；空字符串表示是同一件事但没给出可用的改法；没列出的是另一件事 */
export function parseEchoes(data: any, echoes: Echo[], unsourced: (s: string) => boolean): Map<number, string> {
  const items = Array.isArray(data?.edits) ? data.edits : [];
  const out = new Map<number, string>();
  echoes.forEach((x, k) => {
    const item = items.find((y: any) => Number(y?.n) === k + 1);
    if (typeof item?.same !== 'boolean') throw Error('没有逐句判断');
    if (!item.same) return;
    const next = str(item.new, 600);
    const [wrong] = amounts(x.wrong).keys();
    out.set(k, next && !amounts(next).has(wrong) && !unsourced(next) && next.length <= x.text.length * 1.5 + 40 ? next : '');
  });
  return out;
}

/** 用改正后的句子替换稿件里的那一句；认不准是哪一句时不改，返回有没有改到 */
export function replaceSentence(section: Section, old: string, given: string): boolean {
  if (!given || given.includes('\n') || PROCESS.test(given)) return false;
  // 模型看到的稿件去掉了来源标注，比较时两边都不算
  const plain = (s: string) => normalizeQuote(s.replace(/\[(?:资料|数据)\d+\]/g, ''));
  const key = plain(old);
  const hits = sentenceUnits(section).filter((u) => {
    const own = plain(u.text);
    // 模型抄来的可能少几个字；只抄了半句的不能拿整句去换
    return own && key && (key.includes(own) || own.includes(key)) && Math.min(own.length, key.length) >= Math.max(own.length, key.length) * 0.8;
  });
  if (!hits.length) {
    // 只抄了半句的：只换那半句，同句里其余内容照旧
    const part = old.trim().replace(/[。；;，,]$/, '');
    const next = given.trim().replace(/[。；;，,]$/, '');
    const inside = sentenceUnits(section).filter((u) => !u.row && u.text.split(part).length === 2);
    if (part.length < 6 || next.length > part.length * 1.5 + 10 || inside.length !== 1) return false;
    const [u] = inside;
    const swap = (s: string) => s.split('\n').map((l, k) => (k === u.line ? l.slice(0, u.start) + u.text.split(part).join(next) + l.slice(u.end) : l)).join('\n');
    if (u.p < 0) section.takeaway = swap(section.takeaway);
    else section.paragraphs[u.p] = swap(section.paragraphs[u.p]);
    return true;
  }
  if (hits.length !== 1) return false;
  const [u] = hits;
  const next = keepCitations(u.text, given);
  if (u.row && !/^\|.*\|$/.test(next)) return false;
  const mark = !u.row && BULLET.exec(u.text)?.[0];
  const text = mark && !BULLET.test(next) ? mark + next : next;
  const put = (s: string) => s.split('\n').map((l, k) => (k === u.line ? l.slice(0, u.start) + text + l.slice(u.end) : l)).join('\n');
  if (u.p < 0) section.takeaway = put(section.takeaway);
  else section.paragraphs[u.p] = put(section.paragraphs[u.p]);
  return true;
}
