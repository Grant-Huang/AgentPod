/**
 * 大纲的“论证契约”：每章的结论、承接、独占论据和交接，写之前就定死。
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
  /** 直接回答提问点名的第几件事（从 1 起） */
  answers?: number[];
  /** 本章说有几项就要讲全的各项名称（几篇论文、几个方向） */
  must?: string[];
  /** 读者带着什么问题来读这一章，读完能带走什么 */
  ask?: string;
  gain?: string;
  /** 整篇写作时本章要讲的要点 */
  points?: string[];
  /** 本章最难看懂的关系（figureChoice.ts 的名称），画图时据此筛选图型 */
  relations?: string[];
  /** 归别的章展开、本章只能一句带过的内容（整篇写作） */
  brief?: string[];
  /** 由本章主讲的概念；其他章只能提名称，依据也只发给主讲章 */
  defines?: string[];
  /** 负责讲全的必讲清单编号 */
  lists?: number[];
  /** 属于第几篇（讲座几）；0 表示开场或结语 */
  piece?: number;
  /** 规划字数，按重要性分配 */
  words?: number;
};
export type OutlineContract = {
  terms?: { use: string; avoid: string }[];
  hooks?: { text: string; raise: number; close: number }[];
  /** 允许多章使用的要点（贯穿案例） */
  shared?: number[];
  lengthReason?: string;
  /** 结论先行的报告；缺省为层层递进。随提问定，不由模型填 */
  structure?: 'report';
  /** 提问点名要写的几件事 */
  topics?: string[];
};
type Item = ChapterContract & { heading: string; focus: string; cards: number[]; keep?: number };
type Outline = OutlineContract & { outline: Item[] };
/** 用户按篇给的要求：几篇、叫什么、每篇多少字 */
export type Pieces = { count: number; name: string; words: number; chapters: number };
type Length = { words: number; chapterWords: number; asked?: number; wordRange?: readonly [number, number]; pieces?: Pieces; sized?: boolean };

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function parseChapterContract(c: any): ChapterContract {
  const words = Number(c?.words);
  const answers = list(c?.answers).map(Number).filter(Number.isInteger);
  const defines = [...new Set(list(c?.defines).map((x) => text(x, 40)).filter(Boolean))].slice(0, 12);
  const must = [...new Set(list(c?.must).map((x) => text(x, 60)).filter(Boolean))].slice(0, 24);
  const points = list(c?.points).map((x) => text(x, 240)).filter(Boolean).slice(0, 16);
  const lists = list(c?.lists).map(Number).filter(Number.isInteger);
  const piece = c?.piece === undefined || c?.piece === null || c?.piece === '' ? NaN : Number(c.piece);
  const out: ChapterContract = {
    answers: answers.length ? answers : undefined,
    must: must.length ? must : undefined,
    defines: defines.length ? defines : undefined,
    points: points.length ? points : undefined,
    lists: lists.length ? lists : undefined,
    ask: text(c?.ask, 120), gain: text(c?.gain, 120),
    claim: text(c?.claim, 160), because: text(c?.because, 160), avoid: text(c?.avoid, 160),
    handoff: text(c?.handoff, 120), thread: text(c?.thread, 120),
    words: Number.isFinite(words) && words > 0 ? Math.round(words) : undefined,
  };
  // 0 有含义（开场或结语），不能当成没写
  return { ...Object.fromEntries(Object.entries(out).filter(([, v]) => v)), ...(Number.isInteger(piece) ? { piece } : {}) } as ChapterContract;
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

const NUMERALS = '零一二三四五六七八九十';
const numeral = (n: number) => (n <= 10 ? NUMERALS[n] : n < 20 ? '十' + NUMERALS[n - 10] : String(n));
/** 章名前缀里的篇号；没有前缀或超出篇数时为 undefined */
function prefixOf(heading: string, pieces: Pieces) {
  const name = pieces.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const no = '\\s*(\\d+|[一二两三四五六七八九十]+)\\s*';
  const m = new RegExp('^(?:' + name + no + '|第' + no + '[个场篇]?' + name + ')\\s*[：:、.·\\-—]*\\s*').exec(heading);
  const n = m ? toNumber(m[1] ?? m[2]) : 0;
  return m && n >= 1 && n <= pieces.count ? { n, rest: heading.slice(m[0].length) } : undefined;
}
const FRAME = /^(?:开场|开篇|导言|引言|前言|序|总论|结语|总结|小结|结束语|尾声|后记|附录)/;
/** 每章属于第几篇，0 表示不属于任何一篇的开场或结语。模型漏写时按前后章推断，不能因为一章没写就放弃分组 */
function pieceNumbers(outline: { heading: string; piece?: number }[], pieces: Pieces): number[] {
  const known = outline.map((c) => prefixOf(c.heading, pieces)?.n ?? (Number.isInteger(c.piece) && c.piece! >= 0 && c.piece! <= pieces.count ? c.piece : undefined));
  return known.map((n, i) => {
    if (n !== undefined) return n;
    const before = known.slice(0, i).reverse().find((x) => x);
    const after = known.slice(i + 1).find((x) => x);
    if ((!before || !after) && FRAME.test(outline[i].heading)) return 0;
    return before ?? after ?? 0;
  });
}
/** 归属定下来，前缀由代码统一加，后面改章名也不会丢 */
export function labelPieces<T extends { heading: string; piece?: number }>(outline: T[], pieces?: Pieces): T[] {
  if (!pieces) return outline;
  const numbers = pieceNumbers(outline, pieces);
  return outline.map((c, i) => {
    const rest = prefixOf(c.heading, pieces)?.rest ?? c.heading;
    const label = pieces.name + numeral(numbers[i]);
    return { ...c, piece: numbers[i], heading: numbers[i] ? label + (rest ? '：' + rest : '') : c.heading };
  });
}
/** 各篇的章节下标；某一篇没有章节时是空数组，由调用方当作不合格，不能跳过检查 */
export function pieceGroups(pieces: Pieces | undefined, outline: { heading: string; piece?: number }[]): number[][] | undefined {
  if (!pieces) return;
  const groups: number[][] = Array.from({ length: pieces.count }, () => []);
  pieceNumbers(outline, pieces).forEach((n, i) => { if (n) groups[n - 1].push(i); });
  return groups;
}
/** 每篇至少要写到的字数：“不少于”时等于约定字数，“约”时允许向下浮动 */
export const pieceFloor = (plan: Length) => Math.round((plan.pieces?.words ?? 0) * (plan.wordRange?.[0] ?? 0.75));

/** 各篇正文的实际字数；没有按篇要求或章节归不到篇时为空 */
export function pieceCounts(plan: Length, outline: { heading: string; piece?: number }[], sections: { paragraphs: string[] }[]) {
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
    // 开场和结语不算进任何一篇，写短
    items.forEach((c, i) => { if (!groups.some((g) => g.includes(i))) out[i] = { ...c, words: Math.min(800, c.words!) }; });
    for (const chapters of groups) {
      const sum = chapters.reduce((n, i) => n + items[i].words!, 0);
      const total = Math.max(words * low * 1.1, Math.min(words * high, sum));
      // 章数不够分时放宽单章上限，否则这一篇怎么写都到不了要求的字数
      const cap = Math.max(plan.chapterWords, Math.ceil((words * low * 1.1) / chapters.length));
      for (const i of chapters) out[i] = { ...items[i], words: Math.min(cap, Math.max(120, Math.round((items[i].words! * total) / sum))) };
    }
    return out;
  }
  const sum = items.reduce((n, c) => n + c.words!, 0);
  const total = Math.max(plan.words * low, Math.min(plan.words * high, sum));
  return items.map((c) => ({ ...c, words: Math.min(plan.chapterWords, Math.max(120, Math.round((c.words! * total) / sum))) }));
}

