/**
 * 跨章重复由代码先找出来，再交给模型判断。
 *
 * 大纲阶段找字面相近的要点，从源头分清归哪一章；成稿阶段找逐字相同的片段和重列的清单，指明在哪一段、归哪一章。
 * 只靠模型自己发现时，试跑里两章把同样的七项内容各列一遍，审核和核对都没有查出来。
 */
import { normalizeQuote } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
/** 一章归它讲的内容；must 是必讲清单里分给它的各项 */
export type Owned = { heading: string; points: string[]; must: string[] };
/** paragraph 从 1 数；owner 是该留着这段内容的章，都从 0 数 */
export type Overlap = { chapter: number; paragraph: number; owner: number; at: number; sample: string; size: number };

/** 连续这么多字相同才算照搬；论文、书名本来就会原样出现，不算 */
const RUN = 12;
const plain = (s: string) => normalizeQuote(s.replace(/《[^》]*》/g, ' ').replace(/`[^`]*`/g, ' '));
const pairsOf = (s: string) => { const k = normalizeQuote(s); return new Set(Array.from({ length: Math.max(0, k.length - 1) }, (_, i) => k.slice(i, i + 2))); };
/** 较短的一方有多少落在另一方里，0 到 1 */
function closeness(a: Set<string>, b: Set<string>): number {
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  return small.size ? [...small].filter((x) => big.has(x)).length / small.size : 0;
}

/** 不同章里字面相近的要点，最像的在前。ids 用大纲审核的编号 */
export function similarPoints(items: { id: string; chapter: string; text: string }[], limit = 15): string[] {
  const all = items.map((x) => ({ ...x, pairs: pairsOf(x.text) })).filter((x) => x.pairs.size >= 5);
  return all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => {
    const score = a.chapter === b.chapter ? 0 : closeness(a.pairs, b.pairs);
    return score >= 0.45 ? [{ score, line: '[' + a.id + '] 与 [' + b.id + ']' }] : [];
  })).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.line);
}

/** 两章都有的内容归谁：大纲写明的一章；大纲看不出来就归先出现的 */
function ownerOf(a: number, b: number, shared: string, owned: Owned[]): number {
  const text = pairsOf(shared);
  const score = (i: number) => Math.max(0, ...[owned[i].heading, ...owned[i].points, owned[i].must.join('')].map((x) => { const p = pairsOf(x); return p.size >= 3 ? closeness(p, text) : 0; }));
  const [x, y] = [score(a), score(b)];
  return y > x * 1.2 && y >= 0.3 ? b : x > y * 1.2 && x >= 0.3 ? a : Math.min(a, b);
}

/** 各章之间连续相同的片段。只报不该留的那一处，同一段对同一章合成一条 */
export function copiedPassages(sections: Section[], owned: Owned[]): Overlap[] {
  const rows = sections.flatMap((s, chapter) => s.paragraphs.map((p, i) => ({ chapter, paragraph: i + 1, key: /^\s*(?:`{3,}|~{3,})/.test(p) ? '' : plain(p) })));
  const seen = new Map<string, number[]>();
  rows.forEach((r, n) => { for (let i = 0; i + RUN <= r.key.length; i++) { const k = r.key.slice(i, i + RUN); const at = seen.get(k); if (!at) seen.set(k, [n]); else if (at.at(-1) !== n) at.push(n); } });
  /** 每一段与别的某一章相同的字 */
  const hits = rows.flatMap((r, n) => {
    const by = new Map<number, { marks: Set<number>; at: number }>();
    for (let i = 0; i + RUN <= r.key.length; i++) for (const m of seen.get(r.key.slice(i, i + RUN)) ?? []) {
      if (m === n || rows[m].chapter === r.chapter) continue;
      const hit = by.get(rows[m].chapter) ?? { marks: new Set<number>(), at: rows[m].paragraph };
      for (let k = i; k < i + RUN; k++) hit.marks.add(k);
      by.set(rows[m].chapter, hit);
    }
    return [...by].map(([other, { marks, at }]) => {
      const same = [...marks].sort((a, b) => a - b).map((k) => r.key[k]).join('');
      return { chapter: r.chapter, paragraph: r.paragraph, other, at, same };
    });
  });
  // 归属按两章全部相同的内容一起判断，免得同一处重复两章各改一半
  const owners = new Map<string, number>();
  const pair = (a: number, b: number) => Math.min(a, b) + '.' + Math.max(a, b);
  for (const h of hits) if (!owners.has(pair(h.chapter, h.other)))
    owners.set(pair(h.chapter, h.other), ownerOf(Math.min(h.chapter, h.other), Math.max(h.chapter, h.other), hits.filter((x) => pair(x.chapter, x.other) === pair(h.chapter, h.other)).map((x) => x.same).join(''), owned));
  return hits.filter((h) => owners.get(pair(h.chapter, h.other)) !== h.chapter)
    .map((h) => ({ chapter: h.chapter, paragraph: h.paragraph, owner: h.other, at: h.at, sample: h.same.slice(0, 40), size: h.same.length }))
    .sort((a, b) => b.size - a.size);
}

/** 清单归别的章逐项讲，这一章又列了一遍：提到三项以上、并且过半 */
export function relisted(sections: Section[], owned: Owned[]): { chapter: number; owner: number; items: string[]; paragraphs: number[] }[] {
  const keys = sections.map((s) => s.paragraphs.map(normalizeQuote));
  return owned.flatMap((o, owner) => sections.flatMap((_, chapter) => {
    const items = o.must.filter((x) => normalizeQuote(x).length >= 2 && !owned[chapter].must.includes(x));
    if (chapter === owner || items.length < 3) return [];
    const found = items.filter((x) => keys[chapter].some((p) => p.includes(normalizeQuote(x))));
    if (found.length < 3 || found.length * 2 < items.length) return [];
    return [{ chapter, owner, items: found, paragraphs: keys[chapter].flatMap((p, i) => (found.some((x) => p.includes(normalizeQuote(x))) ? [i + 1] : [])) }];
  }));
}
