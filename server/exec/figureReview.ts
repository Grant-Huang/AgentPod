/**
 * 大模型写作的配图核对：画一次，由审核模型对照正文核对一次并直接给出改好的图，再由代码做确定性检查，不过的那张不放。
 *
 * 以前逐格、逐线比对原句，再局部修改、删行删列：正文用“它”指代时会误拦，删来删去又把图删坏。
 * 意思对不对只交给模型判断；代码只查能确定的事：数量、数字、限定、谈稿子、半句话、交叉、孤立的框、宽度，以及依据是否真在正文里。
 */
import { FIGURE_NAMES, figureTexts, figureType, parseFigureSpec, PROSE, type FigureSpec } from '../../src/shared/figureLayout.ts';
import { CANVAS_W, visualLength } from '../../src/shared/diagramLayout.ts';
import { bareHeading, diagramOf, falseFeedback, figureSvg, figureTalk, parseChapterFigure, placeAfter, sameStages, sameTable, tangled, twinRows, unfamiliar, type PlacedFigure, PROOF, PROOF_RULE } from './chapterFigure.ts';
import { HEDGED, inChapter, lostHedge, quotesOf, UNSAID } from './figureEvidence.ts';
import { countProblem, danglingCell, fitSubtitle, tidyCell } from './figureRepair.ts';
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

/** 模型画的一张图，内容还没有检查；after 已换成段落编号 */
export interface FigureDraft { after: number; raw: any }
/** 核对一张图的结论 */
export interface FigureVerdict { verdict: 'ok' | 'fixed' | 'drop'; problems: string[]; links: { from: string; to: string; source: string; means?: string }[]; back: string; after?: number; raw?: any }

/** 测量得到的数字 */
const MEASURED = /\d\s*(?:[%％]|个?百分点|毫秒|秒|倍|ms\b|s\b|fps\b|tokens?\b)|百分之[一二三四五六七八九十\d]/i;
/** 讲实验结果的段落 */
const STUDY = /实验|测试|评测|基准|论文|数据集|受试/;
/**
 * 图里容易写错的文字从源头去掉：关系图的框只留名称；阶段图不写实验得到的数字。
 * 压缩成十几个字时，说明和数字最容易丢掉“可能”“在某任务中”这类限定，解释留给正文
 */
export function plainRaw(raw: any, paragraphs: string[]): any {
  if (!raw || typeof raw !== 'object') return raw;
  const copy = structuredClone(raw);
  for (const z of list(copy.zones)) for (const n of list(z?.nodes)) if (n && typeof n === 'object') delete n.detail;
  if (Array.isArray(copy.stages)) {
    const measured = (x: unknown): boolean => {
      const text = str(x, 1000);
      const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
      return MEASURED.test(text) && paragraphs.some((p) => STUDY.test(p) && numbers.every((n) => p.includes(n)));
    };
    if (measured(copy.subtitle)) copy.subtitle = '';
    for (const x of copy.stages) if (Array.isArray(x?.points)) x.points = x.points.filter((y: unknown) => !measured(y));
  }
  return copy;
}
/** 阶段图写着的年份、月份前后颠倒的 */
export function timeDisorder(spec: FigureSpec): string {
  if (!('stages' in spec)) return '';
  const dated = spec.stages.flatMap((s) => {
    const all = [...s.time.matchAll(/((?:19|20)\d{2})(?:\s*[年./-]\s*(1[0-2]|0?[1-9])(?!\d))?/g)].map((m) => ({ year: Number(m[1]), month: m[2] ? Number(m[2]) : 0 }));
    return all.length ? [{ time: s.time, from: all[0], to: all.at(-1)! }] : [];
  });
  type When = { year: number; month: number };
  // 只写了年份的和写到月份的比不出先后，算同时
  const later = (a: When, b: When): boolean => a.year > b.year || (a.year === b.year && a.month > 0 && b.month > 0 && a.month > b.month);
  const wrong = dated.findIndex((x, i) => i > 0 && (later(dated[i - 1].from, x.from) || (!later(x.from, dated[i - 1].from) && later(dated[i - 1].to, x.to))));
  return wrong < 0 ? '' : '阶段图的时间先后颠倒：「' + dated[wrong - 1].time + '」排在「' + dated[wrong].time + '」前面。按时间重排；不是按时间推进的，换图型';
}
/** 说得有余地或表示否定的字：连线文字要连同它们一起抄 */
const TIED = /可能|可以|理论上|或许|有时|往往|通常|未必|不一定|大多|部分|[不没未]/g;
/** 只差“和”“的”“前述”这类不影响意思的字，也算照抄 */
const loose = (x: string): string => normalizeQuote(x).replace(/前述|上述|所述|[和与及的了着]/g, '');
/** 连线文字是照抄原句、限定也没落下的才留；落下否定的，留着线也会让人读反 */
function labelState(label: string, quotes: string[]): 'ok' | 'blank' | 'reversed' {
  const text = loose(label);
  const clauses = quotes.flatMap((x) => x.split(/[，,；;：:。]/)).filter((x) => text && loose(x).includes(text));
  const lost = clauses.map((x) => (x.match(TIED) ?? []).filter((w) => !label.includes(w)));
  if (lost.some((x) => !x.length)) return 'ok';
  return clauses.some((x) => new RegExp('(?:不|没有?|未)(?:会|能|再|直接)?' + escapeRe(text)).test(loose(x))) ? 'reversed' : 'blank';
}
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 表示两端不同、没有关系的说法 */
const DENIAL = /(?:[也并又都]|(?<!并)而)?(?:不等于|不同于|不代表|不意味着|不影响|不取决于|不是|并非|无关)/;
const coreOf = (x: string) => x.replace(/^[也并又都而](?!非)/, '');
/**
 * 表示“不等于、不同”的线没有字就会被读成“走向”，意思相反。返回原句里的写法；
 * 原句对终点说了否定、图上却没写的，也补上；图上写了否定而原句里找不到的返回 null，整条线去掉
 */
