/**
 * 桌面设计规格（Spec）：设计会话里"先落实、再一次性生成"的核心对象。
 *
 * 为什么有它：生成整页桌面是重任务。让模型在一句提示词里自己猜，满意度和准确率都不稳；
 * 改成会话里维护一份结构化规格，生成只是"按规格出页面"，规格没落实不让生成。
 *
 * 边界（AGENTS.md：安全边界不外包给 Prompt）：
 *  - 模型只负责"提议"规格内容和要问用户的问题；
 *  - "能不能生成"由本文件的 `evaluateSpecReadiness` 确定性判定，服务端在生成入口强制；
 *  - 数据绑定是否真实存在由服务端对照世界能力卡片校验（见 server/desktopDesigner.ts 的 normalizeSpec）。
 *
 * 本文件在前后端共享：不得读取运行环境变量，也不得引用 Node 内置模块。
 */
import type { DesktopBlockState, DesktopRequiredBlock } from './desktopBlocks.ts';
import type { DesktopAlignmentLedger, TasteBlueprintSnapshot } from './desktopBlueprint.ts';
import type { DesktopDesignPlan, DesktopManifest } from './desktopTypes.ts';

/** 一个需要用户回答的问题；有 options 时同时承担"2–3 个文字方案选一个"的职责 */
export interface DesktopSpecQuestion {
  /** 按位置生成（q1…），仅用于界面 key */
  id: string;
  text: string;
  /** 候选答案或方案；为空表示开放式提问 */
  options: Array<{ label: string; /** 方案的优缺点、所需数据是否具备等 */ detail?: string }>;
  /** 开放式提问的回答示例：告诉用户按什么格式、填到什么程度 */
  example?: string;
  /**
   * 关键问题：不回答就无法可靠生成（如"看哪条产线"）。
   * 非关键问题不阻止生成，生成时按默认假设处理，并在规格里留痕。
   */
  decisive: boolean;
}

export interface DesignDecision {
  kind: 'exclude' | 'restore';
  target: string;
  text: string;
  revision: number;
  /** 只指名称恰好是它的分区、指标或区块；用户从多处里只选了其中一处时使用 */
  exact?: true;
  /** 只指这个区块里的该列。区块 id 和名称都由规划模型重写，所以连同来源一起记下，才认得出是同一张表 */
  block?: { id: string; label: string; source: string };
}

/** 名称对不准或出现在多处时，服务端给用户的选项；选中后才记下对应的决定，不选就作废 */
export interface PendingChoice {
  question: string;
  options: Array<{ label: string; decisions: DesignDecision[] }>;
}

export interface DesktopDesignSpec {
  pendingChoices?: PendingChoice[];
  /** 本设计内用户明确的约束，服务端从用户发言规整，随规格签名。 */
  decisions?: DesignDecision[];
  /** 目标与使用场景：谁看、做什么决策 */
  goal: string;
  /** 页面区块 */
  sections: string[];
  /** 指标与口径 */
  metrics: string[];
  /** 计划绑定的世界操作（已由服务端核对确实存在） */
  bindings: Array<{ worldId: string; operationId: string; label: string; reason: string; arguments?: Record<string, string | number | boolean | string[]> }>;
  /** 必需业务区块：每块声明来源、操作、字段路径、类型与聚合规则，由宿主按真实回包校验并渲染（#255） */
  blocks: DesktopRequiredBlock[];
  /** 确认按钮带回的范围凭证，服务端重新核验。 */
  reviewId?: string;
  /** 规划时提出、经试读和字段复核不影响保留范围的疑点。随规格签名，不进入生成计划。 */
  scopeNotes?: string[];
  /** 仅在用户点击带范围说明的确认按钮时带回，不参与规格归一化。 */
  acceptedScopeNotes?: boolean;
  /** 影响已选范围的数据缺口，不能通过确认跳过。 */
  dataGaps: string[];
  /** 信息缺口：要用户回答的问题（最多 3 个，关键问题优先） */
  questions: DesktopSpecQuestion[];
  /** 为补全需求做的假设 */
  assumptions: string[];
}

export const SPEC_LIMITS = { items: 8, chars: 200, questions: 3, options: 4 } as const;

export function emptySpec(): DesktopDesignSpec {
  return { goal: '', sections: [], metrics: [], bindings: [], blocks: [], dataGaps: [], questions: [], assumptions: [] };
}

