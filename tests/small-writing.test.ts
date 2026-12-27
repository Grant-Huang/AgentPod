/**
 * 小模型写作流程：默认不启用、选中才走、取材与计划、代码核对、图示核对。
 * 世界是 stdio 假服务，模型是本地假服务；不验证真实模型的写作质量。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, it } from 'node:test';
import type { ModelEndpointConfig, StreamEvent } from '../src/shared/types.ts';

const SUMMARY = 'mes.work_order.read_summary';
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smallwriting-'));
process.chdir(dir);
fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath,
  args: [path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs')], env: { CARD: 'on', QUERY: 'on', INSTANCE: 'plant-a' } }] }));

const { matchSmallWriting, matchWriting, numberedQuestions, smallStages } = await import('../server/exec/small/flow.ts');
const { matchSourceWriting } = await import('../server/exec/sourceDag.ts');
const { checkClaims, internalTerms } = await import('../server/exec/small/claimCheck.ts');
const { compactLines } = await import('../server/exec/small/compactTable.ts');
const { falseBlanks, figureProblem, parseDataFigures, parseFigureCheck } = await import('../server/exec/small/figureCheck.ts');
const { dropContradictions, dropEmptyHeadings, dropProcessTalk, emptyHeadings, objectFacts } = await import('../server/exec/small/tidy.ts');
const { parseChapterFigure } = await import('../server/exec/chapterFigure.ts');
const { NativeRunner } = await import('../server/exec/runners.ts');
const { TaskManager } = await import('../server/exec/tasks.ts');
const { getStoredArtifact } = await import('../server/artifacts.ts');
const { getWorldRegistry } = await import('../server/world/index.ts');
const { resetWorldRegistryForTests } = await import('../server/world/config.ts');
const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');

type Message = { role: string; content: string };
let llm: Server;
let endpoint: (id: string) => ModelEndpointConfig;
let calls: { model: string; system: string; text: string }[] = [];
/** 图示核对里模型报出的问题，依次使用 */
let verdicts: object[] = [];

const figure = '{"figures":[{"after":1,"diagram":{"type":"compare","title":"现状","subtitle":"","columns":["甲","乙"],"rows":[{"title":"状态","cells":["正常","待查"]},{"title":"处理","cells":["保持","复核"]}],"highlight":""}}]}';

