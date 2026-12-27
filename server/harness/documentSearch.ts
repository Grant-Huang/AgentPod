type SearchPart = { id: number; file: string; text: string; headings: string[] };

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

// 中文用相邻双字，单号和金额保留为整体，避免 SL42 命中 SL420。
function terms(text: string) {
  const words = text.match(/\p{Script=Han}+|\d[\d,]*\.\d+|[a-z0-9]+/gu) ?? [];
  return words.flatMap(word => {
    if (!/\p{Script=Han}/u.test(word)) return [word];
    const chars = Array.from(word);
    return chars.length === 1 ? chars : chars.slice(1).map((c, i) => chars[i] + c);
  });
}

/** 仅在首次搜索时创建本轮索引。页号走解析器标题，不用正文中的交叉引用。 */
export function documentSearch(parts: SearchPart[]) {
  const frequency = new Map<string, number>();
  let total = 0;
  const rows = parts.map(part => {
    const title = normalize(part.headings.join(' '));
    const text = normalize(part.text);
    const tokens = terms(text);
    total += tokens.length;
    const counts = new Map<string, number>();
    for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { part, title, text, counts, length: tokens.length };
  });
  const average = total / rows.length || 1;
  return (query: string) => {
    const q = normalize(query);
    if (!q) return [];
    const page = /^第 *([0-9]+) *页$/.exec(q);
    if (page) return parts.filter(p => p.headings.some(h =>
      /^#{1,6}\s+第\s*(\d+)\s*页(?:\s|$)/.exec(h)?.[1] === page[1]));
    const keys = [...new Set(terms(q))].slice(0, 32);
    const literal = /\d/.test(q) && !/ /.test(q);
    const exact = literal ? new RegExp('(?<![a-z0-9])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])') : null;
    const contains = (s: string) => exact ? exact.test(s) : s.includes(q);
    const scored = rows.map(({ part, title, text, counts, length }) => {
      const heading = contains(title);
      const phrase = contains(text);
      // BM25 对散落在不同位置的词排序，完整标题和短语优先。
      let relevance = 0;
      if (!literal) for (const key of keys) {
        const tf = counts.get(key) ?? 0;
        if (!tf) continue;
        const df = frequency.get(key)!;
        const idf = Math.log(1 + (rows.length - df + 0.5) / (df + 0.5));
        relevance += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * length / average));
      }
      return { part, rank: heading ? 3 : phrase ? 2 : contains(normalize(part.file)) ? 1 : 0, relevance };
    });
    return scored.filter(r => r.rank || r.relevance)
      .sort((a, b) => b.rank - a.rank || b.relevance - a.relevance || a.part.id - b.part.id)
      .map(r => r.part);
  };
}
