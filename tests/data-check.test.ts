/** Excel 时间不丢时分、疑似合计行只提示不删除、工作流数据校核真的检查数据 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { executeDagWorkflow, listAllDags } from '../server/dagEngine.ts';
import { checkData } from '../server/dataCheck.ts';
import { executeReadOnlySql, ingestWorkbookBuffer } from '../server/excelToSql.ts';
import { buildSchemaPrompt } from '../server/harness/prompts.ts';
import { isTotalLabel } from '../src/shared/totalRows.ts';
import type { StreamEvent, WorkbookSummary } from '../src/shared/types.ts';

async function workbook(...rows: ExcelJS.CellValue[][]): Promise<WorkbookSummary> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('停机');
  rows.forEach((r) => sheet.addRow(r));
  return ingestWorkbookBuffer(Buffer.from(await wb.xlsx.writeBuffer()), 'a.xlsx');
}
const utc = (s: string) => new Date(`${s}Z`);
const values = async (wb: WorkbookSummary, column: string) =>
  (await executeReadOnlySql(wb.workbookId, `SELECT "${column}" AS v FROM "停机"`)).rows.map((r) => r.v);

describe('Excel 导入', () => {
  it('同一列写法一致：有时刻写到分，有秒写到秒，全是日期只写日期', async () => {
    const wb = await workbook(
      ['开始', '秒', '日期', '公式'],
      [utc('2026-12-01T22:35:00'), utc('2026-12-01T22:35:07'), utc('2026-12-01T00:00:00'), { formula: 'A2', result: utc('2026-12-01T22:35:00') }],
      [utc('2026-12-02T00:00:00'), utc('2026-12-02T08:00:00'), utc('2026-12-02T00:00:00'), null],
    );
    assert.deepEqual(await values(wb, '开始'), ['2026-12-01 22:35', '2026-12-02 00:00']);
    assert.deepEqual(await values(wb, '秒'), ['2026-12-01 22:35:07', '2026-12-02 08:00:00']);
    assert.deepEqual(await values(wb, '日期'), ['2026-12-01', '2026-12-02']);
    assert.deepEqual(await values(wb, '公式'), ['2026-12-01 22:35', null]);
  });

  it('只有时刻或时长的列不写成 1899 年；日期表头照常可用', async () => {
    const wb = await workbook(
      ['时刻', '时长', utc('2026-12-01T00:00:00')],
      [utc('1899-12-30T22:35:00'), utc('1899-12-31T02:00:00'), 5],
      [utc('1899-12-30T06:05:00'), utc('1899-12-30T00:30:00'), 6],
    );
    assert.deepEqual(await values(wb, '时刻'), ['22:35', '06:05']);
    assert.deepEqual(await values(wb, '时长'), ['26:00', '00:30']);
    assert.equal(wb.tables[0].columns[2].originalName, '2026-12-01');
  });

  it('疑似合计行标出 Excel 行号并告诉模型，数据保留', async () => {
    const wb = await workbook(['产线', '分钟'], ['A 线', 10], [], ['华东小计', 10], ['合 计：', 10]);
    const [t] = wb.tables;
    assert.deepEqual(t.totalRows!.map((r) => [r.rowNumber, r.label]), [[4, '华东小计'], [5, '合 计：']]);
    assert.equal(t.rowCount, 3);
    assert.match(buildSchemaPrompt(wb.tables), /疑似合计行 2 行.*第 4 行/);
    assert.equal((await workbook(['产线'], ['A 线'])).tables[0].totalRows, undefined);
    for (const s of ['Total', '总计', 'Grand Total']) assert.ok(isTotalLabel(s), s);
    for (const s of ['合计功率表', '合计金额已和财务核对过', 'Total Energies', '累计', 12]) assert.ok(!isTotalLabel(s), String(s));
  });
});

describe('工作流的数据完备性校核', () => {
  it('列出失败、空结果、空值、行数上限、没查的表和合计行', () => {
    const table = (tableName: string) => ({ tableName, sheetName: tableName, rowCount: 9, columns: [], previewRows: [] });
    const result = (rows: Record<string, string | number | null>[], error?: string) =>
      ({ ok: !error, columns: ['x'], rows, rowCount: rows.length, durationMs: 1, error });
    const { usable, problems } = checkData(
      [{ ...table('停机'), totalRows: [{ rowNumber: 9, column: 'x', label: '合计' }] }, table('工单')],
      [
        { sql: 'bad', result: result([], '没有这一列') },
        { sql: 'SELECT x FROM 停机', result: result([{ x: null }, { x: 1 }]) },
        { sql: 'SELECT x FROM 停机 WHERE 0', result: result([]) },
        { sql: 'SELECT x FROM 停机', result: result(Array.from({ length: 200 }, () => ({ x: 1 }))) },
        { sql: 'SELECT x FROM 停机 LIMIT 40', result: result(Array.from({ length: 40 }, () => ({ x: 1 }))) },
      ],
    );
    assert.equal(usable, true);
    const all = problems.join('\n');
    for (const re of [/1 次查询失败.*没有这一列/, /x 1\/2 行/, /没有返回数据/, /200 行，正好是行数上限/, /只看到前 30 行/, /没有查询到的表：工单/, /停机 有疑似合计行/]) assert.match(all, re);
    assert.deepEqual(checkData([table('停机')], [{ sql: 'SELECT x FROM 停机', result: result([{ x: 1 }]) }]), { usable: true, problems: [] });
  });

  /** 跑内置的数据故事工作流；研究员执行给定 SQL */
  async function run(sql: string) {
    const wb = await workbook(['产线', '分钟'], ['A 线', 10], ['B 线', null]);
    const prompts: string[] = [];
    const say = (content: string) => ({ choices: [{ message: { content } }] });
    const call = { choices: [{ message: { content: '', tool_calls: [{ id: 'c', function: { name: 'run_sql', arguments: JSON.stringify({ sql }) } }] } }] };
    const script = [say('规划'), call, say('取数完毕'), say('终稿')];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        prompts.push(body);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(script[prompts.length - 1] ?? say('多余调用')));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` };
    const events: StreamEvent[] = [];
    try {
      await executeDagWorkflow({
        dag: listAllDags().find((d) => d.id === 'dag-data-story-pipeline')!, prompt: '数据故事', workbookId: wb.workbookId, tables: wb.tables, docs: [], history: [],
        settings: { lightweight: endpoint, escalation: endpoint, maxSteps: 4, sqlErrorThreshold: 2, autoEscalate: false },
        emit: (e) => events.push(e),
      });
    } finally {
      server.close();
    }
    const text = events.map((e) => (e.type === 'text_delta' ? e.delta : '')).join('');
    return { prompts, text, events };
  }

  it('有问题但有数据：问题交给成稿节点继续写', async () => {
    const { prompts, text } = await run('SELECT "产线", "分钟" FROM "停机"');
    assert.equal(prompts.length, 4);
    assert.match(prompts[3], /代码校核发现以下问题.*分钟 1\/2 行/);
    assert.match(text, /终稿$/);
  });

  it('一条数据都没取到：停下说明原因，不调用成稿模型', async () => {
    const { prompts, text, events } = await run('SELECT "不存在" FROM "没有的表"');
    assert.equal(prompts.length, 3);
    assert.match(text, /没有生成报告[\s\S]*1 次查询失败[\s\S]*请确认/);
    assert.ok(!events.some((e) => e.type === 'suggestions'));
    assert.ok(events.some((e) => e.type === 'done'));
  });
});