function denialLabel(label: string, quotes: string[], target: string): string | null | undefined {
  const clauses = quotes.flatMap((x) => x.split(/[，,；;：:。]/));
  const said = DENIAL.exec(label)?.[0];
  const found = clauses.flatMap((x) => {
    const hit = DENIAL.exec(x);
    return hit ? [{ text: hit[0], near: sharedIn(target, x.slice(hit.index + hit[0].length)) >= 0.5 }] : [];
  });
  if (!said) return found.find((x) => x.near)?.text;
  const same = found.filter((x) => coreOf(x.text) === coreOf(said));
  return (same.find((x) => x.near) ?? same[0])?.text ?? null;
}
/** 图名说成了一圈 */
const LOOP = /循环(?:依赖|引用|往复)|闭环|(?:互相|相互)依赖|首尾相[接连]|绕[成回]?了?一?个?圈/;
/** 说的是没有、要避免这一圈，不要求图里有 */
const NO_LOOP = /没有|并非|不是|不再|打破|避免|消除|防止|切断/;
/** 名称里的每个字母代号（“模块 E”的 E）或整个名称在这句话里出现 */
const mentions = (text: string, name: string): boolean => {
  const codes = name.match(/[A-Za-z0-9]+/g) ?? [];
  return text.includes(name) || (codes.length > 0 && codes.every((x) => new RegExp('(?<![A-Za-z0-9])' + x + '(?![A-Za-z0-9])').test(text)));
};
/** 沿连线走得回原处；连到整个分区的，算连到分区里每个框 */
function hasLoop(graph: Extract<FigureSpec, { edges: unknown }>): boolean {
  const inside = (id: string) => graph.zones.find((z) => z.id === id)?.nodes.map((n) => n.id) ?? [id];
  const next = new Map<string, string[]>();
  for (const e of graph.edges) for (const a of inside(e.from)) next.set(a, [...(next.get(a) ?? []), ...inside(e.to)]);
  return [...next.keys()].some((start) => {
    const seen = new Set<string>();
    const queue = [...next.get(start)!];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (id === start) return true;
      if (!seen.has(id)) { seen.add(id); queue.push(...(next.get(id) ?? [])); }
    }
    return false;
  });
}
/** 去掉几条连线后，图名（或副标题）说的关系图里还有没有；cut 是去掉的连线两端的名称 */
function unsupported(text: string, graph: Extract<FigureSpec, { edges: unknown }>, cut: { from: string; to: string }[]): string {
  if (LOOP.test(text) && !NO_LOOP.test(text) && !hasLoop(graph)) return '「' + text + '」说成了一圈，图里的连线没有回到原处';
  const gone = cut.find((x) => mentions(text, x.from) && mentions(text, x.to) && !graph.edges.some((e) => titleOf(graph, e.from) === x.from && titleOf(graph, e.to) === x.to));
  return gone ? '「' + text + '」说的「' + gone.from + '」→「' + gone.to + '」已经去掉' : '';
}
/** 正文写明是可选的 */
const OPTIONAL = /可选|可以选|也可以|也可|或者|备选|必要时|按需|选用|视情况/;

