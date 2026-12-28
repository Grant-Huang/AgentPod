import { traceStage } from './observability.ts';
import type { ReadEvidence } from '../src/shared/worldEvidence.ts';
/**
 * 制造运营工作桌面存储、单激活版本管理与受控桥接执行器。
 * 持久化文件：`.agentpod_desktops.json`（已 gitignore）。
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  computeManifestDiff,
  DESKTOP_WRITE_NOT_ENABLED_CODE,
  DESKTOP_WRITE_NOT_ENABLED_MESSAGE,
  type DesktopArchiveReason,
  type DesktopCategory,
  type DesktopInvokeRequest,
  type DesktopInvokeResult,
  type DesktopManifest,
  type DesktopManifestDiff,
  type DesktopOperationBinding,
  type DesktopSolidifyPreviousBehavior,
  type DesktopSummary,
  type DesktopVersion,
  type DesktopWorldOperation,
  type DesktopWorldOption,
  type OperationsDesktop,
} from '../src/shared/desktopTypes.ts';
import { effectiveMinIntervalSec, getDesktopInvokeThrottle, paramsFingerprint, SourceBudgetError } from './desktopThrottle.ts';
import { timeContextToWire } from '../src/shared/worldTime.ts';
import { getWorldRegistry } from './world/config.ts';
import { WorldError } from './world/errors.ts';
import { manifestListKey, readRemainingPages, type Args, type PageInterruption } from './queryPages.ts';
import { fillUpstreamArguments, takesOnlyOne, type UpstreamResult } from './upstreamArgs.ts';
import { ReferenceLedger } from './world/queryGuard.ts';
import type { SourceReadGate, WorldRegistry } from './world/registry.ts';
import type { WorldTimeContext } from './world/types.ts';

/** 桌面桥接结果上的时间字段：透传 time_context，盖本机真正收到数据的时间（共用结果时不是当前时间）。 */
function desktopTimeFields(r: { timeBase?: string; asOf?: string; clock?: number; timeContext?: WorldTimeContext }, receivedAt?: string) {
  return {
    ...(r.timeBase ? { time_base: r.timeBase } : {}),
    ...(r.asOf !== undefined ? { as_of: r.asOf } : {}),
    ...(r.clock !== undefined ? { clock: r.clock } : {}),
    ...(r.timeContext ? { time_context: timeContextToWire(r.timeContext) } : {}),
    received_at: receivedAt ?? new Date().toISOString(),
  };
}

/** 客户端请求的版本号只当提示：必须是正整数且不过大，否则当作没有 */
function sanitizeRequestedVersion(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100000 ? v : 0;
}

export class DesktopStoreError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    status: number,
    code: string,
    message: string,
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface DesktopStoreFile {
  version: 1;
  desktops: OperationsDesktop[];
}

type DesktopPatch = Partial<Pick<OperationsDesktop, 'name' | 'description' | 'pinned' | 'category'>>;

export const desktopFilePath = (): string =>
  process.env.AGENTPOD_DESKTOPS_FILE || path.resolve(process.cwd(), '.agentpod_desktops.json');

const makeId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

/** 读世界总览最多等这么久；超时就不标注，不能让一个慢世界拖住整个桌面列表 */
const AFFECTED_WORLDS_TIMEOUT_MS = 3000;

/**
 * 给桌面列表标注「绑定的世界当前不可用」（issue #121）。
 * 世界清单变化（业务域冲突、服务不可用、被移出配置）后，已固化桌面的绑定调用会被拒绝，页面只看到面板读不到数据；
 * 这里把原因带到列表上，让界面能说清是哪个世界、为什么。只读判断，不改任何调用行为：
 * 仍然由 WorldRegistry 在调用时做权威拦截。读不到总览时原样返回，不让标注失败影响桌面列表。
 */
