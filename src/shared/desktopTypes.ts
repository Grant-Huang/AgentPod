import type { WorldTimeContext } from './worldTime.ts';
import type { ReadEvidence } from './worldEvidence.ts';
import type { EvidenceEntry } from './desktopEvidenceView.ts';
/**
 * 制造运营工作桌面（Operations Desktop）共享类型与纯逻辑函数。
 * 前后端共用，不依赖 Node fs 或 DOM。
 */
import type { DesktopRequiredBlock } from './desktopBlocks.ts';
import type { DesktopDesignSpec, SpecReadiness } from './desktopSpec.ts';
import type { VerifiedComponentSeed } from './desktopEligibility.ts';
import type { DesktopDesignBlueprint } from './desktopBlueprint.ts';
import type { ChatTraceItem, TokenUsage } from './types';

export type DesktopCategory = 'lean' | 'quality' | 'oee' | 'six_sigma' | 'mes_form' | 'custom';

export const DESKTOP_CATEGORY_LABELS: Record<DesktopCategory, string> = {
  lean: '精益分析',
  quality: '质量分析',
  oee: '设备 OEE',
  six_sigma: '质量 6-Sigma',
  mes_form: 'MES 直连表单',
  custom: '综合运营看板',
};

/** 把可用世界概括成设计会话首屏的一行只读文字；没有可用世界时提示先连接 */
export function describeWorldsLine(worlds: DesktopWorldOption[]): string {
  const usable = worlds.filter((w) => !w.unavailable);
  if (usable.length === 0) return '未连接外部世界：请先在设置中连接可读取业务数据的 MCP 服务';
  const names = usable.slice(0, 2).map((w) => w.label || w.worldId);
  return `已连接：${names.join('、')}${usable.length > 2 ? ` 等 ${usable.length} 个世界` : ''}`;
}

export type DesktopOperationMode = 'observe_list' | 'observe_get' | 'query' | 'subscribe' | 'write';

export interface DesktopOperationBinding {
  /** 绑定 ID，供前端 G-UI SDK 调用，例如 "wo_list" 或直接用 card operation id */
  id: string;
  worldId: string;
  /** query/write/subscribe 为卡片 operation id；observe 为 `${objectType}:${get|list}` 或卡片 op id */
  operationId: string;
  label: string;
  mode: DesktopOperationMode;
  objectType?: string;
  /** 设计时从可见 WorldCard 核对的参数名；运行时仍由卡片校验。 */
  parameterNames?: string[];
  /** 已确认规格里的参数，由服务端写入。只在别的接口要从它的结果取参数时，供服务端读取它（#434）；不限制页面自己的调用 */
  confirmedArguments?: Record<string, string | number | boolean | string[]>;
  /** 由服务端核对 WorldCard 后确定性标注，不允许前端或模型伪造 */
  access: 'read' | 'write';
}

export interface DesktopManifest {
  worldIds: string[];
  operations: DesktopOperationBinding[];
  /** 桌面间联动：本桌面声明的业务意图，如 "work_order_report" / "quality_trace" */
  intents: string[];
  /** 桌面间联动：本桌面可接收的标量参数名，如 ["work_order_no", "equipment_id"] */
  acceptsParams: string[];
  linkedDagId?: string;
  linkedSkillId?: string;
  refreshIntervalSec?: number;
  /** 必需业务区块：固化时由服务端按已确认规格写入，页面和模型不能改；宿主据此渲染并核验（#255） */
  blocks?: DesktopRequiredBlock[];
}

export interface DesktopVersion {
  composition?: import('./componentDraft.ts').Composition;
  activation?: { key: string; fingerprint: string };
  id: string;
  versionNumber: number;
  status: 'draft' | 'solidified';
  /** 版本是否加星（★）标记 */
  starred: boolean;
  title: string;
  summary: string;
  prompt: string;
  html: string;
  manifest: DesktopManifest;
  createdAt: string;
  solidifiedAt?: string;
}

export type DesktopArchiveReason = 'manual' | 'replaced';
export type DesktopSolidifyPreviousBehavior = 'archive' | 'delete';
export interface DesktopSolidifyOptions {
  previousBehavior: DesktopSolidifyPreviousBehavior;
  name?: string;
  /** 服务端核验必需区块后签发的预览证据；固化接口必带（#255） */
  previewEvidence?: string;
}

