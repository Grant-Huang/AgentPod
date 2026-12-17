/**
 * MCP Streamable HTTP 传输：经 HTTPS（本机回环可用 HTTP）连接一个远端 MCP 服务。
 *
 * 为什么需要它：世界服务（如 MOM-MCP 的 /MCP 端点）部署在别的机器上，凭据留在服务端，
 * AgentPod 只持有一枚访问令牌，不再把对方当本机子进程启动。
 *
 * 流程与 stdio 一致：`initialize` → `notifications/initialized` → `tools/call`；
 * 业务结果取 `structuredContent`（解析逻辑与 stdio 共用，见 mcpCommon.ts）。
 *
 * 兼容两种服务端：
 *  - 无会话、直接返回 JSON（MOM-MCP 的 /MCP 就是这种）；
 *  - 返回 `Mcp-Session-Id`、响应为 `text/event-stream` 的有会话服务。
 *
 * 安全约定（令牌是唯一的凭据，下面每一条都是为了不让它泄漏）：
 *  - 令牌只放在 Authorization 头里；不进 URL、不进日志、不进任何错误文案；
 *  - 非回环地址必须 HTTPS，URL 里不允许用户名密码、查询串、片段（防止把密钥写进 URL）；
 *  - 不跟随重定向（redirect: 'error'）：令牌不会被转发到别的地址；
 *  - 响应有大小上限、整个请求有超时：对方是第三方服务，不能让它拖垮或撑爆 AgentPod；
 *  - 不发送 Origin 头：服务端按"机器对机器"设计时会拒绝带 Origin 的请求，Node 的 fetch 默认不带；
 *  - 错误一律不透传对方文案，只给状态码或固定说明。
 * 通道失败（超时、断网、非 2xx）统一抛 WORLD_UNAVAILABLE，由上层丢弃连接，下一次调用重新握手；
 * 同一次调用内不重试、不回退。
 */
import { WorldError } from './errors.ts';
import type { McpToolCaller } from './mcpBackend.ts';
import {
  listAllToolNames,
  listAllTools,
  listDetailedTools,
  listMcpPrompts,
  listMcpResources,
  unwrapToolResult,
  type DetailedToolInfo,
  type McpPromptInfo,
  type McpResourceInfo,
  type ToolInfo,
} from './mcpCommon.ts';

export interface HttpOptions {
  /** Bearer 令牌（值由配置层从环境变量取出，本文件不接触环境变量） */
  token?: string;
  /** 单次请求超时，默认 15 秒 */
  requestTimeoutMs?: number;
  /** 单个响应最大字节数，默认 4 MiB */
  maxResponseBytes?: number;
  /** 测试用：替换 fetch */
  fetchImpl?: typeof fetch;
}

/** 本客户端认识的 MCP 协议版本，握手时对方返回的版本必须在其中。 */
const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18'];
const OFFERED_VERSION = SUPPORTED_VERSIONS[0];

const isLoopbackHost = (hostname: string): boolean =>
  hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);

const isBlockedMetadataHost = (hostname: string): boolean => {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '0.0.0.0' || h === '::' || h === 'metadata.google.internal' || h.endsWith('.internal')) {
    return h === 'metadata.google.internal' || h === '0.0.0.0' || h === '::';
  }
  if (/^169\.254\./.test(h)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
  return false;
};

/**
 * 检查一个世界服务地址是否允许使用；合法返回 null，否则返回原因（配置校验和连接共用）。
 * 规则见文件头"安全约定"，并拦截云元数据及链路本地地址。
 */
export function checkWorldUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'url 不是合法的地址';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'url 只支持 https（本机回环可用 http）';
  if (isBlockedMetadataHost(u.hostname)) return '禁止访问链路本地或元数据保留地址';
  if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) return '非本机地址必须使用 https';
  if (u.username || u.password) return 'url 里不允许写用户名或密码，令牌请用 tokenEnv';
  if (u.search || u.hash) return 'url 里不允许带查询串或片段，令牌请用 tokenEnv';
  return null;
}

/** 在响应体上套大小上限：超过就取消读取并报错。 */
async function readCapped(res: Response, max: number): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回包过大');
  }
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回包过大');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * 从 text/event-stream 里增量取出 id 匹配的那条 JSON-RPC 回复，取到就停止读取
 * （有的服务端回复后不关流，读到 EOF 会一直等到超时）。
 */