export async function withAffectedWorlds(list: DesktopSummary[], reg: Pick<WorldRegistry, 'overview'>): Promise<DesktopSummary[]> {
  if (!list.some((d) => d.worldIds.length > 0)) return list; // 没有绑定世界的桌面不必探测
  let overview: Awaited<ReturnType<WorldRegistry['overview']>>;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), AFFECTED_WORLDS_TIMEOUT_MS);
    });
    try {
      overview = await Promise.race([reg.overview(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return list;
  }
  const byId = new Map(overview.map((w) => [w.worldId, w]));
  return list.map((d) => {
    const affectedWorlds = d.worldIds.flatMap((worldId) => {
      const w = byId.get(worldId);
      if (!w) return [{ worldId, label: worldId, reason: '该世界已不在外部世界配置中' }];
      if (w.status === 'ok') return [];
      return [{ worldId, label: w.label, reason: w.reason || (w.status === 'conflict' ? '业务域冲突' : '世界服务当前不可用') }];
    });
    return affectedWorlds.length > 0 ? { ...d, affectedWorlds } : d;
  });
}

export function toDesktopSummary(d: OperationsDesktop): DesktopSummary {
  const active = d.versions.find((v) => v.id === d.activeVersionId) ?? null;
  const manifest = active?.manifest;
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category,
    pinned: d.pinned,
    builtInSample: d.builtInSample,
    archived: Boolean(d.archived),
    archivedAt: d.archivedAt,
    archiveReason: d.archiveReason,
    replacedByDesktopId: d.replacedByDesktopId,
    activeVersionId: d.activeVersionId,
    activeVersionNumber: active?.versionNumber ?? null,
    activeVersionStarred: Boolean(active?.starred),
    hasWriteOps: Boolean(manifest?.operations.some((o) => o.access === 'write')),
    worldIds: [...(manifest?.worldIds ?? [])],
    intents: [...(manifest?.intents ?? [])],
    acceptsParams: [...(manifest?.acceptsParams ?? [])],
    versionCount: d.versions.length,
    updatedAt: d.updatedAt,
  };
}

export class DesktopStore {
  private savedDesktops: OperationsDesktop[] | null = null;
  private readonly file: string | null;

  constructor(file: string | null = desktopFilePath()) {
    this.file = file;
  }

  private get desktops(): OperationsDesktop[] {
    return this.savedDesktops ??= this.load();
  }

  private load(): OperationsDesktop[] {
    if (!this.file) return [];
    let contents: string;
    try {
      contents = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      // lstat 区分缺失文件与目标丢失的符号链接；后者也应保留。
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        try {
          fs.lstatSync(this.file);
        } catch (statError) {
          if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return [];
        }
      }
      throw new DesktopStoreError(503, 'DESKTOP_STORE_UNREADABLE', '工作桌面文件读取失败，请检查文件和目录权限后重试。');
    }
    try {
      const raw = JSON.parse(contents) as DesktopStoreFile;
      if (raw?.version === 1 && Array.isArray(raw.desktops) && raw.desktops.every((d) =>
        d && typeof d.id === 'string' && typeof d.name === 'string' && typeof d.updatedAt === 'string' &&
        Array.isArray(d.versions) && d.versions.every((v) =>
          v && typeof v.id === 'string' && Number.isInteger(v.versionNumber) &&
          typeof v.html === 'string' && Array.isArray(v.manifest?.operations) &&
          v.manifest.operations.every((op) => op && typeof op.id === 'string') &&
          Array.isArray(v.manifest.worldIds) && Array.isArray(v.manifest.intents) && Array.isArray(v.manifest.acceptsParams)
        ) && (d.activeVersionId === null || d.versions.some((v) => v.id === d.activeVersionId))
      )) return raw.desktops;
    } catch {
      // 解析失败与结构不合法都保留原文件，修复文件后可直接重试。
    }
    throw new DesktopStoreError(503, 'DESKTOP_STORE_INVALID', '工作桌面文件损坏或格式无效，请从备份恢复后重试。');
  }

  private commit(desktops: OperationsDesktop[]): void {
    if (this.file) {
      let stagingDir: string | undefined;
      try {
        const dir = path.dirname(this.file);
        fs.mkdirSync(dir, { recursive: true });
        stagingDir = fs.mkdtempSync(path.join(dir, '.desktop-save-'));
        const tmp = path.join(stagingDir, 'desktops.json');
        const payload: DesktopStoreFile = { version: 1, desktops };
        fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, this.file);
      } catch {
        throw new DesktopStoreError(503, 'DESKTOP_STORE_SAVE_FAILED', '保存工作桌面失败，请检查磁盘空间和目录权限后重试。');
      } finally {
        if (stagingDir) {
          try {
            fs.rmSync(stagingDir, { recursive: true, force: true });
          } catch {
            console.warn('[desktop] 无法清理保存工作桌面时创建的临时目录');
          }
        }
      }
    }
    this.savedDesktops = desktops;
  }

  /** 活跃工作桌面清单（不包含已归档进入历史库的桌面） */
  list(): DesktopSummary[] {
    return this.desktops
      .filter((d) => !d.archived)
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map(toDesktopSummary);
  }

  /** 个人历史桌面库（已归档条目，日常工作区不可见，可随时恢复捞回） */
  listArchived(): DesktopSummary[] {
    return this.desktops
      .filter((d) => Boolean(d.archived))
      .sort((a, b) => (b.archivedAt || b.updatedAt).localeCompare(a.archivedAt || a.updatedAt))
      .map(toDesktopSummary);
  }

  get(id: string): OperationsDesktop | null {
    const desktop = this.desktops.find((d) => d.id === id);
    return desktop ? structuredClone(desktop) : null;
  }

  findActivation(key: string) {
    const desktop = this.desktops.find(d => d.versions.some(v => v.activation?.key === key));
    return desktop && structuredClone(desktop);
  }

  private buildActive(input: {
    activation?: DesktopVersion['activation'];
    name: string;
    description: string;
    category: DesktopCategory;
    html: string;
    manifest: DesktopManifest;
    summary: string;
    prompt: string;
    title?: string;
    star?: boolean;
    builtInSample?: boolean;
    /** 设计会话里该候选的版本号；采纳为桌面版本号（空出的号如实保留） */
    versionNumber?: number;
  }): OperationsDesktop {
    const now = new Date().toISOString();
    const version: DesktopVersion = {
      id: makeId('ver'),
      versionNumber: Math.max(1, sanitizeRequestedVersion(input.versionNumber)),
      status: 'solidified',
      starred: Boolean(input.star),
      title: input.title?.trim() || input.name.trim() || 'v1 初始版本',
      summary: input.summary || '初始生成版本',
      prompt: input.prompt,
      html: input.html,
      manifest: structuredClone(input.manifest),
      ...(input.activation ? { activation: input.activation } : {}),
      createdAt: now,
      solidifiedAt: now,
    };
    return {
      id: makeId('desk'),
      name: input.name.trim() || '未命名工作桌面',
      description: input.description.trim(),
      category: input.category,
      pinned: false,
      builtInSample: input.builtInSample,
      activeVersionId: version.id,
      versions: [version],
      createdAt: now,
      updatedAt: now,
    };
  }

  /** 新建并直接生效一个桌面，候选版本只存在于设计会话里。 */
  createActive(input: Parameters<DesktopStore['buildActive']>[0]): OperationsDesktop {
    const desktop = this.buildActive(input);
    this.commit([desktop, ...this.desktops]);
    return structuredClone(desktop);
  }

  private commitUpdate(desktop: OperationsDesktop, archivedDesktop?: OperationsDesktop): void {
    const next = this.desktops.map((saved) => saved.id === desktop.id ? desktop : saved);
    this.commit(archivedDesktop ? [archivedDesktop, ...next] : next);
  }

  /**
   * 用新内容替换已有桌面的激活版本，并计算权限 Diff。
   * 不在桌面内部维护多版本历史栈：旧版本按用户选择归档进历史库（独立桌面条目）或直接丢弃。
   */
  replaceActive(
    desktopId: string,
    input: { composition?:DesktopVersion['composition']; activation?: DesktopVersion['activation']; html: string; manifest: DesktopManifest; summary: string; prompt: string; versionNumber?: number },
    opts?: { title?: string; star?: boolean; previousBehavior?: DesktopSolidifyPreviousBehavior; metadata?: DesktopPatch },
  ): {
    desktop: OperationsDesktop;
    version: DesktopVersion;
    diff: DesktopManifestDiff;
    archivedDesktop?: OperationsDesktop;
  } {
    const d = this.get(desktopId);
    if (!d) throw new DesktopStoreError(404, 'NOT_FOUND', '工作桌面不存在');
    Object.assign(d, opts?.metadata);

    const prevActive = d.versions.find((v) => v.id === d.activeVersionId) ?? null;
    const diff = computeManifestDiff(prevActive?.manifest, input.manifest);
    const now = new Date().toISOString();
    const previousBehavior: DesktopSolidifyPreviousBehavior = opts?.previousBehavior ?? 'archive';
    // 取"请求的版本号"与"最新版本+1"中较大者：两个设计会话撞号时不会产生重复版本号
    const nextNumber = Math.max(Math.max(0, ...d.versions.map((v) => v.versionNumber)) + 1, sanitizeRequestedVersion(input.versionNumber));

    let archivedDesktop: OperationsDesktop | undefined;
    if (prevActive && previousBehavior === 'archive') {
      const archivedVer: DesktopVersion = {
        ...prevActive,
        id: makeId('ver'),
        starred: false,
      };
      archivedDesktop = {
        id: makeId('desk'),
        name: d.name,
        description: prevActive.summary || d.description,
        category: d.category,
        pinned: false,
        archived: true,
        archivedAt: now,
        archiveReason: 'replaced',
        replacedByDesktopId: d.id,
        activeVersionId: archivedVer.id,
        versions: [archivedVer],
        createdAt: prevActive.createdAt || d.createdAt,
        updatedAt: prevActive.solidifiedAt || prevActive.createdAt || now,
      };
    }

    const solidified: DesktopVersion = {
      ...(input.composition ? {composition:structuredClone(input.composition)} : {}),
      id: makeId('ver'),
      versionNumber: nextNumber,
      status: 'solidified',
      starred: Boolean(opts?.star),
      title: opts?.title?.trim() || d.name,
      summary: input.summary || 'G-UI 设计迭代固化',
      prompt: input.prompt,
      html: input.html,
      manifest: structuredClone(input.manifest),
      ...(input.activation ? { activation: input.activation } : {}),
      createdAt: now,
      solidifiedAt: now,
    };

    d.versions = [solidified];
    d.activeVersionId = solidified.id;
    d.archived = false;
    delete d.archivedAt;
    delete d.archiveReason;
    delete d.replacedByDesktopId;
    d.updatedAt = now;
    this.commitUpdate(d, archivedDesktop);
    return structuredClone({ desktop: d, version: solidified, diff, ...(archivedDesktop ? { archivedDesktop } : {}) });
  }

  /** 将桌面归档进入个人历史桌面库（工作区清单不可见，可随时恢复） */
  archiveDesktop(
    desktopId: string,
    reason: DesktopArchiveReason = 'manual',
    replacedByDesktopId?: string,
  ): OperationsDesktop {
    const d = this.get(desktopId);
    if (!d) throw new DesktopStoreError(404, 'NOT_FOUND', '工作桌面不存在');
    const now = new Date().toISOString();
    d.archived = true;
    d.archivedAt = now;
    d.archiveReason = reason;
    if (replacedByDesktopId) {
      d.replacedByDesktopId = replacedByDesktopId;
    } else {
      delete d.replacedByDesktopId;
    }
    d.pinned = false;
    d.updatedAt = now;
    this.commitUpdate(d);
    return structuredClone(d);
  }

  /** 从个人历史桌面库捞回恢复至活跃工作桌面清单 */
  restoreDesktop(desktopId: string): OperationsDesktop {
    const d = this.get(desktopId);
    if (!d) throw new DesktopStoreError(404, 'NOT_FOUND', '工作桌面不存在');
    d.archived = false;
    delete d.archivedAt;
    delete d.archiveReason;
    delete d.replacedByDesktopId;
    d.updatedAt = new Date().toISOString();
    this.commitUpdate(d);
    return structuredClone(d);
  }

  patchDesktop(
    desktopId: string,
    patch: DesktopPatch,
  ): OperationsDesktop {
    const d = this.get(desktopId);
    if (!d) throw new DesktopStoreError(404, 'NOT_FOUND', '工作桌面不存在');
    if (typeof patch.name === 'string' && patch.name.trim()) d.name = patch.name.trim();
    if (typeof patch.description === 'string') d.description = patch.description.trim();
    if (typeof patch.pinned === 'boolean') d.pinned = patch.pinned;
    if (patch.category) d.category = patch.category;
    d.updatedAt = new Date().toISOString();
    this.commitUpdate(d);
    return structuredClone(d);
  }

  deleteDesktop(desktopId: string): boolean {
    const current = this.desktops;
    const next = current.filter((d) => d.id !== desktopId);
    if (next.length === current.length) return false;
    this.commit(next);
    return true;
  }

  /** 仅供内部桥接验收构造测试页面。用户入口统一走设计会话。 */
  createStarterPack(worlds: DesktopWorldOption[]): OperationsDesktop[] {
    if (worlds.length > 0) {
      const candidates = worlds.map((world) => ({
        world,
        classified: world.operations.map((operation) => ({ operation, reason: starterBlockReason(operation) })),
      }));
      const { world: w, classified } = candidates.find(({ world, classified }) =>
        !world.unavailable && classified.some(({ reason }) => !reason)
      ) ?? candidates.find(({ world }) => !world.unavailable) ?? candidates[0];
      const readOps = w.unavailable ? [] : classified.filter(({ reason }) => !reason).slice(0, 6).map(({ operation }) => operation);
      const bindings: DesktopOperationBinding[] = readOps.map((o) => ({
        id: o.id,
        worldId: w.worldId,
        operationId: o.id,
        label: o.label,
        mode: o.kind === 'query' ? 'query' : 'observe_list',
        objectType: o.objectType,
        access: 'read',
      }));
      const notes = w.unavailable
        ? [w.reason || '世界服务当前不可用，请在设置中检查连接。']
        : classified.flatMap(({ operation, reason }) => reason ? [`${operation.label}：${reason}`] : []);
      const d = this.createActive({
        name: `${w.label} · 实时运营看板`,
        description: `直连 World「${w.label}」(${w.source || w.worldId}) 的零 LLM 实时观测桌面`,
        category: 'oee',
        prompt: `为世界 ${w.label} 生成实时只读运营看板`,
        summary: `直连 ${w.label}，绑定 ${bindings.length} 个只读操作`,
        manifest: {
          worldIds: bindings.length ? [w.worldId] : [],
          operations: bindings,
          intents: ['world_overview'],
          acceptsParams: [],
          refreshIntervalSec: 0,
        },
        html: buildLiveWorldStarterHtml(w.label, readOps, notes),
      });
      return [d];
    }

    return [];
  }
}

