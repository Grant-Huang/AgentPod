/**
 * WorldRegistry：世界注册表 + 统一入口。
 *
 * 所有对世界的访问（Agent 工具、HTTP 接口、DAG 节点）都只走这里，这里统一做：
 *  0. 业务域唯一：两个世界声明同一个业务域时，全部拒绝使用（每个域只有一个权威来源，不替用户挑）
 *  1. 世界是否已注册（未注册 → ACCESS_DENIED，不泄露存在性）
 *  2. 能力分档拦截（read_only 世界调 Subscribe → UNSUPPORTED_CAPABILITY，后端调用数为零）
 *  3. 游标绑定：对外游标 = 世界ID + 后端游标，跨世界使用被拒
 *  4. 来源返回结构校验（不符合契约 → INVALID_SOURCE_RESPONSE）
 *  5. 异常规整（一律 WorldError，不透传原始文案，不回退到别的世界）
 */
import type { WorldBackend } from './backend.ts';
import { toWorldError, WorldError } from './errors.ts';
import {
  ACCESS_RANK,
  type AccessMode,
  type ObserveRequest,
  type ObserveResult,
  type SubscribeRequest,
  type SubscribeResult,
  type WorldCapabilities,
  type WorldCard,
} from './types.ts';
import { parseCapabilities, parseObserveResult, parseSubscribeResult } from './validate.ts';

/** 能力声明缓存时长：避免每次读取都多一次后端往返。 */
const CAPABILITY_TTL_MS = 60_000;
const MAX_PAGE = 1000;

export interface WorldRegistration {
  worldId: string;
  /** 给人看的名字（客户叫法） */
  label: string;
  backend: WorldBackend;
}

/** 对外（模型 / 前端）可见的世界摘要：不含后端地址、凭据、进程信息。 */
export interface WorldSummary {
  worldId: string;
  label: string;
  accessMode: AccessMode;
  /** v1.1 卡片里的业务域与来源标签；基础卡片没有 */
  domain?: { id: string; label: string };
  source?: { system: string; label: string; instance?: string };
}

/** 被拒绝使用的世界（如业务域冲突）：reason 是给人看的说明。 */
export interface WorldUnavailable {
  worldId: string;
  label: string;
  unavailable: true;
  reason?: string;
}

/** 对外游标编码：{w: 世界ID, c: 后端游标}；客户端视为不透明字符串。 */
const encodeCursor = (worldId: string, c: string): string =>
  Buffer.from(JSON.stringify({ w: worldId, c })).toString('base64url');

function decodeCursor(worldId: string, cursor: string): string {
  try {
    const o = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (o && o.w === worldId && typeof o.c === 'string') return o.c;
  } catch {
    /* 落到下面统一报错 */
  }
  // 格式错误与跨世界使用同一种报错，不暴露区别
  throw new WorldError('ACCESS_DENIED', '游标不属于该世界');
}

export class WorldRegistry {
  private readonly worlds = new Map<string, WorldRegistration>();
  private readonly capCache = new Map<string, { at: number; caps: WorldCapabilities }>();
  /** 业务域 → 声明它的世界集合；大于 1 即冲突 */
  private readonly domainClaims = new Map<string, Set<string>>();

  register(reg: WorldRegistration): void {
    if (!reg.worldId) throw new WorldError('INVALID_ARGUMENT', 'worldId 不能为空');
    if (this.worlds.has(reg.worldId)) throw new WorldError('INVALID_ARGUMENT', `世界「${reg.worldId}」已注册`);
    this.worlds.set(reg.worldId, reg);
  }

  /** 已注册世界数量（同步，用于判断是否向模型暴露 world 工具） */
  size(): number {
    return this.worlds.size;
  }

  /** 列出已注册世界及其接入程度；某个世界取能力失败时如实标记不可用，不影响其他世界。 */
  async list(): Promise<Array<WorldSummary | WorldUnavailable>> {
    // 先把所有世界的能力都取一遍：业务域冲突要在任何一个世界被使用之前就暴露出来
    const fetched = new Map<string, WorldCapabilities | Error>();
    for (const w of this.worlds.values()) {
      try {
        const hit = this.capCache.get(w.worldId);
        fetched.set(w.worldId, hit && Date.now() - hit.at < CAPABILITY_TTL_MS ? hit.caps : await this.fetchCapabilities(w));
      } catch (e) {
        fetched.set(w.worldId, e instanceof Error ? e : new Error(String(e)));
      }
    }
    const out: Array<WorldSummary | WorldUnavailable> = [];
    for (const w of this.worlds.values()) {
      const r = fetched.get(w.worldId)!;
      try {
        if (r instanceof Error) throw r;
        this.assertNoDomainConflict(w.worldId); // 此时所有声明都已登记
        out.push({
          worldId: w.worldId,
          label: w.label,
          accessMode: r.accessMode,
          ...(r.card
            ? { domain: r.card.domain, source: { system: r.card.source.system, label: r.card.source.label, ...(r.card.source.instance ? { instance: r.card.source.instance } : {}) } }
            : {}),
        });
      } catch (e) {
        // 业务域冲突的说明是给运维看的，可以带上；其他故障一律不带细节
        const reason = e instanceof WorldError && e.code === 'ACCESS_DENIED' && this.domainConflict(w.worldId) ? e.message : undefined;
        out.push({ worldId: w.worldId, label: w.label, unavailable: true as const, ...(reason ? { reason } : {}) });
      }
    }
    return out;
  }

