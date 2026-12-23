/**
 * 大纲的“论证契约”：每章的结论、承接、独占论据和交接，写之前就定死；成稿后倒推一遍与它核对。
 * 这里只放可由代码判定的部分，论证是否成立由审核模型按同一套标准判断。
 */
import { countEffectiveWords } from '../dagEngine.ts';
import { stripCitations } from './citations.ts';
import { toNumber } from './sourceFidelity.ts';

export type ChapterContract = {
  /** 本章得出的结论句 */
  claim?: string;
  /** 为什么接在上一章之后 */
  because?: string;
  /** 明确不讲、留给别章的内容 */
  avoid?: string;
  /** 结尾交给下一章的问题 */
  handoff?: string;
  /** 贯穿案例在本章推进到哪一步 */
  thread?: string;
  /** 规划字数，按重要性分配 */
  words?: number;
};
export type OutlineContract = {
  terms?: { use: string; avoid: string }[];
  hooks?: { text: string; raise: number; close: number }[];
  /** 允许多章使用的要点（贯穿案例） */
  shared?: number[];
  lengthReason?: string;
};
type Item = ChapterContract & { heading: string; focus: string; cards: number[]; keep?: number };
type Outline = OutlineContract & { outline: Item[] };
/** 用户按篇给的要求：几篇、叫什么、每篇多少字 */
export type Pieces = { count: number; name: string; words: number; chapters: number };
type Length = { words: number; chapterWords: number; asked?: number; wordRange?: readonly [number, number]; pieces?: Pieces };

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function parseChapterContract(c: any): ChapterContract {
  const words = Number(c?.words);
  const out: ChapterContract = {
    claim: text(c?.claim, 160), because: text(c?.because, 160), avoid: text(c?.avoid, 160),
    handoff: text(c?.handoff, 120), thread: text(c?.thread, 120),
    words: Number.isFinite(words) && words > 0 ? Math.round(words) : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v)) as ChapterContract;
}

export function parseContract(data: any): OutlineContract {
  return {
    terms: list(data?.terms).map((x) => ({ use: text(x?.use, 40), avoid: text(x?.avoid, 80) })).filter((x) => x.use).slice(0, 12),
    hooks: list(data?.hooks)
      .map((x) => ({ text: text(x?.text, 100), raise: Number(x?.raise), close: Number(x?.close) }))
      .filter((x) => x.text && x.raise >= 1 && x.close > x.raise).slice(0, 6),
    shared: list(data?.shared).map(Number).filter(Number.isInteger).slice(0, 3),
    lengthReason: text(data?.lengthReason, 160),
  };
}

/** 按章名前缀（“讲座一：”）把章节归到各篇，返回每篇的章节下标；有章节认不出或有篇缺章时返回 undefined */
export function pieceGroups(pieces: Pieces | undefined, outline: { heading: string }[]): number[][] | undefined {
  if (!pieces) return;
  const name = pieces.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const no = '\\s*(\\d+|[一二两三四五六七八九十]+)\\s*';
  const prefix = new RegExp('^(?:' + name + no + '|第' + no + '[个场篇]?' + name + ')');
  const groups: number[][] = Array.from({ length: pieces.count }, () => []);
  for (const [i, { heading }] of outline.entries()) {
    const m = prefix.exec(heading);
    const group = m && groups[toNumber(m[1] ?? m[2]) - 1];
    if (!group) return;
    group.push(i);
  }
  return groups.every((g) => g.length) ? groups : undefined;
}
/** 每篇至少要写到的字数：“不少于”时等于约定字数，“约”时允许向下浮动 */
export const pieceFloor = (plan: Length) => Math.round((plan.pieces?.words ?? 0) * (plan.wordRange?.[0] ?? 0.75));

/** 各篇正文的实际字数；没有按篇要求或章节归不到篇时为空 */
export function pieceCounts(plan: Length, outline: { heading: string }[], sections: { paragraphs: string[] }[]) {
  return (pieceGroups(plan.pieces, outline) ?? []).map((chapters, i) => ({
    label: plan.pieces!.name + (i + 1),
    chapters,
    words: chapters.reduce((n, c) => n + countEffectiveWords(stripCitations(sections[c].paragraphs.join('\n\n'))), 0),
  }));
}

