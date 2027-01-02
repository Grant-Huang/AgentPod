/**
 * 按章返修：读完整篇稿子后指出哪几章有什么问题，只改这几章，其余原样保留。
 *
 * 意见存进写作断点，服务重启也不会丢。改写、把关和配图都沿用整篇写作的步骤（chapterWriter.ts）。
 */
import { normalizeQuote } from './sourceFidelity.ts';

const CHAPTERS = 'chapters-v1\n';
const MAX_NOTES = 30;

/** 一条意见；章、段都从 1 数 */
export type ReworkNote = { chapter: number; paragraph?: number; type?: string; issue: string; evidence?: string; /** 这部分内容该归哪一章讲，两章一起改 */ moveTo?: number };
export type Rework = { notes: ReworkNote[]; /** 做完的步骤：第几轮.第几篇 */ done: string[]; /** 返修前各章的正文，用来判断改没改、要不要重画图 */ before: Record<string, string> };

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
/** 意见说的是缺了内容：改写稿可以比原稿长得多，改完要查缺的补上没有 */
export const asksMore = (x: ReworkNote) => /缺(?!陷|点)|漏|补[全上充齐]|没有?(?:讲|写|列)[到全出]?|只(?:讲|写|列|剩)|不全/.test((x.type ?? '') + '｜' + x.issue);
/** 意见要求删内容：改写稿可以比原稿短得多 */
export const asksLess = (x: ReworkNote) => /删(?!节)|去掉|拿掉|只保?留|(?:没有?|无|缺乏?)(?:资料|附件|原文)?(?:的)?依据/.test((x.type ?? '') + '｜' + x.issue);
/** 意见点名要去掉的说法，写在“删掉「……」”里；改完还在就不算落实 */
export const banned = (x: ReworkNote): string[] => [...x.issue.matchAll(/(?:删[掉除去]?|去掉|拿掉)[^「“。；;」”]{0,12}((?:[「“][^」”]{4,}[」”][、和与及]?)+)/g)]
  .flatMap((m) => [...m[1].matchAll(/[「“]([^」”]+)[」”]/g)].map((y) => y[1]));
/** 意见点到了这一组：写了组名，或写了至少一半（最少两个）名称 */
export const mentions = (x: ReworkNote, list: { title: string; items: string[] }, more = '') => {
  const said = normalizeQuote([x.issue, x.evidence ?? '', more].join('\n'));
  return said.includes(normalizeQuote(list.title)) || list.items.filter((v) => said.includes(normalizeQuote(v))).length >= Math.max(2, list.items.length / 2);
};
export const contentOf = (s: { paragraphs: string[]; takeaway: string }) => [...s.paragraphs, s.takeaway].join('\n');

/** 要改的章，从 0 数，按先后 */
export const reworkChapters = (notes: ReworkNote[]) => [...new Set(notes.flatMap((x) => [x.chapter - 1, ...(x.moveTo ? [x.moveTo - 1] : [])]))].sort((a, b) => a - b);

/** 核对意见并写进断点；意见不合格或断点不能返修时说明原因 */
export function withRework(draft: string | undefined, raw: unknown): string {
  if (!draft?.startsWith(CHAPTERS)) throw new Error('这个任务没有可以返修的分章稿件');
  const saved = JSON.parse(draft.slice(CHAPTERS.length));
  const count = saved.outline?.length ?? 0;
  if (!saved.whole) throw new Error('按章返修只支持整篇写作（按篇要求字数）的稿件');
  if (!count || saved.sections?.length !== count || saved.sections.some((s: unknown) => !s)) throw new Error('稿件还没写完，请先重试到写完再返修');
  if (saved.redraw?.length) throw new Error('图还没重画完，请先重试到做完再返修');
  if (!Array.isArray(raw) || !raw.length) throw new Error('rework 要是数组，至少写一条意见');
  if (raw.length > MAX_NOTES) throw new Error('一次最多 ' + MAX_NOTES + ' 条意见');
  const notes = raw.map((x: any, i): ReworkNote => {
    const bad = (why: string) => new Error('第 ' + (i + 1) + ' 条意见' + why);
    const chapterOf = (v: unknown, name: string) => {
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > count) throw bad('的 ' + name + ' 要是 1 到 ' + count + ' 的整数');
      return v as number;
    };
    const chapter = chapterOf(x?.chapter, 'chapter');
    const issue = str(x.issue, 600);
    if (!issue) throw bad('缺少 issue');
    const size = saved.sections[chapter - 1].paragraphs.length;
    if (x.paragraph !== undefined && (!Number.isInteger(x.paragraph) || x.paragraph < 1 || x.paragraph > size)) throw bad('的 paragraph 要是 1 到 ' + size + ' 的整数');
    const moveTo = x.moveTo === undefined ? undefined : chapterOf(x.moveTo, 'moveTo');
    if (moveTo === chapter) throw bad('的 moveTo 不能是本章');
    return { chapter, issue, ...(x.paragraph ? { paragraph: x.paragraph } : {}), ...(str(x.type, 40) ? { type: str(x.type, 40) } : {}), ...(str(x.evidence, 400) ? { evidence: str(x.evidence, 400) } : {}), ...(moveTo ? { moveTo } : {}) };
  });
  // 上一次返修没做完就又提了意见：一起做，返修前的样子以最早那次为准
  const old = saved.rework as Rework | undefined;
  const all = [...(old?.notes ?? []), ...notes];
  const targets = reworkChapters(all);
  const rework: Rework = { notes: all, done: [], before: Object.fromEntries(targets.map((i) => [i, old?.before[i] ?? contentOf(saved.sections[i])])) };
  // 换章讲的内容，必讲项跟着走：否则原来那章删不掉，新的那章漏了也查不出
  const outline = saved.outline.map((c: { must?: string[] }) => ({ ...c, must: [...(c.must ?? [])] }));
  for (const x of notes) {
    // 意见说某章缺哪一组，那一组就归这一章讲：派给别章的话，补全之后又会被当成重复
    if (!x.moveTo && !asksMore(x)) continue;
    const to = (x.moveTo ?? x.chapter) - 1;
    const more = x.moveTo && x.paragraph ? saved.sections[x.chapter - 1].paragraphs[x.paragraph - 1] : '';
    for (const list of (saved.inventory ?? []) as { title: string; items: string[] }[]) {
      if (!mentions(x, list, more)) continue;
      outline.forEach((c: { must: string[] }, i: number) => {
        if (i === to || (x.moveTo && i !== x.chapter - 1)) return;
        const own = list.items.filter((v) => c.must.includes(v));
        if (!own.length) return;
        c.must = c.must.filter((v) => !own.includes(v));
        outline[to].must = [...new Set([...outline[to].must, ...own])];
      });
    }
  }
  // 这几章的结论以返修后重新核对的为准
  const unmet = (saved.unmet ?? []).filter((x: { chapter: number }) => !targets.includes(x.chapter));
  return CHAPTERS + JSON.stringify({ ...saved, outline, unmet, reworked: undefined, redraw: undefined, redrawn: undefined, rework });
}

