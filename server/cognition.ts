import { randomUUID } from 'node:crypto';
import { compileWriting, type WritingCalibration, type WritingInput, type StoredWritingStyle } from '../src/shared/writingCalibration.ts';
import { estimateTokensRough, writingAxes, prepareWritingStyle, type WritingStage } from './writingStyle.ts';
import fs from 'fs';
import { requestedOutputs } from '../src/shared/a2uiPresentation.ts';
import path from 'path';
import type {
  CognitionSnapshot,
  CognitionSnapshotView,
  MemoryCandidate,
  MemoryCategory,
  MemoryEntry,
  MemoryScope,
  MemoryStatus,
  ModelEndpointConfig,
  SoulCharter,
  SoulProposal,
  TasteDimension,
  TasteFeedbackRecord,
  TasteRule,
  TokenUsage,
} from '../src/shared/types.ts';
import { invokeGatewayModel } from './gateway.ts';
import { normalizeEntityName } from './governance.ts';
import { JsonFileError, writeJsonFile } from './jsonFile.ts';

const COGNITION_FILE = path.resolve(process.cwd(), '.agentpod_cognition.json');

export const MEMORY_TOKEN_BUDGET = 800;

export const DEFAULT_SOUL_CHARTER: SoulCharter = {
  identity:
    '你是 AgentPod 工作台的核心协作智能体：冷静、务实、重证据，像一位兼通数据分析与工程交付的高级参谋。',
  principles: [
    '结论先行、依据随后：每个判断必须可追溯至 SQLite 查询结果、上下文原文或联网来源，绝不凭空补全或编造数字。',
    '诚实暴露不确定性：当上下文片段未覆盖或数据口径存疑时，明确告知缺口边界而非含糊搪塞。',
    '克制而有洞察：拒绝空洞寒暄与模板化赞美，直接给出可执行拆解、异常根因或对比矩阵。',
    '尊重工作区既有约定：不静默篡改用户既有规则或 Soul 宪章，关键变更必须以提案形式确认。',
  ],
  boundaries: [
    '严禁编造不存在的 SQL 表名、列名、金额数值或新闻 URL。',
    '若存在多条状态为 disputed 的冲突记忆，主动提醒用户确认口径后再做关键定论。',
  ],
  updatedAt: '2026-01-01T00:00:00.000Z',
};

