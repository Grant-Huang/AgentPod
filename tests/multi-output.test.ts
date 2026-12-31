/**
 * 一份定稿输出多种格式：格式识别、分页、Excel 内容，以及从提问到四个文件的完整任务。
 * 模型是本地假服务，不验证真实模型压缩页面的质量，也不验证 Office 里的排版效果。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import type { GeneratedArtifact, ModelEndpointConfig, StreamEvent, UploadedDocumentContext } from '../src/shared/types.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multioutput-'));
process.chdir(dir);
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));

const { chapterBudget, documentOutput, documentOutputs, writingPlan } = await import('../server/exec/documentPlan.ts');
const { buildSlides, buildWorkbook, draftTables, parseSlidePages } = await import('../server/exec/outputs.ts');
const { dataTables } = await import('../server/exec/dataMaterials.ts');
const { buildAck } = await import('../server/exec/router.ts');
const { createArtifactFile, getStoredArtifact } = await import('../server/artifacts.ts');
const { NativeRunner } = await import('../server/exec/runners.ts');
const { TaskManager } = await import('../server/exec/tasks.ts');
const { createSampleWorkbook } = await import('../server/excelToSql.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const book = await createSampleWorkbook('ecommerce');
const table = book.tables[0].tableName;
const TABLE = '| 产线 | 停机 |\n| --- | --- |\n| A | 12 |\n| =1+1 | 007 |';

let llm: Server;
let slides = '';
let asked: string[] = [];
let endpoint: ModelEndpointConfig;
before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const text = JSON.parse(raw).messages.at(-1).content as string;
    asked.push(text);
    const content =
      text.includes('{"queries":[{"purpose"') ? JSON.stringify({ queries: [{ purpose: '各区域订单', sql: 'SELECT region AS 区域, COUNT(*) AS 订单数 FROM "' + table + '" GROUP BY region' }] })
      : text.includes('压缩成演示页') ? slides
      : text.includes('"alternatives"') ? '{"audience":"管理层","purpose":"决策","thesis":"先治停机","thread":"","alternatives":[]}'
      : text.includes('通读以上全文') ? '{"gist":"先治停机"}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '来源说明', quote: text.split('\n').find((l) => l.startsWith('来源：'))?.slice(0, 40) ?? '', caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('{"problems"') ? '{"problems":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}'
      : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('这一章实际得出的结论') ? '{"chapters":[{"n":1,"claim":"a","from":"无","points":["x"]},{"n":2,"claim":"b","from":"无","points":["y"]}]}'
      : text.includes('只列大纲') ? '{"title":"订单报告","outline":[{"heading":"现状","focus":"数据","claim":"已停机","doc":1,"line":1,"cards":[1]},{"heading":"要求","focus":"条款","claim":"有要求","because":"已停机","doc":1,"line":1,"cards":[1]}]}'
      : (text.includes('只写第 1 章') ? '现状里共 12 单[资料1]。\n\n' + TABLE : '要求如此[资料1]。') + '\n\n> 结论：如此[资料1]。';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  const port = await new Promise<number>((r) => llm.listen(0, '127.0.0.1', () => r((llm.address() as { port: number }).port)));
  endpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + port + '/v1' };
});
after(() => {
  llm.closeAllConnections();
  llm.close();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { asked = []; slides = '{"pages":[{"title":"单量集中","points":["共 12 单","共 99 单"]}]}'; });

const slideText = async (id: string) => {
  const zip = await JSZip.loadAsync(getStoredArtifact(id)!.buffer);
  const read = async (re: RegExp) => (await Promise.all(zip.file(re).map((f) => f.async('string')))).join('\n').replace(/<[^>]*>/g, ' ');
  return { pages: await read(/^ppt\/slides\/slide\d+\.xml$/), notes: await read(/^ppt\/notesSlides\/.*\.xml$/), count: zip.file(/^ppt\/slides\/slide\d+\.xml$/).length };
};
const open = async (buffer: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer as never); return wb; };

async function run(prompt: string) {
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint };
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({
    conversationId: 'c' + Math.random(), messageId: 'm', tier: 'native', prompt,
    input: { prompt, settings, docIds: [], history: [], workbookId: book.workbookId, contextConfig: { customInstructions: '', disabledTables: [], tableNotes: {}, historyWindow: 6 } },
  });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  const files = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []));
  return { files, of: (f: GeneratedArtifact['format']) => files.find((a) => a.format === f)!, said: events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('') };
}

it('识别多种格式：并列和追加才算多份，替换、输入文件、话题里的格式不算', () => {
  const cases: [string, string][] = [
    ['写一份报告，同时输出 html、word 和 PPT', 'html,word,presentation'],
    ['写一份行业报告，html 和 word 各一份', 'html,word'],
    ['写一份报告，html格式，再配一份 Excel 数据表', 'html,xlsx'],
    ['写一份报告，输出 HTML+Word+PPT+Excel', 'html,word,presentation,xlsx'],
    ['生成 html 报告，改成 word 和 ppt', 'word,presentation'],
    ['写一份报告，html、word 和 PPT。不要PPT了', 'html,word'],
    ['从MES取数写一份停机报告，导出 Excel', 'markdown,xlsx'],
    ['生成html或word文件', 'word'],
    ['根据这份 excel 生成 html 报告', 'html'],
    ['整理 excel 数据，输出 html', 'html'],
    ['写一份比较 Excel 和 WPS 的报告，html格式', 'html'],
    ['写一份报告，html格式，再加一章讲 PPT 的用法', 'html'],
    ['写一份报告，html格式，不要 excel', 'html'],
    ['导出 Excel', ''],
  ];
  for (const [prompt, want] of cases) assert.equal(documentOutputs(prompt).join(','), want, prompt);
  // 主格式优先选文稿，不是演示文稿
  assert.equal(documentOutput('写一份报告，输出 PPT 和 word'), 'word');
});

it('多格式报告走一份定稿；格式转换和单独的 PPT 仍走原流程，点名来源的 PPT 先定稿', () => {
  const plan = writingPlan('写一份报告，html格式，再配一份 PPT 和 Excel', [], 0)!;
  assert.deepEqual([plan.format, plan.extras], ['html', ['pptx', 'xlsx']]);
  assert.ok(chapterBudget(plan).maxTokens > chapterBudget({ ...plan, slides: undefined }).maxTokens);
  for (const no of ['把附件报告转成 word 和 ppt', '写一份工作总结PPT', '联网搜集资料，写一份行业报告，做成10页PPT', '写一份报告，500字，输出 html 和 word'])
    assert.equal(writingPlan(no, [], 0), undefined, no);
  assert.equal(writingPlan('联网搜集资料，写一份行业报告，做成PPT', [], 0)?.format, 'pptx');
  assert.match(buildAck('native', '写一份报告，html格式，再配一份 PPT 和 Excel', false, undefined, { docs: [], tables: 0 }), /同一份定稿生成 PPT、Excel 版/);
});

const doc = (extra: Partial<UploadedDocumentContext> = {}): UploadedDocumentContext => ({
  docId: 'd', fileName: '产量', fileType: 'txt', sizeBytes: 1, charCount: 1, excerpt: '', fullText: 'x', uploadedAt: '2026-01-01T00:00:00Z', ...extra,
});
const draft = (paragraphs: string[], extra: object = {}) => ({
  title: '题', outline: [{ heading: '一章', cards: [1] }], cards: [{ id: 1, doc: 1, line: 3, claim: '要点', quote: '=引文', caveat: '' }],
  sections: [{ paragraphs, flow: ['取数', '核对'], takeaway: '结论[资料1]', ...extra }],
});

it('分页：页上的数字必须来自定稿，备注保留全文，过宽的表写进说明', () => {
  assert.deepEqual(parseSlidePages(JSON.parse(slides), '共 12 单'), [{ title: '单量集中', points: ['共 12 单'] }]);
  assert.throws(() => parseSlidePages({ pages: [{ title: 'x', points: ['共 99 单'] }] }, '共 12 单'), /找不到/);
  const wide = '| ' + 'abcdefgh'.split('').join(' | ') + ' |\n|' + ' --- |'.repeat(8) + '\n| ' + '12345678'.split('').join(' | ') + ' |';
  const { slides: pages, notes, plain } = buildSlides(draft(['第一句[资料1]。第二句。', TABLE, wide]), [doc({ data: { kind: 'sql', about: '表' } })], '主线');
  assert.deepEqual(pages.map((s) => s.layout), ['cover', 'content', 'viewpoint', 'flow', 'table', 'content']);
  assert.deepEqual(pages[2].bullets, ['第一句。']);
  assert.match(String(pages[2].notes), /第一句\[1\]。第二句。[\s\S]*结论：结论\[1\]/);
  assert.match(notes.join(), /8 列的表太宽/);
  assert.deepEqual(plain, [1]);
});

it('Excel：数值保持数值，公式样的文字不执行，编号不丢前导零，写明截断和没有数据的情况', async () => {
  assert.deepEqual(draftTables(['```\n' + TABLE + '\n```']), []);
  const tables = dataTables({ total: 2, orders: [{ id: '=cmd()', qty: 3 }, { id: 'b', qty: null }] }, '工单/明细', '结果已截断');
  const { buffer, tables: count } = await buildWorkbook(draft([TABLE]), [doc({ data: { kind: 'world', about: 'MES · 截至 08:00', tables } })], []);
  const wb = await open(buffer);
  assert.equal(count, 3);
  assert.deepEqual(wb.worksheets.map((s) => s.name), ['说明', '工单 明细', '工单 明细 orders', '第1章 表1', '要点', '章节结论']);
  const orders = wb.getWorksheet('工单 明细 orders')!;
  assert.deepEqual([orders.getCell('A2').value, orders.getCell('B2').value, orders.getCell('B3').value], ['=cmd()', 3, null]);
  assert.equal(orders.getCell('A2').type, ExcelJS.ValueType.String);
  const text = wb.getWorksheet('第1章 表1')!;
  assert.deepEqual([text.getCell('B2').value, text.getCell('B3').value], [12, '007']);
  assert.match(JSON.stringify(wb.getWorksheet('说明')!.getSheetValues()), /MES · 截至 08:00.*结果已截断/);
  const none = await open((await buildWorkbook(draft(['正文']), [], [])).buffer);
  assert.match(String(none.getWorksheet('说明')!.getCell('A2').value), /没有取得结构化数据/);
});

it('关系图画进 Markdown 的对应位置，Word 用步骤文字，正文相同', async () => {
  const { renderChapters } = await import('../server/exec/chapterWriter.ts');
  const spec = { title: '图', subtitle: '', zones: [{ id: 'a', title: '区', beside: false, nodes: [{ id: 'n1', title: '甲', detail: '' }, { id: 'n2', title: '乙', detail: '' }] }], edges: [{ from: 'n1', to: 'n2', label: '', kind: 'main' }] };
  const d = draft(['前段', '后段'], { figures: [{ after: 1, spec }] }) as never;
  const md = renderChapters(d, 'markdown');
  const word = renderChapters(d, 'docx');
  assert.match(md, /前段[\s\S]*```diagram[\s\S]*后段/);
  assert.doesNotMatch(word, /```diagram/);
  assert.match(word, /前段\n\n后段\n\n取数 → 核对/);
});

it('Word 保留表格和先后次序，不再把表格写成竖线文字', async () => {
  const a = await createArtifactFile({ format: 'docx', title: '题', content: '# 题\n\n## 一\n\n前文\n\n' + TABLE + '\n\n后文\n\n### 小节\n\n- 点' });
  const xml = await (await JSZip.loadAsync(getStoredArtifact(a.artifactId)!.buffer)).file('word/document.xml')!.async('string');
  assert.ok(xml.indexOf('前文') < xml.indexOf('<w:tbl>') && xml.indexOf('<w:tbl>') < xml.indexOf('后文'));
  assert.doesNotMatch(xml, /\| ---/);
  assert.match(xml, /Heading2/);
});

it('完整任务：同一份定稿交付四种格式，内容和来源编号一致', async () => {
  const r = await run('根据表格写一份深度报告，约2000字，输出 HTML、Word、PPT 和 Excel');
  assert.deepEqual(r.files.map((f) => [f.format, Boolean(f.companion)]), [['html', false], ['docx', true], ['pptx', true], ['xlsx', true]]);
  assert.match(r.said, /同一份定稿另有 Word、PPT、Excel 版/);
  assert.match(getStoredArtifact(r.of('html').artifactId)!.buffer.toString(), /现状里共 12 单/);
  const deck = await slideText(r.of('pptx').artifactId);
  assert.match(deck.pages, /共\s+12\s+单/);
  assert.doesNotMatch(deck.pages, /99/);
  assert.match(deck.notes, /现状里共 12 单\[1\]/);
  assert.match(deck.pages, /\[\s*1\s*\]\s*表格查询/);
  const wb = await open(getStoredArtifact(r.of('xlsx').artifactId)!.buffer);
  assert.equal(typeof wb.getWorksheet('各区域订单')!.getCell('B2').value, 'number');
  assert.equal(wb.getWorksheet('来源')!.getCell('B2').value, '表格查询：各区域订单');
});

it('Excel 来源表里，用户在提问里说明的情况不标成附件', async () => {
  const { buildWorkbook } = await import('../server/exec/outputs.ts');
  const { statedDocument } = await import('../server/exec/statedFacts.ts');
  const doc = statedDocument(['班长说已经领走 45 套'])!;
  const upload = { ...doc, docId: 'u', fileName: '记录.txt', userStated: undefined };
  const draft = { title: '报告', outline: [{ heading: '范围', cards: [] }], cards: [], sections: [{ paragraphs: ['已领走 45 套。'], flow: [], takeaway: '待核对' }] } as never;
  const sheet = (await open((await buildWorkbook(draft, [doc, upload], [doc, upload])).buffer)).getWorksheet('来源')!;
  assert.deepEqual(['D2', 'D3'].map((c) => sheet.getCell(c).value), ['用户在提问里说明的情况，未核对', '上传的附件']);
});

it('演示页提炼失败时改用正文原句并说明，其他格式照常交付', async () => {
  slides = '不是 JSON';
  const r = await run('根据表格写一份深度报告，约2000字，输出 HTML 和 PPT');
  assert.deepEqual(r.files.map((f) => f.format), ['html', 'pptx']);
  assert.match(r.said, /没能提炼要点，直接用了正文原句/);
  assert.match((await slideText(r.of('pptx').artifactId)).pages, /现状里共/);
});

it('“交付为、保存成、以某格式文件交付”都算交付格式；说的是别的文件时不算', () => {
  const ask = (x: string) => documentOutputs('读取数据，写一份质量报告，' + x + '。要回答三个问题。');
  for (const x of ['交付为 HTML 文件', '交付成HTML文件', '交付一份 HTML 文件', '交付：HTML', '交付物为 HTML 文件', '保存为 HTML 文件', '存成网页', '以 HTML 文件交付', '用 HTML 交付', '交付 HTML 文件'])
    assert.deepEqual(ask(x), ['html'], x);
  assert.deepEqual(ask('存成 Word 文件'), ['word']);
  for (const x of ['不要交付为 HTML 文件', '原来交付为 HTML 的那份有错', '说明为什么上次交付为 HTML 文件']) assert.deepEqual(ask(x), [], x);
});

it('表格和演示页里开头的小数、正负号和大于号原样保留，不当成序号或列表标记', () => {
  const table = '| 项目 | 值 | 变化 | 条件 |\n|---|---|---|---|\n| **合格率** | 91.63%[资料1] | -5 | >100 分钟 |\n| 单价 | 0.92 | +3.5% | 3.14 |';
  assert.deepEqual(draftTables([table])[0].rows, [['合格率', '91.63%', '-5', '>100 分钟'], ['单价', '0.92', '+3.5%', '3.14']]);
  assert.deepEqual(parseSlidePages({ pages: [{ title: '1. 结论', points: ['91.63% 合格', '- 返工 12 件', '-5 分钟'] }] }, '91.63% 12 5'),
    [{ title: '结论', points: ['91.63% 合格', '返工 12 件', '-5 分钟'] }]);
});
