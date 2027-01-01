import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { pptxToolInput } from '../server/pptxRequest.ts';
import { parseInlineSvgsArg } from '../server/svgSanitize.ts';
import { createArtifactFile, getStoredArtifact } from '../server/artifacts.ts';
import { checkArtifactFacts } from '../server/exec/artifactFacts.ts';
import { checkChartScale } from '../server/exec/chartScale.ts';
import { runCreateArtifactCall } from '../server/harness/contentTools.ts';
import type { GatewayTurnMessage } from '../server/gateway.ts';
import type { StreamEvent } from '../src/shared/types.ts';

const delivery = '写交付月报。计划交付200单，按期180单，其余延期。客户按期率要求至少95%。';
const loss = '制作停机损失简报。A线换型25分钟、待料15分钟、设备故障60分钟。B线未上报。';
const shift = '做班前会简报。计划1000件，当前完成800件，其中合格760件，待判40件，班次尚未结束。';
const handover = '端子拉力复测未完成，暂缓放行。王宁周三复测，合格且质量主管签字后方可放行。';
const check = (prompt: string, text: string) => checkArtifactFacts({ prompt, docs: [] }, text, false);

test('目标和实际值不能互相作证，换数字仍按当前任务重算', () => {
  assert.throws(() => check(delivery, '按期率95%，达标。'), /90%/);
  assert.throws(() => check(delivery, '按期率90%，达标。'), /未达标/);
  assert.throws(() => check(delivery, '低于目标4个百分点。'), /5个百分点/);
  assert.throws(() => check(delivery, '延期10单。'), /20单/);
  assert.deepEqual(check(delivery, '目标按期率95%，实际按期率90%，未达标。延期20单，低于目标5个百分点。'), []);
  assert.throws(() => check('计划300台，完成200台。', '完成率66.6%'), /66.7%/);
  assert.deepEqual(check('计划300台，完成200台。', '完成率66.67%'), []);
  for (const prompt of ['计划0件，完成3件','计划100单，完成20件','计划40件，完成10件。计划50件，完成30件。'])
    assert.deepEqual(check(prompt, '完成率60%'), []);
});

test('没有证据的数字和可能漏掉的条件提示核对，不自动重写', () => {
  assert.match(check(delivery, '受供应商影响，涉及35单。').join(), /35/);
  assert.match(check(handover, '端子拉力复测未完成。合格后方可放行。').join(), /质量主管签字/);
  assert.match(check(shift, '完成率80%，合格率95%。').join(), /待判40件/);
  assert.deepEqual(checkArtifactFacts({ prompt: delivery, docs: [], external: true }, '按期率99%', false), []);
});

for (const format of ['markdown','html','docx','pptx'] as const) {
  test(format + ' 按实际文件内容校验，报错后可用同一工具重试', async () => {
    const prompt = format === 'html' ? loss : format === 'pptx' ? shift : delivery;
    const make = (bad: boolean) => {
      const body = format === 'html'
        ? '<style>.x{width:30%}</style><p>A线停机100分钟，B线未上报。</p><svg><text>设备故障占' + (bad ? '50' : '60') + '%</text></svg>'
        : format === 'pptx' ? '完成率80%，合格率' + (bad ? '76' : '95') + '%。待判40件，班次尚未结束。'
        : '按期率' + (bad ? '95' : '90') + '%，未达标。';
      return createArtifactFile({ title: '班报', format, factSource: { prompt, docs: [] },
        content: ['html','markdown'].includes(format) ? body : '无错误的备用正文',
        sectionsJson: JSON.stringify([{ heading: '进度', paragraphs: [body] }]),
        slidesJson: { slides: [{ title: '进度', bullets: [body] }] } });
    };
    await assert.rejects(make(true), /文件事实核对未通过/);
    const file = await make(false);
    assert.deepEqual(file.warnings ?? [], []);
    const { buffer } = getStoredArtifact(file.artifactId)!;
    if (format === 'docx' || format === 'pptx') {
      const zip = await JSZip.loadAsync(buffer);
      const xml = await Promise.all(zip.file(/^(word\/document|ppt\/slides\/slide\d+)\.xml$/).map(f => f.async('text')));
      assert.match(xml.join('').replace(/<[^>]*>/g, ''), format === 'pptx' ? /合格率95%/ : /按期率90%/);
    } else assert.match(buffer.toString(), format === 'html' ? /占60%/ : /按期率90%/);
  });
}

test('普通会话拦下错误文件，不发下载卡片或保存问题草稿，返回计算结果供原流程重试', async () => {
  const events: StreamEvent[] = [], conversation: GatewayTurnMessage[] = [], drafts: string[] = [];
  const run = (content: string) => runCreateArtifactCall({
    stepCount: 1, conversation, emit: e => events.push(e), call: { id: '1', name: 'create_artifact', args: { format: 'md', content } },
    params: { saveDraft: text => drafts.push(text) }, output: 'markdown', outputs: ['markdown'], pptxRequest: undefined,
    factSource: { prompt: delivery, docs: [] },
  });
  assert.equal((await run('按期率95%')).emittedArtifact, false);
  assert.match(JSON.stringify(conversation[0].toolResult), /90%/);
  assert.equal(events.some(e => e.type === 'artifact'), false);
  assert.deepEqual(drafts, []);
  assert.ok((await run('按期率90%，未达标。')).emittedArtifact);
  assert.equal(drafts.length, 1);
});

test('放行前置条件不等于批准，缺报也不能按零解释', async () => {
  const source = { prompt: handover, docs: [] };
  const word = (text: string) => createArtifactFile({ format: 'docx', title: '线束交接', factSource: source,
    sectionsJson: JSON.stringify([{ paragraphs: [text] }]) });
  await assert.rejects(word('端子拉力复测未完成，已放行。'), /暂缓放行/);
  const incomplete = await word('端子拉力复测未完成，暂缓放行。合格后可放行。');
  assert.match(incomplete.warnings?.join() ?? '', /质量主管签字/);
  assert.equal((await word(handover)).warnings, undefined);
  assert.match(check(loss, 'A线停机100分钟。B线停机0分钟。').join(), /未上报/);
});

test('范围不清时不硬算，明确的同一组时长按精度复核', () => {
  assert.throws(() => check(loss, 'A线合计90分钟'), /100分钟/);
  assert.throws(() => check(loss, 'A线换型20分钟'), /25分钟/);
  assert.doesNotThrow(() => check('停机情况。A线换型25分钟、B线故障15分钟。', 'A线停机25分钟。'));
  assert.doesNotThrow(() => check('停机情况。换型10分钟、待料20分钟、合计30分钟。', '停机30分钟。'));
  assert.deepEqual(check('生产停机。换型0.1分钟、待料0.2分钟。', '合计0.3分钟。'), []);
});

test('附件的数量和引文沿用资料校验，HTML 样式、脚本不算正文，资料口径优先', () => {
  const fullText = '第二班按期率为98%。';
  const doc = { docId: 'd', fileName: '交付.txt', fileType: 'txt' as const, uploadedAt: '',
    fullText, excerpt: fullText, sizeBytes: fullText.length, charCount: fullText.length };
  const source = { prompt: delivery, docs: [doc] };
  assert.deepEqual(checkArtifactFacts(source, '<style>.c{width:42%}</style><script>let x=123</script><p>按期率98%</p>', true), []);
  assert.match(checkArtifactFacts(source, '分为五层\n- 甲\n- 乙\n\n按期率87%', false).join(), /实际列了 2 项.*87%/);
});

