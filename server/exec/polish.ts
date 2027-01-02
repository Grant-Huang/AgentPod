/**
 * 成稿后的收尾：用词与数量线索、接缝缝合、去水。
 * 模型只提建议，能不能改由这里的代码把关：缝合只动章首章尾各一段，去水只删不加。
 */
import { countEffectiveWords } from '../dagEngine.ts';
import { PROCESS } from './grounding.ts';
import type { OutlineContract } from './outlineContract.ts';
import { normalizeQuote, toNumber } from './sourceFidelity.ts';

type Section = { paragraphs: string[]; takeaway: string };
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** 普通叙述段：不是小标题、列表、表格、引用或代码块 */
const plain = (p: string | undefined): p is string => Boolean(p) && !/^\s*(?:#|>|\||[-*+]\s|\d+[.)、]|`{2,}|~{3,})/.test(p!) && !p!.includes('\n|');
const whole = (s: Section) => [...s.paragraphs, s.takeaway].join('\n');

/** 出现了约定不用的旧称。可能是有意介绍演变，所以只作为线索交给审核判断；括号里注明的别称和英文缩写不算 */
export function termHints(terms: OutlineContract['terms'], sections: Section[]) {
  return (terms ?? []).flatMap(({ use, avoid }) =>
    avoid.split(/[、，,；;/]/).map((x) => x.replace(/[「」“”"]/g, '').trim()).filter((x) => x.length > 1 && !use.includes(x)).flatMap((old) => {
      const at = sections.flatMap((s, i) => (whole(s).replaceAll(use, '').replace(/[（(][^（()）\n]{1,60}[）)]/g, '').includes(old) ? [i + 1] : []));
      return at.length ? ['第 ' + at.join('、') + ' 章出现「' + old + '」，约定用「' + use + '」'] : [];
    })).slice(0, 8);
}

/** 同一事物在不同章的数量不同，例如“十二类痕迹”与“十类痕迹” */
export function numberHints(sections: Section[]) {
  const seen = new Map<string, Map<number, number[]>>();
  sections.forEach((s, i) => {
    for (const m of whole(s).matchAll(/(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*(?:大类|种|类|层|项)([\u4e00-\u9fa5]{2})/g)) {
      const counts = seen.get(m[2]) ?? new Map<number, number[]>();
      const n = toNumber(m[1]);
      counts.set(n, [...new Set([...(counts.get(n) ?? []), i + 1])]);
      seen.set(m[2], counts);
    }
  });
  return [...seen].filter(([, counts]) => counts.size > 1 && new Set([...counts.values()].flat()).size > 1)
    .map(([noun, counts]) => '「' + noun + '」的数量：' + [...counts].map(([n, at]) => '第 ' + at.join('、') + ' 章写 ' + n).join('，')).slice(0, 8);
}

/** 相邻两章的接缝；沿用旧稿的章节和不是叙述段的首尾不动 */
export function seams(sections: Section[], locked: (i: number) => boolean) {
  return sections.slice(1).flatMap((s, k) => {
    const i = k + 1;
    const before = sections[k];
    const ending = !locked(k) && before.paragraphs.length > 1 && plain(before.paragraphs.at(-1)) ? before.paragraphs.at(-1)! : '';
    const opening = !locked(i) && plain(s.paragraphs[0]) ? s.paragraphs[0] : '';
    return ending || opening ? [{ n: i + 1, ending, opening, takeaway: before.takeaway }] : [];
  });
}

const numbers = (s: string) => new Set(s.match(/\d+(?:\.\d+)?/g) ?? []);
/** 限定和转折的说法：缝合不能弄丢，去水不能删 */
const HEDGE = /可能|未必|不一定|不等于|不能|不应|除非|例外|假设|推断|待验证|不代表|但|然而|前提|仅|通常|往往|或许|本文建议/;

/** 采用合格的接缝改写，返回改了几处。篇幅突变、冒出新数字、丢了限定词的不采用 */
export function applySeams(data: any, sections: Section[], found: ReturnType<typeof seams>) {
  const list = Array.isArray(data?.seams) ? data.seams : [];
  let changed = 0;
  const accept = (next: string, old: string, context: string) =>
    Boolean(old && next) && next !== old && plain(next) && !/\n\s*\n/.test(next) &&
    next.length >= old.length * 0.6 && next.length <= old.length * 1.5 + 80 &&
    [...numbers(next)].every((n) => numbers(context).has(n)) && (!HEDGE.test(old) || HEDGE.test(next));
  for (const seam of found) {
    const x = list.find((s: any) => Number(s?.n) === seam.n);
    if (!x) continue;
    const context = seam.ending + seam.opening + seam.takeaway + seam.n + (seam.n - 1);
    const ending = text(x.ending, 2000);
    const opening = text(x.opening, 2000);
    if (accept(ending, seam.ending, context)) {
      const p = sections[seam.n - 2].paragraphs;
      p[p.length - 1] = ending;
      changed++;
    }
    if (accept(opening, seam.opening, context)) {
      sections[seam.n - 1].paragraphs[0] = opening;
      changed++;
    }
  }
  return changed;
}

/**
 * 删掉核对后仍站不住的说法，返回删了几处。叙述段按整句删，列表和表格按整行删；
 * 小标题、表头不删，删空了的小标题一并去掉。删完没有正文时放弃，返回 0。
 */
export function dropClaims(section: Section, claims: string[]): number {
  const keys = claims.map(normalizeQuote).filter((x) => x.length >= 6);
  const hit = (s: string) => {
    const own = normalizeQuote(s);
    // 模型抄来的可能是半句，也可能连着几句
    return own.length >= 6 && keys.some((k) => own.includes(k) || k.includes(own));
  };
  const heading = (l: string) => /^\s*#{1,6}\s/.test(l);
  let removed = 0;
  const paragraphs = section.paragraphs.flatMap((p) => {
    const lines = p.split('\n');
    const kept = lines.flatMap((line, i) => {
      if (!line.trim() || heading(line)) return [line];
      if (/^\s*\|/.test(line)) {
        const head = /^\s*\|[\s:|-]+\|?\s*$/.test(line) || /^\s*\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '');
        if (head || !hit(line)) return [line];
        removed++;
        return [];
      }
      if (/^\s*(?:[-*+]|\d+[.、)])\s/.test(line)) {
        if (!hit(line)) return [line];
        removed++;
        return [];
      }
      // 句号后面的引号、括号归前一句
      const parts = line.match(/[^。！？!?]+(?:[。！？!?]+[”’」』）)]*|$)/g) ?? [line];
      const rest = parts.filter((s) => !hit(s));
      if (rest.length === parts.length) return [line];
      removed += parts.length - rest.length;
      const next = rest.join('').trim();
      // 粗体标记被拆开时整行去掉粗体，避免露出星号
      return next ? [(next.match(/\*\*/g) ?? []).length % 2 ? next.replaceAll('**', '') : next] : [];
    });
    return kept.some((l) => l.trim()) ? [kept.join('\n')] : [];
  });
  const bare = (p: string) => p.split('\n').every((l) => !l.trim() || heading(l));
  const body = paragraphs.filter((p, i) => !bare(p) || (paragraphs[i + 1] !== undefined && !bare(paragraphs[i + 1])));
  const drop = hit(section.takeaway);
  if ((!removed && !drop) || !body.some((p) => !bare(p))) return 0;
  section.paragraphs = body;
  if (drop) section.takeaway = '';
  return removed + (drop ? 1 : 0);
}

