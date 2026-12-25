/**
 * 业务系统证据包的取数与总检查（docs/EVIDENCE_PACK.md §7）：把清单一次取齐，判断每条能不能用、口径有没有核对，
 * 成稿时按编号回查。数据只在内存里经过；怎么规划清单见 dataMaterials.ts，停下问人见 heldMaterials.ts。
 */
import type { EvidenceAlignment, EvidenceTrace } from '../../src/shared/evidenceManifest.ts';
import type { UploadedDocumentContext } from '../../src/shared/types.ts';
import { getWorldRegistry, packResult, WorldError, type EvidenceCheck, type FailedEvidence, type PreparedEvidence, type WorldToolContext } from '../world/index.ts';
import type { QueryRequest } from '../world/types.ts';
import { throwIfAborted } from './abort.ts';
import { unsourcedNumbers } from './sourceFidelity.ts';

/** 取数清单里的一项；key 在整个任务内唯一 */
export interface ListedRead {
  key: string;
  worldId: string;
  operation: string;
  label: string;
  arguments: QueryRequest['arguments'];
}

export interface PackRead {
  listed: ListedRead;
  /** 与 world_query 的结果同形，交给同一套素材整理 */
  result: Record<string, unknown>;
  trace: Pick<EvidenceTrace, 'checks' | 'digest' | 'alignments' | 'mappingVersion'> & { pack: NonNullable<EvidenceTrace['pack']> };
}

export interface ReadFailure {
  listed: ListedRead;
  code: string;
  reason: string;
}

/** 读回来写进素材和 Excel 的行数上限；写作实际看到多少还受篇幅限制 */
const MAX_ROWS = 500;
/** 回查数字时最多读多少行 */
const MAX_RECHECK_ROWS = 5000;

const CODE_TEXT: Record<string, string> = {
  WORLD_UNAVAILABLE: '来源暂时读不到',
  UNSUPPORTED_CAPABILITY: '来源没有提供这项数据',
  ACCESS_DENIED: '没有读取权限，或来源刚刚变更',
  NOT_VISIBLE: '查无此物或无权查看',
  INVALID_ARGUMENT: '查询条件不被接受',
  INVALID_SOURCE_RESPONSE: '来源返回的内容不符合约定',
  EVIDENCE_LIMIT: '数据量超过来源允许的上限',
  EVIDENCE_EXPIRED: '证据在读取前已失效',
};
/** 原样再取一次可能成功的情况；其余要换条件 */
const TRANSIENT = new Set(['WORLD_UNAVAILABLE', 'SNAPSHOT_CHANGED', 'EVIDENCE_EXPIRED']);
export const worthRepeating = (f: ReadFailure) => TRANSIENT.has(f.code);
/** 用户写错编号、模型写错条件，都不是来源的数据缺口 */
export const isSourceGap = (f: ReadFailure) => !['INVALID_ARGUMENT', 'NOT_VISIBLE', 'ACCESS_DENIED'].includes(f.code);

export function checkText(c: EvidenceCheck): string {
  const where = c.path ?? '数据';
  const amount = c.count === undefined ? '部分' : c.total === undefined ? c.count + ' 行' : c.count + '/' + c.total + ' 行';
  switch (c.code) {
    case 'EMPTY_CONFIRMED': return '没有记录，且覆盖完整';
    case 'EMPTY_UNPROVEN': return '没有记录，但不能证明覆盖完整，不能说成“没有发生”';
    case 'TRUNCATED': return '到达读取上限，没有取全';
    case 'PARTIAL_COVERAGE': return '只覆盖了部分范围，' + amount + '没有证据';
    case 'MISSING_VALUES': return where + ' 有空值（' + amount + '）';
    case 'UNMAPPED_VALUES': return where + ' 有取值没有统一映射（' + amount + '），不能与其他来源合并计算';
    case 'SNAPSHOT_CHANGED': return '读取期间来源数据变了，各页不是同一时刻';
    case 'TIME_BASIS_UNKNOWN': return '时间口径不明，不能与其他来源合并计算';
    default: return '来源提示 ' + c.code;
  }
}

