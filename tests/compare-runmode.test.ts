/**
 * 串行运行与"关闭工具结果共用"：
 *  - 运行顺序可注入随机源；两种顺序都会出现；非法请求体不被披露；
 *  - 关闭共用时各自真实执行，但对照标记（写入拦截靠它）仍在；
 *  - 运行方式只在评审报告里披露，不进评审提示词；
 *  - 建议规则按运行方式调整可信度说明。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import type { AbJudgeReport, RunInfo } from '../src/shared/types.ts';
import { buildRunInfo, chooseRunOrder, DEFAULT_RUN, describeRunInfo, sanitizeRunInfo } from '../src/shared/runmode.ts';
import { buildAdvice } from '../src/shared/advice.ts';
import { computeSideMetrics } from '../src/shared/metrics.ts';
import { _resetSharedResultsForTest, currentSharedRunId, sharedMemo, withSharedRun } from '../server/sharedResults.ts';
import { isWriteBlockedInCompare } from '../server/compareGuard.ts';
import { judgeAbPair } from '../server/judge.ts';

/** 结构化实验定义：本文件只测运行方式，不关心具体变量 */
const EXP = { variable: 'model', a: 'A', b: 'B', attributable: true } as const;

afterEach(() => _resetSharedResultsForTest());

describe('运行顺序', () => {
  it('随机源注入：< 0.5 先 A，否则先 B', () => {
    assert.deepEqual(chooseRunOrder(() => 0.1), ['a', 'b']);
    assert.deepEqual(chooseRunOrder(() => 0.9), ['b', 'a']);
  });
  it('真实随机下两种顺序都会出现（不是固定 A 先）', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(chooseRunOrder().join(''));
    assert.deepEqual([...seen].sort(), ['ab', 'ba']);
  });
  it('buildRunInfo：不串行没有顺序；串行记录实际顺序；共用选项原样记录', () => {
    assert.deepEqual(buildRunInfo({ serial: false, shareToolResults: true }), { mode: 'parallel', shareToolResults: true });
    assert.deepEqual(buildRunInfo({ serial: true, shareToolResults: false }, () => 0.9), { mode: 'serial', order: ['b', 'a'], shareToolResults: false });
  });
});

describe('描述与规整', () => {
  it('describeRunInfo：缺省按同时运行、共用；串行写明先后', () => {
    assert.match(describeRunInfo(undefined), /两侧同时运行；工具结果共用/);
    assert.match(describeRunInfo({ mode: 'serial', order: ['b', 'a'], shareToolResults: false }), /串行运行，先 B 后 A（顺序随机）；工具结果不共用/);
  });
  it('sanitizeRunInfo：合法的原样保留，不合法一律丢弃（宁可不披露也不编造）', () => {
    assert.deepEqual(sanitizeRunInfo({ mode: 'serial', order: ['a', 'b'], shareToolResults: true }), { mode: 'serial', order: ['a', 'b'], shareToolResults: true });
    assert.deepEqual(sanitizeRunInfo({ mode: 'parallel', shareToolResults: false, extra: 1 }), { mode: 'parallel', shareToolResults: false });
    for (const bad of [null, 'x', {}, { mode: 'serial', shareToolResults: true }, { mode: 'serial', order: ['a', 'a'], shareToolResults: true }, { mode: 'serial', order: ['a'], shareToolResults: true }, { mode: 'parallel' }, { mode: 'x', shareToolResults: true }]) {
      assert.equal(sanitizeRunInfo(bad), undefined, JSON.stringify(bad));
    }
  });
});

describe('关闭工具结果共用（服务端）', () => {
  const compute = () => {
    let n = 0;
    return { fn: async () => ++n, count: () => n };
  };
  it('默认共用：同一轮相同输入只执行一次', async () => {
    const c = compute();
    const [x, y] = await Promise.all([
      withSharedRun('r', () => sharedMemo('t', 'k', c.fn)),
      withSharedRun('r', () => sharedMemo('t', 'k', c.fn)),
    ]);
    assert.equal(c.count(), 1);
    assert.deepEqual([x.shared, y.shared].sort(), [false, true]);
  });
  it('share:false：两侧各自真实执行，且都不算复用', async () => {
    const c = compute();
    const [x, y] = await Promise.all([
      withSharedRun('r', () => sharedMemo('t', 'k', c.fn), { share: false }),
      withSharedRun('r', () => sharedMemo('t', 'k', c.fn), { share: false }),
    ]);
    assert.equal(c.count(), 2);
    assert.equal(x.shared || y.shared, false);
  });
  it('share:false 时对照标记仍在：写入拦截照常生效（不能因关闭共用而放开写入）', () => {
    withSharedRun('r', () => {
      assert.equal(currentSharedRunId(), 'r');
      assert.equal(isWriteBlockedInCompare('save_memory'), true);
      assert.equal(isWriteBlockedInCompare('run_sql'), false);
    }, { share: false });
  });
  it('share:false 不读也不写缓存：之后同一轮开启共用的调用不会误用它的结果', async () => {
    const c = compute();
    await withSharedRun('r', () => sharedMemo('t', 'k', c.fn), { share: false });
    const later = await withSharedRun('r', () => sharedMemo('t', 'k', c.fn));
    assert.equal(later.shared, false);
    assert.equal(c.count(), 2);
  });
});