/**
 * 按模型点名的原句删除，返回删了几句、多少字。
 * groups 是按篇要求字数时各篇的章节和还能删的字数，避免把某一篇删到下限以下。
 * 只删叙述段里完整的一句；首段、末段、带限定的、引出下文的、被下一句承接的都不删；每章至多删 15%。
 */
export function applyCuts(data: any, sections: Section[], allowance: number, locked: (i: number) => boolean, groups: { chapters: number[]; spare: number }[] = []) {
  const result = { sentences: 0, words: 0, dropped: [] as Dropped[] };
  const left = sections.map((s) => countEffectiveWords(s.paragraphs.join('\n')) * 0.15);
  for (const cut of Array.isArray(data?.cuts) ? data.cuts.slice(0, 60) : []) {
    const i = Number(cut?.n) - 1;
    const sentence = text(cut?.text, 400);
    const section = sections[i];
    if (!section || locked(i) || sentence.length < 6 || !/[。！？]$/.test(sentence) || HEDGE.test(sentence)) continue;
    if ((sentence.match(/\*\*/g) ?? []).length % 2) continue;
    const words = countEffectiveWords(sentence);
    const group = groups.find((g) => g.chapters.includes(i));
    if (words > left[i] || result.words + words > allowance || (group && words > group.spare)) continue;
    const at = section.paragraphs.findIndex((p, k) => k > 0 && k < section.paragraphs.length - 1 && plain(p) && p.includes(sentence));
    if (at < 0) continue;
    const p = section.paragraphs[at];
    const start = p.indexOf(sentence);
    const before = p.slice(0, start);
    const after = p.slice(start + sentence.length);
    if (before.trim() && !/[。！？\n]\s*$/.test(before)) continue;
    // 分项叙述的引出句：删掉后前面说的“三类”就对不上了
    if (/^\s*(?:\*\*)?(?:第\s*[一二三四五六七八九十\d]+\s*(?:[，,：:]|是|大?类|种|个|项|点|步|条)|[一二三四五]是|首先|其次|再次|最后|另一(?:类|种|个|方面))/.test(sentence)) continue;
    if (/^\s*(?:这|因此|所以|它|其|也就是|换句话|换言之|于是|同时|此外|该|此|上述|前者|后者|前提|但|而)/.test(after || section.paragraphs[at + 1])) continue;
    const rest = (before + after).trim();
    if (rest) section.paragraphs[at] = rest;
    else section.paragraphs.splice(at, 1);
    left[i] -= words;
    if (group) group.spare -= words;
    result.sentences++;
    result.dropped.push({ chapter: i, text: sentence, after: before.trim().split(/(?<=[。！？])/).at(-1) || section.paragraphs[at - 1]?.slice(-60) });
    result.words += words;
  }
  return result;
}

