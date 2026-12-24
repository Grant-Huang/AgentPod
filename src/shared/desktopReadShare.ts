/**
 * 同一页面实例内的相同读取共用一次结果。
 *
 * 区块由宿主读取，页面脚本又常为汇总再读一次同一接口。两次几乎同时发出时，服务端的相同调用间隔
 * （可达 Manifest 声明的 30 秒以上）会拒掉后一次，导致区块显示“读取失败”、桌面无法固化。
 * 这里只合并请求，不放松服务端限频：窗口与服务端下限相同，超出窗口照常发出、照常受限。
 * received_at 由服务端盖章，共用时原样返回，不会把旧数据标成刚收到。
 */
export const READ_SHARE_MS = 5_000;

/** 键与参数书写顺序无关（与服务端 paramsFingerprint 的口径一致：只排顶层键）。 */
export function readShareKey(runSessionId: string, bindingId: string, params: unknown): string {
  const p = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
  return JSON.stringify([runSessionId, bindingId, Object.keys(p).sort().map((k) => [k, p[k]])]);
}

export class DesktopReadShare<T extends { ok: boolean }> {
  private readonly now: () => number;
  private readonly entries = new Map<string, { at: number; settled: boolean; result: Promise<T> }>();

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  read(key: string, call: () => Promise<T>): Promise<T> {
    const t = this.now();
    // 未返回的一直可共用；已返回的只在窗口内共用
    for (const [k, e] of this.entries) if (e.settled && t - e.at >= READ_SHARE_MS) this.entries.delete(k);
    const hit = this.entries.get(key);
    if (hit) return hit.result;
    const entry = { at: t, settled: false, result: call() };
    this.entries.set(key, entry);
    const drop = () => { if (this.entries.get(key) === entry) this.entries.delete(key); };
    // 失败只给当时正在等的调用，不留给后来的
    entry.result.then((r) => { entry.settled = true; if (!r.ok) drop(); }, drop);
    return entry.result;
  }
}
