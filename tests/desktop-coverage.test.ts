/**
 * 桌面固定提示“仅显示部分数据”：条数和是否还有更多只取自读取结果。
 * 覆盖截断、完整、总数未知，以及外壳提示行的去重与替换。真实浏览器里的显示见 desktop-blocks-browser.test.ts。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { desktopBlockEngine, type DesktopRequiredBlock } from '../src/shared/desktopBlocks.ts';
import { canvasText, coverageLines, readByListBlock, recordCoverage, SAME_ROUND_MS, type CanvasCoverage } from '../src/shared/desktopCoverage.ts';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ no: 'WO-' + i }));
const text = (res: object, args?: object, path?: string) => desktopBlockEngine.readCoverage(res, args, path)?.text ?? null;

describe('一次读取是否只拿到一部分', () => {
  it('还有更多：来源给了总数就写总数，没给就写明未提供', () => {
    assert.equal(text({ data: { items: rows(20), next_offset: 20, total: 57 } }), '仅前 20 条，共 57 条');
    for (const more of [{ next_offset: 20 }, { next_cursor: 'k' }, { next_after_edge_id: 'E' }, { next_after: '2026-03-08T08:00:00+08:00' }, { has_more: true }, { truncated: true }]) {
      assert.equal(text({ data: { items: rows(20), ...more } }), '仅前 20 条，还有更多（来源未提供总数）', JSON.stringify(more));
    }
    assert.equal(text({ truncated: true, data: { items: rows(3) } }), '仅前 3 条，还有更多（来源未提供总数）');
    // total 不大于已读条数，说明它不是这张表的总数，不采用
    assert.equal(text({ data: { items: rows(20), next_offset: 20, total: 5 } }), '仅前 20 条，还有更多（来源未提供总数）');
  });

  it('读完整时没有提示：续页字段为空、has_more 为 false、来源没有分页', () => {
    assert.equal(text({ data: { items: rows(20), next_offset: null, total: 20 } }, { limit: 20 }), null);
    // has_more 比续页字段明确：有的来源读完了仍给下一次的起点
    assert.equal(text({ data: { items: rows(5), has_more: false, next_after: '2026-03-08T23:00:00+08:00' } }), null);
    assert.equal(text({ data: { equipment: rows(26) } }), null);
    // 只有 total 时：与读到的位置相等就是读全了，即使条数顶到上限
    assert.equal(text({ data: { items: rows(20), total: 20 } }, { limit: 20 }), null);
    assert.equal(text({ data: { items: rows(7), total: 27 } }, { offset: 20, limit: 20 }), null);
  });

  it('来源没说有没有更多：顶到上限只说“未说明”，没顶到就不提示', () => {
    const list = (n: number, pageLimit?: number) => ({ objects: rows(n), pageLimit, nextCursor: 'event-position' });
    assert.equal(text(list(20, 20)), '仅读取 20 条，已达单次读取上限，来源未说明是否还有更多');
    assert.equal(text(list(7, 20)), null);
    // 只有 total 且更大：可能没读全，也可能是总件数之类的合计，两个数都写出来，不下结论
    assert.equal(text({ data: { items: rows(20), total: 57 } }), '本次读取 20 条，来源给出的总数为 57，可能还有更多');
    // 游标翻到中间页时不知道读到第几条
    assert.equal(text({ data: { items: rows(20), total: 57 } }, { cursor: 'k' }), null);
    assert.equal(text(list(1)), null);
    // 按 id 读单个对象的区块：条数等于上限也不是“可能还有更多”
    assert.equal(text(list(1, 1), { id: 'WO-1' }, 'objects'), null);
    assert.match(text(list(1, 1), {}, 'objects')!, /未说明是否还有更多/);
  });

  it('判断不出是哪张列表时不写条数；翻到后面的页不说“前 N 条”', () => {
    assert.equal(text({ data: { a: rows(2), b: rows(3), next_cursor: 'k' } }), '仅返回部分数据，还有更多');
    assert.equal(text({ data: { items: rows(25), groups: rows(8), next_cursor: 'k' } }), '仅前 25 条，还有更多（来源未提供总数）');
    assert.match(text({ data: { items: rows(25), groups: rows(8), next_cursor: 'k' } }, {}, 'data.groups')!, /^本次返回 8 条；.*未说明是否属于这里/);
    assert.equal(text({ data: { items: rows(20), next_offset: 40 } }, { offset: 20 }), '本页 20 条，还有更多（来源未提供总数）');
    assert.equal(text({ data: { items: [], next_cursor: 'k' } }), '本次没有返回记录，但来源还有更多');
  });
});

it('列表区块：说明列入核验文字，统计值与明细都带上；读完整时没有', () => {
  const block = { id: 'b', label: '工单', worldId: 'w', operationId: 'q', type: 'list', path: 'data.items', columns: [{ key: 'no' }], derived: { agg: 'count' } } as DesktopRequiredBlock;
  const run = (data: object) => desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot({ ok: true, data }));
  const part = run({ items: rows(20), next_offset: 20 });
  assert.equal(part.coverage, '仅前 20 条，还有更多（来源未提供总数）');
  assert.ok(part.visible.includes(part.coverage!));
  const full = run({ items: rows(20), next_offset: null });
  assert.equal(full.coverage, undefined);
  // 数据读全与否不改变结构签名，已签发的预览证据不因此失效
  assert.equal(full.signature, part.signature);
});

it('只有图的区块读到上限而来源没说明时，说明写在图下并列入核验文字', () => {
  const block = { id: 'a', label: '设备状态', worldId: 'w', operationId: 'q', type: 'list', path: 'objects', chart: { kind: 'andon', label: 'no', state: 'st', alert: ['down'] } } as unknown as DesktopRequiredBlock;
  const run = (n: number) => desktopBlockEngine.evaluateBlock(block, desktopBlockEngine.buildRoot({ ok: true, pageLimit: 20, objects: rows(n).map((r) => ({ state: { ...r, st: 'run' } })) }));
  const full = run(20);
  assert.equal(full.ok, true, full.reason);
  const note = '仅读取 20 条，已达单次读取上限，来源未说明是否还有更多';
  assert.ok(full.visible.includes(note) && full.chart!.notes.includes(note));
  assert.equal(full.coverage, undefined);
  assert.equal(run(7).visible.some((t) => t.includes('上限')), false);
});

describe('外壳提示行', () => {
  const read = (over: Partial<CanvasCoverage> = {}): CanvasCoverage => ({ bindingId: 'orders', label: '工单列表', params: {}, text: '仅前 20 条', at: 0, ...over });
  const lines = (...reads: CanvasCoverage[]) => coverageLines(reads.reduce(recordCoverage, [] as CanvasCoverage[]));

  it('后一次读取替换前一次：读完整后提示消失，翻页不会多出一条', () => {
    assert.deepEqual(lines(read()), ['工单列表：仅前 20 条']);
    assert.deepEqual(lines(read(), read({ text: null })), []);
    assert.deepEqual(lines(read(), read({ params: { offset: 20, limit: 20 }, text: '本页 20 条' })), ['工单列表：本页 20 条']);
  });

  it('同一轮里两种筛选各有一条并写明条件；换筛选后旧提示不残留', () => {
    const a = read({ params: { line: 'L1' } });
    assert.deepEqual(lines(a, read({ params: { line: 'L2' }, at: 100 })), ['工单列表（line=L1）：仅前 20 条', '工单列表（line=L2）：仅前 20 条']);
    assert.deepEqual(lines(a, read({ params: { line: 'L2' }, text: null, at: SAME_ROUND_MS + 1 })), []);
  });

  it('列表区块自己会写明时不重复；一行都没读到时仍说明还有更多', () => {
    const part = (n: number) => desktopBlockEngine.readCoverage({ data: { items: rows(n), next_cursor: 'k' } });
    assert.equal(canvasText(part(20), true), null);
    assert.match(canvasText(part(20), false)!, /^仅前 20 条/);
    assert.equal(canvasText(part(0), true), '本次没有返回记录，但来源还有更多');
    assert.equal(canvasText(null, false), null);
  });

  it('只有来源、操作、实参都与列表区块一致时才由区块自己提示', () => {
    const blocks = [{ type: 'list', worldId: 'w', operationId: 'q', arguments: { a: 1, b: ['x'] } }] as unknown as DesktopRequiredBlock[];
    const op = { worldId: 'w', operationId: 'q' };
    assert.equal(readByListBlock(blocks, op, { b: ['x'], a: 1 }), true);
    assert.equal(readByListBlock(blocks, op, { a: 2 }), false);
    assert.equal(readByListBlock(blocks, { ...op, worldId: 'v' }, { a: 1, b: ['x'] }), false);
    assert.equal(readByListBlock(undefined, op, {}), false);
  });
});