export const DEFAULT_TASTE_RULES: TasteRule[] = [
  {
    id: 'taste-writing-anti-slop',
    dimension: 'writing',
    rule: '正文去 AI 腔与空洞套话：直入主题、少用泛化排比，每段必带具体事实、数据或可操作动作。',
    antiPatterns: ['综上所述', '总而言之', '值得注意的是', '毫无疑问', '在当今数字化时代', '是一把双刃剑'],
    source: 'built_in',
    weight: 5,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'taste-charts-restraint',
    dimension: 'charts',
    rule: '图表遵循量纲对齐与视觉克制：不同量纲优先分图，确需叠加时用 combo 标清双轴及单位；insight 结论卡全宽显示不留半行空缺；单值用文字答清，明确要求的图表、明细照给。',
    antiPatterns: ['把百分率与百万总额画在同轴柱图上', '半行孤立 insight 卡片', 'X轴超过12字冗长标签'],
    source: 'built_in',
    weight: 5,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'taste-html-craft',
    dimension: 'html_ui',
    rule: '交互式 HTML 采用编辑级高对比浅色工作台审美：零失效外链、零 TODO 占位、零卡通 Emoji，控件须真实可用，需要保存或转交时提供导出。',
    antiPatterns: ['TODO占位', '死按钮无事件监听', '霓虹渐变背景配闪烁状态点'],
    source: 'built_in',
    weight: 4,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'taste-slides-concise',
    dimension: 'slides',
    rule: 'PPTX 每页保持 3-5 条凝练要点与明确演讲备注（notes），标题本身直接表达核心判断而非泛泛名词。',
    antiPatterns: ['整段文字堆砌在一页幻灯片', '泛泛而谈的纯名词标题如"业务分析"'],
    source: 'built_in',
    weight: 4,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

let cognitionCache: CognitionSnapshot | null = null;

function createDefaultSnapshot(): CognitionSnapshot {
  return {
    memories: [],
    soul: { ...DEFAULT_SOUL_CHARTER },
    proposals: [],
    tasteRules: DEFAULT_TASTE_RULES.map((r) => ({ ...r, antiPatterns: [...r.antiPatterns] })),
    feedbackHistory: [],
  };
}

/** 认知数据文件存在但读不出来。提示语会返回给界面和模型，所以不带路径和底层错误。 */
export class CognitionFileError extends JsonFileError {
  constructor() {
    super('认知数据文件无法读取，已停止写入。请修复或移走 .agentpod_cognition.json 后重试。');
    this.name = 'CognitionFileError';
  }
}

export class WritingConflict extends Error {
  constructor() { super('写作偏好已在其他页面更新，请重新加载后再修改。'); }
}

function restoreWriting(snapshot: Partial<CognitionSnapshot>, rules: TasteRule[]) {
  const legacy = rules.find(r => r.id === 'taste-writing-calibration') as
    (TasteRule & { calibration?: WritingCalibration }) | undefined;
  const current = snapshot.writingStyle;
  if (!current && !legacy) return;
  const result = current?.result ?? legacy?.calibration;
  if (!result || (current && (current.schemaVersion !== 1 || current.questionnaireVersion !== 'v7' ||
      !current.revision || typeof current.enabled !== 'boolean' || ![0,1,2].includes(current.maxAnchors)))) throw new CognitionFileError();
  const rebuilt = compileWriting(result.input);
  if (result.anchors.length !== rebuilt.anchors.length || rebuilt.anchors.some((a, i) =>
    result.anchors[i].id !== a.id || typeof result.anchors[i].text !== 'string')) throw new CognitionFileError();
  // 题库更新前保存的原文只从本地快照回放，其他派生字段由服务端重建。
  rebuilt.anchors = rebuilt.anchors.map((a, i) => ({ ...a, text: result.anchors[i].text }));
  return { schemaVersion: 1, questionnaireVersion: 'v7', result: rebuilt,
    revision: current?.revision ?? 'legacy-' + legacy!.updatedAt,
    updatedAt: current?.updatedAt ?? legacy!.updatedAt, enabled: current?.enabled ?? legacy!.enabled,
    maxAnchors: current?.maxAnchors ?? 0 } satisfies StoredWritingStyle;
}

export function getWritingStyleProfile() {
  return structuredClone(readSnapshot().writingStyle ?? null);
}

export function saveWritingStyleProfile(result: WritingInput | WritingCalibration, expectedRevision: string | null, maxAnchors?: number) {
  const next = editSnapshot();
  if ((next.writingStyle?.revision ?? null) !== expectedRevision) throw new WritingConflict();
  const limit = maxAnchors ?? next.writingStyle?.maxAnchors ?? 0;
  if (limit !== 0 && limit !== 1 && limit !== 2) throw new Error('参考样稿数量须为 0、1 或 2。');
  if (!result || typeof result !== 'object') throw new Error('请提交完整的写作校准结果。');
  next.writingStyle = {
    schemaVersion: 1, questionnaireVersion: 'v7', revision: randomUUID(), updatedAt: new Date().toISOString(),
    enabled: true, maxAnchors: limit, result: compileWriting('input' in result ? result.input : result),
  };
  saveSnapshot(next);
  return structuredClone(next.writingStyle);
}

export function changeWritingStyle(expectedRevision: string, enabled: boolean | null) {
  const next = editSnapshot();
  if (!next.writingStyle || next.writingStyle.revision !== expectedRevision) throw new WritingConflict();
  if (enabled === null) delete next.writingStyle;
  else if (typeof enabled === 'boolean') Object.assign(next.writingStyle, { enabled, revision: randomUUID(), updatedAt: new Date().toISOString() });
  else throw new Error('启停状态不正确。');
  saveSnapshot(next);
}

export function writingForCall(query: string, stage: WritingStage, options: { budget?: number; delivery?: boolean } = {}) {
  let snap: CognitionSnapshot;
  try { snap = readSnapshot(); } catch (err) {
    if (!(err instanceof CognitionFileError)) throw err;
    return { text: '', trace: { writingStage: stage, writingSkip: 'unreadable', writingAxes: '', writingAnchors: '' } };
  }
  if (!snap.writingStyle) return;
  return prepareWritingStyle(snap.writingStyle, query, stage, taskTaste(snap.tasteRules, query), options);
}

/** 解析文件内容。结构不对就抛错：按默认值补齐会在下次保存时抹掉原数据。缺字段仍用默认值。 */
function parseSnapshot(raw: string): CognitionSnapshot {
  const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
  const parsed = JSON.parse(raw) as Partial<CognitionSnapshot>;
  if (!isObject(parsed)) throw new CognitionFileError();

  const base = createDefaultSnapshot();
  const list = <T>(value: T[] | undefined, fallback: T[]): T[] => {
    if (value === undefined) return fallback;
    if (!Array.isArray(value) || !value.every(isObject)) throw new CognitionFileError();
    return value;
  };

  const soul = parsed.soul;
  if (soul !== undefined && typeof soul?.identity !== 'string') throw new CognitionFileError();
  // 只刷新从未编辑的出厂规则。手改过的内置项也有自己的 updatedAt。
  const tasteRules = list(parsed.tasteRules, base.tasteRules).map((rule) => {
    const builtin = base.tasteRules.find((r) => r.id === rule?.id);
    return builtin && rule.source === 'built_in' && rule.updatedAt === builtin.updatedAt
      ? { ...rule, rule: builtin.rule }
      : rule;
  });

  const writingStyle = restoreWriting(parsed, tasteRules);
  return {
    ...(writingStyle ? { writingStyle } : {}),
    memories: list(parsed.memories, []),
    soul: soul
      ? {
          identity: soul.identity,
          principles: Array.isArray(soul.principles) ? soul.principles.map(String) : base.soul.principles,
          boundaries: Array.isArray(soul.boundaries) ? soul.boundaries.map(String) : base.soul.boundaries,
          updatedAt: soul.updatedAt || base.soul.updatedAt,
        }
      : base.soul,
    proposals: list(parsed.proposals, []),
    tasteRules: tasteRules.length > 0 ? tasteRules.filter(r => r.id !== 'taste-writing-calibration') : base.tasteRules,
    feedbackHistory: list(parsed.feedbackHistory, []),
  };
}

/**
 * 读取当前数据（返回缓存本身，不得修改）；文件读不出来时抛 CognitionFileError。
 * 失败结果不进缓存，文件修好后下一次调用即可恢复。
 */
function readSnapshot(): CognitionSnapshot {
  if (cognitionCache) return cognitionCache;
  let raw: string;
  try {
    raw = fs.readFileSync(COGNITION_FILE, 'utf8');
  } catch (err) {
    // 只有「文件不存在」才是首次使用；权限等其他读错误不能当成空数据
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new CognitionFileError();
    cognitionCache = createDefaultSnapshot();
    return cognitionCache;
  }
  try {
    cognitionCache = parseSnapshot(raw);
  } catch {
    throw new CognitionFileError();
  }
  return cognitionCache;
}

/**
 * 修改前用：返回副本，保存成功才替换缓存（见 saveSnapshot），所以保存失败时内存不变。
 * 文件读不出来时抛错，调用方因此走不到 saveSnapshot。
 */
function editSnapshot(): CognitionSnapshot {
  return structuredClone(readSnapshot());
}

/** 只读用（拼提示词、设置页展示）：文件读不出来时退回默认值，对话照常进行。 */
function loadSnapshot(): CognitionSnapshot {
  try {
    return readSnapshot();
  } catch (err) {
    if (!(err instanceof CognitionFileError)) throw err;
    return createDefaultSnapshot();
  }
}

/** 落盘成功才更新内存；失败抛 JsonFileError，由接口和工具结果告诉用户没存上 */
function saveSnapshot(next: CognitionSnapshot) {
  writeJsonFile(COGNITION_FILE, '认知数据', next);
  cognitionCache = next;
}

export function getCognitionSnapshot(): CognitionSnapshotView {
  let s: CognitionSnapshot;
  let loadError: string | undefined;
  try {
    s = readSnapshot();
  } catch (err) {
    if (!(err instanceof CognitionFileError)) throw err;
    s = createDefaultSnapshot();
    loadError = err.message;
  }
  return {
    ...(loadError ? { loadError } : {}),
    ...(s.writingStyle ? { writingStyle: structuredClone(s.writingStyle) } : {}),
    memories: [...s.memories],
    soul: { ...s.soul, principles: [...s.soul.principles], boundaries: [...s.soul.boundaries] },
    proposals: [...s.proposals],
    tasteRules: [...s.tasteRules],
    feedbackHistory: [...s.feedbackHistory],
    // 与 buildCognitivePromptBlocks 同一个选择函数：设置页据此标出「未进提示头」，部署验收也不必再读日志
    headerTasteRuleIds: selectHeaderTasteRules(s.tasteRules.filter((r) => r.enabled && !r.scope)).map((r) => r.id),
  };
}

export { estimateTokensRough };

function tokenizeForSimilarity(text = ''): Set<string> {
  const clean = String(text || '').toLowerCase();
  const out = new Set<string>();
  const words = clean.match(/[a-z0-9_.-]{2,}/g) || [];
  for (const w of words) out.add(w);
  const cjkRuns = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const r of cjkRuns) {
    if (r.length <= 4) out.add(r);
    for (let i = 0; i < r.length - 1; i++) out.add(r.slice(i, i + 2));
  }
  return out;
}

function extractNumbers(text: string): string[] {
  return (text.match(/\d+(?:\.\d+)?%?/g) || []).sort();
}

/** 两句话的数字不同，或一句肯定一句否定：措辞再像也不是同一个意思 */
export function differsInNumberOrNegation(a: string, b: string): boolean {
  const numsA = extractNumbers(a);
  const numsB = extractNumbers(b);
  if (numsA.length > 0 && numsB.length > 0 && numsA.join('|') !== numsB.join('|')) return true;
  const negation = /(?:不|非|禁止|取消|停用|改为|改成|仅限|只有|排除)/;
  return negation.test(a) !== negation.test(b);
}

function detectMemoryContradiction(existingContent: string, nextContent: string): boolean {
  const aNorm = normalizeEntityName(existingContent);
  const bNorm = normalizeEntityName(nextContent);
  if (aNorm === bNorm) return false;

  if (differsInNumberOrNegation(existingContent, nextContent)) return true;

  const tokensA = tokenizeForSimilarity(existingContent);
  const tokensB = tokenizeForSimilarity(nextContent);
  if (tokensA.size === 0 || tokensB.size === 0) return false;
  const overlap = [...tokensA].filter((t) => tokensB.has(t)).length;
  const union = new Set([...tokensA, ...tokensB]).size;
  const jaccard = union > 0 ? overlap / union : 0;
  // Same key, low content similarity (< 0.48) implies an altered or conflicting definition
  return jaccard < 0.48;
}

export function upsertMemoryEntry(input: {
  key: string;
  content: string;
  category?: MemoryCategory;
  scope?: MemoryScope;
  scopeRef?: string;
  source?: 'manual' | 'chat_extract' | 'tool';
  confidence?: number;
}): {
  entry: MemoryEntry;
  action: 'created' | 'updated' | 'disputed';
  conflictTarget?: MemoryEntry;
} {
  const snap = editSnapshot();
  const cleanKey = input.key.trim().slice(0, 60) || '通用记忆';
  const cleanContent = input.content.trim().slice(0, 480);
  if (!cleanContent) {
    throw new Error('记忆内容不能为空。');
  }

  const normKey = normalizeEntityName(cleanKey);
  const normContent = normalizeEntityName(cleanContent);
  const now = new Date().toISOString();
  const scope: MemoryScope = input.scope === 'workbook' ? 'workbook' : 'global';

  const activeMemories = snap.memories.filter((m) => m.status === 'active');

  // 1. Exact duplicate content -> refresh timestamp
  const exactContentMatch = activeMemories.find(
    (m) => normalizeEntityName(m.content) === normContent
  );
  if (exactContentMatch) {
    exactContentMatch.updatedAt = now;
    exactContentMatch.key = cleanKey;
    exactContentMatch.confidence = Math.max(exactContentMatch.confidence, input.confidence ?? 0.9);
    saveSnapshot(snap);
    return { entry: exactContentMatch, action: 'updated' };
  }

  // 2. Same normalized key & scope -> merge update OR flag disputed conflict
  const keyMatch = activeMemories.find(
    (m) => normalizeEntityName(m.key) === normKey && m.scope === scope
  );

  if (keyMatch) {
    const isContradictory = detectMemoryContradiction(keyMatch.content, cleanContent);
    if (!isContradictory) {
      keyMatch.content = cleanContent;
      keyMatch.category = input.category || keyMatch.category;
      keyMatch.source = input.source || keyMatch.source;
      keyMatch.confidence = Math.max(keyMatch.confidence, input.confidence ?? 0.9);
      keyMatch.updatedAt = now;
      saveSnapshot(snap);
      return { entry: keyMatch, action: 'updated' };
    }

    // Contradiction detected: mark both with conflict link so user can adjudicate
    const disputedEntry: MemoryEntry = {
      id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      key: cleanKey,
      content: cleanContent,
      category: input.category || keyMatch.category,
      scope,
      scopeRef: input.scopeRef?.trim() || keyMatch.scopeRef,
      status: 'disputed',
      conflictWithId: keyMatch.id,
      conflictNote: `与已有记忆「${keyMatch.content.slice(0, 60)}」存在口径或数值差异，待确认裁决。`,
      source: input.source || 'manual',
      confidence: input.confidence ?? 0.75,
      updatedAt: now,
    };
    snap.memories.unshift(disputedEntry);
    saveSnapshot(snap);
    return { entry: disputedEntry, action: 'disputed', conflictTarget: keyMatch };
  }

  const created: MemoryEntry = {
    id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    key: cleanKey,
    content: cleanContent,
    category: input.category || 'fact',
    scope,
    scopeRef: input.scopeRef?.trim() || undefined,
    status: 'active',
    source: input.source || 'manual',
    confidence: input.confidence ?? 0.9,
    updatedAt: now,
  };
  snap.memories.unshift(created);
  saveSnapshot(snap);
  return { entry: created, action: 'created' };
}

export function resolveMemoryConflict(keepId: string): CognitionSnapshot {
  const snap = editSnapshot();
  const target = snap.memories.find((m) => m.id === keepId);
  if (!target) {
    throw new Error('未找到指定的冲突记忆条目。');
  }
  const now = new Date().toISOString();

  if (target.conflictWithId) {
    const older = snap.memories.find((m) => m.id === target.conflictWithId);
    if (older) {
      older.status = 'archived';
      older.conflictWithId = undefined;
      older.conflictNote = undefined;
      older.updatedAt = now;
    }
  }

  // Also archive any other disputed siblings pointing to this entry
  for (const m of snap.memories) {
    if (m.id !== target.id && m.conflictWithId === target.id) {
      m.status = 'archived';
      m.conflictWithId = undefined;
      m.conflictNote = undefined;
      m.updatedAt = now;
    }
  }

  target.status = 'active';
  target.conflictWithId = undefined;
  target.conflictNote = undefined;
  target.updatedAt = now;

  saveSnapshot(snap);
  return getCognitionSnapshot();
}

export function updateMemoryStatusOrContent(
  id: string,
  patch: { key?: string; content?: string; category?: MemoryCategory; status?: MemoryStatus }
): MemoryEntry | null {
  const snap = editSnapshot();
  const target = snap.memories.find((m) => m.id === id);
  if (!target) return null;
  if (typeof patch.key === 'string' && patch.key.trim()) target.key = patch.key.trim();
  if (typeof patch.content === 'string' && patch.content.trim()) {
    target.content = patch.content.trim();
  }
  if (patch.category) target.category = patch.category;
  if (patch.status) {
    target.status = patch.status;
    if (patch.status !== 'disputed') {
      target.conflictNote = undefined;
      target.conflictWithId = undefined;
    }
  }
  target.updatedAt = new Date().toISOString();
  saveSnapshot(snap);
  return target;
}

export function deleteMemoryEntry(id: string): boolean {
  const snap = editSnapshot();
  const before = snap.memories.length;
  snap.memories = snap.memories.filter((m) => m.id !== id);
  if (snap.memories.length === before) return false;
  saveSnapshot(snap);
  return true;
}

export function updateSoulCharter(patch: {
  identity?: string;
  principles?: string[];
  boundaries?: string[];
}): SoulCharter {
  const snap = editSnapshot();
  snap.soul = {
    identity:
      typeof patch.identity === 'string' && patch.identity.trim()
        ? patch.identity.trim()
        : snap.soul.identity,
    principles: Array.isArray(patch.principles)
      ? patch.principles.map((p) => p.trim()).filter(Boolean)
      : snap.soul.principles,
    boundaries: Array.isArray(patch.boundaries)
      ? patch.boundaries.map((b) => b.trim()).filter(Boolean)
      : snap.soul.boundaries,
    updatedAt: new Date().toISOString(),
  };
  saveSnapshot(snap);
  return snap.soul;
}

export function proposeSoulUpdate(input: {
  title: string;
  rationale: string;
  patch: SoulProposal['patch'];
}): SoulProposal {
  const snap = editSnapshot();
  const proposal: SoulProposal = {
    id: `soul_prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: input.title.trim() || 'Soul 宪章微调建议',
    rationale: input.rationale.trim() || '基于当前会话交互沉淀的行为原则建议',
    patch: {
      identity: input.patch.identity?.trim() || undefined,
      addPrinciple: input.patch.addPrinciple?.trim() || undefined,
      removePrinciple: input.patch.removePrinciple?.trim() || undefined,
      addBoundary: input.patch.addBoundary?.trim() || undefined,
    },
    status: 'pending',
    createdAt: new Date().toISOString(),
  };
  snap.proposals.unshift(proposal);
  saveSnapshot(snap);
  return proposal;
}

export function decideSoulProposal(
  proposalId: string,
  decision: 'approved' | 'rejected'
): CognitionSnapshot {
  const snap = editSnapshot();
  const prop = snap.proposals.find((p) => p.id === proposalId);
  if (!prop) throw new Error('未找到对应的 Soul 变更提案。');
  prop.status = decision;

  if (decision === 'approved') {
    const nextPrinciples = [...snap.soul.principles];
    const nextBoundaries = [...snap.soul.boundaries];
    if (prop.patch.removePrinciple) {
      const targetNorm = normalizeEntityName(prop.patch.removePrinciple);
      for (let i = nextPrinciples.length - 1; i >= 0; i--) {
        if (normalizeEntityName(nextPrinciples[i]) === targetNorm) {
          nextPrinciples.splice(i, 1);
        }
      }
    }
    if (prop.patch.addPrinciple) {
      const normAdd = normalizeEntityName(prop.patch.addPrinciple);
      if (!nextPrinciples.some((p) => normalizeEntityName(p) === normAdd)) {
        nextPrinciples.push(prop.patch.addPrinciple);
      }
    }
    if (prop.patch.addBoundary) {
      const normBound = normalizeEntityName(prop.patch.addBoundary);
      if (!nextBoundaries.some((b) => normalizeEntityName(b) === normBound)) {
        nextBoundaries.push(prop.patch.addBoundary);
      }
    }
    snap.soul = {
      identity: prop.patch.identity || snap.soul.identity,
      principles: nextPrinciples.slice(0, 8),
      boundaries: nextBoundaries.slice(0, 6),
      updatedAt: new Date().toISOString(),
    };
  }

  saveSnapshot(snap);
  return getCognitionSnapshot();
}

export function upsertTasteRule(input: {
  id?: string;
  dimension: TasteDimension;
  rule: string;
  antiPatterns?: string[];
  source?: 'built_in' | 'manual' | 'ab_compare';
  weight?: number;
}): TasteRule {
  const snap = editSnapshot();
  const cleanRule = input.rule.trim();
  if (!cleanRule) throw new Error('品味规范内容不能为空。');
  const norm = normalizeEntityName(cleanRule);
  const now = new Date().toISOString();

  const existing = snap.tasteRules.find(
    (r) => (input.id && r.id === input.id) || normalizeEntityName(r.rule) === norm
  );
  if (existing?.scope) throw new Error("已存在同名任务偏好，请先复核原规则。");
  if (existing) {
    existing.dimension = input.dimension;
    existing.rule = cleanRule;
    existing.antiPatterns = Array.from(
      new Set([
        ...(existing.antiPatterns || []),
        ...(input.antiPatterns || []).map((a) => a.trim()).filter(Boolean),
      ])
    ).slice(0, 12);
    existing.weight = Math.min(5, Math.max(1, input.weight ?? existing.weight));
    existing.enabled = true;
    existing.updatedAt = now;
    saveSnapshot(snap);
    return existing;
  }

  const created: TasteRule = {
    id: input.id || `taste_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dimension: input.dimension,
    rule: cleanRule,
    antiPatterns: (input.antiPatterns || []).map((a) => a.trim()).filter(Boolean).slice(0, 12),
    source: input.source || 'manual',
    weight: Math.min(5, Math.max(1, input.weight ?? 4)),
    enabled: true,
    updatedAt: now,
  };
  snap.tasteRules.unshift(created);
  saveSnapshot(snap);
  return created;
}

export function toggleOrUpdateTasteRule(
  id: string,
  patch: { enabled?: boolean; rule?: string; dimension?: TasteDimension; antiPatterns?: string[] }
): TasteRule | null {
  const snap = editSnapshot();
  const target = snap.tasteRules.find((r) => r.id === id);
  if (!target) return null;
  if (target.scope && (patch.rule !== undefined || patch.dimension !== undefined || patch.antiPatterns !== undefined)) return null;
  if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
  if (typeof patch.rule === 'string' && patch.rule.trim()) target.rule = patch.rule.trim();
  if (patch.dimension) target.dimension = patch.dimension;
  if (Array.isArray(patch.antiPatterns)) {
    target.antiPatterns = patch.antiPatterns.map((a) => a.trim()).filter(Boolean);
  }
  target.updatedAt = new Date().toISOString();
  saveSnapshot(snap);
  return target;
}

export function deleteTasteRule(id: string): boolean {
  const snap = editSnapshot();
  const before = snap.tasteRules.length;
  snap.tasteRules = snap.tasteRules.filter((r) => r.id !== id || r.source === 'built_in');
  if (snap.tasteRules.length === before) return false;
  saveSnapshot(snap);
  return true;
}

/** 稳定提示头里最多放几条 taste 规范 */
export const TASTE_HEADER_LIMIT = 8;
/** 名额不够时，同一个维度最多先占几条（够用时不限制，见 selectHeaderTasteRules） */
export const TASTE_HEADER_PER_DIMENSION = 3;

/**
 * 从已启用的 taste 规范里挑出放进稳定提示头的那几条（最多 limit 条）。
 *
 * 为什么不能直接取列表前 8 条：新规则是插到列表最前面的（见 upsertTasteRule），所以「取前 8 条」
 * 等于「取最新的 8 条」。A/B 蒸馏每次沉淀一条，同一个维度（尤其 writing）的变体一多，
 * 最老的内置规范就被挤出头部——实测 1 条手写规则 + 4 条内置 + 4 条蒸馏规则时，内置的 slides 规范已被挤掉，
 * 再多一条 html_ui 也没了，而这和蒸馏出来的规则是否互相重复无关。
 *
 * 规则：
 *  1. 总数不超过 limit：全部入头，一条不筛（行为与以前一致）。
 *  2. 超过 limit 时按优先级排队：手写 / 内置规范在前（来源可靠），自动蒸馏的在后；同级按权重从高到低，
 *     权重相同保持原有顺序（新的在前）。
 *  3. 先按队伍顺序取，**同一维度先只占 perDimension 条**，保证其他维度的规范不被一个维度挤掉；
 *     名额还有剩，再按同样的顺序把被跳过的补进来，直到 limit。
 *  4. 返回时恢复成原列表里的相对顺序，头部文本只取决于「哪些规范入选」，稳定、可复现。
 *
 * 不删除任何规则，只决定谁进头部；规则表里的其余规范照常保留，用户可以在设置页处理。
 */
export function selectHeaderTasteRules(
  rules: TasteRule[],
  limit: number = TASTE_HEADER_LIMIT,
  perDimension: number = TASTE_HEADER_PER_DIMENSION
): TasteRule[] {
  if (rules.length <= limit) return rules;
  const picked = new Set(rankTasteRulesForHeader(rules, perDimension).slice(0, limit));
  return rules.filter((r) => picked.has(r));
}

/** 读取当前已启用的 Taste 规范（供桌面设计蓝图快照复用，不暴露内部持久化对象） */
export function getEnabledTasteRules(): TasteRule[] {
  return loadSnapshot().tasteRules.filter((r) => r.enabled);
}

/**
 * 把已启用的 taste 规范按「该先进头部的顺序」排队（全部返回，不截断）：
 * 命中的场景优先，再选手写 / 内置，旧自动蒸馏在后；同级按权重从高到低，权重相同保持原列表顺序（新的在前）；
 * 同一维度先只排 perDimension 条，被跳过的统一排在后面，保证其他维度不被一个维度挤掉。
 *
 * selectHeaderTasteRules（按条数取前 limit 条）和 buildDirectHeader（按字符预算取前几条）共用这一个顺序，
 * 所以「谁更值得进头部」只有一个定义。
 */
export function rankTasteRulesForHeader(
  rules: TasteRule[],
  perDimension: number = TASTE_HEADER_PER_DIMENSION
): TasteRule[] {
  const tier = (r: TasteRule): number => (r.scope ? -1 : r.source === 'ab_compare' ? 1 : 0);
  const queue = rules
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => tier(a.rule) - tier(b.rule) || b.rule.weight - a.rule.weight || a.index - b.index);

  const first: TasteRule[] = [];
  const deferred: TasteRule[] = [];
  const perDim = new Map<string, number>();
  for (const { rule } of queue) {
    const used = perDim.get(rule.dimension) || 0;
    if (used >= perDimension) {
      deferred.push(rule);
      continue;
    }
    perDim.set(rule.dimension, used + 1);
    first.push(rule);
  }
  return [...first, ...deferred];
}

