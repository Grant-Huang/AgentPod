/**
 * 整篇写作的定稿核对：全部正文写够、排好之后只查这一轮。
 *
 * 原先依据、口吻、重复、病句、上下文分几道查，每道删改几句，后一道看不到前一道造成的断裂。
 * 这里让审核模型对照资料全文一次查完一篇，有问题就重写所在的整段；代码只收站得住的改写稿。
 * 没采用的带着原因请它改一次；仍不行的，由代码删掉核对点名的那几句（finalSweep.ts），删不得的写进“未达标”。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { proven, reviewTalk } from './factCheck.ts';
import { sentenceUnits } from './grounding.ts';
import { borrowed, copiedPassages, relisted, repeatedInside, saidAgain, sharedIn, type Owned } from './overlap.ts';
import { countSlips, nearlyQuoted } from './looseQuote.ts';
import { ARRANGE, bodyText, processTalk, voiced } from './polish.ts';
import { normalizeQuote, unsourcedNumbers } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
const TYPES = { fact: '与资料不符或没有依据', repeat: '与别处重复', voice: '谈到了稿子或讲座本身', unclear: '所指不明或没有交代', count: '说的数目与列出的不符', gap: '漏了该讲的内容', language: '读不通' };
type Kind = keyof typeof TYPES;
/** 这处改写的特殊要求：long 可以写长，short 可以删短，banned 是必须去掉的说法 */
export type Leeway = { long?: boolean; short?: boolean; banned?: string[] };
/** from、to 是段落编号，从 1 数；都为 0 时是章末结论 */
export type Fix = { chapter: number; from: number; to: number; type: Kind; why: string; evidence: string; text: string; /** 返修时新写、资料里没有依据：可以直接删短 */ baseless?: true; /** 要去掉的就是与同章另一段的重复，原稿里有的也不放过 */ inside?: true; /** 有问题的整句，改写稿不能用时删掉它们；一项“整段”表示整段都有问题 */ bad?: string[] };
export type Rejected = Fix & { reason: string; /** 这几段的原文；别处改动后编号会变，按它说明是哪一段 */ was?: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const FENCE = /^\s*(?:`{3,}|~{3,})/m;
const HEADING = /^\s*#{3,6}\s+\S/;
const lines = (s: Section) => s.paragraphs.map((p, k) => '[' + (k + 1) + '] ' + p).join('\n') + '\n[0] 结论：' + s.takeaway;

/** 谈讲座本身的话：只作为线索交给审核，资料本来就在讲怎么办讲座时由它判断 */
const stageTalk = (name: string) => new RegExp('(?:这|本|前面?几?|上|下)一?(?:场|个|次|篇|讲)?' + name + '|' + name + '(?:的)?(?:听众|观众|讲者|现场|开头|结尾|里|中)|前面?几(?:场|讲)|(?:这|本|上|下)(?:一|个)*章节?|(?:本次|这次)讨论|讨论中|(?:为|供)(?:这|本|场|次|个|系列)*' + name + '|资料[中里]有');

/** 代码能指出的可疑处；是不是问题由审核判断 */
export function checkHints(sections: Section[], chapters: number[], name: string, sources: string[], process: boolean, owned: Owned[]): string[] {
  const place = (i: number) => '第 ' + (i + 1) + ' 章「' + owned[i].heading + '」';
  const talk = stageTalk(name);
  // 重复放在最前面，写明归哪一章：这一篇看不到后面的篇，只能靠代码告诉它
  const repeats = [
    ...relisted(sections, owned).filter((x) => chapters.includes(x.chapter)).map((x) =>
      '第 ' + (x.chapter + 1) + ' 章第 ' + x.paragraphs.join('、') + ' 段又列了一遍' + x.items.slice(0, 8).join('、') + '，这些归' + place(x.owner) + '逐项讲。本章不再逐项列，用一句话说明结论即可，前后要接得上'),
    ...copiedPassages(sections, owned).filter((x) => chapters.includes(x.chapter)).map((x) =>
      '第 ' + (x.chapter + 1) + ' 章第 ' + x.paragraph + ' 段有 ' + x.size + ' 字与' + place(x.owner) + '第 ' + x.at + ' 段相同（例如「' + x.sample + '」），内容归那一章，这里要改'),
    ...repeatedInside(sections).filter((x) => chapters.includes(x.chapter)).map((x) =>
      '第 ' + (x.chapter + 1) + ' 章第 ' + x.paragraph + ' 段有 ' + x.size + ' 字与本章第 ' + x.at + ' 段相同（例如「' + x.sample + '」），只留一处'),
  ].slice(0, 20);
  // 小标题后第一句就说“其中”“这五项”，前面没有可指的东西
  const dangling = chapters.flatMap((i) => sections[i].paragraphs.flatMap((p, k, all) => {
    const [first, ...rest] = p.split('\n');
    const opening = HEADING.test(first) ? rest.join('') : k && HEADING.test(all[k - 1]) && !all[k - 1].includes('\n') ? p : '';
    return /^(?:其中|上述|以上|这[些几两二三四五六七八九十])/.test(opening) ? ['第 ' + (i + 1) + ' 章第 ' + (k + 1) + ' 段在小标题后开头就说「' + opening.slice(0, 20) + '」，看前文有没有交代所指'] : [];
  }));
  // 指着表格说，前后却没有表格：去重或改写时把表改没了
  const tables = chapters.flatMap((i) => (sections[i].paragraphs.some(hasTable) ? [] : sentenceUnits(sections[i]).filter((u) => /这(?:一)?张表|[上下]表(?![示明达现述演])|表(?:格)?[中里](?:的)?(?:前|后|第|最后)/.test(u.text)).map((u) =>
    '第 ' + (i + 1) + ' 章「' + u.text.slice(0, 60) + '」在说一张表，本章没有表格：按资料补上，或改成直接说内容')));
  const foreign = chapters.flatMap((i) => foreignWords(bodyText(sections[i]), sources).map((w) => '第 ' + (i + 1) + ' 章夹了英文词「' + w + '」：不是术语、论文名或产品名的，换成中文'));
  const counts = chapters.flatMap((i) => countSlips(sections[i]).map((x) => '第 ' + (i + 1) + ' 章' + x));
  return [...repeats, ...counts, ...tables, ...dangling, ...foreign, ...sections.flatMap((s, i) => sentenceUnits(s).flatMap((u): string[] => {
    if (!chapters.includes(i)) return [];
    const where = '第 ' + (i + 1) + ' 章「' + u.text.slice(0, 60) + '」';
    return [
      ...(!process && (talk.test(u.text) || ARRANGE.test(u.text) || voiced(u.text).length || processTalk(u.text, sources).length) ? [where + '像在谈稿子、讲座或资料本身'] : []),
    ];
  })).slice(0, 30)];
}

/** 写技术内容时通行的小写英文词，不用译 */
const COMMON_ENGLISH = new Set(['app', 'web', 'vs', 'token', 'tokens', 'prompt', 'prompts', 'agent', 'agents', 'demo', 'bug', 'log', 'api', 'embedding', 'transformer', 'chatbot', 'email', 'wiki', 'json', 'html', 'http', 'https', 'www', 'com']);
/** 中文句子里单独夹着的小写英文词（“underlying 的原因”）。资料里也这样夹在中文里用的算术语；大写开头的、连着几个词的多半是名称 */
export function foreignWords(text: string, sources: string[]): string[] {
  const prose = text.replace(/`[^`\n]*`|https?:\/\/\S+|\{[^}\n]*\}|《[^》\n]*》|[（(][^）)\n]*[）)]/g, ' 、');
  const alone = (s: string) => [...s.matchAll(/(?<![A-Za-z0-9_.\/-][ ]?)([a-z]{3,})(?![ ]?[A-Za-z0-9_.\/-])/g)].filter((m) => /\p{Script=Han}\s*$/u.test(s.slice(0, m.index)) || /^\s*\p{Script=Han}/u.test(s.slice(m.index + m[1].length))).map((m) => m[1]);
  const known = new Set(sources.flatMap(alone));
  return [...new Set(alone(prose))].filter((w) => !known.has(w) && !COMMON_ENGLISH.has(w));
}

