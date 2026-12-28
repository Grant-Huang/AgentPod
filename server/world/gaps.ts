/**
 * 缺口记录：用户做分析时碰到"外部世界没有 / 读不到"的数据，记下来，整理后交给运维团队去补。
 *
 * 缺口 = 需求 − 供给。这里只记两类（见 docs/WORLD_GAP_LEDGER.md）：
 *  - supply        供给缺口：能力卡片里根本没有这类数据（或这个业务域没有世界）。
 *  - availability  可用性缺口：卡片里有，但这次读不到（来源不可用、读取失败、读回为空）。
 * "卡片里有、只是模型没找到"是模型的问题，不是世界的缺口，不记。
 *
 * 为什么要证据：让模型凭感觉随手记，会产生大量虚假缺口。所以记录必须有"本轮分析里真的查过"的证据，
 * 证据由 harness 从实际的世界调用里收集，不是模型自己说的：
 *  - supply 要求本轮对该世界成功调用过 world_describe（或调用过 world_list，用于"没有任何世界覆盖该域"）；
 *  - availability 要求本轮对该世界的调用真的失败过，或 observe 真的读回了 0 条。
 *
 * 只写本机文件（.agentpod_gaps.json，已 gitignore），不碰任何外部世界，也不对外发送；
 * 要交给运维团队，必须由人导出（见 routes 的 /export）。
 */
import crypto from 'crypto';
import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from '../jsonFile.ts';

export type GapKind = 'supply' | 'availability';
export type GapStatus = 'open' | 'exported' | 'dismissed';

/** 一次世界调用的结果摘要：只含"调了谁、成没成"，不含读回的任何业务数据。 */
export interface WorldCallEvidence {
  tool: 'world_list' | 'world_describe' | 'world_observe' | 'world_poll' | 'world_query';
  worldId: string;
  outcome: 'ok' | 'empty' | 'error';
  operation?: string;
  /** outcome=error 时的错误码（WORLD_UNAVAILABLE 等） */
  code?: string;
}

export interface GapOccurrence {
  /** 一次分析的 ID：同一次分析里重复记录同一缺口不重复计数 */
  analysisId: string;
  at: string;
  question: string;
  evidence: WorldCallEvidence[];
}

export interface GapRecord {
  id: string;
  /** 预留：登录后换成真实用户。现在恒为 local。 */
  owner: string;
  /** 预留：可见范围。现在只有 owner 自己可见；以后按角色放开。 */
  visibility: 'owner';
  kind: GapKind;
  worldId: string | null;
  /** 记录当时卡片上的业务域 / 来源标签（快照，来源以后换了也能看出当时指的是谁）。 */
  domainLabel: string | null;
  sourceLabel: string | null;
  need: string;
  /** 卡片里最接近的操作 ID（必须真实存在于卡片里，否则丢弃）。 */
  closestOperationId: string | null;
  status: GapStatus;
  /** 被它挡住的分析次数 = 不同 analysisId 的数量。这是运维团队最需要的优先级信号。 */
  blockedCount: number;
  occurrences: GapOccurrence[];
  firstSeenAt: string;
  lastSeenAt: string;
  exportedAt?: string;
}

/** 模型提交的缺口（已经过工具层的基本整理，但还没经过证据检查）。 */
export interface GapSubmission {
  kind: GapKind;
  worldId?: string;
  need: string;
  question: string;
  closestOperationId?: string;
}

/** 记录时需要的上下文：本轮证据 + 卡片事实（由调用方从 registry 取，gaps 自己不碰 registry）。 */
export interface GapContext {
  analysisId: string;
  evidence: readonly WorldCallEvidence[];
  /** 该世界当前卡片的事实；世界不存在时为 undefined */
  world?: {
    worldId: string;
    domainLabel?: string;
    sourceLabel?: string;
    operationIds: ReadonlySet<string>;
  };
  /** 已知的世界 ID（用于拒绝凭空编造的 world_id） */
  knownWorldIds: ReadonlySet<string>;
}

export type RecordResult =
  | { ok: true; gap: GapRecord; created: boolean; countedThisAnalysis: boolean; note?: string }
  | { ok: false; reason: string };