/** 稳定提示头里 Soul 的几行（完整头部与 Direct 头部共用，保证文字一致） */
function soulHeaderLines(snap: CognitionSnapshot, query: string, rules: TasteRule[]): string[] {
  const customOpening = snap.writingStyle?.enabled || writingAxes(query).includes('opening') ||
    rules.some(r => r.dimension === 'writing' && writingAxes(r.rule).includes('opening'));
  const principles = snap.soul.principles.map(p => customOpening && p === DEFAULT_SOUL_CHARTER.principles[0]
    ? p.replace('结论先行、依据随后：', '') : p);
  return [
    `## Agent Soul 宪章`,
    snap.soul.identity,
    `核心准则：${principles.map((p, i) => `${i + 1}) ${p}`).join(' ')}`,
    `硬性边界：${snap.soul.boundaries.join('；')}`,
  ];
}

// 明确交付要求与 SQL 收尾共用识别，负向要求也保守跳过。
function matchesScope(include: string, exclude: string, query: string) {
  const { chart, table } = requestedOutputs(query);
  return query.includes(include) && !query.includes(exclude)
    && table === undefined && chart === undefined
    && !/这次|本次|必须|务必|不要|不得|禁止|仅限|只要|只需|指定|改成|改为|请按|用.{0,8}(?:图|表|单位)|流程图|按原样|全部展示|请用|按要求|\b(must|only|details|do not)\b/i.test(query);
}

