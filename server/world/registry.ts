import { traceStage } from '../observability.ts';
import { randomUUID } from 'node:crypto';
import type { ReadEvidence } from '../../src/shared/worldEvidence.ts';
/**
 * WorldRegistry：世界注册表 + 统一入口。
 *
 * 所有对世界的访问（Agent 工具、HTTP 接口、DAG 节点）都只走这里，这里统一做：
 *  0. 业务域唯一：同一业务域同一时刻只绑定一个外部来源；已连接的世界里有两个声明同一业务域，两个都拒绝使用。
 *  0b. 策略收窄：AgentPod 只能关掉世界提供的操作，被关的调用不碰后端；不能拓宽、不能改道
 *  0c. 来源变化：来源系统/实例变了，旧游标作废（CURSOR_EXPIRED）；其余变化只提示，等用户确认
 *  1. 世界是否已注册（未注册 → ACCESS_DENIED，不泄露存在性）
 *  2. 能力分档拦截（read_only 世界调 Subscribe → UNSUPPORTED_CAPABILITY，后端调用数为零）
 *  3. 游标绑定：对外游标 = 世界ID + 后端游标，跨世界使用被拒
 *  4. 来源返回结构校验（不符合契约 → INVALID_SOURCE_RESPONSE）
 *  5. 异常规整（一律 WorldError，不透传原始文案，不回退到别的世界）
 *  6. query（v1.2）：按操作 id 收窄；参数逐项按卡片校验；引用型参数只认本会话返回过的值；结果有大小上限，
 *     快照类结果必须带 as_of。以上都在发出请求之前或拿到结果之后立刻检查，被拒绝的调用不碰后端。
 */
import { domainIsExclusive, worldDomainLabel, type WorldStatus } from '../../src/shared/worldDomains.ts';
import type { WorldBackend } from './backend.ts';
import { publicFailureReason, toWorldError, WorldError } from './errors.ts';
import {
  ACCESS_RANK,
  type AccessMode,
  type ObserveRequest,
  type ObserveResult,
  type QueryRequest,
  type QueryResult,
  type SubscribeRequest,
  type SubscribeResult,
  type CardOperation,
  deriveBasicOperations,
  type WorldCapabilities,
  type WorldCard,
} from './types.ts';
import type { EvidencePack, EvidencePage, EvidenceRequestItem, FailedEvidence } from './evidence.ts';
import type { EvidenceReadRequest } from './wire.ts';
import { fingerprintOf, type DisconnectRecord, type SourceFingerprint, type WorldPolicyView } from './policy.ts';
import { parseCapabilities, parseObserveResult, parseQueryResult, parseSubscribeResult } from './validate.ts';
import { recordReferences, rejectedParameter, validateQueryArguments, type ReferenceLedger } from './queryGuard.ts';
import { clearWorldIsolation, MAX_READ_ROWS, noteOrCheckQueryFields, runReadWithBudget } from './callBudget.ts';

/** 能力声明缓存时长：避免每次读取都多一次后端往返。 */
const CAPABILITY_TTL_MS = 60_000;
/** 握手失败的世界隔多久在后台重新探测一次（只影响其他世界的调用；直接读它仍会当场重连） */
const PROBE_RETRY_MS = 10_000;
const MAX_PAGE = 1000;
/** 一次 query 结果的大小上限（JSON 字符数）；超出按 INVALID_SOURCE_RESPONSE 拒收，不静默截断 */
export const QUERY_RESULT_MAX_CHARS = 262_144;

export interface WorldRegistration {
  worldId: string;
  /** 给人看的名字（客户叫法） */
  label: string;
  backend: WorldBackend;
  /** 管理员在配置里声明的业务域；有卡片时以卡片为准，不一致则拒绝使用（见 src/shared/worldDomains.ts） */
  domain?: string;
}

/** 对外（模型 / 前端）可见的世界摘要：不含后端地址、凭据、进程信息。 */
export interface WorldSummary {
  worldId: string;
  label: string;
  accessMode: AccessMode;
  /** 业务域：v1.1 卡片里的，或管理员在配置里声明的；两者都没有时缺失（该世界不参加重复检查） */
  domain?: { id: string; label: string };
  source?: { system: string; label: string; instance?: string };
}

/** 设置页总览里的一个世界。 */
export interface WorldOverview {
  worldId: string;
  label: string;
  status: WorldStatus;
  /** 不可用或业务域冲突时有：给运维看的说明（固定短语，不含连接信息；不给模型，world_list 不带它） */
  reason?: string;
  /** 该世界的业务域及来源（卡片 / 配置）；没有业务域的世界缺失，设置页据此提示仅供诊断 */
  domain?: { id: string; label: string; from: 'card' | 'config' };
  /** 业务域冲突时，声明同一业务域的所有世界 ID（含自己），给设置页指出该下线谁 */
  conflictWorlds?: string[];
  caps?: WorldCapabilities;
  operations: Array<CardOperation & { disabledByPolicy: boolean }>;
  change?: SourceChange;
}

/** 被拒绝使用的世界（如业务域冲突）：reason 是给人看的说明。 */
export interface WorldUnavailable {
  worldId: string;
  label: string;
  unavailable: true;
  reason?: string;
}

/**
 * 对外游标编码：{w: 世界ID, c: 后端游标, e: 来源标识}；客户端视为不透明字符串。
 * e 是"来源纪元"（来源系统 + 实例）：来源换了（如 OpenMES 换成 Carbon），旧游标在新来源上没有意义，必须作废。
 */
const encodeCursor = (worldId: string, c: string, epoch: string): string =>
  Buffer.from(JSON.stringify({ w: worldId, c, e: epoch })).toString('base64url');

/** 先只验证游标属于该世界（不需要碰后端）；纪元在取到能力之后再核对。 */
function decodeCursor(worldId: string, cursor: string): { c: string; e: string } {
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (o && o.w === worldId && typeof o.c === 'string') return { c: o.c, e: typeof o.e === 'string' ? o.e : '' };
  } catch {
    /* 落到下面统一报错 */
  }
  // 格式错误与跨世界使用同一种报错，不暴露区别
  throw new WorldError('ACCESS_DENIED', '游标不属于该世界');
}

