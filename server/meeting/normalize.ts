/**
 * 转写文本规范化（纯函数，不调用模型）：把各种上传格式里"常见的转写排版"，
 * 统一成 transcript.ts 能识别的几种标准写法，再交给切片。
 *
 * 为什么需要：上传解析（docParser）是给"文档问答"设计的，它保留的是文档结构，不是转写结构：
 *  - JSON 被缩进成多行，`"speaker": "张三"` 这样的键值行会被当成"说话人：内容"，
 *    结果说话人变成 `"speaker"`、`"text"`，而且没有任何告警；
 *  - Markdown 的 **张三**、- 张三（00:01）：… 带着标记符号，认不出说话人，或把星号当成名字的一部分；
 *  - DOCX 的"时间 | 说话人 | 内容"三列表格，被拆成每个单元格一段，说话人丢进了正文。
 *
 * 约束（与上游约定）：
 *  1. 只做"转写排版"的规范化，不改任何发言内容；认不出的写法原样保留，由预处理照常告警；
 *  2. 规范化后的文本就是后续一切（切片、抽取、引文核对）的"原文"，所以必须只做一次、放在切片之前；
 *  3. 每做一次有实质影响的转换，都在 notes 里如实说明，预处理会把它写进清单的 warnings 展示给用户。
 */
import path from 'node:path';
import { ANON_SPEAKER, NAME, TIME } from './transcript.ts';

export interface NormalizeResult {
  text: string;
  /** 需要原样展示给用户的说明（做了什么转换、依据什么字段、哪里不确定） */
  notes: string[];
}

const NAME_FULL = new RegExp(`^(?:${ANON_SPEAKER}|${NAME})$`);
const TIME_ONLY_LINE = new RegExp(String.raw`^\s*[\[(（【]?\s*(${TIME})\s*[\])）】]?\s*$`);

/** 说话人名里不允许的字符（与 transcript.ts 的 NAME 保持一致）统一替换成下划线 */
function sanitizeSpeaker(raw: string): string {
  const s = raw.trim().replace(/[\s:：[\]()（）【】]+/g, '_').replace(/^_+|_+$/g, '');
  return s.slice(0, 16);
}

/** 秒数 → HH:MM:SS */
function formatClock(totalSeconds: number): string {
  const t = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':');
}

// ───────────────────────────── JSON ─────────────────────────────

const norm = (k: string) => k.toLowerCase().replace(/[_\-\s]/g, '');
// 字段名按"归一化后相等"匹配（大小写、下划线、连字符不敏感），顺序即优先级
const TEXT_KEYS = ['text', 'content', 'transcript', 'sentence', 'utterance', 'message', 'msg', 'speech', 'onebest', 'dialogue'].map(norm);
const SPEAKER_KEYS = [
  'speaker', 'speakername', 'spk', 'spkname', 'name', 'role', 'user', 'username', 'nickname',
  'author', 'who', 'speakerid', 'talker', 'participant',
].map(norm);
const TIME_KEYS = [
  'starttime', 'start', 'begintime', 'begin', 'bg', 'timestamp', 'time', 'startms', 'beginms', 'offset', 'from', 'ts', 'startsec',
].map(norm);
/** 单位明确为毫秒的字段名 */
const MS_KEYS = new Set(['startms', 'beginms', 'bg'].map(norm));

type Json = unknown;
const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

function pickKey(obj: Record<string, Json>, keys: string[]): { key: string; value: Json } | undefined {
  const byNorm = new Map(Object.keys(obj).map((k) => [norm(k), k]));
  for (const want of keys) {
    const real = byNorm.get(want);
    if (real !== undefined && obj[real] !== null && obj[real] !== undefined && obj[real] !== '') {
      return { key: real, value: obj[real] };
    }
  }
  return undefined;
}

/** 取一段发言的文本：直接的文本字段 → 文本字段是数组 → 其它数组字段里的句子（讯飞式 paragraphs→sentences） */
function segmentText(obj: Json, depth = 0): string {
  if (typeof obj === 'string') return obj.trim();
  if (Array.isArray(obj)) {
    return obj.map((x) => segmentText(x, depth + 1)).filter(Boolean).join(' ');
  }
  if (!isObj(obj) || depth > 3) return '';
  const direct = pickKey(obj, TEXT_KEYS);
  if (direct) {
    const t = segmentText(direct.value, depth + 1);
    if (t) return t;
  }
  // 没有直接的文本字段：把子数组里的句子拼起来
  const parts: string[] = [];
  for (const v of Object.values(obj)) {
    if (Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) || typeof x === 'string')) {
      const t = segmentText(v, depth + 1);
      if (t) parts.push(t);
    }
  }
  return parts.join(' ');
}