/** 取出画好的几张；多给的只取前几张 */
export function takeDrafts(data: any, most: number, paragraphs: string[]): FigureDraft[] {
  if (data?.skip === true) return [];
  const items: any[] | undefined = Array.isArray(data?.figures) ? data.figures : data?.type || data?.title ? [{ diagram: data }] : undefined;
  if (!items) throw Error('缺少 figures');
  const drafts = items.map((x) => ({ after: placeAfter(x?.after, paragraphs), raw: x && plainRaw(diagramOf(x), paragraphs) })).filter((x) => x.raw?.title);
  if (items.length && !drafts.length) throw Error('图没有写完整');
  return drafts.slice(0, most);
}

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** 对照表一格的原句，按行名、列名找；行列对调过的也认 */
function sourceOf(raw: any, row: string, column: string): string[] {
  const names: string[] = (Array.isArray(raw?.columns) ? raw.columns : []).map((x: unknown) => str(x));
  for (const [r, c] of [[row, column], [column, row]]) {
    const line = (Array.isArray(raw?.rows) ? raw.rows : []).find((x: any) => str(x?.title) === r);
    const at = names.indexOf(c);
    if (line && at >= 0 && Array.isArray(line.sources)) return quotesOf(line.sources[at + line.sources.length - names.length]);
  }
  return [];
}
/** 分区或框的名称 */
const titleOf = (graph: Extract<FigureSpec, { edges: unknown }>, id: string): string => graph.zones.find((z) => z.id === id)?.title || graph.zones.flatMap((z) => z.nodes).find((n) => n.id === id)?.title || id;
/** 正文带着“可能”这类限定，图里写成了确定的各处；正文另有一句本来就说得确定的不算 */
function lostHedges(spec: FigureSpec, raw: any, paragraphs: string[], links: any[]): string[] {
  const clauses = paragraphs.flatMap((x) => x.split(/[，。！？；：\n]/)).filter(Boolean);
  const lost = (text: string, quotes: string[] = []) => {
    const hit = text && lostHedge(text, [text, ...quotes].join('……'), paragraphs);
    return hit && !clauses.some((x) => !x.includes(hit.word) && sharedIn(text, x) >= 0.9) ? ['「' + text + '」丢了“' + hit.word + '”，正文是「' + hit.clause + '」'] : [];
  };
  if ('rows' in spec) return spec.rows.flatMap((r) => r.cells.flatMap((x, i) => lost(x, sourceOf(raw, r.title, spec.columns[i]))));
  // 连线连同两端一起比：正文说“可能影响”，线上只写“影响”就是丢了限定
  const lines = 'edges' in spec ? spec.edges.filter((e) => e.label).flatMap((e) => lost(titleOf(spec, e.from) + e.label + titleOf(spec, e.to), quotesOf(links.find((x) => str(x?.from) === e.from && str(x?.to) === e.to)?.source))) : [];
  return [...figureTexts(spec).slice(2).flatMap((x) => lost(x)), ...lines];
}
/** 没有任何连线的框 */
const isolated = (spec: FigureSpec): string[] => ('edges' in spec
  ? spec.zones.flatMap((z) => z.nodes.filter((n) => !spec.edges.some((e) => [n.id, z.id].some((id) => e.from === id || e.to === id))).map((n) => n.title)) : []);
const tidy = (spec: FigureSpec): FigureSpec => ('rows' in spec ? { ...spec, rows: spec.rows.map((r) => ({ ...r, cells: r.cells.map(tidyCell) })) } : spec);