/** 游标纪元带时间线、且来源身份就是 identity 时，返回它的时间线版本；否则 undefined。 */
function timelineOfCursor(epoch: string, identity: string): string | undefined {
  try {
    const o = JSON.parse(epoch);
    if (Array.isArray(o) && o.length === 2 && o[0] === identity && typeof o[1] === 'string') return o[1];
  } catch {
    /* 不带时间线的纪元 */
  }
  return undefined;
}

/** 来源变化提示：用户确认前一直存在。 */
export interface SourceChange {
  worldId: string;
  /** 变了哪些项：system / instance / version / mappingVersion / revision */
  changed: Array<keyof SourceFingerprint>;
  from: SourceFingerprint;
  to: SourceFingerprint;
  /** system 或 instance 变了：旧游标已作废，已保存的分析需标明出处 */
  cursorsInvalidated: boolean;
}

/** 一个世界当前生效的操作清单：详细卡片，或由旧字段推出的基础卡片。 */
const operationsOf = (caps: WorldCapabilities): CardOperation[] => caps.card?.operations ?? deriveBasicOperations(caps);

/** 断开的世界在总览里的说明（固定短语）。 */
const DISCONNECTED_REASON = '已断开（可在设置页重新连接）';

/** 连接结果：需要确认时（同业务域已有权威来源）不改任何状态，把要被替换的世界告诉调用方。 */
export type ConnectResult =
  | { ok: true; replaced: Array<{ worldId: string; label: string }> }
  | { ok: false; needsReplace: true; domain: { id: string; label: string }; conflictWorlds: Array<{ worldId: string; label: string }> };

function declarationError(w: WorldRegistration, caps: WorldCapabilities): string | undefined {
  const id = caps.card?.domain.id;
  if (!id && !w.domain) return '未声明业务域，仅供诊断。请在配置中补齐 domain 并刷新，或重新探测后选择业务域。';
  if (id && w.domain && id !== w.domain) return `配置声明的业务域「${w.domain}」与世界卡片声明的「${id}」不一致，请改正配置中的 domain`;
}

/**
 * 真正调用外部世界之前的关口，由调用方按需提供（桌面用它做跨页面限频与共用）。
 * 权限、参数校验在它之前，引用登记和来源核对在它之后，所以共用结果不会绕过任何检查。
 */
export type SourceReadGate = <T>(source: { worldId: string; operation: string; key: string }, call: () => Promise<T>) => Promise<T>;

const directRead: SourceReadGate = (_source, call) => call();

/** 操作名不在卡片里。主循环据此区分“写错名字”和“缺参数没读成” */
export const NO_SUCH_QUERY = '该世界没有这项查询操作';

export class WorldRegistry {
  // 缺少实例时，不能把重启/重新握手前的游标当成当前来源的游标。
  private readonly sessions = new Map<string, string>();
  private readonly timelineVersions = new Map<string, string>();

  private epochOf(worldId: string, caps: WorldCapabilities): string {
    const source = caps.card?.source;
    const identity = source?.instance ? JSON.stringify([source.system, source.instance]) : this.session(worldId);
    const timeline = this.timelineVersions.get(worldId);
    return timeline ? JSON.stringify([identity, timeline]) : identity;
  }

  // 在首次握手前也可测试连接。初次加载能力不会作废同一来源的验证。
  private readonly verificationKeys = new Map<string, string>();
  verificationKey(worldId: string): string {
    if (!this.verificationKeys.has(worldId)) this.verificationKeys.set(worldId, randomUUID());
    return this.verificationKeys.get(worldId)!;
  }

  private session(worldId: string): string {
    if (!this.sessions.has(worldId)) this.sessions.set(worldId, randomUUID());
    return this.sessions.get(worldId)!;
  }

  private trackTimeline(worldId: string, version: string | undefined): boolean {
    if (!version) return false;
    const previous = this.timelineVersions.get(worldId);
    this.timelineVersions.set(worldId, version);
    if (previous === undefined || previous === version) return false;
    this.sessions.delete(worldId);
    this.verificationKeys.delete(worldId);
    return true;
  }

  private evidence(worldId: string, caps: WorldCapabilities, match: (op: CardOperation) => boolean, pageLimit?: number): ReadEvidence {
    const allowed = caps.card?.operations.filter((o) => match(o) && o.status !== 'not_connected' && !this.policy?.disabledOps(worldId).has(o.id));
    return {
      scope: allowed?.length === 1 ? allowed[0].scope ?? null : null,
      sourceFingerprint: caps.card ? fingerprintOf(caps.card.source, caps.card.cardRevision) : null,
      sourceChanged: this.changes.has(worldId),
      readSession: this.session(worldId),
      ...(pageLimit !== undefined ? { pageLimit } : {}),
    };
  }

  private assertCurrent(worldId: string, caps: WorldCapabilities, session: string): void {
    this.get(worldId);
    if (this.capCache.get(worldId)?.caps !== caps || this.sessions.get(worldId) !== session) {
      throw new WorldError('ACCESS_DENIED', '来源或权限已变更，请重新读取');
    }
  }

  private readonly worlds = new Map<string, WorldRegistration>();
  private readonly capCache = new Map<string, { at: number; caps: WorldCapabilities }>();
  private readonly pendingCapabilities = new Map<string, Promise<WorldCapabilities>>();
  /** 最近一次握手失败的世界：其他世界的调用直接沿用这个结果，不再陪着等超时 */
  private readonly probeFailures = new Map<string, { at: number; error: Error }>();
  /** 业务域 → 占用它的已连接世界；大于 1 即冲突。离线的世界仍然占用，只有断开才释放（设计宪章第 7 条） */
  private readonly domainClaims = new Map<string, Set<string>>();
  /** 配置声明的业务域与卡片不一致的世界 → 给运维看的说明；这样的世界被拒绝使用 */
  private readonly domainMismatch = new Map<string, string>();
  /** 尚未被用户确认的来源变化 */
  private readonly changes = new Map<string, SourceChange>();
  private readonly policy?: WorldPolicyView;

  constructor(policy?: WorldPolicyView) {
    this.policy = policy;
  }

  register(reg: WorldRegistration): void {
    if (!reg.worldId) throw new WorldError('INVALID_ARGUMENT', 'worldId 不能为空');
    if (this.worlds.has(reg.worldId)) throw new WorldError('INVALID_ARGUMENT', `世界「${reg.worldId}」已注册`);
    this.worlds.set(reg.worldId, reg);
    this.holdDomain(reg);
  }