export interface OperationsDesktop {
  id: string;
  name: string;
  description: string;
  category: DesktopCategory;
  pinned?: boolean;
  /** 是否内置引导示例（无配置世界时用于直观体验，支持随时重设计替换） */
  builtInSample?: boolean;
  /** 是否已归档进入个人历史桌面库（日常工作区清单不可见，仅自己可见、可随时捞回） */
  archived?: boolean;
  archivedAt?: string;
  archiveReason?: DesktopArchiveReason;
  replacedByDesktopId?: string;
  activeVersionId: string | null;
  versions: DesktopVersion[];
  createdAt: string;
  updatedAt: string;
}

/** 已固化桌面绑定的某个世界当前不可用（如业务域冲突、服务不可用、已不在配置中）。reason 是固定说明，不含连接信息。 */
export interface DesktopAffectedWorld {
  worldId: string;
  label: string;
  reason: string;
}

export interface DesktopSummary {
  id: string;
  name: string;
  description: string;
  category: DesktopCategory;
  pinned?: boolean;
  builtInSample?: boolean;
  archived?: boolean;
  archivedAt?: string;
  archiveReason?: DesktopArchiveReason;
  replacedByDesktopId?: string;
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  activeVersionStarred: boolean;
  hasWriteOps: boolean;
  worldIds: string[];
  intents: string[];
  acceptsParams: string[];
  versionCount: number;
  updatedAt: string;
  /** 绑定的世界里当前不可用的那些；没有受影响的世界时不带此字段。只在桌面列表接口里计算 */
  affectedWorlds?: DesktopAffectedWorld[];
}

/**
 * 设计会话配置：只剩"改哪个已有桌面"和"下一轮基于哪一轮"两项，都是会话状态而非用户要填的表单。
 * 业务分类、桌面名称由模型生成；数据源默认使用所有已启用的世界（范围在「资产与能力 → 接入管理」里收窄）；
 * 设计模型取全局设置里的「桌面设计模型」（未指定时跟随复杂任务模型），不在会话里选。旧会话里残留的 name/category/worldIds/endpoint 字段不再被读取。
 */
export interface DesktopDesignConfig {
  initialRequest?: string;
  /** 若绑定已有桌面，则为重设计会话 */
  targetDesktopId?: string;
  targetDesktopName?: string;
  /** 下一轮修改所基于的轮次 ID；缺省在存在已完成轮次时可由 UI 指定 */
  baseRoundId?: string;
  /** 从会话组件无损手递来的结构化候选种子（仅含引用/元信息，不含历史数值） */
  componentSeeds?: VerifiedComponentSeed[];
  /** 全局 7 步设计蓝图草稿（由设计会话顶部折叠条编辑并随会话持久化） */
  blueprintDraft?: DesktopDesignBlueprint;
}

export interface DesktopDesignRoundCandidate {
  name: string;
  description: string;
  category: DesktopCategory;
  summary: string;
  html: string;
  manifest: DesktopManifest;
  warnings: string[];
  followUps?: string[];
}

/**
 * 设计思路：生成页面之前先快速给出的一份"我理解成什么、打算怎么做"。
 * 用户在几十秒内就能看到它，理解错了可以立刻停下改需求，不用等几分钟后才发现。
 * 它只是说明，不是安全边界：真正的绑定范围由后面的 Manifest 白名单校验在服务端强制。
 */
export interface DesktopDesignPlan {
  /** 一句话复述对需求的理解 */
  understanding: string;
  /** 页面打算包含的区块 */
  layout: string[];
  /** 要展示的指标与口径 */
  metrics: string[];
  /** 打算使用的世界操作（已由服务端核对过确实存在） */
  bindings: Array<{ worldId: string; operationId: string; label: string; reason: string }>;
  /** 需求里在已连接世界里没有对应数据/操作的部分：如实标出，不假装有 */
  gaps: string[];
  /** 为补全需求做的假设 */
  assumptions: string[];
}

/** 设计会话里的一条对话发言（规格阶段）：用户说话，助手回复并更新规格 */
export interface DesktopDesignTurn {
  id: string;
  createdAt: string;
  role: 'user' | 'assistant';
  text: string;
  /** 助手发言：当时规格的快照；"可生成"卡片据此渲染，点击生成时回传服务端重新判定 */
  spec?: DesktopDesignSpec;
  /** 助手发言：服务端当时的判定（权威）；界面不自己推断 */
  readiness?: SpecReadiness;
  /** 助手发言：当时的规格修订号，用来判断卡片是否已过期 */
  specRevision?: number;
  /** 调用失败的提示，不是模型回复；不会被送回模型 */
  isError?: boolean;
}