test('离线回放真实模型的三份交付月报，保留正确稿，拦截两份误判达标的稿件', () => {
  const rows = readFileSync(new URL('../docs/evidence/writing-qwen3.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line)).filter(row => row.query.includes('按期率'));
  assert.equal(rows.length, 3);
  for (const row of rows) {
    if (row.limit === 0) assert.deepEqual(check(row.query, row.output), []);
    else assert.throws(() => check(row.query, row.output), /尚未达标/);
  }
  assert.deepEqual(check('A线计划300件，B线完成100件。', 'B线完成率50%。'), []);
});

test('Native 普通会话通过原工具反馈纠错，最终只交付修订后的文件', async () => {
  const { createServer } = await import('node:http');
  const { runHarnessSession } = await import('../server/harness.ts');
  const events: StreamEvent[] = [];
  const calls: string[] = [];
  const endpoint = createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      calls.push(body);
      const args = { format: 'markdown', title: '交付', ...(calls.length === 1
        ? { brief: { lead: '按期率95%，达标。', action: '建议复核' } }
        : { content: '按期率90%，未达标。' }) };
      const message = calls.length > 2 ? { content: '文件已生成' } : { content: '', tool_calls: [{
        id: 'attempt_' + calls.length, type: 'function', function: { name: 'create_artifact', arguments: JSON.stringify(args) },
      }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  try {
    const address = endpoint.address();
    assert.ok(address && typeof address !== 'string');
    const model = { provider: 'local' as const, modelId: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port + '/v1' };
    await runHarnessSession({ prompt: delivery + '生成可下载的 Markdown 文件。', history: [], enterpriseAssets: 'none',
      settings: { lightweight: model, escalation: model, maxSteps: 5, sqlErrorThreshold: 2, autoEscalate: false },
      emit: ev => events.push(ev) });
    assert.match(calls[1], /按期率应为90%/);
    const schema = (body: string) => JSON.parse(body).tools.find((t: any) => t.function.name === 'create_artifact').function.parameters;
    assert.equal(schema(calls[0]).properties.content, undefined);
    assert.ok(schema(calls[1]).properties.content);
    const files = events.filter(e => e.type === 'artifact');
    assert.equal(files.length, 1);
    assert.equal(files[0].artifact.previewContent, '按期率90%，未达标。');
  } finally {
    endpoint.closeAllConnections();
    endpoint.close();
  }
});

// #451 证据提交 d55e74be：13 份原始工具参数、两份原始 PPTX 及验收题，离线回放。
const evidence = await JSZip.loadAsync(readFileSync(new URL('./fixtures/451.zip', import.meta.url)));
const tasks = JSON.parse(await evidence.file('tasks.json')!.async('text'));
// 多一句固定版式认不出的内容，仍由模型写判断和限制（固定版式见 shift-brief.test.ts）
const openShift = tasks.pptx + '现场已整理。';
const openLoss = tasks.html + '现场已整理。';
for (const draft of evidence.file(/^(on|off)-.*\.json$/)) {
  test('#451 不误退 ' + draft.name, async () => {
    const args = JSON.parse(await draft.async('text'));
    const prompt = tasks[args.format];
    assert.ok(prompt);
    const file = await createArtifactFile({ ...args, factSource: { prompt, docs: [] },
      svgs: parseInlineSvgsArg(args.svgs), slidesJson: pptxToolInput(args) });
    assert.ok(file.artifactId);
  });
}

for (const [arm, reason] of [['开', /分母/], ['关', /95%/]] as const) {
  test('#451 画像' + arm + '，回读原件第 3 页的合格率卡片，经生成入口阻断', async () => {
    const zip = await JSZip.loadAsync(await evidence.file('PPTX-画像' + arm + '.pptx')!.async('nodebuffer'));
    const xml = await zip.file('ppt/slides/slide3.xml')!.async('text');
    const shapes = [...xml.matchAll(/<p:sp>.*?<\/p:sp>/gs)].map(m => m[0].replace(/<[^>]*>/g, '').trim()).filter(Boolean);
    const i = shapes.findIndex(s => s.startsWith(arm === '开' ? '合格率（按完成量）' : '合格率（最坏情形）'));
    assert.ok(i > 0);
    const [label, value, detail] = shapes.slice(i, i + 3);
    const make = (v: string, d: string) => createArtifactFile({ format: 'pptx', title: '班前会', factSource: { prompt: tasks.pptx, docs: [] },
      slidesJson: { slides: [{ title: shapes[0], layout: 'stats', items: [{ label, value: v, detail: d }] }] } });
    await assert.rejects(make(value, detail), reason);
    await make('95%', detail.replace('不计入分母', '计入分母'));
  });
}

test('不同数量和单位按当前批次重算，分母与说明不跨行，不推断其他批次', () => {
  const batch = 'A线计划90台，完成60台，其中合格45台，待判15台。';
  assert.throws(() => check(batch, '合格率（最坏情形）为65%'), /75%/);
  assert.throws(() => check(batch, '合格率上限90%'), /100%/);
  assert.throws(() => check(batch, '合格率70%'), /75%～100%/);
  assert.doesNotThrow(() => check(batch, '若待判全部合格，合格率100%'));
  assert.throws(() => check(batch, '合格率75%，45/60，待判不计入分母'), /已含待判15台/);
  for (const text of ['合格率下限75%，合格率上限100%', '合格率（已判）100%，45/45，待判不计入分母',
    '合格率75%，45/60\n其他算法：待判不计入分母', 'B线合格率下限60%', '未完成30台，不合格率0%'])
    assert.doesNotThrow(() => check(batch, text));
  for (const input of ['待判12台', '待判15件', 'B线待判15台', '待判15台，待判20台'])
    assert.doesNotThrow(() => check(batch.replace('待判15台', input), '合格率下限50%'));
  assert.throws(() => check(handover, '本批次已放行。'), /暂缓放行/);
  assert.doesNotThrow(() => check(handover, '本批次暂缓放行，避免与已放行物料混放。'));
  assert.throws(() => check(delivery, '按期率90%\n达标\n'), /尚未达标/);
});

test('#451 Native 现场短稿从工具声明到下载原件保留判断、限制和行动', async () => {
  const { createServer } = await import('node:http');
  const { runHarnessSession } = await import('../server/harness.ts');
  const cases = [
    { format: 'markdown', prompt: delivery + '生成 MD 文件。', lead: '12 月交付按期率90%，未达标', action: '建议逐单核对延期原因', expected: /90%.*95%.*未达标/ },
    { format: 'html', prompt: tasks.html.replace('只依据已给事实，', ''), lead: '今日A线停机100分钟', action: '建议补报B线记录', expected: /今日A线停机/ },
    { format: 'html', prompt: openLoss, lead: '设备故障占 A 线停机时间的 60%', action: '建议补报 <B> 线记录', expected: /B线未上报.*设备故障.*60 分钟.*&lt;B&gt;.*<details>/s },
    { format: 'docx', prompt: tasks.docx.replace('本次要求先交代背景，再写决定。', ''), lead: '端子拉力复测未完成', limit: '暂缓放行', action: '王宁周三复测', expected: /复测未完成.*暂缓放行.*合格且质量主管签字后方可放行.*王宁/s },
    { format: 'pptx', prompt: openShift, lead: '剩余计划量 200 件', action: '建议明确判定时间，先集中判定待判品，根据结果核对合格数量，再由现场决定是否调整投产节奏', expected: /80%.*班次尚未结束.*已确认合格.*760 件.*待判.*40 件.*200 件.*判定时间.*投产节奏/s },
  ];
  let current = cases[0];
  const calls: string[] = [];
  const endpoint = createServer((req, res) => {
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const { format, lead, limit, action } = current;
      calls.push(body);
      const message = calls.length > 1 ? { content: '已生成' } : { content: '', tool_calls: [{
        id: 'brief', type: 'function', function: { name: 'create_artifact',
          arguments: JSON.stringify({ format, title: '现场简报', brief: { lead, limit, action } }) },
      }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  try {
    const addr = endpoint.address();
    assert.ok(addr && typeof addr !== 'string');
    const model = { provider: 'local' as const, modelId: 'fixture', baseUrl: 'http://127.0.0.1:' + addr.port + '/v1' };
    for (current of cases) {
      calls.length = 0;
      const events: StreamEvent[] = [];
      await runHarnessSession({ prompt: current.prompt, history: [], enterpriseAssets: 'none',
        settings: { lightweight: model, escalation: model, maxSteps: 3, sqlErrorThreshold: 2, autoEscalate: false },
        emit: ev => events.push(ev) });
      assert.ok(calls[0].includes('"brief":{'), current.format);
      const tool = JSON.parse(calls[0]).tools.find((t: any) => t.function.name === 'create_artifact').function;
      assert.equal(tool.parameters.required.includes('brief'), current.format !== 'docx', current.format);
      if (current.format === 'pptx') {
        assert.doesNotMatch(calls[0], /直接传 deck|deck 直接用对象/);
        assert.match(tool.description, /95%.*76%/);
      }
      const artifact = events.find(e => e.type === 'artifact')?.artifact;
      assert.ok(artifact, JSON.stringify(events.filter(e => e.type === 'tool_result')));
      assert.equal(events.filter(e => e.type === 'artifact').length, 1);
      if (current.format === 'markdown') assert.doesNotMatch(getStoredArtifact(artifact.artifactId)!.buffer.toString(), /12\s*月/);
      if (current.lead.includes('今日')) {
        assert.match(artifact.warnings?.join() ?? '', /时段/);
        assert.equal(calls.length, 2);
      } else if (!artifact.warnings?.length) assert.equal(calls.length, 1, current.format);
      const { buffer } = getStoredArtifact(artifact.artifactId)!;
      let body = buffer.toString();
      if (current.format.endsWith('x')) {
        const zip = await JSZip.loadAsync(buffer);
        body = await zip.file(current.format === 'docx' ? 'word/document.xml' : 'ppt/slides/slide1.xml')!.async('text');
        if (current.format === 'pptx') {
          assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 1);
          // 可编辑的构成条以计划量为分母，待判不在已完成外重复累加。
          const widths = [...body.matchAll(/<a:ext cx="(\d+)" cy="356616"/g)].map(m => Number(m[1]));
          const total = widths.reduce((sum, width) => sum + width, 0);
          assert.deepEqual(widths.map(w => Math.round(w * 100 / total)), [76, 4, 20]);
        }
        body = body.replace(/<[^>]+>/g, '');
      }
      assert.match(body, current.expected);
      if (current.format === 'pptx') assert.match(body, /已完成中确认合格占比 95%，合格占计划 76%/);
      if (current.format === 'html') assert.doesNotMatch(body, /<table|<script/);
    }
  } finally {
    endpoint.closeAllConnections();
    endpoint.close();
  }
});

test('用户指定图、表、明细、品牌或页数及使用外部资料时保留完整交付', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const source = { prompt: shift, docs: [] };
  for (const instruction of ['明细不要折叠', '附表格', '绘制饼图', '不要图示', '不要图表'])
    assert.equal(operationsBrief({ ...source, prompt: shift + instruction }, 'pptx'), undefined, instruction);
  for (const instruction of ['先写原因，再写进度', '另有40台设备', '请按指定顺序', '补充3个建议'])
    assert.ok(!operationsBrief({ ...source, prompt: shift + instruction }, 'pptx')?.declaration.compact, instruction);
  assert.equal(operationsBrief({ ...source, external: true }, 'pptx'), undefined);
  assert.equal(operationsBrief(source, 'pptx', { branded: false, count: 3, sourcePages: [], docs: [], evidence: [] }), undefined);
  assert.equal(operationsBrief(source, 'pptx', { branded: true, sourcePages: [], docs: [], evidence: [] }), undefined);
  assert.equal(operationsBrief({ ...source, prompt: shift.replace('40件', '30件') }, 'pptx'), undefined);
});

// #451 issue-451-evidence-p2 @2011366。保留原始 MD、Office 文件、HTML 和四组退回稿及配图。
const replay = await JSZip.loadAsync(readFileSync(new URL('./fixtures/451-p2.zip', import.meta.url)));
for (const file of replay.file(/\.md$/)) {
  test('#451 P2 月报原件 ' + file.name, async () => {
    const body = await file.async('text');
    assert.doesNotThrow(() => check(delivery, body));
    assert.match(body, /90(?:\.0+)?%/);
  });
}

for (const file of replay.file(/\.html$/)) {
  test('#451 P2 分项与总量 ' + file.name, async () => {
    const svg = replay.file(file.name.replace('.html', '-svg.svg'));
    const body = (await file.async('text')) + (svg ? await svg.async('text') : '');
    assert.doesNotThrow(() => checkArtifactFacts({ prompt: tasks.html, docs: [] }, body, true));
  });
}

for (const file of replay.file(/\.docx$/)) {
  test('#451 P2 回放 Word 正文 ' + file.name, async () => {
    const zip = await JSZip.loadAsync(await file.async('nodebuffer'));
    const xml = await zip.file('word/document.xml')!.async('text');
    const [title, stamp, ...paragraphs] = [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)]
      .map(m => m[0].replace(/<[^>]*>/g, ''));
    assert.match(stamp, /^生成时间/);
    const make = createArtifactFile({ format: 'docx', title, content: paragraphs.join('\n'),
      factSource: { prompt: tasks.docx, docs: [] } });
    if (/^DOCX-(off-r1|on-r[23])\.docx$/.test(file.name)) await assert.rejects(make, /正文/);
    else {
      // 其余六份有正文，但都添加了来源未给的放行阶段。独立验证正文可渲染。
      assert.match(paragraphs.join(''), /进入放行/);
      await assert.rejects(make, /没有依据断言.*进入放行/);
      assert.ok((await createArtifactFile({ format: 'docx', title, content: paragraphs.join('\n') })).artifactId);
    }
  });
}

for (const file of replay.file(/\.pptx$/)) {
  test('#451 P2 逐页核对 ' + file.name, async () => {
    const zip = await JSZip.loadAsync(await file.async('nodebuffer'));
    const pages = await Promise.all(zip.file(/^ppt\/slides\/slide\d+\.xml$/).map(async slide =>
      [...(await slide.async('text')).matchAll(/<p:sp>.*?<\/p:sp>/gs)]
        .map(m => m[0].replace(/<[^>]*>/g, '')).join('\n')));
    const run = () => check(tasks.pptx, pages.join('\n'));
    if (file.name.includes('off-r3')) assert.match(run().join(), /入库/);
    else if (file.name.includes('off-r1')) assert.doesNotThrow(run);
    else assert.throws(run, /合格率/);
    // 数字错误修订后仍须提示核对独立的业务判断。
    if (file.name.includes('on-r2')) assert.match(check(tasks.pptx, pages[1]).join(), /互斥/);
    if (file.name.includes('on-r3')) assert.match(check(tasks.pptx, pages[4].split('最差情形')[0]).join(), /进度风险低/);
  });
}

test('分项按来源名称匹配，保留总量校验，不把未知分项或另一产线当成合计', () => {
  const source = '停机情况。A线检修12分钟、计划检修18分钟。';
  assert.doesNotThrow(() => check(source, '计划检修停机18分钟。检修停机12分钟。B线检修停机2分钟。局部停机3分钟。'));
  assert.throws(() => check(source, 'A线计划检修停机12分钟'), /18分钟/);
  assert.throws(() => check(source, 'A线停机合计12分钟'), /30分钟/);
  assert.throws(() => check(source, 'A线停机18分钟'), /30分钟/);
});

test('同一来源跨页复核，明确不同范围的预测、计划占比和别线公式不套用当前完成量', async () => {
  const make = (claim: string) => createArtifactFile({ format: 'pptx', title: '进度',
    factSource: { prompt: 'A线计划90台，完成60台，其中合格45台，待判15台。', docs: [] },
    slidesJson: { slides: [{ title: '当前', bullets: ['已完成中合格率75%'] }, { title: '判断', bullets: [claim] }] } });
  await assert.rejects(make('合格率从75%降至50%'), /75%/);
  await assert.rejects(make('合格率（45÷90）'), /分母/);
  await make('占计划50%（45/90）。B线合格率50%（45/90）。预计班末合格率降至50%。');
});

test('DOCX 按渲染分支检查，无正文不能用备用文字蒙混，短句与数据表均可交付', async () => {
  const make = (section: object) => createArtifactFile({ format: 'docx', title: '交接',
    content: '备用正文', sectionsJson: JSON.stringify([section]) });
  await assert.rejects(make({ heading: '交接', paragraphs: [' ', '交接'] }), /正文/);
  await assert.rejects(make({ table: { headers: ['余量'], rows: [['', '不可见']] } }), /正文/);
  await make({ bullets: ['暂缓放行'] });
  await make({ table: { headers: ['余量'], rows: [['0']] } });
});

test('情景省略只在同项恢复，计划分母与已判分母独立', () => {
  const batch = 'A线计划90台，完成60台，其中合格45台，待判15台。';
  const pair = '若全部合格：合格率100%；若全部不合格：50%';
  assert.throws(() => check(batch, 'A线' + pair), /75%/);
  assert.doesNotThrow(() => check(batch, 'B线' + pair));
  assert.doesNotThrow(() => check(batch, pair.replace('；', '\n')));
  assert.doesNotThrow(() => check(batch, '已判合格率100%（45/45）。合格率75%，占计划50%（45/90）。'));
  assert.doesNotThrow(() => check(batch, '合格率75%（45/60）\n计划占比50%（45/90）'));
});

test('普通会话空 Word 不登记、不发卡片，原工具可补正文重试', async () => {
  const events: StreamEvent[] = [], conversation: GatewayTurnMessage[] = [];
  const title = '线束试制交接纪要';
  const run = (content: string) => runCreateArtifactCall({
    stepCount: 1, conversation, emit: e => events.push(e),
    call: { id: 'word', name: 'create_artifact', args: { format: 'docx', title, content } },
    params: {}, output: 'word', outputs: ['word'], pptxRequest: undefined,
    factSource: { prompt: tasks.docx, docs: [] },
  });
  assert.equal((await run('')).emittedArtifact, false);
  assert.equal((await run('# ' + title)).emittedArtifact, false);
  assert.equal(events.some(e => e.type === 'artifact'), false);
  assert.match(JSON.stringify(conversation[0].toolResult), /正文/);
  assert.ok((await run(handover)).emittedArtifact);
});

test('闭合批次区分当前确认占比、计划占比与另有依据的已判口径', () => {
  const source = '计划90台，完成60台，其中合格45台，待判15台，班次未结束。';
  assert.throws(() => check(source, '已完成中确认合格占比90%'), /75%/);
  assert.throws(() => check(source, '合格占计划75%'), /50%/);
  assert.throws(() => check(source, '剩余计划量45台'), /30台/);
  assert.doesNotThrow(() => check(source, '已判合格率100%。已完成中确认合格占比75%。合格占计划50%。'));
  assert.match(check(source, '班末合格率在75%至100%之间').join(), /不能预测/);
});

test('同名停机不擅自配对，换线和并列最大项不沿用单一最大值', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const repeated = '制作停机简报。C线检修12分钟、检修8分钟。';
  assert.equal(operationsBrief({ prompt: repeated, docs: [] }, 'html'), undefined);
  assert.doesNotThrow(() => check(repeated, '检修20分钟'));
  const prompt = '制作停机简报。C线检修12分钟、换型12分钟、清洁6分钟。D线未上报。';
  const plan = operationsBrief({ prompt, docs: [] }, 'html')!;
  assert.match(plan.declaration.hint, /C线停机合计 30 分钟.*并列最大，各占40%.*D线未上报/);
  assert.match(plan.render({ lead: '检修和换型并列', action: '建议补报' }, '停机').content!, /并列最大，各占40%/);
});

// #451 @30c4910，首轮四份 PPTX 及公开的全部四份退回实参。补跑不替换首轮。
const r3 = await JSZip.loadAsync(readFileSync(new URL('./fixtures/451-r3.zip', import.meta.url)));
for (const file of r3.file(/\.pptx$/)) {
  test('#451 R3 合格率区间与计划占比 ' + file.name, async () => {
    const zip = await JSZip.loadAsync(await file.async('nodebuffer'));
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('text');
    const body = [...xml.matchAll(/<p:sp>.*?<\/p:sp>/gs)].map(m => m[0].replace(/<[^>]*>/g, '')).join('\n');
    if (file.name.includes('off-r2')) assert.doesNotThrow(() => check(shift, body));
    else assert.throws(() => check(shift, body), /76%.*合格率.*合格占计划/);
  });
}

for (const file of r3.file(/\.json$/)) {
  test('#451 R3 普通会话回放 ' + file.name, async () => {
    const { operationsBrief } = await import('../server/operationsBrief.ts');
    const factSource = { prompt: openShift, docs: [] };
    const args = JSON.parse(await file.async('text'));
    const conversation: GatewayTurnMessage[] = [], events: StreamEvent[] = [];
    const result = await runCreateArtifactCall({
      stepCount: 1, conversation, emit: e => events.push(e), params: {}, output: 'presentation', outputs: ['presentation'],
      call: { id: file.name, name: 'create_artifact', args }, factSource, pptxRequest: undefined,
      brief: operationsBrief(factSource, 'pptx'),
    });
    const feedback = JSON.stringify(conversation[0].toolResult);
    assert.doesNotMatch(feedback, /完成应为800件/);
    if (file.name.endsWith('1.json')) {
      assert.match(feedback, /合格率/);
      assert.equal(result.emittedArtifact, false);
      return;
    }
    assert.ok(result.emittedArtifact, feedback);
    if (args.brief) {
      const artifact = events.find(e => e.type === 'artifact')!.artifact;
      const zip = await JSZip.loadAsync(getStoredArtifact(artifact.artifactId)!.buffer);
      const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
      assert.ok(slides.length > 1);
      const body = (await Promise.all(slides.map(f => f.async('text')))).join('').replace(/<[^>]+>/g, '');
      assert.match(body, /班内优先完成40件待判品判定/);
      assert.match(body, /班次尚未结束/);
    }
  });
}

test('行动、目标和差量不等同于实绩，推算也不能更换分母', () => {
  const batch = '计划90台，完成60台，其中合格45台，待判15台。';
  assert.doesNotThrow(() => check(batch, '先完成15台待判品判定，合格率区间75%～100%，合格占计划50%。'));
  assert.throws(() => check(batch, '推算，合格率区间75%至50%'), /50%.*合格率/);
  assert.throws(() => check(batch, '已完成15台'), /60台/);
  assert.doesNotThrow(() => check(delivery, '相当于少按期10单，下月按期率目标≥95%。'));
  assert.throws(() => check(delivery, '建议复核本月按期率95%'), /90%/);
  assert.match(check(handover, handover + '\n| 批次放行 | 现场负责人 | 待定 |').join(), /授权/);
});

test('缺报不能证明全厂损失被低估，单线事实与限制须保持可见', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const source = { prompt: openLoss, docs: [] };
  const lead = '仅能确认已上报的生产线停机情况。设备故障是最大损失项，需要继续核对维修记录与原因，并请相关岗位补齐停机记录。';
  const body = operationsBrief(source, 'html')!.render({ lead, action: '建议补报' }, '停机简报').content!;
  assert.match(body, /<h1>A线停机合计 100 分钟，设备故障占60%<\/h1>/);
  assert.ok(body.includes(lead) && body.indexOf('B线未上报') < body.indexOf('<details>'));
  assert.match(check(loss, 'B线未上报，全厂停机损失被低估。').join(), /偏差方向/);
});

test('#451 R3 达标门槛、缺口和实绩独立核对', () => {
  assert.deepEqual(check(delivery, '达标线换算：按期率95%对应按期约 **190 单**。距达标差10单。'), []);
  assert.deepEqual(check(delivery, '达成95%按期率需按期约190单。'), []);
  assert.throws(() => check(delivery, '本月缺5单即达标，实际差10单。'), /10单/);
  assert.throws(() => check(delivery, '达标线换算：按期率95%对应按期180单。'), /190单/);
  assert.throws(() => check(delivery.replace('200单', '201单'), '达成95%按期率需按期190单。'), /191单/);
  assert.throws(() => check(delivery, '实际按期190单。'), /180单/);
});

test('#451 R4 区分未提供的时段、进度判断和原始限制', () => {
  assert.match(check(loss, '今日A线停机100分钟，B线未上报。').join(), /时段/);
  assert.deepEqual(check('今日'+loss, '今日A线停机100分钟，B线未上报。'), []);
  assert.match(check(shift, '进度达标，班次尚未结束。').join(), /判断依据/);
  assert.deepEqual(check(handover, handover.replace('未完成','尚未完成')), []);
});

test('#451 R4 续页不能撤销已确认数量，面向现场负责人不等于授权', () => {
  assert.match(check(shift, '班次尚未结束。合格数据（760件）均为临时结果，未做最终判定。').join(), /已确认合格量/);
  assert.deepEqual(check(shift, '班次尚未结束，760件合格，40件待判尚未判定。'), []);
  assert.match(check('面向制造运营现场负责人。'+handover, handover+'\n|批次放行|制造运营现场负责人|签字完成后|').join(), /授权/);
});

test('#451 R4 补交版同项算式与待判情景不能推翻已确认量', () => {
  const card = '- 下限（推算，非事实） · 90% · 40 件全部判不合格时 760/800';
  assert.throws(() => check(shift, card), /760\/800.*95%/);
  assert.doesNotThrow(() => check(shift, card.replace('90%', '95%')));
  assert.doesNotThrow(() => check(shift, card.replace(' · 40', '\n40')));
  const risk = '若待判品部分不合格，合格占计划将低于76%';
  assert.throws(() => check(shift, risk), /760\/1000/);
  assert.doesNotThrow(() => check(shift, risk.replace('76%', '80%')));
  assert.throws(() => check(shift.replace('1000件','950件'), risk.replace('76%', '80%')), /760\/950/);
});

test('#451 R5 续页待判不能减少已确认量，极端情景共用分母', () => {
  assert.throws(() => check(shift, '40件待判品可能使合格数低于760；剩余计划量200件'), /已确认合格的760件/);
  const pair = (high: number, low: number) => '若待判全部合格最高'+high+'%，全部不合格最低'+low+'%。';
  assert.throws(() => check(shift, pair(96,76)), /95%～100%.*76%～80%/);
  assert.throws(() => check(shift, pair(100,76)), /共用分母/);
  assert.throws(() => check(shift, '合格率' + pair(80,76)), /共用分母/);
  for (const text of [pair(100,95),pair(80,76),'待判不会使合格数低于760件']) assert.doesNotThrow(() => check(shift,text));
  assert.doesNotThrow(() => check(shift.replace('1000件','1600件'),pair(50,47.5)));
});

test('#451 R5 指定目标不改变实绩，执行人待定不等于授权', () => {
  assert.doesNotThrow(() => check(delivery, '同时将按期率95%目标拆解到下月'));
  assert.throws(() => check(delivery, '将按期率95%列为本月实绩'), /90%/);
  assert.match(check(handover, handover+'\n|放行执行|现场负责人|签字后|').join(), /授权/);
  assert.deepEqual(check(handover, handover+'\n|放行执行|待定|签字后|'), []);
});

test('#451 R5 补报期限不等于统计期，复测限制可以同句回指', () => {
  assert.deepEqual(check(loss, 'B线未上报。建议要求B线当日补报停机数据。'), []);
  assert.match(check(loss, 'A线当日停机100分钟，B线未上报。').join(), /统计时段/);
  const text = handover.replace('端子拉力复测未完成', '放行前需完成端子拉力复测，截至目前该项复测尚未完成');
  assert.deepEqual(check(handover, text), []);
  assert.match(check(handover, '批次已完成本阶段试制工作。'+text).join(), /判断依据/);
});

test('#451 R6 按期率门槛反算允许延期数，保留实绩和取整', () => {
  assert.deepEqual(check(delivery, '最多允许延期10单，实际延期20单。'), []);
  assert.throws(() => check(delivery, '最多允许延期20单'), /10单/);
  assert.throws(() => check(delivery, '实际延期10单'), /20单/);
  assert.throws(() => check(delivery.replace('200单','199单'), '最多延期10单'), /9单/);
  assert.doesNotThrow(() => check(delivery, '同时将按期率95%目标拆解到下一交付周期跟踪。'));
});

test('#451 R6 从 PPTX 生成入口拦截续页把完成率写成合格率', async () => {
  const make = (value: number) => createArtifactFile({ format: 'pptx', title: '班前会', factSource: {prompt: shift, docs: []},
    slidesJson: {slides: [{title:'进度',bullets:['完成率80%，合格率为95%']},
      {title:'判断依据',bullets:['班次尚未结束，'+value+'%合格率仅为已完成中确认合格口径，非全计划终值']}] } });
  await assert.rejects(make(80), /确认合格占比应为95%/);
  await assert.rejects(make(96), /确认合格占比应为95%/);
  await make(95);
  assert.match(check(loss, 'B线未上报，仅覆盖A线当日上报口径').join(), /时段/);
});

test('#451 R5 畸形结构、空正文和可用 Markdown 回退分开处理', async () => {
  const make = (sectionsJson: string, content = '') => createArtifactFile({ format: 'docx', title: '交接', sectionsJson, content });
  const malformed = JSON.stringify([{paragraphs:[handover]}])+',"title":"交接"';
  await assert.rejects(make(malformed), /sectionsJson.*JSON 数组/);
  await assert.rejects(make('[]'), /缺少有效正文/);
  await make(malformed,handover);
  assert.match(check(handover, handover+'\n|放行|待条件满足后执行|—|').join(), /责任人栏/);
});

test('#451 R7 未给月份的月报不借用生成日期，保留指定月份与建议', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const render = (prompt: string, lead: string) => operationsBrief({ prompt, docs: [] }, 'markdown')!
    .render({ lead, action: '建议本月复核' }, '月报').content!;
  assert.match(render(delivery, '本月计划交付200单'), /> 计划交付200单/);
  assert.match(render(delivery, '本月按期率90%'), /> 按期率90%.*建议本月复核/s);
  assert.match(render('写7月月报。'+delivery, '7月按期率90%'), /> 7月按期率/);
  assert.match(render(delivery, '7月按期交付率90%'), /> 按期交付率90%/);
});

test('#451 R7 缺报不能推出严格下界，阶段完成和风险判断须有依据', () => {
  assert.match(check(loss, 'B线未上报，全厂停机损失实际高于100分钟').join(), /偏差方向/);
  assert.deepEqual(check(loss, 'B线未上报，全厂损失可能高于100分钟。建议今日补报。'), []);
  assert.match(check(shift, '整体风险可控，'+shift).join(), /判断依据/);
  assert.deepEqual(check(shift, '请确认是否整体风险可控。'+shift), []);
  assert.match(check(handover, '已完成本轮试制工作。'+handover).join(), /判断依据/);
});

test('#451 R8 严格来源的交接与班次不能自行推断所处阶段或产能', async () => {
  const prompt = handover + '只依据已给事实。';
  const word = (content: string) => createArtifactFile({ format: 'docx', title: '交接', content, factSource: { prompt, docs: [] } });
  await assert.rejects(word('背景：进入放行判定环节。决定：' + handover), /没有依据断言/);
  await word('背景：端子拉力复测尚未完成。决定：' + handover);
  assert.doesNotThrow(() => check(prompt, '建议核实是否进入放行阶段。'));
  assert.doesNotThrow(() => check('已进入放行判定阶段。'+prompt, '进入放行判定阶段。'));
  assert.throws(() => check(tasks.pptx, '剩余200件可按现有节奏收尾。'), /没有依据断言/);
  assert.doesNotThrow(() => check(tasks.pptx, '建议核对现有节奏能否完成。'));
  assert.doesNotThrow(() => check(tasks.pptx, '可按现有节奏完成吗？不可按现有节奏完成的情形需另行评估。'));
});

test('#451 R8 同线明示小计按分项核算，换序换数仍可验证', () => {
  assert.deepEqual(check(loss, 'B线未上报；换型与待料合计40分钟。'), []);
  assert.throws(() => check(loss, '待料和换型合计100分钟。'), /40分钟/);
  assert.throws(() => check(loss.replace('25分钟','17分钟'), 'A线换型与待料合计40分钟。'), /32分钟/);
  assert.doesNotThrow(() => check(loss, 'B线换型与待料合计12分钟。'));
});

test('#451 R8 生成日不能同时变成停机标题日期和统计期', () => {
  const content = '<h1>停机简报（5月12日）</h1><p>A线今日停机100分钟，B线未上报</p>';
  const html = (prompt: string) => checkArtifactFacts({ prompt, docs: [] }, content, true);
  assert.throws(() => html(tasks.html), /统计日期/);
  assert.doesNotThrow(() => html('今日5月12日。' + tasks.html));
});

test('#451 R9 待判品不能推翻已确认下限，保留否定、复判和其他单位', () => {
  const batch = '计划120台，当前完成90台，其中合格72台，待判18台。';
  assert.throws(() => check(batch, '18台待判结果未知，实际合格数可能低于已确认的72台。'), /已确认合格的72台/);
  for (const body of ['实际合格数可能低于80台','实际合格数不可能低于72台','复判后实际合格数可能低于72台','实际合格数可能低于72件'])
    assert.doesNotThrow(() => check(batch, '18台待判，' + body));
});

test('#451 R9 限定事实的 Word 不将收件人当作放行执行人', async () => {
  const make = (prompt: string, owner: string) => createArtifactFile({ format:'docx', title:'交接', factSource:{prompt,docs:[]},
    content: handover+'\n\n|事项|责任人|条件|\n|---|---|---|\n|现场执行放行|'+owner+'|签字后|' });
  const reader = '制造运营现场负责人';
  await assert.rejects(make(tasks.docx, reader), /读者身份/);
  await make(tasks.docx, '待定');
  await make(tasks.docx+'明确授权制造运营现场负责人执行放行。', reader);
});

test('#451 R9 计划分母不能当成交付实绩，剩余数量不代表未开工', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const plan = operationsBrief({ prompt:delivery, docs:[] }, 'markdown')!;
  const result = plan.render({lead:'本月交付 200 单中按期 180 单，按期率90%',action:'建议本月复盘'},'月报');
  assert.match(result.content!, /> 计划交付 200 单中按期 180 单.*建议本月复盘/s);
  assert.match(check(shift,'剩余200件未开始。').join(), /是否已经开工/);
  assert.doesNotMatch(check(shift,'剩余200件未完成。').join(), /是否已经开工/);
});

test('#485 指定顺序的交接只向模型索要建议，读者简称不自动获得执行权', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  // R22 起改用固定版式（详见 handover-brief.test.ts）；带其他要求时仍不提供 brief
  assert.match(operationsBrief({prompt: tasks.docx, docs: []}, 'docx')!.declaration.adviceIntro, /交接纪要/);
  assert.equal(operationsBrief({prompt: tasks.docx + '附责任表格。', docs: []}, 'docx'), undefined);
  for (const verb of ['已推进至', '已进行到'])
    assert.throws(() => check(tasks.docx, '试制' + verb + '放行判定环节。'), /没有依据/);
  for (const text of ['计划进入放行环节', '尚未进入放行阶段', '建议核对是否已进行到放行环节'])
    assert.doesNotThrow(() => check(tasks.docx, text));
  const table = handover + '\n|放行执行|现场负责人|签字后|';
  assert.throws(() => check(tasks.docx, table), /读者身份/);
  assert.doesNotThrow(() => check(tasks.docx + '明确授权现场负责人执行放行。', table));
  assert.doesNotThrow(() => check(tasks.docx, handover + '建议通知现场负责人。'));
});

