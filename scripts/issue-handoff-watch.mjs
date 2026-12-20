// This audit is informational. Only the existing handoff gate changes issue state.
const marker = '<!-- merged-pr-watch-v1 -->';
const base = 'https://github.com/Grant-Huang/AgentPod';
const deploy = new Set([207,244,245,246,251,254,258,271]);
const trusted = c => ['OWNER','MEMBER','COLLABORATOR'].includes(c.author_association);
const url = (n,c) => base+'/issues/'+n+'#issuecomment-'+c.id;
const numbers = list => list.map(n=>'#'+n).join('、') || '无';
export function dashboard(issues, pulls, comments, validate) {
  const tasks = issues.filter(i=>!i.pull_request && i.number!==259);
  const merged = pulls.filter(p=>p.merged_at);
  const linked = new Set();
  const lines = [];
  const ledger = comments.filter(c=>c.issue_url.endsWith('/259') &&
    (trusted(c) || c.user.login==='github-actions[bot]') && !c.body.startsWith(marker));
  const refs = merged.map(p=>{
    const text = (p.title+'\n'+(p.body??'')).replaceAll(base+'/issues/','#')
      .replace(/(?:[\w.-]+\/[\w.-]+#|https?:\/\/\S+\/issues\/)\d+/g,'');
    return [p.number,new Set(Array.from(text.matchAll(/(?:^|[^\w/#])#(\d+)\b/g),m=>Number(m[1])))];
  });
  let verified=0, legacy=0;
  for (const i of tasks.sort((a,b)=>a.number-b.number)) {
    const n=i.number;
    const matches=refs.filter(([,ids])=>ids.has(n)).map(([pr])=>pr);
    for (const pr of matches) linked.add(pr);
    const notes=comments.filter(c=>c.issue_url.endsWith('/'+n) && trusted(c));
    const accepted=validate(i,notes);
    const evidence=accepted ?? notes.at(-1);
    const link=evidence && url(n,evidence);
    const found=link && ledger.some(c=>c.body.split(link).slice(1).some(rest=>!/^\d/.test(rest)));
    const isOpen=i.state==='open';
    if (!isOpen && i.closed_at<'2026-12-19T18:18:44Z') { legacy++; continue; }
    if (!isOpen && i.state_reason==='not_planned') continue;
    if (!isOpen && accepted && found) { verified++; continue; }
    const status=accepted ? '交接格式通过' : evidence ? '有记录，缺正式交接' : '缺原单记录';
    const next=isOpen && deploy.has(n) ? '部署 Agent 复核' :
      !accepted ? '补验收证据' : isOpen ? '总控复核能否关闭' : '核对索引';
    lines.push('|#'+n+'|'+numbers(matches)+'|'+(link?'['+status+']('+link+')':status)+'|'+(found?'有':'缺')+'|'+next+'|');
  }
  const unmatched=merged.filter(p=>!linked.has(p.number));
  const recent=unmatched.filter(p=>p.merged_at>='2026-12-19T18:18:44Z');
  return [marker,'## 已合并 PR 与原单交接巡检','',
    '每 6 小时刷新（含合入其他分支的 PR）。合并 '+merged.length+' 个 PR，已关闭且交接与回链齐全 '+verified+' 单，历史关单 '+legacy+' 单沿用原规则。取消不计完成。',
    'PR 号按同仓标题与正文引用匹配，可能包含依赖。回链检查独立的总控评论，格式通过仍须人工核验证据。','',
    '|原单|可能关联的合并 PR|原单记录|总控回链|下一步|','|---|---|---|---|---|',...lines,'',
    '未匹配业务单的 PR 共 '+unmatched.length+' 个，交接规则生效后合入的请核对（含总控维护与文档） '+numbers(recent.map(p=>p.number))].join('\n');
}

export async function watch(api,validate) {
  async function pages(path) {
    const rows=[];
    for(let page=1;;page++) {
      const batch=await api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page);
      rows.push(...batch);
      if(batch.length<100) return rows;
    }
  }
  const issues=await pages('issues?state=all');
  const pulls=await pages('pulls?state=closed');
  const comments=await pages('issues/comments');
  const body=dashboard(issues,pulls,comments,validate);
  const previous=comments.find(c=>c.issue_url.endsWith('/259') && c.user.login==='github-actions[bot]' && c.body.startsWith(marker));
  if(previous?.body===body) return;
  if(previous) await api('issues/comments/'+previous.id,'PATCH',{body});
  else await api('issues/259/comments','POST',{body});
}
