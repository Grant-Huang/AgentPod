/**
 * 问自己工厂某几天（今天、昨天、上周、12月24日等，见 outputDates.ts）、当班或上一班的产量时，没有选择余地的读取由代码先做。
 *
 * 实测本地 9B：列系统、看能力说明、读班次清单各占一次模型往返，和新闻一起问时常在读到产量前用完时间和额度；
 * 自己挑班次会把还没开始的班当成“上一班”，还会拿现实日期推“昨天”，或只写一段调用代码当答案；问上周、指定日期时会猜不存在的班次，再说“没有数据”。
 * 来源已登记每个班次的状态和站点日期，该读哪几班、每天和整段合计多少都可以由代码确定。
 * 读取全部走模型同一套工具（授权、核对、审计不变），结果按模型自己调用工具的样子写进对话。
 */
import { addDays, eachDay, hasOtherPeriod, type DateSpan } from '../world/outputDates.ts';
import { asksDatedOutput, outputScope } from '../world/planAnswer.ts';
import { shiftReadOperations } from '../world/tools.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';
import type { StepPlan } from './step.ts';
import { runToolCall } from './toolDispatch.ts';

type Row = Record<string, unknown>;
export interface ShiftRead { label: string; day?: string; product?: string; args: { line: string; shift: string; local_date: string } }
/** 读到的一班；读失败时 data 为空 */
export interface ShiftResult { read: ShiftRead; data?: Row }

/** 一次最多读几班：一个季度、每天两班以内。更长的范围请用户缩小 */
const MAX_READS = 190;
/** 逐班读取最多用多久。来源慢时停下来说明，留出时间给模型回答（工厂任务默认时限 420 秒） */
const READ_BUDGET_MS = 180_000;
/** 有数据的天数超过这个数时按月合计：一个季度逐天写要近万词元 */
const MAX_LISTED_DAYS = 31;
/** 超过这个数，逐班的回包不进对话，只留按天、整段的合计：一个月逐班写要近两万词元 */
const MAX_LISTED_READS = 14;
/** 班次清单最多翻几页；还没翻完就不替模型决定 */
const MAX_LIST_PAGES = 10;
/** 超过这个数就只留每班的关键数。完整回包每班约 2,000 词元，本地模型读提示词可能超过首字等待上限 */
const MAX_FULL_READS = 3;
/** 问到这些才需要工单、小时、负荷等明细。只问产量时不给：实测模型会拿工单样本编出“其余 90 件待检” */
const WANTS_DETAIL = /为什么|为何|原因|怎么回事|分析|工单|订单|明细|详细|小时|时段|迟交|逾期|交付|负荷|产能|缺口|插单|瓶颈/;
const BRIEF_FIELDS = ['from', 'to', 'qualified_quantity', 'pending_inspection_quantity', 'plan_quantity', 'attainment_rate'];

/** 把连续的日子并成一段：“2026-12-14 至 2026-12-19” */
function ranges(dates: string[]): string {
  const out: string[][] = [];
  for (const d of dates) {
    const last = out.at(-1);
    if (last && addDays(last.at(-1)!, 1) === d) last.push(d); else out.push([d]);
  }
  return out.map((r) => (r.length > 1 ? `${r[0]} 至 ${r.at(-1)}` : r[0])).join('、');
}

/**
 * 从班次清单回包里定出要读的班，以及没有班可读的日子。同一班只读一次，多个身份都写上；还没开始的班不读。
 * 多条产线、清单不全、状态不明，或提问点名了清单之外的对象（别的产线、工单）时返回空，交给模型处理。
 */
