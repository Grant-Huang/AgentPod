/** 生成证据清单：从素材里取出处、时间、检查结果和指纹，不带业务数据原文。格式见 src/shared/evidenceManifest.ts */
import { createHash } from 'node:crypto';
import type { EvidenceItem, EvidenceManifest } from '../../src/shared/evidenceManifest.ts';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { STATED_ABOUT } from './citations.ts';

/** 对象按键名排序，避免来源换了字段顺序就被当成数据变了 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, canonical(v)]));
  return value;
}

export const digestOf = (value: unknown): string =>
  'sha256:' + createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(canonical(value)) ?? '').digest('hex');

/** 各列空值的数量；空值不等于 0，要让看报告的人知道 */
export function emptyColumns(rows: Record<string, unknown>[]): string {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return columns
    .map((column) => ({ column, count: rows.filter((r) => r[column] === null || r[column] === undefined || r[column] === '').length }))
    .filter((c) => c.count > 0)
    .map((c) => `${c.column} ${c.count}/${rows.length} 行`)
    .join('、');
}

/** 任意结构里的空值：记录数组按列计数，单个对象写出字段名 */
export function emptyFields(value: unknown): string[] {
  const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  if (Array.isArray(value)) return value.length && value.every(isRecord) ? [emptyColumns(value)].filter(Boolean) : [];
  if (!isRecord(value)) return [];
  const own = Object.keys(value).filter((k) => value[k] === null || value[k] === '');
  return [...(own.length ? [own.join('、')] : []), ...Object.values(value).flatMap(emptyFields)];
}

function itemOf(d: UploadedDocumentContext): EvidenceItem {
  const base = { id: d.docId, title: d.fileName };
  if (d.web) {
    return { ...base, kind: 'web', url: d.web.url, source: d.web.domain ?? d.web.url, digest: digestOf(d.fullText),
      times: [d.web.publishedDate ? '发布 ' + d.web.publishedDate : '', '读取 ' + d.uploadedAt].filter(Boolean),
      checks: d.web.publishedDate ? [] : ['没有发布时间'] };
  }
  if (d.data) {
    const trace = d.data.trace ?? { source: d.data.about, times: ['读取 ' + d.uploadedAt], checks: [], digest: digestOf(d.fullText) };
    return { ...base, kind: d.data.kind, ...trace, ...(d.data.kind === 'world' && !trace.pack ? { preparedBy: 'client' as const } : {}) };
  }
  if (d.userStated) return { ...base, kind: 'prompt', source: STATED_ABOUT, times: [], checks: [], digest: digestOf(d.fullText) };
  return { ...base, kind: 'attachment', source: '用户上传', times: ['上传 ' + d.uploadedAt], checks: [], digest: digestOf(d.fullText) };
}

export function buildManifest(p: {
  docs: UploadedDocumentContext[];
  /** 用户的写作要求：里面的数字可能写进报告，所以也算一项来源 */
  prompt?: string;
  citing: boolean;
  /** 报告里实际引用的素材，按文末编号排列；还没写完时不传 */
  cited?: UploadedDocumentContext[];
}): EvidenceManifest {
  const items = p.docs.map((d) => {
    const ref = (p.cited?.indexOf(d) ?? -1) + 1;
    return { ...itemOf(d), ...(ref ? { ref } : {}) };
  });
  // 单独列出了提问里说明的情况，就不再笼统记一项
  if (p.prompt && !p.docs.some((d) => d.userStated)) {
    items.push({ id: 'prompt', kind: 'prompt', title: '写作要求里的内容', source: STATED_ABOUT, times: [], checks: [], digest: digestOf(p.prompt) });
  }
  return { items, citing: p.citing, status: p.cited ? 'delivered' : 'drafting' };
}
