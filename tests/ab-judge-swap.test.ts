/**
 * 换位复评：把 A/B 顺序对调再评一次，排除评测模型的位置偏好。
 * 用"可编程的假评测模型"区分三种评测者：
 *  - 位置偏好型：永远偏向排在前面的"组合 A"，与内容无关 → 两次结论相反 → 判平局；
 *  - 看内容型：永远偏向含 GOOD 的一侧 → 换位后仍一致 → 保持结论；
 *  - 第二次调用失败 → 保留第一次结果并说明。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { AB_JUDGE_RUBRIC } from '../src/shared/judge.ts';
import type { AbJudgeSideInput } from '../src/shared/types.ts';
import { flipPass, judgeAbPair, mergePositionPasses, parseJudgeOutput, runEvidenceCheck } from '../server/judge.ts';

const good: AbJudgeSideInput = { content: 'GOOD 结论' };
const bad: AbJudgeSideInput = { content: 'BAD 结论' };

type Scorer = (userText: string, callNo: number) => { a: number; b: number } | 'fail' | 'garbage';

/** 按 scorer 给出打分的假评测端点；记录每次请求的用户材料 */
async function judgeServer(scorer: Scorer) {
  const texts: string[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b);
      const text = String(body.messages.find((m: any) => m.role === 'user')?.content ?? '');
      texts.push(text);
      const out = scorer(text, texts.length);
      res.setHeader('content-type', 'application/json');
      if (out === 'fail') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'boom' } }));
        return;
      }
      const content =
        out === 'garbage'
          ? '无法评测'
          : JSON.stringify({
              dimensions: AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: out.a, scoreB: out.b, note: '依据' })),
              claims: [],
              summary: 's',
              confidence: 'high',
              suggestedReason: 'r',
            });
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  return { texts, endpoint: { provider: 'local' as const, modelId: 'judge', baseUrl: url }, close: () => server.close() };
}

/** GOOD 当前排在"组合 A"的块里吗 */
/** 结构化实验定义（对照说明的唯一来源）：本文件不关心具体变量 */
const EXP = { variable: 'model', a: 'A', b: 'B', attributable: true } as const;
const goodIsFirst = (t: string) => t.indexOf('GOOD') < t.indexOf('===== 组合 B');
const run = (s: Awaited<ReturnType<typeof judgeServer>>, over: object = {}) =>
  judgeAbPair({ endpoint: s.endpoint, userPrompt: 'q', experiment: EXP, sideA: good, sideB: bad, hasLoadedContext: false, ...over });

