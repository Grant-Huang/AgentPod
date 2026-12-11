/**
 * M1 · Node 2：分片事实与信号抽取（每片独立，可并发）。
 *
 * 防幻觉的核心做法：模型每抽出一条，必须附一段"原文引文"，由代码到该片段原文里逐字核对
 * （忽略空白与标点）。核对不过的条目不会被删除，但会被标记 verified=false；
 * 标为 stated（发言明确陈述）却核对失败的，降级为 inferred（推测）。
 * 这样"客户原话 vs 推测"不是靠措辞，而是靠机检。
 */
import { invokeGatewayModel } from '../gateway.ts';
import { extractJsonObject } from '../judge.ts';
import type {
  ChunkExtraction,
  ExtractedItem,
  ExtractedSuspect,
  SignalType,
  TranscriptChunk,
} from '../../src/shared/meeting.ts';
import type { ModelEndpointConfig, TokenUsage } from '../../src/shared/types.ts';
import { stripAnnotations } from './glossary.ts';

/**
 * 会议纪要是批处理：一份转写要连续调用十几次模型。按分钟计的 TPM 限额（Groq 免费/按需档只有 8000）
 * 经常要求等 30～60 秒，原地等待比让整片内容丢失划算得多。对话场景仍沿用网关默认的 20 秒 / 2 次。
 */
export const MEETING_RATE_LIMIT_WAIT_MS = 90_000;
export const MEETING_RATE_LIMIT_RETRIES = 4;

/**
 * 批处理步骤（抽取/归并/渲染）的输出额度是固定的，推理 token 也算在里面。重推理档默认 high，
 * 推理模型（如 gpt-oss-120b）会把 3500～4000 的额度先花在推理上：归并 JSON 被截断、渲染正文为空。
 * 所以这里默认用低推理；用户在设置里显式选了思考强度的，尊重用户的选择。
 */
export function withBatchReasoning(endpoint: ModelEndpointConfig): ModelEndpointConfig {
  return !endpoint.thinking || endpoint.thinking === 'default' ? { ...endpoint, thinking: 'low' } : endpoint;
}

/** 比较引文时忽略的字符：空白与常见中英文标点 */
const IGNORABLE = /[\s，。、：；！？“”‘’「」『』（）()[\]【】<>《》—\-–…~·,.:;!?"'`]/g;

export function normalizeForMatch(text: string): string {
  return stripAnnotations(text).replace(IGNORABLE, '').toLowerCase();
}

/** 引文必须在片段原文里逐字出现；过短的引文（<4 个有效字符）区分度太低，一律不算核对通过 */
export function verifyQuote(quote: string, rawText: string): boolean {
  const q = normalizeForMatch(quote);
  if (q.length < 4) return false;
  return normalizeForMatch(rawText).includes(q);
}

export const EXTRACT_SYSTEM_PROMPT = `你是会议转写的"事实与信号抽取器"。输入是一段会议转写（片段），其中 ⟦原词→标准词⟧ 是词典对 ASR 谐音/简称的标注，表示该原词很可能指标准词。
只做抽取，不做总结与评价。严格输出一个 JSON 对象，不要其他文字：
{
  "facts": [ { "basis": "stated|inferred", "topic": "主题(≤12字)", "content": "一句话事实", "quote": "原文引文", "speaker": "说话人，可省略" } ],
  "signals": [ { "type": "pain|excitement|concern|expectation", "topic": "...", "content": "...", "quote": "原文引文", "cue": "文本线索，如重复提及/主动举例/耗时抱怨/期望", "speaker": "..." } ],
  "actions": [ { "item": "待办事项", "owner": "负责人，原文没有明确点名就留空", "deliverable": "交付物/验收标准，没说就留空", "dependency": "依赖或时间预期，没说就留空", "quote": "原文引文" } ],
  "disagreements": [ { "topic": "...", "positions": "各方立场，一句话", "quote": "原文引文" } ],
  "suspects": [ { "term": "存疑词或新术语", "context": "出现的上下文片段", "reason": "asr_homophone|new_term|new_system" } ]
}
硬性规则：
1. quote 必须是从本片段原文里原样摘录的连续文字（8～40 个字），不要改写、不要拼接、不要把 ⟦ ⟧ 标注符号写进去。摘录不出来就不要输出这一条。
2. basis=stated 仅用于发言人明确说出口的陈述或现状；你自己归纳、推断出来的一律写 inferred。
3. 不要编造数字、人名、系统名。原文没有的信息，字段留空而不是猜测。
4. 说话人标签可能不含角色（不知道谁是客户），不要断言某人是"客户"或"我方"，除非原文自己这么说。
5. signals 只记录文本里能看到的线索（重复强调、主动举例、抱怨耗时、明确的期望或顾虑），不要凭语气想象情绪。
6. suspects 只列上下文违和的转写词（疑似 ASR 谐音）和第一次出现的系统/表名/编码规则；已有 ⟦…⟧ 标注的词不用再列。
7. 本片段没有的类别返回空数组。`;

const SIGNAL_TYPES: SignalType[] = ['pain', 'excitement', 'concern', 'expectation'];
const SUSPECT_REASONS: ExtractedSuspect['reason'][] = ['asr_homophone', 'new_term', 'new_system'];

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>) : [];