before(async () => {
  llm = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const messages = body.messages as Message[];
    const text = messages.at(-1)!.content ?? '';
    calls.push({ model: body.model, system: messages[0].content, text });
    const send = (message: object) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
    };
    if (messages[0].content.includes('从已连接的业务系统取证')) {
      send(text.startsWith('写作要求') ? { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'world_query',
        arguments: JSON.stringify({ world_id: 'mes', operation: SUMMARY, arguments_json: '{}' }) } }] } : { content: '完成' });
      return;
    }
    const line = text.split('\n').find((l) => l.startsWith('来源：'))?.slice(0, 50) ?? '';
    send({ content:
      text.includes('{"wrong"') ? JSON.stringify(verdicts.shift() ?? { wrong: [] })
      : text.includes('配图，只返回单个 JSON 对象') ? figure
      : text.includes('"alternatives"') ? '{"audience":"管理层","purpose":"决策","thesis":"先治停机","thread":"","alternatives":[]}'
      : text.includes('通读以上全文') ? '{"gist":"先治停机"}'
      : text.includes('通读下面这一段原文') ? JSON.stringify({ cards: [{ claim: '来源说明', quote: line, caveat: '' }] })
      : text.includes('找出要点之间的关系') ? '{"relations":[]}'
      : text.includes('{"problems"') ? '{"problems":[]}'
      : text.includes('{"seams"') ? '{"seams":[]}'
      : text.includes('{"cuts"') ? '{"cuts":[]}'
      : text.includes('这一章实际得出的结论') ? '{"chapters":[{"n":1,"claim":"a","from":"无","points":["x"]},{"n":2,"claim":"b","from":"无","points":["y"]}]}'
      : text.includes('只列大纲') ? '{"title":"工单报告","outline":[{"heading":"现状","focus":"数据","claim":"有工单","doc":1,"line":1,"cards":[1]},{"heading":"要求","focus":"处理","claim":"要复核","doc":1,"line":1,"cards":[1]}]}'
      : (text.includes('只写第 1 章') ? '现状' : '要求') + '：甲状态正常，保持；乙状态待查，需要复核[资料1]。\n\n> 结论：乙要复核[资料1]。' });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  endpoint = (modelId) => ({ provider: 'local', modelId, baseUrl: 'http://127.0.0.1:' + (llm.address() as AddressInfo).port + '/v1' });
});
after(async () => {
  llm.closeAllConnections(); llm.close();
  await getWorldRegistry().close().catch(() => {});
  resetWorldRegistryForTests();
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => { calls = []; verdicts = []; });

async function run(prompt: string, writingFlow?: 'small') {
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong'), writingFlow };
  const manager = new TaskManager({ file: null, getRunner: () => new NativeRunner() });
  const events: StreamEvent[] = [];
  const { task } = manager.create({ conversationId: 'small' + Math.random(), messageId: 'm', tier: 'native', prompt,
    input: { prompt, settings, docIds: [], history: [], contextConfig: { customInstructions: '', disabledTables: [], tableNotes: {}, historyWindow: 6 } } });
  await manager.follow(task.taskId, { emit: (e) => events.push(e.event) });
  const artifact = events.flatMap((e) => (e.type === 'artifact' ? [e.artifact] : []))[0];
  return { task, html: artifact ? String(getStoredArtifact(artifact.artifactId)?.buffer ?? '') : '', steps: events.flatMap((e) => (e.type === 'step' ? [e.status] : [])) };
}
const PROMPT = '从MES读取工单，写一份工单报告，html格式，约2000字，配图';

it('默认关闭：不设开关时计划与原流程完全相同', () => {
  const input = { prompt: PROMPT, docs: [], tables: 0, maxSteps: 12 };
  assert.equal(DEFAULT_GATEWAY_SETTINGS.writingFlow, undefined);
  assert.deepEqual(matchWriting(DEFAULT_GATEWAY_SETTINGS, input), matchSourceWriting(input));
});

it('计划：编号提问逐条必答，没写字数时按 3000 字，“交付为 HTML”认作 HTML，预算按放宽后的素材算', () => {
  const prompt = '读取 MES 的数据，写一份《质量分析报告》，交付为 HTML 文件。要回答：\n1. 合格率整体如何？\n2. 哪些工单卡住了，等了多久？\n3. 哪个工作中心最像瓶颈？';
  assert.equal(numberedQuestions(prompt).length, 3);
  assert.deepEqual(numberedQuestions('1. 只有一条？'), []);
  const input = { prompt, docs: [], tables: 0, maxSteps: 12 };
  const small = matchSmallWriting(input)!.plan;
  assert.deepEqual([small.format, small.words, small.minChapters, small.maxChapters, small.topics?.length], ['html', 3000, 3, 5, 3]);
  assert.ok(small.audit > matchSourceWriting(input)!.plan.audit);
  // 写明的字数不改
  assert.equal(matchSmallWriting({ ...input, prompt: PROMPT })!.plan.words, 2000);
});

it('分步模型：写作各步用 Native 模型位，审核用强推理位', () => {
  const { dag } = matchSmallWriting({ prompt: PROMPT, docs: [], tables: 0, maxSteps: 12 })!;
  const settings = { ...DEFAULT_GATEWAY_SETTINGS, lightweight: endpoint('light'), escalation: endpoint('strong') };
  const s = smallStages(dag, settings, settings.lightweight);
  assert.deepEqual([s.storyline, s.outline, s.sections].map((x) => [x!.endpoint.modelId, x!.endpoint.thinking]), [['light', 'high'], ['light', 'low'], ['light', 'low']]);
  assert.deepEqual([s.outline.review!.endpoint.modelId, s.sections.review!.endpoint.modelId], ['strong', 'strong']);
});

it('选中后走独立流程并交付；不选时走原流程', async () => {
  const old = await run(PROMPT);
  assert.equal(old.task.state, 'completed', old.task.error);
  assert.ok(!calls.some((c) => c.text.includes('{"wrong"') || c.system.includes('标着“代码汇总”')));
  calls = [];
  const small = await run(PROMPT, 'small');
  assert.equal(small.task.state, 'completed', small.task.error);
  assert.match(small.html, /<html/);
  assert.ok(calls.some((c) => c.system.includes('标着“代码汇总”')));
  // 图示交给审核用的模型核对
  assert.deepEqual([...new Set(calls.filter((c) => c.text.includes('{"wrong"')).map((c) => c.model))], ['strong']);
  assert.match(small.html, /<svg/);
});

it('图示核对：指出的图重画一次，仍不对就去掉', async () => {
  const bad = { wrong: [{ chapter: 1, figure: 1, why: '画出了正文没有的步骤' }, { chapter: 2, figure: 1, why: '对象不对' }] };
  verdicts = [bad, bad];
  const r = await run(PROMPT, 'small');
  assert.equal(r.task.state, 'completed', r.task.error);
  assert.equal(r.steps.filter((x) => x?.startsWith('重画第')).length, 2);
  assert.doesNotMatch(r.html, /<svg/);
});

it('图示的数字必须出自本章正文；编号对不上的意见忽略', () => {
  const chapter = '甲班首检 180 件，乙班首检 170 件。';
  const spec = (n: string) => parseChapterFigure({ type: 'compare', title: '首检', subtitle: '', columns: ['甲班', '乙班'], rows: [{ title: '件数', cells: [n + ' 件', '170 件'] }, { title: '结果', cells: ['正常', '正常'] }], highlight: '' }, chapter + '165');
  assert.equal(figureProblem({ after: 1, spec: spec('180') }, chapter, ''), '');
  assert.match(figureProblem({ after: 1, spec: spec('165') }, chapter, ''), /165/);
  const drawn = [{ chapter: 1, text: chapter, figures: [{ after: 1, spec: spec('180') }] }];
  assert.deepEqual([...parseFigureCheck({ wrong: [{ chapter: 1, figure: 1, why: 'x' }, { chapter: 9, figure: 1, why: 'y' }] }, drawn)], [['1:1', 'x']]);
  assert.throws(() => parseFigureCheck({}, drawn));
});

it('代码核对：抓出安错对象的数字，正确的句子不报', () => {
  const source = compactLines({ items: [{ equipment_id: 'CNC-01', utilization_pct: 91.5 }, { equipment_id: 'CNC-02', utilization_pct: 40.2 }, { equipment_id: 'CNC-03', utilization_pct: 60.1 }] }).join('\n');
  assert.deepEqual(checkClaims(['CNC-01 的利用率为 91.5%。'], source), []);
  assert.equal(checkClaims(['CNC-02 的利用率为 91.5%。'], source).length, 1);
});

it('只有利用率、又没有接近满负荷的对象时，标题、正文指定一个瓶颈都要报；说认定不了的不报', () => {
  const source = '线索（按 availability，work_center_id 一级，80% 以上算接近满负荷）：没有一个接近满负荷，单凭这个指标认定不了瓶颈，最高的是 WC-A 58%';
  for (const bad of ['五个工作中心都没满负荷，瓶颈藏在单台设备和数据缺口里', '认定不了瓶颈，最像瓶颈的是 MIL-01', '瓶颈是 WC-A。']) assert.equal(checkClaims([bad], source).length, 1, bad);
  for (const ok of ['单凭这个指标认定不出瓶颈。', '瓶颈是否存在还判断不了。', 'WC-A 不是瓶颈。', 'MIL-01 接近满负荷，不能据此认定瓶颈。', '瓶颈为何认定不了：缺数据。']) assert.deepEqual(checkClaims([ok], source), [], ok);
});

it('英文字段名要报，提问里写过的和普通缩写不报', () => {
  assert.deepEqual(internalTerms(['各行都是 stage=final_inspection，next_offset 为空。来自 MES，见 https://a.com/x_y。'], ''), ['stage=final_inspection', 'next_offset']);
  assert.deepEqual(internalTerms(['字段 next_offset 的含义'], '解释 next_offset'), []);
});

it('数据报告不收逐关检查图：先退回重选，改过仍是就去掉', () => {
  const data = { figures: [{ after: 1, diagram: { type: 'checks', title: '待办', subtitle: '', checks: [{ title: '甲', detail: '', fail: '待定' }, { title: '乙', detail: '', fail: '待定' }], result: '完成' } }] };
  assert.throws(() => parseDataFigures(data, ['甲和乙待办。'], '尽快处理'), /不要用 checks/);
  assert.deepEqual(parseDataFigures(data, ['甲和乙待办。'], '尽快处理', true), []);
});

it('没画成图的章节不退回带箭头的步骤图示：它没经过图示核对', async () => {
  const bad = { wrong: [{ chapter: 1, figure: 1, why: '对象不对' }, { chapter: 2, figure: 1, why: '对象不对' }] };
  verdicts = [bad, bad];
  const r = await run(PROMPT, 'small');
  assert.doesNotMatch(r.html, /class="flow"/);
});

it('对照表把有数据的对象写成“无数据”要报；确实没有的、正文写明缺的不报', () => {
  const source = compactLines({ items: [
    { equipment_id: 'MIL-01', run_minutes: 1960, idle_minutes: 200, oee: null }, { equipment_id: 'MIL-02', run_minutes: 1010, idle_minutes: 1150, oee: null },
    { equipment_id: 'GRD-01', run_minutes: null, idle_minutes: null, oee: null },
  ] }).join('\n');
  const blanks = (columns: string[], field: string, chapter: string) => falseBlanks({ after: 1, spec: { type: 'compare', title: '', subtitle: '', columns, rows: [{ title: field, cells: columns.map(() => '无数据') }], highlight: '' } }, chapter, source);
  assert.equal(blanks(['MIL-02', 'GRD-01'], '运行分钟', 'GRD-01 没有数据。这台磨床的运行分钟没有数据。').length, 1);
  assert.deepEqual(blanks(['MIL-02', 'GRD-01'], '综合效率', '各台设备的综合效率均为无数据。'), []);
});

it('审核指出自相矛盾的原句删掉；含别处没有的事实、已改正的和旁的意见不删', () => {
  const wrong = '清完这三张，已过交期且件数尚未做完的就只剩这 3 张。';
  const body = { paragraphs: ['先赶 SO-1，差 16 件。' + wrong, '共 3 张逾期。'] };
  assert.deepEqual(dropContradictions(body, ['「清完这三张，已过交期且件数尚未做完的就只剩这 3 张」自相矛盾，应改为「清完后为零张，没有剩余」'], ''), [wrong]);
  assert.deepEqual(body.paragraphs, ['先赶 SO-1，差 16 件。', '共 3 张逾期。']);
  for (const x of ['「先赶 SO-1，差 16 件」前后矛盾', '「共 3 张逾期。没有别的问题」表述可再顺一下']) assert.deepEqual(dropContradictions(body, [x], ''), [], x);
  const last = { paragraphs: [wrong] };
  assert.deepEqual(dropContradictions(last, ['「' + wrong + '」自相矛盾'], '3 张'), []);
  assert.equal(last.paragraphs.length, 1);
});

it('写作过程用语删掉，带对象编号的句子保留；压缩时要保住的是写明对象的数字', () => {
  const body = { paragraphs: ['MAT-1 可用 4 天。本章只承担折算天数的论据，此处不再复述同一套数字。', 'MAT-2 的缺口本章不再重复。'] };
  assert.equal(dropProcessTalk(body).length, 1);
  assert.deepEqual(body.paragraphs, ['MAT-1 可用 4 天。', 'MAT-2 的缺口本章不再重复。']);
  assert.deepEqual(objectFacts('MAT-1 可用 4 天。一张单约 7.7 个百分点。'), ['MAT-1', '4天']);
});

it('小节被删空时能查出，并且连标题一起去掉', () => {
  const body = { paragraphs: ['### 总判断', '### 主要依据', '三个批次用到 CL-1。', '### 最大风险\n\n### 要决定的事', '先隔离在库件。', '## 附录', '### 说明'] };
  assert.deepEqual(emptyHeadings(body.paragraphs), ['### 总判断', '### 最大风险', '### 说明']);
  assert.deepEqual(dropEmptyHeadings(body), ['总判断', '最大风险', '说明', '附录']);
  assert.deepEqual(body.paragraphs, ['### 主要依据', '三个批次用到 CL-1。', '### 要决定的事', '先隔离在库件。']);
  const whole = { paragraphs: ['### 总判断', '有内容。', '### 总判断'] };
  dropEmptyHeadings(whole);
  assert.deepEqual(whole.paragraphs, ['### 总判断', '有内容。']);
  assert.deepEqual(emptyHeadings(['## 上级', '### 下级', '| 表 | 格 |']), []);
});