const RULES = '前后段已经说过的话不要写进来，也不要替下一段开头。改写整段：text 是代替这几段的完整新稿，段内没有问题的句子照抄，长度与原来相近（repeat，以及意见要求删掉的、没有依据的，可以变短；gap、count 补全缺的各项时可以写长，几项各有对应内容的用表格逐行列全）；改完要接得上前后段，不说半句话。只用资料里有的内容，不加资料里没有的数字、例子和引语，保留“可能”“只是类比”这类限定。' +
  'text 是给读者看的，不写“原文没有”“资料未说明”这类核对的话，不提讲座、听众和现场，也不交代章节安排（“暂不展开”“后文会讲”“前一章说过”）。段首有“### 小标题”的保留。有表格的，后文还说“这张表”“前几行”时，表格必须留着，只改有问题的行。';

/** 返修后复查要逐条作答：只看“这一章改过”会把没落实的当成改好 */
const verdictRules = ({ complaints, fresh }: { complaints: string[]; fresh: string[] }) =>
  '写“【改写】”之前先逐条回答下面两组，没落实、没依据的还要写成“【改写】”。\n' +
  '读者提过的意见，看现在的稿子落实没有，每条一行“【意见】第 1 条｜已落实”或“【意见】第 1 条｜没落实｜还差什么”：\n' + complaints.map((x, i) => '  第 ' + (i + 1) + ' 条 ' + x).join('\n') + '\n' +
  (fresh.length ? '刚写进稿子的句子，逐句在资料里找依据，每句一行“【依据】第 1 句｜逐字抄资料里能直接得出它的一句”；资料只说了大概、句子却写出具体内容的也算没有，写“【依据】第 1 句｜无”；只是过渡或概括前文的写“【依据】第 1 句｜过渡”：\n' + fresh.map((x, i) => '  第 ' + (i + 1) + ' 句 ' + x).join('\n') + '\n' : '');