/**
 * 是否可以生成：
 *  - blocked：信息缺口，用户能补，必须先补；`blockers` 逐条写明还差什么
 *  - ready：可以直接生成
 */
export type SpecReadinessState = 'ready' | 'blocked';

export interface SpecReadiness {
  state: SpecReadinessState;
  /** Only a hint for the next planning call. Never a generation credential. */
  planningFeedback?: { details: string; candidate: string; proof: string };
  scope?: string;
  /** conditions 是本次试读实际用的条件，由服务端按绑定和卡片写出，不经过模型，也不写进规格 */
  checks?: Array<{ worldId: string; operationId: string; source: string; fields: string[]; conditions?: string }>;
  /** 必需区块按真实回包的逐块核验结果（#255）；signature 只含结构事实 */
  blocks?: Array<{ id: string; label: string; ok: boolean; state: DesktopBlockState; reason?: string; signature: string }>;
  /** 服务端确定性派生的三向对齐账本（P2） */
  alignment?: DesktopAlignmentLedger;
  /** 服务端读取的当前 Taste 规则快照（P2） */
  tasteSnapshot?: TasteBlueprintSnapshot;
  /** 阻止生成的原因（信息缺口）；state 不是 blocked 时为空 */
  blockers: string[];
  /** 数据缺口，原样带出，供界面明说"请移除缺口或补足数据" */
  dataGaps: string[];
}

export function evaluateSpecReadiness(spec: DesktopDesignSpec): SpecReadiness {
  const blockers: string[] = [];

  if (!spec.goal.trim()) blockers.push('还没有明确要做什么（目标与使用场景）');
  if (spec.sections.length === 0 && spec.metrics.length === 0) {
    blockers.push('还没有确定页面区块或要看的指标');
  }
  if (!spec.bindings.length) blockers.push('还没有数据来源，请先连接可用的 MCP 接口');
  // 每个读取绑定至少对应一个必需区块；区块的来源必须在绑定里（#255）
  if (spec.bindings.length && !spec.blocks.length) blockers.push('还没有声明必需业务区块（来源、字段路径、类型）');
  for (const b of spec.blocks) {
    if (!spec.bindings.some((x) => x.worldId === b.worldId && x.operationId === b.operationId)) {
      blockers.push('区块「' + b.label + '」的来源不在已确认的接口里');
    }
  }
  for (const gap of spec.dataGaps) blockers.push('未覆盖 · ' + gap);
  for (const q of spec.questions) {
    if (q.decisive) blockers.push(`待回答：${q.text}`);
  }

  if (blockers.length > 0) return { state: 'blocked', blockers, dataGaps: spec.dataGaps };
  return { state: 'ready', blockers: [], dataGaps: spec.dataGaps };
}

/**
 * 规格 → 设计思路：生成阶段沿用既有的 formatPlanForPrompt 与轮次里的「设计思路」展示，
 * 不再维护第二套提示词格式。非关键问题按"未回答，采用默认"记入假设，让页面如实体现。
 */
export function specToPlan(spec: DesktopDesignSpec): DesktopDesignPlan {
  const unanswered = spec.questions.filter((q) => !q.decisive).map((q) => `未确认：${q.text}（按常规做法处理）`);
  return {
    understanding: spec.goal,
    layout: spec.sections,
    metrics: spec.metrics,
    bindings: spec.bindings,
    gaps: spec.dataGaps,
    assumptions: [...spec.assumptions, ...unanswered].slice(0, SPEC_LIMITS.items),
  };
}

// ───────────────────────────── 绑定的操作名 vs 世界卡片（issue #139） ────────────

/**
 * 绑定里的操作名与世界卡片对账的结果。
 * - exact：卡片里就有这个 ID；
 * - resolved：卡片里没有，但**恰好一个**操作以「.<该名字>」结尾（模型去掉了域前缀，如
 *   `read_work_order_flow` → `mes.analysis.read_work_order_flow`），可以确定性地对应过去；
 * - ambiguous：不止一个操作以它结尾，不替用户猜；
 * - missing：没有对应的操作（suggestions 是名字相近的几个，只用于提示，绝不自动采用）。
 */
export type OperationMatch =
  | { kind: 'exact'; id: string }
  | { kind: 'resolved'; id: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'missing'; suggestions: string[] };

const SUGGESTION_LIMIT = 3;
const tokensOf = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * 把模型写的操作名对到卡片里的真实操作 ID。纯函数、结果只取决于入参：
 * 唯一后缀才归一（边界必须是点号，`flow` 不会匹配 `read_work_order_flow`）；
 * "最近似"只按词重合度排序，用于提示，不参与绑定。
 */
