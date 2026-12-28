import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {QueryResolution,emptyResult} from '../server/world/queryResolution.ts';
import type {CardOperation,QueryRequest} from '../server/world/types.ts';

const source={system:'warehouse',instance:'east',label:'仓库',version:'1',mappingVersion:'v1'};
const card={source,cardRevision:'r1'};
const op:CardOperation={id:'stock',kind:'query',status:'enabled',label:'库存',capability:'inventory',
  parameters:[{name:'zone',type:'string'},{name:'date',type:'string'}],
  fields:[{name:'options',type:'object',meaning:'可选值'}]};
const path=join(mkdtempSync(join(tmpdir(),'dict-test-')),'dict.json');
process.env.AGENTPOD_QUERY_DICTIONARY_FILE=path;
const entry={world:'w',system:'warehouse',instance:'east',revision:'r1',operation:'stock',parameter:'zone'};
writeFileSync(path,JSON.stringify([['东区','E'],['旧仓','A'],['旧仓','B']].map(([label,code])=>({...entry,label,code}))));
const reply=(data:Record<string,unknown>,truncated=false)=>({operation:'stock',truncated,data});
const empty = (code='S')=>reply({rows:[],options:{zone:[{label:'南区',code}]}});
const yes=()=>true;

test('中文别名、枚举与内部编码，修订或实例不匹配时不沿用',async()=>{
  const run=new QueryResolution();
  const read=async(args:QueryRequest['arguments'])=>reply(args);
  assert.equal((await run.execute('w',card,op,{zone:'东区'},read,yes)).args.zone,'E');
  const declared:CardOperation={...op,parameters:[{name:'zone',type:'string',enum:['OPEN','DONE']}]};
  assert.equal((await run.execute('w',card,declared,{zone:' done '},read,yes)).args.zone,'DONE');
  for(const other of [{...card,cardRevision:'r2'},{...card,source:{...source,instance:'west'}}])
    assert.equal((await run.execute('w',other,op,{zone:'东区'},read,yes)).args.zone,'东区');
});

test('歧义不发请求，引用型参数不改写',async()=>{
  const run=new QueryResolution();
  await assert.rejects(run.execute('w',card,op,{zone:'旧仓'},async()=>assert.fail(),yes),/多个编码/);
  const linked:CardOperation={...op,parameters:[{name:'zone',type:'string',from:{operation:'list',field:'id'}}]};
  const out=await run.execute('w',card,linked,{zone:'东区'},async()=>empty(),yes);
  assert.equal(out.args.zone,'东区');
  assert.equal(out.audit.verified,false);
});

test('只按同字段明确对应修正，保留时间范围，单次最多一次，本轮最多两次',async()=>{
  const run=new QueryResolution();
  for(const date of ['1','2','3']) {
    const seen:unknown[]=[];
    const out=await run.execute('w',card,op,{date,zone:'南区'},async args=>{
      seen.push(args);
      return args.zone==='S'?reply({items:[1]}):empty();
    },yes);
    assert.equal(out.audit.corrections,date==='3'?0:1);
    assert.deepEqual(seen,date==='3'?[{date,zone:'南区'}]:[{date,zone:'南区'},{date,zone:'S'}]);
  }
});

test('纠正后仍空不循环，不允许相同条件再查',async()=>{
  const run=new QueryResolution();
  const out=await run.execute('w',card,op,{zone:'南区'},async()=>empty(),yes);
  assert.deepEqual(out.audit,{mapped:0,corrections:1,verified:true,empty:true});
  for(const zone of ['南区','S']) await assert.rejects(run.execute('w',card,op,{zone},async()=>assert.fail(),yes),/重复查询/);
});

test('无证据、冲突候选、截断、换源、余额不足均禁止自动重读',async()=>{
  for(const r of [reply({items:[],study:{zone:'S'}}),reply({items:[],options:{zone:[{label:'南区',code:'B'},{label:'南区',code:'S'}]}}),
    {...empty(),truncated:true},{...empty(),sourceChanged:true},empty()]) {
    let calls=0;
    await new QueryResolution().execute('w',card,op,{zone:'南区'},async()=>{calls++;return r;},()=>!('options' in r.data) || r.truncated || 'sourceChanged' in r || 'items' in r.data);
    assert.equal(calls,1);
  }
  assert.equal(emptyResult({defect_count:0,rows:[1]}),false);
  assert.equal(emptyResult({event_count:0,gaps:['no_event_in_window']}),true);
  assert.equal(emptyResult({price:0}),false);
});

test('业务截止按瞬时比较；超出窗口时不尝试改编码或登记缺口', async () => {
  const operation = { ...op, parameters: [...op.parameters!, {name:'to',type:'string' as const}] };
  const cutoff = '2026-12-27T09:00:00-08:00';
  for (const [to, expected] of [
    ['2026-12-27T17:00:01Z', true],
    ['2026-12-27T17:00:00Z', false],
    ['2026-12-27T18:00:00', false],
  ] as const) {
    const calls: QueryRequest['arguments'][] = [];
    const result = await new QueryResolution().execute('w', card, operation, {zone:'南区', to}, async args => {
      calls.push(args);
      return {...empty(), timeContext:{businessAsOf:cutoff}};
    }, yes);
    assert.equal(result.windowMismatch, expected);
    assert.equal(calls.length, expected ? 1 : 2);
    assert.ok(calls.every(args => args.to === to));
    assert.equal(result.audit.verified, false);
  }
});
