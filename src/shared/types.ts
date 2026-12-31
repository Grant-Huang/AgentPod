import type { EvidenceManifest, EvidenceTrace } from './evidenceManifest.ts';
import type { StepBudget, StepRuntime } from './stepRuntime.ts';
import type { RouteMetrics, RouteTransition, RoutingRuleId } from './routingReport.ts';
import type { ScenarioComponent } from './scenarioShiftCapacity.ts';
import type { DesktopDesignConfig, DesktopDesignRound, DesktopDesignTurn } from './desktopTypes';
import type { DesktopDesignSpec } from './desktopSpec';
import type { TotalRow } from './totalRows';

export type ProviderId =
  | 'gemini'
  | 'groq'
  | 'nvidia'
  | 'zhipu'
  | 'deepseek'
  | 'minimax'
  | 'local'
  | 'custom';

/** 统一的思考强度；各模型支持的子集与实际请求写法由 server/model-capabilities.json 声明 */
export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high' | 'max';
/** 'default' = 按档位默认（轻量关闭 / 重推理 high），并受模型能力约束 */
export type ThinkingSetting = 'default' | ThinkingEffort;

export interface ModelEndpointConfig {
  provider: ProviderId;
  modelId: string;
  baseUrl?: string;
  label?: string;
  /** 思考强度；缺省等同 'default' */
  thinking?: ThinkingSetting;
  /** 模型的上下文窗口（Token）。不填时本地服务尝试自动读取，仍读不到按固定分量处理 */
  contextWindow?: number;
}

// 轻量档可复用重推理服务的地址，执行档位与思考设置保持不变。
export function localAddressTier(tier: 'lightweight' | 'escalation', modelId: string) {
  return modelId === 'qwen4-35b-a3b' ? 'escalation' : tier;
}

export function changeLightweightLocalModel(
  value: ModelEndpointConfig,
  modelId: string,
  urls: ProviderStatus['defaultBaseUrls'],
): ModelEndpointConfig {
  const useDefault = !value.baseUrl || value.baseUrl === urls?.lightweight || value.baseUrl === urls?.escalation;
  return { ...value, modelId, label: modelId, baseUrl: useDefault ? undefined : value.baseUrl };
}

/** 整体执行路由策略：auto（三阶段自动）、direct_plus（Direct 先确认再转 Native/Pi）、pi（直接 Pi 处理） */
export type RoutingStrategy = 'auto' | 'direct_plus' | 'pi';

/** 路由策略的展示名 */
export const ROUTING_STRATEGY_LABEL: Record<RoutingStrategy, string> = {
  auto: 'auto（三阶段：Direct → Native → Pi）',
  direct_plus: 'direct_plus（Direct 确认与复合意图判断）',
  pi: 'pi（直接交由 Pi 处理全部问题）',
};

/** 校验路由策略：设置来自浏览器存储或请求体，缺失或不认识的值一律按默认的 auto 处理 */
export function normalizeRoutingStrategy(raw: unknown): RoutingStrategy {
  return raw === 'direct_plus' || raw === 'pi' ? raw : 'auto';
}

/** Pi 思考强度覆盖：auto 表示沿用升级档模型能力声明 */
export type PiThinkingOverride = 'auto' | 'off' | 'low' | 'medium' | 'high';

/** Pi Agent 可在配置页面调整的关键参数 */
export interface PiConfig {
  prices?: import('./tokenUsage.ts').TokenPrices;
  maxCost?: number;
  /** 思考强度：auto=按升级档模型能力声明，其余显式覆盖（主要对 Gemini 生效） */
  thinkingLevel: PiThinkingOverride;
  /** 工具调用步数上限（1–100，默认 50） */
  maxSteps: number;
  /** Token 预算上限（默认 500000） */
  maxTokens: number;
  /** 总超时时间（分钟，默认 30） */
  timeoutMinutes: number;
  /** 网关错误自动重试次数（0–5，默认 2） */
  maxRetries: number;
  /** 是否启用上下文自动压缩（默认 true） */
  compactionEnabled: boolean;
  /** 可选系统提示词覆盖（留空则使用默认提示词） */
  systemPrompt?: string;
}

export const DEFAULT_PI_CONFIG: PiConfig = {
  thinkingLevel: 'auto',
  maxSteps: 50,
  maxTokens: 500_000,
  timeoutMinutes: 30,
  maxRetries: 2,
  compactionEnabled: true,
  systemPrompt: '',
};

/** 服务端返回的 Pi 运行环境只读状态（安全边界由服务端环境变量控制） */
export interface PiRuntimeStatus {
  available: boolean;
  disabledByEnv: boolean;
  sandboxMode: 'docker' | 'tempdir';
  enableHostBash: boolean;
  dockerImage: string;
  dockerNetwork: 'none' | 'bridge';
}

export interface GatewaySettings {
  tokenPolicy?: import('./tokenPolicy.ts').TokenPolicy;
  timeouts?: import('./executionLimits.ts').TimeoutSettings;
  lightweight: ModelEndpointConfig;
  escalation: ModelEndpointConfig;
  /** Native 执行模型（起步模型与分章写作）；留空时沿用 lightweight。熔断后仍升级到 escalation */
  native?: ModelEndpointConfig;
  /** Agent（Pi）执行模型；留空时默认沿用 escalation（复杂任务模型） */
  agent?: ModelEndpointConfig;
  /** 全局默认评审模型（A/B 评审）；留空时默认沿用 escalation（复杂任务模型） */
  judge?: ModelEndpointConfig;
  /** 桌面设计模型（设计对话、字段复核、页面生成）；留空时默认沿用 escalation（复杂任务模型） */
  desktop?: ModelEndpointConfig;
  maxSteps: number;
  sqlErrorThreshold: number;
  autoEscalate: boolean;
  /** 默认执行路由策略（缺省 'auto' = 三阶段自动路由） */
  routingStrategy?: RoutingStrategy;
  /** Pi Agent 关键参数配置（缺省按 DEFAULT_PI_CONFIG / 环境变量） */
  pi?: PiConfig;
  /**
   * A/B 对照开关（仅用于对比会话的组合 B，默认都不开）：
   * - disableSkillInstructions：不把命中技能的"指令文本"注入系统提示。路由与工具集保持不变，
   *   这样两侧只差"技能指令"这一个变量。
   * - disableDag：不走 DAG 状态机（路由与执行都跳过 DAG 匹配），回到常规工作流。
   */
  disableSkillInstructions?: boolean;
  disableDag?: boolean;
  /**
   * 分章写作与逐句核对的请求顺序（对照开关，缺省 task_first）：
   * - task_first：任务说明在前，原文在后；
   * - shared_first：各章共用的主线与目录在前，任务与格式放最后，便于服务端复用前缀缓存。
   */
  writingPromptOrder?: WritingPromptOrder;
  /** 分析原因、给建议和写短报告时，先取数并检查，再用不带工具的单独一次调用写分析。缺省关闭 */
  splitAnalysis?: boolean;
  /** 分章写作用哪套流程：缺省为原流程；small 为针对自部署小模型调整的独立流程（server/exec/small/），评测中，默认关闭 */
  writingFlow?: 'small';
}

export type WritingPromptOrder = 'task_first' | 'shared_first';