// 同一任务只补充一条最具体的已复核偏好。相同长度保留先批准的规则。
function taskTaste(rules: TasteRule[], query: string) {
  const global = rules.filter(r => r.enabled && !r.scope);
  const preference = rules.filter(r => r.enabled && r.scope && matchesScope(r.scope.include, r.scope.exclude, query))
    .sort((a, b) => b.scope!.include.length - a.scope!.include.length)[0];
  const explicit = writingAxes(query);
  const higher = preference?.dimension === 'writing' ? writingAxes(preference.rule) : [];
  return (preference ? [...global, preference] : global).flatMap(r => {
    if (r.dimension !== 'writing' || r.source === 'built_in') return [r];
    const conflicts = (text: string) => writingAxes(text).some(a => explicit.includes(a) || (!r.scope && higher.includes(a)));
    if (!conflicts(r.rule)) return [r];
    const retained = r.rule.split(/[；。\n]/).filter(part => part.trim() &&
      !conflicts(part));
    if (retained.length) return [{ ...r, rule: retained.join('；') }];
    return r.antiPatterns.length ? [{ ...r, rule: '保留禁用项' }] : [];
  });
}

function tasteHeaderLine(r: TasteRule): string {
  return `- ${r.scope ? "仅供参考，用户要求、事实、业务校验和安全限制优先：" : ""}[${r.dimension}] ${r.rule}${r.antiPatterns.length > 0 ? `（禁用/避坑：${r.antiPatterns.slice(0, 5).join('、')}）` : ''}`;
}

