/** Excel 时间不丢时分、疑似合计行只提示不删除、工作流取数与校核 */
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
  it('汇总取数时的问题和检查结果，指出没查到的表；附件不报', () => {
    const table = (tableName: string) => ({ tableName, sheetName: tableName, rowCount: 9, columns: [], previewRows: [] });
    const doc = (kind: 'sql' | 'world', params: string, checks: string[]) => ({ docId: 'd', fileName: '停机', fileType: 'txt' as const, sizeBytes: 1, charCount: 1, excerpt: '', fullText: '', uploadedAt: '',
      data: { kind, about: '', trace: { source: '', params, times: [], checks, digest: '' } } });
    const attachment = { ...doc('sql', '', []), data: undefined };
    assert.deepEqual(checkData([table('停机'), table('工单')], [attachment, doc('sql', 'SELECT x FROM 停机', ['有空值：x 1/2 行'])], ['1 条表格查询执行失败']),
      ['1 条表格查询执行失败', '资料 2 停机：有空值：x 1/2 行', '没有查询到的表：工单']);
    assert.deepEqual(checkData([table('停机')], [doc('sql', 'SELECT x FROM 停机', [])], []), []);
    // 只读业务系统时，不要求查过每张表
    assert.deepEqual(checkData([table('停机')], [doc('world', '{}', [])], []), []);
  });

  /** 跑内置的数据故事工作流；取数规划给出指定的 SQL */
  async function run(sql: string, final = '终稿') {
    const wb = await workbook(['产线', '分钟'], ['A 线', 10], ['B 线', null]);
    const prompts: string[] = [];
    const say = (content: string) => ({ choices: [{ message: { content } }] });
    const answer = (body: string) => (body.includes('规划表格查询') ? JSON.stringify({ queries: [{ purpose: '停机明细', sql }] }) : body.includes('洞察与报告收口') ? final : '规划');
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        prompts.push(body);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(say(answer(body))));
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

  it('成稿节点直接拿到编号材料和校核问题，正文换成来源编号，并带证据清单', async () => {
    const { prompts, text, events } = await run('SELECT "产线", "分钟" FROM "停机"', 'A 线停机 10 分钟[资料1]，占 73.5%。');
    // 规划、取数规划、成稿各一次，中间没有研究员转述
    assert.equal(prompts.length, 3);
    assert.match(prompts[2], /【资料 1 表格查询：停机明细[\s\S]*产线=A 线；分钟=10[\s\S]*数据检查：[^"]*分钟 1\/2 行/);
    assert.match(prompts[2], /代码校核发现以下问题.*分钟 1\/2 行/);
    assert.match(text, /停机 10 分钟\[1\]，占 73\.5%。[\s\S]*没有在材料里直接找到[^\n]*73\.5%[\s\S]*## 参考来源\n\n1\. 表格查询：停机明细/);
    const manifests = events.flatMap((e) => (e.type === 'evidence_manifest' ? [e.manifest] : []));
    assert.deepEqual(manifests.map((m) => m.status), ['drafting', 'delivered']);
    assert.deepEqual(manifests[1].items.map((x) => [x.id, x.ref]), [['sql_1', 1], ['prompt', undefined]]);
  });

  it('一条数据都没取到：停下说明原因，不调用成稿模型', async () => {
    const { prompts, text, events } = await run('SELECT "不存在" FROM "没有的表"');
    // 规划一次，取数规划和修正各一次
    assert.equal(prompts.length, 3);
    assert.match(text, /没有生成报告[\s\S]*1 条表格查询执行失败[\s\S]*请确认/);
    assert.ok(!events.some((e) => e.type === 'suggestions'));
    assert.ok(events.some((e) => e.type === 'done'));
  });

  it('查询成功但一行都没有：同样停下', async () => {
    const { prompts, text } = await run('SELECT "分钟" FROM "停机" WHERE 0');
    assert.equal(prompts.length, 2);
    assert.match(text, /没有生成报告[\s\S]*停机明细：没有返回数据/);
  });
});
