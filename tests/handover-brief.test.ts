// 交接纪要固定版式（#485 R22）：事实段由代码按提问排版，模型只写建议；认不全提问时退回完整正文。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import JSZip from 'jszip';
import { operationsBrief } from '../server/operationsBrief.ts';
import { getStoredArtifact } from '../server/artifacts.ts';
import type { StreamEvent } from '../src/shared/types.ts';

const tail = '面向制造运营现场负责人，生成可下载的DOCX格式文件。只依据已给事实，建议与事实分开。';
const order = '本次要求先交代背景，再写决定。';
const facts = '端子拉力复测未完成，暂缓放行。王宁周三复测，合格且质量主管签字后方可放行。';
const prompt = '写线束试制交接纪要。' + order + facts + tail;
const plan = (p: string, format = 'docx') => operationsBrief({ prompt: p, docs: [] }, format);
const sections = (p: string, suggestions: unknown = ['留存复测记录']) =>
  JSON.parse(plan(p)!.render({ suggestions }, '交接纪要').sectionsJson!);

test('背景、决定、责任人和条件只来自提问，建议统一标明', () => {
  assert.match(plan(prompt)!.declaration.adviceIntro, /交接纪要/);
  const [background, decision, duty, pending, advice] = sections(prompt, ['留存复测记录', '建议核对设备', '- 2. 跟踪复测']);
  assert.deepEqual(background.paragraphs, ['端子拉力复测未完成，放行条件尚未满足。']);
  assert.deepEqual(decision.bullets, ['暂缓放行。', '王宁周三进行端子拉力复测。', '复测合格且质量主管签字后，方可放行。各项条件须同时满足。']);
  assert.deepEqual(duty.table.rows, [['端子拉力复测', '王宁', '周三']]);
  assert.deepEqual(pending.bullets, ['放行的执行人未指定，待确认。']);
  assert.match(advice.heading, /不属于决定/);
  assert.deepEqual(advice.bullets, ['建议留存复测记录', '建议核对设备', '建议跟踪复测']);
});

test('换对象、日期和动作仍按提问重排，多项未完成时不混配', () => {
  const p = '整理电机试产交接记录。' + order + '绝缘测试尚未完成，噪声测试未通过，暂缓入库。由李明明天进行绝缘测试，通过并经质量经理批准后才能入库。' + tail;
  const [background, decision, duty] = sections(p);
  assert.match(background.paragraphs[0], /绝缘测试尚未完成，噪声测试未通过/);
  assert.deepEqual(decision.bullets, ['暂缓入库。', '李明明天进行绝缘测试。', '测试通过并经质量经理批准后，方可入库。各项条件须同时满足。']);
  assert.deepEqual(duty.table.rows, [['绝缘测试', '李明', '明天']]);
});

test('有认不出的事实、版式要求、资料或不成对的条件时，仍用完整正文', () => {
  for (const p of [
    prompt.replace(order, ''), prompt.replace(order, '先写决定，再写背景。'), prompt.replace('只依据已给事实，', ''),
    prompt + '附责任表格。', prompt + '首轮检验10件全部合格。', prompt + '明确授权制造运营现场负责人执行放行。', prompt + '语气正式一些。',
    prompt.replace('暂缓放行', '暂缓入库'), prompt.replace('暂缓放行。', ''), prompt.replace('写线束试制交接纪要', '写线束试制说明'),
  ]) assert.ok(!plan(p)?.declaration.adviceIntro, p);
  assert.equal(operationsBrief({ prompt, docs: [], external: true }, 'docx'), undefined);
  assert.ok(!plan(prompt, 'pptx')?.declaration.adviceIntro);
});

test('自动补的“建议”不能掩护无依据的状态或授权', () => {
  for (const s of ['试制阶段已完成', '进入放行评审阶段', '本批次已放行'])
    assert.throws(() => sections(prompt, ['留存记录', s]), /文件事实核对未通过/, s);
});

test('没有建议时报错，不出空栏目', () => {
  for (const s of [undefined, [], [' '], [1]]) assert.throws(() => plan(prompt)!.render({ suggestions: s }, '纪要'), /suggestions/);
});

test('普通会话只向模型索要建议，首次调用即登记完整 Word，首次退回仍只改建议，再次退回才开放完整正文', async () => {
  const { runHarnessSession } = await import('../server/harness.ts');
  const calls: any[] = [];
  // 首稿在建议里写入无依据的状态，应被退回；第二稿正常
  const bad = ['试制阶段已完成，进入放行评审阶段'];
  const drafts = [bad, bad, ['留存复测原始记录']];
  let first = 0;
  const endpoint = createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const suggestions = drafts[first + calls.push(JSON.parse(body)) - 1];
      const message = !suggestions ? { content: '已生成' } : { content: '', tool_calls: [{ id: 'c' + calls.length, type: 'function', function: {
        name: 'create_artifact', arguments: JSON.stringify({ format: 'docx', title: '线束试制交接纪要', brief: { suggestions } }) } }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  try {
    const addr = endpoint.address();
    assert.ok(addr && typeof addr !== 'string');
    const model = { provider: 'local' as const, modelId: 'fixture', baseUrl: 'http://127.0.0.1:' + addr.port + '/v1' };
    for (first of [2, 1, 0]) {
      calls.length = 0;
      const events: StreamEvent[] = [];
      await runHarnessSession({ prompt, history: [], enterpriseAssets: 'none',
        settings: { lightweight: model, escalation: model, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
        emit: ev => events.push(ev) });
      const tools = calls.map(c => c.tools.find((t: any) => t.function.name === 'create_artifact').function.parameters);
      assert.deepEqual(Object.keys(tools[0].properties).sort(), ['brief', 'fileName', 'format', 'title']);
      assert.deepEqual(Object.keys(tools[0].properties.brief.properties), ['suggestions']);
      const artifacts = events.filter(e => e.type === 'artifact');
      assert.equal(artifacts.length, 1, JSON.stringify(events.filter(e => e.type === 'tool_result')));
      assert.equal(calls.length, 3 - first, '无警告时交付即结束');
      // 第二次仍只要建议；第三次同时提供完整正文
      if (first < 2) assert.deepEqual(Object.keys(tools[1].properties).sort(), ['brief', 'fileName', 'format', 'title']);
      if (!first) assert.ok(tools[2].properties.sectionsJson && tools[2].properties.brief);
      const zip = await JSZip.loadAsync(getStoredArtifact((artifacts[0] as any).artifact.artifactId)!.buffer);
      const text = (await zip.file('word/document.xml')!.async('text')).replace(/<[^>]+>/g, '');
      assert.match(text, /背景.*复测未完成.*决定.*暂缓放行.*王宁周三.*复测合格且质量主管签字后，方可放行.*待确认.*建议留存复测原始记录/s);
      assert.doesNotMatch(text, /已完成|评审阶段/);
    }
  } finally {
    endpoint.closeAllConnections();
    endpoint.close();
  }
});

test('R24 排版要求不作为交接行动', () => {
  assert.throws(() => sections(prompt, ['按原文顺序保留「先背景、后决定」结构，避免读者跳读']), /现场行动/);
  assert.doesNotThrow(() => sections(prompt, ['先核对复测背景，再决定是否增加复测频次']));
});
