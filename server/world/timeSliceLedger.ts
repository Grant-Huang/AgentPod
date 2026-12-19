/**
 * 一次分析里各世界最近一次读取截面。跨世界对账由服务端核对，不交给提示词自行判断。
 */
import {
  assessCrossWorldReconcile,
  sliceFromTimeRead,
  type CrossWorldTimeSlice,
  type WorldTimeContext,
} from '../../src/shared/worldTime.ts';

export class TimeSliceLedger {
  private readonly latest = new Map<string, CrossWorldTimeSlice>();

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
