import assert from 'node:assert/strict';
import {test} from 'node:test';
import {summarize} from '../scripts/verify-spc-live.mjs';

test('部署报告区分确认语和终态，核对两组证据与显示点数',()=>{
  const components=['width','diameter'].map((title,i)=>({title,kind:'chart',chartType:'spc_control',id:'series_'+i,
    thresholds:{target:1,ucl:2,lcl:0},xKey:'x',data:Array.from({length:53},(_,x)=>({x,value:1}))}));
  const events=[{type:'text_delta',delta:'ack'},{type:'task_created',task:{budget:{maxTokens:80000}}},{type:'done'},
    {type:'step',traceId:'a',modelId:'glm-5.3-flash',phase:'model'},
    {type:'step_done',traceId:'a',usage:{totalTokens:6219},budget:{used:12134},contextEstimate:{gate:false}},
    {type:'tool_call',tool:'world_query'},
    ...components.map(c=>({type:'tool_result',ok:true,tool:'world_query',
      queryAudit:{mapped:1,corrections:0,empty:false,verified:true},detail:'查询 mes.quality.read_spc · mom-mes · mom-mcp · test',seriesEvidence:{ref:c.id,points:53,autoChart:true}})),
    {type:'a2ui_surface',surface:{components}},{type:'text_delta',delta:'正式回答'},
    {type:'task_update',tier:'native',state:'completed',tokens:51960,usage:{totalTokens:52884}}];
  const result=summarize(events);
  assert.deepEqual(result.flags,[]);
  assert.equal(result.answer,'正式回答');
  assert.equal(result.differenceFrom52884,0);
  assert.equal(result.beforeDispatchTokens,5915);
  assert.equal(result.mappedFields,2);
  components[1].data.pop();
  assert.equal(summarize(events).flags.length,1);
  components.length=0;
  assert.equal(summarize(events).flags.length,2);
});