/** 运行态每个桌面 Tab 会话的引用账本缓存（供 World query from_operation/from_field 核对） */
const registryLedgers = new WeakMap<WorldRegistry, Map<string, { at: number; refs: ReferenceLedger }>>();

function getRunLedger(reg: WorldRegistry, key: string): ReferenceLedger {
  let ledgerMap = registryLedgers.get(reg);
  if (!ledgerMap) {
    ledgerMap = new Map();
    registryLedgers.set(reg, ledgerMap);
  }
  const now = Date.now();
  for (const [k, v] of ledgerMap) {
    if (now - v.at > 6 * 3600 * 1000) ledgerMap.delete(k);
  }
  let entry = ledgerMap.get(key);
  if (!entry) {
    const fresh = { at: now, refs: new ReferenceLedger() };
    ledgerMap.set(key, fresh);
    return fresh.refs;
  }
  entry.at = now;
  return entry.refs;
}

/**
 * 桌面宿主机受控桥接执行器（先校验白名单，再按 mode 拦截写操作或直连 WorldRegistry）：
 *  - 写操作：开发态（preview）拦截并返回 Dry-run JSON 预览；运行态（runtime）在 Phase 1 明确拒绝
 *  - 读操作：全部经 WorldRegistry 执行（含 Policy 收窄、Schema 校验、ReferenceLedger 引用核对）
 */
