/**
 * 续页读取：桌面的必需区块和写作取材（exec/worldPages.ts）共用。
 *
 * 来源的命名查询默认一页只给几十行。图表区块只画第一页时，设备状态时间轴只剩前几台设备，
 * 安灯墙则因“还有未读取的记录”被拒。这里由宿主按来源给的游标把后续页读完，再交给同一套核验。
 *
 * 诚实性约束：
 *  - 各页必须来自同一来源会话、同一业务水位；中途变化就停在已读部分，保留游标，页面继续标注“未读完”；
 *  - 页数、行数、时长都有上限，触顶同样保留游标，不把部分结果说成全部；
 *  - 只续读，不改筛选条件，也不改每页行数（游标可能与它们绑定）。
 */
import type { DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import type { DesktopManifest } from '../src/shared/desktopTypes.ts';
import { WorldError } from './world/errors.ts';

export const MAX_PAGES = 20;
export const MAX_ROWS = 1000;
/** 续页总时长。桌面桥接 30 秒超时，留出首页读取和渲染的余量。 */
export const PAGE_BUDGET_MS = 15_000;

export type Args = Record<string, string | number | boolean | string[]>;
interface Page {
  data: Record<string, unknown>;
  truncated?: boolean;
  readSession?: string;
  sourceFingerprint?: unknown;
}

/** 本次读取对应的列表区块所在数组名（`data.<名>`）；不是区块读取、或各区块读不同数组时返回 undefined。 */
export function pagedListKey(blocks: DesktopRequiredBlock[] | undefined, worldId: string, operationId: string, args: unknown): string | undefined {
  const sorted = (v: unknown) => JSON.stringify(Object.entries((v ?? {}) as object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const keys = new Set((blocks ?? [])
    .filter((b) => b.type === 'list' && b.worldId === worldId && b.operationId === operationId && sorted(b.arguments) === sorted(args))
    .map((b) => /^data\.([A-Za-z0-9_]+)$/.exec(b.path)?.[1]));
  const [only] = keys;
  return keys.size === 1 ? only : undefined;
}

export const manifestListKey = (m: DesktopManifest, worldId: string, operationId: string, args: unknown) =>
  pagedListKey(m.blocks, worldId, operationId, args);

/** 来源用来说明“还有没有更多”的字段，与 desktopBlockCore.js 的 moreInfo 一致；合并各页时必须整组跟随最后一页 */
const MORE_FIELD = /^(?:next_(?:cursor|offset|after(?:_\w+)?)|has_more|truncated)$/;
const dropMore = (data: Record<string, unknown>) => {
  for (const k of Object.keys(data)) if (MORE_FIELD.test(k)) delete data[k];
};

/** 同一水位的判据：来源会话、公开指纹，以及来源自己给出的截面时刻与事件位置。 */
const watermark = (p: Page) =>
  JSON.stringify([p.readSession, p.sourceFingerprint, p.data.snapshot_time, p.data.event_cursor]);

/**
 * 按偏移续页时要回传的水位锚点。来源声明了 `at_<字段>` 参数、首页又给出同名字段时，续页原样带上，
 * 例如 `business_cursor` → `at_business_cursor`。缺了锚点，来源会拒绝续页（INVALID_CURSOR）。
 */
export function pageAnchors(first: Page, args: Args, parameters: Array<{ name: string }> | undefined): Args {
  return Object.fromEntries((parameters ?? []).flatMap(({ name }) => {
    const value = name.startsWith('at_') && args[name] === undefined ? first.data[name.slice(3)] : undefined;
    return typeof value === 'number' || (typeof value === 'string' && value) ? [[name, value]] : [];
  }));
}

/** 续页中断的原因。failed：读取失败或限频，稍后可能恢复，error 是当时的错误；changed：翻页期间来源换了水位，可能是偶然，也可能每次都这样 */
export type PageInterruption = { reason: 'failed'; error: unknown } | { reason: 'changed' };

/** 来源明确不接受这种续页，重试也不会好，不算临时中断。其余错误（断开、游标过期、时间线变更）重新读取可能就好 */
const refusesPaging = (e: unknown) => e instanceof WorldError && (e.code === 'INVALID_ARGUMENT' || e.code === 'UNSUPPORTED_CAPABILITY');

export async function readRemainingPages<T extends Page>(
  first: T,
  args: Args,
  listKey: string,
  read: (args: Args) => Promise<T>,
  now: () => number = Date.now,
  parameters?: Array<{ name: string }>,
  /** 续页可能因临时原因中断时调用；触顶、来源不给游标或明确拒绝续页不算 */
  onInterrupted?: (interruption: PageInterruption) => void,
): Promise<T> {
  const head = first.data[listKey];
  if (first.truncated || !Array.isArray(head) || args.cursor !== undefined || args.offset !== undefined) return first;
  const deadline = now() + PAGE_BUDGET_MS;
  const stamp = watermark(first);
  const anchors = pageAnchors(first, args, parameters);
  const seen = new Set<unknown>();
  let rows: unknown[] = head;
  let at: Page['data'] = first.data;
  for (let page = 1; page < MAX_PAGES && rows.length < MAX_ROWS && now() < deadline; page += 1) {
    const cursor = at.next_cursor;
    const offset = at.next_offset;
    const next: Args | undefined = typeof cursor === 'string' && cursor ? { cursor }
      : typeof offset === 'number' && Number.isFinite(offset) ? { offset, ...anchors } : undefined;
    const token = next && JSON.stringify(next);
    if (!next || seen.has(token)) break;
    seen.add(token);
    let more: T;
    // 续页失败（限流、来源断开、时间线变更）不抹掉已读到的部分，由保留的游标标明没读完
    try { more = await read({ ...args, ...next }); } catch (e) { if (!refusesPaging(e)) onInterrupted?.({ reason: 'failed', error: e }); break; }
    const list = more.data[listKey];
    if (watermark(more) !== stamp) onInterrupted?.({ reason: 'changed' });
    if (more.truncated || watermark(more) !== stamp || !Array.isArray(list)) break;
    // 续页与首页完全相同：游标翻的是回包里另一张列表，本列表首页就已完整。拼接会造出重复行。
    if (page === 1 && JSON.stringify(list) === JSON.stringify(head)) {
      const data = { ...first.data };
      dropMore(data);
      return { ...first, data };
    }
    rows = rows.concat(list);
    at = more.data;
  }
  if (at === first.data) return first;
  const data = { ...first.data, [listKey]: rows };
  // 游标以最后读到的一页为准：读完即无游标，没读完则原样保留
  dropMore(data);
  for (const k of Object.keys(at)) if (MORE_FIELD.test(k)) data[k] = at[k];
  return { ...first, data };
}
