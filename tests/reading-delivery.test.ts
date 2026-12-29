import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ingestDocumentBuffer } from '../server/docParser.ts';
import { runHarnessSession } from '../server/harness.ts';
import { getStoredArtifact } from '../server/artifacts.ts';
import { documentOutputs } from '../server/exec/documentPlan.ts';
import { tokenPolicy } from '../src/shared/tokenPolicy.ts';
import { buildRunInfo, sanitizeRunInfo } from '../src/shared/runmode.ts';
import type { StreamEvent } from '../src/shared/types.ts';

const prompt = '仔细读一下这个长文，分析其中的核心观点以及思维演进逻辑，用图文并茂方式给我html';

it('对照默认弹性，严格设置随实验保存，安全上限不得小于目标', () => {
  assert.deepEqual(tokenPolicy(undefined), {mode:'elastic', target:80000, cap:240000});
  const policy = tokenPolicy({mode:'strict',target:80000,cap:60000});
  assert.equal(policy.cap,80000);
  const run = buildRunInfo({serial:false,shareToolResults:false,tokenPolicy:policy});
  assert.deepEqual(sanitizeRunInfo(run)?.tokenPolicy,policy);
  assert.deepEqual(documentOutputs(prompt), ['html']);
  assert.deepEqual(documentOutputs('不要给我html'), []);
});

it('严格 80K，9 批已用 63K，最终请求保留所有证据并交付真实 HTML 文件', async () => {
  const labels = Array.from({ length:9 }, (_,i) => '证据标记'+i);
  const doc = await ingestDocumentBuffer(Buffer.from(labels.map((s,i)=>s.padEnd(i===8?2000:12000,'甲')).join('')), 'reading.md');
  let summaries = 0, reads = 0, final = '';
  const server = createServer((req,res) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const reading = body.includes('审阅整批原文');
      let content = '完成';
      if (reading) {
        content = JSON.stringify({summary:'观点'.repeat(490), quote:labels[reads++]});
      } else if (body.includes('直接输出完整的独立 HTML')) {
        final = body;
        content = JSON.stringify({title:'观点演进',thesis:'要点',stages:[{name:'转折',turn:'原因',analysis:'内容',refs:labels.slice(0, ++summaries === 1 ? 8 : 9).map((_,i)=>i+1)}],limits:'条件',conclusion:'启示'});
      }
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}], usage:{prompt_tokens:reading?6000:20,completion_tokens:reading?1000:10,total_tokens:reading?7000:30}}));
    });
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr==='object');
    const ep = {provider:'local' as const,modelId:'test',baseUrl:'http://127.0.0.1:'+addr.port+'/v1',contextWindow:32000};
    const events: StreamEvent[] = [];
    await runHarnessSession({prompt,history:[],docIds:[doc.docId],tokenLimit:80000,
      settings:{lightweight:ep,escalation:ep,maxSteps:4,sqlErrorThreshold:2,autoEscalate:false}, emit:e=>events.push(e)});
    assert.equal(reads,9);
    assert.equal(summaries,2);
    assert.match(final,/缺少第 9 批/);
    assert.equal(events.filter(e=>e.type==='step_done' && e.usage?.totalTokens===30).length,2);
    assert.doesNotMatch(final,/按相关性提取|正文未载入/);
    for (const label of labels) assert.ok(final.includes(label),label);
    const artifact = events.find(e=>e.type==='artifact');
    assert.ok(artifact && artifact.artifact.format==='html');
    assert.match(getStoredArtifact(artifact.artifact.artifactId)!.buffer.toString(),/观点演进/);
  } finally { server.closeAllConnections(); server.close(); }
});

it('checks report claims before rendering, protects quotes and rejects incomplete references', async () => {
  const { readingReport } = await import('../server/harness/readingReport.ts');
  const sources = [1, 2].map(offset => ({ file: 'a.md', offset, quote: '<script>原文</script>' }));
  const row = { name: '阶段', turn: '转向', analysis: '观点', refs: [1] };
  const raw = () => JSON.stringify({ title: '标题', thesis: '问题', limits: '边界', conclusion: '结论', stages: [row] });
  const seen: string[] = [];
  const check = async (text: string) => { seen.push(text); return text === '观点' ? '<核对>' : text; };
  await assert.rejects(readingReport(raw(), sources, check), /未引用全部/);
  row.refs.push(3);
  await assert.rejects(readingReport(raw(), sources, check), /原文范围/);
  row.refs[1] = 2;
  const html = await readingReport(raw(), sources, check);
  assert.deepEqual(seen, ['问题', '边界', '结论', '转向', '观点']);
  assert.match(html, /<small>01<\/small>阶段/);
  assert.match(html, /&lt;核对&gt;/);
  assert.doesNotMatch(html, /<script>/);
});
