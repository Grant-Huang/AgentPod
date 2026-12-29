/**
 * 定稿前的全文核对：审核模型带着资料全文看整篇成稿，找出与原文冲突、没有依据、发言归属不明和各章不一致的说法。
 *
 * 资料长时，逐句核对只看得到相关段落，既会把原文有的内容报成“没有依据”，也查不出跨段的误读和各章之间的矛盾。
 * 模型的意见要先由代码核实（稿件里确有这句、所引原文确实存在），核实不了的不采用。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { chainText } from './outlineContract.ts';
import { normalizeQuote } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
/** 逐句核对留下的疑点；chapter 从 0 起 */
export type Doubt = { chapter: number; text: string };
export type FactIssue = {
  chapter: number;
  /** aside：说的是稿子或讲座怎么安排，不是讲给读者的；unclear：读者看不懂 */
  type: 'conflict' | 'unsupported' | 'speaker' | 'inconsistent' | 'aside' | 'unclear';
  /** 稿件里的原句 */
  text: string;
  /** 冲突时为资料原文，不一致时为另一章的原句 */
  evidence: string;
  fix: string;
  /** 改正后的整句；只替换这一句，不重写整章 */
  next: string;
  /** 证据是图或清单里的一组名称，不是连续的原句：可以据此改稿，但不足以据此删句 */
  listed?: boolean;
  /** 原文只说了有几种、没有列出是哪几种，名单是稿件自己归纳的：改不好时注明，不删句 */
  coined?: Coined;
};
/** head 是“四种架构思路”这样的说法，list 是稿件在它后面列出的名单 */
export type Coined = { head: string; list: string };
/** unproven：稿件里确有这句，但模型给的证据查不到，不能据此改稿，只留作疑点 */
export type FactResult = { issues: FactIssue[]; cleared: number[]; unproven: Doubt[] };

const TYPES: Record<FactIssue['type'], string> = {
  conflict: '与原文冲突', unsupported: '全文没有依据', speaker: '发言归属没有依据', inconsistent: '与别章不一致', aside: '写给策划者而不是读者', unclear: '没有交代清楚',
};
/** 改不好时要从成稿里删掉的；其余几类删了会误伤，只如实说明 */
export const mustRemove = (x: FactIssue) => !x.listed && !x.coined && (x.type === 'conflict' || x.type === 'unsupported' || x.type === 'aside');
/** 核对时说的话，不能写进给读者看的句子 */
const REVIEW_TALK = /原文|稿件|(?:资料|材料|附件)[^，。；]{0,4}(?:没有|未|并未)|逐项对应|无法核实|有待核实/;
/** 改正句里带进了原句没有的核对用语 */
export const reviewTalk = (x: { text: string; next: string }) => REVIEW_TALK.test(x.next) && !REVIEW_TALK.test(x.text);

