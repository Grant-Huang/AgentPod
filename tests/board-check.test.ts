/** 看板参数写坏时：不显示，改在正文里写组合看板。坏参数取自真实模型输出 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { findBrokenComponents } from '../server/boardCheck.ts';
import { rejectedToolName, reportUiDeclaration } from '../server/gateway.ts';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';
import { createSampleWorkbook } from '../server/excelToSql.ts';
import { planSqlFallback } from '../server/harness/finalAnswer.ts';
import { runHarnessSession } from '../server/harness.ts';

const empty = [{ id: 'm1', "items': []}, {": null, kind: 'metric_grid', layout: 'wide', title: '退货总览' }];
const shifted = [
  { id: 'm1', kind: 'metric_grid', title: '退货总览', items: [{ label: '退货单数', 'tone": "warn", ': '23,500 元', value: '2 单' }] },
  { id: 'c1', kind: 'chart', 'chartType": "horizontal_bar", ': '地区退货数量', 'xKey": ': [{ region: '华北' }], 'series": [ { ': '名称' },
];
const good = [{ id: 'k', kind: 'metric_grid', items: [{ label: '退货', value: '25 台' }] }];

it('认得写坏的键名和 childrenJson', () => {
  assert.equal(findBrokenComponents(empty, []).length, 1);
  assert.equal(findBrokenComponents(shifted, ['region', 'qty']).length, 2);
  assert.match(findBrokenComponents([{ id: 'b', kind: 'composite', childrenJson: '[{' }], [])[0], /childrenJson/);
  assert.match(findBrokenComponents([{ id: 'b', kind: 'composite', childrenJson: JSON.stringify(empty) }], [])[0], /children\[0\]/);
});

it('正常参数和仍能画对的图不退回', () => {
  assert.deepEqual(findBrokenComponents(good, []), []);
  // 只是末尾多了冒号空格
  assert.deepEqual(findBrokenComponents([{ id: 'c', kind: 'chart', 'title : ': '销售额', 'xKey:': 'region' }], []), []);
  // 有乱键名，但横轴对得上查询列，或自带数据
  assert.deepEqual(findBrokenComponents([{ id: 'c', kind: 'chart', 'data : [ { ': 'region', 'xKey:': 'region' }], ['region', 'revenue']), []);
  assert.deepEqual(findBrokenComponents([{ id: 'c', kind: 'chart', 'columns : [ { ': [], dataJson: '[]' }], []), []);
  // 数据列名可以含任何字符
  assert.deepEqual(findBrokenComponents([{ id: 'c', kind: 'chart', data: [{ '尺寸[mm],A': 1 }] }, { id: 't', kind: 'table', rows: [{ '"x"': 1 }] }], []), []);
});

/** 假模型：先查数，再依次给出 boards 里的看板参数，用完后回答文字 */
async function run(boards: unknown[][], { queries = 1, maxSteps = 6, rejectAt = 0,
  prompt = '用 SQL 统计各地区订单数量，做成看板',
  sql = 'SELECT region, SUM(quantity) AS qty FROM orders GROUP BY region',
  answer = '华北退货最多。',
} = {}) {
  const book = await createSampleWorkbook('ecommerce');
  const requests: { tools: string[]; text: string }[] = [];
  const calls = [...Array.from({ length: queries }, () => ({ name: 'run_sql', args: { sql } })), ...boards.map((components) => ({ name: 'emit_report_ui', args: { components } }))];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = JSON.parse(body);
      // 前置路由请求不计入步骤
      if (String(j.messages[0].content).includes('前置路由器')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '{"workflow":"excel_sql_analysis"}' } }] }));
        return;
      }
      requests.push({ tools: (j.tools ?? []).map((t: any) => t.function.name), text: JSON.stringify(j.messages) });
      if (requests.length === rejectAt) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Tool call validation failed: parameters for tool emit_report_ui did not match schema', code: 'tool_use_failed' } }));
        return;
      }
      const call = calls[requests.length - 1];
      const delta = call
        ? { tool_calls: [{ index: 0, id: `c${requests.length}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
        : { content: answer };
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` };
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt,
      history: [],
      workbookId: book.workbookId,
      settings: { lightweight: endpoint, escalation: endpoint, maxSteps, sqlErrorThreshold: 2, autoEscalate: false },
      emit: (e) => events.push(e),
    });
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
  const surfaces = events.flatMap((e) => (e.type === 'a2ui_surface' ? [e.surface.components] : []));
  const rejected = events.filter((e) => e.type === 'tool_result' && e.tool === 'emit_report_ui' && !e.ok).length;
  const text = events.map((e) => e.type === 'text_delta' ? e.delta : '').join('');
  return { requests, surfaces, rejected, text };
}

