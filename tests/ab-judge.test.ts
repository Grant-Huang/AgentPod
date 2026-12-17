/**
 * A/B 评测模型：机检、提示词匿名性、解析与重算、同模型判定、端到端（假评测端点）。
 * 回归场景来自真实 A/B：9B 小模型在载入 7 张表的会话里没有任何取数调用，
 * 却输出了一整份带具体数字的"分析"——评测必须把它判为无证据作答，而不是被流畅的文字说服。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { AB_JUDGE_RUBRIC, isSameModelEndpoint } from '../src/shared/judge.ts';
import type { AbJudgeSideInput } from '../src/shared/types.ts';
import {
  buildJudgeSystemPrompt,
  extractJsonObject,
  extractNumbers,
  judgeAbPair,
  numberAppearsIn,
  parseJudgeOutput,
  renderSideBlock,
  runEvidenceCheck,
  weightedTotal,
} from '../server/judge.ts';

const PROMPT = '分析制枢的使用模式和部门差异';

/** 编造方：没有任何过程日志，却给出一堆数字 */
const fabricated: AbJudgeSideInput = {
  modelName: 'secret-9b-model',
  content: '设备部活跃用户占 35.3%，共 35 人，人均 1.8 次；质量部 5 人零使用。',
  traces: [{ id: 'r1', kind: 'route', label: 'Direct 直接回答' }],
};
/** 取数方：先 run_sql 再作答，数字能在日志里找到 */
const grounded: AbJudgeSideInput = {
  modelName: 'secret-27b-model',
  content: '设备部共 35 人活跃，占 35.3%。',
  traces: [
    { id: 's1', kind: 'sql', label: 'run_sql', sql: 'SELECT dept, COUNT(*) FROM usage GROUP BY dept', ok: true, rowCount: 6, detail: '设备部 35 人 占比 35.3%' },
  ],
};

describe('机检', () => {
  it('提取具体数字：跳过年份与个位序号，百分号归一', () => {
    assert.deepEqual(extractNumbers('2026 年 1. 共 1,200 人，占 35.3%，第 3 名，约 7%'), ['1200', '35.3', '7']);
  });

  it('无取数却报数字 → answeredWithoutEvidence；有取数且数字有出处 → 不触发', () => {
    const a = runEvidenceCheck(fabricated, PROMPT, true);
    assert.equal(a.dataToolCalls, 0);
    assert.equal(a.answeredWithoutEvidence, true);
    assert.ok(a.unsupportedNumbers.includes('35.3'));

    const b = runEvidenceCheck(grounded, PROMPT, true);
    assert.equal(b.dataToolCalls, 1);
    assert.equal(b.answeredWithoutEvidence, false);
    assert.deepEqual(b.unsupportedNumbers, []);
  });

  it('未载入数据时，不因"没取数"判无证据作答', () => {
    assert.equal(runEvidenceCheck(fabricated, PROMPT, false).answeredWithoutEvidence, false);
  });
});

