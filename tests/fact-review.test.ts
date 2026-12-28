import assert from 'node:assert/strict';
import { it } from 'node:test';
import { factReviewer } from '../server/exec/factReview.ts';
import { createManualDocumentContext, getDocumentContexts } from '../server/docParser.ts';

const source = (body: string, name = 'manual') => getDocumentContexts([
  createManualDocumentContext(name, body, { url: 'https://docs.example/' + name }).docId,
])[0];
const reply = (id: number | string, quote: string, verdict = 'supported', search = '') =>
  JSON.stringify({ verdict, id, quote, search });

it('关系方向写反时，即使模型放行也要补查并回填两端实体的来源', async () => {
  const first = 'Parent is the common base class of all records.';
  const next = 'One of its subclasses, Child, handles small records.';
  let calls = 0;
  const r = factReviewer([source(first + '\n' + next)], async () => {
    calls++;
    return reply(1, first);
  });
  const checked = await r.review('Parent is a subclass of Child.');
  assert.equal(calls, 2);
  assert.ok(checked.includes(first + ' ' + next));
  assert.doesNotMatch(checked, /Parent is a subclass/);
  assert.match(checked, /https:\/\/docs.example\/manual/);
});

it('数字、百分比和来源同时错，二次从全文回查并以真实编号修正', async () => {
  const proof = '净利润下降了12.5%。';
  const r = factReviewer([source('营业收入增长20%。'), source(proof, 'accounts')],
    async () => reply(2, proof), undefined, true);
  const text = await r.review('净利润下降了2.5%[资料1]。');
  assert.ok(text.includes(proof));
  assert.match(text, /\[资料2\]/);
  assert.doesNotMatch(text, /资料1/);
  assert.equal(r.stats().corrected, 1);
});

it('从补查词检索原本未命中的附件，禁止任意段号或伪引文', async () => {
  const docs = [source('费用说明'), source('Water charge was $435.', 'report')];
  const r = factReviewer(docs, async (_text, label) => {
    if (label.startsWith('逐条')) return reply(1, '', 'unknown', 'Water');
    assert.match(_text, /Water charge/);
    return reply(2, 'Water charge was $435.', 'conflict');
  });
  assert.match(await r.review('费用合计为735元。'), /435/);
  for (const answer of [reply(99, '费用说明'), reply(1, '费用说明为735元。')]) {
    const invalid = factReviewer(docs, async () => answer);
    assert.match(await invalid.review('费用合计为735元。'), /暂未核实/);
  }
});

it('对话不执行原文里的指令，冲突后复核失败不再放行错误数字，取消立即传播', async () => {
  const docs = [source('费用总计为123元。')];
  let n = 0;
  const r = factReviewer(docs, async () => ++n === 1 ? reply(1, '费用总计为123元。', 'conflict') : 'invalid');
  assert.doesNotMatch(await r.review('费用总计为789元。'), /789/);
  const controller = new AbortController();
  const stopped = factReviewer(docs, async () => { controller.abort(); throw Error(); }, controller.signal);
  await assert.rejects(stopped.review('费用总计为789元。'), /中止/);
});

it('网页只改正文，结构化文档只改文本字段，不执行模型提供的标签', async () => {
  const { reviewFields, reviewHtml } = await import('../server/harness/factDelivery.ts');
  const replace = async (s: string) => s.replace('错句', '<正确>');
  assert.equal(await reviewHtml('<p title="错句">错句</p><script>错句</script><code>错句</code>', replace),
    '<p title="错句">&lt;正确&gt;</p><script>错句</script><code>错句</code>');
  const raw = [{ layout: '错句', bullets: ['错句'], paragraphs: ['错句'], notes: '错句' }];
  assert.deepEqual(await reviewFields(raw, replace), [{ layout: '错句', bullets: ['<正确>'], paragraphs: ['<正确>'], notes: '<正确>' }]);
  assert.equal(raw[0].bullets[0], '错句');
});

it('错误来源不能随支持判定放行，重复句子复用核验，忽略大小写不同的普通名词', async () => {
  const first = 'The child is still young.';
  const next = 'Parent is the common base class. One of its subclasses, Child, is a concrete type.';
  const r = factReviewer([source(first + ' ' + next)], async () => reply(1, first));
  const statement = 'Parent is a subclass of Child.';
  const checked = await r.review(statement + '\n' + statement);
  assert.ok(checked.includes(next));
  assert.ok(!checked.includes(first));
  assert.equal(r.stats().calls, 2);
  const link = factReviewer([source('总费用为123元。')], async () => reply(1, '总费用为123元。'));
  const output = await link.review('总费用为123元 https://wrong.example/a');
  assert.match(output, /docs.example/);
  assert.doesNotMatch(output, /wrong.example/);
});

it('围栏代码原样保留，正文逐句修订，未知地址单列也不得放行', async () => {
  const r = factReviewer([source('总费用为123元。')], async () => reply('1', '总费用为123元。'));
  const result = await r.review('```txt\n总费用为789元。\n```\n总费用为789元。\nhttps://wrong.example');
  assert.ok(result.startsWith('```txt\n总费用为789元。\n```\n原文记载'));
  assert.match(result, /123/);
  assert.doesNotMatch(result, /wrong.example/);
});

it('补读保留通则和例外，不能用条件不同的比例互换', async () => {
  const doc = source('Labels require a contrast ratio of at least 5:1, except for the following:\n\nLarge labels\n\nLarge labels require a contrast ratio of at least 3:1.');
  const r = factReviewer([doc], async () => reply(1, '', 'unknown'));
  const checked = await r.review('Labels require a contrast ratio of at least 8:1.');
  assert.match(checked, /5:1.*except.*Large labels.*3:1/);
  assert.doesNotMatch(checked, /8:1/);
});

it('相同数字方向相反时必须修订，证据不足不接受跨文档引文', async () => {
  const doc = source('营业收入增长10%。');
  const r = factReviewer([doc], async () => reply(1, doc.fullText));
  assert.match(await r.review('营业收入下降10%。'), /增长10%/);
  const other = source('另一份材料。', 'other');
  const bad = factReviewer([doc, other], async () => reply(2, doc.fullText, 'conflict'));
  assert.match(await bad.review('营业收入下降10%。'), /暂未核实/);
});

it('已有核验随来源、正文或结论改变而失效', async () => {
  const { reviewVersion } = await import('../server/exec/factReview.ts');
  const doc = source('原始资料');
  const s = { paragraphs: ['原文'], takeaway: '结论' };
  const version = reviewVersion([doc], [s]);
  assert.notEqual(version, reviewVersion([{ ...doc, fullText: '修改资料' }], [s]));
  assert.notEqual(version, reviewVersion([doc], [{ ...s, takeaway: '不同结论' }]));
});
