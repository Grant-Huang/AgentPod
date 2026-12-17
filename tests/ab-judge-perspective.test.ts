/**
 * 视角/提示词对照的评测：
 *  - 视角对比（mode: perspective）不判总分、不判胜负、不做换位复评，改评"各自契合度 + 跨侧事实一致性 + 遗漏"；
 *  - 提示词对照（prompt）仍按质量评测，但两侧各自的提示词都要进评测材料，换位时跟着对调；
 *  - 事实核实的硬规则在视角对比里同样生效（编造的一侧事实与证据两维封顶 2 分）。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { AbJudgeSideInput } from '../src/shared/types.ts';
import { AB_JUDGE_RUBRIC_PERSPECTIVE } from '../src/shared/judge.ts';
import { buildPerspectiveJudgeSystemPrompt, describeExperimentInput, judgeAbPair, parseJudgeOutput } from '../server/judge.ts';

const noEvidence = { dataToolCalls: 0, numbersInOutput: 0, unsupportedNumbers: [], answeredWithoutEvidence: false };
const ev = { a: noEvidence, b: noEvidence };
const side = (content: string, extra: Partial<AbJudgeSideInput> = {}): AbJudgeSideInput => ({ content, modelKey: 'local/m', ...extra });

const PERSP_JSON = JSON.stringify({
  dimensions: [
    { id: 'factuality', scoreA: 5, scoreB: 5, note: '都可信' },
    { id: 'grounding', scoreA: 4, scoreB: 4, note: '' },
    { id: 'lens_fit', scoreA: 5, scoreB: 3, note: 'B 的视角不彻底' },
    { id: 'completeness', scoreA: 4, scoreB: 4, note: '' },
    { id: 'clarity', scoreA: 4, scoreB: 4, note: '' },
  ],
  claims: [],
  crossCheck: { consistent: false, conflicts: ['交付日期：A 写 1 月 8 日，B 写 1 月 10 日'], note: '日期不一致' },
  processIssues: [{ side: 'b', issue: '漏了数据口径风险' }],
  summary: '两侧视角各有侧重',
  confidence: 'high',
  suggestedReason: '',
});

describe('视角对比的解析：不算总分、不判胜负', () => {
  it('使用视角指标；总分为 0、胜负恒为平局；解析跨侧一致性', () => {
    const r = parseJudgeOutput(PERSP_JSON, ev, 'perspective');
    assert.equal(r.mode, 'perspective');
    assert.deepEqual(r.dimensions.map((d) => d.id), AB_JUDGE_RUBRIC_PERSPECTIVE.map((d) => d.id));
    assert.equal(r.totalA, 0);
    assert.equal(r.totalB, 0);
    assert.equal(r.winner, 'tie', '两侧 lens_fit 分数不同，也不能因此判胜负');
    assert.equal(r.crossCheck?.consistent, false);
    assert.match(r.crossCheck!.conflicts[0], /交付日期/);
    assert.equal(r.dimensions.find((d) => d.id === 'lens_fit')?.scoreB, 3);
  });

  it('质量评测模式不受影响：仍算总分与胜负，没有 crossCheck', () => {
    const q = parseJudgeOutput(JSON.stringify({ dimensions: [{ id: 'factuality', scoreA: 5, scoreB: 1, note: '' }] }), ev, 'quality');
    assert.equal(q.mode, undefined);
    assert.equal(q.crossCheck, undefined);
    assert.equal(q.winner, 'a');
  });

  it('事实核实的硬规则仍生效：被判无出处的一侧，事实与证据两维封顶 2 分', () => {
    const bad = JSON.stringify({
      dimensions: [
        { id: 'factuality', scoreA: 5, scoreB: 5, note: '' },
        { id: 'grounding', scoreA: 5, scoreB: 5, note: '' },
      ],
      claims: [{ side: 'b', claim: '预算 50 万', verdict: 'unsupported', evidence: '日志里没有' }],
    });
    const r = parseJudgeOutput(bad, ev, 'perspective');
    assert.equal(r.dimensions.find((d) => d.id === 'factuality')?.scoreB, 2);
    assert.equal(r.dimensions.find((d) => d.id === 'factuality')?.scoreA, 5);
  });
});

describe('评测提示词与差异说明', () => {
  it('视角评测提示词：禁止比较胜负，要求跨侧一致性，说明复用步骤不评效率', () => {
    const p = buildPerspectiveJudgeSystemPrompt();
    assert.match(p, /不要比较"哪份更好"，不要给总分，不要宣布胜负/);
    assert.match(p, /跨侧一致性/);
    assert.match(p, /复用对照另一侧的结果/);
    for (const d of AB_JUDGE_RUBRIC_PERSPECTIVE) assert.ok(p.includes(d.id));
  });

  it('提示词对照：单一变量可归因；视角口径提示"不要比较谁更好"；整体配置对比不归因', () => {
    const quality = describeExperimentInput({ variable: 'prompt', a: '甲', b: '乙', attributable: true });
    assert.equal(quality.confounded, false);
    assert.match(quality.text, /唯一的已知差异：提示词/);
    const lens = describeExperimentInput({ variable: 'prompt', a: '售前', b: '架构', attributable: true }, { perspective: true });
    assert.equal(lens.confounded, false);
    assert.match(lens.text, /不要比较谁更好/);
    const whole = describeExperimentInput({ variable: 'whole', a: 'x', b: 'y', attributable: false, areas: ['模型', '提示词'] });
    assert.equal(whole.confounded, true);
    assert.match(whole.text, /不能把输出差异归因/);
  });
});

describe('judgeAbPair：端到端（假评测端点）', () => {
  async function judgeServer(reply: string) {
    const seen: Array<{ system: string; user: string }> = [];
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = JSON.parse(b);
        seen.push({
          system: String(body.messages.find((m: any) => m.role === 'system')?.content ?? ''),
          user: String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? ''),
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = { provider: 'local', modelId: 'judge', baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1` } as const;
    return { seen, endpoint, close: () => server.close() };
  }

  it('视角对比：只调用评测模型一次（不换位复评），两侧提示词都进材料，报告为 perspective 模式', async () => {
    const j = await judgeServer(PERSP_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint, mode: 'perspective', swapCheck: true,
        experiment: { variable: 'prompt', a: '售前视角', b: '架构视角', attributable: true },
        userPrompt: '整理纪要，按售前视角', userPromptB: '整理纪要，按架构视角',
        sideA: side('售前版'), sideB: side('架构版'), hasLoadedContext: true,
      });
      assert.equal(j.seen.length, 1, '视角对比不做换位复评');
      assert.match(j.seen[0].system, /不要比较"哪份更好"/);
      assert.match(j.seen[0].user, /【组合 A 的提示词】\n整理纪要，按售前视角/);
      assert.match(j.seen[0].user, /【组合 B 的提示词】\n整理纪要，按架构视角/);
      assert.equal(r.mode, 'perspective');
      assert.equal(r.winner, 'tie');
      assert.equal(r.positionCheck, undefined);
      assert.match(r.experiment!.text, /提示词。组合 A：售前视角；组合 B：架构视角/);
      assert.match(r.experiment!.text, /不要比较谁更好/);
    } finally {
      j.close();
    }
  });

  it('提示词对照（quality）：换位复评时提示词跟着对调', async () => {
    const quality = JSON.stringify({ dimensions: [{ id: 'factuality', scoreA: 4, scoreB: 4, note: '' }], claims: [], processIssues: [], summary: '', confidence: 'medium', suggestedReason: '' });
    const j = await judgeServer(quality);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint, swapCheck: true,
        experiment: { variable: 'prompt', a: '提示词甲', b: '提示词乙', attributable: true },
        userPrompt: '提示词甲', userPromptB: '提示词乙',
        sideA: side('甲的输出'), sideB: side('乙的输出'), hasLoadedContext: false,
      });
      assert.equal(j.seen.length, 2, '质量评测仍做换位复评');
      assert.match(j.seen[0].user, /【组合 A 的提示词】\n提示词甲[\s\S]*【组合 B 的提示词】\n提示词乙/);
      assert.match(j.seen[1].user, /【组合 A 的提示词】\n提示词乙[\s\S]*【组合 B 的提示词】\n提示词甲/, '换位后"组合 A"是原来的 B 侧，配 B 自己的提示词');
      assert.equal(r.mode, undefined);
    } finally {
      j.close();
    }
  });
});
