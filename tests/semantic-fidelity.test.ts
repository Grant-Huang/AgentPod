import { it } from 'node:test';
import assert from 'node:assert/strict';
import { attributes, changeNotes, overstates, semanticEvidence, semanticNotes } from '../server/exec/semanticEvidence.ts';
import { semanticReviewer } from '../server/exec/semanticReview.ts';
import { readingReport } from '../server/harness/readingReport.ts';

const doc = (fullText:string) => ({fullText});
const transcript = '## Response:\n按管理活动层次设计流程。\n## Prompt:\n我指的是围绕订单交付的运营目标。\n## Response:\n明白了。要改为按持续目标组织闭环。';
it('纠偏关联原文角色和前后位置，跨批次但不跨附件', () => {
  const rows = semanticEvidence(transcript);
  const r = rows.find(x => x.relation)!;
  assert.equal(r.speaker,'提问者');
  assert.equal(r.relation?.type,'clarifies');
  assert.ok(transcript.slice(r.relation!.before).startsWith('按管理活动'));
  assert.ok(transcript.slice(r.relation!.after).startsWith('明白了'));
  assert.match(semanticNotes(transcript,rows).join(''),/运营目标/);
  assert.match(changeNotes([doc(transcript)],'思维演进').join(''),/管理活动.*提问者澄清.*运营目标.*持续目标/s);
  assert.deepEqual(changeNotes([doc('此前明确按周执行。'),doc('我指的是按月执行。')],'变更'),[]);
  assert.deepEqual(changeNotes([doc(transcript)],'仅结论'),[]);
});
it('保留主体、范围、条件和确定性，不把未知当作不存在', () => {
  assert.equal(attributes('仅当客户同意，部分工厂可以试行。').condition,'仅当客户同意');
  assert.equal(attributes('仅当客户同意，部分工厂可以试行。').scope,'部分工厂可以试行');
  for (const [source,claim] of [
    ['我们仍期待价值停留在团队数月的水平。','市场仍按团队数月付钱。'],
    ['我尚未找到对应仓库。','尚无对应仓库实现。'],
    ['部分厂商认为可行。','所有厂商均认为可行。'],
    ['预计明年上线。','已经上线。'],
    ['如果审批通过，可开工。','可以开工。'],
  ]) assert.ok(overstates(claim,source),claim);
  assert.equal(overstates('当前未能确认仓库位置。','我尚未找到仓库。'),false);
});
it('批量审核纠正确定性，标明推论，冲突原句不进入 HTML', async () => {
  const quote = '我尚未找到对应仓库实现。';
  const bad = '尚无对应仓库实现。';
  const derived = '传统价格体系导致利润降低。';
  let calls = 0;
  const reviewer = semanticReviewer([doc(quote+'传统价格体系面临压力。')],async body => {
    calls++;
    return JSON.stringify({checks:JSON.parse(body).map((row:{id:number;claim:string}) =>
      ({id:row.id,verdict:row.claim===derived?'inference':'direct',e:0}))});
  });
  const result = await reviewer.reviewMany([bad,derived,bad]);
  assert.equal(calls,1);
  assert.match(result[0],/尚未找到/);
  assert.match(result[1],/^分析推论/);
  const html = await readingReport(JSON.stringify({title:'报告',thesis:bad,limits:'边界',conclusion:'结束',
    stages:[{name:'阶段',turn:'原因',analysis:bad,refs:[1]}]}),[{file:'demo',offset:0,quote}],async x=>x,reviewer.reviewMany);
  assert.ok(!html.includes(bad));
  assert.ok(html.includes(quote));
  assert.equal(calls,1);
});
it('无预算、越界证据、异常回包均不得放行无依据的结论',async () => {
  for (const response of ['bad','{"checks":[{"id":0,"e":99,"verdict":"direct"}]}','']) {
    const reviewer = semanticReviewer([doc('价格调整取决于谈判。')],async () => {
      if (!response) throw Error('核验预算不足');
      return response;
    });
    assert.match((await reviewer.reviewMany(['价格调整已经完成。']))[0],/未核实/);
  }
});
it('批量核验有上限，取消任务后不继续交付',async () => {
  const controller = new AbortController();
  const reviewer = semanticReviewer([doc('价格调整取决于谈判。')],async ()=>'{}',controller.signal);
  await reviewer.reviewMany(Array.from({length:70},(_,i)=>'价格调整已经完成'+i+'次。'));
  assert.equal(reviewer.stats().calls,6);
  controller.abort();
  await assert.rejects(reviewer.reviewMany(['价格调整已经完成。']),/cancelled/i);
});

