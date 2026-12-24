/** 看板参数写坏时：不显示，让模型重写一次；再写坏就改用文字和表格。坏参数取自真实模型输出 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { findBrokenComponents } from '../server/boardCheck.ts';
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
async function run(boards: unknown[][], { queries = 1, maxSteps = 6 } = {}) {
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

it('写坏一次：退回并说明原因，重写后正常显示', async () => {
  const { requests, surfaces, rejected } = await run([shifted, good]);
  assert.equal(rejected, 1);
  assert.match(requests[2].text, /看板参数写坏了/);
  assert.ok(requests[2].tools.includes('emit_report_ui'));
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['metric_grid']]);
});

it('连续写坏两次：不再提供看板，用文字回答，只附查询明细、不自动画图', async () => {
  const { requests, surfaces, rejected } = await run([empty, shifted]);
  assert.equal(rejected, 2);
  assert.ok(!requests[3].tools.includes('emit_report_ui'));
  assert.match(requests[3].text, /Markdown 表格/);
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['table']]);
});

it('查询占满步数：最后一次调用只提供看板，不再单独写总结', async () => {
  const { requests, surfaces } = await run([good], { queries: 2, maxSteps: 2 });
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].tools, ['emit_report_ui']);
  assert.match(requests[2].text, /查询步数已用完/);
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['metric_grid']]);
});

it('最后一步的看板写坏：不无限重试，改用文字总结', async () => {
  const { requests, surfaces, rejected } = await run([empty], { queries: 2, maxSteps: 2 });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].tools, []);
  assert.equal(rejected, 1);
  assert.deepEqual(surfaces.map((c) => c.map((x) => x.kind)), [['table']]);
});