async function readSseReply(res: Response, id: number, max: number): Promise<any> {
  const reader = res.body?.getReader();
  if (!reader) throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务没有返回内容');
  const decoder = new TextDecoder();
  let buf = '';
  let total = 0;
  const take = (block: string): any | undefined => {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) return undefined;
    try {
      const m = JSON.parse(data);
      return m && typeof m === 'object' && m.id === id && ('result' in m || 'error' in m) ? m : undefined;
    } catch {
      return undefined; // 非 JSON 事件（如心跳）忽略
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回包过大');
      buf += decoder.decode(value, { stream: true });
      let sep: RegExpExecArray | null;
      while ((sep = /\r?\n\r?\n/.exec(buf))) {
        const block = buf.slice(0, sep.index);
        buf = buf.slice(sep.index + sep[0].length);
        const m = take(block);
        if (m) return m;
      }
    }
    const tail = buf.trim() ? take(buf) : undefined;
    if (tail) return tail;
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回包里没有对应的回复');
}

export class McpHttpCaller implements McpToolCaller {
  private nextId = 0;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private serverInfo: { name?: string; title?: string; version?: string } | null = null;
  private closed = false;
  private readonly url: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly doFetch: typeof fetch;

  private constructor(
    url: string,
    token: string | undefined,
    timeoutMs: number,
    maxBytes: number,
    doFetch: typeof fetch,
  ) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.maxBytes = maxBytes;
    this.doFetch = doFetch;
  }

  /** 校验地址、完成握手；失败抛 WORLD_UNAVAILABLE（地址不合法抛 INVALID_ARGUMENT）。 */
  static async connect(url: string, opts: HttpOptions = {}): Promise<McpHttpCaller> {
    const bad = checkWorldUrl(url);
    if (bad) throw new WorldError('INVALID_ARGUMENT', bad);
    // 令牌进请求头，必须是可见 ASCII，避免换行等字符造成头注入
    if (opts.token !== undefined && !/^[\x21-\x7e]+$/.test(opts.token)) {
      throw new WorldError('WORLD_UNAVAILABLE', describeBadToken(opts.token));
    }
    const caller = new McpHttpCaller(
      url,
      opts.token,
      opts.requestTimeoutMs ?? 15_000,
      opts.maxResponseBytes ?? 4 * 1024 * 1024,
      opts.fetchImpl ?? fetch,
    );
    try {
      const init = await caller.rpc('initialize', {
        protocolVersion: OFFERED_VERSION,
        capabilities: {},
        clientInfo: { name: 'agentpod', version: '0.1' },
      });
      const version = init.result?.protocolVersion;
      if (typeof version !== 'string' || !SUPPORTED_VERSIONS.includes(version)) {
        throw new WorldError('WORLD_UNAVAILABLE', 'MCP 服务使用了不支持的协议版本');
      }
      caller.protocolVersion = version;
      if (init.result?.serverInfo && typeof init.result.serverInfo === 'object') {
        const si = init.result.serverInfo;
        caller.serverInfo = {
          ...(typeof si.name === 'string' ? { name: si.name } : {}),
          ...(typeof si.title === 'string' ? { title: si.title } : {}),
          ...(typeof si.version === 'string' ? { version: si.version } : {}),
        };
      }
      // 有会话的服务会在握手回包里给出会话 ID，之后每个请求都要带上
      const sid = init.headers.get('mcp-session-id');
      if (sid !== null) {
        if (!/^[\x21-\x7e]{1,256}$/.test(sid)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务给出的会话标识不合法');
        caller.sessionId = sid;
      }
      await caller.notify('notifications/initialized');
    } catch (e) {
      await caller.close();
      throw e;
    }
    return caller;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return unwrapToolResult(name, await this.request('tools/call', { name, arguments: args }));
  }

  getServerInfo(): { name?: string; title?: string; version?: string } | null {
    return this.serverInfo;
  }

  listTools(): Promise<string[]> {
    return listAllToolNames((method, params) => this.request(method, params));
  }

  listToolInfos(): Promise<ToolInfo[]> {
    return listAllTools((method, params) => this.request(method, params));
  }

  listDetailedTools(): Promise<DetailedToolInfo[]> {
    return listDetailedTools((method, params) => this.request(method, params));
  }

  listResources(): Promise<McpResourceInfo[]> {
    return listMcpResources((method, params) => this.request(method, params));
  }

  listPrompts(): Promise<McpPromptInfo[]> {
    return listMcpPrompts((method, params) => this.request(method, params));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // 有会话就尽力结束它；失败（含服务端不支持 DELETE）一律忽略
    if (this.sessionId) {
      try {
        await this.doFetch(this.url, {
          method: 'DELETE',
          headers: this.headers(false),
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        });
      } catch {
        /* best effort */
      }
    }
  }

  private headers(withBody: boolean): Record<string, string> {
    const h: Record<string, string> = {};
    if (withBody) {
      h['content-type'] = 'application/json';
      // 规范要求两种都声明；少一种有的服务端会直接回 406
      h['accept'] = 'application/json, text/event-stream';
    }
    if (this.token) h['authorization'] = `Bearer ${this.token}`;
    if (this.protocolVersion) h['mcp-protocol-version'] = this.protocolVersion;
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    return h;
  }

  /** 发一个请求，返回 result；JSON-RPC 错误统一成 WORLD_UNAVAILABLE（不转发对方文案）。 */
  private async request(method: string, params: object): Promise<any> {
    const { result } = await this.rpc(method, params);
    return result;
  }

  private async rpc(method: string, params: object): Promise<{ result: any; headers: Headers }> {
    const id = ++this.nextId;
    const res = await this.post({ jsonrpc: '2.0', id, method, params });
    const type = res.headers.get('content-type') ?? '';
    let msg: any;
    if (type.includes('text/event-stream')) {
      msg = await this.guard(() => readSseReply(res, id, this.maxBytes));
    } else if (type.includes('application/json')) {
      const text = await this.guard(() => readCapped(res, this.maxBytes));
      try {
        msg = JSON.parse(text);
      } catch {
        throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回包不是合法的 JSON');
      }
      if (Array.isArray(msg)) msg = msg.find((m) => m?.id === id);
    } else {
      await res.body?.cancel().catch(() => {});
      throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务返回了无法识别的内容类型');
    }
    if (!msg || msg.id !== id) throw new WorldError('INVALID_SOURCE_RESPONSE', 'MCP 服务的回复与请求不对应');
    if (msg.error) throw new WorldError('WORLD_UNAVAILABLE', 'MCP 协议错误');
    return { result: msg.result, headers: res.headers };
  }

  /** 发通知（无 id）：服务端应回 202，也接受 200 / 204；内容丢弃。 */
  private async notify(method: string): Promise<void> {
    const res = await this.post({ jsonrpc: '2.0', method });
    await res.body?.cancel().catch(() => {});
  }

  /** 发一次 POST，检查状态码；超时与网络错误统一成固定文案（不带对方地址和原始错误）。 */
  private async post(body: object): Promise<Response> {
    if (this.closed) throw new WorldError('WORLD_UNAVAILABLE', 'MCP 连接已关闭');
    let res: Response;
    try {
      res = await this.doFetch(this.url, {
        method: 'POST',
        headers: this.headers(true),
        body: JSON.stringify(body),
        redirect: 'error', // 不跟随重定向：令牌不会被转发到别处
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw this.transportError(e);
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      // 两种拒绝的处置完全不同，不能合并成一句：401 换令牌值，403 查服务端的访问防护。
      throw new WorldError('WORLD_UNAVAILABLE', res.status === 401 ? REJECTED_CREDENTIAL : REJECTED_REQUEST);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      // 404/405 多半是"地址能连上，但那不是 MCP 监听端口"（比如指到了工作台端口）：给出固定提示。
      // 文案固定，不带地址、端口或路径（设置页对外展示，且服务会经公网访问）。
      const hint = res.status === 404 || res.status === 405 ? '（该地址可能不是 MCP 监听端口，请检查端口与路径）' : '';
      throw new WorldError('WORLD_UNAVAILABLE', `MCP 服务返回 HTTP ${res.status}${hint}`);
    }
    return res;
  }

  /** 读取响应体期间的超时或中断，同样统一成固定文案。 */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof WorldError) throw e;
      throw this.transportError(e);
    }
  }

  private transportError(e: unknown): WorldError {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return new WorldError('WORLD_UNAVAILABLE', `MCP 服务超过 ${this.timeoutMs} 毫秒没有回应`);
    }
    return new WorldError('WORLD_UNAVAILABLE', `无法连接 MCP 服务：${describeConnectFailure(e)}`);
  }
}

