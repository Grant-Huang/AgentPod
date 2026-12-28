/**
 * 讲述主线：写稿前按提问和通读结果推断受众、中心论点和贯穿案例；交付后可以换一版。
 *
 * 换主线时复用上次的通读、要点和关系，只重写大纲和正文。复用缓存只放内存：
 * 服务重启后换主线仍可用，只是要重新通读。
 */
import { createHash } from 'node:crypto';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { isContinueReply } from './heldMaterials.ts';

export interface Storyline {
  audience: string;
  purpose: string;
  thesis: string;
  /** 贯穿全文的案例或线索，可以没有 */
  thread: string;
  alternatives: { label: string; thesis: string }[];
}

export interface SourceAnalysis {
  gist: string;
  cards: unknown[];
  relations?: string[];
  /** 最终说法清单；缺省表示还没找过 */
  settled?: unknown[];
  /** 是否已带着全文补提过要点 */
  rescanned?: boolean;
  layout?: string;
  readDone: number;
  failedBlocks: number;
}

const SWITCH = /^\s*换主线\s*[:：]\s*/;
/** 换主线请求拼在原提问后面时的分隔行 */
const APPENDED = '\n换主线：';
const MAX_ENTRIES = 8;
const cache = new Map<string, SourceAnalysis>();

const keyOf = (docs: UploadedDocumentContext[]) =>
  createHash('sha256').update(docs.map((d) => d.fullText).join('\u0000')).digest('hex');

export function rememberAnalysis(docs: UploadedDocumentContext[], analysis: SourceAnalysis) {
  const key = keyOf(docs);
  cache.delete(key);
  cache.set(key, structuredClone(analysis));
  // 只留最近几份，避免长时间运行时内存无限增长
  if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
}

export function recallAnalysis(docs: UploadedDocumentContext[]) {
  const found = cache.get(keyOf(docs));
  return found && structuredClone(found);
}

/** 提问里要求换的主线；不是换主线请求时返回空 */
export function requestedStoryline(prompt: string) {
  const at = prompt.lastIndexOf(APPENDED);
  return at < 0 ? '' : prompt.slice(at + APPENDED.length).trim();
}

/**
 * “换主线：……”单独看不出要交付什么，接回历史里最近一次写作提问后再路由。
 * 找不到原提问时原样返回，按普通提问处理。
 */
export function expandStorylineRequest(prompt: string, history: { role: string; content: string }[], delivered?: string) {
  if (!SWITCH.test(prompt)) return prompt;
  // 中间说过“再给我一份 PPT”之类的话时，以定稿对应的提问为准
  if (delivered) return delivered.split(APPENDED)[0] + APPENDED + prompt.replace(SWITCH, '').trim();
  const original = [...history].reverse().find((h) => h.role === 'user' && !SWITCH.test(h.content) && !isContinueReply(h.content) && h.content.trim() !== prompt.trim());
  return original ? original.content.split(APPENDED)[0] + APPENDED + prompt.replace(SWITCH, '').trim() : prompt;
}

const field = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export function parseStoryline(data: any): Storyline {
  const thesis = field(data?.thesis, 200);
  if (!thesis) throw Error('缺少 thesis');
  return {
    audience: field(data.audience, 60) || '未指明',
    purpose: field(data.purpose, 80),
    thesis,
    thread: field(data.thread, 80),
    alternatives: (Array.isArray(data.alternatives) ? data.alternatives : [])
      .map((a: any) => ({ label: field(a?.label, 20), thesis: field(a?.thesis, 120) }))
      .filter((a: { label: string; thesis: string }) => a.label && a.thesis)
      .slice(0, 2),
  };
}

/** 写进大纲和章节请求里的主线说明 */
export function storylineText(s: Storyline) {
  return '讲述主线：受众=' + s.audience + (s.purpose ? '；目的=' + s.purpose : '') + '；中心论点=' + s.thesis +
    (s.thread ? '；贯穿案例=' + s.thread : '') + '\n';
}