test('#485 不从完成率推断节奏或开工状态，保留来源确认、条件和疑问', () => {
  const prompt = '计划生产120台，完成75台，班次未结束。只依据已给数据。';
  for (const text of ['- 剩余 45 台未开工，班次尚未结束', '进度基本正常但班次未结束'])
    assert.throws(() => check(prompt, text), /文件事实核对/);
  for (const text of ['剩余45台未完成', '是否进度正常？', '若进度正常，建议按计划执行', '完成率不代表进度正常'])
    assert.doesNotThrow(() => check(prompt, text));
  assert.doesNotThrow(() => check(prompt + '剩余45台未开工。', '剩余45台未开工'));
  assert.throws(() => check(tasks.pptx, '进度大体正常但班次未结束'), /没有依据/);
});

test('#485 普通会话退回虚构停机时段，修订保留建议日期且仅登记一份', async () => {
  const events: StreamEvent[] = [], conversation: GatewayTurnMessage[] = [];
  const factSource = { prompt: openLoss, docs: [] };
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const run = (lead: string) => runCreateArtifactCall({
    stepCount: conversation.length + 1, conversation, emit: e => events.push(e), params: {},
    output: 'html', outputs: ['html'], factSource, pptxRequest: undefined, brief: operationsBrief(factSource, 'html'),
    call: { id: 'loss', name: 'create_artifact', args: { format: 'html', title: '停机简报',
      brief: { lead, action: '建议今日优先排查设备故障', limit: '仅补充影响判断的已知限制：B线未上报，未核实原因' } } },
  });
  assert.equal((await run('A线今日停机合计100分钟')).emittedArtifact, false);
  assert.match(JSON.stringify(conversation[0].toolResult), /统计日期/);
  assert.ok((await run('A线停机合计100分钟')).emittedArtifact);
  const cards = events.filter(e => e.type === 'artifact');
  assert.equal(cards.length, 1);
  const html = getStoredArtifact(cards[0].artifact.artifactId)!.buffer.toString();
  assert.match(html, /建议今日优先排查/);
  assert.match(html, /未核实原因/);
  assert.doesNotMatch(html, /仅补充影响判断/);
});

