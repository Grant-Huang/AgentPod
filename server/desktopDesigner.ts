/**
 * 制造运营工作桌面 · G-UI 设计与重设计引擎（`server/desktopDesigner.ts`）。
 *
 * 设计时读取：
 *  - 真实 World 能力卡片（通过 WorldRegistry，不含后端地址与密钥）
 *  - 用户的 Memory / Soul / Taste（尤其 html_ui & charts 维度品味规则）
 *  - L1 制造知识库（已确认术语词典 Glossary + 当前挂载文档上下文）
 */
import type {
  DesktopCategory,
  DesktopDesignPlan,
  DesktopManifest,
  DesktopOperationBinding,
  DesktopOperationMode,
  DesktopWorldOption,
  OperationsDesktop,
} from '../src/shared/desktopTypes.ts';
import {
  SPEC_LIMITS,
  emptySpec,
  evaluateSpecReadiness,
  specToPlan,
  type DesktopDesignSpec,
  type DesktopSpecQuestion,
  type SpecReadiness,
} from '../src/shared/desktopSpec.ts';
import type { ChatTraceItem, ModelEndpointConfig, TokenUsage } from '../src/shared/types.ts';
import { buildCognitivePromptBlocks } from './cognition.ts';
import { getDocumentContexts } from './docParser.ts';
import { invokeGatewayModel } from './gateway.ts';
import { getEffectiveEntries } from './meeting/glossary.ts';
import type { WorldRegistry } from './world/registry.ts';

/** 提取前端与设计器可见的 World 能力摘要（绝不返回任何连接命令/URL/密钥） */
export async function listDesktopWorldOptions(reg: WorldRegistry): Promise<DesktopWorldOption[]> {
  const overviews = await reg.overview();
  return overviews.map((w) => {
    if (w.status !== 'ok' || !w.caps) {
      return {
        worldId: w.worldId,
        label: w.label,
        unavailable: true,
        reason: w.reason || (w.status === 'unavailable' ? '世界服务当前不可用' : '业务域冲突'),
        operations: [],
      };
    }
    const src = w.caps.card?.source;
    const sourceText = src ? (src.instance ? `${src.label}（${src.instance}）` : src.label) : undefined;
    return {
      worldId: w.worldId,
      label: w.label,
      accessMode: w.caps.accessMode,
      domain: w.caps.card?.domain.label,
      source: sourceText,
      operations: w.operations.map((o) => ({
        id: o.id,
        label: o.label,
        capability: o.capability,
        kind: o.kind,
        objectType: o.objectType,
        mode: o.mode,
        status: o.status,
        disabledByPolicy: o.disabledByPolicy,
        parameters: o.parameters?.map((p) => ({
          name: p.name,
          type: p.type,
          required: p.required,
          description: p.description,
          fromOperation: p.from?.operation,
          fromField: p.from?.field,
        })),
        fields: o.fields?.slice(0, 12).map((f) => ({
          name: f.name,
          type: f.type,
          unit: f.unit,
          meaning: f.meaning,
        })),
      })),
    };
  });
}

function normalizeMode(rawMode: unknown, cardKind?: string, cardObsMode?: string): DesktopOperationMode {
  if (cardKind === 'write' || rawMode === 'write') return 'write';
  if (cardKind === 'query' || rawMode === 'query') return 'query';
  if (cardKind === 'subscribe' || rawMode === 'subscribe') return 'subscribe';
  if (cardKind === 'observe') return cardObsMode === 'get' ? 'observe_get' : 'observe_list';
  if (rawMode === 'observe_get' || rawMode === 'observe_list') return rawMode;
  return 'query';
}

/**
 * 校验并规范化模型输出的 Manifest，强制由服务端 WorldCard 判定 read / write 属性，
 * 防止模型把真实写操作误标或伪装为只读操作。
 */