describe('换位复评', () => {
  it('位置偏好型评测者：两次结论相反 → 判平局、置信度低，并写明原因', async () => {
    const s = await judgeServer(() => ({ a: 5, b: 2 })); // 永远偏向排在前面的 A
    try {
      const r = await run(s);
      assert.equal(s.texts.length, 2);
      assert.equal(r.positionCheck?.consistency, 'conflict');
      assert.equal(r.positionCheck?.firstWinner, 'a');
      assert.equal(r.positionCheck?.swappedWinner, 'b'); // 对调后的"偏 A"换算回原标签就是偏 B
      assert.equal(r.winner, 'tie');
      assert.equal(r.confidence, 'low');
      assert.match(r.positionCheck!.note, /位置/);
      assert.equal(r.usage?.totalTokens, 300); // 两次调用的用量累加
    } finally {
      s.close();
    }
  });

  it('看内容型评测者：换位后仍一致 → 保持结论，分数取平均', async () => {
    const s = await judgeServer((t) => (goodIsFirst(t) ? { a: 5, b: 2 } : { a: 2, b: 5 }));
    try {
      const r = await run(s);
      assert.equal(r.positionCheck?.consistency, 'consistent');
      assert.equal(r.winner, 'a');
      assert.equal(r.confidence, 'high');
      assert.equal(r.dimensions[0].scoreA, 5);
      assert.equal(r.dimensions[0].scoreB, 2);
      // 第二次请求里 GOOD 被放到了"组合 B"的块里（确实换了位）
      assert.equal(goodIsFirst(s.texts[0]), true);
      assert.equal(goodIsFirst(s.texts[1]), false);
    } finally {
      s.close();
    }
  });

  it('一次判胜负、一次判平局 → partial，置信度最高给中', async () => {
    // 第一次明显偏 A；第二次（换位后）两侧同分 → 原标签下判平局
    const s = await judgeServer((_t, n) => (n === 1 ? { a: 5, b: 2 } : { a: 3, b: 3 }));
    try {
      const r = await run(s);
      assert.equal(r.positionCheck?.consistency, 'partial');
      assert.equal(r.confidence, 'medium');
      // 平均后 A=4、B=2.5：总分差 > 5，方向与第一次一致
      assert.equal(r.dimensions[0].scoreA, 4);
      assert.equal(r.dimensions[0].scoreB, 2.5);
      assert.equal(r.winner, 'a');
    } finally {
      s.close();
    }
  });

  it('第二次调用失败：保留第一次结果，并说明没能换位复评', async () => {
    const s = await judgeServer((_t, n) => (n === 1 ? { a: 5, b: 2 } : 'fail'));
    try {
      const r = await run(s);
      assert.equal(r.positionCheck?.performed, false);
      assert.match(r.positionCheck!.note, /换位复评失败/);
      assert.equal(r.winner, 'a');
    } finally {
      s.close();
    }
  });

  it('第二次输出无法解析：同样保留第一次，不编造', async () => {
    const s = await judgeServer((_t, n) => (n === 1 ? { a: 5, b: 2 } : 'garbage'));
    try {
      const r = await run(s);
      assert.equal(r.positionCheck?.performed, false);
      assert.match(r.positionCheck!.note, /无法解析/);
      assert.equal(r.winner, 'a');
    } finally {
      s.close();
    }
  });

  it('swapCheck=false：只调用一次，没有 positionCheck', async () => {
    const s = await judgeServer(() => ({ a: 5, b: 2 }));
    try {
      const r = await run(s, { swapCheck: false });
      assert.equal(s.texts.length, 1);
      assert.equal(r.positionCheck, undefined);
      assert.equal(r.winner, 'a');
    } finally {
      s.close();
    }
  });

  it('换位那次送出的材料里 A/B 对调；机检硬规则在合并后依然生效', async () => {
    // A 无证据作答（已载入数据却没取数，且报了数字）；评测者被说服，两次都给"内容 A"高分
    const fab: AbJudgeSideInput = { content: 'FAB 共 35 人，占比 35.3%，均值 1.8' };
    const ok: AbJudgeSideInput = {
      content: 'OK 共 35 人',
      traces: [{ id: 's', kind: 'sql', label: 'run_sql', sql: 'select 35', ok: true, rowCount: 1, detail: '35' }],
    };
    const s = await judgeServer((t) => (t.indexOf('FAB') < t.indexOf('===== 组合 B') ? { a: 5, b: 3 } : { a: 3, b: 5 }));
    try {
      const r = await judgeAbPair({ endpoint: s.endpoint, userPrompt: 'q', experiment: EXP, sideA: fab, sideB: ok, hasLoadedContext: true });
      assert.equal(r.positionCheck?.consistency, 'consistent');
      // 事实/证据两维被机检封顶后，FAB 一侧不得单独判胜
      assert.notEqual(r.winner, 'a');
      assert.equal(r.evidenceCheck.a.answeredWithoutEvidence, true);
    } finally {
      s.close();
    }
  });
});

describe('flipPass / mergePositionPasses', () => {
  const ev = { a: runEvidenceCheck(good, 'q', false), b: runEvidenceCheck(bad, 'q', false) };
  const pass = (a: number, b: number) =>
    parseJudgeOutput(JSON.stringify({ dimensions: AB_JUDGE_RUBRIC.map((d) => ({ id: d.id, scoreA: a, scoreB: b })), confidence: 'high' }), ev);

  it('flipPass 对调分数、总分、胜负与机检', () => {
    const p = pass(5, 2);
    const f = flipPass(p);
    assert.equal(f.winner, 'b');
    assert.equal(f.totalA, p.totalB);
    assert.equal(f.dimensions[0].scoreA, 2);
    assert.equal(f.evidenceCheck.a, p.evidenceCheck.b);
    assert.deepEqual(flipPass(f).dimensions.map((d) => d.scoreA), p.dimensions.map((d) => d.scoreA));
  });

  it('合并：缺失分数不被当成 0，平均取一位小数', () => {
    const a = pass(5, 2);
    const b = { ...pass(4, 3), dimensions: pass(4, 3).dimensions.map((d, i) => (i === 0 ? { ...d, scoreA: null } : d)) };
    const m = mergePositionPasses(a, b, ev);
    assert.equal(m.dimensions[0].scoreA, 5); // 只有一次有分，就取那一次
    assert.equal(m.dimensions[1].scoreA, 4.5);
  });
});
