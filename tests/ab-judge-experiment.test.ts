/**
 * 评测接收"结构化实验定义"：
 *  - 对照说明直接来自实验定义（含反推不出来的思考强度），不再从两侧输入猜；
 *  - 不披露模型型号；整体配置对比判为不可归因；
 *  - 换位复评时两侧取值跟着对调；
 *  - 显式 mode 优先；未传实验定义时沿用旧行为；请求体里的实验定义会被规整。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { AbJudgeSideInput, JudgeExperimentInput } from '../src/shared/types.ts';
import { AB_JUDGE_RUBRIC } from '../src/shared/judge.ts';
import { describeExperimentInput, judgeAbPair, sanitizeJudgeExperiment, swapExperimentInput } from '../server/judge.ts';

const side = (content: string, extra: Partial<AbJudgeSideInput> = {}): AbJudgeSideInput => ({ content, modelKey: 'local/m', ...extra });

const QUALITY_JSON = JSON.stringify({
  dimensions: AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: 4, scoreB: 4, note: '' })),
  claims: [],
  processIssues: [],
  summary: 's',
  confidence: 'high',
  suggestedReason: '',
});
const PERSP_JSON = JSON.stringify({
  dimensions: [
    { id: 'factuality', scoreA: 5, scoreB: 5, note: '' },
    { id: 'grounding', scoreA: 4, scoreB: 4, note: '' },
    { id: 'lens_fit', scoreA: 5, scoreB: 3, note: '' },
    { id: 'completeness', scoreA: 4, scoreB: 4, note: '' },
    { id: 'clarity', scoreA: 4, scoreB: 4, note: '' },
  ],
  claims: [],
  crossCheck: { consistent: true, conflicts: [], note: '' },
  processIssues: [],
  summary: 's',
  confidence: 'high',
  suggestedReason: '',
});

/** 假评测端点：记录每次请求的 system / user 文本 */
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

const thinkingExp: JudgeExperimentInput = { variable: 'thinking', a: '轻量 low · 重推理 high', b: '轻量 default · 重推理 default', attributable: true };

describe('describeExperimentInput：对照说明直接来自实验定义', () => {
  it('思考强度：说明耗时差异是预期后果，且不归因混杂', () => {
    const r = describeExperimentInput(thinkingExp);
    assert.equal(r.confounded, false);
    assert.match(r.text, /唯一的已知差异：思考强度/);
    assert.match(r.text, /组合 A：轻量 low/);
    assert.match(r.text, /预期后果/);
  });

  it('整体配置：confounded，只描述现象不归因，并带出差异所在方面', () => {
    const r = describeExperimentInput({ variable: 'whole', a: '整体配置', b: '整体配置', attributable: false, areas: ['模型', 'DAG'] });
    assert.equal(r.confounded, true);
    assert.match(r.text, /不能把输出差异归因/);
    assert.match(r.text, /模型、DAG/);
  });

  it('A/B 对调后两侧取值互换', () => {
    const s = swapExperimentInput(thinkingExp);
    assert.equal(s.a, thinkingExp.b);
    assert.equal(s.b, thinkingExp.a);
  });
});

