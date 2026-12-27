import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addOmitted, alreadyCovered, coverageRequest, missedCardsRequest, parseCoverage, parseMissedCards, type CoverageCard } from '../server/exec/coverage.ts';
import { locateQuote, parseSettled, settledNotes, settledRequest } from '../server/exec/settled.ts';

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
const outline = [{ heading: '范围' }, { heading: '风险' }];
const sections = () => [{ paragraphs: ['试点上 20 台终端。'], takeaway: '先小范围试点。' }, { paragraphs: ['网络要先测。'], takeaway: '先测再上。' }];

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

  it('只收有对应要点、成稿确实没引过的遗漏', () => {
    const all = [...cards, { id: 5, doc: 1, line: 7, claim: '夜班要值守', quote: '夜班切换时必须有人值守', caveat: '' }];
    const draft = sections();
    draft[0].paragraphs.push('会上说“仓库盘点放到明年再做”。');
    const found = parseCoverage({ missing: [
      { card: 5, chapter: 2, sentence: '夜班切换必须有人值守', why: '会丢数据' },
      { card: 5, chapter: 1, sentence: '重复的一条', why: '' },
      { card: 4, chapter: 1, sentence: '盘点明年再做', why: '已经引过' },
      { card: 99, chapter: 1, sentence: '没有这条要点', why: '' },
      { card: 1, chapter: 9, sentence: '试点 88 台', why: '数字没出处' },
      { card: 1, chapter: 9, sentence: '试点 20 台', why: '没有合适的章' },
    ] }, all, draft, docs);
    assert.deepEqual(found.map((x) => [x.card, x.chapter]), [[5, 1], [1, -1]]);
    assert.throws(() => parseCoverage({}, all, draft, docs), /缺少 missing/);
    assert.match(coverageRequest(all, outline, draft, '写报告'), /第2章 风险/);
  });

  it('换了几个字、写在别的章里的不算漏写；数量不同或只是话题相近的仍算', () => {
    const claim = '夜班切换尽量不停机以减少损失，并支持退回旧版本，保障每天 300 件的产量';
    const draft = sections();
    draft[1].paragraphs.push('网络先测。夜班切换尽可能不停机，以减少损失，并支持退回旧版本；保障每天 300 件的产量不受影响。');
    assert.ok(alreadyCovered(claim, draft));
    assert.equal(alreadyCovered(claim.replace('300', '500'), draft), false);
    assert.equal(alreadyCovered('夜班人手不够时需要提前向其他车间借人，借调要主管批准', draft), false);
    const card = { id: 7, doc: 1, line: 7, claim, quote: '夜班切换时必须有人值守', caveat: '' };
    const data = { missing: [{ card: 7, chapter: 1, sentence: '夜班切换要有人值守', why: '' }] };
    assert.deepEqual(parseCoverage(data, [card], draft, docs), []);
    assert.equal(parseCoverage(data, [card], sections(), docs).length, 1);
  });

  it('模型没抄要点编号、从 1 重新数时，按句子内容认要点', () => {
    const many: CoverageCard[] = [...cards, { id: 9, doc: 1, line: 7, claim: '夜班切换必须有人值守', quote: '夜班切换时必须有人值守', caveat: '' }];
    const found = parseCoverage({ missing: [{ card: 1, chapter: 2, sentence: '夜班切换时必须有人值守，否则会丢数据', why: '' }] }, many, sections(), docs);
    assert.deepEqual(found.map((x) => x.card), [9]);
  });

  it('补句接在对应章末尾，沿用的旧章不动，放不下的交回说明', () => {
    const draft = sections();
    const at = (card: number, chapter: number) => ({ card, chapter, sentence: '补句' + card, why: '' });
    const left = addOmitted(draft, [at(1, 0), at(2, 1), at(3, 1), at(4, -1)], (i) => i === 0);
    assert.deepEqual(draft[0].paragraphs, ['试点上 20 台终端。']);
    assert.equal(draft[1].paragraphs.at(-1), '- 补句2。\n- 补句3。');
    assert.deepEqual(left.map((x) => x.card), [1, 4]);
  });
});