export function resolveOperationId(requested: string, cardIds: ReadonlyArray<string>): OperationMatch {
  const want = requested.trim();
  if (cardIds.includes(want)) return { kind: 'exact', id: want };
  if (want) {
    const bySuffix = cardIds.filter((id) => id.endsWith(`.${want}`));
    if (bySuffix.length === 1) return { kind: 'resolved', id: bySuffix[0] };
    if (bySuffix.length > 1) return { kind: 'ambiguous', candidates: [...bySuffix].sort() };
  }
  const wantTokens = new Set(tokensOf(want));
  const scored = wantTokens.size === 0
    ? []
    : cardIds
        .map((id) => ({ id, score: tokensOf(id).filter((t) => wantTokens.has(t)).length / wantTokens.size }))
        .filter((x) => x.score >= 0.6)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { kind: 'missing', suggestions: scored.slice(0, SUGGESTION_LIMIT).map((x) => x.id) };
}

// ───────────────────────────── 标准绑定 ID（issue #133） ────────────

/** 一个绑定的标准 ID：由规格里的 worldId + operationId 确定性派生，与提示词措辞无关 */
export interface CanonicalBindingId {
  worldId: string;
  operationId: string;
  id: string;
}

/** 只留字母数字下划线：其余字符（点、冒号、横线、空格…）折成单个下划线，去首尾下划线 */
const sanitizeIdPart = (raw: string): string => raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');

/**
 * 由规格里的绑定派生标准 ID：同一组绑定永远得到同一组 ID，不依赖模型怎么起名。
 * - 默认取操作 ID 的规整形态，如 `mes.production.read_shift_capacity_snapshot` → `mes_production_read_shift_capacity_snapshot`；
 * - 两个不同世界出现同名操作时，才加世界 ID 前缀区分（与出现顺序无关）；
 * - 同一世界同一操作重复出现只算一个。
 * 上限 64 字符；规整后为空时退回 `op`。
 */
export function canonicalBindingIds(
  bindings: ReadonlyArray<{ worldId: string; operationId: string }>,
): CanonicalBindingId[] {
  const seen = new Set<string>();
  const distinct: Array<{ worldId: string; operationId: string }> = [];
  for (const b of bindings) {
    const key = `${b.worldId}\u0000${b.operationId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push({ worldId: b.worldId, operationId: b.operationId });
  }
  const base = (b: { operationId: string }) => sanitizeIdPart(b.operationId).slice(0, 64) || 'op';
  const counts = new Map<string, number>();
  for (const b of distinct) counts.set(base(b), (counts.get(base(b)) ?? 0) + 1);
  const used = new Set<string>();
  return distinct.map((b) => {
    const clash = (counts.get(base(b)) ?? 0) > 1;
    let id = clash ? `${sanitizeIdPart(b.worldId)}_${base(b)}`.slice(0, 64) : base(b);
    // 极端情况（规整后仍相同）：按出现顺序加序号，保证同一 Manifest 里不重复
    for (let n = 2; used.has(id); n += 1) id = `${id.slice(0, 60)}_${n}`;
    used.add(id);
    return { worldId: b.worldId, operationId: b.operationId, id };
  });
}

/**
 * 校验模型输出的 Manifest 是否用了约定的绑定 ID。只报告，不改写：
 * 页面里写死了模型起的名字，只改 Manifest 会让页面调用对不上白名单。
 */
export function checkBindingIds(
  manifest: Pick<DesktopManifest, 'operations'>,
  expected: ReadonlyArray<CanonicalBindingId>,
): string[] {
  const warnings: string[] = [];
  for (const e of expected) {
    const same = manifest.operations.filter((o) => o.worldId === e.worldId && o.operationId === e.operationId);
    if (same.length === 0) {
      warnings.push(`规格里的绑定「${e.worldId}.${e.operationId}」没有出现在 Manifest 中，页面可能没有用上它。`);
    } else if (!same.some((o) => o.id === e.id)) {
      warnings.push(
        `绑定「${e.worldId}.${e.operationId}」的 ID 是「${same.map((o) => o.id).join('、')}」，与约定的「${e.id}」不一致；` +
          '页面与 Manifest 在本次生成内是一致的，但外部集成按约定 ID 调用会被白名单拒绝。',
      );
    }
  }
  return warnings;
}