export type Review = { /** 意见（从 0 数）→ 还差什么；空字符串是已落实 */ notes: Map<number, string>; /** 没有依据的新句子，从 0 数 */ baseless: number[]; /** 没有回答，或抄的依据在资料里对不上的 */ silent: number[] };
/** 句号后面夹带的“（第 3 章）”，前面的列表符号、照抄的“第 1 句 ……”都放过；哪一句以【依据】后面的编号为准 */
const REPLY = /^\s*(?:[-*]\s+)?(?:\**第\s*\d+\s*[条句][^【\n]*)?\**【(意见|依据)】\**\s*第\s*(\d+)\s*[条句][^｜|：:]{0,20}[｜|：:]\s*([^｜|]*)(?:[｜|]\s*(.*))?$/;
/** 只回答了这个词，后面最多跟标点和括号说明 */
const plainAnswer = (s: string, word: string) => new RegExp('^[“"「]?(?:' + word + ')[”"」]?\\s*(?:[（(][^（）()]*[）)]?)?\\s*[。.，,；;]?$').test(s);
export function parseReview(raw: string, notes: number, fresh: number, sources: string[]): Review {
  const found: Review = { notes: new Map(), baseless: [], silent: [] };
  const answered = new Set<number>();
  const all = sources.map(normalizeQuote);
  for (const line of raw.split('\n')) {
    const x = REPLY.exec(line);
    if (!x) continue;
    const n = Number(x[2]) - 1;
    if (x[1] === '意见' && n >= 0 && n < notes) found.notes.set(n, /^已落实/.test(x[3].trim()) ? '' : (x[4]?.trim() || '没落实').slice(0, 120));
    if (x[1] === '依据' && n >= 0 && n < fresh) {
      // “过渡（概括前文）”“无。”“没有依据”这类带说明的写法也认；后面接着别的字的是抄来的原句
      const said = x[3].trim();
      const quote = plainAnswer(said, '无|没有(?:依据)?') ? '' : plainAnswer(said, '过渡(?:句|性?概括)?') ? '过渡' : said;
      if (!quote) found.baseless.push(n);
      // 抄的依据在资料里对不上，等于没有回答
      if (!quote || quote === '过渡' || proven(quote, all) || nearlyQuoted(quote, all)) answered.add(n);
    }
  }
  found.silent = Array.from({ length: fresh }, (_, i) => i).filter((i) => !answered.has(i));
  return found;
}
/** 稿子里新写、资料里又没有原话的句子 */
export function freshSentences(before: string, s: Section, sources: string[]): string[] {
  const [old, all] = [normalizeQuote(before), sources.map(normalizeQuote)];
  const known = (t: string) => { const k = normalizeQuote(t); return !k || old.includes(k) || all.some((x) => x.includes(k)); };
  return sentenceUnits(s).filter((u) => normalizeQuote(u.text).length >= 10 && !/本文(?:判断|建议|归纳)/.test(u.text) &&
    !(/^\s*\|/.test(u.text) ? u.text.split('|').every(known) : known(u.text))).map((u) => u.text).slice(0, 40);
}

/** 从头写时，核对改写出来的新句子也要逐句找依据：一次带上各篇的；source 可以只是相关段落 */
export const freshRequest = (source: string, fresh: string[]) =>
  '以下是资料。\n' + source + '\n\n新句子查依据：下面是改稿时刚写进去的句子，逐句在资料里找依据，每句一行，一句也不能漏。能找到的写“【依据】第 1 句｜逐字抄资料里能直接得出它的一句”；资料只说了大概、句子却写出具体内容的也算没有，写“【依据】第 1 句｜无”；只是过渡、概括前文或标明“本文判断”的写“【依据】第 1 句｜过渡”。\n' +
  fresh.map((x, i) => '第 ' + (i + 1) + ' 句 ' + x).join('\n') + '\n只返回纯文本，不要 JSON、代码围栏和开场白。每一行都直接以“【依据】”开头，前面不写编号，也不重抄句子；最后一行写“【完】”。';
export function parseFresh(raw: string, fresh: number, sources: string[]): Review {
  // 一行都没写对才算格式不对；写对了但抄的依据对不上的，按没能确认处理。失败原因只留首行的结构，不带内容
  if (!raw.split('\n').some((l) => REPLY.exec(l)?.[1] === '依据')) throw Error('没有写对“【依据】第 1 句｜……”，首行结构 ' + (raw.trim().split('\n')[0] ?? '').slice(0, 60).replace(/[^【】｜|：:（）()\d第句章依据无过渡]/g, '·').replace(/·+/g, '…'));
  return parseReview(raw, 0, fresh, sources);
}

