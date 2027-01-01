/** 固定版式共用：事实由代码排版，模型只交建议。 */
import { checkArtifactFacts, type ArtifactSource } from './exec/artifactFacts.ts';

/** 只说明怎么写、不含业务事实的分句。固定版式不承接其他要求，认不出就退回一般写法 */
const WRITING_RULES = [
  /^面向[^，]{2,20}$/, /^生成可下载的(?:DOCX|Word|PPTX?|HTML)(?:格式)?(?:文件|文档)$/i,
  /^(?:只|仅)(?:依据|根据|基于)(?:已给|以上|所给|给定)(?:的)?事实$/, /^建议(?:与|和)事实分开$/,
];
export const isWritingRule = (clause: string) => WRITING_RULES.some(re => re.test(clause));
export const limitsSource = (prompt: string) => /(?:只|仅)(?:依据|根据|基于)/.test(prompt);
export const clausesOf = (prompt: string) => prompt.replace(/[^\S\n]/g, '').split(/[，,。；;！\n]/).filter(Boolean);

/** 取出模型的建议，逐条核对后统一标明“建议” */
export function adviceList(raw: unknown, source: ArtifactSource): string[] {
  const given = (raw as { suggestions?: unknown } | null)?.suggestions;
  const list = (Array.isArray(given) ? given : [given])
    .filter((s): s is string => typeof s === 'string' && !!s.trim())
    .map(s => s.trim().replace(/^(?:(?:[-•]|\d+[.、）)])\s*)+/, ''));
  if (!list.length) throw Error('brief 需要 suggestions（至少一条建议），或改用完整正文');
  // 先核对模型原句：补上“建议”后，状态断言会被当成建议而漏过
  for (const s of list) checkArtifactFacts(source, s, false);
  // 每条都明确标成建议，避免脱离标题后被当成决定；句中已写“建议”的不再重复
  return list.map(s => s.includes('建议') ? s : '建议' + s);
}
