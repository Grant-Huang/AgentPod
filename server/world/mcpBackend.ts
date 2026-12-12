/**
 * MCP 后端：把任意提供 MCP 工具的外部系统接成一个"世界"。
 *
 * 通用性来自"映射表"而不是写死某个系统：配置里声明
 *   Observe / Subscribe 各对应对方的哪个工具、请求怎么转成工具参数、结果怎么转回统一结构。
 * 对方如果本来就按本契约的形状返回，映射可以省略（直接透传，由 Registry 校验）。
 *
 * 传输层（stdio 子进程 / HTTP）通过 McpToolCaller 注入，本文件不依赖具体 MCP SDK：
 *   - 便于用假实现做单元测试；
 *   - 真实的 stdio 传输是下一步（见 docs/WORLD_ADAPTER.md §9）。
 */
import type { WorldBackend } from './backend.ts';
import { WorldError } from './errors.ts';
import type { ToolInfo } from './mcpCommon.ts';
import type {
  ObserveRequest,
  ObserveResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';

/** 最小的 MCP 调用抽象：调用一个工具，返回其结构化结果（structuredContent）。 */
export interface McpToolCaller {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** 列出对方暴露的工具名（用于协议一致性检查）；不支持的传输可不实现 */
  listTools?(): Promise<string[]>;
  /** 同上，但带 readOnlyHint 注解（一致性检查 C19 用）；不支持的传输可不实现 */
  listToolInfos?(): Promise<ToolInfo[]>;
  close(): Promise<void>;
}

/** 一个操作到一个 MCP 工具的映射。 */
export interface ToolMapping<Req, Res> {
  /** 对方系统的工具名 */
  tool: string;
  /** 统一请求 → 工具参数；省略时原样传入 */
  toArgs?: (req: Req) => Record<string, unknown>;
  /** 工具结果 → 统一结果；省略时视为已是统一形状 */
  fromResult?: (raw: unknown) => Res;
}

export interface McpBackendConfig {
  /** 能力声明：直接写在配置里，或从对方某个工具读取 */
  capabilities: WorldCapabilities | ToolMapping<void, WorldCapabilities>;
  observe: ToolMapping<ObserveRequest, ObserveResult>;
  /** 不配置 = 该世界不支持订阅 */
  subscribe?: ToolMapping<SubscribeRequest, SubscribeResult>;
}

/** 调用一个映射：参数转换 → 调工具 → 结果转换；调用失败统一成 WORLD_UNAVAILABLE（不带原始文案）。 */
async function invoke<Req, Res>(
  caller: McpToolCaller,
  m: ToolMapping<Req, Res>,
  req: Req,
): Promise<Res> {
  let raw: unknown;
  try {
    raw = await caller.callTool(m.tool, m.toArgs ? m.toArgs(req) : ((req ?? {}) as Record<string, unknown>));
  } catch (e) {
    if (e instanceof WorldError) throw e;
    throw new WorldError('WORLD_UNAVAILABLE', `工具「${m.tool}」调用失败`, e);
  }
  return m.fromResult ? m.fromResult(raw) : (raw as Res);
}

export class McpWorldBackend implements WorldBackend {
  /** 只有配置了 subscribe 才挂上这个方法，Registry 据此判断"是否实现" */
  subscribe?: (req: SubscribeRequest) => Promise<SubscribeResult>;
  private readonly caller: McpToolCaller;
  private readonly cfg: McpBackendConfig;

  constructor(
    caller: McpToolCaller,
    cfg: McpBackendConfig,
  ) {
    this.caller = caller;
    this.cfg = cfg;
    const sub = cfg.subscribe;
    if (sub) this.subscribe = (req) => invoke(this.caller, sub, req);
  }

  capabilities(): Promise<WorldCapabilities> {
    const c = this.cfg.capabilities;
    if ('tool' in c) return invoke(this.caller, c, undefined as void);
    return Promise.resolve(c);
  }

  observe(req: ObserveRequest): Promise<ObserveResult> {
    return invoke(this.caller, this.cfg.observe, req);
  }

  close(): Promise<void> {
    return this.caller.close();
  }
}
