import ExcelJS from 'exceljs';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import path from 'path';
import crypto from 'crypto';
import { Worker } from 'node:worker_threads';
import { loadAttachment, loadAttachmentJson, saveAttachment } from './attachmentStore.ts';
import type { SqlWorkerRequest, SqlWorkerResponse } from './sqlWorker.ts';
import { isTotalLabel, type TotalRow } from '../src/shared/totalRows.ts';
import type { ColumnProfile, TableProfile, WorkbookSummary } from '../src/shared/types.ts';

let sqlPromise: Promise<SqlJsStatic> | null = null;
/** 加载完成的引擎，供同步地从磁盘恢复工作簿 */
let sqlEngine: SqlJsStatic | null = null;

async function getSqlEngine(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    sqlPromise = initSqlJs({
      locateFile: (file: string) =>
        // 按代码位置找依赖：启动目录不一定是项目根目录
        path.join(import.meta.dirname, '../node_modules/sql.js/dist', file),
    });
  }
  sqlEngine = await sqlPromise;
  return sqlEngine;
}

/** 服务启动时预先加载，之后 getWorkbookSession 才能把已存盘的工作簿读回来 */
export async function prepareWorkbookEngine(): Promise<void> {
  await getSqlEngine();
}

export interface WorkbookSession {
  workbookId: string;
  fileName: string;
  createdAt: string;
  db: Database;
  tables: TableProfile[];
  initialSuggestions: string[];
}

const workbookStore = new Map<string, WorkbookSession>();

export function getWorkbookSession(workbookId: string): WorkbookSession | undefined {
  const cached = workbookStore.get(workbookId);
  if (cached || !sqlEngine) return cached;
  // 不在内存：服务重启过，从磁盘恢复
  const meta = loadAttachmentJson<Omit<WorkbookSession, 'db'>>(workbookId, 'wb.json');
  const bytes = meta && loadAttachment(workbookId, 'sqlite');
  if (!meta || !bytes) return;
  const db = new sqlEngine.Database(bytes);
  try {
    // 打开损坏的文件不会立刻报错，读一次表清单才能发现
    db.exec('SELECT count(*) FROM sqlite_master');
  } catch {
    db.close();
    console.warn('[attachments] 工作簿数据损坏，已忽略：' + workbookId);
    return;
  }
  const session: WorkbookSession = { ...meta, db };
  workbookStore.set(workbookId, session);
  return session;
}

