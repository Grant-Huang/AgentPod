/**
 * 采用对照实验的一侧并继续：
 *  - 只有与全局设置不同才产生会话级覆盖；技能/DAG 开关随该侧保留；
 *  - 提示追加转成会话规则，用户消息只放共享提示；
 *  - 被拦下的写入只列出，不回放；
 *  - 未跑完、出错、无内容时不可采用；
 *  - 会话级覆盖只影响本会话的请求设置。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChatMessage, CompareExperiment, CompareExperimentSpec, GatewaySettings, ModelEndpointConfig } from '../src/shared/types.ts';
import { adoptExperimentSide, effectiveSessionSettings, sameSettings } from '../src/shared/experiment.ts';

const ep = (modelId: string): ModelEndpointConfig => ({ provider: 'local', modelId, baseUrl: 'http://x/v1' });
const global: GatewaySettings = { lightweight: ep('small'), escalation: ep('big'), maxSteps: 8, sqlErrorThreshold: 3, autoEscalate: true };

const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: 'm', role: 'assistant', content: '回答正文', createdAt: '', ...over });
const exp = (spec: CompareExperimentSpec, a: Partial<ChatMessage> = {}, b: Partial<ChatMessage> = {}): CompareExperiment => ({
  id: 'exp1',
  createdAt: '',
  spec,
  userMessage: msg({ id: 'u', role: 'user', content: '整理这次调研' }),
  responseA: msg({ id: 'ra', content: 'A 的回答', ...a }),
  responseB: msg({ id: 'rb', content: 'B 的回答', ...b }),
});
let n = 0;
const ctx = (gs: GatewaySettings = global) => ({ sessionId: 's1', experimentIndex: 2, globalSettings: gs, newId: () => `new_${++n}` });

const dagSpec: CompareExperimentSpec = {
  base: global,
  a: { variable: 'dag', disableDag: false },
  b: { variable: 'dag', disableDag: true },
};

describe('adoptExperimentSide：设置与会话规则', () => {
  it('采用与全局一致的一侧：不产生覆盖，继续跟随全局设置', () => {
    const r = adoptExperimentSide(exp(dagSpec), 'a', ctx());
    assert.ok(r.ok);
    assert.equal(r.adopted.settingsOverride, undefined);
  });

  it('采用与全局不同的一侧：产生覆盖，且保留该侧的 DAG 开关', () => {
    const r = adoptExperimentSide(exp(dagSpec), 'b', ctx());
    assert.ok(r.ok);
    assert.equal(r.adopted.settingsOverride?.disableDag, true);
    assert.equal(r.adopted.settingsOverride?.lightweight.modelId, 'small');
  });

  it('模型变量：采用 B 的模型，覆盖里是 B 的模型', () => {
    const spec: CompareExperimentSpec = {
      base: global,
      a: { variable: 'model', lightweight: ep('small'), escalation: ep('big') },
      b: { variable: 'model', lightweight: ep('other-s'), escalation: ep('other-b') },
    };
    const r = adoptExperimentSide(exp(spec), 'b', ctx());
    assert.ok(r.ok);
    assert.equal(r.adopted.settingsOverride?.lightweight.modelId, 'other-s');
    assert.equal(r.adopted.settingsOverride?.escalation.modelId, 'other-b');
  });

  it('全局设置在实验之后改过：以"当前全局"为准判断是否需要覆盖', () => {
    const changed: GatewaySettings = { ...global, lightweight: ep('changed') };
    const r = adoptExperimentSide(exp(dagSpec), 'a', ctx(changed));
    assert.ok(r.ok);
    assert.equal(r.adopted.settingsOverride?.lightweight.modelId, 'small', '实验时 A 用的是 small，与现在的全局不同，需要保留');
  });

  it('提示词变量：追加内容转成会话规则，用户消息只含共享提示', () => {
    const spec: CompareExperimentSpec = { base: global, a: { variable: 'prompt', addition: '' }, b: { variable: 'prompt', addition: '请按架构师视角回答' } };
    const r = adoptExperimentSide(exp(spec), 'b', ctx());
    assert.ok(r.ok);
    assert.match(r.adopted.instructions, /请按架构师视角回答/);
    assert.equal(r.adopted.messages[0].content, '整理这次调研');
    assert.equal(r.adopted.settingsOverride, undefined, '追加内容不改设置');
    const none = adoptExperimentSide(exp(spec), 'a', ctx());
    assert.ok(none.ok);
    assert.equal(none.adopted.instructions, '');
  });
});

describe('adoptExperimentSide：历史与来源', () => {
  it('历史 = 共享提问 + 所选一侧的回答（只带这一侧，换了新 id，不再流式）', () => {
    const r = adoptExperimentSide(exp(dagSpec, { isStreaming: false }), 'a', ctx());
    assert.ok(r.ok);
    assert.deepEqual(r.adopted.messages.map((m) => [m.role, m.content]), [['user', '整理这次调研'], ['assistant', 'A 的回答']]);
    assert.ok(r.adopted.messages.every((m) => m.id.startsWith('new_')));
    assert.equal(r.adopted.messages[1].isStreaming, false);
    assert.ok(!JSON.stringify(r.adopted.messages).includes('B 的回答'));
  });

  it('被拦下的写入只列出，不回放；来源信息完整', () => {
    const traces = [{ id: 't', kind: 'memory' as const, label: 'x', blockedWrite: '保存记忆「k」：v' }];
    const r = adoptExperimentSide(exp(dagSpec, {}, { traces }), 'b', ctx());
    assert.ok(r.ok);
    assert.deepEqual(r.adopted.adoptedFrom.blockedWrites, ['保存记忆「k」：v']);
    assert.equal(r.adopted.adoptedFrom.sessionId, 's1');
    assert.equal(r.adopted.adoptedFrom.experimentId, 'exp1');
    assert.equal(r.adopted.adoptedFrom.experimentIndex, 2);
    assert.equal(r.adopted.adoptedFrom.side, 'b');
    assert.match(r.adopted.adoptedFrom.label, /不走 DAG/);
    const a = adoptExperimentSide(exp(dagSpec, {}, { traces }), 'a', ctx());
    assert.ok(a.ok);
    assert.deepEqual(a.adopted.adoptedFrom.blockedWrites, [], '另一侧的拦截记录不带过来');
  });

  it('带上所选一侧的 Token 用量', () => {
    const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };
    const r = adoptExperimentSide(exp(dagSpec, { usage }), 'a', ctx());
    assert.ok(r.ok);
    assert.deepEqual(r.adopted.usage, usage);
  });
});

describe('adoptExperimentSide：不可采用的情况', () => {
  it('任一侧还在运行：不可采用', () => {
    assert.equal(adoptExperimentSide(exp(dagSpec, {}, { isStreaming: true }), 'a', ctx()).ok, false);
    assert.equal(adoptExperimentSide(exp(dagSpec, { isStreaming: true }), 'a', ctx()).ok, false);
  });
  it('所选一侧出错或没有内容：不可采用；仅有 surfaces 可视化看板时允许采用', () => {
    assert.equal(adoptExperimentSide(exp(dagSpec, { error: '失败' }), 'a', ctx()).ok, false);
    assert.equal(adoptExperimentSide(exp(dagSpec, { content: '  ' }), 'a', ctx()).ok, false);
    const surfaceOnly = adoptExperimentSide(
      exp(dagSpec, {
        content: '',
        surfaces: [
          {
            surfaceId: 's1',
            components: [{ id: 'k1', kind: 'metric_grid', title: '指标', items: [{ label: 'OEE', value: '85%' }] }],
          },
        ],
      }),
      'a',
      ctx()
    );
    assert.equal(surfaceOnly.ok, true);
  });
  it('另一侧出错不影响采用成功的一侧', () => {
    assert.equal(adoptExperimentSide(exp(dagSpec, {}, { error: '失败' }), 'a', ctx()).ok, true);
  });
});

describe('会话级设置覆盖', () => {
  it('有覆盖用覆盖，没有用全局', () => {
    const o: GatewaySettings = { ...global, disableDag: true };
    assert.equal(effectiveSessionSettings({ settingsOverride: o }, global), o);
    assert.equal(effectiveSessionSettings({}, global), global);
  });
  it('sameSettings：技能/DAG 开关缺省与 false 等价，其他字段不同则不等', () => {
    assert.equal(sameSettings(global, { ...global, disableDag: false, disableSkillInstructions: false }), true);
    assert.equal(sameSettings(global, { ...global, disableDag: true }), false);
    assert.equal(sameSettings(global, { ...global, maxSteps: 9 }), false);
  });
});
