/**
 * 长调研会议纪要流水线：支持 md / txt / docx / pdf / json 五种上传格式的转写。
 *
 * 背景：上传解析是为"文档问答"设计的，会保留文档结构而不是转写结构——
 *  JSON 被缩进成多行后，`"speaker": "张三"` 会被当成"说话人：内容"，说话人变成 `"speaker"`、`"text"`，
 *  而且没有任何告警；Markdown 的 **张三** 带着星号认不出；DOCX 三列表格被拆成每格一段，说话人丢进正文。
 * 这些测试走"真实上传解析 → 预处理"的完整链路（不是只测规范化函数），并且锁住几个误判防线。
 * 文档存储按 cwd 在模块加载时定位，所以先切到临时目录再动态导入。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const origCwd = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mtfmt-'));
process.chdir(tmp);
process.env.AGENTPOD_GLOSSARY_FILE = path.join(tmp, 'g.json');
const { ingestDocumentBuffer, getDocumentContexts } = await import('../server/docParser.ts');
const { preprocessTranscript } = await import('../server/meeting/preprocess.ts');
const { normalizeTranscriptSource, parseJsonLenient } = await import('../server/meeting/normalize.ts');
after(() => {
  process.chdir(origCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

// 8 条发言、3 位说话人（转写解析要求同一说话人重复出现，太短的样本会被保守地判成"段落"）
const TURNS: [string, string, string][] = [
  ['张三', '00:00:10', '我们现在的排产是手工在 Excel 里做的，每周要花两天。'],
  ['李四', '00:01:05', '这个能不能和 MES 对接？我们担心数据对不上。'],
  ['张三', '00:02:30', '最痛的是插单，一插单整个计划都要重排。'],
  ['王五', '00:03:40', '我们希望下个月先做一个看板，先能看见就行。'],
  ['李四', '00:04:50', '数据口径要先统一，不然看板没有意义。'],
  ['张三', '00:06:05', '工单状态我们每周对一次。'],
  ['王五', '00:07:20', '行动项我来跟进，下周给你们排期。'],
  ['李四', '00:08:30', '同意，先从排产看板开始。'],
];
const SPEAKERS = ['张三', '李四', '王五'];

/** 走真实上传解析，再走预处理 */
async function viaUpload(buf: Buffer | string, name: string) {
  const sum = await ingestDocumentBuffer(Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8'), name);
  const doc = getDocumentContexts([sum.docId])[0];
  return { doc, ...preprocessTranscript({ text: doc.fullText, fileName: name }) };
}
const allText = (chunks: { rawText: string }[]) => chunks.map((c) => c.rawText).join('\n');
/** 每条发言的原话都必须完整保留在切片原文里（规范化只改排版，不改内容） */
function assertContentKept(chunks: { rawText: string }[]) {
  const text = allText(chunks);
  for (const [, , c] of TURNS) assert.ok(text.includes(c), `发言内容丢失或被改动：${c}`);
}
function assertStructured(m: { structure: { kind: string; speakers: string[]; hasTimestamps: boolean } }) {
  assert.equal(m.structure.kind, 'structured');
  assert.deepEqual([...m.structure.speakers].sort(), [...SPEAKERS].sort());
  assert.equal(m.structure.hasTimestamps, true);
}

describe('TXT / PDF：标准写法不被改动', () => {
  it('标题行式 txt：文本原样不变、没有多余说明', () => {
    const src = TURNS.map(([n, t, c]) => `${n} ${t}\n${c}`).join('\n\n');
    const r = normalizeTranscriptSource(src, { fileName: 'a.txt' });
    assert.equal(r.text, src);
    assert.deepEqual(r.notes, []);
  });
  it('PDF 上传解析的产物（「### 第 N 页」分页 + 跨行折行）：规范化不改动，仍识别为结构化转写', () => {
    // 与 docParser 的 PDF 输出同形：每页一个标题，发言内容按版面折行。预处理会先剥掉页标题
    const pages = [
      ['### 第 1 页', ...TURNS.slice(0, 4).map(([n, t, c]) => `${n} ${t}\n${c.slice(0, 10)}\n${c.slice(10)}`)].join('\n'),
      ['### 第 2 页', ...TURNS.slice(4).map(([n, t, c]) => `${n} ${t}\n${c}`)].join('\n'),
    ].join('\n\n');
    const { manifest, chunks } = preprocessTranscript({ text: pages, fileName: 'a.pdf' });
    assertStructured(manifest);
    assert.ok(!allText(chunks).includes('### 第'), '页标题应被剥掉');
    assert.ok(!manifest.warnings.some((w) => w.includes('规范化')), 'PDF 标准写法不应触发规范化');
  });
  it('自带的 meeting-text.pdf 走真实 PDF 解析后能读到页文本（文档问答用样例，非逐句转写）', async () => {
    const buf = fs.readFileSync(path.join(fixtures, 'meeting-text.pdf'));
    const { doc } = await viaUpload(buf, 'meeting-text.pdf');
    assert.match(doc.fullText, /### 第 1 页/);
  });
});

describe('Markdown', () => {
  const md = (fmt: (n: string, t: string, c: string) => string) =>
    '# 调研会议\n\n## 议题一：排产\n\n' + TURNS.map(([n, t, c]) => fmt(n, t, c)).join('\n\n');

  it('**加粗说话人** + 时间在后、正文另起一行', async () => {
    const { manifest, chunks } = await viaUpload(md((n, t, c) => `**${n}** ${t}\n\n${c}`), 'a.md');
    assertStructured(manifest);
    assert.ok(!manifest.structure.speakers.some((s) => s.includes('*')), '说话人名里不应带星号');
    assertContentKept(chunks);
  });
  it('**加粗**：内容 同行写法', async () => {
    const { manifest, chunks } = await viaUpload(md((n, _t, c) => `**${n}**：${c}`), 'b.md');
    assert.equal(manifest.structure.kind, 'structured');
    assert.deepEqual([...manifest.structure.speakers].sort(), [...SPEAKERS].sort());
    assertContentKept(chunks);
  });
  it('`反引号时间` + > 引用块正文', async () => {
    const { manifest, chunks } = await viaUpload(md((n, t, c) => `**${n}** \`${t}\`\n> ${c}`), 'c.md');
    assertStructured(manifest);
    assert.ok(!allText(chunks).includes('> '), '引用块前缀应被去掉');
    assertContentKept(chunks);
  });
  it('列表项「- 说话人（时间）：内容」', async () => {
    const { manifest, chunks } = await viaUpload('# 调研\n\n' + TURNS.map(([n, t, c]) => `- ${n}（${t}）：${c}`).join('\n'), 'd.md');
    assertStructured(manifest);
    assertContentKept(chunks);
  });
  it('防线：普通会议笔记里的「- 结论：…」不会被当成说话人', () => {
    const notes = '# 会议笔记\n\n- 结论：先做看板\n- 结论：口径统一\n- 风险：数据对不上\n- 风险：人手不足\n- 待办：下周排期\n';
    const r = normalizeTranscriptSource(notes, { fileName: 'notes.md' });
    assert.equal(r.text, notes);
    assert.deepEqual(r.notes, []);
  });
  it('防线：纯加粗小标题（无冒号无时间）不动', () => {
    const src = '**一、现状**\n\n手工排产。\n\n**二、痛点**\n\n插单。';
    assert.equal(normalizeTranscriptSource(src, { fileName: 'h.md' }).text, src);
  });
  it('txt 也识别「说话人（时间）：内容」', async () => {
    const { manifest, chunks } = await viaUpload(TURNS.map(([n, t, c]) => `${n}（${t}）：${c}`).join('\n'), 'e.txt');
    assertStructured(manifest);
    assertContentKept(chunks);
  });
});

/** 最小 docx：段落 + 表格（一个单元格一段，与真实上传解析一致） */
async function makeDocx(body: string) {
  const z = new JSZip();
  z.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`);
  return Buffer.from(await z.generateAsync({ type: 'nodebuffer' }));
}
const wp = (t: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`;
const tbl = (rows: string[][]) =>
  `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${wp(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

describe('DOCX', () => {
  it('段落式：「说话人 时间」一行、内容下一段', async () => {
    const buf = await makeDocx(wp('调研会议', 'Heading1') + TURNS.map(([n, t, c]) => wp(`${n} ${t}`) + wp(c)).join(''));
    const { manifest, chunks } = await viaUpload(buf, 'a.docx');
    assertStructured(manifest);
    assertContentKept(chunks);
  });
  it('三列表格（时间 | 说话人 | 内容）：说话人不再落进正文', async () => {
    const buf = await makeDocx(tbl([['时间', '说话人', '内容'], ...TURNS.map(([n, t, c]) => [t, n, c])]));
    const { manifest, chunks } = await viaUpload(buf, 'b.docx');
    assertStructured(manifest);
    assert.ok(manifest.warnings.some((w) => w.includes('分行排版')), '应说明做过合并');
    assertContentKept(chunks);
    // 说话人名不应再作为独立的短行混在正文里
    assert.ok(!chunks.some((c) => /\n张三\n/.test(c.rawText)), '说话人名不应作为独立行残留在正文');
  });
  it('三列表格（说话人 | 时间 | 内容）也能识别', async () => {
    const buf = await makeDocx(tbl(TURNS.map(([n, t, c]) => [n, t, c])));
    const { manifest, chunks } = await viaUpload(buf, 'c.docx');
    assertStructured(manifest);
    assertContentKept(chunks);
  });
  it('防线：只有"时间 + 短回复"（没有说话人列）不会把短回复当成说话人', () => {
    const src = ['00:00:10', '好的', '', '00:00:20', '嗯嗯', '', '00:00:30', '对', '', '00:00:40', '可以'].join('\n');
    const r = normalizeTranscriptSource(src, { fileName: 'x.docx' });
    assert.equal(r.text, src);
    assert.deepEqual(r.notes, []);
  });
  it('防线：时间出现不足 3 次时不做表格合并', () => {
    const src = ['00:00:10', '张三', '这是内容。', '', '00:00:20', '李四', '这是内容二。'].join('\n');
    assert.equal(normalizeTranscriptSource(src, { fileName: 'x.docx' }).text, src);
  });
});

describe('JSON', () => {
  const J = (o: unknown) => JSON.stringify(o);

  it('数组 [{speaker, start(秒), text}]：说话人不再是 "speaker" 之类的键名', async () => {
    const { manifest, chunks } = await viaUpload(J(TURNS.map(([n, , c], i) => ({ speaker: n, start: i * 60 + 10, text: c }))), 'a.json');
    assertStructured(manifest);
    assert.ok(!manifest.structure.speakers.some((s) => /["_]|speaker|text|start/i.test(s)), `说话人混入键名：${manifest.structure.speakers}`);
    assertContentKept(chunks);
    assert.ok(manifest.warnings.some((w) => w.includes('JSON 转写已展开') && w.includes('按秒换算')));
  });
  it('{segments:[{speaker,start_time:"HH:MM:SS",content}]}：字符串时间原样保留，顶层标题不进正文', async () => {
    const { manifest, chunks } = await viaUpload(
      J({ title: '制枢调研', segments: TURNS.map(([n, t, c]) => ({ speaker: n, start_time: t, content: c })) }),
      'b.json'
    );
    assertStructured(manifest);
    assert.ok(allText(chunks).includes('张三 00:00:10'));
    assert.ok(!allText(chunks).includes('制枢调研'));
    assert.ok(manifest.warnings.some((w) => w.includes('不会进入纪要')), '应说明其它字段不会进入纪要');
  });
  it('嵌套 paragraphs → sentences，begin_ms 按毫秒换算', async () => {
    const { manifest, chunks } = await viaUpload(
      J({ data: { paragraphs: TURNS.map(([n, , c], i) => ({ speaker_name: n, begin_ms: i * 65000, sentences: [{ text: c }] })) } }),
      'c.json'
    );
    assertStructured(manifest);
    assertContentKept(chunks);
    assert.ok(allText(chunks).includes('李四 00:01:05'), '65000 毫秒应换算成 00:01:05');
    assert.ok(manifest.warnings.some((w) => w.includes('按毫秒换算')));
  });
  it('字段名没说明单位：数值超过 24 小时的秒数时按毫秒推断，并在说明里写明依据', async () => {
    const { manifest } = await viaUpload(J(TURNS.map(([n, , c], i) => ({ speaker: n, time: i * 65000, text: c }))), 'd.json');
    assertStructured(manifest);
    assert.ok(manifest.warnings.some((w) => w.includes('按毫秒换算') && w.includes('依据数值大小推断')));
  });
  it('说话人是数字编号：转成「发言人N」', async () => {
    const { manifest } = await viaUpload(J(TURNS.map(([n, t, c]) => ({ spk: SPEAKERS.indexOf(n) + 1, start: t, text: c }))), 'e.json');
    assert.equal(manifest.structure.kind, 'structured');
    assert.deepEqual([...manifest.structure.speakers].sort(), ['发言人1', '发言人2', '发言人3']);
  });
  it('只有少数发言带说话人：忽略说话人并说明，避免张冠李戴', () => {
    const segs = TURNS.map(([n, t, c], i) => (i < 2 ? { speaker: n, start: t, text: c } : { start: t, text: c }));
    const r = normalizeTranscriptSource(J(segs), { fileName: 'f.json' });
    assert.ok(r.notes.some((n) => n.includes('已忽略说话人信息')));
    assert.ok(!r.text.includes('张三 00:00:10'));
  });
  it('没有发言列表（纯字符串数组）：提取全部文本、丢弃字段名，并如实说明', async () => {
    const { manifest, chunks } = await viaUpload(J(TURNS.map(([, , c]) => c)), 'g.json');
    assert.equal(manifest.structure.kind, 'paragraphs');
    assert.ok(!allText(chunks).includes('['), '不应残留 JSON 括号');
    assert.ok(manifest.warnings.some((w) => w.includes('没有识别出"说话人 + 文本"')));
    assertContentKept(chunks);
  });
  it('整篇文本放在一个字段里（{text: "张三 00:00:10\\n…"}）：展开后照常识别说话人', async () => {
    const whole = TURNS.map(([n, t, c]) => `${n} ${t}\n${c}`).join('\n\n');
    const { manifest } = await viaUpload(J({ text: whole }), 'h.json');
    assertStructured(manifest);
  });
  it('无法解析的 JSON：如实告警，不假装识别', async () => {
    const r = normalizeTranscriptSource('{"a": [1, 2,', { fileName: 'bad.json' });
    assert.ok(r.notes.some((n) => n.includes('无法解析')));
  });
  it('JSON 里没有任何文本：返回空文本并说明（预处理会报"转写内容为空"）', () => {
    const r = normalizeTranscriptSource(J({ a: 1, b: [2, 3] }), { fileName: 'n.json' });
    assert.equal(r.text, '');
    assert.ok(r.notes.some((n) => n.includes('没有找到任何文本')));
    assert.throws(() => preprocessTranscript({ text: J({ a: 1 }), fileName: 'n.json' }), /内容为空/);
  });
});

describe('JSON 被上传解析截断后的恢复', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ speaker: SPEAKERS[i % 3], start: i * 30, text: `第 ${i} 条发言：排产与插单的情况说明。` }));
  const full = JSON.stringify(many, null, 2);

  it('parseJsonLenient：拦腰截断后保留所有完整的发言，丢掉被截断的那一条', () => {
    const cut = full.slice(0, Math.floor(full.length * 0.55));
    const r = parseJsonLenient(cut)!;
    assert.equal(r.recovered, true);
    const arr = r.value as { text: string }[];
    assert.ok(arr.length > 10 && arr.length < 60);
    assert.ok(arr.every((x) => typeof x.text === 'string' && x.text.endsWith('说明。')), '不应出现被截断的半条发言');
  });
  it('字符串内的括号和转义不会干扰恢复', () => {
    const tricky = '[{"text": "含有 } 和 ] 与 \\" 引号", "speaker": "张三"}, {"text": "第二条", "speaker": "李四"}, {"text": "被截';
    const r = parseJsonLenient(tricky)!;
    assert.equal(r.recovered, true);
    assert.equal((r.value as unknown[]).length, 2);
  });
  it('括号不匹配（不是被截断而是本身有问题）：不乱恢复', () => {
    assert.equal(parseJsonLenient('{"a": [1, 2}'), undefined);
  });
  it('端到端：超长 JSON 经上传截断标记 → 预处理，既恢复发言又保留截断告警', () => {
    const cut = full.slice(0, Math.floor(full.length * 0.55)) + '\n\n...（文档较长，已截断保留前 80000 字符）';
    const { manifest, chunks } = preprocessTranscript({ text: cut, fileName: 'long.json' });
    assert.equal(manifest.structure.kind, 'structured');
    assert.deepEqual([...manifest.structure.speakers].sort(), [...SPEAKERS].sort());
    assert.ok(manifest.warnings.some((w) => w.includes('超过 8 万字上限')));
    assert.ok(manifest.warnings.some((w) => w.includes('已按最后一个完整的结构恢复')));
    assert.ok(chunks.length >= 1);
  });
});
