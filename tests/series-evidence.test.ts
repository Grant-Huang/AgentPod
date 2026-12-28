import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SeriesEvidence} from '../server/harness/seriesEvidence.ts';
import {planContext} from '../server/harness/contextBudget.ts';
import {matchVisibleQueries} from '../server/world/tools.ts';
import {analyzeSpcSeries} from '../src/shared/a2uiCharts.ts';

for (const [name,offset,amplitude,spike] of [
  ['平稳对照',0,1,false],['均值漂移',5,1,false],['波动放大',0,3,false],
  ['中间短时异常',0,1,true],['均值波动同时变化',5,3,false]
] as const) test(name, () => {
  const store = new SeriesEvidence();
  for (const [sensor,center] of [['width',10002.70],['diameter',9998.61]] as const) {
    const points = Array.from({length:53},(_,i) => ({
      subgroup:i+1,value:center+(i===19 && spike ? 40 : i===52 ? 0 :
        (i%2 ? 1:-1)*(i<26?1:amplitude)+(i<26?0:offset)),beyond_limit:spike && i===19,
      raw:'z'.repeat(500)
    }));
    const data = {chart:{points,center,ucl:center+20,lcl:center-20},capability:{cpk:null,limitations:['mixed_specifications']}};
    const view = store.project(data,{sensor},'test',true) as any;
    const s = view.chart.points;
    assert.equal(s.total,53);
    assert.equal(view.capability.cpk,null);
    assert.deepEqual(s.sourceFlagIndices,spike?[20]:[]);
    assert.deepEqual(s.outsideIndices,spike?[20]:[]);
    if(spike) assert.equal(s.max.index,20);
    else {
      assert.equal(Math.abs(s.secondHalf.mean-s.firstHalf.mean)>3,offset>0);
      assert.equal(s.secondHalf.sampleSD/s.firstHalf.sampleSD>2,amplitude>1);
    }
    assert.ok(JSON.stringify(view).length<1500);
    const chart=store.charts().at(-1)!;
    assert.ok(chart.kind==='chart');
    assert.deepEqual(chart.data.map(p=>p.value),points.map(p=>p.value));
    const analysis=analyzeSpcSeries(chart.data,chart.xKey,'value',chart.thresholds,chart.meta);
    assert.equal(analysis.cl,center);
    assert.equal(analysis.outOfControlCount,spike?1:0);
  }
  assert.equal(store.charts().length,2);
  assert.equal(new SeriesEvidence().charts().length,0);
});

test('非制造序列、不可用点和截断保护',()=>{
  const store=new SeriesEvidence();
  const points=Array.from({length:30},(_,i)=>({time:i,value:i}));
  store.project({points,truncated:true},{},'bus',true);
  store.project({points:[...points,{time:30,value:null}]},{},'bus',true);
  assert.equal(store.charts().length,0);
  store.project({points},{},'bus',true);
  const chart = store.charts()[0];
  assert.ok(chart.kind==='chart' && chart.chartType==='line');
});

test('按实际无工具总结预留，不重复预留大声明',()=>{
  const plan=planContext([], '问',[{schema:'x'.repeat(15000)}],12000,true,{messages:[],systemInstruction:'总结'});
  assert.ok(plan && plan.estimate.reserve === 4096 && plan.estimate.tools>5000);
  assert.ok(plan.input+plan.maxOutputTokens+plan.estimate.reserve<=12000);
});

test('发现只检索已开放的相关查询',()=>{
  const item={id:'energy.hourly',label:'小时用电量',kind:'query',capability:'energy',status:'enabled'} as const;
  const result=matchVisibleQueries('查看小时用电量',[item,{...item,status:'not_connected'}]);
  assert.deepEqual(result.map(x=>x.op.id),[item.id]);
});

test('同范围重新查询替换图形，未知控制限不推算，未要求图时只取证',()=>{
  const store = new SeriesEvidence();
  const rows = (value:number) => ({points:Array.from({length:12},(_,minute)=>({minute,value,range:minute}))});
  const view = store.project(rows(1),{group:'A'},'meter',false) as any;
  assert.equal(store.charts().length,0);
  assert.equal(view.points.spread.secondHalf.mean,8.5);
  store.project(rows(2),{group:'A'},'meter',true);
  store.project(rows(3),{group:'A'},'meter',true);
  assert.equal(store.charts().length,1);
  const chart = store.charts()[0];
  assert.ok(chart.kind==='chart' && !chart.thresholds && chart.data[0].value===3);
});