/** 哪几篇的章数不到要求：单章字数有上限，章数不够就写不满 */
export function thinPieces(outline: { heading: string; piece?: number }[], pieces?: Pieces): string {
  const thin = (pieceGroups(pieces, outline) ?? []).flatMap((g, i) => (g.length < pieces!.chapters ? [pieces!.name + (i + 1) + '只有 ' + g.length + ' 章'] : []));
  return thin.length ? thin.join('、') + '，每个' + pieces!.name + '至少要 ' + pieces!.chapters + ' 章。把内容多的章拆开，章数已满时合并章数多的那几个' + pieces!.name + '里的章节' : '';
}
/** 不用模型就能看出的结构问题 */
export function contractProblems(d: Outline, pieces?: Pieces): string[] {
  const at = (test: (c: Item, i: number) => boolean) => d.outline.flatMap((c, i) => (c.keep === undefined && test(c, i) ? [i + 1] : []));
  const noClaim = at((c) => !c.claim);
  const report = d.structure === 'report';
  // 报告各章并列，不要求承接
  const noLink = report ? [] : at((c, i) => i > 0 && !c.because);
  const owners = new Map<number, number[]>();
  // 报告第一章是全文结论，可以引用任何一章的要点
  d.outline.forEach((c, i) => (report && !i ? [] : c.cards).forEach((id) => owners.set(id, [...(owners.get(id) ?? []), i + 1])));
  const repeated = [...owners].filter(([id, chapters]) => chapters.length > 1 && !d.shared?.includes(id));
  const loose = (d.hooks ?? []).filter((h) => h.close > d.outline.length);
  return [
    thinPieces(d.outline, pieces),
    loose.length ? '前后呼应指向了不存在的章节：' + loose.map((h) => h.text).join('、') : '',
    missingTopics(d).length ? '提问点名的这些事没有一章直接回答：' + missingTopics(d).join('、') + '。补上对应章节，并在该章的 answers 里写上编号' : '',
    noClaim.length ? '第 ' + noClaim.join('、') + ' 章缺少结论句 claim' : '',
    noLink.length ? '第 ' + noLink.join('、') + ' 章没有写明为什么接在上一章之后（because）' : '',
    repeated.length ? '这些要点分给了多章，每条只能归一章：' + repeated.slice(0, 8).map(([id, c]) => '[' + id + '] 在第 ' + c.join('、') + ' 章').join('；') : '',
  ].filter(Boolean);
}