function desktopEvidence(r: ReadEvidence & { truncated?: boolean }) {
  const { scope, sourceFingerprint, sourceChanged, readSession, pageLimit, truncated } = r;
  return { scope, sourceFingerprint, sourceChanged, readSession, pageLimit, truncated };
}

export async function invokeManifestOperation(
  manifest: DesktopManifest,
  reg: WorldRegistry,
  req: DesktopInvokeRequest,
  ledgerScope = 'preview',
  fresh = false,
): Promise<{ status: number; body: DesktopInvokeResult }> {
  const exact = manifest.operations.filter((o) => o.id === req.bindingId);
  const candidates = exact.length ? exact : manifest.operations.filter((o) => o.operationId === req.bindingId);
  const binding = candidates.length === 1 ? candidates[0] : undefined;
  if (!binding) {
    return {
      status: 403,
      body: {
        ok: false,
        code: 'ACCESS_DENIED',
        error: candidates.length > 1
          ? `操作「${req.bindingId}」匹配多个绑定，请使用唯一的绑定 ID`
          : `操作「${req.bindingId}」未在本桌面 Manifest 白名单中声明，已拦截`,
      },
    };
  }

  const rawParams = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {};

  if (binding.access === 'write' || binding.mode === 'write') {
    if (req.mode === 'preview') {
      return {
        status: 200,
        body: {
          ok: true,
          dryRun: true,
          payloadPreview: {
            worldId: binding.worldId,
            operationId: binding.operationId,
            label: binding.label,
            arguments: rawParams,
            note: '开发态预览拦截：已验证参数收集结构，请核对字段映射无误后再固化。',
          },
        },
      };
    }
    return {
      status: 403,
      body: {
        ok: false,
        code: DESKTOP_WRITE_NOT_ENABLED_CODE,
        error: DESKTOP_WRITE_NOT_ENABLED_MESSAGE,
      },
    };
  }

  const rawObjectId = rawParams.object_id === undefined ? rawParams.id : rawParams.object_id;
  const objectId = typeof rawObjectId === 'string' && rawObjectId.trim() ? rawObjectId : undefined;
  if (binding.mode === 'observe_get' && objectId === undefined) {
    return { status: 400, body: { ok: false, code: 'INVALID_ARGUMENT', error: '请先选择要读取的对象，并传入非空的 object_id 或 id。' } };
  }

  // 频率限制：只作用于真正会打到外部世界的读调用（上面的白名单拒绝与写操作拒绝/Dry-run 不消耗额度）
  const throttle = getDesktopInvokeThrottle();
  const page = [`${ledgerScope}:${req.runSessionId || 'default'}`, binding.id, paramsFingerprint(rawParams)] as const;
  const rateLimited = (error: string, retryAfterSec: number): { status: number; body: DesktopInvokeResult } => ({
    status: 429,
    body: { ok: false, code: 'RATE_LIMITED', error: `${error}，请 ${retryAfterSec} 秒后再试`, retry_after_sec: retryAfterSec },
  });
  const allowed = throttle.check(...page, effectiveMinIntervalSec(manifest.refreshIntervalSec));
  if (allowed.ok === false) {
    return rateLimited(
      allowed.reason === 'identical' ? '刷新过于频繁：相同调用至少间隔一段时间' : '调用过于频繁：该操作每分钟调用次数已达上限',
      allowed.retryAfterSec,
    );
  }

  // 跨页面：相同读取共用结果，并限制打到来源的总量
  let receivedAt: string | undefined;
  // 一次对外读取。碰到总量上限时抛出限频错误本身：注册表会把它换成“世界不可用”，这里换回来。
  // 限频只跟着这一次读取走，不能记在整次调用上：一次调用可能读好几个上游，别处的限频会盖住或漏掉真正的失败原因
  const readSource = async <T>(run: (through: SourceReadGate) => Promise<T>): Promise<T> => {
    let limited: SourceBudgetError | undefined;
    try {
      return await run(async (source, call) => {
        try {
          const read = await throttle.readSource(reg, JSON.stringify([source.worldId, source.operation]), source.key, call, fresh);
          receivedAt = read.receivedAt;
          return read.value;
        } catch (e) {
          if (e instanceof SourceBudgetError) limited = e;
          throw e;
        }
      });
    } catch (e) {
      throw limited ?? e;
    }
  };

  try {
    const card = await traceStage('desktop.world.card', () => reg.card(binding.worldId));
    const sourceLabel = card ? (card.source.instance ? `${card.source.label}（${card.source.instance}）` : card.source.label) : binding.worldId;

    if (binding.mode === 'query') {
      const cleanArgs = (raw: Record<string, unknown>): Args => {
        const out: Args = {};
        for (const [k, v] of Object.entries(raw)) {
          if (Array.isArray(v)) out[k] = v;
          else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
          else throw new WorldError('INVALID_ARGUMENT', '查询参数类型不支持');
        }
        return out;
      };
      const runKey = `${ledgerScope}:${req.runSessionId || 'default'}`;
      const queryOp = (id: string) => card?.operations.find((o) => o.kind === 'query' && o.id === id);
      // 一次调用里同一上游只读一次：几个参数（含多层引用）必须来自同一份结果。
      // 不能靠 readSource 的短时共用来保证，上游耗时超过共用时间就会读第二次，拼出上游从未给出过的组合
      const upstreamReads = new Map<string, Promise<UpstreamResult>>();
      // 先替引用型必填参数读上游（可能不止一层；卡片校验已排除循环引用），再读目标。
      // 每次读取都经过 through，计入来源总量；同一页面刚读过的上游共用结果，不重复打来源。
      const readUpstream = async (upstream: DesktopOperationBinding): Promise<UpstreamResult> => {
        const confirmed = upstream.confirmedArguments ?? {};
        try {
          const { r, args, interrupted } = await readQuery(upstream, confirmed, true);
          return { data: r.data, truncated: r.truncated, args, interrupted };
        } catch (e) {
          // 出错的是上游，要写明是哪个接口，否则用户会以为是正在看的接口缺参数
          if (e instanceof WorldError && e.code === 'INVALID_ARGUMENT') throw new WorldError(e.code, `上游「${upstream.label}」：${e.message}`);
          throw e;
        }
      };
      const readQuery = async (target: DesktopOperationBinding, params: Record<string, unknown>, asUpstream = false): Promise<{ r: Awaited<ReturnType<WorldRegistry['query']>>; args: Args; interrupted?: PageInterruption }> => {
        const targetOp = queryOp(target.operationId);
        const { args, problems, transient } = await fillUpstreamArguments(
          targetOp?.parameters?.map((p) => ({ name: p.name, required: p.required, fromOperation: p.from?.operation, fromField: p.from?.field })),
          cleanArgs(params),
          async (id) => {
            // 上游也必须在本桌面的白名单里，不能借带入多读一个没有确认过的接口
            const upstream = manifest.operations.find((o) => o.mode === 'query' && o.worldId === target.worldId && o.operationId === id);
            if (!upstream) return undefined;
            let read = upstreamReads.get(upstream.id);
            if (!read) upstreamReads.set(upstream.id, (read = readUpstream(upstream)));
            return read;
          },
        );
        if (transient) {
          // 是限频导致的就按限频返回，页面会自动重试。几个上游都限频时取等得最久的：早于它重试，仍会被另一个挡住
          const limited = transient.errors.filter((e) => e instanceof SourceBudgetError).sort((x, y) => y.retryAfterSec - x.retryAfterSec)[0];
          throw limited ?? new WorldError('WORLD_UNAVAILABLE', problems.join('；'));
        }
        if (problems.length) {
          throw new WorldError('INVALID_ARGUMENT', `${problems.join('；')}。请回到设计会话核对后重新固化`);
        }
        const query = (a: Args) => traceStage('desktop.world.query', () => readSource((through) => reg.query(
          target.worldId,
          { operation: target.operationId, arguments: a },
          { refs: getRunLedger(reg, runKey), through },
        )));
        const first = await query(args);
        // 列表区块要覆盖全部对象：由宿主把同一水位的后续页读完，读不完时保留游标。
        // 区块声明里没有带入的参数，所以用带入前的参数认区块
        const listKey = asUpstream && takesOnlyOne(args) ? undefined : manifestListKey(manifest, target.worldId, target.operationId, params);
        let interrupted: PageInterruption | undefined;
        const r = listKey ? await readRemainingPages(first, args, listKey, query, Date.now, targetOp?.parameters, (i) => { interrupted = i; }) : first;
        return { r, args, interrupted };
      };
      const { r, args } = await readQuery(binding, rawParams);
      const op = queryOp(binding.operationId);
      return {
        status: 200,
        body: {
          ok: true,
          ...desktopEvidence(r),
          ...desktopTimeFields(r, receivedAt),
          source: sourceLabel,
          worldId: binding.worldId,
          maturity: op?.maturity ?? 'unknown',
          freshness: op?.freshness?.mode,
          ...(upstreamReads.size ? { upstreamReads: [...upstreamReads.keys()], resolvedArguments: args } : {}),
          data: r.data,
        },
      };
    }

    if (binding.mode === 'observe_list' || binding.mode === 'observe_get') {
      const objectType = binding.objectType || binding.operationId.split(':')[0] || String(rawParams.object_type ?? '');
      const limit =
        typeof rawParams.limit === 'number' && Number.isFinite(rawParams.limit)
          ? Math.min(Math.max(1, Math.trunc(rawParams.limit)), 100)
          : 20;
      const r = await traceStage('desktop.world.observe', () => readSource((through) => reg.observe(binding.worldId, {
        selection: { type: objectType, ...(binding.mode === 'observe_get' ? { id: objectId } : {}) },
        limit,
      }, through)));
      return {
        status: 200,
        body: {
          ok: true,
          ...desktopEvidence(r),
          ...desktopTimeFields(r, receivedAt),
          source: sourceLabel,
          worldId: binding.worldId,
          nextCursor: r.cursor,
          objects: r.objects.map((o) => ({
            type: o.ref.type,
            id: o.ref.id,
            state: o.state,
            observed_at: o.observedAt,
            ...(o.objectVersion ? { version: o.objectVersion } : {}),
          })),
        },
      };
    }

    // subscribe
    const cursor = String(rawParams.cursor ?? '');
    const limit =
      typeof rawParams.limit === 'number' && Number.isFinite(rawParams.limit)
        ? Math.min(Math.max(1, Math.trunc(rawParams.limit)), 100)
        : 20;
    const r = await traceStage('desktop.world.subscribe', () => readSource((through) => reg.subscribe(binding.worldId, { cursor, limit }, through)));
    return {
      status: 200,
      body: {
        ok: true,
        source: sourceLabel,
        worldId: binding.worldId,
        nextCursor: r.nextCursor,
        ...desktopEvidence(r),
        ...desktopTimeFields(r, receivedAt),
        events: r.events,
      },
    };
  } catch (e) {
    if (e instanceof SourceBudgetError) {
      throttle.refund(...page);
      return rateLimited('同时打开的页面过多：该来源操作每分钟调用总数已达上限', e.retryAfterSec);
    }
    if (e instanceof WorldError) {
      const httpStatus = e.code === 'ACCESS_DENIED' ? 403 : e.code === 'INVALID_CURSOR' ? 409 : e.code === 'INVALID_ARGUMENT' ? 400 : 502;
      return { status: httpStatus, body: { ok: false, code: e.code, error: e.message } };
    }
    return { status: 500, body: { ok: false, code: 'WORLD_UNAVAILABLE', error: '世界调用失败' } };
  }
}

