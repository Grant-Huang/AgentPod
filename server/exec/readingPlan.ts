import type { UploadedDocumentContext } from '../../src/shared/types.ts';

export const resumeReading = /^(?:请)?(?:继续(?:上次|上回|之前的|上次的)?(?:通读|阅读|审阅|读完)|断点续读|接着读|续读)/;
export const readingStatus = /^(?:请)?(?:查看|查询|显示)?(?:上次|当前)?(?:阅读|通读|审阅)(?:进度|记录)[？?。！!]*$/;

// Only the request determines scope. Filenames frequently contain words like “分析报告”.
export function wantsFullReview(prompt: string) {
  const text = prompt.replace(/^[ \t]*附件[:：][^\n]*?\.(?:docx?|pdf|md|txt|xlsx?|pptx?|html?|csv|rtf|json)(?=\s|[，,。；;]|$)/gim, '').trim();
  if (resumeReading.test(text) || readingStatus.test(text)) return true;
  if (/(?:无需|不用|不必|不要|不需要|别)(?:再)?(?:通读|精读|读完|全文阅读|阅读全部|完整阅读|阅读全文)/.test(text)) return false;
  if (explicitReview(text)) return true;
  const selection = /(?<!不要|不应|不能)(?:只|仅)(?:看|读|提取|检索|摘录|抽样)|(?<!不要|不应|不能)(?:只|仅)(?:分析|总结|根据|针对|依据|用).{0,8}(?:摘录|摘要|部分|片段|章节)|抽样(?:阅读|分析|即可)|节选即可/;
  const location = /第\s*[零一二三四五六七八九十百0-9]+\s*(?:章|节|页|段|条|部分)|(?:前|后)\s*[一二三四五六七八九十0-9]+\s*[页段章]/;
  if (selection.test(text) || (location.test(text) && /(?<!不要|不应|不能)(?:只|仅)(?:分析|总结|比较|审阅|精读|针对|根据|依据)/.test(text))) return false;
  // A local follow-up or emphasis does not narrow a separate whole-document request.
  const clauses = text.split(/[，,。；;！!？?]|并且?|同时|另外|尤其|重点/).filter(Boolean);
  if (/^(?:请)?(?:全文|文内)(?:搜索|检索|查找)/.test(text) && clauses.length === 1) return false;
  const whole = /全文|全篇|整篇|整份|整本|全书|整体|所有章节/.test(text) ||
    clauses.some(c => !location.test(c) && /(?:分析|总结|精读|概括|梳理|审阅|解读|提炼|比较|对比).{0,12}(?:材料|文章|文档|资料|附件|合同|这本书)|(?:生成|撰写|出具|给|做|写).{0,15}报告/.test(c));
  if (location.test(text) && !whole) return false;
  if (!whole && /(?:在哪|哪一页|多少钱|是多少|如何下载|作者是谁|什么时候)[？?。！!]*$/.test(text)) return false;
  // Preserve the dedicated minutes workflow when the deliverable is minutes.
  if (/(?:会议|访谈|会谈|调研|拜访).{0,8}(?:纪要|总结|整理|梳理)|整理.{0,10}会议记录/.test(text)
    && !/分析|精读|报告|总结这份|总结这篇/.test(text)) return false;
  return /分析|总结|精读|概括|归纳|综述|梳理|提炼|解读|核心观点|主要观点|主要内容|读后感|审阅|审查|评估|对比|比较|(?:写|生成|做|出具|输出|整理|形成|制作|撰写|给(?:我)?|导出|准备).{0,35}(?:报告|白皮书|讲稿|演示文稿|ppt|文章)|\b(?:analy[sz]e|summari[sz]e|summary|report|review)\b/i.test(text);
}

function explicitReview(request: string) {
  return /通读|逐字逐句|逐(?:页|段|字|章|条|份)(?:地)?(?:阅读|审|读|看|核|查|分析|检查)|(?:完整|全部|全面)(?:地)?(?:阅读|审阅|读完|看完)|(?:阅读|读完|看完|审阅|精读|核查|审查)(?:了|一下)?(?:全文|全篇|整份|所有|全部|每一?[页份])|(?:全文|全篇)(?:阅读|审查|精读|核验|读完|看完)|(?:所有|全部|每份).{0,10}(?:读完|看完|完整阅读)|read (?:through )?(?:all|every|the entire|the full)\b/i.test(request);
}

export function readingGaps(docs: UploadedDocumentContext[], ids: string[] = []) {
  const warnings = docs.flatMap(d => [
    ...(d.charCount > d.fullText.length || /已截断保留前 \d+ 字符）$/.test(d.fullText) || !d.fullText.trim() ? [d.fileName + ' 正文缺失，请重新上传'] : []),
    ...Array.from(d.fullText.matchAll(/^### (第 \d+ 页)\n（本页无文字）/gm), m => d.fileName + ' ' + m[1] + ' 无文字层'),
  ]);
  if (ids.some(id => !docs.some(d => d.docId === id))) warnings.push('有附件不可用');
  return warnings;
}

export const batchChars = 12000;
export function readingBudget(docs: UploadedDocumentContext[]) {
  const chars = docs.reduce((n, d) => n + d.fullText.length, 0);
  const batches = docs.reduce((n, d) => n + Math.ceil(d.fullText.length / batchChars), 0);
  return { maxTokens: chars + 4000 * batches + 20000, timeoutMs: (batches + 2) * 90000 };
}