export function finalCheckRequest(p: { source: string; headings: string[]; sections: Section[]; chapters: number[]; earlier: string; hints: string[]; process: boolean; /** 本篇各章要点，去重后用来写充实 */ points: string; /** 字数还能减多少 */ room: string; /** 返修意见：只处理这些，其余段落不动 */ notes?: string[]; /** 返修后复查：上一轮的意见和新写的句子，逐条回答 */ review?: { complaints: string[]; fresh: string[] } }) {
  return '以下是资料全文。\n' + p.source + '\n\n' + (p.earlier ? '以下是前面已经定稿的内容，只用来查重复。\n' + p.earlier + '\n\n' : '') +
    '以下是待核对的成稿，不是依据；段落前是编号，[0] 是章末结论。\n' + p.chapters.map((i) => '第 ' + (i + 1) + ' 章 ' + p.headings[i] + '\n' + lines(p.sections[i])).join('\n\n') +
    (p.notes?.length ? '\n\n按意见返修：读者通读后提了下面的意见，每条都要对照资料改到，把所在段落重写；意见没点到的段落不动。意见与资料不符时以资料为准，在“【核对】”里写明。编号按现在的稿子，意见里的段号可能已经变了，按内容找。\n' + p.notes.map((x) => '  ' + x).join('\n') + '\n改动只归入下面几类，各类的要求也要遵守：\n' :
    '\n\n定稿核对：只有这一次机会，下面几类一次查全，有问题的把所在段落重写。') +
    '措辞喜好不报，标明“本文判断”的个人看法不算没有依据。\n' +
    '- fact：数字、时间、因果、归属与资料不符，或资料里没有依据；资料前后说法不同时以后来确定的为准。给几样东西起的总名、排的次序、说的谁在两端谁居中，也要资料里有，并与稿子前后列出的次序和成员一致，不然改成直接列出来。\n' +
    '- repeat：把前面定稿内容或本篇别处讲过的研究、原因、例子又完整讲一遍，换了说法也算。线索里写明归哪一章的，改不归它的那一章；其余先出现的保留，改后出现的。先把重复的压成一句带过，再用下面“本篇要点”里资料有依据、还没讲透的内容把这一段写充实；没有可写的就只留那一句，不要凑字。' + p.room + '一两句的回扣、术语、论文名和必要的限定说明不算。\n' +
    (p.process ? '' : '- voice：谈稿子、资料、讲座本身或章节安排的话，例如“这里暂不展开”“后文会回答”“这场讲座的讲者”“对听众来说”“资料提到”，也包括拿这份稿子自己的安排或讲法当论据；改成直接讲内容。给读者自己做的小练习不算，但不要说成在现场做。\n') +
    '- unclear：“这个框架”“第四条主线”“其中第二层”在前文找不到所指；人物、产品没交代是谁、是什么；没说是谁的个人经历。\n' +
    '- count：说了几个、几项，实际列出的对不上；按资料补齐，资料里没有的改掉数目。\n' +
    '- gap：线索里写明漏了的内容，确实没讲、又属于本篇的，在讲那一组的段落里按资料补全，新稿可以比原稿长。换了说法讲到的不算漏。\n' +
    '- language：语病、错别字、多字漏字、同一样东西前后叫法不一（前面说“第一个问题”，后面写成“第一阶段”）、只有半句、前后句接不上、中文里夹了英文普通词，小标题里的错字也算。\n' +
    '本篇要点\n' + p.points + '\n' +
    (p.review ? verdictRules(p.review) : '') +
    (p.hints.length ? '代码查到的线索，逐条判断，确有问题才改：\n' + p.hints.map((x) => '  ' + x).join('\n') + '\n' : '') + RULES +
    // 先逐条对照再下结论：直接问“有没有问题”，有的模型会不核对就回答没有
    '\n只返回纯文本，不要 JSON、代码围栏和开场白。先给每一章写 3 到 5 行“【核对】”，列出关键论断和资料里对应的原句，再写要改的地方，最后一行写“【完】”。格式如下：\n' +
    '【核对】第 1 章｜论断｜资料原句，没有就写“无”\n' +
    '【改写】第 1 章｜第 3 段｜' + Object.keys(TYPES).filter((x) => !p.process || x !== 'voice').join(' 或 ') + '\n原文：逐字抄要改的第一段开头 20 字左右\n问题：一句话说明\n问题句：逐字抄有问题的整句，几句之间用｜隔开，整段都有问题写“整段”；改写稿不能用时会删掉它们，没问题的句子不要抄\n依据：fact 逐字抄资料里能证明的一句，资料里没有就写“无”\n新稿：\n整段新稿，可以有几段\n【完】\n' +
    '连着几段一起改写成“第 3-5 段”，最多 3 段；改章末结论写成“结论”；章名说了正文没有的内容，写成“【改写】第 1 章｜章名｜unclear”，新稿只写新章名，不带“第几讲”。同一段有几个问题合成一项；没有问题就不写“【改写】”，最多 20 项。';
}

/** 每一项从这样的一行开始；输出被截断时，最后一项不完整，不能用 */
export const BLOCK = /^[ \t]*\**【(?:核对|改写|意见|依据|完|第\s*\d+\s*处)】/gm;
const blocksOf = (raw: string) => {
  const text = raw.trim().replace(/^```\w*\n([\s\S]*?)\n?```$/, '$1');
  const at = [...text.matchAll(BLOCK)].map((m) => m.index);
  return at.map((x, k) => text.slice(x, at[k + 1] ?? text.length).trim().replace(/^\**(【[^】]*】)\**/, '$1'));
};
const none = (s: string) => (/^[“"]?(?:无|没有)[”"]?[。.]?$/.test(s) ? '' : s);
const newText = (s: string) => s.trim().replace(/^```\w*\n([\s\S]*?)\n?```$/, '$1').replace(/^\[\d+\]\s*/gm, '').replace(/^结论：/, '').trim().slice(0, 3000);