/**
 * 提问点名、却没有章节直接回答的事；报告第一章只是概括，不算回答。
 * 模型常漏填 answers：章名或本章要回答的问题里写着这件事的，也算回答了
 */
export function missingTopics(d: Outline): string[] {
  const from = d.structure === 'report' ? 1 : 0;
  const chapters = d.outline.slice(from);
  const covered = new Set(chapters.flatMap((c) => c.answers ?? []));
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // “反感点”和章名“反感与顾虑”说的是同一件事：比较时去掉笼统的尾字
  const core = (s: string) => plain(s).replace(/(?<=..)(?:的地方|点|项|情况|问题|方面)$/, '');
  const named = chapters.flatMap((c) => [plain(c.heading), plain(c.focus)]);
  return (d.topics ?? []).filter((topic, i) => !covered.has(i + 1) && !(core(topic) && named.some((s) => s.includes(core(topic)))));
}

/** 模型改不干净时由代码保证论据独占：归最先使用的章节；会让某章一条不剩时，把它留给那一章 */
export function assignOnce<T extends Outline>(d: T): T {
  const outline = d.outline.map((c) => ({ ...c, cards: [...c.cards] }));
  const shared = new Set(d.shared);
  // 沿用的旧章正文已定，它用过的要点优先归它
  const order = outline.map((_, i) => i).sort((a, b) => Number(outline[b].keep !== undefined) - Number(outline[a].keep !== undefined) || a - b);
  for (const id of new Set(outline.flatMap((c) => c.cards))) {
    if (shared.has(id)) continue;
    // 报告第一章是全文结论，引用别章的要点不算重复
    const users = order.filter((i) => i > 0 || d.structure !== 'report').filter((i) => outline[i].cards.includes(id));
    if (users.length < 2) continue;
    const owner = users.find((i) => outline[i].keep !== undefined) ?? users.find((i) => outline[i].cards.length === 1) ?? users[0];
    for (const i of users)
      if (i !== owner && outline[i].keep === undefined && outline[i].cards.length > 1) outline[i].cards = outline[i].cards.filter((x) => x !== id);
  }
  return { ...d, outline };
}

/** 大纲要填的内容。报告与讲稿的论证方式不同，要求分开写 */
export const contractRequest = (structure?: string) => EVIDENCE_FIRST + (structure === 'report' ? REPORT_CONTRACT : PROGRESSIVE_CONTRACT);
const EVIDENCE_FIRST =
  '先看资料能支撑什么，再定写什么：每章的 claim 必须能由本章 cards 列出的要点直接推出，不夸大、不预测；资料没谈到的事不要立章，哪怕读者可能关心。' +
  '章名、claim 或 focus 说有几项的（几篇论文、几个方向），用 must 逐个列出这几项的名称，照资料里的叫法写；一项都不能少，没有就空。' +
  '每章用 ask 写读者带着什么问题来读这一章，用 gain 写读完能带走什么；站在受众的角度写，受众以用户提问里说的为准，没说的才按资料推断。说不出读者为什么需要的章不要立。' +
  '每章用 defines 列出由本章主讲的概念、研究、案例和区分的名称，照资料里的叫法写；同一个概念全篇只归一章主讲，别的章只能一句带过，所以把讲同一概念的要点都放进主讲的那一章，不要拆到几章里各讲一遍。';
const REPORT_CONTRACT =
  '这是给读者查用的报告，按“结论先行、分项展开、行动收尾”组织。每章还要写：claim（本章得出的结论，一句可以被反驳的判断）、avoid（明确不讲、留给哪一章）、words（按重要性分配的字数）。' +
  '第一章是一页结论：总判断、最重要的依据、最大的风险、需要读者决定的事，读完这一章就知道答案，篇幅短。中间各章并列，每章回答一件事，按重要性排，互不重叠，不需要承接和悬念。' +
  '资料里谈到了行动、计划或待定事项的，最后一章写这些（谁负责、什么时候、怎样算完成；资料没有定的写“待定”），不复述前文结论；资料没谈到就不设这一章，不要自拟投资建议、预算、时间表和指标。' +
  '全篇还要写：terms（统一用词，[{"use":"采用的名称","avoid":"不再用的旧名或别名"}]，前后说法不同时采用最终版）、' +
  'shared（确需多章使用的要点编号，至多 3 个；第一章可以引用任何要点，其余要点只能归一章）。hooks 留空，because、handoff、thread 不用写。';
