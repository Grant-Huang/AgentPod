import assert from 'node:assert/strict';
import { it } from 'node:test';
import { chronology, recoverClaim, reportCount, reconcileSummary } from '../server/exec/reportContinuity.ts';
import { semanticReviewer } from '../server/exec/semanticReview.ts';
import { readingReport } from '../server/harness/readingReport.ts';

const pivot = '我指的是运营闭环 持续追求的目标';
const older = '应该反过来用制造运营管理的闭环来定义三个构件的产品需求。\n业务执行闭环\n异常处置闭环\n预测优化闭环\n知识学习闭环';
const newer = '应围绕客户交付目标制定排产政策。';
const fullText = older + '\n## Prompt:\n' + pivot + '\n## Response:\n' + newer;
const check = chronology([{fullText}]);

it('原文先提出，用户后澄清，校正先后且不改归属', () => {
  const wrong = pivot + '。此后作者提出以七大运营闭环反向定义产品需求，而非先建平台再找场景。';
  assert.match(check(wrong),/澄清前，作者提出/);
  assert.equal(check(check(wrong)),check(wrong));
  assert.match(check('此前回答者提出'+newer,pivot),/澄清后，回答者提出/);
});
it('不推断跨文档顺序，也不改引号内、重复出现或没有对应澄清的论点', () => {
  const line = '此后作者提出以七大运营闭环反向定义产品需求。';
  assert.equal(check(line),line);
  assert.equal(check(line,pivot+'。“'),line);
  for (const docs of [[{fullText},{fullText}], [{fullText:fullText+'\n'+older}], [{fullText:older},{fullText:'前面讨论的是排程。\n'+pivot}]]) {
    assert.equal(chronology(docs)(line,pivot),line);
  }
});
it('HTML 在同节提问与正文之间恢复时序，标题与首尾预告统一',async () => {
  const stages = Array.from({length:10},(_,i)=>({name:'阶段'+i,turn:i===6?pivot:'普通问题',
    analysis:'此前的分类被弃用。本批随后出现另一套并行表述（业务执行、异常处置、预测优化、知识学习）。',refs:[1]}));
  const html = await readingReport(JSON.stringify({title:'长对话的七个认知拐点',thesis:'本文共七个阶段。',limits:'边界',conclusion:'以上七个环节。',stages}),
    [{file:'a',offset:0,quote:pivot}],async x=>x,async x=>x,[],[],check);
  assert.match(html,/<title>长对话的10个认知拐点<\/title>/);
  assert.match(html,/本文共10个阶段/);
  assert.match(html,/以上10个环节/);
  assert.equal(html.match(/澄清前/g)?.length,1);
  assert.equal(html.match(/此前的分类/g)?.length,10);
});
it('保留业务数字、序号、已正确的标题和不完整示例', () => {
  for (const text of ['七大运营闭环','订单的三个阶段','第十个转折点','十个思维拐点']) assert.equal(reportCount(text,10,true),text);
  const body = ['库存分为两类：原料、成品。'];
  assert.equal(reconcileSummary('库存分为三类：成品、原料。',body),'库存分为2类：成品、原料。');
  assert.match(reconcileSummary('库存分为两类：材料、成品。',body),/分类口径存在差异/);
  const example='库存分为三类：原料、半成品等。';
  assert.equal(reconcileSummary(example,body),example);
});
it('仅以唯一原句重写未获支持的局部，保留相邻段落及限定条件',async () => {
  const quote='订单系统升级完成后，预计下月验收。';
  const reviewer=semanticReviewer([{fullText:quote}],async ()=>'{"checks":[{"id":0,"verdict":"unknown","e":-1}]}');
  const [result]=await reviewer.reviewMany(['前段。订单系统升级完成后，客户已批准额外采购和加急预算。后段。']);
  assert.ok(result.includes(quote));
  assert.doesNotMatch(result,/加急预算/);
  assert.match(result,/^前段。.*后段。$/);
  const hit={doc:1,offset:0,text:quote};
  assert.equal(recoverClaim('订单系统升级完成后，立即交付。',[hit,hit]),undefined);
  assert.equal(recoverClaim('订单系统升级完成后，立即交付。',[{...hit,text:quote+'<script>'}]),undefined);
});
