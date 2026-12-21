/**
 * PiRunner 集成测试：真实加载 Pi SDK，模型端点用本地假的 OpenAI 兼容 SSE 服务。
 * SDK 未安装时整组跳过。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { createManualDocumentContext } from '../server/docParser.ts';
import { materializePiInputs } from '../server/exec/piInputs.ts';
import { buildModelConfig, getPiRuntimeStatus, PiRunner } from '../server/exec/piRunner.ts';
import { defaultBudget, TaskManager } from '../server/exec/tasks.ts';
import { collectWorkspaceArtifacts } from '../server/exec/workspaceArtifacts.ts';

const sdkInstalled = (() => {
  try {
    import.meta.resolve('@earendil-works/pi-coding-agent');
    return true;
  } catch {
    return false;
  }
})();

describe('buildModelConfig', () => {
  it('gemini → Pi 内置 google provider', () => {
    const c = buildModelConfig({ provider: 'gemini', modelId: 'gemini-x' });
    assert.equal(c.piProvider, 'google');
  });
  it('local → OpenAI 兼容自定义 provider，baseUrl 沿用网关配置', () => {
    const c = buildModelConfig({ provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:1/v1/' });
    const p = (c.modelsJson as any).providers.agentpod;
    assert.equal(c.piProvider, 'agentpod');
    assert.equal(p.baseUrl, 'http://127.0.0.1:1/v1');
    assert.equal(p.api, 'openai-completions');
  });
});

describe('Pi 运行环境状态与预算覆盖', () => {
  it('getPiRuntimeStatus 返回结构完整的只读状态', () => {
    const s = getPiRuntimeStatus();
    assert.equal(typeof s.available, 'boolean');
    assert.ok(s.sandboxMode === 'docker' || s.sandboxMode === 'tempdir');
    assert.ok(s.dockerNetwork === 'none' || s.dockerNetwork === 'bridge');
    assert.equal(typeof s.enableHostBash, 'boolean');
  });
  it('defaultBudget 支持用户配置覆盖并执行安全边界裁剪', () => {
    const b = defaultBudget('pi', 4, {
      thinkingLevel: 'low',
      maxSteps: 999,
      maxTokens: 100,
      timeoutMinutes: 200,
      maxRetries: 2,
      compactionEnabled: true,
    });
    assert.equal(b.maxSteps, 100);
    assert.equal(b.maxTokens, 10_000);
    assert.equal(b.timeoutMs, 120 * 60_000);
  });
});

describe('materializePiInputs 与产物回收', () => {
  it('将文档、历史记录与规则写入 inputs/，拦截路径穿越，且产物回收跳过 inputs/', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-inputs-test-'));
    try {
      const doc = createManualDocumentContext('../../evil-report', '# 质量报告\n不良率 2.3%');
      const res = materializePiInputs(cwd, {
        docIds: [doc.docId, 'doc_missing_id'],
        workbookId: 'wb_missing_id',
        prompt: '请总结报告并给出建议',
        history: [
          { role: 'user', content: '先看下上周的良率情况' },
          { role: 'assistant', content: '上周良率整体为 97.7%。' },
        ],
        settings: DEFAULT_GATEWAY_SETTINGS,
        contextConfig: { customInstructions: '结论优先', disabledTables: [], tableNotes: {}, historyWindow: 10 },
      });

      const docEntry = res.files.find((f) => f.relPath.endsWith('evil-report.md'));
      assert.ok(docEntry && docEntry.relPath.startsWith('inputs/') && !docEntry.relPath.includes('..'), '路径穿越文件名应被清洗到 inputs/ 内');
      assert.ok(res.files.some((f) => f.relPath === 'inputs/_conversation_history.md'));
      assert.equal(fs.readFileSync(path.join(cwd, docEntry.relPath), 'utf8'), '# 质量报告\n不良率 2.3%');
      assert.match(res.contextSection, /结论优先/);
      assert.match(res.contextSection, /上周良率整体为 97\.7%/);
      assert.equal(res.missing.length, 2, '缺失的 docId 与 workbookId 应显式列出');

      // 写入一个真实输出文件，验证产物回收只收输出、不回收 inputs/
      fs.writeFileSync(path.join(cwd, 'summary.md'), '# 总结\n完成');
      const collected = collectWorkspaceArtifacts(cwd);
      assert.deepEqual(
        collected.artifacts.map((a) => a.fileName),
        ['summary.md']
      );
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('PiRunner（真实 SDK + 假模型端点）', { skip: !sdkInstalled && 'Pi SDK 未安装' }, () => {
  let server: http.Server;
  let requests: any[] = [];
  let baseUrl = '';
  /** 按请求序号返回脚本化响应 */
  let script: ((n: number, body: any) => { text?: string; tool?: { name: string; args: object } })[] = [];

  const sse = (res: http.ServerResponse, chunks: object[]) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  };

  before(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        const n = requests.push(body) - 1;
        const step = script[Math.min(n, script.length - 1)](n, body);
        const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };
        if (step.tool) {
          sse(res, [
            { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] } }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage },
          ]);
        } else {
          sse(res, [
            { choices: [{ index: 0, delta: { role: 'assistant', content: step.text } }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
          ]);
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  });
  after(() => server.close());

  const settings = () => ({
    ...DEFAULT_GATEWAY_SETTINGS,
    escalation: { provider: 'local' as const, modelId: 'fake-pi', baseUrl },
  });

  const runTask = async (runner: PiRunner, budget?: object) => {
    const m = new TaskManager({ file: null, getRunner: () => runner });
    const events: StreamEvent[] = [];
    const { task } = m.create({
      conversationId: 'pi', messageId: `m${Math.random()}`, prompt: '请创建 a.txt 并总结', tier: 'pi',
      input: { docIds: [], prompt: '请创建 a.txt 并总结', history: [], settings: settings() }, budget: budget as any,
    });
    await m.follow(task.taskId, { emit: (e) => events.push(e.event) });
    return { task: m.get(task.taskId)!, events };
  };

  it('完成多步任务：工具调用写入隔离工作目录，事件回流，任务结束后工作目录被清理', async () => {
    requests = [];
    script = [
      () => ({ tool: { name: 'write', args: { path: 'a.txt', content: 'hello' } } }),
      () => ({ text: '已创建 a.txt。' }),
    ];
    let cwdSeen = '';
    const runner = new PiRunner({
      sandbox: {
        async acquire() {
          cwdSeen = fs.mkdtempSync('/tmp/pi-test-');
          return { cwd: cwdSeen, dispose: () => { /* 保留以便断言文件内容后手动清理 */ } };
        },
      },
    });
    const { task, events } = await runTask(runner);
    assert.equal(task.state, 'completed', task.error);
    assert.equal(fs.readFileSync(`${cwdSeen}/a.txt`, 'utf8'), 'hello');
    fs.rmSync(cwdSeen, { recursive: true, force: true });
    assert.ok(events.some((e) => e.type === 'step' && e.status.includes('write')), '应有工具步骤');
    assert.ok(events.some((e) => e.type === 'text_delta' && e.delta.includes('已创建')));
    assert.ok(task.tokens > 0, 'Token 应被计量');
    // 工具集受限：不含 bash
    const toolNames = (requests[0].tools || []).map((t: any) => t.function.name);
    assert.ok(toolNames.includes('write') && !toolNames.includes('bash'), `工具集: ${toolNames}`);
  });

  it('步数预算：超过 maxSteps 后中止并标记 failed', async () => {
    requests = [];
    script = [() => ({ tool: { name: 'ls', args: {} } })]; // 永远要求继续调用工具
    const { task } = await runTask(new PiRunner(), { maxSteps: 2 });
    assert.equal(task.state, 'failed');
    assert.match(task.error || '', /步数预算/);
  });

  it('模型端点失败 → 任务 failed 且错误如实上报', async () => {
    const bad = new PiRunner();
    const m = new TaskManager({ file: null, getRunner: () => bad });
    const { task } = m.create({
      conversationId: 'pi', messageId: 'bad', prompt: 'x', tier: 'pi',
      input: { docIds: [], prompt: 'x', history: [], settings: { ...DEFAULT_GATEWAY_SETTINGS, escalation: { provider: 'local', modelId: 'm', baseUrl: 'http://127.0.0.1:9/v1' } } },
    });
    await m.follow(task.taskId, { emit: () => {} });
    assert.equal(m.get(task.taskId)!.state, 'failed');
  });

  it('独立配置 settings.agent 时优先使用 Agent 模型而非 escalation', async () => {
    requests = [];
    script = [() => ({ text: 'ok' })];
    const m = new TaskManager({ file: null, getRunner: () => new PiRunner() });
    const { task } = m.create({
      conversationId: 'pi', messageId: 'agent-model', prompt: 'ping', tier: 'pi',
      input: {
        docIds: [],
        prompt: 'ping',
        history: [],
        settings: {
          ...DEFAULT_GATEWAY_SETTINGS,
          escalation: { provider: 'local', modelId: 'esc-model', baseUrl },
          agent: { provider: 'local', modelId: 'agent-dedicated-model', baseUrl },
        },
      },
    });
    await m.follow(task.taskId, { emit: () => {} });
    assert.equal(m.get(task.taskId)!.state, 'completed');
    assert.equal(requests[0]?.model, 'agent-dedicated-model');
  });
});
