/**
 * 一次分析里各世界最近一次读取截面。跨世界对账由服务端核对，不交给提示词自行判断。
 */
import {
  assessCrossWorldReconcile,
  sliceFromTimeRead,
  type CrossWorldTimeSlice,
  type WorldTimeContext,
} from '../../src/shared/worldTime.ts';
import { analysisClockNow } from './siteCalendar.ts';

export class TimeSliceLedger {
  /** 本轮分析固定的服务端当前时刻。同一轮里的班次判断都用它；接收时间按每次读取各自记录。 */
  readonly frozenAt: string;
  private readonly latest = new Map<string, CrossWorldTimeSlice>();

  constructor(now = analysisClockNow()) {
    this.frozenAt = now.toISOString();
  }

  /** 记下本次读取；若已有另一个世界的截面，返回服务端对账结论。 */
  noteAndReconcile(input: {
    worldId: string;
    source?: string;
    truncated?: boolean;
    timeContext?: WorldTimeContext | null;
  }): ReturnType<typeof assessCrossWorldReconcile> | null {
    const slice = sliceFromTimeRead(input);
    if (!slice) return null;
    this.latest.set(slice.worldId, slice);
    const slices = [...this.latest.values()];
    if (slices.length < 2) return null;
    return assessCrossWorldReconcile(slices);
  }
}