describe('judgeAbPair 使用结构化实验定义', () => {
  it('材料里的对照说明来自实验定义；模型型号不外泄；报告的 experiment 与之一致', async () => {
    const j = await judgeServer(QUALITY_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint,
        userPrompt: '分析销量',
        experiment: thinkingExp,
        swapCheck: false,
        // 两侧输入里故意带不同的 modelKey：旧的反推逻辑会据此判"模型不同"，实验定义下不应出现
        sideA: side('A 输出', { modelKey: 'local/model-A' }),
        sideB: side('B 输出', { modelKey: 'local/model-B' }),
        hasLoadedContext: false,
      });
      assert.match(j.seen[0].user, /唯一的已知差异：思考强度/);
      assert.doesNotMatch(j.seen[0].user, /使用的模型不同/);
      assert.doesNotMatch(j.seen[0].user, /model-A|model-B/);
      assert.match(r.experiment!.text, /思考强度/);
      assert.equal(r.experiment!.confounded, false);
    } finally {
      j.close();
    }
  });

  it('换位复评：第二次材料里两侧取值对调，报告仍按原始顺序描述', async () => {
    const j = await judgeServer(QUALITY_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint,
        userPrompt: '分析销量',
        experiment: thinkingExp,
        swapCheck: true,
        sideA: side('A 输出'),
        sideB: side('B 输出'),
        hasLoadedContext: false,
      });
      assert.equal(j.seen.length, 2);
      assert.match(j.seen[0].user, /组合 A：轻量 low · 重推理 high；组合 B：轻量 default/);
      assert.match(j.seen[1].user, /组合 A：轻量 default · 重推理 default；组合 B：轻量 low/);
      assert.match(r.experiment!.text, /组合 A：轻量 low/);
    } finally {
      j.close();
    }
  });

  it('整体配置：报告标 confounded', async () => {
    const j = await judgeServer(QUALITY_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint,
        userPrompt: 'q',
        experiment: { variable: 'whole', a: '整体配置', b: '整体配置', attributable: false, areas: ['模型'] },
        swapCheck: false,
        sideA: side('a'),
        sideB: side('b'),
        hasLoadedContext: false,
      });
      assert.equal(r.experiment!.confounded, true);
    } finally {
      j.close();
    }
  });

  it('显式 mode 优先：prompt 变量 + perspective 口径 → 视角报告，且不做换位复评', async () => {
    const j = await judgeServer(PERSP_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint,
        userPrompt: '纪要',
        userPromptB: '纪要，按架构视角',
        variable: 'prompt',
        mode: 'perspective',
        experiment: { variable: 'prompt', a: '无追加', b: '追加「按架构视角」', attributable: true },
        swapCheck: true,
        sideA: side('a'),
        sideB: side('b'),
        hasLoadedContext: false,
      });
      assert.equal(r.mode, 'perspective');
      assert.equal(j.seen.length, 1);
      assert.match(j.seen[0].user, /不要比较谁更好/);
    } finally {
      j.close();
    }
  });

  it('不传实验定义时沿用旧行为（从两侧输入反推）', async () => {
    const j = await judgeServer(QUALITY_JSON);
    try {
      const r = await judgeAbPair({
        endpoint: j.endpoint,
        userPrompt: 'q',
        swapCheck: false,
        sideA: side('a', { modelKey: 'local/x' }),
        sideB: side('b', { modelKey: 'local/y' }),
        hasLoadedContext: false,
      });
      assert.match(r.experiment!.text, /使用的模型不同/);
    } finally {
      j.close();
    }
  });
});

describe('sanitizeJudgeExperiment：请求体里的实验定义不被信任', () => {
  it('未知变量 / 非对象 → undefined（退回旧行为）', () => {
    assert.equal(sanitizeJudgeExperiment(null), undefined);
    assert.equal(sanitizeJudgeExperiment('x'), undefined);
    assert.equal(sanitizeJudgeExperiment({ variable: 'evil', a: 'a', b: 'b' }), undefined);
    assert.equal(sanitizeJudgeExperiment({ variable: 'constructor', a: 'a', b: 'b' }), undefined, '原型链上的键不能当变量');
  });

  it('整体配置永远不可归因，即使请求自称可归因；文本被截断并去掉换行', () => {
    const e = sanitizeJudgeExperiment({ variable: 'whole', a: 'x'.repeat(500), b: 'a\n\n b', attributable: true, areas: ['模型', 5, ''] })!;
    assert.equal(e.attributable, false);
    assert.equal(e.a.length, 200);
    assert.equal(e.b, 'a b');
    assert.deepEqual(e.areas, ['模型', '5']);
  });
});
