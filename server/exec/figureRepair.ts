/**
 * 图的确定性整理：名称、数量和行列对不对得上，去掉空的、重复的行列（只用于小模型流程）。
 */
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { EVERY, UNSAID } from './figureEvidence.ts';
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
type Table = Extract<FigureSpec, { rows: unknown }>;
/** 图里能数的各种数量：行列、阶段、检查项、步骤；关系图是分区、全部节点和每个分区的节点 */
const sizesOf = (spec: FigureSpec): number[] => ('rows' in spec ? [spec.rows.length, spec.columns.length] : 'stages' in spec ? [spec.stages.length] : 'checks' in spec ? [spec.checks.length]
  : 'steps' in spec ? [spec.steps.length] : 'lanes' in spec ? [spec.lanes.length, spec.lanes.reduce((n, l) => n + l.bars.length, 0)] : 'layers' in spec ? [spec.layers.length]
  : 'route' in spec ? [spec.route.length, spec.detour.to - spec.detour.from - 1] : 'branches' in spec ? [spec.branches.length, ...spec.branches.map((b) => b.items.length), spec.branches.reduce((n, b) => n + b.items.length, 0)] : [spec.zones.length, spec.zones.reduce((n, z) => n + z.nodes.length, 0), ...spec.zones.map((z) => z.nodes.length), spec.edges.length]);
/** “四个层次”“三级加工”：数量加量词 */
const CLAIM = /(?<![第\d.零一二三四五六七八九十])(\d{1,2}|十?[一二两三四五六七八九]|十)\s*(?:阶段|环节|[大个种类项条步关层点组方篇段级])/g;
/** 图名或副标题说几个，图里就要有几个；正文也这么说不算理由，因为图可能没画全 */
export function countProblem(text: string, spec: FigureSpec): string {
  const now = sizesOf(spec);
  const off = [...text.matchAll(CLAIM)].find(([, digits]) => { const n = countsIn(digits + '个')[0]; return n > 1 && !now.includes(n); });
  return off ? '「' + off[0] + '」和图里的数量对不上' : '';
}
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
/** 去掉开头也读得通的“这”“它”“又”：后面直接跟着谓语 */
export const tidyCell = (cell: string): string => cell.replace(/^(?:这|它|又|也|还)(?=(?:解释|说明|表明|意味着|能|会|可以|需要|要求|适合|依赖).{2,})/, '');
/** 半句话，或开头的“这”“它”不知道指什么；“这类”“其他”“它山之石”“又快又准”不算 */
export const danglingCell = (cell: string): boolean =>
  /^(?:这(?![类种样里])|它(?!山)|又(?!.{1,6}又)|并(?:且|能|会|把|将|可)|而且|但(?!求)|却|因此|所以|从而|以及|以便)/.test(cell) || /(?:[，、：；]|以及|而且|因为|但是|例如|比如|包括)$/.test(cell);

/** 去掉行列后，图名说的数量还对不对得上 */
export const titleFits = (was: Table, now: Table): boolean => !tableMiscounts(was.title, was, now.rows.length, now.columns.length);
/** 去掉几行几列，让剩下的表里没有 hole 指的格子，并且留下的格子最多；撑不起两行两列、或图名的数量对不上时返回空 */
export function dropHoles(spec: Table, hole: (row: number, col: number) => boolean): Table | undefined {
  let best: { rows: number[]; cols: number[] } | undefined;
  // 最多 4 列，逐种取法试；列定了，该留哪些行也就定了
  for (let mask = 1; mask < 1 << spec.columns.length; mask++) {
    const cols = spec.columns.flatMap((_, i) => (mask & (1 << i) ? [i] : []));
    const rows = spec.rows.flatMap((_, r) => (cols.some((c) => hole(r, c)) ? [] : [r]));
    if (rows.length < 2 || cols.length < 2 || tableMiscounts(spec.title, spec, rows.length, cols.length)) continue;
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
/** 同一行各格说的几乎一样，对照不出差别 */
export const sameCells = (cells: string[]): boolean => cells.every((x, i) => x !== UNSAID && normalizeQuote(x).length >= 4 && cells.slice(i + 1).every((y) => Math.min(sharedIn(x, y), sharedIn(y, x)) >= 0.8));