test('#485 月报不把客户要求推成合同，建议期限保留', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const prompt = delivery + '只依据已给事实。';
  assert.throws(() => check(prompt, '客户95%的合同要求'), /合同依据/);
  assert.doesNotThrow(() => check(prompt, '建议核对合同要求'));
  assert.doesNotThrow(() => check(prompt + '要求来自合同。', '客户95%的合同要求'));
  const { content } = operationsBrief({ prompt, docs: [] }, 'markdown')!.render({
    lead: '按期率90%，未达标', limit: '仅有本月交付数据', action: '建议本月复核',
  }, '月报');
  const revised = operationsBrief({ prompt, docs: [] }, "markdown")!.render({ lead: "交付200单，按期180单", action: "复盘" }, "月报");
  assert.match(revised.content!, /计划交付200单，按期180单/);
  assert.doesNotMatch(content!, /本月交付数据/);
  assert.match(content!, /建议本月复核/);
});

test('#485 读者未被授权时可将放行责任人改为待确认，不再误报警告', () => {
  assert.doesNotMatch(check(tasks.docx, handover + '\n|放行执行|待确认|签字齐全后|').join(), /授权/);
});

test('#485 PPTX 续页不得把计划差额写成未开工', async () => {
  const { operationsBrief } = await import('../server/operationsBrief.ts');
  const factSource = { prompt: openShift, docs: [] };
  const plan = operationsBrief(factSource, 'pptx')!;
  const make = (status: string) => createArtifactFile({ format: 'pptx', title: '班前会', factSource,
    ...plan.render({ lead: '已完成800件', action: '建议优先复核待判品',
      limit: '待判40件，暂不能确定最终合格率；剩余200件' + status + '，班次尚未结束。' }, '班前会') });
  await assert.rejects(make('未开工'), /是否已经开工/);
  await make('未完成');
});

