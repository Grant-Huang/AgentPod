/**
 * 转写解析与切片（纯函数，不调用模型）。
 *
 * 目标：把一份长会议转写，确定性地切成适合模型上下文的若干片，同时保证
 *  1. 不丢、不重：所有片的 core 区间恰好铺满原文（便于核对与引文定位）；
 *  2. 尽量不在一句话中间切开：按"发言"为单位切，发言过长才退到按句子切；
 *  3. 相邻片带少量重叠（整发言为单位），避免跨片的事实被拦腰截断。
 */
import type { TranscriptChunk, TranscriptTurn } from '../../src/shared/meeting.ts';

/** 上传解析在超长文档末尾追加的截断标记（见 docParser.ts），预处理前要先剥掉并告警 */
const TRUNCATION_MARKER = /\n\n\.\.\.（(?:文档|内容)较长，已截断保留前 (\d+) 字符）$/;

export function stripTruncationMarker(text: string): { text: string; truncated: boolean } {
  const m = text.match(TRUNCATION_MARKER);
  if (!m) return { text, truncated: false };
  return { text: text.slice(0, m.index), truncated: true };
}

export const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;
// 说话人：1～16 个非空白、非冒号、非括号字符，且不以数字开头（避免把时间当人名）
export const NAME = String.raw`[^\s:：\d\[\]()（）【】][^\s:：\[\]()（）【】]{0,15}`;

// 转写软件常用的匿名说话人："发言人 1""说话人2""Speaker 3"（带空格和数字，上面的 NAME 容不下）
export const ANON_SPEAKER = String.raw`(?:发言人|说话人|讲话人|发言者|[Ss]peaker|SPEAKER)\s*[A-Za-z]?\d{1,3}`;
const ANON_SPEAKER_RE = new RegExp(`^${ANON_SPEAKER}$`);

/** 形如"张三 00:12:34"或"发言人 1 00:12:34"的标题行：发言内容在后续行 */
const HEADER_SPEAKER_TIME = new RegExp(
  String.raw`^\s*(${ANON_SPEAKER}|${NAME})\s+[\[(（【]?(${TIME})[\])）】]?\s*$`
);

/** 匿名说话人去掉内部空格（"发言人 1"→"发言人1"），具名说话人原样 */
function normalizeSpeaker(name: string): string {
  return ANON_SPEAKER_RE.test(name) ? name.replace(/\s+/g, '') : name;
}
/** 形如"[00:12:34] 张三：内容"或"00:12:34 张三"：时间在前 */
const TIME_FIRST = new RegExp(String.raw`^\s*[\[(（【]?(${TIME})[\])）】]?\s*[-–—]?\s*(?:(${NAME})\s*[:：]?)?\s*(.*)$`);
/** 形如"张三：内容"：说话人在前、同行内容 */
const INLINE_SPEAKER = new RegExp(String.raw`^\s*(${NAME})\s*[:：]\s*(.+)$`);

interface RawLine {
  start: number;
  end: number; // 不含换行
  text: string;
}

function splitLines(text: string): RawLine[] {
  const lines: RawLine[] = [];
  let pos = 0;
  for (const part of text.split('\n')) {
    lines.push({ start: pos, end: pos + part.length, text: part });
    pos += part.length + 1;
  }
  return lines;
}

interface Marker {
  line: number;
  speaker?: string;
  time?: string;
  /** 与标题同一行的发言内容 */
  inline: boolean;
}

/**
 * 找出"发言起点"行。"姓名：内容"这种写法容易和"结论：…""问题：…"混淆，
 * 所以只有同一个名字出现 ≥2 次、且名字总数 ≤20 时才认作说话人。
 */
