/**
 * 模型调用的流式读取与"无响应"看门狗（兼容 OpenAI 聊天补全协议的那一路）。
 *
 * 为什么需要：原来是一次非流式请求，等完整 JSON 才返回——慢和卡死分不开，只能靠任务总超时兜底，
 * 总超时调大又会让卡死的请求长时间占着并发槽位。改成流式后，健康的长输出会持续有数据块到达，
 * 真正卡住的请求"几十秒没有任何新数据"，可以单独、尽早地判定并中止。
 *
 * 本文件只处理协议与计时，不依赖网关其余部分，便于单独测试。
 */
import { redactSecrets, upstreamHint } from './publicErrors.ts';

/** 看门狗判定"无响应"时抛出（由网关转成对用户可读的固定文案，不含地址与密钥） */
export class StreamIdleError extends Error {
  readonly phase: 'first_byte' | 'idle';
  readonly waitedMs: number;
  constructor(phase: 'first_byte' | 'idle', waitedMs: number) {
    super(
      phase === 'first_byte'
        ? `模型服务超过 ${Math.round(waitedMs / 1000)} 秒没有开始返回内容，已中止`
        : `模型服务连续 ${Math.round(waitedMs / 1000)} 秒没有返回新内容，已中止`
    );
    this.name = 'StreamIdleError';
    this.phase = phase;
    this.waitedMs = waitedMs;
  }
}

/**
 * 无响应看门狗：发请求前 arm(首字等待上限)，之后每收到一个数据块 touch(块间空闲上限)。
 * 到点就用 StreamIdleError 中止请求；signal 要和任务自己的取消信号一起交给 fetch。
 */
export class IdleGuard {
  private readonly ctl = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  /** 看门狗触发的错误；为空表示不是它中止的（可能是用户取消或任务总超时） */
  tripped: StreamIdleError | null = null;

  get signal(): AbortSignal {
    return this.ctl.signal;
  }

