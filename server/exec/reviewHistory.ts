import { createHash } from 'node:crypto';
import { loadAttachmentJson, saveAttachment } from '../attachmentStore.ts';
import { currentSharedScope } from '../sharedResults.ts';
import type { ModelEndpointConfig } from '../../src/shared/types.ts';

type Decision = {verdict:string;e:number};
type Doc = {docId:string;fileName:string;fullText:string;web?:unknown;data?:unknown};
const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const valid=(v:Decision)=>v && ['direct','conditional','inference','conflict'].includes(v.verdict)
  && Number.isInteger(v.e) && v.e>=0 && v.e<3;
export const forceReview = (prompt:string)=>/重新核|重新审|不复用|重新检查|强制复核/.test(prompt);
export function reviewHistory(docs:Doc[], model:ModelEndpointConfig, tier:string, rules:string, prompt='') {
  if(!docs.length || currentSharedScope() || docs.some(d=>!d.docId || d.web || d.data) ||
    forceReview(prompt)) return;
  const scope=hash(['review-v1',rules,model.provider,model.modelId,model.baseUrl,model.thinking,tier,
    docs.map(d=>[d.docId,d.fileName,hash(d.fullText)])]);
  const read=()=>{
    const raw=loadAttachmentJson<Record<string,Decision>>(docs[0].docId,'review.json');
    return new Map(Object.entries(raw ?? {}).filter(([k,v])=>/^[a-f0-9]{64}$/.test(k) && valid(v)));
  };
  const saved=read(), pending=new Map<string,Decision>();
  return {
    key:(claim:string,hits:unknown[])=>hash([scope,claim,hits.slice(0,3)]),
    get:(key:string)=>saved.get(key),
    put(key:string,v:Decision) {
      if(valid(v)) pending.set(key,{verdict:v.verdict,e:v.e});
    },
    flush() {
      if(!pending.size) return;
      const entries=read();
      for(const [k,v] of pending) entries.set(k,v);
      saveAttachment(docs[0].docId,'review.json',JSON.stringify(Object.fromEntries([...entries].slice(-512))));
      pending.clear();
    },
  };
}
