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

/** 写作要求里有没有说时间。认得宽一些：说了就照用户的，代码不改时间段 */
export const mentionsPeriod = (prompt: string) =>
  /今[天日早晚年]|昨[天日晚]|前[天日]|[本上这当]个?[周月季年日班]|季度|[日周月季年]报|[早中晚夜白]班|最近|过去|截至|目前|当前|现在|实时|近\s*[\d一二两三四五六七八九十几半]|[\d一二两三四五六七八九十半]\s*个?(?:天|日|周|星期|月|小时|分钟)|20\d\d|\d{1,2}[:：]\d{2}/.test(prompt);

/** 可以参加统一的一份读取：own 表示时间段是模型自己指定的，adjustable 表示这个查询能指定起点 */
export type Alignable = Windowed & { source: string; own: boolean; adjustable: boolean };

/**
 * 提问没说时间时，各查询的默认时间段可能是一天，也可能是一周，同一个“最差”会得出不同答案。
 * 同一来源里取用得最多的时间段（一样多时取长的），返回要按它重读的是哪几份；模型自己指定的不动。
 */
export function windowsToAlign(reads: Alignable[]): { index: number; window: ReadWindow }[] {
  const length = (w: ReadWindow) => Date.parse(w.to) - Date.parse(w.from);
  return [...new Set(reads.map((x) => x.source))].flatMap((source) => {
    const groups: ReadWindow[][] = [];
    for (const { window } of reads.filter((x) => x.source === source)) {
      if (!window) continue;
      const same = groups.find((g) => sameWindow(g[0], window));
      if (same) same.push(window); else groups.push([window]);
    }
    if (groups.length < 2) return [];
    const most = groups.sort((a, b) => b.length - a.length || length(b[0]) - length(a[0]))[0];
    // 同一段里各查询的起点常差一两分钟，取最晚的：照最早的去读，别的查询会以“早于来源起点”拒绝
    const target = most.reduce((a, b) => (Date.parse(b.from) > Date.parse(a.from) ? b : a));
    return reads.flatMap((x, index) => (x.source === source && x.window && !x.own && x.adjustable && !sameWindow(x.window, target) ? [{ index, window: target }] : []));
  });
}

/**
 * 按目标时间段改参数，依次试到来源接受为止。先照抄别的查询返回的起点；终点本来就一致时不填，填了可能晚于来源的当前时刻而被拒。
 * 各查询允许的最早起点可能差一两分钟，照抄会被拒，所以再试晚一两分钟的起点。
 */
export function windowArgs(args: Args, own: ReadWindow, target: ReadWindow): Args[] {
  const slack = Math.max(Date.parse(own.to) - Date.parse(own.from), Date.parse(target.to) - Date.parse(target.from)) / 100;
  if (Math.abs(Date.parse(own.to) - Date.parse(target.to)) > slack) return [{ ...args, from: target.from, to: target.to }];
  // 只用作查询参数；报告里的时间仍照抄来源返回的值
  const later = [1, 2].map((n) => Date.parse(target.from) + n * 60_000).filter((t) => t - Date.parse(target.from) <= slack);
  return [{ ...args, from: target.from }, ...later.map((t) => ({ ...args, from: new Date(t).toISOString() }))];
}

/**
 * 来源拒绝了模型自己填的起止时间时，换成能接受的再读一次。模型常把 09:01 取整成 09:00，正好早于来源的起点。
 * 先照抄已读到的时间段里相近的起点（有几个时取最晚的），再不行就不填，用来源的默认时间段。依次试，没有填过起止时间的返回空。
 */
export function acceptedArgs(args: Args, known: (ReadWindow | undefined)[]): Args[] {
  const { from, to: _to, ...rest } = args;
  if (from === undefined && _to === undefined) return [];
  const near = known.filter((w): w is ReadWindow => !!w && Math.abs(Date.parse(w.from) - Date.parse(String(from))) <= (Date.parse(w.to) - Date.parse(w.from)) / 100)
    .sort((a, b) => Date.parse(b.from) - Date.parse(a.from))[0];
  return near ? [{ ...rest, from: near.from }, rest] : [rest];
}

/** 重读的结果确实是目标时间段才采用 */
export const reached = (r: Result, target: ReadWindow): boolean => {
  const w = r.ok === true ? windowOf(r) : undefined;
  return Boolean(w && sameWindow(w, target));
};
