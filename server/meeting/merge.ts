import { currentDagBudget, estimateDagInput } from '../exec/dagBudget.ts';
/**
 * M1 · Node 3 前半：全局归并（Reduce）。
 *
 * 分工原则——模型只负责"哪些条目讲的是同一件事"（给出簇标题、摘要、条目 id 列表），
 * 其余全部由代码确定性完成：
 *  - 模型引用的 id 必须真实存在，且每个条目最多入一个簇（先到先得）；非法 id 丢弃；
 *  - 模型漏掉的条目由代码补成单条簇（unmerged），保证"不丢信息"，也不允许模型凭空添加证据；
 *  - 簇强度（跨片段次数、已核对引文数）、依据/信号计数、时间范围，都由代码统计；
 *  - 行动项的负责人只能来自说话人或引文里点名的人，禁用词一律改成"待认领"，缺项标"未闭环"。
 */
import { invokeGatewayModel } from '../gateway.ts';
import { extractJsonObject } from '../judge.ts';
import type {
  ChunkExtraction,
  ExtractedAction,
  ExtractedFact,
  ExtractedSignal,
  FactCluster,
  MeetingFactBase,
  SignalType,
  ValidatedAction,
} from '../../src/shared/meeting.ts';
import type { ModelEndpointConfig, TokenUsage } from '../../src/shared/types.ts';
import { normalizeForMatch, withBatchReasoning, MEETING_RATE_LIMIT_WAIT_MS, MEETING_RATE_LIMIT_RETRIES } from './extract.ts';

type Clusterable = ExtractedFact | ExtractedSignal;

/** 单次归并最多处理的条目数，超出则分批（批内归并，批间只做同名簇合并） */
export const MERGE_BATCH_SIZE = 120;

/** 负责人禁用词：这些都不是"人"，模型写出来一律视为未指派 */
const BANNED_OWNERS =
  /^(相关人员|相关同事|相关部门|相关方|相关负责人|各位|大家|团队|我们|你们|他们|对方|客户|我方|甲方|乙方|待定|待确认|tbd|n\/a|无|未知|某人|负责人|项目组|双方)$/i;

export const MERGE_SYSTEM_PROMPT = `你是会议纪要的"归并器"。输入是若干条已抽取的事实与信号，每条形如：[id] (类型) 主题：内容。
任务：把讲的是同一件事（同一流程环节、同一痛点、同一系统/数据问题）的条目归到同一个簇。严格输出一个 JSON 对象，不要其他文字：
{ "clusters": [ { "title": "簇标题(≤16字)", "summary": "1～2 句话概括，只能使用簇内条目已有的信息", "itemIds": ["c001-f1", "c004-s2"] } ] }
规则：
1. itemIds 只能使用输入里出现过的 id，原样抄写；每个 id 最多出现在一个簇里。
2. summary 不得添加输入里没有的数字、人名、系统名；条目之间互相矛盾时，如实写出"存在不同说法"。
3. 拿不准是否同一件事就不要合并。不需要归并的条目可以不出现，系统会自动处理。`;

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 供归并模型阅读的条目行（不含引文，控制 Token） */
export function describeItemForMerge(item: Clusterable): string {
  const tag = item.kind === 'fact' ? (item.basis === 'stated' ? '陈述' : '推测') : `信号:${item.signal}`;
  return `[${item.id}] (${tag}) ${item.topic}：${item.content}`;
}

/**
 * 把模型给出的簇与真实条目核对并补全，生成最终的簇列表。纯函数，便于单测。
 * @param raw  模型输出（已解析的对象；null 表示解析失败，此时全部条目按单条簇处理）
 */
