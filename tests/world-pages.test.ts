/** 写作取材的翻页、时间段比对和接收时间。来源是函数桩和真实的 stdio 假服务，不验证真实 MOM-MCP。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { acceptedArgs, mentionsPeriod, reached, windowArgs, windowsToAlign, readToEnd, windowGap, windowOf } from '../server/exec/worldPages.ts';

type Row = Record<string, unknown>;
const context = (at = '2026-01-02T00:00:00Z') => ({ business_as_of: at, watermark: { kind: 'run_commit', event_position: 1 } });
const page = (ids: number[], next: Row, extra: Row = {}) => ({
  ok: true, page_limit: 2, time_context: context(), data: { groups: [{ total: 5 }], items: ids.map((id) => ({ id })), ...next }, ...extra,
});
const ids = (r: Row) => ((r.data as Row).items as { id: number }[]).map((x) => x.id);

const params = (...names: string[]) => names.map((name) => ({ name }));

it('读到末页：明细拼齐，汇总不重复，带上来源要求的水位，不再说“本页最多几条”', async () => {
  const asked: Row[] = [];
  const first = page([1, 2], { next_offset: 2, business_cursor: 7 });
  const r = await readToEnd(first, { line: 'L1' }, params('line', 'offset', 'at_business_cursor'), async (a) => {
    asked.push(a);
    return a.offset === 2 ? page([3, 4], { next_offset: 4 }) : page([5], { next_offset: null });
  });
  assert.deepEqual(ids(r), [1, 2, 3, 4, 5]);
  assert.deepEqual(asked, [2, 4].map((offset) => ({ line: 'L1', offset, at_business_cursor: 7 })));
  assert.deepEqual((r.data as Row).groups, [{ total: 5 }]);
  assert.equal(r.page_limit, undefined);
  assert.match(String(r.pages_note), /读到末页，共 3 页 5 行/);
});

it('只有一页、来源没声明续页参数时原样返回；模型自己指定了位置时不续读', async () => {
  const never = async () => assert.fail('不应续读');
  const one = page([1], { next_offset: null });
  const more = page([1, 2], { next_offset: 2 });
  assert.equal(await readToEnd(one, {}, params('offset'), never), one);
  assert.equal(await readToEnd(more, {}, params('line'), never), more);
  assert.deepEqual(ids(await readToEnd(more, { offset: 0 }, params('offset'), never)), [1, 2]);
});

it('没有读完时保留已读到的并写明原因', async () => {
  const cases: [string, () => Promise<Row>, RegExp][] = [
    ['失败', async () => ({ ok: false, error: '断开' }), /只有前 2 行：后面的页没有读到/],
    ['变了', async () => page([3], {}, { time_context: context('2026-01-02T00:01:00Z') }), /只有前 2 行：读取期间来源数据变了/],
    ['截断', async () => page([3], { next_offset: null }, { truncated: true }), /只有前 2 行$/],
  ];
  for (const [name, read, why] of cases) {
    const r = await readToEnd(page([1, 2], { next_offset: 2 }), {}, params('offset'), read);
    assert.deepEqual(ids(r), [1, 2], name);
    assert.match(String(r.pages_note), why, name);
    assert.equal((r.data as Row).next_offset, 2, name + '：仍标着后面还有');
    assert.equal(r.page_limit, 2, name);
  }
});

it('时间段：不同才提醒，差一两分钟算相同，来源没写明的不猜', () => {
  const week = { title: '质量', window: windowOf({ data: { from: '2026-01-01T09:01:00-08:00', to: '2026-01-08T09:01:00-08:00' } }) };
  const nearly = { title: '良率', window: windowOf({ data: { from: '2026-01-01T09:00:00-08:00', to: '2026-01-08T09:01:00-08:00' } }) };
  const day = { title: '设备', window: windowOf({ data: {}, time_context: { coverage: { from: '2026-01-07T09:01:00-08:00', covered_to: '2026-01-08T09:01:00-08:00' } } }) };
  const unknown = { title: '库存', window: windowOf({ data: { from: '昨天', to: '今天' } }) };
  assert.equal(unknown.window, undefined);
  const all = [week, nearly, day, unknown];
  assert.equal(windowGap(week, [week, nearly, unknown]), undefined);
  assert.equal(windowGap(unknown, all), undefined);
  const gap = windowGap(week, all)!;
  assert.match(gap, /这份是 2026-01-01T09:01:00-08:00～2026-01-08T09:01:00-08:00；「设备」是 2026-01-07T09:01:00-08:00/);
  assert.doesNotMatch(gap, /良率|库存/);
  assert.match(windowGap(day, all)!, /「质量」.*「良率」/);
});

const cwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldpages-'));
let llm: Server | undefined;
after(async () => {
  llm?.closeAllConnections(); llm?.close();
  await (await import('../server/world/index.ts')).getWorldRegistry().close().catch(() => {});
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('取材走完整流程：班次清单不止一页时素材里有末页的行，接收时间逐次记录', async () => {
  const fake = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');
  process.chdir(dir);
  fs.writeFileSync('.agentpod_worlds.json', JSON.stringify({ worlds: [{ id: 'mes', label: '制造执行', type: 'mcp-world', command: process.execPath, args: [fake], env: { CARD: 'on', QUERY: 'on', ATTAINMENT: 'on', SHIFTS: 'on', SHIFT_HISTORY: 'on' } }] }));
  const { gatherWorld } = await import('../server/exec/dataMaterials.ts');
  const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');
  let turn = 0;
  const query = (id: string, operation: string, args: object) => ({ id, type: 'function', function: { name: 'world_query', arguments: JSON.stringify({ world_id: 'mes', operation, arguments_json: JSON.stringify(args) }) } });
  llm = createServer(async (req, res) => {
    for await (const _ of req) { /* 读完请求 */ }
    if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
    // 第二轮晚一点再读，两次的接收时间应当不同
    if (turn === 1) await new Promise((r) => setTimeout(r, 30));
    const call = [query('a', 'mes.production.shifts', {}), query('b', 'mes.work_order.find', { order_number: 'WO-1' })][turn++];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: call ? '' : '完成', ...(call ? { tool_calls: [call] } : {}) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
  await new Promise<void>((r) => llm!.listen(0, '127.0.0.1', () => r()));
  const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: 'http://127.0.0.1:' + (llm.address() as { port: number }).port + '/v1' };
  const g = await gatherWorld({ prompt: '从MES读取班次写报告', docs: [], settings: DEFAULT_GATEWAY_SETTINGS, endpoint, toolEndpoint: endpoint, tables: [], disabledTables: [], schema: '', emit: () => {}, record: () => {} } as unknown as Parameters<typeof gatherWorld>[0]);
  const shifts = g.docs[0].fullText;
  const total = Number(shifts.match(/^total：(\d+)/m)![1]);
  assert.ok(total > 25, '假服务应当不止一页');
  assert.match(shifts, new RegExp('分页已由代码读到末页，共 \\d+ 页 ' + total + ' 行'));
  assert.match(shifts, new RegExp('第' + total + '条'));
  assert.doesNotMatch(shifts, /只算本次返回|结果已截断/);
  const received = g.docs.map((d) => d.fullText.match(/本机接收 ([^；\s]+)/)![1]);
  assert.ok(received[1] > received[0], received.join());
});

