import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_CHAPTER_CARDS, missedCardsRequest, parseMissedCards, placeCards, placeRequest, type CoverageCard } from '../server/exec/coverage.ts';
import { locateQuote, markStale, parseSettled, settledBrief, settledNotes, settledRequest } from '../server/exec/settled.ts';

// 虚构的会议记录：先说 50 台，后改 20 台；开头说会后签字，结尾说已签完
const TEXT = [
  '会议结束之后我们把验收单签一下。',
  '试点先上 50 台终端。',
  '仓库盘点放到明年再做。',
  '',
  '终端数量改一下，',
  '最后就按 20 台来。',
  '夜班切换时必须有人值守，否则会丢数据。',
  '验收单各部门刚才都签完了。',
].join('\n');
const docs = [{ docId: 'd', fileName: '会议.txt', type: 'text', fullText: TEXT, summary: '', charCount: TEXT.length }] as any;
const cards: CoverageCard[] = [
  { id: 1, doc: 1, line: 6, claim: '试点终端 20 台', quote: '最后就按 20 台来', caveat: '' },
  { id: 4, doc: 1, line: 3, claim: '盘点明年再做', quote: '仓库盘点放到明年再做', caveat: '' },
];
const outline = [{ heading: '范围', focus: '做多少', cards: [1] }, { heading: '风险', focus: '怕什么', cards: [] as number[] }];

describe('最终说法', () => {
  const item = (x: object) => ({ subject: '终端数量', final: '20 台', quote: '最后就按 20 台来', older: [], scope: '', done: false, ...x });

  it('按行定位引文，同一句出现多次取最后一次', () => {
    assert.deepEqual(locateQuote(docs, '最后就按 20 台来')?.line, 6);
    assert.equal(locateQuote(docs, '终端数量改一下，最后就按 20 台来')?.line, 5);
    assert.equal(locateQuote([{ ...docs[0], fullText: '先按甲方案\n别的事\n先按甲方案' }], '先按甲方案')?.line, 3);
    assert.equal(locateQuote(docs, '原文没有这一句话'), undefined);
  });

  it('旧说法必须真实存在且在最终说法之前', () => {
    const [x] = parseSettled({ settled: [item({ older: ['试点先上 50 台终端', '原文没有的旧说法', '夜班切换时必须有人值守'] })] }, docs);
    assert.deepEqual(x.older, ['试点先上 50 台终端']);
    assert.equal(x.line, 6);
  });

  it('把先后说反、数字对不上或什么都没说明的条目丢弃', () => {
    assert.deepEqual(parseSettled({ settled: [
      item({ final: '50 台', quote: '试点先上 50 台终端', older: ['最后就按 20 台来'] }),
      item({ final: '30 台', older: ['试点先上 50 台终端'] }),
      item({}),
      item({ quote: '编造的原句', scope: 'in' }),
    ] }, docs), []);
    assert.throws(() => parseSettled({}, docs), /缺少 settled/);
  });

  it('说明里写明是否本期、是否已完成，没有条目时为空', () => {
    const items = parseSettled({ settled: [
      item({ older: ['试点先上 50 台终端'] }),
      item({ subject: '盘点', final: '明年再做', quote: '仓库盘点放到明年再做', scope: 'out' }),
      item({ subject: '签字', final: '已签完', quote: '验收单各部门刚才都签完了', older: ['会议结束之后我们把验收单签一下'], done: true }),
    ] }, docs);
    assert.equal(items.length, 3);
    const notes = settledNotes(items);
    assert.match(notes, /终端数量：20 台.*旧说法：「试点先上 50 台终端」/);
    assert.match(notes, /明年再做（不在本期/);
    assert.match(notes, /已签完（已经完成，不要写成待办或期限）/);
    assert.equal(settledNotes([]), '');
    assert.ok(settledRequest(TEXT).includes(TEXT));
  });
});