export async function verifyAndNormalizeManifest(
  raw: unknown,
  reg: WorldRegistry,
): Promise<{ manifest: DesktopManifest; warnings: string[] }> {
  const warnings: string[] = [];
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawOps = Array.isArray(obj.operations) ? obj.operations : [];
  const rawIntents = Array.isArray(obj.intents) ? obj.intents : [];
  const rawAccepts = Array.isArray(obj.acceptsParams) ? obj.acceptsParams : [];
  const rawWorlds = Array.isArray(obj.worldIds) ? obj.worldIds : [];

  const ops: DesktopOperationBinding[] = [];
  const worldIdSet = new Set<string>(rawWorlds.filter((x): x is string => typeof x === 'string' && x.length > 0));

  for (let i = 0; i < rawOps.length; i++) {
    const item = rawOps[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') continue;
    const worldId = typeof item.worldId === 'string' ? item.worldId.trim() : '';
    const operationId = typeof item.operationId === 'string' ? item.operationId.trim() : '';
    if (!worldId || !operationId) continue;
    worldIdSet.add(worldId);

    let cardOp: { label: string; kind: string; mode?: string; objectType?: string } | undefined;
    try {
      const { operations } = await reg.visibleOperations(worldId);
      const found = operations.find(
        (o) =>
          o.id === operationId ||
          (o.kind === 'observe' && o.objectType && `${o.objectType}:${o.mode ?? 'list'}` === operationId),
      );
      if (found) {
        cardOp = { label: found.label, kind: found.kind, mode: found.mode, objectType: found.objectType };
      } else {
        warnings.push(`操作「${operationId}」未在世界「${worldId}」当前可见卡片中找到`);
      }
    } catch {
      warnings.push(`世界「${worldId}」当前不可用，已保留绑定声明等待连接恢复`);
    }

    const mode = normalizeMode(item.mode, cardOp?.kind, cardOp?.mode);
    const access: 'read' | 'write' = mode === 'write' ? 'write' : 'read';
    ops.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : operationId,
      worldId,
      operationId,
      label: cardOp?.label || (typeof item.label === 'string' && item.label.trim() ? item.label.trim() : operationId),
      mode,
      objectType: cardOp?.objectType || (typeof item.objectType === 'string' ? item.objectType : undefined),
      access,
    });
  }

  const manifest: DesktopManifest = {
    worldIds: [...worldIdSet],
    operations: ops,
    intents: rawIntents.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).map((x) => x.trim()),
    acceptsParams: rawAccepts
      .filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(x.trim()))
      .map((x) => x.trim()),
    ...(typeof obj.linkedDagId === 'string' && obj.linkedDagId.trim() ? { linkedDagId: obj.linkedDagId.trim() } : {}),
    ...(typeof obj.linkedSkillId === 'string' && obj.linkedSkillId.trim() ? { linkedSkillId: obj.linkedSkillId.trim() } : {}),
    ...(typeof obj.refreshIntervalSec === 'number' && Number.isFinite(obj.refreshIntervalSec)
      ? { refreshIntervalSec: Math.max(0, Math.min(3600, Math.trunc(obj.refreshIntervalSec))) }
      : {}),
  };

  return { manifest, warnings };
}

function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('模型未返回有效 JSON 格式的工作桌面结构');
  }
}


// ───────────────────────────── 过程信息：把"系统在做什么"写具体 ─────────────────────────────

/** 世界步骤的细节：逐个说明读到了哪些世界、各有多少操作；不可用的如实说明原因 */
function describeWorldsForTrace(
  all: Array<{ label: string; worldId: string; unavailable?: boolean; reason?: string; operations: unknown[] }>,
  usableCount: number,
  totalOps: number,
): string {
  if (all.length === 0) return '未连接外部世界，将生成带示例数据标识的交互原型';
  const lines = [`可用 ${usableCount} 个世界，共 ${totalOps} 项操作`];
  for (const w of all.slice(0, 6)) {
    lines.push(
      w.unavailable
        ? `· ${w.label || w.worldId}：不可用（${(w.reason || '原因未知').slice(0, 60)}）`
        : `· ${w.label || w.worldId}：${w.operations.length} 项操作`,
    );
  }
  if (all.length > 6) lines.push(`· …另有 ${all.length - 6} 个世界`);
  return lines.join('\n');
}

/** 校验步骤的细节：最终绑定了什么、哪些写操作、有哪些提醒（模型声明的但不存在的绑定会在提醒里） */
function describeManifestForTrace(manifest: DesktopManifest, warnings: string[]): string {
  const ops = manifest.operations;
  const lines = [`绑定 ${manifest.worldIds.length} 个世界 · ${ops.length} 项操作`];
  if (ops.length > 0) {
    const shown = ops.slice(0, 6).map((o) => `${o.label || o.id}${o.access === 'write' ? '（写）' : ''}`);
    lines.push(`操作：${shown.join('、')}${ops.length > 6 ? ` 等 ${ops.length} 项` : ''}`);
  }
  const writes = ops.filter((o) => o.access === 'write').length;
  if (writes > 0) lines.push(`其中 ${writes} 项写操作：固化前一律只做 Dry-run 预览，不会真正写入`);
  for (const w of warnings.slice(0, 3)) lines.push(`提醒：${w.slice(0, 120)}`);
  if (warnings.length > 3) lines.push(`…另有 ${warnings.length - 3} 条提醒`);
  return lines.join('\n');
}

function sumUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

// ───────────────────────────── 第一阶段：设计思路 ─────────────────────────────

const PLAN_LIMITS = { items: 8, chars: 200 } as const;

/** 思路只需要一份简短的 JSON，推理放太高会白白等很久；用户在设置里显式选了思考强度的，尊重用户的选择 */
function withPlanReasoning(endpoint: ModelEndpointConfig): ModelEndpointConfig {
  return !endpoint.thinking || endpoint.thinking === 'default' ? { ...endpoint, thinking: 'low' } : endpoint;
}

function clampText(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, PLAN_LIMITS.chars) : '';
}

function clampList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(clampText).filter(Boolean).slice(0, PLAN_LIMITS.items);
}

type WorldsForCheck = Array<{ worldId: string; unavailable?: boolean; operations: Array<{ id: string; label: string }> }>;

/**
 * 校验模型声称要绑定的操作：必须真实存在于已连接且可用的世界里。
 * 不存在的丢掉并带回其"理由/标识"，由调用方决定是计数（思路）还是转成数据缺口（规格）。
 */