it('写坏后不再提供看板工具，改在正文里写组合看板；没写时只附查询明细、不自动画图', async () => {
  const { requests, surfaces, rejected } = await run([shifted]);
  assert.equal(rejected, 1);
  assert.match(requests[2].text, /看板参数写坏了[\s\S]*composite/);
  assert.ok(!requests[2].tools.includes('emit_report_ui'));
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['table']]);
});

it('查询占满步数：最后一次调用只提供看板，不再单独写总结', async () => {
  const { requests, surfaces } = await run([good], { queries: 2, maxSteps: 2 });
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].tools, ['emit_report_ui']);
  assert.match(requests[2].text, /查询步数已用完/);
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['metric_grid']]);
});

it('最后一步的看板写坏：改用文字总结', async () => {
  const { requests, surfaces, rejected } = await run([empty], { queries: 2, maxSteps: 2 });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].tools, []);
  assert.equal(rejected, 1);
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['table']]);
});

it('工具参数：试算字段只在能查外部系统时声明，少用选项收进 optionsJson', () => {
  const fields = (withScenario: boolean) => Object.keys((reportUiDeclaration(withScenario).parameters as any).properties.components.items.properties);
  assert.ok(!fields(false).includes('snapshotId'));
  assert.ok(fields(true).includes('snapshotId'));
  const rows = [{ region: '华北', qty: 14 }];
  const [chart] = normalizeA2UIComponents([{ id: 'c', kind: 'chart', chartType: 'gauge', xKey: 'region', optionsJson: '{"thresholds":{"target":9},"meta":{"unit":"台"}}' }], rows, ['region', 'qty']) as any[];
  assert.equal(chart.thresholds.target, 9);
  assert.equal(chart.meta.unit, '台');
  // 选项写坏不影响出图；表格数据写在 dataJson，行写成数组也能对上列名
  assert.equal(normalizeA2UIComponents([{ id: 'c', kind: 'chart', optionsJson: '{坏' }], rows, ['region', 'qty']).length, 1);
  const [table] = normalizeA2UIComponents([{ id: 't', kind: 'table', columns: ['地区', '数量'], dataJson: '[["华东",3]]' }], rows, ['region', 'qty']) as any[];
  assert.deepEqual(table.rows, [{ 地区: '华东', 数量: 3 }]);
});

it('服务商拒绝看板参数：任务不失败，改在正文里写', async () => {
  for (const maxSteps of [6, 1]) {
    const { requests, surfaces } = await run([], { maxSteps, rejectAt: 2 });
    assert.equal(requests.length, 3);
    assert.match(requests[2].text, /没有通过服务商校验[\s\S]*composite/);
    assert.ok(!requests[2].tools.includes('emit_report_ui'));
    assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['table']]);
  }
});

it('图型误写进 kind 时按图表处理', () => {
  const rows = [{ region: '华北', qty: 14 }];
  const [c] = normalizeA2UIComponents([{ kind: 'bar', chartType: 'bar', xKey: 'region' }], rows, ['region', 'qty']) as any[];
  assert.deepEqual([c.kind, c.chartType], ['chart', 'bar']);
  const [h, t] = normalizeA2UIComponents([{ kind: 'horizontal_bar', xKey: 'region' }, { kind: 'table' }], rows, ['region', 'qty']) as any[];
  assert.deepEqual([h.kind, h.chartType, t.kind], ['chart', 'horizontal_bar', 'table']);
});

it('认出服务商拒绝的是哪个工具', () => {
  const tools = ['run_sql', 'emit_report_ui'];
  // 前两条的格式取自 Groq 的真实返回
  assert.equal(rejectedToolName('{"code":"tool_use_failed","failed_generation":"<tool_call>\\n<function=emit_report_ui>"}', tools), 'emit_report_ui');
  assert.equal(rejectedToolName(JSON.stringify({ error: { code: 'tool_use_failed', failed_generation: '{"name": "emit_report_ui", "arguments": {' } }), tools), 'emit_report_ui');
  assert.equal(rejectedToolName('{"code":"tool_use_failed","message":"parameters for tool run_sql did not match schema"}', tools), 'run_sql');
  assert.equal(rejectedToolName('{"code":"rate_limit_exceeded"}', tools), undefined);
});

