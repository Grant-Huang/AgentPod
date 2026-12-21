/**
 * 必需业务区块（#255）：类型与共享入口。前后端共用，不依赖 Node 内置模块。
 * 判定逻辑在 desktopBlockCore.js（同一份代码也被注入沙箱运行时），这里只提供类型和规整。
 */
import { createDesktopBlockEngine } from './desktopBlockCore.js';

export type DesktopBlockType = 'list' | 'number' | 'string' | 'boolean';
export type DesktopBlockAgg = 'count' | 'sum' | 'avg' | 'min' | 'max' | 'ratio';

export interface DesktopBlockDerived {
  agg: DesktopBlockAgg;
  /** 聚合输入字段（相对每一行的子路径）；count 不需要 */
  field?: string;
  /** 比率分母字段 */
  denominator?: string;
  unit?: string;
  /** 时间范围说明，原样展示 */
  window?: string;
  /** 聚合粒度说明，原样展示 */
  grain?: string;
}

/** 用户确认的规格里的一个必需业务区块；页面和模型都不能改它 */
export interface DesktopRequiredBlock {
  /** 区块 ID：页面里用 `<div data-ap-block="ID">` 占位，由宿主渲染 */
  id: string;
  label: string;
  worldId: string;
  operationId: string;
  type: DesktopBlockType;
  /** 回包里的字段路径：命名查询以 `data.` 开头，Observe 以 `objects` 开头 */
  path: string;
  /** 读取时使用的实参：由服务端按已确认的绑定写入，页面和模型给的值一律忽略 */
  arguments?: Record<string, string | number | boolean | string[]>;
  columns?: Array<{ key: string; label?: string }>;
  derived?: DesktopBlockDerived;
  /** 仅经用户明确确认的可选区块允许空状态，须写明原因 */
  allowEmpty?: { confirmed: true; reason: string };
}

export type DesktopBlockState =
  | 'ok' | 'empty' | 'missing_path' | 'type_error' | 'all_null' | 'metadata_only' | 'no_column' | 'zero_denominator';

export interface DesktopBlockResult {
  ok: boolean;
  state: DesktopBlockState;
  reason?: string;
  value?: unknown;
  rows?: number;
  shown?: Array<Record<string, unknown>>;
  columns?: Array<{ key: string; label: string }>;
  visible: string[];
  caption?: string;
  allowedEmpty?: boolean;
  /** 只含结构事实，数据随水位推进不会改变 */
  signature: string;
}

interface BlockEngine {
  checkShape(block: unknown): string[];
  evaluateBlock(block: DesktopRequiredBlock, root: unknown): DesktopBlockResult;
  buildRoot(res: unknown): unknown;
}

export const desktopBlockEngine = createDesktopBlockEngine() as BlockEngine;

export const BLOCK_LIMITS = { blocks: 12, text: 80, columns: 12 } as const;

const text = (v: unknown, max: number = BLOCK_LIMITS.text): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 区块状态的固定中文说明（给界面与阻止原因用） */
export const BLOCK_STATE_LABELS: Record<DesktopBlockState, string> = {
  ok: '已显示真实数据',
  empty: '必需明细为空',
  missing_path: '字段路径在真实回包里不存在',
  type_error: '字段类型与声明不符',
  all_null: '字段值全为空',
  metadata_only: '路径指向元数据而非业务值',
  no_column: '声明的列不存在',
  zero_denominator: '分母为 0，无法计算',
};

/**
 * 规整客户端/模型给出的区块声明。客户端回传的声明同样不可信：每次都重新规整。
 * 形状有问题的区块不会被悄悄丢弃或降级，而是记入 problems，由调用方变成阻止原因。
 */