/** 还没有任何一条核对记录确认过的字段；同一字段可以对应多个指标，确认过一个就算核对过 */
export function openAlignments(list: EvidenceAlignment[] = []): EvidenceAlignment[] {
  return list.filter((a) => a.status !== 'confirmed' && !list.some((b) => b.field === a.field && b.status === 'confirmed'));
}

const codeOf = (e: unknown) => (e instanceof WorldError ? e.code : 'WORLD_UNAVAILABLE');
const failure = (listed: ListedRead, code: string, message?: string): ReadFailure => ({ listed, code, reason: message ?? CODE_TEXT[code] ?? '来源返回 ' + code });
const isFailed = (x: PreparedEvidence | FailedEvidence): x is FailedEvidence => !('evidenceId' in x);

/** 路径用点号分层，例如 items 或 report.items */
function place(data: Record<string, unknown>, path: string, rows: unknown[]): void {
  const names = path.split('.');
  let at = data;
  for (const name of names.slice(0, -1)) {
    // 回包是外部数据：不顺着原型链写
    if (!Object.hasOwn(at, name) || typeof at[name] !== 'object' || at[name] === null) Object.defineProperty(at, name, { value: {}, enumerable: true, configurable: true, writable: true });
    at = at[name] as Record<string, unknown>;
  }
  Object.defineProperty(at, names.at(-1)!, { value: rows, enumerable: true, configurable: true, writable: true });
}

async function readRows(p: { worldId: string; operation: string; packId: string; evidenceId: string; digest: string; path: string; max: number; signal?: AbortSignal }) {
  const rows: Record<string, unknown>[] = [];
  const pageRows = (await getWorldRegistry().card(p.worldId))?.evidence?.maxPageRows ?? MAX_ROWS;
  let offset: number | null = 0;
  while (offset !== null && rows.length < p.max) {
    throwIfAborted(p.signal);
    const page = await getWorldRegistry().readEvidence(p.worldId, p.operation,
      { packId: p.packId, evidenceId: p.evidenceId, path: p.path, offset, limit: Math.min(pageRows, p.max - rows.length) });
    if (page.digest !== p.digest) throw new WorldError('INVALID_SOURCE_RESPONSE', '证据内容与摘要不一致');
    rows.push(...page.rows!);
    offset = page.nextOffset!;
  }
  return rows;
}

async function readPack(listed: ListedRead, item: PreparedEvidence, packId: string, expiresAt: string, evidence: Parameters<typeof packResult>[0]['evidence'], ctx: WorldToolContext, signal?: AbortSignal): Promise<PackRead> {
  const at = { worldId: listed.worldId, operation: listed.operation, packId, evidenceId: item.evidenceId, digest: item.digest };
  const summary = await getWorldRegistry().readEvidence(at.worldId, at.operation, { packId, evidenceId: item.evidenceId });
  if (summary.digest !== item.digest) throw new WorldError('INVALID_SOURCE_RESPONSE', '证据内容与摘要不一致');
  const data = structuredClone(summary.data!);
  const cut: string[] = [];
  for (const { path, count } of item.collections) {
    const rows = await readRows({ ...at, path, max: MAX_ROWS, signal });
    if (rows.length < count) cut.push(path + ' 共 ' + count + ' 行，只读回前 ' + rows.length + ' 行');
    place(data, path, rows);
  }
  const incomplete = cut.length > 0 || item.checks.some((c) => c.code === 'TRUNCATED');
  return {
    listed,
    result: await packResult({ worldId: listed.worldId, operation: listed.operation, evidence, data, truncated: incomplete, asOf: item.asOf, timeBase: item.timeBase, timeContext: item.timeContext }, ctx),
    trace: {
      pack: { worldId: listed.worldId, operation: listed.operation, packId, evidenceId: item.evidenceId, expiresAt, paths: item.collections.map((x) => x.path) }, digest: item.digest, alignments: item.alignment,
      ...(item.mappingVersion ? { mappingVersion: item.mappingVersion } : {}),
      checks: [...item.checks.map(checkText), ...cut,
        ...item.cleaning.map((x) => '来源已按规则 ' + x.rule + ' 清洗' + (x.removed === undefined ? '' : '，去掉 ' + x.removed + ' 行')),
        ...item.unmapped.map((x) => x.field + ' 未映射的取值：' + x.values.slice(0, 10).join('、'))],
    },
  };
}

