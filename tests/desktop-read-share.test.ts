import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DesktopReadShare, READ_SHARE_MS, readShareKey } from '../src/shared/desktopReadShare.ts';

describe('同一页面内相同读取共用一次结果', () => {
  it('区块与页面脚本同时读同一接口，只发一次；窗口过后重新发', async () => {
    let now = 0;
    let calls = 0;
    const share = new DesktopReadShare<{ ok: boolean; n: number }>(() => now);
    const call = async () => ({ ok: true, n: ++calls });
    const [a, b] = await Promise.all([share.read('k', call), share.read('k', call)]);
    assert.deepEqual([a.n, b.n, calls], [1, 1, 1]);
    now = READ_SHARE_MS - 1;
    assert.equal((await share.read('k', call)).n, 1);
    now = READ_SHARE_MS;
    assert.equal((await share.read('k', call)).n, 2);
  });

  it('失败和异常不留给后来的调用；不同页面、绑定或参数互不共用', async () => {
    let calls = 0;
    const share = new DesktopReadShare<{ ok: boolean }>(() => 0);
    await share.read('k', async () => { calls++; return { ok: false }; });
    await assert.rejects(share.read('k', async () => { calls++; throw new Error('断网'); }));
    assert.equal((await share.read('k', async () => { calls++; return { ok: true }; })).ok, true);
    assert.equal(calls, 3);
    assert.equal(readShareKey('r', 'b', { x: 1, y: 2 }), readShareKey('r', 'b', { y: 2, x: 1 }));
    const keys = [readShareKey('r', 'b', { x: 1 }), readShareKey('r2', 'b', { x: 1 }), readShareKey('r', 'b2', { x: 1 }), readShareKey('r', 'b', { x: '1' })];
    assert.equal(new Set(keys).size, 4);
  });
});