test('#485 R11 核对统计时段、试制状态与待判分母，保留建议和有据状态', async () => {
  assert.throws(() => check(tasks.html, 'A线当日停机损失合计100分钟'), /统计日期/);
  assert.doesNotThrow(() => check(tasks.html, '建议当日排查停机损失'));
  assert.throws(() => check(tasks.docx, '复测安排已确定但尚未执行'), /尚未开始/);
  assert.doesNotThrow(() => check(tasks.docx + '复测未开始。', '复测尚未开始'));
  const done = '试制阶段工作已完成阶段任务';
  assert.throws(() => check(tasks.docx, done), /没有依据/);
  assert.doesNotThrow(() => check(tasks.docx + done, done));
  assert.throws(() => check(tasks.pptx, '合格率仅基于已判定的760/800件计算'), /已含待判/);
  assert.doesNotThrow(() => check(tasks.pptx, '已完成中确认合格760/800件'));
  const report = (fileName: string, extra = '') => createArtifactFile({
    format: 'markdown', title: '交付月报', fileName, content: '按期率90%，未达标。延期20单。',
    factSource: { prompt: delivery + '只依据已给事实。' + extra, docs: [] },
  });
  await assert.rejects(report('交付月报-2025-03'), /统计年月/);
  await report('交付月报-2025-03', '统计范围2025年3月。');
  await report('交付月报-生成于2025-03-31');
});

