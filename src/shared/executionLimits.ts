// Seconds. Deployment overrides are resolved only on the server.
export const executionLimits = {
  route: { label: 'Native 内部路由', seconds: 8, max: 30 },
  native: { label: 'Native 普通任务', seconds: 180, max: 1800 },
  artifact: { label: 'Native 文件生成', seconds: 480, max: 3600 },
  first: { label: '兼容网关首块等待', seconds: 120, max: 600 },
  idle: { label: '兼容网关块间空闲', seconds: 60, max: 600 },
};
/** 查外部系统的 Native 任务的默认总时限：多步取数，慢模型一步就可能要一两分钟。卡死的请求由块间空闲超时更早中止 */
export const WORLD_TASK_MS = 420_000;
export type LimitKey = keyof typeof executionLimits;
export type TimeoutSettings = Partial<Record<LimitKey, number>>;
export function limitMs(key: LimitKey, values?: TimeoutSettings): number {
  const { seconds, max } = executionLimits[key];
  const v = values?.[key];
  return 1000 * (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : seconds);
}
