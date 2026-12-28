import assert from 'node:assert/strict';
import { it } from 'node:test';
import { previewHasData, businessFields } from '../src/shared/desktopData.ts';
import { assertSpecReady, SpecNotReadyError } from '../server/desktopDesigner.ts';
import { runDesignTurn } from './design-turn.ts';
import { exampleRegistry, reviewed, verifiedTargets } from './desktopReviewFixture.ts';
import { matchesDesktopScope } from '../server/desktopDataCheck.ts';

const endpoint = { provider: 'local' as const, modelId: 'qwen3.8-9b', thinking: 'off' as const };
const messages = [{ role: 'user' as const, text: '看工单数量' }];
const proposal = { goal: '工单数量', metrics: ['数量'], bindings: [{ worldId: 'mes', operationId: 'wo_list' }], blocks: [{ id: 'qty', label: '数量', worldId: 'mes', operationId: 'wo_list', type: 'number', path: 'data.qty' }] };

it('试读和预览拒绝空列表、仅元数据、全空嵌套、错误及写入预览，保留真实零值', () => {
  assert.equal(previewHasData({ ok: true, data: { ok: true, site_id: 'a', items: [], snapshot_time: '2026-03-08T08:20:00+08:00' } }), false);
  assert.equal(previewHasData({ ok: true, objects: [{ id: 'a', state: { rows: [{ qty: null }] } }] }), false);
  assert.equal(previewHasData({ ok: false, data: { qty: 1 } }), false);
  assert.equal(previewHasData({ ok: true, dryRun: true, data: { qty: 1 } }), false);
  assert.equal(previewHasData({ ok: true, objects: [{ state: { qty: 0 } }] }), true);
  assert.deepEqual(businessFields([{ rows: [{ qty: 0, active: false, desc: '' }] }]), ['rows.active', 'rows.qty']);
  // 按工序分层的明细要列给规划，信封里的操作编号不列
  assert.deepEqual(businessFields([{ operation: 'x.read', layers: { operation: [{ key: 'a', qty: 1 }] } }]), ['layers.operation.key', 'layers.operation.qty']);
  // 嵌套的标量数组（筛选范围之类）不是业务明细，空结果不能因此算“读到数据”
  assert.deepEqual(businessFields([{ items: [], filters: { scope: ['LINE-A'] }, coverage: { source: [{ name: 'MES' }] } }]), []);
});

it('高推理 Agent 先看卡片，试读后只复核字段，缺口阻止签发；不执行写入', async () => {
  const reg = exampleRegistry();
  const trace: string[] = [];
  const query = reg.query.bind(reg);
  reg.query = async (...args) => {
    trace.push('read');
    const result = await query(...args);
    return { ...result, data: { customer: 'PRIVATE_SAMPLE', qty: 0 } };
  };
  const result = await runDesignTurn({ endpoint, messages, reg, invokeModel: async req => {
    assert.equal(req.tier, 'escalation');
    assert.equal(req.endpoint.thinking, 'high');
    assert.equal(req.allowTools, false);
    if (!trace.length) {
      trace.push('plan');
      assert.match(req.messages[0].text!, /wo_list/);
      return { text: JSON.stringify({ spec: proposal }), toolCalls: [] };
    }
    trace.push('audit');
    assert.match(req.messages[0].text!, /qty/);
    assert.doesNotMatch(req.messages[0].text!, /PRIVATE_SAMPLE/);
    return { text: JSON.stringify({ gaps: ['缺少汇总范围'] }), toolCalls: [] };
  } });
  assert.deepEqual(trace, ['plan', 'read', 'audit']);
  assert.equal(result.readiness.state, 'blocked');
  assert.equal(result.readiness.scope, undefined);
  assert.deepEqual(result.spec.dataGaps, ['缺少汇总范围']);
});

