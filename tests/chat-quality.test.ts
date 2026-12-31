import assert from 'node:assert/strict';
import test from 'node:test';
import { grade } from '../datasets/chat/grade.mjs';
import { countWords, qualityProblems, judge } from '../datasets/chat/quality.mjs';

const words = (n: number, seed: string) => Array.from({ length: n }, (_, i) => seed + '论述' + i + '。').join('');
const chapter = (heading: string, body: string, { figure = '甲 乙', takeaway = '' } = {}) =>
  `<section><h2>${heading}</h2><p>${body}</p>${figure && `<figure><svg><text>${figure}</text></svg></figure>`}<aside>${takeaway}</aside><a href="#top">返回目录 ↑</a></section>`;
const page = (...chapters: string[]) => '<html><body>' + chapters.join('') + '</body></html>';
const pieces = { name: '讲座', count: 2, words: 100, chapters: 2 };
const good = [
  chapter('1 · 讲座一：起点', words(20, '起点')), chapter('2 · 讲座一：展开', words(20, '展开')),
  chapter('3 · 讲座二：转折', words(20, '转折')), chapter('4 · 讲座二：收束', words(20, '收束')),
];
const checks = (html: string, options = {}) => qualityProblems(html, options).map((p) => p.check);

test('合格的成品不报问题；每篇单独数字数和章数，不看总数', () => {
  assert.deepEqual(qualityProblems(page(...good), { pieces }), []);
  // 讲座四只有一章、约 3900 字，总字数却够：曾经被当成合格交付
  const short = page(...good.slice(0, 2), chapter('3 · 讲座二：唯一', words(5, '唯一')));
  assert.deepEqual(checks(short, { pieces }), ['words', 'piece-chapters']);
  // 漏标的章节归前一篇，只报漏标；结语不算进最后一篇
  assert.deepEqual(checks(page(...good.slice(0, 3), chapter('4 · 应用', words(20, '应用'))), { pieces }), ['piece-label']);
  assert.deepEqual(checks(page(...good, chapter('5 · 结语', words(20, '回顾'))), { pieces }), []);
  assert.deepEqual(checks(page(...good, chapter('5 · 系列的演变收尾', words(20, '回顾'))), { pieces }), []);
  // 图和结论里的字不计入正文
  assert.equal(countWords('AI 有 3 种'), 4);
});

test('缺图、源码外露、行号残留、写作备注都算不合格', () => {
  assert.deepEqual(checks(page(chapter('一', '正文。', { figure: '' }))), ['figure']);
  // 不必每章都配图：不分篇的全文至少一张，分篇的每篇至少一张
  const bare = (i: number) => chapter(['1 · 讲座一：起点', '2 · 讲座一：展开', '3 · 讲座二：转折', '4 · 讲座二：收束'][i], words(20, '第' + i), { figure: '' });
  assert.deepEqual(checks(page(chapter('一', '正文。'), chapter('二', '另文。', { figure: '' }))), []);
  assert.deepEqual(checks(page(bare(0), good[1], bare(2), good[3]), { pieces }), []);
  assert.deepEqual(qualityProblems(page(good[0], good[1], bare(2), bare(3)), { pieces }).map((p) => [p.check, p.where]), [['figure', '讲座二']]);
  for (const body of ['见 &lt;svg viewBox=', '## 讲座三', '依据在 L143 处', '更像外部记忆-。', '还有[资料-1]'])
    assert.deepEqual(checks(page(chapter('一', body))), ['residue'], body);
  assert.deepEqual(checks(page(chapter('一', '前后——也就是 1–2 年。'))), [], '破折号和范围是正常写法');
  assert.deepEqual(checks(page(chapter('一', '（此处列出其中四项，不做补全）'))), ['notes']);
  // 把整理资料的口吻写给了读者
  assert.deepEqual(checks(page(chapter('一', '资料给出了一张对应表。'))), ['notes']);
  assert.deepEqual(checks(page(chapter('一', '企业要保存原始资料。'))), []);
  // 介绍讲座怎么策划，而不是讲内容
  assert.deepEqual(checks(page(chapter('一', '讲座四建议时长 30 分钟。'))), ['notes']);
  assert.deepEqual(checks(page(chapter('一', '讲座三讲过工具如何扩展认知。'))), []);
  // 读者没参加过素材里的那场讨论
  assert.deepEqual(checks(page(chapter('一', '讨论中提出了三种机制。'))), ['notes']);
  assert.deepEqual(checks(page(chapter('一', '团队在讨论中容易忽略少数意见。'))), []);
});