export const MAX_RECORDS = 500;
export const MAX_OCCURRENCES = 20;
/** 同一次分析最多记几条：防止模型把"不确定"全倒进来 */
export const MAX_PER_ANALYSIS = 5;
export const NEED_MAX = 200;
export const QUESTION_MAX = 300;

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
/** 去重用的规范形式：小写、去标点和空白。只处理"措辞几乎一样"的情况，不做语义合并。 */
const normalize = (s: string) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

/** 去重键。availability 且指明了对应操作时按操作合并（同一个操作读不到，就是同一个缺口）。 */
export function dedupKey(kind: GapKind, worldId: string | null, need: string, closestOp: string | null): string {
  const tail = kind === 'availability' && closestOp ? `op:${closestOp}` : `need:${normalize(need)}`;
  return `${kind}|${worldId ?? '-'}|${tail}`;
}

export class GapLedger {
  private records: GapRecord[] = [];
  /** 本进程内每次分析已记的条数（不落盘；进程重启后重新计数没有风险） */
  private perAnalysis = new Map<string, number>();
  private readonly file: string | null;
  private loaded = false;

  constructor(file: string | null) {
    this.file = file;
    try {
      this.ensureLoaded();
    } catch (e) {
      // 不影响启动；之后每次使用都会重试并报错，修好文件后无需重启
      console.warn(`[gaps] ${e instanceof Error ? e.message : '缺口文件读取失败'}`);
    }
  }

  /** 首次使用时读文件；损坏时抛错，既不把它当成“没有缺口”，也不会覆盖原件 */
  private ensureLoaded(): void {
    if (this.loaded) return;
    if (this.file) this.records = readJsonFile(this.file, '数据缺口', isGapFile)?.records ?? [];
    this.loaded = true;
  }

  /** 执行一次修改；落盘失败时撤回内存里的改动，避免界面与文件不一致 */
  private mutate<T>(change: () => T): T {
    this.ensureLoaded();
    const before = structuredClone(this.records);
    try {
      return change();
    } catch (e) {
      this.records = before;
      throw e;
    }
  }

