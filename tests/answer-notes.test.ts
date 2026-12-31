/** 追问的回答：核对结果集中写在末尾，正文和表格保持可读 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { factReviewer, UNSOURCED as X } from '../server/exec/factReview.ts';
import { tidyAnswer } from '../server/harness/factDelivery.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';

it('没能核对的句子和表格原样保留，在末尾列出来', async () => {
  const doc = getDocumentContexts([createManualDocumentContext('记录', 'T-31 在库 45 套。').docId])[0];
  const r = factReviewer([doc], async () => { throw Error('核验服务不可用'); });
  const text = '**T-31** 在库 45 套。\n\n| 批次 | 在库 |\n| --- | --- |\n| T-31 | **45 套** |\n\n需要我把这处改掉吗？';
  const answer = tidyAnswer(await r.review(text), r.unchecked);
  assert.ok(answer.startsWith(text + '\n\n> 核对说明：有 2 处没能和资料逐句核对'), answer);
  assert.match(answer, /「T-31 在库 45 套。」/);
  assert.doesNotMatch(answer, /需要我.*「|「需要我/, '问用户的话不用核对');
  assert.equal(r.stats().calls, 2);
});

it('找不到依据的说法去掉并说明几处；只剩空壳的表格、引语和小标题一起去掉', () => {
  const text = ['结论成立。' + X, '', '| 甲 | 乙 |', '| --- | --- |', '| 1 | 2 |', '| ' + X + ' |  |', '', '| 丙 | 丁 |', '| --- | --- |', '| ' + X + ' |  |', '',
    '## 原因', X, X + X, '', '---', '**可以这样做：**', '- ' + X, '- 先盘点', '', '还有两点：', '1. ' + X, '', '以上供参考。', '```', X, '```'].join('\n');
  assert.equal(tidyAnswer(text, []), ['结论成立。', '', '| 甲 | 乙 |', '| --- | --- |', '| 1 | 2 |', '', '---', '**可以这样做：**', '- 先盘点', '', '以上供参考。', '```', X, '```', '',
    '> 核对说明：有 8 处说法在资料里没有找到依据，没有列出。'].join('\n'));
  assert.match(tidyAnswer(X + X, []), /^资料里没有找到能回答这个问题的依据。\n\n> 核对说明：有 2 处/);
  assert.equal(tidyAnswer('没有问题的回答：\n', []), '没有问题的回答：\n', '没有要说明的就原样返回');
  // 后来又被去掉的句子不列出来，免得把没有依据的话带回来
  assert.doesNotMatch(tidyAnswer('甲。' + X, ['乙有 3 台']), /乙有/);
});
