/**
 * 问自己工厂今天、昨天、前天、当班或上一班的产量时，没有选择余地的读取由代码先做。
 *
 * 实测本地 9B：列系统、看能力说明、读班次清单各占一次模型往返，和新闻一起问时常在读到产量前用完时间和额度；
 * 自己挑班次会把还没开始的班当成“上一班”，还会拿现实日期推“昨天”，或只写一段调用代码当答案。
 * 来源已登记每个班次的状态和站点日期，该读哪几班、当天合计多少都可以由代码确定。
 * 读取全部走模型同一套工具（授权、核对、审计不变），结果按模型自己调用工具的样子写进对话。
 */
import { asksOutput, NEWS } from '../world/planAnswer.ts';
import { shiftReadOperations } from '../world/tools.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';
import type { StepPlan } from './step.ts';
import { runToolCall } from './toolDispatch.ts';

type Row = Record<string, unknown>;
export interface ShiftRead { label: string; day?: string; product?: string; args: { line: string; shift: string; local_date: string } }
/** 要读的范围：days 是往前数几天（0 今天、1 昨天、2 前天），previous 是上一班 */
export interface OutputScope { days: number[]; previous: boolean }

const DAY_NAMES = ['今天', '昨天', '前天'];
/** 一次最多读几班。每班约 2,000 词元，再多本地模型读提示词就可能超过首字等待上限 */
const MAX_READS = 7;

/** 站点日期往前数 n 天。只做日历加减，不涉及时区 */
const daysBefore = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * 从班次清单回包里定出要读的班，以及没有班可读的日子。同一班只读一次，多个身份都写上；还没开始的班不读。
 * 多条产线、清单不全、状态不明，或提问点名了清单之外的对象（别的产线、工单）时返回空，交给模型处理。
 */
