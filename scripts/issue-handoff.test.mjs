import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcile, report, template} from './issue-handoff.mjs';

const repo = 'Grant-Huang/AgentPod';
function valid(n) {
  return {id:n+500, user:{login:'dev'},author_association:'COLLABORATOR',
    body:template.replace('编号',n).replace('负责 Agent','dev').replace('日期','2026-12-20')
      .replaceAll('：','：已核对 #123 测试通过')};
}
function fixture(n=260,root=259) {
  const rows = new Map(), notes = new Map();
  const add = (number, state='closed') => {
    rows.set(number,{number,state,closed_at:'2026-12-20T12:00:00Z',state_reason:'completed'});
    notes.set(number,[]);
  };
  add(n); add(root,'open');
  const api = async (path,method,body) => {
    const [,key,sub] = path.split('?')[0].split('/');
    if (!key) return [...rows.values()];
    if (key==='comments') return Object.assign([...notes.values()].flat().find(c=>c.id===+sub),body);
    if (sub) {
      if (method==='POST') {
        const items=notes.get(+key);
        const saved={id:10000+items.length,user:{login:'github-actions[bot]'},...body};
        items.push(saved);
        return saved;
      }
      const offset=(Number(new URLSearchParams(path.split('?')[1]).get('page'))-1)*100;
      return notes.get(+key).slice(offset,offset+100);
    }
    return Object.assign(rows.get(+key),body);
  };
  return {rows,notes,add,api};
}
test('模板、错误编号、外部作者和后续阻塞不能过关',()=>{
  const c=valid(260);
  assert.equal(report([c],260),c);
  for(const bad of [{body:template},{author_association:'NONE'},
      {body:c.body.replace('已验收','阻塞')},{body:c.body.split('\n').slice(0,-1).join('\n')},
      {body:c.body.replaceAll('通过','未通过')}]) assert.equal(report([{...c,...bad}],260),null);
  assert.equal(report([c],261),null);
  assert.equal(report([c,{...c,body:c.body.replace('已验收','阻塞')}],260),null);
});
for(const [name,root,n] of [[repo,259,260],['Grant-Huang/MOM-MCP',491,483]]) {
  test(name+' 分页读取、自动回填、重复运行、链接删除修复和交接撤回',async()=>{
    const {rows,notes,api}=fixture(n,root);
    const run=()=>reconcile(name,{issue:{number:n}},api);
    notes.set(n,[...Array(100).fill(valid(999)),valid(n)]);
    await run(); await run();
    assert.equal(notes.get(root).length,1);
    assert.ok(notes.get(root)[0].body.includes('/issues/'+n+'#issuecomment-'+(n+500)));
    notes.set(root,[]); await reconcile(name,{},api);
    assert.equal(notes.get(root).length,1);
    notes.set(n,[]); await assert.rejects(run);
    assert.equal(rows.get(n).state,'open');
    assert.match(notes.get(root)[0].body,/失效/);
    assert.match(notes.get(n)[0].body,/重新打开/);
  });
}
test('总控必须等全部计划任务通过',async()=>{
  const {rows,notes,api,add}=fixture();
  const close=()=>{rows.get(259).state='closed';rows.get(259).state_reason='completed'};
  notes.get(259).push(valid(259));
  close(); await assert.rejects(reconcile(repo,{},api));
  assert.equal(rows.get(259).state,'open');
  for(let n=260;n<=271;n++){add(n);notes.get(n).push(valid(n))}
  close(); await reconcile(repo,{},api);
  assert.equal(rows.get(259).state,'closed');
});
test('总控写失败不能放行',async()=>{
  const {rows,notes,api}=fixture();
  notes.get(260).push(valid(260));
  await assert.rejects(reconcile(repo,{issue:{number:260}},async(p,m,b)=>{
    if(p==='issues/259/comments'&&m==='POST') throw Error('write denied');
    return api(p,m,b);
  }));
  assert.equal(rows.get(260).state,'open');
});
test('排除 PR、历史已结案和取消的任务',async()=>{
  const {api,rows,add}=fixture();
  rows.get(260).closed_at='2025-01-01T00:00:00Z';
  add(261);rows.get(261).state_reason='not_planned';
  rows.get(261).closed_at='2026-12-19T21:00:00Z';
  add(262);rows.get(262).pull_request={};
  await reconcile(repo,{},api);
  for(const n of [260,261,262])assert.equal(rows.get(n).state,'closed');
});
test('重新打开子单会撤销原回填并重开总控',async()=>{
  const {api,rows,notes}=fixture();
  notes.get(260).push(valid(260));
  const issue={number:260};
  await reconcile(repo,{issue},api);
  rows.get(259).state='closed';
  rows.get(260).state='open';
  await reconcile(repo,{issue,action:'reopened'},api);
  assert.equal(rows.get(259).state,'open');
  assert.match(notes.get(259)[0].body,/失效/);
});

