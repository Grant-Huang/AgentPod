import { semanticEvidence } from './semanticEvidence.ts';
import { toNumber } from './sourceFidelity.ts';

const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const count = /(?<![第零一二两三四五六七八九十\d])([一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九]|\d{1,2})(?=\s*(?:个|大)?(?:认知|思维|关键|论证|演进)?(?:拐点|阶段|环节|章节|转折点|篇章))/g;

// A report can have ten sections while discussing seven business categories.
export function reportCount(text: string, size: number, title = false) {
  return text.replace(count, (n, _num, at) => {
    const lead = text.slice(0,at);
    const explicit = /(?:全文|本文|本报告|本篇|下文|本分析|上述|以上)(?:共|划分为|分为|包含|的|梳理了)?\s*$/.test(lead);
    const structural = /^(?:个|大)?(?:认知|思维|论证|演进)?(?:拐点|转折点|章节|篇章)/.test(text.slice(at+n.length).trimStart());
    if (!explicit && !(title && structural)) return n;
    return toNumber(n) === size ? n : String(size);
  });
}

// A source position proves order of mention only. No cross-document chronology.
export function chronology(docs: {fullText:string}[]) {
  const pivots = docs.flatMap(({fullText},i) => semanticEvidence(fullText)
    .filter(row => row.relation && compact(row.quote).length >= 6)
    .map(row => ({doc:i, row, anchor:compact(row.quote).slice(0, 40)})));
  const windows = new Map<typeof pivots[number], {before:string[];after:string[]}>();
  function direction(p: typeof pivots[number], sentence: string) {
    const offset = p.row.offset;
    const text = docs[p.doc].fullText;
    let window = windows.get(p);
    if (!window) {
      const lines = (s:string) => s.split(/[。！？；\n]/).map(compact).filter(Boolean);
      window = {before:lines(text.slice(Math.max(0,offset-16000),offset)),
        after:lines(text.slice(offset+p.row.quote.length,offset+16000))};
      windows.set(p,window);
    }
    const list = sentence.match(/[（(]([^）)]{5,150})[）)]/)?.[1]?.split(/[、，,]/).map(compact) ?? [];
    const key = compact(sentence.split(/[，；。！？]/)[0]).slice(0,120);
    if (key.length < 6) return;
    const score = (lines:string[], other:string[]) => {
      const reverse = other.join(' ');
      if (list.length >= 3) {
        const body = lines.join(' ');
        return new Set(list.filter(x=>x.length>=3 && body.includes(x) && !reverse.includes(x))).size >= 3;
      }
      const pairs = new Set(Array.from(key.slice(1),(_,i) => key.slice(i,i+2)));
      const anchors = Array.from(key.slice(3),(_,i) => key.slice(i,i+4)).filter(x=>!reverse.includes(x));
      return anchors.length > 0 && lines.some(line => line.length < 500 && anchors.some(x=>line.includes(x)) &&
        [...pairs].filter(x=>line.includes(x)).length >= Math.max(5, pairs.size * 0.3));
    };
    const before = score(window.before,window.after), after = score(window.after,window.before);
    if (before !== after) return before ? '此前' : '此后';
  }
  return (text:string, previous = '') => {
    if (!pivots.length || !/此后|随后|之后|此前|先前/.test(text)) return text;
    const key = compact(previous + text);
    const matched = pivots.filter(p => key.includes(p.anchor));
    if (matched.length !== 1) return text;
    if (docs.length > 1 && docs.some((d,i) => i !== matched[0].doc && compact(d.fullText).includes(matched[0].anchor))) return text;
    const pivot = matched[0];
    return text.replace(/(?:^|(?<=[。！？；\n]))([ \t]*(?:本批|原文|文中)?)(此后|随后|之后|此前|先前)([^。！？\n]{6,500})/g,
      (whole,_prefix,when,claim,at) => {
        if (/^(?:的|所|曾被)/.test(claim)) return whole;
        const context = (previous + text.slice(0,at)).slice(-600);
        if (!compact(context).includes(pivot.anchor) || /[「『“‘][^」』”’]*$/.test(context)) return whole;
        const actual = direction(pivot,claim);
        if (!actual || (actual==='此前') === /此前|先前/.test(when)) return whole;
        return (actual==='此前' ? '在这次澄清前，' : '在这次澄清后，') +
          (claim.startsWith('出现') ? '原文' + claim : claim);
      });
  };
}

// Restrict local recovery to a unique, contiguous original sentence. Never let
// a generated paraphrase, appended number or embedded link become the fallback.
export function recoverClaim(claim:string, hits:{text:string;doc:number;offset:number}[]) {
  const clauses = claim.split(/[，,；;：:]/).map(compact).filter(s => s.length >= 6);
  const candidates = hits.filter(h => h.text.length <= 220 && !/[<>|\[\]`]|https?:/i.test(h.text) &&
    clauses.some(c => compact(h.text).includes(c)));
  if (candidates.length !== 1) return;
  return candidates[0];
}

// Compare only closed, explicitly named lists. An illustrative or partial list
// cannot establish that two versions of a classification contradict each other.
export function reconcileSummary(summary: string, body: string[]) {
  const definitions = new Map<string, Set<string>>();
  const list = /(?:^|[。；\n])([^。；，、：\n]{2,30}?)(?:分为|包括|由)(?:以下)?([一二两三四五六七八九十\d]{1,3})(类|项|种|组|层)[：:]([^。；\n]{3,240})/g;
  const parse = (items: string) => {
    if (/等|例如|比如|可能|待定/.test(items)) return [];
    return items.split(/[、，,]|以及|和/).map(x=>x.trim()).filter(Boolean);
  };
  for (const field of body) for (const m of field.matchAll(list)) {
    const items = parse(m[4]);
    if (items.length !== toNumber(m[2]) || items.length < 2 || new Set(items).size !== items.length) continue;
    const key = m[1]+m[3];
    if (!definitions.has(key)) definitions.set(key,new Set());
    definitions.get(key)!.add(items.slice().sort().join('、'));
  }
  return summary.replace(list,(all,name,n,unit,raw) => {
    const items = parse(raw);
    if (items.length < 2) return all;
    const entries = definitions.get(name+unit);
    if (!entries) return all;
    const prefix = all.slice(0,all.indexOf(name));
    if (entries.size > 1 || !entries.has(items.slice().sort().join('、'))) {
      return prefix + name + '的分类口径存在差异，需对照原文确认';
    }
    if (items.length === toNumber(n)) return all;
    return prefix + name + '分为' + items.length + unit + '：' + raw;
  });
}