it('生成必须确认本次试读，改规格、换源、空数据和越界绑定都不会被放行', async () => {
  const reg = exampleRegistry();
  const result = await runDesignTurn({ endpoint, messages, reg, invokeModel: async req => ({
    text: JSON.stringify(req.messages[0].text!.startsWith('{"targets":') ? verifiedTargets(req.messages[0].text!) : { spec: proposal }), toolCalls: [],
  }) });
  const spec = { ...result.spec, reviewId: result.readiness.scope };
  assert.ok(spec.reviewId);
  await assertSpecReady(spec, reg);
  await assert.rejects(assertSpecReady(result.spec, reg), SpecNotReadyError);
  await assert.rejects(assertSpecReady({ ...spec, goal: '另一个目标' }, reg), SpecNotReadyError);
  await assert.rejects(assertSpecReady(spec, exampleRegistry()), SpecNotReadyError);
  assert.equal(matchesDesktopScope({ worldIds: [], operations: [], acceptsParams: [], intents: [] }, spec), false);
  const query = reg.query.bind(reg);
  reg.query = async (...args) => ({ ...await query(...args), data: { items: [] } });
  await assert.rejects(assertSpecReady(spec, reg), /未读到业务数据/);
});

it('策略关闭后不对禁用接口试读，不能复用旧确认', async () => {
  const reg = exampleRegistry();
  const spec = await reviewed(reg, proposal);
  const worlds = await reg.overview();
  reg.overview = async () => worlds.map(w => ({ ...w, operations: w.operations.map(op => ({ ...op, disabledByPolicy: true })) }));
  reg.query = async () => assert.fail('禁用接口不得调用');
  await assert.rejects(assertSpecReady(spec, reg), /没有数据来源/);
});

it('#258：规划疑点不污染独立字段复核，真实缺口、缺分母或复核截断仍阻断', async () => {
  const note = '已移除能耗';
  for (const audit of [{ gaps: ['缺分母'] }, { gaps: [], truncated: true }, { gaps: [null] }]) {
    let calls = 0;
    const result = await runDesignTurn({ endpoint, messages, reg: exampleRegistry(), invokeModel: async req => {
      if (++calls === 1) return { text: JSON.stringify({ spec: { ...proposal, dataGaps: [note] } }), toolCalls: [] };
      assert.doesNotMatch(req.messages[0].text!, /已移除能耗/);
      assert.match(req.messages[0].text!, /data.qty/);
      return { text: JSON.stringify(audit), toolCalls: [], finishReason: audit.truncated ? 'length' : 'stop' };
    } });
    // 结论不合格式时重问一次；截断不重问
    assert.equal(calls, audit.gaps[0] === null ? 3 : 2);
    assert.equal(result.readiness.state, 'blocked');
    assert.equal(result.readiness.scope, undefined);
    assert.ok(result.readiness.blockers.some(b => /缺分母|复核未完成/.test(b)));
  }
});

it('复核结论首次不合格式，重问后合格才放行；重问带格式提醒，核对内容不变', async () => {
  const seen: Array<{ system: string; body: string }> = [];
  const result = await runDesignTurn({ endpoint, messages, reg: exampleRegistry(), invokeModel: async req => {
    seen.push({ system: req.systemInstruction ?? '', body: req.messages[0].text ?? '' });
    if (seen.length === 1) return { text: JSON.stringify({ spec: proposal }), toolCalls: [] };
    return { text: JSON.stringify(seen.length === 2 ? { verdicts: ['可以'] } : { verdicts: ['ok', 'ok', 'ok'], notes: [] }), toolCalls: [] };
  } });
  assert.equal(result.readiness.state, 'ready');
  assert.equal(seen.length, 3);
  assert.equal(seen[1].body, seen[2].body);
  assert.match(seen[2].system, /不符合上述格式/);
  assert.doesNotMatch(seen[1].system, /不符合上述格式/);
});

it('#258：即使规划称已移除，仍引用的失效绑定、错误字段或关键问题不能降级为提示', async () => {
  for (const change of [
    { bindings: [...proposal.bindings, { worldId: 'mes', operationId: 'missing' }] },
    { blocks: [{ ...proposal.blocks[0], path: 'data.missing' }] },
    { questions: [{ text: '哪条线？', decisive: true }] },
    { dataGaps: Array(9).fill('疑点') },
  ]) {
    let calls = 0;
    const result = await runDesignTurn({ endpoint, messages, reg: exampleRegistry(), invokeModel: async () => {
      calls++;
      return { text: JSON.stringify({ spec: { ...proposal, dataGaps: ['已移除'], ...change }, gaps: [] }), toolCalls: [] };
    } });
    assert.equal(calls, 1);
    assert.equal(result.readiness.state, 'blocked');
    assert.equal(result.readiness.scope, undefined);
  }
});