export function factRequest(source: string, d: Parameters<typeof chainText>[0], sections: Section[], chapters: number[], doubts: Doubt[], hints: string[] = [], readers = false) {
  return '以下是资料全文。\n' + source + '\n\n以下是待核对的成稿，不是依据。\n' +
    chapters.map((i) => '第' + (i + 1) + '章 ' + d.outline[i].heading + '\n' + sections[i].paragraphs.join('\n') + '\n结论：' + sections[i].takeaway).join('\n\n') +
    '\n\n定稿核对：资料是全文，逐条核对成稿的关键论断，只报影响结论或会误导读者的，最多 12 条，措辞和文风不报，标明“本文建议”“本文判断”的个人看法不报“没有依据”。' +
    '重点查：全文立论所依赖的“矛盾、冲突、因果”在原文里是否成立，两段话说的是不是同一件事；数字、时间、范围、谁负责；' +
    '原文没标说话人却写成“客户原话”，或把成稿自己的归纳说成某人的说法；同一份清单、数量、时长在各章是否一致。标明“本文建议”“本文归纳”或“推断”的内容不报。原文只说有几种、没有列出是哪几种，稿件却列出了名单的，也要报，在 fix 里写明原文没有列出。\n' +
    // 大纲审核只看得到要点，这两类只有读正文才查得出
    (readers ? '另外单独查两类，不占上面的条数，各最多 4 条：aside 是谈稿子或讲座本身怎么安排的话（用什么形式讲、哪些材料适合放进来、这一场怎么分），new 改成直接讲内容的说法，没有内容可讲就留空；给听众做的现场小实验、提问和练习不算。' +
      'unclear 是没看过资料就看不懂的：产品、人物、项目第一次出现没交代是什么（资料里有就补一句，没有就改成一般说法），没说是谁的个人经历（“最初以为”“有一个习惯”），以及半中半英的残词。\n' : '') +
    (hints.length ? '代码查到以下线索，确属用错或前后矛盾才报：' + hints.join('；') + '\n' : '') +
    (doubts.length ? '另外逐条裁定下面的疑点：全文里有依据，或稿件里已经没有这个问题的，把编号写进 cleared；确有问题的写进 issues。\n' +
      doubts.map((x, k) => '[' + (k + 1) + '] 第' + (x.chapter + 1) + '章：' + x.text).join('\n') + '\n' : '') +
    // 先逐条对照再下结论：直接问“有没有问题”，有的模型会不核对就回答没有
    '返回单个 JSON 对象。先在 checks 里给每一章列出 2 到 4 个最关键的论断，写明资料里对应的原句和是否相符，数字、数量、时长、归属、矛盾关系优先；再把不相符的写进 issues。结构 {"checks":[{"chapter":1,"claim":"稿件的论断","source":"资料原句，没有则空","ok":false}],"issues":[{"chapter":1,"type":"' + (readers ? 'aside|unclear|' : '') + 'conflict|unsupported|speaker|inconsistent","text":"稿件里的原句，逐字复制一句","evidence":"conflict 逐字复制资料里相反的一句；inconsistent 逐字复制另一章的原句；原文在图里时逐字列出图中的各个名称，用、隔开；其余留空","fix":"一句话说明错在哪","new":"改正后的整句，直接替换原句，只用资料里的内容；只错几个字或一处说法的，只改错的地方，其余照抄；改之前先看前后各一句，改完不能与它们矛盾或重复，前后句要跟着改时把相邻的句子一起写进 text 和 new；new 是给读者看的，不写原文有没有、是否对应这类核对的话；整句都站不住才留空"}],"cleared":[1]}，' +
    '没有问题时 issues 为空数组。引用文字用「」，不要用英文双引号。';
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) + '…（后文略）' : s);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 证据里至少有一句能在资料或别章找到才算数，返回那一句；模型常把两句拼在一起 */
function proven(evidence: string, all: string[]) {
  return evidence.split(/…+|\.{3,}|[。；;\n]/).map((x) => x.trim())
    .find((x) => normalizeQuote(x).length >= 8 && all.some((t) => t.includes(normalizeQuote(x))));
}
/** 图和网页片段里的文字被标签隔开，去掉标签才能对上 */
export const visible = (s: string) => s.replace(/<[^<>]*>/g, '\n');
/** 一组名称在资料里相距不超过这么多字（不计标点），才算出自同一张图或同一份清单 */
const LIST_SPAN = 600;
/**
 * 证据是一组名称（例如图里的各个模块）时逐项核对：至少 3 项，全部出现在资料的同一处，
 * 且至少有一项是稿件原句里没有的。返回核实过的名称
 */