/** 每个世界各取一包；一项或一个世界失败不影响其余 */
export async function fetchListed(list: ListedRead[], ctx: WorldToolContext & { refs: NonNullable<WorldToolContext['refs']> }, signal?: AbortSignal): Promise<{ reads: PackRead[]; failures: ReadFailure[] }> {
  const reads: PackRead[] = [];
  const failures: ReadFailure[] = [];
  for (const worldId of new Set(list.map((x) => x.worldId))) {
    throwIfAborted(signal);
    const mine = list.filter((x) => x.worldId === worldId);
    let pack: Awaited<ReturnType<ReturnType<typeof getWorldRegistry>['prepareEvidence']>>;
    try {
      pack = await getWorldRegistry().prepareEvidence(worldId, mine.map(({ key, operation, arguments: args }) => ({ key, operation, arguments: args })), ctx.refs);
    } catch (e) {
      throwIfAborted(signal);
      failures.push(...mine.map((x) => failure(x, codeOf(e))));
      continue;
    }
    for (const item of pack.items) {
      const listed = mine.find((x) => x.key === item.key)!;
      if (isFailed(item)) { failures.push(failure(listed, item.code, item.message)); continue; }
      if (item.usable === 'no') { failures.push(failure(listed, item.checks[0]?.code ?? 'UNUSABLE', item.checks.map(checkText).join('；') || '来源判断这条数据不可用')); continue; }
      try {
        reads.push(await readPack(listed, item, pack.packId, pack.expiresAt, pack.reads.get(item.key)!, ctx, signal));
      } catch (e) {
        throwIfAborted(signal);
        failures.push(failure(listed, codeOf(e)));
      }
    }
  }
  return { reads, failures };
}

/**
 * 成稿后按编号回查：证据还在不在、内容有没有变；素材里找不到的数字，再到完整数据里找一遍。
 * 结果写回素材的出处记录，随证据清单保存。返回仍然没有出处的数字。
 */
export async function recheckEvidence(docs: UploadedDocumentContext[], text: string, prompt: string, signal?: AbortSignal): Promise<{ strange: string[]; lost: number }> {
  let strange = unsourcedNumbers(text, docs, prompt);
  let lost = 0;
  const full: UploadedDocumentContext[] = [];
  for (const d of docs) {
    const trace = d.data?.trace;
    if (!trace?.pack) continue;
    throwIfAborted(signal);
    const { worldId, operation, packId, evidenceId, paths } = trace.pack;
    try {
      const page = await getWorldRegistry().readEvidence(worldId, operation, { packId, evidenceId });
      if (page.digest !== trace.digest) throw new WorldError('INVALID_SOURCE_RESPONSE', '证据内容与摘要不一致');
      const rows = strange.length ? (await Promise.all(paths.map((path) => readRows({ worldId, operation, packId, evidenceId, digest: trace.digest, path, max: MAX_RECHECK_ROWS, signal })))).flat() : [];
      if (rows.length) full.push({ ...d, fullText: JSON.stringify(rows) });
      trace.recheck = 'match';
    } catch {
      throwIfAborted(signal);
      trace.recheck = 'unavailable';
      lost++;
    }
  }
  if (full.length) strange = unsourcedNumbers(text, [...docs, ...full], prompt);
  return { strange, lost };
}