/** 把各章规划字数折算进允许的浮动范围；有章节没给字数时整体不用，沿用平均分配 */
export function fitWords<T extends Item>(items: T[], plan: Length): T[] {
  if (items.some((c) => !c.words)) return items.map(({ words: _words, ...c }) => c as unknown as T);
  const [low, high] = plan.wordRange ?? [0.75, 1.25];
  const groups = pieceGroups(plan.pieces, items);
  if (groups) {
    // 按篇给字数时逐篇折算：只看全文总量，会一篇写很多、另一篇不够。下限留 10% 余量，给精简和返工用
    const { words } = plan.pieces!;
    const out = [...items];
    for (const chapters of groups) {
      const sum = chapters.reduce((n, i) => n + items[i].words!, 0);
      const total = Math.max(words * low * 1.1, Math.min(words * high, sum));
      for (const i of chapters) out[i] = { ...items[i], words: Math.min(plan.chapterWords, Math.max(120, Math.round((items[i].words! * total) / sum))) };
    }
    return out;
  }
  const sum = items.reduce((n, c) => n + c.words!, 0);
  const total = Math.max(plan.words * low, Math.min(plan.words * high, sum));
  return items.map((c) => ({ ...c, words: Math.min(plan.chapterWords, Math.max(120, Math.round((c.words! * total) / sum))) }));
}

/** 不用模型就能看出的结构问题 */
export function contractProblems(d: Outline, pieces?: Pieces): string[] {
  const at = (test: (c: Item, i: number) => boolean) => d.outline.flatMap((c, i) => (c.keep === undefined && test(c, i) ? [i + 1] : []));
  const noClaim = at((c) => !c.claim);
  const noLink = at((c, i) => i > 0 && !c.because);
  const owners = new Map<number, number[]>();
  d.outline.forEach((c, i) => c.cards.forEach((id) => owners.set(id, [...(owners.get(id) ?? []), i + 1])));
  const repeated = [...owners].filter(([id, chapters]) => chapters.length > 1 && !d.shared?.includes(id));
  const loose = (d.hooks ?? []).filter((h) => h.close > d.outline.length);
  return [
    pieces && !pieceGroups(pieces, d.outline)
      ? '全文要分成 ' + pieces.count + ' 个' + pieces.name + '，每章章名都要以“' + pieces.name + '一：”这样的前缀开头，且每个' + pieces.name + '都有章节' : '',
    loose.length ? '前后呼应指向了不存在的章节：' + loose.map((h) => h.text).join('、') : '',
    noClaim.length ? '第 ' + noClaim.join('、') + ' 章缺少结论句 claim' : '',
    noLink.length ? '第 ' + noLink.join('、') + ' 章没有写明为什么接在上一章之后（because）' : '',
    repeated.length ? '这些要点分给了多章，每条只能归一章：' + repeated.slice(0, 8).map(([id, c]) => '[' + id + '] 在第 ' + c.join('、') + ' 章').join('；') : '',
  ].filter(Boolean);
}

/** 模型改不干净时由代码保证论据独占：归最先使用的章节；会让某章一条不剩时，把它留给那一章 */
export function assignOnce<T extends Outline>(d: T): T {
  const outline = d.outline.map((c) => ({ ...c, cards: [...c.cards] }));
  const shared = new Set(d.shared);
  // 沿用的旧章正文已定，它用过的要点优先归它
  const order = outline.map((_, i) => i).sort((a, b) => Number(outline[b].keep !== undefined) - Number(outline[a].keep !== undefined) || a - b);
  for (const id of new Set(outline.flatMap((c) => c.cards))) {
    if (shared.has(id)) continue;
    const users = order.filter((i) => outline[i].cards.includes(id));
    if (users.length < 2) continue;
    const owner = users.find((i) => outline[i].keep !== undefined) ?? users.find((i) => outline[i].cards.length === 1) ?? users[0];
    for (const i of users)
      if (i !== owner && outline[i].keep === undefined && outline[i].cards.length > 1) outline[i].cards = outline[i].cards.filter((x) => x !== id);
  }
  return { ...d, outline };
}

export const CONTRACT_REQUEST =
  '大纲是论证契约，不是标题清单。每章还要写：claim（本章得出的结论，一句可以被反驳的判断）、because（因为上一章得出什么，所以本章要回答什么；第一章可空）、' +
  'avoid（明确不讲、留给哪一章）、handoff（结尾交给下一章的问题）、thread（贯穿案例在本章推进到哪一步，没有则空）、words（按重要性分配的字数，引子要短）。' +
  '全篇还要写：terms（统一用词，[{"use":"采用的名称","avoid":"不再用的旧名或别名"}]，前后说法不同时采用最终版）、' +
  'hooks（前后呼应，[{"text":"提出的问题或悬念","raise":1,"close":5}]）、shared（贯穿案例的要点编号，至多 3 个；其余要点只能归一章）。';

export const STRUCTURE_RULES =
  '结构按这五条查：1 只读各章结论句，能连成支撑中心论点的完整论证；2 删掉任一章论证会断，否则应合并或删除；3 对调任意两章会不通，否则只是并列堆放；' +
  '4 每章都说得出支撑中心论点的哪一部分；5 篇幅与重要性相称，引子不占大头。';