/**
 * 401：来源认出了这次请求，但不认令牌值。处置：核对 tokenEnv 指向的令牌值与目标来源一致。
 * 文案固定，不带地址、令牌或来源回包（设置页对外展示）。
 */
const REJECTED_CREDENTIAL = 'MCP 服务拒绝了访问凭据（HTTP 401）：请核对 tokenEnv 指向的令牌值与目标服务一致';

/**
 * 403：不是令牌值的问题（令牌错时来源回的是 401）。AgentPod 作为服务到服务的客户端从不发 Origin 头，
 * 所以这里多半是来源端或中间代理的访问防护：例如来源的 Host 白名单不含你配置的域名、
 * 网关 / WAF / 反向代理的拦截规则。来源回包里的具体原因按约定不透传，所以只能列出方向。
 */
const REJECTED_REQUEST = 'MCP 服务拒绝了这次请求（HTTP 403），不是令牌值错误：请检查服务端的访问防护（如 Host 白名单是否放行你配置的域名）与中间代理 / 网关的拦截规则';

/**
 * 令牌不能进请求头时，说明是哪一类问题。
 *
 * 只按字符类别判断，**不回显令牌的任何内容或长度**：这句话会展示在设置页。
 * 前缀「访问令牌格式不合法」保持不变。首尾空白在生产路径上已于 config.ts 的 resolveWorldToken
 * 统一裁剪（环境变量、运行时令牌文件、设置页发现都经过它），能走到这里的只有中间夹着空白、
 * 非 ASCII 或控制字符的值，所以不再在这里重复裁剪。
 */