/** 把 JSON 里所有数组（任意深度）收集起来，找最像"发言列表"的那个 */
function collectArrays(v: Json, out: Json[][], depth = 0) {
  if (depth > 6) return;
  if (Array.isArray(v)) {
    out.push(v);
    for (const x of v) collectArrays(x, out, depth + 1);
  } else if (isObj(v)) {
    for (const x of Object.values(v)) collectArrays(x, out, depth + 1);
  }
}

interface JsonSegment {
  speaker?: string;
  timeRaw?: Json;
  timeKey?: string;
  text: string;
}

function findSegments(root: Json): JsonSegment[] | undefined {
  const arrays: Json[][] = [];
  collectArrays(root, arrays);
  let best: { segs: JsonSegment[]; chars: number } | undefined;
  for (const arr of arrays) {
    if (arr.length === 0 || !arr.every((x) => isObj(x))) continue;
    const segs: JsonSegment[] = [];
    for (const item of arr as Record<string, Json>[]) {
      const text = segmentText(item);
      if (!text) continue;
      const sp = pickKey(item, SPEAKER_KEYS);
      let speaker: string | undefined;
      if (sp) {
        if (typeof sp.value === 'string') speaker = sp.value;
        else if (typeof sp.value === 'number') speaker = `发言人${sp.value}`;
        else if (isObj(sp.value)) {
          const inner = pickKey(sp.value, SPEAKER_KEYS);
          if (inner && typeof inner.value === 'string') speaker = inner.value;
        }
      }
      const tm = pickKey(item, TIME_KEYS);
      segs.push({ speaker, timeRaw: tm?.value, timeKey: tm?.key, text });
    }
    // 至少一半的元素有文本才算"发言列表"，避免把无关的小数组当成转写
    if (segs.length < Math.ceil(arr.length / 2) || segs.length === 0) continue;
    const chars = segs.reduce((n, s) => n + s.text.length, 0);
    if (!best || chars > best.chars) best = { segs, chars };
  }
  return best?.segs;
}

/** 收集 JSON 里所有字符串值（按出现顺序）。没有"说话人 + 文本"结构时用它兜底 */
function collectStrings(v: Json, out: string[], depth = 0) {
  if (depth > 8) return;
  if (typeof v === 'string') {
    if (v.trim()) out.push(v.trim());
  } else if (Array.isArray(v)) {
    for (const x of v) collectStrings(x, out, depth + 1);
  } else if (isObj(v)) {
    for (const x of Object.values(v)) collectStrings(x, out, depth + 1);
  }
}

/**
 * 解析 JSON；失败时尝试"截断恢复"：上传解析对超长文档只保留前 8 万字符，JSON 被拦腰截断后无法直接解析。
 * 做法：扫描一遍（识别字符串与转义），记录最后一次"一个括号刚闭合"的位置，
 * 取到那里，再把还没闭合的括号补齐——前面完整的发言都保留，只丢被截断的那一段。
 */
export function parseJsonLenient(text: string): { value: Json; recovered: boolean } | undefined {
  try {
    return { value: JSON.parse(text), recovered: false };
  } catch {
    // 继续尝试恢复
  }
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  let lastGood = -1;
  let lastClosers = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return undefined; // 括号不匹配：不是被截断，而是本身就有问题
      lastGood = i;
      lastClosers = [...stack].reverse().join('');
    }
  }
  if (lastGood < 0) return undefined;
  try {
    return { value: JSON.parse(text.slice(0, lastGood + 1) + lastClosers), recovered: true };
  } catch {
    return undefined;
  }
}

