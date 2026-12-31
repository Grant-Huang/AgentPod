/**
 * Agent Runner 抽象。Native / Pi 各自实现，TaskManager 只依赖该接口。
 */
import type {
  ExecutionTier,
  GatewaySettings,
  SessionContextConfig,
  StreamEvent,
  TaskRecord,
} from '../../src/shared/types.ts';

/** 一次用户消息对应的执行输入（持久化以支持重试/恢复） */
export interface ChatInput {
  suggestFollowUps?: boolean;
  directUsage?: import('../../src/shared/types.ts').TokenUsage;
  /** Private task persistence only. */
  checkpoint?: { docs: import('../../src/shared/types.ts').UploadedDocumentContext[]; draft?: string; notes?: string;
    /** 取得的写作素材；重试和追问重做时沿用。含业务系统数据时不写进任务文件 */
    materials?: import('./materials.ts').Materials;
    /** 提问里说明的情况；排在素材后面，引用编号靠它对上 */
    stated?: import('./statedFacts.ts').StatedFacts;
    /** 这次更正了哪几条说明；存定稿时用来改原提问，不随定稿保存 */
    corrected?: import('./statedFacts.ts').StatedChange[] };
  attemptStartTokens?: number;
  /** 本任务留下或沿用的定稿（见 finalDraft.ts） */
  finalId?: string;
  /** 只用 checkpoint 里的定稿导出这些格式，不改正文 */
  exportAs?: import('./documentPlan.ts').FileFormat[];
  /** 先按提问在定稿上做局部修改，再按 exportAs 导出；confirmed 表示用户看过资料后仍要求修改（见 finalEdit.ts） */
  editFinal?: { confirmed: boolean };
  /** 定稿对应的原提问；导出任务自己的提问只有“再给我一份 PPT” */
  finalPrompt?: string;
  /** 所属的 A/B 对照轮次；排队、重试、重启后执行时据此恢复写入拦截（见 sharedResults.ts） */
  compare?: import('../sharedResults.ts').RunScope;
  workbookId?: string;
  docIds: string[];
  videoDocId?: string;
  siteDocIds?: string[];
  siteReview?: { total: number; resume: boolean; status: boolean };
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  enterpriseAssets?: 'auto' | 'none';
  /** 上游路由（Direct / Native）传递给执行层的交接摘要 */
  handoff?: string;
  /** 追问合并重做时，被取代任务的产出摘要（见 reuse.ts） */
  previous?: string;
  /** 早期对话的滚动结构化摘要（与近期 history 搭配使用） */
  rollingSummary?: string;
}

export interface RunnerContext {
  task: TaskRecord;
  runId: string;
  input: ChatInput;
  /** 事件统一经 TaskManager 记录（序号、输出部件、Token 计量、预算检查）后分发给订阅者 */
  emit: (ev: StreamEvent) => void;
  /** 取消 / 超时 / 预算耗尽信号，Runner 需在安全点调用 throwIfAborted */
  signal: AbortSignal;
  /** 从上一层升级而来时的交接摘要 */
  handoff?: string;
  saveDraft?: (content: string) => void;
  /** 旧任务留下的查询记录（追问合并重做，见 queryReuse.ts） */
  reusedQueries?: import('./queryReuse.ts').QueryRecord[];
  /** 本任务成功的查询记到这里，供之后的追问复用；只在内存 */
  queryLog?: import('./queryReuse.ts').QueryRecord[];
}

export type RunnerResult =
  | { outcome: 'completed' }
  /** Runner 判断任务超出自身能力，请求升级；TaskManager 会开启新的 Agent Run */
  | { outcome: 'upgrade'; to: 'pi'; reason: string; handoff?: string };

export interface AgentRunner {
  readonly tier: ExecutionTier;
  /** Pi 未接入时返回 false，路由会降级到 Native */
  isAvailable(): boolean;
  run(ctx: RunnerContext): Promise<RunnerResult>;
}