function describeBadToken(token: string): string {
  const head = '访问令牌格式不合法';
  if (token.length === 0) return `${head}：令牌为空`;
  if (/\s/.test(token)) return `${head}：令牌中间含空格或换行等空白字符，请检查环境变量的导出方式（不要带引号、换行或「Bearer 」前缀）`;
  return `${head}：令牌含非 ASCII 或控制字符，请检查是否复制了全角字符或不可见字符`;
}

/**
 * 把 fetch 抛出的底层错误归类成一句固定的、可以安全展示的原因。
 *
 * 为什么要做：Node 的 fetch 只抛 `TypeError: fetch failed`，真正的原因藏在 `cause` 里。
 * 以前统一回"无法连接"，部署时选了被 Fetch 规范禁用的端口（如 4190）也只看到这句，很难排查。
 *
 * 安全约束：返回值只能来自下面的固定文案，**绝不拼入**原始错误信息、地址、主机名、端口或令牌——
 * 这些可能含内网地址或路径，而这句话会展示在设置页与命令行里。
 */
export function describeConnectFailure(e: unknown): string {
  const cause = (e as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  const code = typeof cause?.code === 'string' ? cause.code : '';
  const msg = typeof cause?.message === 'string' ? cause.message : '';
  // 被 Fetch 规范禁用的端口：没有 code，只有 message
  if (msg === 'bad port') return '端口被 Fetch 规范禁用（例如 4190），请换一个端口';
  // 我们请求时设了 redirect: 'error'，防止令牌被转发到别处
  if (msg === 'unexpected redirect') return '服务返回了重定向，已拒绝跟随（防止令牌被转发），请直接填写最终地址';
  if (code === 'ECONNREFUSED') return '连接被拒绝，该地址与端口上没有服务在监听';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败，请检查 url 里的域名与本机网络';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达，请检查本机到该地址的网络与代理';
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') return '连接被对方中断';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '连接超时，请检查地址是否可达、防火墙是否放行';
  // 证书类错误码很多（过期、自签名、主机名不符、链不完整……），统一按前缀归类
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL/.test(code)) return '证书校验失败，请检查证书是否过期、是否自签名、域名是否与证书一致';
  return '原因未知';
}