function normalizeJson(text: string): NormalizeResult {
  const parsed = parseJsonLenient(text);
  if (!parsed) {
    return {
      text,
      notes: ['这份 JSON 无法解析（可能格式有误，或在上传时被截断到无法恢复），已按原文处理；说话人、时间戳很可能识别不出来。'],
    };
  }
  const notes: string[] = [];
  if (parsed.recovered) {
    notes.push('JSON 在上传时被截断，已按最后一个完整的结构恢复；被截断的最后一段发言及其后的内容已丢失。');
  }

  const segs = findSegments(parsed.value);
  if (!segs) {
    // 没有"发言列表"：取出所有文本值当作正文（字段名全部丢弃，免得 `"text":` 之类被当成说话人）
    const strings: string[] = [];
    collectStrings(parsed.value, strings);
    if (strings.length === 0) {
      return { text: '', notes: [...notes, 'JSON 里没有找到任何文本内容。'] };
    }
    notes.push('JSON 里没有识别出"说话人 + 文本"的发言列表，已提取其中的全部文本值作为正文（字段名已丢弃）；若原文里有说话人信息，请改传 txt / docx。');
    return { text: strings.join('\n\n'), notes };
  }

  // 时间：多数发言有时间才用；单位按字段名判断，字段名没说明时按数值大小推断并写进说明
  const withTime = segs.filter((s) => s.timeRaw !== undefined);
  const useTime = withTime.length >= Math.ceil(segs.length * 0.6);
  let unitNote = '';
  let toSeconds: (s: JsonSegment) => string | undefined = () => undefined;
  if (useTime) {
    const sampleKey = withTime[0].timeKey!;
    const numeric = withTime
      .map((s) => (typeof s.timeRaw === 'number' ? s.timeRaw : typeof s.timeRaw === 'string' && /^\d+(\.\d+)?$/.test(s.timeRaw) ? Number(s.timeRaw) : NaN))
      .filter((n) => !Number.isNaN(n));
    const msByName = MS_KEYS.has(norm(sampleKey));
    // 字段名没说明单位：最大值超过 24 小时的秒数，几乎只可能是毫秒
    const msByValue = !msByName && numeric.length > 0 && Math.max(...numeric) > 86400;
    const divisor = msByName || msByValue ? 1000 : 1;
    if (numeric.length > 0) {
      unitNote = divisor === 1000 ? `（时间字段 ${sampleKey} 按毫秒换算${msByName ? '' : '，依据数值大小推断'}）` : `（时间字段 ${sampleKey} 按秒换算）`;
    }
    toSeconds = (s) => {
      const v = s.timeRaw;
      if (typeof v === 'number') return formatClock(v / divisor);
      if (typeof v === 'string') {
        if (/^\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?$/.test(v.trim())) {
          const base = v.trim().replace(/[.,]\d+$/, '');
          const parts = base.split(':').map(Number);
          return formatClock(parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1]);
        }
        if (/^\d+(\.\d+)?$/.test(v.trim())) return formatClock(Number(v) / divisor);
      }
      return undefined;
    };
  }
  const withSpeaker = segs.filter((s) => s.speaker && sanitizeSpeaker(s.speaker));
  const useSpeaker = withSpeaker.length >= Math.ceil(segs.length * 0.6);

  const blocks = segs.map((s) => {
    const sp = useSpeaker && s.speaker ? sanitizeSpeaker(s.speaker) : '';
    const tm = useTime ? toSeconds(s) : undefined;
    // 与 transcript.ts 认得的三种写法一一对应
    if (sp && tm) return `${sp} ${tm}\n${s.text}`;
    if (tm) return `[${tm}] ${s.text}`;
    if (sp) return `${sp}：${s.text}`;
    return s.text;
  });
  // 各发言之间空一行；解析器按说话人 / 时间标记切发言，空行不影响
  const sepText = blocks.join('\n\n');

  const fields = [
    useSpeaker ? '说话人' : '',
    useTime ? '时间' : '',
  ].filter(Boolean);
  notes.push(
    `JSON 转写已展开为「说话人 时间 / 内容」的文本视图：共 ${segs.length} 段` +
      (fields.length ? `，识别到${fields.join('、')}字段${unitNote}` : '，没有识别到说话人和时间字段') +
      '；纪要里引用的"原文"指这份展开后的文本，JSON 里的其它字段（如标题、参会人、摘要）不会进入纪要。'
  );
  if (!useSpeaker && withSpeaker.length > 0) {
    notes.push('只有少数发言带说话人字段，已忽略说话人信息（避免张冠李戴）。');
  }
  return { text: sepText, notes };
}

