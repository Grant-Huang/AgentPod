import { compileWriting, type WritingInput } from '../src/shared/writingCalibration.ts';
import fs from 'fs';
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
    rule: '图表遵循量纲对齐与视觉克制：总量与比率/均值量纲差距大时必须用 combo 双轴；insight 结论卡全宽显示不留半行空缺；单维提问只给单图不堆砌。',
    antiPatterns: ['把百分率与百万总额画在同轴柱图上', '半行孤立 insight 卡片', 'X轴超过12字冗长标签'],
    source: 'built_in',
    weight: 5,
    enabled: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'taste-html-craft',
    dimension: 'html_ui',
    rule: '交互式 HTML 采用编辑级高对比浅色工作台审美：零失效外链、零 TODO 占位、零卡通 Emoji，必须包含真实联动控件与导出按钮。',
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
export class CognitionFileError extends Error {
  constructor() {
    super('认知数据文件无法读取，已停止写入。请修复或移走 .agentpod_cognition.json 后重试。');
    this.name = 'CognitionFileError';
  }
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
  const tasteRules = list(parsed.tasteRules, base.tasteRules);
  for (const rule of tasteRules) {
    if (rule.source !== 'ab_calibration' && !rule.calibration) continue;
    const saved = rule.calibration;
    if (!saved?.profile?.dimensions || !Array.isArray(saved.anchors) ||
        typeof saved.style_guide !== 'string' || !Array.isArray(saved.profile.avoid)) {
      throw new CognitionFileError();
    }
    compileWriting(saved.input);
  }

  return {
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
    tasteRules: tasteRules.length > 0 ? tasteRules : base.tasteRules,
    feedbackHistory: list(parsed.feedbackHistory, []),
  };
}

/**
 * 写入前用：文件读不出来时抛 CognitionFileError，调用方因此走不到 saveSnapshot。
 * 失败结果不进缓存，文件修好后下一次调用即可恢复。
 */
