/**
 * 图示局部修补：核对指出的几处由代码去掉，没被点错的内容和别的图原样留下，不整张重画。
 *
 * 反复重画又贵又会带进新错（实测：10 章里 5 章因此没有图）。只有去掉后图名的数量对不上、
 * 撑不起一张图，或关系图断开时，才说明原因、交给调用方重画一次。
 */
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { type Claim, EVERY, UNSAID } from './figureEvidence.ts';
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

const DIGITS = '零一二三四五六七八九十';
const COUNTED = /(?<![第\d.零一二三四五六七八九十])(\d{1,2}|十?[一二两三四五六七八九]|十)(?=\s*(?:大|个|种|类|项|条|步|关|层|点|组|方|篇|段|阶段|环节))/g;
/** 图名、副标题里说到的数量 */
export const countsIn = (s: string): number[] => [...s.matchAll(COUNTED)].map(([, x]) => {
  if (/^\d+$/.test(x)) return Number(x);
  const n = [...x.replace('两', '二')].map((c) => DIGITS.indexOf(c));
  return n.length === 1 ? n[0] : 10 + n[1];
});
/** 图名说的正是原来的数量，去掉之后就对不上了 */
const miscounts = (title: string, was: number, now: number): boolean => was !== now && countsIn(title).includes(was);
/** 图里能数的各种数量：行列、阶段、检查项、步骤；关系图是分区、全部节点和每个分区的节点 */
const sizesOf = (spec: FigureSpec): number[] => ('rows' in spec ? [spec.rows.length, spec.columns.length] : 'stages' in spec ? [spec.stages.length] : 'checks' in spec ? [spec.checks.length]
  : 'steps' in spec ? [spec.steps.length] : [spec.zones.length, spec.zones.reduce((n, z) => n + z.nodes.length, 0), ...spec.zones.map((z) => z.nodes.length)]);
/** “四个层次”“三级加工”：数量、量词和后面的名词 */
const CLAIM = /(?<![第\d.零一二三四五六七八九十])(\d{1,2}|十?[一二两三四五六七八九]|十)\s*(阶段|环节|[大个种类项条步关层点组方篇段级])([\u4e00-\u9fff]{0,2})/g;
/**
 * 图名或副标题说的数量站不站得住：和图里的行列、阶段等对得上，或正文就是这么说的。
 * was 是删改之前的图：原来说的正是图里的数量，去掉几项后对不上的，正文有这个说法也不行，因为图已经不全了
 */
export function countProblem(text: string, spec: FigureSpec, chapter: string, was: FigureSpec = spec): string {
  const [now, before] = [sizesOf(spec), sizesOf(was)];
  for (const [said, digits, unit, noun] of text.matchAll(CLAIM)) {
    const n = countsIn(digits + '个')[0];
    if (n < 2) continue;
    // “三级”数的是层级，图里恰好有三个框不算依据
    if (unit !== '级' && now.includes(n)) continue;
    const lost = now.join() !== before.join() && before.includes(n);
    const stated = [...chapter.matchAll(CLAIM)].some(([, d, u, more]) => u === unit && countsIn(d + '个')[0] === n && (!noun || !more || more[0] === noun[0] || [...noun].some((c) => more.includes(c))));
    if (lost || !stated) return '「' + said + '」' + (lost ? '说的是去掉几项之前的数量，图里现在不是这么多' : '和图里的数量对不上，正文也没有这个说法');
  }
  return '';
}
/** 副标题里的数量对不上时直接去掉副标题 */
const subtitleFor = (spec: FigureSpec, ...changes: [number, number][]): string => (changes.some(([a, b]) => miscounts(spec.subtitle, a, b)) ? '' : spec.subtitle);

type Table = Extract<FigureSpec, { type: 'compare' }>;
/**
 * 对照表的图名说“三项研究”时，三说的是行还是列。只有一边原来等于它的，看那一边；
 * 两边都等于它的，看后面的名词在哪一边的名称里，看不出来按列算：列是比较的对象
 */