function provenList(evidence: string, claim: string, sources: string[]) {
  const said = normalizeQuote(claim);
  for (const part of evidence.split(/[。；;\n]/)) {
    // “模块清单改为甲、乙、丙”：去掉第一项前面的说明
    const items = part.split(/[、，,|｜→]/).map((x) => x.replace(/^.*(?:改为|应为|应是|包括|分别是|[：:])/, '').trim()).filter(Boolean);
    const keys = items.map(normalizeQuote);
    if (keys.length < 3 || keys.some((k) => k.length < 4) || new Set(keys).size !== keys.length || keys.every((k) => said.includes(k))) continue;
    for (const source of sources)
      for (let at = source.indexOf(keys[0]); at >= 0; at = source.indexOf(keys[0], at + 1)) {
        const near = source.slice(Math.max(0, at - LIST_SPAN), at + LIST_SPAN);
        if (keys.every((k) => near.includes(k))) return items.join('、');
      }
  }
}
const ITEM = '[^、，。；：:—（）()\\n]{2,24}(?:（[^（）\\n]*）|\\([^()\\n]*\\))?';
/** “四种架构思路——甲、乙、丙”：前面是几种什么，后面是至少 3 项的名单 */
const ENUMERATION = new RegExp(
  '([两三四五六七八九十\\d]+(?:种|类|个|项|条|大|层|步|套)[^，。；：:、（）()「」“”—\\s]{2,12}?)' +
  '(?:——|[：:]|[，,]?(?:分别是|分别为|依次是|包括|即))\\s*(' + ITEM + '(?:、' + ITEM + '){2,})', 'g');
const enumerations = (s: string) => [...s.matchAll(ENUMERATION)].map((m) => ({ head: m[1], list: m[2], end: m.index + m[0].length }));
/** 原文先总说、后逐项展开时，各项可能离总说较远 */
const EXPAND_SPAN = 2000;
/** 审核意见说的确实是“原文没有列出名单” */
const NO_LIST = /(?:未|没有?|并未)[^，。；]{0,6}(?:列|展开|给出|说明|写明|点名)|自拟|自行归纳|本文归纳|稿件归纳/;
/**
 * 稿件列出了名单，而原文只有总说：总说在资料里找得到，但每一处附近都凑不齐这几项。
 * 任何一处凑得齐就不算，宁可留作疑点也不误改
 */
function coinedList(claim: string, sources: string[]): Coined | undefined {
  // 已经注明是自己归纳的，不必再改
  if (/本文|笔者/.test(claim)) return;
  return enumerations(claim).find(({ head, list }) => {
    const key = normalizeQuote(head);
    const items = list.replace(/（[^（）]*）|\([^()]*\)/g, '').split('、');
    const present = (near: string) => items.every((item) => near.includes(normalizeQuote(item)) ||
      item.split(/以及|和|与|及/).every((x) => near.includes(normalizeQuote(x))));
    let mentioned = false;
    for (const source of sources) {
      for (let at = source.indexOf(key); at >= 0; at = source.indexOf(key, at + 1)) {
        mentioned = true;
        if (present(source.slice(Math.max(0, at - LIST_SPAN), at + EXPAND_SPAN))) return false;
      }
      const first = normalizeQuote(items[0]);
      for (let at = source.indexOf(first); at >= 0; at = source.indexOf(first, at + 1))
        if (present(source.slice(Math.max(0, at - LIST_SPAN), at + LIST_SPAN))) return false;
    }
    return mentioned;
  });
}
/** 在这份名单后面注明是本文归纳的，返回有没有改到 */
export function markCoined(section: Section, { list }: Coined): boolean {
  let marked = false;
  const mark = (s: string) => {
    const hit = enumerations(s).find((x) => normalizeQuote(x.list) === normalizeQuote(list));
    if (!hit) return s;
    marked = true;
    // 同一段已经写明的不重复加
    if (/本文归纳/.test(s)) return s;
    return s.slice(0, hit.end) + '（名单为本文归纳）' + s.slice(hit.end);
  };
  section.paragraphs = section.paragraphs.map(mark);
  section.takeaway = mark(section.takeaway);
  return marked;
}
/**
 * 核实模型给出的问题：稿件里找不到的句子丢弃；类型以证据的实际出处为准（模型常标错）；
 * 证据查不到的只留作疑点；说“没有依据”而资料里就有原句的，驳回。
 */