export async function invokeDesktopOperation(
  store: DesktopStore,
  reg: WorldRegistry,
  desktopId: string,
  req: DesktopInvokeRequest,
): Promise<{ status: number; body: DesktopInvokeResult }> {
  const desktop = await traceStage('desktop.lookup', () => store.get(desktopId));
  if (!desktop) {
    return { status: 404, body: { ok: false, code: 'NOT_FOUND', error: '工作桌面不存在' } };
  }
  if (desktop.archived) {
    return {
      status: 403,
      body: { ok: false, code: 'ARCHIVED_DESKTOP', error: '该桌面已归档至个人历史桌面库，请先恢复后再运行' },
    };
  }

  // 运行态只读激活版本：版本与模式由服务端决定，不信任请求体里的 mode（预览走 /preview-invoke，且固定 Dry-run）
  const version = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
  if (!version) {
    return {
      status: 400,
      body: { ok: false, code: 'VERSION_MISSING', error: '该桌面尚未固化可运行版本' },
    };
  }

  return invokeManifestOperation(version.manifest, reg, { ...req, mode: 'runtime' }, `${desktopId}:${version.id}`);
}

let singletonStore: DesktopStore | null = null;

export function getDesktopStore(): DesktopStore {
  if (!singletonStore) singletonStore = new DesktopStore();
  return singletonStore;
}