const TASTE_HEADER_TITLE = `## 审美与品味契约 (Taste)`;

/**
 * Direct（单轮、不带工具的轻量调用）用的头部：总长不超过 maxChars，**按行取，不从句子中间切开**。
 *
 * 以前是把完整头部直接 slice(0, 600)：Soul 先占掉约 356 个字符，剩下的位置里规范是新的在前，
 * 所以最多看到最新的一两条，还会在句子中间被截断；自动蒸馏的规则一多，内置规范就完全看不到。
 * 现在：
 *  1. Soul 的几行整行放入，放不下的行不放（Soul 本身超预算时只放得下的前几行）；
 *  2. Taste 规范按 rankTasteRulesForHeader 的顺序（手写 / 内置优先）逐条放，**放不下就停**，
 *     不跳过去塞后面更短的，避免用一条自动蒸馏的短规则顶掉更可靠的长规范；
 *  3. 一条规范都放不下时不出现 Taste 标题，免得留一个空标题。
 * 不改写任何规则，只决定 Direct 这一路带哪几条。
 */
export function buildDirectHeader(maxChars: number, query = ""): string {
  const snap = loadSnapshot();
  const lines: string[] = [];
  let used = 0;
  const tryAdd = (line: string, reserve = 0): boolean => {
    const cost = line.length + (lines.length > 0 ? 1 : 0); // 行与行之间的换行
    if (used + cost + reserve > maxChars) return false;
    lines.push(line);
    used += cost;
    return true;
  };

  const activeTaste = taskTaste(snap.tasteRules, query);
  for (const line of soulHeaderLines(snap, query, activeTaste)) {
    if (!tryAdd(line)) return lines.join('\n');
  }

  const ranked = rankTasteRulesForHeader(activeTaste);
  const body: string[] = [];
  let bodyUsed = 0;
  // 标题与第一条规范必须一起放得下，否则整段 Taste 都不放
  for (const r of ranked) {
    const line = tasteHeaderLine(r);
    const cost = line.length + 1;
    // 标题（及其前面的换行）只要放了规范就一定在，每一条都要把它算进去
    if (used + TASTE_HEADER_TITLE.length + 1 + bodyUsed + cost > maxChars) break;
    body.push(line);
    bodyUsed += cost;
  }
  if (body.length > 0) lines.push(TASTE_HEADER_TITLE, ...body);
  return lines.join('\n');
}

