export const historical = (s:string) => /曾经|旧版|原版|历史上|此前|当时|原规定/.test(s) && !/现行|当前|仍然|最新|现在/.test(s);
type Document = {fileName?:string; fullText:string};
const stem = (name:string) => name.replace(/\.(md|pdf|docx?|txt|html?)$/i,'');
function identity(doc:Document) {
  const name = stem(doc.fileName ?? '');
  const suffix = name.match(/^(.+?)[-_ ]*(?:v|版本)(\d+(?:\.\d+)*)$/i);
  const header = doc.fullText.slice(0,512).match(/^版本[：:]\s*v?(\d+(?:\.\d+)*)\s*$/im);
  return {name, family:(suffix?.[1] ?? name).trim(), version:header?.[1] ?? suffix?.[2]};
}
function compare(a:string,b:string) {
  const x=a.split('.').map(Number), y=b.split('.').map(Number);
  for(let i=0;i<Math.max(x.length,y.length);i++) {
    const diff=(x[i] ?? 0)-(y[i] ?? 0);
    if(diff) return diff;
  }
  return 0;
}

// One-based indexes match evidenceIndex. A higher revision alone never invalidates a source.
export function documentVersions(docs:Document[]) {
  const notes:string[] = [], retired = new Map<number,number>();
  if(docs.length<2) return {notes,retired};
  const ids=docs.map(identity);
  const groups=new Map<string,number[]>(), edges=new Map<number,number[]>();
  ids.forEach(({family,version},i)=>{
    if(family && version) groups.set(family,[...(groups.get(family) ?? []),i]);
    if(/草案|草稿|征求意见|draft/i.test(ids[i].name+' '+docs[i].fullText.slice(0,120))) return;
    const declarations=/^(?:本文档|本文件|本版|本协议|本合同)(?:即日起|正式|完全|全面)?(?:替代|取代|代替)《([^》\n]+)》[。.]?\s*$/gm;
    for(const [,target] of docs[i].fullText.matchAll(declarations)) {
      const matches=ids.flatMap((x,j)=> (target===docs[j].fileName || target===x.name) ? [j] : []);
      if(matches.length!==1 || matches[0]===i) {
        notes.push('资料'+(i+1)+'的替代对象不唯一或缺失，需核实。');
        continue;
      }
      const from=matches[0];
      edges.set(from,[...new Set([...(edges.get(from) ?? []),i])]);
    }
  });
  for(const group of groups.values()) if(group.length>1) {
    group.sort((a,b)=>compare(ids[a].version!,ids[b].version!));
    notes.push('同系列版本（按版号排序，不代表生效）'+group.map(i=>'资料'+(i+1)+' v'+ids[i].version).join('、')+'。');
  }
  for(const start of edges.keys()) {
    let end=start;
    const seen=new Set<number>();
    while(edges.has(end) && !seen.has(end) && edges.get(end)!.length===1) {
      seen.add(end);
      end=edges.get(end)![0];
    }
    if(edges.has(end)) notes.push('资料'+(start+1)+'存在循环或竞争版本，不能确定现行版本。');
    else {
      retired.set(start+1,end+1);
      notes.push('资料'+(start+1)+'已被资料'+(end+1)+'替代，旧版仅作历史引用，不得作为现行依据。');
    }
  }
  return {notes,retired};
}