/** 这句原文在哪一章哪一段；找不到或不止一处时返回空 */
function locate(quote: string, sections: Section[], chapters: number[]): { chapter: number; at: number } | undefined {
  const key = normalizeQuote(quote.replace(/^\[\d+\]/, '').replace(/^结论：/, '').split(/…|\.{3}/)[0]);
  if (key.length < 8) return undefined;
  const found = chapters.flatMap((chapter) => [...sections[chapter].paragraphs.flatMap((p, k) => (normalizeQuote(p).includes(key) ? [{ chapter, at: k + 1 }] : [])),
    ...(normalizeQuote(sections[chapter].takeaway).includes(key) ? [{ chapter, at: 0 }] : [])]);
  return found.length === 1 ? found[0] : undefined;
}

/** 一项改写。位置写漏、写错时用抄下的原文找；仍看不出是哪一段的返回空 */
function parseFix(block: string, sections: Section[], chapters: number[]): Fix | undefined {
  const [head, ...rest] = block.split('\n');
  const chapter = /第\s*(\d+)\s*章/.exec(head);
  const place = /第\s*(\d+)(?:\s*段)?(?:\s*(?:[-–—~～、]|到|至)\s*(?:第\s*)?(\d+))?\s*段/.exec(head.replace(/第\s*\d+\s*章/, ''));
  const detail = rest.join('\n');
  const start = /^\**新稿\**\s*[：:]\**[ \t]*/m.exec(detail);
  const before = start ? detail.slice(0, start.index) : detail;
  const field = (name: string) => str(new RegExp('^\\**' + name + '\\**\\s*[：:]\\**\\s*(.*)$', 'm').exec(before)?.[1], 400);
  const quote = field('原文');
  let own = chapter && (place || /结论/.test(head)) ? { chapter: Number(chapter[1]) - 1, from: place ? Number(place[1]) : 0, to: place ? Number(place[2] ?? place[1]) : 0 } : undefined;
  const valid = own && chapters.includes(own.chapter) && (own.from ? own.to >= own.from && own.to - own.from < 3 && own.to <= sections[own.chapter].paragraphs.length : own.to === 0);
  const key = normalizeQuote(quote);
  // 编号存在、但抄的原文不在那里：多半是数错了段，以原文为准
  const matches = valid && (key.length < 8 || normalizeQuote(own!.from ? sections[own!.chapter].paragraphs.slice(own!.from - 1, own!.to).join('') : sections[own!.chapter].takeaway).includes(key));
  if (!matches) {
    const at = locate(quote, sections, chapters);
    if (at) {
      const span = at.at && valid && own!.from ? own!.to - own!.from : 0;
      own = { chapter: at.chapter, from: at.at, to: Math.min(at.at + span, sections[at.chapter].paragraphs.length) };
      if (!at.at) own.to = 0;
    } else if (!valid) return undefined;
  }
  const text = start ? newText(detail.slice(start.index + start[0].length)) : '';
  const bad = field('问题句').split(/[｜|]/).map((y) => y.trim()).filter(Boolean).slice(0, 6);
  const type = (Object.keys(TYPES) as Kind[]).find((x) => head.includes(x)) ?? 'unclear';
  // 段号和原文都对得上，问题句却在别的段：以问题句为准，否则改了没问题的段，问题还留着
  const old = textAt({ ...own! } as Fix, sections[own!.chapter]);
  const here = normalizeQuote(old);
  const keys = bad.map(normalizeQuote).filter((x) => x.length >= 8);
  const elsewhere = keys.length && !keys.some((x) => here.includes(x)) ? bad.map((x) => locate(x, sections, chapters)).find(Boolean) : undefined;
  let moved = false;
  if (elsewhere) {
    const there = { chapter: elsewhere.chapter, from: elsewhere.at, to: elsewhere.at };
    // 新稿是照原来那一段写的，不能放到这里；留空后会按问题重写这一段
    moved = sharedIn(old, text) > sharedIn(textAt(there as Fix, sections[there.chapter]), text);
    own = there;
  }
  return {
    ...own!, type,
    why: field('问题').slice(0, 200), ...(bad.length ? { bad } : {}), evidence: none(field('依据')), text: moved ? '' : text,
  };
}
/** 位置不存在的不要，数出来记进明细；一项核对都没有，说明没按要求做 */
export function parseFinalCheck(raw: string, sections: Section[], chapters: number[]): { fixes: Fix[]; lost: string[]; /** 要改的章名 */ titles: { chapter: number; text: string; why: string }[] } {
  const blocks = blocksOf(raw);
  const all = blocks.filter((x) => x.startsWith('【改写】'));
  const titled = (b: string) => /[｜|]\s*章名/.test(b.split('\n')[0]);
  const titles = all.filter(titled).flatMap((b) => {
    const chapter = Number(/第\s*(\d+)\s*章/.exec(b)?.[1]) - 1;
    const text = str(/^\**新稿\**\s*[：:]\**\s*(\S.*)$/m.exec(b)?.[1], 60).replace(/^#+\s*/, '');
    return chapters.includes(chapter) && text ? [{ chapter, text, why: str(/^\**问题\**\s*[：:]\s*(.+)$/m.exec(b)?.[1], 200) }] : [];
  });
  const items = all.filter((b) => !titled(b));
  if (!all.length && !blocks.some((x) => /^【(?:核对|意见|依据)】/.test(x))) throw Error('没有“【核对】”或“【改写】”');
  const lost: string[] = [];
  const fixes = items.slice(0, 24).flatMap((b) => {
    const fix = parseFix(b, sections, chapters);
    if (!fix) lost.push((/^\**问题\**\s*[：:]\s*(.+)$/m.exec(b)?.[1] ?? '没写明是什么问题').slice(0, 100));
    return fix ?? [];
  });
  if (items.length > 24) lost.push('另有 ' + (items.length - 24) + ' 处超出上限');
  if (items.length && !fixes.length) throw Error('“【改写】”没有写对第几章第几段');
  return { fixes, lost, titles };
}

/** 从第 k 段起，讲完这一处内容的最后一段：后面紧跟着表格、列表，或本段只是小标题、以冒号引出下文的，往后算 */
export function endOfTopic(paragraphs: string[], k: number): number {
  const block = (p: string) => /^\s*(?:\||[-*+]\s|\d+[.、)]\s*\S)/.test(p);
  const opens = (p: string) => /[：:]\s*$/.test(p) || HEADING.test(p.trim().split('\n').at(-1)!);
  while (k + 1 < paragraphs.length && (block(paragraphs[k + 1]) || opens(paragraphs[k]))) k++;
  return k;
}

