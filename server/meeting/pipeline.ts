import { overstates } from '../exec/semanticEvidence.ts';
import { stateEvidence, reconcileAction } from '../stateReview.ts';
import { currentDagBudget } from '../exec/dagBudget.ts';
import { nativeRuntime } from '../thinking.ts';
import { sumUsage } from '../../src/shared/tokenUsage.ts';
/**
 * 会议纪要流水线（M1）：预处理 → 分片抽取 → 归并 → 视角渲染。
 *
 * 模型分配：抽取用轻量模型（并发 3），归并与渲染用强模型。
 * 取消信号一路透传；单个片段抽取失败只记录，不让整份纪要作废。
 * 事件协议与 DAG 引擎一致（step / step_done / text_delta / suggestions / done），前端无需改动。
 */
import type {
  GatewaySettings,
  ModelEndpointConfig,
  ModelTokenRecord,
  StreamEvent,
  TokenUsage,
  UploadedDocumentContext,
} from '../../src/shared/types.ts';
import type { ChunkExtraction, MeetingLens } from '../../src/shared/meeting.ts';
import { getWorkspaceGovernancePrefs } from '../governance.ts';
import { extractBatch } from './batch.ts';
import { meetingExtractChunkLimit, MEETING_EXTRACT_POLICY } from './extract.ts';
import { addPendingSuspects, getEffectiveEntries } from './glossary.ts';
import { currentSharedRunId, sharedMemo, stableKey } from '../sharedResults.ts';
import { buildFactBase, mergeItems, deduplicateItems } from './merge.ts';
import { preprocessTranscript } from './preprocess.ts';
import { detectLens, renderMinutes } from './render.ts';

/** 抽取阶段的并发数：兼顾速度与常见云端模型的限流 */
export const EXTRACT_CONCURRENCY = 3;

/** 超过这个片段数就提示耗时较长（每片一次抽取调用） */
const MANY_CHUNKS = 20;

function streamText(text: string, emit: (ev: StreamEvent) => void) {
  const size = 24;
  for (let i = 0; i < text.length; i += size) emit({ type: 'text_delta', delta: text.slice(i, i + size) });
}

/** 多份文档时取最长的一份作为转写，其余忽略并提示 */
export function pickTranscriptDoc(docs: UploadedDocumentContext[]): {
  doc?: UploadedDocumentContext;
  note?: string;
} {
  if (docs.length === 0) return {};
  const sorted = [...docs].sort((a, b) => b.charCount - a.charCount);
  return {
    doc: sorted[0],
    note: docs.length > 1 ? `当前会话载入了 ${docs.length} 份文档，已选用最长的《${sorted[0].fileName}》作为会议转写，其余忽略。` : undefined,
  };
}

