import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import JSZip from 'jszip';
import { createArtifactFile, getStoredArtifact } from '../server/artifacts.ts';
import { fastRoute } from '../server/exec/router.ts';
import { runHarnessSession } from '../server/harness.ts';
import { preparePptxRequest } from '../server/pptxRequest.ts';
import type { StreamEvent } from '../src/shared/types.ts';

async function parts(id: string) {
  const file = getStoredArtifact(id);
  assert.ok(file);
  assert.equal(file.mimeType, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  const zip = await JSZip.loadAsync(file.buffer);
  return { zip, read: (name: string) => zip.file(name)?.async('string') };
}

it('Editorial Deck 输出可编辑版式、可替换图片占位、主题与独立备注，并兼容旧数组', async () => {
  const artifact = await createArtifactFile({
    format: 'pptx', title: '运营路径',
    slidesJson: JSON.stringify({ theme: 'epichust', slides: [
      { layout: 'cover', title: '运营路径', highlight: ['路径'], notes: '只在备注里介绍下一章' },
      { layout: 'compare_visual', title: '两个入口', items: [{ label: '当前' }, { label: '目标' }],
        visuals: [{ label: '旧流程', steps: ['人工汇总', '审核'] }, { label: '计划页', placeholder: 'picture' }] },
      { layout: 'group_cards', title: '能力分组', items: [
        { group: '设计', label: '定义口径', detail: '按班次', tag: '已核对' },
        { group: '设计', label: '选择来源', detail: '工单快照' },
      ] },
      { layout: 'transform_columns', title: '职责转变', items: [{ label: '取数', value: '手工 → 自动', detail: '保留来源' }] },
    ] }),
  });
  const { zip, read } = await parts(artifact.artifactId);
  const cover = await read('ppt/slides/slide1.xml');
  assert.match(cover ?? '', /109040/);
  assert.match(cover ?? '', /<a:t>路径<\/a:t>/);
  assert.doesNotMatch(cover ?? '', /只在备注/);
  assert.match(await read('ppt/notesSlides/notesSlide1.xml') ?? '', /只在备注里介绍下一章/);
  const comparison = await read('ppt/slides/slide2.xml');
  assert.match(comparison ?? '', /人工汇总/);
  assert.match(comparison ?? '', /<p:pic>/);
  assert.ok(zip.file(/^ppt\/media\/.*\.png$/).length);
  assert.match(await read('ppt/slides/slide3.xml') ?? '', /定义口径/);
  assert.match(await read('ppt/slides/slide4.xml') ?? '', /手工 → 自动/);
  const fallbackPng = await zip.file(/^ppt\/media\/.*\.png$/)[0].async('nodebuffer');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 36"><rect width="32" height="18" fill="#109040"/></svg>';
  const vectorArtifact = await createArtifactFile({
    format: 'pptx', title: '矢量和兜底',
    slidesJson: JSON.stringify({ slides: [{ layout: 'image_two_up', title: '架构图', visuals: [
      { label: '原图', svg, imageData: `data:image/png;base64,${fallbackPng.toString('base64')}` },
      { label: '仅静态预览', svg: '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/external.png"/></svg>',
        imageData: `data:image/png;base64,${fallbackPng.toString('base64')}` },
    ] }] }),
  });
  const vectorDeck = await parts(vectorArtifact.artifactId);
  assert.match(await vectorDeck.read('ppt/slides/slide1.xml') ?? '', /asvg:svgBlip/);
  const vectors = vectorDeck.zip.file(/^ppt\/media\/.*\.svg$/);
  assert.equal(vectors.length, 1);
  assert.equal(await vectors[0].async('string'), svg);
  const previews = await Promise.all(vectorDeck.zip.file(/^ppt\/media\/.*\.png$/).map(file => file.async('nodebuffer')));
  assert.ok(previews.length >= 2 && previews.every(png => png.equals(fallbackPng)));

  const legacy = await createArtifactFile({
    format: 'pptx', title: '旧版',
    slidesJson: JSON.stringify([{ title: '旧版', bullets: ['保留旧要点'], notes: '备注',
      table: { headers: ['列一', '列二'], rows: [['', '观测值']] } }]),
  });
  const legacySlide = await (await parts(legacy.artifactId)).read('ppt/slides/slide1.xml');
  assert.match(legacySlide ?? '', /保留旧要点/);
  assert.match(legacySlide ?? '', /观测值/);
  assert.match(legacySlide ?? '', /<a:tbl>/);

  await assert.rejects(createArtifactFile({ format: 'pptx', title: '无效结构', slidesJson: '{', content: '## 小结' }), /结构 JSON 无效/);
  const fallback = await createArtifactFile({ format: 'pptx', title: '大纲', content: '## 小结\n- 回退要点' });
  assert.match(fallback.previewContent ?? '', /回退要点/);
});

it('从错放在 content 的 JSON 恢复 PPTX，并校验页数、版式字段及来源指标', async () => {
  const request = await preparePptxRequest('请根据第 1、5、20、24 页输出四页 Brand Deck PPTX', []);
  assert.equal(request?.count, 4);
  assert.deepEqual(request?.sourcePages, [1, 5, 20, 24]);
  assert.ok(request);
  const zone = { kind: 'flow', items: [{ label: '流程', detail: '流程解释应保留' }] };
  const slides = [
    { layout: 'brand_cover', title: '封面' },
    { layout: 'brand_composite', title: '架构', zoneRows: [{ zones: [zone] }] },
    { layout: 'brand_composite', title: '证据', zoneRows: [{ zones: [{ kind: 'cards', items: ['案例'] }] }] },
    { layout: 'brand_closing', title: '封底', items: [{ label: '收束' }] },
  ];
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jsgUAAAAASUVORK5CYII=';
  request.evidence = [{
    page: 20, text: '', metrics: [{ label: '工业数据积累', value: '200+ TB' }],
    logos: [{ label: '汽车整车', images: [png] }],
  }];
  const issue = (nextSlides: unknown[]) => createArtifactFile({
    format: 'pptx', title: '实测', pptxRequest: request, content: JSON.stringify({ slides: nextSlides }),
  });
  const repaired = await parts((await issue(slides)).artifactId);
  assert.equal(repaired.zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 4);
  assert.match(await repaired.read('ppt/slides/slide2.xml') ?? '', /流程解释应保留/);
  assert.match(await repaired.read('ppt/slides/slide3.xml') ?? '', /200\+ TB/);
  assert.match(await repaired.read('ppt/slides/slide3.xml') ?? '', /<p:pic>/);
  const fixed = await createArtifactFile({
    format: 'pptx', title: '固定页组', pptxRequest: request,
    slidesJson: { cover: { title: '品牌封面' }, body: slides.slice(1, -1), closing: { title: '品牌封底' } },
  });
  assert.equal((await parts(fixed.artifactId)).zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 4);
  await assert.rejects(issue(slides.slice(0, 2)), /需要恰好 4 页/);
  await assert.rejects(issue(slides.map((slide, i) => i === 0 ? { ...slide, layout: 'cover' } : slide)), /须使用 brand_cover/);
  await assert.rejects(issue(slides.map((slide, i) => i === 1 ? { ...slide, zoneRows: [{ zones: [{ kind: 'flow',
    items: [{ label: '流程', tag: '会丢失' }] }] }] } : slide)), /items.tag 不会显示/);
  await assert.rejects(issue(slides.map((slide, i) => i === 2 ? { ...slide, zoneRows: [{ zones: [{ kind: 'stats',
    items: [{ label: '产线覆盖', value: '200+ TB' }] }] }] } : slide)), /标签、数值或单位与原稿不符/);
});

it('Brand Deck 在窄列换行连接流程节点，空间不足时将流程排到独立行', async () => {
  const flow = { kind: 'flow', title: '战略流程', items: ['发现机会', '明确约束', '协同决策', '检查反馈'] };
  const banner = { kind: 'banner', title: '战略解读', weight: 6 };
  const artifact = await createArtifactFile({
    format: 'pptx', title: '流程',
    slidesJson: { slides: [
      { title: '窄列', layout: 'brand_composite', zoneRows: [{ zones: [{ ...flow, weight: 1 }, banner] }] },
      { title: '让出一行', layout: 'brand_composite', zoneRows: [
        { weight: 0.5, zones: [{ ...flow, weight: 0.5 }, banner] },
        { weight: 6, zones: [{ ...banner, title: '后续说明' }] },
      ] },
    ] },
  });
  const { read } = await parts(artifact.artifactId);
  for (const index of [1, 2]) {
    const xml = await read(`ppt/slides/slide${index}.xml`) ?? '';
    assert.equal((xml.match(/<a:tailEnd type="triangle"/g) ?? []).length, 3);
    for (const label of [...flow.items, banner.title]) assert.ok(xml.includes(label));
    const lines = [...xml.matchAll(/<a:ext cx="(\d+)" cy="(\d+)"\/>[\s\S]*?<a:tailEnd type="triangle"/g)];
    assert.equal(lines.length, 3);
    for (const line of lines) {
      const transforms = [...line[0].matchAll(/<a:ext cx="(\d+)" cy="(\d+)"/g)];
      const [, width, height] = transforms.at(-1)!;
      assert.equal(index === 1 ? width : height, '0');
      assert.notEqual(index === 1 ? height : width, '0');
    }
  }
});

it('原稿指标只显示一次，保留指标说明及同数值的不同指标', async () => {
  const request = await preparePptxRequest('生成一页 Brand Deck PPTX', []);
  assert.ok(request);
  request.sourcePages = [20];
  request.evidence = [{ page: 20, text: '', logos: [], metrics: [
    { label: '制造项目', value: '1,000+' },
    { label: '重点行业', value: '10 大' },
  ] }];
  const artifact = await createArtifactFile({
    format: 'pptx', title: '证据', pptxRequest: request,
    slidesJson: { slides: [{ title: '证据', layout: 'brand_composite', zoneRows: [
      { zones: [{ kind: 'cards', title: '重复指标区', items: [
        { label: '制造项目', value: '１０００＋' },
        { label: '重点行业：10大' },
      ] }] },
      { zones: [{ kind: 'cards', title: '案例', items: [
        { label: '制造项目', detail: '1000+', tag: '包含存量项目和试点' },
        { label: '员工人数', value: '1000+' },
      ] }] },
    ] }] },
  });
  const xml = await (await parts(artifact.artifactId)).read('ppt/slides/slide1.xml') ?? '';
  assert.equal((xml.match(/<a:t>1,000\+<\/a:t>/g) ?? []).length, 1);
  assert.equal((xml.match(/<a:t>10 大<\/a:t>/g) ?? []).length, 1);
  assert.equal((xml.match(/<a:t>1000\+<\/a:t>/g) ?? []).length, 1);
  assert.match(xml, /包含存量项目和试点/);
  assert.match(xml, /员工人数/);
  assert.doesNotMatch(xml, /重复指标区|重点行业：10大|１０００＋/);
  assert.doesNotMatch(artifact.previewContent ?? '', /重复指标区/);
});

it('来源指标在说明卡片中改写成句子时去掉复述的数值并保留语境', async () => {
  const request = await preparePptxRequest('生成一页 Brand Deck PPTX', []);
  assert.ok(request);
  request.sourcePages = [20];
  request.evidence = [{ page: 20, text: '', logos: [], metrics: [
    { label: '制造研发专项', value: '20+' },
    { label: '高端制造重点行业', value: '10 大' },
    { label: '头部工业集团客户', value: '350+' },
    { label: '工业数据积累', value: '200+ TB' },
    { label: '制造协作项目', value: '20' },
  ] }];
  const artifact = await createArtifactFile({
    format: 'pptx', title: '证据', pptxRequest: request,
    slidesJson: { slides: [{ title: '证据', layout: 'brand_composite',
      subtitle: '已投入20+项制造研发专项', zoneRows: [
      { zones: [{ kind: 'cards', title: '案例', items: [
        { label: '制造研发专项', value: '20+项' },
        { label: '项目情况', detail: '承接20+项制造研发专项，支持移动机器人联调。' },
        { label: '行业覆盖', detail: '深耕十大高端制造行业350+头部集团' },
        { label: '数据平台', detail: '已归档200+ TB工业数据供研发复盘' },
        { label: '联合验证', detail: '本次投入20+台机器人，已通过验收。' },
        { label: '设备与预算', detail: '制造协作项目投入20 万元并使用20台设备。制造研发专项承接20+项并投入20+台机器人。工业数据积累实测传输速率200+ TB/s。' },
      ] }] },
    ] }] },
  });
  const xml = await (await parts(artifact.artifactId)).read('ppt/slides/slide1.xml') ?? '';
  for (const text of ['承接制造研发专项', '支持移动机器人联调', '深耕高端制造行业', '头部集团', '已归档工业数据供研发复盘',
    '投入20+台机器人']) assert.ok(xml.includes(text), text);
  assert.doesNotMatch(xml, /承接20\+|十大高端制造|350\+头部|归档200\+/);
  assert.doesNotMatch(xml, /20\+项/);
  assert.match(xml, /已投入制造研发专项/);
  for (const text of ['投入20 万元并使用20台设备', '制造研发专项承接并投入20+台机器人', '实测传输速率200+ TB/s']) {
    assert.ok(xml.includes(text), text);
  }
});

it('Brand Deck 保留多区原生对象，并仅在明确选择品牌时嵌入配置的素材', async (t) => {
  const brandDir = mkdtempSync(join(tmpdir(), 'agentpod-brand-test-'));
  const previous = process.env.AGENTPOD_EPICHUST_ASSET_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENTPOD_EPICHUST_ASSET_DIR;
    else process.env.AGENTPOD_EPICHUST_ASSET_DIR = previous;
    rmSync(brandDir, { recursive: true, force: true });
  });
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jsgUAAAAASUVORK5CYII=', 'base64');
  for (const file of ['logo', 'cover-slogan', 'closing-slogan']) writeFileSync(join(brandDir, `${file}.png`), image);
  process.env.AGENTPOD_EPICHUST_ASSET_DIR = brandDir;
  const slides = [
    { layout: 'brand_cover', title: '品牌封面', statement: '可编辑的开场文字' },
    { layout: 'brand_composite', title: '多区架构', quote: '复用共同底座', zoneRows: [
      { zones: [{ kind: 'stats', items: [{ label: '已完成', value: '20+' }] }] },
      { weight: 3, zones: [
        { kind: 'flow', title: '业务流程', items: [{ label: '接入' }, { label: '执行' }] },
        { kind: 'logo_wall', title: '客户分组', items: [{ label: '汽车', detail: '客户名称' }] },
      ] },
    ] },
    { layout: 'brand_closing', title: '品牌封底', items: [{ label: '第一项', detail: '回顾内容' }] },
  ];
  const artifact = await createArtifactFile({
    format: 'pptx', title: '业务计划', slidesJson: JSON.stringify({ brand: 'epichust', footer: '内部资料', slides }),
  });
  const { zip, read } = await parts(artifact.artifactId);
  assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 3);
  const cover = await read('ppt/slides/slide1.xml') ?? '';
  const composite = await read('ppt/slides/slide2.xml') ?? '';
  const closing = await read('ppt/slides/slide3.xml') ?? '';
  assert.match(cover, /可编辑的开场文字/);
  assert.match(cover, /封面书法标语/);
  assert.match(composite, /<p:sp>/);
  assert.match(composite, /<a:tailEnd type="triangle"/);
  for (const value of ['20+', '接入', '执行', '客户名称', '复用共同底座', '内部资料']) assert.ok(composite.includes(value));
  assert.match(closing, /回顾内容/);
  assert.match(closing, /封底书法标语/);
  assert.match(composite, /品牌标志/);
  assert.ok(zip.file(/^ppt\/media\/.*\.png$/).length >= 3);
  assert.match(artifact.previewContent ?? '', /客户名称/);

  const unbranded = await createArtifactFile({
    format: 'pptx', title: '只套用配色', slidesJson: JSON.stringify({ theme: 'epichust', slides: slides.slice(0, 1) }),
  });
  assert.equal((await parts(unbranded.artifactId)).zip.file(/^ppt\/media\/.*\.png$/).length, 0);
  await assert.rejects(createArtifactFile({
    format: 'pptx', title: '空区块', slidesJson: JSON.stringify({ slides: [{ layout: 'brand_composite' }] }),
  }), /需要 1–5 个 zoneRows/);
});

