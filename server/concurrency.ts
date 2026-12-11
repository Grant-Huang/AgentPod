/**
 * 有限并发池：最多同时跑 limit 个任务，结果按输入顺序返回；
 * 遇到取消信号立即停止派发并抛出（已在途的任务由各自的 signal 终止）。
 * 会议纪要的分片抽取与 DAG 的 map 节点共用。
 */
export async function runPool<T, R>(
  list: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  const results = new Array<R>(list.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new Error('已取消');
      const i = next++;
      if (i >= list.length) return;
      results[i] = await worker(list[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}
