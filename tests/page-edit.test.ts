/**
 * 单个 HTML 产物的局部修改：拆分与替换规则，以及经真实入口 handleUserMessage 走完“生成页面 → 更正 → 再更正”。
 * 模型是本地假服务，内容是虚构的；不验证真实模型找得全不全。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, it } from 'node:test';
import type { GeneratedArtifact, ModelEndpointConfig, StreamEvent, TaskRecord } from '../src/shared/types.ts';

const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageedit-'));
process.chdir(dir);
fs.symlinkSync(path.join(origCwd, 'node_modules'), path.join(dir, 'node_modules'));
process.env.AGENTPOD_TASKS_FILE = '';

const { applyEdits, editableUnits, leftovers } = await import('../server/exec/finalEdit.ts');
const { changesDesign, exportPage, pageFinal, pageNotes, PAGE, readPage } = await import('../server/exec/pageEdit.ts');
const { registerFileArtifact, getStoredArtifact } = await import('../server/artifacts.ts');
const { createManualDocumentContext } = await import('../server/docParser.ts');
const { handleUserMessage } = await import('../server/exec/orchestrator.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

const HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>产能简报</title>
<style>.bar { width: 18%; color: #181818 }</style></head>
<body>
<!-- 旧版并发 18 -->
<h1>产能简报</h1>
<p>注册 40，并发 <strong>18</strong>，A &amp; B 两条线&nbsp;共用。</p>
<h2>容量</h2>
<table><tr><td>并发</td><td>18</td></tr></table>
<div class="bar" style="font-size:18px;width:18%" title="并发 18"></div>
<svg viewBox="0 0 100 20"><rect x="18" width="18" height="9"/><text x="1" y="9">并发 18</text></svg>
<script>
const color = '#181818';
const data = [40, 18]; // 注册、并发
const names = ['注册', '并发'];
function draw(n) { return n > 0 ? n * 18 : 0; }
</script>
</body></html>`;
const page = (html = HTML) => ({ title: '产能简报', html, fileName: '产能简报.html', format: 'html' as const, others: [] });
const idOf = (part: string, where = '', html = HTML) => editableUnits(page(html)).find((u) => u.get().includes(part) && u.where.includes(where))!.id;

it('拆分：文字、表格、图、样式百分比和脚本数据可改；注释、样式表和标签不列出', () => {
  const units = editableUnits(page());
  const all = units.map((u) => u.get()).join('\n');
  assert.ok(!all.includes('旧版并发') && !all.includes('.bar') && !all.includes('viewBox'));
  assert.ok(all.includes('A & B 两条线&nbsp;共用'), '常见转义还原，其余照原样');
  const strong = units.find((u) => u.get() === '18' && u.where.includes('产能简报'))!;
  assert.equal(strong.line, units.find((u) => u.get().startsWith('注册 40'))!.line, '同一段文字列在一行，模型才看得出 18 指什么');
  assert.equal(units.find((u) => u.get().startsWith('并发 18') && u.where.endsWith('的图'))?.where, '「容量」部分的图');
  assert.ok(units.some((u) => u.code && u.get().startsWith('const data')));
});

it('替换：只动点名的文字，其余逐字节不变；改代码结构、加标签不采用', () => {
  const source = page();
  const r = applyEdits(source, [
    { id: idOf('const data'), old: '18', new: '25' }, { id: idOf('width:18%'), old: 'width:18%', new: 'width:25%' },
    { id: idOf('A & B'), old: 'A & B', new: 'A & C <x>' },
  ]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.draft.html, HTML.replace('[40, 18]', '[40, 25]').replace('px;width:18%', 'px;width:25%').replace('A &amp; B', 'A &amp; C &lt;x&gt;'));
  assert.equal(source.html, HTML, '不改动原稿');
  const bad = applyEdits(source, [
    { id: idOf('const data'), old: '[40, 18]', new: '[40, 18, fetch(1)]' },
    { id: idOf('const names'), old: '注册', new: '</script><script>' },
    { id: idOf('width:18%'), old: 'width:18%', new: 'background:url(x)' },
    { id: idOf('18', '说明文字'), old: '并发 18', new: '并发 "25"' },
  ]);
  assert.equal(bad.problems.length, 3);
  assert.ok(bad.draft.html.includes('title="并发 &quot;25&quot;"') && bad.draft.html.includes('[40, 18]; //'));
  // 数字后面误带上单位，脚本就解析不了：整份不交付
  const broken = applyEdits(source, [{ id: idOf('const data'), old: '18', new: '25台' }]);
  assert.ok(broken.mismatched && /语法错误/.test(broken.problems.join()));
});

it('提醒：漏改的旧数字列出来，色值和像素不算；图形没重画、图片和其他文件写进说明', () => {
  const r = applyEdits(page(), [{ id: idOf('并发 18', '的图'), old: '18', new: '25' }]);
  const left = leftovers(r.draft, r.applied).map((x) => x.unit.get());
  assert.ok(left.includes('const data = [40, 18]; // 注册、并发') && !left.some((x) => x.includes('#181818')), left.join('|'));
  const notes = pageNotes({ ...page(HTML + '<img src="a.png">'), others: ['简报.docx'] }, r.applied).join();
  assert.match(notes, /图形本身没有重画[\s\S]*图片或画布[\s\S]*简报\.docx/);
  assert.ok(changesDesign('把背景改成“深蓝”') && !changesDesign('把并发数改成 25'));
});

it('来源：多个不同页面分不清改哪个；沙箱页面用原件，仍只供下载', async () => {
  const task = (...files: Partial<GeneratedArtifact>[]) => ({ prompt: 'p', outputs: files.map((payload) => ({ kind: 'data', name: 'artifact', payload })) }) as unknown as TaskRecord;
  const html = { artifactId: 'x', format: 'html', title: 'a', fileName: 'a.html', previewContent: HTML } as const;
  assert.equal(pageFinal(task(html, { ...html, fileName: 'b.html' }), []), undefined);
  assert.equal(pageFinal(task({ ...html, format: 'docx', fileName: 'a.docx' }), []), undefined);
  assert.deepEqual(readPage(pageFinal(task({ ...html, previewContent: '旧' }, html, { ...html, format: 'docx', fileName: 'a.docx' }), [])!.final!.checkpoint.draft).others, ['a.docx']);
  const big = registerFileArtifact({ fileName: 'out/r.html', buffer: Buffer.from(HTML + ' '.repeat(30_000)) });
  const draft = pageFinal(task(big), [])!.final!.checkpoint.draft;
  assert.ok(draft.startsWith(PAGE) && readPage(draft).html.length > 30_000);
  const out = await exportPage(draft);
  assert.deepEqual([out.format, out.fileName], ['file', 'out/r.html']);
  assert.equal(pageFinal(task({ ...big, artifactId: '不在内存里' }), [])!.final, undefined, '预览被截断时不拿残缺内容去改');
});

let llm: Server;
let endpoint: ModelEndpointConfig;
let asked: string[] = [];
let answer: (text: string) => object = () => ({ content: '普通回答' });
before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const text = (JSON.parse(raw).messages as { content: string }[]).map((m) => m.content).join('\n');
    asked.push(text);
    const message = { role: 'assistant', ...answer(text) } as { tool_calls?: unknown };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
  });
  const port = await new Promise<number>((r) => llm.listen(0, '127.0.0.1', () => r((llm.address() as { port: number }).port)));
  endpoint = { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:' + port + '/v1', contextWindow: 128_000 };
});
after(() => {
  llm.closeAllConnections();
  llm.close();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('真实入口：普通流程生成的页面能更正并重新导出，之后接着改；与资料冲突时不改', async () => {
  const doc = createManualDocumentContext('纪要', '张工：并发先按二十五报。\n李工：那并发就定 25 吧，会后更新。').docId;
  const conversationId = 'page';
  const history: { role: 'user' | 'assistant'; content: string }[] = [];
  let n = 0;
  const send = async (prompt: string, reply: typeof answer) => {
    const events: StreamEvent[] = [];
    asked = [];
    answer = reply;
    await handleUserMessage({ conversationId, messageId: 'p' + n++, prompt, history: [...history], docIds: [doc], detach: false,
      settings: { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint, escalation: endpoint, native: undefined }, emit: (e) => events.push(e) });
    const said = events.flatMap((e) => (e.type === 'text_delta' ? [e.delta] : [])).join('');
    history.push({ role: 'user', content: prompt }, { role: 'assistant', content: said });
    const files = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []));
    return { said, files, events, html: () => getStoredArtifact(files[0].artifactId)!.buffer.toString('utf8') };
  };
  let made = false;
  const first = await send('用附件生成一个网页，html格式', () => {
    if (made) return { content: '已生成页面' };
    made = true;
    return { content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'create_artifact', arguments: JSON.stringify({ format: 'html', title: '产能简报', content: HTML }) } }] };
  });
  assert.equal(first.files.length, 1, first.said);

  const fact = (o: object) => ({ content: JSON.stringify({ facts: [{ fact: '并发', quotes: ['那并发就定 25 吧'], final: '那并发就定 25 吧', value: '25', draft: '18', agrees: true, ...o }] }) });
  const edits = (from: string, to: string, html: string) => ({ content: JSON.stringify({ note: '', edits: editableUnits(page(html))
    .filter((u) => u.get().includes(from) && !/draw|color/.test(u.get())).map((u) => ({ id: u.id, old: u.where.endsWith('的样式') ? 'width:' + from : from, new: u.where.endsWith('的样式') ? 'width:' + to : to })) }) });
  const verifying = (t: string) => t.includes('"facts"');

  const fixed = await send('把上一份 HTML 里的并发数更正为 25 并重新导出，再给一份 Word', (t) => (verifying(t) ? fact({ draftOk: false, request: '25' }) : edits('18', '25', HTML)));
  assert.deepEqual(fixed.files.map((f) => [f.format, f.fileName]), [['html', first.files[0].fileName]], fixed.said);
  assert.ok(asked.every((t) => verifying(t) || t.includes('"edits"')), '没有路由、规划和重写');
  assert.match(fixed.html(), /<strong>25<\/strong>[\s\S]*<td>25<\/td>[\s\S]*font-size:18px;width:25%[\s\S]*并发 25<\/text>[\s\S]*\[40, 25\][\s\S]*n \* 18/);
  assert.match(fixed.said, /直接修改 6 处[\s\S]*没有导出 Word/);

  const held = await send('把报告里的并发改成 30', () => fact({ draft: '25', draftOk: true, request: '30', agrees: false }));
  assert.equal(held.files.length, 0);
  assert.match(held.said, /没有改动[\s\S]*那并发就定 25 吧/);
  const forced = await send('仍按我的要求修改', () => edits('25', '30', fixed.html()));
  assert.match(forced.html(), /<strong>30<\/strong>[\s\S]*\[40, 30\]/, '在上一次改过的页面上接着改');

  // 改样式不走逐字替换
  await send('把页面背景改成“深蓝”', () => ({ content: '好的' }));
  assert.ok(!asked.some((t) => t.includes('"edits"')));
});