export function resetDesktopStoreForTests(file: string | null = null): DesktopStore {
  singletonStore = new DesktopStore(file);
  return singletonStore;
}

export function getDefaultWorldRegistry(): WorldRegistry {
  return getWorldRegistry();
}

// ───────────────────── 引导示例页面生成器 ─────────────────────

function starterBlockReason(op: DesktopWorldOperation): string | undefined {
  if (op.disabledByPolicy) return '管理员已关闭此操作。';
  if (op.status === 'not_connected') return '来源未接入此项能力。';
  if (op.status === 'source_unavailable') return '来源当前不可用，请检查连接。';
  if (op.kind === 'write') return '引导页仅支持读取。';
  if (op.kind === 'subscribe') return '请先通过观测取得游标，再使用订阅。';
  if (op.kind === 'observe') {
    if (op.mode !== 'list') return '请先选择要读取的对象。';
    if (!op.objectType) return '卡片未声明要读取的对象类型。';
  }
  if (op.parameters?.some((p) => p.fromOperation)) return '请先运行前序查询取得引用。';
  const required = op.parameters?.filter((p) => p.required).map((p) => p.name);
  if (required?.length) return `请先填写参数：${required.join('、')}。`;
  return undefined;
}

function buildLiveWorldStarterHtml(worldLabel: string, operations: DesktopWorldOperation[], notes: string[]): string {
  const opsJson = JSON.stringify(operations.map((o) => ({
    id: o.id, label: o.label,
    enums: o.parameters?.filter((p) => p.enum?.length).map((p) => ({ name: p.name, values: p.enum })),
  }))).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(worldLabel)} · 实时运营看板</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 20px; }
    .hdr { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
    .title { font-size: 18px; font-weight: 700; }
    .sub { font-size: 12px; color: #64748b; margin-top: 2px; }
    .bar, #filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    select, button { font-size: 13px; border-radius: 8px; border: 1px solid #cbd5e1; padding: 7px 12px; background: #fff; color: #0f172a; }
    button.primary { background: #0f172a; color: #fff; border-color: #0f172a; cursor: pointer; }
    button.primary:disabled { opacity: 0.5; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; }
    pre { margin: 0; font-size: 12px; line-height: 1.5; background: #f8fafc; padding: 12px; border-radius: 8px; overflow: auto; max-height: 520px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <div>
        <div class="title">${escapeHtml(worldLabel)} · 直连工作台</div>
        <div class="sub" id="meta">${operations.length ? '正在准备直连读取…' : '当前没有可直接读取的操作。'}</div>
        ${operations.length ? '<div class="sub" id="readNotice" role="status"></div>' : ''}
      </div>
      ${operations.length ? `<div class="bar">
        <select id="opSelect" aria-label="读取操作"></select>
        <div id="filters"></div>
        <button class="primary" id="runBtn">立即刷新读取</button>
      </div>` : ''}
    </div>
    <div class="card">
      <pre id="out">${operations.length ? '正在准备读取。' : '请检查来源连接或操作策略，或在「重新设计」中加入操作所需的输入。'}</pre>
      ${notes.length ? `<details${operations.length ? '' : ' open'}><summary>暂不可直接读取的原因</summary><ul>${notes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')}</ul></details>` : ''}
    </div>
  </div>
  ${operations.length ? `<script>
    var OPS = ${opsJson};
    var sel = document.getElementById('opSelect');
    var filters = document.getElementById('filters');
    var btn = document.getElementById('runBtn');
    var meta = document.getElementById('meta');
    var out = document.getElementById('out');
    var readNotice = document.getElementById('readNotice');
    var hasData = false;
    OPS.forEach(function(o){
      var opt = document.createElement('option');
      opt.value = o.id;
      opt.textContent = o.label;
      sel.appendChild(opt);
    });
    var selectedFilters = [];
    function showFilters() {
      filters.replaceChildren();
      var op = OPS.find(function(o) { return o.id === sel.value; });
      selectedFilters = (op.enums || []).map(function(p) {
        var input = document.createElement('select');
        input.setAttribute('aria-label', p.name);
        input.appendChild(new Option(p.name + '（默认）', ''));
        p.values.forEach(function(value, index) { input.appendChild(new Option(String(value), String(index))); });
        filters.appendChild(input);
        return { input: input, param: p };
      });
    }
    async function load() {
      if (!sel.value || btn.disabled) return;
      btn.disabled = true;
      sel.disabled = true;
      readNotice.textContent = '直连查询中…';
      var params = Object.fromEntries(selectedFilters
        .filter(function(filter) { return filter.input.value !== ''; })
        .map(function(filter) { return [filter.param.name, filter.param.values[Number(filter.input.value)]]; }));
      var res;
      try {
        res = await window.AgentPodDesktop.invoke(sel.value, params);
      } catch {
        res = { ok: false, error: '读取失败，请重试。' };
      } finally {
        btn.disabled = false;
        sel.disabled = false;
      }
      if (res?.ok !== true) {
        var error = res?.error || res?.code || '未知错误';
        var retry = res?.retry_after_sec;
        var wait = res?.code === 'RATE_LIMITED' && Number.isFinite(retry) && retry > 0
          ? ' · 请等待 ' + Math.ceil(retry) + ' 秒后重试' : '';
        readNotice.textContent = '读取失败：' + error + wait + (hasData ? ' · 保留上次成功结果' : '');
        if (!hasData) out.textContent = '暂无成功读取的数据。';
        return;
      }
      hasData = true;
      readNotice.textContent = '';
      meta.textContent = '来源：' + (res.source || '');
      out.textContent = JSON.stringify(res.objects || res.data || res.events || res, null, 2);
    }
    sel.addEventListener('change', showFilters);
    showFilters();
    btn.addEventListener('click', load);
    window.AgentPodDesktop.onEvent(function(ev){ if (ev.type === 'refresh') load(); });
    load();
  </script>` : ''}
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
