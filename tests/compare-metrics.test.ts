/**
 * 对照的实测值量化：从消息的真实记录算出耗时/Token/调用次数/失败次数，并逐项对比。
 * 只用实测数据，缺数据就是 undefined，不编造；差距不明显不标"更省"；复用步骤要提示可比性。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AbJudgeReport, ChatMessage, ChatTraceItem } from '../src/shared/types.ts';
import { blockedWritesOf, compareMetrics, computeSideMetrics } from '../src/shared/metrics.ts';
import { buildAdvice } from '../src/shared/advice.ts';

const tr = (kind: ChatTraceItem['kind'], extra: Partial<ChatTraceItem> = {}): ChatTraceItem => ({
  id: `${kind}_${Math.random()}`,
  kind,
  label: kind,
  status: 'done',
  ok: true,
  ...extra,
});
const msg = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm',
  role: 'assistant',
  content: '回答正文',
  createdAt: '',
  ...over,
});

describe('computeSideMetrics', () => {
  it('统计调用次数、失败次数、用量、复用步骤；缺数据不编造', () => {
    const m = computeSideMetrics(
      msg({
        firstOutputMs: 420,
        executionPath: ['direct', 'pi'],
        routingDegraded: 'Pi 未安装',
        artifacts: [{ artifactId: 'a1' } as never],
        usage: { promptTokens: 700, completionTokens: 300, totalTokens: 1000 },
        escalated: true,
        sources: [{ index: 1, title: 't', url: 'u' } as never],
        traces: [
          tr('route', { tokens: 400 }),
          tr('model', { tokens: 500 }),
          tr('sql'),
          tr('sql', { ok: false, status: 'error' }),
          tr('search', { detail: '复用对照另一侧的检索结果（耗时/用量不计入本侧）' }),
          tr('skill'),
        ],
      }),
      3200
    );
    assert.equal(m.durationMs, 3200);
    assert.equal(m.firstOutputMs, 420);
    assert.equal(m.executionPath, 'direct → pi');
    assert.equal(m.routingDegraded, 'Pi 未安装');
    assert.equal(m.artifactsCount, 1);
    assert.equal(m.toolSteps, 4);
    assert.equal(m.totalTokens, 1000);
    assert.equal(m.modelCalls, 2, '路由（有 Token）与生成各算一次');
    assert.equal(m.sqlCalls, 2);
    assert.equal(m.sqlErrors, 1);
    assert.equal(m.searchCalls, 1);
    assert.equal(m.sharedSteps, 1);
    assert.equal(m.steps, 6);
    assert.equal(m.escalated, true);
    assert.equal(m.outputChars, 4);
    assert.equal(m.sourcesCount, 1);
  });

  it('没有用量与日志时：用量项为 undefined，计数为 0', () => {
    const m = computeSideMetrics(msg({ content: '' }));
    assert.equal(m.totalTokens, undefined);
    assert.equal(m.durationMs, undefined);
    assert.equal(m.modelCalls, 0);
    assert.equal(m.steps, 0);
  });

  it('规则路由（路由步骤无 Token）不算模型调用；DAG 节点与检索后摘要等有 Token 记录的步骤算', () => {
    assert.equal(computeSideMetrics(msg({ traces: [tr('route')] })).modelCalls, 0);
    assert.equal(computeSideMetrics(msg({ traces: [tr('dag', { tokens: 800 }), tr('search', { tokens: 2900 }), tr('sql')] })).modelCalls, 2);
  });
});

describe('compareMetrics', () => {
  const side = (over: Partial<ReturnType<typeof computeSideMetrics>> = {}) => ({ ...computeSideMetrics(msg()), ...over });
  const get = (rows: ReturnType<typeof compareMetrics>, id: string) => rows.find((r) => r.id === id)!;

  it('差距达到阈值才标更省的一侧，并给出 B 相对 A 的百分比', () => {
    const rows = compareMetrics(side({ totalTokens: 1000, durationMs: 1000 }), side({ totalTokens: 700, durationMs: 1100 }));
    assert.equal(get(rows, 'totalTokens').better, 'b');
    assert.equal(get(rows, 'totalTokens').deltaPct, -30);
    assert.equal(get(rows, 'duration').better, null, '+10% 未达阈值');
    assert.equal(get(rows, 'duration').deltaPct, 10);
  });

  it('基数为 0 的计数：绝对差 ≥ 1 才算明显；百分比为 null', () => {
    const rows = compareMetrics(side({ sqlErrors: 0 }), side({ sqlErrors: 2 }));
    assert.equal(get(rows, 'sqlErrors').better, 'a');
    assert.equal(get(rows, 'sqlErrors').deltaPct, null);
  });

  it('中性指标（输出字数、来源数、SQL 次数）永远不标更省', () => {
    const rows = compareMetrics(side({ outputChars: 100, sourcesCount: 1, sqlCalls: 1 }), side({ outputChars: 900, sourcesCount: 9, sqlCalls: 9 }));
    for (const id of ['outputChars', 'sourcesCount', 'sqlCalls']) assert.equal(get(rows, id).better, null);
  });

  it('缺数据的一侧：不比较、不报错', () => {
    const rows = compareMetrics(side({ totalTokens: undefined }), side({ totalTokens: 500 }));
    assert.equal(get(rows, 'totalTokens').better, null);
    assert.equal(get(rows, 'totalTokens').deltaPct, null);
  });

  it('存在复用步骤时，耗时与 Token 行带可比性提醒', () => {
    const rows = compareMetrics(side({ sharedSteps: 1 }), side());
    assert.match(get(rows, 'duration').note ?? '', /复用/);
    assert.match(get(rows, 'totalTokens').note ?? '', /复用/);
    assert.equal(get(compareMetrics(side(), side()), 'duration').note, undefined);
  });
});

describe('buildAdvice 使用实测值', () => {
  const clean = { dataToolCalls: 1, numbersInOutput: 0, unsupportedNumbers: [], answeredWithoutEvidence: false };
  const report = (): AbJudgeReport => ({
    totalA: 70, totalB: 70, winner: 'tie', confidence: 'high', summary: '', dimensions: [], claims: [], processIssues: [],
    suggestedReason: '', evidenceCheck: { a: clean, b: clean }, judgeModel: 'x / y',
  });
  const m = (over = {}) => computeSideMetrics(msg(), 1000) && { ...computeSideMetrics(msg(), 1000), ...over };

  it('复用步骤 → 警告成本偏乐观；失败重试与升级 → 成本解读；步骤数被填入', () => {
    const adv = buildAdvice({
      variable: 'model',
      report: report(),
      a: {},
      b: {},
      metrics: { a: m({ sharedSteps: 1, steps: 4 }), b: m({ sqlErrors: 2, escalated: true, steps: 9 }) },
    });
    assert.ok(adv.warnings.some((w) => /复用了对照另一侧/.test(w)));
    assert.ok(adv.reasons.some((r) => /B 侧有 2 次工具调用失败/.test(r)));
    assert.ok(adv.reasons.some((r) => /B 侧触发了升级重推理/.test(r)));
    assert.equal(adv.cost.stepsA, 4);
    assert.equal(adv.cost.stepsB, 9);
  });

  it('不传实测值时行为不变', () => {
    const adv = buildAdvice({ variable: 'model', report: report(), a: {}, b: {} });
    assert.equal(adv.warnings.length, 0);
  });
});

describe('对照实验中被拦截的写入', () => {
  const blocked: ChatTraceItem = { id: 'b1', kind: 'memory', label: '对照实验已拦截：保存记忆「k」', status: 'done', ok: true, blockedWrite: '保存记忆「k」' };

  it('blockedWritesOf 只收集被拦截的动作，没有时为空', () => {
    assert.deepEqual(blockedWritesOf(msg({ traces: [blocked, { id: 'x', kind: 'sql', label: 'q', status: 'done', ok: true }] })), ['保存记忆「k」']);
    assert.deepEqual(blockedWritesOf(msg({ traces: [] })), []);
    assert.deepEqual(blockedWritesOf(undefined), []);
  });

  it('被拦截的未知工具即使归到 sql 类，也不计入 SQL 调用与失败', () => {
    const t: ChatTraceItem = { id: 'b2', kind: 'sql', label: '对照实验已拦截：执行 x', status: 'done', ok: true, blockedWrite: '执行 x' };
    const m = computeSideMetrics(msg({ traces: [t] }), 100);
    assert.equal(m.sqlCalls, 0);
    assert.equal(m.sqlErrors, 0);
  });
});
