/**
 * 已交付的定稿：分章写作完成后留下，供同一会话的后续追问沿用。
 *
 * 追问分四种：只换格式（直接用定稿导出，正文不改）、更正局部（在定稿上直接替换，见 finalEdit.ts）、
 * 修改内容（没动到的章节原样沿用）、其他提到这份文稿的提问（把定稿全文当作资料带上）。判断都由规则完成，拿不准时按普通提问处理。
 */
import { randomUUID } from 'node:crypto';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { loadAttachmentJson, saveAttachment } from '../attachmentStore.ts';
import { stripCitations } from './citations.ts';
import { figureTexts } from '../../src/shared/figureLayout.ts';
import type { PlacedFigure } from './chapterFigure.ts';
import { FILE_FORMAT, formatsIn, type FileFormat } from './documentPlan.ts';
import type { ChatInput } from './runner.ts';
import { correctPrompt, type StatedFacts } from './statedFacts.ts';

export interface FinalDraft {
  id: string;
  title: string;
  chapters: number;
  /** 实际处理的完整提问，修改内容时在它后面接上新要求 */
  prompt: string;
  checkpoint: { docs: UploadedDocumentContext[]; materials?: NonNullable<ChatInput['checkpoint']>['materials']; stated?: StatedFacts; draft: string };
}

/** 会话里最近一次交付、可以沿用的文稿 */
export interface LatestFinal {
  id: string;
  /** 交付它的那次提问 */
  prompt: string;
  /** 为空表示内容已经找不到 */
  final?: FinalDraft;
  /** 其他流程生成的单个 HTML（见 pageEdit.ts）：只支持局部修改 */
  page?: true;
}

const CHAPTERS = 'chapters-v1\n';
const MAX_CACHED = 20;
const cache = new Map<string, FinalDraft>();

/** 任务完成时留下定稿；不是分章写作或章节没写完时返回空。给了 id 就更新原来那份 */
export function saveFinal(input: ChatInput, id: string = randomUUID()): string | undefined {
  const c = input.checkpoint;
  if (!c?.draft?.startsWith(CHAPTERS)) return;
  const saved = JSON.parse(c.draft.slice(CHAPTERS.length));
  if (!saved.plan || !saved.title || !saved.outline?.length || saved.sections?.length !== saved.outline.length) return;
  const final: FinalDraft = { id, title: saved.title, chapters: saved.outline.length, prompt: correctPrompt(cache.get(id)?.prompt ?? input.finalPrompt ?? input.prompt, c.corrected ?? []),
    checkpoint: { docs: c.docs, materials: c.materials, stated: c.stated, draft: c.draft } };
  cache.delete(id);
  cache.set(id, final);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  // 业务系统数据不额外落盘，与任务断点的规则一致
  if (!c.materials?.docs.some((d) => d.data?.kind === 'world')) saveAttachment(id, 'final.json', JSON.stringify(final));
  return id;
}

export const loadFinal = (id: string): FinalDraft | undefined => cache.get(id) ?? loadAttachmentJson<FinalDraft>(id, 'final.json');

/** 定稿全文，作为资料带给后续提问；带上图里的文字，追问“图里为什么这么写”时才答得上来。withReview 再带上当时的审核记录 */
export function finalText(f: FinalDraft, withReview = false): string {
  const d = JSON.parse(f.checkpoint.draft.slice(CHAPTERS.length)) as {
    outline: { heading: string }[]; sections: { paragraphs: string[]; takeaway: string; figures?: PlacedFigure[] }[]; reviewed?: string[]; doubts?: { chapter: number; text: string }[];
  };
  const drawn = (figures: PlacedFigure[] = []) => figures.map((x) => '本章的图：' + figureTexts(x.spec).filter(Boolean).join('；'));
  const record = [...(d.reviewed ?? []).filter((x) => !/^s\d+$/.test(x)), ...(d.doubts ?? []).map((x) => '未确认的疑点：第 ' + (x.chapter + 1) + ' 章' + x.text)];
  return '# ' + f.title + '\n\n' + d.outline.map((c, i) =>
    '## 第 ' + (i + 1) + ' 章 ' + c.heading + '\n\n' + [...d.sections[i].paragraphs, d.sections[i].takeaway && '结论：' + d.sections[i].takeaway, ...drawn(d.sections[i].figures)].filter(Boolean).map((x) => stripCitations(x)).join('\n\n')).join('\n\n') +
    (withReview ? '\n\n## 生成时的审核记录\n\n' + (record.join('\n') || '没有留下审核记录') : '');
}

/** 明确说到上一份文稿 */
const REFERS = /刚才|刚刚|上面|上一?[份版篇]|之前那|定稿|(?:这|那|该)[份篇个]?(?:报告|讲稿|文章|文稿|综述|白皮书)|第\s*[\d一二两三四五六七八九十]+\s*[章讲]|全文|原文稿/;
export const refersToFinal = (prompt: string) => REFERS.test(prompt);