function validateBindings(
  rawBindings: unknown,
  worlds: WorldsForCheck,
): { bindings: DesktopDesignPlan['bindings']; dropped: string[] } {
  const bindings: DesktopDesignPlan['bindings'] = [];
  const dropped: string[] = [];
  const list = Array.isArray(rawBindings) ? rawBindings.slice(0, PLAN_LIMITS.items * 2) : [];
  for (const b of list) {
    if (!b || typeof b !== 'object') {
      dropped.push('');
      continue;
    }
    const o = b as Record<string, unknown>;
    const worldId = typeof o.worldId === 'string' ? o.worldId : '';
    const operationId = typeof o.operationId === 'string' ? o.operationId : '';
    const world = worlds.find((w) => w.worldId === worldId && !w.unavailable);
    const op = world?.operations.find((x) => x.id === operationId);
    if (!world || !op) {
      dropped.push(clampText(o.reason) || operationId);
      continue;
    }
    if (bindings.some((x) => x.worldId === worldId && x.operationId === operationId)) continue;
    bindings.push({ worldId, operationId, label: op.label || operationId, reason: clampText(o.reason) });
    if (bindings.length >= PLAN_LIMITS.items) break;
  }
  return { bindings, dropped };
}

/**
 * 把模型给的思路规整成可信的结构。
 * 关键校验在服务端做：思路里声称要绑定的操作必须真实存在于已连接世界的卡片里，
 * 不存在的丢掉并计数——不能让界面展示"将使用某操作"而它根本不存在。
 */
export function normalizePlan(
  raw: Record<string, unknown>,
  worlds: WorldsForCheck,
): { plan: DesktopDesignPlan | null; droppedBindings: number } {
  const understanding = clampText(raw.understanding);
  if (!understanding) return { plan: null, droppedBindings: 0 };
  const { bindings, dropped } = validateBindings(raw.bindings, worlds);
  return {
    plan: {
      understanding,
      layout: clampList(raw.layout),
      metrics: clampList(raw.metrics),
      bindings,
      gaps: clampList(raw.gaps),
      assumptions: clampList(raw.assumptions),
    },
    droppedBindings: dropped.length,
  };
}

