/**
 * 世界清单配置与懒连接。
 *
 * 配置文件 `.agentpod_worlds.json`（已 gitignore，凭据不进仓库）：
 * {
 *   "worlds": [
 *     {
 *       "id": "mom",                       // 世界 ID：模型调用工具时用它
 *       "label": "制造运营",                 // 给人看的名字
 *       "type": "mcp-world",               // World Protocol 服务（如 MOM-MCP），见 docs/WORLD_PROTOCOL.md
 *       "command": "/path/to/server",      // 可执行文件
 *       "args": ["stdio", "--world"],      // 启动参数：选哪个世界/运行由服务端自己决定
 *       "env": { "SOME_VAR": "literal" },  // 额外环境变量（字面值，不要放密钥）
 *       "envFromHost": ["SOME_SECRET"]     // 从 AgentPod 自身环境里按名字传给子进程（密钥走这里）
 *     }
 *   ]
 * }
 *
 * type 取值：
 *  - "mcp-world"：标准路径。服务端说 World Protocol，系统差异由服务端消化，AgentPod 不认识任何具体系统。
 *  - "mom-mcp"：**过渡兼容层**，仅为尚未实现协议的 MOM-MCP 保留；需要额外的 runId。
 *    等 MOM-MCP 实现协议后删除，不再扩展。
 *
 * 设计要点：
 *  - 没有配置文件 = 没有任何世界，world 工具不会出现在模型工具面里，AgentPod 其余功能完全不受影响。
 *  - 懒连接：服务启动时不拉起任何子进程；第一次用到才启动。
 *  - 子进程失效（退出 / 超时）后，该世界当次调用报 WORLD_UNAVAILABLE 并丢弃旧连接，
 *    **下一次独立调用**才会重新拉起；同一次调用内不自动重试。
 */
