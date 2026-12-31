/** 一次 Native 运行开始后就不再变化的输入与路由结果。 */
import type {
  GatewaySettings,
  SessionContextConfig,
  SkillToolId,
  StreamEvent,
  TableProfile,
  UploadedDocumentContext,
  SkillDefinition,
} from '../../src/shared/types.ts';
import type { buildCognitivePromptBlocks } from '../cognition.ts';
import type { getWorkbookSession } from '../excelToSql.ts';
import type { documentOutput, documentOutputs, FileFormat } from '../exec/documentPlan.ts';
import type { QueryRecord } from '../exec/queryReuse.ts';
import type { PptxRequest } from '../pptxRequest.ts';
import type { NewsPlan } from './newsEvidence.ts';
import type { SmallModelRoutingResult } from './route.ts';

/** runHarnessSession 的入参 */
export interface HarnessParams {
  suggestFollowUps?: boolean;
  tokenLimit?: number;
  /** 任务总超时的时刻（毫秒时间戳）；回答写好后的核对要在这之前收尾 */
  deadlineAt?: number;
  feedback?: (progress?: string) => string;
  checkpoint?: import('../exec/runner.ts').ChatInput['checkpoint'];
  /** 追问合并重做时旧任务的产出摘要 */
  previous?: string;
  saveDraft?: (content: string) => void;
  /** 只用 checkpoint 里的定稿导出这些格式 */
  exportAs?: FileFormat[];
  /** 导出前先在定稿上做局部修改 */
  editFinal?: { confirmed: boolean };
  /** 旧任务留下的查询记录 / 本次成功查询的记录处（见 exec/queryReuse.ts） */
  reusedQueries?: QueryRecord[];
  queryLog?: QueryRecord[];
  workbookId?: string;
  docIds?: string[];
  videoDocId?: string;
  publicDocIds?: string[];
  siteReview?: import('../exec/runner.ts').ChatInput['siteReview'];
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  emit: (ev: StreamEvent) => void;
  /** 取消/超时/预算信号：在每轮模型调用与每次工具调用前检查，抛出 TaskAbortedError */
  signal?: AbortSignal;
  /** none：本轮不使用企业资产，服务端去掉世界工具，并丢掉历史里的助手回答 */
  enterpriseAssets?: 'auto' | 'none';
  /** 上游路由（如 Direct）传递给 Native 的交接摘要 */
  handoffContext?: string;
  /** 早期对话的滚动结构化摘要 */
  rollingSummary?: string;
}

export interface HarnessContext {
  params: HarnessParams;
  prompt: string;
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  emit: (ev: StreamEvent) => void;
  signal?: AbortSignal;
  enterpriseAssets: 'auto' | 'none';
  workbookId?: string;
  session: ReturnType<typeof getWorkbookSession> | null;
  tables: TableProfile[];
  reading?: string;
  readingDelivery?: { count: number; sources: import('./readingReport.ts').ReadingSource[]; compact: (room: number) => string };
  auditReading?: (draft: string) => string[];
  pageEvidence?: string;
  docs: UploadedDocumentContext[];
  enabledSkills: SkillDefinition[];
  /** 把指令注入提示词的技能；A/B 对照关闭技能指令时为空 */
  promptSkills: SkillDefinition[];
  routeDecision: SmallModelRoutingResult;
  routeSimulation?: boolean;
  routeSources?: Awaited<ReturnType<typeof import('../world/approvedRoute.ts').routeSources>>;
  enabledTools: SkillToolId[];
  /** 能否联网、新闻回答是否必须有来源 */
  news: NewsPlan;
  output: ReturnType<typeof documentOutput>;
  outputs: ReturnType<typeof documentOutputs>;
  pptxRequest?: PptxRequest;
  /** 固定品牌 PPTX 的正文页数 */
  fixedBrand?: number;
  cognitiveBlocks: CognitiveBlocks;
  /** 设备清单：按来源、能力、读取、表格分步提供工具 */
  deviceList: boolean;
  /** 长文交付：资料准备有预算，用完就只生成文件 */
  longDelivery: boolean;
  maxSteps: number;
  sqlErrorThreshold: number;
}

/** 提示词里的记忆、协作原则与偏好；不使用企业资产时为空 */
export type CognitiveBlocks = Pick<ReturnType<typeof buildCognitivePromptBlocks>, 'stableHeader' | 'dynamicMemoryBlock'>;
