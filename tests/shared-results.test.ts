/**
 * A/B 对照的"工具结果共用"：同一轮对照里，两侧用相同输入调用同一个工具时只真正执行一次。
 * 覆盖：并发等待、已完成复用、输入不同不共用、失败不缓存、无对照时原样执行、跨轮隔离、键稳定。
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  _resetSharedResultsForTest,
  currentSharedRunId,
  sharedMemo,
  stableKey,
  withSharedRun,
} from '../server/sharedResults.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterEach(() => _resetSharedResultsForTest());

describe('sharedMemo', () => {
  it('没有对照作用域：每次都原样执行，shared 恒为 false', async () => {
    let n = 0;
    const run = () => sharedMemo('t', 'k', async () => ++n);
    assert.deepEqual(await run(), { value: 1, shared: false });
    assert.deepEqual(await run(), { value: 2, shared: false });
    assert.equal(currentSharedRunId(), undefined);
  });

  it('同一轮里两侧并发调用相同输入：只执行一次，后到的一侧等待并复用', async () => {
    let n = 0;
    const compute = async () => {
      n++;
      await sleep(40);
      return { sources: ['s1'] };
    };
    const [a, b] = await Promise.all([
      withSharedRun('run1', () => sharedMemo('web_search', 'q', compute)),
      withSharedRun('run1', () => sharedMemo('web_search', 'q', compute)),
    ]);
    assert.equal(n, 1, '只真正执行一次');
    assert.equal(a.value, b.value, '两侧拿到同一份结果');
    assert.deepEqual([a.shared, b.shared].sort(), [false, true], '恰有一侧是复用');
  });

  it('先完成的结果，后来的一侧也直接复用', async () => {
    let n = 0;
    const compute = async () => ++n;
    const a = await withSharedRun('run2', () => sharedMemo('x', 'k', compute));
    const b = await withSharedRun('run2', () => sharedMemo('x', 'k', compute));
    assert.equal(a.shared, false);
    assert.equal(b.shared, true);
    assert.equal(b.value, 1);
  });

  it('输入不同、命名空间不同、轮次不同，都不共用', async () => {
    let n = 0;
    const compute = async () => ++n;
    await withSharedRun('run3', () => sharedMemo('ns', 'k1', compute));
    const diffKey = await withSharedRun('run3', () => sharedMemo('ns', 'k2', compute));
    const diffNs = await withSharedRun('run3', () => sharedMemo('other', 'k1', compute));
    const diffRun = await withSharedRun('run4', () => sharedMemo('ns', 'k1', compute));
    for (const r of [diffKey, diffNs, diffRun]) assert.equal(r.shared, false);
    assert.equal(n, 4);
  });

  it('另一侧执行失败时不缓存失败：本侧自己再执行一次', async () => {
    let n = 0;
    const flaky = async () => {
      n++;
      await sleep(20);
      if (n === 1) throw new Error('限流');
      return 'ok';
    };
    const [a, b] = await Promise.allSettled([
      withSharedRun('run5', () => sharedMemo('x', 'k', flaky)),
      withSharedRun('run5', () => sharedMemo('x', 'k', flaky)),
    ]);
    assert.equal(a.status, 'rejected', '先执行的一侧如实失败');
    assert.equal(b.status, 'fulfilled', '等待的一侧自己重试后成功');
    assert.equal((b as PromiseFulfilledResult<{ value: string }>).value.value, 'ok');
    assert.equal(n, 2);
  });

  it('作用域只在 withSharedRun 内有效', async () => {
    assert.equal(currentSharedRunId(), undefined);
    await withSharedRun('run6', async () => {
      await sleep(1);
      assert.equal(currentSharedRunId(), 'run6', '跨 await 仍然保持');
    });
    assert.equal(currentSharedRunId(), undefined);
    // runId 为空 = 非对照请求
    await withSharedRun('', async () => assert.equal(currentSharedRunId(), undefined));
  });
});

describe('stableKey', () => {
  it('对象键顺序不影响结果；值不同则键不同；undefined 字段被忽略', () => {
    assert.equal(stableKey({ a: 1, b: { c: 2, d: [1, 2] } }), stableKey({ b: { d: [1, 2], c: 2 }, a: 1 }));
    assert.notEqual(stableKey({ a: 1 }), stableKey({ a: 2 }));
    assert.equal(stableKey({ a: 1, x: undefined }), stableKey({ a: 1 }));
    assert.notEqual(stableKey([1, 2]), stableKey([2, 1]), '数组顺序有意义（如来源编号的起点）');
  });
});
