/**
 * 证据包 `evidence_pack@1` 的客户端类型与回包校验。线上格式见 docs/EVIDENCE_PACK.md。
 * 只认协议规定的字段；形状不对按 INVALID_SOURCE_RESPONSE 拒收，不猜。
 */
import { WorldError } from './errors.ts';
import type { WorldTimeContext } from './types.ts';
import { parseTimeContext } from './validate.ts';

export const EVIDENCE_CONTRACT = 'evidence_pack@1';

/** 卡片里的声明；contract 不认识或形状不对时当作不支持，不拒收整张卡片 */
export interface EvidenceSupport {
  maxItems: number;
  maxPageRows: number;
  operations: string[];
}

export interface EvidenceRequestItem {
  key: string;
  operation: string;
  arguments: Record<string, unknown>;
}

export interface EvidenceCheck {
  code: string;
  path?: string;
  count?: number;
  total?: number;
}

export interface EvidenceAlignmentRecord {
  field: string;
  status: string;
  metric?: string;
  definition?: string;
}

/** 可以读取的一条证据 */
export interface PreparedEvidence {
  key: string;
  evidenceId: string;
  usable: 'yes' | 'limited' | 'no';
  asOf?: string;
  timeBase?: string;
  timeContext?: WorldTimeContext;
  collections: { path: string; count: number }[];
  cleaning: { rule: string; path?: string; removed?: number }[];
  mappingVersion?: string;
  unmapped: { field: string; values: string[] }[];
  alignment: EvidenceAlignmentRecord[];
  checks: EvidenceCheck[];
  digest: string;
}

/** 没有取到的一条：只有错误码 */
export interface FailedEvidence {
  key: string;
  code: string;
  /** 本机写的说明；世界服务的 message 不转发 */
  message?: string;
  /** 来源点名的出错参数，未核对 */
  field?: string;
}

export interface EvidencePack {
  packId: string;
  expiresAt: string;
  items: (PreparedEvidence | FailedEvidence)[];
}

export interface EvidencePage {
  digest: string;
  /** 不给 path 时：除列表外的内容 */
  data?: Record<string, unknown>;
  rows?: Record<string, unknown>[];
  total?: number;
  nextOffset?: number | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const bad = (why: string): never => {
  throw new WorldError('INVALID_SOURCE_RESPONSE', `证据包回包不符合协议：${why}`);
};
/** 数组字段：可以省略，给了就必须逐项合格 */
function list<T>(v: unknown, what: string, read: (x: Obj) => T | undefined): T[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return bad(what);
  return v.map((x) => (isObj(x) ? read(x) : undefined) ?? bad(what));
}

export function decodeEvidenceSupport(card: Obj): EvidenceSupport | undefined {
  const e = card.evidence;
  const source = card.source;
  if (!isObj(e) || e.contract !== EVIDENCE_CONTRACT || !Array.isArray(e.operations) || !e.operations.every(isStr)) return undefined;
  if (!isCount(e.max_items) || !e.max_items || !isCount(e.max_page_rows) || !e.max_page_rows) return undefined;
  // 没有实例标识就无法判断数据来自哪个工厂
  if (!isObj(source) || !isStr(source.instance)) return undefined;
  return { maxItems: e.max_items, maxPageRows: e.max_page_rows, operations: e.operations };
}

function decodeItem(x: Obj): PreparedEvidence | FailedEvidence {
  if (!isStr(x.key)) return bad('items.key');
  if (x.evidence_id === undefined) {
    if (x.usable !== 'no' || !isStr(x.code)) return bad('失败项');
    // 错误码会显示给用户，只放行短码
    return { key: x.key, code: /^[A-Z_]{1,40}$/.test(x.code) ? x.code : 'INVALID_SOURCE_RESPONSE', ...(isStr(x.field) ? { field: x.field } : {}) };
  }
  if (!isStr(x.evidence_id) || !isStr(x.digest) || !['yes', 'limited', 'no'].includes(x.usable as string)) return bad('items');
  const mapping = isObj(x.mapping) ? x.mapping : {};
  const checks = list(x.checks, 'checks', (c) => (isStr(c.code) ? {
    code: c.code.slice(0, 40), ...(isStr(c.path) ? { path: c.path } : {}), ...(isCount(c.count) ? { count: c.count } : {}), ...(isCount(c.total) ? { total: c.total } : {}),
  } : undefined));
  return {
    key: x.key, evidenceId: x.evidence_id, digest: x.digest, checks,
    usable: x.usable as PreparedEvidence['usable'],
    ...(isStr(x.as_of) ? { asOf: x.as_of } : {}),
    ...(isStr(x.time_base) ? { timeBase: x.time_base } : {}),
    // 空对象和省略同义：来源没有给时间上下文
    ...(isObj(x.time_context) && Object.keys(x.time_context).length ? { timeContext: parseTimeContext(x.time_context) } : {}),
    collections: list(x.collections, 'collections', (c) => (isStr(c.path) && isCount(c.count) ? { path: c.path, count: c.count } : undefined)),
    cleaning: list(x.cleaning, 'cleaning', (c) => (isStr(c.rule) ? { rule: c.rule, ...(isStr(c.path) ? { path: c.path } : {}), ...(isCount(c.removed) ? { removed: c.removed } : {}) } : undefined)),
    ...(isStr(mapping.version) ? { mappingVersion: mapping.version } : {}),
    unmapped: list(mapping.unmapped, 'mapping.unmapped', (u) => (isStr(u.field) && Array.isArray(u.values) ? { field: u.field, values: u.values.map(String) } : undefined)),
    alignment: list(x.alignment, 'alignment', (a) => (isStr(a.field) && isStr(a.status) ? {
      field: a.field, status: a.status, ...(isStr(a.metric) ? { metric: a.metric } : {}), ...(isStr(a.definition) ? { definition: a.definition } : {}),
    } : undefined)),
  };
}

/** r 是已经通过信封检查的回包；keys 是这次请求的全部名字，少一项或多一项都拒收 */
export function decodePack(r: Obj, keys: string[]): EvidencePack {
  if (!isStr(r.pack_id) || !isStr(r.expires_at) || !Number.isFinite(Date.parse(r.expires_at))) return bad('pack_id 或 expires_at');
  if (!Array.isArray(r.items)) return bad('items');
  const items = list(r.items, 'items', decodeItem);
  if (items.length !== keys.length || keys.some((key) => items.filter((x) => x.key === key).length !== 1)) return bad('items 与请求不对应');
  return { packId: r.pack_id, expiresAt: r.expires_at, items };
}

export function decodePage(r: Obj, req: { evidenceId: string; path?: string; offset?: number; limit?: number }): EvidencePage {
  if (r.evidence_id !== req.evidenceId || !isStr(r.digest)) return bad('evidence_id 或 digest');
  if (req.path === undefined) return isObj(r.data) ? { digest: r.digest, data: r.data } : bad('data');
  const { rows, total, next_offset: next } = r;
  if (r.path !== req.path || !Array.isArray(rows) || !rows.every(isObj) || !isCount(total)) return bad('rows');
  // 下一页必须紧接本页，否则会漏行或死循环；说是末页就必须真的读到了末尾
  const end = (req.offset ?? 0) + rows.length;
  if (rows.length > (req.limit ?? rows.length) || (next === null ? end !== total : next !== end || !rows.length || end >= total)) return bad('next_offset');
  return { digest: r.digest, rows, total, nextOffset: next as number | null };
}
