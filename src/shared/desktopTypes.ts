import type { WorldTimeContext } from './worldTime.ts';
import type { ReadEvidence } from './worldEvidence.ts';
import type { EvidenceEntry } from './desktopEvidenceView.ts';
/**
 * 制造运营工作桌面（Operations Desktop）共享类型与纯逻辑函数。
 * 前后端共用，不依赖 Node fs 或 DOM。
 */
import type { DesktopRequiredBlock } from './desktopBlocks.ts';
import type { DesktopDesignSpec, SpecReadiness } from './desktopSpec.ts';
import { DESKTOP_BLOCK_RUNTIME_SCRIPT } from './desktopBlockRuntime.ts';
import { DESKTOP_WIDGET_RUNTIME_SCRIPT } from './desktopWidgetRuntime.ts';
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
 * 注入到 sandbox="allow-scripts" iframe 里的 AgentPodDesktop 受控桥接脚本。
 * 通过随机 bridgeToken + event.source 校验，确保只有当前实例可与宿主页通信。
 */
/**
 * 桌面页面（模型生成的 HTML）的内容安全策略，由 wrapDesktopHtmlWithBridge 放在文档最前面。
 *
 * 为什么需要：`sandbox="allow-scripts"` 只防"读主站"，不限制网络——实测未加策略时，页面脚本用图片信标、
 * fetch、sendBeacon、WebSocket 等 10 种方式都能把通过桥接读到的世界数据送到任意外部地址。
 * 这条策略把外发通道全部关掉：页面只能运行内联脚本和内联样式，只能加载 data:/blob: 的图片与字体，
 * 不能发任何网络请求、不能嵌套框架、不能提交表单。数据只能经 postMessage 回到宿主。
 *
 * 注意：此策略封不住"页面把自己导航到外部地址"（实测），那一项由宿主页响应头 DESKTOP_HOST_FRAME_SRC_POLICY 封住。
 * 两者缺一不可。
 */
export const DESKTOP_IFRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'";

/**
 * 宿主页（AgentPod 主站）响应头：限制主站内嵌框架能加载什么。
 * 只放行 about:（srcdoc）、data:、blob:，不放行任何 http(s) 地址——于是沙箱 iframe 里的脚本
 * 无法把自己导航到外部地址（`location.href = 'https://…?d=数据'`），这是页面内策略做不到的。
 * 主站自己的内嵌框架（桌面画布、产物预览）都是 srcDoc，不受影响。
 */
export const DESKTOP_HOST_FRAME_SRC_POLICY = 'frame-src about: data: blob:';

