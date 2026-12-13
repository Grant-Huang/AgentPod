/**
 * 桌面读调用的服务端频率限制（对应 DESKTOP_ARCHITECTURE_PRINCIPLES.md 反模式 7）。
 *
 * 为什么放在服务端：生成的桌面页面是模型写的，`setInterval(() => invoke(...), 500)` 这种轮询没法靠提示词杜绝；
 * 多个桌面同时打开时，就是对 MES/ERP 生产库的无限轮询。前端自觉不算保证，所以限制在服务端强制执行。
 *
 * 两道限制，都按"页面实例"（桌面运行会话 ID）隔离，互不影响：
 *  1. 相同调用（同一绑定 + 同一组参数）两次之间至少间隔 N 秒；
 *  2. 同一绑定每分钟总调用数上限——防止"每次换个参数"绕过第 1 条。
 * 被拒绝的调用不计入，不会因为反复重试而延长封锁。限制只作用于真正会打到外部世界的读调用；
 * 白名单拒绝、写操作拒绝、Dry-run 都在它之前返回，不消耗额度。
 *
 * 这里的数字是第一版的经验值，不是从某个标准里查来的；要调整改下面三个常量即可。
 */
import crypto from 'crypto';

/** 相同调用之间的最短间隔（秒）。Manifest 声明了更大的 refreshIntervalSec 时取更大者。 */
export const MIN_REFRESH_FLOOR_SEC = 5;
/** Manifest 声明的刷新间隔上限（秒）：防止模型写出 3600 把看板锁死一小时。 */
export const MAX_REFRESH_SEC = 300;
/** 同一页面实例、同一绑定，每分钟最多放行的调用数。 */
export const MAX_CALLS_PER_MINUTE = 60;

const WINDOW_MS = 60_000;
/** 记录条数超过这个数就清理过期条目，避免内存无限增长。 */
const PRUNE_THRESHOLD = 5000;

export type ThrottleDecision =
  | { ok: true }
  | { ok: false; retryAfterSec: number; reason: 'identical' | 'budget' };

/** 生效的相同调用最短间隔：不低于下限，不高于上限，Manifest 声明的值夹在中间。 */
export function effectiveMinIntervalSec(manifestRefreshSec?: number): number {
  const declared = typeof manifestRefreshSec === 'number' && Number.isFinite(manifestRefreshSec) ? manifestRefreshSec : 0;
  return Math.min(MAX_REFRESH_SEC, Math.max(MIN_REFRESH_FLOOR_SEC, declared));
}

/** 参数的稳定指纹（键排序后哈希），用来判断"是不是同一个调用"。 */
export function paramsFingerprint(params: Record<string, unknown>): string {
  const sorted = Object.keys(params)
    .sort()
    .map((k) => [k, params[k]]);
  return crypto.createHash('sha1').update(JSON.stringify(sorted)).digest('hex').slice(0, 16);
}

export class DesktopInvokeThrottle {
  private readonly now: () => number;
  private readonly lastIdentical = new Map<string, number>();
  private readonly windows = new Map<string, number[]>();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /**
   * 判断这次读调用是否放行；放行时同时记账。
   * @param instanceKey 页面实例（桌面运行会话），不同实例互不影响
   * @param bindingId   Manifest 里的绑定 ID
   * @param fingerprint 参数指纹，见 paramsFingerprint
   * @param minIntervalSec 相同调用最短间隔，见 effectiveMinIntervalSec
   */
  check(instanceKey: string, bindingId: string, fingerprint: string, minIntervalSec: number): ThrottleDecision {
    const t = this.now();
    const idKey = `${instanceKey}|${bindingId}|${fingerprint}`;
    const budgetKey = `${instanceKey}|${bindingId}`;

    const last = this.lastIdentical.get(idKey);
    if (last !== undefined && t - last < minIntervalSec * 1000) {
      return { ok: false, retryAfterSec: Math.ceil((minIntervalSec * 1000 - (t - last)) / 1000), reason: 'identical' };
    }

    const recent = (this.windows.get(budgetKey) ?? []).filter((x) => t - x < WINDOW_MS);
    if (recent.length >= MAX_CALLS_PER_MINUTE) {
      return { ok: false, retryAfterSec: Math.ceil((recent[0] + WINDOW_MS - t) / 1000), reason: 'budget' };
    }

    recent.push(t);
    this.windows.set(budgetKey, recent);
    this.lastIdentical.set(idKey, t);
    if (this.lastIdentical.size > PRUNE_THRESHOLD || this.windows.size > PRUNE_THRESHOLD) this.prune(t);
    return { ok: true };
  }

  /** 清理已经不再起作用的记录（相同调用间隔上限 + 预算窗口之外）。 */
  private prune(t: number): void {
    const keepMs = Math.max(MAX_REFRESH_SEC * 1000, WINDOW_MS);
    for (const [k, v] of this.lastIdentical) if (t - v > keepMs) this.lastIdentical.delete(k);
    for (const [k, v] of this.windows) if (v.every((x) => t - x >= WINDOW_MS)) this.windows.delete(k);
  }
}

let singleton = new DesktopInvokeThrottle();

export function getDesktopInvokeThrottle(): DesktopInvokeThrottle {
  return singleton;
}

/** 仅测试使用：换一个干净的（可注入假时钟的）实例。 */
export function resetDesktopThrottleForTests(now?: () => number): DesktopInvokeThrottle {
  singleton = new DesktopInvokeThrottle(now);
  return singleton;
}