/** 把设计思路写进第二阶段的提示词：页面应按它实现 */
export function formatPlanForPrompt(plan: DesktopDesignPlan): string {
  const list = (title: string, items: string[]) => (items.length > 0 ? `${title}：\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  return [
    '## 已确定的设计思路（页面请按此实现，不要偏离）',
    `理解：${plan.understanding}`,
    list('页面区块', plan.layout),
    list('指标与口径', plan.metrics),
    plan.bindings.length > 0
      ? `计划绑定的世界操作：\n${plan.bindings.map((b) => `- ${b.worldId}.${b.operationId}（${b.label}）${b.reason ? `：${b.reason}` : ''}`).join('\n')}`
      : '',
    list('需求里没有对应数据的部分（页面上必须如实标注"暂无数据来源"，不要编造）', plan.gaps),
    list('假设', plan.assumptions),
  ]
    .filter(Boolean)
    .join('\n');
}

const PLAN_SYSTEM_INSTRUCTION = `你是 AgentPod 制造运营工作桌面的 G-UI 架构设计师。现在先不要写任何代码，只用 JSON 说明你打算怎么设计这个桌面，让用户先确认方向。

要求：
- 只能引用下方「可用 World 能力卡片」里真实存在的 worldId 与 operationId，绝不编造。
- 用户需求里，卡片上没有对应数据或操作的部分，写进 gaps，不要假装有。
- 简短：每个字符串不超过 80 字，每个数组不超过 8 项。
- 返回严格 JSON 对象（不要额外解释）：
{
  "understanding": "一句话复述你对需求的理解",
  "layout": ["页面区块，例如：顶部 KPI 卡片"],
  "metrics": ["要展示的指标与口径，例如：OEE = 稼动率 × 性能率 × 良率"],
  "bindings": [{ "worldId": "...", "operationId": "...", "reason": "为什么用它" }],
  "gaps": ["需求里没有对应数据的部分"],
  "assumptions": ["为补全需求做的假设"]
}`;

async function runPlanStage(args: {
  userPrompt: string;
  endpoint: ModelEndpointConfig;
  allWorlds: Array<{ worldId: string; unavailable?: boolean; operations: Array<{ id: string; label: string }> }>;
  callModel: typeof invokeGatewayModel;
  signal?: AbortSignal;
  emit: (item: ChatTraceItem) => void;
  onPlan?: (plan: DesktopDesignPlan) => void;
}): Promise<{ plan: DesktopDesignPlan | null; usage?: TokenUsage }> {
  const t0 = Date.now();
  args.emit({
    id: 'desktop_step_plan',
    kind: 'model',
    label: '正在梳理设计思路（先给方向，再生成页面）…',
    status: 'running',
    startedAt: t0,
    modelId: args.endpoint.modelId,
  });
  try {
    const resp = await args.callModel({
      endpoint: withPlanReasoning(args.endpoint),
      tier: 'escalation',
      systemInstruction: PLAN_SYSTEM_INSTRUCTION,
      messages: [{ role: 'user', text: args.userPrompt }],
      allowTools: false,
      jsonMode: true,
      maxOutputTokens: 2048,
      signal: args.signal,
    });
    let parsed: Record<string, unknown> = {};
    try {
      parsed = extractJsonObject(resp.text || '');
    } catch {
      parsed = {};
    }
    const { plan, droppedBindings } = normalizePlan(parsed, args.allWorlds);
    if (!plan) {
      // 思路只是辅助：没生成成功就直接生成页面，不让整轮失败
      args.emit({
        id: 'desktop_step_plan',
        kind: 'model',
        label: '设计思路未生成，直接生成页面',
        status: 'done',
        ok: false,
        durationMs: Date.now() - t0,
        tokens: resp.usage?.totalTokens,
        detail: '模型没有返回可用的设计思路',
      });
      return { plan: null, usage: resp.usage };
    }
    args.onPlan?.(plan);
    args.emit({
      id: 'desktop_step_plan',
      kind: 'model',
      label: '已确定设计思路',
      status: 'done',
      ok: true,
      durationMs: Date.now() - t0,
      tokens: resp.usage?.totalTokens,
      detail: [
        plan.understanding,
        `${plan.layout.length} 个区块 · ${plan.metrics.length} 项指标 · 计划绑定 ${plan.bindings.length} 项操作`,
        plan.gaps.length > 0 ? `需求里有 ${plan.gaps.length} 处没有对应数据` : '',
        droppedBindings > 0 ? `已忽略 ${droppedBindings} 项不存在的操作引用` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    return { plan, usage: resp.usage };
  } catch (err) {
    // 用户中止：整轮都该停，向上抛；其他失败只是思路没出来，降级为直接生成页面
    if (args.signal?.aborted) throw err;
    args.emit({
      id: 'desktop_step_plan',
      kind: 'model',
      label: '设计思路未生成，直接生成页面',
      status: 'done',
      ok: false,
      durationMs: Date.now() - t0,
      detail: err instanceof Error ? err.message.slice(0, 160) : '设计思路调用失败',
    });
    return { plan: null };
  }
}

// ───────────────────────────── 设计规格与"是否可生成"门禁 ─────────────────

/**
 * 把模型/客户端给的规格规整成可信结构（客户端回传的规格同样不可信，每次都重新规整）。
 * - 绑定必须真实存在；被丢弃的绑定不静默消失，转成"数据缺口"如实告诉用户
 * - 问题最多 3 个、关键问题优先；每个问题的候选最多 4 个
 */
export function normalizeSpec(raw: unknown, worlds: WorldsForCheck): DesktopDesignSpec {
  if (!raw || typeof raw !== 'object') return emptySpec();
  const o = raw as Record<string, unknown>;
  const { bindings, dropped } = validateBindings(o.bindings, worlds);
  const dataGaps = clampList(o.dataGaps);
  for (const why of dropped) {
    const gap = `「${why || '某项数据'}」所需的数据在已连接世界里不存在`;
    if (!dataGaps.includes(gap)) dataGaps.push(gap);
  }

  const questions: DesktopSpecQuestion[] = [];
  const rawQs = Array.isArray(o.questions) ? o.questions : [];
  for (const q of rawQs) {
    if (!q || typeof q !== 'object') continue;
    const qo = q as Record<string, unknown>;
    const text = clampText(qo.text);
    if (!text) continue;
    const options: DesktopSpecQuestion['options'] = [];
    for (const opt of Array.isArray(qo.options) ? qo.options : []) {
      if (!opt || typeof opt !== 'object') continue;
      const oo = opt as Record<string, unknown>;
      const label = clampText(oo.label);
      if (!label) continue;
      const detail = clampText(oo.detail);
      options.push(detail ? { label, detail } : { label });
      if (options.length >= SPEC_LIMITS.options) break;
    }
    questions.push({ id: '', text, options, decisive: qo.decisive === true });
  }
  // 关键问题排前面，再截断到上限；id 按最终位置生成
  const kept = [...questions.filter((q) => q.decisive), ...questions.filter((q) => !q.decisive)]
    .slice(0, SPEC_LIMITS.questions)
    .map((q, i) => ({ ...q, id: `q${i + 1}` }));

  return {
    goal: clampText(o.goal),
    sections: clampList(o.sections),
    metrics: clampList(o.metrics),
    bindings,
    dataGaps: dataGaps.slice(0, SPEC_LIMITS.items),
    questions: kept,
    assumptions: clampList(o.assumptions),
  };
}

/** 生成前预检（路由在开启流式响应之前调用）：规格未就绪抛 SpecNotReadyError。真正的门禁仍在 designDesktopWithLLM 内。 */
export async function assertSpecReady(rawSpec: unknown, reg: WorldRegistry): Promise<SpecReadiness> {
  const worlds = await listDesktopWorldOptions(reg);
  const readiness = evaluateSpecReadiness(normalizeSpec(rawSpec, worlds));
  if (readiness.state === 'blocked') throw new SpecNotReadyError(readiness);
  return readiness;
}

/** 规格未就绪却要求生成：路由映射为 409，携带阻止原因 */
export class SpecNotReadyError extends Error {
  readonly readiness: SpecReadiness;
  constructor(readiness: SpecReadiness) {
    super(`规格尚未就绪：${readiness.blockers.join('；')}`);
    this.name = 'SpecNotReadyError';
    this.readiness = readiness;
  }
}

// ───────────────────────────── 规格阶段：一轮对话 ─────────────────

const TURN_MAX_MESSAGES = 12;
const TURN_MAX_MESSAGE_CHARS = 4000;

const TURN_SYSTEM_INSTRUCTION = `你是 AgentPod 制造运营工作桌面的 G-UI 架构设计师，正在和用户讨论要做一个什么样的桌面。现在不要写任何代码，只负责把需求落实成一份「规格」。

工作方式：
- 先读用户的话和已有规格，更新规格；只有"会改变结果、又无法合理默认"的事才提问，能从世界能力卡片里查到的不要问。
- 提问最多 3 个。真正无法默认、不答就做不对的，标 decisive=true；其余标 false（用户不答就按常规做法处理）。
- 需求里确实存在分歧（例如"按产线看"还是"按班次看"）时，用 options 给 2–3 个文字方案，每个方案在 detail 里写优缺点，以及所需数据在卡片里是否具备。没有真实分歧就不要凑方案。
- 只能绑定下方「可用 World 能力卡片」里真实存在的 worldId 与 operationId，绝不编造。需求里卡片没有对应数据或操作的部分，写进 dataGaps，不要假装有。
- reply 是对用户说的话：中文，150 字以内，说清楚"我理解成什么、还差什么"。不要重复整份规格。
- 简短：每个字符串不超过 80 字，每个数组不超过 8 项。
- 返回严格 JSON 对象（不要额外解释）：
{
  "reply": "对用户说的话",
  "spec": {
    "goal": "目标与使用场景：谁看、做什么决策",
    "sections": ["页面区块"],
    "metrics": ["指标与口径"],
    "bindings": [{ "worldId": "...", "operationId": "...", "reason": "为什么用它" }],
    "dataGaps": ["需求里没有对应数据的部分"],
    "questions": [{ "text": "问题", "decisive": true, "options": [{ "label": "候选", "detail": "优缺点/数据是否具备" }] }],
    "assumptions": ["为补全需求做的假设"]
  }
}`;

export interface DesignTurnMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface DesignTurnParams {
  messages: DesignTurnMessage[];
  /** 客户端持有的当前规格（不可信，会被重新规整） */
  spec?: unknown;
  /** 客户端持有的当前规格修订号；规格内容变化时服务端 +1 */
  specRevision?: number;
  endpoint: ModelEndpointConfig;
  reg: WorldRegistry;
  signal?: AbortSignal;
  invokeModel?: typeof invokeGatewayModel;
}

export interface DesignTurnResult {
  reply: string;
  spec: DesktopDesignSpec;
  /** 规格内容相对上一版有变化才递增；界面用它判断"可生成"卡片是否过期 */
  specRevision: number;
  /** 服务端判定，权威；界面据此显示"可生成"卡片或还差什么 */
  readiness: SpecReadiness;
  usage?: TokenUsage;
}

function formatGlossaryForPrompt(): string {
  const entries = getEffectiveEntries().filter((e) => e.status === 'confirmed').slice(0, 30);
  if (entries.length === 0) return '（暂无已确认制造术语词典条目）';
  return entries
    .map(
      (e) =>
        `- ${e.term}（${e.kind}${e.aliases.length > 0 ? `，别名：${e.aliases.join('/')}` : ''}）${e.note ? `：${e.note}` : ''}`,
    )
    .join('\n');
}

/** 规格阶段的一轮对话：只更新规格并回复，不生成页面（便宜、可反复） */
export async function runDesignTurn(params: DesignTurnParams): Promise<DesignTurnResult> {
  const allWorlds = await listDesktopWorldOptions(params.reg);
  const prevSpec = normalizeSpec(params.spec, allWorlds);

  // 只取最近若干条、限制单条长度：对话再长也不会把这一步变成重调用
  const messages = params.messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
    .slice(-TURN_MAX_MESSAGES)
    .map((m) => ({ role: m.role, text: m.text.trim().slice(0, TURN_MAX_MESSAGE_CHARS) }));
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    throw new Error('规格对话需要以用户的一条发言结尾');
  }

  const worldContextText =
    allWorlds.length > 0
      ? JSON.stringify(allWorlds, null, 2)
      : '【当前未连接任何外部 World 服务】需求里涉及的数据一律记为数据缺口。';
  const contextBlock = [
    `## 可用 World 能力卡片\n${worldContextText}`,
    `## L1 制造术语词典（已确认）\n${formatGlossaryForPrompt()}`,
    `## 当前规格\n${JSON.stringify(prevSpec, null, 2)}`,
  ].join('\n\n');

  const callModel = params.invokeModel ?? invokeGatewayModel;
  const resp = await callModel({
    endpoint: withPlanReasoning(params.endpoint),
    tier: 'escalation',
    systemInstruction: TURN_SYSTEM_INSTRUCTION,
    // 背景资料放在对话最前，不挤进用户发言；模型只收到文本，没有工具
    messages: [
      { role: 'user', text: contextBlock },
      { role: 'assistant', text: '好的，我已读完能力卡片与当前规格。请说需求。' },
      ...messages,
    ],
    allowTools: false,
    jsonMode: true,
    maxOutputTokens: 2048,
    signal: params.signal,
  });

  let parsed: Record<string, unknown> = {};
  try {
    parsed = extractJsonObject(resp.text || '');
  } catch {
    parsed = {};
  }
  // 模型没给出可用规格：保持原规格不变，如实告诉用户，不编造进展
  const hasSpec = parsed.spec && typeof parsed.spec === 'object';
  const spec = hasSpec ? normalizeSpec(parsed.spec, allWorlds) : prevSpec;
  const reply =
    typeof parsed.reply === 'string' && parsed.reply.trim()
      ? parsed.reply.trim().slice(0, 600)
      : '这次没能整理出可用的规格，请换个说法再试一次。';

  const prevRevision = Number.isInteger(params.specRevision) && (params.specRevision as number) >= 0 ? (params.specRevision as number) : 0;
  const changed = JSON.stringify(spec) !== JSON.stringify(prevSpec);
  return {
    reply,
    spec,
    specRevision: changed ? prevRevision + 1 : prevRevision,
    readiness: evaluateSpecReadiness(spec),
    usage: resp.usage,
  };
}

