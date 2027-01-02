/**
 * 整篇写作里两处由代码做的宽松比对：抄的依据差一两个字仍算数；说有几个、实际列了几个对不上的指出来。
 */
import { normalizeQuote } from './sourceFidelity.ts';

/** 数字、否定和“可能”这类限定一个字都不能差 */
const STRICT = /可能|可以|或许|未必|部分|[\d不没未无非]/g;
/** 其中的限定词 */
const WORDS = /可能|可以|或许|未必|部分/g;
const strict = (s: string): string => (s.match(STRICT) ?? []).join('');

/** x 与 text 里某一段最少差几个字（增、删、改都算一个），以及那一段从哪到哪 */
function closest(x: string, text: string): { off: number; from: number; to: number } {
  // row[i] 是 x 前 i 个字与“以当前位置结尾的某一段”的差距，start[i] 是那一段的起点
  let row = Array.from({ length: x.length + 1 }, (_, i) => i);
  let start = row.map(() => 0);
  let best = { off: x.length, from: 0, to: 0 };
  for (let j = 1; j <= text.length; j++) {
    const next = [0];
    const from = [j];
    for (let i = 1; i <= x.length; i++) {
      const swap = row[i - 1] + (x[i - 1] === text[j - 1] ? 0 : 1);
      const extra = row[i] + 1;
      const less = next[i - 1] + 1;
      const min = Math.min(swap, extra, less);
      next.push(min);
      from.push(min === swap ? start[i - 1] : min === extra ? start[i] : from[i - 1]);
    }
    row = next;
    start = from;
    if (row[x.length] < best.off) best = { off: row[x.length], from: start[x.length], to: j };
  }
  return best;
}

/**
 * 抄的依据与资料里的某一处只差几个字（每 8 个字最多差 1 个），数字、否定和限定一致。all 是已归一化的资料全文。
 * 一字不差的由 proven 判断，这里只补看抄错、抄漏的
 */
export function nearlyQuoted(quote: string, all: string[]): boolean {
  return quote.split(/…+|\.{3,}|[。；;\n]/).map((x) => normalizeQuote(x).slice(0, 80)).filter((x) => x.length >= 12).some((x) => all.some((t) => {
    const hit = closest(x, t);
    // 限定漏在一头时不在对上的那一段里，往两边各多看一个词
    const near = [t.slice(hit.from, hit.to), t.slice(Math.max(0, hit.from - 2), hit.to), t.slice(hit.from, hit.to + 2)];
    return hit.off <= Math.floor(x.length / 8) && near.every((y) => (strict(y).match(WORDS) ?? []).join() === (strict(x).match(WORDS) ?? []).join()) && strict(near[0]) === strict(x);
  }));
}

const DIGITS = '零一二三四五六七八九十';
const NUM = '(\\d{1,2}|[一二两三四五六七八九十])';
const KIND = '(?:大类|种|类|层|项|步|条|个|篇|点)';
const numberOf = (s: string): number => (/\d/.test(s) ? Number(s) : s === '两' ? 2 : DIGITS.indexOf(s));
/** “这三个维度对应着四条主线” */
const MAPS = new RegExp('(?<!第)' + NUM + KIND + '[^，。；！？\\n]{1,16}?(?:一一)?对应(?:着|于|到)?[^。；！？\\n]{0,20}?(?<!第)' + NUM + KIND, 'g');
/** 以“六种做法：”结尾，后面该跟着六项 */
const LEADS = new RegExp('(?:有|分为|分成|包括|以下|下面|如下|这)[^，。；！？\\n]{0,8}?(?<!第)' + NUM + KIND + '[^，。；！？\\n]{0,14}[：:]\\s*$');

/** 说的个数与对应的、列出的对不上；只看写得明白的两种，返回“第几段……” */
export function countSlips(section: { paragraphs: string[]; takeaway: string }): string[] {
  const out: string[] = [];
  const lines = section.paragraphs.flatMap((p, k) => p.split('\n').filter((l) => l.trim()).map((text) => ({ text, k })));
  for (const [i, { text, k }] of lines.entries()) {
    for (const m of text.matchAll(MAPS)) if (numberOf(m[1]) !== numberOf(m[2])) out.push('第 ' + (k + 1) + ' 段「' + m[0] + '」前后个数不同，对应不上');
    const said = LEADS.exec(text)?.[1];
    if (!said) continue;
    const item = /^(?:[-*+]|\d+[.、)])\s*\S/;
    const rest = lines.slice(i + 1).map((x) => x.text);
    const table = /^\s*\|/.test(rest[0] ?? '');
    const end = rest.findIndex((l) => !(table ? /^\s*\|/ : /^(?:[-*+]|\d+[.、)]|\s+\S)/).test(l));
    const block = rest.slice(0, end < 0 ? rest.length : end);
    // 表格去掉表头和分隔行；对象可能写成列，列数对上也算
    const size = table ? block.length - 2 : block.filter((l) => item.test(l)).length;
    const columns = table ? block[0].split('|').length - 3 : 0;
    if (size > 1 && size !== numberOf(said) && columns !== numberOf(said)) out.push('第 ' + (k + 1) + ' 段「' + text.trim().slice(-30) + '」后面列了 ' + size + ' 项，个数对不上');
  }
  return out;
}
