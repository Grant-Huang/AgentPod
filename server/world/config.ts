/**
 * 世界清单配置与懒连接。
 *
 * 配置文件 `.agentpod_worlds.json`（已 gitignore，凭据不进仓库）：
 * {
 *   "worlds": [
 *     {
 *       "id": "mes",                       // 世界 ID：模型调用工具时用它
 *       "label": "制造运营",                 // 给人看的名字
 *       "type": "mcp-world",               // World Protocol 服务（如 MOM-MCP），见 docs/WORLD_PROTOCOL.md
 *       "domain": "mes",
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
 *       "id": "mes", "label": "制造运营", "type": "mcp-world",
 *       "domain": "mes",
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
import { createHmac, randomBytes } from 'node:crypto';
import { restrictToOwner } from '../jsonFile.ts';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { WorldBackend } from './backend.ts';
import { WorldError } from './errors.ts';
import { worldDomainLabel, isKnownWorldDomain, WORLD_DOMAINS } from '../../src/shared/worldDomains.ts';
import { checkWorldUrl, McpHttpCaller } from './httpCaller.ts';
import type { McpToolCaller } from './mcpCommon.ts';
import type { EvidencePack, EvidencePage, EvidenceRequestItem } from './evidence.ts';
import type { EvidenceReadRequest } from './wire.ts';
import { checkProtocolTools, McpWorldClient } from './protocolClient.ts';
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
  /**
   * 管理员声明这条连接所属的业务域（目录见 src/shared/worldDomains.ts）。
   * 有详细卡片的世界以卡片为准，两者不一致就拒绝使用；基础卡片必须显式声明业务域，否则仅供诊断。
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

/** 远端服务（Streamable HTTP）。tokenEnv 优先取环境变量，再查受保护的令牌文件。 */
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
    if (w.domain !== undefined && !isKnownWorldDomain(w.domain)) {
      bad(i, `domain 须为 ${WORLD_DOMAINS.map((d) => d.id).join(' / ')} 之一`);
    }
    if (w.type !== 'mcp-world') {
      bad(i, `type 只支持 "mcp-world"，收到 ${JSON.stringify(w.type)}`);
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

  /** 证据包两个方法同 query：是否真支持由卡片决定 */
  prepareEvidence = (items: EvidenceRequestItem[]): Promise<EvidencePack> =>
    this.run((b) => {
      if (!b.prepareEvidence) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不提供证据包');
      return b.prepareEvidence(items);
    });

  readEvidence = (req: EvidenceReadRequest): Promise<EvidencePage> =>
    this.run((b) => {
      if (!b.readEvidence) throw new WorldError('UNSUPPORTED_CAPABILITY', '该世界不提供证据包');
      return b.readEvidence(req);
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
    restrictToOwner(file);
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
export async function openCaller(e: WorldConfigEntry, candidateToken?: string): Promise<McpToolCaller> {
  if (isHttpEntry(e)) {
    const token = candidateToken ?? resolveWorldToken(e.tokenEnv);
    if (e.tokenEnv && !token) throw new WorldError('WORLD_UNAVAILABLE', '访问令牌所需的环境变量未设置（请检查 tokenEnv 配置）'); // 不带变量名：这句会展示在设置页
    return McpHttpCaller.connect(e.url, { token });
  }
  return McpStdioCaller.spawn(e.command, e.args, { env: childEnv(e) });
}

/** 按配置项建立后端：只有 mcp-world，能力来自服务端的 world.describe（列清单会建立连接）。 */
export function backendFor(e: WorldConfigEntry, candidateToken?: string): WorldBackend {
  return new LazyWorldBackend(async () => {
    const caller = await openCaller(e, candidateToken);
    candidateToken = undefined;
    const client = new McpWorldClient(caller);
    return {
      async capabilities() {
        const tools = await caller.listTools!();
        const caps = await client.capabilities();
        checkProtocolTools(caps, tools);
        return caps;
      },
      observe: (req) => client.observe(req),
      query: client.query.bind(client),
      subscribe: client.subscribe,
      prepareEvidence: (items) => client.prepareEvidence(items),
      readEvidence: (req) => client.readEvidence(req),
      close: () => client.close(),
    };
  });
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
  const meta = resolveWorldConfigFile();
  const policy = new FileWorldPolicy(policyFilePath(meta));
  const next = new WorldRegistry(policy);
  let entries: WorldConfigEntry[] = [];
  let error: string | null = null;
  try {
    if (meta.exists) {
      entries = parseWorldConfig(JSON.parse(fs.readFileSync(meta.path, 'utf8')));
      for (const e of entries) {
        next.register({ worldId: e.id, label: e.label, backend: backendFor(e), domain: e.domain });
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    console.warn(`[world] 世界清单加载失败：${error}`);
  }
  // 策略文件损坏时所有世界都停用，原因要在设置页看得到
  return { reg: next, entries, error: error ?? policy.problem(), meta };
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

const confirmationKey = randomBytes(32);
const readFile = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;

function replaceFile(file: string, content: string | null) {
  if (content === null) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomBytes(12).toString('hex');
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** 在隔离注册表内完成握手、切换和总览检查。提交区不跨 await，失败时恢复已写文件。 */
export async function bindWorld(target: HttpWorldEntry | string, token?: string, confirmation?: string) {
  const current = getWorldRegistry();
  const meta = resolveWorldConfigFile();
  const files = [meta.path, TOKEN_FILE(), policyFilePath(meta)];
  if (new Set(files.map((f) => path.resolve(f))).size !== files.length) throw new Error('配置文件路径重复');
  const before = files.map(readFile);
  const entries = before[0] === null ? [] : parseWorldConfig(JSON.parse(before[0]));
  const id = typeof target === 'string' ? target : target.id;
  const index = entries.findIndex((w) => w.id === id);
  const old = entries[index];
  const entry = typeof target === 'string' ? old : target;
  if (!entry) throw new WorldError('ACCESS_DENIED', '无权访问该世界');
  const rebind = typeof target !== 'string' && !!old;
  if (index < 0) entries.push(entry);
  else entries[index] = entry;
  parseWorldConfig({ worlds: entries });
  const key = isHttpEntry(entry) ? entry.tokenEnv : undefined;
  const next = [...before];
  if (typeof target !== 'string') next[0] = JSON.stringify({ worlds: entries }, null, 2) + '\n';
  if (token && key) {
    const stored = JSON.parse(before[1] ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('令牌文件无效');
    if (token !== resolveWorldToken(key) && (process.env[key]?.trim() ||
      entries.some((e) => e.id !== id && isHttpEntry(e) && e.tokenEnv === key))) {
      throw new WorldError('INVALID_ARGUMENT', '令牌变量已被占用，请为此连接指定独立变量');
    }
    next[1] = JSON.stringify({ ...stored, [key]: token }, null, 2);
  }

  const policy = new FileWorldPolicy(files[2], true);
  policy.setConnections({ [id]: { at: new Date().toISOString() } });
  const reg = new WorldRegistry(policy);
  try {
    for (const e of entries) {
      reg.register({ worldId: e.id, label: e.label, backend: backendFor(e, e.id === id ? token : undefined), domain: e.domain });
    }
    const result = await reg.connect(id, { replace: true });
    if (!result.ok) throw new Error('候选世界切换失败');
    const worlds = await reg.overview();
    const candidate = worlds.find((w) => w.worldId === id);
    if (candidate?.status !== 'ok' || !candidate.domain) throw new WorldError('WORLD_UNAVAILABLE', '候选世界不可用');
    const conflictWorlds = [...result.replaced];
    if (rebind) conflictWorlds.push({ worldId: id, label: old.label });
    const ticket = createHmac('sha256', confirmationKey)
      .update(JSON.stringify([files, before, target, token, candidate.domain.id, candidate.caps?.card?.source, conflictWorlds])).digest('hex');
    if (current !== registry || reloading || files.some((f, i) => readFile(f) !== before[i]) ||
        (confirmation !== undefined && confirmation !== ticket)) {
      return { ok: false, error: '绑定状态已变化，请刷新后重新确认' } as const;
    }
    if (conflictWorlds.length && !confirmation) {
      const domain = { id: candidate.domain.id, label: worldDomainLabel(candidate.domain.id) };
      return { ok: false, needsReplace: true, domain, conflictWorlds, confirmation: ticket,
        error: '请确认替换原有来源' } as const;
    }

    next[2] = policy.stagedContent();
    const written: number[] = [];
    try {
      for (const i of [1, 0, 2]) {
        if (next[i] === before[i]) continue;
        replaceFile(files[i], next[i]);
        written.push(i);
      }
    } catch (e) {
      for (const i of written.reverse()) replaceFile(files[i], before[i]);
      throw e;
    }
    policy.activate();
    registry = reg;
    loadedEntries = entries;
    loadedMeta = resolveWorldConfigFile();
    loadError = null;
    void current.close().catch(() => {});
    return { ok: true, worlds, replaced: result.replaced } as const;
  } finally {
    if (registry !== reg) await reg.close().catch(() => {});
  }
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
