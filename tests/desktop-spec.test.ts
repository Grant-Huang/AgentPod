import { reviewed, verifiedTargets } from './desktopReviewFixture.ts';
import { windowDesignTurnHistory } from '../server/desktopDesigner.ts';
/**
 * 桌面设计规格（Spec）：服务端"是否可生成"的确定性判定、规格规整、规格对话与生成门禁。
 *
 * 要守住的底线（AGENTS.md：安全边界不外包给 Prompt）：
 *  - 能不能生成由 evaluateSpecReadiness 判定，不由模型说了算；
 *  - 客户端回传的规格不可信，每次都重新规整；说"就绪"不算数；
 *  - 规格没落实时，生成入口不调用模型。
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import express from 'express';
import type { DesktopDesignStreamEvent } from '../src/shared/desktopTypes.ts';
import {
  SPEC_LIMITS,
  emptySpec,
  evaluateSpecReadiness,
  specToPlan,
  type DesktopDesignSpec,
} from '../src/shared/desktopSpec.ts';
import { GatewayHttpError } from '../server/gateway.ts';
import { desktopRouter } from '../server/desktopRoutes.ts';
import {
  SpecNotReadyError,
  assertSpecReady,
  designDesktopWithLLM,
  normalizeSpec,
  closeJsonTail,
} from '../server/desktopDesigner.ts';
import { runDesignTurn, says } from './design-turn.ts';
import {
  acceptAnswers, addDecisions, applyExplicitRemoval, describeExcluded, dropOrphanedBindings, excludedInPage, excludedParts,
  newlyExcluded, pickedByClick, replacedColumns, resolveIntents, savedDecisions,
} from '../server/desktopDecisions.ts';
import { formatSpecOptionSelections } from '../src/shared/desktopConversation.ts';
import { DesktopStore } from '../server/desktops.ts';
import type { WorldBackend } from '../server/world/backend.ts';
import { WorldRegistry } from '../server/world/registry.ts';

const WORLDS = [
  {
    worldId: 'mes',
    operations: [
      { id: 'wo_list', label: '工单列表' },
      { id: 'wo_detail', label: '查工单详情' },
    ],
  },
  { worldId: 'down', unavailable: true, operations: [{ id: 'x', label: '不可用世界的操作' }] },
];

const spec = (over: Partial<DesktopDesignSpec> = {}): DesktopDesignSpec => ({
  ...emptySpec(),
  goal: '班组长看 L1 线工单进度',
  sections: ['KPI', '工单表'],
  metrics: ['完工率'],
  bindings: [{ worldId: 'mes', operationId: 'wo_list', label: '工单列表', reason: '列工单' }],
  blocks: [{ id: 'orders', label: '工单', worldId: 'mes', operationId: 'wo_list', type: 'list', path: 'objects', columns: [{ key: 'status', label: '状态' }] }],
  ...over,
});

describe('evaluateSpecReadiness：是否可生成（确定性判定）', () => {
  it('空规格：不可生成，并逐条写明还差什么', () => {
    const r = evaluateSpecReadiness(emptySpec());
    assert.equal(r.state, 'blocked');
    assert.ok(r.blockers.some((b) => /目标与使用场景/.test(b)));
    assert.ok(r.blockers.some((b) => /页面区块或要看的指标/.test(b)));
  });

  it('目标、区块、指标、绑定齐全：可生成，没有缺口', () => {
    assert.deepEqual(evaluateSpecReadiness(spec()), { state: 'ready', blockers: [], dataGaps: [] });
  });

  it('指标没有任何数据来源、也没承认缺口：阻止（否则指标会变成凭空编造的数字）', () => {
    const r = evaluateSpecReadiness(spec({ bindings: [] }));
    assert.equal(r.state, 'blocked');
    assert.ok(r.blockers.some((b) => /还没有数据来源/.test(b)));
  });

  it('数据缺口阻止生成并明确原因', () => {
    const r = evaluateSpecReadiness(spec({ bindings: [], dataGaps: ['设备停机原因'] }));
    assert.equal(r.state, 'blocked');
    assert.deepEqual(r.dataGaps, ['设备停机原因']);
    assert.ok(r.blockers.some(b => b.includes('设备停机原因')));
  });

  it('关键问题（decisive）阻止生成，非关键问题不阻止', () => {
    const q = (decisive: boolean) => ({ id: 'q1', text: '看哪条产线？', options: [], decisive });
    const blocked = evaluateSpecReadiness(spec({ questions: [q(true)] }));
    assert.equal(blocked.state, 'blocked');
    assert.deepEqual(blocked.blockers, ['待回答：看哪条产线？']);
    assert.equal(evaluateSpecReadiness(spec({ questions: [q(false)] })).state, 'ready');
  });

  it('信息缺口与数据缺口同时存在：以信息缺口为准，仍是 blocked', () => {
    const r = evaluateSpecReadiness(spec({ goal: '', dataGaps: ['x'] }));
    assert.equal(r.state, 'blocked');
    assert.deepEqual(r.dataGaps, ['x']);
  });
});

describe('specToPlan：规格沿用既有的设计思路格式', () => {
  it('字段一一对应；非关键问题记为"未确认，按常规处理"的假设，不静默丢失', () => {
    const plan = specToPlan(
      spec({
        dataGaps: ['停机原因'],
        assumptions: ['按 8 小时班次'],
        questions: [{ id: 'q1', text: '要不要看夜班？', options: [], decisive: false }],
      }),
    );
    assert.equal(plan.understanding, '班组长看 L1 线工单进度');
    assert.deepEqual(plan.gaps, ['停机原因']);
    assert.deepEqual(plan.assumptions, ['按 8 小时班次', '未确认：要不要看夜班？（按常规做法处理）']);
  });

  it('假设总数不超过上限', () => {
    const plan = specToPlan(spec({ assumptions: Array.from({ length: 8 }, (_, i) => `a${i}`), questions: [{ id: 'q1', text: 't', options: [], decisive: false }] }));
    assert.equal(plan.assumptions.length, SPEC_LIMITS.items);
  });
});

describe('normalizeSpec：客户端/模型给的规格不可信，服务端重新规整', () => {
  it('非对象 → 空规格', () => {
    assert.deepEqual(normalizeSpec(null, WORLDS), emptySpec());
    assert.deepEqual(normalizeSpec('x', WORLDS), emptySpec());
  });

  it('编造/不可用世界的绑定被丢弃，并转成数据缺口如实告诉用户，不静默消失', () => {
    const s = normalizeSpec(
      {
        goal: 'g',
        bindings: [
          { worldId: 'mes', operationId: 'wo_list', reason: '真实' },
          { worldId: 'mes', operationId: 'ghost', reason: '设备停机原因' },
          { worldId: 'down', operationId: 'x', reason: '世界不可用' },
          { worldId: 'mes', operationId: 'wo_list', reason: '重复' },
        ],
      },
      WORLDS,
    );
    assert.deepEqual(s.bindings.map((b) => `${b.worldId}.${b.operationId}`), ['mes.wo_list']);
    assert.equal(s.bindings[0].label, '工单列表', '名称取自卡片，不信模型自带的');
    assert.deepEqual(s.dataGaps, ['「设备停机原因」所需的数据在已连接世界里不存在', '「世界不可用」所需的数据在已连接世界里不存在']);
  });

  it('问题最多 3 个、关键问题优先；id 按最终位置重新生成，忽略客户端自带的 id', () => {
    const s = normalizeSpec(
      {
        goal: 'g',
        questions: [
          { id: 'evil', text: '非关键 1', decisive: false },
          { id: 'q9', text: '关键 1', decisive: true },
          { text: '非关键 2', decisive: false },
          { text: '关键 2', decisive: true },
          { text: '被截断', decisive: true },
          { text: '', decisive: true },
        ],
      },
      WORLDS,
    );
    assert.deepEqual(s.questions.map((q) => q.text), ['关键 1', '关键 2', '被截断']);
    assert.deepEqual(s.questions.map((q) => q.id), ['q1', 'q2', 'q3']);
  });

  it('decisive 只有严格等于 true 才算（字符串 "true" 不算，避免被构造出阻塞或放行）', () => {
    const s = normalizeSpec({ goal: 'g', questions: [{ text: 'a', decisive: 'true' }, { text: 'b', decisive: 1 }] }, WORLDS);
    assert.deepEqual(s.questions.map((q) => q.decisive), [false, false]);
  });

  it('候选最多 4 个，空标签丢弃，方案说明可选；超长文本被截断', () => {
    const long = 'x'.repeat(500);
    const s = normalizeSpec(
      {
        goal: long,
        questions: [{ text: 'q', options: [{ label: 'A', detail: '优：快；数据具备' }, { label: '' }, { label: 'B' }, { label: 'C' }, { label: 'D' }, { label: 'E' }] }],
      },
      WORLDS,
    );
    assert.equal(s.goal.length, SPEC_LIMITS.chars);
    assert.deepEqual(s.questions[0].options, [{ label: 'A', detail: '优：快；数据具备' }, { label: 'B' }, { label: 'C' }, { label: 'D' }]);
  });
});

// ───────────────────────────── 假世界与假模型 ─────────────────────────────

const makeRegistry = (extraIds: string[] = [], state: Record<string, unknown> = { status: 'running' }) => {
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
            ...extraIds.map((id) => ({ id, label: id, capability: 'production', kind: 'query' as const, status: 'enabled' as const, maturity: 'verified' as const, parameters: [] })),
          ],
        },
      };
    },
    async observe() {
      return { asOf: '2026-12-11T10:00:00Z', consistency: 'consistent', cursor: 'c1', objects: [{ ref: { type: 'work_order', id: '1' }, state, observedAt: '2026-12-11T10:00:00Z' }] };
    },
    async close() {},
  };
  reg.register({ worldId: 'mes', label: '仿真 MES', backend });
  return reg;
};

const pageJson = () =>
  JSON.stringify({
    name: '看板',
    description: 'd',
    category: 'oee',
    summary: 's',
    manifest: { worldIds: ['mes'], operations: [{ id: 'wo_list', worldId: 'mes', operationId: 'wo_list', mode: 'observe_list' }], intents: [], acceptsParams: [] },
    html: '<!DOCTYPE html><html><body>x</body></html>',
  });
const ENDPOINT = { provider: 'gemini' as const, modelId: 'gemini-3-flash' };

describe('runDesignTurn：规格阶段的一轮对话', () => {
  it('更新规格、给出回复，并由服务端判定 readiness；规格内容变化时修订号 +1', async () => {
    const reg = makeRegistry();
    let seenThinking: string | undefined;
    let allowedTools: boolean | undefined;
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '做个 L1 线工单看板' }],
      specRevision: 3,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        seenThinking = req.endpoint.thinking;
        allowedTools = req.allowTools;
        return {
          text: JSON.stringify({
            reply: '我理解是看 L1 线工单进度，还有一个问题。',
            spec: {
              goal: '班组长看 L1 线工单进度',
              sections: ['KPI', '工单表'],
              metrics: ['完工率'],
              bindings: [{ worldId: 'mes', operationId: 'wo_list', reason: '列工单' }, { worldId: 'mes', operationId: 'ghost', reason: '停机原因' }],
              questions: [{ text: '按班次还是按天？', decisive: true, options: [{ label: '按班次' }, { label: '按天' }] }],
            },
          }),
          toolCalls: [],
          usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 },
        };
      },
    });
    assert.equal(seenThinking, 'high');
    assert.equal(allowedTools, false, '规格对话不给模型任何工具');
    assert.equal(r.reply, '我理解是看 L1 线工单进度，还有一个问题。');
    assert.equal(r.specRevision, 4);
    assert.equal(r.readiness.state, 'blocked', '有关键问题没答');
    assert.ok(r.readiness.blockers.includes('待回答：按班次还是按天？'));
    assert.deepEqual(r.spec.bindings.map((b) => b.operationId), ['wo_list'], '编造的绑定被服务端丢弃');
    assert.ok(r.spec.dataGaps.some((g) => /停机原因/.test(g)), '丢弃的绑定转成数据缺口');
    assert.equal(r.usage?.totalTokens, 11);
  });

  it('能力未知时不静默降级', async () => {
    await assert.rejects(runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      endpoint: { provider: 'local', modelId: 'local-instruct' }, reg: makeRegistry(),
      invokeModel: async () => assert.fail('不应调用不支持高推理的端点'),
    }), /高推理/);
  });

  it('输出预算：基础 8192；被截断（finish_reason=length）时同端点放宽到 16384 再试一次，不先换升级档（issue #115）', async () => {
    const budgets: Array<number | undefined> = [];
    const tiers: string[] = [];
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      specRevision: 1,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async (req) => {
        budgets.push(req.maxOutputTokens);
        tiers.push(req.tier);
        // 第一次：规格 JSON 写到一半被截断；第二次预算放宽后完整输出
        if (budgets.length === 3) return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [] };
        if (budgets.length === 1) return { text: '{"reply":"好","spec":{"goal":"看板","sections":["KPI"', finishReason: 'length', toolCalls: [] };
        return { text: JSON.stringify({ reply: '已整理', spec: spec() }), finishReason: 'stop', toolCalls: [] };
      },
    });
    assert.deepEqual(budgets, [8192, 16384, 8192], '先 8192，被截断后同端点放宽到 16384');
    assert.deepEqual(tiers, ['escalation', 'escalation', 'escalation'], '放宽重试仍在同一档，没有急着换升级档');
    assert.equal(r.reply, '已整理');
    assert.equal(r.specRevision, 2, '重试成功后规格正常落地、修订号 +1');
  });

  it('始终被截断：如实说是输出被截断并建议精简对话，不再误导成「换模型」；规格与修订号保持不变', async () => {
    const prev = spec();
    let calls = 0;
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async () => {
        calls += 1;
        return { text: '{"reply":"好","spec":{"goal":', finishReason: 'length', toolCalls: [] };
      },
    });
    assert.equal(calls, 2, '基础预算一次加放宽预算一次，没有无限重试');
    assert.match(r.reply, /截断/);
    assert.match(r.reply, /精简对话/);
    assert.doesNotMatch(r.reply, /检查重推理模型/, '截断不是模型不可用，不能建议换模型');
    assert.equal(r.specRevision, 4);
    assert.deepEqual(r.spec.goal, prev.goal);
  });

  it('规划输出没有规格（纯文本应答）：同预算重试一次，采用第二次的有效规格（#293 R4–R6 实录回归）', async () => {
    const prev = spec();
    let calls = 0;
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '同意移除两个计数卡，直接给确认卡。' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async (req) => {
        calls += 1;
        let reviewMsg: { targets?: unknown } | null = null;
        try { reviewMsg = JSON.parse(req.messages[0].text!); } catch { reviewMsg = null; }
        if (reviewMsg && Array.isArray(reviewMsg.targets)) {
          // 复核调用：全 ok 判定
          return { text: JSON.stringify(verifiedTargets(req.messages[0].text!)), toolCalls: [], usage: { promptTokens: 9, completionTokens: 5, totalTokens: 14 } };
        }
        if (calls === 1) {
          // 有效 JSON，但只有 reply 没有 spec——规整后为空规格（现场「本轮未完成」的静默形态）
          return { text: JSON.stringify({ reply: '好的，已按你的决定整理。' }), toolCalls: [], usage: { promptTokens: 9, completionTokens: 3, totalTokens: 12 } };
        }
        // 重试轮：返回有效规格
        return { text: JSON.stringify({ reply: '规划已就绪。', spec: spec() }), toolCalls: [], usage: { promptTokens: 9, completionTokens: 8, totalTokens: 17 } };
      },
    });
    assert.equal(calls, 3, '无规格的非截断失败重试一次（2 次规划）+ 1 次复核');
    assert.match(r.reply, /规划已就绪/, '重试轮的规格被采用');
    assert.ok(r.readiness.scope, '复核通过并签发范围凭证');
    assert.equal(r.specRevision, 4, '重试规格与原规格相同则修订号不增（去重语义）');
    assert.deepEqual(r.spec.goal, prev.goal);
    assert.equal(r.diagnostics.fallbackRetried, true);
    assert.equal(r.diagnostics.parseFallback, false);
  });

  it('两轮都只有纯文本应答：恰好两次规划调用，保留原规格，文案明确说「未包含有效规格 JSON」而不是误导成模型配置问题', async () => {
    const prev = spec();
    let calls = 0;
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '同意移除两个计数卡，直接给确认卡。' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async () => {
        calls += 1;
        return { text: JSON.stringify({ reply: '好的。' }), toolCalls: [], usage: { promptTokens: 9, completionTokens: 2, totalTokens: 11 } };
      },
    });
    assert.equal(calls, 2, '无规格失败重试一次即止，不无限循环');
    assert.match(r.reply, /未包含有效规格 JSON/);
    assert.doesNotMatch(r.reply, /请检查重推理模型配置/, '模型可用且返回了 JSON，不能误导成配置问题');
    assert.ok(r.readiness.blockers.includes('本轮未完成，请重试后确认规格'));
    assert.equal(r.specRevision, 4, '原规格与修订号保持不变');
    assert.deepEqual(r.spec.goal, prev.goal);
    assert.equal(r.diagnostics.candidate, 'empty');
    assert.equal(r.diagnostics.parseFallback, true);
    assert.equal(r.diagnostics.fallbackRetried, true);
  });

  it('组合路径：截断→放宽重试→非 JSON 时不再叠加同预算重试，规划调用 ≤ 2（评审第 1 项回归）', async () => {
    const prev = spec();
    const calls: Array<number | undefined> = [];
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async (req) => {
        calls.push(req.maxOutputTokens);
        if (calls.length === 1) return { text: '{"reply":"好","spec":{"goal":"看板"', finishReason: 'length', toolCalls: [] };
        // 放宽重试后返回非 JSON（评审实测的组合形态）
        return { text: '这不是 JSON', finishReason: 'stop', toolCalls: [] };
      },
    });
    assert.deepEqual(calls, [8192, 16384], '规划调用恰好 2 次：基础预算 + 放宽重试，不叠加同预算重试');
    assert.match(r.reply, /截断/, '最终文案如实报告截断');
    assert.equal(r.diagnostics.fallbackRetried, false, '截断重试已发生时不再叠加解析/空规格重试');
    assert.equal(r.diagnostics.candidate, 'truncated');
    assert.equal(r.specRevision, 4, '原规格与修订号保持不变');
    assert.deepEqual(r.spec.goal, prev.goal);
  });

  it('W1：窗口 32768/输出 8192/余量 512 下，输入恰为 24064 可发；24065 触发整轮裁剪', async () => {
    // estimate = (contextText+8) + (ackText+8) + (L+8)；1 字符 ≈ 1 token 的保守上界
    const context = 'c'.repeat(8000);
    const ack = 'a'.repeat(30);
    const mk = (n: number) => ({ role: 'user' as const, text: 'u'.repeat(n) });
    // 8008 + 38 + (L+8) = 8054 + L → L=16010 时 24064，L=16011 时 24065
    const fit = await windowDesignTurnHistory({ contextText: context, ackText: ack, messages: [mk(16010)], outputTokens: 8192, contextWindow: 32768, margin: 512 });
    assert.equal(fit.inputEstimate, 24064);
    assert.equal(fit.overLimit, false, '24064 恰在上限内');
    assert.equal(fit.droppedRounds, 0);
    const over = await windowDesignTurnHistory({ contextText: context, ackText: ack, messages: [mk(16011)], outputTokens: 8192, contextWindow: 32768, margin: 512 });
    assert.equal(over.inputEstimate, 24065);
    // 仅一条消息（当前原话）不可裁剪 → overLimit=true，调用方停止且不发模型请求
    assert.equal(over.overLimit, true);
    assert.equal(over.messages.length, 1, '当前原话必留');
  });

  it('W1：32036 token 回放（超长历史）按新到旧整轮裁剪至 ≤24064，时间顺序与成对保持', async () => {
    const context = 'c'.repeat(8000);
    const ack = 'a'.repeat(30);
    // 8046 + Σ(Li+8) = 32036 → ΣLi = 23950 → 五条各 4790 字符
    const msgs = [0, 1, 2, 3, 4].map(i => ({ role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', text: 'h'.repeat(4790) }));
    const win = await windowDesignTurnHistory({ contextText: context, ackText: ack, messages: msgs, outputTokens: 8192, contextWindow: 32768, margin: 512 });
    assert.equal(win.overLimit, false, '裁剪后回到上限内');
    assert.ok(win.droppedRounds >= 1, '最旧的整轮被裁剪');
    // 成对保持：剩余消息首条为 user、末条为 user（当前原话），中间按 user/assistant 交替，时间顺序不变
    assert.equal(win.messages[0].role, 'user');
    assert.equal(win.messages[win.messages.length - 1].role, 'user');
    const keptLens = win.messages.map(m => m.text.length);
    assert.deepEqual(keptLens, [4790, 4790, 4790], '保留最近三轮（新到旧整轮丢弃后的时间顺序）');
  });

  for (const size of [2200, 3900]) it('W2：历史用户原话保真，放不下则不推理 ' + size, async () => {
    const prev = spec();
    let calls = 0;
    const seen: Array<number[]> = [];
    const history = Array.from({ length: 11 }, (_, i) => (
      i % 2 === 0
        ? { role: 'user' as const, text: `历史第 ${i + 1} 轮的需求说明，` + 'u'.repeat(size) }
        : { role: 'assistant' as const, text: `历史第 ${i + 1} 轮的整理答复，` + 'a'.repeat(3900) }
    ));
    const r = await runDesignTurn({
      messages: [...history, { role: 'user', text: '按已核验范围生成，当前这轮是最新指令。' }],
      spec: prev,
      specRevision: 4,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async (req) => {
        calls += 1;
        if (calls === 1) {
          // 规划调用：记录窗口化后送达的轮次体量，返回有效规格
          const delivered = req.messages.map(m => m.text).join('\n');
          for (const m of history) if (m.role === 'user') assert.ok(delivered.includes(m.text));
          seen.push(req.messages.slice(2).map(m => (m.text ?? '').length));
          return { text: JSON.stringify({ reply: '已按核验范围整理规格。', spec: spec() }), toolCalls: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
        }
        // 复核调用：全 ok 判定
        return { text: JSON.stringify(verifiedTargets(req.messages[0].text ?? '')), toolCalls: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
      },
    });
    if (size === 3900) {
      assert.equal(calls, 0);
      assert.equal(r.diagnostics.candidate, 'over_limit');
      assert.equal(r.specRevision, 4);
      return;
    }
    assert.ok(calls >= 1, '窗口化后仍发起规划调用');
    for (const lens of seen) {
      const total = lens.reduce((s: number, n: number) => s + n + 8, 0);
      assert.ok(total <= 24064, `组装后的请求估计 ${total} ≤ 输入上限 24064`);
    }
    // 当前原话（最后一条用户消息）必须送达
    assert.ok(seen[seen.length - 1] !== undefined);
    const plannedRequestTexts = r.diagnostics.windowing ?? [];
    assert.ok(plannedRequestTexts.length >= 1, 'windowing 诊断在案');
    assert.match(r.reply, /已按核验范围整理规格/);
  });

  it('规划输出不是有效 JSON（非截断）：重试一次后成功；复核结论不合格式时重问一次', async () => {
    let calls = 0;
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '做工单看板' }],
      specRevision: 1,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async () => {
        calls += 1;
        if (calls === 1) return { text: '好的，我来整理一下需求。', toolCalls: [], finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 4, totalTokens: 9 } };
        return { text: JSON.stringify({ reply: '已整理', spec: spec() }), toolCalls: [], finishReason: 'stop', usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 } };
      },
    });
    assert.equal(calls, 4, '2 次规划（重试成功）+ 2 次复核（桩返回的不是复核结论，重问一次后仍不放行）');
    assert.equal(r.readiness.state, 'blocked');
    assert.equal(r.reply, '已整理');
    assert.equal(r.specRevision, 2);
    assert.equal(r.diagnostics.candidate, 'first');
  });

  it('不是截断的失败（模型返回垃圾）：只重试一次，窗口放得下时放宽额度并说明错在格式；两轮都失败时文案区分「不是有效规格 JSON」', async () => {
    let calls = 0;
    const budgets: Array<number | undefined> = [];
    const notes: boolean[] = [];
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: 'x' }],
      specRevision: 2,
      endpoint: ENDPOINT,
      reg: makeRegistry(),
      invokeModel: async (req) => {
        calls += 1;
        budgets.push(req.maxOutputTokens);
        notes.push(/上一次输出不是有效的规格 JSON/.test(req.systemInstruction ?? ''));
        return { text: '这不是 JSON', finishReason: 'stop', toolCalls: [] };
      },
    });
    assert.equal(calls, 2, '垃圾输出只重试一次');
    assert.deepEqual(budgets, [8192, 16384]);
    assert.deepEqual(notes, [false, true]);
    assert.match(r.reply, /不是有效的规格 JSON/);
    assert.doesNotMatch(r.reply, /截断/);
    assert.doesNotMatch(r.reply, /检查重推理模型配置/, '模型能返回 JSON 形态，不能误导成配置问题');
    assert.equal(r.specRevision, 2);
  });

  it('规格没变化：修订号不动（"可生成"卡片不会无故过期）；回传的旧规格同样被重新规整', async () => {
    const reg = makeRegistry();
    const prev = spec();
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: '就这样' }],
      spec: { ...prev, bindings: [...prev.bindings, { worldId: 'mes', operationId: 'ghost', reason: 'r' }] },
      specRevision: 5,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: JSON.stringify({ reply: '好', spec: { ...prev, bindings: [{ worldId: 'mes', operationId: 'wo_list', reason: '列工单' }], dataGaps: ['「r」所需的数据在已连接世界里不存在'] } }), toolCalls: [] }),
    });
    assert.equal(r.specRevision, 5);
    assert.equal(r.readiness.state, 'blocked');
  });

  it('模型返回垃圾：规格保持不变、如实告知，不编造进展，修订号不动', async () => {
    const reg = makeRegistry();
    const prev = spec();
    const r = await runDesignTurn({
      messages: [{ role: 'user', text: 'x' }],
      spec: prev,
      specRevision: 2,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async () => ({ text: '这不是 JSON', toolCalls: [] }),
    });
    assert.match(r.reply, /没能整理出可用的规格/);
    assert.deepEqual(r.spec.goal, prev.goal);
    assert.equal(r.specRevision, 2);
  });

  it('对话必须以用户发言结尾，且不会调用模型', async () => {
    const reg = makeRegistry();
    let called = 0;
    await assert.rejects(
      runDesignTurn({
        messages: [{ role: 'assistant', text: '你好' }],
        endpoint: ENDPOINT,
        reg,
        invokeModel: async () => {
          called++;
          return { text: '{}', toolCalls: [] };
        },
      }),
      /以用户的一条发言结尾/,
    );
    assert.equal(called, 0);
  });

  it('对话再长也只带最近 12 条、单条截断；背景资料放在最前', async () => {
    const reg = makeRegistry();
    let sent: Array<{ role: string; text: string }> = [];
    const many = Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', text: `m${i}${'y'.repeat(600)}` }));
    many.push({ role: 'user', text: '最后一句' });
    await runDesignTurn({
      messages: many,
      endpoint: ENDPOINT,
      reg,
      invokeModel: async (req) => {
        sent = req.messages as typeof sent;
        return { text: JSON.stringify({ reply: 'ok', spec: {} }), toolCalls: [] };
      },
    });
    assert.equal(sent.length, 2 + 11);
    assert.match(sent[0].text, /可用 World 能力卡片/);
    assert.equal(sent[sent.length - 1].text, '最后一句');
    assert.ok(sent.slice(2).every((m) => m.text.length <= 4000));
  });
});

describe('生成门禁：规格没落实，生成入口不调用模型', () => {
  it('未就绪的规格 → SpecNotReadyError（携带阻止原因），模型一次都没被调用', async () => {
    const reg = makeRegistry();
    let called = 0;
    await assert.rejects(
      designDesktopWithLLM({
        prompt: 'x',
        endpoint: ENDPOINT,
        reg,
        spec: { ...spec(), goal: '' },
        invokeModel: async () => {
          called++;
          return { text: pageJson(), toolCalls: [] };
        },
      }),
      (e: unknown) => e instanceof SpecNotReadyError && e.readiness.blockers.some((b) => /目标与使用场景/.test(b)),
    );
    assert.equal(called, 0);
  });

  it('客户端伪造的绑定不算数：编造的绑定被丢弃并转成数据缺口，而不是被当成真实数据来源', async () => {
    const reg = makeRegistry();
    await assert.rejects(assertSpecReady({ ...spec(), bindings: [{ worldId: 'mes', operationId: 'ghost' }] }, reg),
      (e: unknown) => e instanceof SpecNotReadyError && e.readiness.dataGaps.some(g => g.includes('不存在')));
  });

  it('页面达到输出上限时保持高推理重试一次，并累加两次用量', async () => {
    const usage = { promptTokens: 7, completionTokens: 3, totalTokens: 10 };
    const thinking: unknown[] = [];
    const budgets: unknown[] = [];
    let detail = '';
    const designed = await designDesktopWithLLM({
      prompt: '做工单看板',
      endpoint: { ...ENDPOINT, thinking: 'high', contextWindow: 131072 },
      reg: makeRegistry(),
      spec: spec(),
      onProgress: (item) => { if (item.id === 'desktop_step_model' && item.status === 'done') detail = item.detail ?? ''; },
      invokeModel: async (req) => {
        thinking.push(req.endpoint.thinking);
        budgets.push(req.maxOutputTokens);
        if (thinking.length === 1) return { text: '{"html":', finishReason: 'length', usage, reasoningTokens: 2, toolCalls: [] };
        assert.match(req.messages[0].text ?? '', /紧凑/);
        return { text: pageJson(), finishReason: 'stop', usage, toolCalls: [] };
      },
    });
    assert.deepEqual(thinking, ['high', 'high']);
    assert.deepEqual(budgets, [16384, 32768], '截断后放宽输出额度');
    assert.equal(designed.usage?.totalTokens, 20);
    assert.equal(designed.modelCalls, 2);
    // 每次调用的思考用量写进执行记录；服务商没返回时如实写“未返回”
    assert.match(detail, /第 1 次：输出 3 \/ 上限 16,384 Token，其中思考 2，达到上限被截断/);
    assert.match(detail, /第 2 次：输出 3 \/ 上限 32,768 Token，其中思考 未返回$/);
  });

  it('放宽判断用首次调用的实际输入量，不被偏大的字节估算挡住', async () => {
    // 窗口刚好放得下 100 输入 + 32768 输出 + 512 余量；少 1 就放不下。按字节估算两种都放不下
    for (const [contextWindow, retryBudget] of [[33380, 32768], [33379, 16384]] as const) {
      const budgets: unknown[] = [];
      await designDesktopWithLLM({
        prompt: '做工单看板', endpoint: { ...ENDPOINT, contextWindow }, reg: makeRegistry(), spec: spec(),
        invokeModel: async (req) => {
          budgets.push(req.maxOutputTokens);
          return budgets.length === 1
            ? { text: '{"html":', finishReason: 'length', usage: { promptTokens: 100, completionTokens: 16384, totalTokens: 16484 }, toolCalls: [] }
            : { text: pageJson(), finishReason: 'stop', toolCalls: [] };
        },
      });
      assert.deepEqual(budgets, [16384, retryBudget]);
    }
  });

  it('模型不接受放宽后的额度（400）时退回原额度重试；其他错误照常抛出', async () => {
    const run = async (status: number) => {
      const budgets: unknown[] = [];
      let attempts: unknown[] = [];
      const done = designDesktopWithLLM({
        prompt: '做工单看板',
        endpoint: { ...ENDPOINT, contextWindow: 131072 },
        reg: makeRegistry(),
        spec: spec(),
        onModelUsage: (_usage, _calls, _reason, tries) => { attempts = tries ?? []; },
        invokeModel: async (req) => {
          budgets.push(req.maxOutputTokens);
          if (budgets.length === 1) return { text: '{"html":', finishReason: 'length', toolCalls: [] };
          if (budgets.length === 2) throw new GatewayHttpError('额度过大', { status });
          return { text: pageJson(), finishReason: 'stop', toolCalls: [] };
        },
      });
      return { error: await done.then(() => undefined, (e: unknown) => e), budgets, attempts };
    };
    const rejected = await run(400);
    assert.equal(rejected.error, undefined);
    assert.deepEqual(rejected.budgets, [16384, 32768, 16384]);
    assert.equal(rejected.attempts.length, 2, '被拒绝的请求没有输出，不计入用量');
    const failed = await run(500);
    assert.ok(failed.error instanceof GatewayHttpError);
    assert.deepEqual(failed.budgets, [16384, 32768]);
  });

  it('页面截断重试：已知窗口放得下才放宽到 32768，放不下或窗口未知沿用 16384', async () => {
    for (const [contextWindow, retryBudget] of [[128_000, 32768], [36_000, 16384], [undefined, 16384]] as const) {
      const budgets: unknown[] = [];
      await designDesktopWithLLM({
        prompt: '做工单看板', endpoint: { ...ENDPOINT, contextWindow }, reg: makeRegistry(), spec: spec(),
        invokeModel: async (req) => {
          budgets.push(req.maxOutputTokens);
          return budgets.length === 1
            ? { text: '{"html":', finishReason: 'length', toolCalls: [] }
            : { text: pageJson(), finishReason: 'stop', toolCalls: [] };
        },
      });
      assert.deepEqual(budgets, [16384, retryBudget]);
    }
  });

  it('就绪的规格：只调用一次模型（不再自动出思路），规格就是设计思路，先于页面推给界面', async () => {
    const reg = makeRegistry();
    const calls: string[] = [];
    let planSeen: unknown;
    const designed = await designDesktopWithLLM({
      prompt: '做工单看板',
      endpoint: ENDPOINT,
      reg,
      spec: spec(),
      onPlan: (p) => {
        planSeen = p;
        calls.push('plan_event');
      },
      invokeModel: async (req) => {
        calls.push('model');
        const text = req.messages.map((m) => m.text).join('\n');
        assert.match(text, /已确定的设计思路/);
        assert.match(text, /班组长看 L1 线工单进度/);
        assert.match(text, /禁止示例/);
        return { text: pageJson(), toolCalls: [] };
      },
    });
    assert.deepEqual(calls, ['plan_event', 'model']);
    assert.deepEqual(designed.plan, planSeen);
    assert.deepEqual(designed.plan?.gaps, []);
    assert.match(designed.followUps[0], /缺口/);
  });
});

describe('路由：POST /design-turn 与 /design-preview 的规格门禁', () => {
  let server: import('node:http').Server;
  let baseUrl = '';
  const registry = makeRegistry();
  let modelOutput = '';
  let modelCalls = 0;
  let modelDelayMs = 0;
  before(async () => {
    const app = express();
    app.post('/test-model/chat/completions', express.json(), async (req, res) => {
      const prompt = req.body.messages.at(-1).content;
      const audit = typeof prompt === 'string' && prompt.startsWith('{"targets":');
      // 每轮先判断“去掉 / 恢复”，这里一律没有这类要求，不计入规划与复核的调用次数
      if (typeof prompt === 'string' && prompt.startsWith('{"message":')) {
        res.json({ choices: [{ message: { content: '{"intents":[]}' }, finish_reason: 'stop' }] });
        return;
      }
      modelCalls++;
      if (modelDelayMs) await new Promise((r) => setTimeout(r, modelDelayMs));
      res.json({
        choices: [{ message: { content: audit ? JSON.stringify(verifiedTargets(prompt)) : modelOutput }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 },
      });
    });
    app.use('/api/desktops', desktopRouter({ store: new DesktopStore(null), registry, heartbeatMs: 20 }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
  });
  const post = (p: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(baseUrl + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(async (r) => ({
      status: r.status,
      type: r.headers.get('content-type') ?? '',
      body: (await r.json()) as any,
    }));
  const endpoint = () => ({ provider: 'local', modelId: 'qwen3.8-9b', baseUrl: baseUrl + '/test-model' });
  const postPreviewStream = async () => {
    const response = await fetch(baseUrl + '/api/desktops/design-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ spec: await reviewed(registry, spec()), endpoint: endpoint() }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    return (await response.text()).split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)) as DesktopDesignStreamEvent);
  };

  it('/design-preview：JSON 和 SSE 均可从单次模型输出恢复 HTML 的裸控制字符', async () => {
    const html = '<html><body>RAW_CONTROL<div title="双引号">C:\\temp\\n</div> ``` </body></html>';
    const expected = html.replace('RAW_CONTROL', '\r\n\t\u0001');
    const raw = JSON.stringify({ html, manifest: { worldIds: ['mes'], operations: [{ id: 'wo_list', worldId: 'mes', operationId: 'wo_list', mode: 'observe_list' }], intents: [], acceptsParams: [] } }, null, 2).replace('RAW_CONTROL', '\r\n\t\u0001');
    modelOutput = raw;
    modelCalls = 0;
    const preview = await post('/api/desktops/design-preview', { spec: await reviewed(registry, spec()), endpoint: endpoint() });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.candidate.html, expected);
    assert.equal(preview.body.modelCalls, 1);
    modelOutput = '```json\n' + raw + '\n```';
    const events = await postPreviewStream();
    const done = events.at(-1);
    assert.ok(done?.type === 'done');
    assert.equal(done.candidate.html, expected);
    assert.equal(modelCalls, 2);
  });

  it('/design-preview：模型迟迟不回应时流里仍有心跳，结束后停止且不影响结果', async (t) => {
    const candidate = await reviewed(registry, spec());
    modelOutput = pageJson();
    modelDelayMs = 300;
    t.after(() => { modelDelayMs = 0; });
    const res = await fetch(baseUrl + '/api/desktops/design-preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ spec: candidate, endpoint: endpoint() }),
    });
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    const frames = (await res.text()).split('\n\n').filter(Boolean);
    assert.ok(frames.filter((f) => f === ': ping').length >= 3, `心跳过少：${frames.length} 帧`);
    // 心跳只是注释帧：最后一帧仍是完整结果
    assert.equal(JSON.parse(frames.at(-1)!.slice(5)).type, 'done');
  });

  it('/design-preview：结构错误保留失败响应，日志可按阶段、用量和结束原因定位', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    modelOutput = '{"html":"<html>仅存在于模型原文</html>",}';
    modelCalls = 0;
    const preview = await post('/api/desktops/design-preview', { spec: await reviewed(registry, spec()), endpoint: endpoint() });
    assert.equal(preview.status, 500);
    assert.match(preview.body.error, /JSON/);
    assert.equal(preview.body.usage.totalTokens, 100);
    assert.equal(preview.body.modelCalls, 1);
    const events = await postPreviewStream();
    assert.ok(events.some((event) => event.type === 'trace' && event.item.id === 'desktop_step_manifest' && event.item.status === 'error'));
    const error = events.at(-1);
    assert.ok(error?.type === 'error');
    assert.equal(error.usage?.totalTokens, 100);
    assert.equal(modelCalls, 2);
    assert.equal(log.mock.callCount(), 2);
    for (const { arguments: args } of log.mock.calls) {
      assert.match(String(args[0]), /design-preview/);
      assert.equal(args[1].finishReason, 'stop');
      assert.equal(args[1].usage.totalTokens, 100);
      assert.doesNotMatch(JSON.stringify(args), /仅存在于模型原文/);
    }
  });

  it('/design-turn：修复规格中的裸换行，无法解析时保留原规格并记录模型诊断', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const input = { messages: [{ role: 'user', text: '整理看板规格' }], spec: await reviewed(registry, spec()), endpoint: endpoint() };
    modelOutput = JSON.stringify({ gaps: [], reply: '指标如下RAW_LINE请核对', spec: spec({ goal: '新目标' }) }).replace('RAW_LINE', '\n');
    modelCalls = 0;
    const repaired = await post('/api/desktops/design-turn', input);
    assert.equal(repaired.status, 200);
    assert.equal(repaired.body.reply, '指标如下\n请核对');
    assert.equal(repaired.body.spec.goal, '新目标');
    assert.equal(log.mock.callCount(), 0);
    modelOutput = '{"spec":';
    const failed = await post('/api/desktops/design-turn', input);
    assert.equal(failed.status, 200);
    assert.equal(failed.body.spec.goal, input.spec.goal);
    assert.match(failed.body.reply, /已保留原规格/);
    assert.equal(modelCalls, 4, '解析失败同预算重试一次（1 次原始 + 1 次重试）+ 1 次复核');
    assert.equal(log.mock.callCount(), 2, '两次解析失败都留日志');
    for (const call of log.mock.calls) {
      assert.match(String(call.arguments[0]), /design-turn/);
      assert.equal(call.arguments[1].finishReason, 'stop');
      assert.equal(call.arguments[1].usage.totalTokens, 100);
    }
  });

  it('#258：试读证实的字段和已移除项仅作提示，缺少显式确认或篡改提示在开流前拒绝', async () => {
    const notes = ['已按要求移除计划数量', '状态字段未列名，请试读确认'];
    modelOutput = JSON.stringify({ spec: spec({ metrics: ['工单状态'], dataGaps: notes }), gaps: [] });
    modelCalls = 0;
    const turn = await post('/api/desktops/design-turn', {
      messages: [{ role: 'user', text: '不看计划数量，只看工单状态' }], endpoint: endpoint(),
    });
    assert.equal(turn.status, 200);
    assert.equal(turn.body.readiness.state, 'ready');
    assert.ok(turn.body.readiness.checks[0].fields.includes('status'));
    assert.deepEqual(turn.body.spec.scopeNotes, notes);
    assert.deepEqual(turn.body.spec.dataGaps, []);
    const verified = { ...turn.body.spec, reviewId: turn.body.readiness.scope };
    assert.ok(verified.reviewId);
    for (const candidate of [verified, { ...verified, acceptedScopeNotes: true, scopeNotes: [] },
      { ...verified, acceptedScopeNotes: true, scopeNotes: ['另一范围'] }]) {
      const r = await post('/api/desktops/design-preview', { spec: candidate, endpoint: endpoint() }, { Accept: 'text/event-stream' });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'SPEC_NOT_READY');
    }
    assert.equal(modelCalls, 2);
    modelOutput = pageJson();
    const r = await post('/api/desktops/design-preview', {
      spec: { ...verified, acceptedScopeNotes: true }, endpoint: endpoint(),
    });
    assert.equal(r.status, 200);
    assert.equal(modelCalls, 3);
  });

  it('/design-preview：规格未就绪 → 409 SPEC_NOT_READY，带 readiness；即使要求流式也在开流之前拒绝', async () => {
    const variants: Array<Record<string, string>> = [{}, { Accept: 'text/event-stream' }];
    for (const headers of variants) {
      const r = await post('/api/desktops/design-preview', { prompt: 'x', spec: { ...spec(), questions: [{ text: '看哪条线？', decisive: true }] } }, headers);
      assert.equal(r.status, 409);
      assert.match(r.type, /application\/json/, '没有进入 SSE');
      assert.equal(r.body.code, 'SPEC_NOT_READY');
      assert.equal(r.body.readiness.state, 'blocked');
      assert.deepEqual(r.body.readiness.blockers, ['待回答：看哪条线？']);
    }
  });

  it('/design-preview：带规格时需求说明可缺省（以规格目标代替）；规格不带目标则仍要求需求说明', async () => {
    const r = await post('/api/desktops/design-preview', { spec: { ...spec(), questions: [{ text: '关键', decisive: true }] } });
    assert.equal(r.status, 409, '用规格目标作为需求说明，走到规格门禁而不是 400');
    const r2 = await post('/api/desktops/design-preview', { spec: {} });
    assert.equal(r2.status, 400, '空规格没有目标，也就没有可用的需求说明');
  });

  it('/design-preview：不带规格 → 400 SPEC_REQUIRED（旧的"只有需求说明就生成"路径已删除）', async () => {
    for (const body of [{ prompt: '做个看板' }, { prompt: 'x', spec: null }, { prompt: 'x', spec: 'str' }]) {
      const r = await post('/api/desktops/design-preview', body);
      assert.equal(r.status, 400);
      assert.equal(r.body.code, 'SPEC_REQUIRED');
    }
  });

  it('/design-turn：缺 messages → 400；最后一条不是用户发言 → 400', async () => {
    assert.equal((await post('/api/desktops/design-turn', {})).status, 400);
    const r = await post('/api/desktops/design-turn', { messages: [{ role: 'assistant', text: '你好' }] });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /以用户的一条发言结尾/);
  });
});

describe('#293 规划纠错', () => {
  type Turn = Awaited<ReturnType<typeof runDesignTurn>>;
  const original = spec().blocks[0];
  const mixed = spec({ blocks: [original, { ...original, id: 'wrong', label: '错误项', path: 'items' }] });
  async function step(plan: unknown, prev?: Turn, gaps: string[] = [], reg = makeRegistry()) {
    let input = '';
    const turn = await runDesignTurn({
      reg, endpoint: ENDPOINT,
      messages: [{ role: 'user', text: '只保留能支持的区块' }],
      spec: prev?.spec, specRevision: prev?.specRevision,
      planningFeedback: prev?.readiness.planningFeedback,
      invokeModel: async req => {
        // 复核调用的首条消息是 JSON（targets/spec/checks）；规划调用的首条是上下文文本块。
        // #293 修复后解析失败也有一次规划重试——重试轮与首轮一样按规划应答处理。
        let reviewMsg: { targets?: unknown } | null = null;
        try { reviewMsg = JSON.parse(req.messages[0].text!); } catch { reviewMsg = null; }
        if (reviewMsg && Array.isArray(reviewMsg.targets)) {
          return { text: JSON.stringify(gaps.length ? { gaps } : verifiedTargets(req.messages[0].text!)), toolCalls: [] };
        }
        if (input) return { text: 'bad json', toolCalls: [] };
        input = JSON.stringify(req.messages);
        return { text: plan === null ? 'bad json' : JSON.stringify({ spec: plan }), toolCalls: [] };
      },
    });
    return { turn, input };
  }

  it('W3 六轮隔离回放：R2 重复、缺口复核、解析失败及恢复分开记录', async () => {
    const r1 = (await step(mixed)).turn;
    const r2 = (await step(mixed, r1)).turn;
    assert.equal(r2.diagnostics.candidate, 'same');
    assert.equal(r2.diagnostics.revisionChanged, false);
    assert.equal(r2.diagnostics.fallbackRetried, false);
    const r3 = (await step(spec(), r2, ['缺分母'])).turn;
    assert.equal(r3.diagnostics.auditGaps, 1);
    assert.equal(r3.readiness.state, 'blocked');
    const r4 = (await step(null, r3)).turn;
    assert.equal(r4.diagnostics.fallbackRetried, true);
    assert.equal(r4.specRevision, r3.specRevision);
    const r5 = (await step(spec(), r4)).turn;
    assert.equal(r5.readiness.state, 'ready');
    const r6 = (await step(spec(), r5)).turn;
    assert.equal(r6.specRevision, r5.specRevision);
    assert.equal(r6.readiness.state, 'ready');
    for (const turn of [r1, r2, r3, r4, r5, r6]) {
      assert.ok(turn.diagnostics.instructionDelivered);
      assert.equal(turn.diagnostics.windowing?.length, turn === r4 ? 2 : 1);
    }
  });

  it('同接口成功和失败区块可区分，回读后纠错，原始行与凭证不进提示', async () => {
    const first = (await step(mixed)).turn;
    assert.equal(first.readiness.state, 'blocked');
    const { turn, input } = await step(mixed, JSON.parse(JSON.stringify(first)));
    assert.match(input, /上轮试读反馈/);
    assert.match(input, /真实回包里没有路径/);
    assert.doesNotMatch(input, /running|signature|proof/);
    assert.equal(turn.diagnostics.candidate, 'same');
    assert.equal(turn.specRevision, first.specRevision);
    assert.match(turn.reply, /规格未变化.*已核验区块（工单）/);
    assert.equal(turn.readiness.scope, undefined);
    const fixed = (await step(spec(), turn)).turn;
    assert.equal(fixed.diagnostics.candidate, 'different');
    assert.equal(fixed.specRevision, turn.specRevision + 1);
    assert.equal(fixed.readiness.state, 'ready');
    assert.ok(fixed.readiness.scope);
    assert.equal((await step(spec(), JSON.parse(JSON.stringify(fixed)))).turn.specRevision, fixed.specRevision);
  });

  it('试读字段较多时，排在后面的字段也要带给下一轮规划（#271 第 3 项）', async () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['f' + String(i).padStart(2, '0'), i + 1]));
    const reg = makeRegistry([], { status: 'running', ...many, zz_operation: [{ key: 'A', qty: 1 }] });
    const first = (await step(mixed, undefined, [], reg)).turn;
    const next = await step(spec(), first, [], reg);
    assert.match(next.input, /zz_operation\.key/, '以前只给前 24 个，规划会误以为来源没有这一层');
  });

  it('改版、改规格、伪造反馈均忽略，仍独立检查', async () => {
    const first = (await step(mixed)).turn;
    for (const stale of [
      { ...first, specRevision: 42 },
      { ...first, spec: spec() },
      { ...first, readiness: { ...first.readiness, planningFeedback: { ...first.readiness.planningFeedback!, details: 'fake' } } },
    ]) {
      const { turn, input } = await step(mixed, stale);
      assert.equal(turn.diagnostics.feedbackApplied, false);
      assert.doesNotMatch(input, /上轮试读反馈|fake/);
      assert.equal(turn.readiness.state, 'blocked');
    }
  });

  it('解析失败回退与模型重复可区分，复核缺口继续阻断', async () => {
    const first = (await step(spec(), undefined, ['缺测试分母'])).turn;
    assert.equal(first.diagnostics.auditGaps, 1);
    const bad = (await step(null, first)).turn;
    assert.equal(bad.diagnostics.candidate, 'invalid');
    assert.equal(bad.specRevision, first.specRevision);
    assert.equal(bad.readiness.scope, undefined);
    const { input, turn } = await step(spec(), bad, ['缺测试分母']);
    assert.match(input, /缺测试分母/);
    assert.equal(turn.diagnostics.candidate, 'same');
    assert.equal(turn.readiness.state, 'blocked');
    assert.equal(turn.readiness.scope, undefined);
  });
});

describe('#293 v1.1 完整模板与必留输入', () => {
  it('空历史 28 操作，按本地模板计量；超限不推理，边界请求保留原话', async () => {
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    let count = 29027;
    let template = '';
    let calls = 0;
    const question = '设备表';
    const reg = makeRegistry();
    const worlds = await reg.overview();
    const op = worlds[0].operations[0];
    worlds[0].operations = Array.from({ length: 28 }, (_, i) => ({
      ...op, id: 'operation_' + i, label: '设备状态'.repeat(240) + i,
    }));
    reg.overview = async () => worlds;
    app.post('/apply-template', (req, res) => {
      template = req.body.messages.map((m: { content: string }) => m.content).join('\n');
      res.json({ prompt: template });
    });
    app.post('/tokenize', (req, res) => {
      if (req.body.content !== template || !count) return res.sendStatus(404);
      res.json({ tokens: Array(count).fill(1) });
    });
    app.post('/v1/chat/completions', (_req, res) => {
      calls++;
      res.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ reply: '请确认', spec: {} }) }, finish_reason: 'stop' }] });
    });
    const server = app.listen(0, '127.0.0.1');
    const stream = process.env.AGENTPOD_MODEL_STREAM;
    try {
      await new Promise<void>(resolve => server.once('listening', resolve));
      process.env.AGENTPOD_MODEL_STREAM = '0';
      const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
      const ask = () => runDesignTurn({
        endpoint: { provider: 'local', modelId: 'qwen4-35b-a3b', baseUrl },
        messages: [{ role: 'user', text: question }], reg, specRevision: 7,
      });
      for (count of [29027, 24065, 0]) {
        const r = await ask();
        assert.equal(r.specRevision, 7);
        assert.equal(r.diagnostics.instructionDelivered, false);
        assert.equal(r.diagnostics.windowing?.[0].counting, count ? 'tokenizer' : 'bytes');
        assert.equal(r.diagnostics.windowing?.[0].overLimit, true);
        assert.equal(calls, 0);
      }
      count = 24064;
      const result = await ask();
      assert.equal(result.diagnostics.windowing?.[0].inputEstimate, count);
      assert.match(template, /operation_27/);
      assert.match(template, /修订 7/);
      assert.ok(template.endsWith(question));
      assert.ok(calls > 0);
    } finally {
      if (stream === undefined) delete process.env.AGENTPOD_MODEL_STREAM;
      else process.env.AGENTPOD_MODEL_STREAM = stream;
      server.close();
    }
  });

  it('配置了模型上下文窗口就按它算预算，未配置仍按 32768 兜底并提示可填写', async () => {
    // 一句放不进兜底窗口的原话（24064 上限），用来区分两种窗口
    const messages = [{ role: 'user' as const, text: '看板'.repeat(5000) }];
    let calls = 0;
    const ask = (contextWindow?: number) => runDesignTurn({
      endpoint: { ...ENDPOINT, contextWindow }, messages, reg: makeRegistry(), specRevision: 2,
      invokeModel: async () => { calls++; return { text: JSON.stringify({ reply: '请确认', spec: {} }), toolCalls: [] }; },
    });
    const fallback = await ask();
    assert.equal(fallback.diagnostics.candidate, 'over_limit');
    assert.match(fallback.reply, /32,768.*上下文窗口/);
    assert.equal(calls, 0, '超限不发模型请求');
    const wide = await ask(128_000);
    assert.equal(wide.diagnostics.windowing?.[0].overLimit, false);
    assert.ok(calls > 0);
    // 更小的窗口同样生效，不会被兜底值放大
    calls = 0;
    assert.equal((await ask(16_000)).diagnostics.candidate, 'over_limit');
    assert.equal(calls, 0);
  });

  it('重试放宽输出后上限 15872，孤立回复不能带走末句', async () => {
    const last = { role: 'user' as const, text: '原话'.repeat(2200) };
    for (const n of [15872, 15873]) {
      const w = await windowDesignTurnHistory({
        contextText: '', ackText: '', messages: [{ role: 'assistant', text: '旧回复' }, last],
        contextWindow: 32768, outputTokens: 16384, margin: 512,
        measure: async history => history.length === 1 ? n : 30000,
      });
      assert.deepEqual(w.messages, [last]);
      assert.equal(w.overLimit, n > 15872);
    }
  });
});

describe('#306 W2 设计决定', () => {
  /** 规格里是否含有用户已排除的内容 */
  const reintroducesExcluded = (...args: Parameters<typeof excludedParts>) => excludedParts(...args).length > 0;
  const user = (text: string) => ({ role: 'user' as const, text });
  const answer = { role: 'assistant' as const, text: '答'.repeat(3900) };
  const exclusion = user('去掉 OEE 指标，以后不要再加回来');
  const last = user('把状态卡换成趋势图');
  const params = { endpoint: ENDPOINT, reg: makeRegistry(), spec: spec(), specRevision: 4 };
  type Decisions = NonNullable<DesktopDesignSpec['decisions']>;
  const item = (kind: 'exclude' | 'restore', target: string): Decisions[number] => ({ kind, target, text: target, revision: 1 });
  /** 依次记入决定：'-产量' 排除，'+产量趋势' 恢复；经一次存盘重开 */
  const decide = (...steps: string[]) => savedDecisions(JSON.parse(JSON.stringify(steps.reduce<Decisions>((d, s) =>
    addDecisions(d, savedDecisions([item(s[0] === '-' ? 'exclude' : 'restore', s.slice(1))])), []))));
  const hits = (d: Decisions, metric: string) => reintroducesExcluded(spec({ metrics: [metric] }), d);
  it('W2a 决定存在规格里：历史被裁剪、规划重试后仍生效；没记成决定的原话也不丢', async () => {
    let calls = 0;
    const phrase = '设备效率那一栏咱们暂时搁置吧';
    const result = await runDesignTurn({ ...params, spec: spec({ decisions: decide('-OEE') }),
      messages: [user(phrase), answer, user('补'.repeat(3000)), answer, last],
      invokeModel: async req => {
        const context = req.messages[0].text ?? '';
        if (!context.includes('当前规格')) return { text: JSON.stringify(verifiedTargets(context)), toolCalls: [] };
        assert.match(context, /"target":"oee"/);
        assert.ok(req.messages.some(m => m.text?.includes(phrase)));
        assert.equal(req.messages.at(-1)?.text, last.text);
        if (++calls === 1) return { text: '{}', toolCalls: [] };
        return { text: JSON.stringify({ spec: spec({ sections: ['趋势图'] }) }), toolCalls: [] };
      },
    });
    assert.equal(calls, 2);
    assert.ok(result.diagnostics.windowing![0].droppedRounds > 0);
    assert.deepEqual([result.spec.sections, result.spec.decisions?.[0].target], [['趋势图'], 'oee']);
  });

  it('W2 否定说明与真实组件分开判断', async () => {
    const [d, production] = [decide('-OEE'), decide('-产量指标')];
    assert.equal(reintroducesExcluded(spec({ metrics: ['日产量达成率'] }), production), false);
    assert.equal(reintroducesExcluded(spec({ metrics: ['产量卡片'] }), production), true);
    assert.equal(reintroducesExcluded(spec({ metrics: ['设备OEE趋势图'] }), d), true);
    for (const goal of ['按用户要求不再展示 OEE 指标', '用户要求别放 OEE', '用户要求去掉OEE', '用户要求去掉OEE，增加产量趋势图', '不展示 OEE', '展示产量，不包含 OEE 指标。', '已移除 OEE']) {
      assert.equal(reintroducesExcluded(spec({ goal, metrics: [] }), d), false);
      assert.equal(reintroducesExcluded(spec({ goal, metrics: ['OEE'] }), d), true);
    }
    assert.equal(reintroducesExcluded(spec({ assumptions: ['OEE 已按用户决定移除'] }), d), false);
    assert.equal(reintroducesExcluded(spec({ assumptions: ['OEE 已按用户决定移除'], sections: ['OEE 趋势'] }), d), true);
    // D3 方案 A：说明文字怎么写都不参与判定，真实组件才算回添
    assert.equal(reintroducesExcluded(spec({ goal: '不展示 OEE，但添加 OEE 卡片' }), d), false);
    for (const over of [
      { goal: '设备看板（用户已要求去掉 OEE）' }, { goal: '设备看板，OEE 不在本次范围内' }, { goal: '展示 OEE 趋势' },
      { assumptions: ['已按要求去掉 OEE'] }, { assumptions: ['用户不需要 OEE'] },
    ]) {
      assert.equal(reintroducesExcluded(spec(over), d), false, JSON.stringify(over));
      assert.equal(reintroducesExcluded(spec({ ...over, sections: ['OEE 趋势'] }), d), true, JSON.stringify(over));
    }
  });

  it('W2 换个修饰词或字段写法仍算回添，另一个指标不受影响', async () => {
    for (const m of ['产量趋势', '产量统计', '当班产量', '今日产量趋势图', '产量与能耗']) assert.equal(hits(decide('-产量'), m), true, m);
    for (const m of ['日产量达成率', '计划产量', '产量达成率趋势']) assert.equal(hits(decide('-产量'), m), false, m);
    for (const m of ['OEEValue', 'oee2', 'oeeRate', 'avgOEE']) assert.equal(hits(decide('-OEE'), m), true, m);
    for (const m of ['oeem', 'shoee']) assert.equal(hits(decide('-OEE'), m), false, m);
    assert.equal(hits(decide('-oeeRate'), 'oeeRate'), true);
    assert.equal(hits(decide('-line1'), 'line12'), false);
    // 名称里的同形字不是连接词
    assert.equal(hits(decide('-物料及时率'), '物料及时率'), true);
    assert.equal(hits(decide('-物料'), '物料及时率'), false);
    assert.deepEqual(excludedInPage('<script>cell.textContent = row.OEEValue;</script>', decide('-OEE')), ['oee']);
  });

  it('W2 恢复更具体的一项或组合图：连同它的字段放行，单项不变，再次排除时例外失效', async () => {
    const { formatDecisionsForPrompt } = await import('../server/desktopDesigner.ts');
    for (const name of ['产量趋势', '产量趋势图']) {
      const d = decide('-产量', '+' + name);
      for (const m of ['产量趋势', '产量趋势图', '当班产量趋势', '产量走势']) assert.equal(hits(d, m), false, name + m);
      for (const m of ['产量', '产量统计', '产量趋势、产量']) assert.equal(hits(d, m), true, name + m);
      assert.match(formatDecisionsForPrompt(d), /- 产量（用户已单独恢复，可以连同它需要的字段一起出现：产量趋势/);
      assert.equal(hits(decide('-产量', '+' + name, '-产量'), '产量趋势'), true);
    }
    assert.equal(hits(decide('-产量', '+产量图'), '产量'), true, '“产量图”不等于整类放回');
    assert.equal(hits(decide('-产量趋势', '-产量', '+产量趋势'), '产量趋势'), false);
    assert.equal(hits(decide('-产量', '+产量'), '产量'), false);

    // 组合图只放行这一张；连接词、斜杠、括号说明不同也认得
    const { blocks: [base], bindings: [binding] } = spec();
    const both = decide('-产量', '-良率', '+产量与良率对比图');
    const block = { ...base, label: '产量和良率对比', columns: [{ key: 'qty', label: '产量' }] };
    assert.equal(reintroducesExcluded(spec({ metrics: ['产量与良率对比图', '产量与良率对比图（近7天）'], blocks: [block] }), both), false);
    for (const m of ['产量', '产量趋势', '产量与库存对比图', '良率']) assert.equal(hits(both, m), true, m);
    for (const name of ['OEE 趋势', '设备 OEE 状态', '产量/良率对比', '产量趋势：按班次', 'KPI 卡（产量、良率）', '产量（吨）与良率对比图']) {
      const d = decide(name.includes('OEE') ? '-OEE' : '-产量');
      assert.equal(hits(d, name), true, name);
      assert.equal(hits(addDecisions(d, savedDecisions([item('restore', name)])), name), false, name);
    }

    // 恢复的图能用自己的字段和实参，规格与页面核验一致；别的区块和别的写法仍被拦
    const oee = decide('-OEE', '+OEE趋势');
    const trend = { ...base, id: 'oee_trend', label: 'OEE 趋势', columns: [{ key: 'oee', label: 'OEE' }] };
    const other = { ...trend, id: 'b8', label: '设备明细' };
    assert.equal(reintroducesExcluded(spec({ blocks: [base, trend] }), oee), false);
    assert.equal(reintroducesExcluded(spec({ blocks: [trend, other] }), oee), true);
    const withArgs = (label: string) => spec({ metrics: [], blocks: [{ ...base, label, arguments: { metric: 'oee' } }], bindings: [{ ...binding, arguments: { metric: 'oee' } }] });
    assert.deepEqual([reintroducesExcluded(withArgs('OEE 趋势'), oee), reintroducesExcluded(withArgs('设备明细'), oee)], [false, true]);
    const page = "<script>draw({ dataKey: 'oee' }); x = row.oee;</script>";
    assert.deepEqual([excludedInPage(page, oee, [trend]), excludedInPage(page, oee, [other])], [[], ['oee']]);
    assert.deepEqual(excludedInPage('<script>x = row.oeeRate;</script>', oee, [trend]), ['oee']);
    const qty = { ...base, label: '产量趋势', columns: [{ key: 'qty', label: '产量' }] };
    assert.deepEqual(excludedInPage("<script>c({ label: '产量' }); c({ title: '产量趋势' })</script>", decide('-产量', '+产量趋势'), [qty]), []);
    assert.deepEqual(excludedInPage("<script>c({ title: '产量' })</script>", decide('-产量', '+产量趋势'), [qty]), ['产量']);
  });

  it('W2 模型只负责理解，服务端核对：名称一致且只有一处才直接执行，其余列选项', () => {
    const [base] = spec().blocks;
    const col = (label: string) => ({ key: 'k' + label.length, label });
    const board = spec({ sections: ['概览'], metrics: ['产量', '良率', '除尘能耗'], blocks: [
      { ...base, id: 'dev', label: '设备明细', columns: [col('设备号'), col('产量')] },
      { ...base, id: 'cmp', label: '产量与库存对比图', columns: [col('日期')] }] });
    const run = (text: string, ...intents: Array<['exclude' | 'restore', string]>) =>
      resolveIntents(board, decide('-OEE'), intents.map(([kind, target]) => ({ kind, target })), text, 2);
    const brief = (r: ReturnType<typeof run>) => [r.added.map(d => d.target + (d.block ? '@' + d.block.id : '')), r.choices.map(c => c.options.map(o => o.label)), r.unmatched];

    // 名称一致且只有一处；写了图名就只动那张图；桌面里没有的先问是不是写错，还没有桌面时直接记下
    assert.deepEqual(brief(run('去掉良率和除尘能耗', ['exclude', '良率'], ['exclude', '除尘能耗'])), [['良率', '除尘能耗'], [], false]);
    assert.deepEqual(brief(run('去掉设备明细里的产量', ['exclude', '产量'])), [['产量@dev'], [], false]);
    assert.deepEqual(brief(run('去掉产量与库存对比图', ['exclude', '产量与库存对比图'])), [['产量与库存对比图'], [], false]);
    assert.deepEqual(brief(run('不要能耗排名', ['exclude', '能耗排名'])), [[], [['没写错，以后也不加入「能耗排名」', '写错了，我重新说']], false]);
    assert.deepEqual(resolveIntents(emptySpec(), [], [{ kind: 'exclude', target: 'OEE' }], '做设备看板，不要 OEE', 1).added.map(d => d.target), ['oee']);
    // 出现在多处：逐处列出
    const many = run('去掉产量', ['exclude', '产量']);
    assert.deepEqual(brief(many), [[], [['「产量」', '「设备明细」里的「产量」', '整个「产量与库存对比图」', '以上全部', '都不去掉']], false]);
    // 只是组合图的一部分、错别字或同音字：先问
    assert.deepEqual(brief(run('去掉库存', ['exclude', '库存'])), [[], [['整个「产量与库存对比图」', '都不去掉']], false]);
    assert.deepEqual(brief(run('去掉粮率', ['exclude', '良率'])), [[], [['「良率」', '都不去掉']], false]);
    // 模型编造的对象、过于笼统的说法不采用
    for (const target of ['交期', '图表', '', '它']) assert.deepEqual(brief(run('把那个去掉', ['exclude', target])), [[], [], true], target);
    // 恢复一律先问；没排除过的不需要恢复
    assert.deepEqual(brief(run('把 OEE 加回来', ['restore', 'OEE'])), [[], [['加回「oee」', '保持去掉']], false]);
    assert.deepEqual(brief(run('我想看产量，良率别放', ['restore', '产量'], ['exclude', '良率'])), [['良率'], [], false]);

    // 每个选项都确实生效，而且只影响选中的那一处
    const after = (label: string) => {
      const chosen = many.choices[0].options.find(o => o.label === label)!.decisions;
      const next = applyExplicitRemoval(board, chosen) ?? board;
      assert.equal(reintroducesExcluded(next, chosen), false, label);
      assert.equal(reintroducesExcluded(board, chosen), chosen.length > 0, label);
      return [next.metrics.includes('产量'), next.blocks.map(b => `${b.id}${b.columns?.length}`).join()];
    };
    assert.deepEqual(after('「产量」'), [false, 'dev2,cmp1']);
    assert.deepEqual(after('「设备明细」里的「产量」'), [true, 'dev1,cmp1']);
    assert.deepEqual(after('整个「产量与库存对比图」'), [true, 'dev2']);
    assert.deepEqual(after('以上全部'), [false, 'dev1']);
    assert.deepEqual(after('都不去掉'), [true, 'dev2,cmp1']);
  });

  it('W2 完整对话：去掉时选位置、恢复前确认；点选不再调用判断模型，换话题就作废', async () => {
    const [table] = spec().blocks;
    const chart = { ...table, id: 'cmp', label: '产量与良率对比图' };
    const start = spec({ sections: [], metrics: ['产量', '良率'], blocks: [table, chart] });
    const turn = async (prev: DesktopDesignSpec, text: string, out: DesktopDesignSpec | null, judged?: object) => {
      let planned = 0;
      const r = await runDesignTurn({ ...params, messages: [user(text)], spec: normalizeSpec(JSON.parse(JSON.stringify(prev)), WORLDS),
        invokeIntentModel: async req => {
          assert.ok(judged, '点选的回答不应再调用判断模型');
          assert.ok(JSON.parse(req.messages[0].text ?? '').current);
          return { text: JSON.stringify(judged), toolCalls: [] };
        },
        invokeModel: async req => {
          const ctx = req.messages[0].text ?? '';
          if (!ctx.includes('当前规格')) return { text: JSON.stringify(verifiedTargets(ctx)), toolCalls: [] };
          planned++;
          assert.ok(!ctx.includes('要去掉哪些'), '选择题不交给规划模型');
          return { text: JSON.stringify({ spec: out, reply: '好的' }), toolCalls: [] };
        } });
      assert.equal(planned > 0, out !== null);
      return r;
    };
    const pick = (r: Awaited<ReturnType<typeof turn>>, label: string) => formatSpecOptionSelections(r.spec.questions, { q1: [label] });
    const ask = await turn(start, '去掉产量', null, { intents: [{ kind: 'exclude', target: '产量' }] });
    assert.deepEqual([ask.readiness.state, ask.spec.metrics, ask.spec.decisions], ['blocked', start.metrics, undefined]);
    assert.deepEqual(ask.spec.questions[0].options.map(o => o.label), ['「产量」', '整个「产量与良率对比图」', '以上全部', '都不去掉']);

    // 只去掉指标：图保留，直接可以生成；模型原样返回也由服务端删掉
    const kpi = await turn(ask.spec, pick(ask, '「产量」'), start);
    assert.match(kpi.reply, /重新生成并固化后，工作桌面的页面才会变化/);
    assert.deepEqual([kpi.readiness.state, kpi.spec.metrics, kpi.spec.blocks.length, kpi.spec.pendingChoices], ['ready', ['良率'], 2, undefined], JSON.stringify(kpi.readiness.blockers));
    // 图可以继续改名；重新加入被去掉的指标仍拒绝
    const renamed = spec({ sections: [], metrics: ['良率'], blocks: [table, { ...chart, label: '产量与良率对比图（近7天）' }] });
    assert.equal((await turn(kpi.spec, '对比图只看近7天', renamed, { intents: [] })).readiness.state, 'ready');
    assert.match((await turn(kpi.spec, '换成深色', start, { intents: [] })).reply, /带回了已排除的内容：指标「产量」/);

    // 打字回答由模型对应到选项；编造的选项不算
    const all = await turn(ask.spec, '全都去掉', start, { answers: ['以上全部'], intents: [] });
    assert.deepEqual([all.readiness.state, all.spec.metrics, all.spec.blocks.map(b => b.id)], ['ready', ['良率'], ['orders']]);
    assert.equal((await turn(ask.spec, '随便', start, { answers: ['全部删除'], intents: [] })).spec.decisions, undefined);
    // 换了话题就作废，之后再说“对”也不会误删
    const moved = await turn(ask.spec, '换成深色', start, { intents: [] });
    assert.deepEqual([moved.spec.pendingChoices, moved.spec.questions, moved.spec.decisions], [undefined, [], undefined]);

    // 恢复：先问，确认前仍被拦住
    const back = await turn(all.spec, '把产量加回来', null, { intents: [{ kind: 'restore', target: '产量' }] });
    assert.deepEqual([back.reply.includes('要把「产量」加回来吗'), hits(back.spec.decisions!, '产量')], [true, true]);
    const yes = await turn(back.spec, pick(back, '加回「产量」'), spec({ sections: [], metrics: ['产量', '良率'] }));
    assert.deepEqual([yes.readiness.state, yes.spec.metrics], ['ready', ['产量', '良率']]);
    const no = await turn(back.spec, pick(back, '保持去掉'), spec({ sections: [], metrics: ['良率'] }));
    assert.equal(hits(no.spec.decisions!, '产量'), true);
  });

  it('W2 选项矛盾、只凭模型判断的恢复不执行；点选要逐字一致', () => {
    const exclude1 = decide('-产量'), restore1 = savedDecisions([item('restore', '产量')]);
    const cut = { question: '要去掉哪些？', options: [{ label: '以上全部', decisions: exclude1 }, { label: '都不去掉', decisions: [] }] };
    const back = { question: '要把「产量」加回来吗？', options: [{ label: '加回「产量」', decisions: restore1 }, { label: '保持去掉', decisions: [] }] };
    const click = (c: typeof cut, ...labels: string[]) => acceptAnswers(pickedByClick([cut, back], `${c.question} → ${labels.join('、')}`));
    assert.deepEqual(click(cut, '以上全部').chosen, exclude1);
    for (const r of [click(cut, '以上全部', '都不去掉'), click(back, '加回「产量」', '保持去掉')]) {
      assert.deepEqual([r.chosen, r.again.length, /矛盾/.test(r.reason)], [[], 1, true]);
    }
    for (const text of ['以上全部', '要去掉哪些？ → 全部', '我说 要去掉哪些？ → 以上全部']) assert.deepEqual(pickedByClick([cut], text), [], text);
    // 打字回答：没写名称就再问；写了名称才算确认。去掉可以撤销，不必再问
    const typed = (choice: typeof cut, label: string, text: string) => acceptAnswers([{ choice, labels: [label] }], text);
    assert.deepEqual(typed(back, '加回「产量」', '把库存放到最上面').chosen, []);
    assert.deepEqual(typed(back, '加回「产量」', '对，产量加回来').chosen, restore1);
    assert.deepEqual(typed(cut, '以上全部', '全都去掉').chosen, exclude1);
  });

  it('W2 只去掉某张表的一列：换了区块 id 或名称都认得，别的表不受影响', () => {
    const [base] = spec().blocks;
    const qty = { key: 'qty', label: '产量' }, no = { key: 'no', label: '设备号' };
    const dev = { ...base, id: 'dev', label: '设备明细', columns: [no, qty] };
    const board = (...blocks: DesktopDesignSpec['blocks']) => spec({ sections: [], metrics: ['产量'], blocks });
    const { added: d } = resolveIntents(board(dev), [], [{ kind: 'exclude', target: '产量' }], '去掉设备明细里的产量', 1);
    const saved = savedDecisions(JSON.parse(JSON.stringify(d)));
    const keep = { ...dev, id: 'line', label: '产线明细', operationId: 'wo_detail' };
    for (const next of [dev, { ...dev, id: 'dev2' }, { ...dev, label: '设备一览' }]) {
      assert.equal(reintroducesExcluded(board(next, keep), saved), true, next.id + next.label);
    }
    assert.equal(reintroducesExcluded(board({ ...dev, columns: [no] }, keep), saved), false);
    // id 和名称都换掉，或去掉原表后再冒出一张带这一列的同来源新表：算带回。原来就有该列的“班组明细”不算
    const team = { ...dev, id: 'team', label: '班组明细' }, now = board({ ...dev, columns: [no] }, team);
    const swapped = { ...dev, id: 'dev2', label: '设备一览' };
    const where = (prev: DesktopDesignSpec, next: DesktopDesignSpec) => replacedColumns(prev, next, saved).map(p => p.block);
    assert.deepEqual([where(now, board(swapped, team)), where(board(team), board(swapped, team)), where(now, board(team)), where(now, now)], [['dev2'], ['dev2'], [], []]);
    // 只去掉一张图：换“图”字后缀仍是同一张；“产量”和“产量图”是两处
    const exact = (target: string) => savedDecisions([{ ...item('exclude', target), exact: true }]);
    assert.deepEqual([hits(exact('产量趋势'), '产量趋势图'), hits(exact('产量'), '产量图'), hits(exact('产量'), '产量')], [true, false, true]);
  });

  it('W2 去掉一张表的列后再去掉整张表：另一张同来源的表保留原样，可以生成', async () => {
    const [base] = spec().blocks;
    const cols = (label: string) => [{ key: 'status', label }, { key: 'status', label: '产量' }];
    const dev = { ...base, id: 'dev', label: '设备明细', columns: cols('设备号') }, team = { ...base, id: 'team', label: '班组明细', columns: cols('班组') };
    const board = (...blocks: DesktopDesignSpec['blocks']) => spec({ sections: [], metrics: ['完工率'], blocks });
    const messages: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    let now = board(dev, team);
    const turn = async (text: string, out: DesktopDesignSpec, ...intents: Parameters<typeof says>) => {
      messages.push(user(text));
      const r = await runDesignTurn({ ...params, spec: now, messages: [...messages], invokeIntentModel: says(...intents), invokeModel: async req => {
        const ctx = req.messages[0].text ?? '';
        return { text: JSON.stringify(ctx.includes('当前规格') ? { spec: out, reply: '好的' } : verifiedTargets(ctx)), toolCalls: [] };
      } });
      messages.push({ role: 'assistant', text: r.reply });
      now = normalizeSpec(JSON.parse(JSON.stringify(r.spec)), WORLDS);
      return r;
    };
    const ask = await turn('去掉产量', now, ['exclude', '产量']);
    const cut = await turn(formatSpecOptionSelections(ask.spec.questions, { q1: ['「设备明细」里的「产量」'] }), now);
    assert.deepEqual([cut.readiness.state, cut.spec.blocks.map(b => b.columns?.length)], ['ready', [1, 2]], cut.readiness.blockers.join());
    for (const r of [await turn('去掉设备明细', board(team), ['exclude', '设备明细']), await turn('换成深色', board(team))]) {
      assert.deepEqual([r.readiness.state, r.spec.blocks.map(b => [b.id, b.columns?.length])], ['ready', [['team', 2]]], r.reply);
    }
    assert.match((await turn('换成浅色', board(team, { ...dev, id: 'd9', label: '机台一览' }))).reply, /带回了已排除的内容：区块「机台一览」里的「产量」/);
  });

  it('W2 模型只取出名称的一部分时不按短的删', () => {
    const board = spec({ metrics: ['产量', '日产量达成率'], blocks: [] });
    const run = (text: string, ...targets: string[]) => resolveIntents(board, [], targets.map(target => ({ kind: 'exclude' as const, target })), text, 1);
    const part = run('去掉日产量达成率', '产量');
    assert.deepEqual([part.added, part.choices[0].options.map(o => o.label)], [[], ['「日产量达成率」', '「产量」', '都不去掉']]);
    assert.deepEqual(applyExplicitRemoval(board, part.choices[0].options[0].decisions)!.metrics, ['产量']);
    assert.deepEqual(run('去掉产量和日产量达成率', '产量', '日产量达成率').added.map(d => d.target), ['产量', '日产量达成率']);
    assert.deepEqual(run('去掉日产量达成率', '日产量达成率').added.map(d => d.target), ['日产量达成率']);
  });

  it('W2 超预算或判断失败：点选的结果存下，没判断的选择题保留，并说明没有记下', async () => {
    const [table] = spec().blocks;
    const start = spec({ sections: [], metrics: ['产量', '良率'], blocks: [table, { ...table, id: 'cmp', label: '产量与良率对比图' }] });
    const base = { ...params, invokeModel: async () => { throw new Error('不应规划'); } };
    const ask = await runDesignTurn({ ...base, spec: start, messages: [user('去掉产量')], invokeIntentModel: says(['exclude', '产量']) });
    assert.equal(ask.specRevision, 5);
    const long = [user('长'.repeat(30000)), answer];
    const click = user(formatSpecOptionSelections(ask.spec.questions, { q1: ['「产量」'] }));
    const picked = await runDesignTurn({ ...base, spec: ask.spec, specRevision: 5, messages: [...long, click] });
    assert.deepEqual([picked.diagnostics.candidate, picked.spec.metrics, picked.spec.decisions?.[0].target, picked.specRevision], ['over_limit', ['良率'], '产量', 6]);
    assert.match(picked.reply, /其他修改没有处理[^]*已记下：去掉「产量」/);
    assert.doesNotMatch(picked.reply, /保留原规格/);
    const said = await runDesignTurn({ ...base, spec: start, messages: [...long, user('去掉良率')], invokeIntentModel: says(['exclude', '除尘']) });
    assert.match(said.reply, /没能从这句话里核对出/);
    const failed = await runDesignTurn({ ...base, spec: ask.spec, specRevision: 5, messages: [user('只去掉指标卡')], invokeIntentModel: async () => ({ text: '?', toolCalls: [] }) });
    assert.deepEqual([failed.spec, failed.specRevision], [normalizeSpec(ask.spec, WORLDS), 5]);
    assert.match(failed.reply, /没有记下/);
    const tooLong = await runDesignTurn({ ...base, spec: ask.spec, specRevision: 5, messages: [user('去掉产量' + '啊'.repeat(20000))] });
    assert.match(tooLong.reply, /太长.*没有记下/);
    assert.ok(tooLong.spec.pendingChoices?.length);
    // 一次要问的超过三项时说明还有几项没处理；点选后面另写的要求照样判断
    const many = await runDesignTurn({ ...base, spec: start, messages: [user('去掉甲乙、丙丁、戊己、庚辛')],
      invokeIntentModel: says(['exclude', '甲乙'], ['exclude', '丙丁'], ['exclude', '戊己'], ['exclude', '庚辛']) });
    assert.match(many.reply, /还有 1 项没有处理/);
    let heard = '';
    const both = await runDesignTurn({ ...params, spec: ask.spec, messages: [user(click.text + '\n另外去掉良率')],
      invokeIntentModel: async req => { heard = JSON.parse(req.messages[0].text ?? '').message; return { text: JSON.stringify({ intents: [{ kind: 'exclude', target: '良率' }] }), toolCalls: [] }; },
      invokeModel: async () => ({ text: '', toolCalls: [] }) });
    assert.equal(heard, '另外去掉良率');
    assert.ok(both.spec.pendingChoices?.length, '良率也出现在组合图里，要再问');
    assert.equal(both.spec.metrics.includes('产量'), false);
  });

  it('W2 判断结果不合格式时重问一次，仍不合格就停下，不当作没有要求', async () => {
    let asked = 0;
    const r = await runDesignTurn({ ...params, messages: [user('去掉产量')],
      invokeIntentModel: async () => { asked++; return { text: '好的', toolCalls: [] }; },
      invokeModel: async () => { throw new Error('不应继续规划'); } });
    assert.deepEqual([asked, r.specRevision, r.readiness.state], [2, 4, 'blocked']);
    assert.match(r.reply, /没能判断/);
    // 判断成功但规划失败：决定仍存下来
    const failed = await runDesignTurn({ ...params, spec: spec({ metrics: ['OEE'] }), messages: [exclusion], invokeIntentModel: says(['exclude', 'OEE']),
      invokeModel: async () => ({ text: '不是 JSON', toolCalls: [] }) });
    assert.equal(failed.spec.decisions?.[0].target, 'oee');
  });

  it('W2 提示给出可以照说的整句；改留下的组合图照常生效，变成单项仍拒绝', async () => {
    const [table] = spec().blocks;
    const chart = { ...table, id: 'cmp', label: '产量与良率对比图', columns: [{ key: 'a', label: '良率' }] };
    const off = decide('-产量');
    const say = (blocks: DesktopDesignSpec['blocks'], d = off) =>
      describeExcluded(excludedParts(spec({ sections: [], metrics: [], blocks }), d), p => `|去掉${p.remove}|恢复${p.restore}`);

    // 只有这一列：去掉的是整张表；还有别的列：只去掉这一列；内部标识命中时不露出标识
    const qty = { key: 'qty', label: '产量' };
    const only = { ...table, id: 'o1', label: '设备明细', columns: [qty] };
    assert.equal(say([only]), '区块「设备明细」里的「产量」|去掉设备明细|恢复产量');
    assert.equal(say([{ ...only, columns: [qty, { key: 'no', label: '编号' }] }]), '区块「设备明细」里的「产量」|去掉产量|恢复产量');
    const oee = decide('-OEE');
    assert.equal(say([{ ...table, id: 'oee_table', label: '设备明细' }], oee), '区块「设备明细」里的「oee」|去掉设备明细|恢复oee');
    assert.equal(say([{ ...chart, label: '产量与良率对比图（近7天）' }]), '区块「产量与良率对比图（近7天）」|去掉产量与良率对比图|恢复产量与良率对比图');
    // 提示里的话照说确实有效
    for (const block of [only, { ...chart, label: '产量与良率对比图（近7天）', columns: [qty] }]) {
      const now = spec({ sections: [], metrics: [], blocks: [table, block] });
      const [part] = excludedParts(now, off);
      assert.deepEqual(applyExplicitRemoval(now, decide('-' + part.remove))!.blocks.map(b => b.id), [table.id]);
      assert.deepEqual(excludedParts(now, addDecisions(off, savedDecisions([item('restore', part.restore)]))), []);
    }

    // 同一张图改名、加列不算新带回；变成单项、换一张图、别的区块出现产量都算
    const parts = (blocks: DesktopDesignSpec['blocks'], metrics: string[] = []) => excludedParts(spec({ sections: [], metrics, blocks }), off);
    const before = parts([table, chart]);
    for (const next of [{ ...chart, label: '产量与良率对比图（近7天）' }, { ...chart, label: '良率与产量走势对比' }, { ...chart, columns: [...chart.columns, qty] }]) {
      assert.deepEqual(newlyExcluded(parts([table, next]), before), [], next.label);
    }
    for (const label of ['产量', '产量趋势图', '产量（近7天）']) assert.ok(newlyExcluded(parts([table, { ...chart, label }]), before).length, label);
    assert.ok(newlyExcluded(parts([table, chart, { ...chart, id: 'cmp2' }]), before).length);
    assert.ok(newlyExcluded(parts([{ ...table, columns: [qty] }, chart]), before).length);
    assert.ok(newlyExcluded(parts([table, chart], ['产量']), before).length);
    // 列全换成产量也算变成单项；同名分区跟着改时间范围不算
    assert.ok(newlyExcluded(parts([table, { ...chart, label: '良率明细', columns: [qty] }]), before).length);
    const listed = (label: string) => excludedParts(spec({ sections: ['概览', label], metrics: [], blocks: [table, { ...chart, label }] }), off);
    assert.deepEqual(newlyExcluded(listed('产量与良率对比图（近7天）'), listed('产量与良率对比图')), []);
  });

  it('W2 长输入不拖慢解析和页面核验；编号副本只认一位数字', async () => {
    const start = performance.now();
    for (const text of ['去掉a' + ' '.repeat(5000) + '，b', '、'.repeat(5000) + '产量']) resolveIntents(spec(), [], [{ kind: 'exclude', target: text }], text, 1);
    const off = decide('-产量');
    excludedInPage(`<script>x({ title: '${'当前'.repeat(2000)}甲${'趋势'.repeat(2000)}' })</script>`, off);
    assert.ok(performance.now() - start < 1000, '耗时随长度失控');
    const iso = decide('-iso');
    assert.equal(reintroducesExcluded(spec({ metrics: ['ISO9001 状态'] }), iso), false);
    assert.equal(reintroducesExcluded(spec({ metrics: ['iso2'] }), iso), true);
  });

  const oeeBinding = { worldId: 'mes', operationId: 'wo_detail', label: '设备 OEE 总览', reason: '读设备' };
  const [orderBlock] = spec().blocks;
  const oeeBlock = { ...orderBlock, id: 'b2', label: 'OEE 趋势', operationId: 'wo_detail' };
  const exclude = [{ kind: 'exclude' as const, target: 'oee', text: exclusion.text, revision: 4 }];

  it('方案 A 接口：专属的删除，共享的保留，但不能再取被排除字段', async () => {
    const bindings = [...spec().bindings, oeeBinding];
    // 只剩接口没有区块：清掉孤立接口后不算回添
    const orphan = spec({ bindings });
    assert.equal(reintroducesExcluded(orphan, exclude), true);
    assert.deepEqual(dropOrphanedBindings(orphan, exclude).bindings, spec().bindings);
    // 同一接口还为“设备状态”供数：保留，不拦截
    const shared = spec({ bindings, blocks: [orderBlock, { ...oeeBlock, label: '设备状态' }] });
    assert.deepEqual(dropOrphanedBindings(shared, exclude), shared);
    assert.equal(reintroducesExcluded(shared, exclude), false);
    // 共享接口里的被排除字段：列、路径、计算和实参都算回添
    for (const over of [
      { columns: [{ key: 'oee' }] }, { columns: [{ key: 'oeeRate', label: '效率' }] }, { path: 'data.oee.items' },
      { derived: { agg: 'avg' as const, field: 'oee_rate' } }, { arguments: { metric: 'oee' } },
    ]) assert.equal(reintroducesExcluded(spec({ bindings, blocks: [orderBlock, { ...oeeBlock, label: '设备状态', ...over }] }), exclude), true, JSON.stringify(over));
    // 用户明确移除：删专属接口和保留表格里的列，其余不变
    const prev = spec({ metrics: ['OEE', '完工率'], bindings,
      blocks: [{ ...orderBlock, columns: [{ key: 'status' }, { key: 'oee' }] }, { ...oeeBlock, label: 'OEE' }] });
    const next = applyExplicitRemoval(prev, exclude)!;
    assert.deepEqual([next.metrics, next.bindings], [['完工率'], spec().bindings]);
    assert.deepEqual(next.blocks, [{ ...orderBlock, columns: [{ key: 'status' }] }]);
  });

  it('方案 A 整轮：说明里提到已排除项照常通过，留下的孤立接口被清掉', async () => {
    const turn = await runDesignTurn({ ...params, reg: makeRegistry(['oee_overview']), spec: spec({ metrics: ['完工率', 'OEE'] }), messages: [exclusion], invokeIntentModel: says(['exclude', 'OEE']),
      invokeModel: async req => {
        const ctx = req.messages[0].text ?? '';
        if (ctx.includes('当前规格')) return { text: JSON.stringify({ spec: spec({
          goal: '设备看板（用户已要求去掉 OEE）', bindings: [...spec().bindings, { ...oeeBinding, operationId: 'oee_overview' }] }) }), toolCalls: [] };
        assert.deepEqual(JSON.parse(ctx).excluded, ['oee']);
        return { text: JSON.stringify(verifiedTargets(ctx)), toolCalls: [] };
      } });
    assert.equal(turn.readiness.state, 'ready', JSON.stringify(turn.readiness.blockers));
    assert.deepEqual(turn.spec.bindings.map(b => b.operationId), ['wo_list']);
    assert.equal(turn.spec.decisions?.[0].target, 'oee');
  });

  it('方案 A 生成：决定写进提示，说明冲突时以决定为准；提交前再拦一次回添', async () => {
    const { formatDecisionsForPrompt } = await import('../server/desktopDesigner.ts');
    const { assertCandidateMatchesBlocks, PreviewEvidenceError } = await import('../server/desktopEvidence.ts');
    assert.match(formatDecisionsForPrompt(exclude), /以本节为准[^]*- oee/);
    assert.equal(formatDecisionsForPrompt([{ ...exclude[0], kind: 'restore' }]), '');
    const page = (script: string, body = '') => '<div data-ap-block="orders"></div>' + body + '<script>' + script + '</script>';
    const approved = spec({ decisions: exclude });
    // 说明文字可以提到，组件和字段不行
    const clean = page("sdk.renderChart(el, { title: '产量趋势', xKey: 'day' })", '<p>已按要求不含 OEE</p>');
    assert.deepEqual(excludedInPage(clean, exclude), []);
    assertCandidateMatchesBlocks(clean, { blocks: approved.blocks }, approved);
    for (const bad of [
      page("sdk.renderChart(el, { title: 'OEE 趋势' })"), page("series: [{ dataKey: 'oee', name: '效率' }]"),
      page('cell.textContent = row.oeeRate;'), page('', '<div data-apw-ref="设备 OEE"></div>'),
    ]) assert.throws(() => assertCandidateMatchesBlocks(bad, { blocks: approved.blocks }, approved),
      (e: unknown) => e instanceof PreviewEvidenceError && e.code === 'EXCLUDED_CONTENT', bad);
    // 重开或改写规格后带回排除项：生成、核验、固化共用的入口拒绝
    await assert.rejects(assertSpecReady(spec({ metrics: ['OEE'], decisions: exclude }), makeRegistry()),
      (e: unknown) => e instanceof SpecNotReadyError && e.readiness.blockers.some(b => /已排除/.test(b)));
  });

  for (const phrase of ['别放 OEE', 'OEE 这个指标先别放了', '产量这个指标别放了']) {
    it('口语排除实际移除且保留其他指标 ' + phrase, async () => {
      const target = phrase.includes('OEE') ? 'OEE' : '产量';
      const prev = spec({ metrics: [target, '日产量达成率'] });
      const turn = await runDesignTurn({ ...params, spec: prev, messages: [user(phrase)], invokeIntentModel: says(['exclude', target]),
        invokeModel: async req => {
          const ctx = req.messages[0].text ?? '';
          return { text: JSON.stringify(ctx.includes('当前规格') ? { spec: prev } : verifiedTargets(ctx)), toolCalls: [] };
        } });
      assert.deepEqual(turn.spec.metrics, ['日产量达成率']);
      assert.deepEqual(turn.spec.blocks, prev.blocks);
      assert.equal(turn.specRevision, 5);
    });
  }

  it('W2b 模型不能自行恢复，只有用户改口可解除，重复提交不升版', async () => {
    const next = (text: string, prev = spec({ metrics: ['完工率', 'OEE'] }), revision = 4, metrics = ['完工率']) =>
      runDesignTurn({ ...params, messages: [user(text)], spec: prev, specRevision: revision,
        invokeIntentModel: text === exclusion.text ? says(['exclude', 'OEE']) : text === '恢复 OEE' ? says(['restore', 'OEE']) : says(),
        invokeModel: async req => {
          const context = req.messages[0].text ?? '';
          return { text: JSON.stringify(context.includes('当前规格')
            ? { spec: { ...spec({ metrics }), decisions: [] } }
            : verifiedTargets(context)), toolCalls: [] };
        } });
    const refused = await next(exclusion.text, undefined, 4, ['OEE']);
    // 模型原样返回时由服务端删掉
    assert.deepEqual([refused.specRevision, refused.spec.metrics, refused.spec.decisions?.[0].target], [5, ['完工率'], 'oee']);
    const reopened = normalizeSpec(JSON.parse(JSON.stringify(refused.spec)), WORLDS);
    assert.equal((await next('继续', reopened, 4, ['OEE'])).readiness.state, 'blocked');
    const first = await next(exclusion.text);
    const repeated = await next(exclusion.text, first.spec, first.specRevision);
    assert.equal(repeated.specRevision, first.specRevision);
    assert.equal(repeated.spec.decisions?.length, 1);
    const rejected = await next('继续', first.spec, first.specRevision, ['OEE']);
    assert.equal(rejected.readiness.state, 'blocked');
    assert.deepEqual(rejected.spec, first.spec);
    assert.equal(rejected.specRevision, first.specRevision);
    const asked = await next('恢复 OEE', first.spec, first.specRevision, ['OEE']);
    assert.equal(asked.spec.decisions?.[0].kind, 'exclude');
    const restored = await next(formatSpecOptionSelections(asked.spec.questions, { q1: ['加回「oee」'] }), asked.spec, asked.specRevision, ['OEE']);
    assert.deepEqual(restored.spec.metrics, ['OEE']);
    assert.equal(restored.spec.decisions?.[0].kind, 'restore');
  });

  it('W2c 旧规格的模糊决定在 12 条之外且超预算时不得静默遗忘', async () => {
    let calls = 0;
    const result = await runDesignTurn({ ...params,
      messages: [user('不要再显示之前提到的' + '项'.repeat(10000)), answer,
        ...Array.from({ length: 6 }, () => [user('继续'), answer]).flat(), last],
      invokeModel: async () => { calls++; return { text: '{}', toolCalls: [] }; },
    });
    assert.equal(calls, 0);
    assert.equal(result.specRevision, 4);
    assert.equal(result.readiness.state, 'blocked');
  });
});