export function shiftsToRead(result: Row | undefined, prompt: string): { reads: ShiftRead[]; missing: string[]; spans: DateSpan[]; tooMany?: number } {
  const none = { reads: [], missing: [], spans: [] };
  const marks = result?.registered_shifts as { lines?: Array<{ line: string; previous_shift: Row | null }> } | undefined;
  const data = result?.data as Row | undefined;
  const items = data?.items;
  // 还有下一页：别的产线可能在后面，不能当成只有一条
  const more = [data?.next_offset, data?.next_cursor].some((v) => v !== undefined && v !== null && v !== '');
  if (more || result?.truncated || marks?.lines?.length !== 1 || !Array.isArray(items)) return none;
  const { line, previous_shift: previous } = marks.lines[0];
  const today = (result?.relative_window as { today?: { date?: string } } | undefined)?.today?.date;
  const all = items as Row[];
  if (!today || !/^\d{4}-\d{2}-\d{2}$/.test(today) || all.some((r) => r.line !== line)) return none;
  const scope = outputScope(prompt, today);
  if (!scope) return none;
  // 点名了工单或没登记的产线：整条线的数不是用户要的
  const known = new Set(all.flatMap((r) => [r.line, r.shift, r.product].map((v) => String(v).toUpperCase())));
  const named = (prompt.match(/(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+/g) ?? []).map((code) => code.toUpperCase());
  if (named.some((code) => !known.has(code)) || /\d\s*号(?:产?线|机|设备|车间|工位|炉)/.test(prompt)) return none;
  // 点名了班次就只读那几班，合计也只算它们
  const isNamed = (r: Row) => named.includes(String(r.shift).toUpperCase());
  const rows = all.some(isNamed) ? all.filter(isNamed) : all;
  const spanOf = (date: string) => scope.spans.find((s) => s.from <= date && date <= s.to);
  const wanted = rows.filter((r) => spanOf(String(r.local_date)));
  // 有不认识的状态（如取消）时，合计会悄悄少算
  if (wanted.some((r) => !['in_progress', 'ended', 'upcoming'].includes(String(r.status)))) return none;
  const seen = new Set<string>();
  const reads = rows.flatMap((r) => {
    // 同一班可能按产品分成多行，读一次就够，重复读会让合计翻倍
    const key = `${r.local_date}|${r.shift}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const date = String(r.local_date);
    const day = r.status === 'in_progress' || r.status === 'ended' ? spanOf(date) : undefined;
    const isPrevious = scope.previous && !!previous && r.shift === previous.shift && date === previous.local_date;
    if (!day && !isPrevious) return [];
    const roles = [day && `${day.name}，${r.status === 'in_progress' ? '当班' : '已结束'}`, isPrevious && '上一班'].filter(Boolean);
    return [{ label: `${roles.join('；')}（${date} ${r.shift}）`, ...(day ? { day: date } : {}), product: String(r.product ?? ''),
      args: { line, shift: String(r.shift), local_date: date } }];
  });
  if (reads.length > MAX_READS) return { ...none, tooMany: reads.length };
  const why = (date: string) => (date > today ? `还没到，来源的站点日期是 ${today}` : wanted.some((r) => r.local_date === date) ? '班次还没开始' : '没有登记班次');
  const missing = scope.spans.flatMap((s) => {
    const byReason = new Map<string, string[]>();
    for (const d of eachDay(s)) if (!reads.some((r) => r.day === d)) byReason.set(why(d), [...(byReason.get(why(d)) ?? []), d]);
    return [...byReason].map(([reason, dates]) => `${s.name}（${ranges(dates)}，${reason}）`);
  });
  return { reads, missing, spans: scope.spans };
}

/** 几班相加：合格数为主，待检另列。有一班没读成、没有合格数或产品不同时返回 undefined */
function addUp(own: ShiftResult[]): Row | undefined {
  const sum = (key: string) => own.every((r) => typeof r.data?.[key] === 'number') ? own.reduce((n, r) => n + (r.data![key] as number), 0) : undefined;
  const qualified = sum('qualified_quantity');
  if (!own.length || qualified === undefined || new Set(own.map((r) => r.read.product)).size !== 1) return undefined;
  const pending = sum('pending_inspection_quantity');
  const plan = sum('plan_quantity');
  return { qualified_quantity: qualified, ...(pending === undefined ? {} : { pending_inspection_quantity: pending }),
    ...(plan ? { plan_quantity: plan, attainment_rate: Number((qualified / plan).toFixed(4)) } : {}) };
}

/** 各班次的合格数小计。实测模型自己按列相加会算错 */
function byShift(own: ShiftResult[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of own) out[r.read.args.shift] = (out[r.read.args.shift] ?? 0) + (r.data!.qualified_quantity as number);
  return out;
}

/** 整段的分班小计：合格、待检、计划都给。只给合格数时，实测模型会自己编各班的计划数 */
const byShiftFull = (own: ShiftResult[]) => Object.fromEntries([...new Set(own.map((r) => r.read.args.shift))].map((shift) => {
  const mine = own.filter((r) => r.read.args.shift === shift);
  return [shift, { shift_count: mine.length, ...addUp(mine) }];
}));

/** 按月合计 */
export function monthTotals(read: ShiftResult[]): Row[] {
  return [...new Set(read.flatMap((r) => (r.read.day ? [r.read.day.slice(0, 7)] : [])))].sort().flatMap((month) => {
    const own = read.filter((r) => r.read.day?.startsWith(month));
    const total = addUp(own);
    return total ? [{ month, days_with_data: new Set(own.map((r) => r.read.day)).size, by_shift: byShift(own), ...total }] : [];
  });
}

/** 按天合计 */
export function dayTotals(read: ShiftResult[]): Row[] {
  return [...new Set(read.map((r) => r.read.day))].filter((d): d is string => !!d).sort().flatMap((date) => {
    const own = read.filter((r) => r.read.day === date);
    const total = addUp(own);
    return total ? [{ date, by_shift: byShift(own), ...total }] : [];
  });
}

/** 多天的整段合计，写明实际有数据的天数；段内有一班没读成就不给，并说明原因 */
export function periodTotals(read: ShiftResult[], spans: DateSpan[]): Row[] {
  return spans.filter((s) => s.from !== s.to).flatMap((s) => {
    const own = read.filter((r) => r.read.day && s.from <= r.read.day && r.read.day <= s.to);
    if (!own.length) return [];
    const total = addUp(own);
    const days = eachDay(s).length;
    const covered = new Set(own.map((r) => r.read.day)).size;
    return [{ period: `${s.name}（${s.from} 至 ${s.to}）`, days, days_with_data: covered,
      ...(total ? { shift_count: own.length, ...total, by_shift: byShiftFull(own) } : { unavailable: '有班次没读成、没有合格数或产品不同，不要给整段合计' }),
      ...(total && covered < days ? { partial: `只有 ${covered} 天有数据，不是完整的 ${days} 天，回答时要写明` } : {}) }];
  });
}

/** 写明提问说的是哪几天。实测模型会把“上周一共”读成“上周一”，再答当天产量为 0 */
export function askedDates(prompt: string, spans: DateSpan[]): string {
  const dates = spans.map((s) => (s.from === s.to ? `${s.name}（${s.from}）` : `${s.name}（${s.from} 至 ${s.to}，共 ${eachDay(s).length} 天）`)).join('、');
  return `提问说的日子是${dates}${/(?:周|星期|礼拜)一共/.test(prompt) ? '。“周一共”是整周一共，不是周一' : ''}${
    hasOtherPeriod(prompt) ? '。提问里还有别的时间范围没有读，请另行查询，查不到就如实说明，不要漏答' : ''}`;
}

/** 先做能确定的读取。只有一个可用外部系统时才往下读；读到达成数据才算本轮查过业务 */
export async function prefetchPlant(ctx: HarnessContext, run: HarnessRun): Promise<void> {
  const step: StepPlan = { phase: 'prepare', stepTools: ctx.enabledTools, systemInstruction: '' };
  const before = { worldToolCalled: run.worldToolCalled, worldReadAttempted: run.worldReadAttempted, worldReadOk: run.worldReadOk };
  let seq = 0;
  const call = async (name: 'world_list' | 'world_describe' | 'world_query', args: Row): Promise<Row | undefined> => {
    const one = { id: `call_plant_${++seq}_${Date.now()}`, name, args };
    run.conversation.push({ role: 'assistant', text: '', assistantToolCalls: [one] });
    await runToolCall(ctx, run, step, one);
    return run.conversation.at(-1)?.toolResult as Row | undefined;
  };
  // 只列系统、看说明、读班次清单不算查过产量：之后只答新闻仍要提醒，没读到的数值仍要拦
  const restore = () => Object.assign(run, before);

  const listed = await call('world_list', {});
  const usable = (listed?.ok ? listed.worlds as Array<{ world_id: string; unavailable?: boolean }> : []).filter((w) => !w.unavailable);
  if (usable.length !== 1 || !ctx.enabledTools.includes('world_describe')) return void restore();
  const world_id = usable[0].world_id;
  await call('world_describe', { world_id });
  const ops = asksDatedOutput(ctx.prompt) ? await shiftReadOperations(world_id) : {};
  if (!ops.list) return void restore();
  const listResult = await call('world_query', { world_id, operation: ops.list, arguments_json: '{}' });
  // 丢掉刚写进对话的一次调用和它的回包：数据已由代码收下
  const drop = () => run.conversation.splice(-2);
  // 登记的班次多了会分页：后面几页也读完，否则既找不到早些的日子，也不知道有没有别的产线
  let full = listResult;
  for (let page = 1; page < MAX_LIST_PAGES && ops.listPages; page++) {
    const data = full?.data as Row | undefined;
    if (typeof data?.next_offset !== 'number' || !Array.isArray(data.items) || ctx.signal?.aborted) break;
    const next = await call('world_query', { world_id, operation: ops.list, arguments_json: JSON.stringify({ offset: data.next_offset }) });
    const more = next?.ok && !next.truncated ? next.data as Row | undefined : undefined;
    if (!Array.isArray(more?.items) || more.next_offset === data.next_offset) break;
    drop();
    full = { ...full, data: { ...data, items: [...data.items, ...more.items], next_offset: more.next_offset } };
  }
  restore();
  const { reads, missing, spans, tooMany } = shiftsToRead(full, ctx.prompt);
  const annotate = (extra: Row) => {
    const last = run.conversation.at(-1);
    if (last?.role === 'tool') last.toolResult = { ...extra, ...(last.toolResult as Row) };
  };
  // 对话里只有清单首页：后面几页读过、或范围太长没读，都要写明，免得模型再翻页或自己估
  if (full !== listResult) annotate({ pages_note: '后面几页班次已由程序读完，不用再翻页' });
  if (tooMany) annotate({ too_many_shifts: `问到的范围有 ${tooMany} 个班，超过一次能读的 ${MAX_READS} 个，没有读取产量。请让用户缩小范围（例如按月或按季度问），不要估算` });
  const asked = spans.length ? { asked_dates: askedDates(ctx.prompt, spans) } : {};
  if (missing.length) {
    // 来源从哪一刻才开始有数据：之前的日子是没有记录，不是没有生产
    const start = (listResult?.time_context as { anchor?: { anchor_local?: string } } | undefined)?.anchor?.anchor_local;
    const early = start && spans.some((s) => s.from <= start.slice(0, 10));
    const note = `没有可读的班次：${missing.join('、')}。${early ? `来源从 ${start.slice(0, 16).replace('T', ' ')} 才开始有数据，更早的产量未知（来源没有记录）。` : ''}`;
    annotate({ ...asked, no_shift_to_read: `${note}如实说明，不要用其他日期代替` });
    // 问到的全都没有，才算有了结论；还问了别的时间、上一班或别的事（停机、库存）时不下结论
    if (!reads.length && !/停机|设备|库存|工单|订单|缺料|故障|原因|为什么|为何|节拍|OEE/i.test(ctx.prompt) && !hasOtherPeriod(ctx.prompt) && !/上一?个?班/.test(ctx.prompt)) run.noShiftNote = note;
  }
  if (!ops.attainment) return;
  const done: ShiftResult[] = [];
  const brief = reads.length > MAX_FULL_READS || !WANTS_DETAIL.test(ctx.prompt);
  const started = Date.now();
  for (const read of reads) {
    const { label, args } = read;
    if (ctx.signal?.aborted) return;
    if (Date.now() - started > READ_BUDGET_MS) {
      annotate({ ...asked, reading_stopped: `来源较慢，${reads.length} 个班只读了 ${done.length} 个就停了，没有合计。请让用户缩小范围，不要用已读的部分推算` });
      return;
    }
    const result = await call('world_query', { world_id, operation: ops.attainment, arguments_json: JSON.stringify(args) });
    const data = result?.ok ? result.data as Row | undefined : undefined;
    done.push({ read, data });
    const finished = done.length === reads.length;
    const long = new Set(done.map((r) => r.read.day)).size > MAX_LISTED_DAYS;
    const totals = finished && !long ? dayTotals(done) : [];
    const months = finished && long ? monthTotals(done) : [];
    const periods = finished ? periodTotals(done, spans) : [];
    // 班次多或只问产量时只留关键数；来源、水位等说明留在最后一份里
    const shown = brief && result?.ok ? {
      ...(finished ? result : { ok: true, operation: ops.attainment }),
      data: Object.fromEntries(BRIEF_FIELDS.flatMap((k) => (data?.[k] === undefined ? [] : [[k, data[k]]]))),
    } : result;
    // 写明这份数据是哪一班，免得模型再推一遍；也写明产线范围，实测模型会去猜不存在的 LINE-B、LINE-C
    const extra: Row = { ...(finished ? asked : {}), shift_role: label };
    if (finished || !brief) extra.line_scope = `班次清单只登记了 ${args.line} 一条产线。除非用户点名，不要猜其他产线编号，也不要当成全厂合计`;
    if (periods.length) extra.period_totals = periods;
    if (totals.length) extra.day_totals = totals;
    if (months.length) extra.month_totals = months;
    if (periods.length || totals.length || months.length) extra.totals_note = '由程序相加的合格数，待检另列、不计入；还没开始的班不在内。直接引用，不要重算';
    const last = run.conversation.at(-1);
    if (last?.role === 'tool' && shown) last.toolResult = { ...extra, ...shown };
    // 读失败的那次留着，让模型知道哪一班没读到
    if (reads.length > MAX_LISTED_READS && result?.ok && !finished) drop();
    if (result?.ok) run.prefetchedShifts.push(args.shift);
  }
}
