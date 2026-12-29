import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { initAttachmentStore } from '../server/attachmentStore.ts';
import { documentVersions } from '../server/exec/documentVersions.ts';
import { semanticReviewer } from '../server/exec/semanticReview.ts';
import { reviewHistory } from '../server/exec/reviewHistory.ts';
import { withSharedRun } from '../server/sharedResults.ts';

const doc=(fileName:string,fullText='')=>({fileName,fullText,docId:randomUUID()});
const old=doc('计划-v1.2.md','系统上线预算为100万元。');
const next=doc('计划-v1.10.md','本文件替代《计划-v1.2》\n系统上线预算为200万元。');
it('版号按数字排序，仅明确整份替代才沿链追踪，不依赖上传顺序',()=>{
  const v=documentVersions([next,old,doc('终稿','本版替代《计划-v1.10》')]);
  assert.match(v.notes[0],/资料2.*资料1/);
  assert.equal(v.retired.get(2),3);
  for(const d of [doc('计划-v2'),doc('草稿',next.fullText),doc('计划-v2','本版替代《计划-v1.2》第三条。')])
    assert.equal(documentVersions([old,d]).retired.size,0);
});
it('竞争替代、同名和循环保留不确定性',()=>{
  for(const docs of [[old,next,doc('另一版',next.fullText)],[old,old,next],[{...old,fullText:'本版替代《计划-v1.10》'},next]])
    assert.equal(documentVersions(docs).retired.size,0);
});
it('过期原句不能绕过核验，现行原句保留',async()=>{
  const r=semanticReviewer([old,next],async()=>'');
  const out=await r.reviewMany([old.fullText,'系统上线预算为200万元。']);
  assert.match(out[0],/旧版资料1.*资料2/);
  assert.equal(out[1],'系统上线预算为200万元。');
});
it('跨轮次只重放有定位的判断，证据、模型、规则变化及对照试验隔离',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hist-'));
  initAttachmentStore(dir);
  t.after(()=>{initAttachmentStore('');fs.rmSync(dir,{recursive:true,force:true});});
  const endpoint={provider:'deepseek' as const,modelId:'m'};
  const history=(docs=[old],id='m',rules='r',prompt='')=>reviewHistory(docs,{...endpoint,modelId:id},'light',rules,prompt);
  let calls=0;
  const run=async (h:ReturnType<typeof history>, verdict='conflict')=>{
    const r=semanticReviewer([old],async()=>{
      calls++;
      return JSON.stringify({checks:[{id:0,e:0,verdict}]});
    },undefined,false,h);
    const [out]=await r.reviewMany(['系统上线预算已确认为300万元。']);
    assert.doesNotMatch(out,/300/);
    return r.stats().reused;
  };
  await run(history(),'unknown');
  await run(history());
  assert.equal(await run(history()),1);
  assert.equal(calls,2);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,old.docId+'.review.json'),'utf8'),/预算|万元/);
  assert.equal(history([old],'m','r','重新核验'),undefined);
  assert.equal(withSharedRun('ab',()=>history()),undefined);
  for(const h of [history([old],'new'),history([{...old,fullText:'新内容'}]),history([old,next]),history([old],'m','new')])
    assert.equal(await run(h),0);
});
it('明确历史对比不重写旧数据，现行表述不能靠旧版数字通过',async()=>{
  const r=semanticReviewer([old,next],async()=>'{"checks":[{"id":0,"e":0,"verdict":"direct"}]}');
  const [previous,current]=await r.reviewMany(['旧版系统上线预算为100万元。','当前系统上线预算为100万元。']);
  assert.match(previous,/旧版系统上线预算为100万元/);
  assert.match(current,/旧版资料1/);
});
it('原文位置与待核句都是历史键的一部分，错误下标和破损缓存不能命中',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hist-'));
  initAttachmentStore(dir);
  t.after(()=>{initAttachmentStore('');fs.rmSync(dir,{recursive:true,force:true});});
  const open=()=>reviewHistory([next],{provider:'deepseek',modelId:'m'},'light','rule')!;
  const h=open(), key=h.key('声明',[{offset:5}]);
  h.put(key,{verdict:'direct',e:3});
  h.flush();
  assert.equal(open().get(key),undefined);
  h.put(key,{verdict:'direct',e:0});
  h.flush();
  assert.equal(open().get(key)?.verdict,'direct');
  assert.equal(open().get(h.key('声明',[{offset:6}])),undefined);
  assert.equal(open().get(h.key('另一个声明',[{offset:5}])),undefined);
  fs.writeFileSync(path.join(dir,next.docId+'.review.json'),'{');
  assert.equal(open().get(key),undefined);
});