export function shiftsToRead(result: Row | undefined, scope: OutputScope, prompt = ''): { reads: ShiftRead[]; missing: string[] } {
  const none = { reads: [], missing: [] };
  const marks = result?.registered_shifts as { lines?: Array<{ line: string; previous_shift: Row | null }> } | undefined;
  const data = result?.data as Row | undefined;
  const items = data?.items;
  // 还有下一页：别的产线可能在后面，不能当成只有一条
  const more = [data?.next_offset, data?.next_cursor].some((v) => v !== undefined && v !== null && v !== '');
  if (more || result?.truncated || marks?.lines?.length !== 1 || !Array.isArray(items)) return none;
  const { line, previous_shift: previous } = marks.lines[0];
  const today = (result?.relative_window as { today?: { date?: string } } | undefined)?.today?.date;
  const rows = items as Row[];
  if (!today || !/^\d{4}-\d{2}-\d{2}$/.test(today) || rows.some((r) => r.line !== line)) return none;
  // 点名了工单或没登记的产线：整条线的数不是用户要的
  const known = new Set(rows.flatMap((r) => [r.line, r.shift, r.product].map((v) => String(v).toUpperCase())));
  const named = prompt.match(/(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+/g) ?? [];
  if (named.some((code) => !known.has(code.toUpperCase()))) return none;
  const dayName = new Map(scope.days.map((n) => [daysBefore(today, n), DAY_NAMES[n]]));
  const wanted = rows.filter((r) => dayName.has(String(r.local_date)));
  // 有不认识的状态（如取消）时，合计会悄悄少算
  if (wanted.some((r) => !['in_progress', 'ended', 'upcoming'].includes(String(r.status)))) return none;
  const seen = new Set<string>();
  const reads = rows.flatMap((r) => {
    // 同一班可能按产品分成多行，读一次就够，重复读会让合计翻倍
    const key = `${r.local_date}|${r.shift}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const date = String(r.local_date);
    const started = r.status === 'in_progress' || r.status === 'ended';
    const day = started ? dayName.get(date) : undefined;
    const isPrevious = scope.previous && !!previous && r.shift === previous.shift && date === previous.local_date;
    if (!day && !isPrevious) return [];
    const roles = [day && `${day}，${r.status === 'in_progress' ? '当班' : '已结束'}`, isPrevious && '上一班'].filter(Boolean);
    return [{ label: `${roles.join('；')}（${date} ${r.shift}）`, ...(day ? { day: date } : {}), product: String(r.product ?? ''),
      args: { line, shift: String(r.shift), local_date: date } }];
  });
  const missing = [...dayName].filter(([date]) => !reads.some((r) => r.day === date))
    .map(([date, name]) => `${name}（${date}，${wanted.some((r) => r.local_date === date) ? '班次还没开始' : '没有登记班次'}）`);
  return reads.length <= MAX_READS ? { reads, missing } : none;
}

/** 按天合计合格数。这一天要读的班有一班没读成、没有合格数或产品不同，就不给合计 */
export function dayTotals(read: Array<{ read: ShiftRead; qualified?: unknown }>): Array<{ date: string; shifts: string[]; qualified_quantity: number }> {
  return [...new Set(read.map((r) => r.read.day))].filter((d): d is string => !!d).flatMap((date) => {
    const own = read.filter((r) => r.read.day === date);
    if (own.some((r) => typeof r.qualified !== 'number') || new Set(own.map((r) => r.read.product)).size !== 1) return [];
    return [{ date, shifts: own.map((r) => r.read.args.shift), qualified_quantity: own.reduce((sum, r) => sum + (r.qualified as number), 0) }];
  });
}

/** 工厂那一半问的是哪几天、是否问上一班的产量；都不是时返回 undefined（上周、指定日期等交给模型查）。新闻小段里的“今天”不算 */
export function outputScope(prompt: string): OutputScope | undefined {
  const plant = prompt.split(/[。？！?!；;，,\n]/).filter((part) => !NEWS.test(part)).join('，');
  // 新闻和工厂写在同一小段里拆不开时，看整句
  const text = asksOutput(plant) ? plant : prompt;
  if (!asksOutput(text)) return undefined;
  const days = [/今[天日]|目前|至今|当班|这[一个]*班/, /昨[天日晚]/, /(?<!大)前[天日](?!气)/].flatMap((re, n) => (re.test(text) ? [n] : []));
  const previous = /上一?个?班/.test(text);
  return days.length || previous ? { days, previous } : undefined;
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
  const scope = outputScope(ctx.prompt);
  const ops = scope ? await shiftReadOperations(world_id) : {};
  if (!scope || !ops.list) return void restore();
  const listResult = await call('world_query', { world_id, operation: ops.list, arguments_json: '{}' });
  restore();
  const { reads, missing } = shiftsToRead(listResult, scope, ctx.prompt);
  const annotate = (extra: Row, result: Row | undefined) => {
    const last = run.conversation.at(-1);
    if (last?.role === 'tool' && result) last.toolResult = { ...extra, ...result };
  };
  if (missing.length) annotate({ no_shift_to_read: `没有可读的班次：${missing.join('、')}。如实说明，不要用其他日期代替` }, listResult);
  if (!ops.attainment) return;
  const done: Array<{ read: ShiftRead; qualified?: unknown }> = [];
  for (const read of reads) {
    const { label, args } = read;
    const result = await call('world_query', { world_id, operation: ops.attainment, arguments_json: JSON.stringify(args) });
    done.push({ read, qualified: result?.ok ? (result.data as Row | undefined)?.qualified_quantity : undefined });
    const totals = done.length === reads.length ? dayTotals(done) : [];
    // 写明这份数据是哪一班，免得模型再推一遍；也写明产线范围，实测模型会去猜不存在的 LINE-B、LINE-C
    annotate({
      shift_role: label,
      line_scope: `班次清单只登记了 ${args.line} 一条产线。除非用户点名，不要猜其他产线编号，也不要当成全厂合计`,
      ...(totals.length ? { day_totals: totals, day_totals_note: '由程序按天相加的合格数，待检不计入；还没开始的班不在内。直接引用，不要重算' } : {}),
    }, result);
    if (result?.ok) run.prefetchedShifts.push(args.shift);
  }
}
