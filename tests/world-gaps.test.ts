/**
 * 缺口记录：账本规则（证据、去重、计数、上限）、record_gap 工具（用真实 stdio 假世界服务）、
 * 以及 /api/gaps 接口。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import express from 'express';
import {
  GapEvidenceCollector,
  GapLedger,
  getWorldRegistry,
  runRecordGap,
  runWorldTool,
} from '../server/world/index.ts';
import { resetWorldRegistryForTests } from '../server/world/config.ts';
import { dedupKey, exportMarkdown, MAX_PER_ANALYSIS, MAX_RECORDS, setGapLedgerForTests, type GapContext, type WorldCallEvidence } from '../server/world/gaps.ts';
import { gapsRouter } from '../server/world/gapRoutes.ts';

const FAKE = path.resolve(import.meta.dirname, 'fixtures/fake-world-server.mjs');

// —— 账本规则（纯逻辑，不起进程）——
const ev = (tool: WorldCallEvidence['tool'], worldId: string, outcome: WorldCallEvidence['outcome'] = 'ok', code?: string): WorldCallEvidence => ({ tool, worldId, outcome, ...(code ? { code } : {}) });
const ctx = (analysisId: string, evidence: WorldCallEvidence[], ops: string[] = ['mes.work_order.read_status']): GapContext => ({
  analysisId,
  evidence,
  world: { worldId: 'mes', domainLabel: '制造执行', sourceLabel: 'OpenMES（plant-a）', operationIds: new Set(ops) },
  knownWorldIds: new Set(['mes']),
});
const sub = (over: Partial<Parameters<GapLedger['record']>[0]> = {}) => ({ kind: 'supply' as const, worldId: 'mes', need: '设备停机原因（按班次）', question: '上周哪台设备停机最多？为什么？', ...over });

describe('GapLedger 账本规则', () => {
  it('没有证据不能记：supply 要先 world_describe，availability 要真的失败过', () => {
    const l = new GapLedger(null);
    const r1 = l.record(sub(), ctx('a1', []));
    assert.equal(r1.ok, false);
    assert.match((r1 as { reason: string }).reason, /world_describe/);
    // 只 describe 失败了也不行
    assert.equal(l.record(sub(), ctx('a1', [ev('world_describe', 'mes', 'error', 'WORLD_UNAVAILABLE')])).ok, false);
    // availability：describe 成功但没有失败的读取 → 拒绝
    const r2 = l.record(sub({ kind: 'availability' }), ctx('a1', [ev('world_describe', 'mes')]));
    assert.equal(r2.ok, false);
    assert.match((r2 as { reason: string }).reason, /没有失败或为空/);
    assert.equal(l.list().length, 0);
  });

  it('有证据就记；availability 接受读取报错或 observe 读回为空，但 poll 空页不算', () => {
    const l = new GapLedger(null);
    assert.equal(l.record(sub(), ctx('a1', [ev('world_describe', 'mes')])).ok, true);
    assert.equal(l.record(sub({ kind: 'availability', need: '工单状态读取失败' }), ctx('a2', [ev('world_observe', 'mes', 'error', 'WORLD_UNAVAILABLE')])).ok, true);
    assert.equal(l.record(sub({ kind: 'availability', need: '设备状态读回为空' }), ctx('a3', [ev('world_observe', 'mes', 'empty')])).ok, true);
    // GapEvidenceCollector 不会把 poll 空页登记成 empty（见下一个测试），这里直接验证 poll+ok 不够
    assert.equal(l.record(sub({ kind: 'availability', need: '事件读取为空' }), ctx('a4', [ev('world_poll', 'mes', 'ok')])).ok, false);
  });

  it('查询为空只有已核验且同操作才可记，后续成功、权限或参数错误均不可记', () => {
    const l=new GapLedger(null);
    const c=new GapEvidenceCollector();
    const operation='mes.work_order.read_status';
    const args={world_id:'mes',operation};
    const record=(id=operation)=>l.record(sub({kind:'availability',closestOperationId:id}),ctx('a',[...c.evidence]));
    for(const code of ['INVALID_ARGUMENT','ACCESS_DENIED','NOT_VISIBLE']) c.observe('world_query',args,{ok:false,code});
    c.observe('world_query',args,{ok:true,query_audit:{empty:true,verified:false}});
    assert.equal(record().ok,false);
    c.observe('world_query',args,{ok:true,query_audit:{empty:true,verified:true}});
    assert.equal(record('other').ok,false);
    assert.equal(record().ok,true);
    c.observe('world_query',args,{ok:true,query_audit:{empty:false,verified:true}});
    assert.equal(record().ok,false);
  });

  it('NOT_VISIBLE 不是缺口证据：只有它就不能记可用性缺口；有真正的失败（来源不可用）才行', () => {
    const l = new GapLedger(null);
    const nv = ev('world_query', 'mes', 'error', 'NOT_VISIBLE');
    const r = l.record(sub({ kind: 'availability', need: '工单迟交证据读不到' }), ctx('a1', [ev('world_describe', 'mes'), nv]));
    assert.equal(r.ok, false);
    assert.match((r as { reason: string }).reason, /NOT_VISIBLE/);
    assert.match((r as { reason: string }).reason, /不构成数据缺口的证据/);
    assert.equal(l.list().length, 0);
    // 同一轮里还有一次真正的失败：那一次才是证据
    const ok = l.record(sub({ kind: 'availability', need: '工单迟交证据读不到' }), ctx('a2', [nv, ev('world_query', 'mes', 'error', 'WORLD_UNAVAILABLE')]));
    assert.equal(ok.ok, true);
    // 其它世界的失败不算本世界的证据（原有规则不变）
    assert.equal(l.record(sub({ kind: 'availability', need: '另一个读不到' }), ctx('a3', [ev('world_query', 'other', 'error', 'WORLD_UNAVAILABLE')])).ok, false);
  });

  it('GapEvidenceCollector：world_query 的错误码原样登记；成功的 world_query 不算"读回为空"', () => {
    const c = new GapEvidenceCollector();
    c.observe('world_query', { world_id: 'mes' }, { ok: false, code: 'NOT_VISIBLE', error: 'x' });
    c.observe('world_query', { world_id: 'mes' }, { ok: true, data: {} });
    assert.deepEqual(c.evidence.map((e) => [e.tool, e.outcome, e.code]), [
      ['world_query', 'error', 'NOT_VISIBLE'],
      ['world_query', 'ok', undefined],
    ]);
  });

  it('supply 且没有 world_id：要先 world_list；编造的 world_id 被拒', () => {
    const l = new GapLedger(null);
    const noWorld = (evid: WorldCallEvidence[]) => l.record(sub({ worldId: undefined, need: '没有任何世界覆盖的质量数据' }), { ...ctx('a1', evid), world: undefined });
    assert.equal(noWorld([]).ok, false);
    assert.equal(noWorld([ev('world_list', '')]).ok, true);
    const fake = l.record(sub({ worldId: 'ghost' }), ctx('a2', [ev('world_describe', 'ghost')]));
    assert.equal(fake.ok, false);
    assert.match((fake as { reason: string }).reason, /不是已连接的世界/);
  });

  it('去重与计数：同一缺口不同分析 +1；同一分析重复提交不 +1；措辞只差标点空格也合并', () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    const a = l.record(sub(), ctx('a1', e));
    assert.ok(a.ok && a.created && a.gap.blockedCount === 1);
    const again = l.record(sub(), ctx('a1', e));
    assert.ok(again.ok && !again.created && !again.countedThisAnalysis && again.gap.blockedCount === 1);
    const b = l.record(sub({ need: '设备停机原因 (按班次)', question: '这个月哪条线停机最多？' }), ctx('a2', e));
    assert.ok(b.ok && !b.created && b.countedThisAnalysis && b.gap.blockedCount === 2);
    assert.equal(l.list().length, 1);
    assert.equal(l.list()[0].occurrences.length, 2);
    // 不同的缺口分开
    assert.ok((l.record(sub({ need: '物料批次质检结果' }), ctx('a2', e)) as { created: boolean }).created);
    assert.equal(l.list().length, 2);
  });

  it('availability 指明了对应操作就按操作合并，不管文字怎么写', () => {
    const l = new GapLedger(null);
    const e = [ev('world_observe', 'mes', 'error', 'WORLD_UNAVAILABLE')];
    const op = 'mes.work_order.read_status';
    assert.ok((l.record(sub({ kind: 'availability', need: '读工单状态失败', closestOperationId: op }), ctx('a1', e)) as { created: boolean }).created);
    const r = l.record(sub({ kind: 'availability', need: '工单状态读不出来', closestOperationId: op }), ctx('a2', e));
    assert.ok(r.ok && !r.created && r.gap.blockedCount === 2);
    assert.equal(dedupKey('availability', 'mes', 'x', op), dedupKey('availability', 'mes', 'y', op));
    assert.notEqual(dedupKey('supply', 'mes', 'x', op), dedupKey('supply', 'mes', 'y', op), 'supply 不按操作合并');
  });

  it('closest_operation_id 必须存在于卡片：编造的被丢弃并提示，不拒绝整条', () => {
    const l = new GapLedger(null);
    const r = l.record(sub({ closestOperationId: 'mes.fake.op' }), ctx('a1', [ev('world_describe', 'mes')]));
    assert.ok(r.ok && r.gap.closestOperationId === null && /已忽略/.test(r.note ?? ''));
    const ok = l.record(sub({ need: '另一个缺口需求', closestOperationId: 'mes.work_order.read_status' }), ctx('a1', [ev('world_describe', 'mes')]));
    assert.ok(ok.ok && ok.gap.closestOperationId === 'mes.work_order.read_status');
  });

  it(`同一次分析最多新增 ${MAX_PER_ANALYSIS} 条；已有缺口的重复提交不受限`, () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    for (let i = 0; i < MAX_PER_ANALYSIS; i++) assert.ok(l.record(sub({ need: `缺口需求编号${i}号` }), ctx('a1', e)).ok);
    const over = l.record(sub({ need: '多出来的第六条缺口' }), ctx('a1', e));
    assert.equal(over.ok, false);
    assert.ok(l.record(sub({ need: '缺口需求编号0号' }), ctx('a1', e)).ok, '已有的重复提交仍然放行');
    assert.ok(l.record(sub({ need: '多出来的第六条缺口' }), ctx('a2', e)).ok, '换一次分析就重新计数');
  });

  it('太短的 need / question 被拒；超长被截断', () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    assert.equal(l.record(sub({ need: '短' }), ctx('a1', e)).ok, false);
    assert.equal(l.record(sub({ question: '？' }), ctx('a1', e)).ok, false);
    const r = l.record(sub({ need: '长'.repeat(500), question: '问'.repeat(900) }), ctx('a1', e));
    assert.ok(r.ok && r.gap.need.length === 200 && r.gap.occurrences[0].question.length === 300);
  });

  it('已交付 / 已忽略的缺口再次被挡住：重新变回待办', () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    const g = (l.record(sub(), ctx('a1', e)) as { gap: { id: string } }).gap;
    l.setStatus(g.id, 'exported');
    assert.equal(l.get(g.id)!.status, 'exported');
    assert.ok(l.get(g.id)!.exportedAt);
    l.record(sub(), ctx('a2', e));
    assert.equal(l.get(g.id)!.status, 'open');
    assert.equal(l.setStatus('nope', 'open'), undefined);
  });

  it('列表按被挡住的次数排序；落盘后能读回，文件权限 0600', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gaps-'));
    const f = path.join(dir, 'g.json');
    try {
      const l = new GapLedger(f);
      const e = [ev('world_describe', 'mes')];
      l.record(sub({ need: '只被挡一次的缺口' }), ctx('a1', e));
      l.record(sub({ need: '被挡三次的缺口' }), ctx('a1', e));
      l.record(sub({ need: '被挡三次的缺口' }), ctx('a2', e));
      l.record(sub({ need: '被挡三次的缺口' }), ctx('a3', e));
      assert.deepEqual(l.list().map((g) => g.blockedCount), [3, 1]);
      const back = new GapLedger(f);
      assert.deepEqual(back.list().map((g) => g.need), ['被挡三次的缺口', '只被挡一次的缺口']);
      assert.equal(back.list()[0].owner, 'local');
      assert.equal(back.list()[0].visibility, 'owner');
      if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
      // 损坏：启动不受影响，但读写都报错且原件不变；修好后同一个账本直接恢复
      const good = fs.readFileSync(f, 'utf8');
      for (const bad of ['{坏的', '{"records":[{"id":"缺字段"}]}']) {
        fs.writeFileSync(f, bad);
        const broken = new GapLedger(f);
        assert.throws(() => broken.list(), /数据缺口文件/);
        assert.throws(() => broken.record(sub({ need: '新的缺口内容' }), ctx('a4', e)), /数据缺口文件/);
        assert.equal(fs.readFileSync(f, 'utf8'), bad);
        fs.writeFileSync(f, good);
        assert.equal(broken.list().length, 2);
      }
      // 保存失败：报错并撤回内存（目标换成非空目录，改名必然失败）
      const l2 = new GapLedger(f);
      const before = JSON.stringify(l2.list());
      fs.rmSync(f);
      fs.mkdirSync(path.join(f, 'x'), { recursive: true });
      assert.throws(() => l2.record(sub({ need: '存不下的缺口' }), ctx('a5', e)), /数据缺口保存失败/);
      assert.throws(() => l2.setStatus(l2.list()[0].id, 'dismissed'), /数据缺口保存失败/);
      assert.equal(JSON.stringify(l2.list()), before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it(`超过 ${MAX_RECORDS} 条先丢已处理的，待办保留，刚写入的不丢`, () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    const first = (l.record(sub({ need: '最早的那条缺口需求' }), ctx('x0', e)) as { gap: { id: string } }).gap.id;
    l.setStatus(first, 'dismissed');
    for (let i = 1; i <= MAX_RECORDS; i++) l.record(sub({ need: `批量缺口需求${i}号条目` }), ctx(`x${i}`, e));
    assert.equal(l.list().length, MAX_RECORDS);
    assert.equal(l.get(first), undefined, '已忽略的最旧一条先被丢');
    assert.ok(l.list().some((g) => g.need === `批量缺口需求${MAX_RECORDS}号条目`), '刚写入的还在');
  });

  it('导出的 Markdown：有缺什么、次数、最接近的操作、问题；没有业务数据；不含 world 连接信息', () => {
    const l = new GapLedger(null);
    const e = [ev('world_describe', 'mes')];
    l.record(sub({ closestOperationId: 'mes.work_order.read_status' }), ctx('a1', e));
    l.record(sub(), ctx('a2', e));
    const md = exportMarkdown(l.list(), new Date('2026-12-12T00:00:00Z'));
    assert.match(md, /设备停机原因（按班次）/);
    assert.match(md, /被挡住的分析：2 次/);
    assert.match(md, /mes\.work_order\.read_status/);
    assert.match(md, /制造执行/);
    assert.match(md, /OpenMES（plant-a）/);
    assert.ok(!/command|args|env/i.test(md));
  });
});

// —— 证据收集器 ——
describe('GapEvidenceCollector', () => {
  it('只记成没成、空不空、错误码；observe 空记 empty，poll 空页不算 empty；不保存业务数据', () => {
    const c = new GapEvidenceCollector();
    c.observe('world_list', {}, { ok: true, worlds: [] });
    c.observe('world_describe', { world_id: 'mes' }, { ok: true, count: 3 });
    c.observe('world_observe', { world_id: 'mes' }, { ok: true, count: 0, objects: [] });
    c.observe('world_poll', { world_id: 'mes' }, { ok: true, count: 0, events: [] });
    c.observe('world_observe', { world_id: 'mes' }, { ok: false, code: 'WORLD_UNAVAILABLE', error: 'x' });
    assert.deepEqual(c.evidence.map((e) => [e.tool, e.worldId, e.outcome, e.code]), [
      ['world_list', '', 'ok', undefined],
      ['world_describe', 'mes', 'ok', undefined],
      ['world_observe', 'mes', 'empty', undefined],
      ['world_poll', 'mes', 'ok', undefined],
      ['world_observe', 'mes', 'error', 'WORLD_UNAVAILABLE'],
    ]);
    assert.ok(Object.values(c.evidence[0]).every((v) => v === undefined || typeof v === 'string'));
    assert.notEqual(new GapEvidenceCollector().analysisId, c.analysisId);
  });
});

// —— record_gap 工具 + 接口：真实 stdio 假世界服务 ——
describe('record_gap 工具与 /api/gaps', () => {
  const origCwd = process.cwd();
  let dir = '';
  let server: import('node:http').Server;
  let url = '';
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gapsapi-'));
    process.chdir(dir);
    const app = express();
    app.use('/api/gaps', gapsRouter());
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await getWorldRegistry().close().catch(() => {});
    resetWorldRegistryForTests();
    setGapLedgerForTests(null);
    for (const f of ['.agentpod_worlds.json', '.agentpod_gaps.json']) fs.rmSync(path.join(dir, f), { force: true });
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    process.chdir(origCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const setup = () => {
    fs.writeFileSync(
      path.join(dir, '.agentpod_worlds.json'),
      JSON.stringify({ worlds: [{ id: 'mes', label: 'MES', type: 'mcp-world', command: process.execPath, args: [FAKE], env: { CARD: 'on', INSTANCE: 'plant-a' } }] }),
    );
    setGapLedgerForTests(new GapLedger(path.join(dir, '.agentpod_gaps.json')));
  };
  /** 模拟 harness：跑一个世界工具并把结果交给收集器 */
  const call = async (c: GapEvidenceCollector, name: Parameters<typeof runWorldTool>[0], args: Record<string, unknown> = {}) => {
    const res = await runWorldTool(name, args);
    c.observe(name, args, res);
    return res;
  };
  const get = async (p: string) => fetch(url + p).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const patch = async (p: string, body: unknown) =>
    fetch(url + p, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

  it('完整链路：没查过被拒 → 查卡片后记录 supply → 第二次分析合并计数 → 读取失败记 availability', async () => {
    setup();
    const c1 = new GapEvidenceCollector();
    // 还没查就记：被拒，原因会回给模型
    const early = await runRecordGap({ kind: 'supply', world_id: 'mes', need: '设备停机原因', question: '哪台设备停机最多？' }, c1);
    assert.equal(early.ok, false);
    assert.match(String(early.error), /world_describe/);

    await call(c1, 'world_list');
    await call(c1, 'world_describe', { world_id: 'mes' });
    const r1: any = await runRecordGap({ kind: 'supply', world_id: 'mes', need: '设备停机原因', question: '哪台设备停机最多？', closest_operation_id: 'mes.downtime.read' }, c1);
    assert.equal(r1.ok, true);
    assert.equal(r1.recorded, 'new');
    assert.equal(r1.blocked_count, 1);

    // 第二次分析：同一缺口合并，次数 +1
    const c2 = new GapEvidenceCollector();
    await call(c2, 'world_describe', { world_id: 'mes' });
    const r2: any = await runRecordGap({ kind: 'supply', world_id: 'mes', need: '设备停机原因', question: '这个月停机原因分布？' }, c2);
    assert.equal(r2.recorded, 'merged');
    assert.equal(r2.blocked_count, 2);

    // 可用性缺口：读一个卡片没声明的对象类型 → 真实报错 → 才允许记
    const c3 = new GapEvidenceCollector();
    const bad = await call(c3, 'world_observe', { world_id: 'mes', object_type: 'equipment' });
    assert.equal(bad.ok, false);
    const r3: any = await runRecordGap({ kind: 'availability', world_id: 'mes', need: '设备状态读取失败', question: '设备现在是什么状态？' }, c3);
    assert.equal(r3.ok, true);

    const { body } = await get('/api/gaps');
    assert.deepEqual(body.gaps.map((g: any) => [g.kind, g.blockedCount]), [['supply', 2], ['availability', 1]]);
    assert.equal(body.gaps[0].domainLabel, 'MES');
    assert.match(body.gaps[0].sourceLabel, /plant-a/);
    assert.equal(body.gaps[0].closestOperationId, 'mes.downtime.read');
  });

  it('参数不合法 / 世界不存在：返回 ok:false，不抛异常', async () => {
    setup();
    const c = new GapEvidenceCollector();
    assert.equal(((await runRecordGap({ kind: 'nonsense', need: '某某缺口需求', question: '某某问题是什么' }, c)) as any).ok, false);
    await call(c, 'world_list');
    const ghost: any = await runRecordGap({ kind: 'supply', world_id: 'ghost', need: '某某缺口需求', question: '某某问题是什么' }, c);
    assert.equal(ghost.ok, false);
    assert.match(String(ghost.error), /不是已连接的世界/);
  });

  it('接口：列表筛选、改状态、导出（不改状态、不含业务数据）；非法状态 400、不存在 404', async () => {
    setup();
    const c = new GapEvidenceCollector();
    await call(c, 'world_describe', { world_id: 'mes' });
    const r: any = await runRecordGap({ kind: 'supply', world_id: 'mes', need: '设备停机原因', question: '哪台设备停机最多？' }, c);
    const id = r.gap_id;

    assert.equal((await get('/api/gaps?status=open')).body.gaps.length, 1);
    assert.equal((await get('/api/gaps?status=dismissed')).body.gaps.length, 0);
    assert.equal((await get('/api/gaps?status=weird')).status, 400);

    const exp = await get('/api/gaps/export');
    assert.equal(exp.status, 200);
    assert.equal(exp.body.count, 1);
    assert.match(exp.body.markdown, /设备停机原因/);
    assert.equal((await get('/api/gaps?status=open')).body.gaps.length, 1, '导出本身不改状态');

    assert.equal((await patch(`/api/gaps/${id}`, { status: 'exported' })).body.gap.status, 'exported');
    assert.equal((await get('/api/gaps/export')).body.count, 0, '默认只导待办');
    assert.equal((await get('/api/gaps/export?status=exported')).body.count, 1);
    assert.equal((await patch(`/api/gaps/${id}`, { status: 'bogus' })).status, 400);
    assert.equal((await patch('/api/gaps/nope', { status: 'open' })).status, 404);
  });
});