export function normalizeBlocks(raw: unknown): { blocks: DesktopRequiredBlock[]; problems: string[] } {
  const blocks: DesktopRequiredBlock[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > BLOCK_LIMITS.blocks) problems.push(`必需区块最多 ${BLOCK_LIMITS.blocks} 个`);
  for (const item of list.slice(0, BLOCK_LIMITS.blocks)) {
    if (!item || typeof item !== 'object') { problems.push('存在无效的区块声明'); continue; }
    const o = item as Record<string, unknown>;
    const d = o.derived && typeof o.derived === 'object' ? (o.derived as Record<string, unknown>) : undefined;
    const ae = o.allowEmpty && typeof o.allowEmpty === 'object' ? (o.allowEmpty as Record<string, unknown>) : undefined;
    const cols = Array.isArray(o.columns)
      ? o.columns.slice(0, BLOCK_LIMITS.columns).flatMap((c): Array<{ key: string; label?: string }> => {
          if (typeof c === 'string') return c.trim() ? [{ key: c.trim().slice(0, 120) }] : [];
          if (!c || typeof c !== 'object') return [];
          const key = text((c as Record<string, unknown>).key, 120);
          const label = text((c as Record<string, unknown>).label);
          return key ? [label ? { key, label } : { key }] : [];
        })
      : undefined;
    const block: DesktopRequiredBlock = {
      id: text(o.id, 48),
      label: text(o.label) || text(o.id, 48),
      worldId: text(o.worldId, 120),
      operationId: text(o.operationId, 160),
      type: o.type as DesktopBlockType,
      path: text(o.path, 160),
      ...(cols?.length ? { columns: cols } : {}),
      ...(d ? {
        derived: {
          agg: d.agg as DesktopBlockAgg,
          ...(text(d.field, 120) ? { field: text(d.field, 120) } : {}),
          ...(text(d.denominator, 120) ? { denominator: text(d.denominator, 120) } : {}),
          ...(text(d.unit, 24) ? { unit: text(d.unit, 24) } : {}),
          ...(text(d.window) ? { window: text(d.window) } : {}),
          ...(text(d.grain) ? { grain: text(d.grain) } : {}),
        },
      } : {}),
      // 只有明确 confirmed 且写了原因才算数；其余一律视为必需
      ...(ae && ae.confirmed === true && text(ae.reason, 120) ? { allowEmpty: { confirmed: true as const, reason: text(ae.reason, 120) } } : {}),
    };
    const tag = '区块「' + (block.label || block.id || '未命名') + '」';
    const shape = desktopBlockEngine.checkShape(block);
    if (shape.length) { problems.push(tag + ' · ' + shape[0]); continue; }
    if (!block.worldId || !block.operationId) { problems.push(tag + ' · 缺少来源或操作'); continue; }
    if (seen.has(block.id)) { problems.push(tag + ' · 区块 ID 重复'); continue; }
    seen.add(block.id);
    blocks.push(block);
  }
  return { blocks, problems };
}

/** 页面里是否为每个必需区块放了占位 `data-ap-block="ID"`；返回缺失的区块 */
export function missingBlockPlaceholders(html: string, blocks: ReadonlyArray<DesktopRequiredBlock>): DesktopRequiredBlock[] {
  return blocks.filter((b) => !new RegExp(`data-ap-block\\s*=\\s*["']${b.id}["']`).test(html));
}

/** 页面运行时对一个区块的自报（不被信任，只用来和宿主自己算出的结果比对） */
export interface DesktopBlockPageReport {
  rendered?: boolean;
  signature?: string;
  visible?: string[];
  state?: string;
  reason?: string;
}

/**
 * 宿主对一个区块的核验：必须同时满足——宿主用服务端回包按已确认映射算出可显示、页面运行时报告已渲染、
 * 两边结构签名与可见文本一致。缺任何一项都是未通过，并写明原因。
 */
export function judgeBlockCheck(
  host: DesktopBlockResult | undefined,
  page: DesktopBlockPageReport | undefined,
): { ok: boolean; state: string; signature: string; reason?: string } {
  if (!host) return { ok: false, state: 'unread', signature: 'unread', reason: '页面还没有读到该区块的真实数据' };
  if (!host.ok) return { ok: false, state: host.state, signature: host.signature, reason: host.reason };
  if (!page?.rendered) {
    return {
      ok: false, state: 'not_rendered', signature: host.signature,
      reason: page?.reason === 'missing_placeholder' ? '页面缺少该区块的占位元素'
        : page?.reason === 'not_visible' ? '该区块的占位被页面隐藏或清除，用户看不到真实数据'
        : '页面没有显示该区块的真实数据',
    };
  }
  if (page.signature !== host.signature || host.visible.some((t, i) => page.visible?.[i] !== t)) {
    return { ok: false, state: 'mismatch', signature: host.signature, reason: '页面显示的内容与服务端真实回包不一致' };
  }
  return { ok: true, state: host.state, signature: host.signature };
}