describe('反查遗漏', () => {
  it('补提的要点接着编号，引文查不到、数字没出处或重复的丢弃', () => {
    const added = parseMissedCards({ cards: [
      { claim: '夜班切换要有人值守', quote: '夜班切换时必须有人值守', caveat: '否则会丢数据' },
      { claim: '夜班切换要有人值守', quote: '夜班切换时必须有人值守', caveat: '' },
      { claim: '试点 20 台', quote: '最后就按 20 台来', caveat: '' },
      { claim: '编造的事', quote: '原文没有这一句话', caveat: '' },
      { claim: '签完了 77 份', quote: '验收单各部门刚才都签完了', caveat: '' },
    ] }, cards, docs);
    assert.deepEqual(added, [{ id: 5, doc: 1, line: 7, claim: '夜班切换要有人值守', quote: '夜班切换时必须有人值守', caveat: '否则会丢数据' }]);
    assert.throws(() => parseMissedCards({}, cards, docs), /缺少 cards/);
    assert.match(missedCardsRequest(TEXT, cards, '写报告'), /\[4\] 第 3 行 盘点明年再做/);
  });

  it('没分到章节的要点按模型的安排加入，编号写错的忽略，放不下的交回说明', () => {
    const unused = [4, 5, 6, 7].map((id) => ({ ...cards[1], id }));
    const r = placeCards({ place: [{ card: 4, chapter: 2 }, { card: 4, chapter: 1 }, { card: 5, chapter: 9 }, { card: 6, chapter: 0 }, { card: 99, chapter: 1 }] }, outline, unused, [0, 1]);
    assert.deepEqual(r.outline.map((c) => c.cards), [[1], [4]]);
    assert.deepEqual([r.placed, r.left.map((c) => c.id)], [1, [6]]);
    assert.deepEqual(outline[1].cards, [], '不改动传入的大纲');
    const full = [{ ...outline[0], cards: Array.from({ length: MAX_CHAPTER_CARDS }, (_, i) => 100 + i) }];
    assert.deepEqual(placeCards({ place: [{ card: 4, chapter: 1 }] }, full, unused, [0]).left.map((c) => c.id), [4]);
    assert.throws(() => placeCards({}, outline, unused, [0]), /缺少 place/);
    assert.match(placeRequest(unused, outline, [1], [1], '写报告'), /第2章 风险.*已有 0 条要点，依据偏少/);
  });
});

describe('旧说法的要点', () => {
  it('讲旧说法和中间说法的要点注明最终说法，讲最终说法的不动', () => {
    const points: CoverageCard[] = [
      { id: 1, doc: 1, line: 2, claim: '上 50 台', quote: '试点先上 50 台终端', caveat: '' },
      { id: 2, doc: 1, line: 3, claim: '中间说法', quote: '仓库盘点放到明年再做', caveat: '' },
      { id: 3, doc: 1, line: 6, claim: '20 台', quote: '最后就按 20 台来', caveat: '' },
      { id: 4, doc: 1, line: 7, claim: '后面的事', quote: '夜班切换时必须有人值守', caveat: '' },
    ];
    // 1 由引文认出；2 由模型指出；3 是最终说法、4 在最终说法之后，模型写错也不算
    const items = parseSettled({ settled: [{ subject: '终端数量', final: '20 台', quote: '最后就按 20 台来', older: ['试点先上 50 台终端'], stale: [2, 3, 4] }] }, docs, points);
    assert.deepEqual(items[0].stale, [1, 2]);
    const marked = markStale(points, items);
    assert.match(marked[1].caveat, /旧说法，已被替换，最终是：20 台/);
    assert.equal(marked[2].caveat, '');
    assert.match(settledRequest(TEXT, points), /编号写进 stale/);
  });

  it('精简版列出全部旧说法，中间说法不会漏掉', () => {
    assert.match(settledBrief([{ subject: '数量', final: '20 台', quote: 'q', older: ['先上 50 台', '改成 30 台'], stale: [], doc: 1, line: 1 }]), /「先上 50 台」、「改成 30 台」/);
  });
});