export function parseFacts(data: any, sections: Section[], docs: UploadedDocumentContext[], doubts: number): FactResult {
  if (!Array.isArray(data?.issues)) throw Error('缺少 issues');
  const drafts = sections.map((s) => normalizeQuote([...s.paragraphs, s.takeaway].join('\n')));
  const raw = docs.map((d) => normalizeQuote(d.fullText));
  // 只用来查图里的文字：去掉标签后相邻的名称会连成一串，不能当作连续的原句
  const shown = docs.map((d) => normalizeQuote(visible(d.fullText)));
  const has = (all: string[], s: string) => {
    const key = normalizeQuote(s);
    return key.length >= 6 && all.some((x) => x.includes(key));
  };
  const issues: FactIssue[] = [];
  const unproven: Doubt[] = [];
  for (const x of data.issues.slice(0, 20)) {
    const chapter = Number(x?.chapter) - 1;
    const issue: FactIssue = { chapter, type: x?.type, text: str(x?.text, 600), evidence: '', fix: str(x?.fix, 200), next: str(x?.new, 900) };
    if (!drafts[chapter] || !Object.hasOwn(TYPES, issue.type) || !has([drafts[chapter]], issue.text)) continue;
    const found = coinedList(issue.text, shown);
    const coined = found && { head: found.head, list: found.list };
    if (issue.type === 'unsupported' && coined) issues.push({ ...issue, coined });
    else if (issue.type === 'unsupported') {
      if (!has([...raw, ...shown], issue.text)) issues.push(issue);
    } else if (issue.type === 'speaker' || issue.type === 'aside' || issue.type === 'unclear') issues.push(issue);
    else {
      const given = str(x?.evidence, 400);
      const original = proven(given, raw);
      const other = original ? undefined : proven(given, drafts.filter((_, i) => i !== chapter));
      if (original) issues.push({ ...issue, type: 'conflict', evidence: original });
      else if (coined && NO_LIST.test(given + '；' + issue.fix)) issues.push({ ...issue, type: 'unsupported', coined });
      else if (other) issues.push({ ...issue, type: 'inconsistent', evidence: other });
      else {
        // 名称可能写在证据里，也可能只写在改法里
        const list = provenList(given, issue.text, shown) ?? provenList(issue.fix, issue.text, shown);
        if (list) issues.push({ ...issue, type: 'conflict', evidence: list, listed: true });
        else unproven.push({ chapter, text: '「' + issue.text.slice(0, 60) + '」' + (issue.fix ? '，审核认为应改为：' + issue.fix : '可能与原文或别章不一致') });
      }
    }
  }
  const cleared = (Array.isArray(data.cleared) ? data.cleared : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= doubts);
  return { issues, cleared: [...new Set<number>(cleared)], unproven };
}

/** 与原文冲突、却没给出可用改法的：删句前再要一次改法。只错几个字就删整句，会把同句里正确的内容一起删掉 */
export const rewriteRequest = (issues: FactIssue[]) =>
  '返回单个 JSON 对象 {"fixes":[{"n":1,"new":"改正后的整句"}]}。下面每句稿件里有一处与资料不符。只改错的那几个字，其余照抄，不加新内容，不写“原文没有”这类核对的话；资料原句已经能说明该怎么改。整句都站不住的不写。引用文字用「」，不要用英文双引号。\n' +
  issues.map((x, k) => '[' + (k + 1) + '] 稿件：' + x.text + '\n资料原句：' + x.evidence + (x.fix ? '\n问题：' + x.fix : '')).join('\n');
export function parseRewrites(data: any, count: number): Map<number, string> {
  if (!Array.isArray(data?.fixes)) throw Error('缺少 fixes');
  return new Map(data.fixes.flatMap((x: any) => {
    const n = Number(x?.n);
    const next = str(x?.new, 600);
    return Number.isInteger(n) && n >= 1 && n <= count && next ? [[n - 1, next] as const] : [];
  }));
}

/** 写给用户看：带上整句和应改成什么。只截开头会停在没有问题的那半句，让人误以为那半句是错的 */
export const factNote = (x: FactIssue) => '第 ' + (x.chapter + 1) + ' 章' + TYPES[x.type] + '「' + clip(x.text, 160) + '」' + (x.fix ? '（问题在于：' + clip(x.fix, 100) + '）' : '');
