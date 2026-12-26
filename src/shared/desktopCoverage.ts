/**
 * 外壳上的“只显示部分数据”提示（纯逻辑，可单测）。
 *
 * 列表区块由宿主绘制，提示写在各自的表格下方。页面脚本自己画的表格宿主改不了，
 * 所以把那次读取的情况固定写在画布上方，不依赖模型有没有在页面里说明。
 * 条数与是否还有更多由 desktopBlockCore.js 的 readCoverage 从读取结果得出，这里只管记哪几次、怎么列。
 * 本文件不得使用 Node 环境变量或 Node 内置模块（会被 Vite 前端打包）。
 */
import type { DesktopReadCoverage, DesktopRequiredBlock } from './desktopBlocks.ts';

export interface CanvasCoverage {
  bindingId: string;
  label: string;
  params: Record<string, unknown>;
  /** 部分数据的说明；读完整时为 null，仍要记下，用来替换旧提示 */
  text: string | null;
  /** 收到结果的本机时间（毫秒），只用于判断是不是同一轮读取 */
  at: number;
}

/** 同一操作在这段时间内的多次读取算同一轮（例如两条产线各一张表）；更早的视为已被新筛选取代 */
export const SAME_ROUND_MS = 10_000;

/** 参数按键排序后再比较：页面传参的键顺序不影响“是不是规格里的那次读取” */
export function sortedParams(p: unknown): Array<[string, unknown]> {
  return p && typeof p === 'object' ? Object.entries(p as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)) : [];
}

/** 翻页参数不算筛选条件：翻到下一页时替换上一页的提示，而不是多出一条 */
const filters = (params: Record<string, unknown>) => sortedParams(params).filter(([k]) => !/^(?:cursor|offset|limit|at_.*)$/.test(k));

/** 这次读取是否正是某个列表区块的读取（来源、操作、实参都一致） */
export function readByListBlock(
  blocks: ReadonlyArray<DesktopRequiredBlock> | undefined,
  op: { worldId: string; operationId: string } | undefined,
  params: unknown,
): boolean {
  const args = JSON.stringify(sortedParams(params));
  return !!op && (blocks ?? []).some((b) => b.type === 'list' && b.worldId === op.worldId && b.operationId === op.operationId &&
    JSON.stringify(sortedParams(b.arguments)) === args);
}

/**
 * 画布上方要写的说明。列表区块会在自己的表格下方写明，这里不重复；
 * 但一行都没读到时区块只显示“无数据”，仍要在这里说明来源还有更多。
 */
export function canvasText(partial: DesktopReadCoverage | null, byListBlock: boolean): string | null {
  return partial && (!byListBlock || partial.rows === 0) ? partial.text : null;
}

/** 记下一次读取：同一操作、同一筛选只留最新；同一操作更早一轮的其他筛选一并清掉 */
export function recordCoverage(prev: CanvasCoverage[], next: CanvasCoverage): CanvasCoverage[] {
  const key = JSON.stringify(filters(next.params));
  return [
    ...prev.filter((e) => e.bindingId !== next.bindingId ||
      (JSON.stringify(filters(e.params)) !== key && next.at - e.at <= SAME_ROUND_MS)),
    next,
  ];
}

/** 要显示的提示行；同一操作有多种筛选时写出筛选条件，便于对上是哪张表 */
export function coverageLines(entries: ReadonlyArray<CanvasCoverage>): string[] {
  const lines = entries.filter((e) => e.text !== null).map((e) => {
    const many = entries.filter((o) => o.bindingId === e.bindingId).length > 1;
    const cond = many ? filters(e.params).map(([k, v]) => `${k}=${String(v).slice(0, 60)}`).join('，') : '';
    return `${e.label}${cond ? `（${cond}）` : ''}：${e.text}`;
  });
  return [...new Set(lines)];
}
