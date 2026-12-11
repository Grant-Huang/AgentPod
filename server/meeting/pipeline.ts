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
import type { ChunkExtraction, MeetingLens, TranscriptChunk } from '../../src/shared/meeting.ts';
import { getWorkspaceGovernancePrefs } from '../governance.ts';
import { extractChunk, runPool } from './extract.ts';
import { addPendingSuspects } from './glossary.ts';
import { buildFactBase, mergeItems } from './merge.ts';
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
  /** 单片最大字符数（默认 6000）。单次请求的 token 上限很紧时调小：Groq 会把输入加上请求的最大输出一起算进单次上限 */
  maxChunkChars?: number;
}): Promise<{ markdown: string }> {
  const { docs, prompt, settings, emit, signal, customerId } = params;
  const writeGlossaryDelta = params.writeGlossaryDelta !== false;
  const lens = params.lens ?? detectLens(prompt, getWorkspaceGovernancePrefs().meetingLens);

  const usageByTier = new Map<string, ModelTokenRecord>();
  const total: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const record = (endpoint: ModelEndpointConfig, tier: 'lightweight' | 'escalation', u?: TokenUsage) => {
    if (!u) return;
    total.promptTokens += u.promptTokens || 0;
    total.completionTokens += u.completionTokens || 0;
    total.totalTokens += u.totalTokens || 0;
    const key = `${endpoint.provider}:${endpoint.modelId}:${tier}`;
    const r =
      usageByTier.get(key) ||
      { provider: endpoint.provider, modelId: endpoint.modelId, tier, promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0 };
    r.promptTokens += u.promptTokens || 0;
    r.completionTokens += u.completionTokens || 0;
    r.totalTokens += u.totalTokens || 0;
    r.calls += 1;
    usageByTier.set(key, r);
  };

  let step = 0;
  const maxSteps = 4;
  const beginStep = (name: string, endpoint?: ModelEndpointConfig, phase: 'model' | 'synth' = 'model') => {
    step++;
    const traceId = `meeting_${step}_${Date.now()}`;
    emit({
      type: 'step',
      step,
      maxSteps,
      traceId,
      phase,
      modelId: endpoint?.modelId,
      status: `正在执行 会议纪要 · ${name}${endpoint ? `（${endpoint.modelId}）` : ''}`,
    });
    return { traceId, t0: Date.now() };
  };
  const endStep = (s: { traceId: string; t0: number }, detail: string, usage?: TokenUsage) =>
    emit({ type: 'step_done', traceId: s.traceId, detail, usage, durationMs: Date.now() - s.t0 });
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
    return finish('## 缺少会议转写\n\n当前会话没有载入文档。请先上传会议转写（.txt / .md / .docx / .pdf），再说"整理调研纪要"。');
  }

  // 1) 预处理（纯脚本，0 模型调用）
  const s1 = beginStep('预处理与词典标注（脚本）');
  const { manifest, chunks } = preprocessTranscript({
    text: doc.fullText,
    docId: doc.docId,
    fileName: doc.fileName,
    customerId,
    maxChunkChars: params.maxChunkChars,
  });
  endStep(
    s1,
    `切成 ${chunks.length} 片 · 说话人 ${manifest.structure.speakers.length} 位 · 词典标注 ${manifest.glossary.annotationCount} 处`
  );
  const qualityNotes = [...manifest.warnings];
  if (note) qualityNotes.unshift(note);
  if (chunks.length > MANY_CHUNKS) {
    qualityNotes.push(`转写较长（${chunks.length} 片），抽取调用较多，耗时与 Token 消耗会相应增加。`);
  }

  // 2) 分片抽取（轻量模型，并发）
  const s2 = beginStep(`分片事实与信号抽取（${chunks.length} 片）`, settings.lightweight);
  let finished = 0;
  const results = await runPool(
    chunks,
    Math.max(1, Math.min(6, Math.round(params.extractConcurrency ?? EXTRACT_CONCURRENCY))),
    async (chunk: TranscriptChunk) => {
      const r = await extractChunk({ chunk, endpoint: settings.lightweight, signal });
      record(settings.lightweight, 'lightweight', r.usage);
      finished++;
      return r.extraction;
    },
    signal
  );
  const extractions: ChunkExtraction[] = results;
  const failed = extractions.filter((e) => e.failed);
  if (failed.length) {
    qualityNotes.push(
      `${failed.length}/${chunks.length} 个片段抽取失败（${failed[0].failed}），这些片段的内容没有进入纪要：${failed.map((f) => f.chunkId).join('、')}。`
    );
  }
  const itemCount = extractions.reduce((n, e) => n + e.items.length, 0);
  endStep(s2, `完成 ${finished}/${chunks.length} 片 · 抽到 ${itemCount} 条${failed.length ? ` · 失败 ${failed.length} 片` : ''}`);

  if (itemCount === 0) {
    return finish(
      `## 没有抽取到有效内容\n\n${[...qualityNotes, '所有片段都没有抽取到可用条目，通常是模型输出格式不符或调用失败。请换一个更强的轻量模型后重试。'].map((n) => `- ${n}`).join('\n')}`
    );
  }

  // 3) 归并（强模型）+ 确定性校验
  const s3 = beginStep('全局归并与行动项校验', settings.escalation);
  const clusterable = extractions.flatMap((e) =>
    e.items.filter((i): i is Extract<typeof i, { kind: 'fact' | 'signal' }> => i.kind === 'fact' || i.kind === 'signal')
  );
  const merged = await mergeItems({ items: clusterable, endpoint: settings.escalation, signal });
  merged.usage.forEach((u) => record(settings.escalation, 'escalation', u));
  qualityNotes.push(...merged.warnings);
  const base = buildFactBase(extractions, merged.clusters, manifest.structure.speakers);
  if (!manifest.structure.speakers.length && base.actions.length) {
    qualityNotes.push('没有识别出说话人，所有行动项的负责人都是"待认领"。');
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
        qualityNotes.push(`有 ${r.added} 个存疑词/新术语已写入词典「待确认区」，请到设置里的「会议词典」确认后才会生效（待确认词不参与标注）。`);
        glossaryNote = ` · 词典待确认 +${r.added}`;
      }
    } catch (err) {
      qualityNotes.push(`存疑词写入词典失败（${err instanceof Error ? err.message.slice(0, 60) : '未知错误'}），不影响本次纪要。`);
    }
  }
  const q = base.quoteStats;
  endStep(
    s3,
    `${base.clusters.length} 个主题簇 · ${base.actions.length} 项行动 · 引文核对 ${q.verified}/${q.total}${q.demoted ? `（${q.demoted} 条"陈述"因引文对不上被降为推测）` : ''}${glossaryNote}`
  );

  // 4) 视角渲染（强模型）
  const s4 = beginStep(`视角渲染（${lens === 'both' ? '两个视角' : lens === 'presales' ? '售前/产品' : '交付/架构'}）`, settings.escalation, 'synth');
  const rendered = await renderMinutes({
    base,
    extractions,
    lens,
    endpoint: settings.escalation,
    meta: { fileName: doc.fileName, speakers: manifest.structure.speakers, hasTimestamps: manifest.structure.hasTimestamps },
    qualityNotes,
    signal,
  });
  rendered.usage.forEach((u) => record(settings.escalation, 'escalation', u));
  endStep(
    s4,
    `纪要完成 · 引用 ${rendered.citedIds.length} 个编号${rendered.unknownCitations.length ? ` · ${rendered.unknownCitations.length} 个编号不存在` : ''}`
  );

  return finish(rendered.markdown);
}
