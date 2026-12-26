/**
 * 定稿前的全文核对：审核模型带着资料全文看整篇成稿，找出与原文冲突、没有依据、发言归属不明和各章不一致的说法。
 *
 * 逐章审核只看得到几千字的原文片段，既会把原文有的内容报成“没有出处”，也查不出跨段的误读。
 * 模型的意见要先由代码核实（稿件里确有这句、所引原文确实存在），核实不了的不采用。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { chainText } from './outlineContract.ts';
import { normalizeQuote } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
/** 逐章审核留下的疑点；chapter 从 0 起 */
export type Doubt = { chapter: number; text: string };
export type FactIssue = {
  chapter: number;
  type: 'conflict' | 'unsupported' | 'speaker' | 'inconsistent';
  /** 稿件里的原句 */
  text: string;
  /** 冲突时为资料原文，不一致时为另一章的原句 */
  evidence: string;
  fix: string;
  /** 证据是图或清单里的一组名称，不是连续的原句：可以据此改稿，但不足以据此删句 */
  listed?: boolean;
};
/** unproven：稿件里确有这句，但模型给的证据查不到，先当疑点，复查时再要一次证据 */
export type FactResult = { issues: FactIssue[]; cleared: number[]; unproven: Doubt[] };

const TYPES: Record<FactIssue['type'], string> = {
  conflict: '与原文冲突', unsupported: '全文没有依据', speaker: '发言归属没有依据', inconsistent: '与别章不一致',
};
/** 改不好时要从成稿里删掉的两类；另外两类删了会误伤，只如实说明 */
export const mustRemove = (x: FactIssue) => !x.listed && (x.type === 'conflict' || x.type === 'unsupported');

export function factRequest(source: string, d: Parameters<typeof chainText>[0], sections: Section[], chapters: number[], doubts: Doubt[]) {
  return '以下是资料全文。\n' + source + '\n\n以下是待核对的成稿，不是依据。\n' +
    chapters.map((i) => '第' + (i + 1) + '章 ' + d.outline[i].heading + '\n' + sections[i].paragraphs.join('\n') + '\n结论：' + sections[i].takeaway).join('\n\n') +
    '\n\n定稿核对：资料是全文，逐条核对成稿的关键论断，只报影响结论或会误导读者的，最多 12 条，措辞和文风不报。' +
    '重点查：全文立论所依赖的“矛盾、冲突、因果”在原文里是否成立，两段话说的是不是同一件事；数字、时间、范围、谁负责；' +
    '原文没标说话人却写成“客户原话”，或把成稿自己的归纳说成某人的说法；同一份清单、数量、时长在各章是否一致。标明“本文建议”或“推断”的内容不报。\n' +
    (doubts.length ? '另外逐条裁定下面的疑点：全文里有依据，或稿件里已经没有这个问题的，把编号写进 cleared；确有问题的写进 issues。\n' +
      doubts.map((x, k) => '[' + (k + 1) + '] 第' + (x.chapter + 1) + '章：' + x.text).join('\n') + '\n' : '') +
    // 先逐条对照再下结论：直接问“有没有问题”，有的模型会不核对就回答没有
    '返回单个 JSON 对象。先在 checks 里给每一章列出 2 到 4 个最关键的论断，写明资料里对应的原句和是否相符，数字、数量、时长、归属、矛盾关系优先；再把不相符的写进 issues。结构 {"checks":[{"chapter":1,"claim":"稿件的论断","source":"资料原句，没有则空","ok":false}],"issues":[{"chapter":1,"type":"conflict|unsupported|speaker|inconsistent","text":"稿件里的原句，逐字复制一句","evidence":"conflict 逐字复制资料里相反的一句；inconsistent 逐字复制另一章的原句；原文在图里时逐字列出图中的各个名称，用、隔开；其余留空","fix":"应当改成什么"}],"cleared":[1]}，' +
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
const visible = (s: string) => s.replace(/<[^<>]*>/g, '\n');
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
  for (const x of data.issues.slice(0, 12)) {
    const chapter = Number(x?.chapter) - 1;
    const issue: FactIssue = { chapter, type: x?.type, text: str(x?.text, 300), evidence: '', fix: str(x?.fix, 200) };
    if (!drafts[chapter] || !Object.hasOwn(TYPES, issue.type) || !has([drafts[chapter]], issue.text)) continue;
    if (issue.type === 'unsupported') {
      if (!has([...raw, ...shown], issue.text)) issues.push(issue);
    } else if (issue.type === 'speaker') issues.push(issue);
    else {
      const given = str(x?.evidence, 400);
      const original = proven(given, raw);
      const other = original ? undefined : proven(given, drafts.filter((_, i) => i !== chapter));
      if (original) issues.push({ ...issue, type: 'conflict', evidence: original });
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

/** 写给修改模型看的一条意见 */
export const factProblem = (x: FactIssue) =>
  TYPES[x.type] + '：「' + x.text + '」' +
  (x.evidence ? '，' + (x.type === 'inconsistent' ? '另一章写的是' : x.listed ? '原文列出的是' : '原文是') + '「' + x.evidence + '」' : '') +
  (x.fix ? '，应改为：' + x.fix : '') + '。由它推出的说法一并改掉';

/** 写给用户看：带上整句和应改成什么。只截开头会停在没有问题的那半句，让人误以为那半句是错的 */
export const factNote = (x: FactIssue) => '第 ' + (x.chapter + 1) + ' 章' + TYPES[x.type] + '「' + clip(x.text, 160) + '」' + (x.fix ? '（问题在于：' + clip(x.fix, 100) + '）' : '');
