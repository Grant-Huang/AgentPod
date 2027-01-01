// 停机 HTML 简报固定版式（#485 R24）：合计、最大项和缺报限制由代码写，模型只写建议。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operationsBrief } from '../server/operationsBrief.ts';
import { createArtifactFile, getStoredArtifact } from '../server/artifacts.ts';

const tail = '用图形突出最大损失。面向制造运营现场负责人，生成可下载的HTML格式文件。只依据已给事实，建议与事实分开。';
const prompt = '制作停机损失简报。A 线换型 25 分钟、待料 15 分钟、设备故障 60 分钟。B 线未上报。' + tail;
const plan = (p: string, format = 'html') => operationsBrief({ prompt: p, docs: [] }, format);
const fixed = (p: string, format?: string) => !!plan(p, format)?.declaration.adviceIntro;
const page = (p: string, suggestions: unknown) => plan(p)!.render({ suggestions }, '模型标题').content!;

test('缺报限制由代码写，建议逐条列在事实之后，成稿无提示', async () => {
  assert.match(plan(prompt)!.declaration.adviceIntro, /停机简报/);
  const content = page(prompt, ['优先排查A线设备故障根因', '要求B线今日补报<停机>数据']);
  assert.match(content, /<h1>A线停机合计 100 分钟，设备故障占60%<\/h1><p>以上仅为A线已上报的停机时长。B线未上报，不能视为零，也无法判断全厂停机总量。<\/p>/);
  assert.match(content, /建议（不属于事实）<ul><li>建议优先排查A线设备故障根因<\/li><li>建议要求B线今日补报&lt;停机&gt;数据<\/li><\/ul>/);
  // 句中已写“建议”的不重复加前缀
  assert.match(page(prompt, ['B线未上报，建议催报']), /　B线未上报，建议催报</);
  // 页内标题取自提问，不用模型可能擅加日期的标题
  assert.match(content, /<header>停机损失简报<\/header>/);
  // 横条按最大项等比例
  assert.deepEqual([...content.matchAll(/width:([\d.]+)%/g)].map(m => Math.round(+m[1])), [42, 25, 100]);
  const file = await createArtifactFile({ format: 'html', title: '停机损失简报', factSource: { prompt, docs: [] }, content });
  assert.equal(file.warnings, undefined);
  assert.ok(getStoredArtifact(file.artifactId)!.buffer.toString().indexOf('B线未上报') < content.indexOf('<details>'));
});

test('并列最大项和多条缺报线都写全', () => {
  const p = '制作停机简报。C线检修12分钟、换型12分钟、清洁6分钟。D线未上报。E线尚未上报。' + tail;
  const content = page(p, ['要求D线和E线补报']);
  assert.match(content, /C线停机合计 30 分钟，检修、换型并列最大，各占40%/);
  assert.match(content, /D线、E线未上报，不能视为零/);
  assert.match(content, /建议（不属于事实）　建议要求D线和E线补报/);
});

test('建议里的无依据断言仍退回', () => {
  for (const s of ['B线本班停机数据未上报', 'A线停机80分钟，先处理故障'])
    assert.throws(() => page(prompt, ['先排查故障', s]), /文件事实核对未通过/, s);
  assert.throws(() => page(prompt, []), /suggestions/);
});

test('加了“建议”前缀的分项小计照常核算，不当成整线合计', async () => {
  const create = async (advice: string) => createArtifactFile({ format: 'html', title: '停机损失简报', factSource: { prompt, docs: [] }, content: page(prompt, ['先排查故障', advice]) });
  // #548 开发自测的误报原句
  assert.equal((await create('A线换型与待料合计40分钟，可评估SMED快速换型与物料预警机制。')).warnings, undefined);
  await assert.rejects(create('建议A线换型与待料合计45分钟，可评估快速换型。'), /应为40分钟/);
  await assert.rejects(create('A线停机合计40分钟，可评估快速换型。'), /应为100分钟/);
});

test('有认不出的内容、未限定事实来源或没有缺报时，仍由模型写判断', () => {
  for (const p of [prompt + '现场已整理。', prompt.replace('只依据已给事实，', ''), prompt.replace('B 线未上报。', ''),
    prompt.replace('B 线未上报', 'B线、C线未上报'), prompt.replace('B 线未上报', 'A 线未上报'), '今日' + prompt]) assert.ok(!fixed(p), p);
  for (const f of ['markdown', 'docx', 'pptx']) assert.ok(!fixed(prompt.replace('HTML', f), f), f);
});
