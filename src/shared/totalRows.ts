/** 表格里疑似合计行的识别与说明。前后端共用，只提示不删数据 */

export interface TotalRow {
  /** Excel 里的行号，便于用户对照原表 */
  rowNumber: number;
  /** 合计字样所在的列与原文 */
  column: string;
  label: string;
}

/** 整格就是合计字样，或以“小计 / 合计 / 总计”结尾的短标签（华东小计）；长句里提到合计的不算 */
const TOTAL = /^(?:.{0,12}(?:小计|合计|总计)|总和|(?:sub|grand)?total)$/i;

export const isTotalLabel = (value: unknown): value is string =>
  typeof value === 'string' && TOTAL.test(value.replace(/[\s:：()（）-]/g, ''));

/** 一句说明，给模型和界面用；没有疑似合计行返回空串 */
export function totalRowsNote(rows: TotalRow[] | undefined): string {
  if (!rows?.length) return '';
  const shown = rows.slice(0, 5).map((r) => `第 ${r.rowNumber} 行 ${r.column}“${r.label}”`).join('、');
  return `疑似合计行 ${rows.length} 行（${shown}${rows.length > 5 ? ' 等' : ''}），汇总时先排除，避免重复计算`;
}
