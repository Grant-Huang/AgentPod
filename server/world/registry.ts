/**
 * WorldRegistry：世界注册表 + 统一入口。
 *
 * 所有对世界的访问（Agent 工具、HTTP 接口、DAG 节点）都只走这里，这里统一做：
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
  async list(): Promise<Array<WorldSummary | { worldId: string; label: string; unavailable: true }>> {
    const out = [];
    for (const w of this.worlds.values()) {
      try {
        const caps = await this.capabilities(w.worldId);
        out.push({ worldId: w.worldId, label: w.label, accessMode: caps.accessMode });
      } catch {
        out.push({ worldId: w.worldId, label: w.label, unavailable: true as const });
      }
    }
    return out;
  }

  async capabilities(worldId: string): Promise<WorldCapabilities> {
    const w = this.get(worldId);
    const hit = this.capCache.get(worldId);
    if (hit && Date.now() - hit.at < CAPABILITY_TTL_MS) return hit.caps;
    try {
      const caps = parseCapabilities(await w.backend.capabilities());
      this.capCache.set(worldId, { at: Date.now(), caps });
      return caps;
    } catch (e) {
      throw toWorldError(e, worldId);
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
  }

  private get(worldId: string): WorldRegistration {
    const w = this.worlds.get(worldId);
    if (!w) throw new WorldError('ACCESS_DENIED', '无权访问该世界'); // 不区分"不存在"与"无权"
    return w;
  }
}
