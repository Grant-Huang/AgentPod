/**
 * 交付前验收：查出“该讲的没讲全”，补写后再验，而不是只列进核对清单。
 * 这里放请求、解析和能由代码判定的部分；补写的内容由 chapterWriter 逐句核对过才放进正文。
 */
import { claimLines, figureClaims } from './figureEvidence.ts';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import type { FigureSpec } from '../../src/shared/figureLayout.ts';
import { normalizeQuote, toNumber } from './sourceFidelity.ts';
import { bodyText } from './polish.ts';

type Section = { paragraphs: string[]; takeaway: string };
type Item = { heading: string; must?: string[] };
/** missing：说了几项却没讲全；undefined：别处用到、全文没介绍过；broken：读不通；repeated：把讲过的当新内容；short：字数不够 */
export type Shortfall = { chapter: number; kind: 'missing' | 'undefined' | 'broken' | 'repeated' | 'useless' | 'unclear' | 'unanswered' | 'short'; text: string; need: string; names: string[]; words?: number };
const KINDS = ['missing', 'undefined', 'broken', 'repeated'];
/** 补写并复验的最多轮数 */
export const MAX_REPAIRS = 2;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean) : []);

export const gapNote = (g: Shortfall) => (g.text ? '「' + g.text.slice(0, 60) + '」' : '') + g.need;

/** 必讲清单只留资料里确实有的名称：资料没有的列进去，等于逼模型编 */
export const keepKnown = (must: string[] | undefined, docs: UploadedDocumentContext[]) =>
  (must ?? []).filter((x) => normalizeQuote(x).length >= 2 && docs.some((d) => normalizeQuote(d.fullText).includes(normalizeQuote(x))));

/** 必讲清单里全文连名字都没出现的，不用模型就能判定；记在负责的那一章 */
export const absentItems = (outline: Item[], sections: Section[]): Shortfall[] => {
  const whole = normalizeQuote(sections.map(bodyText).join('\n'));
  return outline.flatMap((c, chapter) => {
    const names = (c.must ?? []).filter((x) => !whole.includes(normalizeQuote(x)));
    return names.length ? [{ chapter, kind: 'missing' as const, text: '', need: '没有讲到：' + names.join('、'), names }] : [];
  });
};