// ───────────────────────── Markdown / 括号时间 ─────────────────────────

const HEADER_SPEAKER_TIME_RE = new RegExp(String.raw`^\s*(${ANON_SPEAKER}|${NAME})\s+[\[(（【]?(${TIME})[\])）】]?\s*$`);
const TIME_FIRST_RE = new RegExp(String.raw`^\s*[\[(（【]?(${TIME})[\])）】]?\s*[-–—]?\s*(?:(${NAME})\s*[:：]?)?\s*(.*)$`);
const INLINE_RE = new RegExp(String.raw`^\s*(${ANON_SPEAKER}|${NAME})\s*[:：]\s*(.+)$`);
/** "张三（00:01:05）：内容" / "张三 (00:01:05)：内容"：说话人后括号带时间，冒号后是内容 */
const PAREN_TIME_RE = new RegExp(String.raw`^(\s*)(${ANON_SPEAKER}|${NAME})\s*[(（]\s*(${TIME})\s*[)）]\s*[:：]\s*(.+)$`);

/**
 * Markdown 里"以加粗/下划线强调开头"的行，才可能是说话人标记（**张三** 00:01:05、**张三**：…）。
 * 普通的 "- 结论：…" 列表项不动：它更可能是会议笔记而不是转写，贸然改成说话人会把笔记整个误解析。
 */