describe('closeJsonTail：只补漏写的结尾括号', () => {
  it('停在完整值之后才补，字符串里的括号不算', () => {
    assert.equal(closeJsonTail('{"a":["x{"]'), '{"a":["x{"]}');
    assert.equal(closeJsonTail('{"a":[{"b":"\\""}'), '{"a":[{"b":"\\""}]}');
  });
  it('内容没写完或括号错位时不补', () => {
    for (const text of ['{"a":"未写完', '{"a":1,', '{"a":', '{"a":[1}', '{"a":1}']) assert.equal(closeJsonTail(text), null, text);
  });
  it('正常结束的规格漏写结尾括号可用；被截断的不当作完整规格', async () => {
    const text = JSON.stringify({ reply: '已整理', spec: spec() }).slice(0, -1);
    for (const finishReason of ['stop', 'length']) {
      let calls = 0;
      const r = await runDesignTurn({ messages: [{ role: 'user', text: '做工单看板' }], specRevision: 1, endpoint: ENDPOINT, reg: makeRegistry(),
        invokeModel: async () => { calls += 1; return { text, toolCalls: [], finishReason }; } });
      assert.equal(r.specRevision, finishReason === 'stop' ? 2 : 1);
      if (finishReason === 'length') assert.equal(calls, 2);
    }
  });
});
