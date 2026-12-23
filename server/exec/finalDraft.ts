/**
 * 已交付的定稿：分章写作完成后留下，供同一会话的后续追问沿用。
 *
 * 追问分三种：只换格式（直接用定稿导出，正文不改）、修改内容（没动到的章节原样沿用）、
 * 其他提到这份文稿的提问（把定稿全文当作资料带上）。判断都由规则完成，拿不准时按普通提问处理。
 */
import { randomUUID } from 'node:crypto';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { loadAttachmentJson, saveAttachment } from '../attachmentStore.ts';
import { stripCitations } from './citations.ts';
import { FILE_FORMAT, formatsIn, type FileFormat } from './documentPlan.ts';
import type { ChatInput } from './runner.ts';

export interface FinalDraft {
  id: string;
  title: string;
  chapters: number;
  /** 实际处理的完整提问，修改内容时在它后面接上新要求 */
  prompt: string;
  checkpoint: { docs: UploadedDocumentContext[]; materials?: NonNullable<ChatInput['checkpoint']>['materials']; draft: string };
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
  const final: FinalDraft = { id, title: saved.title, chapters: saved.outline.length, prompt: cache.get(id)?.prompt ?? input.finalPrompt ?? input.prompt,
    checkpoint: { docs: c.docs, materials: c.materials, draft: c.draft } };
  cache.delete(id);
  cache.set(id, final);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  // 业务系统数据不额外落盘，与任务断点的规则一致
  if (!c.materials?.docs.some((d) => d.data?.kind === 'world')) saveAttachment(id, 'final.json', JSON.stringify(final));
  return id;
}

export const loadFinal = (id: string): FinalDraft | undefined => cache.get(id) ?? loadAttachmentJson<FinalDraft>(id, 'final.json');

/** 定稿全文，作为资料带给后续提问 */
export function finalText(f: FinalDraft): string {
  const d = JSON.parse(f.checkpoint.draft.slice(CHAPTERS.length)) as { outline: { heading: string }[]; sections: { paragraphs: string[]; takeaway: string }[] };
  return '# ' + f.title + '\n\n' + d.outline.map((c, i) =>
    '## 第 ' + (i + 1) + ' 章 ' + c.heading + '\n\n' + [...d.sections[i].paragraphs, d.sections[i].takeaway && '结论：' + d.sections[i].takeaway].filter(Boolean).map((x) => stripCitations(x)).join('\n\n')).join('\n\n');
}

/** 明确说到上一份文稿 */
const REFERS = /刚才|刚刚|上面|上一?[份版篇]|之前那|定稿|(?:这|那|该)[份篇个]?(?:报告|讲稿|文章|文稿|综述|白皮书)|第\s*[\d一二两三四五六七八九十]+\s*[章讲]|全文|原文稿/;
export const refersToFinal = (prompt: string) => REFERS.test(prompt);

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

/** 紧接着上一份文稿、没有另起话题的格式要求：“再做一份 10 页的 PPT” */
export const continuesFinal = (prompt: string) =>
  prompt.length <= 80 && /^\s*(?:请|帮我|麻烦)*(?:再|另|也|还|换|改|转)/.test(prompt) && formatsIn(prompt).kinds.length > 0 && !/关于|主题|题目|介绍/.test(prompt);
