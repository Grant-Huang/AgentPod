import { it } from 'node:test';
import assert from 'node:assert/strict';
import { countSlips, nearlyQuoted } from '../server/exec/looseQuote.ts';
import { checkHints, parseFresh, parseRevise } from '../server/exec/finalCheck.ts';
import { withoutArrangement } from '../server/exec/finalSweep.ts';
import { unquoteUnverified, normalizeQuote } from '../server/exec/sourceFidelity.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';

const source = '设备停机以后，班组长先确认故障代码，再通知维修人员到场处理，平均需要 15 分钟。\n润滑不足不会立刻停机。';

it('抄的依据差一两个字仍算数；数字、否定不同或差得多的不算', () => {
  const all = [normalizeQuote(source)];
  assert.ok(nearlyQuoted('班组长先确认故障代码，然后通知维修人员到场处理', all));
  assert.ok(!nearlyQuoted('再通知维修人员到场处理，平均需要 25 分钟', all), '数字不同');
  assert.ok(!nearlyQuoted('润滑不足会立刻停机并报警提示', all), '少了否定');
  const hedged = [normalizeQuote('长期缺少润滑可能导致轴承在高速运转时过热')];
  assert.ok(!nearlyQuoted('长期缺少润滑导致轴承在高速运转时过热', hedged), '漏了“可能”');
  assert.ok(nearlyQuoted('长期缺少润滑可能导致轴承高速运转时过热', hedged));
  assert.ok(!nearlyQuoted('导致轴承在高速运转的时候过热', hedged), '限定漏在开头');
  assert.ok(!nearlyQuoted('操作工先检查油位再联系设备厂家派人', all));
  assert.deepEqual(parseFresh('【依据】第 1 句｜班组长先确认故障代码，然后通知维修人员到场处理', 1, [source]).silent, []);
});

it('说的个数与对应的、列出的对不上就指出来；写法不明确的不报', () => {
  const s = (...paragraphs: string[]) => countSlips({ paragraphs, takeaway: '' });
  assert.match(s('这三个维度也对应着报告里的四条主线。')[0], /前后个数不同/);
  assert.deepEqual(s('这三个维度分别对应三条主线。', '三个班组各有两种做法。'), []);
  assert.match(s('故障分为三种：', '- 过热\n- 偏移')[0], /列了 2 项/);
  assert.deepEqual(s('故障分为两种：', '- 过热\n- 偏移', '下面说处理。'), []);
  assert.deepEqual(s('故障有两种：\n| 名称 | 对策 |\n|---|---|\n| 过热 | 停机 |\n| 偏移 | 标定 |'), []);
  assert.deepEqual(s('比较这两种方案：\n| 方面 | 甲 | 乙 |\n|---|---|---|\n| 延迟 | 高 | 低 |\n| 成本 | 低 | 高 |\n| 维护 | 易 | 难 |'), [], '对象写成列');
});

it('补写只有一处时少了标记也收；几处时不猜，说做不了的不收', () => {
  assert.equal(parseRevise('过热要停机降温。\n\n【完】', 1).get(0), '过热要停机降温。');
  assert.throws(() => parseRevise('过热要停机降温。', 2), /没有/);
  assert.throws(() => parseRevise('资料中没有相关内容。', 1), /没有/);
});

it('去引号后读不通的留着引号；假称原话的照旧去掉', () => {
  const docs = getDocumentContexts([createManualDocumentContext('停机记录', source).docId]);
  const keep = '亲手排查一次，比读一句“停机处理得越早，全厂损失就越小”重要得多。';
  assert.equal(unquoteUnverified(keep, docs).text, keep);
  assert.equal(unquoteUnverified('厂长说“停机处理得越早，全厂损失就越小”是铁律。', docs).text, '厂长说停机处理得越早，全厂损失就越小是铁律。');
  assert.equal(unquoteUnverified('大家记住了“停机处理得越早，全厂损失就越小”。', docs).text, '大家记住了停机处理得越早，全厂损失就越小。');
});

it('去掉谈安排的定语后只剩几个字的整句删；补上漏掉的几种说法', () => {
  assert.equal(withoutArrangement('这是后面两章要展开的主线。'), '');
  assert.equal(withoutArrangement('前面已经分析过，此处不再重复。'), '');
  assert.equal(withoutArrangement('这就是本篇的主张。'), '');
  assert.equal(withoutArrangement('到这里，就可以回答本篇标题中的核心问题了。'), '');
  // 里面有别的内容的不删，作为线索交给定稿核对
  const mixed = '前面已经分析过，此处不再重复；需要补充的是，润滑不足也会停机。';
  assert.ok(withoutArrangement(mixed) !== '');
  assert.match(checkHints([{ paragraphs: [mixed], takeaway: '' }], [0], '讲座', [], false, [{ heading: '甲', points: [], must: [] }]).join(), /前面已经分析过[^]*像在谈稿子/);
  assert.equal(withoutArrangement('回到本篇标题中的核心问题，停机要先确认故障代码。'), '停机要先确认故障代码。');
  assert.equal(withoutArrangement('前文讨论的六种误差都会影响结果判断。'), '六种误差都会影响结果判断。');
});
