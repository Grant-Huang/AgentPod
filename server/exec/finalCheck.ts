/**
 * 整篇写作的定稿核对：全部正文写够、排好之后只查这一轮。
 *
 * 原先依据、口吻、重复、病句、上下文分几道查，每道删改几句，后一道看不到前一道造成的断裂。
 * 这里让审核模型对照资料全文一次查完一篇，有问题就重写所在的整段；代码只收站得住的改写稿，不删句子。
 * 没采用的带着原因请它改一次，仍不行的写进“未达标”，不悄悄放过。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { proven, reviewTalk } from './factCheck.ts';
import { sentenceUnits } from './grounding.ts';
import { bodyText, processTalk, voiced } from './polish.ts';
import { normalizeQuote, unsourcedNumbers } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
const TYPES = { fact: '与资料不符或没有依据', repeat: '与别处重复', voice: '谈到了稿子或讲座本身', unclear: '所指不明或没有交代', count: '说的数目与列出的不符', language: '读不通' };
type Kind = keyof typeof TYPES;
/** from、to 是段落编号，从 1 数；都为 0 时是章末结论 */
export type Fix = { chapter: number; from: number; to: number; type: Kind; why: string; evidence: string; text: string };
export type Rejected = Fix & { reason: string; /** 这几段的原文；别处改动后编号会变，按它说明是哪一段 */ was?: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const FENCE = /^\s*(?:`{3,}|~{3,})/m;
const HEADING = /^\s*#{3,6}\s+\S/;
const lines = (s: Section) => s.paragraphs.map((p, k) => '[' + (k + 1) + '] ' + p).join('\n') + '\n[0] 结论：' + s.takeaway;

/** 谈讲座本身的话：只作为线索交给审核，资料本来就在讲怎么办讲座时由它判断 */
const stageTalk = (name: string) => new RegExp('(?:这|本|前面?几?|上|下)一?(?:场|个|次|篇|讲)?' + name + '|' + name + '(?:的)?(?:听众|观众|讲者|现场|开头|结尾|里|中)|(?:听众|讲者)(?:朋友)?|前面?几(?:场|讲)');

/** 代码能指出的可疑处；是不是问题由审核判断 */
export function checkHints(sections: Section[], chapters: number[], name: string, sources: string[], process: boolean): string[] {
  const seen = new Map<string, number>();
  const talk = stageTalk(name);
  return sections.flatMap((s, i) => sentenceUnits(s).flatMap((u): string[] => {
    const key = normalizeQuote(u.text);
    const before = seen.get(key);
    if (key.length >= 12) seen.set(key, before ?? i);
    if (!chapters.includes(i)) return [];
    const where = '第 ' + (i + 1) + ' 章「' + u.text.slice(0, 60) + '」';
    return [
      ...(key.length >= 12 && before !== undefined ? [where + '在第 ' + (before + 1) + ' 章已逐字出现过'] : []),
      ...(!process && (talk.test(u.text) || voiced(u.text).length || processTalk(u.text, sources).length) ? [where + '像在谈稿子、讲座或资料本身'] : []),
    ];
  })).slice(0, 30);
}

const RULES = '改写整段：text 是代替这几段的完整新稿，段内没有问题的句子照抄，长度与原来相近；改完要接得上前后段，不说半句话。只用资料里有的内容，不加资料里没有的数字、例子和引语，保留“可能”“只是类比”这类限定。' +
  'text 是给读者看的，不写“原文没有”“资料未说明”这类核对的话，不提讲座、听众和现场。段首有“### 小标题”的保留。引用文字用「」，不要用英文双引号。';

export function finalCheckRequest(p: { source: string; headings: string[]; sections: Section[]; chapters: number[]; earlier: string; hints: string[]; process: boolean }) {
  return '以下是资料全文。\n' + p.source + '\n\n' + (p.earlier ? '以下是前面已经定稿的内容，只用来查重复。\n' + p.earlier + '\n\n' : '') +
    '以下是待核对的成稿，不是依据；段落前是编号，[0] 是章末结论。\n' + p.chapters.map((i) => '第 ' + (i + 1) + ' 章 ' + p.headings[i] + '\n' + lines(p.sections[i])).join('\n\n') +
    '\n\n定稿核对：只有这一次机会，下面几类一次查全，有问题的把所在段落重写。措辞喜好不报，标明“本文判断”的个人看法不算没有依据。\n' +
    '- fact：数字、时间、因果、归属与资料不符，或资料里没有依据；资料前后说法不同时以后来确定的为准。\n' +
    '- repeat：把前面定稿内容或本篇别处讲过的研究、原因、例子又完整讲一遍，换了说法也算。先出现的保留，改后出现的：换成资料里还没讲到的相关内容，长度相近。一两句的回扣不算。\n' +
    (p.process ? '' : '- voice：谈稿子、资料或讲座本身的话，例如“这场讲座的讲者”“对听众来说”“资料提到”，改成直接讲内容。给读者自己做的小练习不算，但不要说成在现场做。\n') +
    '- unclear：“这个框架”“第四条主线”“其中第二层”在前文找不到所指；人物、产品没交代是谁、是什么；没说是谁的个人经历。\n' +
    '- count：说了几个、几项，实际列出的对不上；按资料补齐，资料里没有的改掉数目。\n' +
    '- language：语病、错别字、只有半句、前后句接不上，小标题里的错字也算。\n' +
    (p.hints.length ? '代码查到的线索，逐条判断，确有问题才改：\n' + p.hints.map((x) => '  ' + x).join('\n') + '\n' : '') + RULES +
    // 先逐条对照再下结论：直接问“有没有问题”，有的模型会不核对就回答没有
    '\n返回单个 JSON 对象。先在 checks 里给每一章列出 3 到 5 个关键论断和资料里对应的原句，再写 fixes：{"checks":[{"chapter":1,"claim":"论断","source":"资料原句，没有则空","ok":true}],' +
    '"fixes":[{"chapter":1,"from":3,"to":3,"type":"' + Object.keys(TYPES).filter((x) => !p.process || x !== 'voice').join('|') + '","why":"一句话说明问题","evidence":"fact 逐字抄资料里能证明的一句，资料里没有就留空","text":"整段新稿"}]}。同一段有几个问题合成一项；一项最多连着 3 段；没有问题时 fixes 为空数组，最多 20 项。';
}

const parseFix = (x: any): Fix => ({
  chapter: Number(x?.chapter) - 1, from: Number(x?.from), to: Number(x?.to ?? x?.from), type: Object.hasOwn(TYPES, x?.type) ? x.type : 'unclear',
  why: str(x?.why, 200), evidence: str(x?.evidence, 400), text: str(x?.text, 3000).replace(/^\[\d+\]\s*/gm, '').replace(/^结论：/, ''),
});
/** 位置不存在的不要 */
export function parseFinalCheck(data: any, sections: Section[], chapters: number[]): Fix[] {
  if (!Array.isArray(data?.fixes)) throw Error('缺少 fixes');
  return data.fixes.slice(0, 24).map(parseFix).filter((x: Fix) => chapters.includes(x.chapter) && (x.from === 0 ? x.to === 0
    : Number.isInteger(x.from) && Number.isInteger(x.to) && x.from >= 1 && x.to >= x.from && x.to - x.from < 3 && x.to <= sections[x.chapter].paragraphs.length));
}

const oldText = (x: Fix, s: Section) => (x.from ? s.paragraphs.slice(x.from - 1, x.to).join('\n') : s.takeaway);

/** 改写稿不能用的原因；能用时返回空 */
function unusable(x: Fix, sections: Section[], docs: UploadedDocumentContext[], prompt: string): string {
  const old = oldText(x, sections[x.chapter]);
  if (!x.text) return '没有给出改写稿';
  if (normalizeQuote(x.text) === normalizeQuote(old)) return '与原文相同';
  if (FENCE.test(old)) return '这一段是代码';
  if (!x.from && x.text.includes('\n')) return '结论只写一句';
  if (x.type === 'fact' && x.evidence && !proven(x.evidence, docs.map((d) => normalizeQuote(d.fullText)))) return '引用的依据在资料里找不到';
  const had = new Set(unsourcedNumbers(old, docs, prompt));
  const numbers = unsourcedNumbers(x.text, docs, prompt).filter((n) => !had.has(n));
  if (numbers.length) return '带进了资料里没有的数字 ' + numbers.slice(0, 3).join('、');
  if (reviewTalk({ text: old, next: x.text })) return '把核对的话写进了正文';
  const [was, now] = [normalizeQuote(old).length, normalizeQuote(x.text).length];
  if (now < was * 0.5 || now > was * 1.7 + 80) return '长度与原来差得太多（原来 ' + was + ' 字，改写稿 ' + now + ' 字）';
  // 改写稿里新写的句子，不能是别处已有的原句
  const mine = new Set(sentenceUnits({ paragraphs: old.split('\n'), takeaway: '' }).map((u) => normalizeQuote(u.text)));
  const rest = sections.map((s, i) => (i !== x.chapter ? bodyText(s) : x.from ? [...s.paragraphs.filter((_, k) => k < x.from - 1 || k >= x.to), s.takeaway].join('\n') : s.paragraphs.join('\n'))).map(normalizeQuote);
  const copied = sentenceUnits({ paragraphs: x.text.split('\n'), takeaway: '' }).find((u) => { const k = normalizeQuote(u.text); return k.length >= 12 && !mine.has(k) && rest.some((r) => r.includes(k)); });
  return copied ? '「' + copied.text.slice(0, 40) + '」在别处已经写过' : '';
}

/**
 * 逐项替换。编号按核对时的原稿，所以同一章从后往前换；重叠的只用第一项。
 * allowed 判断整篇换完还行不行（字数、必讲内容），返回不行的原因
 */
export function applyFinalCheck(fixes: Fix[], sections: Section[], docs: UploadedDocumentContext[], prompt: string, allowed: (chapter: number, next: Section) => string): { done: Fix[]; rejected: Rejected[] } {
  const done: Fix[] = [];
  const rejected: Rejected[] = [];
  const taken = new Map<number, [number, number][]>();
  const usable = fixes.filter((x) => {
    const own = taken.get(x.chapter) ?? [];
    const reason = own.some(([a, b]) => x.from <= b && x.to >= a) ? '与另一处改写重叠' : unusable(x, sections, docs, prompt);
    if (reason) rejected.push({ ...x, reason }); else taken.set(x.chapter, [...own, [x.from, x.to]]);
    return !reason;
  });
  for (const x of usable.sort((a, b) => a.chapter - b.chapter || b.from - a.from)) {
    const s = sections[x.chapter];
    const next: Section = { paragraphs: [...s.paragraphs], takeaway: s.takeaway };
    if (x.from) {
      const first = s.paragraphs[x.from - 1].split('\n')[0];
      // 漏了小标题的补上，免得内容归到上一节
      const text = HEADING.test(first) && !HEADING.test(x.text) ? first + '\n' + x.text : x.text;
      next.paragraphs.splice(x.from - 1, x.to - x.from + 1, ...text.split(/\n\s*\n/).map((y) => y.trim()).filter(Boolean));
    } else next.takeaway = x.text;
    const reason = allowed(x.chapter, next);
    if (reason) { rejected.push({ ...x, reason }); continue; }
    Object.assign(s, next);
    done.push(x);
  }
  return { done, rejected };
}

/** 没采用的改写稿只重写一次；位置按现在的稿子重新编号，改过的段落不在内 */
export const reviseRequest = (items: { old: string; around: string; fix: Rejected }[], evidence: string) =>
  '下面几处查出了问题，但上次的改写稿不能用。按原因重写。' + RULES + '\n返回单个 JSON 对象，n 是第几处：{"texts":[{"n":1,"text":"整段新稿"}]}。\n' +
  items.map((x, k) => '第 ' + (k + 1) + ' 处\n问题：' + TYPES[x.fix.type] + '，' + x.fix.why + '\n上次不能用的原因：' + x.fix.reason + '\n前后文：' + x.around + '\n原稿：' + x.old).join('\n\n') +
  (evidence ? '\n\n以下是资料里相关的段落\n' + evidence : '');
export function parseRevise(data: any, count: number): Map<number, string> {
  if (!Array.isArray(data?.texts)) throw Error('缺少 texts');
  return new Map(data.texts.flatMap((x: any) => (Number(x?.n) >= 1 && Number(x?.n) <= count && str(x?.text, 3000) ? [[Number(x.n) - 1, str(x.text, 3000)] as const] : [])));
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
