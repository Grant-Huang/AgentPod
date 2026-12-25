/**
 * World Protocol 客户端：AgentPod 侧唯一需要的"世界后端"。
 *
 * 一个连接 = 一个世界。"这个世界背后是什么系统、用哪个运行、怎么翻译各家 MES 的字段"
 * 全部由世界服务（如 MOM-MCP）在内部消化；AgentPod 只说 world.describe / world.observe / world.subscribe。
 * 因此这里没有任何具体系统的名字、工具名或字段映射。
 */
import { WorldError } from './errors.ts';
import { ACCESS_RANK } from './types.ts';
import type { WorldBackend } from './backend.ts';
import type { McpToolCaller } from './mcpCommon.ts';
import type {
  ObserveRequest,
  ObserveResult,
  QueryRequest,
  QueryResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';
import type { EvidencePack, EvidencePage, EvidenceRequestItem } from './evidence.ts';
import {
  decodeDescribe,
  decodeObserve,
  decodePrepareEvidence,
  decodeQuery,
  decodeReadEvidence,
  decodeSubscribe,
  encodeObserve,
  encodePrepareEvidence,
  encodeQuery,
  encodeReadEvidence,
  encodeSubscribe,
  type EvidenceReadRequest,
  WORLD_EVIDENCE_TOOLS as E,
  WORLD_PROTOCOL_TOOLS as T,
} from './wire.ts';

export function checkProtocolTools(caps: WorldCapabilities, tools: string[]): void {
  const required: string[] = [T.describe, T.observe];
  if (ACCESS_RANK[caps.accessMode] >= ACCESS_RANK.evented) required.push(T.subscribe);
  if (caps.card?.operations.some((op) => op.kind === 'query')) required.push(T.query);
  if (caps.card?.evidence) required.push(E.prepare, E.read);
  for (const name of required) {
    if (!tools.includes(name)) throw new WorldError('INVALID_SOURCE_RESPONSE', `世界缺少必需工具 ${name}`);
  }
}

export class McpWorldClient implements WorldBackend {
  private readonly caller: McpToolCaller;

  /** 是否实现订阅在握手（describe）之后才知道；Registry 按能力档位拦截，这里恒提供方法 */
  readonly subscribe = async (req: SubscribeRequest): Promise<SubscribeResult> =>
    decodeSubscribe(await this.caller.callTool(T.subscribe, encodeSubscribe(req)));

  constructor(caller: McpToolCaller) {
    this.caller = caller;
  }

  async capabilities(opts?: { ignoreCard?: boolean }): Promise<WorldCapabilities> {
    return decodeDescribe(await this.caller.callTool(T.describe, {}), opts);
  }

  async observe(req: ObserveRequest): Promise<ObserveResult> {
    return decodeObserve(await this.caller.callTool(T.observe, encodeObserve(req)));
  }

  /**
   * 调用一项 query 操作（v1.2）。这里只做传输与回包校验；
   * 操作是否存在、参数是否合法、是否被策略关闭，由 Registry 在发出前检查（后续步骤）。
   */
  async query(req: QueryRequest): Promise<QueryResult> {
    return decodeQuery(await this.caller.callTool(T.query, encodeQuery(req)), req.operation);
  }

  async prepareEvidence(items: EvidenceRequestItem[]): Promise<EvidencePack> {
    return decodePrepareEvidence(await this.caller.callTool(E.prepare, encodePrepareEvidence(items)), items);
  }

  async readEvidence(req: EvidenceReadRequest): Promise<EvidencePage> {
    return decodeReadEvidence(await this.caller.callTool(E.read, encodeReadEvidence(req)), req);
  }

  close(): Promise<void> {
    return this.caller.close();
  }
}