export interface TokenUsage {
  newInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ModelTokenRecord extends TokenUsage {
  provider: ProviderId;
  modelId: string;
  tier: 'lightweight' | 'escalation';
  calls: number;
}

export interface GlobalUsageStats {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalRequests: number;
  byModel: Record<string, ModelTokenRecord>;
  updatedAt: string;
}

export interface SessionContextConfig {
  /** Per-turn desktop source selection. Server access policy still applies. */
  desktopWorldIds?: string[];
  /** 画布最近读取的数据，随这一次提问带入 */
  desktopCanvas?: string;
  customInstructions: string;
  disabledTables: string[];
  tableNotes: Record<string, string>;
  historyWindow: number;
}

export type ChatFontSize = 'xs' | 'sm' | 'base' | 'lg';

export type RuntimeKeyId =
  | 'TAVILY_API_KEY'
  | 'GROQ_API_KEY'
  | 'NVIDIA_API_KEY'
  | 'ZHIPU_API_KEY'
  | 'DEEPSEEK_API_KEY'
  | 'MINIMAX_API_KEY';

export interface KeyConnectionStatus {
  keyId: RuntimeKeyId | 'GEMINI_API_KEY';
  label: string;
  category: 'search' | 'llm';
  configured: boolean;
  source: 'env' | 'settings' | 'none';
  maskedPreview?: string;
  editableInUi: boolean;
  hint: string;
  /** 最近一次保存前有效性测试是否通过（且与当前生效密钥指纹一致） */
  verified?: boolean;
  verifiedAt?: string;
}

export interface ProviderStatus {
  provider: ProviderId;
  label: string;
  description: string;
  configured: boolean;
  envVarName: string;
  requiresKey: boolean;
  defaultBaseUrl: string;
  /** 仅 local：按档位区分的默认地址（轻量 / 升级各一个端口） */
  defaultBaseUrls?: { lightweight: string; escalation: string };
  suggestedSmallModels: string[];
  suggestedLargeModels: string[];
}

export interface ColumnProfile {
  name: string;
  originalName: string;
  sqlType: 'INTEGER' | 'REAL' | 'TEXT';
  nonNullCount: number;
  sampleValues: (string | number | null)[];
}

export interface TableProfile {
  tableName: string;
  sheetName: string;
  rowCount: number;
  columns: ColumnProfile[];
  previewRows: Record<string, string | number | null>[];
  /** 疑似合计行；没有就不带这个字段 */
  totalRows?: TotalRow[];
}

export interface WorkbookSummary {
  workbookId: string;
  fileName: string;
  createdAt: string;
  tables: TableProfile[];
  initialSuggestions: string[];
}

export interface FinancialTable {
  page: number;
  columns: string[];
  rows: { label: string; cells: ({ raw: string; value: number | null } | null)[] }[];
}

export interface UploadedDocumentContext {
  financialTables?: FinancialTable[];
  docId: string;
  fileName: string;
  fileType: 'txt' | 'md' | 'docx' | 'pptx' | 'pdf' | 'csv' | 'json' | 'html';
  sizeBytes: number;
  charCount: number;
  sectionCount?: number;
  excerpt: string;
  fullText: string;
  uploadedAt: string;
  /** 联网取得的素材才有；此时 uploadedAt 为获取时间 */
  web?: { url: string; domain?: string; publishedDate?: string };
  /** 用户在提问里说明的情况，没有核对过（见 server/exec/statedFacts.ts）；总是排在资料的最后一份 */
  userStated?: true;
  /** 从工作簿、业务系统或知识库取得的素材才有；about 是文末来源列表里的出处说明 */
  data?: {
    kind: 'sql' | 'world' | 'knowledge'; about: string;
    /** 取材时记下的出处与检查结果，写进证据清单 */
    trace?: EvidenceTrace;
    /** 原始行列，只用于导出 Excel；cut 说明没有给全的原因 */
    tables?: { name: string; columns: string[]; rows: (string | number | null)[][]; cut?: string }[];
  };
}

export interface UploadedDocumentSummary {
  docId: string;
  fileName: string;
  fileType: UploadedDocumentContext['fileType'];
  sizeBytes: number;
  charCount: number;
  sectionCount?: number;
  excerpt: string;
  uploadedAt: string;
}

export interface A2UIMetricItem {
  label: string;
  value: string;
  delta?: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'negative';
  sparkline?: number[];
}

export interface A2UIChartSeries {
  dataKey: string;
  name: string;
  color?: string;
}

export type A2UIChartType =
  | 'bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'horizontal_bar'
  | 'scatter'
  | 'combo'
  | 'stacked_bar'
  | 'radar'
  | 'funnel'
  | 'pareto'
  | 'waterfall'
  | 'spc_control'
  | 'heatmap'
  | 'gauge'
  | 'yamazumi'
  | 'histogram'
  | 'dumbbell'
  | 'boxplot'
  | 'quadrant'
  | 'gantt'
  | 'treemap'
  | 'tornado'
  | 'vsm'
  | 'andon'
  | 'sankey';

export type A2UIManufacturingPreset =
  | 'energy_flow'
  | 'production_attainment'
  | 'resource_load'
  | 'state_timeline'
  | 'correlation_matrix';

export interface A2UIChartThresholds {
  target?: number;
  xTarget?: number;
  yTarget?: number;
  ucl?: number;
  lcl?: number;
  lsl?: number;
  usl?: number;
  min?: number;
  max?: number;
  unit?: string;
}

export interface A2UIChartMeta {
  source?: string;
  unit?: string;
  coverage?: string;
  timeRange?: { start?: string; end?: string };
  asOf?: string;
  timezone?: string;
  totalRows?: number;
  validRows?: number;
  excludedRows?: number;
  displayedRows?: number;
  truncatedForDisplay?: boolean;
  methodVersion?: string;
  limitSource?:
    | 'explicit_spec'
    | 'explicit_control'
    | 'auto_3sigma'
    | 'none';
  enabledRules?: string[];
  notes?: string[];
  preset?: A2UIManufacturingPreset | string;
  presetStatus?: 'ok' | 'degraded' | 'unknown_preset';
  energyType?: string;
  energyBasis?: string;
  conversionBasis?: string;
  totalInput?: number;
  planVersion?: string;
  actualBasis?: string;
  capacityBasis?: string;
  capacityKey?: string;
  targetKey?: string;
  basisKey?: string;
  correlationMethod?: string;
  missingStrategy?: 'pairwise' | 'complete' | string;
  windowStart?: string;
  windowEnd?: string;
  plannedDowntimeTrack?: Array<{ start: string; end: string; label?: string }>;
}

export interface A2UIChartAnalysis {
  methodVersion: string;
  totalCount: number;
  validCount: number;
  excludedCount: number;
  displayedCount?: number;
  status?: string;
  notes?: string[];
  spc?: Record<string, unknown>;
  histogram?: Record<string, unknown>;
  boxplot?: Record<string, unknown>;
  preset?: Record<string, unknown>;
}

export type A2UIComponent =
  | {
      id: string;
      kind: 'metric_grid';
      title?: string;
      items: A2UIMetricItem[];
    }
  | {
      id: string;
      kind: 'chart';
      title: string;
      subtitle?: string;
      chartType: A2UIChartType;
      preset?: A2UIManufacturingPreset | string;
      layout?: 'full' | 'half' | 'wide' | 'narrow';
      xKey: string;
      labelKey?: string;
      series: A2UIChartSeries[];
      data: Record<string, string | number | null>[];
      thresholds?: A2UIChartThresholds;
      meta?: A2UIChartMeta;
      analysis?: A2UIChartAnalysis;
      sqlRef?: string;
      linked?: boolean;
    }
  | {
      id: string;
      kind: 'table';
      title: string;
      columns: string[];
      rows: Record<string, string | number | null>[];
      totalRows?: number;
      sqlRef?: string;
      linked?: boolean;
    }
  | {
      id: string;
      kind: 'insight';
      title: string;
      summary: string;
      tone?: 'info' | 'positive' | 'warning';
      layout?: 'full' | 'half' | 'narrow';
    }
  | {
      id: string;
      kind: 'composite';
      title: string;
      subtitle?: string;
      layout?: 'bento' | 'split_2' | 'master_detail';
      linkField?: string;
      linked?: boolean;
      children: A2UIComponent[];
    }
  /** 概念图示：内容格式与 ```diagram 代码块相同，只在看板里与数据组件搭配 */
  | {
      id: string;
      kind: 'figure';
      title: string;
      figure: import('./figureLayout.ts').FigureSpec;
    }
  /** 结构化试算组件（issue #104）：只携带输入，结果由渲染端用同一确定性内核现算 */
  | ScenarioComponent;

export interface A2UISurface {
  /** 服务端核实命名查询后按组件下标签发，内容不可由客户端修改。 */
  bindings?: Record<number,string>;
  factoryWindows?:Record<number,import('./componentDraft.ts').FactoryWindow[]>;
  dateWindows?:Record<number,'single'|'range'|'fixed'>;
  surfaceId: string;
  components: A2UIComponent[];
}

export type IntentKind =
  | 'excel_sql_analysis'
  | 'document_qa'
  | 'news_search'
  | 'artifact_creation'
  | 'session_summary'
  | 'general_qa'
  | 'custom_skill';

export type SkillToolId =
  | 'run_sql'
  | 'emit_report_ui'
  | 'web_search'
  | 'create_artifact'
  | 'install_skill'
  | 'import_skills_sh'
  | 'update_skill'
  | 'create_dag'
  | 'update_dag'
  | 'save_memory'
  | 'propose_soul_update'
  | 'world_list'
  | 'world_describe'
  | 'world_observe'
  | 'world_poll'
  | 'world_query'
  | 'record_gap';

export type ConflictPolicy = 'replace' | 'block' | 'create_copy';

/** 会议纪要默认视角：presales=售前/产品，arch=交付/架构，both=两份。提问里明说了视角则以提问为准 */
export type MeetingLensPref = 'presales' | 'arch' | 'both';

export interface WorkspaceGovernancePrefs {
  conflictPolicy: ConflictPolicy;
  meetingLens: MeetingLensPref;
}

export type MemoryCategory = 'fact' | 'metric_def' | 'preference' | 'episodic';
export type MemoryScope = 'global' | 'workbook';
export type MemoryStatus = 'active' | 'disputed' | 'archived';

export interface MemoryEntry {
  id: string;
  key: string;
  content: string;
  category: MemoryCategory;
  scope: MemoryScope;
  scopeRef?: string;
  /** 附件标识决定范围，文件名只用于显示。 */
  workbookId?: string;
  status: MemoryStatus;
  conflictWithId?: string;
  conflictNote?: string;
  source: 'manual' | 'chat_extract' | 'tool';
  confidence: number;
  updatedAt: string;
  lastUsedAt?: string;
}

export interface SoulCharter {
  identity: string;
  principles: string[];
  boundaries: string[];
  updatedAt: string;
}

export interface SoulProposal {
  id: string;
  title: string;
  rationale: string;
  patch: {
    identity?: string;
    addPrinciple?: string;
    removePrinciple?: string;
    addBoundary?: string;
    removeBoundary?: string;
    previousIdentity?: string;
  };
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export type TasteDimension = 'writing' | 'charts' | 'html_ui' | 'slides';

export interface TasteRule {
  id: string;
  dimension: TasteDimension;
  rule: string;
  antiPatterns: string[];
  source: 'built_in' | 'manual' | 'ab_compare';
  scope?: { include: string; exclude: string; feedbackId: string; validatedCase: string; reviewedAt: string };
  weight: number;
  enabled: boolean;
  updatedAt: string;
}

export interface TasteFeedbackRecord {
  candidate?: Pick<TasteRule, 'dimension' | 'rule' | 'antiPatterns'> & {
    status: 'pending' | 'approved' | 'rejected';
  };
  comparison?: { preferred: string; alternative: string };
  id: string;
  winner: 'a' | 'b';
  winnerModel?: string;
  loserModel?: string;
  promptSnippet: string;
  reason?: string;
  distilledRuleId?: string;
  distilledRuleText?: string;
  createdAt: string;
}

export const cognitionKinds = {
  fact: ['memory', '业务事实'], metric_def: ['memory', '指标口径'],
  preference: ['memory', '用户偏好'], episodic: ['memory', '任务结论'],
  identity: ['soul', '身份定位'], principle: ['soul', '行为准则'], boundary: ['soul', '行为边界'],
  writing: ['taste', '写作'], charts: ['taste', '图表'], html_ui: ['taste', 'HTML 界面'], slides: ['taste', '演示文稿'],
  system: ['glossary', '系统简称'], department: ['glossary', '部门'], line: ['glossary', '产线'],
  term: ['glossary', '术语'], other: ['glossary', '其他别名'],
} as const;

/** 从一轮对话里识别出、尚未写入的记忆候选：界面先展示给用户，逐条确认后保存 */
export interface MemoryCandidate {
  /** 仅用于确认前说明，不写入记忆库 */
  impact?: string;
  key: string;
  content: string;
  category: keyof typeof cognitionKinds;
  scope: MemoryScope;
  /** scope 为 workbook 时固定识别当时的工作簿名，避免用户切换工作簿后记错归属 */
  scopeRef?: string;
  /** 附件标识决定范围，文件名只用于显示。 */
  workbookId?: string;
}

export interface MemoryReview {
  conflict?: boolean;
  existing?: Pick<MemoryEntry, 'id' | 'key' | 'content' | 'updatedAt'>;
  glossaryStatus?: 'pending' | 'confirmed';
  merged?: string;
}

export interface MemoryDecision extends MemoryReview {
  mode: 'create' | 'merge' | 'replace';
}

export interface CognitionSnapshot {
  writingStyle?: import('./writingCalibration.ts').StoredWritingStyle;
  memories: MemoryEntry[];
  soul: SoulCharter;
  proposals: SoulProposal[];
  tasteRules: TasteRule[];
  feedbackHistory: TasteFeedbackRecord[];
}

/**
 * 对外（REST / 设置页）的认知快照 = 存储形状 + 计算出来的只读字段。
 * `headerTasteRuleIds`：稳定提示头里实际会带的 Taste 规范 id，顺序与头部一致；
 * 与 buildCognitivePromptBlocks 用同一个选择函数，不单独存盘。
 */
export interface CognitionSnapshotView extends CognitionSnapshot {
  headerTasteRuleIds: string[];
  /** 认知数据文件读不出来时的说明；此时其余字段是默认值，所有写入都会被拒绝 */
  loadError?: string;
}

export type DagNodeRole =
  | 'planner'
  | 'section_writer'
  | 'budget_tracker'
  | 'reviewer'
  | 'researcher'
  | 'verifier'
  | 'synthesizer'
  | 'artifact_exporter'
  /** 服务端注册的脚本节点：不调用模型，由白名单里的确定性代码执行（见 server/dagScripts.ts） */
  | 'script'
  /** 并发 map 节点：对前置脚本节点产出的条目逐条调用模型，有限并发，结果按原顺序汇总 */
  | 'map'
  /** 以下五种组成“原文写作”流水线（server/exec/sourceDag.ts）：节点只配置模型、思考、审核与附加要求 */
  | 'source_gist'
  | 'source_cards'
  | 'source_relations'
  | 'source_storyline'
  | 'source_outline'
  | 'source_sections';

export interface DagNodeSpec {
  id: string;
  name: string;
  role: DagNodeRole;
  description: string;
  tier: 'lightweight' | 'escalation';
  promptTemplate: string;
  dependsOn: string[];
  loopOver?: 'outline_sections';
  tools?: SkillToolId[];
  /** role='script'：脚本注册表里的脚本 id（只能选服务端白名单，不接受自定义代码） */
  script?: string;
  /** role='script'：脚本参数，如 { maxChars: 6000 } */
  scriptArgs?: Record<string, string | number>;
  /** role='map'：条目来源节点的 id（必须是 dependsOn 里的脚本节点） */
  mapOver?: string;
  /** role='map'：并发数，默认 3，范围 1～6 */
  concurrency?: number;
  /** 本节点的思考强度；缺省沿用模型位的设置与档位默认值 */
  thinking?: ThinkingSetting;
  /** 节点产出后审核：大纲按意见改一次并核对依据；正文逐句核对，只删句或换句。仅 source_outline 与 source_sections 支持 */
  review?: { tier: 'lightweight' | 'escalation'; thinking?: ThinkingSetting };
}

/** 运行参数的一个可选值；keywords 命中提问就选它，没命中走默认值 */
export interface DagParamOption {
  value: string;
  label: string;
  keywords?: string[];
}

/**
 * 工作流的运行参数：在节点的 promptTemplate / description 里用 {{id}} 引用，值为选中项的 label。
 * 值由提问里的关键词决定；多个选项同时命中（有歧义）时回落到默认值，不猜。
 */
export interface DagParamSpec {
  id: string;
  label: string;
  options: DagParamOption[];
  default: string;
}

export interface DagWorkflowDefinition {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  defaultWordBudget?: {
    min: number;
    max: number;
  };
  params?: DagParamSpec[];
  nodes: DagNodeSpec[];
  builtIn: boolean;
  overriddenBuiltIn?: boolean;
  enabled: boolean;
  sourceLabel?: string;
  updatedAt: string;
}

export interface ToolDefinition {
  id: SkillToolId;
  name: string;
  category: string;
  description: string;
  parametersSummary: string;
  enabled: boolean;
  builtIn: boolean;
  overriddenBuiltIn?: boolean;
  testPromptHint: string;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  workflow: IntentKind;
  triggers: string[];
  instructions: string;
  tools: SkillToolId[];
  builtIn: boolean;
  overriddenBuiltIn?: boolean;
  enabled: boolean;
  sourceLabel?: string;
  installedAt: string;
}

export interface SkillTemplate {
  id: string;
  name: string;
  description: string;
  workflow: IntentKind;
  triggers: string[];
  instructions: string;
  tools: SkillToolId[];
  category: string;
}

export interface SkillTestResult {
  skill: SkillDefinition;
  testPrompt: string;
  testOutput: string;
  durationMs: number;
}

export interface GeneratedArtifact {
  traceId?: string;
  artifactId: string;
  /** file = Pi/沙箱产出的任意文件，仅提供下载（不做 HTML 渲染）*/
  format: 'markdown' | 'html' | 'svg' | 'docx' | 'pptx' | 'xlsx' | 'file';
  title: string;
  fileName: string;
  sizeBytes: number;
  previewContent?: string;
  downloadUrl: string;
  createdAt: string;
  /** 同一份定稿的其他格式：不抢占右侧已打开的主文件 */
  companion?: true;
  /** 文件核对提示或图示净化时发现的布局 / 属性问题 */
  warnings?: string[];
}

export interface GroundSource {
  title: string;
  url: string;
  /** 回答中 [n] 引用对应的全局编号（同一次回答内多次检索连续且唯一） */
  index?: number;
  /** 来源站点域名（不含 www.） */
  domain?: string;
  /** 发布日期（Tavily 在新闻主题下返回；原样保留，格式由来源决定） */
  publishedDate?: string;
  /** Tavily 相关度分数（0–1） */
  score?: number;
}

// ───────────────────────── Direct-first 三级执行架构 ─────────────────────────

/** 路由结果：Direct 直接完成 / 交给 Native Agent / 升级到 Pi Agent */
export type RouteTarget = 'complete' | 'native' | 'pi';

/** 实际执行层级（L1 Direct / L2 Native / L3 Pi） */
export type ExecutionTier = 'direct' | 'native' | 'pi';

/** Conversation 状态：与 Execution 状态相互独立 */
export type ConversationState = 'receiving' | 'responding' | 'waiting' | 'continuing';

/** Execution 状态 */
export type ExecutionState =
  | 'not_required'
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** 路由来源：heuristic=确定性规则（0 次模型调用）；model=Direct 单次模型调用自行判定 */
export type RouteSource = 'heuristic' | 'direct_model' | 'native_upgrade' | 'fallback';

/** 统一的 Agent 输出部件（Direct / Native / Pi 共用，由同一 Generative UI Renderer 渲染） */
export type AgentOutputPart =
  | { kind: 'text'; text: string }
  | { kind: 'data'; name: string; payload: unknown }
  | { kind: 'ui'; surface: A2UISurface }
  | { kind: 'action'; action: AgentAction }
  | { kind: 'task'; taskId: string; state: ExecutionState; title: string };

/** 用户可触发的交互动作；需要审批的动作必须经过 guard 校验 */
export interface AgentAction {
  id: string;
  label: string;
  /** followup=追问；open_artifact=打开产物；run_task=发起关联任务；cancel_task=取消任务 */
  type: 'followup' | 'open_artifact' | 'run_task' | 'cancel_task';
  payload?: Record<string, unknown>;
  requiresApproval?: boolean;
}

/** 调用前估算，无请求正文。 */
export interface ContextEstimate {
  factor: number;
  system: number;
  tools: number;
  messages: number;
  remaining: number;
  reserve: number;
  compacted: number;
  gate: boolean;
}

export interface ExecutionBudget {
  softTokens?: number;
  hardTokens?: number;
  maxSteps: number;
  maxTokens: number;
  timeoutMs: number;
}

/** 一次 Agent Run（同一 Task 可因升级/重试产生多次 Run，各有独立 Run ID） */
export interface AgentRunRecord {
  piCost?: number;
  usage?: TokenUsage;
  runId: string;
  tier: ExecutionTier;
  state: ExecutionState;
  startedAt: string;
  endedAt?: string;
  reason?: string;
  tokens: number;
}

/** 审计条目（只追加） */
export interface TaskAuditEntry {
  at: string;
  actor: 'system' | 'user' | 'direct' | 'native' | 'pi';
  action: string;
  detail?: string;
}

/** 后台任务：独立 Task ID，关联 Conversation 与触发它的 Message */
export interface TaskRecord {
  routeMetrics?: RouteMetrics;
  routeIntent?: IntentKind;
  routeSkillCount?: number;
  routeBuiltinSkills?: string[];
  routeTransitions?: RouteTransition[];
  routeRetries?: number;
  routeUserCancelled?: boolean;
  routeQueueMs?: number;
  routeQueuedAt?: string;
  traceId?: string;
  taskId: string;
  conversationId: string;
  messageId: string;
  title: string;
  prompt: string;
  tier: ExecutionTier;
  state: ExecutionState;
  budget: ExecutionBudget;
  runs: AgentRunRecord[];
  createdAt: string;
  updatedAt: string;
  error?: string;
  /** 服务重启后遗留的 queued/running 任务会被标记为 interrupted，可通过 retry 恢复 */
  interrupted?: boolean;
  approval?: { reason: string; decidedAt?: string; approved?: boolean };
  outputs: AgentOutputPart[];
  audit: TaskAuditEntry[];
  tokens: number;
  /** 事件序号上限，用于 SSE 断线重连 */
  lastEventSeq: number;
}

/** 路由日志：记录每条消息的路由结果与耗时，用于验收指标 */
/** 用户对交付物的要求。小模型填表与现有规则都产出这一结构；没写明的一律为 null */
export interface DeliveryIntent {
  deliver: boolean;
  /** other：要文件，但不是前四种 */
  format: 'html' | 'markdown' | 'word' | 'presentation' | 'other' | null;
  pieces: number | null;
  wordsPerPiece: number | null;
  totalWords: number | null;
  bound: 'min' | 'max' | 'about' | 'range' | null;
  figures: boolean;
}

/** 小模型填表的旁路记录：只供对照，不影响路由。不含提问原文 */
export interface DeliveryShadow {
  rules: DeliveryIntent;
  model?: DeliveryIntent;
  /** 两者不一致的字段；model 缺失时为空 */
  diff: string[];
  ms: number;
  tokens: number;
  error?: 'timeout' | 'invalid' | 'call_failed';
}

export interface RouteLogEntry {
  deliveryShadow?: DeliveryShadow;
  piCost?: number;
  decision?: {kind:string; band:string; ceiling?:number; hardTokens?:number; samples:number; successRate?:number; confidence?:number; deliverable?:string; approval:boolean};
  ruleVersion?: string;
  ruleId?: RoutingRuleId;
  initialRuleId?: RoutingRuleId;
  initialTarget?: RouteTarget;
  intent?: IntentKind;
  context?: { documents: boolean; tables: boolean; worlds: boolean; customSkill: boolean; dag: boolean; comparison: boolean };
  matchedSkillCount?: number;
  matchedBuiltinSkills?: string[];
  transitions?: RouteTransition[];
  retries?: number;
  userCancelled?: boolean;
  adopted?: boolean;
  directMetrics?: RouteMetrics;
  metrics?: RouteMetrics;
  directTokens?: number;
  queueMs?: number;
  executionMs?: number;
  traceId?: string;
  /** 路由目标与实际运行档独立记录；等待审批或取消可能没有运行档。 */
  plannedTier?: ExecutionTier;
  executionPath?: Array<'direct' | ExecutionTier>;
  outcome?: ExecutionState;
  endedAt?: string;
  resultCode?: string;
  at: string;
  conversationId: string;
  messageId: string;
  taskId?: string;
  target: RouteTarget;
  source: RouteSource;
  reason: string;
  /** 路由决策耗时（heuristic 为 0 次模型调用时约等于 0） */
  routeMs: number;
  /** 首个文本/确认输出的耗时 */
  firstOutputMs?: number;
  totalMs?: number;
  modelCalls: number;
  tokens: number;
}

export interface ConversationSnapshot {
  conversationId: string;
  state: ConversationState;
  activeTaskIds: string[];
  updatedAt: string;
}

export interface ReadingCell {
  id: number;
  file: string;
  title: string;
  range: string;
  headings?: string[];
  state: 'pending' | 'checked' | 'reused' | 'focused' | 'failed';
  quote?: string;
}
export interface ReadingProgress {
  cells: ReadingCell[];
  checks?: string[];
}

export type StreamEvent =
  | { type: 'reading_progress'; cells?: ReadingCell[]; update?: ReadingCell; checks?: string[] }
  | {
      type: 'route';
      intent: IntentKind;
      tier: 'lightweight' | 'escalation';
      provider: ProviderId;
      modelId: string;
      reason: string;
      matchedSkills?: string[];
      matchedBuiltinSkills?: string[];
      usage?: TokenUsage;
      durationMs?: number;
    }
  | {
      type: 'direct_route';
      decision?: RouteLogEntry['decision'];
      target: RouteTarget;
      source: RouteSource;
      reason: string;
      routeMs: number;
      modelCalls: number;
      firstOutputMs?: number;
      executionPath?: Array<'direct' | ExecutionTier>;
      degraded?: string;
      /** Direct 层发出的确认语（任务完成后会从正文移除，但保留在执行轨迹中） */
      ack?: string;
    }
  | {
      type: 'context_summary';
      summary: string;
      summarizedCount: number;
    }
  | {
      type: 'conversation_state';
      conversationId: string;
      state: ConversationState;
    }
  | {
      type: 'task_created';
      task: TaskRecord;
      /** true=本次 SSE 在确认后结束，任务在后台继续，需通过 /api/tasks/:id/stream 订阅 */
      detached: boolean;
    }
  | {
      type: 'task_update';
      usage?: TokenUsage;
      taskId: string;
      state: ExecutionState;
      tier: ExecutionTier;
      detail?: string;
      tokens?: number;
      /** 终态时给出任务执行耗时（各次运行之和，不含排队与等待审批） */
      durationMs?: number;
    }
  | {
      type: 'approval_required';
      taskId: string;
      reason: string;
    }
  | {
      type: 'step';
      step: number;
      maxSteps: number;
      status: string;
      traceId?: string;
      phase?: 'route' | 'model' | 'synth';
      modelId?: string;
      runtime?: StepRuntime;
    }
  | {
      type: 'step_done';
      contextEstimate?: ContextEstimate;
      cumulativeUsage?: TokenUsage;
      /** 本次任务的累计用量与上限（整个任务所有模型调用之和，不是模型的上下文窗口） */
      budget?: StepBudget;
      ok?: boolean;
      traceId: string;
      detail?: string;
      usage?: TokenUsage;
      attempts?: Array<{ chunkId: string; finishReason?: string; completionTokens?: number; reasoningTokens?: number }>;
      durationMs: number;
    }
  | {
      type: 'tool_call';
      step: number;
      tool: SkillToolId;
      traceId?: string;
      modelId?: string;
      sql?: string;
      query?: string;
      purpose?: string;
    }
  | {
      type: 'tool_result';
      queryAudit?: {mapped:number; corrections:number; empty:boolean; verified:boolean};
      seriesEvidence?: {ref:string; points:number; autoChart:boolean};
      step: number;
      traceId?: string;
      tool?: SkillToolId;
      ok: boolean;
      sql?: string;
      rowCount?: number;
      columns?: string[];
      previewRows?: Record<string, string | number | null>[];
      detail?: string;
      error?: string;
      durationMs: number;
      usage?: TokenUsage;
      /** 对照实验中被拦截的写入动作（一句话描述）；有值表示该工具调用没有真正执行 */
      blockedWrite?: string;
      /** record_gap 记录成功时的结构化结果 */
      gap?: GapTraceInfo;
    }
  | {
      type: 'escalation';
      fromProvider: ProviderId;
      fromModel: string;
      toProvider: ProviderId;
      toModel: string;
      reason: 'sql_error_threshold' | 'step_budget_exceeded' | 'provider_error';
      errorCount: number;
      handoffSummary: string;
    }
  | {
      type: 'text_delta';
      delta: string;
    }
  | {
      type: 'a2ui_surface';
      surface: A2UISurface;
    }
  | {
      type: 'artifact';
      artifact: GeneratedArtifact;
    }
  | {
      type: 'sources';
      items: GroundSource[];
    }
  | {
      /** 写作前发一次，成稿后带引用编号再发一次；后一次替换前一次 */
      type: 'evidence_manifest';
      manifest: EvidenceManifest;
    }
  | {
      type: 'skill_installed';
      skill: SkillDefinition;
    }
  | {
      type: 'dag_saved';
      dag: DagWorkflowDefinition;
    }
  | {
      type: 'memory_saved';
      entry: MemoryEntry;
      action: 'created' | 'updated' | 'disputed';
    }
  | {
      type: 'soul_proposed';
      proposal: SoulProposal;
    }
  | {
      type: 'cognitive_context';
      memoryCount: number;
      memoryTokensEst: number;
      soulTokensEst: number;
      tasteRulesCount: number;
    }
  | {
      type: 'suggestions';
      items: string[];
    }
  | {
      type: 'done';
      totalSteps: number;
      sqlExecutions: number;
      escalated: boolean;
      activeProvider: ProviderId;
      activeModel: string;
      usage?: TokenUsage;
      usageBreakdown?: ModelTokenRecord[];
      /** Direct 直接回答的总耗时；后台任务的总耗时以终态 task_update 为准 */
      durationMs?: number;
    }
  | {
      type: 'error';
      message: string;
    };

/** 一次 record_gap 的结果摘要：流式事件和聊天里的「缺口 N」标记共用，不用靠解析文案。 */
export interface GapTraceInfo {
  id: string;
  kind: 'supply' | 'availability';
  /** 记下的缺口（模型写的名词短语，服务端已整理） */
  need: string;
  /** new 新记录；merged 已有缺口、本次分析让它的次数 +1；already_recorded_this_analysis 本次分析里已记过 */
  recorded: 'new' | 'merged' | 'already_recorded_this_analysis';
  /** 记下后，这个缺口累计被多少次分析挡住 */
  blockedCount: number;
}

export interface ChatTraceItem {
  id: string;
  kind: 'route' | 'model' | 'sql' | 'search' | 'artifact' | 'skill' | 'dag' | 'memory' | 'soul' | 'gap' | 'world' | 'escalation';
  label: string;
  status?: 'running' | 'done' | 'error';
  /** 开始执行的时间戳（ms），用于“进行中”显示动态耗时 */
  startedAt?: number;
  modelId?: string;
  /** 模型步骤的运行摘要；usage 在调用结束后回填 */
  runtime?: StepRuntime;
  usage?: TokenUsage;
  /** 该步骤结束时任务的累计用量与上限 */
  budget?: StepBudget;
  detail?: string;
  sql?: string;
  ok?: boolean;
  durationMs?: number;
  rowCount?: number;
  tokens?: number;
  /** 对照实验中被拦截的写入动作（一句话描述）；有值表示该动作没有真正执行、也不会保存 */
  blockedWrite?: string;
  /** kind='gap' 且记录成功时的结构化结果 */
  gap?: GapTraceInfo;
}

export interface ChatAttachmentChip {
  /** 工作簿或文档 ID，用来判断会话附件是否已随消息发出过 */
  id: string;
  name: string;
  kind: 'excel' | 'document';
  detail?: string;
}

export interface ChatMessage {
  readingProgress?: ReadingProgress;
  routeTraceId?: string;
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  /** 用户中途点了“停止” */
  stopped?: boolean;
  /** 追问合并重做时实际发给服务端的提问（原问题 + 追问）；界面仍显示 content */
  mergedPrompt?: string;
  /** 本条回复接着处理任务中途的补充要求，开头先用一句话回应 */
  followUp?: boolean;
  /** 因用户补充要求而停止，由后面一条回复接替（区别于用户主动终止） */
  superseded?: boolean;
  attachments?: ChatAttachmentChip[];
  intent?: IntentKind;
  matchedSkills?: string[];
  activeTier?: 'lightweight' | 'escalation';
  activeProvider?: ProviderId;
  activeModel?: string;
  liveStatus?: string;
  escalated?: boolean;
  traces?: ChatTraceItem[];
  surfaces?: A2UISurface[];
  artifacts?: GeneratedArtifact[];
  sources?: GroundSource[];
  /** 分章写作的报告用了哪些数据；随会话保存 */
  evidence?: EvidenceManifest;
  installedSkills?: SkillDefinition[];
  savedDags?: DagWorkflowDefinition[];
  savedMemories?: MemoryEntry[];
  /** 本条回答里值得长期记的内容（未保存）；非空时回答下方出现大脑图标 */
  memoryCandidates?: MemoryCandidate[];
  /** 用户点击保存后的结果提示 */
  memorySaveNote?: string;
  cognitionSection?: 'cognition' | 'soul' | 'taste' | 'glossary';
  soulProposals?: SoulProposal[];
  cognitiveSummary?: {
    memoryCount: number;
    memoryTokensEst: number;
    soulTokensEst: number;
    tasteRulesCount: number;
  };
  suggestions?: string[];
  isStreaming?: boolean;
  error?: string;
  usage?: TokenUsage;
  /** 总耗时（ms）：回复结束后写入 */
  durationMs?: number;
  /** 重试或审批通过后重新开始计时的时间戳（ms）；没有时从 createdAt 起算 */
  runStartedAt?: number;
  /** Direct-first：本条回复关联的后台任务（Execution 与 Conversation 解耦） */
  taskId?: string;
  taskState?: ExecutionState;
  taskDetail?: string;
  /** 已收到的最后一个任务事件序号：页面刷新后据此续传任务流，避免把已保存的内容再追加一遍 */
  taskSeq?: number;
  approvalReason?: string;
  /** 首个可见输出耗时（ms，从发出请求起算） */
  firstOutputMs?: number;
  /** 实际执行路径（如 ['direct','native'] 或 ['pi']） */
  executionPath?: Array<'direct' | ExecutionTier>;
  /** 路由降级说明（如 Pi 不可用时降级 Native） */
  routingDegraded?: string;
}

/**
 * 一次对照实验只改一个变量（其余两侧完全相同）：
 *  - model：两侧各自任选一组模型（轻量档 + 重推理档），思考强度沿用共同设置；
 *  - thinking：模型相同，两侧各自选思考强度；
 *  - skill：两侧各自选"默认 / 不注入技能指令"；
 *  - dag：两侧各自选"走 / 不走 DAG"；
 *  - routing：整体路由策略（三阶段自动 / Direct 确认后转交 / 直接交给 Pi），可选单独覆盖本侧模型（不锁死，不同时提示）；
 *  - prompt：共享主体 + 两侧各自的追加内容（评审时再选按优劣还是按视角评）；
 *  - prompt_order：长文分章写作与逐句核对里，共用材料和任务说明谁在前（比缓存命中）；
 *  - writing_flow：分章写作用原流程还是小模型流程，其余设置相同；
 *  - whole：整体配置——允许同时改多项，仅用于整体选型，**无法归因**到单一因素。
 *  视角差异属于 prompt 变量，评审口径（按优劣还是按视角）在评审时选。
 */
export type CompareVariable = 'model' | 'thinking' | 'skill' | 'dag' | 'routing' | 'prompt' | 'prompt_order' | 'split_analysis' | 'writing_flow' | 'whole';

/** 变量的展示名（界面、实验摘要、评审说明共用，保证各处叫法一致）；Record 保证新增变量时编译期提醒补全 */
export const COMPARE_VARIABLE_LABEL: Record<CompareVariable, string> = {
  model: '模型',
  thinking: '思考强度',
  skill: '技能',
  dag: 'DAG',
  routing: '路由策略',
  prompt: '提示词',
  prompt_order: '写作请求顺序',
  split_analysis: '取数与分析分段',
  writing_flow: '写作流程',
  whole: '整体配置',
};

/** 某一侧在"被选中的那个变量"上的取值；没被选中的部分一律取共同设置（base） */
export type CompareVariantValue =
  | { variable: 'model'; lightweight: ModelEndpointConfig; escalation: ModelEndpointConfig }
  | { variable: 'thinking'; lightweight: ThinkingSetting; escalation: ThinkingSetting }
  | { variable: 'skill'; disableSkillInstructions: boolean }
  | { variable: 'dag'; disableDag: boolean }
  | {
      variable: 'routing';
      strategy: RoutingStrategy;
      /** 可选：该侧单独覆盖模型（不刚性锁死；与另一侧不同时仅提示） */
      lightweight?: ModelEndpointConfig;
      escalation?: ModelEndpointConfig;
    }
  | { variable: 'prompt'; addition: string }
  | { variable: 'prompt_order'; order: WritingPromptOrder }
  | { variable: 'split_analysis'; splitAnalysis: boolean }
  | { variable: 'writing_flow'; flow: 'default' | 'small' }
  | { variable: 'whole'; settings: GatewaySettings; addition: string };

/**
 * 一次实验的配置快照：base 是两侧共同的设置（创建时取自全局设置），a / b 只描述被选中的变量。
 * 每个实验卡自带一份快照，评审和建议都读它，不读"当前"配置，所以事后改设置不会让历史归因出错。
 */
export interface CompareExperimentSpec {
  base: GatewaySettings;
  a: CompareVariantValue;
  b: CompareVariantValue;
}

/** 评审之后的建议里"下一步"的类型，界面据此决定是否提供一键预填 */
export type CompareNextStepKind =
  | 'rejudge_other_model'
  | 'rerun_other_question'
  | 'verify_flagged_claims'
  | 'confirm_cost_gap'
  | 'reconcile_conflicts'
  | 'split_whole_config';

/**
 * 评审之后的建议（确定性部分，由代码按规则生成，不让模型自由发挥）：
 *  - verdict 是结论档位；证据不足时宁可不给倾向，也不据一次样本鼓励改配置；
 *  - cost 来自实际用量与耗时；
 *  - 所有建议都带样本量声明。
 */
export interface CompareAdvice {
  verdict: 'prefer_a' | 'prefer_b' | 'tie' | 'insufficient' | 'perspective';
  headline: string;
  reasons: string[];
  cost: {
    tokensA?: number;
    tokensB?: number;
    durationMsA?: number;
    durationMsB?: number;
    stepsA?: number;
    stepsB?: number;
    /** B 相对 A 的 Token 变化百分比（B 更省为负）；缺数据时为 null */
    tokenDeltaPct: number | null;
    durationDeltaPct: number | null;
    /** 某一侧明显更省（Token 差距达到阈值）时给出，否则为 null */
    cheaperSide: 'a' | 'b' | null;
  };
  warnings: string[];
  sampleNote: string;
  nextSteps: Array<{ kind: CompareNextStepKind; text: string }>;
}

/** 一张实验卡：一次提问 + 两侧结果 + 评审 + 建议。默认只有一轮，不做两侧各自的多轮历史 */
/**
 * 一轮对照实际的运行方式（记进实验卡，并在评审报告里披露）。
 *  - parallel：A、B 同时开跑（缺省）；耗时会互相影响（本地模型排队、云端限流）。
 *  - serial：依次运行，先后随机；order 是**实际**的运行顺序。
 *  - shareToolResults：两侧相同输入的工具结果（联网检索等）是否只执行一次并共用；
 *    关闭时两侧各自真实执行，成本更接近各自的真实值，但两侧拿到的内容可能不同。
 */
export interface RunInfo {
  tokenPolicy?: import('./tokenPolicy.ts').TokenPolicy;
  mode: 'parallel' | 'serial';
  order?: ['a' | 'b', 'a' | 'b'];
  shareToolResults: boolean;
}

export interface CompareExperiment {
  planning?: import('./evaluation.ts').Planning;
  pastReviews?: AbJudgeReport[];
  id: string;
  createdAt: string;
  /** 运行方式；缺省视为同时运行、工具结果共用（旧实验） */
  run?: RunInfo;
  spec: CompareExperimentSpec;
  /** 共享的提示（不含各侧追加内容；两侧实际收到的 = 共享主体 + 各自追加） */
  userMessage: ChatMessage;
  responseA: ChatMessage;
  responseB: ChatMessage;
  durationMsA?: number;
  durationMsB?: number;
  judge?: AbJudgeReport;
  advice?: CompareAdvice;
  /** 已把某一侧"采用并继续"：记下是哪一侧、新会话的 id，卡片据此显示"已采用"并可跳转 */
  adopted?: { side: 'a' | 'b'; sessionId: string };
  /** 失败后重试过的一侧：其耗时只含最后一次，Token 含失败的那次，实测对比里要说明 */
  retried?: Array<'a' | 'b'>;
}

/** 一个普通会话是从哪个对照实验的哪一侧"采用并继续"来的（只用于来源提示，不参与运行） */
export interface AdoptedFrom {
  sessionId: string;
  experimentId: string;
  /** 实验序号（1 起），用于文案"实验 N" */
  experimentIndex: number;
  side: 'a' | 'b';
  /** 采用的那一侧的一句话描述，如"不走 DAG" */
  label: string;
  /** 该侧在对照中想执行但被拦下的写入（未执行、未保存） */
  blockedWrites: string[];
}

export interface ChatSession {
  excludeDesktopHistory?: boolean;
  id: string;
  title: string;
  titleAutoGenerated?: boolean;
  pinned?: boolean;
  archived?: boolean;
  /** 会话归属域：通用会话（默认）或工作桌面专属会话 */
  scope?: 'general' | 'desktop';
  /** 当 scope === 'desktop' 时绑定的工作桌面 ID */
  desktopId?: string;
  sampleKey?: 'ecommerce' | 'saas';
  mode?: 'single' | 'compare' | 'desktop_design';
  /** 对照会话：由若干实验卡组成 */
  compareExperiments?: CompareExperiment[];
  /** G-UI 桌面设计会话配置与多轮原型记录 */
  desktopDesignConfig?: DesktopDesignConfig;
  desktopDesignRounds?: DesktopDesignRound[];
  /** 设计会话的规格对话（用户说话、助手回复）；与 desktopDesignRounds（生成出的版本）按时间合并显示 */
  desktopDesignTurns?: DesktopDesignTurn[];
  /** 设计会话当前的规格与修订号：规格内容变化时修订号递增，"可生成"卡片据此判断是否过期 */
  desktopDesignSpec?: DesktopDesignSpec;
  desktopDesignSpecRevision?: number;
  updatedAt: string;
  messages: ChatMessage[];
  workbook: WorkbookSummary | null;
  documents: UploadedDocumentSummary[];
  contextConfig?: SessionContextConfig;
  /** 早期对话的滚动结构化摘要（超出近期窗口且达到水位后增量更新） */
  rollingSummary?: string;
  /** 已折叠进 rollingSummary 的有效对话条数（按 user / 非空 assistant 过滤计数） */
  summarizedCount?: number;
  tokenUsage?: TokenUsage;
  /**
   * 会话级设置覆盖：有值时本会话的每次请求用它，而不是全局设置。
   * 目前只由"采用对照实验的一侧并继续"产生；用户可随时在会话顶部改回全局设置。
   * 不影响其他会话，也不会写回全局设置。
   */
  settingsOverride?: GatewaySettings;
  /** 来源：由哪个对照实验的哪一侧采用而来 */
  adoptedFrom?: AdoptedFrom;
}

/**
 * 全局默认模型：内置 Google Gemini（服务端 GEMINI_API_KEY 开箱即用）。
 * 轻量档使用 gemini-3.5-flash-lite；重推理档使用 gemini-4-hydrogen。
 */
export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = {
  lightweight: {
    provider: 'gemini',
    modelId: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite（内置）',
  },
  escalation: {
    provider: 'gemini',
    modelId: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen（内置）',
  },
  maxSteps: 4,
  sqlErrorThreshold: 2,
  autoEscalate: true,
};

/** 桌面设计实际使用的端点：单独指定了 desktop 就用它，否则跟随复杂任务模型 */
export function desktopDesignEndpoint(settings: GatewaySettings): ModelEndpointConfig {
  return settings.desktop?.modelId?.trim() ? settings.desktop : settings.escalation;
}

// ───────────────────────── A/B 评审模型（LLM Judge） ─────────────────────────

/** 评审维度 id（见 server/judge.ts 的 AB_JUDGE_RUBRIC，权重合计 100） */
export type JudgeDimensionId =
  | `${'A'|'B'|'C'|'D'|'E'|'F'|'G'|'I'|'X'}${number}`
  | 'factuality'
  | 'grounding'
  | 'completeness'
  | 'relevance'
  | 'clarity'
  | 'efficiency'
  | 'lens_fit';

/** 送给评审模型的"单侧"材料：最终输出 + 过程日志 */
export interface AbJudgeSideInput {
  artifactIds?:string[];
  /** 展示用模型名（只用于报告回显；发给评审模型的是匿名的"组合 A/B"，避免品牌偏见） */
  modelName?: string;
  content: string;
  traces?: ChatTraceItem[];
  sources?: GroundSource[];
  usage?: TokenUsage;
  durationMs?: number;
  intent?: string;
  escalated?: boolean;
  error?: string;
  /** 本侧实际使用的模型标识（provider/modelId），仅用于判断两侧模型是否相同，不会发给评审模型 */
  modelKey?: string;
  /** 本侧命中并注入了指令的技能名 */
  matchedSkills?: string[];
  /** 对照开关：本侧是否关闭了技能指令注入 / DAG */
  skillInstructionsDisabled?: boolean;
  dagDisabled?: boolean;
  /** 本侧使用的提示词原文（仅当两侧提示词不同时由前端带上）；发给评审模型用来判断"是否贴合各自意图" */
  prompt?: string;
}

/**
 * 实验卡交给评审的"结构化实验定义"：评审据此知道两侧到底改了什么，
 * 不再靠两侧输入去反推（反推会漏掉思考强度、提示词追加等差异）。
 * a / b 是两侧在所选变量上的取值描述，已匿名化（不披露模型型号，避免品牌偏见）。
 */
export interface JudgeExperimentInput {
  variable: CompareVariable;
  a: string;
  b: string;
  /** 能否把差异归因到单一变量；整体配置对比为 false */
  attributable: boolean;
  /** 整体配置对比时，两侧差异所在的方面（如"模型""思考强度"），仅作说明 */
  areas?: string[];
}

/** 确定性机检结果：不依赖评审模型，直接对"输出 vs 过程证据"做硬核对 */
export interface AbJudgeEvidenceCheck {
  /** 过程里执行了几次取数/检索类工具（sql + search） */
  dataToolCalls: number;
  /** 输出中出现的"具体数字"个数 */
  numbersInOutput: number;
  /** 其中在过程证据（SQL/检索来源/用户问题）里找不到出处的数字 */
  unsupportedNumbers: string[];
  /** 会话载入了表格/文档，但本侧一次取数工具都没调用，却给出了具体数字 */
  answeredWithoutEvidence: boolean;
}

export type JudgeClaimVerdict = 'supported' | 'unsupported' | 'contradicted' | 'unverifiable';

/** 评审模型逐条核实的关键断言 */
export interface AbJudgeClaim {
  side: 'a' | 'b';
  claim: string;
  verdict: JudgeClaimVerdict;
  /** 判定依据：引用了哪条过程日志/来源，或为何找不到 */
  evidence: string;
}

export interface AbJudgeDimensionScore {
  id: JudgeDimensionId;
  label: string;
  /** 权重（百分比，全体维度合计 100） */
  weight: number;
  /** 1–5 分，null 表示评审模型未给出 */
  scoreA: number | null;
  scoreB: number | null;
  note: string;
}

/** 换位复评结果：把 A/B 顺序对调后再评一次，用来排除评审模型的位置偏好 */
export interface AbJudgePositionCheck {
  /** 是否实际做了第二次评审（用户关闭、或第二次失败/无法解析时为 false） */
  performed: boolean;
  /**
   * consistent：两次结论一致；
   * partial：一次判了胜负、另一次判平局；
   * conflict：两次结论相反——结果主要来自位置偏好，最终判平局。
   */
  consistency?: 'consistent' | 'partial' | 'conflict';
  /** 两次各自的结论（均已换算回原始的 A/B 标签） */
  firstWinner?: 'a' | 'b' | 'tie';
  swappedWinner?: 'a' | 'b' | 'tie';
  totalsFirst?: { a: number; b: number };
  totalsSwapped?: { a: number; b: number };
  note: string;
}

export interface AbJudgeReport {
  contract?: import('./evaluation.ts').Contract;
  recommendation?: import('./evaluation.ts').Contract;
  confirmedAt?:string;
  firstUsage?:TokenUsage;
  swapUsage?:TokenUsage;
  unranked?:string;
  /** 实验的运行方式（披露用：串行时的先后顺序、工具结果是否共用）；旧报告没有 */
  run?: RunInfo;
  /** 加权总分（0–100，由服务端按权重重算，不采信模型自报） */
  totalA: number;
  totalB: number;
  /** 由总分差得出：差距 < 5 分视为 tie */
  winner: 'a' | 'b' | 'tie';
  confidence: 'high' | 'medium' | 'low';
  summary: string;
  dimensions: AbJudgeDimensionScore[];
  claims: AbJudgeClaim[];
  /** 过程问题（如：未执行任何查询就给出数字、SQL 报错后仍自信作答） */
  processIssues: Array<{ side: 'a' | 'b'; issue: string }>;
  /** 可直接作为偏好理由使用的一句话 */
  suggestedReason: string;
  evidenceCheck: { a: AbJudgeEvidenceCheck; b: AbJudgeEvidenceCheck };
  judgeModel: string;
  usage?: TokenUsage;
  /** 解析评审模型输出失败时为 true：此时只有机检结果，没有模型打分 */
  degraded?: boolean;
  /** 换位复评情况；未启用时缺省 */
  positionCheck?: AbJudgePositionCheck;
  /** 两侧差异说明（由配置自动得出）；confounded=true 表示同时存在多个差异，结论不应归因到单一因素 */
  experiment?: { text: string; confounded: boolean };
  /**
   * quality（默认）：判总分与胜负；
   * perspective：视角对比——两侧写给不同读者，不判总分、不判胜负（totalA/totalB 为 0、winner 恒为 tie，界面不展示）。
   */
  mode?: 'quality' | 'perspective';
  /** 视角对比专用：两份输出之间的事实一致性（是否基于同一事实、有无相互矛盾的说法） */
  crossCheck?: { consistent: boolean | null; conflicts: string[]; note: string };
}