/** 发给第 only 几章所在那一篇的意见 */
export const reworkLines = (notes: ReworkNote[], only: number[]) => notes.filter((x) => only.includes(x.chapter - 1) || (x.moveTo && only.includes(x.moveTo - 1))).map((x) =>
  '第 ' + x.chapter + ' 章' + (x.paragraph ? '（原来第 ' + x.paragraph + ' 段）' : '') + (x.type ? '｜' + x.type : '') + '：' + x.issue +
  (x.moveTo ? '。这部分内容改由第 ' + x.moveTo + ' 章讲：第 ' + x.moveTo + ' 章补全，第 ' + x.chapter + ' 章最多一句带过' : '') + (x.evidence ? '。资料依据：' + x.evidence : ''));

/** 重画哪一章的图；figure 是第几张（从 1 数），不写就重画整章的图；note 是意见 */
export type RedrawNote = { chapter: number; figure?: number; note?: string };
/** 只重画指定的图：正文、章名和其他图都不动。意见存进断点；画好之前旧图留在断点里 */
export function withRedraw(draft: string | undefined, raw: unknown): string {
  if (!draft?.startsWith(CHAPTERS)) throw new Error('这个任务没有可以重画的分章稿件');
  const saved = JSON.parse(draft.slice(CHAPTERS.length));
  const count = saved.outline?.length ?? 0;
  if (!saved.plan?.visual) throw new Error('这份稿件没有要求配图');
  if (!count || saved.sections?.length !== count || saved.sections.some((s: unknown) => !s)) throw new Error('稿件还没写完，请先重试到写完再重画');
  if (saved.rework) throw new Error('返修还没做完，请先重试到做完再重画');
  if (!Array.isArray(raw) || !raw.length) throw new Error('redraw 要是数组，至少写一章');
  const redraw = raw.map((x: any, i): RedrawNote => {
    const bad = (why: string) => new Error('第 ' + (i + 1) + ' 条重画意见' + why);
    if (!Number.isInteger(x?.chapter) || x.chapter < 1 || x.chapter > count) throw bad('的 chapter 要是 1 到 ' + count + ' 的整数');
    const have = saved.sections[x.chapter - 1].figures?.length ?? 0;
    if (x.figure !== undefined && (!Number.isInteger(x.figure) || x.figure < 1 || x.figure > have)) throw bad(have ? '的 figure 要是 1 到 ' + have + ' 的整数' : '不能写 figure：这一章现在没有图');
    return { chapter: x.chapter, ...(x.figure ? { figure: x.figure } : {}), ...(str(x.note, 400) ? { note: str(x.note, 400) } : {}) };
  });
  if (new Set(redraw.map((x) => x.chapter)).size < redraw.length) throw new Error('同一章只写一条；两张都要重画时不写 figure');
  // 上次重画留下的结论作废；正文的结论照旧
  const unmet = (saved.unmet ?? []).filter((x: { chapter: number; text: string }) => !(redraw.some((y) => y.chapter === x.chapter + 1) && /^(?:第 \d+ 张)?图重画后仍不合格/.test(x.text)));
  return CHAPTERS + JSON.stringify({ ...saved, unmet, reworked: undefined, redrawn: undefined, redraw });
}
