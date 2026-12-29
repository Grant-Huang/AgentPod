import { parseDocument, DomUtils } from 'htmlparser2';

export type Rule = {id:string; source:string; require:string[]; reject?:string[]};
export function score(source:string,html:string,rules:Rule[],expected:number) {
  if(!rules.length || !Number.isSafeInteger(expected) || expected<1) throw Error('需要标注和预期批次数');
  const root=parseDocument(html);
  const tags=(name:string)=>DomUtils.getElementsByTagName(name,root.children);
  for(const name of ['script','style','aside','nav']) {
    for(const element of tags(name)) DomUtils.removeElement(element);
  }
  const refs=new Set<string>();
  const invalid:string[]=[];
  for(const li of tags('li')) {
    const id=li.attribs.id;
    if(!id?.startsWith('ref-')) continue;
    const quote=DomUtils.getElementsByTagName('blockquote',li.children)[0];
    const offset=Number(DomUtils.textContent(li).match(/字符\s*(\d+)/)?.[1])-1;
    const text=quote && DomUtils.textContent(quote);
    if(!text || offset<0 || !Number.isInteger(offset) || !source.startsWith(text,offset) || refs.has(id)) invalid.push(id);
    else refs.add(id);
  }
  const sections=tags('section');
  const ungrounded=sections.flatMap((s,i)=>{
    const links=DomUtils.getElementsByTagName('a',s.children).map(a=>a.attribs.href).filter(h=>h?.startsWith('#ref-'));
    return links.length && links.every(h=>refs.has(h.slice(1))) ? [] : [i+1];
  });
  for(const name of ['footer','blockquote']) for(const el of tags(name)) DomUtils.removeElement(el);
  const body=sections.map(s=>DomUtils.textContent(s)).join('\n');
  const checks=rules.map(r=>{
    const matches=(pattern:string)=>new RegExp(pattern,'iu').test(body);
    const applicable=new RegExp(r.source,'iu').test(source);
    const missing=r.require.filter(p=>!matches(p)), forbidden=(r.reject ?? []).filter(matches);
    return {id:r.id,applicable,missing,forbidden,pass:applicable && !!r.require.length && !missing.length && !forbidden.length};
  });
  const complete=refs.size===expected && !invalid.length && !ungrounded.length && sections.length>0 &&
    Array.from({length:expected},(_,i)=>refs.has('ref-'+(i+1))).every(Boolean);
  const omitted=[...body.matchAll(/已略去\s*(\d+)\s*处/g)].reduce((n,m)=>n+Number(m[1]),0);
  return {version:1,sections:sections.length,verified:refs.size,expected,invalid,ungrounded,complete,omitted,
    passed:checks.filter(c=>c.pass).length,total:checks.length,checks,pass:complete && checks.every(c=>c.pass)};
}

type Trace = {state:string; tokens:number; elapsed:number; modelId:string; budget:{softTokens?:number;maxTokens:number};
  evidence:{missing:boolean;batches:string[]}; events:{type:string;detail?:string;usage?:{totalTokens:number}}[]};
export function assessTrace(trace:Trace, expected:number) {
  const stages={reading:0,synthesis:0,verification:0,other:0};
  let retries=0;
  for(const event of trace.events) {
    if(event.type!=='step_done' || !event.usage) continue;
    const detail=event.detail ?? '', n=event.usage.totalTokens;
    const stage=detail.startsWith('审阅第') ? 'reading' : /汇总全部|最终回答生成失败/.test(detail) ? 'synthesis'
      : /核验|复核/.test(detail) ? 'verification' : 'other';
    stages[stage]+=n;
    if(/核对引文|最终回答生成失败/.test(detail)) retries+=n;
  }
  const batches=new Set(trace.evidence.batches);
  const complete=trace.state==='completed' && trace.evidence.missing===false && batches.size===expected &&
    Array.from({length:expected},(_,i)=>batches.has(String(i+1))).every(Boolean);
  return {model:trace.modelId,ms:trace.elapsed,tokens:trace.tokens,stages,retryRelatedTokens:retries,
    withinTarget:trace.tokens<=(trace.budget.softTokens ?? trace.budget.maxTokens),
    reconciled:Object.values(stages).reduce((a,b)=>a+b,0)===trace.tokens,complete};
}