export async function runMeetingMinutes(params: {
  docs: UploadedDocumentContext[];
  prompt: string;
  settings: GatewaySettings;
  emit: (ev: StreamEvent) => void;
  signal?: AbortSignal;
  /** 显式指定视角；缺省时按提问识别，再回落到工作区偏好 */
  lens?: MeetingLens;
  customerId?: string;
  /** 把存疑词写入词典"待确认区"（默认开启；待确认条目不参与预处理，写入无副作用于后续任务） */
  writeGlossaryDelta?: boolean;
  /** 抽取并发（默认 3）。按分钟计的 TPM 限额很紧时（如 8000）调成 1，避免多片同时撞限流互相拖慢 */
  extractConcurrency?: number;
  /** 可进一步调低单片字符预算（包含原文重叠），默认由抽取档位的思考策略决定。 */
  maxChunkChars?: number;
}): Promise<{ markdown: string }> {
  const { docs, prompt, settings, emit, signal, customerId } = params;
  const writeGlossaryDelta = params.writeGlossaryDelta !== false;
  const lens = params.lens ?? detectLens(prompt, getWorkspaceGovernancePrefs().meetingLens);

  const usageByTier = new Map<string, ModelTokenRecord>();
  const total: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const record = (endpoint: ModelEndpointConfig, tier: 'lightweight' | 'escalation', u?: TokenUsage) => {
    if (!u) return;
    Object.assign(total, sumUsage(total, u));
    const key = `${endpoint.provider}:${endpoint.modelId}:${tier}`;
    const r =
      usageByTier.get(key) ||
      { provider: endpoint.provider, modelId: endpoint.modelId, tier, promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 };
    Object.assign(r, sumUsage(r, u));
    r.calls += 1;
    usageByTier.set(key, r);
  };

  let step = 0;
  // 对照运行多一个“共用事实库”的步骤
  const maxSteps = currentSharedRunId() ? 5 : 4;
  const beginStep = (name: string, endpoint?: ModelEndpointConfig, phase: 'model' | 'synth' = 'model',
    tier: 'lightweight' | 'escalation' = 'escalation') => {
    step++;
    const traceId = `meeting_${step}_${Date.now()}`;
    emit({
      type: 'step',
      step,
      maxSteps,
      traceId,
      phase,
      modelId: endpoint?.modelId,
      runtime: endpoint && nativeRuntime(endpoint, tier),
      status: `正在执行 会议纪要 · ${name}${endpoint ? `（${endpoint.modelId}）` : ''}`,
    });
    return { traceId, t0: Date.now() };
  };
  const endStep = (
    s: { traceId: string; t0: number },
    detail: string,
    usage?: TokenUsage,
    attempts?: Extract<StreamEvent, { type: 'step_done' }>['attempts'],
  ) => emit({ type: 'step_done', traceId: s.traceId, detail, usage, attempts, durationMs: Date.now() - s.t0 });
  const finish = (markdown: string) => {
    streamText(markdown, emit);
    emit({
      type: 'suggestions',
      items: ['只看售前/产品视角重新生成一版', '只看交付/架构视角重新生成一版', '把待确认的存疑词整理出来，方便我确认后加入词典'],
    });
    emit({
      type: 'done',
      totalSteps: step,
      sqlExecutions: 0,
      escalated: true,
      activeProvider: settings.escalation.provider,
      activeModel: settings.escalation.modelId,
      usage: total.totalTokens > 0 ? total : undefined,
      usageBreakdown: [...usageByTier.values()],
    });
    return { markdown };
  };

  // —— 没有可用转写：如实告知，不让后面的模型凭空写 ——
  const { doc, note } = pickTranscriptDoc(docs);
  if (!doc) {
    return finish('## 缺少会议转写\n\n当前会话没有载入文档。请先上传会议转写（.txt / .md / .docx / .pdf / .json），再说"整理调研纪要"。');
  }

  // 1) 预处理（纯脚本，0 模型调用）
  const s1 = beginStep('预处理与词典标注（脚本）');
  const budget = currentDagBudget();
  const concurrency = Math.max(1, Math.min(6, Math.round(params.extractConcurrency ?? EXTRACT_CONCURRENCY)));
  // Long transcripts use selective extraction to cut repeated instructions and overlap.
  const compact = !!budget && doc.fullText.length > 12000;
  const chunkLimit = Math.max(750, Math.floor(Math.min(
    params.maxChunkChars ?? Infinity, compact ? 4800 : meetingExtractChunkLimit(settings.lightweight),
  )));
  const overlapChars = Math.floor(chunkLimit / (compact ? 25 : 10));
  const { manifest, chunks } = preprocessTranscript({
    text: doc.fullText,
    docId: doc.docId,
    fileName: doc.fileName,
    customerId,
    maxChunkChars: chunkLimit - overlapChars,
    overlapChars,
  });
  endStep(
    s1,
    `切成 ${chunks.length} 片（含重叠每片最多 ${chunkLimit} 字符） · 说话人 ${manifest.structure.speakers.length} 位 · 词典标注 ${manifest.glossary.annotationCount} 处`
  );
  budget?.planBatch(chunks.length, concurrency);
  // Allow time for a long reasoning pass even when larger chunks reduce the wave count.
  if (compact) budget?.planBatch(settings.escalation.provider === 'zhipu' ? 5 : 2, 1);
  const qualityNotes = [...manifest.warnings];
  if (note) qualityNotes.unshift(note);
  if (chunks.length > MANY_CHUNKS) {
    qualityNotes.push(`转写较长（${chunks.length} 片），抽取调用较多，耗时与 Token 消耗会相应增加。`);
  }

  // 2～3) 分片抽取 + 全局归并 + 确定性校验。
  // 这一整段耗时最长（十几次模型调用），且随机性最大。A/B 对照里两侧只差"提示词/视角"时，
  // 如果各跑一遍，两侧的事实库本身就不同，变量被污染，还会翻倍成本、互相撞限流。
  // 所以对照时通过 sharedMemo 只执行一次，另一侧复用；非对照运行行为与之前完全一致。
  interface FactStage {
    extractions: ChunkExtraction[];
    base: ReturnType<typeof buildFactBase>;
    notes: string[];
    s2Detail: string;
    s3Detail: string;
  }
  const runFactStage = async (): Promise<FactStage> => {
    const notes: string[] = [];
    // 2) 分片抽取（轻量模型，并发）
    const extractEndpoint = settings[MEETING_EXTRACT_POLICY.tier];
    const s2 = beginStep(`分片事实与信号抽取（${chunks.length} 片）`, extractEndpoint,
      'model', MEETING_EXTRACT_POLICY.tier);
    const results = await extractBatch(chunks, extractEndpoint, concurrency, compact, signal);
    if (compact) notes.push('长文按议题精简抽取，仅收录解析完整的条目。');
    const extractions = results.map(({ extraction }) => extraction);
    const extractionUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const attempts = results.flatMap((result) => result.attempts.map(({ usage, ...attempt }) => {
      record(extractEndpoint, MEETING_EXTRACT_POLICY.tier, usage);
      if (usage) {
        Object.assign(extractionUsage, sumUsage(extractionUsage, usage));
      }
      return attempt;
    }));
    const failed = extractions.filter(e => e.failed || (compact && !e.items.length));
    const coverage = (chunks.length - failed.length) / Math.max(1, chunks.length);
    const clipped = results.filter(r => r.extraction.items.length && r.clipped);
    if (clipped.length) notes.push('部分输出截断，仅收录解析完整的条目：' + clipped.map(r => r.extraction.chunkId).join('、'));
    if (failed.length) {
      notes.push(
        `${failed.length}/${chunks.length} 个片段抽取失败（${failed[0].failed || '无有效条目'}），这些片段的内容没有进入纪要：${failed.map((f) => f.chunkId).join('、')}。`
      );
    }
    const itemCount = extractions.reduce((n, e) => n + e.items.length, 0);
    const s2Detail = `有效覆盖 ${chunks.length - failed.length}/${chunks.length} 片 · 抽到 ${itemCount} 条${failed.length ? ` · 失败 ${failed.length} 片` : ''}`;
    const diagnostics = attempts.map((attempt) =>
      [attempt.chunkId, attempt.finishReason && `finish_reason=${attempt.finishReason}`,
        attempt.completionTokens !== undefined && `输出 ${attempt.completionTokens}`,
        attempt.reasoningTokens !== undefined && `思考 ${attempt.reasoningTokens}`].filter(Boolean).join(' ')
    ).join('；');
    endStep(s2, diagnostics ? `${s2Detail} · ${diagnostics}` : s2Detail,
      extractionUsage.totalTokens > 0 ? extractionUsage : undefined, attempts);
    if (!itemCount || (compact && coverage < 0.95)) {
      throw new Error(`会议纪要抽取不足：${s2Detail}。` + notes.join(' '));
    }

    // 3) 归并（强模型）+ 确定性校验
    const s3 = compact ? beginStep('逐项去重与行动项校验（脚本）') : beginStep('全局归并与行动项校验', settings.escalation);
    const clusterable = extractions.flatMap((e) =>
      e.items.filter((i): i is Extract<typeof i, { kind: 'fact' | 'signal' }> => i.kind === 'fact' || i.kind === 'signal')
    );
    for (const item of clusterable) {
      if (item.kind === 'fact' && item.verified && overstates(item.content,item.quote)) {
        item.content = item.quote;
      }
    }
    if (budget) budget.keep = compact ? 20000 : 12000;
    // Avoid a second lossy compression of already condensed decisions.
    const merged = compact ? {
      clusters: deduplicateItems(clusterable),
      usage: [], warnings: [],
    } : await mergeItems({ items: clusterable, endpoint: settings.escalation, signal });
    merged.usage.forEach((u) => record(settings.escalation, 'escalation', u));
    notes.push(...merged.warnings);
    for (const cluster of merged.clusters) {
      const cited = clusterable.filter(item => item.verified && cluster.itemIds.includes(item.id));
      if (cited.length === 1 && overstates(cluster.summary,cited[0].quote)) cluster.summary = cited[0].quote;
    }
    const base = buildFactBase(extractions, merged.clusters, manifest.structure.speakers);
    const ledger = stateEvidence(chunks.map(c => ({ id: c.id, text: c.rawText })));
    for (const action of base.actions) {
      const from = extractions.findIndex(e => e.items.some(i => action.refs.includes(i.id)));
      action.review = reconcileAction(action.item, ledger, from, action.ownerAssigned ? action.owner : undefined);
    }
    if (!manifest.structure.speakers.length && base.actions.some(a => !a.ownerAssigned)) {
      notes.push('没有识别出说话人，未明确点名的行动项负责人为"待认领"。');
    }
    // 存疑词 → 词典待确认区（尽力而为：写盘失败只提示，不影响纪要）
    let glossaryNote = '';
    if (writeGlossaryDelta && base.suspects.length > 0) {
      try {
        const r = addPendingSuspects({
          suspects: base.suspects.map((x) => ({ term: x.term, reason: x.reason, context: x.context })),
          meeting: doc.fileName,
          customerId,
        });
        if (r.added > 0) {
          notes.push(`有 ${r.added} 个存疑词/新术语已写入词典「待确认区」，请到设置里的「会议词典」确认后才会生效（待确认词不参与标注）。`);
          glossaryNote = ` · 词典待确认 +${r.added}`;
        }
      } catch (err) {
        notes.push(`存疑词写入词典失败（${err instanceof Error ? err.message.slice(0, 60) : '未知错误'}），不影响本次纪要。`);
      }
    }
    const q = base.quoteStats;
    const s3Detail = `${base.clusters.length} 个主题簇 · ${base.actions.length} 项行动 · 引文核对 ${q.verified}/${q.total}${q.demoted ? `（${q.demoted} 条"陈述"因引文对不上被降为推测）` : ''}${glossaryNote}`;
    endStep(s3, s3Detail, merged.usage.reduce<TokenUsage | undefined>(sumUsage, undefined));
    return { extractions, base, notes, s2Detail, s3Detail };
  };

  // 对照运行里：键 = 输入文本 + 词典 + 两档模型 + 切片大小，任何一项不同都不共用
  let stage: FactStage;
  if (currentSharedRunId()) {
    const waitStep = beginStep('事实抽取与归并（检查 A/B 复用条件）');
    let computedHere = false;
    const shared = await sharedMemo(
      'meeting-fact-stage',
      stableKey({
        text: doc.fullText,
        customerId: customerId ?? null,
        glossary: getEffectiveEntries(customerId)
          .filter((e) => e.status === 'confirmed')
          .map((e) => [e.term, e.aliases, e.kind]),
        light: [settings.lightweight.provider, settings.lightweight.modelId, settings.lightweight.thinking ?? 'default'],
        strong: [settings.escalation.provider, settings.escalation.modelId, settings.escalation.thinking ?? 'default'],
        chunkLimit, compact, available: budget?.available(),
      }),
      async () => {
        computedHere = true;
        endStep(waitStep, '本侧执行抽取与归并，未命中共享结果（模型、思考或分片配置不同会独立执行）');
        return runFactStage();
      }
    );
    stage = shared.value;
    if (!computedHere) {
      endStep(
        waitStep,
        `复用对照另一侧的事实库：${stage.s2Detail}${stage.s3Detail ? `；${stage.s3Detail}` : ''}（本侧 0 Token，耗时不代表真实成本）`
      );
    }
  } else {
    stage = await runFactStage();
  }
  const { extractions } = stage;
  qualityNotes.push(...stage.notes);
  const base = stage.base;

  // 4) 视角渲染（强模型）
  const s4 = beginStep(`视角渲染（${lens === 'both' ? '两个视角' : lens === 'presales' ? '售前/产品' : '交付/架构'}）`, settings.escalation, 'synth');
  if (budget) budget.keep = 0;
  const rendered = await renderMinutes({
    base,
    extractions,
    lens,
    endpoint: settings.escalation,
    meta: { fileName: doc.fileName, speakers: manifest.structure.speakers, hasTimestamps: manifest.structure.hasTimestamps },
    qualityNotes,
    compact,
    signal,
  });
  rendered.usage.forEach((u) => record(settings.escalation, 'escalation', u));
  endStep(
    s4,
    `${rendered.fallback ? '已降级为事实摘要' : '纪要完成'} · 引用 ${rendered.citedIds.length} 个编号${rendered.unknownCitations.length ? ` · ${rendered.unknownCitations.length} 个编号不存在` : ''}`,
    rendered.usage.reduce<TokenUsage | undefined>(sumUsage, undefined)
  );

  return finish(rendered.markdown);
}
