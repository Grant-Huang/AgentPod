/**
 * 只读 SQL 的执行线程（由 excelToSql.ts 启动）。
 *
 * sql.js 是同步执行的，放在主线程会让一条慢查询（例如无限递归 CTE）卡住整个服务，而且没有办法中断。
 * 放到独立线程后，主线程超时即可直接终止本线程，其他请求不受影响。
 */
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import initSqlJs, { type Database } from 'sql.js';

export interface SqlWorkerRequest {
  workbookId: string;
  /** 本线程还没有这个工作簿时，随请求附上完整的数据库内容 */
  bytes?: Uint8Array;
  /** 需要从本线程内存里释放的工作簿 */
  evict: string[];
  sql: string;
  /** 最多返回的行数；到达后停止执行，不再继续算剩余的行 */
  maxRows: number;
}

export type SqlWorkerResponse =
  | { ok: true; columns: string[]; rows: Record<string, string | number | null>[] }
  | { ok: false; error: string };

const enginePromise = initSqlJs({
  locateFile: (file: string) => path.join(import.meta.dirname, '../node_modules/sql.js/dist', file),
});
const databases = new Map<string, Database>();

async function run(req: SqlWorkerRequest): Promise<SqlWorkerResponse> {
  const SQL = await enginePromise;
  for (const id of req.evict) {
    databases.get(id)?.close();
    databases.delete(id);
  }
  if (req.bytes) {
    const db = new SQL.Database(req.bytes);
    // 由 SQLite 引擎自己拒绝一切写入，不只依赖主线程的语句检查
    db.run('PRAGMA query_only = ON');
    databases.set(req.workbookId, db);
  }
  const db = databases.get(req.workbookId);
  if (!db) return { ok: false, error: '查询线程中没有该工作簿的数据，请重试。' };

  const stmt = db.prepare(req.sql);
  try {
    const columns = stmt.getColumnNames();
    const rows: Record<string, string | number | null>[] = [];
    while (rows.length < req.maxRows && stmt.step()) {
      const raw = stmt.getAsObject();
      const row: Record<string, string | number | null> = {};
      for (const col of columns) {
        const val = raw[col];
        if (val === undefined || val === null) row[col] = null;
        else row[col] = typeof val === 'number' || typeof val === 'string' ? val : String(val);
      }
      rows.push(row);
    }
    return { ok: true, columns, rows };
  } finally {
    // 语句执行出错时也要释放，否则会一直占用内存
    stmt.free();
  }
}

parentPort!.on('message', (req: SqlWorkerRequest) => {
  run(req)
    .catch((err: unknown): SqlWorkerResponse => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    .then((res) => parentPort!.postMessage(res));
});