  list(filter?: { status?: GapStatus }): GapRecord[] {
    this.ensureLoaded();
    const rows = filter?.status ? this.records.filter((r) => r.status === filter.status) : this.records;
    // 被挡住的分析次数多的排前面（优先级），次数相同按最近出现
    return [...rows].sort((a, b) => b.blockedCount - a.blockedCount || b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  get(id: string): GapRecord | undefined {
    this.ensureLoaded();
    return this.records.find((r) => r.id === id);
  }

  /**
   * 校验证据并记录。不满足条件返回 ok:false 和原因（原因会回给模型，让它先去查）；
   * 只有本机文件读写失败才抛错。
   */
  record(sub: GapSubmission, ctx: GapContext): RecordResult {
    return this.mutate(() => this.checkAndRecord(sub, ctx));
  }

  private checkAndRecord(sub: GapSubmission, ctx: GapContext): RecordResult {
    const need = collapse(sub.need).slice(0, NEED_MAX);
    const question = collapse(sub.question).slice(0, QUESTION_MAX);
    if (need.length < 4) return { ok: false, reason: 'need 太短：请写清缺的是哪类数据（例如「设备停机原因」）。' };
    if (question.length < 4) return { ok: false, reason: 'question 太短：请写用户这次想回答的问题。' };

    const worldId = sub.worldId?.trim() || null;
    if (worldId && !ctx.knownWorldIds.has(worldId)) {
      return { ok: false, reason: `world_id「${worldId}」不是已连接的世界，请先用 world_list 确认。` };
    }

    // —— 证据检查 ——
    const forWorld = worldId ? ctx.evidence.filter((e) => e.worldId === worldId) : [];
    if (sub.kind === 'supply') {
      if (worldId) {
        const described = forWorld.some((e) => e.tool === 'world_describe' && e.outcome === 'ok');
        if (!described) {
          return { ok: false, reason: `还没有查过「${worldId}」的能力卡片。请先 world_describe 确认它确实没有这类数据，再记录。` };
        }
      } else if (!ctx.evidence.some((e) => e.tool === 'world_list' && e.outcome !== 'error')) {
        return { ok: false, reason: '还没有用 world_list 确认过有哪些世界。请先查，再记录「没有任何世界覆盖这类数据」。' };
      }
    } else {
      if (!worldId) return { ok: false, reason: '可用性缺口必须指明 world_id（是哪个世界读不到）。' };
      // NOT_VISIBLE（查无此物或无权查看，服务端刻意不区分）不是"数据有缺口"的证据：
      // 用户输错工单号、或查别人的工单，都会得到它（docs/WORLD_CARD_V1_2.md §4.5）
      const requested = sub.closestOperationId?.trim();
      const lastQuery = requested && ctx.world?.operationIds.has(requested)
        ? forWorld.filter(e => e.tool === 'world_query' && e.operation === requested).at(-1) : undefined;
      const failed = lastQuery?.outcome === 'empty' || forWorld.some(
        (e) => (e.outcome === 'error' && (!e.operation || !requested || e===lastQuery) && !['NOT_VISIBLE','INVALID_ARGUMENT','ACCESS_DENIED','INVALID_CURSOR','CURSOR_EXPIRED'].includes(e.code ?? '')) || (e.tool === 'world_observe' && e.outcome === 'empty'),
      );
      if (!failed) {
        const onlyNotVisible = forWorld.some((e) => e.outcome === 'error' && e.code === 'NOT_VISIBLE');
        return {
          ok: false,
          reason: onlyNotVisible
            ? `本轮对「${worldId}」只得到「看不见」（NOT_VISIBLE，查无此物或无权查看），这不构成数据缺口的证据。请核对用户给的编号，不要记。`
            : `本轮对「${worldId}」的读取没有失败或为空，不能记为可用性缺口。如果只是没找到，请换个读法再试，不要记。`,
        };
      }
    }

    // 最接近的操作必须真实存在，防止编造；不存在就丢弃并提示，不拒绝整条
    let closest: string | null = sub.closestOperationId?.trim() || null;
    let note: string | undefined;
    if (closest && !(ctx.world?.operationIds.has(closest))) {
      note = `closest_operation_id「${closest}」不在该世界的卡片里，已忽略。`;
      closest = null;
    }

    const key = dedupKey(sub.kind, worldId, need, closest);
    const now = new Date().toISOString();
    const evidence = (worldId ? forWorld : ctx.evidence).slice(-10);
    const existing = this.records.find((r) => dedupKey(r.kind, r.worldId, r.need, r.closestOperationId) === key);

    if (existing) {
      const seenThisAnalysis = existing.occurrences.some((o) => o.analysisId === ctx.analysisId);
      if (!seenThisAnalysis) {
        existing.blockedCount += 1;
        existing.occurrences.push({ analysisId: ctx.analysisId, at: now, question, evidence });
        if (existing.occurrences.length > MAX_OCCURRENCES) existing.occurrences.splice(0, existing.occurrences.length - MAX_OCCURRENCES);
        existing.lastSeenAt = now;
        // 已经交付过、或被忽略的缺口又被挡住了：重新打开，让它重新出现在待办里
        if (existing.status !== 'open') existing.status = 'open';
        this.save();
      }
      return { ok: true, gap: existing, created: false, countedThisAnalysis: !seenThisAnalysis, ...(note ? { note } : {}) };
    }

    if ((this.perAnalysis.get(ctx.analysisId) ?? 0) >= MAX_PER_ANALYSIS) {
      return { ok: false, reason: `这次分析已经记录了 ${MAX_PER_ANALYSIS} 条缺口，不再新增。请把最关键的写进回答里告诉用户。` };
    }

    const gap: GapRecord = {
      id: `gap_${crypto.randomBytes(6).toString('hex')}`,
      owner: 'local',
      visibility: 'owner',
      kind: sub.kind,
      worldId,
      domainLabel: ctx.world?.domainLabel ?? null,
      sourceLabel: ctx.world?.sourceLabel ?? null,
      need,
      closestOperationId: closest,
      status: 'open',
      blockedCount: 1,
      occurrences: [{ analysisId: ctx.analysisId, at: now, question, evidence }],
      firstSeenAt: now,
      lastSeenAt: now,
    };
    this.records.push(gap);
    this.evictIfNeeded();
    this.save();
    this.perAnalysis.set(ctx.analysisId, (this.perAnalysis.get(ctx.analysisId) ?? 0) + 1);
    return { ok: true, gap, created: true, countedThisAnalysis: true, ...(note ? { note } : {}) };
  }

  /** 人来改状态：open / exported / dismissed。 */
  setStatus(id: string, status: GapStatus): GapRecord | undefined {
    return this.mutate(() => {
      const r = this.get(id);
      if (!r) return undefined;
      r.status = status;
      if (status === 'exported') r.exportedAt = new Date().toISOString();
      this.save();
      return r;
    });
  }

  /** 超过上限时先丢最旧的"已忽略/已交付"，再丢最旧的待办；永远不丢刚写入的这一条。 */
  private evictIfNeeded(): void {
    while (this.records.length > MAX_RECORDS) {
      const rank = (r: GapRecord) => (r.status === 'open' ? 1 : 0);
      const victim = [...this.records.slice(0, -1)].sort((a, b) => rank(a) - rank(b) || a.lastSeenAt.localeCompare(b.lastSeenAt))[0];
      this.records = this.records.filter((r) => r !== victim);
    }
  }

  private save(): void {
    if (this.file) writeJsonFile(this.file, '数据缺口', { records: this.records });
  }
}

function isRecord(x: unknown): x is GapRecord {
  const r = x as GapRecord;
  return (
    !!r && typeof r.id === 'string' && (r.kind === 'supply' || r.kind === 'availability') && typeof r.need === 'string' &&
    typeof r.blockedCount === 'number' && Array.isArray(r.occurrences) && ['open', 'exported', 'dismissed'].includes(r.status)
  );
}

/** 有一条读不懂就按损坏处理：悄悄丢掉它，下次保存就永久没了 */
const isGapFile = (raw: unknown): raw is { records: GapRecord[] } =>
  isPlainObject(raw) && Array.isArray(raw.records) && raw.records.every(isRecord);

export const gapsFilePath = (): string => path.resolve(process.cwd(), '.agentpod_gaps.json');

let singleton: GapLedger | null = null;
export const getGapLedger = (): GapLedger => (singleton ??= new GapLedger(gapsFilePath()));
/** 仅测试用：换成指定文件（或内存）的账本。 */
export const setGapLedgerForTests = (l: GapLedger | null): void => {
  singleton = l;
};

/** 导出成给运维团队看的 Markdown：只含"缺什么、被挡了几次、最接近什么、证据"，不含任何业务数据。 */
export function exportMarkdown(rows: readonly GapRecord[], generatedAt = new Date()): string {
  const kindLabel = (k: GapKind) => (k === 'supply' ? '供给缺口（卡片里没有）' : '可用性缺口（有但读不到）');
  const lines: string[] = [
    '# 外部世界数据缺口清单',
    '',
    `生成时间：${generatedAt.toISOString()}`,
    `共 ${rows.length} 项，按「被它挡住的分析次数」从多到少排列。次数越多，补上它的收益越大。`,
    '',
  ];
  rows.forEach((g, i) => {
    lines.push(`## ${i + 1}. ${g.need}`);
    lines.push('');
    lines.push(`- 类型：${kindLabel(g.kind)}`);
    lines.push(`- 被挡住的分析：${g.blockedCount} 次（${g.firstSeenAt.slice(0, 10)} 至 ${g.lastSeenAt.slice(0, 10)}）`);
    if (g.worldId) lines.push(`- 世界：${g.worldId}${g.domainLabel ? `（${g.domainLabel}）` : ''}${g.sourceLabel ? `，来源：${g.sourceLabel}` : ''}`);
    else lines.push('- 世界：没有任何已连接的世界覆盖这类数据');
    if (g.closestOperationId) lines.push(`- 卡片里最接近的操作：${g.closestOperationId}`);
    lines.push('- 用户当时的问题：');
    for (const o of g.occurrences.slice(-3)) lines.push(`  - ${o.question}`);
    const codes = [...new Set(g.occurrences.flatMap((o) => o.evidence.filter((e) => e.outcome !== 'ok').map((e) => `${e.tool}:${e.code ?? e.outcome}`)))];
    if (codes.length) lines.push(`- 读取结果：${codes.join('、')}`);
    lines.push('');
  });
  return lines.join('\n');
}