describe('评审报告披露运行方式', () => {
  async function judgeServer() {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen.push(b);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '不是 JSON' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = { provider: 'local', modelId: 'judge', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` } as const;
    return { seen, endpoint, close: () => server.close() };
  }
  const side = { modelKey: 'local/x', content: '答', traces: [], sources: [] } as any;

  it('报告带上运行方式；评审提示词里没有先后顺序（避免影响评审）', async () => {
    const j = await judgeServer();
    try {
      const run: RunInfo = { mode: 'serial', order: ['b', 'a'], shareToolResults: false };
      const r = await judgeAbPair({ endpoint: j.endpoint, userPrompt: '问', experiment: EXP, sideA: side, sideB: side, hasLoadedContext: false, run });
      assert.deepEqual(r.run, run);
      assert.ok(j.seen.length >= 1);
      for (const body of j.seen) {
        assert.doesNotMatch(body, /串行|先 B 后 A|工具结果不共用|serial/);
      }
    } finally {
      j.close();
    }
  });
  it('没有传运行方式：报告里没有这一项', async () => {
    const j = await judgeServer();
    try {
      const r = await judgeAbPair({ endpoint: j.endpoint, userPrompt: '问', experiment: EXP, sideA: side, sideB: side, hasLoadedContext: false });
      assert.equal(r.run, undefined);
    } finally {
      j.close();
    }
  });
});

describe('建议规则随运行方式调整', () => {
  const clean = { dataToolCalls: 1, numbersInOutput: 0, unsupportedNumbers: [], answeredWithoutEvidence: false };
  const report = (): AbJudgeReport => ({
    totalA: 70, totalB: 70, winner: 'tie', confidence: 'high', summary: '', dimensions: [], claims: [], processIssues: [],
    suggestedReason: '', evidenceCheck: { a: clean, b: clean }, judgeModel: 'x / y',
  });
  const m = (over: Record<string, unknown> = {}) => ({
    ...computeSideMetrics({ id: 'm', role: 'assistant', content: 'x', createdAt: '' }, 1000),
    ...over,
  });
  const warn = (run: RunInfo | undefined, a: any, b: any) =>
    buildAdvice({ variable: 'model', report: report(), a: {}, b: {}, metrics: { a: m(a), b: m(b) }, run }).warnings;

  it('同时运行且耗时差距明显：提醒耗时会互相影响、建议用串行重测', () => {
    assert.ok(warn(DEFAULT_RUN, { durationMs: 1000 }, { durationMs: 3000 }).some((w) => /同时运行.*串行运行/.test(w)));
    assert.ok(warn(undefined, { durationMs: 1000 }, { durationMs: 3000 }).some((w) => /同时运行/.test(w)), '旧实验按同时运行处理');
  });
  it('同时运行但耗时接近：不多说一句', () => {
    assert.equal(warn(DEFAULT_RUN, { durationMs: 1000 }, { durationMs: 1100 }).some((w) => /同时运行/.test(w)), false);
  });
  it('串行运行：没有"同时运行"提醒', () => {
    const run: RunInfo = { mode: 'serial', order: ['a', 'b'], shareToolResults: true };
    assert.equal(warn(run, { durationMs: 1000 }, { durationMs: 3000 }).some((w) => /同时运行/.test(w)), false);
  });
  it('串行且共用：后跑一侧复用了步骤 → 点名那一侧，并只说一次', () => {
    const run: RunInfo = { mode: 'serial', order: ['a', 'b'], shareToolResults: true };
    const w = warn(run, { durationMs: 1000 }, { durationMs: 1000, sharedSteps: 2 });
    assert.ok(w.some((x) => /后跑的 B 侧复用了先跑一侧的 2 个步骤/.test(x)));
    assert.equal(w.filter((x) => /复用/.test(x)).length, 1, '不重复提示');
    const w2 = warn({ ...run, order: ['b', 'a'] }, { durationMs: 1000, sharedSteps: 3 }, { durationMs: 1000 });
    assert.ok(w2.some((x) => /后跑的 A 侧复用了先跑一侧的 3 个步骤/.test(x)), '顺序反过来点名 A');
  });
  it('关闭共用：提示两侧内容可能不同、差异不一定只来自所选变量', () => {
    const run: RunInfo = { mode: 'serial', order: ['a', 'b'], shareToolResults: false };
    assert.ok(warn(run, { durationMs: 1000 }, { durationMs: 1000 }).some((w) => /关闭了工具结果共用/.test(w)));
    assert.equal(warn(DEFAULT_RUN, { durationMs: 1000 }, { durationMs: 1000 }).some((w) => /关闭了工具结果共用/.test(w)), false);
  });
});
