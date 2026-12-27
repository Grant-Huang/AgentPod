import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planContext} from '../server/harness/contextBudget.ts';
import {gatewayDeclarations, type GatewayTurnMessage} from '../server/gateway.ts';

test('SPC 日志压力回放：固定前五步实际账单，双特性大结果仍保留总结余量', t => {
  const used = [6622,6735,12351,13075,15215].reduce((a,b)=>a+b);
  const remaining = 80000 - used;
  assert.equal(used + 32825, 86823);
  assert.ok(32317 > remaining);
  const messages: GatewayTurnMessage[] = [{role:'user',text:'按宽度/直径特性拉 SPC 控制图与 Cpk，判断是均值漂移还是波动变大'}];
  function batch(toolName:string, results:unknown[]) {
    const calls = results.map((_,i)=>({id:messages.length+'-'+i,name:toolName,args:{}}));
    messages.push({role:'assistant',assistantToolCalls:calls});
    results.forEach((toolResult,i)=>messages.push({role:'tool',toolName,toolCallId:calls[i].id,toolResult}));
  }
  batch('world_list',[{ok:true,count:4}]);
  batch('world_describe',[{ok:true,operations:Array.from({length:31},(_,i)=>({
    id:'op'+i,label:'操作'+i,status:'enabled',parameters:[{description:'x'.repeat(350)}]}))}]);
  batch('world_describe',[{ok:true,operations:[{id:'op0',parameters:['characteristic']}]}]);
  batch('world_query',[{truncated:true,data:{}},{truncated:true,data:{}}]);
  batch('world_query',['宽度','直径'].map(characteristic=>({
    ok:true,source:'test',time_context:{as_of:'example'},data:{characteristic,capability:{cpk:1.2},
      chart:{limits:[1,2],points:Array.from({length:520},(_,i)=>({index:i,value:12.3456,status:0}))}}
  })));
  const raw = JSON.stringify(messages);
  // Synthetic fixed prompt scaled to the logged initial input. No provider or production data.
  const declarations = gatewayDeclarations(['world_query','world_list','world_describe','world_observe']);
  const system = 'x'.repeat(16000 - JSON.stringify(declarations).length);
  const plan = planContext(messages,system,declarations,remaining,true);
  assert.ok(plan);
  assert.equal(plan.compacted,3);
  assert.equal(JSON.stringify(messages),raw);
  assert.deepEqual(plan.messages.map(m=>m.toolCallId),messages.map(m=>m.toolCallId));
  for (const m of plan.messages.slice(-2)) {
    const result = m.toolResult as any;
    assert.equal(result.data.capability.cpk,1.2);
    assert.equal(result.data.chart.points.total,520);
    assert.equal(result.context_partial,true);
    assert.equal(result.time_context.as_of,'example');
  }
  const rawEstimate = planContext([{role:'user',text:raw}],system,declarations,remaining,false);
  assert.equal(rawEstimate, undefined);
  const summary = planContext(messages,system,[],remaining-plan.input-plan.maxOutputTokens,false);
  assert.ok(summary && summary.maxOutputTokens >= 2048);
  t.diagnostic('模拟第六步输入估算 '+plan.input+'，请求消息字符 '+raw.length+' → '+JSON.stringify(plan.messages).length);
});

test('预算紧张时停查、允许总结；连总结也放不下时不发请求',()=>{
  const messages: GatewayTurnMessage[] = [{role:'user',text:'x'.repeat(5000)}];
  assert.equal(planContext(messages,'',[],5000,true),undefined);
  assert.ok(planContext(messages,'',[],5000,false));
  assert.equal(planContext(messages,'',[],1000,false),undefined);
});

test('非制造场景保留标量、错误、用户输入和工具关联',()=>{
  const data = {sum:100,records:Array.from({length:1000},(_,i)=>({price:i}))};
  const error = {ok:false,data};
  const plan = planContext([{role:'tool',toolName:'inventory',toolResult:{ok:true,data}},
    {role:'tool',toolResult:error}], '',[],80000,true)!;
  assert.equal((plan.messages[0].toolResult as any).data.sum,100);
  assert.equal(plan.messages[1].toolResult,error);
});
