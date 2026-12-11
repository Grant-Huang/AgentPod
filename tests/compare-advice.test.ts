/**
 * 评测之后的建议规则（确定性）：结论档位、成本对比、降级条件、下一步。
 * 原则：证据不足宁可不给倾向；永远带样本量声明；不自动应用任何设置。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AbJudgeReport } from '../src/shared/types.ts';
import { buildAdvice, COST_GAP_PCT, SAMPLE_NOTE } from '../src/shared/advice.ts';

const clean = { dataToolCalls: 1, numbersInOutput: 0, unsupportedNumbers: [], answeredWithoutEvidence: false };
const report = (over: Partial<AbJudgeReport> = {}): AbJudgeReport => ({
  totalA: 60,
  totalB: 80,
  winner: 'b',
  confidence: 'high',
  summary: '',
  dimensions: [],
  claims: [],
  processIssues: [],
  suggestedReason: '',
  evidenceCheck: { a: clean, b: clean },
  judgeModel: 'x / y',
  ...over,
});
const use = (tokens: number, durationMs = 1000) => ({ usage: { promptTokens: 0, completionTokens: 0, totalTokens: tokens }, durationMs });
const kinds = (a: ReturnType<typeof buildAdvice>) => a.nextSteps.map((n) => n.kind);

describe('结论档位', () => {
  it('证据充分且 B 胜出 → prefer_b，并总是带样本量声明与"换题复验"', () => {
    const a = buildAdvice({ variable: 'model', report: report(), a: use(1000), b: use(1000) });
    assert.equal(a.verdict, 'prefer_b');
    assert.match(a.headline, /倾向 B/);
    assert.equal(a.sampleNote, SAMPLE_NOTE);
    assert.ok(kinds(a).includes('rerun_other_question'));
  });

  it('平局 → tie；若一侧明显更省，要提示并建议确认成本差距', () => {
    const a = buildAdvice({ variable: 'model', report: report({ winner: 'tie' }), a: use(1000), b: use(500) });
    assert.equal(a.verdict, 'tie');
    assert.equal(a.cost.cheaperSide, 'b');
    assert.match(a.headline, /B 侧更省/);
    assert.ok(kinds(a).includes('confirm_cost_gap'));
  });

  it('质量上 A 更好但 B 更省 → 提醒权衡', () => {
    const a = buildAdvice({ variable: 'model', report: report({ winner: 'a' }), a: use(1000), b: use(400) });
    assert.equal(a.verdict, 'prefer_a');
    assert.ok(a.reasons.some((r) => /需要你权衡/.test(r)));
  });

  it('评测输出无法解析 / 一侧出错 / 低置信度 / 换位复评冲突 → 一律证据不足', () => {
    const cases: Array<Parameters<typeof buildAdvice>[0]> = [
      { variable: 'model', report: report({ degraded: true }), a: use(1), b: use(1) },
      { variable: 'model', report: report(), a: use(1), b: { error: '429' } },
      { variable: 'model', report: report({ confidence: 'low' }), a: use(1), b: use(1) },
      {
        variable: 'model',
        report: report({ positionCheck: { performed: true, consistency: 'conflict', note: '' } }),
        a: use(1),
        b: use(1),
      },
    ];
    for (const c of cases) {
      const a = buildAdvice(c);
      assert.equal(a.verdict, 'insufficient');
      assert.ok(a.warnings.length > 0);
      assert.equal(a.sampleNote, SAMPLE_NOTE, '降级时也带样本量声明');
    }
  });

  it('胜出的一侧是无证据作答 → 不采信，降为证据不足', () => {
    const a = buildAdvice({
      variable: 'model',
      report: report({ evidenceCheck: { a: clean, b: { ...clean, answeredWithoutEvidence: true } } }),
      a: use(1),
      b: use(1),
    });
    assert.equal(a.verdict, 'insufficient');
    assert.ok(a.warnings.some((w) => /B 侧.*没有取数/.test(w)));
  });
});

describe('成本、警告与下一步', () => {
  it('Token 差距刚好达到阈值才算明显；低于阈值不判更省', () => {
    const at = buildAdvice({ variable: 'model', report: report(), a: use(1000), b: use(1000 * (1 - COST_GAP_PCT / 100)) });
    assert.equal(at.cost.cheaperSide, 'b');
    assert.equal(at.cost.tokenDeltaPct, -COST_GAP_PCT);
    const below = buildAdvice({ variable: 'model', report: report(), a: use(1000), b: use(850) });
    assert.equal(below.cost.cheaperSide, null);
  });

  it('缺用量数据时成本项为 null，不报错也不编造', () => {
    const a = buildAdvice({ variable: 'model', report: report(), a: {}, b: use(500) });
    assert.equal(a.cost.tokenDeltaPct, null);
    assert.equal(a.cost.cheaperSide, null);
  });

  it('整体配置对比：带不可归因警告，并建议拆成单变量', () => {
    const a = buildAdvice({ variable: 'whole', report: report(), a: use(1), b: use(1) });
    assert.ok(a.warnings.some((w) => /无法归因/.test(w)));
    assert.ok(kinds(a).includes('split_whole_config'));
  });

  it('思考强度对比：说明耗时与 Token 差异是预期后果', () => {
    const a = buildAdvice({ variable: 'thinking', report: report(), a: use(1000), b: use(1000) });
    assert.ok(a.reasons.some((r) => /预期后果/.test(r)));
  });

  it('被标为无出处/相悖的断言 → 建议逐条核对', () => {
    const a = buildAdvice({
      variable: 'model',
      report: report({ claims: [{ side: 'b', claim: '销量 12%', verdict: 'unsupported', evidence: '' }] }),
      a: use(1),
      b: use(1),
    });
    assert.ok(kinds(a).includes('verify_flagged_claims'));
  });

  it('视角口径：永远是 perspective，不给倾向；有事实冲突则建议先对齐', () => {
    const a = buildAdvice({
      variable: 'prompt',
      report: report({ mode: 'perspective', winner: 'tie', crossCheck: { consistent: false, conflicts: ['日期不一致'], note: '' } }),
      a: use(1),
      b: use(1),
    });
    assert.equal(a.verdict, 'perspective');
    assert.ok(kinds(a).includes('reconcile_conflicts'));
    assert.ok(!kinds(a).includes('rerun_other_question'));
    const ok = buildAdvice({
      variable: 'prompt',
      report: report({ mode: 'perspective', crossCheck: { consistent: true, conflicts: [], note: '' } }),
      a: use(1),
      b: use(1),
    });
    assert.match(ok.headline, /事实一致/);
  });
});