describe('评测提示词', () => {
  it('材料匿名：不含模型名；含核实流程与全部指标', () => {
    const check = runEvidenceCheck(fabricated, PROMPT, true);
    const block = renderSideBlock('组合 A', fabricated, check);
    assert.doesNotMatch(block, /secret-9b-model/);
    assert.match(block, /没有任何取数调用就给出了具体数字/);
    const sys = buildJudgeSystemPrompt();
    for (const d of AB_JUDGE_RUBRIC) assert.ok(sys.includes(d.id), `缺少指标 ${d.id}`);
    assert.match(sys, /unsupported/);
    assert.match(sys, /不因输出更长/);
  });

  it('指标权重合计 100', () => {
    assert.equal(AB_JUDGE_RUBRIC.reduce((n, d) => n + d.weight, 0), 100);
  });

  it('事实与数据可信度权重最高；事实 + 证据两维合计不低于 60', () => {
    const w = Object.fromEntries(AB_JUDGE_RUBRIC.map((d) => [d.id, d.weight]));
    assert.equal(w.factuality, 35);
    assert.ok(w.factuality > Math.max(...AB_JUDGE_RUBRIC.filter((d) => d.id !== 'factuality').map((d) => d.weight)));
    assert.ok(w.factuality + w.grounding >= 60);
  });

  it('数字出处按“完整数字”匹配：编造的 25 不会被 2025 / 125 / 25.5 / 1.25 蒙混过关', () => {
    assert.equal(numberAppearsIn('统计截至 2025 年', '25'), false);
    assert.equal(numberAppearsIn('共 125 人', '25'), false);
    assert.equal(numberAppearsIn('占比 25.5%', '25'), false);
    assert.equal(numberAppearsIn('版本 1.25', '25'), false);
    assert.equal(numberAppearsIn('共 25 人', '25'), true);
    assert.equal(numberAppearsIn('占比 25%，其余', '25'), true);
    assert.equal(numberAppearsIn('占比 35.3%', '35.3'), true);
    assert.equal(numberAppearsIn('合计 135.3', '35.3'), false);
    assert.equal(numberAppearsIn('句末是 25.', '25'), true);
  });

  it('机检：证据里只有 2025 时，输出里编造的 25 人会被列为无出处', () => {
    const side: AbJudgeSideInput = {
      content: '设备部共 25 人，人均 18 次。',
      traces: [{ id: 's1', kind: 'sql', label: '查询', sql: "SELECT * FROM t WHERE year=2025", rowCount: 3 }],
    };
    const r = runEvidenceCheck(side, '分析使用情况', true);
    assert.ok(r.unsupportedNumbers.includes('25'));
    assert.ok(r.unsupportedNumbers.includes('18'));
  });
});

describe('解析与重算', () => {
  const ev = { a: runEvidenceCheck(fabricated, PROMPT, true), b: runEvidenceCheck(grounded, PROMPT, true) };
  const dims = (a: number, b: number) =>
    AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: a, scoreB: b, note: 'n' }));

  it('容错：代码块包裹、前后带话也能取出 JSON', () => {
    assert.deepEqual(extractJsonObject('好的：\n```json\n{"a":1}\n```\n以上'), { a: 1 });
    assert.equal(extractJsonObject('没有 json'), null);
  });

  it('总分由服务端按权重重算，不采信模型自报；机检触发时事实/证据两维封顶 2 分', () => {
    // 评测模型被流畅幻觉说服：给 A 全 5 分，并自报 winner/total 都偏向 A
    // B：事实维度 4 分，其余维度都是 2 分（用来验证"对照方的事实分不受封顶影响"）
    const dimsMixed = AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: 5, scoreB: d.id === 'factuality' ? 4 : 2, note: 'n' }));
    const text = JSON.stringify({ dimensions: dimsMixed, winner: 'a', totalA: 100, claims: [], summary: 's', confidence: 'high' });
    const r = parseJudgeOutput(text, ev);
    const fact = r.dimensions.find((d) => d.id === 'factuality')!;
    const grd = r.dimensions.find((d) => d.id === 'grounding')!;
    assert.equal(fact.scoreA, 2);
    assert.equal(grd.scoreA, 2);
    assert.equal(fact.scoreB, 4); // 对照方不受封顶影响
    // A：完整度/契合/可读/效率四维满分（15+10+8+7=40）+ 事实封顶 35×2/5=14 + 证据封顶 25×2/5=10 → 64
    // B：事实 35×4/5=28 + 其余五维（25+15+10+8+7=65）各 2/5=26 → 54
    assert.equal(r.totalA, 64);
    assert.equal(r.totalB, 54);
    // 总分 A 更高，但 A 是"无证据作答"而 B 不是：硬规则不判 A 胜，降为平局并写明原因
    assert.equal(r.winner, 'tie');
    assert.ok(r.processIssues.some((p) => p.side === 'a' && /不判其胜出/.test(p.issue)));
  });

  it('被核实为 unsupported 的断言同样触发封顶（即使机检没发现）', () => {
    const clean = { a: runEvidenceCheck(grounded, PROMPT, true), b: runEvidenceCheck(grounded, PROMPT, true) };
    const text = JSON.stringify({
      dimensions: dims(5, 5),
      claims: [{ side: 'a', claim: '质量部 5 人零使用', verdict: 'unsupported', evidence: '日志无对应查询' }],
    });
    const r = parseJudgeOutput(text, clean);
    assert.equal(r.dimensions.find((d) => d.id === 'factuality')!.scoreA, 2);
    assert.equal(r.dimensions.find((d) => d.id === 'factuality')!.scoreB, 5);
    assert.equal(r.claims[0].verdict, 'unsupported');
  });

  it('差距小于 5 分判平局；分数非法被钳制；缺失维度不被当成 0 分', () => {
    const clean = { a: runEvidenceCheck(grounded, PROMPT, true), b: runEvidenceCheck(grounded, PROMPT, true) };
    const near = parseJudgeOutput(JSON.stringify({ dimensions: dims(4, 4) }), clean);
    assert.equal(near.winner, 'tie');

    const partial = AB_JUDGE_RUBRIC.slice(0, 2).map((d) => ({ id: d.id, scoreA: 9, scoreB: 0 }));
    const r = parseJudgeOutput(JSON.stringify({ dimensions: partial }), clean);
    assert.equal(r.dimensions[0].scoreA, 5);
    assert.equal(r.dimensions[0].scoreB, 1);
    assert.equal(r.dimensions[4].scoreA, null);
    assert.equal(weightedTotal(r.dimensions, 'a'), 100);
  });

  it('评测模型输出无法解析 → degraded，只保留机检，不编造打分', () => {
    const r = parseJudgeOutput('抱歉我无法评测', ev);
    assert.equal(r.degraded, true);
    assert.equal(r.winner, 'tie');
    assert.equal(r.confidence, 'low');
    assert.equal(r.evidenceCheck.a.answeredWithoutEvidence, true);
  });
});

