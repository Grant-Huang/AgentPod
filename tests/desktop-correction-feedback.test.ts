import { verifiedTargets } from './desktopReviewFixture.ts';
/**
 * #293：规格对话必须把与当前版本匹配的服务端核验反馈送回下一轮规划。
 * 两组现场证据分开覆盖：确定性区块失败丢失，以及规划备注 / 复核缺口不能被字段名直接清掉。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { turnsToModelMessages } from '../src/shared/desktopConversation.ts';
import { buildDesignFeedback } from '../src/shared/desktopCorrection.ts';
import { emptySpec, type DesktopDesignSpec } from '../src/shared/desktopSpec.ts';
import { runDesignTurn } from '../server/desktopDesigner.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const ENDPOINT = { provider: 'gemini' as const, modelId: 'gemini-3-flash' };

const spec = (over: Partial<DesktopDesignSpec> = {}): DesktopDesignSpec => ({
  ...emptySpec(),
  goal: '班组长看 L1 线工单进度',
  sections: ['KPI', '工单表'],
  metrics: ['完工率'],
  bindings: [{ worldId: 'mes', operationId: 'wo_list', label: '工单列表', reason: '列工单' }],
  blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'objects', columns: [{ key: 'status', label: '状态' }] }],
  ...over,
});

function makeRegistry(onObserve?: () => void): WorldRegistry {
  const reg = new WorldRegistry();
  const backend: WorldBackend = {
    async capabilities() {
      return {
        accessMode: 'read_only',
        objectTypes: ['work_order'],
        eventKinds: [],
        snapshotConsistency: 'consistent',
        actions: [],
        card: {
          cardVersion: '1.2',
          cardRevision: 'rev1',
          domain: { id: 'mes', label: '制造执行' },
          source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
          identifiers: [],
          operations: [
            { id: 'wo_list', label: '工单列表', capability: 'production', kind: 'observe', objectType: 'work_order', mode: 'list', status: 'enabled', maturity: 'verified' },
          ],
        },
      };
    },
    async observe() {
      onObserve?.();
      return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [{ ref: { type: 'work_order', id: '1' }, state: { status: 'running' }, observedAt: '2026-12-11T10:00:00Z' }] };
    },
    async close() {},
  };
  reg.register({ worldId: 'mes', label: '仿真 MES', backend });
  return reg;
}

function planText(req: { messages: Array<{ text?: string }> }): string {
  return req.messages.map((m) => m.text ?? '').join('\n');
}

describe('#293 规划纠错反馈', () => {
  it('图表套用示例字段未通过试读，不把模型猜测的落后时段交给班长', async () => {
    const plan = spec({ blocks: [{ ...spec().blocks[0], columns: undefined, label: '分时产量',
      chart: { kind: 'trend', label: '时段', series: [{ key: '计划' }, { key: '实际' }] } }] });
    const result = await runDesignTurn({
      reg: makeRegistry(), endpoint: ENDPOINT, spec: emptySpec(), specRevision: 0,
      messages: [{ role: 'user', text: '看各小时落后多少' }],
      invokeModel: async () => ({ text: JSON.stringify({ reply: '22时落后最多', spec: plan }), toolCalls: [] }),
    });
    assert.equal(result.readiness.state, 'blocked');
    assert.doesNotMatch(result.reply, /22时/);
    assert.match(result.reply, /分时产量.*未通过数据核对/);
  });

  it('区块路径失败会进入下一轮规划；重复错误路径保持阻断，改对后可确认', async () => {
    const reg = makeRegistry();
    const history: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    let current = emptySpec();
    let revision = 0;
    const planningRequests: string[] = [];

    const turn = async (user: string, next: DesktopDesignSpec, auditGaps: string[] = []) => {
      history.push({ role: 'user', text: user });
      let audit = false;
      const result = await runDesignTurn({
        messages: turnsToModelMessages(history.map((m, i) => ({ id: String(i), createdAt: '', role: m.role, text: m.text }))),
        spec: current,
        specRevision: revision,
        endpoint: ENDPOINT,
        reg,
        invokeModel: async (req) => {
          if (!audit && req.systemInstruction?.includes('架构设计师')) {
            assert.match(req.systemInstruction, /找落后时段.*"kind":"trend"/);
            assert.match(req.systemInstruction, /找最长停机.*"kind":"pareto"/);
            planningRequests.push(planText(req));
            audit = true;
            return { text: JSON.stringify({ reply: '核对', spec: next }), toolCalls: [] };
          }
          return { text: JSON.stringify({ ...(auditGaps.length ? { gaps: auditGaps } : verifiedTargets(req.messages[0].text!)), reply: '请确认或缩小范围' }), toolCalls: [] };
        },
      });
      history.push({ role: 'assistant', text: result.reply });
      current = result.spec;
      revision = result.specRevision;
      return result;
    };

    const first = await turn('做工单看板', spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] }));
    assert.equal(first.readiness.state, 'blocked');
    assert.equal(first.specRevision, 1);
    assert.ok(first.readiness.checks?.some((c) => c.operationId === 'wo_list' && c.fields.includes('status')));
    assert.ok(first.readiness.blockers.some((b) => b.includes('真实回包里没有路径「items」')));

    const second = await turn('仅保留试读成功的部分，请重新核对', spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] }));
    const secondPlan = planningRequests.at(-1) ?? '';
    assert.match(secondPlan, /真实回包里没有路径「items」/);
    assert.match(secondPlan, /orders/);
    assert.match(secondPlan, /"path": "items"|path.: .items/);
    assert.match(secondPlan, /status/);
    assert.doesNotMatch(secondPlan, /running/);
    assert.equal(second.readiness.state, 'blocked');
    assert.equal(second.specRevision, 1);

    const third = await turn('把工单区块路径改成 objects', spec());
    assert.equal(third.readiness.state, 'ready');
    assert.equal(third.specRevision, 2);
    assert.ok(third.readiness.scope);
  });

  it('对照组：复核缺口会进入下一轮规划，且试读字段不能直接清掉语义缺口', async () => {
    const reg = makeRegistry();
    let current = emptySpec();
    let revision = 0;
    const planningRequests: string[] = [];
    const ask = async (auditGaps: string[]) => {
      let planned = false;
      const result = await runDesignTurn({
        messages: [{ role: 'user', text: '做工单看板' }],
        spec: current,
        specRevision: revision,
        endpoint: ENDPOINT,
        reg,
        invokeModel: async (req) => {
          if (!planned && req.systemInstruction?.includes('架构设计师')) {
            planned = true;
            planningRequests.push(planText(req));
            return { text: JSON.stringify({ reply: '核对', spec: spec() }), toolCalls: [] };
          }
          return { text: JSON.stringify({ ...(auditGaps.length ? { gaps: auditGaps } : verifiedTargets(req.messages[0].text!)), reply: '还缺分母' }), toolCalls: [] };
        },
      });
      current = result.spec;
      revision = result.specRevision;
      return result;
    };

    const first = await ask(['缺测试分母']);
    assert.equal(first.readiness.state, 'blocked');
    assert.deepEqual(first.spec.dataGaps, ['缺测试分母']);
    const second = await ask(['缺测试分母']);
    assert.match(planningRequests.at(-1) ?? '', /缺测试分母/);
    assert.equal(second.readiness.state, 'blocked');
    const third = await ask([]);
    assert.match(planningRequests.at(-1) ?? '', /缺测试分母/);
    assert.equal(third.readiness.state, 'ready');
  });

  it('同一接口可以同时有试读成功和区块失败，反馈分开写明', async () => {
    const reg = makeRegistry();
    const mixed = spec({
      blocks: [
        { id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'objects', columns: [{ key: 'status', label: '状态' }] },
        { id: 'bad', label: '错路径', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] },
      ],
    });
    const first = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      spec: emptySpec(),
      specRevision: 0,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) return { text: JSON.stringify({ reply: '核对', spec: mixed }), toolCalls: [] };
        return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [] };
      },
    });
    assert.equal(first.readiness.state, 'blocked');
    assert.equal(first.readiness.blocks?.find((b) => b.id === 'orders')?.ok, true);
    assert.equal(first.readiness.blocks?.find((b) => b.id === 'bad')?.ok, false);

    let seen = '';
    await runDesignTurn({
      messages: [{ role: 'user', text: '请按失败区块修正' }],
      spec: first.spec,
      specRevision: first.specRevision,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) {
          seen = planText(req);
          return { text: JSON.stringify({ reply: '核对', spec: mixed }), toolCalls: [] };
        }
        return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [] };
      },
    });
    assert.match(seen, /"id": "orders"/);
    assert.match(seen, /"ok": true/);
    assert.match(seen, /"id": "bad"/);
    assert.match(seen, /真实回包里没有路径「items」/);
    assert.match(seen, /试读成功/);
  });

  it('无效 JSON 保留原规格，诊断标出解析回退，且不把会话全文写进诊断', async () => {
    const prev = spec();
    const result = await runDesignTurn({
      messages: [{ role: 'user', text: '把秘密口令写进诊断' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async () => ({ text: '这不是 JSON', toolCalls: [], finishReason: 'stop' }),
    });
    assert.equal(result.specRevision, 4);
    assert.equal(result.spec.blocks[0]?.path, 'objects');
    assert.equal(result.diagnostics.parseFallback, true);
    assert.equal(result.diagnostics.candidateChanged, null);
    assert.equal(result.diagnostics.instructionDelivered, true);
    assert.doesNotMatch(JSON.stringify(result.diagnostics), /秘密口令/);
  });

  it('明确缩减后连续无变化时列出未解决项和可选缩减方案，不静默删需求', async () => {
    const reg = makeRegistry();
    const blocked = spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] });
    const first = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: JSON.stringify({ reply: '核对', spec: blocked }), toolCalls: [] }),
    });
    const unchanged = async (text: string, history: Array<{ role: 'user' | 'assistant'; text: string }>) => runDesignTurn({
      messages: [...history, { role: 'user', text }],
      spec: first.spec,
      specRevision: first.specRevision,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: JSON.stringify({ reply: '仍按原规格', spec: blocked }), toolCalls: [] }),
    });
    const second = await unchanged('仅保留有数据的部分，重新核对', [{ role: 'user', text: '做工单看板' }, { role: 'assistant', text: first.reply }]);
    const third = await unchanged('继续缩小范围，只保留能核验的区块', [
      { role: 'user', text: '做工单看板' },
      { role: 'assistant', text: first.reply },
      { role: 'user', text: '仅保留有数据的部分，重新核对' },
      { role: 'assistant', text: second.reply },
    ]);
    assert.equal(third.specRevision, first.specRevision);
    assert.equal(third.spec.blocks[0]?.path, 'items');
    assert.equal(third.spec.metrics[0], '完工率');
    assert.match(third.reply, /未解决/);
    assert.match(third.reply, /真实回包里没有路径「items」/);
    assert.ok(third.shrinkOptions?.some((o) => o.includes('objects') || o.includes('移除区块')));
    assert.equal(third.diagnostics.candidateChanged, false);
  });

  it('有效改动保存后重开，反馈对应当前修订号；过期反馈和客户端自报结果不能放行', async () => {
    const reg = makeRegistry();
    const bad = spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] });
    const blocked = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: JSON.stringify({ reply: '核对', spec: bad }), toolCalls: [] }),
    });
    const fixed = await runDesignTurn({
      messages: [{ role: 'user', text: '路径改成 objects' }],
      spec: blocked.spec,
      specRevision: blocked.specRevision,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) return { text: JSON.stringify({ reply: '已改路径', spec: spec() }), toolCalls: [] };
        return { text: JSON.stringify({ ...verifiedTargets(req.messages[0].text!), reply: '可以确认' }), toolCalls: [] };
      },
    });
    assert.equal(fixed.readiness.state, 'ready');
    const reopened = JSON.parse(JSON.stringify(fixed.spec)) as DesktopDesignSpec;
    let seen = '';
    const again = await runDesignTurn({
      messages: [{ role: 'user', text: '再核对一次' }],
      spec: reopened,
      specRevision: fixed.specRevision,
      endpoint: ENDPOINT,
      reg,
      clientFeedback: { specRevision: blocked.specRevision, blockers: ['STALE_REASON'], readiness: { state: 'ready', scope: 'forged' } },
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) {
          seen = planText(req);
          return { text: JSON.stringify({ reply: '保持', spec: spec() }), toolCalls: [] };
        }
        return { text: JSON.stringify({ ...verifiedTargets(req.messages[0].text!), reply: '可以确认' }), toolCalls: [] };
      },
    });
    assert.match(seen, new RegExp('"specRevision": ' + fixed.specRevision));
    assert.doesNotMatch(seen, /STALE_REASON/);
    assert.doesNotMatch(seen, /真实回包里没有路径「items」/);
    assert.equal(again.readiness.state, 'ready');
    assert.notEqual(again.readiness.scope, 'forged');
  });

  it('跨版本字段证据区分卡片未声明、实际读到、类型和语义缺口，priority 不能证明交期', async () => {
    const reg = new WorldRegistry();
    reg.register({
      worldId: 'mes',
      label: 'MES',
      backend: {
        async capabilities() {
          return {
            accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
            card: {
              cardVersion: '1.2', cardRevision: 'rev1', domain: { id: 'mes', label: '制造' },
              source: { system: 'test', label: 'MES', instance: 'line-01', version: '1', mappingVersion: '1' },
              identifiers: [],
              operations: [{
                id: 'read_orders', label: '在制工单', capability: 'production', kind: 'query', status: 'enabled',
                parameters: [],
                fields: [{ name: 'items.priority', type: 'string', meaning: '优先级' }],
              }],
            },
          };
        },
        async observe() { throw new Error('unexpected'); },
        async query() { return { operation: 'read_orders', truncated: false, data: { items: [{ priority: 'high', due_date: '2026-12-21' }] } }; },
        async close() {},
      },
    });
    const proposal = {
      goal: '看在制工单交期',
      sections: ['工单'],
      metrics: ['交期'],
      bindings: [{ worldId: 'mes', operationId: 'read_orders', reason: '列工单' }],
      blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'read_orders', type: 'list', path: 'data.items', columns: [{ key: 'priority', label: '优先级' }] }],
      dataGaps: ['交期字段卡片未列名'],
    };
    let planned = false;
    let auditInstruction = '';
    const result = await runDesignTurn({
      messages: [{ role: 'user', text: '字段已经试读到了，交期仍要单独核对' }],
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (!planned && req.systemInstruction?.includes('架构设计师')) {
          planned = true;
          return { text: JSON.stringify({ reply: '核对', spec: proposal }), toolCalls: [] };
        }
        auditInstruction = req.systemInstruction ?? '';
        return { text: JSON.stringify({ gaps: ['缺交期口径'], reply: '优先级不能代替交期' }), toolCalls: [] };
      },
    });
    assert.equal(result.readiness.state, 'blocked');
    assert.ok(result.spec.dataGaps.includes('缺交期口径'));
    assert.ok(result.readiness.checks?.[0]?.fields.includes('items.priority'));
    assert.ok(result.readiness.checks?.[0]?.fields.includes('items.due_date'));
    assert.deepEqual(result.diagnostics.planningNotes, ['交期字段卡片未列名']);
    assert.deepEqual(result.diagnostics.reviewAddedGaps, ['缺交期口径']);
    assert.equal(result.diagnostics.deterministicBlocks.length, 0);
    assert.match(auditInstruction, /不追加已移除的历史要求|不得新增当前规格没有的/);
    assert.match(auditInstruction, /不能证明/);

    let seen = '';
    await runDesignTurn({
      messages: [{ role: 'user', text: '继续核对交期' }],
      spec: result.spec,
      specRevision: result.specRevision,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) {
          seen = planText(req);
          return { text: JSON.stringify({ reply: '核对', spec: { ...proposal, dataGaps: ['缺交期口径'] } }), toolCalls: [] };
        }
        return { text: JSON.stringify({ gaps: ['缺交期口径'] }), toolCalls: [] };
      },
    });
    assert.match(seen, /items\.priority/);
    assert.match(seen, /items\.due_date/);
    assert.match(seen, /卡片未声明|cardDeclared/);
    assert.match(seen, /缺交期口径/);
    assert.doesNotMatch(seen, /"high"/);
  });

  it('有效反馈不重复试读，缺失或失效反馈只补读一次，字段摘要限长', async () => {
    let reads = 0;
    const reg = makeRegistry(() => { reads += 1; });
    const blocked = spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] });
    const first = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: JSON.stringify({ reply: '核对', spec: blocked }), toolCalls: [] }),
    });
    assert.equal(first.readiness.state, 'blocked');
    assert.ok(first.readiness.planningFeedback);

    const next = async (planningFeedback?: typeof first.readiness.planningFeedback) => {
      reads = 0;
      let seen = '';
      const turn = await runDesignTurn({
        messages: [{ role: 'user', text: '继续核对' }],
        spec: first.spec,
        specRevision: first.specRevision,
        planningFeedback,
        endpoint: ENDPOINT,
        reg,
        invokeModel: async (req) => {
          if (req.systemInstruction?.includes('架构设计师')) {
            seen = planText(req);
            return { text: JSON.stringify({ reply: '核对', spec: blocked }), toolCalls: [] };
          }
          return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [] };
        },
      });
      return { turn, seen, reads };
    };

    const valid = await next(first.readiness.planningFeedback);
    assert.equal(valid.turn.diagnostics.feedbackApplied, true);
    assert.match(valid.seen, /上轮试读反馈/);
    assert.doesNotMatch(valid.seen, /当前规格的服务端核验反馈/);
    assert.equal(valid.reads, 1, '有效反馈后只做本轮确认用的试读');

    const missing = await next();
    assert.equal(missing.turn.diagnostics.feedbackApplied, false);
    assert.match(missing.seen, /当前规格的服务端核验反馈/);
    assert.equal(missing.reads, 2, '无反馈时补读一次，再加上本轮确认试读');

    const stale = await next({ ...first.readiness.planningFeedback!, details: 'fake' });
    assert.equal(stale.turn.diagnostics.feedbackApplied, false);
    assert.doesNotMatch(stale.seen, /fake/);
    assert.match(stale.seen, /当前规格的服务端核验反馈/);
    assert.equal(stale.reads, 2, '失效反馈只补读一次');

    const longFields = Array.from({ length: 30 }, (_, i) => 'field_' + i + '_' + 'x'.repeat(90));
    const clipped = buildDesignFeedback(spec(), {
      state: 'blocked', blockers: [], dataGaps: [],
      checks: [{ worldId: 'mes', operationId: 'wo_list', source: '仿真 MES', fields: longFields }],
      blocks: [{ id: 'orders', label: '工单', ok: true, state: 'ok', signature: 'ok' }],
    }, [{
      worldId: 'mes', label: '仿真 MES', source: '仿真 MES',
      operations: [{ id: 'wo_list', label: '工单列表', capability: 'production', kind: 'observe', status: 'enabled', fields: longFields.map((name) => ({ name, type: 'string', meaning: name })) }],
    }], 1);
    assert.equal(clipped.interfaces[0]?.readFields.length, 24);
    assert.equal(clipped.interfaces[0]?.cardFields.length, 24);
    assert.ok(clipped.interfaces[0]?.readFields.every((name) => name.length <= 80));
    assert.equal(clipped.blocks[0]?.readFields.length, 24);
  });

  it('规范化丢掉的区块记入诊断；截断与候选未改分开记录', async () => {
    const reg = makeRegistry();
    const dropped = await runDesignTurn({
      messages: [{ role: 'user', text: '加一个区块' }],
      spec: spec(),
      specRevision: 2,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        if (req.systemInstruction?.includes('架构设计师')) {
          return {
            text: JSON.stringify({
              reply: '核对',
              spec: spec({ blocks: [{ id: '', label: '坏块', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'objects', columns: [{ key: 'status' }] }] }),
            }),
            toolCalls: [],
          };
        }
        return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [] };
      },
    });
    assert.ok(dropped.diagnostics.normalizationLoss.length > 0);
    assert.equal(dropped.readiness.state, 'blocked');

    const truncated = await runDesignTurn({
      messages: [{ role: 'user', text: '继续' }],
      spec: spec(),
      specRevision: 2,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: '{"spec":', toolCalls: [], finishReason: 'length' }),
    });
    assert.equal(truncated.diagnostics.truncated, true);
    assert.equal(truncated.diagnostics.parseFallback, true);
    assert.equal(truncated.specRevision, 2);
  });
});

describe('#293 收敛卡区分接口与区块', () => {
  it('试读成功但区块失败时，缩减说明列出失败区块，不只列接口 ID', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { DesktopDesignOfferCard } = await import('../src/components/DesktopDesignOfferCard.tsx');
    const markup = renderToStaticMarkup(createElement(DesktopDesignOfferCard, {
      spec: spec({ blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'items', columns: [{ key: 'status', label: '状态' }] }] }),
      readiness: {
        state: 'blocked',
        blockers: ['区块「工单」（orders）· 路径不存在：真实回包里没有路径「items」'],
        dataGaps: [],
        checks: [{ worldId: 'mes', operationId: 'wo_list', source: '仿真 MES', fields: ['status'] }],
        blocks: [{ id: 'orders', label: '工单', ok: false, state: 'missing_path', reason: '真实回包里没有路径「items」', signature: 'missing_path' }],
      },
      view: { kind: 'blocked', blockers: ['区块「工单」（orders）· 路径不存在：真实回包里没有路径「items」'] },
      chipsEnabled: true,
      onPickOption() {},
      onGenerate() {},
    }));
    assert.match(markup, /试读成功/);
    assert.match(markup, /orders/);
    assert.match(markup, /真实回包里没有路径「items」/);
    assert.match(markup, /移除区块/);
  });
});