/** 从成稿里删掉的一句；chapter 从 0 起 */
export type Dropped = { chapter: number; text: string; /** 被删句的前一句 */ after?: string };
const all = (s: string, pattern: RegExp) => (s.match(pattern) ?? []).sort().join('|');

/** 改写一句能不能采用：长短相近，不冒出新数字、新序号，引文和来源标注不变，限定词还在 */
export function safeRewrite(old: string, next: string, allowed = numbers(old)): boolean {
  if (next.includes('\n') || next.length < old.length * 0.3 || next.length > old.length * 1.5 + 40) return false;
  if ((next.match(/第\s*[一二两三四五六七八九十\d]+/g) ?? []).some((x) => !old.includes(x)) || [...numbers(next)].some((x) => !allowed.has(x))) return false;
  const quoted = /「[^」]*」|“[^”]*”|\[资料\d+\]/g;
  return all(next, quoted) === all(old, quoted) && (!HEDGE.test(old) || HEDGE.test(next));
}

/**
 * 删句或改句之后修补断开的上下文（例如后文还在说“第三种思路”，介绍它的那句已经删了；或改过的句子与下一句矛盾、重复），返回改了几处。
 * 只改动过的章节里的叙述句，只改过句子的章节限于改动处前后一段；冒出新数字、新序号、改动引文或来源标注、丢了限定、把删掉的话写回来的都不采用。
 */