/** 把模型输出解析成结构化条目，并逐条核对引文。纯函数，便于单测。 */
export function parseExtraction(
  text: string,
  chunk: Pick<TranscriptChunk, 'id' | 'rawText' | 'timeStart'>
): ChunkExtraction {
  const obj = extractJsonObject(text);
  if (!obj) return { chunkId: chunk.id, items: [], suspects: [], failed: '输出无法解析为 JSON' };

  const items: ExtractedItem[] = [];
  const counters = { f: 0, s: 0, a: 0, d: 0, x: 0 };
  const nextId = (k: keyof typeof counters) => `${chunk.id}-${k}${++counters[k]}`;
  const base = (quote: string, speaker: unknown) => ({
    chunkId: chunk.id,
    quote,
    verified: verifyQuote(quote, chunk.rawText),
    speaker: str(speaker, 30) || undefined,
    time: chunk.timeStart,
  });

  for (const f of arr(obj.facts).slice(0, 40)) {
    const content = str(f.content);
    if (!content) continue;
    const quote = str(f.quote, 120);
    const b = base(quote, f.speaker);
    const claimed = f.basis === 'stated' ? 'stated' : 'inferred';
    // stated 必须引文核对通过；否则降级为推测，并留下标记
    const basis = claimed === 'stated' && b.verified ? 'stated' : 'inferred';
    items.push({
      ...b,
      id: nextId('f'),
      kind: 'fact',
      basis,
      demoted: claimed === 'stated' && basis === 'inferred' ? true : undefined,
      topic: str(f.topic, 40) || '未分类',
      content,
    });
  }
  for (const s of arr(obj.signals).slice(0, 30)) {
    const content = str(s.content);
    const type = SIGNAL_TYPES.find((t) => t === s.type);
    if (!content || !type) continue;
    items.push({
      ...base(str(s.quote, 120), s.speaker),
      id: nextId('s'),
      kind: 'signal',
      signal: type,
      topic: str(s.topic, 40) || '未分类',
      content,
      cue: str(s.cue, 60) || undefined,
    });
  }
  for (const a of arr(obj.actions).slice(0, 30)) {
    const item = str(a.item);
    if (!item) continue;
    items.push({
      ...base(str(a.quote, 120), undefined),
      id: nextId('a'),
      kind: 'action',
      item,
      owner: str(a.owner, 30) || undefined,
      deliverable: str(a.deliverable) || undefined,
      dependency: str(a.dependency) || undefined,
      due: str(a.due, 40) || undefined,
    });
  }
  for (const d of arr(obj.disagreements).slice(0, 15)) {
    const topic = str(d.topic, 40);
    if (!topic) continue;
    items.push({
      ...base(str(d.quote, 120), undefined),
      id: nextId('d'),
      kind: 'disagreement',
      topic,
      positions: str(d.positions),
    });
  }

  const suspects: ExtractedSuspect[] = [];
  for (const x of arr(obj.suspects).slice(0, 20)) {
    const term = str(x.term, 40);
    if (!term) continue;
    suspects.push({
      id: nextId('x'),
      chunkId: chunk.id,
      term,
      context: str(x.context, 120),
      reason: SUSPECT_REASONS.find((r) => r === x.reason) || 'new_term',
    });
  }
  return { chunkId: chunk.id, items, suspects };
}

// 并发池已抽到 server/concurrency.ts（DAG 的 map 节点也用）；这里保留导出，避免改动调用方
export { runPool } from '../concurrency.ts';

export async function extractChunk(params: {
  chunk: TranscriptChunk;
  endpoint: ModelEndpointConfig;
  signal?: AbortSignal;
}): Promise<{ extraction: ChunkExtraction; usage?: TokenUsage }> {
  const { chunk, endpoint, signal } = params;
  try {
    const resp = await invokeGatewayModel({
      endpoint: withBatchReasoning(endpoint),
      tier: 'lightweight',
      systemInstruction: EXTRACT_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          text: `片段 ${chunk.id}${chunk.timeStart ? `（${chunk.timeStart} ～ ${chunk.timeEnd ?? ''}）` : ''}：\n\n${chunk.text}`,
        },
      ],
      allowTools: false,
      jsonMode: true,
      maxOutputTokens: 3500,
      signal,
      rateLimitMaxWaitMs: MEETING_RATE_LIMIT_WAIT_MS,
      rateLimitMaxRetries: MEETING_RATE_LIMIT_RETRIES,
    });
    return { extraction: parseExtraction(resp.text || '', chunk), usage: resp.usage };
  } catch (err) {
    // 用户取消要如实向上抛；限流、网络等单片失败只记录，不让整份纪要作废
    if (signal?.aborted) throw err;
    return {
      extraction: { chunkId: chunk.id, items: [], suspects: [], failed: err instanceof Error ? err.message.slice(0, 160) : '调用失败' },
    };
  }
}
