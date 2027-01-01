/**
 * 必讲清单：动笔前从资料里找出成组的并列项（几篇论文、几个方向、几个模块），由代码核对每一项都有章节负责。
 * 不靠大纲模型自觉：漏列就整组不讲，后面的验收也发现不了。
 */
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { alike, bareName, rowName, sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

export type SourceList = { id: number; title: string; items: string[]; /** 由代码从资料里列出，组名可能只是所在的小标题 */ listed?: true };
type Chapter = { heading: string; focus: string; claim?: string; cards: number[]; keep?: number; must?: string[]; lists?: number[] };
type Card = { id: number; claim: string; quote: string };

const MAX_LISTS = 8;
/** 代码列出的表格和编号列表另算，最多再加这么多组 */
const MAX_TOTAL = 16;
const MAX_CANDIDATES = 40;
const MAX_ITEMS = 12;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 两组名称大半相同，就是同一组 */
const sameList = (a: string[], b: string[]) => a.filter((v) => b.some((w) => normalizeQuote(w) === normalizeQuote(v))).length > Math.min(a.length, b.length) * 0.6;

/** 表格一行里名称以外的各格；name 是列名 */
type Cell = { name: string; text: string };
export type Candidate = { title: string; items: string[]; table: boolean; /** 表格的整行，键是去掉标点的名称 */ rows?: Record<string, Cell[]> };
const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.replace(/\*\*/g, '').trim());
/** 每一行名称对应的其余各格 */
function rowCells(rows: string[], head: string[]): Record<string, Cell[]> {
  return Object.fromEntries(rows.flatMap((l) => {
    const name = normalizeQuote(rowName(l));
    const cells = cellsOf(l);
    const at = cells.findIndex((x) => normalizeQuote(bareName(x)) === name);
    const rest = cells.flatMap((text, k) => (k > at && text ? [{ name: head[k] ?? '', text }] : []));
    return name && at >= 0 && rest.length ? [[name, rest]] : [];
  }));
}
/** 这一组对应资料里哪张表的整行；不是从表格来的返回空。每次从资料现取，不存进断点 */
export const rowsFor = (items: string[], candidates: Candidate[]) => candidates.find((x) => x.rows && sameList(items, x.items) && items.some((v) => x.rows![normalizeQuote(v)]))?.rows;
/** “甲（对应的研究方向：乙）”：写作时连同整行一起给 */
export const rowLine = (item: string, rows?: Record<string, Cell[]>) => {
  const cells = rows?.[normalizeQuote(item)];
  return item + (cells ? '（' + cells.map((x) => (x.name ? x.name + '：' : '') + x.text).join('；').slice(0, 300) + '）' : '');
};
/** 名称讲了、同一行的对应内容却没讲的各项。换了说法也算讲到，所以只能当线索；太短的格（“高”“是”）判断不了，不算 */
export function thinRows(items: string[], rows: Record<string, Cell[]> | undefined, paragraphs: string[]): string[] {
  if (!rows) return [];
  const whole = normalizeQuote(paragraphs.join('\n'));
  return items.flatMap((item) => {
    const gone = (rows[normalizeQuote(item)] ?? []).filter(({ text }) => {
      const key = normalizeQuote(text);
      // 整格是英文名的不必讲
      return key.length >= 4 && /\p{Script=Han}/u.test(key) && !whole.includes(key) && !paragraphs.some((p) => sharedIn(text, p) >= 0.6);
    });
    return gone.length ? [rowLine(item, { [normalizeQuote(item)]: gone })] : [];
  });
}
const COUNT = /([两二三四五六七八九十]|\d{1,2})\s*(?:大|个|种|类|项|篇|条|步|层|点|组|方面)/g;
const DIGITS = '零一二三四五六七八九十';
/** 一句话里说了有几个 */
const numberOf = (s: string) => (s === '两' ? 2 : /^\d+$/.test(s) ? Number(s) : DIGITS.indexOf(s));
const counts = (s: string) => [...s.matchAll(COUNT)].map((m) => numberOf(m[1]));
/** 整行加粗当小标题用，排在各级小标题之下 */
const BOLD_LEVEL = 7;

