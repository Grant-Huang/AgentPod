import type { UploadedDocumentContext } from '../../src/shared/types.ts';

export const resumeReading = /^(?:请)?(?:继续(?:上次|上回|之前的|上次的)?(?:通读|阅读|审阅|读完)|断点续读|接着读|续读)/;
export const readingStatus = /^(?:请)?(?:查看|查询|显示)?(?:上次|当前)?(?:阅读|通读|审阅)(?:进度|记录)[？?。！!]*$/;

export function wantsFullReview(prompt: string) {
  const request = prompt.replace(/^附件[:：].*$/gm, '').replace(/(?:无需|不用|不必|不要|不需要|无需再|别)(?:再)?(?:通读|逐页|逐段|完整阅读|阅读全文|读完)[^，。；,\n]*/g, '');
  return resumeReading.test(request.trim()) || readingStatus.test(request.trim()) || /通读|逐字逐句|逐(?:页|段|字|章|条|份)(?:地)?(?:阅读|审|读|看|核|查|分析|检查)|(?:完整|全部|全面)(?:地)?(?:阅读|审阅|读完|看完)|(?:阅读|读完|看完|审阅|精读|核查|审查)(?:了|一下)?(?:全文|全篇|整份|所有|全部|每一?[页份])|(?:全文|全篇)(?:阅读|审查|精读|核验|读完|看完)|(?:所有|全部|每份).{0,10}(?:读完|看完|完整阅读)|read (?:through )?(?:all|every|the entire|the full)\b/i.test(request);
}

export const batchChars = 12000;
export function readingBudget(docs: UploadedDocumentContext[]) {
  const chars = docs.reduce((n, d) => n + d.fullText.length, 0);
  const batches = docs.reduce((n, d) => n + Math.ceil(d.fullText.length / batchChars), 0);
  return { maxTokens: chars + 4000 * batches + 20000, timeoutMs: (batches + 2) * 90000 };
}