function loadSnapshotForWrite(): CognitionSnapshot {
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

/** 只读用（拼提示词、设置页展示）：文件读不出来时退回默认值，对话照常进行。 */
function loadSnapshot(): CognitionSnapshot {
  try {
    return loadSnapshotForWrite();
  } catch (err) {
    if (!(err instanceof CognitionFileError)) throw err;
    return createDefaultSnapshot();
  }
}

function saveSnapshot(next: CognitionSnapshot, strict = false) {
  try {
    // 先写临时文件再原子替换，避免进程中途退出时留下半截文件
    const tmp = `${COGNITION_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, COGNITION_FILE);
  } catch {
    if (strict) throw new Error('无法写入认知文件，原有写作偏好保持不变。');
    console.warn('[cognition] 保存认知数据失败');
  }
  cognitionCache = next;
}

export function getCognitionSnapshot(): CognitionSnapshotView {
  let s: CognitionSnapshot;
  let loadError: string | undefined;
  try {
    s = loadSnapshotForWrite();
  } catch (err) {
    if (!(err instanceof CognitionFileError)) throw err;
    s = createDefaultSnapshot();
    loadError = err.message;
  }
  return {
    ...(loadError ? { loadError } : {}),
    memories: [...s.memories],
    soul: { ...s.soul, principles: [...s.soul.principles], boundaries: [...s.soul.boundaries] },
    proposals: [...s.proposals],
    tasteRules: [...s.tasteRules],
    feedbackHistory: [...s.feedbackHistory],
    // 与 buildCognitivePromptBlocks 同一个选择函数：设置页据此标出「未进提示头」，部署验收也不必再读日志
    headerTasteRuleIds: selectHeaderTasteRules(s.tasteRules.filter((r) => r.enabled)).map((r) => r.id),
  };
}

export function estimateTokensRough(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk * 0.65 + nonCjk * 0.3);
}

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

function detectMemoryContradiction(existingContent: string, nextContent: string): boolean {
  const aNorm = normalizeEntityName(existingContent);
  const bNorm = normalizeEntityName(nextContent);
  if (aNorm === bNorm) return false;

  const numsA = extractNumbers(existingContent);
  const numsB = extractNumbers(nextContent);
  if (numsA.length > 0 && numsB.length > 0 && numsA.join('|') !== numsB.join('|')) {
    return true;
  }

  const negPattern = /(?:不|非|禁止|取消|停用|改为|改成|仅限|只有|排除)/;
  const aNeg = negPattern.test(existingContent);
  const bNeg = negPattern.test(nextContent);
  if (aNeg !== bNeg) return true;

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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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
  const snap = loadSnapshotForWrite();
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

export function saveWritingCalibration(input: WritingInput): TasteRule {
  const snap = loadSnapshotForWrite();
  const calibration = compileWriting(input);
  const rule: TasteRule = {
    id: 'taste-writing-calibration', dimension: 'writing', source: 'ab_calibration',
    calibration, rule: calibration.agentpod.rule, antiPatterns: calibration.agentpod.antiPatterns,
    enabled: true, weight: 5, updatedAt: new Date().toISOString(),
  };
  saveSnapshot({ ...snap, tasteRules: [rule, ...snap.tasteRules.filter(r => r.id !== rule.id)] }, true);
  return rule;
}

export function upsertTasteRule(input: {
  id?: string;
  dimension: TasteDimension;
  rule: string;
  antiPatterns?: string[];
  source?: 'built_in' | 'manual' | 'ab_compare';
  weight?: number;
}): TasteRule {
  const snap = loadSnapshotForWrite();
  const cleanRule = input.rule.trim();
  if (!cleanRule) throw new Error('品味规范内容不能为空。');
  const norm = normalizeEntityName(cleanRule);
  const now = new Date().toISOString();

  const existing = snap.tasteRules.find(
    (r) => !r.calibration && ((input.id && r.id === input.id) || normalizeEntityName(r.rule) === norm)
  );
  if (existing) {
    delete existing.pending;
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
  const snap = loadSnapshotForWrite();
  const target = snap.tasteRules.find((r) => r.id === id);
  if (!target) return null;
  if (target.calibration) {
    if (typeof patch.enabled !== 'boolean' || patch.rule != null || patch.dimension || patch.antiPatterns) return null;
    const updated = { ...target, enabled: patch.enabled, updatedAt: new Date().toISOString() };
    saveSnapshot({ ...snap, tasteRules: snap.tasteRules.map(r => r === target ? updated : r) }, true);
    return updated;
  }
  if (typeof patch.enabled === 'boolean') target.enabled = patch.enabled;
  if (target.enabled) delete target.pending;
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
  const snap = loadSnapshotForWrite();
  const tasteRules = snap.tasteRules.filter((r) => r.id !== id || r.source === 'built_in');
  if (tasteRules.length === snap.tasteRules.length) return false;
  saveSnapshot({ ...snap, tasteRules }, true);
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
 *  2. 超过 limit 时按优先级排队：校准规则优先，然后手写 / 内置规范在前（来源可靠），自动蒸馏的在后；同级按权重从高到低，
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

/**
 * 把已启用的 taste 规范按「该先进头部的顺序」排队（全部返回，不截断）：
 * 校准规则最先，手写 / 内置在前，自动蒸馏在后；同级按权重从高到低，权重相同保持原列表顺序（新的在前）；
 * 同一维度先只排 perDimension 条，被跳过的统一排在后面，保证其他维度不被一个维度挤掉。
 *
 * selectHeaderTasteRules（按条数取前 limit 条）和 buildDirectHeader（按字符预算取前几条）共用这一个顺序，
 * 所以「谁更值得进头部」只有一个定义。
 */
export function rankTasteRulesForHeader(
  rules: TasteRule[],
  perDimension: number = TASTE_HEADER_PER_DIMENSION
): TasteRule[] {
  const tier = (r: TasteRule): number => (r.calibration ? -1 : r.source === 'ab_compare' ? 1 : 0);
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
function soulHeaderLines(snap: CognitionSnapshot): string[] {
  // 仅在提示中移除与递进式冲突的内置前缀，保留证据约束和自定义准则。
  const progressive = snap.tasteRules.some(r => r.enabled && r.calibration?.input.answers[0] === 1);
  const principles = snap.soul.principles.map(p => progressive && p === DEFAULT_SOUL_CHARTER.principles[0]
    ? p.replace('结论先行、依据随后：', '') : p);
  return [
    `## Agent Soul 宪章`,
    snap.soul.identity,
    `核心准则：${principles.map((p, i) => `${i + 1}) ${p}`).join(' ')}`,
    `硬性边界：${snap.soul.boundaries.join('；')}`,
  ];
}

