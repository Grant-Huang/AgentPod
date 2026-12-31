/** 假模型对两道依据核对的缺省回复：大纲各章依据充分，每句话都引用依据里的第一行原文。不是这两种请求时返回 undefined */
export function groundingReply(text: string): string | undefined {
  // 长资料的反查：缺省没有要补的
  if (text.includes('已经提取的要点：')) return '{"cards":[]}';
  if (text.includes('从头到尾找出下面三类事项')) return '{"settled":[]}';
  if (text.includes('还没有安排到任何一章')) return '{"place":[]}';
  if (text.includes('必讲清单：从头到尾找出')) return '{"lists":[]}';
  if (text.includes('读者验收：')) return '{"gaps":[]}';
  if (text.includes('交付前验收：')) return '{"counts":[],"gaps":[]}';
  if (text.includes('核对图示与正文是否一致')) return figureReply(text);
  if (text.includes('为图示的这几处补上正文依据')) return figureReply(text);
  if (text.includes('检查重拟的结论：')) return '{"ok":true,"problem":""}';
  if (text.includes('下面每句稿件里有一处与资料不符')) return '{"fixes":[]}';
  if (text.includes('核对大纲依据：'))
    return JSON.stringify({ chapters: [...text.matchAll(/^第(\d+)章 .*\n要回答：/gm)].map((m) => ({ n: Number(m[1]), support: 'full' })) });
  if (text.includes('逐句核对下面稿件')) {
    const quote = /^L\d+ (.{8,})$/m.exec(text)?.[1].slice(0, 40) ?? '';
    return JSON.stringify({ sentences: draftSentences(text).map(({ n }) => ({ n, quote, kind: 'fact' })) });
  }
}
/** 图示核对：编号清单里每条都引用正文里最长的一行；extra 换掉其中几条的回答 */
export const figureReply = (text: string, problems: unknown[] = [], extra: (claim: string) => object | undefined = () => undefined): string => {
  const source = text.split('\n正文\n').at(-1)!.split('\n结论：')[0].split(/\n+/).reduce((a, b) => (b.length > a.length ? b : a), '');
  return JSON.stringify({ problems, checks: [...text.split('\n正文\n')[0].matchAll(/^(\d+)\. (图 \d+ .*)$/gm)].map((m) => ({ id: Number(m[1]), source, verdict: 'yes', ...extra(m[2]) })) });
};
/** 逐句核对请求里编了号的句子 */
export const draftSentences = (text: string) =>
  [...text.split('\n待核对的稿件（不是依据）\n')[1].split('\n以下是依据\n')[0].matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
