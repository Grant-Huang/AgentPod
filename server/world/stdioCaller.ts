/**
 * MCP stdio 传输：把一个 MCP 服务当子进程启动，经标准输入输出按"每行一条 JSON-RPC"通信。
 *
 * 流程固定三步：`initialize` 请求 → `notifications/initialized` 通知 → 之后 `tools/call`。
 * 业务结果取 `structuredContent`。
 *
 * 安全约定：
 *  - 子进程环境变量默认只给 PATH / HOME + 调用方显式传入的，**不继承** AgentPod 自身环境
 *    （里面有各厂商 API Key，不能交给第三方进程）。
 *  - 子进程 stderr 直接丢弃，不进日志；错误文案不含调用参数。
 *  - 子进程退出或超时：所有等待中的请求立即失败（WORLD_UNAVAILABLE），不重试、不回退。
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { WorldError } from './errors.ts';
import type { McpToolCaller } from './mcpBackend.ts';

export interface StdioOptions {
  /** 额外环境变量（如数据库路径）；不会与 AgentPod 自身环境合并 */
  env?: Record<string, string>;
  /** 单次请求超时，默认 15 秒 */
  requestTimeoutMs?: number;
  /** 工作目录 */
  cwd?: string;
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: WorldError) => void;
  timer: NodeJS.Timeout;
}

export class McpStdioCaller implements McpToolCaller {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private dead: WorldError | null = null;

  private constructor(
    private readonly child: ChildProcessByStdio<Writable, Readable, null>, // stderr 不接管
    private readonly timeoutMs: number,
  ) {
    // 逐行解析子进程输出；非 JSON 行忽略；带 id 的回包交给对应请求，通知等其他消息忽略
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof msg?.id !== 'number') return;
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new WorldError('WORLD_UNAVAILABLE', 'MCP 协议错误')); // 不转发对方 message
      else p.resolve(msg.result);
    });
    const fail = () => this.failAll(new WorldError('WORLD_UNAVAILABLE', 'MCP 服务已退出'));
    child.on('exit', fail);
    child.on('error', fail);
    // 写已关闭的管道会触发 error 事件，吞掉，由 exit 统一处理
    child.stdin.on('error', () => {});
  }

  /** 启动子进程并完成握手；失败抛 WORLD_UNAVAILABLE。 */
  static async spawn(program: string, args: string[], opts: StdioOptions = {}): Promise<McpStdioCaller> {
    const child = spawn(program, args, {
      stdio: ['pipe', 'pipe', 'ignore'], // stderr 丢弃
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...opts.env },
      cwd: opts.cwd,
    });
    const caller = new McpStdioCaller(child, opts.requestTimeoutMs ?? 15_000);
    try {
      await caller.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'agentpod', version: '0.1' },
      });
      caller.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch (e) {
      await caller.close();
      throw e;
    }
    return caller;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.request('tools/call', { name, arguments: args });
    if (result?.isError === true) throw new WorldError('WORLD_UNAVAILABLE', `工具「${name}」返回协议级错误`);
    if (result?.structuredContent === undefined) {
      throw new WorldError('INVALID_SOURCE_RESPONSE', `工具「${name}」的回包缺少结构化结果`);
    }
    return result.structuredContent;
  }

  /** 列出对方暴露的全部工具名（tools/list，跟随 nextCursor 翻页）。 */
  async listTools(): Promise<string[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await this.request('tools/list', cursor ? { cursor } : {});
      if (!Array.isArray(r?.tools)) throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 回包不符合 MCP 规范');
      for (const t of r.tools) if (typeof t?.name === 'string') names.push(t.name);
      if (typeof r.nextCursor !== 'string') return names;
      cursor = r.nextCursor;
    }
    throw new WorldError('INVALID_SOURCE_RESPONSE', 'tools/list 翻页过多');
  }

  async close(): Promise<void> {
    this.failAll(new WorldError('WORLD_UNAVAILABLE', 'MCP 连接已关闭'));
    this.child.stdin.end(); // 关闭输入，让子进程自行退出
    const exited = new Promise<void>((r) => this.child.once('exit', () => r()));
    const t = setTimeout(() => this.child.kill('SIGKILL'), 3000); // 3 秒不退出就强杀
    if (this.child.exitCode === null && this.child.signalCode === null) await exited;
    clearTimeout(t);
  }

  private write(msg: object): void {
    if (this.dead) throw this.dead;
    this.child.stdin.write(JSON.stringify(msg) + '\n');
  }

  private request(method: string, params: object): Promise<any> {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new WorldError('WORLD_UNAVAILABLE', `MCP 服务超过 ${this.timeoutMs} 毫秒没有回应`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e as WorldError);
      }
    });
  }

  /** 通道失效：此后所有请求立即失败，等待中的一并失败。 */
  private failAll(err: WorldError): void {
    this.dead ??= err;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }
}