  /** 还没读到卡片时，按配置或上次的卡片占住业务域：来源离线也不让同域的另一个自动顶上。 */
  private holdDomain(w: WorldRegistration): void {
    const id = w.domain ?? this.policy?.knownDomain(w.worldId);
    if (id && !this.isDisconnected(w.worldId)) this.claimDomain(w.worldId, id);
  }

  private claimDomain(worldId: string, id: string): void {
    if (!domainIsExclusive(id)) return;
    const set = this.domainClaims.get(id) ?? new Set<string>();
    set.add(worldId);
    this.domainClaims.set(id, set);
  }

  /** 已注册世界数量（含已断开的） */
  size(): number {
    return this.worlds.size;
  }

  /** 已连接（没被断开）的世界数量：用于判断是否向模型暴露 world 工具；全部断开等于没有世界。 */
  activeSize(): number {
    let n = 0;
    for (const id of this.worlds.keys()) if (!this.isDisconnected(id)) n += 1;
    return n;
  }

  /** 管理员是否断开了这个世界（记在策略文件里）。 */
  isDisconnected(worldId: string): boolean {
    return Boolean(this.policy?.disconnected(worldId));
  }

  /**
   * 先把所有世界的能力都取一遍：业务域冲突要在任何一个世界被使用之前就暴露出来。
   * 各世界并行探测，总耗时取决于最慢的一个，而不是逐个相加。
   * @param target 只为读这一个世界而探测时传入：其他世界若刚握手失败，沿用失败结果并在后台重试，
   *   不让坏世界拖慢健康世界。离线的世界仍占着业务域，所以冲突检查不受影响。
   *   不传（列表、总览、切换来源）则全部当场探测，保证看到的是最新状态。
   */
  private async probeAll(target?: string): Promise<Map<string, WorldCapabilities | Error>> {
    const fetched = new Map<string, WorldCapabilities | Error>();
    await Promise.all([...this.worlds.values()].map(async (w) => {
      if (this.isDisconnected(w.worldId)) return; // 断开的世界不探测：不握手、不登记业务域声明
      const failure = target !== undefined && w.worldId !== target ? this.probeFailures.get(w.worldId) : undefined;
      if (failure) {
        // 后台重试的失败由 fetchCapabilities 记录，这里不需要再处理
        if (Date.now() - failure.at >= PROBE_RETRY_MS) void this.readCapabilities(w).catch(() => {});
        fetched.set(w.worldId, failure.error);
        return;
      }
      try {
        fetched.set(w.worldId, await this.readCapabilities(w));
      } catch (e) {
        fetched.set(w.worldId, e instanceof Error ? e : new Error(String(e)));
      }
    }));
    return fetched;
  }

  private readCapabilities(w: WorldRegistration): Promise<WorldCapabilities> {
    const hit = this.capCache.get(w.worldId);
    if (hit && Date.now() - hit.at < CAPABILITY_TTL_MS) return Promise.resolve(hit.caps);
    const pending = this.pendingCapabilities.get(w.worldId);
    if (pending) return pending;
    const request = this.fetchCapabilities(w).finally(() => {
      if (this.pendingCapabilities.get(w.worldId) === request) this.pendingCapabilities.delete(w.worldId);
    });
    this.pendingCapabilities.set(w.worldId, request);
    return request;
  }

  /** 列出已注册世界及其接入程度；某个世界取能力失败时如实标记不可用，不影响其他世界。 */
  async list(): Promise<Array<WorldSummary | WorldUnavailable>> {
    const fetched = await this.probeAll();
    const out: Array<WorldSummary | WorldUnavailable> = [];
    for (const w of this.worlds.values()) {
      if (this.isDisconnected(w.worldId)) continue; // 断开的世界不进模型的视野
      const r = fetched.get(w.worldId)!;
      try {
        if (r instanceof Error) throw r;
        this.assertNoDomainConflict(w.worldId); // 此时所有声明都已登记
        this.assertDeclarationMatches(w.worldId);
        const domain = this.domainOf(w, r);
        out.push({
          worldId: w.worldId,
          label: w.label,
          accessMode: r.accessMode,
          ...(domain ? { domain: { id: domain.id, label: domain.label } } : {}),
          ...(r.card
            ? { source: { system: r.card.source.system, label: r.card.source.label, ...(r.card.source.instance ? { instance: r.card.source.instance } : {}) } }
            : {}),
        });
      } catch (e) {
        // 业务域冲突的说明是给运维看的，可以带上；其他故障一律不带细节
        const reason = e instanceof WorldError && e.code === 'ACCESS_DENIED' && this.domainIssue(w.worldId) ? e.message : undefined;
        out.push({ worldId: w.worldId, label: w.label, unavailable: true as const, ...(reason ? { reason } : {}) });
      }
    }
    return out;
  }

  /**
   * 给设置页用的总览：每个世界的状态、卡片、操作（含是否被 AgentPod 策略关闭）、未确认的来源变化。
   * 不含任何连接信息（命令、参数、环境变量）。
   */
  async overview(): Promise<WorldOverview[]> {
    const fetched = await this.probeAll();
    const out: WorldOverview[] = [];
    for (const w of this.worlds.values()) {
      const gone = this.policy?.disconnected(w.worldId);
      if (gone) {
        // 断开的世界：没有探测结果，也不碰后端。业务域用断开时记下的（或配置声明的），好让设置页把它归到「备用」
        const did = gone.domain ?? w.domain;
        out.push({
          worldId: w.worldId,
          label: w.label,
          status: 'disconnected',
          ...(did ? { domain: { id: did, label: worldDomainLabel(did), from: 'config' as const } } : {}),
          reason: this.policy?.problem() ?? DISCONNECTED_REASON,
          operations: [],
        });
        continue;
      }
      const r = fetched.get(w.worldId)!;
      const conflict = this.domainConflict(w.worldId);
      // 声明与卡片不一致：拒绝使用
      const mismatch = this.domainMismatch.get(w.worldId);
      const domain = this.domainOf(w, r instanceof Error ? undefined : r);
      const domainInfo = domain ? { domain } : {};
      if (r instanceof Error || conflict || mismatch) {
        out.push({
          worldId: w.worldId,
          label: w.label,
          status: conflict || (domain && mismatch) ? 'conflict' : 'unavailable',
          ...domainInfo,
          ...(conflict ? { conflictWorlds: conflict.worlds } : {}),
          // 冲突有专门的说明；其余不可用只给固定短语（publicFailureReason 的白名单），让联调时不必靠猜
          reason: [r instanceof Error ? publicFailureReason(r) : '', mismatch ?? (conflict ? this.conflictMessage(conflict) : '')].filter(Boolean).join('；'),
          operations: [],
        });
        continue;
      }
      const off = this.policy?.disabledOps(w.worldId);
      const change = this.changes.get(w.worldId);
      out.push({
        worldId: w.worldId,
        label: w.label,
        status: 'ok',
        ...domainInfo,
        caps: r,
        operations: operationsOf(r).map((o) => ({ ...o, disabledByPolicy: Boolean(off?.has(o.id)) })),
        ...(change ? { change } : {}),
      });
    }
    return out;
  }