function findMarkers(lines: RawLine[]): Marker[] {
  const strong: Marker[] = []; // 带时间戳的标题行，可信度高
  const inline: Marker[] = [];
  lines.forEach((l, i) => {
    if (!l.text.trim()) return;
    const h = l.text.match(HEADER_SPEAKER_TIME);
    if (h) {
      strong.push({ line: i, speaker: normalizeSpeaker(h[1]), time: h[2], inline: false });
      return;
    }
    const t = l.text.match(TIME_FIRST);
    if (t && /^\s*[\[(（【]?\d/.test(l.text)) {
      strong.push({ line: i, speaker: t[2] || undefined, time: t[1], inline: Boolean(t[3]?.trim()) });
      return;
    }
    const s = l.text.match(INLINE_SPEAKER);
    if (s) inline.push({ line: i, speaker: s[1], inline: true });
  });

  if (strong.length >= 3) return strong;

  const freq = new Map<string, number>();
  for (const m of inline) freq.set(m.speaker!, (freq.get(m.speaker!) || 0) + 1);
  const valid = [...freq.entries()].filter(([, n]) => n >= 2).map(([name]) => name);
  if (valid.length > 0 && valid.length <= 20) {
    const set = new Set(valid);
    const kept = inline.filter((m) => set.has(m.speaker!));
    if (kept.length >= 3) return kept;
  }
  return [];
}

/** 把过长的单个发言按句子切开，子发言继承说话人与时间，区间保持相接 */
function splitLongTurn(turn: TranscriptTurn, source: string, maxChars: number): TranscriptTurn[] {
  if (turn.end - turn.start <= maxChars) return [turn];
  const pieces: TranscriptTurn[] = [];
  let cursor = turn.start;
  while (cursor < turn.end) {
    let limit = Math.min(cursor + maxChars, turn.end);
    if (limit < turn.end) {
      // 优先在句末标点或换行处断开；窗口内找不到才硬切
      const windowText = source.slice(cursor, limit);
      const cut = Math.max(
        windowText.lastIndexOf('。'),
        windowText.lastIndexOf('！'),
        windowText.lastIndexOf('？'),
        windowText.lastIndexOf('\n'),
        windowText.lastIndexOf('.'),
      );
      if (cut > maxChars * 0.4) limit = cursor + cut + 1;
    }
    pieces.push({ ...turn, start: cursor, end: limit, text: source.slice(cursor, limit) });
    cursor = limit;
  }
  return pieces;
}

export interface ParsedTranscript {
  kind: 'structured' | 'paragraphs';
  turns: TranscriptTurn[];
  speakers: string[];
  hasTimestamps: boolean;
}

export function parseTranscript(source: string, maxTurnChars = 6000): ParsedTranscript {
  const lines = splitLines(source);
  const markers = findMarkers(lines);
  let turns: TranscriptTurn[] = [];

  if (markers.length > 0) {
    // 第一个标记之前的内容（会议标题、参会信息等）作为一个无说话人的开场段落
    const starts = markers.map((m) => lines[m.line].start);
    const bounds = [0, ...starts.filter((s) => s > 0), source.length];
    const metaByStart = new Map(markers.map((m) => [lines[m.line].start, m]));
    for (let i = 0; i < bounds.length - 1; i++) {
      const start = bounds[i];
      const end = bounds[i + 1];
      const m = metaByStart.get(start);
      turns.push({ index: 0, start, end, speaker: m?.speaker, time: m?.time, text: source.slice(start, end) });
    }
  } else {
    // 无结构文本：按空行分段；段落之间的空行归入前一段，保证首尾相接
    const re = /\n\s*\n/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      const end = m.index + m[0].length;
      turns.push({ index: 0, start: last, end, text: source.slice(last, end) });
      last = end;
    }
    if (last < source.length) turns.push({ index: 0, start: last, end: source.length, text: source.slice(last) });
  }

  turns = turns.flatMap((t) => splitLongTurn(t, source, maxTurnChars)).map((t, i) => ({ ...t, index: i }));
  const speakers = [...new Set(turns.map((t) => t.speaker).filter((s): s is string => Boolean(s)))];
  return {
    kind: markers.length > 0 ? 'structured' : 'paragraphs',
    turns,
    speakers,
    hasTimestamps: turns.some((t) => t.time),
  };
}

/**
 * 按字符预算把发言分组成切片。overlapChars>0 时，每片开头带上上一片末尾的若干完整发言作重叠。
 * 返回的切片只含 offset 与元信息；文本标注由调用方（preprocess）按词典完成。
 */
export function chunkTurns(
  turns: TranscriptTurn[],
  source: string,
  opts: { maxChunkChars: number; overlapChars: number }
): Array<Omit<TranscriptChunk, 'text' | 'annotationCount'>> {
  const { maxChunkChars, overlapChars } = opts;
  const groups: TranscriptTurn[][] = [];
  let cur: TranscriptTurn[] = [];
  let size = 0;
  for (const t of turns) {
    const len = t.end - t.start;
    if (cur.length > 0 && size + len > maxChunkChars) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(t);
    size += len;
  }
  if (cur.length > 0) groups.push(cur);

  return groups.map((group, gi) => {
    const coreStart = group[0].start;
    const coreEnd = group[group.length - 1].end;
    // 从上一组末尾向前取整发言作重叠，累计不超过 overlapChars
    let start = coreStart;
    if (gi > 0 && overlapChars > 0) {
      const prev = groups[gi - 1];
      let acc = 0;
      for (let k = prev.length - 1; k >= 0; k--) {
        const len = prev[k].end - prev[k].start;
        if (acc + len > overlapChars) break;
        acc += len;
        start = prev[k].start;
      }
    }
    const times = group.map((t) => t.time).filter((x): x is string => Boolean(x));
    const speakers = [...new Set(group.map((t) => t.speaker).filter((x): x is string => Boolean(x)))];
    return {
      id: `c${String(gi + 1).padStart(3, '0')}`,
      index: gi,
      start,
      end: coreEnd,
      coreStart,
      coreEnd,
      rawText: source.slice(start, coreEnd),
      chars: coreEnd - start,
      timeStart: times[0],
      timeEnd: times[times.length - 1],
      speakers,
    };
  });
}