function sanitizeIdentifier(raw: string, fallbackPrefix: string, index: number, used: Set<string>): string {
  let cleaned = raw
    .trim()
    .replace(/[\s\-\/\\.()（）\[\]【】]+/g, '_')
    .replace(/[^\p{L}\p{N}_]/gu, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleaned) {
    cleaned = `${fallbackPrefix}_${index + 1}`;
  }
  if (/^[0-9]/.test(cleaned)) {
    cleaned = `${fallbackPrefix}_${cleaned}`;
  }

  let candidate = cleaned;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${cleaned}_${suffix++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** 单元格取值；日期先保留原样，等看过整列再决定写到日、分还是秒 */
type CellPrimitive = string | number | Date | null;

const DAY_MS = 86_400_000;
/** Excel 的第 0 天。只有时刻或时长的单元格，读出来就是从这天算起的 */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * 按整列统一日期写法：全列都没有时刻才只写日期，否则统一写到分，有秒就写到秒。
 * 同一列长短一致，按文字排序和比较才不会出错。Excel 时间没有时区，这里原样照写。
 */
function dateFormatter(values: CellPrimitive[]): (value: CellPrimitive) => string | number | null {
  // Excel 用小数存时刻，换算会差几毫秒，先取整到秒
  const seconds = (d: Date) => Math.round(d.getTime() / 1000);
  const dates = values.filter((v) => v instanceof Date).map(seconds);
  const hasSeconds = dates.some((s) => s % 60 !== 0);
  const hasTime = dates.some((s) => s % (DAY_MS / 1000) !== 0);
  // 全列都早于 1901 年且带时刻：是“22:35”或“26:00”这种时刻、时长，不是日期
  const isClock = hasTime && dates.every((s) => s * 1000 < Date.UTC(1901, 0, 1));
  return (value) => {
    if (!(value instanceof Date)) return value;
    if (Number.isNaN(value.getTime())) return null;
    const s = seconds(value);
    if (isClock) {
      const total = s - EXCEL_EPOCH / 1000;
      return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}${hasSeconds ? `:${pad(total % 60)}` : ''}`;
    }
    const iso = new Date(s * 1000).toISOString();
    return hasTime ? iso.slice(0, hasSeconds ? 19 : 16).replace('T', ' ') : iso.slice(0, 10);
  };
}

function extractCellPrimitive(value: ExcelJS.CellValue): CellPrimitive {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return extractCellPrimitive(value.result as ExcelJS.CellValue);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      const joined = value.richText.map((part) => part.text).join('').trim();
      return joined === '' ? null : joined;
    }
    if ('text' in value && typeof value.text === 'string') {
      const trimmed = value.text.trim();
      return trimmed === '' ? null : trimmed;
    }
    if ('hyperlink' in value && typeof value.hyperlink === 'string') {
      return value.hyperlink;
    }
  }
  return String(value);
}

function inferColumnType(values: (string | number | null)[]): 'INTEGER' | 'REAL' | 'TEXT' {
  let hasNonNull = false;
  let allInt = true;
  let allNum = true;

  for (const val of values) {
    if (val === null) continue;
    hasNonNull = true;
    if (typeof val === 'number') {
      if (!Number.isInteger(val)) allInt = false;
    } else {
      const num = Number(val);
      if (val === '' || Number.isNaN(num)) {
        allInt = false;
        allNum = false;
        break;
      } else if (!Number.isInteger(num)) {
        allInt = false;
      }
    }
  }

  if (!hasNonNull) return 'TEXT';
  if (allInt) return 'INTEGER';
  if (allNum) return 'REAL';
  return 'TEXT';
}

function coerceValue(val: string | number | null, sqlType: 'INTEGER' | 'REAL' | 'TEXT'): string | number | null {
  if (val === null) return null;
  if (sqlType === 'INTEGER') {
    const n = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  if (sqlType === 'REAL') {
    const n = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(n) ? n : null;
  }
  return String(val);
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function buildInitialSuggestions(tables: TableProfile[]): string[] {
  if (tables.length === 0) return [];
  if (tables.length === 1) {
    const t = tables[0];
    return [
      `帮我整体概览 ${t.tableName} 的关键指标、数据分布与异常情况`,
      `统计 ${t.tableName} 中核心维度的前 10 名排名并生成图表`,
      `找出 ${t.tableName} 数据中数值最高和最低的记录对比`,
    ];
  }
  const t1 = tables[0].tableName;
  const t2 = tables[1].tableName;
  return [
    `结合全部 ${tables.length} 张工作表做一份核心经营指标图文分析报告`,
    `请将 ${t1} 与 ${t2} 进行跨表关联查询，统计各维度的汇总对比`,
    `排查当前多表数据中表现最突出和存在风险的细分项`,
  ];
}

export async function ingestWorkbookBuffer(
  buffer: Buffer,
  fileName: string
): Promise<WorkbookSummary> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const SQL = await getSqlEngine();
  const db = new SQL.Database();
  const usedTableNames = new Set<string>();
  const tables: TableProfile[] = [];

  workbook.worksheets.forEach((worksheet, sheetIdx) => {
    const rowsRaw: CellPrimitive[][] = [];
    const rowNumbers: number[] = [];
    let maxCol = 0;

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const rowValues: CellPrimitive[] = [];
      const colCount = Math.max(row.cellCount, row.actualCellCount);
      for (let c = 1; c <= colCount; c++) {
        rowValues.push(extractCellPrimitive(row.getCell(c).value));
      }
      if (rowValues.some((v) => v !== null)) {
        maxCol = Math.max(maxCol, rowValues.length);
        rowsRaw.push(rowValues);
        rowNumbers.push(rowNumber);
      }
    });

    if (rowsRaw.length < 1 || maxCol === 0) {
      return;
    }

    const headerRow = rowsRaw[0].map((v) => dateFormatter([v])(v));
    const formatters = Array.from({ length: maxCol }, (_, c) => dateFormatter(rowsRaw.slice(1).map((r) => r[c] ?? null)));
    const dataRows = rowsRaw.slice(1).map((r) => r.map((v, c) => formatters[c](v)));
    const usedColNames = new Set<string>();
    const columnsMeta: { name: string; originalName: string; index: number }[] = [];

    for (let c = 0; c < maxCol; c++) {
      const rawHeader = headerRow[c] !== null && headerRow[c] !== undefined ? String(headerRow[c]) : '';
      const hasDataInCol = dataRows.some((r) => r[c] !== null && r[c] !== undefined);
      if (!rawHeader && !hasDataInCol) continue;
      const colName = sanitizeIdentifier(rawHeader, 'col', c, usedColNames);
      columnsMeta.push({
        name: colName,
        originalName: rawHeader || colName,
        index: c,
      });
    }

    if (columnsMeta.length === 0) return;

    const tableName = sanitizeIdentifier(worksheet.name, 'sheet', sheetIdx, usedTableNames);

    const columnProfiles: ColumnProfile[] = columnsMeta.map((col) => {
      const colValues = dataRows.map((r) => (r[col.index] ?? null));
      const sqlType = inferColumnType(colValues);
      const nonNulls = colValues.filter((v) => v !== null);
      return {
        name: col.name,
        originalName: col.originalName,
        sqlType,
        nonNullCount: nonNulls.length,
        sampleValues: nonNulls.slice(0, 3),
      };
    });

    const colDefs = columnProfiles
      .map((col) => `${quoteIdent(col.name)} ${col.sqlType}`)
      .join(', ');

    db.run(`CREATE TABLE ${quoteIdent(tableName)} (${colDefs});`);

    const placeholders = columnProfiles.map(() => '?').join(', ');
    const insertSql = `INSERT INTO ${quoteIdent(tableName)} (${columnProfiles
      .map((c) => quoteIdent(c.name))
      .join(', ')}) VALUES (${placeholders});`;

    db.run('BEGIN TRANSACTION;');
    const stmt = db.prepare(insertSql);
    const previewRows: Record<string, string | number | null>[] = [];

    for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
      const row = dataRows[rIdx];
      const coerced = columnsMeta.map((col, idx) =>
        coerceValue(row[col.index] ?? null, columnProfiles[idx].sqlType)
      );
      stmt.run(coerced);

      if (rIdx < 5) {
        const previewObj: Record<string, string | number | null> = {};
        columnProfiles.forEach((col, idx) => {
          previewObj[col.name] = coerced[idx];
        });
        previewRows.push(previewObj);
      }
    }
    stmt.free();
    db.run('COMMIT;');

    // 只提示不删除：是不是合计行，由看数据的人判断
    const totalRows = dataRows.flatMap((row, i): TotalRow[] => {
      const col = columnsMeta.find((c) => isTotalLabel(row[c.index]));
      return col ? [{ rowNumber: rowNumbers[i + 1], column: col.name, label: String(row[col.index]) }] : [];
    });

    tables.push({
      tableName,
      sheetName: worksheet.name,
      rowCount: dataRows.length,
      columns: columnProfiles,
      previewRows,
      ...(totalRows.length ? { totalRows } : {}),
    });
  });

  if (tables.length === 0) {
    db.close();
    throw new Error('未在工作簿中解析到有效的数据表，请确认 Excel 第一行为表头且包含数据行。');
  }

  const workbookId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const initialSuggestions = buildInitialSuggestions(tables);

  workbookStore.set(workbookId, {
    workbookId,
    fileName,
    createdAt,
    db,
    tables,
    initialSuggestions,
  });
  // 先写数据再写说明：说明文件存在就表示数据已写完
  saveAttachment(workbookId, 'sqlite', db.export());
  saveAttachment(workbookId, 'wb.json', JSON.stringify({ workbookId, fileName, createdAt, tables, initialSuggestions }));

  return {
    workbookId,
    fileName,
    createdAt,
    tables,
    initialSuggestions,
  };
}

export interface SqlExecutionResult {
  ok: boolean;
  columns: string[];
  rows: Record<string, string | number | null>[];
  rowCount: number;
  durationMs: number;
  error?: string;
}

/** 没写最外层 LIMIT 时最多返回的行数 */
export const DEFAULT_MAX_ROWS = 200;
/** 写了最外层 LIMIT 时的硬上限，与图表能用的最大行数（harness 的 MAX_ANALYSIS_ROWS）一致 */
export const HARD_MAX_ROWS = 5000;
/** 单条查询的执行时限；超时会终止查询线程 */
const SQL_TIMEOUT_MS = 10_000;
/** 查询线程里最多同时保留几个工作簿的副本 */
const MAX_WORKER_WORKBOOKS = 4;

/** REPLACE 只拦写入语句 REPLACE INTO；REPLACE() 是只读的字符串函数 */
const FORBIDDEN_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE\s+INTO|TRUNCATE|ATTACH|DETACH|PRAGMA|VACUUM|REINDEX)\b/i;

/**
 * 把字符串、带引号的标识符和注释替换成等长空格，供关键字检查使用：
 * 否则 'last update'、'a;b' 这类数据内容会被误判成写入语句或多条语句。
 */
function maskSqlLiterals(sql: string): string {
  return sql.replace(
    /'[^']*(?:'|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|\[[^\]]*(?:\]|$)|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (m) => ' '.repeat(m.length),
  );
}

/** 最外层（不在任何括号里）是否写了 LIMIT；子查询里的 LIMIT 管不住最终行数。入参须是屏蔽过的语句。 */
function hasOuterLimit(masked: string): boolean {
  let depth = 0;
  for (const token of masked.match(/[()]|\bLIMIT\b/gi) ?? []) {
    if (token === '(') depth += 1;
    else if (token === ')') depth -= 1;
    else if (depth === 0) return true;
  }
  return false;
}

let sqlWorker: Worker | null = null;
/** 当前查询线程里已有的工作簿，按最近使用排序（最久未用的在前） */
let workerWorkbooks: string[] = [];
/** 查询依次执行：一条没结束前，下一条在这里排队，时限从真正开始执行时算起 */
let sqlQueue: Promise<unknown> = Promise.resolve();

function dropSqlWorker(): void {
  const old = sqlWorker;
  sqlWorker = null;
  workerWorkbooks = [];
  old?.removeAllListeners();
  // 移除监听后，终止过程中的报错不能变成未捕获异常
  old?.on('error', () => {});
  void old?.terminate();
}

/** 在查询线程里执行一条语句；超时或线程崩溃时丢弃该线程，下一条查询会用新线程。 */
function runInWorker(session: WorkbookSession, sql: string, maxRows: number, timeoutMs: number): Promise<SqlWorkerResponse> {
  return new Promise((resolve) => {
    // execArgv 置空：不继承 tsx 等加载参数，由 Node 22 直接执行 .ts
    const worker = (sqlWorker ??= new Worker(new URL('./sqlWorker.ts', import.meta.url), { execArgv: [] }));
    const known = workerWorkbooks.includes(session.workbookId);
    workerWorkbooks = [...workerWorkbooks.filter((id) => id !== session.workbookId), session.workbookId];
    const evict = workerWorkbooks.splice(0, Math.max(0, workerWorkbooks.length - MAX_WORKER_WORKBOOKS));

    const finish = (res: SqlWorkerResponse, healthy: boolean) => {
      clearTimeout(timer);
      if (healthy) {
        worker.removeAllListeners();
        // 空闲时线程崩溃也要丢弃，否则下一条查询会等一个已经不在的线程
        worker.on('error', () => { if (sqlWorker === worker) dropSqlWorker(); });
        worker.unref(); // 空闲线程不阻止进程退出
      } else {
        dropSqlWorker();
      }
      resolve(res);
    };
    const timer = setTimeout(
      () => finish({ ok: false, error: `查询超过 ${timeoutMs / 1000} 秒仍未完成，已中止。请缩小范围或简化语句（检查递归是否有终止条件）。` }, false),
      timeoutMs,
    );
    worker.removeAllListeners();
    worker.ref();
    worker.on('message', (res: SqlWorkerResponse) => finish(res, true));
    worker.on('error', () => finish({ ok: false, error: '查询线程异常退出，请简化语句后重试。' }, false));
    worker.on('exit', () => finish({ ok: false, error: '查询线程异常退出，请简化语句后重试。' }, false));
    const request: SqlWorkerRequest = {
      workbookId: session.workbookId,
      ...(known ? {} : { bytes: session.db.export() }),
      evict,
      sql,
      maxRows,
    };
    worker.postMessage(request);
  });
}

/**
 * 执行一条只读查询。校验在主线程完成，执行放在独立线程，慢查询不会卡住服务。
 * @param timeoutMs 执行时限，只有测试需要改
 */
export async function executeReadOnlySql(
  workbookId: string,
  rawSql: string,
  timeoutMs = SQL_TIMEOUT_MS,
): Promise<SqlExecutionResult> {
  const start = Date.now();
  const fail = (error: string): SqlExecutionResult => ({
    ok: false, columns: [], rows: [], rowCount: 0, durationMs: Date.now() - start, error,
  });
  const session = getWorkbookSession(workbookId);
  if (!session) return fail('当前会话工作簿不存在或已过期，请重新上传或载入示例数据集。');

  // 末尾的分号允许保留，其余位置出现分号即视为多条语句
  const masked = maskSqlLiterals(rawSql).trim().replace(/[;\s]+$/, '');
  if (!masked) return fail('SQL 语句为空。');
  if (masked.includes(';')) return fail('只允许单条只读 SELECT / WITH 查询语句。');
  if (!/^(SELECT|WITH)\b/i.test(masked) || FORBIDDEN_SQL_PATTERN.test(masked)) {
    return fail('安全策略拦截：沙箱仅允许执行只读 SELECT 或 WITH 查询。');
  }

  const maxRows = hasOuterLimit(masked) ? HARD_MAX_ROWS : DEFAULT_MAX_ROWS;
  const task = sqlQueue.then(() => runInWorker(session, rawSql, maxRows, timeoutMs));
  sqlQueue = task.catch(() => {}); // 一条失败不影响后面排队的
  try {
    const res = await task;
    if (!res.ok) return fail(res.error);
    return { ok: true, columns: res.columns, rows: res.rows, rowCount: res.rows.length, durationMs: Date.now() - start };
  } catch {
    return fail('查询线程启动失败，请稍后重试。');
  }
}

export async function createSampleWorkbook(sampleKey: 'ecommerce' | 'saas'): Promise<WorkbookSummary> {
  const wb = new ExcelJS.Workbook();

  if (sampleKey === 'ecommerce') {
    const orders = wb.addWorksheet('orders');
    orders.addRow(['order_id', 'order_date', 'region', 'channel', 'sku_id', 'quantity', 'discount_rate', 'order_status']);
    const orderRows: (string | number)[][] = [
      ['ORD-1001', '2026-01-05', '华东', '直营官网', 'SKU-A1', 12, 0.05, '已完成'],
      ['ORD-1002', '2026-01-08', '华南', '企业采购', 'SKU-B2', 28, 0.10, '已完成'],
      ['ORD-1003', '2026-01-12', '华北', '电商平台', 'SKU-C3', 18, 0.08, '已完成'],
      ['ORD-1004', '2026-01-19', '西南', '直营官网', 'SKU-A2', 9, 0.00, '已完成'],
      ['ORD-1005', '2026-02-02', '华东', '企业采购', 'SKU-B1', 35, 0.12, '已完成'],
      ['ORD-1006', '2026-02-11', '华南', '电商平台', 'SKU-A1', 22, 0.06, '已完成'],
      ['ORD-1007', '2026-02-18', '华北', '直营官网', 'SKU-D1', 14, 0.04, '退货'],
      ['ORD-1008', '2026-02-24', '华东', '企业采购', 'SKU-C3', 30, 0.10, '已完成'],
      ['ORD-1009', '2026-03-04', '西南', '电商平台', 'SKU-B2', 20, 0.08, '已完成'],
      ['ORD-1010', '2026-03-11', '华南', '直营官网', 'SKU-A2', 16, 0.05, '已完成'],
      ['ORD-1011', '2026-03-18', '华东', '电商平台', 'SKU-D1', 25, 0.07, '已完成'],
      ['ORD-1012', '2026-03-25', '华北', '企业采购', 'SKU-B1', 40, 0.15, '已完成'],
      ['ORD-1013', '2026-04-03', '华东', '直营官网', 'SKU-A1', 31, 0.05, '已完成'],
      ['ORD-1014', '2026-04-12', '华南', '企业采购', 'SKU-C3', 27, 0.10, '已完成'],
      ['ORD-1015', '2026-04-20', '西南', '直营官网', 'SKU-D1', 11, 0.03, '退货'],
      ['ORD-1016', '2026-04-27', '华东', '企业采购', 'SKU-B2', 42, 0.12, '已完成'],
    ];
    orderRows.forEach((r) => orders.addRow(r));

    const products = wb.addWorksheet('products');
    products.addRow(['sku_id', 'product_name', 'category', 'unit_price', 'unit_cost', 'supplier_id']);
    [
      ['SKU-A1', '智能温控网关 Pro', '智能硬件', 1280, 690, 'SUP-01'],
      ['SKU-A2', '桌面边缘算力盒', '智能硬件', 2450, 1420, 'SUP-01'],
      ['SKU-B1', '工业无线传感器套装', '物联网模组', 860, 410, 'SUP-02'],
      ['SKU-B2', '高精度环境监测仪', '物联网模组', 1520, 780, 'SUP-02'],
      ['SKU-C3', '企业级 PoE 交换机', '网络设备', 1980, 1120, 'SUP-03'],
      ['SKU-D1', '便携扫码终端 X5', '移动终端', 940, 560, 'SUP-04'],
    ].forEach((r) => products.addRow(r));

    const suppliers = wb.addWorksheet('suppliers');
    suppliers.addRow(['supplier_id', 'supplier_name', 'city', 'avg_lead_days', 'on_time_rate', 'defect_rate']);
    [
      ['SUP-01', '苏州智造精密电子', '苏州', 4.2, 0.96, 0.012],
      ['SUP-02', '深圳华传感科技有限公司', '深圳', 3.5, 0.98, 0.008],
      ['SUP-03', '杭州云联网络设备厂', '杭州', 6.8, 0.89, 0.021],
      ['SUP-04', '东莞迅捷终端制造', '东莞', 8.4, 0.81, 0.045],
    ].forEach((r) => suppliers.addRow(r));

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return ingestWorkbookBuffer(buffer, '示例_电商订单与供应链跨表台账.xlsx');
  }

  const customers = wb.addWorksheet('customers');
  customers.addRow(['customer_id', 'company_name', 'industry', 'region', 'account_owner']);
  [
    ['C-01', '星云零售集团', '零售快消', '华东', '林晓'],
    ['C-02', '中科先进制造', '工业制造', '华北', '陈默'],
    ['C-03', '海风跨境物流', '供应链物流', '华南', '周婷'],
    ['C-04', '远景智慧医疗', '医疗健康', '华东', '林晓'],
    ['C-05', '启明新能源科技', '新能源', '西南', '王磊'],
    ['C-06', '极光互动传媒', '数字媒体', '华北', '陈默'],
    ['C-07', '嘉禾现代农业', '智慧农业', '西南', '王磊'],
    ['C-08', '鹏城金融数据', '金融科技', '华南', '周婷'],
  ].forEach((r) => customers.addRow(r));

  const subscriptions = wb.addWorksheet('subscriptions');
  subscriptions.addRow(['sub_id', 'customer_id', 'plan_tier', 'seats', 'mrr_rmb', 'renewal_quarter', 'renewal_status']);
  [
    ['SUB-101', 'C-01', 'Enterprise', 120, 48000, '2026-Q2', '已续约'],
    ['SUB-102', 'C-02', 'Enterprise', 95, 39000, '2026-Q2', '待确认'],
    ['SUB-103', 'C-03', 'Growth', 45, 16500, '2026-Q2', '已续约'],
    ['SUB-104', 'C-04', 'Enterprise', 150, 56000, '2026-Q3', '已续约'],
    ['SUB-105', 'C-05', 'Growth', 38, 14200, '2026-Q2', '高流失风险'],
    ['SUB-106', 'C-06', 'Starter', 18, 6200, '2026-Q2', '高流失风险'],
    ['SUB-107', 'C-07', 'Growth', 52, 18900, '2026-Q3', '待确认'],
    ['SUB-108', 'C-08', 'Enterprise', 110, 44500, '2026-Q3', '已续约'],
  ].forEach((r) => subscriptions.addRow(r));

  const tickets = wb.addWorksheet('support_tickets');
  tickets.addRow(['ticket_id', 'customer_id', 'severity', 'open_tickets', 'avg_response_hours', 'csat_score']);
  [
    ['TK-01', 'C-01', 'Low', 2, 1.8, 4.8],
    ['TK-02', 'C-02', 'Medium', 5, 4.2, 4.1],
    ['TK-03', 'C-03', 'Low', 1, 1.5, 4.9],
    ['TK-04', 'C-04', 'Low', 3, 2.1, 4.7],
    ['TK-05', 'C-05', 'High', 11, 12.6, 2.9],
    ['TK-06', 'C-06', 'High', 9, 10.4, 3.2],
    ['TK-07', 'C-07', 'Medium', 4, 3.8, 4.2],
    ['TK-08', 'C-08', 'Low', 2, 1.4, 4.9],
  ].forEach((r) => tickets.addRow(r));

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return ingestWorkbookBuffer(buffer, '示例_SaaS订阅营收与续费台账.xlsx');
}
