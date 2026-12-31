/**
 * 关系图逐条修补：只有少数连线不对时，只请模型改那几条，节点和其他连线由代码原样保留。
 *
 * 以前一条连线对不上原句，整张就改画成对照表，成稿几乎全是表格（实测：三份稿子 29 张图里 26 张是对照表）。
 * 改过的连线重新交原句，由代码比对，再单独核对方向和意思；仍不对的才去掉，去掉后图断开的才换图型。
 */
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { falseFeedback, figureTalk, parseChapterFigure, tangled, type FigureReview, type PlacedFigure } from './chapterFigure.ts';
import type { CellFault } from './figureCells.ts';
import { figureClaims, type Claim } from './figureEvidence.ts';
import { edgeProblem, quotedAs, quotesOf } from './figureQuotes.ts';

type Graph = Extract<FigureSpec, { edges: unknown }>;
const titles = (spec: Graph) => new Map(spec.zones.flatMap((z) => [[z.id, z.title] as const, ...z.nodes.map((n) => [n.id, n.title] as const)]));
export const edgeName = (spec: Graph, claim: Claim): string => {
  const e = spec.edges[claim.at[1]];
  return '连线「' + titles(spec).get(e?.from) + '」→「' + titles(spec).get(e?.to) + '」';
};

/** 关系和说明分开编号，改的时候合成一条 */
export function perEdge(faults: CellFault[]): CellFault[] {
  const out: CellFault[] = [];
  for (const x of faults) {
    const same = out.find((y) => y.claim.at[1] === x.claim.at[1]);
    if (!same) out.push({ ...x });
    else if (!same.why.includes(x.why)) same.why += '；' + x.why;
  }
  return out;
}

export const edgeRequest = (spec: Graph, faults: CellFault[], paragraphs: string[], takeaway: string): string =>
  '这张关系图只有下面几条连线不对，只改这几条，节点和别的连线不动。返回单个 JSON 对象 {"edges":[{"id":1,"from":"节点 id","to":"节点 id","label":"","kind":"main","sources":["正文原句"]}]}，每个编号都要答。\n' +
  'from、to 只用图里已有的 id，方向按正文：谁作用于谁、谁传给谁、谁在前。label 用原句里的词，不超过 10 字；别的连线有说明的，这几条也要写。kind 默认 main，只有正文写明结果回到前面的环节才用 feedback。' +
  'sources 逐字抄写明这个关系的正文原句，1 到 3 句，要相邻，合起来同时提到两端。正文没写明这个关系、也没有别的关系可以替它的，from 和 to 留空，这条连线会去掉。只写正文写明的，不要自己归因。\n要改的连线\n' +
  faults.map(({ claim, why }, i) => (i + 1) + '. ' + edgeName(spec, claim) + '，说明「' + spec.edges[claim.at[1]].label + '」。问题：' + why).join('\n') +
  '\n整张图\n' + JSON.stringify(spec) + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;

/** 逐条放回去：每条先由代码把关，不过关的留在 left */
export function applyEdges(spec: Graph, faults: CellFault[], data: any, paragraphs: string[], takeaway: string): { spec: Graph; done: { fault: CellFault; text: string; quotes: string[] }[]; left: CellFault[] } {
  if (!Array.isArray(data?.edges)) throw Error('缺少 edges');
  const own = [...paragraphs, takeaway];
  const chapter = own.join('\n');
  const done: { fault: CellFault; text: string; quotes: string[] }[] = [];
  const left: CellFault[] = [];
  let next = spec;
  faults.forEach((fault, i) => {
    const at = fault.claim.at[1];
    const answer = data.edges.find((x: any) => Number(x?.id) === i + 1);
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const quotes = quotesOf(answer?.sources);
    const fail = (why: string) => { left.push({ claim: fault.claim, why: why + (quotes.length ? quotedAs(quotes) : '') }); };
    const [from, to] = [text(answer?.from), text(answer?.to)];
    if (!from || !to) return fail('正文没写明这个关系');
    if (from === to || ![from, to].every((x) => titles(spec).has(x))) return fail('连到了图里没有的框');
    if (next.edges.some((e, k) => k !== at && e.from === from && e.to === to)) return fail('和另一条连线重复');
    const edge = { ...next.edges[at], from, to, label: text(answer?.label), kind: answer?.kind === 'feedback' ? 'feedback' as const : 'main' as const };
    const tried: Graph = { ...next, edges: next.edges.map((e, k) => (k === at ? edge : e)) };
    const wrong = edgeProblem(tried, at, quotes, own) || falseFeedback(tried) || tangled(tried) || figureTalk(tried, chapter);
    if (wrong) return fail(wrong);
    try { next = parseChapterFigure(tried, chapter) as Graph; } catch (e) { return fail(e instanceof Error ? e.message : String(e)); }
    done.push({ fault, text: edgeName(next, fault.claim) + (edge.label ? '，说明「' + edge.label + '」' : ''), quotes });
  });
  return { spec: next, done, left };
}
/** 改过的连线对应的核对编号：关系和说明各一条 */
export const edgeClaimsAt = (spec: Graph, done: { fault: CellFault }[]): Claim[] =>
  figureClaims([spec]).filter((x) => ['edge', 'label'].includes(x.at[0]) && done.some(({ fault }) => fault.claim.at[1] === x.at[1]));

/** 收图时原句没过的连线并进核对结果：核对另抄出合格原句、确认关系成立的放行，其余交给逐条修改 */
export function addSuspects(review: FigureReview, figures: PlacedFigure[], suspects: Map<FigureSpec, Map<number, string>>, paragraphs: string[]): FigureReview {
  const extra: Claim[] = [];
  const why = new Map(review.why);
  figures.forEach(({ spec }, k) => {
    if (!('edges' in spec)) return;
    for (const [i, reason] of suspects.get(spec) ?? []) {
      const claim = review.claims.find((x) => x.figure === k && x.at[0] === 'edge' && x.at[1] === i);
      if (!claim) continue;
      const known = review.bad.some((x) => x.figure === k && ['edge', 'label'].includes(x.at[0]) && x.at[1] === i);
      const quote = review.sources?.get(claim.id) ?? '';
      if (known || (quote && !edgeProblem(spec, i, quotesOf(quote), paragraphs))) continue;
      extra.push(claim);
      why.set(claim.id, reason);
    }
  });
  return extra.length ? { ...review, bad: [...review.bad, ...extra], why } : review;
}
