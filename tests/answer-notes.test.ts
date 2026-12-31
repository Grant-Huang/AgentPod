/** 追问的回答：核对结果集中写在末尾，正文和表格保持可读 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { factReviewer, UNSOURCED as X } from '../server/exec/factReview.ts';
import { tidyAnswer } from '../server/harness/factDelivery.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';

const reply = (id: number, quote: string, verdict: string) => JSON.stringify({ verdict, id, quote, search: '' });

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

it('核对做到时限为止：正在等的调用也停下，剩下的列为没能核对，不当成没有依据', async () => {
  const { createServer } = await import('node:http');
  const { deliveryReviewer } = await import('../server/exec/factReview.ts');
  const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');
  let calls = 0;
  // 一直不回复，相当于模型很慢
  const slow = createServer((req) => { if (req.method === 'POST') calls++; });
  const port = await new Promise<number>((r) => slow.listen(0, '127.0.0.1', () => r((slow.address() as { port: number }).port)));
  try {
    const docs = getDocumentContexts([createManualDocumentContext('记录', 'T-31 在库 45 套。\nT-32 退回了 12 套，占比下降 3%。').docId]);
    const end = Date.now() + 700;
    const r = deliveryReviewer({ docs, settings: DEFAULT_GATEWAY_SETTINGS, emit: () => {}, remaining: () => 80_000, record: () => {}, deadline: () => end },
      { endpoint: { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + port + '/v1' }, tier: 'lightweight' });
    const text = '仓库里 T-31 共有 45 套。退回的 T-32 占比下降了 3%，最终决定先盘点。';
    const answer = tidyAnswer(await r.review(text), r.unchecked);
    assert.ok(Date.now() - end < 3000, '到时间就停');
    assert.ok(answer.startsWith(text), answer);
    assert.match(answer, /有 2 处没能和资料逐句核对/);
    assert.equal(calls, 1);
  } finally { slow.closeAllConnections(); slow.close(); }
});

it('表格一行汇集多处数据：编号和数字都有出处就保留并提示，有编出来的数就去掉', async () => {
  const doc = getDocumentContexts([createManualDocumentContext('记录', 'T-31 用料 45 套。\n\nT-31 已领走 18 套。\n\nT-32 用料 60 套，退回 12 套。').docId])[0];
  const row = (used: number, out: number) => '| 批次 | 用料 | 领走 |\n| --- | --- | --- |\n| T-31 | ' + used + ' | ' + out + ' |';
  for (const verdict of ['unknown', 'supported']) {
    const r = factReviewer([doc], async () => reply(1, 'T-31 用料 45 套。', verdict));
    const kept = tidyAnswer(await r.review(row(45, 18)), r.unchecked);
    assert.ok(kept.startsWith(row(45, 18)) && /有 1 处没能和资料逐句核对/.test(kept), kept);
    const made = factReviewer([doc], async () => reply(1, 'T-31 用料 45 套。', verdict));
    assert.doesNotMatch(tidyAnswer(await made.review(row(45, 27)), made.unchecked), /27/);
  }
  // 资料里有这些数，但模型指出与原文矛盾：不保留
  const wrong = factReviewer([doc], async () => reply(1, 'T-31 用料 45 套。', 'conflict'));
  assert.doesNotMatch(tidyAnswer(await wrong.review(row(60, 18)), wrong.unchecked), /\| 60 \|/);
});

it('表格行判为矛盾时换成原文：留着行首的对象名，并在说明里点名', async () => {
  const doc = getDocumentContexts([createManualDocumentContext('记录', 'T-31 用料 45 套。\n\nT-31 已领走 18 套。').docId])[0];
  const r = factReviewer([doc], async () => reply(1, 'T-31 用料 45 套。', 'conflict'));
  const answer = tidyAnswer(await r.review('| 批次 | 用料 | 领走 |\n| --- | --- | --- |\n| **T-31** | 18 | 18 |'), r.unchecked);
  const row = answer.split('\n')[2];
  assert.match(row, /^\| \*\*T-31\*\* \| 原文记载“T-31 用料 45 套。”/);
  assert.equal(row.split('|').length, 5, '列数不变');
  assert.match(answer, /核对说明：表格里「T-31」这几行的内容可能和资料不一致/);
});
