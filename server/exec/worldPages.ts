/**
 * 为写作素材把分页的业务查询读到末页，并比对各份数据的时间段。
 * 模型常常只读第一页就去写，漏掉的那几条可能正是最要紧的；翻页不需要判断，由代码做，规则与桌面共用 queryPages.ts。
 */
import { readRemainingPages, type Args } from '../queryPages.ts';

type Result = Record<string, unknown>;

const isRecord = (v: unknown): v is Result => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 来源是否说明后面还有 */
export const hasMore = (data: unknown): boolean => isRecord(data) && Boolean(data.next_cursor || data.next_offset);

/** 分页的是哪个列表：约定叫 items；没有时，只有唯一一个列表才认得出来 */
function pagedList(data: Result): string | undefined {
  if (Array.isArray(data.items)) return 'items';
  const lists = Object.keys(data).filter((k) => Array.isArray(data[k]));
  return lists.length === 1 ? lists[0] : undefined;
}

/**
 * 从首页接着读到末页，把明细拼在一起；其余字段（汇总、起止时间）沿用首页。
 * 没能读完时保留已读到的部分和续页位置，并在 pages_note 写明。
 */
export async function readToEnd(first: Result, args: Args, parameters: { name: string }[] | undefined, read: (args: Args) => Promise<Result>): Promise<Result> {
  if (first.ok !== true || !isRecord(first.data) || !hasMore(first.data)) return first;
  const list = pagedList(first.data);
  // 来源没声明续页参数时，续读只会被拒绝
  if (!list || !parameters?.some((p) => p.name === 'cursor' || p.name === 'offset')) return first;
  let problem = '';
  let pages = 1;
  // 除了回包里的截面时刻，业务截止和水位也要一致；采集时间每次都变，不算
  const page = (r: Result) => {
    const t = isRecord(r.time_context) ? r.time_context : {};
    return { data: r.data as Result, truncated: r.truncated === true, sourceFingerprint: r.source_fingerprint, readSession: JSON.stringify([t.business_as_of, t.watermark]) };
  };
  const whole = await readRemainingPages(page(first), args, list, async (next) => {
    const r = await read(next);
    if (r.ok !== true || !isRecord(r.data)) throw new Error(String(r.error ?? '没有读到'));
    pages++;
    return page(r);
  }, Date.now, parameters, (x) => { problem = x.reason === 'changed' ? '读取期间来源数据变了' : '后面的页没有读到'; });
  const rows = (whole.data[list] as unknown[]).length;
  if (hasMore(whole.data)) return { ...first, data: whole.data, pages_note: '分页没有读完，只有前 ' + rows + ' 行' + (problem && '：' + problem) };
  const { page_limit: _pageLimit, ...rest } = first;
  return { ...rest, data: whole.data, pages_note: '分页已由代码读到末页，共 ' + pages + ' 页 ' + rows + ' 行' };
}

export interface ReadWindow { from: string; to: string }

/** 来源写明的统计起止时间；只照抄，不推算 */
export function windowOf(r: Result): ReadWindow | undefined {
  const pick = (from: unknown, to: unknown) => (typeof from === 'string' && typeof to === 'string' && Date.parse(from) < Date.parse(to) ? { from, to } : undefined);
  const d = isRecord(r.data) ? r.data : {};
  const c = isRecord(r.time_context) && isRecord(r.time_context.coverage) ? r.time_context.coverage : {};
  return pick(d.from, d.to) ?? pick(c.from, c.covered_to);
}

/** 两端都只差一点点（不到较长那段的 1%）算同一时间段：来源的起点常有一两分钟出入 */
function sameWindow(a: ReadWindow, b: ReadWindow): boolean {
  const t = (w: ReadWindow) => [Date.parse(w.from), Date.parse(w.to)];
  const [[a0, a1], [b0, b1]] = [t(a), t(b)];
  const slack = Math.max(a1 - a0, b1 - b0) / 100;
  return Math.abs(a0 - b0) <= slack && Math.abs(a1 - b1) <= slack;
}

export type Windowed = { title: string; window?: ReadWindow };
const span = (w: ReadWindow) => w.from + '～' + w.to;
/** 最多点名几份，避免说明比数据还长 */
const MAX_NAMED = 4;

/** 与这一份时间段不同的其他数据；都相同或来源没写明时不提 */
export function windowGap(target: Windowed, others: Windowed[]): string | undefined {
  const own = target.window;
  if (!own) return;
  const differ = others.filter((x) => x !== target && x.window && !sameWindow(own, x.window));
  if (!differ.length) return;
  return '时间段不同：这份是 ' + span(own) + '；' + differ.slice(0, MAX_NAMED).map((x) => '「' + x.title + '」是 ' + span(x.window!)).join('；') +
    (differ.length > MAX_NAMED ? '；另有 ' + (differ.length - MAX_NAMED) + ' 份也不同' : '') + '。数量和比率不能直接相比或相加，放在一起写时要分别注明时间段';
}