it('GLM 的两种真实写法能还原：childrenJson 直接写成数组、图示多包一层且漏写 kind', () => {
  const figure = { title: '退货处理五步', checks: { checks: [{ title: '核对资格', detail: '', fail: '转人工审核' }, { title: '退款结算', detail: '' }], result: '归档' } };
  const board = [
    { kind: 'chart', chartType: 'bar', xKey: 'region' },
    { kind: 'composite', title: '退货处理流程', childrenJson: [{ figure }, 'kind": "figure'] },
  ];
  assert.deepEqual(findBrokenComponents(board, ['region', 'qty']), []);
  const out = normalizeA2UIComponents(board, [{ region: '华北', qty: 14 }], ['region', 'qty']) as any[];
  assert.deepEqual(out.map((c) => c.kind), ['chart', 'figure']);
  assert.equal(out[1].figure.type, 'checks');
});

it('单值回答完整时不附表，明确要明细时仍交付查询结果并说明汇总限制', async () => {
  const query = { sql: 'SELECT COUNT(*) AS 订单数 FROM orders WHERE 1=0', answer: '订单数为 0 单。' };
  const simple = await run([], { ...query, prompt: '用 SQL 查订单数是多少' });
  assert.equal(simple.text, query.answer);
  assert.deepEqual(simple.surfaces, []);
  const details = await run([], { ...query, prompt: '用 SQL 查订单数，附明细' });
  assert.deepEqual(details.surfaces[0].map(c => c.kind), ['table']);
  assert.match(details.text, /未取得逐条明细/);
});

it('同一 SQL 按请求补图、表或两者，已交付的内联图不重复补', async () => {
  for (const [request, kinds] of [['柱状图', ['chart']], ['明细', ['table']], ['图表和明细', ['chart', 'table']]] as const) {
    const { surfaces } = await run([], { prompt: '用 SQL 统计各地区订单数量，给出' + request });
    assert.deepEqual(surfaces.map(group => group.map(c => c.kind)), [kinds]);
  }
  const { surfaces } = await run([], { answer: '```chart\n{"chartType":"bar"}\n```' });
  assert.deepEqual(surfaces, []);
});

const scalar = {
  lastSqlRows: [{ 产量: 12 }], lastSqlColumns: ['产量'], lastSqlQuery: 'SELECT SUM(qty) AS 产量 FROM orders',
  finalAnswerText: '产量为 12 件。', lastSqlFailed: false, boardFailed: false,
  emittedSurface: false, emittedChart: false, emittedTable: false,
};

it('单值收尾要核对指标和完整数值，不吞掉错误、空值或明确交付', () => {
  const plan = (answer: string) => planSqlFallback('产量多少', { ...scalar, finalAnswerText: answer });
  assert.equal(plan('**产量**：12 件').components.length, 0);
  for (const answer of ['已完成', '12月产量为 8 件', '产量为 120 件', '产量为 12.5', '产量为 -12', '产量为 12%', '产量为 12 万件']) {
    assert.equal(plan(answer).components.length, 1, answer);
  }
  assert.equal(planSqlFallback('产量', { ...scalar, lastSqlRows: [{ 产量: null }] }).components.length, 1);
  assert.match(planSqlFallback('图表', scalar).notice, /无法可靠/);
  assert.equal(planSqlFallback('产量', { ...scalar, boardFailed: true }).components.length, 1);
  assert.equal(planSqlFallback('查明细', { ...scalar, lastSqlFailed: true }).components.length, 0);
  assert.match(planSqlFallback('查明细', { ...scalar, lastSqlRows: [] }).notice, /未返回记录/);
  assert.equal(planSqlFallback('查产量', { ...scalar, lastSqlQuery: 'SELECT name FROM sqlite_master' }).components.length, 0);
});

it('不猜多量纲图，明确标出截断，已交付图表不重复补', () => {
  const data = { ...scalar, lastSqlColumns: ['班组', '产量', '良率'],
    lastSqlRows: Array.from({ length: 51 }, (_, i) => ({ 班组: String(i), 产量: i, 良率: 0.8 })) };
  const fallback = planSqlFallback('画图并列出明细', data);
  assert.match(String(fallback.components[0].title), /51.*50/);
  assert.deepEqual(planSqlFallback('图表', { ...data, lastSqlRows: data.lastSqlRows.slice(0, 3) }).components.map(c => c.kind), ['table']);
  assert.deepEqual(planSqlFallback('图表和明细', { ...data, emittedSurface: true, emittedChart: true, emittedTable: true }), { components: [], notice: '' });
});

