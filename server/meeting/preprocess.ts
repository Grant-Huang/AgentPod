/**
 * 会议转写预处理（M0，纯代码，0 个 LLM token）：
 * 剥截断标记 → 解析发言 → 切片（带重叠）→ 按已确认词典标注 → 生成清单（manifest）。
 * M1 的"分片抽取"直接消费这里的 chunks；清单里的 warnings 要原样展示给用户。
 */
import type {
  GlossaryEntry,
  GlossaryHit,
  MeetingManifest,
  TranscriptChunk,
} from '../../src/shared/meeting.ts';
import { annotateText, getEffectiveEntries, hasAnnotationChars } from './glossary.ts';
import { normalizeTranscriptSource } from './normalize.ts';
import { chunkTurns, parseTranscript, stripTruncationMarker } from './transcript.ts';

export const DEFAULT_MAX_CHUNK_CHARS = 6000;
export const DEFAULT_OVERLAP_CHARS = 400;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export interface PreprocessResult {
  manifest: MeetingManifest;
  chunks: TranscriptChunk[];
}

/** 剥掉上传解析生成的"### 第 N 页"标题行（只认这一种精确形式，不碰正文里的其它井号） */
export function stripPageHeadings(text: string): string {
  return text.replace(/^### 第 \d+ 页[ \t]*\n?/gm, '');
}

export function preprocessTranscript(params: {
  text: string;
  docId?: string;
  fileName?: string;
  customerId?: string;
  maxChunkChars?: number;
  overlapChars?: number;
  /** 测试或调用方可直接传入词典；缺省读取已确认的全局 + 客户词表 */
  glossaryEntries?: GlossaryEntry[];
}): PreprocessResult {
  const warnings: string[] = [];

  const { text: unpaged, truncated } = stripTruncationMarker(params.text);
  // PDF 上传会按页加"### 第 N 页"标题。转写的页码没有业务含义，还会把跨页的发言劈成两段，先剥掉
  const noPages = stripPageHeadings(unpaged);
  if (truncated) {
    warnings.push('这份转写在上传解析时已被截断（超过 8 万字上限），尾部内容已丢失，纪要不会覆盖被截掉的部分。');
  }
  // 按上传格式把常见的转写排版（JSON 发言列表、Markdown 加粗说话人、DOCX 表格式转写等）统一成解析器认得的写法。
  // 规范化后的文本就是后面切片、抽取、引文核对用的"原文"，所以只在这里做一次
  const normalized = normalizeTranscriptSource(noPages, { fileName: params.fileName });
  const source = normalized.text;
  warnings.push(...normalized.notes);
  if (!source.trim()) throw new Error('转写内容为空，无法预处理。');

  const maxChunkChars = clamp(Math.round(params.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS), 1000, 20000);
  const overlapChars = clamp(Math.round(params.overlapChars ?? DEFAULT_OVERLAP_CHARS), 0, Math.floor(maxChunkChars / 4));

  const parsed = parseTranscript(source, maxChunkChars);
  if (parsed.kind === 'paragraphs') {
    warnings.push('没有识别出说话人或时间戳，按段落切分。"客户原话 / 我方推测"和行动项负责人将缺少依据，建议补充参会名单。');
  } else if (!parsed.hasTimestamps) {
    warnings.push('识别到说话人但没有时间戳，纪要里的出处只能用片段编号和字符位置定位。');
  }

  const rawChunks = chunkTurns(parsed.turns, source, { maxChunkChars, overlapChars });

  // 词典：只用已确认条目。原文里若已含标注用的括号字符，标注后无法精确还原，所以整体跳过标注
  const entries = params.glossaryEntries ?? getEffectiveEntries(params.customerId);
  const usable = entries.filter((e) => e.status === 'confirmed');
  const skipAnnotate = hasAnnotationChars(source);
  if (skipAnnotate && usable.length > 0) {
    warnings.push('原文含有 ⟦ ⟧ 字符，与词典标注符号冲突，本次未做词典标注。');
  }

  // 全文统计只对整份原文做一次（切片重叠区会被两片同时包含，按片累加会重复计数）
  const whole =
    skipAnnotate || usable.length === 0
      ? { count: 0, hits: [] as GlossaryHit[] }
      : annotateText(source, usable);
  const chunks: TranscriptChunk[] = rawChunks.map((c) => {
    if (skipAnnotate || usable.length === 0) return { ...c, text: c.rawText, annotationCount: 0 };
    const ann = annotateText(c.rawText, usable);
    return { ...c, text: ann.text, annotationCount: ann.count };
  });

  const manifest: MeetingManifest = {
    source: { docId: params.docId, fileName: params.fileName, totalChars: source.length },
    truncatedAtSource: truncated,
    structure: {
      kind: parsed.kind,
      turnCount: parsed.turns.length,
      speakers: parsed.speakers,
      hasTimestamps: parsed.hasTimestamps,
    },
    params: { maxChunkChars, overlapChars, customerId: params.customerId },
    chunkCount: chunks.length,
    chunks: chunks.map(({ text: _t, rawText: _r, ...meta }) => meta),
    glossary: {
      entriesUsed: skipAnnotate ? 0 : usable.length,
      annotationCount: whole.count,
      hits: [...whole.hits].sort((a, b) => b.count - a.count),
    },
    warnings,
  };
  return { manifest, chunks };
}
