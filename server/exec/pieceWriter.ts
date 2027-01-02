/**
 * 整篇写作：用户要求“N 个讲座、每个若干字”且强模型一次读得下资料全文时使用。
 *
 * 原先的做法是把资料拆成要点、分到各章、逐章写，再反复审核改写。各章只看得到片段，容易重复、跑题，
 * 改写又会带来新问题。这里改为：先定各篇分工，再列各篇要点，然后由强模型看着资料全文把一篇一次写完。
 * 写完一篇马上由代码数字数、查漏项，不够就把整篇重写一次，不往稿子里插段落；仍不够的如实标明。全部写完后才核对（finalCheck.ts）。
 */
import { countEffectiveWords } from '../dagEngine.ts';
import { stripCitations } from './citations.ts';
import type { Pieces } from './outlineContract.ts';
import { similarPoints } from './overlap.ts';
import { RELATION_RULE, readRelations } from './figureChoice.ts';
import { normalizeQuote } from './sourceFidelity.ts';

/** 一篇的分工：回答什么问题、讲什么、哪些留给别的篇 */
export type PiecePart = { title: string; question: string; covers: string[]; leaves: string };
/** brief：归别的章展开、本章只能一句带过的内容 */
export type PieceChapter = { heading: string; ask: string; points: string[]; /** 本章最难看懂的关系，画图时筛选图型用 */ relations?: string[]; brief?: string[]; /** 必讲清单里分给本章的各项 */ must?: string[]; /** 清单放不下的组，讲到时要讲全 */ also?: string[] };
export type PiecePlan = PiecePart & { chapters: PieceChapter[] };
type Section = { paragraphs: string[]; takeaway: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strs = (v: unknown, max: number, count: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, count) : []);
const intro = (source: string) => '以下是资料全文。\n' + source + '\n\n';
/** 资料常是策划这份稿子的对话：策划过程不是内容。用户要的就是策划方案时不加这句 */
const OFFSTAGE = '资料里商量这份稿子怎么做的话（分几场、起什么名、各场讲给谁、时长、先讲什么后讲什么）只供你安排结构，不是要讲的内容。';
/** 每篇至多比规划多一章，避免切得太碎 */
export const chapterLimit = (pieces: Pieces) => pieces.chapters + 1;

export const splitRequest = (source: string, pieces: Pieces, process: boolean) => intro(source) + splitTask(pieces, process);
const splitTask = (pieces: Pieces, process: boolean) =>
  '确定分工：全文由 ' + pieces.count + ' 个' + pieces.name + '组成，每个约 ' + pieces.words + ' 字。先定每个' + pieces.name + '各讲什么，不列章节、不写正文。' +
  (process ? '' : OFFSTAGE) +
  '每个' + pieces.name + '回答一个读者真会问的问题，内容合起来覆盖资料的重点，彼此不重复；同一个概念、研究或例子只归一个' + pieces.name + '。资料前后说法不同时，以后来确定的为准。\n' +
  '返回单个 JSON 对象，parts 必须正好 ' + pieces.count + ' 项：{"title":"全文标题","parts":[{"title":"不带序号的标题，不超过 30 字","question":"回答的问题","covers":["要讲的内容"],"leaves":"留给别的' + pieces.name + '讲的内容"}]}';

/** 动笔前读一遍资料，把查存疑、列必讲清单、定分工一次做完；哪一件不可用，再单独请求那一件 */
export const readingRequest = (source: string, tasks: { check: string; lists: string }, pieces: Pieces, process: boolean) =>
  intro(source) + '一次做完下面三件事，互不影响，每件都要做完整。结果分三段写：每段先单独一行写段名【check】、【lists】或【split】，下一行起写这件事要的那一个 JSON 对象，写完再写下一段；不要把三个对象合成一个，也不要代码围栏。\n' +
  '【check】' + tasks.check + '\n\n【lists】' + tasks.lists + '\n\n【split】' + splitTask(pieces, process);

