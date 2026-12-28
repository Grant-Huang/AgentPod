/**
 * 读者验收：依据、字数、清单都合格的稿子仍可能跑题，因为那些检查都不问“读者需要这段吗”。
 * 审核模型扮演没看过附件的目标读者，只看用户原话、受众、每章的读者问题和正文；所引原句由代码核实。
 */
import type { Shortfall } from './acceptance.ts';
import type { ChapterContract } from './outlineContract.ts';
import { normalizeQuote } from './sourceFidelity.ts';

type Item = ChapterContract & { heading: string; focus: string };
type Section = { paragraphs: string[]; takeaway: string };
const KINDS = ['useless', 'unclear', 'unanswered'] as const;
export const isReaderGap = (g: Shortfall) => (KINDS as readonly string[]).includes(g.kind);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * 用户要的本来就是策划方案、会议纪要这类稿子：讨论过程和安排就是内容，不能当成跑题。
 * 只说“方案”不算，“讲讲两种方案”要的是知识。
 */
export const wantsProcess = (prompt: string) =>
  /策划|纪要|议程|排期|复盘|(?:会议|讨论|对话)(?:的)?(?:记录|过程|经过)|(?:活动|讲座|培训|课程|会议|分享会?)(?:的)?(?:安排|计划|方案|设计)/.test(prompt);

/** 本章的读者问题；大纲没写时用本章要回答的问题 */
export const readerAsk = (c: Item) => c.ask || c.focus || c.heading;

export function readerRequest(prompt: string, audience: string, outline: Item[], sections: Section[], process: boolean): string {
  return '读者验收：你就是下面这份稿子的目标读者，没有看过写作用的附件，也没有参加过之前的讨论。从头读到尾，只报三类问题：\n' +
    '1 useless：这段对你没用，它在说稿子或讲座怎么策划、当初怎么讨论，或在评论资料本身，而不是讲内容。' + (process ? '用户要的就是策划或讨论记录，这一类不要报。' : '用户要的本来就是策划方案或会议纪要时不算。') + '\n' +
    '2 unclear：没看过附件就看不懂，例如突然出现没交代过的人、产品、实验，或“这句话”“上述案例”找不到所指。\n' +
    '3 unanswered：读完这一章，仍答不出它的读者问题。text 填章名，need 写明还缺哪方面的回答。\n' +
    '承接前后文的过渡句、对适用范围的说明不算；措辞、文风、详略、事实真假都不报；拿不准的不报。同一段只报最严重的一句，最多 10 条。\n' +
    '返回单个 JSON 对象 {"gaps":[{"chapter":1,"kind":"useless|unclear|unanswered","text":"有问题的原句，逐字复制一句","need":"为什么没用或看不懂，应改成讲什么，一句话"}]}，没有问题 gaps 返回空数组。引用文字用「」，不要用英文双引号。\n\n' +
    '用户的要求：' + prompt.slice(0, 1500) + '\n目标读者：' + (audience || '按用户的要求判断') + '\n\n' +
    outline.map((c, i) => '第' + (i + 1) + '章 ' + c.heading + '\n（读者问题：' + readerAsk(c) + (c.gain ? '；读完能带走：' + c.gain : '') + '）\n' + sections[i].paragraphs.join('\n') + '\n结论：' + sections[i].takeaway).join('\n\n');
}

/** 所引原句要在那一章里找得到；说没回答问题的，引的是章名 */
export function parseReader(data: any, outline: Item[], sections: Section[], process: boolean): Shortfall[] {
  if (!Array.isArray(data?.gaps)) throw Error('缺少 gaps');
  const bodies = sections.map((s) => normalizeQuote(s.paragraphs.join('\n') + '\n' + s.takeaway));
  const out: Shortfall[] = [];
  for (const x of data.gaps.slice(0, 10)) {
    const chapter = Number(x?.chapter) - 1;
    const kind = KINDS.find((k) => k === x?.kind);
    const need = str(x?.need, 200);
    if (!bodies[chapter] || !kind || !need || (process && kind === 'useless')) continue;
    if (kind === 'unanswered') {
      if (!out.some((y) => y.chapter === chapter && y.kind === kind)) out.push({ chapter, kind, text: '', need: '没有回答读者的问题「' + readerAsk(outline[chapter]).slice(0, 80) + '」：' + need, names: [] });
      continue;
    }
    const text = str(x?.text, 300);
    const key = normalizeQuote(text);
    if (key.length < 6 || !bodies[chapter].includes(key)) continue;
    out.push({ chapter, kind, text, need, names: [] });
  }
  return out;
}

/** 不再请求模型时，由代码判断上次的问题还在不在：原句没了就算处理了；没回答问题的，那一章改过才算 */
export const stillThere = (gaps: Shortfall[], sections: Section[], changed: (chapter: number) => boolean) => gaps.filter((g) =>
  g.kind === 'unanswered' ? !changed(g.chapter) : normalizeQuote(sections[g.chapter].paragraphs.join('\n') + '\n' + sections[g.chapter].takeaway).includes(normalizeQuote(g.text)));

const SKIPPED = /^\s*(?:>\s*)?\**\s*舍弃(?:的)?(?:要点)?\s*\**\s*[：:]\s*(.*)$/;
/** 章末“舍弃：”一行是写给系统的，从稿件里取出来；“无”表示没有舍弃 */
export function takeSkipped<T extends Section>(b: T): { section: T; skipped: string } {
  const found: string[] = [];
  const clean = (s: string) => s.split('\n').filter((l) => {
    const m = SKIPPED.exec(l);
    if (m && !/^(?:无|没有)?[。.]?$/.test(m[1].trim())) found.push(m[1].trim().slice(0, 600));
    return !m;
  }).join('\n').trim();
  const paragraphs = b.paragraphs.map((p) => (/^\s*(?:`{2,}|~{3,})/.test(p) ? p : clean(p))).filter((p) => p.trim());
  return { section: { ...b, paragraphs, takeaway: clean(b.takeaway) }, skipped: found.join('；') };
}