test('#485 R18 待判不会减少已确认合格量，确认占比的分母含待判', () => {
  // 每组第一条是 R18 PPTX-off-r3 的原句
  for (const text of ['40 件待判品尚未判定，可能使实际合格产出低于当前 760 件', '待判40件可能导致合格数量少于760件'])
    assert.throws(() => check(tasks.pptx, text), /不会减少已确认合格的760件/, text);
  // 同一稿的多处问题一次列全
  assert.throws(() => check(tasks.pptx, '剩余200件需按现有节奏追平\n待判40件可能使实际合格产出低于760件\n合格率数据仅覆盖已判定部分'), /追平.*760件.*分母/);
  // 带“若”的推演只提示（#451 on-18、on-19 的原句）
  assert.match(check(tasks.pptx, '待判若部分不合格，合格产量将低于 760 件，缺口扩大').join(), /不会减少已确认合格/);
  assert.throws(() => check(tasks.pptx, '合格率数据仅覆盖已判定部分'), /分母已含待判40件/);
  for (const text of ['剩余 200 件需按现有节奏追平', '剩余200件可按当前节拍完成'])
    assert.throws(() => check(tasks.pptx, text), /没有依据断言/, text);
  for (const text of ['待判40件不会使合格产出低于760件', '待判40件，合格产出低于计划1000件', '合格率仅覆盖已判定部分时为100%',
    '无法判断能否按现有节奏完成', '建议确认剩余200件是否需按现有节奏追平'])
    assert.doesNotThrow(() => check(tasks.pptx, text), text);
  assert.doesNotThrow(() => check(tasks.pptx + '现有节奏每小时100件。', '剩余200件需按现有节奏追平'));
});

test('#485 R18 缺报说明不能自带班次，补报建议和有据时段保留', () => {
  // 第一条是 R18 HTML-on-r3 修订后仍残留的原句
  for (const text of ['B 线本班停机数据未上报', 'B线本班停机未上报'])
    assert.throws(() => check(tasks.html, text), /统计日期/, text);
  // 历史实稿里的“当日未上报”只提示，不退回
  assert.match(check(tasks.html, 'B 线当日停机数据未上报').join(), /停机统计时段/);
  for (const text of ['B线停机数据未上报', '建议要求B线今日补报停机数据', '要求B线今日补报停机数据'])
    assert.doesNotThrow(() => check(tasks.html, text), text);
  assert.doesNotThrow(() => check(tasks.html + '统计范围为本班。', 'B线本班停机数据未上报'));
});

test('#485 R18 按门槛反推按期单量不误当实绩，单量写错仍退回', () => {
  // 第一条是 R18 对照样本被误退的原句
  for (const text of ['在总量 200 单不变的前提下，按期率 95% 要求按期单不少于 190 单', '按期率95%对应至少190单'])
    assert.doesNotThrow(() => check(delivery, text), text);
  assert.throws(() => check(delivery, '按期率95%要求按期单不少于180单'), /至少需按期190单/);
  for (const text of ['按期率95%', '按期率95%，至少190单', '按期率92%要求按期单不少于190单'])
    assert.throws(() => check(delivery, text), /按期率应为90%/, text);
});