export type ReadingPart = 'check' | 'lists' | 'split';
/** 每段从这样的一行开始 */
export const READING_PART = /^[ \t]*\**【(?:check|lists|split)】/gm;
export function readingPart(raw: string, name: ReadingPart): string {
  const from = raw.search(new RegExp('^[ \\t]*\\**【' + name + '】', 'm'));
  if (from < 0) return '';
  const rest = raw.slice(from).replace(/^[^】]*】\**\s*/, '');
  const end = rest.search(new RegExp(READING_PART.source, 'm'));
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

export function parseSplit(data: any, pieces: Pieces): { title: string; parts: PiecePart[] } {
  const title = str(data?.title, 60);
  const parts = (Array.isArray(data?.parts) ? data.parts : []).map((x: any): PiecePart => ({
    title: str(x?.title, 40), question: str(x?.question, 120), covers: strs(x?.covers, 120, 12), leaves: str(x?.leaves, 200),
  }));
  const wrong = [
    !title && '缺少 title',
    parts.length !== pieces.count && 'parts 要正好 ' + pieces.count + ' 项，实际 ' + parts.length + ' 项',
    parts.some((x: PiecePart) => !x.title || !x.question || !x.covers.length) && '有的项缺少 title、question 或 covers',
    new Set(parts.map((x: PiecePart) => normalizeQuote(x.title))).size < parts.length && '标题有重复',
  ].filter(Boolean);
  if (wrong.length) throw Error('分工不符合要求：' + wrong.join('；'));
  return { title, parts };
}

const partLines = (parts: PiecePart[], pieces: Pieces) => parts.map((x, i) =>
  pieces.name + (i + 1) + '《' + x.title + '》回答：' + x.question + '；讲：' + x.covers.join('、') + (x.leaves ? '；不讲：' + x.leaves : '')).join('\n');

/** only：这次要列的篇（从 0 数）；done：已经列好的，供避免重复 */
export const pointsRequest = (source: string, parts: PiecePart[], pieces: Pieces, only: number[], done: (PiecePlan | undefined)[], process: boolean, notes: string[], /** 要配图时，每章多标一行关系 */ visual = false) =>
  intro(source) + '列出要点：分工已定，为' + only.map((i) => pieces.name + (i + 1)).join('、') + '各列 ' + pieces.chapters + ' 到 ' + chapterLimit(pieces) + ' 章，每章写清回答的问题和要讲的要点。' +
  (process ? '' : OFFSTAGE + '不要为它立章，也不要列进要点。') +
  '要点写具体：是什么、为什么、例子、数字、限定条件，都要出自资料。论文、方法、模块这类成组的内容逐项列出，一项不漏。不设介绍全系列或交代背景的开场章，不设只重复前文的总结章。\n分工\n' +
  partLines(parts, pieces) + '\n' +
  (done.some(Boolean) ? '已经列好的，不要重复其中的内容\n' + done.flatMap((x, i) => (x && !only.includes(i) ? [pieces.name + (i + 1) + '：' + x.chapters.map((c) => c.heading + '（' + c.points.join('、').slice(0, 200) + '）').join('；')] : [])).join('\n') + '\n' : '') +
  (notes.length ? '上次的问题，这次必须改掉：' + notes.join('；') + '\n' : '') +
  '每个' + pieces.name + '只能有 ' + pieces.chapters + ' 到 ' + chapterLimit(pieces) + ' 行“## ”，多一章整个作废。内容多就把相近的并进同一章，写成它的要点，不要另立一章；写完数一遍。\n' +
  '只返回纯文本，不要 JSON、表格、代码围栏和开场白。每个' + pieces.name + '一行“# ”，每章一行“## ”，竖线前是不带序号的章名（不超过 30 字）、竖线后是本章回答的问题；每条要点单独一行，以“- ”开头，不分层级。' + (visual ? RELATION_RULE : '') + '格式如下：\n' +
  only.map((i) => '# ' + pieces.name + (i + 1) + '\n## 章名 | 本章回答的问题\n' + (visual ? '关系：对照\n' : '') + '- 要点\n- 要点').join('\n');

const DIGITS = '一二三四五六七八九十';
const numberOf = (x: string) => (/^\d+$/.test(x) ? Number(x) : DIGITS.indexOf(x) + 1);
/** 大纲的行结构，不含文字：供检查明细说明错在哪里 */
const shapeOf = (rows: string[]) => rows.map((l) => /^#+/.exec(l)?.[0] ?? (/^\s*[-*+•·]/.test(l) ? '-' : /^\s*\d+[.、)]/.test(l) ? '1.' : '文'))
  .reduce<[string, number][]>((out, x) => { const last = out.at(-1); if (last?.[0] === x) last[1]++; else out.push([x, 1]); return out; }, [])
  .map(([x, n]) => (n > 1 ? x + '×' + n : x)).join(' ').slice(0, 160);

/**
 * 从纯文本里认出各篇、各章和要点。容忍编号、空行、加粗、代码围栏、开场白和标题多写一级；
 * 不用 JSON：一次列四篇约一万字，任何一处括号写错都会让四篇全部作废。
 */
function readOutline(raw: string, only: number[], pieces: Pieces): { part: number; chapters: PieceChapter[]; rows: string[] }[] {
  const n = '(\\d+|[' + DIGITS + '])';
  const unit = pieces.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const partOf = new RegExp('^(?:第\\s*' + n + '\\s*(?:个|场|篇|部分)?\\s*(?:' + unit + '|讲|场|篇|部分)|' + unit + '\\s*' + n + ')\\s*(?=$|[\\s《：:.、|｜—-])[：:.、|｜—\\s-]*(.*)$');
  const found: { part: number; chapters: PieceChapter[]; rows: string[] }[] = [];
  const rows = raw.split('\n').filter((l) => l.trim() && !/^\s*(?:`{3,}|~{3,}|-{3,}\s*$)/.test(l));
  for (const row of rows) {
    const line = row.replace(/\*\*|__/g, '').trimEnd();
    const level = /^\s*(#{1,6})\s*/.exec(line)?.[1].length ?? 0;
    const text = line.replace(/^\s*#{1,6}\s*/, '').trim();
    let own = found.at(-1);
    const named = partOf.exec(text);
    const part = named ? numberOf(named[1] ?? named[2]) - 1 : -1;
    // 没有井号的，只有整行就是篇名才算，免得把开场白认成一篇；同一篇里再出现篇名的二级标题是带前缀的章名
    if (named && !(own?.part === part && level > 1) && (level || !named[3] || /《/.test(text))) {
      found.push({ part, chapters: [], rows: [row] });
      continue;
    }
    const numbered = /^\s*\d+(?:\.\d+)*[.、)]?\s*\S/.test(line) && /[|｜]/.test(line);
    const isChapter = level > 0 || numbered;
    // 只要一篇时可以不写篇名
    if (!own && only.length === 1 && isChapter && (level > 1 || /[|｜]/.test(text))) { own = { part: only[0], chapters: [], rows: [] }; found.push(own); }
    if (!own) continue;
    own.rows.push(row);
    if (isChapter) {
      const bare = (named && part === own.part ? named[3] : text).replace(new RegExp('^(?:第\\s*[\\d' + DIGITS + ']+\\s*章[：:、.\\s]*|' + (own.part + 1) + '\\.\\d+[.、:：)]?\\s*|\\d+[.、)](?!\\d)\\s*)'), '');
      const at = bare.search(/[|｜]/);
      own.chapters.push({ heading: str(at < 0 ? bare : bare.slice(0, at), 40), ask: str(at < 0 ? '' : bare.slice(at + 1), 120), points: [] });
      continue;
    }
    const chapter = own.chapters.at(-1);
    if (!chapter) continue;
    const relation = /^\s*(?:[-*+•·]\s*)?(?:最难看懂的)?关系\s*[：:]\s*(.*)$/.exec(line);
    // 认不出关系、又不是写“没有”的，当作普通要点，不丢内容
    if (relation && !chapter.relations && !chapter.points.length && (readRelations(relation[1]).length || /^(?:没有|无)?[。.]?$/.test(relation[1].trim()))) { chapter.relations = readRelations(relation[1]); continue; }
    const ask = /^\s*(?:[-*+•·]\s*)?(?:本章)?(?:要?回答的?)?问题\s*[：:]\s*(.+)$/.exec(line);
    if (ask && !chapter.ask && !chapter.points.length) { chapter.ask = str(ask[1], 120); continue; }
    const point = /^(\s*)(?:[-•·]\s*|[*+]\s+|\d+(?:[.、)](?!\d))\s*)(\S.*)$/.exec(line);
    // 缩进的下级条目和折行接在上一条后面，不丢内容
    if (chapter.points.length && /^(?: {2,}|\t)/.test(line)) chapter.points[chapter.points.length - 1] = (chapter.points.at(-1)! + '；' + (point?.[2] ?? line.trim())).slice(0, 400);
    else if (point && chapter.points.length < 40) chapter.points.push(point[2].trim().slice(0, 400));
  }
  return found;
}

/** 逐篇判断：合格的收下，不合格的写明原因，只重列那几篇。shapes 与 wrong 一一对应，只有结构、没有文字 */
export function parsePoints(raw: string, only: number[], pieces: Pieces): { plans: Map<number, PieceChapter[]>; wrong: string[]; shapes: string[] } {
  const plans = new Map<number, PieceChapter[]>();
  const wrong: string[] = [];
  const shapes: string[] = [];
  const all = readOutline(raw, only, pieces);
  const problem = (chapters: PieceChapter[]) => {
    const empty = chapters.findIndex((c) => !c.heading || !c.points.length);
    return chapters.length < pieces.chapters || chapters.length > chapterLimit(pieces) ? '要 ' + pieces.chapters + ' 到 ' + chapterLimit(pieces) + ' 章，实际 ' + chapters.length + ' 章'
      : empty >= 0 ? '第 ' + (empty + 1) + ' 章没有' + (chapters[empty].heading ? '要点' : '章名')
      : new Set(chapters.map((c) => normalizeQuote(c.heading))).size < chapters.length ? '章名重复' : '';
  };
  for (const i of only) {
    const label = pieces.name + (i + 1);
    const own = all.filter((x) => x.part === i);
    const good = own.find((x) => !problem(x.chapters));
    if (good) { plans.set(i, good.chapters); continue; }
    wrong.push(own.length ? label + problem(own[0].chapters) : '缺少' + label);
    shapes.push(shapeOf(own[0]?.rows ?? raw.split('\n').filter((l) => l.trim())));
  }
  return { plans, wrong, shapes };
}

const planLines = (plans: PiecePlan[], pieces: Pieces, only?: number) => plans.flatMap((x, i) => (only !== undefined && only !== i ? [] : [
  pieces.name + (i + 1) + '《' + x.title + '》回答：' + x.question + (x.leaves ? '；不讲：' + x.leaves : ''),
  ...x.chapters.map((c, k) => '  ' + (i + 1) + '.' + (k + 1) + ' ' + c.heading + (c.ask ? '（' + c.ask + '）' : '') + '：' + c.points.join('；') +
    (c.brief?.length ? '；以下内容在别处展开，这里最多用一句话直接说出结论，不要说“这里不展开”：' + c.brief.join('；') : '')),
])).join('\n');

/** 大纲由另一次请求独立审核：列大纲的模型自己定问题、自己检查，发现不了整章跑题 */
const auditLines = (plans: PiecePlan[], pieces: Pieces) => plans.map((x, i) => pieces.name + (i + 1) + '《' + x.title + '》\n' +
  x.chapters.map((c, k) => '  ' + (i + 1) + '.' + (k + 1) + ' ' + c.heading + '\n' + c.points.map((v, n) => '    [' + (i + 1) + '.' + (k + 1) + '.' + (n + 1) + '] ' + v).join('\n')).join('\n')).join('\n');

/** 代码比出来的相近要点，让审核逐对判断；是不是同一内容仍由它定 */
const closePoints = (plans: PiecePlan[]) => {
  const pairs = similarPoints(plans.flatMap((x, i) => x.chapters.flatMap((c, k) => c.points.map((text, n) => ({ id: [i + 1, k + 1, n + 1].join('.'), chapter: i + '.' + k, text })))));
  return pairs.length ? '\n这几对要点字面相近，逐对判断是不是同一内容，是的都写进 same：' + pairs.join('；') : '';
};

export const auditRequest = (plans: PiecePlan[], pieces: Pieces, process: boolean) =>
  '审核下面的大纲，只看用户要求。先逐条对照各' + pieces.name + '、各章的要点，把讲同一内容的归成一组写进 same，换了说法、详略不同的也算（同一个研究、概念、例子，同一组原因或步骤）；keep 是最该展开讲它的那一条，repeat 是其余各条。只是用到同一个概念、讲的是新内容的不算。再找出两类章节写进 drop：一是与用户要的内容无关、听众用不上的' +
  (process ? '' : '，尤其是介绍这份稿子怎么分场、怎么定名、讲给谁、各场什么关系的') + '；二是与前面某章讲同一件事、去掉后不缺内容的。整章都该去掉的，points 留空；只有个别要点该去掉的，points 逐条写编号，并照抄那条要点的开头，编号和文字对不上的不会执行；why 只说被去掉的这几条。核心结论、适用范围和限定条件（例如“只是类比”）是内容，不能去掉。拿不准的不报。\n' + auditLines(plans, pieces) + closePoints(plans) +
  '\n返回单个 JSON 对象，编号照抄方括号里的，没有就返回空数组；引用文字用「」，不要用英文双引号：{"same":[{"keep":"1.2.3","repeat":["3.1.2"],"what":"重复的内容，10 字以内"}],"drop":[{"part":1,"chapter":2,"heading":"照抄章名","points":[{"id":"1.2.3","text":"照抄这条要点的前 15 个字"}],"why":"原因"}]}';

/** 去掉要点前核对编号、文字和理由说的是同一条：编号错了会删掉不该删的，宁可不删并记下来（wrong） */
export function parseAudit(data: any, plans: PiecePlan[]): { drop: { part: number; chapter: number; points: number[]; why: string }[]; wrong: string[] } {
  if (!Array.isArray(data?.drop)) throw Error('缺少 drop');
  const seen = new Set<PieceChapter>();
  const wrong: string[] = [];
  const drop = data.drop.flatMap((x: any) => {
    const [part, chapter] = [Number(x?.part) - 1, Number(x?.chapter) - 1];
    const own = plans[part]?.chapters[chapter];
    // 同一章只认第一条意见：去掉要点后编号会变
    if (!own || seen.has(own)) return [];
    seen.add(own);
    const why = str(x?.why, 160) || '与要求无关';
    const place = [part + 1, chapter + 1].join('.');
    const refuse = (reason: string) => { wrong.push(place + '「' + own.heading + '」' + reason + '（理由写的是：' + why + '）'); return []; };
    const key = normalizeQuote(str(x?.heading, 200));
    if (key && !normalizeQuote(own.heading).includes(key) && !key.includes(normalizeQuote(own.heading))) return refuse('章名与编号对不上');
    const asked: any[] = Array.isArray(x?.points) ? x.points : [];
    const points = [...new Set<number>(asked.flatMap((y) => {
      const n = Number(String(y?.id ?? y).split('.').at(-1)!.replace(/\D/g, '')) - 1;
      const text = normalizeQuote(str(y?.text, 200)).slice(0, 10);
      return own.points[n] !== undefined && text.length >= 2 && normalizeQuote(own.points[n]).includes(text) ? [n] : [];
    }))];
    if (asked.length && !points.length) return refuse('要去掉的要点编号与文字对不上');
    // 理由点名了本章别的要点，却没有点到要去掉的这几条
    const cited = [...why.matchAll(/(\d+)\.(\d+)\.(\d+)/g)].filter((m) => m[1] + '.' + m[2] === place).map((m) => Number(m[3]) - 1);
    if (points.length && cited.length && !cited.some((n) => points.includes(n))) return refuse('理由说的不是要去掉的要点');
    if (points.length < asked.length) wrong.push(place + '「' + own.heading + '」有 ' + (asked.length - points.length) + ' 条要点的编号与文字对不上，没有去掉');
    // 每条要点都核对无误地被点名，等于整章去掉
    return [{ part, chapter, points: points.length < own.points.length ? points : [], why }];
  });
  return { drop, wrong };
}

/**
 * 讲同一内容的要点只留一处展开；其余各处从要点里去掉，改成“只能一句带过”。
 * 至少给每章留两条要点，免得一章没东西可写。返回去掉了哪些
 */
export function mergeSame(data: any, plans: PiecePlan[]): { plans: PiecePlan[]; merged: string[]; /** 审核报了、但没能归并的，写明原因 */ kept: string[] } {
  const at = (v: unknown) => {
    const [part, chapter, point] = String(v ?? '').replace(/[[\]\s]/g, '').split('.').map((x) => Number(x) - 1);
    const text = plans[part]?.chapters[chapter]?.points[point];
    return text === undefined ? undefined : { part, chapter, point, text, key: [part, chapter, point].join('.') };
  };
  const kept = new Set<string>();
  const gone = new Set<string>();
  const brief = new Map<string, string[]>();
  const merged: string[] = [];
  const unmerged: string[] = [];
  for (const group of (Array.isArray(data?.same) ? data.same : []).slice(0, 20)) {
    const first = at(group?.keep);
    for (const second of (Array.isArray(group?.repeat) ? group.repeat : []).map(at)) {
      if (!first || !second) { unmerged.push('编号不存在：' + str(String(group?.keep), 12)); continue; }
      if (second.key === first.key || gone.has(first.key) || gone.has(second.key)) continue;
      const spare = (y: typeof first) => !kept.has(y.key) && plans[y.part].chapters[y.chapter].points.filter((_, n) => !gone.has(y.part + '.' + y.chapter + '.' + n)).length > 2;
      // 该去掉的那条所在的章只剩两条要点时，换成去掉另一处，不能两处都留
      const [keep, x] = spare(second) ? [first, second] : [second, first];
      if (!spare(x)) { unmerged.push('「' + first.text.slice(0, 40) + '」与「' + second.text.slice(0, 40) + '」：两章要点都太少'); continue; }
      const own = [x.part, x.chapter].join('.');
      kept.add(keep.key);
      gone.add(x.key);
      // 同一章里的重复直接去掉，不必再提
      if (own !== [keep.part, keep.chapter].join('.')) brief.set(own, [...(brief.get(own) ?? []), str(group?.what, 40) || x.text.slice(0, 40)]);
      merged.push('「' + x.text.slice(0, 60) + '」归「' + plans[keep.part].chapters[keep.chapter].heading + '」');
    }
  }
  return {
    merged,
    kept: unmerged,
    plans: plans.map((p, i) => ({ ...p, chapters: p.chapters.map((c, k) => {
      const own = i + '.' + k;
      const passing = [...(c.brief ?? []), ...(brief.get(own) ?? [])];
      return { ...c, points: c.points.filter((_, n) => !gone.has(own + '.' + n)), ...(passing.length ? { brief: passing } : {}) };
    }) })),
  };
}

/** 模型实际写出的字数约为要求的 77%（2026 年 12 月两次试跑反推），按这个比例多要，再留出核对后删句的余量 */
export const askedWords = (floor: number, words: number) => Math.round(Math.max(floor * 1.6, words));
/** 每章分多少字：要点多的多分，但不让任何一章太短 */
export function shareWords(chapters: PieceChapter[], words: number): number[] {
  const weight = chapters.map((c) => c.points.length + 3);
  const total = weight.reduce((a, b) => a + b, 0);
  return weight.map((w) => Math.round((words * w) / total / 50) * 50);
}

/** 谈讲座本身的话要从源头避免，事后改容易断 */
const PLAIN = '直接讲内容，像一篇写给读者的文章：不提“资料”“附件”“对话”“讨论中”“提问者”，也不提讲座本身（“这场讲座”“讲者”“听众”“现场”“本讲将”“前面几场”“上一章讲过”）。' +
  '也不向读者交代安排：“暂不展开”“另行讨论”“下一部分会讲”“后文再说”“前一章提过”都不写；不归本篇的内容不提就是，不用说明为什么不讲。' +
  '说“第几条”“第几行”“这个框架”“上述几点”之前，前文必须已经列出来；说了有几项就逐项写全。';

/** written：前面各篇的成稿，放在请求里避免重复。redo：初稿不合格时带上原稿和缺口，要求整篇重写 */
export function pieceRequest(p: { source: string; plans: PiecePlan[]; pieces: Pieces; index: number; words: number; must: string[]; /** 必讲项在资料表格里的整行 */ rows?: string[]; written: string; cautions: string; visual: boolean; process: boolean; redo?: { sections: Section[]; words: number; missing: string[] } }) {
  const { pieces, index, plans } = p;
  const label = pieces.name + (index + 1);
  const own = plans[index].chapters;
  const each = shareWords(own, p.words);
  const have = p.redo?.sections.map((s) => wordsIn([s]));
  const mine = new Set(own.flatMap((c) => c.must ?? []));
  // 别的篇要讲的单独列成“不要写”，不和本篇大纲混在一起：资料全文里都有，混着列时模型会顺手写进来
  const others = plans.flatMap((x, i) => (i === index ? [] : x.chapters.map((c) => {
    const must = (c.must ?? []).filter((y) => !mine.has(y));
    return '- ' + pieces.name + (i + 1) + '「' + c.heading + '」：' + c.points.join('；') + (must.length ? '；逐项讲' + must.join('、') : '');
  })));
  return intro(p.source) + '本篇大纲\n' + planLines(plans, pieces, index) + '\n\n' +
    (p.written ? '前面已经写好的内容，不要重复里面讲过的研究、例子和结论，需要时一句话带过\n' + p.written + '\n\n' : '') + p.cautions +
    (p.redo ? '下面是' + label + '的原稿，不合格，要整篇重写。\n' + writtenText(own.map((c) => c.heading), p.redo.sections) + '\n\n原稿的问题：' +
      [p.redo.words ? '正文只有 ' + wordsIn(p.redo.sections) + ' 字，还差约 ' + p.redo.words + ' 字' : '', p.redo.missing.length ? '没有讲到' + p.redo.missing.join('、') : ''].filter(Boolean).join('；') +
      '。写得好的段落可以保留，在它们的基础上把原因、机制、例子、限定条件和做法写透，新内容融进相应的小节，不要堆在末尾；不能删掉原稿已经讲到的内容，也不能编造。\n' : '') +
    (p.redo ? '现在重写整个' : '现在一次写完整个') + label + '《' + plans[index].title + '》，输出完整的一篇，正文不少于 ' + p.words + ' 字。篇幅按下面分配，写完一章对照一次，不够就把要点再展开，不要提前收尾：\n' +
    own.map((c, k) => '- 「' + c.heading + '」约 ' + each[k] + ' 字，' + (each[k] > 1500 ? '3 到 4' : '2 到 3') + ' 节，共约 ' + Math.max(6, Math.round(each[k] / 150)) + ' 段' + (have ? '（原稿 ' + have[k] + ' 字' + (have[k] < each[k] * 0.75 ? '，偏短' : '') + '）' : '')).join('\n') +
    '\n每个要点至少写两段：是什么、为什么这样、具体例子或数字、在什么条件下不成立、读者可以怎么用。不要压缩成提纲，也不要用空话和重复凑字数。' +
    (others.length ? '\n下面这些由别的' + pieces.name + '讲，资料里虽然有，本篇也不要写：不展开，不逐项列出，不举同样的例子；确实绕不开时最多一句话直接说出结论，不要写“暂不展开”“另行讨论”。\n' + others.join('\n') + '\n' : '') +
    own.filter((c) => c.also?.length).map((c) => '「' + c.heading + '」必须把下面每一组都讲到，一组也不能漏；每组用单独的一段、列表或表格逐项讲全，括号里的对应内容一起讲：\n' + c.also!.map((x) => '- ' + x).join('\n') + '\n').join('') +
    (p.must.length ? '这些必须逐项讲到并说明：' + p.must.join('、') + '。' : '') +
    (p.rows?.length ? '其中这些在资料里是表格的整行，讲每一项时把对应内容一起讲到，不能只提名称：' + p.rows.join('；') + '。' : '') +
    '只写资料里有的事实、数字、研究和例子；自己的推断标明“本文判断”。资料没有给几样东西排次序、归总类的，不要自己起总名，也不说谁在两端、谁居中、谁是起点。引号只用于资料原句。资料前后说法不同时，以后来确定的为准。' +
    (p.process ? '' : OFFSTAGE + PLAIN) +
    '人物、产品和专有名称第一次出现时，用一句话交代是谁、是什么；资料没说明的改成一般说法，不直接用名字。个人经历要说清是谁的，说不清就改成一般说法，不写“最初以为”“有一个习惯”这样没有主语的话。除专有名称和通用缩写外都用中文，不写半中半英的词。\n' +
    '格式为纯 Markdown。每章以“## 章名”开头，章名与大纲完全一致，顺序不变：' + own.map((c) => '## ' + c.heading).join(' / ') +
    '。节用“### 小标题”，每段只讲一件事，120 到 200 字；并列三项以上的用列表，几个对象按同样几方面比较的用表格。每章最后单独一行“> 结论：一句话”。不写' + label + '的总标题，不写 JSON' + (p.visual ? '，不画图，不写 SVG 和代码块（图另行生成）' : '') + '。';
}

/** 按“## 章名”切成各章；章数对不上就要求改，不猜 */
export function splitPiece(text: string, chapters: PieceChapter[]): string[] {
  const lines = text.replace(/^```(?:md|markdown)?[ \t]*\n([\s\S]*?)\n?```\s*$/i, '$1').split('\n');
  let fenced = false;
  const starts = lines.flatMap((l, i) => {
    if (/^\s*(?:`{3,}|~{3,})/.test(l)) fenced = !fenced;
    return !fenced && /^##\s+\S/.test(l) ? [i] : [];
  });
  const key = (s: string) => normalizeQuote(s.replace(/^##\s+/, ''));
  // 模型多写了总标题或把小标题写成二级时，只认大纲里的章名
  const known = starts.filter((i) => chapters.some((c) => key(lines[i]).includes(normalizeQuote(c.heading))));
  const use = known.length === chapters.length ? known : starts;
  if (use.length !== chapters.length) throw Error('章节数量不对：大纲有 ' + chapters.length + ' 章，稿件里以“## ”开头的有 ' + use.length + ' 个');
  return use.map((at, k) => lines.slice(at + 1, use[k + 1] ?? lines.length).join('\n').trim());
}

export const wordsIn = (sections: { paragraphs: string[] }[]) => sections.reduce((n, s) => n + countEffectiveWords(stripCitations(s.paragraphs.join('\n\n'))), 0);

/** 字数差多少、哪些必讲项没有讲；都不缺时返回空 */
export function pieceLacks(sections: Section[], floor: number, must: string[]): { words: number; missing: string[] } | undefined {
  // 够下限就不整篇重写（核对时的改写不许低于下限）；要重写时按多 6% 补
  const have = wordsIn(sections);
  const words = have >= floor ? 0 : Math.ceil(floor * 1.06) - have;
  const whole = normalizeQuote(sections.map((s) => [...s.paragraphs, s.takeaway].join('\n')).join('\n'));
  const missing = must.filter((x) => !whole.includes(normalizeQuote(x)));
  return words || missing.length ? { words, missing } : undefined;
}

/** 两稿取较好的：重写稿合格就用；都不合格时，要更长、原稿讲到的必讲项一项不少，才换掉原稿 */
export function betterDraft(before: Section[], after: Section[], floor: number, must: string[]): boolean {
  const old = pieceLacks(before, floor, must);
  const now = pieceLacks(after, floor, must);
  if (!old || !now) return !now;
  return wordsIn(after) > wordsIn(before) && now.missing.every((x) => old.missing.includes(x));
}

/** 前面各篇的成稿，供后面的篇避免重复 */
export const writtenText = (headings: string[], sections: Section[]) => sections.map((s, i) => '【' + headings[i] + '】\n' + stripCitations(s.paragraphs.join('\n')) + (s.takeaway ? '\n结论：' + s.takeaway : '')).join('\n\n');
