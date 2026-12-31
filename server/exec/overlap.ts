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

/** 两截文字的相近程度，0 到 1 */
export const alike = (a: string, b: string) => closeness(pairsOf(a), pairsOf(b));
/** a 的字面有多少出现在 b 里，0 到 1；b 可以比 a 长得多 */
export function sharedIn(a: string, b: string): number {
  const [x, y] = [pairsOf(a), pairsOf(b)];
  return x.size ? [...x].filter((v) => y.has(v)).length / x.size : 0;
}
/** 文字里的小写英文词 */
export const foreignTerms = (s: string) => s.match(/[a-z]{3,}/g) ?? [];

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

const NUMBER = '(?:\\d+|[一二三四五六七八九十]+)';
/** “机制一”“方法 2”这类只表示次序的叫法，真正的名称在后面。逐个列出词，免得把“统一：”也当成编号 */
const LABEL = '(?:机制|方法|步骤|阶段|层次|方向|原因|模式|类型|要点|问题|案例|研究|策略|技巧|原则|部分|维度|环节|作用|建议|场景|误区|缺陷|能力)\\s*' + NUMBER;
const ORDER = new RegExp('^(?:第?' + NUMBER + '(?:[.．)](?!\\d)|[、）]|\\s*[个类层项条步种点]?\\s*[：:，,])|' + LABEL + '\\s*[：:、])\\s*');
const ONLY_ORDER = new RegExp('^(?:第?' + NUMBER + '[个类层项条步种点]?|' + LABEL + ')$');
/** 去掉加粗、转义反斜杠和名称前的编号（“1\\. 甲”“一、甲”“机制一：甲”）；“3.5 倍”这样的数字不动 */
export const bareName = (s: string) => s.replace(/\*\*/g, '').replace(/\\([^\w\s])/g, '$1').trim().replace(ORDER, '').replace(ORDER, '').trim();
/** 正文句子的字面，太短的不比。小标题、表格、列表本来就会和旁边的解说用同样的词，不比 */
const sentencesOf = (s: string) => s.split('\n').filter((l) => !/^\s*(?:#{1,6}\s|\||[-*+•]\s|\d+[.、)]\s)/.test(l)).join('\n').split(/(?<=[。！？!?；;\n])/).map(plain).filter((x) => x.length >= 12).map((key) => ({ key, pairs: pairsOf(key) }));
/**
 * text 里有没有哪句话是 around 已经说过的：较短一句的两字组合有 65% 落在另一句里就算，所以加几个字、少几个字也认得出。
 * 改写一段时最容易把下一段的开头、上一段的结论写进来；allowed 是原稿，里面本来就有的不算
 */
export function saidAgain(text: string, around: string[], allowed = ''): string | undefined {
  const near = around.flatMap(sentencesOf);
  const old = sentencesOf(allowed);
  const same = (a: { key: string; pairs: Set<string> }, b: { key: string; pairs: Set<string> }) => closeness(a.pairs, b.pairs) >= 0.65;
  return sentencesOf(text).find((x) => !old.some((y) => same(x, y)) && near.some((y) => same(x, y)))?.key;
}
/**
 * text 新带进了别章的哪句话。allowed 是原稿，它本来就讲过那句话的不算；
 * 只看原稿有没有讲过那句，不看新句像不像原句：把别章的话接在原句后面写长，新句仍然很像原句。min 以下的短句碰巧相近，不比
 */
export function borrowed(text: string, chapters: { i: number; text: string }[], allowed: string, min: number): { i: number; text: string } | undefined {
  const [mine, old] = [sentencesOf(text), sentencesOf(allowed)];
  const has = (list: typeof mine, y: (typeof mine)[number]) => list.some((x) => x.key.length >= min && closeness(x.pairs, y.pairs) >= 0.65);
  for (const { i, text: far } of chapters) {
    const y = sentencesOf(far).find((x) => x.key.length >= min && has(mine, x) && !has(old, x));
    if (y) return { i, text: y.key };
  }
}

/** 同一章里后一段把前一段的话又说了一遍（连续相同的字合计不少于 PASSING）；报后一段 */
export function repeatedInside(sections: Section[]): Overlap[] {
  return sections.flatMap((s, chapter) => {
    const keys = s.paragraphs.map((p) => (/^\s*(?:`{3,}|~{3,}|\|)/.test(p) ? '' : plain(p)));
    return keys.flatMap((key, n): Overlap[] => {
      for (let m = 0; m < n; m++) {
        const marks = new Set<number>();
        for (let i = 0; i + RUN <= key.length; i++) if (keys[m].includes(key.slice(i, i + RUN))) for (let k = i; k < i + RUN; k++) marks.add(k);
        if (marks.size < PASSING) continue;
        const same = [...marks].sort((a, b) => a - b).map((k) => key[k]).join('');
        return [{ chapter, paragraph: n + 1, owner: chapter, at: m + 1, sample: same.slice(0, 40), size: same.length }];
      }
      return [];
    });
  });
}

/** 这一句有多少字在 source 里原样出现（连续 RUN 字以上才算），0 到 1 */
export function coverage(sentence: string, source: string): number {
  const [key, far] = [plain(sentence), plain(source)];
  const marks = new Set<number>();
  for (let i = 0; i + RUN <= key.length; i++) if (far.includes(key.slice(i, i + RUN))) for (let k = i; k < i + RUN; k++) marks.add(k);
  return key.length ? marks.size / key.length : 0;
}

/** 换了说法又讲一遍的长句：同一章里两句的两字组合八成以上相同。短句和列表容易碰巧相近，不比 */
const RESTATED = 0.8;
export function restated(sections: Section[]): { chapter: number; text: string; at: number }[] {
  return sections.flatMap((s, chapter) => {
    const seen: { pairs: Set<string>; at: number }[] = [];
    return s.paragraphs.flatMap((p, i) => (/^\s*(?:`{3,}|~{3,})/.test(p) ? [] : p.split('\n')).filter((l) => !/^\s*(?:#{1,6}\s|\||[-*+•]\s|\d+[.、)]\s)/.test(l))
      .flatMap((l) => l.match(/[^。！？!?]+[。！？!?]*[”’」』）)]*/g) ?? []).flatMap((text) => {
        const key = plain(text);
        if (key.length < 20) return [];
        const pairs = pairsOf(key);
        const old = seen.find((x) => closeness(x.pairs, pairs) >= RESTATED && Math.min(x.pairs.size, pairs.size) >= Math.max(x.pairs.size, pairs.size) * 0.5);
        seen.push({ pairs, at: i + 1 });
        return old ? [{ chapter, text: text.trim(), at: old.at }] : [];
      }));
  });
}

/** 一行表格的首列，或一个列表项的名称（原样，不含说明）；不是这两种返回空 */
export function rowName(line: string): string {
  const l = line.trim();
  if (/^\|/.test(l)) return /^[|\s:-]+$/.test(l) ? '' : bareName(l.split('|').slice(1).find((x) => x.trim() && !ONLY_ORDER.test(x.replace(/\*\*/g, '').trim())) ?? '');
  return bareName(/^(?:[-*+•]|\d+\\?[.、)])\s+(.*)$/.exec(l)?.[1] ?? '').split(/[：:。，,；;（(]|——/)[0].trim();
}
const itemsOf = (p: string) => p.split('\n').map((l) => normalizeQuote(rowName(l))).filter((x) => x.length >= 2 && x.length <= 16);
/** 两份清单里同一项的写法可能一长一短（“复述”“复述训练”） */
const sameItem = (a: string, b: string) => a === b || a.startsWith(b) || a.endsWith(b) || b.startsWith(a) || b.endsWith(a);

/** 一项平均带这么多字的说明才算逐项讲；只用顿号点一遍名称的是一句话带过 */
const EXPLAIN = 5;
/** 这一段是不是逐项讲了这些名称；p 和名称都已去掉标点空格 */
function explained(p: string, names: string[]): boolean {
  const at = names.map((x) => [p.indexOf(x), x.length]).filter(([k]) => k >= 0).sort((a, b) => a[0] - b[0]);
  if (at.length < 3) return false;
  const said = at.slice(1).reduce((n, [k], i) => n + Math.max(0, k - at[i][0] - at[i][1]), 0);
  return said / (at.length - 1) >= EXPLAIN;
}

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

const enough = (n: number, names: string[]) => n >= 3 && n * 2 >= names.length;
/** 查哪一章在哪几段逐项讲了一组名称；名称都要先去掉标点空格 */
function tellers(sections: Section[]) {
  const keys = sections.map((s) => s.paragraphs.map(normalizeQuote));
  /** 这一章里逐项讲这几个名称的段落 */
  const places = (chapter: number, names: string[]) => {
    const inOne = keys[chapter].flatMap((p, i) => { const own = names.filter((x) => p.includes(x)); return enough(own.length, names) && explained(p, own) ? [i + 1] : []; });
    const opens = keys[chapter].flatMap((p, i) => { const x = names.find((y) => p.replace(/^\d+/, '').startsWith(y)); return x ? [{ x, at: i + 1 }] : []; });
    return [...new Set([...inOne, ...(enough(new Set(opens.map((y) => y.x)).size, names) ? opens.map((y) => y.at) : [])])].sort((a, b) => a - b);
  };
  /** 这一章讲没讲过：逐项讲了，或分散在几段里讲到过半；一句话里点一遍名称的不算 */
  const told = (chapter: number, names: string[]) => {
    if (places(chapter, names).length) return true;
    const at = keys[chapter].map((p) => names.filter((x) => p.includes(x))).filter((x) => x.length && x.length < 3);
    return at.length > 1 && enough(new Set(at.flat()).size, names);
  };
  return { keys, places, told };
}

/**
 * 写完后按正文更正必讲清单的归属：归属章没有讲、恰好只有另一章逐项讲了的，改归那一章。
 * 有几章都讲了、或哪一章都没讲的不动，仍按重复或漏讲处理。返回改了哪几组（章从 0 数）
 */
export function reassignLists(sections: Section[], outline: { must?: string[] }[], lists: { title: string; items: string[] }[]): { title: string; from: number; to: number }[] {
  const { places, told } = tellers(sections);
  const moved: { title: string; from: number; to: number }[] = [];
  for (const list of lists) for (const [from, c] of outline.entries()) {
    const own = list.items.filter((x) => c.must?.includes(x));
    const names = own.map(normalizeQuote);
    if (names.length < 3 || told(from, names)) continue;
    const others = sections.flatMap((_, i) => (i !== from && places(i, names).length ? [i] : []));
    if (others.length !== 1) continue;
    const [to] = others;
    c.must = c.must!.filter((x) => !own.includes(x));
    outline[to].must = [...new Set([...(outline[to].must ?? []), ...own])];
    moved.push({ title: list.title, from, to });
  }
  return moved;
}

export type Relisted = { chapter: number; owner: number; items: string[]; paragraphs: number[] };
/**
 * 归别的章讲的成组内容，这一章又逐项讲了一遍。名称来自必讲清单分给别章的，或别章的表格、列表：
 * 在这一章同一段里出现三项以上且过半，并且各带说明，不管用什么标点隔开；或者每项单独起一段。
 * 两章各有一份清单的，四项以上相同且过半也算。本章自己的主题词、只点一遍名称的不算
 */
export function relisted(sections: Section[], owned: Owned[]): Relisted[] {
  const { keys, places, told } = tellers(sections);
  const topic = owned.map((o) => normalizeQuote([o.heading, ...o.points, ...o.must].join('\n')));
  const said = (chapter: number, at: number[], names: string[]) => names.filter((x) => at.some((k) => keys[chapter][k - 1].includes(x)));
  const out: Relisted[] = owned.flatMap((o, owner) => sections.flatMap((_, chapter) => {
    const must = o.must.filter((x) => { const k = normalizeQuote(x); return k.length >= 2 && !topic[chapter].includes(k); });
    if (chapter === owner || must.length < 3) return [];
    const names = must.map(normalizeQuote);
    // 归它的那一章自己没有讲，就只讲了这一次，不算又列一遍
    if (!told(owner, names)) return [];
    const paragraphs = places(chapter, names);
    const found = said(chapter, paragraphs, names);
    return paragraphs.length ? [{ chapter, owner, items: must.filter((_x, i) => found.includes(names[i])), paragraphs }] : [];
  }));
  const known = (i: number, j: number) => out.some((y) => (y.chapter === i && y.owner === j) || (y.chapter === j && y.owner === i));
  sections.forEach((s, a) => namedGroups(s).forEach((g) => sections.forEach((_, b) => {
    if (a === b || known(a, b)) return;
    const paragraphs = places(b, g.names);
    const found = said(b, paragraphs, g.names);
    // “原因”“做法”这类两个字的通用名称，凑三项不算
    if (!paragraphs.length || (found.length === 3 && found.some((x) => x.length < 3))) return;
    const owner = ownerOf(Math.min(a, b), Math.max(a, b), found.join(''), owned);
    const chapter = owner === a ? b : a;
    // 名称就是这一章自己要讲的主题，不算又列一遍
    if (found.filter((x) => !topic[chapter].includes(x)).length < 3) return;
    out.push({ chapter, owner, items: found, paragraphs: owner === a ? paragraphs : g.paragraphs });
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
    if (common.filter((x) => !topic[chapter].includes(x)).length < 3) return;
    out.push({ chapter, owner, items: common, paragraphs: [...new Set((chapter === i ? a : b).filter((m) => common.some((c) => sameItem(m.text, c))).map((m) => m.at))] });
  }));
  return out;
}
