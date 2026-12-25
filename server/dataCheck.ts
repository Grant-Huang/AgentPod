/**
 * 工作流里的“数据完备性校核”：汇总取数时查出的问题，并指出没查到的表，不调用模型。
 * 只报告看得出来的问题；口径对不对、业务上缺哪张表，这里判断不了。
 */
import type { TableProfile, UploadedDocumentContext } from '../src/shared/types.ts';
import { docLabel } from './exec/citations.ts';

/** docs 是带编号的全部材料，附件没有检查结果，会自然跳过 */
export function checkData(tables: TableProfile[], docs: UploadedDocumentContext[], notes: string[]): string[] {
  const sql = docs.filter((d) => d.data?.kind === 'sql').map((d) => (d.data!.trace?.params ?? '').toLowerCase());
  const unused = tables.filter((t) => !sql.some((q) => q.includes(t.tableName.toLowerCase())));
  return [
    ...notes,
    ...docs.flatMap((d, i) => (d.data?.trace?.checks ?? []).map((c) => docLabel(docs, i).split('（')[0] + '：' + c)),
    ...(sql.length && unused.length ? ['没有查询到的表：' + unused.map((t) => t.tableName).join('、')] : []),
  ];
}