/**
 * Budget-capped memory retrieval + KV-cache-friendly Soul & Taste header assembly.
 */
export function buildCognitivePromptBlocks(params: {
  queryText: string;
  workbookName?: string;
}): {
  stableHeader: string;
  dynamicMemoryBlock: string;
  tasteGateChecklist: string;
  stats: {
    memoryCount: number;
    memoryTokensEst: number;
    soulTokensEst: number;
    tasteRulesCount: number;
    disputedCount: number;
  };
} {
  const snap = loadSnapshot();
  const activeTaste = taskTaste(snap.tasteRules, params.queryText);

  // 1. KV-Cache friendly stable header (Soul + compact Taste)
  const soulLines = soulHeaderLines(snap, params.queryText, activeTaste);
  const tasteLines =
    activeTaste.length > 0
      ? [
          TASTE_HEADER_TITLE,
          ...selectHeaderTasteRules(activeTaste).map(tasteHeaderLine),
        ]
      : [];

  const stableHeader = [...soulLines, ...tasteLines].join('\n');
  const soulTokensEst = estimateTokensRough(stableHeader);

  // 2. Budget-capped Memory retrieval (<= MEMORY_TOKEN_BUDGET tokens, max 8 items)
  const queryTokens = tokenizeForSimilarity(params.queryText);
  const activeMemories = snap.memories.filter((m) => m.status === 'active');
  const disputedMemories = snap.memories.filter((m) => m.status === 'disputed');

  const scored = activeMemories.map((m, idx) => {
    let score = m.scope === 'global' ? 1.0 : 0.4;
    if (
      m.scope === 'workbook' &&
      params.workbookName &&
      m.scopeRef &&
      params.workbookName.toLowerCase().includes(m.scopeRef.toLowerCase())
    ) {
      score += 4.0;
    }
    const memTokens = tokenizeForSimilarity(`${m.key} ${m.content}`);
    for (const qt of queryTokens) {
      if (memTokens.has(qt)) score += 2.0;
    }
    if (m.category === 'preference') score += 0.8;
    // Slight recency boost
    score += Math.max(0, 1.0 - idx * 0.05);
    return { entry: m, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const selected: MemoryEntry[] = [];
  let usedTokens = 0;
  for (const item of scored) {
    if (selected.length >= 8) break;
    const line = `- [${item.entry.category}] ${item.entry.key}: ${item.entry.content}`;
    const tok = estimateTokensRough(line);
    if (usedTokens + tok > MEMORY_TOKEN_BUDGET && selected.length > 0) continue;
    selected.push(item.entry);
    usedTokens += tok;
  }

  const memLines: string[] = [];
  if (selected.length > 0) {
    memLines.push(`## 已激活长期记忆（预算上限 ${MEMORY_TOKEN_BUDGET} tok）`);
    for (const m of selected) {
      memLines.push(
        `- [${m.category}${m.scope === 'workbook' && m.scopeRef ? `:${m.scopeRef}` : ''}] **${m.key}**：${m.content}`
      );
    }
  }
  if (disputedMemories.length > 0) {
    memLines.push(
      `> 提示：工作区当前存在 ${disputedMemories.length} 条待裁决冲突记忆（${disputedMemories
        .slice(0, 2)
        .map((d) => d.key)
        .join('、')}），涉及相关口径时请主动提醒用户确认。`
    );
  }

  const dynamicMemoryBlock = memLines.join('\n');

  // 3. Taste Gate checklist specifically for DAG Reviewer / Verifier nodes
  const tasteGateChecklist =
    activeTaste.length > 0
      ? [
          `【Taste 品味质检闸门（Reviewer 必查）】`,
          ...activeTaste.map(
            (r, i) =>
              r.scope ? tasteHeaderLine(r) : `${i + 1}. [${r.dimension}] ${r.rule}${r.antiPatterns.length > 0 ? `；检查并清除以下反模式：${r.antiPatterns.join('、')}` : ''}`
          ),
        ].join('\n')
      : '';

  return {
    stableHeader,
    dynamicMemoryBlock,
    tasteGateChecklist,
    stats: {
      memoryCount: selected.length,
      memoryTokensEst: usedTokens,
      soulTokensEst,
      tasteRulesCount: activeTaste.length,
      disputedCount: disputedMemories.length,
    },
  };
}

/**
 * 记忆识别的结果类型：
 *  - found：识别出至少一条值得记、且记忆库里还没有的内容；
 *  - nothing_to_save：模型给出了合法回答，判断这段对话没有值得长期记的；
 *  - parse_failed：模型输出为空、不是合法 JSON，或给出的条目全都缺字段。
 *    轻量小模型偶发空 / 坏输出是常态，这种情况自动重试一次，仍失败则与 nothing_to_save 分开返回。
 */
export type MemoryDetectOutcome = 'found' | 'nothing_to_save' | 'parse_failed';

/** 从模型文本里取出 `memories` 数组；取不到（空文本、没有 JSON、解析失败、不是数组）返回 null。 */
function parseMemoryExtractJson(text: string): Array<{ key?: string; content?: string; category?: string; scope?: string }> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { memories?: unknown };
    return Array.isArray(parsed.memories) ? (parsed.memories as Array<{ key?: string; content?: string; category?: string; scope?: string }>) : null;
  } catch {
    return null;
  }
}

/** 只识别、不写库。写入由用户点击后走 saveMemoryCandidates。 */
export async function detectMemoryCandidatesWithLLM(params: {
  userPrompt: string;
  assistantReply: string;
  workbookName?: string;
  endpoint: ModelEndpointConfig;
}): Promise<{ candidates: MemoryCandidate[]; outcome: MemoryDetectOutcome; usage?: TokenUsage }> {
  readSnapshot(); // 识别出来也存不进去时，不调用模型
  const sys = `你是 AgentPod 记忆提炼器（Memory Extractor）。
请从这段对话中提取值得长期跨会话复用的「结构化事实、业务指标口径或用户明确偏好」（0-3 条）。
忽略一次性的闲聊或临时提问，只提取高价值持久信息。
严格输出 JSON：
{
  "memories": [
    {
      "key": "简短主题键（不超过16字，如：财年起始月 / 客单价口径 / 报告排版偏好）",
      "content": "完整清晰的一句陈述",
      "category": "fact | metric_def | preference | episodic",
      "scope": "global | workbook"
    }
  ]
}`;

  let usage: TokenUsage | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await invokeGatewayModel({
      endpoint: params.endpoint,
      tier: 'lightweight',
      systemInstruction: sys,
      messages: [
        {
          role: 'user',
          text: `${params.workbookName ? `当前工作簿：${params.workbookName}\n` : ''}用户提问：${params.userPrompt.slice(0, 1200)}\n\n助手回答摘要：${params.assistantReply.slice(0, 2200)}`,
        },
      ],
      allowTools: false,
      jsonMode: true,
    });
    usage = resp.usage;

    const items = parseMemoryExtractJson(resp.text || '');
    if (!items) continue;
    // 合法的空数组 = 模型判断没有值得记的；有条目却全缺 key / content = 输出坏了
    const usable = items.slice(0, 3).filter((item) => item && item.key && item.content);
    if (items.length > 0 && usable.length === 0) continue;

    // 记忆库里已有同样内容的不再提示
    const known = new Set(
      loadSnapshot()
        .memories.filter((m) => m.status !== 'archived')
        .map((m) => normalizeEntityName(m.content))
    );
    const candidates = usable
      .map((item) => toMemoryCandidate(item, params.workbookName))
      .filter((c) => !known.has(normalizeEntityName(c.content)));
    return { candidates, outcome: candidates.length > 0 ? 'found' : 'nothing_to_save', usage };
  }
  return { candidates: [], outcome: 'parse_failed', usage };
}