export function applyMends(data: any, sections: Section[], dropped: Dropped[], revised: Dropped[] = []): number {
  let changed = 0;
  for (const edit of Array.isArray(data?.edits) ? data.edits.slice(0, 12) : []) {
    const i = Number(edit?.n) - 1;
    const old = text(edit?.old, 600);
    const next = text(edit?.new, 1000);
    const gone = dropped.filter((x) => x.chapter === i).map((x) => normalizeQuote(x.text)).filter((x) => x.length >= 6);
    const section = sections[i];
    const own = revised.filter((x) => x.chapter === i);
    if (!section || !(gone.length || own.length) || old.length < 6 || next === old || next.includes('\n')) continue;
    if (!next) {
      // 只删确实以指代开头、不带数字的整句，避免借修补删掉正常内容
      if (/^(?:这|该|此|其|上述|前者|后者)/.test(old) && /[。！？]$/.test(old) && !numbers(old).size && dropClaims(section, [old]) === 1) changed++;
      // 与刚改过的那句说的是同一件事
      else if (own.some((x) => x.text !== old && alike(x.text, old)) && dropClaims(section, [old]) === 1) changed++;
      continue;
    }
    const at = section.paragraphs.flatMap((p, k) => (plain(p) && p.includes(old) ? [k] : []));
    // 出现不止一次时分不清该改哪一处
    if (at.length !== 1 || section.paragraphs[at[0]].split(old).length !== 2) continue;
    if (!gone.length && !nearRevised(section.paragraphs, own).has(at[0])) continue;
    const allowed = new Set([old, ...own.map((x) => x.text)].flatMap((x) => [...numbers(x)]));
    if (!safeRewrite(old, next, allowed)) continue;
    if (gone.some((x) => normalizeQuote(next).includes(x))) continue;
    section.paragraphs[at[0]] = section.paragraphs[at[0]].replace(old, () => next);
    changed++;
  }
  return changed;
}

/** 改过的句子所在段及其前后各一段 */
export function nearRevised(paragraphs: string[], revised: { text: string }[]): Set<number> {
  const keys = revised.map((x) => normalizeQuote(x.text)).filter(Boolean);
  return new Set(paragraphs.flatMap((p, k) => (keys.some((x) => normalizeQuote(p).includes(x)) ? [k - 1, k, k + 1] : [])).filter((k) => k >= 0 && k < paragraphs.length));
}
/** 两句用字是否大半相同（按相邻两字比较） */
function alike(a: string, b: string): boolean {
  const pairs = (s: string) => { const t = normalizeQuote(s); return new Set(Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2))); };
  const [x, y] = [pairs(a), pairs(b)];
  return Math.min(x.size, y.size) >= 6 && [...y].filter((v) => x.has(v)).length >= Math.min(x.size, y.size) * 0.6;
}

/** 括号里交代资料情况的写作备注，例如“（原文未标注说话人，据上下文推断）”；不属于成稿 */
const NOTE = /(?:原文|资料|引文|引用|材料|附件|节选)[^（）()]{0,12}(?:未标注|没有标注|没标|未标明|没有标明|未注明)|(?:据|根据|靠|由)上下文推断/;
/** 去掉写作备注，返回处理后的文字和去掉的备注；代码块不动 */
export function stripNotes(s: string): { text: string; notes: string[] } {
  const notes: string[] = [];
  if (/^\s*(?:`{2,}|~{3,})/.test(s)) return { text: s, notes };
  const out = s.replace(/（([^（）]{4,100})）|\(([^()]{4,100})\)/g, (whole, a?: string, b?: string) => {
    if (!NOTE.test(a ?? b ?? '')) return whole;
    notes.push((a ?? b)!.replace(/[。.]$/, ''));
    return '';
  });
  return { text: out, notes };
}

const DANGLING = /怎么|如何|是否|多少|哪[些个种]|什么|谁|^[\s*+-]*(?:关于|对于|至于|虽然|尽管|如果|因为|由于)/;
const SENTENCE = /[^。！？\n]+[。！？]?/g;
/** 含写作过程用语的整句；资料原句里本来就这么说的不算 */
export function processTalk(s: string, sources: string[]): string[] {
  if (/^\s*(?:`{3,}|~{3,})/.test(s)) return [];
  return (s.match(SENTENCE) ?? []).filter((x) => {
    const hit = PROCESS.exec(x)?.[0];
    return hit && !sources.some((t) => t.includes(hit));
  });
}
/** 去掉写作过程用语：它是句子最后一个分句时只去掉这一分句，否则去掉整句。改动直接写回章节，返回被改的句子 */
export function dropProcessTalk(section: Section, sources: string[]): string[] {
  const found: string[] = [];
  const clean = (s: string) => {
    let out = s;
    for (const x of processTalk(s, sources)) {
      const cut = Math.max(x.lastIndexOf('，'), x.lastIndexOf('；'));
      // 剩下的只是疑问或引子时不成句，一起去掉
      const kept = cut >= 6 && !PROCESS.test(x.slice(0, cut)) && !DANGLING.test(x.slice(0, cut)) ? x.slice(0, cut) + '。' : '';
      // 列表项整句去掉时，前面的符号一起去掉
      out = out.replace(x, () => kept);
      found.push(x.trim());
    }
    return out;
  };
  const paragraphs = section.paragraphs.map(clean).filter((x) => x.trim());
  // 全章只剩这些话时不删，留给用户核对
  if (!paragraphs.length) return [];
  section.paragraphs = paragraphs;
  section.takeaway = clean(section.takeaway);
  return found;
}

