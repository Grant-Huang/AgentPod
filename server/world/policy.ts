/**
 * 世界策略：AgentPod 对世界提供的操作"只能收窄、不能拓宽"。
 *
 * 保存两类东西（文件 `.agentpod_world_policy.json`，已 gitignore）：
 *  - disabledOps：被关掉的操作 ID（按世界）。只有"关"这一个方向——没有任何字段能打开世界没提供的操作，
 *    所以世界更新后新增的读操作默认跟随世界，不需要在这里登记。
 *  - disconnected：被管理员「断开」的世界（可逆，只记在这里，配置文件不动）。断开是收窄，「连接」只是撤销自己的断开，
 *    没有任何字段能让没配置的世界冒出来。记录里留着断开时的业务域，让设置页重启后还能把它归到「备用」。
 *  - baseline：上一次确认过的来源（系统 / 实例 / 版本 / 映射版本 / 卡片 revision）。
 *    来源与基线不一致时，registry 会报"来源变了"，直到用户确认（acknowledge）。
 *
 *  - singleLine：部署方确认“这个来源的运行里只有一条产线”（见 docs/SHIFT_ATTAINMENT_SCENARIO.md §7）。
 *    它不放开任何操作，只影响班次达成如何解读合格量；记录绑定确认时的来源指纹，换源即失效。
 *
 * 写操作不在这里开：v1.1 里 kind=write 的操作在批准流程做出来之前一律不可调用，与本文件无关。
 */
import fs from 'fs';
import path from 'path';
import type { CardSource } from './types.ts';

/** 来源指纹：只含用于"是否变了"的比较项，不含任何连接信息。 */
export interface SourceFingerprint {
  system: string;
  instance: string;
  version: string;
  mappingVersion: string;
  revision: string;
}

export const fingerprintOf = (source: CardSource, revision: string): SourceFingerprint => ({
  system: source.system,
  instance: source.instance ?? '',
  version: source.version,
  mappingVersion: source.mappingVersion,
  revision,
});

/** 一个世界被断开的记录：domain 是断开时它所属的业务域（不知道就没有）。 */
export interface DisconnectRecord {
  domain?: string;
  at: string;
}

/** 单产线确认：确认时的产线名、来源指纹和时间 */
export interface SingleLineRecord {
  line: string;
  fingerprint: SourceFingerprint;
  at: string;
}

/** Registry 只依赖这个只读视图，便于测试时换成内存实现。 */
export interface WorldPolicyView {
  /** 被关掉的操作 ID */
  disabledOps(worldId: string): ReadonlySet<string>;
  /** 已确认的来源基线；没有返回 undefined */
  baseline(worldId: string): SourceFingerprint | undefined;
  /** 第一次见到某世界时登记基线（已有则不覆盖） */
  setBaselineIfAbsent(worldId: string, fp: SourceFingerprint): void;
  /** 用户确认来源变化：把当前来源记为新基线 */
  acknowledge(worldId: string, fp: SourceFingerprint): void;
  /** 关闭或重新打开某项操作（"打开"只是撤销自己之前的关闭，不能打开世界没提供的操作） */
  setOpEnabled(worldId: string, opId: string, enabled: boolean): void;
  /** 该世界的断开记录；没有断开返回 undefined */
  disconnected(worldId: string): DisconnectRecord | undefined;
  /** 一次更新多个世界的连接状态（record = 断开，null = 重新连接）。只落盘一次，切换权威来源时不会留下半个状态。 */
  setConnections(patch: Record<string, DisconnectRecord | null>): void;
  /** 单产线确认记录；没有返回 undefined（是否仍有效由 registry 比对来源指纹） */
  singleLine(worldId: string): SingleLineRecord | undefined;
  /** 记下或撤销单产线确认（null = 撤销） */
  setSingleLine(worldId: string, record: SingleLineRecord | null): void;
}

interface PolicyFile {
  version: 1;
  disabledOps: Record<string, string[]>;
  baseline: Record<string, SourceFingerprint>;
  /** 旧文件没有这个字段：读取时补成空，不需要迁移 */
  disconnected: Record<string, DisconnectRecord>;
  singleLine: Record<string, SingleLineRecord>;
}

const isFp = (v: any): v is SourceFingerprint =>
  v && ['system', 'instance', 'version', 'mappingVersion', 'revision'].every((k) => typeof v[k] === 'string');

/** 文件持久化的策略。文件损坏时不崩溃：按"没有任何收窄"处理会拓宽权限吗？不会——没有收窄就是世界原样，所以安全。 */
export class FileWorldPolicy implements WorldPolicyView {
  private data: PolicyFile = { version: 1, disabledOps: {}, baseline: {}, disconnected: {}, singleLine: {} };
  private readonly file: string | null;
  private staged = false;

  /** 候选注册表只能在内存中修改策略。提交后才允许后续操作写盘。 */
  stagedContent(): string {
    return JSON.stringify(this.data, null, 2);
  }