export function lengthRequest(plan: Length) {
  const [low, high] = plan.wordRange ?? [0.75, 1.25];
  return '全文字数可按论据多少在 ' + Math.round(plan.words * low) + ' 到 ' + Math.round(plan.words * high) +
    ' 之间取，不注水也不硬压；与 ' + plan.words + ' 字不同时用 lengthReason 写一句给读者看的理由。';
}

/** 全篇相同的部分：论证链与统一用词 */
export function chainText(d: Outline) {
  if (!d.outline.some((c) => c.claim)) return '全篇目录 ' + d.outline.map((c) => c.heading).join(' / ') + '\n';
  return '全篇论证链（其他章的论据最多一句带过，不展开）\n' +
    d.outline.map((c, i) => i + 1 + '. ' + c.heading + (c.claim ? '｜结论：' + c.claim : '')).join('\n') + '\n' +
    (d.terms?.length ? '统一用词 ' + d.terms.map((t) => '用「' + t.use + '」' + (t.avoid ? '，不用「' + t.avoid + '」' : '')).join('；') + '\n' : '');
}

/** 第 i 章自己的契约 */
export function chapterContractText(d: Outline, i: number) {
  const c = d.outline[i];
  const lines = [
    c.claim && '本章必须论证出：' + c.claim,
    c.because && '开头承接：' + c.because,
    c.thread && '贯穿案例推进到：' + c.thread,
    c.avoid && '本章不讲：' + c.avoid,
    ...(d.hooks ?? []).flatMap((h) => (h.raise === i + 1 ? ['本章提出、留到第 ' + h.close + ' 章回应：' + h.text] : h.close === i + 1 ? ['本章要回应第 ' + h.raise + ' 章提出的：' + h.text] : [])),
    c.handoff && '结尾引出：' + c.handoff,
  ].filter(Boolean);
  return lines.length ? '本章论证契约（照此论证，正文里不要提到契约）\n' + lines.join('\n') + '\n' : '';
}

/** 成稿倒推出的每章实际内容；必须覆盖全部章节 */
export function parseReverse(data: any, count: number): string[] {
  const found = new Map(list(data?.chapters).map((c) => [Number(c?.n), c]));
  return Array.from({ length: count }, (_, i) => {
    const c = found.get(i + 1);
    const claim = text(c?.claim, 200);
    if (!claim) throw Error('缺少第 ' + (i + 1) + ' 章的倒推结果');
    return '实际结论：' + claim + '｜承接：' + (text(c.from, 120) || '无') + '｜讲到：' + list(c.points).map((p) => text(p, 60)).filter(Boolean).slice(0, 12).join('、');
  });
}

/** 实际字数与约定字数的差距及原因；只写能核实的事实和规划时给出的理由 */
export function lengthNote(plan: Length, d: Outline, sections: string[]) {
  const counts = sections.map(countEffectiveWords);
  const actual = counts.reduce((a, b) => a + b, 0);
  const agreed = plan.asked ?? plan.words;
  const gap = Math.round(((actual - agreed) / agreed) * 100);
  const head = '全文约 ' + actual + ' 字，' + (plan.asked ? '约定 ' : '默认篇幅 ') + agreed + ' 字';
  if (Math.abs(gap) < 10) return head + '。';
  const reasons: string[] = [];
  if (agreed > plan.words) reasons.push('单次写作上限为 ' + plan.words + ' 字');
  const planned = d.outline.every((c) => c.words) ? d.outline.reduce((n, c) => n + c.words!, 0) : plan.words;
  if (Math.abs(planned - plan.words) / plan.words >= 0.05)
    reasons.push('规划时调整为约 ' + planned + ' 字' + (d.lengthReason ? '，理由是：' + d.lengthReason.replace(/[。.]$/, '') : '（模型没有给出理由）'));
  if (Math.abs(actual - planned) / planned >= 0.1) {
    const longer = actual > planned;
    const off = counts
      .map((n, i) => ({ i, n, want: d.outline[i].words ?? Math.round(planned / counts.length) }))
      .filter((x) => (longer ? x.n > x.want * 1.1 : x.n < x.want * 0.9))
      .sort((a, b) => Math.abs(b.n - b.want) - Math.abs(a.n - a.want)).slice(0, 3);
    reasons.push('实际写作比规划' + (longer ? '长' : '短') + (off.length ? '，主要是' + off.map((x) => '第 ' + (x.i + 1) + ' 章（规划 ' + x.want + '、实写 ' + x.n + '）').join('、') : ''));
  }
  return head + '，' + (gap > 0 ? '多' : '少') + '了 ' + Math.abs(gap) + '%。原因：' + (reasons.join('；') || '规划与实际写作各有小幅出入') + '。';
}