  /** 世界的能力卡片：v1.1 详细卡片，没有时返回 undefined（调用方用 deriveBasicOperations 兜底）。 */
  async card(worldId: string): Promise<WorldCard | undefined> {
    return (await this.capabilities(worldId)).card;
  }

  async capabilities(worldId: string): Promise<WorldCapabilities> {
    const w = this.get(worldId);
    const hit = this.capCache.get(worldId);
    // 缓存命中也要查冲突：冲突可能是另一个世界稍后才暴露的
    if (hit && Date.now() - hit.at < CAPABILITY_TTL_MS) {
      this.assertNoDomainConflict(worldId);
      return hit.caps;
    }
    return this.fetchCapabilities(w);
  }

  /** 取能力、登记业务域声明、再查冲突。 */
  private async fetchCapabilities(w: WorldRegistration): Promise<WorldCapabilities> {
    let caps: WorldCapabilities;
    try {
      caps = parseCapabilities(await w.backend.capabilities());
    } catch (e) {
      throw toWorldError(e, w.worldId);
    }
    this.capCache.set(w.worldId, { at: Date.now(), caps });
    // 先撤掉该世界旧的声明再登记新的（域可能随卡片更新而变）
    for (const set of this.domainClaims.values()) set.delete(w.worldId);
    if (caps.card) {
      const set = this.domainClaims.get(caps.card.domain.id) ?? new Set<string>();
      set.add(w.worldId);
      this.domainClaims.set(caps.card.domain.id, set);
    }
    this.assertNoDomainConflict(w.worldId);
    return caps;
  }

  /** 该世界所在的、被多个世界声明的业务域（没有冲突返回 null）。 */
  private domainConflict(worldId: string): { domain: string; worlds: string[] } | null {
    for (const [domain, set] of this.domainClaims) {
      if (set.has(worldId) && set.size > 1) return { domain, worlds: [...set] };
    }
    return null;
  }

  private assertNoDomainConflict(worldId: string): void {
    const c = this.domainConflict(worldId);
    if (c) {
      throw new WorldError(
        'ACCESS_DENIED',
        `业务域「${c.domain}」被多个世界声明（${c.worlds.join('、')}），已全部拒绝使用：每个业务域只能有一个权威来源，请先下线多余的世界`,
      );
    }
  }

  async observe(worldId: string, req: ObserveRequest): Promise<ObserveResult> {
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
    // v1.1 卡片：必须有对应的读取操作，且不是"来源没有该能力"。
    // source_unavailable 不在这里拦：那只是描述时刻的状态，是否真的读不到由服务端实时判断。
    if (caps.card) {
      const mode = req.selection.id ? 'get' : 'list';
      const ops = caps.card.operations.filter((o) => o.kind === 'observe' && o.objectType === req.selection.type && o.mode === mode);
      if (!ops.some((o) => o.status !== 'not_connected')) {
        throw new WorldError('UNSUPPORTED_CAPABILITY', `该世界未接入「${req.selection.type}」的${mode === 'get' ? '单个读取' : '列表读取'}`);
      }
    }
    try {
      const r = parseObserveResult(await w.backend.observe(req));
      // 把后端游标包成绑定了世界的对外游标
      return { ...r, cursor: r.cursor === null ? null : encodeCursor(worldId, r.cursor) };
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  async subscribe(worldId: string, req: SubscribeRequest): Promise<SubscribeResult> {
    const w = this.get(worldId);
    if (!req?.cursor) throw new WorldError('INVALID_ARGUMENT', 'cursor 必填');
    if (req.limit !== undefined && !(Number.isInteger(req.limit) && req.limit >= 1 && req.limit <= MAX_PAGE)) {
      throw new WorldError('INVALID_ARGUMENT', `limit 须为 1～${MAX_PAGE} 的整数`);
    }
    const backendCursor = decodeCursor(worldId, req.cursor); // 先验游标归属，再碰后端
    const caps = await this.capabilities(worldId);
    if (ACCESS_RANK[caps.accessMode] < ACCESS_RANK.evented || !w.backend.subscribe) {
      throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不支持事件订阅');
    }
    if (caps.card && !caps.card.operations.some((o) => o.kind === 'subscribe' && o.status !== 'not_connected')) {
      throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界未接入事件订阅');
    }
    try {
      const r = parseSubscribeResult(await w.backend.subscribe({ ...req, cursor: backendCursor }));
      return { ...r, nextCursor: encodeCursor(worldId, r.nextCursor) };
    } catch (e) {
      throw toWorldError(e, worldId);
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.worlds.values()].map((w) => w.backend.close()));
    this.worlds.clear();
    this.capCache.clear();
    this.domainClaims.clear();
  }

  private get(worldId: string): WorldRegistration {
    const w = this.worlds.get(worldId);
    if (!w) throw new WorldError('ACCESS_DENIED', '无权访问该世界'); // 不区分"不存在"与"无权"
    return w;
  }
}