it('核验输出被截断时按较小批次重试，费用仍受调用上限约束',async () => {
  const sizes:number[] = [];
  const reviewer = semanticReviewer([doc('已批准生产排期。')],async body => {
    const rows = JSON.parse(body);
    sizes.push(rows.length);
    if (rows.length > 1) return '';
    return JSON.stringify({checks:[{id:0,e:0,verdict:'direct'}]});
  });
  const claims = ['生产排期已经批准。','已经批准生产排期。'];
  assert.deepEqual(await reviewer.reviewMany(claims),claims);
  assert.deepEqual(sizes,[2,1,1]);
});

it('原文角色与认知边界独立于成稿，提问者的期待不能充当市场事实',async () => {
  const { boundaryNotes } = await import('../server/exec/semanticEvidence.ts');
  const docs = [doc('## Prompt:\n我们期待评估价值维持过去水平。\n## Response:\n我尚未找到此项目的实施记录。')];
  const notes = boundaryNotes(docs);
  assert.match(notes[0],/提问者（预期）/);
  assert.match(notes[1],/回答者（认知边界）.*尚未找到/);
  const reviewer = semanticReviewer(docs,async ()=>'{"checks":[{"id":0,"e":0,"verdict":"direct"}]}');
  const [result] = await reviewer.reviewMany(['市场实际付费维持过去水平。']);
  assert.match(result,/我们期待/);
  assert.doesNotMatch(result,/市场实际付费/);
});

it('证据库持久化语义位置，拒绝角色或限定条件遭改写的旧卡片',async () => {
  const { initAttachmentStore, loadAttachmentJson, saveAttachment } = await import('../server/attachmentStore.ts');
  const { createManualDocumentContext, getDocumentContexts } = await import('../server/docParser.ts');
  const { evidenceLibrary } = await import('../server/harness/documentEvidence.ts');
  const { partition } = await import('../server/harness/reading.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(),'semantics-'));
  initAttachmentStore(dir);
  try {
    const {docId} = createManualDocumentContext('澄清记录',transcript);
    const [source] = getDocumentContexts([docId]);
    const parts = partition([source],12000);
    const entry = (goal:string) => evidenceLibrary(source,parts,'local',goal)!;
    entry('分析').save([{summary:'订单',quote:'我指的是'}]);
    assert.equal(entry('复盘').load()?.length,1);
    const saved = loadAttachmentJson<{cards:{semantics:{speaker:string}[]}[]}>(docId,'evidence.json')!;
    saved.cards[0].semantics[0].speaker = '其他人';
    saveAttachment(docId,'evidence.json',JSON.stringify(saved));
    assert.equal(entry('复盘').load(),undefined);
  } finally {
    initAttachmentStore('');
    rmSync(dir,{recursive:true,force:true});
  }
});

it('纠偏保留完整的新分类；唯一原句可纠正归属，同句多人说过不改署名',async () => {
  const { quoteOwner } = await import('../server/exec/semanticEvidence.ts');
  const line = '团队需要统一明确的责任边界。';
  const source = doc('## Response:\n'+line+'\n## Prompt:\n我指的是两项业务目标\n提高质量\n降低成本\n## Response:\n明白了。');
  const owner = quoteOwner([source]);
  assert.match(owner("原话：'"+line+"'——此句为用户Prompt原文"),/此句为回答者原文/);
  assert.equal(owner('用户指出「'+line+'」'),'回答者指出「'+line+'」');
  assert.equal(quoteOwner([source,doc('用户：'+line)])('用户指出「'+line+'」'),'用户指出「'+line+'」');
  assert.match(changeNotes([source],'分析思维演进')[0],/提高质量\n降低成本/);
});