/** 稳定提示头里一条 taste 规范的文字（完整头部与 Direct 头部共用） */
function tasteHeaderLine(r: TasteRule): string {
  return `- [${r.dimension}] ${r.rule}${r.antiPatterns.length > 0 ? `（禁用/避坑：${r.antiPatterns.slice(0, r.calibration ? 12 : 5).join('、')}）` : ''}`;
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
export function buildDirectHeader(maxChars: number): string {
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

  for (const line of soulHeaderLines(snap)) {
    if (!tryAdd(line)) return lines.join('\n');
  }

  const ranked = rankTasteRulesForHeader(snap.tasteRules.filter((r) => r.enabled));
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
  writingExamples: string;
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
  const activeTaste = snap.tasteRules.filter((r) => r.enabled);

  // 1. KV-Cache friendly stable header (Soul + compact Taste)
  const soulLines = soulHeaderLines(snap);
  const tasteLines =
    activeTaste.length > 0
      ? [
          TASTE_HEADER_TITLE,
          ...selectHeaderTasteRules(activeTaste).map(r => r.calibration
            ? '[writing] '+r.calibration.style_guide
            : tasteHeaderLine(r)),
        ]
      : [];

  // 样稿仅用于写作，单独返回，避免混入检索、工具参数和质检事实。
  const calibration = activeTaste.find(rule => rule.calibration)?.calibration;
  const writingExamples = calibration ? [
    '【写作风格示例】以下六段为虚构样稿，每段仅示范标明的写法。不要引用示例中的事实、数字、结论或标题。',
    ...calibration.anchors.map(anchor =>
      '示例 · ' + calibration.profile.dimensions[anchor.axis].name + ' · ' + anchor.label + '\n' + anchor.text
    ),
    '【示例结束】综合以上六项写法完成当前任务。事实和数字仅以当前任务的材料为准。',
  ].join('\n\n') : '';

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
              `${i + 1}. [${r.dimension}] ${r.calibration?.style_guide ?? r.rule}${r.antiPatterns.length > 0 ? `；检查并清除以下反模式：${r.antiPatterns.join('、')}` : ''}`
          ),
        ].join('\n')
      : '';

  return {
    stableHeader,
    writingExamples,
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
  loadSnapshotForWrite(); // 识别出来也存不进去时，不调用模型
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
  /** 新建或合并的规则；被跳过（重复或没有新偏好）时为 null */
  rule: TasteRule | null;
  /** 跳过原因：duplicate = 与已有规范重复；no_new_preference = 模型判断这次对比没有新的偏好 */
  skipped?: 'duplicate' | 'no_new_preference';
  /** skipped 为 duplicate 时，与之重复的已有规范 */
  duplicateOf?: TasteRule;
  feedback: TasteFeedbackRecord;
  usage?: TokenUsage;
}> {
  // 已启用的规范（含内置）：既交给模型「不要复述」，落库前也用它兜底去重
  const activeRules = loadSnapshotForWrite().tasteRules.filter((r) => r.enabled);
  const existingBlock =
    activeRules.length > 0
      ? `\n\n已有规范（不要复述或改写这些，只提炼本次对比里**新出现**的偏好；若本次对比没有新的偏好，rule 返回空字符串）：\n${activeRules
          .slice(0, 12)
          .map((r, i) => `${i + 1}. [${r.dimension}] ${r.rule.slice(0, 80)}`)
          .join('\n')}`
      : '';
  const sys = `你是 AgentPod 审美与品味提炼器（Taste Distiller）。
用户在 A/B 对比评测中选择了偏好的回答，请对比胜出方与落败方（并结合用户可选点评），提炼出 1 条具体、可检验的通用「品味规范（Taste Rule）」。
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

  const match = (resp.text || '').match(/\{[\s\S]*\}/);
  let dimension: TasteDimension = 'writing';
  let ruleText = '';
  let antiPatterns: string[] = [];

  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as {
        dimension?: string;
        rule?: string;
        antiPatterns?: unknown;
      };
      if (['writing', 'charts', 'html_ui', 'slides'].includes(String(parsed.dimension))) {
        dimension = parsed.dimension as TasteDimension;
      }
      if (typeof parsed.rule === 'string' && parsed.rule.trim()) {
        ruleText = parsed.rule.trim();
      }
      if (Array.isArray(parsed.antiPatterns)) {
        antiPatterns = parsed.antiPatterns.map(String).filter(Boolean);
      }
    } catch {
      // 无有效提炼结果时只保留反馈。
    }
  }

  // 模型返回期间可能已有其他请求写入。用最新快照去重，绝不通过 upsert 唤醒旧规则。
  const snap = loadSnapshotForWrite();
  const norm = normalizeEntityName(ruleText);
  const duplicateOf = !norm ? null : snap.tasteRules.find(r => normalizeEntityName(r.rule) === norm)
    ?? findSimilarTasteRule(ruleText, snap.tasteRules.filter(r => r.enabled || r.pending));
  const skipped = !norm ? 'no_new_preference' : duplicateOf ? 'duplicate' : undefined;
  const rule: TasteRule | null = skipped ? null : {
    id: `taste_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dimension,
    rule: ruleText,
    antiPatterns: antiPatterns.map(a => a.trim()).filter(Boolean).slice(0, 12),
    source: 'ab_compare',
    weight: 4,
    enabled: dimension !== 'writing',
    ...(dimension === 'writing' ? { pending: true } : {}),
    updatedAt: new Date().toISOString(),
  };
  if (rule) snap.tasteRules.unshift(rule);

  const feedback: TasteFeedbackRecord = {
    id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    winner: params.winner,
    winnerModel: params.winnerModel,
    loserModel: params.loserModel,
    promptSnippet: params.userPrompt.slice(0, 120),
    reason: params.reason?.trim() || undefined,
    distilledRuleId: rule?.id,
    distilledRuleText: rule?.rule,
    createdAt: new Date().toISOString(),
  };
  snap.feedbackHistory.unshift(feedback);
  snap.feedbackHistory = snap.feedbackHistory.slice(0, 40);
  saveSnapshot(snap, true);

  return { rule, ...(skipped ? { skipped } : {}), ...(duplicateOf ? { duplicateOf } : {}), feedback, usage: resp.usage };
}


/** 在完整规范后附加选中的示例，未校准或停用时保持原提示不变。 */
export function writingHeader(blocks: { stableHeader: string; writingExamples: string }): string {
  return [blocks.stableHeader, blocks.writingExamples].filter(Boolean).join('\n\n');
}
