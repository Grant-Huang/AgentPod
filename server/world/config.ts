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
 * 远端服务（Streamable HTTP）用 url 代替 command / args / env / envFromHost，二者只能选一种：
 *     {
 *       "id": "mom", "label": "制造运营", "type": "mcp-world",
 *       "url": "https://mom.example.com/MCP",   // 非本机地址必须 https；不允许带用户名密码、查询串
 *       "tokenEnv": "MOM_MCP_TOKEN"             // 令牌放在这个环境变量里；配置文件里不写令牌
 *     }
 *
 * type 目前只有 "mcp-world"：服务端说 World Protocol，系统差异由服务端消化，AgentPod 不认识任何具体系统。
 * 选哪个世界/运行由服务端自己决定（启动参数或部署配置），AgentPod 的配置里没有 runId。
 *
 * 设计要点：
 *  - 没有配置文件 = 没有任何世界，world 工具不会出现在模型工具面里，AgentPod 其余功能完全不受影响。
 *  - 懒连接：服务启动时不拉起任何子进程；第一次用到才启动。
 *  - 子进程失效（退出 / 超时）后，该世界当次调用报 WORLD_UNAVAILABLE 并丢弃旧连接，
 *    **下一次独立调用**才会重新拉起；同一次调用内不自动重试。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { WorldBackend } from './backend.ts';
import { WorldError } from './errors.ts';
import { isKnownWorldDomain, WORLD_DOMAINS } from '../../src/shared/worldDomains.ts';
import { checkWorldUrl, McpHttpCaller } from './httpCaller.ts';
import type { McpToolCaller } from './mcpBackend.ts';
import { McpWorldClient } from './protocolClient.ts';
import { FileWorldPolicy, policyFilePath } from './policy.ts';
import { WorldRegistry } from './registry.ts';
import { McpStdioCaller } from './stdioCaller.ts';
import type {
  ObserveRequest,
  ObserveResult,
  QueryRequest,
  QueryResult,
  SubscribeRequest,
  SubscribeResult,
  WorldCapabilities,
} from './types.ts';

interface WorldEntryBase {
  id: string;
  label: string;
  type: 'mcp-world';
  comparisonOf?: string;
  /**
   * 管理员声明这条连接所属的业务域（目录见 src/shared/worldDomains.ts）。
   * 有详细卡片的世界以卡片为准，两者不一致就拒绝使用；基础卡片没有业务域，靠它才能参加“一个域一个权威来源”的检查。
   * 同一个外部系统可以用两条连接以两个身份接入：只要两条声明的业务域不同就不冲突。
   */
  domain?: string;
}

/** 本机子进程（stdio）。 */
export interface StdioWorldEntry extends WorldEntryBase {
  command: string;
  args: string[];
  env?: Record<string, string>;
  envFromHost?: string[];
}

/** 远端服务（Streamable HTTP）。令牌只通过 tokenEnv 指向的环境变量传入。 */
export interface HttpWorldEntry extends WorldEntryBase {
  url: string;
  tokenEnv?: string;
}

export type WorldConfigEntry = StdioWorldEntry | HttpWorldEntry;

export const isHttpEntry = (e: WorldConfigEntry): e is HttpWorldEntry => 'url' in e;