export interface DesktopDesignRound {
  baseActiveVersionId?: string | null;
  id: string;
  createdAt: string;
  /** 本版的需求说明：生成时取规格的目标 */
  prompt: string;
  /** 版本号：新桌面从 v1 起，重设计接着基线往后排；失败的轮次不占号 */
  versionNumber?: number;
  /** 生成所依据的规格快照与修订号：重试、"基于规格第 N 版"都用它 */
  spec?: DesktopDesignSpec;
  specRevision?: number;
  baseLabel?: string;
  /** 本轮的设计思路（先于页面生成，可能缺失：思路这一步失败时直接生成页面） */
  plan?: DesktopDesignPlan;
  model?: { provider: string; modelId: string; thinking?: string };
  durationMs?: number;
  usage?: TokenUsage;
  status: 'streaming' | 'done' | 'error';
  liveStatus?: string;
  traces?: ChatTraceItem[];
  error?: string;
  candidate?: DesktopDesignRoundCandidate;
  solidified?: {
    desktopId: string;
    desktopName: string;
    versionId: string;
    versionNumber: number;
    solidifiedAt: string;
  };
}

export type DesktopDesignStreamEvent =
  | { type: 'trace'; item: ChatTraceItem }
  | { type: 'plan'; plan: DesktopDesignPlan }
  | { type: 'done'; candidate: DesktopDesignRoundCandidate; usage?: TokenUsage; modelCalls?: number; durationMs: number }
  | { type: 'error'; error: string; usage?: TokenUsage; modelCalls?: number };

export interface DesktopTabState {
  desktopId: string;
  /** 多类型标签唯一键：运行时桌面为 desktopId，设计会话为 design:<sessionId> */
  tabId?: string;
  kind?: 'desktop' | 'design';
  designSessionId?: string;
  /** 跨桌面联动传入的当前参数 */
  params?: Record<string, string | number | boolean>;
  /** 来源桌面（用于显示返回来源提示） */
  sourceDesktopId?: string;
  sourceDesktopName?: string;
  /** 当同一 world 被修改后，标记本 Tab 切回时需刷新 */
  needsRefresh?: boolean;
  /** 参数变化序号，用于通知已打开的 iframe 增量更新 */
  paramsRevision?: number;
}

export function getDesktopTabKey(tab: Pick<DesktopTabState, 'tabId' | 'kind' | 'designSessionId' | 'desktopId'>): string {
  if (tab.tabId) return tab.tabId;
  if (tab.kind === 'design' && tab.designSessionId) return `design:${tab.designSessionId}`;
  return tab.desktopId;
}

export interface DesktopNavigationRequest {
  targetDesktopId?: string;
  intent?: string;
  params?: Record<string, string | number | boolean>;
}

export interface DesktopManifestDiff {
  addedOps: DesktopOperationBinding[];
  removedOps: DesktopOperationBinding[];
  writeOps: DesktopOperationBinding[];
  addedWorlds: string[];
  removedWorlds: string[];
  /** 含写操作或权限较上一固化版有新增时，必须弹出固化审查卡 */
  requiresReview: boolean;
}

export interface DesktopInvokeRequest {
  bindingId: string;
  params?: Record<string, unknown>;
  mode: 'runtime' | 'preview';
  /** 每个已打开桌面 Tab 实例带独立会话 ID，用于 World query ReferenceLedger 追踪 */
  runSessionId?: string;
}

/**
 * 运行态直连写入被拒绝时的错误码与说明。
 * 写入会改变外部系统的数据，必须先有“人工批准、幂等执行、读回确认”这条通道（见 WORLD_PROTOCOL §8），它还没有实现，
 * 所以目前一律拒绝。说明文字是固定短语：不带世界地址、操作名、参数或任何内部细节，页面和外壳都可以直接给用户看。
 */
export const DESKTOP_WRITE_NOT_ENABLED_CODE = 'WRITE_NOT_ENABLED';
export const DESKTOP_WRITE_NOT_ENABLED_MESSAGE =
  '当前版本暂不支持从桌面直接写入：写入会修改外部系统的数据，出于数据安全，必须先有人工批准、幂等执行和读回确认的流程，这条通道还没有开放。这不是页面故障，读取类功能不受影响。';