function mdSpeakerLine(line: string): string | undefined {
  const unquoted = line.replace(/^\s{0,3}>\s?/, '').replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, '');
  if (!/^\s*(?:\*\*|__)/.test(unquoted)) return undefined;
  const plain = unquoted.replace(/\*\*|__/g, '').replace(/`/g, '').trim();
  if (!plain) return undefined;
  // 与上游解析器同样的三种写法；没有时间也没有冒号的纯加粗行（小标题）不动
  const h = plain.match(HEADER_SPEAKER_TIME_RE);
  if (h) return `${h[1].replace(/\s+/g, '')} ${h[2]}`;
  const p = plain.match(PAREN_TIME_RE);
  if (p) return `[${p[3]}] ${p[2]}：${p[4]}`;
  const i = plain.match(INLINE_RE);
  if (i) return `${i[1].replace(/\s+/g, '')}：${i[2]}`;
  const t = plain.match(TIME_FIRST_RE);
  if (t && /^\s*[\[(（【]?\d/.test(plain) && (t[2] || t[3]?.trim())) return plain;
  return undefined;
}

function normalizeMarkdown(text: string): { text: string; changed: number } {
  let changed = 0;
  const out = text.split('\n').map((line) => {
    // 引用块前缀（> ）对转写没有意义，去掉让正文与说话人行同级
    const unq = line.replace(/^\s{0,3}>\s?/, '');
    const conv = mdSpeakerLine(line);
    if (conv !== undefined) {
      changed++;
      return conv;
    }
    if (unq !== line) changed++;
    return unq;
  });
  return { text: out.join('\n'), changed };
}

function normalizeParenTime(text: string): { text: string; changed: number } {
  let changed = 0;
  const out = text.split('\n').map((line) => {
    // 先去掉列表符号再判断（"- 张三（00:01:05）：…"）；不匹配就原样返回
    const bare = line.replace(/^(\s*)(?:[-*+]|\d{1,3}[.)])\s+/, '$1');
    const m = bare.match(PAREN_TIME_RE);
    if (!m) return line;
    changed++;
    return `[${m[3]}] ${m[2].replace(/\s+/g, '')}：${m[4]}`;
  });
  return { text: out.join('\n'), changed };
}

// ───────────────────────── 表格式转写（DOCX 等） ─────────────────────────

const SENTENCE_END = /[。！？.!?，,；;、…]$/;
function isNameLine(line: string): boolean {
  const s = line.trim();
  return s.length > 0 && s.length <= 16 && NAME_FULL.test(s) && !SENTENCE_END.test(s);
}

/**
 * 三列表格（时间 | 说话人 | 内容，或 说话人 | 时间 | 内容）被上传解析拆成"一个单元格一段"后，
 * 说话人会落进上一条发言的正文。这里识别这种重复三行结构，合并回"说话人 时间 / 内容"。
 * 保守判定：时间单独成行的次数 ≥3，且至少 60% 符合同一种顺序；"时间行 + 短回复 + 时间行"这类
 * （没有说话人列，只有短回复）因为短行后面接的是下一个时间行而不是内容，不会被误判。
 */
function mergeTableTriples(text: string): { text: string; merged: number } {
  const lines = text.split('\n');
  const timeIdx: number[] = [];
  lines.forEach((l, i) => {
    if (TIME_ONLY_LINE.test(l)) timeIdx.push(i);
  });
  if (timeIdx.length < 3) return { text, merged: 0 };

  const nextNonBlank = (i: number) => {
    for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) return j;
    return -1;
  };
  const prevNonBlank = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (lines[j].trim()) return j;
    return -1;
  };
  const isContent = (j: number) => j >= 0 && !TIME_ONLY_LINE.test(lines[j]);

  const orderA: { t: number; n: number }[] = []; // 时间 → 说话人 → 内容
  const orderB: { t: number; n: number }[] = []; // 说话人 → 时间 → 内容
  for (let k = 0; k < timeIdx.length; k++) {
    const t = timeIdx[k];
    const n1 = nextNonBlank(t);
    if (n1 >= 0 && isNameLine(lines[n1]) && isContent(nextNonBlank(n1))) orderA.push({ t, n: n1 });
    const n0 = prevNonBlank(t);
    const c = nextNonBlank(t);
    // 说话人 | 时间 | 内容：内容行不能同时是下一个时间行前面的"说话人行"。
    // 否则"时间 / 短回复 / 时间 / 短回复"这种交替排版，每个短回复会被既当内容又当说话人，整体被误读
    const nextTime = timeIdx[k + 1];
    const reusedAsNextName = nextTime !== undefined && c >= 0 && prevNonBlank(nextTime) === c;
    if (n0 >= 0 && isNameLine(lines[n0]) && !TIME_ONLY_LINE.test(lines[n0]) && isContent(c) && !reusedAsNextName) {
      orderB.push({ t, n: n0 });
    }
  }
  const pick = orderA.length >= orderB.length ? orderA : orderB;
  const need = Math.max(3, Math.ceil(timeIdx.length * 0.6));
  if (pick.length < need) return { text, merged: 0 };
  // 说话人名字种类不能太多（> 20 说明那些"短行"只是普通短句）
  if (new Set(pick.map((p) => lines[p.n].trim())).size > 20) return { text, merged: 0 };

  const drop = new Set<number>();
  const replace = new Map<number, string>();
  for (const { t, n } of pick) {
    const time = lines[t].match(TIME_ONLY_LINE)![1];
    const name = lines[n].trim().replace(/\s+/g, '');
    replace.set(t, `${name} ${time}`);
    drop.add(n);
  }
  const out: string[] = [];
  lines.forEach((l, i) => {
    if (drop.has(i)) return;
    out.push(replace.get(i) ?? l);
  });
  return { text: out.join('\n'), merged: pick.length };
}

// ───────────────────────────── 入口 ─────────────────────────────

export function normalizeTranscriptSource(text: string, opts: { fileName?: string } = {}): NormalizeResult {
  const ext = path.extname(opts.fileName || '').toLowerCase().replace(/^\./, '');
  if (ext === 'json') return normalizeJson(text);

  const notes: string[] = [];
  let cur = text;
  if (ext === 'md' || ext === 'markdown') {
    const r = normalizeMarkdown(cur);
    cur = r.text;
    if (r.changed > 0) notes.push(`Markdown 里的加粗说话人 / 引用块标记已规范化（共 ${r.changed} 行），发言内容未改动。`);
  }
  const pt = normalizeParenTime(cur);
  cur = pt.text;
  if (pt.changed > 0) notes.push(`「说话人（时间）：内容」写法已规范化（共 ${pt.changed} 行），发言内容未改动。`);
  const tb = mergeTableTriples(cur);
  cur = tb.text;
  if (tb.merged > 0) notes.push(`识别到"时间 / 说话人 / 内容"分行排版（多见于表格式转写），已合并为 ${tb.merged} 条带说话人的发言。`);
  return { text: cur, notes };
}