function tableMiscounts(text: string, spec: Table, rows: number, cols: number): boolean {
  return [...text.matchAll(COUNTED)].some((m) => {
    const n = countsIn(m[0] + '个')[0];
    const [byRow, byCol] = [spec.rows.length === n, spec.columns.length === n];
    const noun = text.slice(m.index + m[0].length).replace(/^\s*(?:阶段|环节|[大个种类项条步关层点组方篇段])/, '').match(/^[\u4e00-\u9fff]{1,2}/)?.[0] ?? '';
    const named = (names: string[]) => noun !== '' && names.filter((x) => x.includes(noun) || x.endsWith(noun[0])).length * 2 > names.length;
    const isRow = byRow && (!byCol || (named(spec.rows.map((r) => r.title)) && !named(spec.columns)));
    return isRow ? rows !== n : byCol && cols !== n;
  });
}
/** 副标题说的数量，或并列点到的维度，和表里的行列对不上：副标题可有可无，直接去掉 */
export function fitSubtitle(spec: FigureSpec): FigureSpec {
  if (!('rows' in spec) || !spec.subtitle) return spec;
  const names = [...spec.columns, ...spec.rows.map((r) => r.title)].map(normalizeQuote);
  const known = (x: string) => names.some((y) => y.includes(normalizeQuote(x)) || normalizeQuote(x).includes(y) || sharedIn(x, y) > 0.5);
  const sizes = [spec.rows.length, spec.columns.length];
  const lists = spec.subtitle.split(/[，。；：:]/).filter((x) => x.includes('、')).map((x) => x.split(/[、和与及]/).map((y) => y.replace(/^(?:按照?|从|在|对照|比较|看)/, '').replace(/(?:等|[一二两三四五六七八九十\d]+个?(?:方面|维度|项)|对照|比较|的?(?:差别|不同|区别)).*$/, '').trim()).filter((y) => y.length >= 2));
  const off = countsIn(spec.subtitle).some((n) => !sizes.includes(n)) || lists.some((x) => x.some(known) && !x.every(known));
  return off ? { ...spec, subtitle: '' } : spec;
}
/** 修补前后少了哪些行、列和副标题，写进检查明细 */
export function droppedParts(was: FigureSpec, now: FigureSpec): string {
  if (!('rows' in was) || !('rows' in now)) return '';
  const rows = was.rows.map((r) => r.title).filter((x) => !now.rows.some((r) => r.title === x));
  const cols = was.columns.filter((x) => !now.columns.includes(x));
  return [rows.length ? '去掉行「' + rows.join('」「') + '」' : '', cols.length ? '去掉列「' + cols.join('」「') + '」' : '', was.subtitle && !now.subtitle ? '去掉副标题「' + was.subtitle + '」' : ''].filter(Boolean).join('，');
}
/** 去掉开头也读得通的“这”“它”“又”：后面直接跟着谓语 */
export const tidyCell = (cell: string): string => cell.replace(/^(?:这|它|又|也|还)(?=(?:解释|说明|表明|意味着|能|会|可以|需要|要求|适合|依赖).{2,})/, '');
/** 半句话，或开头的“这”“它”不知道指什么；“这类”“其他”“它山之石”“又快又准”不算 */
export const danglingCell = (cell: string): boolean =>
  /^(?:这(?![类种样里])|它(?!山)|又(?!.{1,6}又)|并(?:且|能|会|把|将|可)|而且|但(?!求)|却|因此|所以|从而|以及|以便)/.test(cell) || /(?:[，、：；]|以及|而且|因为|但是|例如|比如|包括)$/.test(cell);