export interface DesktopInvokeResult extends Partial<ReadEvidence> {
  ok: boolean;
  dryRun?: boolean;
  payloadPreview?: {
    worldId: string;
    operationId: string;
    label: string;
    arguments: Record<string, unknown>;
    note: string;
  };
  worldId?: string;
  time_base?: string;
  clock?: number;
  as_of?: string;
  /** 类型化时间上下文（线上 snake_case）；缺省时 as_of 口径未声明 */
  time_context?: Record<string, unknown>;
  /** 本机接收时间（宿主盖戳） */
  received_at?: string;
  source?: string;
  maturity?: string;
  freshness?: string;
  truncated?: boolean;
  data?: unknown;
  objects?: unknown[];
  events?: unknown[];
  nextCursor?: string | null;
  error?: string;
  code?: string;
  /** 服务端为补齐引用型参数顺带读到的上游接口的绑定 ID（#434） */
  upstreamReads?: string[];
  /** 补齐引用型参数后实际用于读取的参数；只在有带入时返回，写进读取记录（#434） */
  resolvedArguments?: Record<string, string | number | boolean | string[]>;
  /** 仅 code === 'RATE_LIMITED' 时有：多少秒后可以重试 */
  retry_after_sec?: number;
}

/**
 * 一个来源声明的时间基：取自读取结果 `time_base`（例如 rfc3339，时刻带时区偏移）。
 * 由宿主（桌面外壳）从服务端返回的结果里取，不经过模型生成的页面，所以页面写没写、写对没写对都不影响它。
 */
export interface DesktopTimeBasis {
  worldId?: string;
  /** 来源标签（读取结果的 source）；结果没带来源时为空串 */
  source: string;
  /** 来源给出的原值，例如 rfc3339 */
  timeBase: string;
  /** 数据性质：取自 time_context.kind。仿真与实时来源的时刻写法相同，必须靠它区分 */
  nature?: string;
}

/** 桌面顶部副顶栏的实时状态：由宿主根据页面实际读到的结果累积，设计预览和运行态共用。 */
/** 宿主对一个必需区块的核验：期望由宿主用服务端回包自己算出，页面自报只用来比对（#255） */
export interface DesktopBlockCheck {
  ok: boolean;
  state: string;
  /** 结构签名：只含状态、类型、列，不含数值 */
  signature: string;
  reason?: string;
}

export interface DesktopLiveStatus {
  previewReads?: string[];
  /** 设计预览：各必需区块的宿主核验结果（区块 ID → 结果）；整体替换 */
  blockChecks?: Record<string, DesktopBlockCheck>;
  asOf?: string;
  source?: string;
  timeContext?: WorldTimeContext;
  receivedAt?: string;
  /** 本桌面读到的各来源的时间基；按来源分别记，混用两个来源时不互相覆盖 */
  timeBases?: DesktopTimeBasis[];
  /** 各操作最近一次读取的范围与截断说明，由宿主累积；整体替换 */
  evidence?: EvidenceEntry[];
  /** 本桌面读到的各操作的成熟度（操作名 → 服务端原值），由宿主累积；整体替换，不做增量合并 */
  readMaturity?: Record<string, string>;
}

/** 已知时间基原值的中文名；没见过的值原样显示，不猜。 */
const TIME_BASE_LABELS: Record<string, string> = {
  run_virtual_minute: '运行虚拟分钟',
  rfc3339: '带时区时刻',
};

/** 已知数据性质的中文名（time_context.kind） */
const NATURE_LABELS: Record<string, string> = { run: '仿真数据', live_source: '实时数据', snapshot: '历史快照' };

/**
 * 从一次读取结果里取出来源声明的时间基。读取顶层 time_base 或 Query 的 data.time_base：
 * 不是对象、不是字符串、空串、过长、含控制字符，一律当作没有声明（返回 null），不猜、不补。
 */
