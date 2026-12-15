/**
 * 外部世界「能力与启用」页的纯逻辑：汇总、按用途分组、搜索与筛选。
 *
 * 放在 src/shared 是为了让它不依赖 React，能直接被 node:test 测试；
 * 这里只依赖操作的几个展示字段，不引用服务端类型（前端打包不能带上 Node 模块）。
 *
 * 口径与界面一致：
 *  - 写入类操作在批准流程做出来之前一律锁定，不算“已启用”；
 *  - 被管理员关闭的操作单独算“已关闭”；
 *  - “需要关注” = 未接入 / 来源不可用，或成熟度不是“已验证”，或范围限制里有“未验证”的项。
 */

export type OpKind = 'observe' | 'subscribe' | 'write' | 'query';

/** 展示和判断用到的操作字段（服务端返回的子集） */
export interface OpView {
  id: string;
  label: string;
  capability: string;
  kind: OpKind;
  objectType?: string;
  status: 'enabled' | 'not_connected' | 'source_unavailable';
  reason?: string;
  maturity?: 'verified' | 'prototype' | 'unknown';
  produces?: string;
  scope?: { limits: Array<{ enforcement: 'source' | 'binding' | 'unverified' }> };
  disabledByPolicy: boolean;
}

/** 一个操作当前处于哪种状态（互斥，按优先级判定：写入锁定 → 已关闭 → 未接入 → 来源不可用 → 已启用） */
export type OpState = 'on' | 'closed' | 'not_connected' | 'unavailable' | 'write_locked';

export function opState(o: OpView): OpState {
  if (o.kind === 'write') return 'write_locked';
  if (o.disabledByPolicy) return 'closed';
  if (o.status === 'not_connected') return 'not_connected';
  if (o.status === 'source_unavailable') return 'unavailable';
  return 'on';
}

/** 需要人看一眼的操作：不可用、数据未经验证，或范围限制没有被证实执行 */
export function opNeedsAttention(o: OpView): boolean {
  const s = opState(o);
  if (s === 'not_connected' || s === 'unavailable') return true;
  if (o.maturity && o.maturity !== 'verified') return true;
  return Boolean(o.scope?.limits.some((l) => l.enforcement === 'unverified'));
}

export interface OpsSummary {
  total: number;
  on: number;
  closed: number;
  /** 未接入 + 来源不可用（两者都是“现在用不了”，合并显示） */
  unusable: number;
  writeLocked: number;
  attention: number;
}

export function summarizeOps(ops: readonly OpView[]): OpsSummary {
  const sum: OpsSummary = { total: ops.length, on: 0, closed: 0, unusable: 0, writeLocked: 0, attention: 0 };
  for (const o of ops) {
    const s = opState(o);
    if (s === 'on') sum.on++;
    else if (s === 'closed') sum.closed++;
    else if (s === 'write_locked') sum.writeLocked++;
    else sum.unusable++;
    if (opNeedsAttention(o)) sum.attention++;
  }
  return sum;
}

export type StatusFilter = 'all' | 'on' | 'closed' | 'unusable' | 'attention';

export interface OpsFilter {
  /** 搜索词：匹配名称、ID、对象类型；空串表示不过滤 */
  query: string;
  status: StatusFilter;
}

/** 是否正在筛选（筛选时分组一律展开，免得命中的项藏在折叠里） */
export const isFiltering = (f: OpsFilter): boolean => f.query.trim() !== '' || f.status !== 'all';

export function filterOps<T extends OpView>(ops: readonly T[], f: OpsFilter): T[] {
  const q = f.query.trim().toLowerCase();
  return ops.filter((o) => {
    if (q) {
      const hay = `${o.label} ${o.id} ${o.objectType ?? ''} ${o.capability}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    const s = opState(o);
    switch (f.status) {
      case 'all':
        return true;
      case 'on':
        return s === 'on';
      case 'closed':
        return s === 'closed';
      case 'unusable':
        return s === 'not_connected' || s === 'unavailable';
      case 'attention':
        return opNeedsAttention(o);
    }
  });
}

/** 分组顺序固定：读取 → 查询 → 订阅 → 写入（写入放最后，因为它现在不可用） */
export const KIND_ORDER: readonly OpKind[] = ['observe', 'query', 'subscribe', 'write'];

export function groupByKind<T extends OpView>(ops: readonly T[]): Array<{ kind: OpKind; ops: T[] }> {
  const groups: Array<{ kind: OpKind; ops: T[] }> = [];
  for (const kind of KIND_ORDER) {
    const inKind = ops.filter((o) => o.kind === kind);
    if (inKind.length > 0) groups.push({ kind, ops: inKind });
  }
  return groups;
}

/** 一个世界的操作总数不超过这个值时，分组默认全部展开；超过则默认折叠，靠汇总和筛选找 */
export const SMALL_WORLD_OPS = 8;

/**
 * 分组默认是否展开：
 *  - 写入组始终默认折叠（现在不可用）；
 *  - 操作不多时展开；操作多时只展开含“需要关注”项的组。
 */
export function defaultGroupOpen(kind: OpKind, worldOpCount: number, groupOps: readonly OpView[]): boolean {
  if (kind === 'write') return false;
  if (worldOpCount <= SMALL_WORLD_OPS) return true;
  return groupOps.some(opNeedsAttention);
}

/** 不可用原因代码 → 人话（代码取值见 docs/WORLD_CARD_V1_1.md §4.5）；不认识的代码原样显示 */
const REASON_TEXT: Record<string, string> = {
  source_lacks_capability: '来源没有这项能力',
  not_adapted: '来源有这项能力，但 MOM-MCP 还没适配',
  mapping_suspended: '映射被暂停或缺失',
  source_down: '来源当前连不上',
  source_auth: '来源拒绝了当前身份',
};

export const reasonLabel = (code: string): string => REASON_TEXT[code] ?? code;

/** 产出物契约 → 人话。目前只有班次产能快照，其余原样显示 */
const PRODUCES_TEXT: Record<string, string> = {
  'shift_capacity_snapshot@1': '班次产能快照',
};

export const producesLabel = (contract: string): string => PRODUCES_TEXT[contract] ?? contract;