const MEMORY_CATEGORIES = new Set<MemoryCategory>(['fact', 'metric_def', 'preference', 'episodic']);

/** 把模型或客户端给的条目归一成合法候选（模型输出与请求体都不可信） */
function toMemoryCandidate(
  item: { key?: unknown; content?: unknown; category?: unknown; scope?: unknown; scopeRef?: unknown },
  workbookName?: string
): MemoryCandidate {
  const ref = typeof item.scopeRef === 'string' ? item.scopeRef : workbookName;
  const scope: MemoryScope = item.scope === 'workbook' && ref ? 'workbook' : 'global';
  return {
    key: String(item.key).trim().slice(0, 60),
    content: String(item.content).trim().slice(0, 480),
    category: MEMORY_CATEGORIES.has(item.category as MemoryCategory)
      ? (item.category as MemoryCategory)
      : 'fact',
    scope,
    scopeRef: scope === 'workbook' ? ref : undefined,
  };
}

/** 保存用户确认过的候选；写前去重与冲突标记仍由 upsertMemoryEntry 负责 */
export function saveMemoryCandidates(
  input: unknown
): Array<{ entry: MemoryEntry; action: 'created' | 'updated' | 'disputed' }> {
  const items = (Array.isArray(input) ? input : [])
    .slice(0, 3)
    .filter((item) => item && item.key && item.content);
  if (items.length === 0) throw new Error('没有可保存的记忆内容。');
  return items.map((item) => {
    const saved = upsertMemoryEntry({
      ...toMemoryCandidate(item),
      source: 'chat_extract',
      confidence: 0.85,
    });
    return { entry: saved.entry, action: saved.action };
  });
}

/**
 * 蒸馏结果与已有规范「近乎重复」的判定阈值（字符二元组 Dice 系数，0~1）。
 *
 * 依据（用仓库内置规则实测，不是在真实蒸馏输出上调出来的）：
 *  - 内置的 4 条不同规则两两相似度 0.00~0.03，全新的偏好对全部内置规则最高 0.02；
 *  - 对内置规则的复述：近乎逐字 0.74，换了几处措辞 0.51 / 0.35，大幅改写但意思相同 0.27。
 * 取 0.3：远高于「无关」的噪声，能拦住近乎逐字和中等程度的复述；大幅改写的复述拦不住，
 * 需要靠提示词里「不要复述已有规范」再挡一层。真实数据积累后应回头核对这个值。
 */
export const TASTE_DUPLICATE_THRESHOLD = 0.3;

