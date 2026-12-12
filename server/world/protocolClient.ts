/**
 * World Protocol 客户端：AgentPod 侧唯一需要的"世界后端"。
 *
 * 一个连接 = 一个世界。"这个世界背后是什么系统、用哪个运行、怎么翻译各家 MES 的字段"
 * 全部由世界服务（如 MOM-MCP）在内部消化；AgentPod 只说 world.describe / world.observe / world.subscribe。
 * 因此这里没有任何具体系统的名字、工具名或字段映射。
 */
import type { WorldBackend } from './backend.ts';
import type { McpToolCaller } from './mcpBackend.ts';
import type {
  ObserveRequest,
  ObserveResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';
import {
  decodeDescribe,
  decodeObserve,
  decodeSubscribe,
  encodeObserve,
  encodeSubscribe,
  WORLD_PROTOCOL_TOOLS as T,
} from './wire.ts';

export class McpWorldClient implements WorldBackend {
  /** 是否实现订阅在握手（describe）之后才知道；Registry 按能力档位拦截，这里恒提供方法 */
  readonly subscribe = async (req: SubscribeRequest): Promise<SubscribeResult> =>
    decodeSubscribe(await this.caller.callTool(T.subscribe, encodeSubscribe(req)));

  constructor(private readonly caller: McpToolCaller) {}

  async capabilities(opts?: { ignoreCard?: boolean }): Promise<WorldCapabilities> {
    return decodeDescribe(await this.caller.callTool(T.describe, {}), opts);
  }

  async observe(req: ObserveRequest): Promise<ObserveResult> {
    return decodeObserve(await this.caller.callTool(T.observe, encodeObserve(req)));
  }

  close(): Promise<void> {
    return this.caller.close();
  }
}