/** 代码能确定的问题：核对前告诉审核模型，核对后仍有的不放 */
function certain(spec: FigureSpec, raw: any, paragraphs: string[], links: any[]): string[] {
  const chapter = paragraphs.join('\n');
  const half = 'rows' in spec ? spec.rows.flatMap((r) => r.cells).filter(danglingCell) : [];
  const alone = isolated(spec);
  return [
    countProblem(spec.title, spec),
    figureTalk({ ...spec, subtitle: '' }, chapter),
    half.length ? '这几格是半句话，或开头的字不知道指什么：「' + half.join('」「') + '」' : '',
    figureTexts(spec).includes(UNSAID) ? '有格子写着“' + UNSAID + '”，成品里不能出现' : '',
    alone.length ? '「' + alone.join('」「') + '」没有任何连线' : '',
    tangled(spec),
    timeDisorder(spec),
    ...lostHedges(spec, raw, paragraphs, links),
  ].filter(Boolean);
}
/** 图里几个字出自带限定的分句、自己没带限定的。只是名词时本来就不必带，所以只提醒，不据此拦 */
function looseHedges(spec: FigureSpec, paragraphs: string[]): string[] {
  const clauses = paragraphs.flatMap((x) => x.split(/[，。！？；：\n]/));
  return figureTexts(spec).slice(2).flatMap((x) => {
    const clause = x.length >= 5 && !HEDGED.test(x) && clauses.find((y) => HEDGED.test(y) && sharedIn(x, y) >= 0.9);
    return clause ? ['「' + x + '」在正文里带着限定，是「' + clause + '」'] : [];
  }).slice(0, 6);
}
/** 连线附的原句没提到某一端：正文可能用“它”指代，所以只提醒 */
function farLinks(spec: FigureSpec, raw: any): string[] {
  if (!('edges' in spec)) return [];
  const links: any[] = Array.isArray(raw?.edges) ? raw.edges : [];
  return spec.edges.flatMap((e) => {
    const link = links.find((x) => str(x?.from) === e.from && str(x?.to) === e.to);
    const quote = quotesOf(link?.source ?? link?.sources).join('……');
    const absent = [e.from, e.to].map((id) => titleOf(spec, id)).filter((x) => sharedIn(x, quote) < 0.5);
    return absent.length ? ['连线「' + titleOf(spec, e.from) + '」→「' + titleOf(spec, e.to) + '」附的原句没有提到「' + absent.join('」「') + '」，看看是不是接错了框'] : [];
  }).slice(0, 8);
}
/** 只提醒审核模型留意，不据此退回 */
function hints(draft: FigureDraft, paragraphs: string[]): string[] {
  const chapter = paragraphs.join('\n');
  let spec: FigureSpec;
  try { spec = tidy(parseFigureSpec(draft.raw)); } catch (e) { return [e instanceof Error ? e.message : String(e)]; }
  let broken = '';
  try { parseChapterFigure(draft.raw, chapter); } catch (e) { broken = e instanceof Error ? e.message : String(e); }
  const strange = unfamiliar(spec, chapter);
  return [...new Set([broken, ...certain(spec, draft.raw, paragraphs, Array.isArray(draft.raw?.edges) ? draft.raw.edges : []), falseFeedback(spec), sameStages(spec), twinRows(spec), sameTable(spec, paragraphs, true),
    ...looseHedges(spec, paragraphs),
    ...farLinks(spec, draft.raw),
    strange.length ? '正文里没有相近文字：' + strange.slice(0, 8).join('；') : ''].filter(Boolean))];
}