async function scopedReview(audit: object, reg = exampleRegistry(), previous?: Awaited<ReturnType<typeof runDesignTurn>>) {
  let calls = 0;
  return runDesignTurn({ endpoint, messages, reg, spec: previous?.spec, specRevision: previous?.specRevision,
    invokeModel: async req => {
      if (++calls === 1) return { text: JSON.stringify({ spec: proposal }), toolCalls: [] };
      assert.deepEqual(JSON.parse(req.messages[0].text!).targets, ['工单数量', '数量', 'qty · 数量']);
      return { text: JSON.stringify(audit), toolCalls: [] };
    },
  });
}

it('#254 额外分组和时间窗口只作范围说明，须确认，签名覆盖说明且复核不累积', async () => {
  const reg = exampleRegistry();
  const audit = { verdicts: ['ok', 'ok', 'ok'], notes: ['wider_period', 'extra_dimension', 'extra_dimension'] };
  let turn = await scopedReview(audit, reg);
  assert.equal(turn.readiness.state, 'ready');
  assert.equal(turn.spec.scopeNotes?.length, 2);
  assert.deepEqual(turn.spec.dataGaps, []);
  const reviewedSpec = { ...turn.spec, reviewId: turn.readiness.scope };
  await assert.rejects(assertSpecReady(reviewedSpec, reg), /请知晓/);
  const accepted = { ...reviewedSpec, acceptedScopeNotes: true };
  await assertSpecReady(accepted, reg);
  for (const scopeNotes of [[], ['篡改']]) {
    await assert.rejects(assertSpecReady({ ...accepted, scopeNotes }, reg), SpecNotReadyError);
  }
  const revision = turn.specRevision;
  for (let i = 0; i < 6; i++) {
    turn = await scopedReview(audit, reg, turn);
    assert.equal(turn.specRevision, revision);
    assert.equal(turn.spec.scopeNotes?.length, 2);
    assert.equal(turn.readiness.state, 'ready');
  }
  const next = await scopedReview({ verdicts: audit.verdicts, notes: ['presentation'] }, reg, turn);
  assert.equal(next.spec.scopeNotes?.length, 1);
  assert.equal(next.specRevision, revision + 1);
  await assert.rejects(assertSpecReady({ ...accepted, scopeNotes: next.spec.scopeNotes }, reg), SpecNotReadyError);
});

it('#254 必要口径缺失不得用可选疑点覆盖，混合结果只回传阻断项', async () => {
  for (const reason of ['field', 'denominator', 'coverage', 'grain', 'meaning', 'period']) {
    const turn = await scopedReview({ verdicts: ['ok', reason, 'ok'], notes: ['extra_metric'] });
    assert.equal(turn.readiness.state, 'blocked');
    assert.equal(turn.readiness.scope, undefined);
    assert.equal(turn.spec.scopeNotes, undefined);
    assert.equal(turn.spec.dataGaps.length, 1);
    assert.match(turn.spec.dataGaps[0], /数量/);
    assert.equal(turn.diagnostics.auditGaps, 1);
  }
});

it('复核备注写成 {代码: 说明} 时按代码处理，不作废整份结论；说明文字不采信', async () => {
  const verdicts = ['ok', 'ok', 'ok'];
  const turn = await scopedReview({ verdicts, notes: [{ extra_metric: '任意说明' }] });
  assert.equal(turn.readiness.state, 'ready');
  assert.deepEqual(turn.spec.scopeNotes, ['仅展示已核验指标，不推算范围外指标。']);
  // 未知代码、阻断码或多键对象仍拒签
  for (const note of [{ denominator: 'x' }, { extra_metric: 'x', coverage: 'y' }, {}, ['extra_metric']]) {
    assert.equal((await scopedReview({ verdicts, notes: [note] })).readiness.state, 'blocked');
  }
});

it('#254 缺项、范围外条目、未知类别及混合协议均拒签', async () => {
  const verdicts = ['ok', 'ok', 'ok'];
  for (const audit of [
    { gaps: [] }, { verdicts: ['ok'], notes: [] }, { verdicts: [...verdicts, 'ok'], notes: [] },
    { verdicts: ['ok', 'unknown', 'ok'], notes: [] }, { verdicts, notes: ['denominator'] },
    { verdicts, notes: [], gaps: ['缺分母'] }, { gaps: [], notes: ['extra_metric'] },
  ]) {
    const turn = await scopedReview(audit);
    assert.equal(turn.readiness.state, 'blocked');
    assert.equal(turn.readiness.scope, undefined);
  }
});
