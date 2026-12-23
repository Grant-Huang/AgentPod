/**
 * 对照运行（A/B）里的"工具结果共用"。
 *
 * 为什么需要：A/B 对照的前提是"只改一个变量"。如果两侧各自调一遍检索、各自跑一遍耗时的前置流水线，
 *  1. 两侧拿到的证据本身就不同（检索结果随时间变、抽取有随机性），变量被污染；
 *  2. 成本翻倍，且两路并发还会互相撞限流。
 * 所以同一轮对照里，两侧用"完全相同的输入"调用同一个工具时，只真正执行一次，另一侧直接复用（含并发时等待）。
 *
 * 用法（对调用方透明、通用）：
 *  - 路由层：`withSharedRun(runId, () => 处理请求)`，runId 由前端为每一轮对照生成，两侧相同；
 *  - 任意工具位置：`const { value, shared } = await sharedMemo('命名空间', 输入的稳定键, () => 真正执行())`。
 * 没有对照（runId 为空）时 sharedMemo 就是直接执行，行为与之前完全一致。
 *
 * 只应该对"同输入应得同输出的证据类工具"使用，例如联网检索、耗时的前置流水线。
 * 有副作用的操作（装技能、写文件、写记忆）和瞬时的确定性操作（只读 SQL）不要走这里。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

export interface RunScope {
  runId: string;
  /**
   * false = 本轮不共用工具结果：两侧各自真实执行。
   * 注意 runId 仍然存在——它同时是"这是对照运行"的标记，写入拦截（compareGuard）靠它判断，不能因为不共用就丢掉。
   */
  share: boolean;
}

const scopeStorage = new AsyncLocalStorage<RunScope>();

interface RunEntries {
  createdAt: number;
  entries: Map<string, Promise<unknown>>;
}

const runs = new Map<string, RunEntries>();
/** 一轮对照的结果最多保留这么久；之后无人会再复用，只占内存 */
export const SHARED_RUN_TTL_MS = 30 * 60 * 1000;
const MAX_RUNS = 100;

function prune(now: number): void {
  for (const [id, r] of runs) {
    if (now - r.createdAt > SHARED_RUN_TTL_MS) runs.delete(id);
  }
  // 兜底：对照轮次过多时丢弃最旧的（Map 按插入顺序迭代）
  while (runs.size > MAX_RUNS) {
    const oldest = runs.keys().next().value;
    if (oldest === undefined) break;
    runs.delete(oldest);
  }
}

/** 在 runId 的作用域内执行 fn；runId 为空时原样执行（不是对照请求） */
export function withSharedRun<T>(runId: string | undefined, fn: () => T, opts: { share?: boolean } = {}): T {
  const id = (runId || '').trim().slice(0, 120);
  return id ? scopeStorage.run({ runId: id, share: opts.share !== false }, fn) : fn();
}

/** 取当前对照作用域的快照（非对照请求为 undefined），供后台任务随输入一起保存 */
export function currentSharedScope(): RunScope | undefined {
  const scope = scopeStorage.getStore();
  return scope ? { ...scope } : undefined;
}

/**
 * 按保存下来的作用域执行后台任务；scope 为空时**显式退出**外层作用域。
 * 为什么需要：AsyncLocalStorage 会沿着调用链传递。任务排队时由别的任务收尾后拉起、或由
 * “重试”接口重新拉起时，继承到的是调用方的作用域而不是任务自己的：对照任务可能丢掉写入拦截，
 * 普通任务也可能被误拦。
 */
export function runInSharedScope<T>(scope: RunScope | undefined, fn: () => T): T {
  return scope ? scopeStorage.run(scope, fn) : scopeStorage.exit(fn);
}

/** 当前是否处在对照运行中 */
export function currentSharedRunId(): string | undefined {
  return scopeStorage.getStore()?.runId;
}

/** 把任意输入压成稳定的短键（对象按键名排序，保证"同输入同键"） */
export function stableKey(input: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, norm(x)])
      );
    }
    return v;
  };
  return crypto.createHash('sha1').update(JSON.stringify(norm(input))).digest('hex');
}

/**
 * 同一轮对照里，相同 (namespace, key) 只执行一次。
 * 返回 shared=true 表示结果来自另一侧（已完成或正在进行，后者会等待它完成）。
 * 另一侧执行失败时不缓存失败：本侧自己再执行一次（失败可能只是对方的限流或取消）。
 */
export async function sharedMemo<T>(
  namespace: string,
  key: string,
  compute: () => Promise<T>
): Promise<{ value: T; shared: boolean }> {
  const scope = scopeStorage.getStore();
  // 不在对照运行里，或本轮关闭了共用：各自真实执行，不读也不写缓存
  if (!scope || !scope.share) return { value: await compute(), shared: false };

  const now = Date.now();
  prune(now);
  let run = runs.get(scope.runId);
  if (!run) {
    run = { createdAt: now, entries: new Map() };
    runs.set(scope.runId, run);
  }
  const fullKey = `${namespace}:${key}`;
  const existing = run.entries.get(fullKey);
  if (existing) {
    try {
      return { value: (await existing) as T, shared: true };
    } catch {
      // 对方失败：清掉失败项（若仍是它），本侧自己执行
      if (run.entries.get(fullKey) === existing) run.entries.delete(fullKey);
    }
  }
  const promise = compute();
  run.entries.set(fullKey, promise);
  try {
    return { value: await promise, shared: false };
  } catch (err) {
    if (run.entries.get(fullKey) === promise) run.entries.delete(fullKey);
    throw err;
  }
}

/** 相同 (namespace, key) 是否已由对照另一侧开始执行：调用 sharedMemo 前用来提示“正在等待” */
export function sharedPending(namespace: string, key: string): boolean {
  const scope = scopeStorage.getStore();
  return Boolean(scope?.share && runs.get(scope.runId)?.entries.has(`${namespace}:${key}`));
}

/** 仅测试用：清空所有对照运行的缓存 */
export function _resetSharedResultsForTest(): void {
  runs.clear();
}