  /** 重新计时：ms 内没有再次 arm / touch 就判定无响应；waitedMs 是报错时写的总等待时长，缺省同 ms */
  arm(ms: number, phase: 'first_byte' | 'idle', waitedMs = ms): void {
    this.clear();
    if (!(ms > 0)) return; // ≤0 表示关闭
    this.timer = setTimeout(() => {
      this.tripped = new StreamIdleError(phase, waitedMs);
      this.ctl.abort(this.tripped);
    }, ms);
    this.timer.unref?.();
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** 只有心跳、没有内容时，最多等到对应上限的几倍 */
const HEARTBEAT_ONLY_FACTOR = 3;

/**
 * 按收到的内容给看门狗续时。心跳只证明连接还在，不证明模型在出内容：
 * llama.cpp 默认每 30 秒发一次心跳，比块间空闲上限短，若心跳也能无限续时，卡死的请求永远不会被中止（#474）。
 * 所以心跳可以续时（排队或读长提示词时确实会等得久），但总共不超过上限的 HEARTBEAT_ONLY_FACTOR 倍。
 */
export function streamTimer(guard: IdleGuard, firstByteMs: number, idleMs: number): (hasData: boolean) => void {
  let gotData = false;
  let lastDataAt = performance.now();
  return (hasData) => {
    if (hasData) {
      gotData = true;
      lastDataAt = performance.now();
      guard.arm(idleMs, 'idle');
      return;
    }
    const limit = gotData ? idleMs : firstByteMs;
    if (!(limit > 0)) return guard.clear(); // 0 表示不限
    const waited = performance.now() - lastDataAt;
    const ms = Math.max(1, Math.min(limit, limit * HEARTBEAT_ONLY_FACTOR - waited));
    guard.arm(ms, gotData ? 'idle' : 'first_byte', waited + ms);
  };
}

/**
 * 一次模型调用的进度快照（可变对象，由调用方创建并传入）。
 * 用途：调用被任务总超时或用户中止时，说明“当时在做什么”——是一直没有数据（卡死），
 * 还是一直有数据只是太慢（例如本地模型长时间输出思考内容）。这两种情况处理方法完全不同，
 * 但中止之后调用栈里什么都没留下，所以要边读边记。
 */
export interface StreamProgress {
  /** single：一次性请求（没有逐块进度可言）；stream：流式 */
  mode: 'single' | 'stream';
  /** 本次请求发出的时刻（毫秒时间戳）；0 表示还没发出 */
  startedAt: number;
  /** 已收到的网络数据块数 */
  chunks: number;
  /** 已累计的正文、思考内容、工具参数字符数 */
  contentChars: number;
  reasoningChars: number;
  toolArgChars: number;
  firstChunkAt?: number;
  lastChunkAt?: number;
}

export function createStreamProgress(): StreamProgress {
  return { mode: 'single', startedAt: 0, chunks: 0, contentChars: 0, reasoningChars: 0, toolArgChars: 0 };
}

/**
 * 把进度写成一句给人看的固定句式。只含秒数和字数，不含地址、端口、模型服务的原始报错。
 * 没发出过请求（startedAt 为 0）时返回空串，调用方据此不拼接。
 */
export function describeStreamProgress(p: StreamProgress, now: number = Date.now()): string {
  if (!p.startedAt) return '';
  const sec = (ms: number) => Math.max(0, Math.round(ms / 1000));
  const waited = sec(now - p.startedAt);
  if (p.mode === 'single') {
    return `最后一次模型调用已等待 ${waited} 秒（该请求未使用流式，期间无法得知进度）`;
  }
  if (p.chunks === 0) return `最后一次模型调用已等待 ${waited} 秒，始终没有收到任何数据`;
  const first = sec((p.firstChunkAt ?? p.startedAt) - p.startedAt);
  const ago = sec(now - (p.lastChunkAt ?? p.startedAt));
  return (
    `最后一次模型调用已等待 ${waited} 秒，共收到 ${p.chunks} 个数据块` +
    `（正文 ${p.contentChars} 字、思考 ${p.reasoningChars} 字、工具参数 ${p.toolArgChars} 字），` +
    `首个数据块在发出请求 ${first} 秒后到达，最近一个在 ${ago} 秒前到达`
  );
}

/** 与非流式响应同形的结果，网关后面的处理代码不用区分两种来源 */
export interface ChatCompletionData {
  choices: Array<{
    finish_reason?: string | null;
    message: {
      content: string;
      reasoning_content: string;
      tool_calls: Array<{ id?: string; function: { name?: string; arguments: string } }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    total_tokens?: number;
  };
}

interface DeltaToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

/** 一行自身就是带 error 的完整 JSON 对象 */
function hasError(line: string): boolean {
  if (!line.startsWith('{')) return false;
  try { return Boolean(JSON.parse(line).error); } catch { return false; }
}

/**
 * 读取 text/event-stream 形式的聊天补全，累积成一份完整结果。
 * - 每收到一个数据块就调用 onChunk；hasData 为 false 表示这一块只有心跳注释或空行，由调用方决定怎么续时；
 * - 流在没有 finish_reason、也没有 [DONE] 时就结束，说明连接中途断了：直接抛错，
 *   不把已收到的半截内容（尤其是被截断的工具参数）当成完整结果。
 */
export async function readChatCompletionStream(
  res: Response,
  onChunk: (receivedChars: number, hasData: boolean) => void = () => {},
  progress?: StreamProgress
): Promise<ChatCompletionData> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('模型服务返回了空的数据流');
  const decoder = new TextDecoder();

  let buf = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let usage: ChatCompletionData['usage'];
  let sawDone = false;
  let received = 0;
  const calls: Array<{ id?: string; name?: string; arguments: string }> = [];
  let lastToolIdx = 0;
  let hasData = false; // 当前数据块里有没有心跳以外的内容

  let bareLines: string[] = [];

  const handleLine = (raw: string): void => {
    const line = raw.trim();
    if (!line || line.startsWith(':')) return; // 空行与心跳注释
    hasData = true;
    // 智谱在内容审核中止输出时，直接写一行不带 data: 前缀的 {"error":…}。
    // 忽略它就会误报成“断开了连接”，让人去查网络（#271 第 4 项）
    const bare = !line.startsWith('data:');
    if (bare) {
      if (/^(?:event|id|retry):/.test(line)) return; // SSE 的其他字段
      // 也可能排成多行，攒到能解析为止；前面若有没拼成的残行，
      // 遇到自身完整的错误行，或顶格的单个 {（新对象开头）时丢掉它
      if (hasError(line) || raw.trimEnd() === '{') bareLines = [];
      if (!line.startsWith('{') && !bareLines.length) return;
      bareLines.push(line);
    } else {
      bareLines = [];
    }
    const payload = bare ? bareLines.join('\n') : line.slice(5).trim();
    if (payload === '[DONE]') { sawDone = true; return; }
    let json: {
      error?: { message?: string } | string;
      choices?: Array<{
        finish_reason?: string | null;
        delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: DeltaToolCall[] };
      }>;
      usage?: ChatCompletionData['usage'];
    };
    try { json = JSON.parse(payload); } catch { return; } // 个别服务商会夹杂非 JSON 行，忽略
    if (json.error) {
      const msg = typeof json.error === 'string' ? json.error : json.error.message || '未知错误';
      console.warn(`[gateway] 输出中断：${redactSecrets(String(msg)).slice(0, 180)}`);
      throw new Error(`模型服务在输出过程中返回错误：${upstreamHint(undefined, String(msg))}`);
    }
    if (bare) { bareLines = []; return; } // 不带前缀的行只认错误，其余照旧忽略
    if (json.usage) usage = json.usage;
    const choice = json.choices?.[0];
    if (!choice) return;
    const d = choice.delta;
    if (d) {
      if (typeof d.content === 'string') {
        content += d.content;
        if (progress) progress.contentChars += d.content.length;
      }
      const r = d.reasoning_content ?? d.reasoning;
      if (typeof r === 'string') {
        reasoning += r;
        if (progress) progress.reasoningChars += r.length;
      }
      for (const tc of d.tool_calls ?? []) {
        // 标准写法带 index；缺 index 时：带新 id 视为新调用，否则接在上一个后面
        let idx = tc.index;
        if (idx === undefined) idx = tc.id && calls[lastToolIdx]?.id && calls[lastToolIdx].id !== tc.id ? calls.length : lastToolIdx;
        lastToolIdx = idx;
        const slot = (calls[idx] ??= { arguments: '' });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name = (slot.name || '') + tc.function.name;
        if (typeof tc.function?.arguments === 'string') {
          slot.arguments += tc.function.arguments;
          if (progress) progress.toolArgChars += tc.function.arguments.length;
        }
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    received += text.length;
    if (progress) {
      const now = Date.now();
      progress.chunks++;
      progress.firstChunkAt ??= now;
      progress.lastChunkAt = now;
    }
    hasData = false;
    buf += text;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      handleLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
    // 还没换行的半行也算内容，除非它是心跳注释的开头
    const rest = buf.trimStart();
    onChunk(received, hasData || (rest !== '' && !rest.startsWith(':')));
    // [DONE] 即协议上的结束。有的代理之后不关连接，再等就会被看门狗当成卡死，丢掉完整的结果
    if (sawDone) {
      void reader.cancel().catch(() => {});
      break;
    }
  }
  buf += decoder.decode();
  if (buf.trim()) handleLine(buf);

  if (!finishReason && !sawDone) {
    throw new Error(`模型服务在输出中途断开了连接（已收到 ${content.length + reasoning.length + calls.reduce((n, c) => n + c.arguments.length, 0)} 个字符），本次结果不完整，已丢弃`);
  }

  return {
    choices: [{
      finish_reason: finishReason,
      message: {
        content,
        reasoning_content: reasoning,
        tool_calls: calls.filter(Boolean).map((c) => ({ id: c.id, function: { name: c.name, arguments: c.arguments } })),
      },
    }],
    usage,
  };
}
