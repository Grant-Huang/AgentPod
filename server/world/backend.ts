/**
 * World Registry 使用的协议接口。
 *
 * 生产由 World Client 实现，厂商字段和状态映射归外部世界服务。
 * 能力校验、游标绑定、错误规整由 WorldRegistry 统一做，后端不必重复。
 * 可选方法没实现 = 该世界不支持（Registry 会先按 accessMode 拦截，再按是否实现拦截）。
 */
import type { EvidencePack, EvidencePage, EvidenceRequestItem } from './evidence.ts';
import type { EvidenceReadRequest } from './wire.ts';
import type {
  Execution,
  ExecuteRequest,
  ObserveRequest,
  ObserveResult,
  Proposal,
  ProposeRequest,
  QueryRequest,
  QueryResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';

export interface WorldBackend {
  /** 读取能力声明（可缓存，由 Registry 决定刷新时机） */
  capabilities(): Promise<WorldCapabilities>;
  observe(req: ObserveRequest): Promise<ObserveResult>;
  /** evented 及以上才需要实现 */
  subscribe?(req: SubscribeRequest): Promise<SubscribeResult>;
  /** 卡片声明了 query 操作才需要实现（v1.2） */
  query?(req: QueryRequest): Promise<QueryResult>;
  /** 卡片声明了证据包才需要实现 */
  prepareEvidence?(items: EvidenceRequestItem[]): Promise<EvidencePack>;
  readEvidence?(req: EvidenceReadRequest): Promise<EvidencePage>;
  /** writable 才需要实现（第二阶段） */
  propose?(req: ProposeRequest): Promise<Proposal>;
  execute?(req: ExecuteRequest): Promise<Execution>;
  confirm?(executionId: string): Promise<Execution>;
  /** 释放连接 / 子进程 */
  close(): Promise<void>;
}