it('会话生成演示文稿时选择更新后的内置技能并返回可下载 PPTX', async () => {
  const prompt = '把之前的会议纪要转成一份演示文稿';
  assert.equal(fastRoute({ prompt, tables: [], docs: [] })?.target, 'native');
  const requests: string[] = [];
  const model = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString());
    const args = {
      format: 'pptx', title: '会议决策',
      deck: { theme: 'navy', slides: [{ layout: 'viewpoint', title: '先确认交期', statement: '交付日期待确认' }] },
    };
    const message = requests.length === 1
      ? { tool_calls: [{ id: 'deck-1', type: 'function', function: { name: 'create_artifact', arguments: JSON.stringify(args) } }] }
      : { content: '已生成会议决策演示文稿。' };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  try {
    const events: StreamEvent[] = [];
    await runHarnessSession({
      prompt,
      history: [{ role: 'assistant', content: '会议纪要已经整理。' }],
      settings: {
        lightweight: { provider: 'local', modelId: 'scripted', baseUrl },
        escalation: { provider: 'local', modelId: 'scripted', baseUrl },
        sqlErrorThreshold: 2, maxSteps: 3, autoEscalate: false, disableDag: true,
      },
      emit: event => events.push(event),
    });
    assert.match(requests[0], /整份统一主题/);
    assert.match(requests[0], /compare≤2.*stats≤4.*timeline≤7/);
    assert.match(requests[0], /"deck":\{"type":"object"/);
    const artifact = events.find(event => event.type === 'artifact')?.artifact;
    assert.ok(artifact);
    assert.equal(artifact.format, 'pptx');
    assert.match(artifact.downloadUrl, /\/api\/artifacts\/.+\/download$/);
    assert.match(await (await parts(artifact.artifactId)).read('ppt/slides/slide1.xml') ?? '', /交付日期待确认/);
  } finally {
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});

it('#451 回读两份原件第 4 页，用验收退回稿重放缺版式与缺标题', async () => {
  const evidence = await JSZip.loadAsync(readFileSync(new URL('./fixtures/451.zip', import.meta.url)));
  const page4 = async (arm: string) => {
    const zip = await JSZip.loadAsync(await evidence.file('PPTX-画像' + arm + '.pptx')!.async('nodebuffer'));
    const xml = await zip.file('ppt/slides/slide4.xml')!.async('text');
    return [...xml.matchAll(/<a:t>(.*?)<\/a:t>/gs)].map(m => m[1]);
  };
  const off = await page4('关');
  assert.deepEqual(off, ['风险清单：三项须在班前会当场确认', '04']);
  const on = await page4('开');
  assert.equal(on[0], '第 4 页');
  // 最终稿没有留存工具入参。实际退回稿的首尾页同样未指定 layout，末页有四项。
  const { deck } = JSON.parse(await evidence.file('on-18.json')!.async('text'));
  const make = async (slides: unknown[]) => {
    const result = await createArtifactFile({ format: 'pptx', title: '班前会', slidesJson: { slides } });
    return parts(result.artifactId);
  };
  const replay = await make(deck.slides);
  for (const [i, page] of deck.slides.entries()) {
    const xml = await replay.read(`ppt/slides/slide${i + 1}.xml`) ?? '';
    for (const item of page.items ?? []) {
      for (const field of [item.label, item.value, item.detail, item.tag].filter(Boolean)) assert.ok(xml.includes(field), field);
    }
    if (page.statement) assert.ok(xml.includes(page.statement));
  }
  const fixed = await make([...deck.slides.slice(0, 3),
    { title: on[0], statement: on[1], bullets: on.slice(2, -1) }]);
  const xml = await fixed.read('ppt/slides/slide4.xml') ?? '';
  assert.doesNotMatch(xml, /第 4 页/);
  for (const field of on.slice(1, -1)) assert.ok(xml.includes(field), field);
  await assert.rejects(make([deck.slides[0], { items: ['缺少题目'] }]), /缺少 title/);
  await assert.rejects(make([{ title: '风险', items: [{}] }]), /空白项目/);
  const mixed = await make([{ title: '班次', layout: 'stats', statement: '暂缓放行',
    items: [{ label: '待判', value: '四十件' }], bullets: ['班次未结束'] }]);
  assert.match(await mixed.read('ppt/slides/slide1.xml') ?? '', /暂缓放行.*班次未结束.*待判.*四十件/s);
});

it('超容量优先换网格，仍超限则顺序续页，保留指定页数与公式边界', async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ label: '工序' + i, value: i + '件' }));
  const slides = [
    { title: '损失对比', layout: 'compare', items: items.slice(0, 3) },
    { title: '完成情况', layout: 'stats', items: items.slice(0, 5) },
    { title: '产量', layout: 'data_columns', items },
    { title: '复检', layout: 'timeline', bullets: ['抽样', '测量', '签字'] },
    { title: '流程', layout: 'image_hero', visuals: [{ steps: items.slice(0, 6).map(item => item.label) }] },
  ];
  const make = (count?: number) => createArtifactFile({ format: 'pptx', title: '班次', slidesJson: { slides },
    pptxRequest: count ? { count, branded: false, docs: [], evidence: [], sourcePages: [] } : undefined });
  const { zip, read } = await parts((await make()).artifactId);
  assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, 6);
  const labels = async (i: number) => (await read(`ppt/slides/slide${i}.xml`) ?? '').replace(/<[^>]+>/g, '').match(/工序\d/g) ?? [];
  const all = items.map(item => item.label);
  assert.deepEqual(await labels(1), all.slice(0, 3));
  assert.deepEqual(await labels(2), all.slice(0, 5));
  assert.deepEqual([...(await labels(3)), ...(await labels(4))], all);
  assert.match(await read('ppt/slides/slide4.xml') ?? '', /产量（续）/);
  assert.match(await read('ppt/slides/slide5.xml') ?? '', /抽样.*测量.*签字/s);
  assert.deepEqual(await labels(6), all.slice(0, 6));
  await assert.rejects(make(5), /恰好 5 页/);
  await assert.rejects(createArtifactFile({ format: 'pptx', title: '计算',
    slidesJson: { slides: [{ layout: 'formula', items }] } }), /formula.*5 个项目/);
});

