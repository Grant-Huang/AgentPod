/**
 * 只读 SQL 沙箱：慢查询不卡住服务、结果行数有上限、只读查询不误拒、写入一律拒绝。
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createSampleWorkbook, executeReadOnlySql } from '../server/excelToSql.ts';

/** 生成 1..n 的递归 CTE，用来造大结果集 */
const series = (n: number) => `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${n})`;
const ENDLESS = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

describe('只读 SQL 沙箱', () => {
  let id = '';
  before(async () => {
    id = (await createSampleWorkbook('ecommerce')).workbookId;
  });

  it('无限递归到时中止，期间主线程照常工作，之后的查询正常', async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 10);
    const endless = executeReadOnlySql(id, ENDLESS, 500);
    const queued = executeReadOnlySql(id, 'SELECT count(*) AS n FROM orders'); // 排在后面，不受牵连
    const res = await endless;
    clearInterval(timer);
    assert.equal(res.ok, false);
    assert.match(res.error!, /已中止/);
    assert.ok(ticks >= 5, `主线程应继续运行，实际只触发 ${ticks} 次`);
    const next = await queued;
    assert.equal(next.ok, true, next.error);
    assert.ok(Number(next.rows[0].n) > 0);
  });

  it('行数上限：子查询、CTE 里的 LIMIT 不算，最外层 LIMIT 生效且有硬上限', async () => {
    const count = async (sql: string) => (await executeReadOnlySql(id, sql)).rowCount;
    assert.equal(await count(`${series(9000)} SELECT x FROM c`), 200);
    assert.equal(await count(`${series(9000)} SELECT x FROM c WHERE x > (SELECT 0 LIMIT 1)`), 200);
    assert.equal(await count(`${series(9000)} SELECT x FROM c -- LIMIT 9000`), 200);
    assert.equal(await count(`${series(9000)} SELECT x FROM c LIMIT 3`), 3);
    assert.equal(await count(`${series(9000)} SELECT x FROM c LIMIT 1000`), 1000);
    assert.equal(await count(`${series(9000)} SELECT x FROM c LIMIT 9000`), 5000);
  });

  it('正常的只读查询不误拒', async () => {
    const value = async (sql: string) => {
      const r = await executeReadOnlySql(id, sql);
      assert.equal(r.ok, true, `${sql}: ${r.error}`);
      return Object.values(r.rows[0])[0];
    };
    assert.equal(await value("SELECT REPLACE('a-b', '-', '')"), 'ab');
    assert.equal(await value("SELECT 'last update; drop'"), 'last update; drop');
    assert.equal(await value("SELECT 'it''s; delete'"), "it's; delete");
    assert.equal(await value('SELECT 1 AS "create"'), 1);
    assert.equal(await value('SELECT 2; -- 末尾注释'), 2);
  });

  it('写入与多条语句仍被拒绝，数据不变', async () => {
    const n = async () => (await executeReadOnlySql(id, 'SELECT count(*) AS n FROM orders')).rows[0].n;
    const before = await n();
    for (const sql of [
      'DELETE FROM orders',
      'WITH t AS (SELECT 1) DELETE FROM orders',
      'WITH t AS (SELECT 1) REPLACE/**/INTO orders SELECT * FROM orders',
      "SELECT 'a'; DELETE FROM orders",
      'PRAGMA query_only = OFF',
      '',
      '-- 只有注释',
    ]) {
      const r = await executeReadOnlySql(id, sql);
      assert.equal(r.ok, false, sql);
    }
    assert.equal(await n(), before);
  });

  it('语句出错时返回 SQLite 的原因，供模型修正', async () => {
    const r = await executeReadOnlySql(id, 'SELECT no_such_column FROM orders');
    assert.equal(r.ok, false);
    assert.match(r.error!, /no_such_column/);
  });

  it('工作簿多于线程缓存数量时，被换出的仍能查询', async () => {
    const ids = [id];
    for (let i = 0; i < 5; i += 1) ids.push((await createSampleWorkbook('saas')).workbookId);
    for (const w of [...ids, ...ids]) {
      const r = await executeReadOnlySql(w, 'SELECT count(*) AS n FROM sqlite_master');
      assert.equal(r.ok, true, r.error);
    }
  });
});
