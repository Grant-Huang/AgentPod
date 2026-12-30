/**
 * A/B 对照开关：只改一个变量。
 *  - disableSkillInstructions：系统提示里不再有技能指令，但工具集、路由保持不变；
 *  - disableDag：路由与执行都跳过 DAG；
 *  - 评测材料带上技能信息，并自动写出"两侧差异"，同时存在多个差异时标为不可归因。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import type { AbJudgeSideInput, StreamEvent } from '../src/shared/types.ts';
import { runHarnessSession } from '../server/harness.ts';
import { shouldBypassSmallModelRouter } from '../server/harness/route.ts';
import { describeExperimentInput, renderSideBlock, runEvidenceCheck } from '../server/judge.ts';

/** 假模型端点：记录每次请求体，始终返回一段纯文本答案（不调用工具） */
async function fakeModel() {
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '好的，已完成。' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { bodies, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, close: () => server.close() };
}

async function run(prompt: string, extra: { disableSkillInstructions?: boolean; disableDag?: boolean }) {
  const m = await fakeModel();
  const events: StreamEvent[] = [];
  try {
    await runHarnessSession({
      prompt,
      history: [],
      settings: {
        lightweight: { provider: 'local', modelId: 'm', baseUrl: m.url },
        escalation: { provider: 'local', modelId: 'm', baseUrl: m.url },
        maxSteps: 3,
        sqlErrorThreshold: 2,
        autoEscalate: false,
        ...extra,
      },
      emit: (e) => events.push(e),
    });
  } finally {
    m.close();
  }
  const route = events.find((e) => e.type === 'route') as any;
  return { bodies: m.bodies, route };
}

const sysText = (body: any) => String(body.messages?.find((x: any) => x.role === 'system')?.content ?? '');
const toolNames = (body: any) => (body.tools || []).map((t: any) => t.function?.name).sort();

describe('技能指令开关', () => {
  const NEWS = '搜索今日 AI 领域最新重要新闻并附参考来源';

  it('关闭后系统提示不再含技能指令，但路由结果、工具集与开启时完全一致', async () => {
    const on = await run(NEWS, {});
    const off = await run(NEWS, { disableSkillInstructions: true });

    // 开启：命中新闻技能，指令被注入
    assert.ok(on.route.matchedSkills.length > 0, '基线应命中技能');
    assert.match(sysText(on.bodies[on.bodies.length - 1]), /### Skill:/);

    // 关闭：指令没了，UI 上也不再显示"命中技能"，原因里写明被关闭及原本命中项
    assert.doesNotMatch(sysText(off.bodies[off.bodies.length - 1]), /### Skill:/);
    assert.deepEqual(off.route.matchedSkills, []);
    assert.match(off.route.reason, /对照实验：已关闭技能指令注入，原本命中：/);
    assert.equal(on.route.intent, off.route.intent); // 工作流一致，路径没有漂移

    // 工具集一致：差异只来自"指令文本"这一个变量。
    // 新闻检索已由代码执行（d31071c）：最后一步为纯总结不再挂工具，web_search 在首轮调用上。
    assert.deepEqual(toolNames(off.bodies[off.bodies.length - 1]), toolNames(on.bodies[on.bodies.length - 1]));
    assert.deepEqual(toolNames(on.bodies[0]), ['web_search']);
  });

  it('不开开关时路由原因不带对照说明（默认行为不变）', async () => {
    const on = await run(NEWS, {});
    assert.doesNotMatch(on.route.reason, /对照实验/);
  });
});

describe('DAG 开关', () => {
  // 命中内置"先规划大纲再分步写作"DAG 的提问
  const DAG_PROMPT = '请先出大纲再分步写作一篇关于开源大模型的长文';

  it('路由层：开启时命中 DAG，跳过后不再命中', () => {
    const hit = shouldBypassSmallModelRouter(DAG_PROMPT, [], [], [], 0, false);
    assert.match(hit?.reason ?? '', /DAG/);
    const skipped = shouldBypassSmallModelRouter(DAG_PROMPT, [], [], [], 0, true);
    assert.doesNotMatch(skipped?.reason ?? '', /DAG/);
  });

  it('执行层：关闭 DAG 后回到常规工作流，不会执行状态机，原因里写明原本会命中', async () => {
    const r = await run(DAG_PROMPT, { disableDag: true });
    assert.match(r.route.reason, /对照实验：已关闭 DAG，原本会命中「/);
    assert.notEqual(r.route.intent, 'custom_skill');
    // 常规工作流只会走普通对话循环：没有 DAG 节点那样的多次规划调用
    assert.ok(r.bodies.length <= 3, `模型调用 ${r.bodies.length} 次，不像状态机`);
  });
});

describe('评测材料带技能信息与差异说明', () => {
  const base: AbJudgeSideInput = { content: '结论…', modelKey: 'local/m' };

  it('唯一差异：只关了技能指令 → 明确说明，不算混淆', () => {
    const d = describeExperimentInput({ variable: 'skill', a: '开启', b: '关闭', attributable: true });
    assert.equal(d.confounded, false);
    assert.match(d.text, /唯一的已知差异：技能。/);
    assert.match(d.text, /组合 A：开启；组合 B：关闭/);
  });

  it('整体配置对比（多个差异）→ 标为混淆，要求不要归因到单一因素', () => {
    const d = describeExperimentInput({ variable: 'whole', a: 'x', b: 'y', attributable: false, areas: ['使用的模型', 'DAG 状态机'] });
    assert.equal(d.confounded, true);
    assert.match(d.text, /差异所在：使用的模型、DAG 状态机/);
    assert.match(d.text, /不能把输出差异归因/);
  });

  it('单侧材料写出命中的技能或"已关闭"，且不泄露 modelKey', () => {
    const check = runEvidenceCheck(base, 'q', false);
    const withSkill = renderSideBlock('组合 A', { ...base, matchedSkills: ['实时新闻搜索与来源溯源'] }, check);
    assert.match(withSkill, /命中并注入指令的技能：实时新闻搜索与来源溯源/);
    const off = renderSideBlock('组合 B', { ...base, skillInstructionsDisabled: true, dagDisabled: true }, check);
    assert.match(off, /技能指令：本侧已被关闭注入/);
    assert.match(off, /DAG 状态机：本侧已被关闭/);
    assert.doesNotMatch(withSkill + off, /local\/m/);
  });
});