test('分篇长文的长章要有小标题，单段不能太长；残留的加粗符号要报', () => {
  const one = { ...pieces, count: 1, chapters: 1 };
  // 约 900 字分成 5 段，每段约 180 字
  const paras = ['甲', '乙', '丙', '丁', '戊'].map((k) => words(45, k)).join('</p><p>');
  const subheads = '</p><h3>小标题一</h3><h3>小标题二</h3><p>';
  assert.deepEqual(checks(page(chapter('讲座一', paras)), { pieces: one }), ['layout'], '没有小标题');
  assert.deepEqual(checks(page(chapter('讲座一', subheads + paras)), { pieces: one }), []);
  assert.deepEqual(checks(page(chapter('讲座一', words(80, '长段'))), { pieces: one }), ['layout'], '一段四百多字');
  assert.deepEqual(checks(page(chapter('一', words(80, '长段')))), [], '不是分篇长文时不要求');
  assert.deepEqual(checks(page(chapter('一', '机制三。**思想本身可能完整。'))), ['residue']);
});

test('同章重复和大段跨章照搬要报，偶尔回扣核心观点不报', () => {
  const s = (k: string) => k + '原始信息的价值不仅取决于今天能发现什么也取决于未来。';
  assert.deepEqual(checks(page(chapter('一', s('甲') + '中间。' + '理由是' + s('甲')))), ['repeat'], '嵌在另一句里也算');
  assert.deepEqual(checks(page(chapter('一', s('甲')), chapter('二', s('甲')))), []);
  const many = s('甲') + s('乙') + s('丙');
  assert.deepEqual(checks(page(chapter('一', many), chapter('二', many))), ['repeat', 'repeat', 'repeat']);
});

test('说五个只写三个、结论提到没讲过的论文、漏掉必讲内容', () => {
  assert.deepEqual(checks(page(chapter('一', '至少有五个方向。第一，空间。第二，交互。第三，实时。'))), ['count']);
  assert.deepEqual(checks(page(chapter('一', '共有三个方向。第一，空间。第二，交互。第三，实时。'))), []);
  assert.deepEqual(checks(page(chapter('一', '分为四个模块：输入、推理、控制、输出。需要两个限定。第一，未验证。第二，不必独立。'))), [], '同一句已列全');
  const rows = (n: number) => '原因至少有三种：<table><tr><th>原因</th><th>解释</th></tr>' + '<tr><td>甲</td><td>乙</td></tr>'.repeat(n) + '</table>由此区分两种能力。第一种，表达。第二种，选媒介。';
  assert.deepEqual(checks(page(chapter('一', rows(3)))), [], '表格已列全');
  assert.deepEqual(checks(page(chapter('一', rows(2)))), ['count'], '表格少一行仍要报');
  const items = (names: string[]) => '至少有三种误差。</p>' + names.map((x) => '<p>' + x + '误差：说明。</p>').join('') + '<p>实际含义有两点。第一，少转述。第二，查来源。';
  assert.deepEqual(checks(page(chapter('一', items(['遗漏', '结构', '顺序'])))), [], '逐段列全');
  assert.deepEqual(checks(page(chapter('一', items(['遗漏', '结构'])))), ['count'], '少一段仍要报');
  assert.deepEqual(checks(page(chapter('一', '本章讲 STITCH。', { takeaway: 'STITCH、FLAIR 等论文表明' }))), ['unintroduced']);
  assert.deepEqual(checks(page(...good), { facts: { 起点: '起点论述', 双流: '推理流' } }), ['missing']);
});