/** 各处文字的字数上限，与 parseFigureSpec 的检查一致；全角算 1，半角算半个 */
const LIMITS_NOTE = '字数有上限，超过的整张图都用不了：图名 40、副标题 60；关系图分区名 16、框名 24、连线文字 16；对照表列名 16、行名 24、单元格 ' + PROSE + '；阶段图阶段名和时间 16、要点和过关条件 ' + PROSE + '；检查图项名 20；循环图环节名 14、中心 24；并行时间图横道名 12、段内文字 20；分层图层名 16；旁路图步骤名 16、步骤说明 30、旁路名 24；树状分类图总类和分支名 16、各项 24；其余说明 ' + PROSE + '；';
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
/** 图里每处文字和它的上限；set 用来换掉这一处 */
function fields(raw: any): { text: string; max: number; set: (v: string) => void }[] {
  const at = (o: any, key: string | number, max: number) => (o && typeof o[key] === 'string' ? [{ text: str(o[key], 1000), max, set: (v: string) => { o[key] = v; } }] : []);
  const each = (v: unknown, max: number) => list(v).flatMap((_, i) => at(v, i, max));
  return [
    ...at(raw, 'title', 40), ...at(raw, 'subtitle', 60), ...at(raw, 'center', 24), ...at(raw, 'result', PROSE),
    ...list(raw?.zones).flatMap((z) => [...at(z, 'title', 16), ...list(z?.nodes).flatMap((n) => at(n, 'title', 24))]),
    ...list(raw?.edges).flatMap((e) => at(e, 'label', 16)),
    ...each(raw?.columns, 16), ...list(raw?.rows).flatMap((r) => [...at(r, 'title', 24), ...each(r?.cells, PROSE)]),
    ...list(raw?.stages).flatMap((x) => [...at(x, 'title', 16), ...at(x, 'time', 16), ...each(x?.points, PROSE), ...at(x, 'gate', PROSE)]),
    ...list(raw?.lanes).flatMap((x) => [...at(x, 'title', 12), ...list(x?.bars).flatMap((b) => at(b, 'text', 20))]),
    ...list(raw?.layers).flatMap((x) => [...at(x, 'title', 16), ...at(x, 'detail', PROSE)]),
    ...list(raw?.route).flatMap((x) => [...at(x, 'title', 16), ...at(x, 'detail', 30)]), ...at(raw?.detour, 'title', 24), ...at(raw?.detour, 'detail', PROSE),
    ...at(raw, 'root', 16), ...list(raw?.branches).flatMap((x) => [...at(x, 'title', 16), ...each(x?.items, 24)]),
    ...list(raw?.steps).flatMap((x) => [...at(x, 'title', 14), ...at(x, 'detail', PROSE)]),
    ...list(raw?.checks).flatMap((x) => [...at(x, 'title', 20), ...at(x, 'detail', PROSE), ...at(x, 'fail', PROSE)]),
  ];
}
/** 超过上限的文字 */
export const longTexts = (raw: any): { text: string; max: number }[] => fields(raw).filter((x) => visualLength(x.text) > x.max).map(({ text, max }) => ({ text, max }));
export const shortenRequest = (items: { text: string; max: number }[]): string =>
  '图里这几处文字超过了字数上限，请缩短。只能删字，不能换字、加字或调换先后；删完仍要读得通、意思不变，“不”“没有”“可能”“可以”这类否定和限定一个都不能删。删不到上限以内的，new 留空。返回单个 JSON 对象 {"items":[{"n":1,"new":""}]}。\n' +
  items.map((x, i) => (i + 1) + '. 最多 ' + x.max + ' 个字：' + x.text).join('\n');
const KEEP = /[不没未无非]|可能|可以|也许|大约|部分|有时|通常|理论上/g;
/** 只收删字得到、否定和限定都还在、长度合格的 */
export function parseShorter(data: any, items: { text: string; max: number }[]): Map<string, string> {
  if (!Array.isArray(data?.items)) throw Error('缺少 items');
  const out = new Map<string, string>();
  for (const x of data.items) {
    const [old, next] = [items[Number(x?.n) - 1], str(x?.new)];
    if (!old || !next || visualLength(next) > old.max) continue;
    let at = 0;
    for (const c of old.text) if (c === next[at]) at++;
    if (at === next.length && (old.text.match(KEEP) ?? []).join() === (next.match(KEEP) ?? []).join()) out.set(old.text, next);
  }
  return out;
}
export function withShorter(raw: any, cut: Map<string, string>): any {
  const copy = structuredClone(raw);
  for (const x of fields(copy)) if (cut.has(x.text) && visualLength(x.text) > x.max) x.set(cut.get(x.text)!);
  return copy;
}

