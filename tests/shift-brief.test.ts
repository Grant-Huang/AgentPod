// 班前会 PPT 固定版式（#485 R23）：进度、合格率区间和限制由代码写，模型只写建议。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { operationsBrief } from '../server/operationsBrief.ts';
import { createArtifactFile, getStoredArtifact } from '../server/artifacts.ts';

const tail = '用图示说明进度和风险。面向制造运营现场负责人，生成可下载的PPTX格式文件。只依据已给事实，建议与事实分开。';
const prompt = '做班前会简报。计划 1000 件，当前完成 800 件，其中合格 760 件，待判 40 件，班次尚未结束。' + tail;
const plan = (p: string, format = 'pptx') => operationsBrief({ prompt: p, docs: [] }, format);
const slides = (p: string, suggestions: unknown) => (plan(p)!.render({ suggestions }, '班前会').slidesJson as { slides: any[] }).slides;

test('进度、合格率区间和限制按提问核算，建议排在事实之后', () => {
  assert.match(plan(prompt)!.declaration.adviceIntro, /班前会/);
  const [cover, detail] = slides(prompt, ['优先判定待判品', '核实节拍']);
  assert.equal(cover.title, '完成 800 / 1000 件（80%）');
  assert.deepEqual(cover.items.map((i: any) => i.value), ['760 件', '40 件', '200 件']);
  assert.equal(cover.quote, '建议优先判定待判品');
  assert.deepEqual(detail.bullets, [
    '进度：完成 800 / 1000 件，剩余计划量 200 件。',
    '合格率：按已完成 800 件计算，已确认 95%；待判 40 件判定后，这批在 95%～100% 之间。',
    '限制：班次尚未结束，未提供生产节拍和剩余时间，无法判断剩余 200 件能否在班次结束前完成。',
    '建议核实节拍',
  ]);
});

test('换数量和单位重新核算，成稿通过事实核对且无提示', async () => {
  const p = '制作班前会简报。计划90台，完成60台，其中合格45台，待判15台，班次未结束。' + tail;
  const source = { prompt: p, docs: [] };
  const built = plan(p)!.render({ suggestions: ['先判定15台待判品'] }, '班前会');
  assert.deepEqual(built.bar!.shares.map(s => Math.round(s * 90)), [45, 15, 30]);
  const file = await createArtifactFile({ format: 'pptx', title: '班前会', factSource: source, ...built });
  assert.equal(file.warnings, undefined);
  const zip = await JSZip.loadAsync(getStoredArtifact(file.artifactId)!.buffer);
  assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 2);
  assert.match(file.previewContent!, /已确认 75%；待判 15 台判定后，这批在 75%～100% 之间/);
});

test('过长或过多的建议整条续页，不截断、不丢失', () => {
  const long = '先核对待判品的判定标准和责任人' + '，再逐项确认现场条件'.repeat(8);
  const pages = slides(prompt, [long, '核实节拍', '更新合格数']);
  assert.equal(pages[0].quote, '建议见后页');
  const bullets = pages.slice(1).flatMap(s => s.bullets);
  assert.ok(pages.slice(1).every(s => s.bullets.length <= 5));
  assert.deepEqual(bullets.slice(3), ['建议' + long, '建议核实节拍', '建议更新合格数']);
});

test('建议里的无依据断言仍退回，缺建议时报错', () => {
  for (const s of ['进度正常', '剩余200件需按现有节奏追平', '待判结果未定，合格率存在上下浮动空间', '合格率76%，先处理待判品'])
    assert.throws(() => slides(prompt, ['优先判定待判品', s]), /文件事实核对未通过/, s);
  assert.throws(() => slides(prompt, []), /suggestions/);
});

test('有认不出的内容、未限定事实来源、其他格式或没有待判时，仍由模型写判断', () => {
  for (const p of [prompt + '现场已整理。', prompt + '节拍正常。', prompt.replace('只依据已给事实，', ''), prompt.replace('班次尚未结束。', ''),
    prompt.replace('其中合格 760 件，待判 40 件', '其中合格 800 件，待判 0 件')]) assert.ok(!plan(p)?.declaration.adviceIntro, p);
  assert.ok(!plan(prompt.replace('PPTX', 'HTML'), 'html')?.declaration.adviceIntro);
  assert.equal(operationsBrief({ prompt, docs: [], external: true }, 'pptx'), undefined);
});
