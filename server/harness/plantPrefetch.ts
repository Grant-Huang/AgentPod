/**
 * 新闻和工厂一起问时，工厂这一半里没有选择余地的读取由代码先做。
 *
 * 实测本地 9B：列系统、看能力说明、读班次清单各占一次模型往返，时间和额度常在读到产量前用完；
 * 自己挑班次又常把还没开始的班当成“上一班”。来源已登记每个班次的状态，该读哪几班可以由代码确定。
 * 读取全部走模型同一套工具（授权、核对、审计不变），结果按模型自己调用工具的样子写进对话。
 */
import { asksOutput, NEWS } from '../world/planAnswer.ts';
import { shiftReadOperations } from '../world/tools.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';
import type { StepPlan } from './step.ts';
import { runToolCall } from './toolDispatch.ts';

type Row = Record<string, unknown>;
export interface ShiftRead { label: string; args: { line: string; shift: string; local_date: string } }

/**
 * 从班次清单回包里定出要读的班：来源业务日当天已开始的各班，加上一班；同一班只读一次，
 * 既是当天又是上一班时两个身份都写上。多条产线、清单不全或状态不明时返回空，交给模型处理。
 */
export function shiftsToRead(result: Row | undefined): ShiftRead[] {
  const marks = result?.registered_shifts as { lines?: Array<{ line: string; current_shift: Row | null; previous_shift: Row | null }> } | undefined;
  const data = result?.data as Row | undefined;
  const items = data?.items;
  // 还有下一页：别的产线可能在后面，不能当成只有一条
  const more = [data?.next_offset, data?.next_cursor].some((v) => v !== undefined && v !== null && v !== '');
  if (more || result?.truncated || marks?.lines?.length !== 1 || !Array.isArray(items)) return [];
  const { line, previous_shift: previous } = marks.lines[0];
  const today = (result?.relative_window as { today?: { date?: string } } | undefined)?.today?.date;
  const rows = (items as Row[]).filter((r) => r.line === line);
  if (!today || new Set((items as Row[]).map((r) => r.line)).size !== 1) return [];
  const isPrevious = (r: Row) => !!previous && r.shift === previous.shift && r.local_date === previous.local_date;
  const reads = rows.flatMap((r) => {
    const started = r.local_date === today && (r.status === 'in_progress' || r.status === 'ended');
    if (!started && !isPrevious(r)) return [];
    const roles = [started && (r.status === 'in_progress' ? '今天，当班' : '今天，已结束'), isPrevious(r) && '上一班'].filter(Boolean);
    return [{ label: `${roles.join('；')}（${r.local_date} ${r.shift}）`, args: { line, shift: String(r.shift), local_date: String(r.local_date) } }];
  });
  // 一天通常不超过三班；更多说明清单和预期不同，不替模型决定
  return reads.length <= 4 ? reads : [];
}

/** 工厂那一半问的是不是今天、当班或上一班的产量。新闻小段里的“今天”不算；昨天、上周等历史产量交给模型按日期查 */
export function asksCurrentOutput(prompt: string): boolean {
  const plant = prompt.split(/[。？！?!；;，,\n]/).filter((part) => !NEWS.test(part)).join('，');
  // 新闻和工厂写在同一小段里拆不开时，看整句
  const text = asksOutput(plant) ? plant : prompt;
  return asksOutput(text) && /今[天日]|目前|至今|当班|这[一个]*班|上一?个?班/.test(text);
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
  const ops = asksCurrentOutput(ctx.prompt) ? await shiftReadOperations(world_id) : {};
  if (!ops.list) return void restore();
  const reads = shiftsToRead(await call('world_query', { world_id, operation: ops.list, arguments_json: '{}' }));
  restore();
  if (!ops.attainment) return;
  for (const { label, args } of reads) {
    const result = await call('world_query', { world_id, operation: ops.attainment, arguments_json: JSON.stringify(args) });
    // 写明这份数据是哪一班，免得模型再推一遍；也写明产线范围，实测模型会去猜不存在的 LINE-B、LINE-C
    const last = run.conversation.at(-1);
    if (last?.role === 'tool' && result) last.toolResult = { shift_role: label, line_scope: `班次清单只登记了 ${args.line} 一条产线。除非用户点名，不要猜其他产线编号，也不要当成全厂合计`, ...result };
    if (result?.ok) run.prefetchedShifts.push(args.shift);
  }
}