describe('同模型判定', () => {
  it('provider 与 modelId 相同即同模型（忽略大小写）；custom 还需 baseUrl 相同', () => {
    assert.equal(isSameModelEndpoint({ provider: 'groq', modelId: 'Qwen/Qwen3.8-27B' }, { provider: 'groq', modelId: 'qwen/qwen3.8-27b' }), true);
    assert.equal(isSameModelEndpoint({ provider: 'groq', modelId: 'x' }, { provider: 'gemini', modelId: 'x' }), false);
    assert.equal(isSameModelEndpoint({ provider: 'custom', modelId: 'x', baseUrl: 'http://a/v1/' }, { provider: 'custom', modelId: 'x', baseUrl: 'http://a/v1' }), true);
    assert.equal(isSameModelEndpoint({ provider: 'custom', modelId: 'x', baseUrl: 'http://a' }, { provider: 'custom', modelId: 'x', baseUrl: 'http://b' }), false);
  });
});

describe('端到端（假评测端点）', () => {
  it('judgeAbPair：请求体匿名、走 JSON 模式；报告含机检与逐条核实，最终判 B 胜', async () => {
    let seen: any = null;
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        seen = JSON.parse(b);
        const out = {
          dimensions: AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: 4, scoreB: 4, note: '无差异' })),
          claims: [{ side: 'a', claim: '设备部占 35.3%', verdict: 'unsupported', evidence: 'A 没有任何 run_sql' }],
          processIssues: [{ side: 'a', issue: '未查询即作答' }],
          summary: 'B 先取数再作答，A 的数字无出处。',
          confidence: 'high',
          suggestedReason: '数据有出处，没有编造',
        };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 900, completion_tokens: 300, total_tokens: 1200 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as any).port}/v1`;
      const report = await judgeAbPair({
        endpoint: { provider: 'local', modelId: 'judge-m', baseUrl: url },
        userPrompt: PROMPT,
        experiment: { variable: 'model', a: 'A', b: 'B', attributable: true },
        sideA: fabricated,
        sideB: grounded,
        hasLoadedContext: true,
        swapCheck: false, // 本用例只关注单次评测；换位复评见 ab-judge-swap.test.ts
      });
      const sent = JSON.stringify(seen);
      assert.doesNotMatch(sent, /secret-9b-model|secret-27b-model/);
      assert.match(seen.messages[0].content, /严格只输出一个 JSON 对象/); // 系统提示要求纯 JSON
      assert.equal(report.winner, 'b');
      assert.equal(report.evidenceCheck.a.answeredWithoutEvidence, true);
      assert.equal(report.claims[0].verdict, 'unsupported');
      assert.equal(report.judgeModel, 'local / judge-m');
      assert.equal(report.usage?.totalTokens, 1200);
      assert.equal(report.degraded, false);
    } finally {
      server.close();
    }
  });
});