export function buildDesktopBridgeScript(opts: {
  desktopId: string;
  bridgeToken: string;
  mode: 'runtime' | 'preview';
  initialParams?: Record<string, string | number | boolean>;
  /** 必需业务区块：宿主据此在页面里渲染占位元素（#255） */
  blocks?: DesktopRequiredBlock[];
  /** 区块对应的 Manifest 绑定 ID（按 worldId+operationId 解析） */
  bindings?: Array<{ id: string; worldId: string; operationId: string }>;
}): string {
  const safeInit = JSON.stringify({
    desktopId: opts.desktopId,
    bridgeToken: opts.bridgeToken,
    mode: opts.mode,
    initialParams: opts.initialParams ?? {},
  }).replace(/</g, '\\u003c');
  // 解析不到绑定的区块不下发：页面里该占位不会被渲染，核验会指出缺哪一块
  const runtimeBlocks = (opts.blocks ?? []).flatMap((b) => {
    const binding = opts.bindings?.find((x) => x.worldId === b.worldId && x.operationId === b.operationId);
    return binding ? [{ ...b, bindingId: binding.id }] : [];
  });
  const safeBlocks = JSON.stringify(runtimeBlocks).replace(/</g, '\\u003c');

  return `<script>
(function(){
  // 关掉 WebRTC：内容安全策略封不住它（STUN/TURN 请求能把数据带出去）。必须在任何生成脚本之前执行，
  // 所以桥接脚本总是紧跟在内容安全策略之后、排在整个文档最前面。
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection'].forEach(function(n) {
    try { Object.defineProperty(window, n, { value: undefined, writable: false, configurable: false }); } catch (e) {}
  });
  var CFG = ${safeInit};
  var seq = 0;
  var pending = Object.create(null);
  var listeners = [];
  var currentParams = Object.assign({}, CFG.initialParams || {});

  function post(type, extra) {
    window.parent.postMessage(Object.assign({
      __agentpodDesktop: true,
      token: CFG.bridgeToken,
      desktopId: CFG.desktopId,
      type: type
    }, extra || {}), '*');
  }

  function rpc(type, payload) {
    return new Promise(function(resolve) {
      var reqId = 'req_' + (++seq) + '_' + Date.now();
      var startedAt = performance.now();
      var timer = setTimeout(function() {
        delete pending[reqId];
        if (type === 'invoke') post('invoke_timeout', { durationMs: performance.now() - startedAt });
        resolve({ ok: false, code: 'TIMEOUT', error: '宿主机桥接响应超时' });
      }, 30000);
      pending[reqId] = function(resp) {
        clearTimeout(timer);
        resolve(resp || { ok: false, error: '无响应' });
      };
      post(type, { reqId: reqId, payload: payload });
    });
  }

  window.addEventListener('message', function(ev) {
    var data = ev.data;
    if (!data || data.__agentpodHost !== true || data.token !== CFG.bridgeToken) return;
    if (data.type === 'rpc_reply' && data.reqId && pending[data.reqId]) {
      var fn = pending[data.reqId];
      delete pending[data.reqId];
      fn(data.result);
      return;
    }
    if (data.type === 'params_changed') {
      currentParams = Object.assign({}, data.params || {});
    }
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i]({ type: data.type, payload: data.params || data.payload }); } catch (e) {}
    }
  });

  window.addEventListener('error', function(ev) {
    post('runtime_error', { message: String(ev && ev.message ? ev.message : '脚本运行错误') });
  });
  window.addEventListener('unhandledrejection', function(ev) {
    var msg = ev && ev.reason ? (ev.reason.message || String(ev.reason)) : '未处理的异步异常';
    post('runtime_error', { message: msg });
  });

  window.AgentPodDesktop = {
    mode: CFG.mode,
    invoke: function(bindingId, params) {
      return rpc('invoke', { bindingId: String(bindingId || ''), params: params || {}, mode: CFG.mode });
    },
    createReadRefresh: function(config) {
      var button = config.button;
      var notice = config.notice;
      var reads = config.reads;
      var label = button.textContent;
      var noticeDisplay = notice.style.display;
      var busy = false;

      function setNotice(message) {
        notice.textContent = message;
        notice.style.display = message ? noticeDisplay : 'none';
        if (message && window.getComputedStyle(notice).display === 'none') notice.style.display = 'block';
      }

      async function refresh() {
        if (busy) return;
        busy = true;
        button.disabled = true;
        button.textContent = '刷新中…';
        try {
          var replies = await Promise.all(reads.map(function(read) {
            var params = Object.assign({}, read.params);
            Object.entries(read.filters || {}).forEach(function(entry) {
              var value = entry[1];
              if (value != null && (typeof value !== 'string' || value.trim() !== '')) params[entry[0]] = value;
            });
            return window.AgentPodDesktop.invoke(read.bindingId, params);
          }));
          var failed = replies.filter(function(reply) { return reply?.ok !== true; });
          if (failed.length) {
            var wait = Math.max(0, ...failed.map(function(reply) {
              var seconds = reply?.retry_after_sec;
              return reply?.code === 'RATE_LIMITED' && Number.isFinite(seconds) ? Math.ceil(seconds) : 0;
            }));
            setNotice(wait > 0
              ? '刷新过于频繁，请等待 ' + wait + ' 秒后重试。'
              : (failed[0]?.error || '读取失败，请重试。'));
            return;
          }
          await config.render(replies);
          setNotice('');
        } catch {
          setNotice('刷新失败，请重试。');
        } finally {
          busy = false;
          button.textContent = label;
          button.disabled = false;
        }
      }

      notice.setAttribute('role', 'status');
      setNotice('');
      button.addEventListener('click', refresh);
      window.AgentPodDesktop.onEvent(function(ev) {
        if (ev.type === 'refresh') refresh();
      });
      return refresh;
    },
    navigate: function(req) {
      return rpc('navigate', req || {});
    },
    getInitialParams: function() {
      return Object.assign({}, currentParams);
    },
    onEvent: function(cb) {
      if (typeof cb === 'function') listeners.push(cb);
      return function() {
        listeners = listeners.filter(function(x) { return x !== cb; });
      };
    },
    reportStatus: function(status) {
      post('status', { status: status || {} });
    }
  };

  // 必需业务区块的下发数据与桥接令牌：供后面注入的区块运行时读取（#255）
  window.__AP_BLOCKS__ = ${safeBlocks};
  window.__AP_BLOCK_TOKEN__ = CFG.bridgeToken;
  window.__AP_BLOCK_DESKTOP__ = CFG.desktopId;

  // ---- 交互桥接（仅运行态）：划选文字、组件引用、筛选控件当前值 ----
  // 这里报给宿主的内容都是页面自报：页面脚本与本脚本在同一个 window，能改写这些函数，
  // 所以宿主只拿它说明"用户指的是哪里、页面上选了什么条件"，不当作事实（事实只认服务端读取记录）。
  // 注意：本段在 TS 模板字符串里，正则里的反斜杠必须写成双反斜杠，不得出现反引号与美元花括号。
  if (CFG.mode === 'runtime') (function() {
    var SEND_MAX = 2000;
    function rectOf(r) { return { x: r.left, y: r.top, w: r.width, h: r.height }; }

    // 1) 划选：松开鼠标/按住 Shift 选择后上报文字与位置，由宿主在选区旁画"问问这个"按钮
    var selShown = false;
    var scrollTimer = null;
    function reportSelection() {
      var sel = window.getSelection && window.getSelection();
      var text = sel ? String(sel.toString()) : '';
      if (!sel || sel.rangeCount === 0 || !text.trim()) { clearSelection(); return; }
      selShown = true;
      post('selection', { payload: { text: text.slice(0, SEND_MAX), length: text.length, rect: rectOf(sel.getRangeAt(0).getBoundingClientRect()) } });
    }
    function clearSelection() {
      if (!selShown) return;
      selShown = false;
      post('selection', { payload: { text: '' } });
    }
    document.addEventListener('mouseup', function() { setTimeout(reportSelection, 0); });
    document.addEventListener('keyup', function(e) {
      if (e.shiftKey || ((e.ctrlKey || e.metaKey) && e.key === 'a')) setTimeout(reportSelection, 0);
    });
    document.addEventListener('selectionchange', function() {
      var s = window.getSelection && window.getSelection();
      if (!s || !String(s.toString()).trim()) clearSelection();
    });
    // 滚动时选区位置变了：先隐藏按钮，停下后按新位置重报
    window.addEventListener('scroll', function() {
      if (!selShown) return;
      post('selection', { payload: { text: '' } });
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(reportSelection, 200);
    }, true);

    // 2) 组件引用：鼠标移到带 data-apw-ref 的块上，出现虚线框和"问问这个"按钮
    var pickBtn = null, pickFrame = null, pickTarget = null;
    function ensurePick() {
      if (pickBtn) return;
      pickFrame = document.createElement('div');
      pickFrame.style.cssText = 'all:initial;position:fixed;z-index:2147483646;display:none;pointer-events:none;border:2px dashed #2563eb;border-radius:6px;box-sizing:border-box';
      pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.textContent = '问问这个';
      pickBtn.style.cssText = 'all:initial;position:fixed;z-index:2147483647;display:none;padding:0 8px;height:22px;border-radius:5px;background:#2563eb;color:#fff;font:12px/22px sans-serif;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.25)';
      pickBtn.addEventListener('click', function(ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var el = pickTarget;
        if (!el) return;
        var text = String(el.innerText || el.textContent || '');
        post('pick', { payload: {
          label: el.getAttribute('data-apw-ref') || '',
          bindingId: el.getAttribute('data-apw-binding') || '',
          text: text.slice(0, SEND_MAX),
          length: text.length
        } });
        hidePick();
      });
      document.documentElement.appendChild(pickFrame);
      document.documentElement.appendChild(pickBtn);
    }
    function hidePick() {
      pickTarget = null;
      if (pickBtn) { pickBtn.style.display = 'none'; pickFrame.style.display = 'none'; }
    }
    function showPick(el) {
      var r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 24) { hidePick(); return; }
      ensurePick();
      pickTarget = el;
      pickFrame.style.display = 'block';
      pickFrame.style.left = r.left + 'px';
      pickFrame.style.top = r.top + 'px';
      pickFrame.style.width = r.width + 'px';
      pickFrame.style.height = r.height + 'px';
      pickBtn.style.display = 'block';
      pickBtn.style.top = Math.max(4, r.top + 4) + 'px';
      pickBtn.style.left = Math.max(4, Math.min(window.innerWidth - 72, r.right - 72)) + 'px';
    }
    document.addEventListener('mouseover', function(e) {
      var t = e.target;
      if (t === pickBtn) return;
      var el = t && t.closest ? t.closest('[data-apw-ref]') : null;
      if (el) showPick(el); else hidePick();
    });
    document.addEventListener('mousedown', function(e) { if (e.target !== pickBtn) hidePick(); });
    document.addEventListener('mouseleave', hidePick);

    // 3) 筛选控件当前值：input/select/textarea 的可见标签与值。密码、隐藏域、文件框不收。
    var SKIP_TYPES = { password: 1, hidden: 1, file: 1, button: 1, submit: 1, reset: 1, image: 1 };
    function labelText(lb) {
      var s = '';
      for (var n = lb.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) s += n.nodeValue;
        else if (n.nodeType === 1 && !/^(SELECT|INPUT|TEXTAREA|OPTION)$/.test(n.tagName)) s += n.textContent;
      }
      return s;
    }
    function labelOf(el) {
      var t = el.getAttribute('aria-label');
      if (!t && el.labels && el.labels.length) t = labelText(el.labels[0]);
      if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.id;
      return String(t || '').replace(/\\s+/g, ' ').trim();
    }
    function optText(o) { return String(o.textContent || '').replace(/\\s+/g, ' ').trim(); }
    function controlOf(el) {
      var tag = el.tagName, type = String(el.type || '').toLowerCase();
      if (SKIP_TYPES[type] || el.closest('[data-apw-private]')) return null;
      if (el.offsetParent === null && window.getComputedStyle(el).position !== 'fixed') return null;
      if (tag === 'SELECT') {
        var opts = el.selectedOptions ? Array.prototype.slice.call(el.selectedOptions) : [];
        if (!opts.length) return null;
        var v = opts.map(function(o) { var tx = optText(o); return tx && o.value && tx !== o.value ? tx + '（' + o.value + '）' : (tx || o.value); }).join('、');
        return { label: labelOf(el), value: v };
      }
      if (type === 'checkbox') return { label: labelOf(el), value: el.checked ? '已勾选' : '未勾选' };
      if (type === 'radio') {
        if (!el.checked) return null;
        var fs = el.closest('fieldset');
        var lg = fs && fs.querySelector('legend');
        return { label: (lg && lg.textContent) || el.getAttribute('name') || labelOf(el), value: labelOf(el) || el.value };
      }
      return { label: labelOf(el), value: String(el.value || '') };
    }
    var lastCtl = '';
    function pushControls() {
      var list = [];
      var els = document.querySelectorAll('input,select,textarea');
      for (var i = 0; i < els.length && list.length < 40; i++) {
        var c = controlOf(els[i]);
        if (c && c.label && c.value) list.push(c);
      }
      var s = JSON.stringify(list);
      if (s === lastCtl) return;
      lastCtl = s;
      post('controls', { payload: list });
    }
    var ctlTimer = null;
    function schedulePush(ms) { clearTimeout(ctlTimer); ctlTimer = setTimeout(pushControls, ms); }
    document.addEventListener('input', function() { schedulePush(300); }, true);
    document.addEventListener('change', function() { schedulePush(300); }, true);
    window.addEventListener('load', function() { schedulePush(500); });
    // 页面重绘筛选区、接口返回后才出现控件等情况没有统一事件，低频比对兜底；内容没变不上报
    setInterval(pushControls, 2000);
  })();
})();
${DESKTOP_WIDGET_RUNTIME_SCRIPT}
${DESKTOP_BLOCK_RUNTIME_SCRIPT}
</script>`;
}

/** 把桥接脚本注入 HTML5 文档的 <head>（若无则加在文档最前面） */
export function wrapDesktopHtmlWithBridge(
  html: string,
  opts: {
    desktopId: string;
    bridgeToken: string;
    mode: 'runtime' | 'preview';
    initialParams?: Record<string, string | number | boolean>;
    blocks?: DesktopRequiredBlock[];
    bindings?: Array<{ id: string; worldId: string; operationId: string }>;
  },
): string {
  // 内容安全策略与桥接脚本都放在**整个文档的最前面**，不去按字符串找 <head>：
  // 生成的页面可以在注释里写 "<head>"、或把 <script> 放在 <head> 之前，按字符串插入会被绕过（实测）。
  // 紧跟 DOCTYPE 的 <meta> 会让解析器隐式创建 html/head；后面原文档自己的 DOCTYPE 会被忽略，
  // <html>/<head> 标签的属性会合并进去，页面照常渲染。
  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${DESKTOP_IFRAME_CSP}">\n${buildDesktopBridgeScript(opts)}\n${html}`;
}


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
