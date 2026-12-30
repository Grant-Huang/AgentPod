/**
 * 定稿前最后查一遍错字和病句。
 *
 * 对照资料核对时也查错字，但那一步要同时查依据、重复和口吻，改写出来的新句子也没有人再看，
 * “反而帮倒忙”这类错字会留在成品里。这里只给正文、不带资料，只换几个字，不重写段落。
 */
import { alike, foreignTerms } from './overlap.ts';

type Section = { paragraphs: string[]; takeaway: string };
/** paragraph 从 1 数，0 是章末结论；chapter 从 0 数 */
export type Typo = { chapter: number; paragraph: number; old: string; next: string };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export const proofRequest = (sections: Section[], chapters: number[]) =>
  '校对下面的成稿，只查文字本身：错别字、多字漏字、词语搭配不当、读不通或前后接不上的句子。不改观点、数字、引文、术语和写法偏好，能读通的一律不动。段落前是编号，[0] 是章末结论。\n' +
  chapters.map((i) => '第 ' + (i + 1) + ' 章\n' + sections[i].paragraphs.map((p, k) => '[' + (k + 1) + '] ' + p).join('\n') + '\n[0] ' + sections[i].takeaway).join('\n\n') +
  '\n\n返回单个 JSON 对象，没有错误就返回空数组，最多 20 处：{"typos":[{"chapter":1,"paragraph":3,"old":"有错的几个字，连同前后几个字逐字照抄，在这一段里只出现一次","new":"改好的同一截文字"}]}。只换必须换的字；文字里要用引号时写「」。';

export function parseProof(data: any, chapters: number[]): Typo[] {
  if (!Array.isArray(data?.typos)) throw Error('缺少 typos');
  return data.typos.slice(0, 20).flatMap((x: any): Typo[] => {
    const [chapter, paragraph, old, next] = [Number(x?.chapter) - 1, Number(x?.paragraph), str(x?.old, 200), str(x?.new, 220)];
    return chapters.includes(chapter) && Number.isInteger(paragraph) && old && next && old !== next ? [{ chapter, paragraph, old, next }] : [];
  });
}

const digits = (s: string) => (s.match(/\d+(?:\.\d+)?%?/g) ?? []).join('|');
/** 落在引号里的是别人的原话，不改 */
const quoted = (text: string, at: number, size: number) => [...text.matchAll(/「[^」]*」|“[^”]*”/g)].some((m) => at < m.index + m[0].length && at + size > m.index);

/** 只收小改动：在那一段里唯一、不动数字和引文、改动不大。返回改了哪些、没改哪些 */
export function applyProof(typos: Typo[], sections: Section[], /** 必讲项等不能改掉的词 */ keep: string[] = []): { done: Typo[]; rejected: Typo[] } {
  const done: Typo[] = [];
  const rejected: Typo[] = [];
  for (const x of typos) {
    const s = sections[x.chapter];
    const text = x.paragraph ? s.paragraphs[x.paragraph - 1] : s.takeaway;
    const at = text?.indexOf(x.old) ?? -1;
    const fine = at >= 0 && text!.indexOf(x.old, at + 1) < 0 && !quoted(text!, at, x.old.length) && digits(x.old) === digits(x.next) &&
      !x.next.includes('\n') && Math.abs(x.next.length - x.old.length) <= 15 && (x.old.length < 10 || alike(x.old, x.next) >= 0.5) &&
      !keep.some((w) => text!.includes(w) && !(text!.slice(0, at) + x.next + text!.slice(at + x.old.length)).includes(w)) &&
      !foreignTerms(x.next).some((w) => !x.old.includes(w));
    if (!fine) { rejected.push(x); continue; }
    const next = text!.slice(0, at) + x.next + text!.slice(at + x.old.length);
    if (x.paragraph) s.paragraphs[x.paragraph - 1] = next; else s.takeaway = next;
    done.push(x);
  }
  return { done, rejected };
}