it('图表和明细只交付其中一项时只补缺项，否定要求不触发补图', async () => {
  const prompt = '用 SQL 查各地区订单数量，给图表和明细';
  const inline = await run([], { prompt, answer: '```chart\n{"chartType":"bar"}\n```' });
  assert.deepEqual(inline.surfaces.map(group => group.map(c => c.kind)), [['table']]);
  const tool = await run([[{ kind: 'table', columns: ['region', 'qty'] }]], { prompt });
  assert.deepEqual(tool.surfaces.map(group => group.map(c => c.kind)), [['table'], ['chart']]);
  const only = await run([], { prompt: '用 SQL 查各地区订单数量，不要图表，只给明细' });
  assert.deepEqual(only.surfaces[0].map(c => c.kind), ['table']);
  assert.deepEqual(planSqlFallback('产量多少，不用画图', scalar).components, []);
});

it('多行查询没有图表请求时仅附表，指定表格展示汇总时不误报缺明细', async () => {
  const { surfaces } = await run([], { prompt: '用 SQL 统计各地区订单数量' });
  assert.deepEqual(surfaces.map(group => group.map(c => c.kind)), [['table']]);
  const summary = planSqlFallback('用表格展示总产量', scalar);
  assert.deepEqual(summary.components.map(c => c.kind), ['table']);
  assert.equal(summary.notice, '');
});

it('工具发出前保护用户点名的明细，普通附表保留 detail', async () => {
  const components = [{ ...good[0], role: 'primary' }, { kind: 'table', role: 'detail', title: '地区记录' }];
  for (const [request, role] of [['给出关键指标和逐条明细', 'support'], ['不要折叠明细', 'support'], ['无需明细', 'detail'], ['概括分布', 'detail']]) {
    const { surfaces } = await run([components], { prompt: '用 SQL 统计各地区数量，' + request });
    assert.deepEqual(surfaces[0].map(c => c.role), ['primary', role]);
  }
});

it('同一请求分别处理肯定和否定，补图时忽略被否定的图型', () => {
  const data = { ...scalar, lastSqlColumns: ['班组', '产量'],
    lastSqlRows: [{ 班组: '甲', 产量: 12 }, { 班组: '乙', 产量: 18 }] };
  const kinds = (prompt: string) => planSqlFallback(prompt, data).components.map(c => c.kind);
  assert.deepEqual(kinds('不要柱状图，只给明细'), ['table']);
  assert.deepEqual(kinds('逐单核对，不要画趋势图'), ['table']);
  assert.deepEqual(kinds('不用表格，也不要图表'), []);
  assert.match(planSqlFallback('核对每张订单', scalar).notice, /未取得逐条明细/);
  assert.deepEqual(kinds('no charts, show all rows'), ['table']);
  assert.deepEqual(kinds('不用明细，画折线图'), ['chart']);
  assert.deepEqual(kinds('不要明细表，只报结论'), []);
  assert.equal(planSqlFallback('不要饼图，改用柱状图', data).components[0]?.chartType, 'bar');
  assert.equal(planSqlFallback('不要折线图只要柱状图', data).components[0]?.chartType, 'bar');
  const existing = { ...data, emittedSurface: true };
  assert.deepEqual(planSqlFallback('画图并列出明细', existing).components.map(c => c.kind), ['chart', 'table']);
  assert.deepEqual(planSqlFallback('核对每张订单', existing).components.map(c => c.kind), ['table']);
  assert.deepEqual(planSqlFallback('生成看板', existing).components, []);
  assert.deepEqual(planSqlFallback('画图并列出明细', { ...existing, lastSqlFailed: true }).components, []);
});

it('否定可放在交付对象之后，保留另一项和后续更正', () => {
  const data = { ...scalar, lastSqlColumns: ['班组', '产量'],
    lastSqlRows: [{ 班组: '甲', 产量: 12 }, { 班组: '乙', 产量: 18 }] };
  const kinds = (prompt: string) => planSqlFallback(prompt, data).components.map(c => c.kind);
  assert.deepEqual(kinds('明细不用展示，给我看趋势图'), ['chart']);
  assert.deepEqual(kinds('趋势图不要，只给明细'), ['table']);
  assert.deepEqual(kinds('只看结论，不要图和表'), []);
  assert.deepEqual(kinds('图和表都不要'), []);
  assert.deepEqual(kinds('不要图，只要表'), ['table']);
  assert.deepEqual(kinds('不要表，只要图'), ['chart']);
  assert.deepEqual(kinds('明细和图表都不用展示'), []);
  assert.deepEqual(kinds('图表不要明细'), ['chart']);
  assert.deepEqual(kinds('不要图和表，改用表格'), ['table']);
  assert.deepEqual(kinds('图表和明细不要折叠'), ['chart', 'table']);
  assert.deepEqual(kinds('明细不用展示，只要图表'), ['chart']);
});