const oldText = (x: Fix, s: Section) => (x.from ? s.paragraphs.slice(x.from - 1, x.to).join('\n') : s.takeaway);

/** 一段话里谈稿子、资料、讲座的地方 */
const talkIn = (text: string, name: string, sources: string[]) => text.split('\n').flatMap((l) => [...(l.match(new RegExp(stageTalk(name), 'g')) ?? []), ...(l.match(new RegExp(ARRANGE, 'g')) ?? []), ...voiced(l), ...processTalk(l, sources)]);
/** 同一分句里把同一个词说了两遍，多半是改了一半（“确实是……确实强”） */
const STUTTER = /(确实|其实|的确|仍然|依然|因此|所以|但是)[^，,。.；;：:！!？?、\n]{1,14}\1/;

const hasTable = (text: string) => text.split('\n').some((l) => /^\s*\|/.test(l));
/** 指着表格说的话：“这张表里”“表中前四行”“只有后两行” */
const TABLE_TALK = /(?:这|上面?|前面?|该)(?:一)?(?:张|个)?表(?:格)?(?![示明达现述演])|(?<![代外图仪发列报手钟量])表(?:格)?[中里]|(?:前|后|最后|第)\s*[\d一二两三四五六七八九十]+\s*行/;
/** 后面哪一句还在指着这张表；再往后有了别的表，就当说的是那一张 */
function pointsAtTable(after: string[]): string {
  const end = after.findIndex(hasTable);
  for (const p of end < 0 ? after : after.slice(0, end)) for (const t of p.split(/(?<=[。！？\n])/)) if (TABLE_TALK.test(t)) return t.trim();
  return '';
}

/** 改写稿自带的小标题，前后文里已经有的去掉：小标题常单独成段，核对时只改它下面那段 */
function withoutDoubleHeading(x: Fix, s: Section): string {
  if (!x.from) return x.text;
  const rest = new Set(s.paragraphs.filter((_, k) => k < x.from - 1 || k >= x.to).flatMap((p) => p.split('\n')).filter((l) => HEADING.test(l)).map(normalizeQuote));
  const kept = x.text.split('\n').filter((l) => !HEADING.test(l) || !rest.has(normalizeQuote(l)));
  // 前一段就是单独的小标题：下面不能再接一个
  const above = s.paragraphs[x.from - 2];
  const first = kept.findIndex((l) => l.trim());
  if (above && HEADING.test(above) && !above.trim().includes('\n') && first >= 0 && HEADING.test(kept[first]) && !HEADING.test(oldText(x, s))) kept.splice(first, 1);
  return kept.join('\n').trim();
}