  activate(): void {
    this.staged = false;
  }

  constructor(file: string | null, staged = false) {
    this.staged = staged;
    this.file = file;
    if (file && fs.existsSync(file)) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const [w, ops] of Object.entries(raw.disabledOps ?? {})) {
          if (Array.isArray(ops)) this.data.disabledOps[w] = ops.filter((x) => typeof x === 'string');
        }
        for (const [w, fp] of Object.entries(raw.baseline ?? {})) if (isFp(fp)) this.data.baseline[w] = fp;
        for (const [w, rec] of Object.entries(raw.disconnected ?? {})) {
          const r = rec as Record<string, unknown> | null;
          if (r && typeof r.at === 'string') this.data.disconnected[w] = { at: r.at, ...(typeof r.domain === 'string' ? { domain: r.domain } : {}) };
        }
        for (const [w, rec] of Object.entries(raw.singleLine ?? {})) {
          const r = rec as Record<string, unknown> | null;
          if (r && typeof r.line === 'string' && typeof r.at === 'string' && isFp(r.fingerprint)) {
            this.data.singleLine[w] = { line: r.line, at: r.at, fingerprint: r.fingerprint };
          }
        }
      } catch (e) {
        if (staged) throw new Error('策略文件读取失败');
        console.warn(`[world] 策略文件读取失败，按"无收窄"处理：${e instanceof Error ? e.message : e}`);
      }
    }
  }

  disabledOps(worldId: string): ReadonlySet<string> {
    return new Set(this.data.disabledOps[worldId] ?? []);
  }

  /** 关闭或重新打开某项操作（只能在世界提供的范围内收窄；"打开"只是撤销自己之前的关闭）。 */
  setOpEnabled(worldId: string, opId: string, enabled: boolean): void {
    const cur = new Set(this.data.disabledOps[worldId] ?? []);
    if (enabled) cur.delete(opId);
    else cur.add(opId);
    if (cur.size) this.data.disabledOps[worldId] = [...cur].sort();
    else delete this.data.disabledOps[worldId];
    this.save();
  }

  disconnected(worldId: string): DisconnectRecord | undefined {
    return this.data.disconnected[worldId];
  }

  setConnections(patch: Record<string, DisconnectRecord | null>): void {
    const before: Record<string, DisconnectRecord | undefined> = {};
    for (const [id, rec] of Object.entries(patch)) {
      before[id] = this.data.disconnected[id];
      if (rec) this.data.disconnected[id] = rec;
      else delete this.data.disconnected[id];
    }
    try {
      this.save();
    } catch (e) {
      // 落盘失败：撤回内存里的改动再报错，避免界面显示和文件不一致
      for (const [id, old] of Object.entries(before)) {
        if (old) this.data.disconnected[id] = old;
        else delete this.data.disconnected[id];
      }
      throw e;
    }
  }

  singleLine(worldId: string): SingleLineRecord | undefined {
    return this.data.singleLine[worldId];
  }

  setSingleLine(worldId: string, record: SingleLineRecord | null): void {
    const before = this.data.singleLine[worldId];
    if (record) this.data.singleLine[worldId] = record;
    else delete this.data.singleLine[worldId];
    try {
      this.save();
    } catch (e) {
      // 落盘失败：撤回内存改动，避免界面显示已确认而文件里没有
      if (before) this.data.singleLine[worldId] = before;
      else delete this.data.singleLine[worldId];
      throw e;
    }
  }

  baseline(worldId: string): SourceFingerprint | undefined {
    return this.data.baseline[worldId];
  }

  setBaselineIfAbsent(worldId: string, fp: SourceFingerprint): void {
    if (this.data.baseline[worldId]) return;
    this.data.baseline[worldId] = fp;
    this.save();
  }

  /** 用户确认"我知道来源变了"：把当前来源记为新基线。 */
  acknowledge(worldId: string, fp: SourceFingerprint): void {
    this.data.baseline[worldId] = fp;
    this.save();
  }

  private save(): void {
    if (this.staged || !this.file) return;
    // 先写临时文件再改名，避免中途失败留下半个文件
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

export const policyFilePath = (configMeta?: { path: string; source: 'env' | 'discovered' | 'default' }): string => {
  const envPath = process.env.AGENTPOD_WORLD_POLICY_FILE?.trim();
  if (envPath) return path.resolve(process.cwd(), envPath);
  const cwdPolicy = path.resolve(process.cwd(), '.agentpod_world_policy.json');
  if (configMeta) {
    const cfgDir = path.dirname(configMeta.path);
    if (configMeta.source === 'env') {
      return path.join(cfgDir, '.agentpod_world_policy.json');
    }
    if (configMeta.source === 'discovered' && cfgDir !== path.resolve(process.cwd()) && !fs.existsSync(cwdPolicy)) {
      return path.join(cfgDir, '.agentpod_world_policy.json');
    }
  }
  return cwdPolicy;
};