it('两种工具声明都能传递副标题、警告和明细范围', async () => {
  const components = [
    { kind: 'chart', role: 'primary', chartType: 'line', title: '分时产量', subtitle: '截至 14:00 · 单位件',
      xKey: 'region', series: [{ dataKey: 'qty', name: '数量' }] },
    { kind: 'insight', role: 'support', title: '班次未结束', summary: '只统计本班已完成时段', tone: 'warning' },
    { kind: 'table', role: 'detail', title: '订单', notice: '仅含一号线', columns: ['region', 'qty'] },
  ];
  for (const scenario of [false, true]) {
    const fields = (reportUiDeclaration(scenario).parameters as any).properties.components.items.properties;
    for (const item of components) for (const key of Object.keys(item)) assert.ok(key in fields, key);
  }
  const { surfaces } = await run([components]);
  const [chart, warning, table] = surfaces[0];
  assert.ok(chart.kind === 'chart' && chart.subtitle === components[0].subtitle);
  assert.ok(warning.kind === 'insight' && warning.tone === 'warning');
  assert.ok(table.kind === 'table' && table.notice === '仅含一号线' && table.role === 'support');
});

it('夜班停机不能照抄示例字段，正确映射后画时长而非次数', () => {
  const rows = [{ 原因: '换模', 时长: 36, 次数: 2 }, { 原因: '缺料', 时长: 15, 次数: 5 }];
  const keys = Object.keys(rows[0]);
  const copied = { chartType: 'horizontal_bar', xKey: '类别', series: [{ dataKey: '分钟', name: '分钟' }] };
  assert.match(findBrokenComponents([copied], keys).join(), /原因、时长、次数/);
  assert.deepEqual(findBrokenComponents([{ ...copied, data: [{ 类别: '换模', 分钟: 36 }] }], keys), []);
  const chart = { ...copied, xKey: '原因', series: [{ dataKey: '时长', name: '分钟' }] };
  assert.deepEqual(findBrokenComponents([chart], keys), []);
  const [component] = normalizeA2UIComponents([chart], rows, keys);
  assert.ok(component.kind === 'chart');
  assert.equal(component.data[0].时长, 36);
});

it('夜班先用查询全量计算差额，按字段绑定，不依赖列序或模型算术', async () => {
  const { requests, surfaces } = await run([[{ kind: 'chart', chartType: 'line' }]], {
    prompt: '用 SQL 画夜班产量趋势图',
    sql: "SELECT 79 AS 完成, '22时' AS 小时, 80 AS 目标 UNION ALL SELECT 61, '23时', 90 UNION ALL SELECT 67, '00时', 70",
  });
  assert.match(requests[1].text, /queryResultGap.*23时少于计划 29/);
  const chart = surfaces[0][0];
  assert.ok(chart.kind === 'chart');
  assert.equal(chart.xKey, '小时');
  assert.deepEqual(chart.series.map(s => s.dataKey), ['完成', '目标']);
});

it('趋势补图保留跨夜顺序与明细，否定或存在歧义时不猜字段', () => {
  const rows = [{ 完成: 61, 小时: '23时', 目标: 90 }, { 完成: 67, 小时: '00时', 目标: 70 }];
  const run = { ...scalar, lastSqlColumns: Object.keys(rows[0]), lastSqlRows: rows };
  const plan = planSqlFallback('画趋势图并列出明细', run);
  assert.deepEqual(plan.components.map(c => c.kind), ['chart', 'table']);
  assert.deepEqual(plan.components[0].data, rows);
  assert.deepEqual(planSqlFallback('不要趋势图，只要明细', run).components.map(c => c.kind), ['table']);
  const losses = [{ 次数: 5, 原因: '缺料', 时长: 15 }, { 次数: 2, 原因: '换模', 时长: 36 }];
  const bar = { chartType: 'horizontal_bar' };
  const keys = Object.keys(losses[0]);
  for (const input of [bar, { ...bar, data: losses }, { ...bar, dataJson: '[]', series: [{ dataKey: '分钟' }] }]) {
    const [warning] = normalizeA2UIComponents([input], losses, keys);
    assert.ok(warning.kind === 'insight' && warning.tone === 'warning');
  }
  const [result] = normalizeA2UIComponents([{ ...bar, series: [{ dataKey: '时长' }] }], losses, keys);
  assert.ok(result.kind === 'chart' && result.xKey === '原因' && result.data[0].时长 === 15);
});