/** 对照整篇（或整章）正文核对全部图，直接给出改好的图 */
export const reviewRequest = (where: string, drafts: FigureDraft[], paragraphs: string[], takeaway: string, note = ''): string =>
  '核对' + where + '的图与正文是否一致，有错的直接改好。返回单个 JSON 对象 {"figures":[{"figure":1,"problems":[{"text":"图里哪一处写了什么、错在哪","source":"正文原句"}],"verdict":"ok|fixed|drop","links":[{"from":"框的 id","to":"框的 id","source":"正文原句","means":"原句说起点对终点做了什么"}],"back":"","after":段落编号,"diagram":{改好的整张图}}]}，每张图一项。\n' +
  '先逐处对照正文：名称、格子、说明、时间、连线、先后和图名都要看。先写 problems，再下结论：没有错写 ok，problems 为空，不写 diagram；有错能改的写 fixed，diagram 给改好的整张图，没有错的地方照抄原图，字段名和图型不变；改不好，或正文根本撑不起这张图的，写 drop。\n' +
  '这些都算错：把甲的内容标在乙名下，或安到乙的分区里；意思、方向或先后与正文相反；正文没有的做法、特点、原因、关系，哪怕合理也算；正文说可能、理论上、有条件的，图里写成确定的；格子不符合行名列名（“起点”“原因”“条件”只写起点、原因、条件本身）；正文说每一处都有的，图里只标在其中一处；关系图的框名看不出指什么；同一行各格说的不是一件事；半句话，或“这”“它”不知道指什么；图名、副标题与图里的内容对不上。只是缩写、换个说法、省略次要内容的不算错，不要改。\n' +
  '改的时候：只用正文里的内容和数字；“可能”这类限定要保留；图名说几个，图里就要正好有几个，对不上就改图名，不写数量；副标题可以留空；关系图的框只写名称，不加说明；连线文字逐字抄原句，“可以”“可能”“不”一起抄，抄不全就留空，但表示“不等于”“不同于”“不是”的线必须写上原句里的否定，没有字的箭头会被读成走向；表示绕过的线不能指进被绕过的部分；正文没写明可选的不用 optional；阶段图不写实验、测试得到的数字，按时间先后排；' + LIMITS_NOTE + '去掉一行、一列或一个框后，图名和其余内容要仍然成立，不留没有连线的框；对照表每行的 sources 跟着格子一起改。\n' +
  '关系图不论有没有错都要写 links：最后留在图里的每条连线各一条，source 逐字抄正文里写明这个关系的原句，一句说不清的用“……”隔开几句；正文用“它”“前者”指代的照抄就行。means 照着原句用一句话写明起点和终点是什么关系，要点到两端的名称；原句只是把两样放在一起说、讲的是别的对象、或关系接在另一个框上，means 留空。先逐条写 means，再决定这条线对不对：接错框的改到原句说的那个框。抄不出原句或 means 留空的连线会被去掉，不要替它找相近的话。cycle、parallel、layers、bypass、tree 把正文写明这种结构的原句抄进 back：' + PROOF_RULE + '；没有这样一句就写 drop。\n' +
  '画图时附的 source、sources 只供参考，可能抄错。引用文字用「」，不要用英文双引号。\n' +
  (note ? '用户对图的意见，没照做的要改：' + note + '\n' : '') +
  drafts.map((x, i) => '图 ' + (i + 1) + '（放在第 ' + x.after + ' 段后）' + JSON.stringify(x.raw) + hints(x, paragraphs).map((y) => '\n代码查到：' + y).join('')).join('\n') +
  '\n正文\n' + paragraphs.map((x, i) => '[' + (i + 1) + '] ' + x).join('\n') + (takeaway ? '\n结论：' + takeaway : '');

