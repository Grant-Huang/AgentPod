import assert from 'node:assert/strict';
import { it } from 'node:test';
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
