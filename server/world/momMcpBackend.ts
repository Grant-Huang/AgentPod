/**
 * MOM-MCP 后端：把 MOM-MCP 的"只读世界通道"接成一个世界。
 *
 * 对应的启动方式（由部署配置给出，AgentPod 不关心其内部）：
 *   mom-mcp stdio --world-read-only --world-read-run <run_id> --db <db> \
 *     --production-site <site> --production-settings-db <settings_db>
 * 该通道只暴露只读工具，并且只绑定一个 run；读别的 run 会被对方拒绝。
 *
 * 为什么不用通用映射表：MOM-MCP 的业务读取要经网关工具 `call_tool` 间接调用，
 * 一次 Observe 需要多次调用（取游标 + 翻页），所以单独写成组合式后端。
 *
 * 用到的对方工具（均为只读）：
 *   get_run        → 运行元数据：clock、event_cursor、closed 等
 *   call_tool      → 代调业务读工具 list_work_orders / get_work_order
 *   read_events    → 按整数游标分页读已交付事件
 * 受信控制类工具（advance_to、open_from_base、call_tool 的写动作……）永远不在这里调用。
 */
import type { WorldBackend } from './backend.ts';
import { WorldError, type WorldErrorCode } from './errors.ts';
import type { McpToolCaller } from './mcpBackend.ts';
import type {
  ObserveRequest,
  ObserveResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
  WorldEvent,
  WorldObject,
} from './types.ts';

export interface MomMcpOptions {
  /** 该连接绑定的运行 ID */
  runId: string;
  /** 默认每次 Observe 返回的工单上限 */
  defaultLimit?: number;
  /** 测试用：可注入时钟 */
  now?: () => Date;
}

const LIST_PAGE = 100; // 对方 list_work_orders 单页上限
const EVENT_PAGE = 100; // 对方 read_events 单页上限