test('现有评分器接上成品质量，一类问题只记一次', () => {
  const failed = grade({ must: [], artifact: 'html', quality: {} }, [], page(chapter('一', '## 甲'), chapter('二', '## 乙'))).failed;
  assert.equal(failed.filter((f: string) => f === 'quality-residue').length, 1);
});

test('审核模型的引文由代码核实，对不上的不采用；没写完算失败', async (t) => {
  const reply = (content: string, finish = 'stop') => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }], usage: { total_tokens: 7 } }) + '\n\n');
  const issues = [
    { chapter: 1, quote: '「双流异步…同时听想说」', against: '双流来自另一篇论文', why: '标错' },
    { chapter: 1, quote: '成品里没有这句话', against: '', why: '编造' },
  ];
  const html = page(chapter('一', '双流来自另一篇论文。', { figure: '双流异步 / 2025 / 同时听想说' }));
  const mock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    reply(JSON.stringify({ issues: String(init.body).includes('配图文字') ? issues : [] })));
  const got = await judge(html, { url: 'http://x', model: 'm' });
  assert.deepEqual([got.problems.map((p) => p.check), got.dropped, got.tokens], [['judge-figure'], 1, 14]);
  // 读者验收：给了用户原话才多一次请求，提示里带上原话和受众
  const sent: string[] = [];
  mock.mock.mockImplementation(async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages[0].content as string;
    sent.push(prompt);
    return reply(JSON.stringify({ issues: prompt.includes('目标读者') ? [{ chapter: 1, quote: '双流来自另一篇论文', against: '', why: '没有交代' }] : [] }));
  });
  const read = await judge(html, { url: 'http://x', model: 'm', request: '整理四个讲座', audience: '全体员工' });
  assert.deepEqual(read.problems.map((p) => p.check), ['judge-reader']);
  assert.equal(sent.filter((x) => x.includes('整理四个讲座') && x.includes('全体员工')).length, 1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mock.mock.mockImplementation(async () => reply('{"issues":[', 'length'));
  const failed = assert.rejects(judge(html, { url: 'http://x', model: 'm' }), /没有写完/);
  for (let i = 0; i < 4; i++) { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); t.mock.timers.tick(30_000); }
  await failed;
});

test('版式只统计正文，结论的小标题不能凑数，正文恰好 300 字不报', () => {
  const one = { ...pieces, count: 1, chapters: 1 };
  const layout = (body: string, takeaway = '') => checks(page(chapter('讲座一', body, { takeaway })), { pieces: one }).filter(x => x === 'layout');
  assert.deepEqual(layout('甲'.repeat(300), '<p>' + '乙'.repeat(301) + '</p>'), []);
  assert.deepEqual(layout('甲'.repeat(301)), ['layout']);
  const paragraphs = ['甲', '乙', '丙', '丁'].map(k => k.repeat(200)).join('</p><p>');
  assert.deepEqual(layout(paragraphs, '<h3>附注一</h3><h4>附注二</h4>'), ['layout']);
});

test('配图审查只接受本章图文各自的引文，不串章或反向取证', async (t) => {
  const html = page(chapter('一', '可能转入返修工序', { figure: '确定转入返修工序' }), chapter('二', '复检合格后放行', { figure: '放行数量' }));
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages[0].content as string;
    seen.push(prompt);
    const issues = prompt.startsWith('第1章') && prompt.includes('配图文字') ? [
      { chapter: 1, quote: '确定转入返修工序', against: '可能转入返修工序', why: '可能变确定' },
      { chapter: 1, quote: '放行数量', against: '复检合格后放行', why: '串章' },
      { chapter: 1, quote: '可能转入返修工序', against: '确定转入返修工序', why: '引文颠倒' },
    ] : [];
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ issues }) }, finish_reason: 'stop' }] }) + '\n\n');
  });
  const got = await judge(html, { url: 'http://x', model: 'm' });
  assert.deepEqual([got.problems.length, got.dropped], [1, 2]);
  assert.match(got.problems[0].detail, /可能变确定/);
  assert.ok(seen.some(s => s.includes('不同的章')));
});