it('要点有长有短时按行数分配高度，不压到下一条；都短时版式不变', async () => {
  const long = '三个成品批次合计在库五百二十件可以立即隔离，其中一个批次存在退货口径待核，另一个批次的口头说法与发货记录对不上，在核实之前先按系统记录执行，并同步通知仓库盘点实物。';
  const boxes = async (bullets: string[]) => {
    const { read } = await parts((await createArtifactFile({ format: 'pptx', title: '要点', slidesJson: JSON.stringify([{ layout: 'content', title: '要点', bullets }]) })).artifactId);
    const xml = await read('ppt/slides/slide1.xml') ?? '';
    return [...xml.matchAll(/<p:sp>.*?<\/p:sp>/gs)].map((m) => m[0]).filter((x) => /<a:t>[^<]*条/.test(x) || x.includes('三个成品批次')).map((x) => ({
      y: Number(/<a:off x="\d+" y="(\d+)"/.exec(x)![1]) / 914400, h: Number(/<a:ext cx="\d+" cy="(\d+)"/.exec(x)![1]) / 914400, size: Number(/sz="(\d+)"/.exec(x)![1]) / 100 }));
  };
  const short = await boxes(['一条', '二条', '三条']);
  assert.deepEqual(short.map((b, i) => +(b.y - short[0].y - i * 0.73).toFixed(2)), [0, 0, 0]);
  const mixed = await boxes([long + long, '二条', '三条']);
  assert.equal(mixed.length, 3);
  assert.ok(mixed[0].h > 0.95, '四行文字要有四行的高度：' + mixed[0].h);
  assert.ok(mixed.slice(1).every((b, i) => b.y >= mixed[i].y + mixed[i].h));
  const full = await boxes(Array.from({ length: 6 }, (_, i) => i + 1 + '条' + long + long));
  assert.ok(full[0].size < 16 && full.at(-1)!.y + full.at(-1)!.h < 7, '放不下时缩小字号，不超出页面');
});