const ORDINAL = /^[\s*#>-]*第([一二三四五六七八九十]|\d{1,2})(?:个|种|类|项|点|篇|步|层|条|[，、：:])/;
const LEAD_IN = /(?:以下|下面)[^。！？\n]{0,12}(?:展开|说明|介绍|讲|列出)/;
/** 序号倒着来、跳号、没有“第一”就从“第二”讲起，或连着两句引出语：删改之后最常见的断裂 */
export function orderProblems(section: Section, chapter: number): Shortfall[] {
  const out: Shortfall[] = [];
  const broken = (text: string, need: string) => out.push({ chapter, kind: 'broken', text: text.trim().slice(0, 200), need, names: [] });
  // “这句话是本章的核心”，前一段却没有引出任何一句话：它指的那句已经被删掉
  section.paragraphs.forEach((p, k) => {
    const prior = section.paragraphs[k - 1] ?? '';
    if (/^\s*(?:这|上面这|前面这)(?:一)?(?:句话|句|段话)(?!话?说)/.test(p) && (!prior.trim() || /^\s*#{1,6}\s[^\n]*$/.test(prior) || !/[「“"『]|^\s*>/m.test(prior)))
      broken(p.match(/[^。！？\n]+[。！？]?/)?.[0] ?? p, '前面没有它所指的那句话，改成直接说出内容');
    // “有三句话值得记住”，后面实际引出的不够数
    const lead = /[^。！？\n]*有([两三四五六七八九]|[2-9])句(?:话|原话)[^。！？\n]*[。！？：:]?/.exec(p);
    if (lead) {
      const rest = [p.slice(lead.index + lead[0].length)];
      for (let j = k + 1; j < section.paragraphs.length && !/^\s*#{1,6}\s/.test(section.paragraphs[j]); j++) rest.push(section.paragraphs[j]);
      const said = rest.join('\n').match(/「[^」]+」|“[^”]+”|^\s*>/gm)?.length ?? 0;
      if (said && said < toNumber(lead[1])) broken(lead[0], '说有 ' + lead[1] + ' 句话，后面只引出 ' + said + ' 句，按实际数量改');
    }
  });
  let last = 0;
  let before = '';
  for (const line of section.paragraphs.flatMap((p) => p.split('\n'))) {
    if (/^\s*#{1,6}\s/.test(line) && !ORDINAL.test(line)) last = 0;
    const mark = ORDINAL.exec(line)?.[1];
    if (mark) {
      const n = toNumber(mark);
      if (last && n !== 1 && n !== last + 1 && n !== last) broken(line, '序号接不上：前面是第 ' + last + '，这里是第 ' + n);
      else if (!last && n > 1 && !/第一|首先|其一|第1/.test(before)) broken(line, '没有第一就从第 ' + n + ' 讲起');
      last = n;
    }
    const parts = line.split(/(?<=[。！？：:])/);
    const twice = parts.findIndex((x, i) => i > 0 && LEAD_IN.test(x) && LEAD_IN.test(parts[i - 1]));
    if (twice > 0 || (LEAD_IN.test(parts[0] ?? '') && LEAD_IN.test(before.trimEnd().split(/(?<=[。！？：:])\s*/).filter(Boolean).at(-1) ?? ''))) broken(parts[Math.max(0, twice)], '连着两句引出语，只留一句');
    before += line + '\n';
  }
  return out;
}

export function acceptRequest(outline: Item[], sections: Section[]) {
  return '交付前验收：从头到尾看下面整篇成稿，只查内容是否讲全、读不读得通、有没有重复，不评价观点和文风，也不查事实真假。查四类问题：\n' +
    '1 missing：正文、章名或结论说了有几项（几篇、几个方向、几种、几步），或本章必讲清单列了某项，实际没有逐项讲到，或只有名字、没说是什么。先数一数再报；写明“此处只列其中几项”、列出的也讲全了的不算。\n' +
    '2 undefined：某个名称、案例或概念在后文或结论里当作已经讲过来用，全文却没有介绍过。chapter 写最该介绍它的那一章。\n' +
    '3 broken：句子不完整、有错字或读不通、前言不搭后语、前后两句自相矛盾；说有两项而两项内容其实相同；说上一章讲过或留了什么问题，与那一章实际写的不一致（need 里写明实际是什么）。\n' +
    '4 repeated：前面某章已讲清的区分、定义或结论，后面又当作新内容从头讲一遍，或把别的章要回答的问题说成本章的。chapter 写后面那一章，need 写明第几章讲过、这里应改成什么；只用一句话带过、用来承接的不算。\n' +
    '返回单个 JSON 对象 {"counts":[{"chapter":1,"said":"稿件里说有几项的原句","listed":["实际讲到的各项"]}],"gaps":[{"chapter":1,"kind":"missing|undefined|broken|repeated","text":"有问题的原句，逐字复制一句","need":"缺什么、该补什么，一句话","names":["缺的那几项的名称，资料里可能用到的中英文叫法都写上"]}]}。先在 counts 里逐处数清，再写 gaps；没有问题 gaps 返回空数组，最多 12 条。引用文字用「」，不要用英文双引号。\n\n' +
    outline.map((c, i) => '第' + (i + 1) + '章 ' + c.heading + (c.must?.length ? '\n（本章必讲清单：' + c.must.join('、') + '）' : '') + '\n' +
      sections[i].paragraphs.join('\n') + '\n结论：' + sections[i].takeaway).join('\n\n');
}

/** 模型的意见先核实：所引的原句要在稿件里，缺项要写得出名称 */
export function parseGaps(data: any, sections: Section[]): Shortfall[] {
  if (!Array.isArray(data?.gaps)) throw Error('缺少 gaps');
  const bodies = sections.map((s) => normalizeQuote(s.paragraphs.join('\n') + '\n' + s.takeaway));
  return data.gaps.slice(0, 12).flatMap((x: any): Shortfall[] => {
    const chapter = Number(x?.chapter) - 1;
    const gap: Shortfall = { chapter, kind: x?.kind, text: str(x?.text, 300), need: str(x?.need, 200), names: strings(x?.names, 60).slice(0, 8) };
    if (!bodies[chapter] || !KINDS.includes(gap.kind) || !gap.need) return [];
    const key = normalizeQuote(gap.text);
    const quoted = key.length >= 4 && bodies.some((b, i) => (gap.kind === 'undefined' || i === chapter) && b.includes(key));
    // 章名里的数量没有原句可抄，写明缺哪几项也算
    if (gap.kind === 'broken' || gap.kind === 'repeated' ? !quoted : !gap.names.length) return [];
    return [{ ...gap, text: quoted ? gap.text : '' }];
  });
}

/** 资料里写到这些名称的行，每个名称取内容最多的几行 */
export function linesAbout(docs: UploadedDocumentContext[], names: string[], each = 4): { doc: number; line: number }[] {
  const out = new Map<string, { doc: number; line: number }>();
  for (const name of names) {
    const key = normalizeQuote(name);
    if (key.length < 2) continue;
    const hits = docs.flatMap((d, i) => d.fullText.split('\n').flatMap((l, k) => (normalizeQuote(l).includes(key) ? [{ doc: i + 1, line: k + 1, size: l.length }] : [])));
    for (const { doc, line } of hits.sort((a, b) => b.size - a.size).slice(0, each)) out.set(doc + ':' + line, { doc, line });
  }
  return [...out.values()];
}

export function repairRequest(n: number, heading: string, section: Section, gaps: Shortfall[], source: string, rejected: string[] = []) {
  return '改写第 ' + n + ' 章「' + heading + '」没讲全或断开的地方。返回单个 JSON 对象 {"blocks":[{"from":3,"to":5,"text":"改写后的完整小节"}],"takeaway":""}。\n' +
    'from、to 是稿件里方括号中的段落编号（含两端），text 整体替换这几段，所以要写成读得通的完整小节：原有的事实、数字、限定和小标题照样保留，把缺的内容补在合适的位置，引出语、序号和承接重新理顺。范围取能解决问题的最小一节，几处问题挨着的合成一节，各节不重叠。\n' +
    '缺项逐项补：说清它是什么、怎么做、说明了什么，与已讲各项的详略相当。字数不够的，展开依据里还没讲到的论据、机制、例子和限定，写够所差的字数，不重复稿件已有的话。前面章节讲过的，压缩成一句承接，直接写本章的新内容。对读者没用的，把它所在的整段一起检查，同类的话都处理，换成本章该讲的内容，没有内容可换就去掉（把它和相邻段落合成一节来写）；没看过资料看不懂的，补上一句交代或换成读得懂的说法；没回答读者问题的，用依据直接回答。依据里确实没有的，不要编，把“有几项”那句话改成与实际讲到的一致；依据里没有解释的名称，换成不用这个名称的说法。章末结论有问题时把改好的写进 takeaway，没有问题就留空。\n' +
    '只写依据里有的事实，保留限定词，每句事实在句末标出依据所在行，写成 {L5}；不写“资料没有提供”“原文提到”这类交代写作过程的话。引用文字用「」，不要用英文双引号。\n要处理的问题\n' +
    gaps.map((g, k) => '[' + (k + 1) + '] ' + gapNote(g) + (g.names.length ? '（名称：' + g.names.join('、') + '）' : '')).join('\n') +
    (rejected.length ? '\n上次写的这些句子在依据里找不到，去掉或改成依据里的说法，并理顺上下文：\n' + rejected.map((x) => '- ' + x).join('\n') : '') +
    '\n\n现在的稿件\n' + section.paragraphs.map((x, k) => '[' + (k + 1) + '] ' + x).join('\n\n') + '\n结论：' + section.takeaway + '\n\n依据\n' + source;
}

/** 改写后的一节；from、to 从 0 数，含两端 */
export type Block = { from: number; to: number; text: string };
export function parseRepairs(data: any, section: Section, shrink = false): { blocks: Block[]; takeaway: string } {
  if (!Array.isArray(data?.blocks)) throw Error('缺少 blocks');
  const blocks: Block[] = [];
  for (const x of data.blocks.slice(0, 8)) {
    const from = Number(x?.from) - 1;
    const to = Number(x?.to) - 1;
    // 稿件末尾附了“结论：”供参考，模型会把它一起写进小节，成稿就有两段结论
    const ending = /^\s*(?:>\s*)?\**(?:本章|关键)?结论\**[：:]/;
    const was = section.paragraphs.slice(Math.max(0, from), to + 1).some((p) => p.split('\n').some((l) => ending.test(l)));
    const text = str(x?.text, 9000).split('\n').filter((l) => was || !ending.test(l)).join('\n').trim();
    if (!text || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= section.paragraphs.length) continue;
    // 明显变短的多半是把原有内容丢了；去重复时本来就该变短
    if (normalizeQuote(text).length < normalizeQuote(section.paragraphs.slice(from, to + 1).join('')).length * (shrink ? 0.3 : 0.7)) continue;
    if (!blocks.some((b) => from <= b.to && to >= b.from)) blocks.push({ from, to, text });
  }
  return { blocks, takeaway: str(data?.takeaway, 300) };
}
/** 从后往前替换，前面的编号不受影响 */
export const replaceBlocks = (paragraphs: string[], blocks: { from: number; to: number; paragraphs: string[] }[]) =>
  [...blocks].sort((a, b) => b.from - a.from).reduce((out, b) => [...out.slice(0, b.from), ...b.paragraphs, ...out.slice(b.to + 1)], paragraphs);
/** 两次验收说的是不是同一个问题 */
export const sameGap = (a: Shortfall, b: Shortfall) => a.kind === b.kind && (a.kind === 'unanswered' ? a.chapter === b.chapter : a.kind === 'short'
    // 字数还差，但补上了三成以上，算有好转
    ? (b.words ?? 0) > (a.words ?? 0) * 0.7
    : a.names.some((x) => b.names.some((y) => normalizeQuote(x) === normalizeQuote(y))) ||
      (Boolean(a.text && b.text) && (normalizeQuote(a.text).includes(normalizeQuote(b.text)) || normalizeQuote(b.text).includes(normalizeQuote(a.text)))));
/**
 * 改写有没有好转，逐个问题比较：原来的问题解决了几个，又新添了几个。
 * 复验时才被点名、但原稿里本来就有的句子不算新添，否则已经补上的内容会因为它被整章退回。
 */
export function repairOutcome(was: Shortfall[], now: Shortfall[], before: Section): { fixed: number; added: number } {
  const old = normalizeQuote(bodyText(before));
  return {
    fixed: was.filter((a) => !now.some((b) => sameGap(a, b))).length,
    added: now.filter((b) => b.kind !== 'short' && !was.some((a) => sameGap(a, b)) && !(b.text && old.includes(normalizeQuote(b.text)))).length,
  };
}

/** 一组画得下的最多项数；放不下就换一组，不截断 */
const MAX_FIGURE_ITEMS = 10;
/**
 * 没有关系图时由代码取图的内容：每项用“名称：正文里说明它的一句”，都是核对过的原句。
 * 一张图只画一组，组内画全；不同的清单不混在一起。groups 为本章负责的各份必讲清单
 */
export function figureItems(paragraphs: string[], groups: string[][] = []): string[] {
  const lines = paragraphs.flatMap((p) => p.split('\n')).filter((l) => l.trim());
  const bare = (s: string) => s.replace(/\*\*|`/g, '').replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.、)]\s+|>\s*)/, '').trim();
  /** 小标题的级别；整行加粗的算最低一级 */
  const level = (l: string) => /^\s*(#{3,6})\s+\S/.exec(l)?.[1].length ?? (/^\s*\*\*[^*\n]{2,40}\*\*\s*$/.test(l) ? 7 : 0);
  const first = (s: string) => bare(s).match(/[^。！？!?]+[。！？!?]?/)?.[0].trim() ?? '';
  const described = new Set<string>();
  /** 真的在说明它是什么、怎么做：去掉名称、序号、括号里的年份和“某某参与”之后还有内容 */
  const explains = (s: string, name: string) => {
    const rest = s.split(name).join('').replace(/（[^）]*）|\([^)]*\)|《》|「」|“”/g, '').replace(/第[一二三四五六七八九十\d]+(?:个|种|类|项|点|篇|步|层|条)|\d+年?/g, '')
      .split(/[，。；：、,;:]/).filter((x) => !/参与|合著|作者|署名|撰写|发表|出自|论文$|年份/.test(x)).join('');
    // “它分为以下几块”是总起句，没有说明这一项
    return normalizeQuote(rest).length >= 6 && !/以下|下面|分为|如下|有(?:[两三四五六七八九]|\d+)(?:个|种|类|项|层|块|步|篇)/.test(s);
  };
  const item = (name: string, text: string) => {
    // “第一篇：”这类序号不是名称
    const own = name.replace(/^第[一二三四五六七八九十\d]+(?:个|种|类|项|点|篇|步|层|条)?[：:、\s]+/, '').replace(/[：:。]$/, '').trim();
    // 说明本来就以名称开头的，不再写一遍名称
    const rest = text.startsWith(own) ? text.slice(own.length).replace(/^\s*[：:]\s*/, '：') : text && '：' + text;
    // 太长的一句放不进框里，半句又可能丢掉限定，宁可只写名称
    const out = rest.length > 1 && rest.length <= 90 ? own + rest : own;
    // 只有年份、作者这类短注不算说明
    if (out !== own && explains(rest, own)) described.add(out);
    return out;
  };
  /** 小标题下第一句真正说明内容的话；开头常是“2024 年，某某参与” */
  const tell = (from: number, name: string) => {
    const end = lines.findIndex((l, k) => k >= from && (level(l) > 0 || /^\s*(?:\||`{3})/.test(l)));
    const said = lines.slice(from, end < 0 ? undefined : end).flatMap((l) => bare(l).match(/[^。！？!?]+[。！？!?]?/g) ?? []).map((x) => x.trim()).slice(0, 4);
    return said.find((x) => x.length <= 90 && !/[：:]$/.test(x) && explains(x, name)) ?? said[0] ?? '';
  };
  const candidates: string[][] = [];
  const sentences = lines.filter((l) => !level(l) && !/^\s*\|/.test(l)).flatMap((l) => bare(l).match(/[^。！？!?]+[。！？!?]?/g) ?? []).map((x) => x.trim());
  for (const names of groups) {
    const used = new Set<string>();
    candidates.push(names.map((name) => {
      const hits = sentences.filter((s) => !used.has(s) && normalizeQuote(s).includes(normalizeQuote(name)) && s.length <= 90 && explains(s, name));
      // 以名称开头的那句才是在介绍它
      const hit = hits.find((s) => s.startsWith(name)) ?? hits[0];
      if (hit) used.add(hit);
      return hit ? item(name, hit) : '';
    }));
  }
  // 连着的一串“- **名称**：说明”是一组
  let run: string[] = [];
  for (const l of [...lines, '']) {
    const m = /^\s*(?:[-*+]|\d+[.、)])\s+\*\*([^*\n]{2,30})\*\*[：:]?\s*(.*)$/.exec(l);
    if (m) { run.push(item(m[1].replace(/[：:]$/, ''), first(m[2]))); continue; }
    if (run.length) candidates.push(run);
    run = [];
  }
  // 同一个上级标题下、同一级的小标题是一组
  for (const depth of [3, 4, 5, 6, 7]) {
    let group: string[] = [];
    lines.forEach((l, i) => {
      // 编了号的小节标题是文章的段落划分，不是可以并列画出来的项目；清单里点了名的除外
      const section = /^(?:[（(]?[一二三四五六七八九十]+[）)]?[、.．]|[（(]?\d+[）)]?[、.．])/.test(bare(l).trim()) || /^\s*#{3,6}\s+[（(]?\d+[）)]?[、.．]/.test(l);
      const at = section && !groups.some((g) => g.some((v) => normalizeQuote(l).includes(normalizeQuote(v)))) ? 0 : level(l);
      if (at && at < depth) { candidates.push(group); group = []; }
      if (at !== depth) return;
      const next = lines[i + 1];
      group.push(item(bare(l), next && !level(next) && !/^\s*(?:\||`{3})/.test(next) && !/[：:]\s*$/.test(next) ? tell(i + 1, bare(l)) : ''));
    });
    candidates.push(group);
  }
  // 只列名称等于重抄小标题；缺一项、放不下的整组不用
  return candidates.filter((x) => x.length > 1 && x.length <= MAX_FIGURE_ITEMS && x.every((y) => described.has(y)))
    .reduce<string[]>((best, x) => (x.length > best.length ? x : best), []);
}

/** 图里的名称和归属是否与正文一致；画图的模型常把相邻两项的内容标混 */
export const figureCheckRequest = (specs: (FigureSpec | { steps: string[] })[], paragraphs: string[], takeaway: string, /** note 是用户对图的意见；strange 是代码在正文里没找到的字 */ more: { note?: string; strange?: string[] } = {}) =>
  '核对图示与正文是否一致。返回单个 JSON 对象 {"checks":[{"id":1,"source":"正文里的原句","verdict":"yes|hedge|no","new":""}],"problems":[{"type":"owner|opposite|count|certainty|link|invented|mixed|minor","figure":1,"id":0,"text":"图里写的是什么、正文是什么","old":"","new":""}]}。先写 checks，再写 problems；checks 里已经写 no 或 hedge 的不要在 problems 里重复，核对后没有错的不写。problems 里 figure 写第几张图，id 写对应的编号，说的是行名、列名、节点名称、分区归属这类没有编号的写 0。' + claimLines(figureClaims(specs)) + 'problems 的类型：\n' +
  'owner：把甲的名称、内容或归属标在乙名下，图名和副标题把说甲的话安到乙上、节点放进不属于它的分区也算。opposite：意思、方向或先后与正文相反，包括缩写之后变成相反的意思。count：图名或正文说有几项，图里数量不符或漏了项。' +
  'invented：图里写出了正文没有的具体内容（做法、特点、例子、原因），哪怕合理也算；正文只说几类对象应当不同，图里却逐格填出各自怎样的，就是这一类，不能算 minor。写着“原因”“动力”“导致”“结果”的格子和连线逐个查：正文没有明说这层因果的算 invented，与正文主张相反的算 opposite；gate（进入下一阶段的条件）写的不是正文里的条件，也算 invented。图名和副标题的概括不算。' +
  'certainty：正文说可能、理论上、有条件或只是推测，图里画成确定的结果。link：连线的起点、终点或方向与正文说的关系不符，例如把甲的延伸连到乙。kind 为 feedback 的连线只表示结果回流，用来表示对比、差别的也算 link。这两类会让读者理解错，不能算 minor。' +
  '只是丢了“可能”“理论上”这类限定、补上就对的，certainty 里再写 old（逐字抄图里那一处的整格文字）和 new（补上限定后的整格文字，别的字不动），代码会直接替换；其余情况 old 和 new 留空。' +
  'mixed：只用于对照表的格子，id 必须写那一格的编号：同一行各格说的不是同一件事，或这一格是半句话、开头的“这”“它”不知道指什么、只是把行名列名换个说法再说一遍；text 写清是哪一种、应当说什么。' +
  'minor：其余措辞上的出入，例如缩写、并列和“或”的写法、省略次要内容；这类图照样能用。只是措辞、意思没变的才算 minor。没有问题 problems 返回空数组。引用文字用「」，不要用英文双引号。\n图示\n' +
  (more.strange?.length ? '代码在正文里没有找到相近文字的，逐条查：' + more.strange.join('；') + '\n' : '') + (more.note ? '用户对图的意见，没照做的也写进 problems，类型写 invented：' + more.note + '\n' : '') +
  specs.map((x, i) => '图 ' + (i + 1) + ' ' + JSON.stringify(x)).join('\n') + '\n正文\n' + paragraphs.join('\n') + '\n结论：' + takeaway;
const INVENTED = /(?:正文|原文|资料)[^。；]{0,12}(?:没有|未|没)(?:明确|具体)?(?:提到|提及|写|说|给出|列出|出现|展开)|演绎|推演|自行补充/;
const MISREAD = /(?:可能|理论上|或许|未必|不一定|推测)[^。；]{0,40}(?:确定|必然|肯定|一定会)|(?:确定|必然|肯定)[^。；]{0,40}(?:可能|或许|未必|不一定|推测)|(?:连到|连向|指向|连接到)[^。；]{0,40}(?:正文|应|而不是|不是|错)|连线[^。；]{0,20}(?:错|不符|相反)/;
/** 审核自己写明没有错、只是记一下的 */
const FINE = /(?<![不未非])无误|没有(?:问题|错误|出入)|仅(?:作|供)?记录|(?<!不)与正文一致|不算(?:错|问题)/;
export type Hedge = { old: string; next: string; text: string };
/** id 是核对清单里的编号，0 表示说的是整张图；figure 从 0 数，-1 表示没写 */
export type FigureProblem = { id: number; figure: number; text: string; /** 只是漏了限定：补字就行，不退整张图 */ certainty?: true; /** 只是读不通、和同一行说的不是一件事：能改就改，不因此作废 */ mixed?: true };
/** 除了限定还说了别的错，不能只补字 */
const OTHER = /标反|标错|归到|安到|连到|连向|指向|连错|方向|相反|颠倒|数量|漏了?项|编造|没有(?:提到|提及|写|说)/;
/** 说的是把可能写成确定；类别常写错，所以按文字认 */
const CERTAIN = /(?:可能|理论上|或许|未必|不一定|推测)[^。；]{0,40}(?:确定|必然|肯定|一定会)|(?:确定|必然|肯定)[^。；]{0,40}(?:可能|或许|未必|不一定|推测)|(?:漏|丢|缺|省)[^。；]{0,8}(?:限定|可能|理论上)/;
/** wrong：标错对象、意思相反、数量不符、把可能画成确定或连错对象，没写类别的也算。minor：措辞出入，只记下来 */
export function parseFigureCheck(data: any): { wrong: FigureProblem[]; minor: string; /** 补几个字就对的，由代码替换 */ hedges: Hedge[] } {
  if (!Array.isArray(data?.problems)) throw Error('缺少 problems');
  const said = (x: any) => str(typeof x === 'string' ? x : x?.text, 200);
  const whole = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  // 说的就是连错对象、把可能画成确定，却标成 minor 的，按说的内容算
  // 没写是哪一格的 mixed 只记下来
  const severe = (x: any) => (x?.type !== 'minor' && !(x?.type === 'mixed' && !whole(x?.id))) || MISREAD.test(said(x)) || (INVENTED.test(said(x)) && !/图名|标题/.test(said(x)));
  const hedge = (x: any) => x?.type === 'certainty' && str(x.old, 200) && str(x.new, 200) && x.old !== x.new;
  const all = data.problems.slice(0, 8).filter((x: any) => said(x) && !FINE.test(said(x)));
  return {
    wrong: all.filter((x: any) => !hedge(x) && severe(x)).map((x: any) => ({ id: whole(x?.id), figure: whole(x?.figure) - 1, text: said(x), ...(x?.type === 'mixed' ? { mixed: true as const } : x?.type === 'certainty' || (CERTAIN.test(said(x)) && !OTHER.test(said(x))) ? { certainty: true as const } : {}) })),
    minor: all.filter((x: any) => !hedge(x) && !severe(x)).map(said).join('；'),
    hedges: all.filter(hedge).map((x: any) => ({ old: str(x.old, 200), next: str(x.new, 200), text: said(x) })),
  };
}