import fs from 'fs';
import path from 'path';
import type { WorldBackend } from './backend.ts';
import { WorldError } from './errors.ts';
import { MomMcpBackend } from './momMcpBackend.ts';
import { McpWorldClient } from './protocolClient.ts';
import { WorldRegistry } from './registry.ts';
import { McpStdioCaller } from './stdioCaller.ts';
import type {
  ObserveRequest,
  ObserveResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';

export interface WorldConfigEntry {
  id: string;
  label: string;
  type: 'mcp-world' | 'mom-mcp';
  command: string;
  args: string[];
  /** 仅 type="mom-mcp"（过渡兼容层）需要 */
  runId?: string;
  env?: Record<string, string>;
  envFromHost?: string[];
}

/** 解析并校验配置内容；任何一项不合法都抛错并指明是第几项，不静默跳过。 */
export function parseWorldConfig(raw: unknown): WorldConfigEntry[] {
  const bad = (i: number, why: string): never => {
    throw new Error(`.agentpod_worlds.json 第 ${i + 1} 项不合法：${why}`);
  };
  const list = (raw as any)?.worlds;
  if (!Array.isArray(list)) throw new Error('.agentpod_worlds.json 缺少 worlds 数组');
  const ids = new Set<string>();
  return list.map((w: any, i: number) => {
    if (typeof w?.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(w.id)) bad(i, 'id 须为 1～40 位字母数字下划线连字符');
    if (ids.has(w.id)) bad(i, `id「${w.id}」重复`);
    ids.add(w.id);
    if (typeof w.label !== 'string' || !w.label) bad(i, '缺少 label');
    if (w.type !== 'mcp-world' && w.type !== 'mom-mcp') {
      bad(i, `type 只支持 "mcp-world" 或 "mom-mcp"（过渡），收到 ${JSON.stringify(w.type)}`);
    }
    if (typeof w.command !== 'string' || !w.command) bad(i, '缺少 command');
    if (!Array.isArray(w.args) || !w.args.every((a: unknown) => typeof a === 'string')) bad(i, 'args 须为字符串数组');
    if (w.type === 'mom-mcp' && (typeof w.runId !== 'string' || !w.runId)) bad(i, 'type="mom-mcp" 需要 runId');
    if (w.env !== undefined && !(w.env && typeof w.env === 'object' && Object.values(w.env).every((v) => typeof v === 'string'))) {
      bad(i, 'env 须为字符串字典');
    }
    if (w.envFromHost !== undefined && !(Array.isArray(w.envFromHost) && w.envFromHost.every((v: unknown) => typeof v === 'string'))) {
      bad(i, 'envFromHost 须为字符串数组');
    }
    return w as WorldConfigEntry;
  });
}

/**
 * 懒连接后端：第一次使用才启动子进程；连接失效后丢弃，下一次调用重新启动。
 * 对 Registry 来说它就是一个普通 WorldBackend，对任何协议实现都通用。
 */
export class LazyWorldBackend implements WorldBackend {
  private inner: WorldBackend | null = null;
  private connecting: Promise<WorldBackend> | null = null;

  constructor(
    private readonly launch: () => Promise<WorldBackend>,
    /** 可选：能力无需连接即可得知时提供，避免"只是列清单"就启动外部进程 */
    private readonly staticCapabilities?: () => Promise<WorldCapabilities>,
  ) {}

  /** subscribe 始终存在；是否真支持由能力档位决定，Registry 先按档位拦截 */
  subscribe = (req: SubscribeRequest): Promise<SubscribeResult> =>
    this.run((b) => {
      if (!b.subscribe) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不支持事件订阅');
      return b.subscribe(req);
    });

  capabilities(): Promise<WorldCapabilities> {
    return this.staticCapabilities ? this.staticCapabilities() : this.run((b) => b.capabilities());
  }

  observe(req: ObserveRequest): Promise<ObserveResult> {
    return this.run((b) => b.observe(req));
  }

  async close(): Promise<void> {
    const b = this.inner;
    this.inner = null;
    this.connecting = null;
    if (b) await b.close();
  }

  private async run<T>(fn: (b: WorldBackend) => Promise<T>): Promise<T> {
    const backend = await this.connect();
    try {
      return await fn(backend);
    } catch (e) {
      // 通道级故障：丢弃连接，下一次调用重新拉起；业务级错误（如游标过期）保留连接
      if (e instanceof WorldError && e.code === 'WORLD_UNAVAILABLE' && this.inner === backend) {
        this.inner = null;
        this.connecting = null;
        void backend.close().catch(() => {});
      }
      throw e;
    }
  }

  private async connect(): Promise<WorldBackend> {
    if (this.inner) return this.inner;
    // 并发的首次调用共用同一次启动
    this.connecting ??= this.launch().then(
      (b) => (this.inner = b),
      (e) => {
        this.connecting = null;
        throw e;
      },
    );
    return this.connecting;
  }
}

/** 子进程环境：显式 env + 按名字从宿主环境取的变量；其余一概不传。 */
function childEnv(e: WorldConfigEntry): Record<string, string> {
  const env: Record<string, string> = { ...(e.env ?? {}) };
  for (const name of e.envFromHost ?? []) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}

/** 按配置项建立后端。 */
export function backendFor(e: WorldConfigEntry): WorldBackend {
  if (e.type === 'mcp-world') {
    return new LazyWorldBackend(async () => new McpWorldClient(await McpStdioCaller.spawn(e.command, e.args, { env: childEnv(e) })));
  }
  // 过渡兼容层：MOM-MCP 尚未实现协议时，由 AgentPod 侧翻译。能力固定，列清单不启动子进程
  const runId = e.runId!;
  const probe = new MomMcpBackend({ callTool: async () => ({}), close: async () => {} }, { runId });
  return new LazyWorldBackend(
    async () => new MomMcpBackend(await McpStdioCaller.spawn(e.command, e.args, { env: childEnv(e) }), { runId }),
    () => probe.capabilities(),
  );
}

// ───────────── 进程内单例 ─────────────

const CONFIG_FILE = () => path.resolve(process.cwd(), '.agentpod_worlds.json');
let registry: WorldRegistry | null = null;
let loadError: string | null = null;

/** 读取配置并建立注册表；配置文件不存在返回空注册表；配置有误时返回空注册表并记录原因（不拖垮服务）。 */
export function getWorldRegistry(): WorldRegistry {
  if (registry) return registry;
  registry = new WorldRegistry();
  try {
    const file = CONFIG_FILE();
    if (!fs.existsSync(file)) return registry;
    for (const e of parseWorldConfig(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      registry.register({ worldId: e.id, label: e.label, backend: backendFor(e) });
    }
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err);
    console.warn(`[world] 世界清单加载失败：${loadError}`);
  }
  return registry;
}

/** 是否配置了至少一个世界：决定 world 工具是否出现在模型工具面里。 */
export function hasConfiguredWorlds(): boolean {
  return getWorldRegistry().size() > 0;
}

export function worldConfigError(): string | null {
  return loadError;
}

/** 测试用：重置单例。 */
export function resetWorldRegistryForTests(): void {
  void registry?.close();
  registry = null;
  loadError = null;
}