/** 逐张取出结论；没有给结论的那张按不放处理 */
export function parseVerdicts(data: any, count: number): FigureVerdict[] {
  if (!Array.isArray(data?.figures)) throw Error('缺少 figures');
  return Array.from({ length: count }, (_, i): FigureVerdict => {
    const x = data.figures.find((y: any) => Number(y?.figure) === i + 1);
    const problems = (Array.isArray(x?.problems) ? x.problems : []).map((y: any) => str(typeof y === 'string' ? y : y?.text) + (str(y?.source) ? '（正文：「' + str(y.source, 120) + '」）' : '')).filter(Boolean);
    const inner = x?.diagram ? diagramOf({ diagram: x.diagram }) : undefined;
    const raw = inner && typeof inner === 'object' && Object.keys(inner).length ? inner : undefined;
    const links = (Array.isArray(x?.links) ? x.links : []).map((y: any) => ({ from: str(y?.from), to: str(y?.to), source: str(Array.isArray(y?.source) ? y.source.join('……') : y?.source, 600), means: str(y?.means, 200) }));
    const base = { problems, links, back: str(x?.back, 300), ...(Number.isInteger(Number(x?.after)) && x?.after !== undefined && x?.after !== '' ? { after: Number(x.after) } : {}) };
    if (!x) return { ...base, verdict: 'drop', problems: ['核对没有给出这张图的结论'] };
    // 说了有错却没给改好的图，不能照原样放
    if (x.verdict === 'drop' || (!raw && (x.verdict === 'fixed' || problems.length))) return { ...base, verdict: 'drop', problems: problems.length ? problems : ['核对认为不该放'] };
    return raw && x.verdict !== 'ok' ? { ...base, verdict: 'fixed', raw } : { ...base, verdict: 'ok' };
  });
}

/** 改动前后图里少了、多了哪些文字，写进检查明细 */
function changes(before: any, after: FigureSpec): string {
  let was: string[];
  try { was = figureTexts(parseFigureSpec(before)); } catch { return '原图格式不对，已重写'; }
  const now = figureTexts(after);
  const list = (label: string, items: string[]) => (items.length ? label + '「' + [...new Set(items)].slice(0, 12).join('」「') + '」' : '');
  return [list('去掉', was.filter((x) => x && !now.includes(x))), list('写上', now.filter((x) => x && !was.includes(x)))].filter(Boolean).join('，') || '文字没有变';
}

/**
 * 定稿前的最后一关，只查能确定的事。返回能放的图，或不放的原因；notes 是代码做的整理。
 * verdict 为空表示没有核对，关系图和循环图改用画图时附的原句
 */
