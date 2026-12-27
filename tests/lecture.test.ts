import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelObject, diagnostic } from '../server/exec/modelOutput.ts';
import { dropDrawings, markdownChapter, renderBlock, writeChapters } from '../server/exec/chapterWriter.ts';
import { createServer } from 'node:http';
import { chapterBudget, writingPlan, askedTopics, estimateWriting, structureOf } from '../server/exec/documentPlan.ts';
import { lectureTools } from '../server/exec/lectureTools.ts';
import { budgetFeedback } from '../server/exec/feedback.ts';
import { contractProblems, fitWords, pieceGroups } from '../server/exec/outlineContract.ts';
import { applyCuts } from '../server/exec/polish.ts';

it('单对象容错不拼接多段数据，诊断不泄露正文', () => {
  const raw = '{"paragraphs":["' + '评'.repeat(1274) + '"]}';
  const noisy = raw + ' 以上是第一章';
  assert.equal(raw.length, 1293);
  assert.deepEqual(markdownChapter(noisy), JSON.parse(raw));
  assert.deepEqual(modelObject('\uFEFF说明\n```json\n{"a":["},]",],}\n```'), { a: ['},]'] });
  assert.throws(() => modelObject(raw + raw));
  assert.throws(() => modelObject(raw.slice(0, -1)));
  assert.throws(() => modelObject('[' + raw + ']'));
  assert.doesNotMatch(diagnostic(noisy, 'stop'), /第一章|评/);
});
it('Markdown 章节提取讲词、结论和流程', () => {
  assert.deepEqual(markdownChapter('讲词一\n\n讲词二\n> 结论：审计\n图示：取证 → 验证'), {
    paragraphs: ['讲词一', '讲词二'],
    takeaway: '审计',
    flow: ['取证', '验证'],
  });
});
it('图示行的常见写法都能识别，不足两步时原文保留', () => {
  const variants = [
    '**图示**：取证 → 验证',
    '**图示：** 取证 → 验证',
    '- 图示：取证 --> 验证',
    '> 图示：取证 ⟶ 验证',
    '### 图示要点：取证 => 验证',
    '【图示】：取证 —> 验证',
    '图示：\n\n1. 取证\n2. 验证',
    '图示：\n取证 → 验证',
  ];
  for (const v of variants) {
    const parsed = markdownChapter('讲词\n' + v + '\n> 结论：审计');
    assert.deepEqual(parsed, { paragraphs: ['讲词'], takeaway: '审计', flow: ['取证', '验证'] }, v);
  }
  assert.deepEqual(markdownChapter('讲词\n\n图示：只有一步'), {
    paragraphs: ['讲词', '图示：只有一步'],
    takeaway: '',
    flow: [],
  });
});
it('图示步骤括号里的箭头不拆开', () => {
  assert.deepEqual(markdownChapter('正文\n图示：现场分歧 → 四层经验（感知→辨析→权衡） → 取舍').flow, ['现场分歧', '四层经验（感知 → 辨析 → 权衡）', '取舍']);
});
it('多条图示行：能接上的合并，接不上的保留为不带前缀的正文', () => {
  const parsed = markdownChapter('正文\n图示：甲 → 乙\n图示：乙 → 丙\n图示：丁 → 戊') as { paragraphs: string[]; flow: string[] };
  assert.deepEqual(parsed.flow, ['甲', '乙', '丙']);
  assert.deepEqual(parsed.paragraphs, ['正文', '丁 → 戊']);
});
it('表格、列表、引用和小标题渲染为标签，正文里的 HTML 保持转义', () => {
  const html = renderBlock('#### 小节\n| 属性 | 含义 |\n|---|---|\n| **名** | <img> |\n3. 甲\n4. 乙\n- 丙\n> 引用');
  assert.equal(
    html,
    '<h4>小节</h4><table><tr><th>属性</th><th>含义</th></tr><tr><td><strong>名</strong></td><td>&lt;img&gt;</td></tr></table>' +
      '<ol start="3"><li>甲</li><li>乙</li></ol><ul><li>丙</li></ul><blockquote>引用</blockquote>',
  );
});
// 假模型服务：按顺序返回预置回复，用来验证缺图示时的修复与降级
async function runChapters(
  replies: { content: string; finish?: string }[],
  size = { words: 2000, minChapters: 2, maxChapters: 3 },
  figures: string[] = [],
  extra: { format?: string; draft?: string; save?: (s: string) => void } = {},
) {
  const requests: any[] = [];
  const drawings: any[] = [];
  const server = createServer((req, res) => {
    // 上下文窗口探测（GET /models）：假服务不提供
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const request = JSON.parse(raw);
      // 图示请求单独应答，不占用正文的预置回复；缺省让模型回答“不画”
      const drawing = JSON.stringify(request.messages).includes('配图，只返回');
      (drawing ? drawings : requests).push(request);
      const reply = drawing ? { content: figures[drawings.length - 1] ?? '{"skip":true}', finish: 'stop' } : replies[requests.length - 1];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: reply.finish ?? 'stop', message: { content: reply.content } }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const events: any[] = [];
  const endpoint = {
    provider: 'custom',
    modelId: 'fake',
    baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
  };
  try {
    await writeChapters({
      plan: { format: (extra.format ?? 'html') as 'html', ...size, chapterWords: 1000, deep: false, visual: true },
      draft: extra.draft,
      save: extra.save,
      prompt: '图文讲稿',
      docs: [],
      settings: { lightweight: endpoint } as never,
      context: '',
      emit: (e) => events.push(e),
      record: () => {},
      remaining: () => 80000,
    });
  } finally {
    server.close();
  }
  return { requests, drawings, events, html: events.find((e) => e.type === 'artifact')?.artifact.previewContent as string, text: events.find((e) => e.type === 'text_delta')?.delta as string };
}
const outlineReply = {
  content: JSON.stringify({ title: '测试', outline: [{ heading: '甲' }, { heading: '乙' }] }),
};
it('缺图示时修复一次，仍缺则保留正文并说明；修复被截断时沿用首版正文', async () => {
  const run = await runChapters([
    outlineReply,
    { content: '甲章首版' },
    { content: '甲章修复版' },
    { content: '乙章首版' },
    { content: '乙章修复被截', finish: 'length' },
  ]);
  assert.equal(run.requests.length, 5);
  assert.ok(run.events.some((e) => e.type === 'artifact'));
  assert.match(run.text, /第 1、2 章未能生成图示/);
  assert.match(run.events.find((e) => e.ok === false).detail, /输出上限 5000，图示字样无/);
});
const chapterReplies = [outlineReply, { content: '甲章正文，占 35%\n\n图示：甲一 → 甲二' }, { content: '乙章正文\n\n图示：乙一 → 乙二' }];
const figure = (title: string, detail = '') => JSON.stringify({
  title, zones: [{ id: 'z', title: '分区', nodes: [{ id: 'a', title: '起点', detail }, { id: 'b', title: '终点' }] }],
  edges: [{ from: 'a', to: 'b', label: '推动' }, { from: 'b', to: 'a', label: '回流', kind: 'feedback' }],
});
it('关系图：正文定稿后逐章绘制并自动排版进 HTML，同页多图 id 不串', async () => {
  const run = await runChapters(chapterReplies, undefined, [figure('甲图', '占 35%'), figure('乙图')]);
  assert.equal(run.drawings.length, 2);
  assert.match(JSON.stringify(run.drawings[0].messages), /甲章正文/);
  assert.equal(run.html.match(/<figure class="diagram"><svg/g)?.length, 2);
  assert.ok(run.html.includes('id="fig1-arrow-main"') && run.html.includes('url(#fig2-arrow-feedback)'));
  assert.ok(!run.html.includes('<ol class="flow">'));
  assert.doesNotMatch(run.text, /步骤图示|未能生成图示/);
});
it('关系图不合格时带原因修复一次；仍不合格退回步骤图示并说明；模型说不画时不算失败', async () => {
  const run = await runChapters(chapterReplies, undefined, [figure('甲图', '占 80%'), figure('甲图'), '{"zones":[]}', '不是 JSON']);
  assert.equal(run.drawings.length, 4);
  assert.match(JSON.stringify(run.drawings[1].messages), /正文中找不到：80%/);
  assert.equal(run.html.match(/<figure class="diagram">/g)?.length, 1);
  assert.ok(run.html.includes('<li>乙一</li>'));
  assert.match(run.text, /第 2 章未能画出关系图，改用步骤图示/);
  const skipped = await runChapters(chapterReplies);
  assert.equal(skipped.drawings.length, 2);
  assert.ok(skipped.html.includes('<li>甲一</li>'));
  assert.doesNotMatch(skipped.text, /步骤图示/);
});
it('图插在模型指定的段落后面，一章可有两张；重复段落去掉后位置不错位；Markdown 同样穿插', async () => {
  const replies = [outlineReply, { content: '甲一段\n\n甲二段\n\n甲三段\n\n图示：甲一 → 甲二' }, { content: '甲一段\n\n乙二段\n\n乙三段\n\n图示：乙一 → 乙二' }];
  const at = (after: number, title: string) => ({ after, diagram: JSON.parse(figure(title)) });
  const figures = [JSON.stringify({ figures: [at(2, '甲中图'), at(0, '甲导读')] }), JSON.stringify({ figures: [at(2, '乙中图')] })];
  const order = (text: string, marks: string[]) => assert.deepEqual([...marks].sort((a, b) => text.indexOf(a) - text.indexOf(b)), marks);
  const marks = ['甲导读', '甲一段', '甲二段', '甲中图', '甲三段', '乙二段', '乙中图', '乙三段'];
  const run = await runChapters(replies, undefined, figures);
  order(run.html, marks);
  assert.match(JSON.stringify(run.drawings[0].messages), /\[2\] 甲二段/);
  assert.ok(run.html.includes('id="fig1-arrow-main"') && run.html.includes('id="fig1-2-arrow-main"'));
  assert.ok(!run.html.includes('class="flow">'));
  order((await runChapters(replies, undefined, figures, { format: 'markdown' })).html, marks);
});
it('连续第三章同一种图型：请模型重选一次；换了就用新图，坚持不换则沿用原图，不算失败', async () => {
  const replies = [
    { content: JSON.stringify({ title: '测试', outline: [{ heading: '甲' }, { heading: '乙' }, { heading: '丙' }] }) },
    ...['甲', '乙', '丙'].map((x) => ({ content: x + '章正文\n\n图示：' + x + '一 → ' + x + '二' })),
  ];
  const size = { words: 3000, minChapters: 3, maxChapters: 3 };
  const checks = JSON.stringify({ type: 'checks', title: '丙章过关', checks: [{ title: '查来源', fail: '退回' }, { title: '查数字', fail: '复核' }], result: '入库' });
  const three = [figure('甲图'), figure('乙图'), figure('丙图')];
  const changed = await runChapters(replies, size, [...three, checks]);
  assert.equal(changed.drawings.length, 4);
  assert.match(JSON.stringify(changed.drawings[3].messages), /连续三张都是关系图/);
  assert.ok(changed.html.includes('丙章过关') && !changed.html.includes('丙图'));
  for (const last of ['{"skip":true}', '不是 JSON']) {
    const kept = await runChapters(replies, size, [...three, last]);
    assert.ok(kept.html.includes('丙图'));
    assert.doesNotMatch(kept.text, /步骤图示/);
  }
});
it('Markdown 成品内嵌 diagram 代码块；Word 不请求关系图；断点里画好的图不重画', async () => {
  let saved = '';
  const md = await runChapters(chapterReplies, undefined, [figure('甲图'), figure('乙图')], { format: 'markdown', save: (s) => { saved = s; } });
  assert.equal(md.html.match(/```diagram\n\{"title":"[甲乙]图"/g)?.length, 2);
  assert.equal((await runChapters(chapterReplies, undefined, [], { format: 'docx' })).drawings.length, 0);
  const resumed = await runChapters([], undefined, [], { draft: saved });
  assert.equal(resumed.requests.length + resumed.drawings.length, 0);
  assert.equal(resumed.html.match(/<figure class="diagram">/g)?.length, 2);
});
it('首版和修复版都不可用时仍然失败', async () => {
  await assert.rejects(
    runChapters([outlineReply, { content: '截断', finish: 'length' }, { content: '截断', finish: 'length' }]),
    /截断/,
  );
});
it('篇幅分档：普通报告 6000 字，深入或详细档按资料长度估，写明字数时以提问为准', () => {
  const plan = (prompt: string, chars = 16000) => writingPlan(prompt, [{ fullText: 'x'.repeat(chars) } as never], 0)!;
  const pick = (prompt: string, chars?: number) => {
    const { words, chapterWords, minChapters, maxChapters } = plan(prompt, chars);
    return [words, chapterWords, minChapters, maxChapters];
  };
  assert.deepEqual(pick('整理一份报告，html格式'), [6000, 1000, 6, 8]);
  // 报告约为资料的两成多，折到 6000～12000 字；讲稿要展开，约六成
  assert.deepEqual(pick('写一份深入分析报告，html格式'), [6000, 2000, 3, 5]);
  assert.deepEqual(pick('写一份详细报告，html格式', 46000), [10000, 2000, 5, 7]);
  assert.deepEqual(pick('写一份详细报告，html格式', 200000), [12000, 2000, 6, 8]);
  assert.deepEqual(pick('整理一篇详细讲稿，html格式', 30000), [18000, 3000, 6, 8]);
  assert.deepEqual(pick('整理一篇详细讲稿，html格式', 200000), [28000, 3000, 10, 12]);
  assert.match(estimateWriting(plan('写一份详细报告，html格式', 46000), 46000), /约 10000 字（按资料长度估算）/);
  assert.doesNotMatch(estimateWriting(plan('写一份8000字的报告，html格式'), 16000), /按资料长度/);
  assert.deepEqual(pick('写一份8000字的报告，html格式'), [8000, 3000, 3, 5]);
  assert.deepEqual(pick('写一份5万字的报告，html格式'), [28000, 3000, 10, 12]);
  // 16000 字符的资料要分 2 段通读，预算和超时随之增加
  assert.deepEqual(chapterBudget(plan('写一份深入分析报告，html格式')), { maxTokens: 128000, timeoutMs: 1020000 });
  // 大纲不可用时的本地计划也要给足章节，且章名不重复
  assert.ok(writingPlan('写一份深度报告，html格式', [], 0));
});
it('按篇给字数时，大纲请求要求按篇分组', async () => {
  const replies = [outlineReply, { content: '甲章正文\n图示：一 → 二' }, { content: '乙章正文\n图示：三 → 四' }];
  const size = { words: 2000, minChapters: 2, maxChapters: 3 };
  const outline = async (extra: object) => JSON.stringify((await runChapters(replies, { ...size, ...extra })).requests[0].messages);
  assert.match(await outline({ pieces: { count: 2, name: '讲座', words: 1000, chapters: 1 } }), /全文由 2 个讲座依次组成，每个约 1000 字/);
  assert.doesNotMatch(await outline({}), /依次组成/);
});
it('大纲章节数不足时改用本地计划，按篇幅补足且章名不重复', async () => {
  const chapter = (i: number) => ({ content: '第' + i + '章正文\n\n图示：甲 → 乙' });
  const run = await runChapters(
    [outlineReply, ...Array.from({ length: 6 }, (_, i) => chapter(i))],
    { words: 6000, minChapters: 6, maxChapters: 8 },
  );
  assert.equal(run.requests.length, 7);
  assert.match(run.text, /共 6 章/);
});
it('预算提示扣除上次尝试，动态响应进度和超时', () => {
  const ctx = {
    task: {
      runs: [{ runId: '1', startedAt: new Date(Date.now() - 9000).toISOString() }],
      tokens: 140,
      budget: { timeoutMs: 10000, maxTokens: 100 },
    },
    runId: '1',
    input: { attemptStartTokens: 100 },
  };
  const status = budgetFeedback(ctx as never);
  assert.match(status(), /40\/100，剩余 60.*优先检查和交付|40\/100，剩余 60.*收尾/);
  ctx.task.tokens = 198;
  assert.match(status('3 章'), /98\/100，剩余 2.*3 章.*收尾/);
});
it('Pi 讲稿的关系图：写作时只存规格，交付时排版；占位、越界、编造数字与坏图', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-fig-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const kit = lectureTools(dir, true);
  assert.ok(!lectureTools(dir, false).tools.some((x) => x.name === 'figure_append'));
  const call = (name: string, args: object) => kit.tools.find((x) => x.name === name)!.execute('id', args as never);
  const file = join(dir, 'x.html');
  const draw = (title: string, detail = '', heading?: string) => call('figure_append', { path: 'x.html', heading, diagram: JSON.parse(figure(title, detail)) });
  await call('file_append', { path: 'x.html', content: '<html><head></head><body><p>' + '正文'.repeat(100) + '占 35%</p>' });
  await draw('甲<图>', '占 35%');
  const stored = readFileSync(file, 'utf8');
  assert.ok(stored.includes('<pre class="auto-diagram">') && !stored.includes('<svg'));
  // 编造的数字当场退回，文件不变
  await assert.rejects(draw('乙图', '占 80%'), /80%/);
  assert.equal(readFileSync(file, 'utf8'), stored);
  await call('file_append', { path: 'x.html', content: '<div><h2>二 <b>章</b></h2><h3>小节</h3><ul><li>甲</li></ul></div><div><h2>三</h2><p>尾</p></div></body></html>' });
  await draw('$&图', '', '二章');
  // 文件已结束又没指明章节、标题写错：列出现有标题
  await assert.rejects(draw('丙图'), /heading.*二 章.*三/);
  await assert.rejects(draw('丙图', '', '四'), /找不到章节标题/);
  assert.deepEqual([...kit.validate('x.html'), ...kit.figureIssues('x.html')], []);
  symlinkSync('x.html', join(dir, 'link.html'));
  await assert.rejects(call('figure_append', { path: 'link.html', diagram: {} }));
  await assert.rejects(call('figure_append', { path: '../x.html', diagram: {} }));
  // after：紧跟所引的那一段；引出语与列表不拆开；找不到、已有图时退回
  const before = readFileSync(file, 'utf8');
  const place = (after: string, heading?: string) => call('figure_append', { path: 'x.html', heading, after, diagram: JSON.parse(figure('文中图')) });
  writeFileSync(file, '<h2>一</h2><p>先看<b>三步</b>：</p><ul><li>甲<ul><li>子项</li></ul></li><li>乙</li></ul><p>随后</p><h2>二</h2><p>随后</p></body>');
  await place('先看三步', '一');
  assert.match(readFileSync(file, 'utf8'), /<li>乙<\/li><\/ul><pre class="auto-diagram">[^<]*<\/pre><p>随后<\/p><h2>二/);
  await assert.rejects(place('子项', '一'), /已经有一张图/);
  await assert.rejects(place('文中图'), /找不到 after/);
  await place('随后', '二');
  assert.match(readFileSync(file, 'utf8'), /<h2>二<\/h2><p>随后<\/p><pre/);
  writeFileSync(file, before);
  // 模型手写的坏图：验收报出，交付时去掉
  writeFileSync(file, readFileSync(file, 'utf8').replace('<p>尾', '<pre class="auto-diagram">{坏</pre><p>尾'));
  assert.equal(kit.figureIssues('x.html').length, 1);
  assert.deepEqual(kit.renderFigures('x.html'), ['有 1 张关系图不合格，已去掉']);
  const html = readFileSync(file, 'utf8');
  assert.equal(html.match(/<figure class="auto-diagram"><svg/g)?.length, 2);
  assert.ok(html.includes('fig1-arrow-main') && html.includes('fig2-arrow-main') && html.includes('甲&lt;图&gt;') && html.includes('$&amp;图'));
  assert.ok(!html.includes('<pre class="auto-diagram">') && html.endsWith('</svg></figure></div><div><h2>三</h2><p>尾</p></div></body></html>'));
  assert.ok(html.indexOf('.auto-diagram{') < html.indexOf('</head>'));
});
it('空白占位图片不算图示：要求改画，仍没有就去掉并说明', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-img-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const kit = lectureTools(dir, true);
  const page = (img: string) => writeFileSync(join(dir, 'x.html'), '<html><body><p>' + '正文'.repeat(100) + '</p>' + img + '</body></html>');
  page('<img src="data:image/png;base64,iVBORw0KGgo=" alt="时间轴">');
  assert.deepEqual(kit.validate('x.html'), ['缺少图示']);
  assert.match(kit.figureIssues('x.html').join(), /还没有关系图.*1 张占位/);
  assert.deepEqual(kit.renderFigures('x.html'), ['有 1 张图片是空白占位或打不开，已去掉', '这份讲稿没有画出关系图']);
  assert.ok(!readFileSync(join(dir, 'x.html'), 'utf8').includes('<img'));
  page('<img src="data:image/png;base64,' + 'A'.repeat(1200) + '">');
  assert.deepEqual(kit.validate('x.html'), []);
});
it('追加与验收只处理根目录普通文件，拒绝越界、软链接和脚本错误', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lecture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { tools, validate } = lectureTools(dir, true);
  const append = (path: string, content: string) => tools[0].execute('id', { path, content });
  writeFileSync(join(dir, 'protected'), '原样');
  symlinkSync('protected', join(dir, 'link.html'));
  await assert.rejects(append('link.html', 'bad'));
  await assert.rejects(append('../evil.html', 'bad'));
  assert.equal(readFileSync(join(dir, 'protected'), 'utf8'), '原样');
  await append('x.html', '<html><body>' + '正文'.repeat(100));
  assert.ok(validate('x.html').includes('缺少图示'));
  await append('x.html', '<ol><li>资料</li><li>验证</li></ol><script>let =;</script></body></html>');
  assert.deepEqual(validate('x.html'), ['脚本语法错误']);
});
it('正文里模型自带的 SVG 源码去掉，前后文字与行内代码、代码示例保留', () => {
  const svg = '<svg viewBox="0 0 9 9"\n  width="100%">\n<text x="1">图内文字</text>\n\n<rect/>\n</svg>';
  assert.deepEqual(markdownChapter('前文\n\n' + svg + '\n\n后文\n图示：甲 → 乙').paragraphs, ['前文', '后文']);
  assert.equal(dropDrawings('前文\n<figure class="x">\n' + svg + '\n<figcaption>图一</figcaption>\n</figure>\n后文'), '前文\n\n后文');
  assert.equal(dropDrawings('见图：<svg width="1"><rect/></svg>接着说'), '见图：\n\n接着说');
  // 没有收尾时只去掉标签行，不吞掉后面的正文
  assert.equal(dropDrawings('前文\n<svg width="1">\n<rect/>\n后文'), '前文\n\n后文');
  const inline = '用 `<svg>` 与 `<svg viewBox="0 0 1 1">` 标签画图，以 `</svg>` 收尾';
  assert.equal(dropDrawings(inline), inline);
  const fenced = '前文\n\n```svg\n' + svg + '\n```\n\n后文';
  assert.equal(dropDrawings(fenced), fenced, '没要求配图时，代码块是示例');
  assert.deepEqual(markdownChapter(fenced, true).paragraphs, ['前文', '后文']);
});
it('要求配图时：提示词禁止正文写 SVG，成品里没有源码，字数也不计入', async () => {
  const leak = '<svg viewBox="0 0 1 1"><text>' + '图'.repeat(500) + '</text></svg>';
  const run = await runChapters([outlineReply, { content: '甲章正文\n\n' + leak + '\n\n图示：甲一 → 甲二' }, { content: JSON.stringify({ paragraphs: ['乙章正文', leak], flow: ['乙一', '乙二'], takeaway: '' }) }]);
  assert.match(JSON.stringify(run.requests[1].messages), /不要写 SVG/);
  assert.doesNotMatch(run.html, /&lt;svg|图图/);
  assert.match(run.text, /全文约 8 字/);
});
const twoLectures = { count: 2, name: '讲座', words: 1000, chapters: 1 };
it('按章名前缀归篇；认不出或缺篇时不硬分，并要求修改大纲', () => {
  const h = (...xs: string[]) => xs.map((heading) => ({ heading, focus: '', cards: [], claim: 'x', because: 'x' }));
  assert.deepEqual(pieceGroups(twoLectures, h('讲座一：甲', '讲座 1：乙', '第二讲座：丙')), [[0, 1], [2]]);
  assert.equal(pieceGroups(twoLectures, h('讲座一：甲', '总结')), undefined);
  assert.equal(pieceGroups(twoLectures, h('讲座一：甲', '讲座三：乙')), undefined);
  assert.equal(pieceGroups(twoLectures, h('讲座一：甲', '讲座一：乙')), undefined);
  assert.match(contractProblems({ outline: h('讲座一：甲', '总结') }, twoLectures).join(), /讲座一：/);
  assert.deepEqual(contractProblems({ outline: h('讲座一：甲', '讲座二：乙') }, twoLectures), []);
});
it('规划字数逐篇折算：一篇写得多不能抵另一篇的不足', () => {
  const item = (heading: string, words: number) => ({ heading, focus: '', cards: [], words });
  const plan = { words: 10000, chapterWords: 3000, wordRange: [1, 1.25] as const, pieces: { count: 2, name: '讲座', words: 5000, chapters: 2 } };
  const out = fitWords([item('讲座一：甲', 1500), item('讲座一：乙', 1500), item('讲座二：丙', 4000), item('讲座二：丁', 4000)], plan);
  assert.deepEqual(out.map((x) => x.words), [2750, 2750, 3000, 3000]);
});
it('精简不会把某一篇删到下限以下', () => {
  const s = '这是一句完全重复的空话可以删掉。';
  const make = () => [1, 2].map(() => ({ paragraphs: ['首段。', s + '字'.repeat(300) + '。', '末段。'], takeaway: '' }));
  const data = { cuts: [{ n: 1, text: s }, { n: 2, text: s }] };
  assert.equal(applyCuts(data, make(), 1000, () => false).sentences, 2);
  const sections = make();
  assert.equal(applyCuts(data, sections, 1000, () => false, [{ chapters: [0], spare: 5 }, { chapters: [1], spare: 100 }]).sentences, 1);
  assert.ok(sections[0].paragraphs[1].includes(s));
});
it('某一篇不足时只扩写那一篇；扩写没变长就保留原稿并如实说明', async () => {
  const lectures = { content: JSON.stringify({ title: '测试', outline: [{ heading: '讲座一：甲' }, { heading: '讲座二：乙' }] }) };
  const chapter = (c: string, n: number) => ({ content: c.repeat(n) + '\n\n图示：一 → 二' });
  const size = { words: 2000, minChapters: 2, maxChapters: 3, wordRange: [1, 1.25] as const, pieces: twoLectures };
  const ok = await runChapters([lectures, chapter('甲', 600), chapter('乙', 1200), chapter('丙', 1100)], size);
  assert.equal(ok.requests.length, 4);
  assert.match(JSON.stringify(ok.requests[3].messages), /讲座1正文目前约 600 字，要求不少于 1000 字.*扩写到约 1100 字/);
  assert.ok(ok.html.includes('丙丙') && !ok.html.includes('甲甲') && ok.html.includes('乙乙'));
  assert.match(ok.text, /讲座1约 1100 字、讲座2约 1200 字/);
  assert.doesNotMatch(ok.text, /低于要求/);
  // 一次扩写还不够时接着扩
  const twice = await runChapters([lectures, chapter('甲', 400), chapter('乙', 1200), chapter('丙', 700), chapter('丁', 1100)], size);
  assert.equal(twice.requests.length, 5);
  assert.ok(twice.html.includes('丁丁') && !twice.html.includes('丙丙'));
  const bad = await runChapters([lectures, chapter('甲', 600), chapter('乙', 1200), chapter('丙', 300)], size);
  assert.ok(bad.html.includes('甲甲'));
  assert.match(bad.text, /讲座1正文约 600 字（扩写后仍没写够），低于要求的 1000 字/);
});

it('点名事项：只认动作后并列的一串，材料、格式和报告的定语不算', () => {
  assert.deepEqual(
    askedTopics('根据这个会议记录原文，从交付团队、ai团队和FDE团队的综合视角，写一份详细报告，详细分析这个项目客户的核心目标、重点需求、反感点以及项目要注意的地方，html格式，需要时配图。'),
    ['核心目标', '重点需求', '反感点', '项目要注意的地方']);
  assert.deepEqual(askedTopics('写一份报告，包括现状、问题和建议'), ['现状', '问题', '建议']);
  for (const no of ['写一份详细报告，html格式', '分析附件、会议记录，写报告', '写一份分析甲公司、乙公司的报告', '包含html、word和PPT', '分析核心目标'])
    assert.deepEqual(askedTopics(no), [], no);
  // 章数要放得下点名的每件事，外加结论和行动
  const plan = writingPlan('写一份详细报告，分析目标、需求、反感点、风险、进度，html格式', [{ fullText: 'x'.repeat(16000) } as never], 0)!;
  assert.deepEqual([plan.topics?.length, plan.minChapters, plan.maxChapters], [5, 3, 7]);
});
it('文章结构：报告结论先行，讲稿递进，提问写明的优先', () => {
  for (const [text, want] of [
    ['写一份详细报告', 'report'], ['整理成讲稿', 'progressive'], ['把报告整理成讲稿', 'progressive'],
    ['写一份报告，层层递进', 'progressive'], ['整理讲稿，用总分总结构', 'report'], ['写一篇文章', 'progressive'],
  ] as const) assert.equal(structureOf(text), want, text);
  const of = (text: string) => writingPlan(text, [{ fullText: 'x'.repeat(16000) } as never], 0)!.structure;
  assert.equal(of('写报告，共5章，每章2000字，html格式'), 'report');
  assert.equal(of('写3篇报告，每篇3000字，html格式'), 'progressive', '分篇交付时各篇自成一体');
});