/** 改写稿不能用的原因；能用时返回空。name 是一篇叫什么（讲座），用户要的就是策划方案时不传，不查口吻 */
function unusable(x: Fix, sections: Section[], docs: UploadedDocumentContext[], prompt: string, name?: string, moved: number[] = [], leeway: Leeway = {}): string {
  const old = oldText(x, sections[x.chapter]);
  if (!x.text) return '没有给出改写稿';
  if (normalizeQuote(x.text) === normalizeQuote(old)) return '与原文相同';
  if (FENCE.test(old)) return '这一段是代码';
  const still = leeway.banned?.find((y) => normalizeQuote(x.text).includes(normalizeQuote(y)));
  if (still) return '「' + still.slice(0, 40) + '」是意见要求去掉的，还在';
  const kept = (x.bad ?? []).filter((y) => normalizeQuote(y).length >= 8 && normalizeQuote(old).includes(normalizeQuote(y))).map((y) => ({ y, still: normalizeQuote(x.text).includes(normalizeQuote(y)) }));
  // 标了“已改”而那句话原样还在，等于没改；事实问题有时只改几句中的一句，全都没动才算
  if (kept.some((y) => y.still) && (x.type === 'voice' || (x.type === 'fact' && kept.every((y) => y.still)))) return '问题句「' + kept.find((y) => y.still)!.y.slice(0, 40) + '」原样还在';
  if (!x.from && x.text.includes('\n')) return '结论只写一句';
  if (x.type === 'fact' && x.evidence && !proven(x.evidence, docs.map((d) => normalizeQuote(d.fullText)))) return '引用的依据在资料里找不到';
  const had = new Set(unsourcedNumbers(old, docs, prompt));
  const numbers = unsourcedNumbers(x.text, docs, prompt).filter((n) => !had.has(n));
  if (numbers.length) return '带进了资料里没有的数字 ' + numbers.slice(0, 3).join('、');
  if (reviewTalk({ text: old, next: x.text })) return '把核对的话写进了正文';
  if (STUTTER.test(x.text) && !STUTTER.test(old)) return '「' + STUTTER.exec(x.text)![0] + '」读不通，同一个词说了两遍';
  if (name) {
    const sources = docs.map((d) => d.fullText);
    const [had, has] = [talkIn(old, name, sources), talkIn(x.text, name, sources)];
    // 新带进来的不收；专门来改口吻的，至少要少一处
    const added = has.find((y) => !had.some((z) => z === y || y.includes(z) || normalizeQuote(old).includes(normalizeQuote(y))));
    if (added) return '新稿里又谈到了稿子、资料或讲座本身：「' + added.slice(0, 40) + '」';
    if (x.type === 'voice' && had.length && has.length >= had.length) return '「' + has[0].slice(0, 40) + '」还在谈稿子、资料或讲座本身';
  }
  const english = foreignWords(x.text, docs.map((d) => d.fullText)).find((w) => !old.includes(w));
  if (english) return '夹了英文词「' + english + '」，换成中文';
  const [was, now] = [normalizeQuote(old).length, normalizeQuote(x.text).length];
  // 去掉重复时可以只留一句；全篇字数由 allowed 把关
  if (now < was * (leeway.short || x.type === 'repeat' ? 0.1 : 0.5) || now > (leeway.long || x.type === 'gap' || x.type === 'count' ? was * 3 + 600 : was * 1.7 + 80)) return '长度与原来差得太多（原来 ' + was + ' 字，改写稿 ' + now + ' 字）';
  // 改写稿里新写的句子，不能是别处已有的原句；原稿里就有的不算，否则这一段别的问题也改不了
  const mine = normalizeQuote(old);
  const rest = sections.map((s, i) => (moved.includes(i) ? '' : i !== x.chapter ? bodyText(s) : x.from ? [...s.paragraphs.filter((_, k) => k < x.from - 1 || k >= x.to), s.takeaway].join('\n') : s.paragraphs.join('\n'))).map(normalizeQuote);
  const copied = sentenceUnits({ paragraphs: x.text.split('\n'), takeaway: '' }).filter((u) => !/^\s*\|/.test(u.text)).find((u) => { const k = normalizeQuote(u.text); return k.length >= 12 && !mine.includes(k) && rest.some((r) => r.includes(k)); });
  if (copied) return '「' + copied.text.slice(0, 40) + '」在别处已经写过';
  // 换几个字搬来别章的观点当理由，因果多半不通；短句容易碰巧相近，不比
  const far = sections.flatMap((s, i) => (i === x.chapter || moved.includes(i) ? [] : [...s.paragraphs, s.takeaway].map((text) => ({ i, text }))));
  const again = borrowed(x.text, far, old, x.type === 'repeat' ? 30 : 20);
  return again ? '「' + again.text.slice(0, 40) + '」是第 ' + (again.i + 1) + ' 章讲的内容，不要搬到这里' : '';
}

/**
 * 逐项替换。编号按核对时的原稿，所以同一章从后往前换；重叠的只用第一项。
 * allowed 判断整篇换完还行不行（字数、必讲内容），返回不行的原因
 */