/** 去掉行列后，图名说的数量还对不对得上 */
export const titleFits = (was: Table, now: Table): boolean => !tableMiscounts(was.title, was, now.rows.length, now.columns.length);
/** 去掉几行几列，让剩下的表里没有 hole 指的格子，并且留下的格子最多；撑不起两行两列、或图名的数量对不上时返回空。retitle：图名随后会另外改，先不因为数量退回 */
export function dropHoles(spec: Table, hole: (row: number, col: number) => boolean, retitle = false): Table | undefined {
  const exact = holesOut(spec, hole, false);
  return exact ?? (retitle ? holesOut(spec, hole, true) : undefined);
}
function holesOut(spec: Table, hole: (row: number, col: number) => boolean, anyCount: boolean): Table | undefined {
  let best: { rows: number[]; cols: number[] } | undefined;
  // 最多 4 列，逐种取法试；列定了，该留哪些行也就定了
  for (let mask = 1; mask < 1 << spec.columns.length; mask++) {
    const cols = spec.columns.flatMap((_, i) => (mask & (1 << i) ? [i] : []));
    const rows = spec.rows.flatMap((_, r) => (cols.some((c) => hole(r, c)) ? [] : [r]));
    if (rows.length < 2 || cols.length < 2 || (!anyCount && tableMiscounts(spec.title, spec, rows.length, cols.length))) continue;
    // 图名点到的对象不能去掉
    if (spec.columns.some((x, i) => !cols.includes(i) && spec.title.includes(x)) || spec.rows.some((x, i) => !rows.includes(i) && spec.title.includes(x.title))) continue;
    const size = rows.length * cols.length;
    const top = best ? best.rows.length * best.cols.length : 0;
    // 一样多时少去掉一列：列是比较的对象，行只是维度
    if (size > top || (size === top && cols.length > best!.cols.length)) best = { rows, cols };
  }
  // 图名说“每个都有”，去掉一部分就不再成立
  if (!best || (EVERY.test(spec.title) && best.rows.length * best.cols.length < spec.rows.length * spec.columns.length)) return undefined;
  const { rows, cols } = best;
  const columns = cols.map((c) => spec.columns[c]);
  return { ...spec, columns, highlight: columns.includes(spec.highlight) ? spec.highlight : '', rows: rows.map((r) => ({ ...spec.rows[r], cells: cols.map((c) => spec.rows[r].cells[c]) })),
    subtitle: tableMiscounts(spec.subtitle, spec, rows.length, columns.length) ? '' : spec.subtitle };
}
/** 格子只是把行名或列名又说了一遍；比名称多说了不少的不算 */
const echoes = (cell: string, name: string): boolean => {
  // x 是短的那个；多一个虚字时相邻的字会变，所以逐字比
  const [x, y] = [normalizeQuote(cell), normalizeQuote(name)].sort((a, b) => a.length - b.length);
  return x === y || (x.length >= 2 && y.length <= x.length * 1.5 && [...x].filter((c) => y.includes(c)).length >= x.length * 0.9);
};
/** 整列都在重复行名、或整行都在重复列名的，等于没有内容，去掉；去掉后撑不起一张表时返回那几列、几行的名称 */
export function dropEchoes(spec: FigureSpec, retitle = false): FigureSpec | string[] {
  if (!('rows' in spec)) return spec;
  const most = (hits: boolean[]) => hits.filter(Boolean).length * 3 >= hits.length * 2;
  const cols = spec.columns.map((_, c) => most(spec.rows.map((r) => echoes(r.cells[c], r.title))));
  const rows = spec.rows.map((r) => most(r.cells.map((x, c) => echoes(x, spec.columns[c]))));
  if (![...cols, ...rows].includes(true)) return spec;
  return dropHoles(spec, (r, c) => rows[r] || cols[c], retitle) ?? [...spec.columns.filter((_, c) => cols[c]), ...spec.rows.filter((_, r) => rows[r]).map((r) => r.title)];
}
/** 同一行各格说的几乎一样，对照不出差别 */
export const sameCells = (cells: string[]): boolean => cells.every((x, i) => x !== UNSAID && normalizeQuote(x).length >= 4 && cells.slice(i + 1).every((y) => Math.min(sharedIn(x, y), sharedIn(y, x)) >= 0.8));