/** 对方业务失败（structuredContent 里 ok:false）→ 统一错误码。code 只取大写下划线形式，防止夹带别的内容。 */
function failure(res: Record<string, unknown>, tool: string): WorldError {
  const raw = typeof res.code === 'string' && /^[A-Z_]{1,64}$/.test(res.code) ? res.code : 'UNKNOWN';
  const map: Record<string, WorldErrorCode> = {
    INVALID_CURSOR: 'CURSOR_EXPIRED',
    INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  };
  return new WorldError(map[raw] ?? 'WORLD_UNAVAILABLE', `工具「${tool}」失败（${raw}）`);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class MomMcpBackend implements WorldBackend {
  private readonly now: () => Date;

  constructor(
    private readonly caller: McpToolCaller,
    private readonly opts: MomMcpOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  /**
   * 能力是固定的：绑定 run 的只读通道 = 可观测 + 可订阅，没有写。
   * 快照由多次调用拼成，与游标不是同一边界，故声明 per_source；
   * 好处是消费者按 event id 去重即可，重复交付不会重复生效。
   */
  async capabilities(): Promise<WorldCapabilities> {
    return {
      accessMode: 'evented',
      objectTypes: ['run', 'work_order'],
      eventKinds: [], // 事件种类随场景变化，不在此限定
      snapshotConsistency: 'per_source',
      actions: [],
    };
  }

  async observe(req: ObserveRequest): Promise<ObserveResult> {
    // 先读 run（含事件游标），再读业务数据：
    // 若期间有新事件，游标会早于数据 → 续读时可能重复收到已体现在快照里的事件，靠 event id 去重；
    // 反过来则会漏事件，所以必须是这个顺序。
    const run = await this.tool('get_run', { run_id: this.opts.runId });
    const clock = typeof run.clock === 'number' ? run.clock : undefined;
    const cursor = typeof run.event_cursor === 'number' ? String(run.event_cursor) : null;
    const observedAt = this.now().toISOString();

    let objects: WorldObject[];
    switch (req.selection.type) {
      case 'run':
        objects = [
          {
            ref: { type: 'run', id: this.opts.runId },
            // 只放公开的运行元数据，其余字段（如内部游标）不外露
            state: {
              scenario_id: run.scenario_id,
              version: run.version,
              closed: run.closed,
              clock: run.clock,
            },
            observedAt,
          },
        ];
        break;
      case 'work_order':
        objects = req.selection.id
          ? await this.getWorkOrder(req.selection.id, observedAt)
          : await this.listWorkOrders(req.limit ?? this.opts.defaultLimit ?? 50, observedAt);
        break;
      default:
        throw new WorldError('UNSUPPORTED_CAPABILITY', `该世界不提供对象类型「${req.selection.type}」`);
    }
    return { objects, asOf: observedAt, cursor, consistency: 'per_source', clock };
  }

  async subscribe(req: SubscribeRequest): Promise<SubscribeResult> {
    // 对方游标是非负整数；不是整数的一律当作过期
    if (!/^\d+$/.test(req.cursor)) throw new WorldError('CURSOR_EXPIRED', '游标无效');
    const limit = Math.min(req.limit ?? EVENT_PAGE, EVENT_PAGE);
    const res = await this.tool('read_events', { run_id: this.opts.runId, after: Number(req.cursor), limit });
    if (!Array.isArray(res.events) || typeof res.event_cursor !== 'number') {
      throw new WorldError('INVALID_SOURCE_RESPONSE', 'read_events 返回不符合预期');
    }
    const events: WorldEvent[] = res.events.map((e: unknown) => {
      if (!isObj(e) || typeof e.cursor !== 'number' || typeof e.kind !== 'string') {
        throw new WorldError('INVALID_SOURCE_RESPONSE', '事件结构不符合预期');
      }
      return {
        // 对方事件没有独立 ID：用 run + 游标位置构造稳定 ID（同一位置永远是同一事件）
        id: `${this.opts.runId}:${e.cursor}`,
        kind: e.kind,
        // 对方只有虚拟分钟，没有 UTC 时间：放进 clock，不伪造 occurredAt
        clock: typeof e.minute === 'number' ? e.minute : undefined,
        payload: isObj(e.payload) ? e.payload : { value: e.payload ?? null },
      };
    });
    // 空页时 event_cursor 等于入参 after：游标不回退
    return { events, nextCursor: String(res.event_cursor) };
  }

  close(): Promise<void> {
    return this.caller.close();
  }

  // ───────────── 内部 ─────────────

  /** 调一个工具；对方业务失败（ok:false）统一转成 WorldError。 */
  private async tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await this.caller.callTool(name, args);
    if (!isObj(res)) throw new WorldError('INVALID_SOURCE_RESPONSE', `工具「${name}」返回不是对象`);
    if (res.ok === false) throw failure(res, name);
    return res;
  }

  /** 经网关 call_tool 代调业务读工具。 */
  private business(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.tool('call_tool', { run_id: this.opts.runId, name, arguments: args });
  }

  private async getWorkOrder(id: string, observedAt: string): Promise<WorldObject[]> {
    try {
      const r = await this.business('get_work_order', { work_order: id });
      return [this.orderObject(r, observedAt)];
    } catch (e) {
      // 查无此单：返回空，不区分"不存在"与"不可见"，不泄露存在性
      if (e instanceof WorldError && e.message.includes('WORK_ORDER_NOT_FOUND')) return [];
      throw e;
    }
  }

  /** 翻页读取，直到凑够 limit 或没有下一页。 */
  private async listWorkOrders(limit: number, observedAt: string): Promise<WorldObject[]> {
    const out: WorldObject[] = [];
    let after: string | undefined;
    while (out.length < limit) {
      const args: Record<string, unknown> = { limit: Math.min(LIST_PAGE, limit - out.length) };
      if (after) args.after_work_order = after;
      const r = await this.business('list_work_orders', args);
      if (!Array.isArray(r.orders)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'list_work_orders 返回不符合预期');
      for (const o of r.orders) out.push(this.orderObject(o, observedAt));
      const next = r.next_after_work_order;
      if (typeof next !== 'string' || r.orders.length === 0) break; // 末页：next 为 null
      after = next;
    }
    return out;
  }

  private orderObject(o: unknown, observedAt: string): WorldObject {
    if (!isObj(o) || typeof o.work_order !== 'string') {
      throw new WorldError('INVALID_SOURCE_RESPONSE', '工单结构不符合预期');
    }
    const { ok: _ok, ...state } = o; // 去掉网关的 ok 标记，其余字段原样透传
    return { ref: { type: 'work_order', id: o.work_order }, state, observedAt };
  }
}