/**
 * 资料里现成的表格、编号列表和成组的小标题，由代码直接列出来。
 * 靠模型每次重新找，同一份附件这次找得到、下次找不到；代码列好后模型只判断要不要讲。
 * 小标题（包括整行加粗）只在前文写明有几个、实际也正好有几个时才收，否则分不清是并列内容还是章节目录
 */
export function sourceLists(docs: UploadedDocumentContext[]): Candidate[] {
  const all: Candidate[] = [];
  const add = (names: string[], title: string, table: boolean, max = 16, rows?: Record<string, Cell[]>) => {
    const items = [...new Map(names.filter((x) => { const n = normalizeQuote(x).length; return n >= 2 && n <= max; }).map((x) => [normalizeQuote(x), x] as const)).values()];
    // 多数项是整句话的不是名称清单
    if (items.length >= 3 && items.length * 2 > names.filter(Boolean).length) all.push({ title: (title || '并列项').slice(0, 40), items: items.slice(0, MAX_ITEMS), table, ...(rows && Object.keys(rows).length ? { rows } : {}) });
  };
  for (const doc of docs) {
    /** 当前所在的各级小标题；组名取它，或紧挨着的一句短引语 */
    let path: { level: number; text: string }[] = [];
    let lead = '';
    /** 上一个小标题之后的正文，用来找“有五个方向”这样的话 */
    let intro: string[] = [];
    /** 每一级正在数的同级小标题 */
    const series = new Map<number, { title: string; said: number[]; names: { name: string; order: number }[] }>();
    const endSeries = (level: number) => {
      for (const [k, x] of [...series]) if (k >= level) {
        series.delete(k);
        // 同级里夹着“小结”这类不带序号的，先只看带序号的
        const own = [x.names.filter((y) => y.order), x.names].find((y) => y.length >= 3 && (x.said.includes(y.length) ||
          // 章节目录用的是 # 标题；整行加粗又从一起连续编号的，没写数目也收
          (k === BOLD_LEVEL && y.every((z, n) => z.order === n + 1))));
        if (own) add(own.map((y) => y.name), x.title, false, 40);
      }
    };
    let group: { rows: string[]; table: boolean } | undefined;
    const close = () => {
      if (!group) return;
      const names = group.rows.map(rowName);
      // 分隔行（|---|）上面的是表头
      const cut = group.table ? group.rows.findIndex((l) => /^[|\s:-]+$/.test(l.trim())) + 1 : 0;
      add(names.slice(cut), lead || path.at(-1)?.text || (cut ? names[0] : ''), group.table, 16, group.table ? rowCells(group.rows.slice(cut), cut > 1 ? cellsOf(group.rows[cut - 2]) : []) : undefined);
      group = undefined;
    };
    let fenced = false;
    for (const raw of doc.fullText.split('\n')) {
      const line = raw.trim();
      if (/^(?:`{3,}|~{3,})/.test(line)) { fenced = !fenced; close(); continue; }
      if (fenced) continue;
      const table = /^\|.*\|/.test(line);
      const numbered = /^\d+\\?[.、)]\s+\S/.test(line);
      if (table || numbered) {
        if (group && group.table !== table) close();
        // 从 1 重新编号的是另一份列表
        if (group && numbered && /^1\\?[.、)]/.test(line)) close();
        (group ??= { rows: [], table }).rows.push(line);
        continue;
      }
      if (!line) { if (group?.table) close(); continue; }
      // 列表项下面缩进的说明不打断列表
      if (group && !group.table && /^\s/.test(raw)) continue;
      close();
      const head = /^(#{1,6})\s+(.+)$/.exec(line);
      const bold = /^\*\*([^*]+)\*\*[：:]?$/.exec(line);
      const text = (head?.[2] ?? bold?.[1] ?? line).replace(/\*\*/g, '').trim();
      // 只有符号或数字的标题是网页控件导出的残留（滑块读数），不打断前后
      if ((head || bold) && !/\p{L}/u.test(text)) continue;
      // 引出清单的短句才当组名，整句正文不当
      lead = !head && !bold && /[：:]$/.test(text) && text.length <= 24 && !/[。！？]/.test(text) ? text.slice(0, -1) : '';
      if (!head && !bold) { intro.push(text); continue; }
      const level = head ? head[1].length : BOLD_LEVEL;
      endSeries(level + 1);
      path = path.filter((x) => x.level < level);
      const name = bareName(text);
      const order = name !== text ? /^第?(\d+|[一二三四五六七八九十]+)/.exec(text)?.[1] : undefined;
      // 又从一数起，是另一串
      if (order === '1' || order === '一') endSeries(level);
      const parent = path.at(-1)?.text ?? '';
      const own = series.get(level) ?? { title: parent, said: [parent, ...intro.slice(-3)].flatMap(counts), names: [] };
      own.names.push({ name: name.split(/[：:（(]|——/)[0].trim(), order: order ? numberOf(order) : 0 });
      series.set(level, own);
      path.push({ level, text: name });
      intro = [];
    }
    close();
    endSeries(1);
  }
  const out: Candidate[] = [];
  // 表格比编号列表更可能是成组的内容，超出上限时先留表格
  for (const x of [...all.filter((y) => y.table), ...all.filter((y) => !y.table)]) {
    if (out.length < MAX_CANDIDATES && !out.some((y) => sameList(x.items, y.items))) out.push(x);
  }
  return out;
}

export const inventoryRequest = (source: string, prompt: string, candidates: Candidate[] = []) =>
  '以下是资料全文。\n' + source + '\n\n' + inventoryTask(prompt, candidates);
/** 不带资料全文的部分，供和别的步骤合成一次请求 */
export const inventoryTask = (prompt: string, candidates: Candidate[] = []) =>
  '必讲清单：从头到尾找出资料里成组出现、写成稿时读者会期待逐项讲到的并列项，例如几篇论文、几个方向、几种方法、几个模块、几个步骤。' +
  '返回单个 JSON 对象 {"lists":[{"title":"这一组是什么","items":["名称"]}]}。同一组分散在资料各处的合并成一组，一项都不能漏；items 只写名称，照资料里的写法逐字抄，中英文都有时写最常用的那个。' +
  '讲座或稿子本身的安排（系列有哪几场、各章标题、各场受众）不是内容，不列。只列与用户要求有关、对理解全文重要的，最多 ' + MAX_LISTS + ' 组；随口举的例子、只有一项的、一句话带过的不列。没有就返回空数组。' +
  (candidates.length ? '\n下面几组是代码从资料的表格、编号列表和成组的小标题里列出来的，名称不用再抄，也不要在 lists 里重复。逐组判断：按用户要求，读者会不会期待成稿逐项讲到？在同一个 JSON 对象里加上 "found":[{"n":1,"must":true,"title":"这一组是什么","why":"不必讲时写原因"}]，每组都要有一项。对照资料里前后文判断；后来被否定或替换掉的、随口举例的、讲稿子怎么安排的，must 写 false。\n' +
    candidates.map((x, k) => '[' + (k + 1) + '] ' + (x.table ? '表格' : '清单') + '「' + x.title + '」：' + x.items.join('、')).join('\n') : '') +
  '\n用户要求：' + prompt.slice(0, 800);

/**
 * 资料里找不到的名称去掉；剩下不足两项的、和前面某组大半重合的不要。
 * candidates 是代码列出的组：模型说不必讲的去掉并记下理由；没有答到的，表格照讲，编号列表不讲
 */
export function parseInventory(data: any, docs: UploadedDocumentContext[], candidates: Candidate[] = []): { lists: SourceList[]; skipped: string[]; /** 该讲但超出上限的组：不逐字查，交给对应章节核对 */ extra: SourceList[] } {
  if (!Array.isArray(data?.lists)) throw Error('缺少 lists');
  const raw = docs.map((d) => normalizeQuote(d.fullText));
  if (candidates.length && !Array.isArray(data.found)) throw Error('缺少 found');
  const out: SourceList[] = [];
  const skipped: string[] = [];
  const extra: SourceList[] = [];
  candidates.forEach((x, k) => {
    const said = (data.found as any[]).find((y) => Number(y?.n) === k + 1);
    const must = typeof said?.must === 'boolean' ? said.must : x.table;
    if (must) { const to = out.length < MAX_TOTAL ? out : extra; to.push({ id: to.length + 1, title: str(said?.title, 40) || x.title, items: x.items, listed: true }); }
    else skipped.push('「' + x.title + '」（' + (str(said?.why, 80) || '没有说明原因') + '）');
  });
  const limit = Math.min(MAX_TOTAL, out.length + MAX_LISTS);
  for (const x of data.lists) {
    const items = [...new Map<string, string>((Array.isArray(x?.items) ? x.items : []).map((v: unknown) => str(v, 60))
      .filter((v: string) => normalizeQuote(v).length >= 2 && raw.some((t) => t.includes(normalizeQuote(v))))
      .map((v: string) => [normalizeQuote(v), v] as const)).values()].slice(0, MAX_ITEMS);
    const title = str(x?.title, 40);
    if (!title || items.length < 2 || out.length >= limit) continue;
    if (out.some((y) => sameList(items, y.items))) continue;
    out.push({ id: out.length + 1, title, items });
  }
  return { lists: out, skipped, extra };
}

/**
 * 超出上限的组归内容最相近的一章：先看大纲里逐字提到几项，都没提到的再看用词相近程度。
 * 不派就没有哪一章会收到“必须讲”的要求（实测：两组因此整组漏写）；用词也毫不相干的才不派
 */
export function assignExtras(outline: { heading: string; points?: string[] }[], extras: SourceList[]): SourceList[][] {
  const texts = outline.map((c) => normalizeQuote([c.heading, ...(c.points ?? [])].join('\n')));
  const out: SourceList[][] = outline.map(() => []);
  for (const x of extras) {
    const score = texts.map((t) => x.items.filter((v) => t.includes(normalizeQuote(v))).length + (t.includes(normalizeQuote(x.title)) ? 2 : 0));
    const best = Math.max(0, ...score);
    const near = best ? score : texts.map((t) => sharedIn(x.title, t) * 2 + x.items.reduce((n, v) => n + sharedIn(v, t), 0) / x.items.length);
    const most = Math.max(0, ...near);
    if (most > 0) out[near.indexOf(most)].push(x);
  }
  return out;
}
/** 这一组在正文里还缺哪几项；“甲 / 乙”连写的，两个名称分开出现也算讲到 */
export const missingItems = (x: SourceList, text: string) => { const key = normalizeQuote(text); return x.items.filter((v) => !v.split(/[/／]/).every((y) => key.includes(normalizeQuote(y)))); };

/** 组名已经写明是在安排讲稿 */
const STAGING = /(?:演讲|叙事|讲述)(?:的)?(?:逻辑|顺序|主线)|(?:[两二三四五六七八九十\d]|各|每)\s*(?:场|讲)(?:讲座|分享|课程)?(?:的|之间的?)?(?:差异|定位|分工|安排|关系|受众)/;
/** 说的是稿子本身怎么分场、叫什么名的清单：列成必讲，等于要求正文介绍策划 */
export function isArrangement(x: SourceList, piece: string | undefined, planned: string[]): boolean {
  if (STAGING.test(x.title)) return true;
  // 代码列出的组，组名可能只是所在的小标题（“对整个系列讲座的补充”），里面可以是正经内容：只凭上面的明确说法去掉，其余交给模型
  if (x.listed) return false;
  if (/系列|分场|场次|(?:讲座|课程|分享|章节|稿子|文章)(?:的)?(?:安排|标题|名称|顺序|结构|受众)/.test(x.title) || (piece && x.title.includes(piece))) return true;
  const notes = planned.map(normalizeQuote);
  return x.items.filter((v) => notes.some((y) => y.includes(normalizeQuote(v)))).length > x.items.length / 2;
}

export const listLine = (x: SourceList) => '[' + x.id + '] ' + x.title + '：' + x.items.join('、');
export const inventoryText = (lists: SourceList[]) => lists.length
  ? '必讲清单（每一组都要有章节逐项讲全；负责的章用 lists 写上编号，一组分给几章时每章都写）\n' + lists.map(listLine).join('\n') + '\n' : '';

/** 没有任何一章认领的清单 */
export const unclaimed = (lists: SourceList[], outline: Chapter[]) => lists.filter((x) => !outline.some((c) => c.lists?.includes(x.id)));

/** 大纲各章都没怎么提到、代码派不准的清单：请大纲模型指定，不能硬塞给第一章 */
export function unplaced(lists: SourceList[], outline: { heading: string; points?: string[] }[]): SourceList[] {
  const texts = outline.map((c) => normalizeQuote([c.heading, ...(c.points ?? [])].join('\n')));
  return lists.filter((x) => !texts.some((t) => t.includes(normalizeQuote(x.title)) || x.items.filter((v) => t.includes(normalizeQuote(v))).length >= Math.max(2, x.items.length * 0.3)));
}
export const listPlaceRequest = (lists: SourceList[], outline: { heading: string; points?: string[] }[]) =>
  '下面几组内容成稿必须逐项讲到，但大纲没有写明归哪一章。为每一组选内容最合适的一章，看这组内容要说明什么问题，不看顺序；每组都要选。\n大纲\n' +
  outline.map((c, i) => (i + 1) + '. ' + c.heading + '：' + (c.points ?? []).join('；')).join('\n') + '\n待安排\n' + lists.map(listLine).join('\n') +
  '\n返回单个 JSON 对象，id 照抄方括号里的编号：{"places":[{"id":1,"chapter":2}]}';
/** 清单编号 → 章（从 0 数） */
export function parsePlaces(data: any, lists: SourceList[], chapters: number): Map<number, number> {
  if (!Array.isArray(data?.places)) throw Error('缺少 places');
  const out = new Map<number, number>(data.places.flatMap((x: any): [number, number][] => {
    const [id, chapter] = [Number(x?.id), Number(x?.chapter) - 1];
    return lists.some((y) => y.id === id) && Number.isInteger(chapter) && chapter >= 0 && chapter < chapters ? [[id, chapter]] : [];
  }));
  if (!out.size) throw Error('places 里没有有效的编号');
  return out;
}

/** 把清单落到各章的 must：认领的章里谁写到了这一项就归谁；没人认领的，归内容最相近的一章 */
export function assignLists<T extends Chapter>(outline: T[], lists: SourceList[], cards: Card[], from = 0): T[] {
  const open = outline.flatMap((c, i) => (c.keep === undefined && i >= from ? [i] : []));
  if (!open.length || !lists.length) return outline;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const texts = outline.map((c) => normalizeQuote([c.heading, c.focus, c.claim ?? '', ...c.cards.flatMap((id) => [byId.get(id)?.claim ?? '', byId.get(id)?.quote ?? ''])].join('\n')));
  const must = outline.map((c) => [...(c.must ?? [])]);
  const plain = outline.map((c) => [c.heading, c.focus, c.claim ?? ''].join('；').split('；'));
  for (const x of lists) {
    const claimed = open.filter((i) => outline[i].lists?.includes(x.id));
    const score = (i: number) => x.items.filter((v) => texts[i].includes(normalizeQuote(v))).length + (texts[i].includes(normalizeQuote(x.title)) ? 2 : 0) +
      // 一项都没逐字提到时看字面相近，否则总是落到第一章
      Math.max(0, ...plain[i].map((v) => alike(x.title, v))) * 0.9;
    const main = claimed.length ? claimed : [[...open].sort((a, b) => score(b) - score(a))[0]];
    const home = [...main].sort((a, b) => score(b) - score(a))[0];
    for (const item of x.items) {
      const key = normalizeQuote(item);
      // 大纲模型自己已列进某章的不再重复安排
      if (must.some((m) => m.some((v) => normalizeQuote(v) === key))) continue;
      must[main.find((i) => texts[i].includes(key)) ?? home].push(item);
    }
  }
  return outline.map((c, i) => (must[i].length ? { ...c, must: must[i] } : c));
}

/** 到处都出现的词不能用来划分依据，否则整份资料都归了一章 */
const COMMON = 0.12;
/**
 * 每个概念只有一个主讲章，由代码落实：讲这个概念的要点都移给主讲章。
 * 对话里同一个概念会在多处提到，成了几条不同的要点；只保证“一条要点归一章”，几章还是会各讲一遍。
 * from：报告第一章是全文结论，不当主讲章，要点也不动
 */
export function assignConcepts<T extends Chapter & { defines?: string[] }>(outline: T[], cards: Card[], docs: UploadedDocumentContext[], from = 0): T[] {
  const lines = docs.flatMap((d) => d.fullText.split('\n').map(normalizeQuote).filter(Boolean));
  const usable = (key: string) => {
    const hits = lines.filter((l) => l.includes(key)).length;
    return key.length >= 3 && hits > 0 && (lines.length < 20 || hits <= Math.max(3, lines.length * COMMON));
  };
  const owner = new Map<string, number>();
  const names = outline.map(() => [] as string[]);
  // 沿用的旧章正文已定，它讲过的优先归它；必讲清单由代码派过，比模型自己写的可靠
  const order = outline.map((_, i) => i).filter((i) => i >= from).sort((a, b) => Number(outline[b].keep !== undefined) - Number(outline[a].keep !== undefined) || a - b);
  for (const pick of [(c: T) => c.must, (c: T) => c.defines]) for (const i of order) for (const name of pick(outline[i]) ?? []) {
    const key = normalizeQuote(name);
    if (owner.has(key) || !usable(key)) continue;
    owner.set(key, i);
    names[i].push(name);
  }
  const lists = outline.map((c) => [...c.cards]);
  const byId = new Map(cards.map((c) => [c.id, normalizeQuote(c.claim + '\n' + c.quote)]));
  order.forEach((i) => {
    if (outline[i].keep !== undefined) return;
    for (const id of outline[i].cards) {
      const told = [...owner].filter(([key]) => byId.get(id)?.includes(key)).map(([, k]) => k);
      // 同时讲到本章概念的留下；不能把一章的要点搬空
      if (!told.length || told.includes(i) || lists[i].length < 2) continue;
      const to = told.find((k) => outline[k].keep === undefined);
      if (to === undefined) continue;
      lists[i] = lists[i].filter((x) => x !== id);
      if (!lists[to].includes(id)) lists[to].push(id);
    }
  });
  return outline.map((c, i) => (i < from ? c : {
    ...c, cards: lists[i], defines: names[i].length ? names[i] : undefined,
    // 同一项列进几章的必讲清单，等于要求每章都讲一遍
    must: c.must?.filter((x) => (owner.get(normalizeQuote(x)) ?? i) === i),
  }));
}
/** 别的章主讲的概念：写进提示，也用来把讲它们的原文行挡在本章依据之外 */
export function othersConcepts(outline: { defines?: string[] }[], i: number): { name: string; chapter: number }[] {
  return outline.flatMap((c, k) => (k === i ? [] : (c.defines ?? []).map((name) => ({ name, chapter: k }))));
}
/** 这一行讲的是别章的概念，又没提到本章的 */
export function belongsElsewhere(outline: { defines?: string[] }[], i: number): (line: string) => boolean {
  const others = othersConcepts(outline, i).map((x) => normalizeQuote(x.name));
  const own = (outline[i].defines ?? []).map(normalizeQuote);
  return (line) => {
    const key = normalizeQuote(line);
    return others.some((x) => key.includes(x)) && !own.some((x) => key.includes(x));
  };
}