export function extractTimeBasis(result: {
  ok?: unknown;
  worldId?: unknown;
  time_base?: unknown;
  source?: unknown;
  data?: unknown;
  time_context?: Record<string, unknown>;
}): DesktopTimeBasis | null {
  if (!result || result.ok === false) return null;
  const data = result.data;
  const nested = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>).time_base : undefined;
  const raw = result.time_base === undefined ? nested : result.time_base;
  if (nested !== undefined && (typeof nested !== 'string' || nested.trim() !== String(raw).trim())) return null;
  if (typeof raw !== 'string') return null;
  const timeBase = raw.trim();
  // 控制字符与过长的值不进副顶栏；这是来自外部世界的文本，只放行短而干净的
  if (!timeBase || timeBase.length > 64 || /[\u0000-\u001f\u007f]/.test(timeBase)) return null;
  const source = typeof result.source === 'string' ? result.source.trim().slice(0, 80) : '';
  const kind = result.time_context?.kind;
  const nature = typeof kind === 'string' && Object.hasOwn(NATURE_LABELS, kind) ? kind : undefined;
  return { source, timeBase, ...(nature ? { nature } : {}), ...(typeof result.worldId === 'string' ? { worldId: result.worldId } : {}) };
}

/** 合并一条时间基：同一来源覆盖旧值，不同来源并列保留。没有变化时返回原数组，避免无谓刷新。 */
export function mergeTimeBases(prev: DesktopTimeBasis[], next: DesktopTimeBasis): DesktopTimeBasis[] {
  const i = prev.findIndex((e) => next.worldId ? e.worldId === next.worldId : !e.worldId && e.source === next.source);
  if (i < 0) return [...prev, next];
  if (prev[i].timeBase === next.timeBase && prev[i].source === next.source && prev[i].nature === next.nature) return prev;
  return prev.map((e, j) => (j === i ? next : e));
}

/** 副顶栏上的时间基文字，例如「时间基 制造运营（分析场景）：仿真数据 · 带时区时刻」；没有声明时返回空串。 */
export function formatTimeBases(list: DesktopTimeBasis[] | undefined): string {
  if (!list || list.length === 0) return '';
  const parts = list.map((e) => {
    const base = Object.hasOwn(TIME_BASE_LABELS, e.timeBase) ? TIME_BASE_LABELS[e.timeBase] : e.timeBase;
    const label = e.nature ? `${NATURE_LABELS[e.nature]} · ${base}` : base;
    const duplicate = list.some((other) => other !== e && other.source === e.source);
    const source = duplicate && e.worldId ? `${e.source}（${e.worldId}）` : e.source;
    return source ? `${source}：${label}` : label;
  });
  return `时间基 ${parts.join('；')}`;
}

/** 顶栏标签用的短文字：所有来源时间基相同时省去来源名；不同时必须写明来源，避免张冠李戴。 */
export function shortTimeBases(list: DesktopTimeBasis[] | undefined): string {
  if (!list?.length || new Set(list.map((e) => `${e.nature} ${e.timeBase}`)).size > 1) return formatTimeBases(list);
  return formatTimeBases([{ ...list[0], source: '' }]);
}

export interface DesktopWorldOption {
  worldId: string;
  label: string;
  unavailable?: boolean;
  reason?: string;
  accessMode?: 'read_only' | 'evented' | 'writable';
  /** 业务域名称，给人看 */
  domain?: string;
  /** 业务域编号，与分析目录的 domain 同一口径，用于筛选 */
  domainId?: string;
  source?: string;
  operations: DesktopWorldOperation[];
}

export interface DesktopWorldOperation {
  id: string;
  label: string;
  capability: string;
  kind: 'observe' | 'subscribe' | 'write' | 'query';
  objectType?: string;
  mode?: 'get' | 'list';
  status: 'enabled' | 'not_connected' | 'source_unavailable';
  disabledByPolicy?: boolean;
  produces?: string;
  parameters?: Array<{
    name: string;
    type: string;
    required?: boolean;
    enum?: Array<string | number | boolean>;
    minValue?: number;
    maxValue?: number;
    maxLength?: number;
    description?: string;
    fromOperation?: string;
    fromField?: string;
  }>;
  fields?: Array<{
    name: string;
    type: string;
    unit?: string;
    meaning: string;
    nullable?: boolean;
    nullMeans?: string;
    identifierKind?: string;
  }>;
  /** 字段列表被截断时，给出卡片声明的总数。 */
  fieldCount?: number;
}

function bindingKey(op: DesktopOperationBinding): string {
  return `${op.worldId}::${op.mode}::${op.operationId}::${op.objectType ?? ''}`;
}