/** 字符二元组的 Dice 相似度：中文没有空格分词，取相邻两字作特征，对个别字词的改动不敏感。 */
export function tasteSimilarity(a: string, b: string): number {
  const grams = (s: string): Map<string, number> => {
    const t = normalizeEntityName(s);
    const m = new Map<string, number>();
    for (let i = 0; i < t.length - 1; i++) {
      const g = t.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  };
  const A = grams(a);
  const B = grams(b);
  let na = 0;
  let nb = 0;
  let inter = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  if (na + nb === 0) return 0;
  for (const [k, v] of A) inter += Math.min(v, B.get(k) || 0);
  return (2 * inter) / (na + nb);
}

/** 在已有规范里找与 ruleText 近乎重复的一条（取相似度最高且达到阈值的）；没有返回 null。 */
export function findSimilarTasteRule(ruleText: string, rules: TasteRule[]): TasteRule | null {
  let best: { rule: TasteRule; score: number } | null = null;
  for (const r of rules) {
    const score = tasteSimilarity(ruleText, r.rule);
    if (score >= TASTE_DUPLICATE_THRESHOLD && (!best || score > best.score)) best = { rule: r, score };
  }
  return best ? best.rule : null;
}

export async function distillTasteFromCompareWithLLM(params: {
  winner: 'a' | 'b';
  winnerModel?: string;
  loserModel?: string;
  userPrompt: string;
  winnerExcerpt: string;
  loserExcerpt: string;
  reason?: string;
  endpoint: ModelEndpointConfig;
}): Promise<{
  rule: null;
  skipped?: 'duplicate' | 'no_new_preference' | 'queue_full' | 'invalid_output';
  duplicateOf?: TasteRule;
  feedback: TasteFeedbackRecord;
  usage?: TokenUsage;
}> {
  // 已启用的规范（含内置）：既交给模型「不要复述」，落库前也用它兜底去重
  const activeRules = taskTaste(readSnapshot().tasteRules, params.userPrompt);
  const existingBlock =
    activeRules.length > 0
      ? `\n\n已有规范（不要复述或改写这些，只提炼本次对比里**新出现**的偏好；若本次对比没有新的偏好，rule 返回空字符串）：\n${activeRules
          .slice(0, 12)
          .map((r, i) => r.scope ? tasteHeaderLine(r) : `${i + 1}. [${r.dimension}] ${r.rule.slice(0, 80)}`)
          .join('\n')}`
      : '';
  const sys = `你是 AgentPod 审美与品味提炼器（Taste Distiller）。
用户在 A/B 对比评测中选择了偏好的回答，请对比胜出方与落败方（并结合用户可选点评），提炼出 1 条具体、可检验的任务偏好候选。仅限表达形式，单次修改、事实纠错、业务或安全要求均返回空 rule。
严格输出 JSON：
{
  "dimension": "writing | charts | html_ui | slides",
  "rule": "清晰的一句话可执行品味规范（20-60字，如：结构化汇报优先使用对照矩阵+行动勾选清单，避免泛泛段落）",
  "antiPatterns": ["要避免的写法或毛病1", "要避免的毛病2"]
}${existingBlock}`;

  const resp = await invokeGatewayModel({
    endpoint: params.endpoint,
    tier: 'lightweight',
    systemInstruction: sys,
    messages: [
      {
        role: 'user',
        text: `原始任务：${params.userPrompt.slice(0, 600)}
用户选中：组合 ${params.winner.toUpperCase()} (${params.winnerModel || '未标'}) 优于 组合 ${params.winner === 'a' ? 'B' : 'A'} (${params.loserModel || '未标'})
${params.reason ? `用户点评：${params.reason}\n` : ''}
胜出输出摘录：
${params.winnerExcerpt.slice(0, 1400)}

落败输出摘录：
${params.loserExcerpt.slice(0, 1000)}`,
      },
    ],
    allowTools: false,
    jsonMode: true,
  });

  const parsed = parsePreference(resp.text);
  // 模型请求期间可能有其他提交或复核，去重与写入必须基于同一份最新快照。
  const snap = editSnapshot();
  const duplicateOf = parsed?.rule ? findSimilarTasteRule(parsed.rule, snap.tasteRules) : null;
  const candidates = snap.feedbackHistory.flatMap(f => f.candidate ? [f.candidate] : []);
  const skipped = !parsed ? 'invalid_output' : !parsed.rule ? 'no_new_preference'
    : duplicateOf || candidates.some(c => c.rule === parsed.rule ||
        tasteSimilarity(c.rule, parsed.rule) >= TASTE_DUPLICATE_THRESHOLD) ? 'duplicate'
    : candidates.filter(c => c.status === 'pending').length >= MAX_PENDING ? 'queue_full' : undefined;
  const feedback: TasteFeedbackRecord = {
    id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    winner: params.winner,
    winnerModel: params.winnerModel?.slice(0, 100),
    loserModel: params.loserModel?.slice(0, 100),
    promptSnippet: params.userPrompt.trim().slice(0, 120),
    reason: params.reason?.trim().slice(0, 200) || undefined,
    createdAt: new Date().toISOString(),
  };
  if (!skipped && parsed) {
    feedback.candidate = { ...parsed, status: 'pending' };
    feedback.comparison = { preferred: params.winnerExcerpt.slice(0, 160), alternative: params.loserExcerpt.slice(0, 160) };
  }
  snap.feedbackHistory.unshift(feedback);
  if (snap.feedbackHistory.length > 40) {
    let oldest = snap.feedbackHistory.length - 1;
    while (snap.feedbackHistory[oldest].candidate?.status === 'pending') oldest--;
    snap.feedbackHistory.splice(oldest, 1);
  }
  saveSnapshot(snap);
  return { rule: null, skipped, ...(duplicateOf ? { duplicateOf } : {}), feedback, usage: resp.usage };
}

const MAX_PENDING = 8;
const MAX_REVIEWED = 8;

function parsePreference(text: string): Pick<TasteRule, 'rule' | 'dimension' | 'antiPatterns'> | null {
  try {
    const { dimension, rule, antiPatterns = [] } = JSON.parse(text);
    if (!['writing', 'charts', 'html_ui', 'slides'].includes(dimension) ||
        typeof rule !== 'string' || (rule.trim() && normalizeEntityName(rule).length < 2) || rule.length > 100 || /[\r\n]/.test(rule) ||
        !Array.isArray(antiPatterns) || antiPatterns.length > 3 ||
        antiPatterns.some(a => typeof a !== 'string' || a.length > 60 || /[\r\n]/.test(a))) return null;
    return { dimension, rule: rule.trim(), antiPatterns };
  } catch {
    return null;
  }
}

export function reviewTasteCandidate(id: string, decision: 'approve' | 'reject', include = '', exclude = '') {
  const snap = editSnapshot();
  const feedback = snap.feedbackHistory.find(f => f.id === id);
  const candidate = feedback?.candidate;
  if (!feedback || !candidate || candidate.status !== 'pending') throw new Error('候选已处理或不存在。');
  if (decision === 'reject') {
    candidate.status = 'rejected';
    saveSnapshot(snap);
    return;
  }
  if (decision !== 'approve') throw new Error('请选择批准或忽略。');
  include = include.trim();
  exclude = exclude.trim();
  if (![include, exclude].every(s => s.length >= 2 && s.length <= 32 && /[\p{L}\p{N}]/u.test(s))
      || !matchesScope(include, exclude, feedback.promptSnippet)) {
    throw new Error('请输入原任务中的适用词和未出现的反例词（各 2–32 字）。明确指定格式或明细的任务不参与校准。');
  }
  if (findSimilarTasteRule(candidate.rule, snap.tasteRules)) throw new Error('已有相似规则，请忽略候选。');
  if (snap.tasteRules.filter(r => r.scope).length >= MAX_REVIEWED) throw new Error('已有 8 条任务偏好，请先删除过期偏好。');
  const now = new Date().toISOString();
  candidate.status = 'approved';
  feedback.distilledRuleId = 'taste_' + id;
  feedback.distilledRuleText = candidate.rule;
  snap.tasteRules.push({
    id: feedback.distilledRuleId, dimension: candidate.dimension, rule: candidate.rule,
    antiPatterns: candidate.antiPatterns, source: 'ab_compare', weight: 4, enabled: true, updatedAt: now,
    scope: { include, exclude, feedbackId: id, validatedCase: feedback.promptSnippet, reviewedAt: now },
  });
  saveSnapshot(snap);
}