const IN_FINAL = /([^\s，,。；;：:、？?！!“”"「」《》]{0,12})(?:报告|讲稿|文章|文稿)》?\s*(?:里|中(?!心)|内|上(?!报)|的(?!格式|写法|模板)|说|写了|写的|写着|提到|提的|给出|讲|认为|建议|结论|标题|目录|有(?:没有|几|哪|多少)|[，,])/g;
/** “报告”前面只有这些字词时，说的就是手上这一份 */
const PLAIN = /^(?:请|麻烦|帮我|把|将|从|在|按照?|根据|依据|参照|看|对照?|和|与|用|以|照|拿|就|跟|问|想知道|那么?|为什么|为何|怎么|你|您|我们?|写|做|生成|给|出|交付|的|了|下|一下|整个?|份|篇|这|那|该|本)*$/;
/**
 * 问到报告里的内容，没有说“刚才的”。前面带限定词的（“质量报告里”）只有标题里也有这个词才算。
 * 认不出来时模型看不到报告，会编出数字
 */
export const asksInFinal = (prompt: string, title: string) =>
  prompt.length <= 300 && !NEW_WRITING.test(prompt) &&
  [...prompt.matchAll(IN_FINAL)].some(([, before]) => {
    if (PLAIN.test(before)) return true;
    const own = before.replace(/^(?:请|把|将|从|在|按照?|根据|依据|看|对照?|用|以|就)+/, '').replace(/的$/, '');
    return own.length >= 2 && title.includes(own);
  });

/** 只换格式的说法里允许出现的字词；去掉之后还剩别的字，就说明另有要求 */
const EXPORT_WORDS = new RegExp([
  '麻烦', '请', '帮我', '帮忙', '给我', '给', '我', '再', '另外', '额外', '单独', '顺便', '刚才', '刚刚', '上面', '之前', '上一?[份版篇]', '这[份篇个]?', '那[份篇个]?', '该',
  '同一份', '定稿', '报告', '文档', '文稿', '讲稿', '文章', '综述', '白皮书', '内容', '演示',
  '导出', '输出', '生成', '下载', '制作', '转换?[成为]?', '[改换做弄存][成为]?', '整理[成为]', '另存为', '来', '出', '发', '配', '附', '补', '加', '把', '将', '用', '以', '按', '成', '为',
  '各?[一1]?[份个版]', '版本?', '格式', '文件', '数据表', '表格', '工作簿', '也', '都', '还', '同时', '一?下', '需?要', '想', '可以', '能不能', '能否', '能', '吗', '吧', '呢', '的', '了', '谢谢',
  '以?及', '和', '与', '跟', '并', '[\\s、，,。.！!？?；;+/&~～：:]',
].join('|'), 'g');

/** 只要求换成别的格式时，返回要导出的格式；还有其他要求、否定或询问时返回空 */
export function exportFormats(prompt: string): FileFormat[] {
  if (prompt.length > 80) return [];
  const { kinds, rest } = formatsIn(prompt);
  // “把表格导出成 Excel”说的是数据表，不是文稿
  if (!kinds.length || /(?:把|将)[^，,。]{0,6}(?:表格|数据|工作簿)/.test(prompt)) return [];
  return rest.replace(EXPORT_WORDS, '') ? [] : kinds.map((k) => FILE_FORMAT[k]);
}

const PART = '(?:第\\s*[\\d一二两三四五六七八九十]+\\s*(?:章|讲|节)|[一两几]?(?:章|节)|全文|报告|讲稿|文章|文稿|标题|结论|开头|结尾|案例|部分|内容)';
const EDIT = '(?:增加|加上?|补充|补上|新增|插入|删掉|删除|删去|去掉|扩写|展开|缩短|精简|压缩|重写|改写|改成|改为|改得|改短|改长|改一下|修改|调整|合并|拆成)';
/** 要求改动这份文稿的内容。提问、征求意见不算；写了字数的多半只说某一章，不能当作全文字数，也不算 */
export const asksRevision = (prompt: string) =>
  prompt.length <= 300 && !/[?？]|吗\s*[。]?$|怎么|如何|为什么|建议|不要改|别改|\d\s*万?\s*字/.test(prompt) &&
  new RegExp(EDIT + '[^，,。；\\n]{0,12}' + PART + '|' + PART + '[^，,。；\\n]{0,12}' + EDIT).test(prompt);

/** 只是要加一章，没有要求动别的章节：旧章节由代码固定照搬，不交给大纲模型决定 */
export const onlyAddsChapter = (prompt: string) =>
  /(?:增加|新增|加上?|补上?|补充|插入|再写)\s*[一1]?[^，,。；\n]{0,8}章/.test(prompt) &&
  !/删|去掉|精简|缩|扩写|展开|重写|改|合并|拆|调整|更正|修正|替换|换成|不要加|别加|[?？]|[加增补写]\S{0,3}(?:[两二三四五六七八九十几2-9]|\d{2,})\s*章/.test(prompt);

/** 改动篇章结构或整段重写：要走分章写作，不能逐字替换 */
const RESTRUCTURE = /(?:增加|加上?|补充|补上|新增|插入|扩写|展开|缩短|精简|压缩|重写|改写|合并|拆成|改短|改长)[^，,。；\n]{0,12}(?:章|讲|节|全文|结论|开头|结尾|案例|部分|内容|报告|文章)|(?:章|讲|节|全文|结论|开头|结尾)[^，,。；\n]{0,8}(?:扩写|展开|缩短|精简|压缩|重写|改写|合并|拆成|改短|改长)/;
/** 更正、替换一类的说法；“改成、改为”后面要有具体的数字或引号，否则可能是换写法 */
const FIX = /更正|纠正(?!措施|预防|与预防|和预防)|修正(?!系数|值|案|因子)|订正|勘误|改正|改错|替换(?:成|为|掉|一下)|错别字|笔误|写错|(?:说|记)错|口误|(?:改成|改为|换成|统一为|统一成)\s*[^，,。；\n]{0,10}[\d“”"「『]/;
/** 说的是工作桌面、看板或表格，不是文稿 */
const NOT_DOCUMENT = /桌面|看板|组件|工作簿/;
/** 要的是另一份新文稿 */
const NEW_WRITING = /(?:写|做|生成|制作|起草|来)[一两]?[份篇]/;
/** 要求在文稿上更正局部的事实或说法。询问怎么改、写了字数的不算 */
export const asksFix = (prompt: string) =>
  prompt.length <= 600 && FIX.test(prompt) && !RESTRUCTURE.test(prompt) && !NOT_DOCUMENT.test(prompt) && !NEW_WRITING.test(prompt) &&
  !/[?？]|吗\s*[。]?$|怎么|如何|为什么|什么建议|多少|哪[个些里]|不要改|别改|\d\s*万?\s*字/.test(prompt);

/** 说到成品里的图或网页；只在本会话确有定稿时才有意义 */
export const mentionsProduct = (prompt: string) => /图[里中表示片]|你的图|配图|html|网页/i.test(prompt);
/** 追问成品当时是怎么审核的 */
export const asksReview = (prompt: string) => /审核|复审|核对|校对/.test(prompt);
/** 在追问成品本身（图里的内容、当时怎么审核的），而不是要一份新的 */
export const asksAboutProduct = (prompt: string) =>
  (mentionsProduct(prompt) || asksReview(prompt)) && /[?？]|为什么|怎么|哪里|是不是|有没有/.test(prompt) && !NEW_WRITING.test(prompt);

/** 因资料与要求相反而没有改动时，回复以它开头；用户随后确认时据此接上 */
export const HELD_MARK = '这份文稿没有改动';
/** 改完后，别处还有相同的旧数字没有改时，回复里带上它 */
export const LEFT_MARK = '下面这些地方还有相同的旧数字或旧文字，没有改';
const REFUSE = /[?？]|不改|不用改|别改|不要改/;
const INSIST = /仍按|仍然?要?改|还是(?:要|按|改)|坚持|确认(?:修改|要改|改)|按我(?:说|的)/;
const REST = /(?:剩下|其余|其他|这些|那些|这几|那几|都|全部?|一起|一并)[^，,。；\n]{0,8}改/;
/** 看过原文后仍要求修改：不再与资料核对 */
export const confirmsFix = (prompt: string, lastReply: string | undefined) =>
  Boolean(lastReply?.includes(HELD_MARK)) && prompt.length <= 300 && !REFUSE.test(prompt) && INSIST.test(prompt);
/** 提示过还有几处没改之后，要求接着改。用户没有看过冲突的原文，仍要先与资料核对：对话更早处可能有被拦下的修改 */
export const continuesFix = (prompt: string, lastReply: string | undefined) =>
  Boolean(lastReply?.includes(LEFT_MARK)) && prompt.length <= 300 && !REFUSE.test(prompt) && (INSIST.test(prompt) || REST.test(prompt));

/** 紧接着上一份文稿、没有另起话题的格式要求：“再做一份 10 页的 PPT” */
export const continuesFinal = (prompt: string) =>
  prompt.length <= 80 && /^\s*(?:请|帮我|麻烦)*(?:再|另|也|还|换|改|转)/.test(prompt) && formatsIn(prompt).kinds.length > 0 && !/关于|主题|题目|介绍/.test(prompt);

const SMALL_TALK = /^(?:好的?|可以|行|嗯+|收到|明白|知道了|谢谢|多谢|辛苦了?)[，,。.！!~～\s]*(?:谢谢|辛苦了?)?[。.！!~～\s]*$/;
/**
 * 从这次提问往回看，是不是一直在说最近交付的那份文稿：直到交付它的那次提问为止，中间每一句都是改它、换格式、确认或问到它。
 * 只看上一句的话，一次没改成的修改就会让后面的要求都接不上。换过话题的不算
 */
export function followsFinal(delivered: string, asked: string[]): boolean {
  for (const x of asked.map((s) => s.trim()).reverse()) {
    if (x && delivered.trim().endsWith(x.replace(/^换主线\s*[:：]\s*/, ''))) return true;
    if (!(asksFix(x) || asksRevision(x) || exportFormats(x).length || refersToFinal(x) || asksInFinal(x, '') || SMALL_TALK.test(x) || (x.length <= 60 && (INSIST.test(x) || REST.test(x))))) return false;
  }
  return false;
}