  /**
   * 关闭或重新打开某项操作。只能针对世界当前提供的操作：这个入口没有任何办法打开世界没提供的东西。
   */
  async setOperationEnabled(worldId: string, opId: string, enabled: boolean): Promise<void> {
    if (!this.policy) throw new WorldError('UNSUPPORTED_CAPABILITY', '未配置策略存储');
    const caps = await this.capabilities(worldId);
    if (!operationsOf(caps).some((o) => o.id === opId)) throw new WorldError('INVALID_ARGUMENT', '该世界没有这项操作');
    this.policy.setOpEnabled(worldId, opId, enabled);
    this.sessions.delete(worldId);
    this.verificationKeys.delete(worldId);
  }

  /**
   * 模型实际可见的操作：卡片（或基础卡片）里的操作，去掉被 AgentPod 策略关掉的。
   * not_connected 的操作保留——模型需要知道"这类数据没接入"，才能如实告诉用户而不是瞎猜。
   */
  async visibleOperations(worldId: string): Promise<{ caps: WorldCapabilities; operations: CardOperation[] }> {
    const caps = await this.capabilities(worldId);
    const off = this.policy?.disabledOps(worldId);
    return { caps, operations: operationsOf(caps).filter((o) => !off?.has(o.id)) };
  }

  /**
   * 单产线确认（docs/SHIFT_ATTAINMENT_SCENARIO.md §7）：绑定当前卡片的来源指纹，
   * 来源系统、实例、版本、映射版本或卡片 revision 任何一项变了，确认就不再生效。
   */
  async setSingleLine(worldId: string, line: string | null): Promise<void> {
    if (!this.policy) throw new WorldError('UNSUPPORTED_CAPABILITY', '未配置策略存储');
    const caps = await this.capabilities(worldId);
    if (line === null) return this.policy.setSingleLine(worldId, null);
    if (!caps.card) throw new WorldError('UNSUPPORTED_CAPABILITY', '来源没有能力卡片，无法绑定确认');
    this.policy.setSingleLine(worldId, {
      line,
      fingerprint: fingerprintOf(caps.card.source, caps.card.cardRevision),
      at: new Date().toISOString(),
    });
  }

  /** 仍然有效的单产线确认；没有确认或来源已变时返回 undefined */
  async singleLine(worldId: string): Promise<{ line: string; at: string } | undefined> {
    const record = this.policy?.singleLine(worldId);
    if (!record) return undefined;
    const card = (await this.capabilities(worldId)).card;
    if (!card) return undefined;
    const now = fingerprintOf(card.source, card.cardRevision);
    const same = (Object.keys(now) as (keyof SourceFingerprint)[]).every((key) => now[key] === record.fingerprint[key]);
    return same ? { line: record.line, at: record.at } : undefined;
  }

  /** 世界的能力卡片：v1.1 详细卡片，没有时返回 undefined（调用方用 deriveBasicOperations 兜底）。 */
  async card(worldId: string): Promise<WorldCard | undefined> {
    return (await this.capabilities(worldId)).card;
  }

  async capabilities(worldId: string): Promise<WorldCapabilities> {
    this.get(worldId); // 未注册或已断开：统一拒绝
    const authorities = await this.probeAll(worldId);
    this.assertNoDomainConflict(worldId);
    const caps = authorities.get(worldId)!;
    if (caps instanceof Error) throw caps;
    this.assertDeclarationMatches(worldId);
    return caps;
  }

  private clearWorldState(worldId: string): void {
    this.sessions.delete(worldId);
    this.verificationKeys.delete(worldId);
    this.timelineVersions.delete(worldId);
    this.capCache.delete(worldId);
    this.pendingCapabilities.delete(worldId);
    this.probeFailures.delete(worldId);
    // 刷新、重连、换源都是管理员的明确动作，之前的暂停不再沿用
    clearWorldIsolation(worldId);
    for (const set of this.domainClaims.values()) set.delete(worldId);
    this.domainMismatch.delete(worldId);
    this.changes.delete(worldId);
    const w = this.worlds.get(worldId);
    if (w) this.holdDomain(w); // 刷新后重新占住；已断开的不占
  }

  /** 取能力并登记权威业务域。业务调用在探测完所有权威世界后检查冲突。 */
  private async fetchCapabilities(w: WorldRegistration): Promise<WorldCapabilities> {
    const session = this.session(w.worldId);
    let caps: WorldCapabilities;
    try {
      caps = parseCapabilities(await w.backend.capabilities());
    } catch (e) {
      if (session !== this.sessions.get(w.worldId)) throw toWorldError(e, w.worldId);
      this.sessions.delete(w.worldId);
      this.timelineVersions.delete(w.worldId);
      // 业务域声明保留：离线不等于让出，换源必须由管理员断开或切换
      const error = toWorldError(e, w.worldId);
      this.probeFailures.set(w.worldId, { at: Date.now(), error });
      throw error;
    }
    if (session !== this.sessions.get(w.worldId)) throw new WorldError('ACCESS_DENIED', '来源已刷新，请重新读取');
    return this.recordCapabilities(w, caps);
  }

