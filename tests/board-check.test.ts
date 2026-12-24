/** 看板参数写坏时：不显示，改在正文里写组合看板。坏参数取自真实模型输出 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { findBrokenComponents } from '../server/boardCheck.ts';
import { rejectedToolName, reportUiDeclaration } from '../server/gateway.ts';
import { normalizeA2UIComponents } from '../server/harness/a2ui.ts';
import { createSampleWorkbook } from '../server/excelToSql.ts';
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
async function run(boards: unknown[][], { queries = 1, maxSteps = 6, rejectAt = 0 } = {}) {
  const book = await createSampleWorkbook('ecommerce');
  const requests: { tools: string[]; text: string }[] = [];
  const calls = [...Array.from({ length: queries }, () => ({ name: 'run_sql', args: { sql: 'SELECT region, SUM(quantity) AS qty FROM orders GROUP BY region' } })), ...boards.map((components) => ({ name: 'emit_report_ui', args: { components } }))];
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
        : { content: '华北退货最多。' };
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` };
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt: '用 SQL 统计各地区订单数量，做成看板',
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
  return { requests, surfaces, rejected };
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