const shortReport = (n, kind, lines) => ({
  ...valid(n), body:['## 交接｜#'+n+'｜'+kind+'｜dev｜2026-12-20', ...lines.map(s=>'- '+s)].join('\n')
});
const evidence='证据链接：https://github.com/Grant-Huang/AgentPod/issues/234#issuecomment-7858186901';
const investigation=['调查结果：本轮未复现', '原因与依据：模型持续输出，耗时 376 秒',evidence,'后续建议：保留耗时基线'];
for (const [n,kind,lines] of [
  [258,'缺陷修复',['修复提交或 PR：#123','复现与修复：修复确认门禁','回归结果：确认与拒绝均通过','下一步：部署复核']],
  [244,'部署验收',['环境与版本：隔离 123abcd','实测结果：时间与导出一致，通过',evidence,'遗留风险与下一步：复核历史版本']],
  [251,'调查诊断',investigation]
]) {
  test(kind+' 要求协作者、逐项证据、回填和撤销后重开', async()=>{
    const {notes,rows,api}=fixture(n);
    const c=shortReport(n,kind,lines);
    const run=()=>reconcile(repo,{issue:{number:n}},api);
    notes.set(n,[c]);
    await run();
    assert.match(notes.get(259)[0].body,/issuecomment-/);
    assert.equal(report([{...c,author_association:'NONE'}],n,kind),null);
    c.body=c.body.replace(/https:.*|#123/,'待补');
    await assert.rejects(run);
    assert.equal(rows.get(n).state,'open');
    assert.match(notes.get(259)[0].body,/失效/);
    assert.ok(notes.get(n).at(-1).body.includes('｜'+kind+'｜'));
    assert.ok(report([valid(n)],n,kind));
  });
}

test('标签只适用于普通任务，不能跳过总控或开发任务',async()=>{
  for(const n of [260,300,301]){
    const {notes,rows,api}=fixture(n);
    if(n!==300)rows.get(n).labels=[{name:'调查诊断'}];
    notes.set(n,[shortReport(n,'调查诊断',investigation)]);
    const run=()=>reconcile(repo,{issue:{number:n}},api);
    if(n===301) await run();
    else await assert.rejects(run);
  }
  assert.equal(report([shortReport(259,'调查诊断',investigation)],259),null);
});
test('部署失败不能通过，旧模板继续接受',()=>{
  const c=shortReport(207,'部署验收',['环境与版本：测试环境','实测结果：未通过',evidence,'遗留风险与下一步：补测']);
  assert.equal(report([c],207,'部署验收'),null);
  assert.ok(report([valid(207)],207,'部署验收'));
});
test('取消需要理由和链接，不计为计划完成，撤销后可重新核对',async()=>{
  const {notes,rows,api}=fixture();
  const issue=rows.get(260);
  issue.state_reason='not_planned';
  rows.get(259).state='closed';
  notes.set(260,[shortReport(260,'取消',['关闭原因：重复任务','替代任务或决策链接：https://github.com/Grant-Huang/AgentPod/issues/262'])]);
  await reconcile(repo,{issue},api);
  assert.equal(rows.get(260).state,'closed');
  assert.equal(rows.get(259).state,'open');
  assert.equal(notes.get(259).length,0);
  notes.set(260,[]);
  await assert.rejects(reconcile(repo,{},api));
  assert.equal(rows.get(260).state,'open');
});

import { dashboard, watch } from './issue-handoff-watch.mjs';

test('merged PR watch separates deployment, local references and history', () => {
  const issues=[207,244,251,259,300].map(number=>({number,state:'open'}));
  const pulls=[
    {number:320,title:'关联 #207、#244',body:'Grant-Huang/MOM-MCP#251',merged_at:'2026-12-20'},
    {number:321,title:'open #251',merged_at:null},
    {number:322,title:'docs',body:'https://github.com/Grant-Huang/AgentPod/issues/300',merged_at:'2026-12-20'},
  ];
  const note={issue_url:'repo/244',id:12,body:'复测',author_association:'OWNER',user:{login:'a'}};
  const ledger={...note,issue_url:'repo/259',body:'https://github.com/Grant-Huang/AgentPod/issues/244#issuecomment-120'};
  const result=dashboard(issues,pulls,[note,ledger],()=>null);
  assert.match(result,/\|#244\|#320\|.*\|缺\|部署 Agent/);
  assert.match(result,/\|#251\|无\|缺原单记录/);
  assert.match(result,/\|#300\|#322\|/);
  assert.doesNotMatch(result,/\|#259\|/);
});

test('watch updates one bot comment, cannot certify itself or change issue state', async () => {
  const writes=[];
  const rows=[{number:244,state:'open'}];
  const notes=[{issue_url:'repo/244',id:123,body:'复测',author_association:'OWNER',user:{login:'a'}}];
  const api=async (path,method,payload)=>{
    if(method) {
      writes.push([path,method]);
      notes.push({id:999,issue_url:'repo/259',body:payload.body,user:{login:'github-actions[bot]'}});
      return;
    }
    if(path.startsWith('issues/comments')) return notes;
    if(path.startsWith('issues?')) return rows;
    return [];
  };
  await watch(api,()=>null);
  await watch(api,()=>null);
  assert.deepEqual(writes,[['issues/259/comments','POST']]);
  notes.push({...notes[0],issue_url:'repo/259',body:'https://github.com/Grant-Huang/AgentPod/issues/244#issuecomment-123'});
  await watch(api,()=>null);
  assert.deepEqual(writes[1],['issues/comments/999','PATCH']);
  assert.match(notes.at(-1).body,/\|有\|部署 Agent/);
});