export function applyFinalCheck(fixes: Fix[], sections: Section[], docs: UploadedDocumentContext[], prompt: string, allowed: (chapter: number, next: Section) => string, name?: string, /** 内容要从哪几章挪到这一章，与它们相同不算重复 */ movedTo: (chapter: number) => number[] = () => [], leeway: (x: Fix, old: string) => Leeway = () => ({})): { done: Fix[]; rejected: Rejected[] } {
  const done: Fix[] = [];
  const rejected: Rejected[] = [];
  const taken = new Map<number, [number, number][]>();
  const usable = fixes.map((x) => ({ ...x, text: withoutDoubleHeading(x, sections[x.chapter]) })).filter((x) => {
    const own = taken.get(x.chapter) ?? [];
    const reason = own.some(([a, b]) => x.from <= b && x.to >= a) ? '与另一处改写重叠' : unusable(x, sections, docs, prompt, name, movedTo(x.chapter), leeway(x, oldText(x, sections[x.chapter])));
    if (reason) rejected.push({ ...x, reason }); else taken.set(x.chapter, [...own, [x.from, x.to]]);
    return !reason;
  });
  for (const x of usable.sort((a, b) => a.chapter - b.chapter || b.from - a.from)) {
    const s = sections[x.chapter];
    const next: Section = { paragraphs: [...s.paragraphs], takeaway: s.takeaway };
    // 从后往前换，后面的段落已是新稿，所以按现在的稿子比；专门去掉同章重复的，不许仍与邻段相同
    const said = x.from && saidAgain(x.text, [...s.paragraphs.slice(Math.max(0, x.from - 3), x.from - 1), ...s.paragraphs.slice(x.to, x.to + 2)], x.inside ? '' : oldText(x, s));
    if (said) { rejected.push({ ...x, reason: '「' + said.slice(0, 40) + '」是前后段已经说过的' }); continue; }
    // 离得远的段落也不许重说一遍；短句容易碰巧相近，不比
    const far = x.from && borrowed(x.text, [{ i: x.chapter, text: s.paragraphs.filter((_, k) => k < x.from - 1 || k >= x.to).join('\n') }], oldText(x, s), 20);
    if (far) { rejected.push({ ...x, reason: '「' + far.text.slice(0, 40) + '」是本章别处已经说过的' }); continue; }
    if (x.from) {
      const first = s.paragraphs[x.from - 1].split('\n')[0];
      // 漏了小标题的补上，免得内容归到上一节
      const text = HEADING.test(first) && !HEADING.test(x.text) ? first + '\n' + x.text : x.text;
      next.paragraphs.splice(x.from - 1, x.to - x.from + 1, ...text.split(/\n\s*\n/).map((y) => y.trim()).filter(Boolean));
    } else next.takeaway = x.text;
    // 下面紧跟着这一段自己的表格：新内容不能插在中间
    const table = (l = '') => /^\s*\|/.test(l);
    const splits = x.from && table(s.paragraphs[x.to]) && table(x.text.trim().split('\n').at(-1)) && !table(oldText(x, s).trim().split('\n').at(-1));
    const pointing = x.from && hasTable(oldText(x, s)) && !hasTable(x.text) ? pointsAtTable(s.paragraphs.slice(x.to)) : '';
    const reason = pointing ? '后文还在说「' + pointing.slice(0, 40) + '」，这张表不能去掉' : splits ? '下一段是这一段说明的那张表，新的表格不要插在中间' : allowed(x.chapter, next);
    if (reason) { rejected.push({ ...x, reason }); continue; }
    Object.assign(s, next);
    done.push(x);
  }
  return { done, rejected };
}

/** 没采用的改写稿只重写一次；位置按现在的稿子重新编号，改过的段落不在内 */
export const reviseRequest = (items: { old: string; around: string; fix: Rejected }[], evidence: string) =>
  '下面几处查出了问题，但上次的改写稿不能用。按原因重写。' + RULES + '\n只返回纯文本，不要 JSON 和开场白。每处先单独一行“【第 1 处】”，下面写整段新稿，全部写完后最后一行写“【完】”。\n' +
  items.map((x, k) => '第 ' + (k + 1) + ' 处\n问题：' + TYPES[x.fix.type] + '，' + x.fix.why + '\n上次不能用的原因：' + x.fix.reason + '\n前后文：' + x.around + '\n原稿：' + x.old).join('\n\n') +
  (evidence ? '\n\n以下是资料里相关的段落\n' + evidence : '');
export function parseRevise(raw: string, count: number): Map<number, string> {
  const out = new Map<number, string>();
  for (const block of blocksOf(raw)) {
    const n = Number(/^【第\s*(\d+)\s*处】/.exec(block)?.[1]);
    const text = newText(block.replace(/^【[^】]*】/, ''));
    if (n >= 1 && n <= count && text) out.set(n - 1, text);
  }
  // 只有一处时，少写了标记也认得出是哪一处；说做不了的不算新稿
  if (!out.size && count === 1 && !/^\s*\**【/m.test(raw.replace(/^[ \t]*\**【完】.*$/gm, ''))) {
    const text = newText(raw.replace(/^[ \t]*\**【完】.*$/gm, ''));
    if (text && !/^(?:抱歉|对不起|无法|不能|很遗憾|资料(?:中|里)?(?:没有|未))/.test(text)) out.set(0, text);
  }
  if (!out.size) throw Error('没有“【第 1 处】”');
  return out;
}

/** 在现在的稿子里重新找到这几段；前面的改动会让编号错位 */
export function relocate(x: Fix, old: string, s: Section): Fix | undefined {
  if (!x.from) return s.takeaway === old ? x : undefined;
  const size = x.to - x.from + 1;
  const at = s.paragraphs.findIndex((_, k) => s.paragraphs.slice(k, k + size).join('\n') === old);
  return at < 0 ? undefined : { ...x, from: at + 1, to: at + size };
}
export const textAt = oldText;
export const fixNote = (x: Fix) => TYPES[x.type] + (x.why ? '：' + x.why : '');