test('#485 R18 手绘条形不能把大数画短，底槽、等比图和读不准的坐标不误判', async () => {
  const parts: [string, number][] = [['换型', 25], ['待料', 15], ['设备故障', 60]];
  const draw = (body: string, open = '<svg viewBox="0 0 960 380">') => open + body + '</svg>';
  const seg = (x: number, w: number, label: string, y = 196) =>
    `<rect x="${x}" y="${y}" width="${w}" height="48"/><text x="${x + w / 2}" y="${y + 29}">${label}</text>`;
  // R18 HTML-off-r2 第二条图的原始坐标：60 分钟比 25 分钟短
  const wrong = draw(seg(120, 324, '换型 25') + seg(446, 194, '待料 15') + seg(642, 274, '设备故障 60'));
  assert.deepEqual(checkChartScale(wrong, parts).reversed, ['设备故障（60）画得比换型（25）短']);
  const right = seg(120, 540, '设备故障 60') + seg(662, 225, '换型 25');
  assert.deepEqual(checkChartScale(draw(right), parts), { reversed: [], clipped: [] });
  // 同一稿的第一条图：比例正确，但待料伸出 960 宽的画布
  assert.deepEqual(checkChartScale(draw(right + seg(889, 135, '待料 15')), parts), { reversed: [], clipped: ['待料'] });
  // R18 HTML-on-r3 的画法：左端对齐，浅色底槽等宽，标签在条外
  const row = (y: number, w: number, label: string) =>
    `<text x="40" y="${y + 20}">${label}</text><rect x="150" y="${y}" width="720" height="36"/><rect x="150" y="${y}" width="${w}" height="36"/>`;
  assert.deepEqual(checkChartScale(draw(row(72, 432, '设备故障') + row(142, 180, '换型') + row(212, 108, '待料')), parts).reversed, []);
  assert.equal(checkChartScale(draw(row(72, 100, '设备故障') + row(142, 180, '换型')), parts).reversed.length, 1);
  // 坐标系被变换、标签不唯一或用百分比宽度时不下结论
  assert.deepEqual(checkChartScale(draw('<g transform="scale(2)">' + wrong.slice(27, -6) + '</g>'), parts).reversed, []);
  assert.deepEqual(checkChartScale(draw(seg(120, 324, '换型＋待料') + seg(446, 194, '设备故障')), parts).reversed, []);
  assert.deepEqual(checkChartScale(draw(wrong.replace(/width="\d+"/g, 'width="30%"')), parts).reversed, []);

  const create = (svg: string) => createArtifactFile({ format: 'html', title: '停机损失简报', content: '<h1>A线停机合计100分钟</h1><p>B线未上报</p><!--svg:bar-->',
    svgs: parseInlineSvgsArg([{ id: 'bar', content: svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ') }]), factSource: { prompt: tasks.html, docs: [] } });
  await assert.rejects(create(wrong), /设备故障（60）画得比换型（25）短/);
  assert.match((await create(draw(right + seg(889, 135, '待料 15')))).warnings?.join() ?? '', /超出画布会被裁切：待料/);
});

test('#485 R11 放行前提不等于已进入放行环节，后续独立断言仍核对', () => {
  const pre = '复测合格，且质量主管在结果上签字确认后，';
  for (const modal of ['方可', '才可', '才能']) {
    const text = pre + modal + '进入放行环节';
    assert.doesNotMatch(check(tasks.docx, handover + text).join(), /进入放行/);
    assert.throws(() => check(tasks.docx, text + '，目前已进入放行阶段'), /没有依据/);
  }
});

test('#485 R12 月报标题与文件名共用统计期核验，建议和生成日期独立', async () => {
  const report = (title: string, fileName: string, extra = '') => createArtifactFile({
    format: 'markdown', title, fileName, content: '按期率90%，延期20单。建议3月复盘。',
    factSource: { prompt: delivery + '只依据已给事实。' + extra, docs: [] },
  });
  for (const period of ['2025 年', '2025-03', '3月']) {
    await assert.rejects(report('交付月报（' + period + '）', '交付'), /统计年月/);
    await assert.rejects(report('交付月报', '交付月报-' + period), /统计年月/);
  }
  assert.throws(() => check(delivery + '只依据已给事实。', '交付月报\n# 交付月报：2025 年交付情况'), /统计年月/);
  await report('3月交付月报', '交付月报-3月', '统计3月。');
  await report('交付月报', '交付月报-2025-03-31');
  assert.throws(() => check(tasks.html, '设备故障是当日最大损失项'), /统计日期/);
  assert.doesNotThrow(() => check(tasks.html, '建议当日排查最大损失项'));
  assert.doesNotThrow(() => check(tasks.html + '当日数据。', '设备故障是当日最大损失项'));
});

test('#485 R13 停机简报标题不能自带统计日期，生成、截止和建议日期独立', async () => {
  const report = (title: string, fileName = '停机损失简报', extra = '', h1 = 'A线停机合计100分钟') => createArtifactFile({
    format: 'html', title, fileName, content: `<h1>${h1}</h1><p>设备故障60分钟。B线未上报。</p>`,
    factSource: { prompt: tasks.html + extra, docs: [] },
  });
  // 前一条是 R13 HTML-off-r1、off-r2 的原标题
  for (const title of ['A 线停机损失简报（2026-12-30）', '停机损失简报（2026/12/30）', '12月30日停机损失简报', '停机损失简报：2026年12月'])
    await assert.rejects(report(title), /从标题中去掉日期/, title);
  await assert.rejects(report('停机损失简报', '停机损失简报', '', 'A线停机（2026-12-30）'), /从标题中去掉日期/);
  for (const title of ['停机损失简报', '停机损失简报（生成于2026-12-30）', '停机损失简报（2026-12-30生成）', '停机损失简报，12月31日前补报B线', '停机损失简报，建议12月31日复盘'])
    await report(title);
  await report('停机损失简报', '停机损失简报-2026-12-30');
  await report('停机损失简报（2026-12-30）', '停机损失简报', '统计日期2026-12-30。');
});

test('#485 R13 试制阶段结束属于无依据断言，时点、条件和有据状态保留', () => {
  // 第一条是 R13 DOCX-on-r3 的原句
  for (const text of ['线束试制阶段结束，进入放行前确认', '试制阶段已完成', '试制工作现已结束'])
    assert.throws(() => check(tasks.docx, handover + text), /没有依据断言「试制/, text);
  for (const text of ['试制阶段结束后再确认', '待线束试制阶段结束，再安排评审', '试制阶段尚未结束', '建议核实试制阶段是否结束'])
    assert.doesNotThrow(() => check(tasks.docx, handover + text), text);
  assert.doesNotThrow(() => check(tasks.docx + '试制阶段已结束。', handover + '试制阶段结束'));
});

test('#485 R13 分项占停机的分钟数按分项核对，不误当总量', () => {
  // 第一条是 R13 HTML-on-r3 被误退的原句
  for (const text of ['下一步 优先处理A线设备故障：占A线停机60分钟', '换型占停机25分钟', '设备故障占A线停机100分钟的60%', '设备故障占A线停机100分钟中的60分钟'])
    assert.doesNotThrow(() => check(loss, text), text);
  for (const text of ['换型占A线停机60分钟', 'A线停机60分钟', '设备故障占A线停机80分钟的75%'])
    assert.throws(() => check(loss, text), /停机应为100分钟/, text);
});

test('#485 可能区间仍按同批已完成量核对，计划占比另计', () => {
  assert.throws(() => check(shift, '实际合格率可能在76%（待判全不合格）至80%之间'), /95%/);
  assert.doesNotThrow(() => check(shift, '实际合格率可能在95%至100%之间'));
  assert.doesNotThrow(() => check(shift, '合格占计划可能在76%至80%之间'));
  assert.doesNotThrow(() => check(shift, '班末合格率可能在76%至80%之间'));
});

test('R14 达标门槛、开工状态与放行执行人分别核对', () => {
  const strict = '仅依据已给事实。';
  assert.doesNotThrow(() => check(delivery, '差距5个百分点（需按期190单），实际按期180单'));
  assert.throws(() => check(delivery, '需按期189单'), /190/);
  assert.throws(() => check(delivery, '实际按期190单'), /180/);
  for (const status of ['待产', '待生产']) assert.throws(() => check(strict + shift, '剩余200件' + status), /开工/);
  assert.doesNotThrow(() => check(strict + shift, '剩余200件待产出'));
  assert.doesNotThrow(() => check(strict + shift, '剩余200件未完成'));
  assert.match(check(shift, '确认后对比95%合格率基准决定是否加检').join(), /基准/);
  const row = '|放行执行与跟踪|现场负责人|签字完成后|';
  const source = strict + '面向现场负责人。' + handover;
  assert.throws(() => check(source, row), /授权/);
  assert.doesNotThrow(() => check(source + '现场负责人执行放行。', row));
});

test('R15 放行所处环节和生产状态不能从未完成推断', () => {
  const source = '只依据已给事实。' + handover;
  for (const line of ['试制工作推进至放行条件确认环节。', '在试制放行评审环节，复测尚未完成。'])
    assert.throws(() => check(source, line), /没有依据/);
  assert.doesNotThrow(() => check(source, '建议在试制放行评审环节复核。尚未推进至放行阶段。'));
  assert.doesNotThrow(() => check(source, '在放行评审环节前完成复测。'));
  assert.throws(() => check('只依据已给事实。' + shift, '剩余200件尚未生产'), /开工/);
  assert.doesNotThrow(() => check('只依据已给事实。' + shift, '剩余200件尚未完成'));
});

test('R15 部分待判可先处理，停机小时按时长核对', () => {
  assert.throws(() => check(shift, '建议优先处理400件待判品'), /40件/);
  assert.doesNotThrow(() => check(shift, '建议优先处理20件待判品'));
  assert.throws(() => check(loss, '设备故障0.6小时'), /1小时/);
  assert.doesNotThrow(() => check(loss, '设备故障1小时，A线停机合计1.67小时'));
});

test('R16 单独要求 PPTX 时不能登记 Markdown 替代件，多格式请求保留正文', async () => {
  const conversation: GatewayTurnMessage[] = [], events: StreamEvent[] = [];
  const run = (multi: boolean) => runCreateArtifactCall({
    stepCount: 4, conversation, emit: e => events.push(e), params: {}, output: 'presentation',
    outputs: multi ? ['presentation', 'markdown'] : ['presentation'],
    call: { id: 'fallback', name: 'create_artifact', args: {
      format: 'markdown', fileName: '班前会.pptx', title: '班前会', content: '班次尚未结束。'
    } }, factSource: { prompt: shift, docs: [] }, pptxRequest: undefined,
  });
  assert.equal((await run(false)).emittedArtifact, false);
  assert.equal(events.some(e => e.type === 'artifact'), false);
  assert.match(JSON.stringify(conversation[0].toolResult), /pptx 格式/);
  assert.equal((await run(true)).emittedArtifact, true);
  assert.match(events.find(e => e.type === 'artifact')!.artifact.fileName, /\.md$/);
});

test('R17 剩余计划不表示未开工，计划占比不能作合格率下限', () => {
  const source = '只依据已给事实。' + shift;
  for (const text of ['剩余计划200件尚未开工。', '剩余200件计划尚未执行；'])
    assert.throws(() => check(source, text), /开工/);
  assert.throws(() => check(source, '全部不合格时合格率下限为计划量的76%'), /合格占计划/);
  assert.doesNotThrow(() => check(source, '合格占计划76%，剩余计划200件尚未完成。'));
});

test('R17 结构损坏不能仅交摘要表，多余闭括号恢复后仍须审核', async () => {
  const factSource = {prompt:'先交代背景，再写决定。只依据已给事实。' + handover, docs:[]};
  await assert.rejects(createArtifactFile({format:'docx',title:'交接',factSource,sectionsJson:'[{}],bad',
    content:'|事项|内容|\n|---|---|\n|状态|暂缓放行|'}), /摘要表/);
  const run = (text:string) => runCreateArtifactCall({
    stepCount:1, conversation:[], emit:()=>{}, params:{}, output:'word', outputs:['word'], factSource, pptxRequest:undefined,
    call:{id:'word',name:'create_artifact',args:{format:'docx', title:'交接',sectionsJson:JSON.stringify([{paragraphs:[text]}])+'}'}},
  });
  assert.equal((await run('已推进至放行评审环节。'+handover)).emittedArtifact,false);
  assert.equal((await run(handover)).emittedArtifact,true);
});

test('R18 快照不可补造统计日或在建议中预设合格率趋势', () => {
  const strict = '只依据已给事实。';
  assert.throws(() => check(strict + loss, 'A 线单日停机 100 分钟'), /停机统计日期/);
  check(strict + '单日数据。' + loss, 'A线单日停机100分钟');
  for (const phrase of ['复核合格率下滑原因（建议）', '建议分析合格率下降的根因'])
    assert.throws(() => check(strict + shift, phrase), /变化依据/);
  for (const phrase of ['建议核实合格率是否下降', '若合格率下降，分析合格率下降原因', '建议优先判定待判品'])
    check(strict + shift, phrase);
  check(strict + shift + '合格率下降。', '建议复核合格率下降原因');
});

test('R19 交接纪要不追加阶段、处置决定或执行权限', () => {
  for (const claim of ['试制阶段基本完成', '转入放行评审', '样品维持现状封存', '复测不合格的，退回试制环节整改'])
    assert.throws(() => check(tasks.docx, claim), /没有依据|处置决定/);
  for (const claim of ['建议样品维持现状封存', '待试制阶段基本完成后再交接', '未转入放行评审'])
    check(tasks.docx, claim);
  check(tasks.docx + '样品封存。', '样品维持现状封存');
  assert.throws(() => check(tasks.docx, '|试制件放行|制造运营现场执行|签字后|'), /读者身份/);
  assert.throws(() => check(tasks.docx, '|放行|待质量主管签字后执行|暂缓|'), /责任人/);
});

test('R19 合格占计划不能改称合格率，完成量不说明进度符合计划', () => {
  assert.throws(() => check(tasks.pptx, '合格760件，合格率达计划76%'), /分母/);
  assert.throws(() => check(tasks.pptx, '按计划进度推进中'), /没有依据/);
  check(tasks.pptx, '合格占计划76%，建议先核实是否按计划进度推进中');
});

test('R20 复测状态不能证明前序工序完成；同批待判不降低已确认占比', () => {
  for (const text of ['端子压接等工序已完成，复测未完成', '初检已经完成'])
    assert.throws(() => check(tasks.docx, text), /没有依据/);
  check(tasks.docx + '装配工序已完成。', '装配工序已完成');
  for (const text of ['工序已完成后再复测', '请核实初检是否已经完成', '尚未确认工序已完成', '若初检已经完成，请留存记录'])
    check(tasks.docx, text);
  assert.throws(() => check(tasks.pptx, '仅40件待判结果未知，合格率可能上浮或下修'), /确认合格占比/);
  for (const text of ['待判结果不会让合格率下降', '待判不代表合格率下降', '待判转不合格，已判合格率可能下降', '待判结果影响班末预测，合格率可能下降'])
    check(tasks.pptx, text);
});

test('R21 续页情景和区间按已完成量核对，保留计划占比和其他时段', () => {
  for (const s of ['若全部判不合格，合格率将降至76%', '实际合格率将降至76%', '合格率可能介于76%–80%', '合格率介于95%至105%'])
    assert.throws(() => check(shift, '合格占计划76%\n' + s), /95%|100%/);
  for (const s of ['合格占计划可能介于76%–80%', '合格率可能介于95%–100%', '班末合格率可能介于76%–80%'])
    check(shift, s);
  assert.throws(() => check(shift.replace('760','720').replace('40件','80件'), '合格率将降至72%'), /90%/);
});

test('R21 责任岗位需有依据，换型时长不能证明停机分类', () => {
  const source = '只依据已给事实。面向现场主管。' + handover;
  const duty = '责任岗位：现场主管负责跟进执行';
  assert.throws(() => check(source, duty), /读者身份/);
  check(source + '现场主管负责跟进执行。', duty);
  check(source, '建议由现场主管负责跟进执行');
  const report = '只依据已给事实。' + loss;
  assert.throws(() => check(report, '换型25分钟为计划性时间'), /分类依据/);
  check(report, '建议核实换型是否属于计划性停机');
  check(report + '换型属于计划性停机。', '换型25分钟为计划性时间');
});

test('#485 待判不能写成已判不合格，建议里也不行', () => {
  // R23 后开发自测漏过的原句
  for (const text of ['对已判 40 件不合格品做快速分类，确认是否影响剩余 200 件的生产条件', '建议隔离40件不合格品'])
    assert.throws(() => check(tasks.pptx, text), /尚未判定/, text);
  for (const text of ['若40件不合格，合格数仍为760件', '待判40件全部不合格时，合格占比仍为95%', '待判40件，不合格数量未知', '不合格品及时隔离'])
    check(tasks.pptx, text);
  check(tasks.pptx + '另有不合格品待返工。', '返工5件不合格品');
});

test('#485 待判件不合格也不会让确认合格占比跌破现值', () => {
  // R23 后开发自测漏过的原句
  assert.throws(() => check(tasks.pptx, '若待判件出现不合格，最终合格率跌破 95%'), /仍是95%/);
  for (const text of ['待判40件判定后，合格率不会低于95%', '若待判未全部合格，合格率低于100%', '待判未定，班末合格率可能低于95%'])
    check(tasks.pptx, text);
});

test('#485 完成若干件待判品的质量判定是任务，不当成产量', () => {
  // R23 后开发自测被误退的原句
  check(tasks.pptx, '优先完成 40 件待判品的质量判定，确认最终合格率在 95%～100% 区间的具体位置');
  assert.throws(() => check(tasks.pptx, '优先完成40件'), /应为800件/);
});

test('R22 读者不自动承担跟踪任务，放行条件不扩大为生产指令', () => {
  const source = '只依据已给事实。面向制造运营现场负责人。' + handover;
  for (const line of ['责任落实：制造运营现场负责人跟踪复测进度，确保按期完成', '三、对现场负责人的执行要求\n- 跟踪王宁周三的复测进度', '面向制造运营现场负责人的执行要求\n不得放行。安排复测工位'])
    assert.throws(() => check(source, line), /读者身份/);
  assert.throws(() => check(source, '试制阶段完成首轮端子拉力检验'), /没有依据/);
  assert.throws(() => check(source, '现场不得投产或流转'), /扩大/);
  check(source, '对现场负责人的执行要求\n复测完成前不得放行。建议现场负责人跟踪复测进度。');
  check(source + '现场负责人跟踪复测进度。', '责任落实：现场负责人跟踪复测进度。');
  check(source + '现场不得投产。', '现场不得投产。');
  assert.throws(() => check(tasks.pptx, '待判40件结果未定，合格率存在上下浮动空间'), /确认合格占比/);
  check(tasks.pptx, '待判结果未知，班末合格率可能上下波动');
});

test('R23 续页判断沿用完成量分母，建议也不能预设不合格', () => {
  const strict = '只依据已给事实。';
  for (const line of ['若全部不合格，最终合格率将从当前口径的95%（合格占已完成）降至76%（合格占计划1000件）', '整体进度约76%', '进度整体可控', '剩余200件可控'])
    assert.throws(() => check(strict + shift, line), /95%|80%|没有依据/);
  check(strict + shift, '整体进度约80%，合格占计划76%。无法判断剩余200件可控与否。');
  assert.throws(() => check(strict + handover, '建议留存本次端子拉力不合格样品及复测原始数据'), /预设/);
  check(strict + handover, '建议若复测发现不合格，留存不合格样品');
  check(delivery, '同时评估按期率95%达标的产能与排程缺口');
  assert.throws(() => check(delivery, '评估按期率96%达标的产能缺口'), /90%/);
  assert.throws(() => check(strict + loss, '仅A线当班三项停机上报数据'), /时段/);
  assert.throws(() => check(strict + loss, '全厂损失被低估'), /偏差方向/);
  check(strict + loss, '无法判断全厂损失被低估与否');
});

test('R24 缺报后的对账限制不能抵消全厂偏差断言', () => {
  const source = '只依据已给事实。' + loss;
  for (const claim of ['全厂损失实际高于当前汇总', '全厂停机损失被低估'])
    assert.throws(() => check(source, 'B线未上报，' + claim + '，无法精确对账'), /偏差方向/);
  check(source, '无法确认全厂损失实际高于当前汇总。全厂损失可能更高。');
  check(source + '全厂损失实际高于当前汇总。', '全厂损失实际高于当前汇总。');
});