const PROGRESSIVE_CONTRACT =
  '大纲是论证契约，不是标题清单。每章还要写：claim（本章得出的结论，一句可以被反驳的判断）、because（因为上一章得出什么，所以本章要回答什么；第一章可空）、' +
  'avoid（明确不讲、留给哪一章）、handoff（结尾交给下一章的问题）、thread（贯穿案例在本章推进到哪一步，没有则空）、words（按重要性分配的字数，引子要短）。' +
  '全篇还要写：terms（统一用词，[{"use":"采用的名称","avoid":"不再用的旧名或别名"}]，前后说法不同时采用最终版）、' +
  'hooks（前后呼应，[{"text":"提出的问题或悬念","raise":1,"close":5}]）、shared（贯穿案例的要点编号，至多 3 个；其余要点只能归一章）。';

export const structureRules = (structure?: string) => structure === 'report' ? REPORT_RULES : PROGRESSIVE_RULES;
const REPORT_RULES =
  '结构按这五条查：1 只读第一章就知道总判断、主要依据和要决定的事；2 中间各章并列回答不同的问题，不重叠，合起来能支撑总判断，不要求互相承接；' +
  '3 提问点名的每件事都有一章直接回答，看章名就找得到；4 资料谈到行动和待定事项的，放在最后一章，不复述前文；资料没谈到的不要求设这一章；5 篇幅与重要性相称。';
const PROGRESSIVE_RULES =
  '结构按这五条查：1 只读各章结论句，能连成支撑中心论点的完整论证；2 删掉任一章论证会断，否则应合并或删除；3 对调任意两章会不通，否则只是并列堆放；' +
  '4 每章都说得出支撑中心论点的哪一部分；5 篇幅与重要性相称，引子不占大头。';

/** 每条要点大约能支撑多少字正文；经验值，只用来给大纲建议篇幅 */
const WORDS_PER_CARD = 130;
export function lengthRequest(plan: Length, cards = 0) {
  const [low, high] = plan.wordRange ?? [0.75, 1.25];
  const advice = Math.round(Math.max(plan.words * low, Math.min(plan.words * high, cards * WORDS_PER_CARD)) / 100) * 100;
  // 只在用户没写字数时按要点数量给建议
  return (plan.sized && cards ? '资料里共提取出 ' + cards + ' 条要点，建议全文约 ' + advice + ' 字。' : '') + '全文字数可按论据多少在 ' + Math.round(plan.words * low) + ' 到 ' + Math.round(plan.words * high) +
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
    c.ask && '读者带着这个问题来读：' + c.ask + (c.gain ? '；读完要能带走：' + c.gain : '') + '。每一段都要帮助回答它',
    c.claim && '本章必须论证出：' + c.claim,
    d.structure === 'report' && i === 0 && '这是一页结论：依次写总判断、主要依据、最大风险、需要决定的事；直接给答案，不铺垫、不卖关子',
    d.structure === 'report' && i > 0 && i === d.outline.length - 1 && '这是最后一章：前面各章的结论不再复述；写到行动时，资料里定了的照写，没有定的只写“待定”，不自拟预算、时间表和指标',
    d.structure === 'report' && i > 0 && '第一段直接给出本章结论，再写依据；不写承上启下的话',
    c.answers?.length && d.topics?.length && '本章直接回答提问点名的：' + c.answers.flatMap((n) => d.topics![n - 1] ?? []).join('、'),
    c.must?.length && '必须逐项讲到，每项都说清是什么、有什么作用，不能只提名字：' + c.must.join('、'),
    c.because && '开头承接：' + c.because,
    c.thread && '贯穿案例推进到：' + c.thread,
    c.avoid && '本章不讲：' + c.avoid,
    ...(d.hooks ?? []).flatMap((h) => (h.raise === i + 1 ? ['本章提出、留到第 ' + h.close + ' 章回应：' + h.text] : h.close === i + 1 ? ['本章要回应第 ' + h.raise + ' 章提出的：' + h.text] : [])),
    c.handoff && '结尾引出：' + c.handoff,
  ].filter(Boolean);
  return lines.length ? '本章论证契约（照此论证，正文里不要提到契约）\n' + lines.join('\n') + '\n' : '';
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
