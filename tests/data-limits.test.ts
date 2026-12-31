import assert from 'node:assert/strict';
import { it } from 'node:test';
import { dropAnswered } from '../server/exec/directAnswer.ts';
import { dropRepeatedLimits, limitBrief, limitOwner } from '../server/exec/dataLimits.ts';

const outline = ['一页结论', '产量', '停机', '数据口径与缺口', '下一步'].map((heading) => ({ heading }));

it('数据限制由一章负责：章名点明的优先，其次看重点，都没有用最后一章', () => {
  assert.equal(limitOwner(outline), 3);
  assert.equal(limitOwner([{ heading: '结论' }, { heading: '甲', focus: '说明数据缺口' }, { heading: '乙' }]), 1);
  assert.equal(limitOwner([{ heading: '结论与数据边界' }, { heading: '甲' }, { heading: '乙' }]), 2, '第一章是概括，不负责讲全');
  assert.equal(limitBrief([{ heading: '只有一章' }], 0), '');
  assert.match(limitBrief(outline, 3), /集中讲清/);
  assert.match(limitBrief(outline, 1), /由第 4 章集中讲/);
  assert.match(limitBrief(outline, 0), /一两句概括/);
});

it('删掉其他章重复的通用限制；带对象或数字的、负责章没讲过的保留，也不删空一章', () => {
  const chapters = () => [
    '数据未经来源侧验收。',
    '一共 520 件。该查询尚未通过来源侧验收，数据未经验证[1]。空值不等于 0。',
    '炉子 HTR-9 没有记录，不等于 0，不参加比较。不能据此推断全厂。',
    '数据未经来源侧验收，口径未声明。空值不等于 0。',
    '数据尚未通过来源侧验收。',
  ].map((p) => ({ paragraphs: [p], takeaway: '' }));
  const s = chapters();
  assert.equal(dropRepeatedLimits(outline, s), 2);
  assert.deepEqual(s.map((x) => x.paragraphs[0]), [
    '数据未经来源侧验收。', '一共 520 件。',
    '炉子 HTR-9 没有记录，不等于 0，不参加比较。不能据此推断全厂。',
    '数据未经来源侧验收，口径未声明。空值不等于 0。', '数据尚未通过来源侧验收。',
  ]);
  assert.equal(dropRepeatedLimits(outline, chapters(), () => true), 0, '沿用的旧章不动');
});

it('第一章去掉与直接回答重复的数字罗列；讲原因、给建议、带新数字或被后文指代的保留', () => {
  const answer = '甲线 AX-1 用了 98%，AX-2 用了 40%，共 520 件[1]。';
  const s = { paragraphs: [
    '### 主要依据\nAX-1 为 98%，AX-2 为 40%[1]。AX-2 只有 40%，所以 AX-1 更值得先看[1]。',
    'AX-1 为 98%，共 520 件，另有 7 件返工[1]。',
    'AX-1 为 98%，AX-2 为 40%。这一差距来自排班。',
    '本文建议：先把 AX-1 的 520 件分给 AX-2。',
    '| AX-1 | 98% |',
  ] };
  assert.equal(dropAnswered(s, answer), 1);
  assert.deepEqual(s.paragraphs, [
    '### 主要依据\nAX-2 只有 40%，所以 AX-1 更值得先看[1]。',
    'AX-1 为 98%，共 520 件，另有 7 件返工[1]。',
    'AX-1 为 98%，AX-2 为 40%。这一差距来自排班。',
    '本文建议：先把 AX-1 的 520 件分给 AX-2。',
    '| AX-1 | 98% |',
  ]);
  const only = { paragraphs: ['### 依据', 'AX-1 为 98%，AX-2 为 40%。'] };
  assert.equal(dropAnswered(only, answer), 0, '不删到只剩小标题');
});
