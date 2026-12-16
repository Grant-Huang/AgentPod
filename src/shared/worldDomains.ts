/**
 * 外部世界的业务域目录（前后端共用，不得引用 Node 内置模块和环境变量）。
 *
 * 规则：每个业务域只能有一个权威来源（见 docs/WORLD_CARD_V1_1.md §4.5 与 server/world/registry.ts）。
 * 重复检查按“业务域”而不是按“外部系统”：同一个外部系统（例如 Odoo）可以用两个身份接入，
 * 只要两条连接声明的业务域不同（一条 erp、一条 mes），就不冲突。
 *
 * 业务域有两个来源：
 *  - 世界的能力卡片（v1.1+）里的 domain.id；
 *  - 管理员在 .agentpod_worlds.json 里给连接写的 domain（基础卡片没有业务域，靠它才能参加重复检查）。
 * 两者都有且不一致时，该世界被拒绝使用，不静默选一个。
 */

/** 'other' 表示“不属于上面任何一类”，它不是一个具体系统，所以不参加重复检查。 */
export const OTHER_DOMAIN = 'other';

export const WORLD_DOMAINS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'mes', label: 'MES/MOM' },
  { id: 'erp', label: 'ERP' },
  { id: 'scm', label: 'SCM' },
  { id: 'crm', label: 'CRM' },
  { id: 'qms', label: 'QMS' },
  { id: 'wms', label: 'WMS' },
  { id: 'plm', label: 'PLM' },
  { id: OTHER_DOMAIN, label: '其他' },
];

/** 目录里的业务域 id；管理员配置只接受这些。 */
export const isKnownWorldDomain = (id: unknown): id is string => typeof id === 'string' && WORLD_DOMAINS.some((d) => d.id === id);

/** 业务域的人读名称；不在目录里的（世界卡片自带的 id）原样返回。 */
export const worldDomainLabel = (id: string): string => WORLD_DOMAINS.find((d) => d.id === id)?.label ?? id;

/** 该业务域是否参加“一个域一个权威来源”的检查。 */
export const domainIsExclusive = (id: string): boolean => id !== OTHER_DOMAIN;

/**
 * 设置页里世界的展示顺序：权威世界在前，它的对照源紧跟其后；其余保持原顺序。
 * 找不到权威世界的对照源（配置不会这样，但总览里权威可能不可用）按原位置放。
 */
export function orderWithComparisons<T extends { worldId: string; comparisonOf?: string }>(worlds: readonly T[]): T[] {
  const ids = new Set(worlds.map((w) => w.worldId));
  const out: T[] = [];
  for (const w of worlds) {
    if (w.comparisonOf && ids.has(w.comparisonOf)) continue; // 跟在权威世界后面再放
    out.push(w);
    for (const c of worlds) if (c.comparisonOf === w.worldId) out.push(c);
  }
  return out;
}

/**
 * 世界在总览里的状态。disconnected = 管理员在设置页断开了它（可逆，只记在策略文件里）：
 * 不探测、不进模型的 world_list、不占业务域的权威名额。
 */
export type WorldStatus = 'ok' | 'unavailable' | 'conflict' | 'disconnected';

export interface WorldDomainSummaryInput {
  worldId: string;
  label: string;
  status: WorldStatus;
  comparisonOf?: string;
  domain?: { id: string; label: string; from: 'card' | 'config' };
  conflictWorlds?: string[];
  source?: { system: string; label: string; instance?: string };
}

export interface DomainAuthoritySummary {
  domainId: string;
  domainLabel: string;
  state: 'assigned' | 'conflict' | 'unassigned';
  /** 当前参与权威判定的世界（不含已断开的） */
  worlds: Array<{ worldId: string; label: string; status: WorldStatus; sourceLabel?: string }>;
  /** 已断开的备用世界：可以一键切换为权威，不算冲突 */
  standby: Array<{ worldId: string; label: string }>;
  comparisons: Array<{ worldId: string; label: string; status: WorldStatus }>;
}

/**
 * 汇总各个独占业务域（MES/MOM、ERP、CRM 等）当前的权威世界归属与冲突情况。
 * 只统计独占业务域（不含 other），对照源单独列在 comparisons，不占权威名额。
 */
export function summarizeDomainAuthorities(worlds: readonly WorldDomainSummaryInput[]): DomainAuthoritySummary[] {
  const byDomain = new Map<string, WorldDomainSummaryInput[]>();
  const comparisonsByDomain = new Map<string, WorldDomainSummaryInput[]>();

  for (const w of worlds) {
    const did = w.domain?.id;
    if (!did || !domainIsExclusive(did)) continue;
    if (w.comparisonOf) {
      const list = comparisonsByDomain.get(did) ?? [];
      list.push(w);
      comparisonsByDomain.set(did, list);
    } else {
      const list = byDomain.get(did) ?? [];
      list.push(w);
      byDomain.set(did, list);
    }
  }

  return WORLD_DOMAINS.filter((d) => domainIsExclusive(d.id)).map((d) => {
    const all = byDomain.get(d.id) ?? [];
    // 已断开的不参与权威判定：否则「一个在线 + 一个备用」会被误判成冲突
    const auths = all.filter((w) => w.status !== 'disconnected');
    const standby = all.filter((w) => w.status === 'disconnected');
    const comps = comparisonsByDomain.get(d.id) ?? [];
    const hasConflict = auths.length > 1 || auths.some((w) => w.status === 'conflict' || (w.conflictWorlds?.length ?? 0) > 1);
    const state: DomainAuthoritySummary['state'] = hasConflict ? 'conflict' : auths.length === 1 ? 'assigned' : 'unassigned';
    return {
      domainId: d.id,
      domainLabel: d.label,
      state,
      standby: standby.map((w) => ({ worldId: w.worldId, label: w.label })),
      worlds: auths.map((w) => ({
        worldId: w.worldId,
        label: w.label,
        status: w.status,
        ...(w.source ? { sourceLabel: w.source.instance ? `${w.source.label}（${w.source.instance}）` : w.source.label } : {}),
      })),
      comparisons: comps.map((c) => ({ worldId: c.worldId, label: c.label, status: c.status })),
    };
  });
}

export interface MultiRoleSystemSummary {
  system: string;
  label: string;
  roles: Array<{ domainId: string; domainLabel: string; worldId: string; worldLabel: string; status: WorldStatus }>;
}

/**
 * 识别扮演了多个业务域角色的外部系统（如 Odoo 同时以 MES/MOM 与 ERP 两个身份接入）。
 * 按 source.system 聚合（区分不同 domainId）。
 */
export function summarizeMultiRoleSystems(worlds: readonly WorldDomainSummaryInput[]): MultiRoleSystemSummary[] {
  const bySystem = new Map<string, { label: string; roles: MultiRoleSystemSummary['roles'] }>();
  for (const w of worlds) {
    if (w.comparisonOf || w.status === 'disconnected' || !w.source?.system || !w.domain?.id) continue;
    const key = w.source.system;
    const entry = bySystem.get(key) ?? { label: w.source.label || key, roles: [] };
    entry.roles.push({
      domainId: w.domain.id,
      domainLabel: w.domain.label,
      worldId: w.worldId,
      worldLabel: w.label,
      status: w.status,
    });
    bySystem.set(key, entry);
  }
  const out: MultiRoleSystemSummary[] = [];
  for (const [system, info] of bySystem) {
    const distinctDomains = new Set(info.roles.map((r) => r.domainId));
    if (distinctDomains.size >= 2) {
      out.push({ system, label: info.label, roles: info.roles });
    }
  }
  return out;
}
