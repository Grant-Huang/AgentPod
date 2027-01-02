/**
 * 图示的正文依据：原句是否真在正文里、有没有丢掉原句里的限定。意思对不对由审核模型判断，见 figureReview.ts。
 */
import { sharedIn } from './overlap.ts';
import { normalizeQuote } from './sourceFidelity.ts';

/** 对照表里正文没有说到的格子统一写成这样 */
export const UNSAID = '正文未说明';

/** 说到“每个”“都”的图名和副标题，要对每一项都成立 */
export const EVERY = /每|(?<!首|大)都|均(?!衡|匀)|各有|全部|所有/;

/** 说得不确定的词 */
export const HEDGED = /(?<!不)可能(?!性)|理论上|或许|有时|往往|通常/;
/**
 * 这一格的原句带着“可能”这类限定，格子却没有。按分句比：限定的是别的分句时不算。
 * 模型抄原句时也会漏掉限定，所以回正文里找那一句
 */
export function lostHedge(cell: string, source: string, paragraphs: string[]): { word: string; clause: string } | undefined {
  if (HEDGED.test(cell) || /多数|未必|不一定|推测|有望|大约/.test(cell)) return undefined;
  for (const clause of paragraphs.flatMap((x) => x.split(/[，。！？；：\n]/))) {
    const word = HEDGED.exec(clause)?.[0];
    if (!word) continue;
    const bare = clause.replace(word, '');
    if (normalizeQuote(bare).length < 4 || !source.split(/…+|[，。！？；：\n]/).some((x) => normalizeQuote(x).length >= 4 && (sharedIn(bare, x) >= 0.75 || sharedIn(clause, x) >= 0.75))) continue;
    if (Math.max(sharedIn(cell, bare), sharedIn(bare, cell)) >= 0.5) return { word, clause };
  }
  return undefined;
}

/** 依据是否真的在正文里。允许标点出入和抄漏个别字；用省略号隔开的几句，每句都要找得到。least 是至少要有一句满几个字：太短的到处都有，证明不了什么 */
export function inChapter(source: string, paragraphs: string[], least = 6): boolean {
  const pieces = source.replace(/^\s*(?:结论|\[\d+\])[：:]?\s*/, '').split(/…+|\.{3,}|\n/).map(normalizeQuote).filter(Boolean);
  const own = paragraphs.map(normalizeQuote);
  return pieces.length > 0 && pieces.some((x) => x.length >= least)
    && pieces.every((x) => own.some((p) => p.includes(x) || (x.length >= 12 && sharedIn(x, p) >= 0.9)));
}

/** 原句拆成一句一条：可以是数组，也可以是用句号或省略号连着写的一串 */
export const quotesOf = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string').flatMap((x) => x.split(/[。！？；\n]|…+|\.{3,}/)).map((x) => x.trim()).filter((x) => normalizeQuote(x));