/** 解析并校验配置内容；任何一项不合法都抛错并指明是第几项，不静默跳过。 */
export function parseWorldConfig(raw: unknown): WorldConfigEntry[] {
  const bad = (i: number, why: string): never => {
    throw new Error(`.agentpod_worlds.json 第 ${i + 1} 项不合法：${why}`);
  };
  const list = (raw as any)?.worlds;
  if (!Array.isArray(list)) throw new Error('.agentpod_worlds.json 缺少 worlds 数组');
  const ids = new Set<string>();
  const entries = list.map((w: any, i: number): WorldConfigEntry => {
    if (typeof w?.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(w.id)) bad(i, 'id 须为 1～40 位字母数字下划线连字符');
    if (ids.has(w.id)) bad(i, `id「${w.id}」重复`);
    ids.add(w.id);
    if (typeof w.label !== 'string' || !w.label) bad(i, '缺少 label');
    if (w.comparisonOf !== undefined && (typeof w.comparisonOf !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(w.comparisonOf))) {
      bad(i, 'comparisonOf 须为权威世界的 ID');
    }
    if (w.domain !== undefined && !isKnownWorldDomain(w.domain)) {
      bad(i, `domain 须为 ${WORLD_DOMAINS.map((d) => d.id).join(' / ')} 之一`);
    }
    if (w.type !== 'mcp-world') {
      // "mom-mcp" 是已删除的过渡兼容层：MOM-MCP 现在直接说 World Protocol，给出迁移提示
      const hint = w.type === 'mom-mcp' ? '（"mom-mcp" 已移除：改用 "mcp-world"，args 写 ["stdio","--world-protocol","--world-run","<RUN>"] 并删掉 runId）' : '';
      bad(i, `type 只支持 "mcp-world"，收到 ${JSON.stringify(w.type)}${hint}`);
    }
    // 本机子进程（command）与远端服务（url）二选一
    if ((w.command === undefined) === (w.url === undefined)) bad(i, '须且只能配置 command（本机子进程）或 url（远端服务）之一');
    if (w.token !== undefined) bad(i, '不要把令牌写进配置文件，请用 tokenEnv 指向保存令牌的环境变量');
    if (w.url !== undefined) {
      if (typeof w.url !== 'string' || !w.url) bad(i, 'url 须为非空字符串');
      const why = checkWorldUrl(w.url);
      if (why) bad(i, why);
      for (const k of ['args', 'env', 'envFromHost']) if (w[k] !== undefined) bad(i, `${k} 只用于 command，配置了 url 就不能同时配置`);
      if (w.tokenEnv !== undefined && !(typeof w.tokenEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(w.tokenEnv))) {
        bad(i, 'tokenEnv 须为环境变量名（字母数字下划线，不以数字开头）');
      }
      return w as WorldConfigEntry;
    }
    if (w.tokenEnv !== undefined) bad(i, 'tokenEnv 只用于 url');
    if (typeof w.command !== 'string' || !w.command) bad(i, '缺少 command');
    if (!Array.isArray(w.args) || !w.args.every((a: unknown) => typeof a === 'string')) bad(i, 'args 须为字符串数组');
    if (w.env !== undefined && !(w.env && typeof w.env === 'object' && Object.values(w.env).every((v) => typeof v === 'string'))) {
      bad(i, 'env 须为字符串字典');
    }
    if (w.envFromHost !== undefined && !(Array.isArray(w.envFromHost) && w.envFromHost.every((v: unknown) => typeof v === 'string'))) {
      bad(i, 'envFromHost 须为字符串数组');
    }
    return w as WorldConfigEntry;
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  entries.forEach((entry, i) => {
    if (entry.comparisonOf === undefined) return;
    const authority = byId.get(entry.comparisonOf);
    if (!authority || authority.comparisonOf !== undefined) bad(i, 'comparisonOf 须指向已配置的权威世界');
  });
  return entries;
}

/**
 * 懒连接后端：第一次使用才启动子进程；连接失效后丢弃，下一次调用重新启动。
 * 对 Registry 来说它就是一个普通 WorldBackend，对任何协议实现都通用。
 */
export class LazyWorldBackend implements WorldBackend {
  private inner: WorldBackend | null = null;
  private connecting: Promise<WorldBackend> | null = null;
  private readonly launch: () => Promise<WorldBackend>;

  constructor(launch: () => Promise<WorldBackend>) {
    this.launch = launch;
  }

  /** subscribe 始终存在；是否真支持由能力档位决定，Registry 先按档位拦截 */
  subscribe = (req: SubscribeRequest): Promise<SubscribeResult> =>
    this.run((b) => {
      if (!b.subscribe) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不支持事件订阅');
      return b.subscribe(req);
    });

  /** query 同 subscribe：始终存在，是否真支持由卡片决定，Registry 先按卡片拦截 */
  query = (req: QueryRequest): Promise<QueryResult> =>
    this.run((b) => {
      if (!b.query) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界未提供命名查询');
      return b.query(req);
    });

  capabilities(): Promise<WorldCapabilities> {
    return this.run((b) => b.capabilities());
  }

  observe(req: ObserveRequest): Promise<ObserveResult> {
    return this.run((b) => b.observe(req));
  }

  async close(): Promise<void> {
    const b = this.inner;
    const pending = this.connecting;
    this.inner = null;
    this.connecting = null;
    if (b) {
      await b.close();
    } else if (pending) {
      await pending.then((conn) => conn.close()).catch(() => {});
    }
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
    if (!this.connecting) {
      const p = this.launch().then(
        (b) => {
          if (this.connecting === p) {
            this.inner = b;
          } else {
            void b.close().catch(() => {});
          }
          return b;
        },
        (e) => {
          if (this.connecting === p) this.connecting = null;
          throw e;
        },
      );
      this.connecting = p;
    }
    return this.connecting;
  }
}

/** 子进程环境：显式 env + 按名字从宿主环境取的变量；其余一概不传。 */
function childEnv(e: StdioWorldEntry): Record<string, string> {
  const env: Record<string, string> = { ...(e.env ?? {}) };
  for (const name of e.envFromHost ?? []) {
    const v = process.env[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}

export interface WorldConfigMeta {
  path: string;
  exists: boolean;
  source: 'env' | 'discovered' | 'default';
}

const TOKEN_FILE = () =>
  process.env.AGENTPOD_WORLD_TOKENS_FILE?.trim() ||
  path.join(path.dirname(resolveWorldConfigFile().path), '.agentpod_world_tokens.json');

function loadStoredWorldTokens(): Record<string, string> {
  try {
    const file = TOKEN_FILE();
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function saveStoredWorldTokens(patch: Record<string, string>): void {
  const entries = Object.entries(patch).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string' && v.trim());
  if (entries.length === 0) return;
  const file = TOKEN_FILE();
  const merged = { ...loadStoredWorldTokens() };
  for (const [k, v] of entries) merged[k] = v.trim();
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
}

export function resolveWorldToken(tokenEnv?: string): string | undefined {
  if (!tokenEnv) return undefined;
  const fromEnv = process.env[tokenEnv]?.trim();
  if (fromEnv) return fromEnv;
  return loadStoredWorldTokens()[tokenEnv];
}

/**
 * 按配置项建立一条到世界服务的连接：stdio 启动子进程，HTTP 完成握手。
 * 懒连接和连接测试共用这一处，保证两者连接方式完全一致。
 * 令牌只在这里从环境变量或受保护的运行时令牌文件取出，立刻交给 HTTP 传输，不经过任何别的变量或日志。
 */
export async function openCaller(e: WorldConfigEntry): Promise<McpToolCaller> {
  if (isHttpEntry(e)) {
    const token = resolveWorldToken(e.tokenEnv);
    if (e.tokenEnv && !token) throw new WorldError('WORLD_UNAVAILABLE', '访问令牌所需的环境变量未设置（请检查 tokenEnv 配置）'); // 不带变量名：这句会展示在设置页
    return McpHttpCaller.connect(e.url, { token });
  }
  return McpStdioCaller.spawn(e.command, e.args, { env: childEnv(e) });
}

/** 按配置项建立后端：只有 mcp-world，能力来自服务端的 world.describe（列清单会建立连接）。 */
export function backendFor(e: WorldConfigEntry): WorldBackend {
  return new LazyWorldBackend(async () => new McpWorldClient(await openCaller(e)));
}

// ───────────── 配置文件定位与进程内单例 ─────────────

const isInsideTmpDir = (dir: string): boolean => {
  try {
    const resolvedDir = fs.realpathSync(dir);
    const resolvedTmp = fs.realpathSync(os.tmpdir());
    return resolvedDir === resolvedTmp || resolvedDir.startsWith(resolvedTmp + path.sep);
  } catch {
    return false;
  }
};

/**
 * 定位 .agentpod_worlds.json：
 *  1. 优先读取 AGENTPOD_WORLDS_FILE 环境变量；
 *  2. 否则按常见部署目录顺序探测（当前目录、config/、上级目录、应用根目录、/data、/srv/agentpod）；
 *  3. 当工作目录位于系统临时目录（测试隔离）时仅检查当前临时目录及 config/，不越界探测宿主文件。
 */
export function resolveWorldConfigFile(): WorldConfigMeta {
  const envPath = process.env.AGENTPOD_WORLDS_FILE?.trim();
  if (envPath) {
    const resolved = path.resolve(process.cwd(), envPath);
    return { path: resolved, exists: fs.existsSync(resolved), source: 'env' };
  }

  const cwd = process.cwd();
  const candidates = [
    path.resolve(cwd, '.agentpod_worlds.json'),
    path.resolve(cwd, 'config', '.agentpod_worlds.json'),
  ];
  if (!isInsideTmpDir(cwd)) {
    candidates.push(
      path.resolve(cwd, '..', '.agentpod_worlds.json'),
      path.resolve(import.meta.dirname, '..', '..', '.agentpod_worlds.json'),
      path.join('/data', '.agentpod_worlds.json'),
      path.join('/srv/agentpod', '.agentpod_worlds.json'),
    );
  }

  const seen = new Set<string>();
  for (const c of candidates) {
    if (seen.has(c)) continue;
    seen.add(c);
    try {
      if (fs.existsSync(c)) return { path: c, exists: true, source: 'discovered' };
    } catch {
      /* 忽略不可访问目录 */
    }
  }

  const fallback = path.resolve(cwd, '.agentpod_worlds.json');
  return { path: fallback, exists: false, source: 'default' };
}

let registry: WorldRegistry | null = null;
let loadError: string | null = null;
let loadedEntries: WorldConfigEntry[] = [];
let loadedMeta: WorldConfigMeta | null = null;
let reloading: Promise<WorldRegistry> | null = null;

function buildWorldRegistryFromDisk(): { reg: WorldRegistry; entries: WorldConfigEntry[]; error: string | null; meta: WorldConfigMeta } {
  const next = new WorldRegistry(new FileWorldPolicy(policyFilePath()));
  const meta = resolveWorldConfigFile();
  let entries: WorldConfigEntry[] = [];
  let error: string | null = null;
  try {
    if (meta.exists) {
      entries = parseWorldConfig(JSON.parse(fs.readFileSync(meta.path, 'utf8')));
      for (const e of entries) {
        next.register({ worldId: e.id, label: e.label, backend: backendFor(e), comparisonOf: e.comparisonOf, domain: e.domain });
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    console.warn(`[world] 世界清单加载失败：${error}`);
  }
  return { reg: next, entries, error, meta };
}

/** 读取配置并建立注册表；配置文件不存在返回空注册表；配置有误时返回空注册表并记录原因（不拖垮服务）。 */
export function getWorldRegistry(): WorldRegistry {
  if (registry) return registry;
  const built = buildWorldRegistryFromDisk();
  registry = built.reg;
  loadedEntries = built.entries;
  loadError = built.error;
  loadedMeta = built.meta;
  return registry;
}

/**
 * 重新读取 .agentpod_worlds.json 并重建世界注册表，同时关闭旧连接，
 * 让后续探测/调用对 MOM-MCP 等世界适配器执行全新的握手与能力发现。
 */
export async function reloadWorldRegistry(): Promise<WorldRegistry> {
  if (reloading) return reloading;
  reloading = (async () => {
    const prev = registry;
    const built = buildWorldRegistryFromDisk();
    registry = built.reg;
    loadedEntries = built.entries;
    loadError = built.error;
    loadedMeta = built.meta;
    if (prev) await prev.close().catch(() => {});
    return registry;
  })().finally(() => {
    reloading = null;
  });
  return reloading;
}

/**
 * 将发现并确认的远端 HTTP 世界（MOM-MCP）写入或更新到定位到的 .agentpod_worlds.json，
 * 若提供了访问令牌则写入受保护的 .agentpod_world_tokens.json（0600），绝不把明文令牌写入配置文件，
 * 随后原子落盘并热重载世界注册表。
 */
export async function saveDiscoveredHttpWorlds(
  incoming: HttpWorldEntry[],
  tokenPatch?: Record<string, string>,
): Promise<WorldRegistry> {
  if (incoming.length === 0) throw new WorldError('INVALID_ARGUMENT', '至少需要选择一个要接入的世界');
  const meta = resolveWorldConfigFile();
  let existingWorlds: WorldConfigEntry[] = [];
  if (meta.exists) {
    const raw = JSON.parse(fs.readFileSync(meta.path, 'utf8'));
    existingWorlds = parseWorldConfig(raw);
  }

  const nextWorlds = [...existingWorlds];
  for (const item of incoming) {
    const clean: HttpWorldEntry = {
      id: item.id,
      label: item.label,
      type: 'mcp-world',
      url: item.url,
      ...(item.tokenEnv ? { tokenEnv: item.tokenEnv } : {}),
      ...(item.domain ? { domain: item.domain } : {}),
      ...(item.comparisonOf ? { comparisonOf: item.comparisonOf } : {}),
    };
    const idx = nextWorlds.findIndex((w) => w.id === clean.id);
    if (idx >= 0) nextWorlds[idx] = clean;
    else nextWorlds.push(clean);
  }

  // 落盘前完整校验，阻止非法 id / url / 重复 / 域配置污染文件
  parseWorldConfig({ worlds: nextWorlds });

  if (tokenPatch && Object.keys(tokenPatch).length > 0) {
    saveStoredWorldTokens(tokenPatch);
  }

  const dir = path.dirname(meta.path);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${meta.path}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ worlds: nextWorlds }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, meta.path);
  if (process.platform !== 'win32') fs.chmodSync(meta.path, 0o600);

  return reloadWorldRegistry();
}

/** 是否有至少一个已连接的世界：决定 world 工具是否出现在模型工具面里。全部断开等于没有世界。 */
export function hasConfiguredWorlds(): boolean {
  return getWorldRegistry().activeSize() > 0;
}

/** 配置项（含命令与环境变量）：只给服务端内部用（如连接测试），绝不返回给前端。 */
export function getWorldConfigEntry(id: string): WorldConfigEntry | undefined {
  getWorldRegistry();
  return loadedEntries.find((e) => e.id === id);
}

/** 返回当前定位到的配置文件元信息（不含世界内部命令与凭据）。 */
export function getWorldConfigMeta(): WorldConfigMeta {
  return loadedMeta ?? resolveWorldConfigFile();
}

export function worldConfigError(): string | null {
  return loadError;
}

/** 测试用：重置单例。 */
export function resetWorldRegistryForTests(): void {
  void registry?.close();
  registry = null;
  loadError = null;
  loadedEntries = [];
  loadedMeta = null;
  reloading = null;
}
