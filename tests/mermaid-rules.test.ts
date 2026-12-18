/**
 * 提示词里的 Mermaid 语法规则。
 *
 * 背景：模型写的 Mermaid 常有语法错误，整张图渲染失败（线上翻车：用 Mermaid 的 gantt 写路线图，
 * 任务行漏了冒号，页面冒出 Mermaid 的“Syntax error in text”）。原来的提示词只有“节点文案简洁”，
 * 技能生成器还强制“至少 1 段 mermaid”，DAG 成稿节点（轻量档模型）则完全没有语法约束。
 *
 * 这里锁住三件事：规则文案本身；所有会让模型画 Mermaid 的入口都带规则（通用护栏，新增入口漏了会失败）；
 * 不再强制必须画图。提示词不是安全边界，真正的兜底是前端 MermaidBlock，那部分靠浏览器验证。
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';

// 技能 / DAG / 认知存储都按当前目录读写 .agentpod_*.json：先切到临时目录，再动态导入
process.chdir(mkdtempSync(`${tmpdir()}/mermaid-rules-`));
const { BUILT_IN_DAGS } = await import('../server/dagEngine.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const { MERMAID_SYNTAX_BRIEF, MERMAID_SYNTAX_RULES } = await import('../server/mermaidRules.ts');
const { listAllSkills } = await import('../server/skills.ts');

describe('规则文案', () => {
  it('完整版：限定三种图、引号规则、一行一语句、节点上限、拿不准就不画，并把时间线引导到表格或 chart', () => {
    assert.match(MERMAID_SYNTAX_RULES, /flowchart/);
    assert.match(MERMAID_SYNTAX_RULES, /sequenceDiagram/);
    assert.match(MERMAID_SYNTAX_RULES, /mindmap/);
    assert.match(MERMAID_SYNTAX_RULES, /双引号/);
    assert.match(MERMAID_SYNTAX_RULES, /独占一行/);
    assert.match(MERMAID_SYNTAX_RULES, /12 个/);
    assert.match(MERMAID_SYNTAX_RULES, /不要硬画/);
    // 线上翻车的就是 Mermaid 的 gantt：必须明确禁止，并给出替代
    assert.match(MERMAID_SYNTAX_RULES, /不要写 Mermaid 的 gantt \/ timeline/);
    assert.match(MERMAID_SYNTAX_RULES, /```chart/);
  });

  it('精简版保留最容易出错的几条（通用系统提示每轮都带，要控制长度）', () => {
    assert.match(MERMAID_SYNTAX_BRIEF, /flowchart/);
    assert.match(MERMAID_SYNTAX_BRIEF, /双引号/);
    assert.match(MERMAID_SYNTAX_BRIEF, /独占一行/);
    assert.match(MERMAID_SYNTAX_BRIEF, /不要写 Mermaid 的 gantt/);
    assert.match(MERMAID_SYNTAX_BRIEF, /拿不准就不画/);
    assert.ok(MERMAID_SYNTAX_BRIEF.length < MERMAID_SYNTAX_RULES.length, '精简版应比完整版短');
    assert.ok(MERMAID_SYNTAX_BRIEF.length < 160, `精简版 ${MERMAID_SYNTAX_BRIEF.length} 字，不要无限膨胀`);
  });
});

describe('入口护栏：凡是让模型写 Mermaid 的提示词都带完整规则', () => {
  it('内置技能：指令里提到 mermaid 的，必须带完整规则', () => {
    const hits = listAllSkills().filter((s) => s.instructions.toLowerCase().includes('mermaid'));
    assert.ok(hits.length >= 2, `应至少有文档精读与 Markdown 生成器两个技能提到 mermaid，实际 ${hits.length}`);
    for (const s of hits) {
      assert.ok(s.instructions.includes(MERMAID_SYNTAX_RULES), `技能「${s.name}」提到 mermaid 却没有语法规则`);
    }
  });

  it('内置 DAG：节点的职责或提示词提到 Mermaid 的，提示词里必须带完整规则', () => {
    const offenders: string[] = [];
    let mentioned = 0;
    for (const dag of BUILT_IN_DAGS) {
      for (const n of dag.nodes) {
        if (!/mermaid/i.test(`${n.description} ${n.promptTemplate}`)) continue;
        mentioned += 1;
        if (!n.promptTemplate.includes(MERMAID_SYNTAX_RULES)) offenders.push(`${dag.id}/${n.id}`);
      }
    }
    assert.ok(mentioned >= 1, '研究员 DAG 的成稿节点应提到 Mermaid');
    assert.deepEqual(offenders, []);
  });

  it('Markdown 生成器不再强制“至少 1 段 mermaid”，改为内容适合时才画', () => {
    const md = listAllSkills().find((s) => s.id === 'artifact-md-html');
    assert.ok(md, '找不到 Markdown 生成器技能');
    const text = md.instructions;
    assert.doesNotMatch(text, /至少 1 段内嵌 ```mermaid/);
    assert.match(text, /不适合画图就不画/);
  });

  it('DAG 成稿节点不再把 Mermaid 格局图写成必选项', () => {
    const synth = BUILT_IN_DAGS.flatMap((d) => d.nodes).find((n) => n.id === 'synthesizer' && /Mermaid/.test(n.description));
    assert.ok(synth, '找不到研究员 DAG 的成稿节点');
    assert.match(synth.description, /适合时配 Mermaid/);
  });
});

describe('通用系统提示（每轮都带）：带精简版规则', () => {
  it('一次普通对话的系统提示里含精简版，且不含完整版（控制 Token）', async () => {
    const bodies: any[] = [];
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        bodies.push(JSON.parse(b));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: '好的。' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    try {
      await runHarnessSession({
        prompt: '帮我整理一下这周的工作安排',
        history: [],
        settings: {
          lightweight: { provider: 'local', modelId: 'm', baseUrl: url },
          escalation: { provider: 'local', modelId: 'm', baseUrl: url },
          maxSteps: 3,
          sqlErrorThreshold: 2,
          autoEscalate: false,
        },
        emit: (_e: StreamEvent) => {},
      });
    } finally {
      server.close();
    }
    const sys = String(bodies[bodies.length - 1].messages.find((x: any) => x.role === 'system')?.content ?? '');
    assert.ok(sys.includes(MERMAID_SYNTAX_BRIEF), '通用系统提示应带精简版规则');
    assert.ok(!sys.includes(MERMAID_SYNTAX_RULES), '通用系统提示不应带完整版，避免每轮多花 Token');
  });
});