/** 整理者的口吻：读者看的是内容本身，不关心“资料给出了一张表”。“资料没有写”这类交代缺口的话另行处理，不在这里改 */
const CHAPTER_REF = /第\s*[\d一二三四五六七八九十]+\s*(?:章|讲|节)/g;
const VOICE = /(?:(?:这份|本)?(?:资料|附件|原文|对话|材料)(?:中|里)?|讨论[中里])(?:也|还|则|又)?(?:一直|反复|多次|所)?(?:一?共|总共|只|仅)?(?:有一?[处段句]|有[几多两]处)?(?:直接|明确|专门)?(?:倾向|给出|提到|提供了|指出|写道|写明|说到|列出|列了|记载|强调|认为)|(?:这里|此处|文中)(?:可见|看得到|能看到|列出)的?(?:只有|仅有|只|仅)|资料对(?:这|此)|第\s*[\d一二三四五六七八九十]+\s*(?:章|讲|节)(?:里|中)?(?:已经|已|就|也)*(?:讲过|说过|提到过?|介绍过|讲清)|(?:值得|留待|需要|可以)?另[作做](?:专门)?(?:的)?(?:讨论|展开|介绍)|这里只(?:需要?|要)(?:知道|了解|记住)|(?:这里|此处)(?:不再?|暂不|先不)(?:展开|赘述|细说|详述)|提问者|回答者|以(?:修正|更正|更新)后的(?:口径|说法|版本)为准/;
export const voiced = (s: string): string[] => (/^\s*(?:`{3,}|~{3,}|\|)/.test(s) ? [] : (s.match(SENTENCE) ?? []).filter((x) => VOICE.test(x)).map((x) => x.trim()));
export const voiceRequest = (items: string[]) =>
  '返回单个 JSON 对象 {"edits":[{"n":1,"new":""}]}，每句一项。下面的句子带着整理资料的口吻（“资料给出”“提问者”“以修正后的口径为准”等），请改成直接面向读者讲内容的话：只去掉这层口吻，事实、数字、限定词和引号里的原话一字不改，不添加内容，不变长。' +
  '原句是某人的看法时保留“有一种看法是”这样的说法，不要改成定论。整句只有口吻、没有内容的，new 留空。引用文字用「」，不要用英文双引号。\n' + items.map((x, k) => '[' + (k + 1) + '] ' + x).join('\n');
/** 只收去掉了口吻、没有带进新内容的改法；空字符串表示整句没有内容，可以去掉 */
export function parseVoice(data: any, items: string[]): Map<number, string> {
  if (!Array.isArray(data?.edits)) throw Error('缺少 edits');
  const all = (s: string, re: RegExp) => (s.match(re) ?? []).sort().join();
  const pairs = (s: string) => { const k = normalizeQuote(s); return Array.from({ length: Math.max(0, k.length - 1) }, (_, i) => k.slice(i, i + 2)); };
  const out = new Map<number, string>();
  for (const x of data.edits) {
    const k = Number(x?.n) - 1;
    const old = items[k];
    if (!old || typeof x?.new !== 'string') continue;
    const next = x.new.trim();
    // 带数字或原话的句子不能说成“没有内容”
    if (!next) { if (!/\d|「|“/.test(old.replace(CHAPTER_REF, '')) && normalizeQuote(old).length <= 40) out.set(k, ''); continue; }
    if (next.includes('\n') || VOICE.test(next) || next.length > old.length + 10) continue;
    // “第 6 章已经讲过”里的章号不是事实数字
    if (all(old.replace(CHAPTER_REF, ''), /\d+(?:\.\d+)?|「[^」]*」|“[^”]*”|\[(?:资料|数据)\d+\]/g) !== all(next.replace(CHAPTER_REF, ''), /\d+(?:\.\d+)?|「[^」]*」|“[^”]*”|\[(?:资料|数据)\d+\]/g)) continue;
    if (HEDGE.test(old) && !HEDGE.test(next)) continue;
    // 新写的内容大半要出自原句
    const own = new Set(pairs(old));
    const now = pairs(next);
    if (now.filter((y) => own.has(y)).length < now.length * 0.6) continue;
    out.set(k, next);
  }
  return out;
}

/**
 * 向读者交代章节安排的话：“此处暂不展开”“这是下一部分的内容”“后文会回答”。
 * “上下文”“展开讨论”“分成三个部分”这类真内容不算
 */
export const ARRANGE = new RegExp([
  '(?:暂|先|暂时)不(?:作|做|再)?(?:详细|具体|逐一|逐项)?(?:展开|赘述|细说|详述|讨论)', '不再(?:详细|具体|逐一|逐项)?(?:展开|赘述|细说|详述)', '不[作做](?:详细|进一步)?(?:展开|赘述)',
  '不在(?:此|这里|此处|本[章节篇文讲])[^，。；！？\\n]{0,6}(?:展开|讨论|赘述|细说|详述)', '(?:这里|此处|本[章节篇文讲])不(?:展开|讨论|细说|详述|赘述)', '另行(?:展开|讨论|说明|介绍)', '另[作做](?:专门)?(?:讨论|展开|介绍)',
  '(?:展开|讨论)(?:，)?属于另一个话题', '(?:上|下|前|后)一(?:个)?(?:章|讲|节|部分)', '(?:前|后|下|上)面?(?:几|[二两三四五])(?:章|讲|节|个部分)', '第[一二三四五六七八九十]+(?:章|讲|部分)(?:的)?(?:那个|讲过|讲的|说过|说的|提到|介绍)',
  '本[章节篇文讲](?:的)?[上下前后]半(?:部分|段|篇)?', '给本[章节篇文讲][^，,。；;！？\n]{0,4}定位', '(?:贯穿|统领|串起)了?全[篇文]', '全[篇文]的(?:线索|主线)', '本[章节篇文讲](?:已经)?(?:走过|走完|依次讲)了?', '(?:回顾|总结|小结)(?:一下)?(?:前面|全[篇文]|本[章节篇文讲])(?:的(?:讨论|内容|分析))?',
  '(?:后文|(?<!上)下文|前文|(?<!以)上文)(?:中|里)?(?:会|将|要|再|还|已|已经|所|曾)*(?:讲|说|提|展开|讨论|介绍|谈|述|给出|分析|回答|解释|列)', '用于(?:这[场个次])?(?:讲座|演讲稿?|本讲|课程)(?:的)?(?:说明|讲解|展示)', '(?:把|将)?全[文篇](?:就此|在此)?收束', '(?:在此|此处|这里)(?:先|就|也)?不再?(?:展开|细说|详述|赘述)', '埋下了?伏笔', '属于(?:另一个?|别的|其他)(?:话题|主题)', '(?:此处|这里|在此)(?:就|也)?不再?重复', '前面(?:已经|已|曾经?)(?:分析|讲|说|介绍|讨论|谈|解释)过', '(?:回答|回到|回应)?本[篇文讲](?:的)?(?:标题|主张|核心问题)(?:(?:中|里)?的(?:核心)?问题)?(?:中|里)?了?', '(?:本文|这里|此处)只(?:点出|提一?下|需要?(?:知道|确认|了解|记住))[^，,；;。！？\\n]*',
].join('|'));

/** 句首“上一章讲过，”这类承接语：章节改动后常指错地方，去掉后句子照样完整 */
const BACKREF = /^(\s*(?:[-*+]\s+)?)(?:正如|如|在)?(?:(?:上一|前一|上|前)(?:几)?|第\s*[\d一二三四五六七八九十]+\s*)(?:章|讲|节)(?:的)?(?:末尾|结尾|最后|中|里)?[^，。！？\n]{0,10}(?:讲过|提到|说过|指出|所述|介绍过|讲到|说到)(?:的)?，/;
export const dropBackrefs = (s: string) => s.split('\n').map((l) => l.replace(BACKREF, '$1').replace(/(?<=[。！？])[^。！？\n]+/g, (x) => x.replace(BACKREF, '$1'))).join('\n');

const NUM = '(?:\\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[二两三四五六七八九])';
const KIND = '\\s*(?:大类|种|类|层|项|步|条|个|篇|家|点)';
const EACH = '(?:逐一|逐个|逐篇|逐项|依次|分别)';
const TELL = '(?:说明|介绍|展开|讨论|分析|讲|看|梳理)';
const PROMISE = new RegExp(NUM + KIND + '[^。！？\\n]{0,20}' + EACH + '[^。！？\\n]{0,4}' + TELL + '|' + EACH + '[^。！？\\n]{0,4}' + TELL + '[^。！？\\n]{0,8}' + NUM + KIND +
  '|至少有\\s*' + NUM + KIND + '|共有?\\s*' + NUM + KIND + '[^。！？\\n]{0,8}(?:此处|其中|这里|本章)[^。！？\\n]{0,4}(?:列|讲|介绍|说明)');
/** “建议时长见各讲座末尾”：指向别处，那里却可能没写 */
const POINTER = /见(?:各|每|下|后|前|上|第|本)[^。！？\n]{0,8}(?:末尾|结尾|开头|章|节|讲|文|表)/;
/** “五篇逐一说明”“见各章末尾”这类许诺：后文删改过之后，实际讲到的可能不够数，指向的地方可能没有 */
export const promises = (s: string): string[] => (s.match(SENTENCE) ?? []).filter((x) => PROMISE.test(x) || POINTER.test(x)).map((x) => x.trim());

/** 去掉紧挨着重复的整句，以及隔开重复的长句，返回去掉几句。各章共用 seen 时跨章的也算；代码块、表格和小标题不动 */
export function dropRepeats(section: Section, seen = new Set<string>()): number {
  let last = '';
  let removed = 0;
  const paragraphs = section.paragraphs.map((p) => {
    if (/^\s*(?:`{3,}|~{3,})/.test(p)) { last = ''; return p; }
    return p.split('\n').flatMap((line) => {
      if (/^\s*(?:\||#{1,6}\s)/.test(line)) { last = ''; return [line]; }
      if (!line.trim()) return [line];
      const kept = (line.match(/[^。！？!?]+(?:[。！？!?]+(?:[”’」』）)]|\[(?:资料|数据)\d+\])*|$)/g) ?? [line]).filter((x) => {
        const key = normalizeQuote(x);
        // 短句可能是有意的反复
        // 整句嵌在前面某句里的，也没有新内容
        const same = (key.length >= 8 && key === last) || (key.length >= 12 && seen.has(key)) || (key.length >= 20 && [...seen].some((y) => y.length > key.length && y.includes(key)));
        seen.add(key);
        last = key;
        if (same) removed++;
        return !same;
      }).join('');
      return kept.trim() ? [kept] : [];
    }).join('\n');
  }).filter((p) => p.trim());
  // 整章都是重复时不能删空，否则整份文件交付不了
  if (paragraphs.some((p) => !/^\s*#{1,6}\s[^\n]*$/.test(p))) section.paragraphs = paragraphs;
  else removed = 0;
  // 下一章开头常把上一章的结论原样再说一遍
  for (const x of section.takeaway.match(SENTENCE) ?? []) seen.add(normalizeQuote(x));
  return removed;
}

const HEAD = /^(\s*#{3,6}\s+)(.*)$/;
/** 小标题开头的小节编号。点号后面紧跟数字的是小数或多级编号（“87.79% 是……”“1.2 经过”），不算 */
const NUMBERED = /^(\*{0,2}[（(]?)([一二三四五六七八九十]{1,3}|\d{1,2})([）)]?(?:、|[.．](?!\d))\s*|[）)]\s*)(?=\S)/;
const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const cn = (n: number) => (n <= 10 ? CN[n - 1] : n < 20 ? '十' + CN[n - 11] : CN[Math.floor(n / 10) - 1] + '十' + (n % 10 ? CN[(n % 10) - 1] : ''));
/**
 * 改写按小节整段替换，容易留下近乎相同的两段、连着两个同名小标题、空的小标题，或编号从一跳到三。
 * 这些由代码修，不再请模型；返回改了几处
 */
export function tidyStructure(section: Section): number {
  let changed = 0;
  const pairs = (s: string) => { const k = normalizeQuote(s); return new Set(Array.from({ length: Math.max(0, k.length - 1) }, (_, i) => k.slice(i, i + 2))); };
  // 小标题常和第一段写在一起，比较时只看正文
  const textOf = (p: string) => p.replace(/^\s*#{1,6}\s[^\n]*\n?/, '');
  const plain = (p: string) => !/^\s*(?:`{3,}|~{3,}|\|)/.test(p);
  const seen: Set<string>[] = [];
  const paragraphs = section.paragraphs.filter((p) => {
    if (!plain(textOf(p)) || normalizeQuote(textOf(p)).length < 40) return true;
    const own = pairs(textOf(p));
    const same = seen.some((x) => { const both = [...own].filter((y) => x.has(y)).length; return both / (own.size + x.size - both) >= 0.85; });
    if (same) changed++; else seen.push(own);
    return !same;
  });
  // 逐行处理小标题，保留段落的划分
  const fenced = (p: string) => /^\s*(?:`{3,}|~{3,})/.test(p);
  const rows = paragraphs.flatMap((p, at) => (fenced(p) ? [{ at, text: p, level: 0, name: '' }] : p.split('\n').map((text) => {
    const m = HEAD.exec(text);
    return { at, text, level: m ? m[1].trim().length : 0, name: m ? normalizeQuote(m[2].replace(NUMBERED, '')) : '' };
  })));
  const drop = new Set<number>();
  const last = new Map<number, string>();
  rows.forEach((r, i) => {
    if (!r.level) return;
    for (const k of [...last.keys()]) if (k > r.level) last.delete(k);
    const next = rows.slice(i + 1).find((x) => x.text.trim());
    // 后面没有内容，或紧跟着同级、更高级的标题
    if (!next || (next.level && next.level <= r.level) || last.get(r.level) === r.name) drop.add(i);
    else last.set(r.level, r.name);
  });
  const count = new Map<number, number>();
  const kept = rows.flatMap((r, i) => {
    if (drop.has(i)) { changed++; return []; }
    if (!r.level) return [r];
    for (const k of [...count.keys()]) if (k > r.level) count.delete(k);
    const m = HEAD.exec(r.text)!;
    const mark = NUMBERED.exec(m[2]);
    if (!mark) return [r];
    const n = (count.get(r.level) ?? 0) + 1;
    count.set(r.level, n);
    const want = /\d/.test(mark[2]) ? String(n) : cn(n);
    if (want === mark[2]) return [r];
    changed++;
    return [{ ...r, text: m[1] + mark[1] + want + mark[3] + m[2].slice(mark[0].length) }];
  });
  const out = paragraphs.map((_, at) => kept.filter((r) => r.at === at).map((r) => r.text).join('\n')).filter((p) => p.trim());
  // 不能把一章删空
  if (!changed || !out.some((p) => !/^\s*#{1,6}\s[^\n]*$/.test(p))) return 0;
  section.paragraphs = out;
  return changed;
}

/** 一章的全部文字：各段加结论 */
export const bodyText = (s: Section): string => [...s.paragraphs, s.takeaway].join('\n');

/** 疑点里用「」引用的句子，有没有哪句修改前在稿件里、修改后已经不在 */
export function quotesDropped(doubt: string, before: string, after: string): boolean {
  const [was, now] = [normalizeQuote(before), normalizeQuote(after)];
  return [...doubt.matchAll(/「([^「」]+)」/g)].map((m) => normalizeQuote(m[1]))
    .some((x) => x.length >= 6 && was.includes(x) && !now.includes(x));
}