export interface DesignDesktopParams {
  prompt: string;
  endpoint: ModelEndpointConfig;
  docIds?: string[];
  existingDesktop?: OperationsDesktop | null;
  baseVersion?: {
    name: string;
    description?: string;
    html: string;
    manifest: DesktopManifest;
  } | null;
  signal?: AbortSignal;
  reg: WorldRegistry;
  onProgress?: (item: ChatTraceItem) => void;
  /** 设计思路一出来就回调（先于页面生成），让界面立刻展示 */
  onPlan?: (plan: DesktopDesignPlan) => void;
  /**
   * 已落实的规格（客户端回传，不可信）。传入时：服务端重新规整并判定，未就绪直接拒绝（SpecNotReadyError，不调用模型）；
   * 就绪则以规格为设计思路，不再自动出思路。不传则沿用"自动先出思路"的旧路径（由后续 PR 的对话流程取代）。
   */
  spec?: unknown;
  invokeModel?: typeof invokeGatewayModel;
}

export async function designDesktopWithLLM(params: DesignDesktopParams): Promise<{
  name: string;
  description: string;
  category: DesktopCategory;
  summary: string;
  html: string;
  manifest: DesktopManifest;
  warnings: string[];
  plan?: DesktopDesignPlan;
  usage?: TokenUsage;
}> {
  const emit = (item: ChatTraceItem) => {
    try {
      params.onProgress?.(item);
    } catch {
      // Ignore listener errors
    }
  };

  const tWorlds = Date.now();
  emit({
    id: 'desktop_step_worlds',
    kind: 'world',
    label: '正在读取外部世界能力卡片与可用操作…',
    status: 'running',
    startedAt: tWorlds,
  });
  const allWorlds = await listDesktopWorldOptions(params.reg);
  // 数据源范围不再由设计者逐次勾选：使用全部可用世界，范围在「设置 → 外部世界」里按操作收窄（服务端强制）
  const availableWorlds = allWorlds.filter((w) => !w.unavailable);
  const totalWorldOps = availableWorlds.reduce((acc, w) => acc + w.operations.length, 0);
  emit({
    id: 'desktop_step_worlds',
    kind: 'world',
    label: '已加载外部世界能力卡片',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tWorlds,
    detail: describeWorldsForTrace(allWorlds, availableWorlds.length, totalWorldOps),
  });

  // 规格门禁：传入规格时在这里服务端强制判定。不就绪直接拒绝，不装配上下文、不调用模型（客户端说"就绪"不算数）
  const approvedSpec = params.spec === undefined ? null : normalizeSpec(params.spec, allWorlds);
  if (approvedSpec) {
    const readiness = evaluateSpecReadiness(approvedSpec);
    if (readiness.state === 'blocked') throw new SpecNotReadyError(readiness);
  }

  const tContext = Date.now();
  emit({
    id: 'desktop_step_context',
    kind: 'memory',
    label: '正在装配认知宪章、L1 术语词典与参考文档…',
    status: 'running',
    startedAt: tContext,
  });
  const cognition = buildCognitivePromptBlocks({ queryText: params.prompt });
  const glossaryEntries = getEffectiveEntries().filter((e) => e.status === 'confirmed').slice(0, 30);
  const docs = params.docIds && params.docIds.length > 0 ? getDocumentContexts(params.docIds) : [];

  const worldContextText =
    allWorlds.length > 0
      ? JSON.stringify(allWorlds, null, 2)
      : '【当前未连接任何外部 World 服务】请诚实生成明确标示「演示示例数据（未连接真实系统）」的交互原型，manifest.operations 保持为空数组，不得伪造接口已连线。';

  const glossaryText = formatGlossaryForPrompt();

  const docsText =
    docs.length > 0
      ? docs.map((d) => `### ${d.fileName}\n${d.fullText.slice(0, 3000)}`).join('\n\n')
      : '（无附加 SOP/参考文档）';

  const currentVersion =
    params.baseVersion ??
    (params.existingDesktop
      ? (() => {
          const v =
            params.existingDesktop.versions.find((item) => item.id === params.existingDesktop?.activeVersionId) ?? null;
          return v
            ? {
                name: params.existingDesktop.name,
                description: params.existingDesktop.description,
                html: v.html,
                manifest: v.manifest,
              }
            : null;
        })()
      : null);

  emit({
    id: 'desktop_step_context',
    kind: 'memory',
    label: '已装配业务知识与设计基准',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tContext,
    detail: [
      cognition.dynamicMemoryBlock ? '已注入长期记忆与偏好' : '无可注入的长期记忆',
      `已确认术语 ${glossaryEntries.length} 条`,
      docs.length > 0
        ? `参考文档 ${docs.length} 份（${docs.slice(0, 3).map((d) => d.fileName).join('、')}${docs.length > 3 ? ' 等' : ''}）`
        : '无参考文档',
      currentVersion ? `基准：${currentVersion.name}` : '全新设计（无基准）',
    ].join('\n'),
  });

  const systemInstruction = `你是 AgentPod 制造运营工作桌面的 G-UI 架构设计师。
你的任务是根据用户需求，生成一个**自包含的、生产级浅色高对比单文件 HTML5 交互桌面**与对应的 **Manifest 能力清单**。

${cognition.stableHeader}
${cognition.dynamicMemoryBlock ? `\n${cognition.dynamicMemoryBlock}` : ''}

## 宿主机受控桥接 SDK（运行在 sandbox="allow-scripts" iframe 中，已自动注入 window.AgentPodDesktop）
1. \`await window.AgentPodDesktop.invoke(bindingId, params)\`：
   - 直接调用下方真实 World 卡片里声明的操作（不经过 LLM），返回 \`{ ok, dryRun, payloadPreview, as_of, source, maturity, data, objects, events, error }\`。
   - 若 \`res.as_of\` 存在，务必在页面显眼位置展示“数据观测时间 (as_of)”和“数据来源 (source)”；若 \`res.maturity !== 'verified'\` 标注未验证提示。
   - 若提交写操作处于开发态预览（\`res.dryRun === true\`），在界面内清晰展示 \`res.payloadPreview\` 供人工核对字段映射。
   - 宿主对读调用有服务端频率限制：相同调用（同一操作、同一参数）至少间隔 5 秒，且每个操作每分钟总调用数有上限。**不要写小于 5 秒的定时轮询**；需要自动刷新时用 \`setInterval\` 不小于 30 秒，或监听 \`onEvent\` 的 \`refresh\` 事件。若返回 \`code === 'RATE_LIMITED'\`，按 \`res.retry_after_sec\` 秒后再试，不要立刻重试。
2. \`await window.AgentPodDesktop.navigate({ targetDesktopId?, intent?, params })\`：
   - 必须在用户手动点击行/按钮时调用，用于带标量参数跳转到其他桌面 Tab（如 \`{ intent: 'work_order_report', params: { work_order_no } }\`）。
3. \`window.AgentPodDesktop.getInitialParams()\` 与 \`window.AgentPodDesktop.onEvent((ev) => ...)\`：
   - 页面初始化读取联动传入参数；监听 \`ev.type === 'params_changed'\` 局部刷新/预填表单，监听 \`ev.type === 'refresh'\` 重新拉取数据。
4. \`window.AgentPodDesktop.reportStatus({ asOf, source })\`：向宿主工具栏上报最新观测时间。

## 严格约束
- 禁止使用任何外部 CDN（不要引 cdn.tailwindcss.com / unpkg / chart.js CDN），所有 CSS 与 JS/SVG 必须内联在 HTML 中。
- 禁止使用 dead buttons 或 TODO 占位，所有筛选、刷新、点击联动按钮必须绑定真实事件处理。
- 只能绑定下方「可用 World 能力卡片」里真实存在的 worldId 与 operationId，绝不编造不存在的操作或字段名！
- 返回严格 JSON 对象（不要额外解释）：
{
  "name": "简短中文桌面名称",
  "description": "一句话说明用途",
  "category": "oee|lean|quality|six_sigma|mes_form|custom",
  "summary": "本次设计或修改的核心变化摘要",
  "manifest": {
    "worldIds": ["..."],
    "operations": [
      { "id": "绑定别名", "worldId": "...", "operationId": "...", "label": "操作中文名", "mode": "observe_list|observe_get|query|subscribe|write", "objectType": "可选", "access": "read|write" }
    ],
    "intents": ["例如 oee_overview 或 work_order_report"],
    "acceptsParams": ["例如 work_order_no"]
  },
  "html": "<!DOCTYPE html>..."
}`;

  const userPromptBase = [
    `## 可用 World 能力卡片\n${worldContextText}`,
    `## L1 制造术语词典（已确认）\n${glossaryText}`,
    `## 参考 SOP / 文档上下文\n${docsText}`,
    currentVersion
      ? `## 当前待修改/重设计的基准桌面\n名称：${currentVersion.name}\n当前 Manifest：\n${JSON.stringify(currentVersion.manifest, null, 2)}\n当前 HTML（节选前 12000 字）：\n${currentVersion.html.slice(0, 12000)}`
      : '',
    `## 用户设计需求\n${params.prompt}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  // ───────── 第一阶段：先快速出"设计思路"（几十秒内可见），再生成整页代码 ─────────
  const callModel = params.invokeModel ?? invokeGatewayModel;
  let plan: { plan: DesktopDesignPlan | null; usage?: TokenUsage };
  if (approvedSpec) {
    // 已落实的规格就是设计思路：不再多花一次模型调用
    const fromSpec = specToPlan(approvedSpec);
    params.onPlan?.(fromSpec);
    emit({
      id: 'desktop_step_plan',
      kind: 'model',
      label: '按已确认的规格生成',
      status: 'done',
      ok: true,
      durationMs: 0,
      detail: [
        fromSpec.understanding,
        `${fromSpec.layout.length} 个区块 · ${fromSpec.metrics.length} 项指标 · 绑定 ${fromSpec.bindings.length} 项操作`,
        fromSpec.gaps.length > 0 ? `带着 ${fromSpec.gaps.length} 处数据缺口生成，页面上这些部分会标成未接入` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    plan = { plan: fromSpec };
  } else {
    plan = await runPlanStage({
      userPrompt: userPromptBase,
      endpoint: params.endpoint,
      allWorlds,
      callModel,
      signal: params.signal,
      emit,
      onPlan: params.onPlan,
    });
  }
  const userPrompt = plan.plan
    ? `${userPromptBase}\n\n${formatPlanForPrompt(plan.plan)}`
    : userPromptBase;

  const tModel = Date.now();
  emit({
    id: 'desktop_step_model',
    kind: 'model',
    label: `正在调用 ${params.endpoint.modelId} 生成桌面布局与交互逻辑…`,
    status: 'running',
    startedAt: tModel,
    modelId: params.endpoint.modelId,
    detail: `输入约 ${(systemInstruction.length + userPrompt.length).toLocaleString('zh-CN')} 字符；模型一次性生成整页代码，这一步没有百分比，只能显示已用时间`,
  });

  let resp: Awaited<ReturnType<typeof invokeGatewayModel>>;
  try {
    resp = await callModel({
      endpoint: params.endpoint,
      tier: 'escalation',
      systemInstruction,
      messages: [{ role: 'user', text: userPrompt }],
      allowTools: false,
      jsonMode: true,
      maxOutputTokens: 16384,
      signal: params.signal,
    });
  } catch (err) {
    emit({
      id: 'desktop_step_model',
      kind: 'model',
      label: `模型生成失败（${params.endpoint.modelId}）`,
      status: 'error',
      ok: false,
      durationMs: Date.now() - tModel,
      detail: err instanceof Error ? err.message : '模型调用失败',
    });
    throw err;
  }

  emit({
    id: 'desktop_step_model',
    kind: 'model',
    label: `已完成桌面原型代码生成（${params.endpoint.modelId}）`,
    status: 'done',
    ok: true,
    durationMs: Date.now() - tModel,
    tokens: resp.usage?.totalTokens,
    modelId: params.endpoint.modelId,
  });

  const tManifest = Date.now();
  emit({
    id: 'desktop_step_manifest',
    kind: 'artifact',
    label: '正在解析 HTML 结构并校验 Manifest 权限白名单…',
    status: 'running',
    startedAt: tManifest,
  });

  const parsed = extractJsonObject(resp.text || '');
  const html = typeof parsed.html === 'string' ? parsed.html.trim() : '';
  if (!html || (!/<html/i.test(html) && !/<body/i.test(html) && !/<div/i.test(html))) {
    emit({
      id: 'desktop_step_manifest',
      kind: 'artifact',
      label: 'HTML 结构校验未通过',
      status: 'error',
      ok: false,
      durationMs: Date.now() - tManifest,
      detail: '模型未生成有效的 HTML5 桌面代码',
    });
    throw new Error('模型未生成有效的 HTML5 桌面代码');
  }

  const validCategories: DesktopCategory[] = ['lean', 'quality', 'oee', 'six_sigma', 'mes_form', 'custom'];
  const rawCat = typeof parsed.category === 'string' ? parsed.category : undefined;
  const category: DesktopCategory = validCategories.includes(rawCat as DesktopCategory)
    ? (rawCat as DesktopCategory)
    : 'custom';

  const { manifest, warnings } = await verifyAndNormalizeManifest(parsed.manifest, params.reg);
  emit({
    id: 'desktop_step_manifest',
    kind: 'artifact',
    label: '已完成 HTML 与 Manifest 权限规整',
    status: 'done',
    ok: true,
    durationMs: Date.now() - tManifest,
    detail: describeManifestForTrace(manifest, warnings),
  });

  return {
    name:
      (typeof parsed.name === 'string' && parsed.name.trim()) ||
      params.existingDesktop?.name ||
      '运营工作桌面',
    description:
      (typeof parsed.description === 'string' && parsed.description.trim()) ||
      params.existingDesktop?.description ||
      params.prompt.slice(0, 80),
    category,
    summary:
      (typeof parsed.summary === 'string' && parsed.summary.trim()) ||
      (currentVersion ? `迭代调整：${params.prompt.slice(0, 48)}` : 'G-UI 初始生成'),
    html,
    manifest,
    warnings,
    plan: plan.plan ?? undefined,
    usage: sumUsage(plan.usage, resp.usage),
  };
}
