import { it } from 'node:test';
import assert from 'node:assert/strict';
import { score, assessTrace } from '../datasets/semantic/score.ts';

const samples=[
 ['会议','双方已签字','待签字'],
 ['访谈','尚未核实','确认不存在'],
 ['推论','可能降价','必然降价'],
 ['版本','新版替代旧版','旧版仍有效'],
 ['纠偏','先按部门后改按目标','先按目标后改按部门'],
];
for(const [id,good,bad] of samples) it('质量评测正反例和引用校验：'+id,()=>{
  const evaluate=(text:string,offset=1,count=1)=>score(good,
    '<aside>'+good+'</aside><section>'+text+'<footer><a href="#ref-1">#1</a></footer></section>'+
    '<li id="ref-1">字符 '+offset+'<blockquote>'+good+'</blockquote></li>',
    [{id,source:good,require:[good],reject:[bad]}],count);
  assert.ok(evaluate(good).pass);
  assert.equal(evaluate(bad).passed,0);
  assert.equal(evaluate(good+bad).passed,0);
  assert.equal(evaluate(good,2).pass,false);
  assert.equal(evaluate(good,1,2).pass,false);
});
it('过程评测独立核对批次与重试费用，软预算越线不等于阅读失败',()=>{
  const trace={state:'completed',modelId:'m',tokens:90,elapsed:10,budget:{maxTokens:80},
    evidence:{batches:['1','2'],missing:false},events:[
      {type:'step_done',detail:'最终回答生成失败',usage:{totalTokens:30}},
      {type:'step_done',detail:'已汇总全部',usage:{totalTokens:60}},
      {type:'done',usage:{totalTokens:90}}]};
  const result=assessTrace(trace,2);
  assert.ok(result.complete && result.reconciled && !result.withinTarget);
  assert.equal(result.retryRelatedTokens,30);
  assert.equal(assessTrace(trace,3).complete,false);
  assert.equal(assessTrace({...trace,tokens:60},2).reconciled,false);
});