it('有明确提问时逐个写明依据：没读过的补读，补不到的写进问题；没有提问就不核对', async () => {
  process.chdir(dir);
  // 沿用上一项写好的来源配置
  const { gatherWorld } = await import('../server/exec/dataMaterials.ts');
  const { DEFAULT_GATEWAY_SETTINGS } = await import('../src/shared/types.ts');
  const call = (operation: string, args: object) => [{ id: operation, type: 'function', function: { name: 'world_query', arguments: JSON.stringify({ world_id: 'mes', operation, arguments_json: JSON.stringify(args) }) } }];
  const first = [call('mes.work_order.find', { order_number: 'WO-1' }), '完成'];
  const shift = { question: '哪个班次的产量最低', operation: 'mes.production.shifts', object: 'shift', field: 'line' };
  const answers = (...list: object[]) => JSON.stringify({ answers: list });
  const run = async (prompt: string, replies: (string | ReturnType<typeof call>)[]) => {
    const asked: string[] = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (req.method === 'GET') { res.writeHead(404); res.end(); return; }
      asked.push(JSON.stringify(JSON.parse(body).messages.at(-1)));
      const reply = replies.shift() ?? '完成';
      const message = typeof reply === 'string' ? { content: reply } : { content: '', tool_calls: reply };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const endpoint = { provider: 'local' as const, modelId: 'm', baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
    try {
      const g = await gatherWorld({ prompt, docs: [], settings: DEFAULT_GATEWAY_SETTINGS, endpoint, toolEndpoint: endpoint, tables: [], disabledTables: [], schema: '', emit: () => {}, record: () => {} } as unknown as Parameters<typeof gatherWorld>[0]);
      return { asked, reads: g.reads!.map((r) => r.args.operation), problems: g.problems };
    } finally { server.closeAllConnections(); server.close(); }
  };
  const ask = '从MES取数写报告，要回答：哪个班次的产量最低？';
  const filled = await run(ask, [...first, answers(shift), call('mes.production.shifts', {}), answers(shift)]);
  assert.deepEqual(filled.reads, ['mes.work_order.find', 'mes.production.shifts']);
  assert.deepEqual(filled.problems, []);
  const check = filled.asked.find((x) => x.includes('先不要结束'))!;
  assert.match(check, /mes\.work_order\.find [^：]*（已读）：/);
  assert.match(check, /mes\.production\.shifts [^：（]*：/);
  assert.match(filled.asked.find((x) => x.includes('还没有依据'))!, /哪个班次的产量最低：「列出班次」还没有读到/);
  // 依据都读过了就不再追问
  const ready = { question: '工单号', operation: 'mes.work_order.find', field: '不透明引用' };
  const done = await run(ask, [...first, answers(ready)]);
  assert.ok(!done.asked.some((x) => x.includes('还没有依据')));
  assert.deepEqual(done.problems, []);
  // 补读的一份仍不成立（只有一个对象），再追一轮
  const single = { question: '哪个工单', operation: 'mes.work_order.find', object: '不透明引用', field: '不透明引用' };
  const again = await run(ask, [...first, answers(single, shift), call('mes.production.shifts', {}), answers(single, shift), '完成']);
  assert.equal(again.asked.filter((x) => x.includes('还没有依据')).length, 2);
  // 模型被要求补读后仍然没读：如实写进交付说明
  const skipped = await run(ask, [...first, answers(shift), '完成']);
  assert.deepEqual(skipped.problems, ['提问「哪个班次的产量最低」没有找到能回答的数据：「列出班次」还没有读到']);
  // 没按格式回复时不下结论
  assert.deepEqual((await run(ask, [...first])).problems, []);
  const plain = await run('从MES取数写一份周报', [...first]);
  assert.deepEqual(plain.reads, ['mes.work_order.find']);
  assert.ok(!plain.asked.some((x) => x.includes('先不要结束')));
});

it('提问有没有说时间', () => {
  for (const x of ['近7天的良率', '最近一周停机多少', '昨天夜班产量', '2026-01-03 的缺陷', '写一份周报', '过去 24 小时', '目前哪台停着']) assert.ok(mentionsPeriod(x), x);
  for (const x of ['哪台设备的质量表现最差？约3000字', '哪台设备接近满负荷', '哪个班次的产量最低', '分 5 章写，html 格式']) assert.ok(!mentionsPeriod(x), x);
});

it('统一时间段：取用得最多的，一样多取长的；模型自己指定的、不能指定起点的、别的来源的不动', () => {
  const week = { from: '2026-01-01T09:01:00-08:00', to: '2026-01-08T09:01:00-08:00' };
  const day = { from: '2026-01-07T09:01:00-08:00', to: '2026-01-08T09:01:00-08:00' };
  const read = (window: typeof week | undefined, more = {}) => ({ title: '', window, source: 'mes', own: false, adjustable: true, ...more });
  const picked = (list: ReturnType<typeof read>[]) => windowsToAlign(list).map((x) => [x.index, x.window.from]);
  assert.deepEqual(picked([read(week), read(day)]), [[1, week.from]]);
  assert.deepEqual(picked([read(week), read(day), read(day)]), [[0, day.from]]);
  for (const more of [{ own: true }, { adjustable: false }, { source: 'erp' }]) assert.deepEqual(picked([read(week), read(undefined), read(day, more)]), []);
  assert.deepEqual(picked([read(week), read(week)]), []);
  // 同一段里起点差一分钟时照最晚的，来源才不会拒绝
  const early = { ...week, from: '2026-01-01T09:00:00-08:00' };
  assert.deepEqual(picked([read(early), read(week), read(early), read(day)]), [[3, week.from]]);
  // 终点一致时不填 to；不一致才填
  assert.deepEqual(windowArgs({ limit: 100 }, day, week), [{ limit: 100, from: week.from }, { limit: 100, from: '2026-01-01T17:02:00.000Z' }, { limit: 100, from: '2026-01-01T17:03:00.000Z' }]);
  assert.deepEqual(windowArgs({}, day, { from: week.from, to: day.from }), [{ from: week.from, to: day.from }]);
  // 起止时间被来源拒绝：取整过的起点换回来源的原值，差得远的改用默认时间段
  assert.deepEqual(acceptedArgs({ limit: 5, from: '2026-01-01T09:00:00-08:00', to: week.to }, [undefined, early, week]), [{ limit: 5, from: week.from }, { limit: 5 }]);
  assert.deepEqual(acceptedArgs({ from: '2025-12-01T00:00:00-08:00' }, [week]), [{}]);
  assert.deepEqual(acceptedArgs({ from: '2026-01-01' }, []), [{}]);
  assert.deepEqual(acceptedArgs({ limit: 5 }, [week]), []);
  // 来源没按要求给时不采用
  assert.ok(reached({ ok: true, data: week }, week));
  assert.ok(!reached({ ok: true, data: day }, week));
  assert.ok(!reached({ ok: false, data: week }, week));
});