export function reconcileClusters(
  raw: { clusters?: unknown } | null,
  items: Clusterable[]
): FactCluster[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const used = new Set<string>();
  const drafts: Array<{ title: string; summary: string; ids: string[]; unmerged?: boolean }> = [];

  const list = raw && Array.isArray(raw.clusters) ? raw.clusters : [];
  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    const rec = c as Record<string, unknown>;
    const ids: string[] = [];
    for (const id of Array.isArray(rec.itemIds) ? rec.itemIds : []) {
      const k = String(id);
      if (byId.has(k) && !used.has(k)) {
        used.add(k);
        ids.push(k);
      }
    }
    if (ids.length === 0) continue;
    const first = byId.get(ids[0])!;
    drafts.push({
      title: str(rec.title, 40) || first.topic,
      summary: str(rec.summary, 400) || first.content,
      ids,
    });
  }
  // 模型漏掉的条目：补成单条簇，保证不丢
  for (const item of items) {
    if (used.has(item.id)) continue;
    drafts.push({ title: item.topic, summary: item.content, ids: [item.id], unmerged: true });
  }

  const clusters = drafts.map((d): Omit<FactCluster, 'id'> => {
    const members = d.ids.map((id) => byId.get(id)!);
    const basisCounts = { stated: 0, inferred: 0 };
    const signalCounts: Partial<Record<SignalType, number>> = {};
    let verified = 0;
    const times: string[] = [];
    for (const m of members) {
      if (m.verified) verified++;
      if (m.time) times.push(m.time);
      if (m.kind === 'fact') basisCounts[m.basis]++;
      else signalCounts[m.signal] = (signalCounts[m.signal] || 0) + 1;
    }
    const chunkCount = new Set(members.map((m) => m.chunkId)).size;
    return {
      title: d.title,
      summary: d.summary,
      itemIds: d.ids,
      chunkCount,
      basisCounts,
      signalCounts,
      timeStart: times[0],
      timeEnd: times[times.length - 1],
      // 强度 = 跨片段次数×2 + 引文已核对的条目数：重复提及、且有原文依据的主题排在前面
      strength: chunkCount * 2 + verified,
      unmerged: d.unmerged || undefined,
    };
  });
  clusters.sort((a, b) => b.strength - a.strength || b.itemIds.length - a.itemIds.length);
  return clusters.map((c, i) => ({ ...c, id: `F${i + 1}` }));
}

/** 合并分批结果里标题完全相同（规范化后）的簇，避免同一主题在批间重复出现 */
export function mergeSameTitleClusters(clusters: FactCluster[], items: Clusterable[]): FactCluster[] {
  const byTitle = new Map<string, { title: string; summary: string; ids: string[] }>();
  for (const c of clusters) {
    const key = normalizeForMatch(c.title);
    const hit = byTitle.get(key);
    if (hit) hit.ids.push(...c.itemIds);
    else byTitle.set(key, { title: c.title, summary: c.summary, ids: [...c.itemIds] });
  }
  return reconcileClusters(
    { clusters: [...byTitle.values()].map((v) => ({ title: v.title, summary: v.summary, itemIds: v.ids })) },
    items
  );
}

/** 长文已逐条精简，仅合并相同陈述，保留各片来源。 */
export function deduplicateItems(items: Clusterable[]) {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    const ids = groups.get(item.content) ?? [];
    ids.push(item.id);
    groups.set(item.content, ids);
  }
  return reconcileClusters({ clusters: [...groups.values()].map(itemIds => ({ itemIds })) }, items);
}

/** 调用模型归并；任何失败都退化为"每条自成一簇"，不让整份纪要作废 */
export async function mergeItems(params: {
  items: Clusterable[];
  endpoint: ModelEndpointConfig;
  signal?: AbortSignal;
}): Promise<{ clusters: FactCluster[]; usage: TokenUsage[]; warnings: string[] }> {
  const { items, endpoint, signal } = params;
  const usage: TokenUsage[] = [];
  const warnings: string[] = [];
  if (items.length === 0) return { clusters: [], usage, warnings };

  const batches: Clusterable[][] = [];
  for (let i = 0; i < items.length; i += MERGE_BATCH_SIZE) batches.push(items.slice(i, i + MERGE_BATCH_SIZE));

  const partial: FactCluster[] = [];
  for (const [bi, batch] of batches.entries()) {
    const messages = [{ role: 'user' as const, text: batch.map(describeItemForMerge).join('\n') }];
    const budget = currentDagBudget();
    if (budget && estimateDagInput(MERGE_SYSTEM_PROMPT + JSON.stringify(messages)) + 1000 > budget.available()) {
      warnings.push(`第 ${bi + 1} 批归并额度不足，按单条成簇，保留纪要生成额度。`);
      partial.push(...reconcileClusters(null, batch));
      continue;
    }
    let raw: { clusters?: unknown } | null = null;
    try {
      const resp = await invokeGatewayModel({
        endpoint: withBatchReasoning(endpoint, 'escalation'),
        tier: 'escalation',
        systemInstruction: MERGE_SYSTEM_PROMPT,
        messages,
        allowTools: false,
        jsonMode: true,
        maxOutputTokens: 4000,
        rateLimitMaxWaitMs: MEETING_RATE_LIMIT_WAIT_MS,
        rateLimitMaxRetries: MEETING_RATE_LIMIT_RETRIES,
        signal,
      });
      if (resp.usage) usage.push(resp.usage);
      raw = extractJsonObject(resp.text || '');
      if (!raw) warnings.push(`第 ${bi + 1} 批归并输出无法解析，该批条目未归并（每条单独成簇）。`);
    } catch (err) {
      if (signal?.aborted) throw err;
      warnings.push(`第 ${bi + 1} 批归并调用失败（${err instanceof Error ? err.message.slice(0, 80) : '未知错误'}），该批条目未归并。`);
    }
    partial.push(...reconcileClusters(raw, batch));
  }
  const clusters = batches.length > 1 ? mergeSameTitleClusters(partial, items) : partial;
  return { clusters, usage, warnings };
}

