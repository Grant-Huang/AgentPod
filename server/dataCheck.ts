/**
 * 工作流里的“数据完备性校核”：用查询记录核对取到的数据够不够用，不调用模型。
 * 只报告看得出来的问题；口径对不对、业务上缺哪张表，这里判断不了。
 */
import { totalRowsNote } from '../src/shared/totalRows.ts';
import type { TableProfile } from '../src/shared/types.ts';
import { DEFAULT_MAX_ROWS, HARD_MAX_ROWS, type SqlExecutionResult } from './excelToSql.ts';

/** 工作流每次查询只把前这么多行交给模型 */
export const DAG_SQL_ROWS = 30;

export interface CheckedQuery {
  sql: string;
  result: SqlExecutionResult;
}

export function checkData(tables: TableProfile[], queries: CheckedQuery[]): { usable: boolean; problems: string[] } {
  const ok = queries.filter((q) => q.result.ok);
  const problems: string[] = [];
  const failed = queries.filter((q) => !q.result.ok);
  if (failed.length) problems.push(`${failed.length} 次查询失败，最后一次原因：${failed[failed.length - 1].result.error}`);

  ok.forEach(({ result }, i) => {
    const name = `第 ${i + 1} 个成功的查询（${result.columns.slice(0, 4).join('、')}）`;
    if (result.rowCount === 0) return void problems.push(`${name}没有返回数据`);
    if (result.rowCount === DEFAULT_MAX_ROWS || result.rowCount === HARD_MAX_ROWS) {
      problems.push(`${name}返回 ${result.rowCount} 行，正好是行数上限，可能没取全`);
    } else if (result.rowCount > DAG_SQL_ROWS) {
      problems.push(`${name}返回 ${result.rowCount} 行，分析只看到前 ${DAG_SQL_ROWS} 行`);
    }
    const empty = result.columns
      .map((column) => ({ column, count: result.rows.filter((r) => r[column] === null || r[column] === '').length }))
      .filter((c) => c.count > 0);
    if (empty.length) problems.push(`${name}有空值：${empty.map((c) => `${c.column} ${c.count}/${result.rowCount} 行`).join('、')}`);
  });

  const queried = (t: TableProfile) => ok.some((q) => q.sql.toLowerCase().includes(t.tableName.toLowerCase()));
  const unused = tables.filter((t) => !queried(t));
  if (unused.length) problems.push(`没有查询到的表：${unused.map((t) => t.tableName).join('、')}`);
  for (const t of tables.filter(queried)) {
    const note = totalRowsNote(t.totalRows);
    if (note) problems.push(`${t.tableName} 有${note}，请核对查询是否已排除`);
  }
  return { usable: ok.some((q) => q.result.rowCount > 0), problems };
}
