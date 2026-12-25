/**
 * 材料不够时停下问人：缺必需数据，或关键指标的口径没有核对。
 * 用户回复“按现有数据继续写”后接回原提问；只放行已经告诉过用户的问题，出现新问题要再问一次。
 */
/** 推荐追问的文字，也是拼在原提问后面的一行 */
export const CONTINUE = '按现有数据继续写';
const APPENDED = '\n' + CONTINUE;
const AGREES = /^\s*(?:(?:好的?|可以|行|同意)[，,。\s]*)?(?:按现有数据)?继续写?吧?[。！!\s]*$/;

export const continues = (prompt: string) => prompt.includes(APPENDED);
/** 去掉这一行：它只表示同意，不影响写什么、取什么 */
export const withoutContinue = (prompt: string) => prompt.replaceAll(APPENDED, '');
/** 这句话本身就是同意继续，不是一次写作提问 */
export const isContinueReply = (text: string) => AGREES.test(text);

/** 上一条回复正是停下来问的，并且这次表示继续，就接回原提问；否则原样返回 */
export function expandContinue(prompt: string, history: { role: string; content: string }[]): string {
  if (!isContinueReply(prompt)) return prompt;
  const asked = history.filter((h) => h.role === 'assistant').at(-1)?.content ?? '';
  const original = [...history].reverse().find((h) => h.role === 'user' && !isContinueReply(h.content));
  return asked.includes('“' + CONTINUE + '”') && original ? withoutContinue(original.content) + APPENDED : prompt;
}

export const heldMessage = (issues: string[], work: '报告' | '分析' = '报告') =>
  '材料还不够，先停下来请您决定，' + work + '还没有开始写：\n\n' + issues.map((x) => '- ' + x).join('\n') +
  '\n\n如果接受这些限制，回复“' + CONTINUE + '”，' + work + '会写明这些问题。也可以先补数据或核对口径，再重新发送原来的要求。';