// ───────────────────────── 行动项校验 ─────────────────────────

/** 去掉标点空白后的行动项文本，用于判重 */
const actionKey = (s: string) => normalizeForMatch(s);

/**
 * 负责人判定：
 *  - 在已知说话人名单里，或在该行动项的原文引文里被原样点名 → 采用；
 *  - 禁用词、或以上都不满足 → "待认领"。绝不让模型凭空指派。
 */
export function resolveOwner(
  owner: string | undefined,
  quote: string,
  speakers: string[]
): { owner: string; assigned: boolean } {
  const o = (owner || '').trim();
  if (!o || BANNED_OWNERS.test(o)) return { owner: '待认领', assigned: false };
  const known = speakers.some((s) => {
    if (!s) return false;
    // 匿名标签（发言人1）必须精确相等：否则 "发言人1" 会误中 "发言人12"
    if (/^(发言人|说话人|讲话人|发言者|Speaker)\s*\d+$/i.test(s)) return s === o;
    return s === o || o.includes(s) || s.includes(o);
  });
  const inQuote = o.length >= 2 && normalizeForMatch(quote).includes(normalizeForMatch(o));
  return known || inQuote ? { owner: o, assigned: true } : { owner: '待认领', assigned: false };
}

export function validateActions(actions: ExtractedAction[], speakers: string[]): ValidatedAction[] {
  const out: ValidatedAction[] = [];
  for (const a of actions) {
    const key = actionKey(a.item);
    if (key.length < 2) continue;
    // 跨片段重复：相同或互相包含（较短者 ≥6 个字符）视为同一条，合并引用，补全缺失字段
    const dup = out.find((v) => {
      const k = actionKey(v.item);
      return k === key || (Math.min(k.length, key.length) >= 6 && (k.includes(key) || key.includes(k)));
    });
    const { owner, assigned } = resolveOwner(a.owner, a.quote, speakers);
    if (dup) {
      dup.refs.push(a.id);
      if (!dup.ownerAssigned && assigned) {
        dup.owner = owner;
        dup.ownerAssigned = true;
      }
      if (dup.deliverable === '待确认' && a.deliverable) dup.deliverable = a.deliverable;
      if (dup.dependency === '待确认' && a.dependency) dup.dependency = a.dependency;
      if (dup.due === '待确认' && a.due) dup.due = a.due;
      continue;
    }
    out.push({
      id: '',
      item: a.item,
      owner,
      ownerAssigned: assigned,
      deliverable: a.deliverable || '待确认',
      dependency: a.dependency || '待确认',
      due: a.due || '待确认',
      refs: [a.id],
      missing: [],
    });
  }
  return out.map((v, i) => {
    const missing: ValidatedAction['missing'] = [];
    if (!v.ownerAssigned) missing.push('owner');
    if (v.deliverable === '待确认') missing.push('deliverable');
    if (v.dependency === '待确认') missing.push('dependency');
    if (v.due === '待确认') missing.push('due');
    return { ...v, id: `A${i + 1}`, missing };
  });
}

/** 把所有片段的抽取结果汇总成事实底库（簇由 clusters 参数传入） */
export function buildFactBase(
  extractions: ChunkExtraction[],
  clusters: FactCluster[],
  speakers: string[]
): MeetingFactBase {
  const all = extractions.flatMap((e) => e.items);
  const facts = all.filter((i): i is ExtractedFact => i.kind === 'fact');
  const actions = validateActions(
    all.filter((i): i is ExtractedAction => i.kind === 'action'),
    speakers
  );

  const disagreements = all
    .filter((i) => i.kind === 'disagreement')
    .map((d, i) => ({
      id: `D${i + 1}`,
      topic: (d as { topic: string }).topic,
      positions: (d as { positions: string }).positions,
      refs: [d.id],
    }));

  const suspectMap = new Map<string, MeetingFactBase['suspects'][number]>();
  for (const s of extractions.flatMap((e) => e.suspects)) {
    const k = normalizeForMatch(s.term);
    const hit = suspectMap.get(k);
    if (hit) hit.count++;
    else suspectMap.set(k, { term: s.term, reason: s.reason, context: s.context, count: 1 });
  }

  const withQuote = all.filter((i) => i.quote);
  return {
    clusters,
    actions,
    disagreements,
    suspects: [...suspectMap.values()].sort((a, b) => b.count - a.count),
    quoteStats: {
      total: withQuote.length,
      verified: withQuote.filter((i) => i.verified).length,
      demoted: facts.filter((f) => f.demoted).length,
    },
  };
}
