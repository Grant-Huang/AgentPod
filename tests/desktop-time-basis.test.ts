/**
 * 设计器提示词里的"时间基"规则（部署复测 #143 的观察）。
 *
 * 背景：仿真和实时来源的时刻写法相同，页面必须按来源钟点显示，并且不能把仿真说成实时；仍按分钟计的来源不能换算成日期。
 * 卡片字段的 meaning 里写了时间基，设计器必须把这句话带给模型，并要求页面展示时原样写出。
 * 提示词只能压低误读，不保证；这里守住的是"规则确实在提示词里、卡片里的时间基确实送到了模型手上"。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptySpec } from '../src/shared/desktopSpec.ts';
import { designDesktopWithLLM } from '../server/desktopDesigner.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const makeRegistry = () => {
  const reg = new WorldRegistry();
  const backend: WorldBackend = {
    async capabilities() {
      return {
        accessMode: 'read_only', objectTypes: ['work_order'], eventKinds: [], snapshotConsistency: 'consistent', actions: [],
        card: {
          cardVersion: '1.2', cardRevision: 'rev1',
          domain: { id: 'mes', label: '制造执行' },
          source: { system: 'openmes', label: '仿真 MES', instance: 'line-01', version: '1.0', mappingVersion: '1.0' },
          identifiers: [],
          operations: [
            {
              id: 'wo_list', label: '工单列表', capability: 'production', kind: 'observe', objectType: 'work_order', mode: 'list', status: 'enabled', maturity: 'verified',
              fields: [{ name: 'deadline_minute', type: 'integer', meaning: '有效交期，按运行虚拟分钟计' }],
            },
          ],
        },
      };
    },
    async observe() { return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [] }; },
    async close() {},
  };
  reg.register({ worldId: 'mes', label: '仿真 MES', backend });
  return reg;
};

const spec = () => ({
  ...emptySpec(), goal: '班组长看工单交期', sections: ['KPI'], metrics: ['迟交'],
  bindings: [{ worldId: 'mes', operationId: 'wo_list', label: '工单列表', reason: '列工单' }],
  blocks: [{ id: 'qty', label: '数量', worldId: 'mes', operationId: 'wo_list', type: 'number', path: 'data.qty' }],
});
const page = JSON.stringify({
  name: '看板', description: 'd', category: 'oee', summary: 's',
  manifest: { worldIds: ['mes'], operations: [{ id: 'wo_list', worldId: 'mes', operationId: 'wo_list', mode: 'observe_list' }], intents: [], acceptsParams: [] },
  html: '<!DOCTYPE html><html><body>x</body></html>',
});

describe('设计器：字段时间基', () => {
  it('系统提示词要求页面原样写出时间基，不换算分钟，不从日期猜仿真还是实时', async () => {
    let system = '';
    await designDesktopWithLLM({
      prompt: '做看板', endpoint: { provider: 'gemini', modelId: 'gemini-3-flash' }, reg: makeRegistry(), spec: spec(),
      invokeModel: async (req) => { system = req.systemInstruction; return { text: page, toolCalls: [] }; },
    });
    assert.match(system, /时间基/);
    assert.match(system, /原样写出这个时间基/);
    assert.match(system, /以分钟计的时刻不要换算成日期或钟点/);
    assert.match(system, /看 res\.time_context\.kind/);
    assert.match(system, /不得把仿真说成实时/);
  });

  it('卡片字段 meaning 里的时间基确实送到了模型手上', async () => {
    let user = '';
    await designDesktopWithLLM({
      prompt: '做看板', endpoint: { provider: 'gemini', modelId: 'gemini-3-flash' }, reg: makeRegistry(), spec: spec(),
      invokeModel: async (req) => { user = req.messages.map((m) => m.text).join('\n'); return { text: page, toolCalls: [] }; },
    });
    assert.match(user, /按运行虚拟分钟计/);
  });
});