/** 关系图里有线连着的部分分成几块；连到分区的线等于连着里面的各节点 */
function pieces(spec: Extract<FigureSpec, { edges: unknown }>): number {
  const inside = new Map(spec.zones.map((z) => [z.id, z.nodes.map((n) => n.id)] as const));
  const sets: Set<string>[] = [];
  for (const e of spec.edges) {
    const ids = [e.from, e.to].flatMap((id) => [id, ...(inside.get(id) ?? [])]);
    const near = sets.filter((x) => ids.some((id) => x.has(id)));
    const all = new Set([...ids, ...near.flatMap((x) => [...x])]);
    for (const x of near) sets.splice(sets.indexOf(x), 1);
    sets.push(all);
  }
  return sets.length;
}
/** 图名说的是一环接一环的关系，少一条线就断 */
const FLOWS = /传递|传导|累积|逐级|层层|循环|闭环|链条/;
/** 去掉几条连线，连同因此没有线的节点和空了的分区 */
function dropEdges(spec: Extract<FigureSpec, { edges: unknown }>, gone: number[]): FigureSpec | string {
  if (!gone.length) return spec;
  const edges = spec.edges.filter((_, i) => !gone.includes(i));
  if (!edges.length) return '去掉不对的连线后没有关系可画';
  if (FLOWS.test(spec.title)) return '图名说的是逐级传下去的关系，去掉其中的连线后就不成立';
  // 主干没了一半，剩下的图已经说明不了图名
  const main = (list: typeof edges) => list.filter((e) => e.kind === 'main').length;
  if ((main(spec.edges) - main(edges)) * 2 >= main(spec.edges) && main(spec.edges)) return '不对的主干连线占了一半以上，去掉后说明不了图名';
  const linked = (id: string, list: typeof edges) => list.some((e) => e.from === id || e.to === id);
  // 自己没有线、也没有说明的空框一并去掉；原来就是这样的不动
  const hollow = (n: { id: string; detail: string }) => !n.detail && !linked(n.id, edges) && linked(n.id, spec.edges);
  const zones = spec.zones.map((z) => ({ ...z, nodes: z.nodes.filter((n) => !hollow(n) && (linked(n.id, edges) || linked(z.id, edges) || !(linked(n.id, spec.edges) || linked(z.id, spec.edges)))) }))
    .filter((z) => z.nodes.length);
  const next = { ...spec, zones, edges };
  const left = new Set(zones.flatMap((z) => z.nodes.map((n) => n.id)));
  const lost = spec.zones.flatMap((z) => z.nodes).find((n) => !left.has(n.id) && spec.title.includes(n.title));
  if (lost) return '去掉不对的连线后，图名说的「' + lost.title + '」不在图里了';
  if (pieces(next) > pieces(spec)) return '去掉不对的连线后，图断成了几块';
  const nodes = (x: typeof next) => x.zones.reduce((n, z) => n + z.nodes.length, 0);
  const changes: [number, number][] = [[nodes(spec), nodes(next)], [spec.zones.length, zones.length], ...spec.zones.map((z): [number, number] => [z.nodes.length, zones.find((y) => y.id === z.id)?.nodes.length ?? 0])];
  if (changes.some(([a, b]) => miscounts(spec.title, a, b))) return '去掉不对的内容后，图名说的数量对不上';
  return { ...next, subtitle: subtitleFor(spec, ...changes) };
}

/** 把点错的几处去掉；去不掉时返回原因 */
export function repairFigure(spec: FigureSpec, bad: Claim[], /** 图名的数量随后另外改 */ retitle = false): FigureSpec | string {
  const at = (part: string) => bad.filter((x) => x.at[0] === part);
  const hit = (part: string, ...place: number[]) => at(part).some((x) => place.every((v, k) => x.at[k + 1] === v));
  if (at('title').length) return '图名没有依据：' + spec.title;
  if (at('order').length) return '先后关系没有依据：' + at('order').map((x) => x.text).join('；');
  const base = at('subtitle').length ? { ...spec, subtitle: '' } : spec;
  if ('rows' in base) return at('cell').length ? dropHoles(base, (r, c) => hit('cell', r, c), retitle) ?? '去掉不对的格子后撑不起一张表，或图名的数量对不上' : base;
  if ('stages' in base) return { ...base, stages: base.stages.map((s, i) => ({ ...s, time: hit('time', i) ? '' : s.time, gate: hit('gate', i) ? '' : s.gate, points: s.points.filter((_, k) => !hit('point', i, k)) })) };
  if ('checks' in base) {
    if (at('result').length) return '全部通过后的结果没有依据';
    // 去掉标准的检查项只剩名称，整项去掉；“不通过时”可以留空
    const checks = base.checks.flatMap((c, i) => (hit('detail', i) ? [] : [{ ...c, fail: hit('fail', i) ? '' : c.fail }]));
    if (miscounts(base.title, base.checks.length, checks.length)) return '去掉不对的检查项后，图名说的数量对不上';
    return { ...base, checks, subtitle: subtitleFor(base, [base.checks.length, checks.length]) };
  }
  if ('steps' in base) return { ...base, steps: base.steps.map((s, i) => (hit('detail', i) ? { ...s, detail: '' } : s)), center: at('center').length ? '' : base.center };
  const ids = base.zones.flatMap((z) => z.nodes.map((n) => n.id));
  // 说明没有依据的只清空说明，连线留着；主干连线没了说明就看不懂，算修不成
  const edges = base.edges.map((e, i) => (hit('label', i) ? { ...e, label: '' } : e));
  if (at('label').some(({ at: [, i] }) => base.edges[i].kind === 'main' && !hit('edge', i))) return '主干连线的说明没有依据，去掉后只剩箭头，看不出是什么关系';
  return dropEdges({ ...base, edges, zones: base.zones.map((z) => ({ ...z, nodes: z.nodes.map((n) => (hit('detail', ids.indexOf(n.id)) ? { ...n, detail: '' } : n)) })) }, at('edge').map((x) => x.at[1] as number));
}