  private recordCapabilities(w: WorldRegistration, caps: WorldCapabilities): WorldCapabilities {
    // 握手进行中被断开：这份结果作废，不能再把它的业务域声明登记回去（否则同域的另一个世界会被误判冲突）
    if (this.worlds.get(w.worldId) !== w || this.isDisconnected(w.worldId)) throw new WorldError('ACCESS_DENIED', '无权访问该世界');
    const previous = this.capCache.get(w.worldId)?.caps.card;
    if (!caps.card?.source.instance || previous?.source.instance !== caps.card.source.instance ||
        previous.source.system !== caps.card.source.system || previous.cardRevision !== caps.card.cardRevision ||
        previous.source.mappingVersion !== caps.card.source.mappingVersion || previous.source.version !== caps.card.source.version) {
      this.sessions.delete(w.worldId);
      if (previous) this.verificationKeys.delete(w.worldId);
      if (!caps.card?.source.instance || previous?.source.instance !== caps.card.source.instance ||
          previous.source.system !== caps.card.source.system) {
        this.timelineVersions.delete(w.worldId);
      }
    }
    this.capCache.set(w.worldId, { at: Date.now(), caps });
    this.probeFailures.delete(w.worldId);
    // 先撤掉该世界旧的声明再登记新的（域可能随卡片更新而变）
    for (const set of this.domainClaims.values()) set.delete(w.worldId);
    this.domainMismatch.delete(w.worldId);
    const problem = declarationError(w, caps);
    if (problem) {
      this.domainMismatch.set(w.worldId, problem);
    } else {
      // 有卡片以卡片为准；基础卡片没有业务域，用配置里的声明
      const id = caps.card?.domain.id ?? w.domain;
      if (id) this.claimDomain(w.worldId, id);
      if (caps.card) this.policy?.rememberDomain(w.worldId, caps.card.domain.id);
    }
    this.trackSource(w.worldId, caps);
    return caps;
  }

  /** 对比来源基线：第一次见到就登记；之后不一致就记为"来源变了"，直到被确认。 */
  private trackSource(worldId: string, caps: WorldCapabilities): void {
    if (!this.policy || !caps.card) return;
    const now = fingerprintOf(caps.card.source, caps.card.cardRevision);
    const base = this.policy.baseline(worldId);
    if (!base) {
      this.policy.setBaselineIfAbsent(worldId, now);
      this.changes.delete(worldId);
      return;
    }
    const keys = ['system', 'instance', 'version', 'mappingVersion', 'revision'] as const;
    const changed = keys.filter((k) => base[k] !== now[k]);
    if (!changed.length) this.changes.delete(worldId);
    else this.changes.set(worldId, { worldId, changed: [...changed], from: base, to: now, cursorsInvalidated: !now.instance || changed.includes('system') || changed.includes('instance') });
  }

  /** 尚未确认的来源变化（界面据此提示）。 */
  sourceChanges(): SourceChange[] {
    return [...this.changes.values()];
  }

  /** 该世界所在的、被多个世界声明的业务域（没有冲突返回 null）。 */
  private domainConflict(worldId: string): { domain: string; worlds: string[] } | null {
    for (const [domain, set] of this.domainClaims) {
      // 并行探测的完成顺序不固定，按注册顺序列出，提示文字才稳定
      if (set.has(worldId) && set.size > 1) return { domain, worlds: [...this.worlds.keys()].filter((id) => set.has(id)) };
    }
    return null;
  }

  private conflictMessage(c: { domain: string; worlds: string[] }): string {
    const offline = c.worlds.filter((id) => this.probeFailures.has(id));
    return `业务域「${c.domain}」被多个世界声明（${c.worlds.join('、')}），已全部拒绝使用：每个业务域只能有一个权威来源，请先在设置页断开多余的世界` +
      (offline.length ? `。其中 ${offline.join('、')} 当前离线，不会自动换用其他来源` : '');
  }

  private assertNoDomainConflict(worldId: string): void {
    const c = this.domainConflict(worldId);
    if (c) throw new WorldError('ACCESS_DENIED', this.conflictMessage(c));
  }

  /** 配置声明与卡片不一致的世界不能用。 */
  private assertDeclarationMatches(worldId: string): void {
    const why = this.domainMismatch.get(worldId);
    if (why) throw new WorldError('ACCESS_DENIED', why);
  }

  /** 该世界当前因业务域问题（冲突或声明不一致）被拒绝时的说明；没有问题返回 undefined。 */
  private domainIssue(worldId: string): string | undefined {
    const c = this.domainConflict(worldId);
    return this.domainMismatch.get(worldId) ?? (c ? this.conflictMessage(c) : undefined);
  }

  /** 世界的业务域：卡片的优先，没有卡片用配置里的声明；都没有返回 undefined。 */
  private domainOf(w: WorldRegistration, caps?: WorldCapabilities): { id: string; label: string; from: 'card' | 'config' } | undefined {
    if (caps?.card) return { id: caps.card.domain.id, label: caps.card.domain.label, from: 'card' };
    if (w.domain) return { id: w.domain, label: worldDomainLabel(w.domain), from: 'config' };
    // 离线读不到卡片时沿用上次的；连上了却没有卡片，说明它现在没有声明业务域
    const known = caps ? undefined : this.policy?.knownDomain(w.worldId);
    return known ? { id: known, label: worldDomainLabel(known), from: 'card' } : undefined;
  }

  /**
   * 判断一次调用是否被卡片 / 策略允许。返回 null 表示放行。
   *  - 没有任何匹配的操作，或匹配的全是 not_connected → UNSUPPORTED_CAPABILITY（来源没有这项能力）
   *  - 匹配的可用操作被 AgentPod 策略全部关闭 → ACCESS_DENIED（人为收窄）
   *  - source_unavailable 视为可用：那只是描述时刻的状态，是否真读不到由服务端实时判断
   * 没有详细卡片、且 object_types 为空（后端不限定）时无法推出操作，不做操作级判断。
   */
  private gate(worldId: string, caps: WorldCapabilities, match: (o: CardOperation) => boolean, what: string): WorldError | null {
    const matched = operationsOf(caps).filter(match);
    if (!caps.card && matched.length === 0) return null; // 旧世界推不出对应操作（如不限定类型）：沿用原有行为
    const connected = matched.filter((o) => o.status !== 'not_connected');
    if (connected.length === 0) return new WorldError('UNSUPPORTED_CAPABILITY', `该世界未接入${what}`);
    const off = this.policy?.disabledOps(worldId);
    if (off && connected.every((o) => off.has(o.id))) return new WorldError('ACCESS_DENIED', `${what}已被管理员关闭`);
    return null;
  }