export function settleFigure(draft: FigureDraft, verdict: FigureVerdict | undefined, paragraphs: string[], takeaway: string): { figure?: PlacedFigure; why: string; notes: string[] } {
  const notes: string[] = [];
  const own = takeaway ? [...paragraphs, takeaway] : paragraphs;
  const raw = plainRaw(verdict?.raw ?? draft.raw, own);
  const name = '「' + str(raw?.title, 40) + '」';
  if (verdict?.problems.length) notes.push(name + '核对指出：' + verdict.problems.join('；').slice(0, 800));
  if (verdict?.verdict === 'drop') return { why: name + '核对认为不能用', notes };
  try {
    let spec = tidy(parseChapterFigure(raw, own.join('\n')));
    if (verdict?.raw) notes.push(name + '改动：' + changes(draft.raw, spec));
    const links: any[] = verdict ? verdict.links : Array.isArray(raw?.edges) ? raw.edges : [];
    if ('edges' in spec) {
      // 每条连线都要有正文里真有的原句；没有的去掉。原句说不说得清这个关系，由核对的模型判断
      const used = new Set<any>();
      const graph = spec;
      // 短句（“B 依赖 D”）也是完整的依据，只要与正文逐字相同
      const edges = graph.edges.flatMap((e) => {
        const line = name + '连线「' + titleOf(graph, e.from) + '」→「' + titleOf(graph, e.to) + '」';
        const link = links.find((x) => !used.has(x) && str(x?.from) === e.from && str(x?.to) === e.to);
        used.add(link);
        const quotes = quotesOf(link?.source ?? link?.sources);
        const real = quotes.length && inChapter(quotes.join('……'), own, 4);
        // 核对时说不出这句原文怎样支持这条线的，也去掉
        if (real && (!verdict || link?.means)) {
          if (link?.means) notes.push(line + '的依据：' + link.means);
          const state = e.label ? labelState(e.label, quotes) : 'ok';
          // 照抄得对的留着；其余先看是不是在说“不等于、不同”
          const denial = e.label && state === 'ok' ? undefined : denialLabel(e.label, quotes, titleOf(graph, e.to));
          if (denial === null) { notes.push(line + '去掉：文字「' + e.label + '」表示否定，原句里没有这样说'); return []; }
          if (denial) { notes.push(line + '的文字换成原句的写法：「' + e.label + '」→「' + denial + '」'); return [{ ...e, label: denial, kind: 'main' as const }]; }
          if (state === 'reversed') { notes.push(line + '去掉：文字「' + e.label + '」落下了原句里的否定'); return []; }
          if (state === 'blank') notes.push(line + '不写文字：「' + e.label + '」不是照抄原句，或落下了限定');
          const plain = e.kind === 'optional' && !OPTIONAL.test(quotes.join('……'));
          if (plain) notes.push(line + '按普通线画：原句没有说是可选的');
          return [{ ...e, label: state === 'blank' ? '' : e.label, kind: plain ? 'main' as const : e.kind }];
        }
        notes.push(name + '去掉连线「' + titleOf(graph, e.from) + '」→「' + titleOf(graph, e.to) + '」：' + (real ? '核对说不出原句怎样支持它' : quotes.length ? '给的原句正文里没有：「' + quotes.join('……').slice(0, 80) + '」' : '没有给出正文原句'));
        return [];
      });
      if (!edges.length) throw Error('没有一条连线有正文依据');
      const next = { ...graph, edges };
      // 同一对框之间可能有几条线，按还剩不剩判断
      const cut = graph.edges.map((e) => ({ from: titleOf(graph, e.from), to: titleOf(graph, e.to) })).filter((x) => !edges.some((e) => titleOf(graph, e.from) === x.from && titleOf(graph, e.to) === x.to));
      const wrong = unsupported(next.title, next, cut);
      if (wrong) throw Error('图名与图对不上：' + wrong);
      const sub = next.subtitle && unsupported(next.subtitle, next, cut);
      if (sub) notes.push(name + '去掉副标题：' + sub);
      spec = sub ? { ...next, subtitle: '' } : next;
    }
    // 循环、并行、分层、旁路和分类，都要正文写明是这种结构
    const proof = PROOF[figureType(spec)];
    if (proof) {
      const back = verdict?.back || str(raw?.back, 300);
      if (!inChapter(back, own)) throw Error(FIGURE_NAMES[figureType(spec)] + '没有给出“' + proof + '”的正文原句' + (back ? '，给的是「' + back.slice(0, 60) + '」' : ''));
    }
    // 副标题可有可无，站不住就去掉
    const plain = fitSubtitle(spec);
    if (spec.subtitle && (!plain.subtitle || countProblem(spec.subtitle, spec) || figureTalk({ ...spec, title: '' }, own.join('\n')) !== figureTalk({ ...spec, title: '', subtitle: '' }, own.join('\n')))) {
      notes.push(name + '去掉副标题「' + spec.subtitle + '」');
      spec = { ...spec, subtitle: '' };
    }
    const wrong = certain(spec, raw, own, links);
    if (wrong.length) throw Error(wrong.join('；'));
    const width = Number(/viewBox="\S+ \S+ (\S+)/.exec(figureSvg(spec, 'check-'))?.[1]);
    if (width > CANVAS_W) throw Error('图宽 ' + Math.round(width) + '，超出正文栏');
    return { figure: { after: placeAfter(verdict?.after ?? draft.after, paragraphs), spec }, why: '', notes };
  } catch (e) {
    return { why: name + (e instanceof Error ? e.message : String(e)), notes };
  }
}

/** 两张图之间至少要有一段正文，小标题不算 */
export const crowded = (after: number, others: PlacedFigure[], paragraphs: string[]): boolean =>
  others.some((x) => paragraphs.slice(Math.min(x.after, after), Math.max(x.after, after)).every(bareHeading));

/** 分章写作没画成图时，写作时列的步骤要对照正文才能画成步骤图 */
export const stepsRequest = (steps: string[], paragraphs: string[], takeaway: string): string =>
  '核对这几个步骤的内容和先后是否都是正文写明的。返回单个 JSON 对象 {"wrong":["哪一步、错在哪"]}，都对的返回空数组。\n步骤\n' + steps.map((x, i) => (i + 1) + '. ' + x).join('\n') + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;
export function parseSteps(data: any): string[] {
  if (!Array.isArray(data?.wrong)) throw Error('缺少 wrong');
  return data.wrong.map((x: unknown) => str(x)).filter(Boolean);
}
