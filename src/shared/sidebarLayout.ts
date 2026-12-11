/**
 * 会话历史栏（左侧栏）宽度与拖拽折叠的纯逻辑。
 * 单独放在 shared 里，便于脱离 React 做单元测试；浏览器模块，不得依赖 Node 环境变量。
 */

/** 默认宽度（px），与原来固定的 268px 保持一致 */
export const SIDEBAR_DEFAULT_WIDTH = 268;
/** 可拖拽的最小宽度 */
export const SIDEBAR_MIN_WIDTH = 220;
/** 可拖拽的最大宽度 */
export const SIDEBAR_MAX_WIDTH = 420;
/** 拖到小于该宽度后松手，视为“拖到底”，直接折叠 */
export const SIDEBAR_COLLAPSE_THRESHOLD = 160;
/** 位移小于该像素数的按下 → 松开，视为点击而不是拖拽 */
export const SIDEBAR_CLICK_SLOP = 4;
/** 宽度小于该值时，会话行隐藏时间，把空间让给标题 */
export const SIDEBAR_COMPACT_WIDTH = 240;

/** 把任意输入限制在合法区间；非数字回退到默认宽度 */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

/**
 * 根据“按下时的宽度 + 水平位移”算出当前应显示的宽度，以及松手时是否应折叠。
 * 显示宽度始终在 [MIN, MAX] 内，拖过头时只给出折叠意图，不让侧栏真的变得过窄。
 */
export function resolveSidebarDrag(
  startWidth: number,
  dx: number
): { width: number; collapse: boolean } {
  const raw = startWidth + dx;
  return { width: clampSidebarWidth(raw), collapse: raw < SIDEBAR_COLLAPSE_THRESHOLD };
}

/** 读取本地保存的宽度（字符串），无效时回退默认值 */
export function parseStoredSidebarWidth(raw: string | null): number {
  if (raw === null || raw.trim() === '') return SIDEBAR_DEFAULT_WIDTH;
  return clampSidebarWidth(Number(raw));
}