/** 计算当前固化版与上一固化版（或空）的权限 Diff */
export function computeManifestDiff(
  prev: DesktopManifest | null | undefined,
  next: DesktopManifest,
): DesktopManifestDiff {
  const prevOps = prev?.operations ?? [];
  const prevKeys = new Set(prevOps.map(bindingKey));
  const nextKeys = new Set(next.operations.map(bindingKey));

  const addedOps = next.operations.filter((o) => !prevKeys.has(bindingKey(o)));
  const removedOps = prevOps.filter((o) => !nextKeys.has(bindingKey(o)));
  const writeOps = next.operations.filter((o) => o.access === 'write');

  const prevWorlds = new Set(prev?.worldIds ?? []);
  const nextWorlds = new Set(next.worldIds);
  const addedWorlds = next.worldIds.filter((w) => !prevWorlds.has(w));
  const removedWorlds = (prev?.worldIds ?? []).filter((w) => !nextWorlds.has(w));

  const requiresReview = writeOps.length > 0 || addedOps.length > 0 || addedWorlds.length > 0;
  return { addedOps, removedOps, writeOps, addedWorlds, removedWorlds, requiresReview };
}

/** 仅允许扁平标量作为跨桌面联动入参，过滤对象/数组/函数等危险值 */
export function sanitizeScalarParams(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 256);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** 按目标 ID → intent → acceptsParams 匹配候选跳转桌面 */
export function findMatchingDesktops(
  desktops: DesktopSummary[],
  req: DesktopNavigationRequest,
  currentDesktopId?: string,
): DesktopSummary[] {
  if (req.targetDesktopId) {
    const exact = desktops.find((d) => d.id === req.targetDesktopId);
    return exact ? [exact] : [];
  }
  const candidates = desktops.filter((d) => d.id !== currentDesktopId);
  if (req.intent) {
    const byIntent = candidates.filter((d) => d.intents.includes(req.intent!));
    if (byIntent.length > 0) return byIntent;
  }
  const paramKeys = Object.keys(sanitizeScalarParams(req.params));
  if (paramKeys.length > 0) {
    const scored = candidates
      .map((d) => ({
        desktop: d,
        hits: paramKeys.filter((k) => d.acceptsParams.includes(k)).length,
      }))
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits);
    if (scored.length > 0) return scored.map((x) => x.desktop);
  }
  return [];
}

/**
 * 宿主页（AgentPod 主站）响应头：限制主站内嵌框架能加载什么。
 * 只放行 about:（srcdoc）、data:、blob:，不放行任何 http(s) 地址。
 * 产物预览（ArtifactCard）使用 srcDoc，不受影响；工作桌面已切换为纯宿主 React 声明式渲染。
 */
export const DESKTOP_HOST_FRAME_SRC_POLICY = 'frame-src about: data: blob:';


// ─────────────────────────── 设计一轮要多久：只用本机同模型的真实历史 ───────────────────────────

export interface RoundDurationEstimate {
  lowMs: number;
  highMs: number;
  /** 用了多少条历史记录 */
  samples: number;
}

/**
 * 根据同一模型最近的真实耗时估计"整轮通常要多久"。
 * 样本少于 2 条不给估计（不编数字）；取最近 10 条已完成的记录，用 25%～75% 分位，避免个别极端值。
 */
export function estimateRoundDuration(
  rounds: DesktopDesignRound[],
  model: { provider?: string; modelId?: string } | undefined,
): RoundDurationEstimate | null {
  if (!model?.modelId) return null;
  const done = rounds
    .filter(
      (r) =>
        r.status === 'done' &&
        typeof r.durationMs === 'number' &&
        r.durationMs > 0 &&
        r.model?.modelId === model.modelId &&
        (!model.provider || r.model?.provider === model.provider),
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 10)
    .map((r) => r.durationMs as number)
    .sort((a, b) => a - b);
  if (done.length < 2) return null;
  const lowMs = done[Math.floor(0.25 * (done.length - 1))];
  const highMs = done[Math.ceil(0.75 * (done.length - 1))];
  return { lowMs, highMs, samples: done.length };
}

/** 毫秒 → "45 秒" / "1 分 20 秒"，给界面和测试共用 */
export function formatDurationZh(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest === 0 ? `${m} 分钟` : `${m} 分 ${rest} 秒`;
}
