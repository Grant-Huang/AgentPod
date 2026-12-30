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
/** 两章合计相同不到这么多字，是一句话的呼应或必要的限定，不算重复 */
const ECHO = 30;
/** 一段里相同不到这么多字的多是通用句式（真实草稿里误报都不超过 17 字，真重复最短 26 字） */
const PASSING = 20;
/** 一个英文词按一个字算，免得一个术语就凑够长度 */
const word = (s: string) => String.fromCharCode(0xe000 + [...s.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 6000, 7));
const plain = (s: string) => normalizeQuote(s.replace(/《[^》]*》/g, ' ').replace(/`[^`]*`/g, ' ').replace(/[A-Za-z][A-Za-z0-9]*/g, word));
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
    }).filter((h) => h.same.length >= PASSING);
  });
  // 归属按两章全部相同的内容一起判断，免得同一处重复两章各改一半
  const owners = new Map<string, number>();
  const pair = (a: number, b: number) => Math.min(a, b) + '.' + Math.max(a, b);
  for (const h of hits) if (!owners.has(pair(h.chapter, h.other)))
    owners.set(pair(h.chapter, h.other), ownerOf(Math.min(h.chapter, h.other), Math.max(h.chapter, h.other), hits.filter((x) => pair(x.chapter, x.other) === pair(h.chapter, h.other)).map((x) => x.same).join(''), owned));
  const total = (h: { chapter: number; other: number }) => hits.filter((x) => x.chapter === h.chapter && x.other === h.other).reduce((n, x) => n + x.same.length, 0);
  return hits.filter((h) => owners.get(pair(h.chapter, h.other)) !== h.chapter && total(h) >= ECHO)
    .map((h) => ({ chapter: h.chapter, paragraph: h.paragraph, owner: h.other, at: h.at, sample: h.same.slice(0, 40), size: h.same.length }))
    .sort((a, b) => b.size - a.size);
}

/** 一段里并列的各项：表格首列、列表项的名称，或一句话里用顿号隔开的几项。写法不同也能互相比 */
function itemsOf(p: string): string[] {
  const rows = p.split('\n').flatMap((l): string[] => {
    const line = l.trim();
    if (/^\|/.test(line)) return /^[|\s:-]+$/.test(line) ? [] : [line.split('|').slice(1).find((x) => x.trim() && !/^\s*\d+\s*$/.test(x)) ?? ''];
    const item = /^(?:[-*+•]|\d+[.、)])\s+(.*)$/.exec(line);
    if (item) return [item[1].split(/[：:。，,；;（(]|——/)[0]];
    return line.split(/[。；;！？!?：:，,]/).flatMap((x) => { const list = x.split(/、|以及/); return list.length >= 4 ? list : []; });
  });
  return rows.map(normalizeQuote).filter((x) => x.length >= 2 && x.length <= 16);
}
/** 句子里的首项、末项会带上前后几个字（“可以练复述”），所以首尾对得上也算 */
const sameItem = (a: string, b: string) => a === b || a.startsWith(b) || a.endsWith(b) || b.startsWith(a) || b.endsWith(a);

/** 表格首列或列表项的名称，按一张表、一份列表分组（列表常被拆成一项一段，连着的算一份） */
function namedGroups(s: Section): { names: string[]; paragraphs: number[] }[] {
  const out: { names: string[]; paragraphs: number[]; table: boolean }[] = [];
  s.paragraphs.forEach((p, i) => {
    const rows = p.split('\n').filter((l) => /^\s*(?:\||(?:[-*+•]|\d+[.、)])\s)/.test(l));
    const names = itemsOf(rows.join('\n'));
    if (!names.length) return;
    const table = /^\s*\|/.test(rows[0]);
    const last = out.at(-1);
    if (last && !table && !last.table && last.paragraphs.at(-1) === i) { last.names.push(...names); last.paragraphs.push(i + 1); } else out.push({ names, paragraphs: [i + 1], table });
  });
  return out.map((x) => ({ names: [...new Set(x.names)], paragraphs: x.paragraphs }));
}

export type Relisted = { chapter: number; owner: number; items: string[]; paragraphs: number[] };
/**
 * 归别的章讲的成组内容，这一章又列了一遍。三种找法：必讲清单分给了别的章，这里仍提到三项以上且过半；
 * 一章的表格或列表里的名称，在另一章同一段里出现三项以上且过半，不管用什么标点隔开；
 * 或两章各有一组并列项，四项以上相同且过半
 */
export function relisted(sections: Section[], owned: Owned[]): Relisted[] {
  const keys = sections.map((s) => s.paragraphs.map(normalizeQuote));
  const out: Relisted[] = owned.flatMap((o, owner) => sections.flatMap((_, chapter) => {
    const items = o.must.filter((x) => normalizeQuote(x).length >= 2 && !owned[chapter].must.includes(x));
    if (chapter === owner || items.length < 3) return [];
    const found = items.filter((x) => keys[chapter].some((p) => p.includes(normalizeQuote(x))));
    if (found.length < 3 || found.length * 2 < items.length) return [];
    return [{ chapter, owner, items: found, paragraphs: keys[chapter].flatMap((p, i) => (found.some((x) => p.includes(normalizeQuote(x))) ? [i + 1] : [])) }];
  }));
  const known = (i: number, j: number) => out.some((y) => (y.chapter === i && y.owner === j) || (y.chapter === j && y.owner === i));
  sections.forEach((s, a) => namedGroups(s).forEach((g) => sections.forEach((_, b) => {
    if (a === b || known(a, b)) return;
    keys[b].some((p, k) => {
      const found = g.names.filter((x) => p.includes(x));
      // “原因”“做法”这类两个字的通用名称，凑三项不算
      if (found.length < 3 || found.length * 2 < g.names.length || (found.length === 3 && found.some((x) => x.length < 3))) return false;
      const owner = ownerOf(Math.min(a, b), Math.max(a, b), found.join(''), owned);
      out.push({ chapter: owner === a ? b : a, owner, items: found, paragraphs: owner === a ? [k + 1] : g.paragraphs });
      return true;
    });
  })));
  // 列表常被拆成一项一段，所以按整章收集并列项
  const lists = sections.map((s) => s.paragraphs.flatMap((p, i) => itemsOf(p).map((text) => ({ text, at: i + 1 }))));
  lists.forEach((a, i) => lists.slice(i + 1).forEach((b, x) => {
    const j = i + 1 + x;
    if (known(i, j)) return;
    const common = [...new Set(a.filter((m) => b.some((y) => sameItem(m.text, y.text))).map((m) => m.text))];
    // 只和真正列出这几项的那几段比，免得长章里别的清单冲淡比例
    const group = (list: typeof a) => { const at = new Set(list.filter((m) => common.some((c) => sameItem(m.text, c))).map((m) => m.at)); return new Set(list.filter((m) => at.has(m.at)).map((m) => m.text)).size; };
    if (common.length < 4 || common.length * 2 < Math.min(group(a), group(b))) return;
    const owner = ownerOf(i, j, common.join(''), owned);
    const chapter = owner === i ? j : i;
    out.push({ chapter, owner, items: common, paragraphs: [...new Set((chapter === i ? a : b).filter((m) => common.some((c) => sameItem(m.text, c))).map((m) => m.at))] });
  }));
  return out;
}