  async observe(worldId: string, req: ObserveRequest, through: SourceReadGate = directRead): Promise<ObserveResult & ReadEvidence> {
    const w = this.get(worldId);
    if (!req?.selection?.type) throw new WorldError('INVALID_ARGUMENT', 'selection.type 必填');
    if (req.limit !== undefined && !(Number.isInteger(req.limit) && req.limit >= 1 && req.limit <= MAX_PAGE)) {
      throw new WorldError('INVALID_ARGUMENT', `limit 须为 1～${MAX_PAGE} 的整数`);
    }
    const caps = await this.capabilities(worldId);
    // objectTypes 非空时，只允许读已声明的类型
    if (caps.objectTypes.length && !caps.objectTypes.includes(req.selection.type)) {
      throw new WorldError('UNSUPPORTED_CAPABILITY', `该世界不提供对象类型「${req.selection.type}」`);
    }
    // 操作级：卡片（或基础卡片）里要有对应读取，且没被 AgentPod 策略关掉
    const mode = req.selection.id ? 'get' : 'list';
    const matches = (o: CardOperation) => o.kind === 'observe' && o.objectType === req.selection.type && o.mode === mode;
    const refused = this.gate(
      worldId,
      caps,
      matches,
      `「${req.selection.type}」的${mode === 'get' ? '单个读取' : '列表读取'}`,
    );
    if (refused) throw refused;
    try {
      const session = this.session(worldId);
      const operation = operationsOf(caps).find(matches)?.id ?? `${req.selection.type}:${mode}`;
      const rowLimit = req.limit ?? MAX_READ_ROWS;
      const key = JSON.stringify([worldId, session, caps.card?.cardRevision, operation, req]);
      const r = await through({ worldId, operation, key }, () => traceStage('world.source.observe', () => runReadWithBudget({
        worldId,
        operation,
        version: caps.card?.cardRevision ?? 'unknown',
        call: async () => {
          const parsed = parseObserveResult(await w.backend.observe(req));
          if (parsed.objects.length > rowLimit) throw new WorldError('INVALID_SOURCE_RESPONSE', '读取结果超过本次行数上限');
          return parsed;
        },
        isEmpty: (value) => value.objects.length === 0,
      })));
      this.assertCurrent(worldId, caps, session);
      this.trackTimeline(worldId, r.timeContext?.timelineVersion);
      // 把后端游标包成绑定了世界和来源纪元的对外游标
      return {
        ...r,
        ...this.evidence(worldId, caps, matches, req.limit),
        cursor: r.cursor === null ? null : encodeCursor(worldId, r.cursor, this.epochOf(worldId, caps)),
      };
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  async subscribe(worldId: string, req: SubscribeRequest, through: SourceReadGate = directRead): Promise<SubscribeResult & ReadEvidence> {
    const w = this.get(worldId);
    if (!req?.cursor) throw new WorldError('INVALID_ARGUMENT', 'cursor 必填');
    if (req.limit !== undefined && !(Number.isInteger(req.limit) && req.limit >= 1 && req.limit <= MAX_PAGE)) {
      throw new WorldError('INVALID_ARGUMENT', `limit 须为 1～${MAX_PAGE} 的整数`);
    }
    const cur = decodeCursor(worldId, req.cursor); // 先验游标归属，再碰后端
    const caps = await this.capabilities(worldId);
    if (ACCESS_RANK[caps.accessMode] < ACCESS_RANK.evented || !w.backend.subscribe) {
      throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不支持事件订阅');
    }
    const refused = this.gate(worldId, caps, (o) => o.kind === 'subscribe', '事件订阅');
    if (refused) throw refused;
    // 来源换了：旧游标在新来源上没有意义，作废（调用方应重新 observe 取新游标）
    // 刚重连或重启时还不知道来源当前的时间线：来源身份一致就先读一页，再用回包的时间线核对（MOM-MCP#412，同一来源重连可续读）
    const epoch = this.epochOf(worldId, caps);
    const resumedTimeline = cur.e === epoch || this.timelineVersions.has(worldId) ? undefined : timelineOfCursor(cur.e, epoch);
    if (cur.e !== epoch && resumedTimeline === undefined) throw new WorldError('CURSOR_EXPIRED', '来源已变更，游标作废，请重新读取');
    try {
      const session = this.session(worldId);
      const operation = operationsOf(caps).find((o) => o.kind === 'subscribe')?.id ?? 'subscribe';
      const rowLimit = req.limit ?? MAX_READ_ROWS;
      const key = JSON.stringify([worldId, session, caps.card?.cardRevision, operation, req]);
      const r = await through({ worldId, operation, key }, () => traceStage('world.source.subscribe', () => runReadWithBudget({
        worldId,
        operation,
        version: caps.card?.cardRevision ?? 'unknown',
        call: async () => {
          const parsed = parseSubscribeResult(await w.backend.subscribe!({ ...req, cursor: cur.c }));
          if (parsed.events.length > rowLimit) throw new WorldError('INVALID_SOURCE_RESPONSE', '读取结果超过本次行数上限');
          return parsed;
        },
        isEmpty: (value) => value.events.length === 0,
      })));
      this.assertCurrent(worldId, caps, session);
      const timelineChanged = this.trackTimeline(worldId, r.timeContext?.timelineVersion);
      if (timelineChanged || (resumedTimeline !== undefined && r.timeContext?.timelineVersion !== resumedTimeline)) {
        throw new WorldError('CURSOR_EXPIRED', '时间线已变更，游标作废，请重新读取');
      }
      return {
        ...r,
        ...this.evidence(worldId, caps, (o) => o.kind === 'subscribe', req.limit),
        nextCursor: encodeCursor(worldId, r.nextCursor, this.epochOf(worldId, caps)),
      };
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  /** 卡片里能调用的一项 query 操作；没有、没接入或被 AgentPod 关闭时抛错 */
  private queryOperation(worldId: string, caps: WorldCapabilities, operation: string): { card: WorldCard; op: CardOperation } {
    const card = caps.card;
    // 没有 1.2 卡片 / 卡片里一项 query 都没有：这个世界不提供命名查询
    if (!card || !card.operations.some((o) => o.kind === 'query')) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界未提供命名查询');
    const op = card.operations.find((o) => o.kind === 'query' && o.id === operation);
    if (!op) throw new WorldError('INVALID_ARGUMENT', NO_SUCH_QUERY);
    if (op.status === 'not_connected') throw new WorldError('UNSUPPORTED_CAPABILITY', `该世界未接入「${op.label}」`);
    // query 按操作 id 逐项收窄（没有共用入口，不同于 observe 的（对象类型，取法））
    if (this.policy?.disabledOps(worldId).has(op.id)) throw new WorldError('ACCESS_DENIED', `「${op.label}」已被管理员关闭`);
    return { card, op };
  }

  /**
   * 按清单一次取齐（docs/EVIDENCE_PACK.md §4）。每项先做与 query 相同的检查，不合格的只算这一项失败，不发出去。
   * 不自动重试：重试会在服务端多留一包，补取由调用方决定。
   */
  async prepareEvidence(worldId: string, items: EvidenceRequestItem[], refs: ReferenceLedger): Promise<EvidencePack & { reads: Map<string, ReadEvidence> }> {
    const w = this.get(worldId);
    const caps = await this.capabilities(worldId);
    const support = caps.card?.evidence;
    if (!support || !w.backend.prepareEvidence) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不提供证据包');
    if (!items.length || items.length > support.maxItems) throw new WorldError('INVALID_ARGUMENT', `取数清单须为 1～${support.maxItems} 项`);
    const session = this.session(worldId);
    const send: EvidenceRequestItem[] = [];
    const refused: FailedEvidence[] = [];
    const reads = new Map<string, ReadEvidence>();
    for (const item of items) {
      try {
        const { op } = this.queryOperation(worldId, caps, item.operation);
        if (!support.operations.includes(op.id)) throw new WorldError('UNSUPPORTED_CAPABILITY', `「${op.label}」不能放进证据包`);
        send.push({ ...item, arguments: validateQueryArguments(op, item.arguments, { worldId, epoch: session, refs }) });
        reads.set(item.key, this.evidence(worldId, caps, (o) => o.id === op.id));
      } catch (e) {
        const error = toWorldError(e, worldId);
        refused.push({ key: item.key, code: error.code, message: error.message });
      }
    }
    if (!send.length) return { packId: '', expiresAt: '', items: refused, reads };
    try {
      const pack = await traceStage('world.source.prepare_evidence', () => w.backend.prepareEvidence!(send));
      this.assertCurrent(worldId, caps, session);
      const items = pack.items.map((x) => {
        if ('evidenceId' in x || x.code !== 'INVALID_ARGUMENT') return x;
        const op = caps.card?.operations.find((o) => o.id === send.find((s) => s.key === x.key)?.operation);
        const message = op && rejectedParameter(op, x.field);
        return message ? { ...x, message } : x;
      });
      return { ...pack, items: [...items, ...refused], reads };
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  /** 按编号读回证据。操作随后被关闭的，即使证据还在也不给读 */
  async readEvidence(worldId: string, operation: string, req: EvidenceReadRequest): Promise<EvidencePage> {
    const w = this.get(worldId);
    const caps = await this.capabilities(worldId);
    const { card, op } = this.queryOperation(worldId, caps, operation);
    if (!card.evidence || !w.backend.readEvidence) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不提供证据包');
    const session = this.session(worldId);
    try {
      const page = await traceStage('world.source.read_evidence', () => runReadWithBudget({
        worldId, operation: `evidence:${op.id}`, version: card.cardRevision, call: () => w.backend.readEvidence!(req),
      }));
      this.assertCurrent(worldId, caps, session);
      return page;
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  /**
   * 调用一项 query 操作（v1.2）。检查顺序都在碰后端之前：
   *  世界已注册 → 请求形状 → 卡片里有这项 query 操作 → 来源已接入 → 没被 AgentPod 策略关闭 → 参数合法（含引用核对）。
   * 之后才调后端；拿到结果再校验结构、快照类必须有 as_of、大小不超上限，最后登记可被引用的字段。
   *
   * refs 是**会话级**的引用记录（调用方每个对话/运行一份）：引用型参数只认这里登记过的值。
   * 来源系统换了（来源纪元变化）旧引用自动失效。
   */
  async query(worldId: string, req: QueryRequest, ctx: { refs: ReferenceLedger; through?: SourceReadGate; expectedCard?: WorldCard }): Promise<QueryResult & ReadEvidence> {
    const w = this.get(worldId);
    if (!req || typeof req.operation !== 'string' || !req.operation) throw new WorldError('INVALID_ARGUMENT', 'operation 必填');
    const caps = await this.capabilities(worldId);
    const { card, op } = this.queryOperation(worldId, caps, req.operation);
    if (ctx.expectedCard && (ctx.expectedCard.cardRevision !== card.cardRevision ||
        ctx.expectedCard.source.system !== card.source.system || ctx.expectedCard.source.instance !== card.source.instance))
      throw new WorldError('ACCESS_DENIED','查询前来源已变更，请重新获取能力卡片。');
    if (!w.backend.query) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界未提供命名查询');
    const refCtx = { worldId, epoch: this.session(worldId), refs: ctx.refs };
    const args = validateQueryArguments(op, req.arguments ?? {}, refCtx);
    try {
      const session = this.session(worldId);
      const key = JSON.stringify([worldId, session, card.cardRevision, op.id, args]);
      const r = await (ctx.through ?? directRead)({ worldId, operation: op.id, key }, () => traceStage('world.source.query', () => runReadWithBudget({
        worldId,
        operation: op.id,
        version: card.cardRevision,
        call: async () => {
          const parsed = parseQueryResult(await w.backend.query!({ operation: op.id, arguments: args }), op.id);
          return parsed;
        },
        validate: (value) => noteOrCheckQueryFields(worldId, op.id, card.cardRevision, op.fields ?? [], value.data),
        isEmpty: (value) => Array.isArray(value.data.items) && value.data.items.length === 0,
      })));
      this.assertCurrent(worldId, caps, session);
      // 快照/周期类结果必须带观测时间：否则模型会把旧数据说成实时
      if ((op.freshness?.mode === 'snapshot' || op.freshness?.mode === 'periodic') && !r.asOf) {
        throw new WorldError('INVALID_SOURCE_RESPONSE', `「${op.label}」是${op.freshness.mode}类操作，结果却没有 as_of`);
      }
      if (JSON.stringify(r.data).length > QUERY_RESULT_MAX_CHARS) {
        throw new WorldError('INVALID_SOURCE_RESPONSE', `「${op.label}」的结果超过 ${QUERY_RESULT_MAX_CHARS} 字符上限`);
      }
      if (this.trackTimeline(worldId, r.timeContext?.timelineVersion)
        && op.parameters?.some((parameter) => parameter.from && Object.hasOwn(args, parameter.name))) {
        throw new WorldError('ACCESS_DENIED', '时间线已变更，请重新读取引用');
      }
      refCtx.epoch = this.session(worldId);
      recordReferences(card, op, r.data, refCtx);
      return { ...r, ...this.evidence(worldId, caps, (o) => o.id === op.id) };
    } catch (e) {
      const reason = e instanceof WorldError && e.code === 'INVALID_ARGUMENT' ? rejectedParameter(op, e.field) : undefined;
      if (reason) throw new WorldError('INVALID_ARGUMENT', reason, e);
      throw toWorldError(e, worldId);
    }
  }

  /** 用户确认"我知道来源变了"：当前来源成为新基线，提示消失。 */
  async acknowledgeSource(worldId: string): Promise<void> {
    const caps = await this.capabilities(worldId);
    if (!this.policy || !caps.card) return;
    this.policy.acknowledge(worldId, fingerprintOf(caps.card.source, caps.card.cardRevision));
    this.changes.delete(worldId);
  }

  /** 断开时要记下的内容：业务域优先取缓存的卡片，其次配置声明；必须在清缓存之前调用。 */
  private disconnectRecord(w: WorldRegistration): DisconnectRecord {
    const domain = this.domainOf(w, this.capCache.get(w.worldId)?.caps)?.id;
    return { ...(domain ? { domain } : {}), at: new Date().toISOString() };
  }

  /**
   * 断开一个世界：只记在策略文件里（可逆，配置文件和令牌都不动），然后清掉缓存和业务域声明、关闭它的后端。
   * 因为声明立刻被清掉，同业务域的另一个世界马上恢复，不用等缓存过期或手动刷新。
   * 新的调用立刻被拒绝（与“不存在”同一种报错）；已经发出去的调用由后端自己收尾。
   */
  async disconnect(worldId: string): Promise<void> {
    if (!this.policy) throw new WorldError('UNSUPPORTED_CAPABILITY', '未配置策略存储');
    const w = this.worlds.get(worldId);
    if (!w) throw new WorldError('ACCESS_DENIED', '无权访问该世界');
    if (this.isDisconnected(worldId)) return; // 幂等
    this.policy.setConnections({ [worldId]: this.disconnectRecord(w) }); // 落盘失败会抛错，状态保持不变
    this.clearWorldState(worldId);
    await w.backend.close().catch(() => {});
  }

  /**
   * 连接一个已配置但被断开的世界。
   * 先握手一次看它属于哪个业务域（不缓存、不登记声明）：连不上就保持断开并报错；
   * 如果这个业务域已经有别的权威来源，没有 replace 就什么都不改，返回需要确认的信息；
   * 带 replace 则把那些世界断开、连上这个，**一次落盘**，不会留下“两个都断开”或“两个都连上”的中间态。
   */
  async connect(worldId: string, opts: { replace?: boolean } = {}): Promise<ConnectResult> {
    if (!this.policy) throw new WorldError('UNSUPPORTED_CAPABILITY', '未配置策略存储');
    const w = this.worlds.get(worldId);
    if (!w) throw new WorldError('ACCESS_DENIED', '无权访问该世界');
    if (!this.isDisconnected(worldId)) return { ok: true, replaced: [] }; // 幂等
    let caps: WorldCapabilities;
    try {
      caps = parseCapabilities(await w.backend.capabilities());
    } catch (e) {
      throw toWorldError(e, worldId);
    }
    const problem = declarationError(w, caps);
    if (problem) throw new WorldError('INVALID_ARGUMENT', problem);
    const domainId = caps.card?.domain.id ?? w.domain;
    const others: WorldRegistration[] = [];
    if (domainId && domainIsExclusive(domainId)) {
      await this.probeAll(); // 让其余已连接世界的业务域声明是最新的
      for (const o of this.worlds.values()) {
        if (o.worldId === worldId || this.isDisconnected(o.worldId)) continue;
        if (o.domain === domainId || this.domainClaims.get(domainId)?.has(o.worldId)) others.push(o);
      }
    }
    const brief = (x: WorldRegistration) => ({ worldId: x.worldId, label: x.label });
    if (others.length > 0 && !opts.replace) {
      return { ok: false, needsReplace: true, domain: { id: domainId!, label: worldDomainLabel(domainId!) }, conflictWorlds: others.map(brief) };
    }
    // 记录要在清缓存之前算好
    const patch: Record<string, DisconnectRecord | null> = { [worldId]: null };
    for (const o of others) patch[o.worldId] = this.disconnectRecord(o);
    this.policy.setConnections(patch);
    this.clearWorldState(worldId);
    this.recordCapabilities(w, caps);
    for (const o of others) {
      this.clearWorldState(o.worldId);
      await o.backend.close().catch(() => {});
    }
    return { ok: true, replaced: others.map(brief) };
  }

  /**
   * 刷新指定世界（或全部世界）适配器：清掉能力缓存并关闭现有连接，
   * 使下一次探测/调用向 MCP 世界服务重新握手并获取最新的能力卡片与操作清单。
   */
  async refresh(worldId?: string): Promise<void> {
    if (worldId !== undefined) {
      const w = this.get(worldId);
      this.clearWorldState(worldId);
      await w.backend.close().catch(() => {});
      return;
    }
    for (const id of this.worlds.keys()) this.clearWorldState(id);
    await Promise.allSettled([...this.worlds.values()].map((w) => w.backend.close()));
  }

  async close(): Promise<void> {
    const backends = [...this.worlds.values()];
    // 先撤销旧注册表，避免等待连接关闭时的握手把旧基线写回新策略。
    for (const id of this.worlds.keys()) clearWorldIsolation(id); // 整体重载等同于全部刷新
    this.worlds.clear();
    this.sessions.clear();
    this.verificationKeys.clear();
    this.timelineVersions.clear();
    this.capCache.clear();
    this.pendingCapabilities.clear();
    this.probeFailures.clear();
    this.domainClaims.clear();
    this.domainMismatch.clear();
    this.changes.clear();
    await Promise.allSettled(backends.map((w) => w.backend.close()));
  }

  private get(worldId: string): WorldRegistration {
    const w = this.worlds.get(worldId);
    // 不区分"不存在""无权"与"已断开"：模型和调用方都看不出差别
    if (!w || this.isDisconnected(worldId)) throw new WorldError('ACCESS_DENIED', '无权访问该世界');
    return w;
  }
}
