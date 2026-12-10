/**
 * 沙箱/约束/产物回收测试。
 * 本环境没有 Docker 守护进程：DockerSandbox 用「假 docker 脚本」验证命令构造与生命周期，
 * 并未在真实容器里执行过——见文档说明。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { getStoredArtifact } from '../server/artifacts.ts';
import { checkToolCall, isInsideWorkspace } from '../server/exec/confine.ts';
import { DockerSandbox } from '../server/exec/dockerSandbox.ts';
import { PiRunner } from '../server/exec/piRunner.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { collectWorkspaceArtifacts } from '../server/exec/workspaceArtifacts.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ap-test-'));

describe('工作目录约束', () => {
  it('相对/绝对/.. /符号链接逃逸', () => {
    const root = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, 'secret.txt'), 's');
    fs.symlinkSync(outside, path.join(root, 'link'));
    assert.equal(isInsideWorkspace(root, 'a/b.txt'), true);
    assert.equal(isInsideWorkspace(root, path.join(root, 'x.txt')), true);
    assert.equal(isInsideWorkspace(root, '../x'), false);
    assert.equal(isInsideWorkspace(root, '/etc/passwd'), false);
    assert.equal(isInsideWorkspace(root, 'link/secret.txt'), false, '符号链接指向目录外');
    assert.equal(isInsideWorkspace(root, 'link/new.txt'), false, '经链接创建新文件也要拒绝');
  });
  it('checkToolCall：仅校验文件类工具；省略 path 放行；~ 与 @ 前缀', () => {
    const root = tmp();
    assert.ok(checkToolCall(root, 'read', { path: '/etc/hostname' }));
    assert.ok(checkToolCall(root, 'write', { path: '~/.ssh/x' }));
    assert.ok(checkToolCall(root, 'read', { path: '@/etc/hostname' }));
    assert.equal(checkToolCall(root, 'ls', {}), null);
    assert.equal(checkToolCall(root, 'read', { path: 'ok.txt' }), null);
    assert.equal(checkToolCall(root, 'bash', { command: 'cat /etc/passwd' }), null, 'bash 不在此处理');
  });
});

describe('产物回收', () => {
  it('回收文件、跳过隐藏/符号链接/超限，并可下载', () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'report.md'), '# 报告');
    fs.mkdirSync(path.join(root, 'out'));
    fs.writeFileSync(path.join(root, 'out', 'data.csv'), 'a,b\n1,2');
    fs.writeFileSync(path.join(root, '.hidden'), 'x');
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), 'x');
    fs.symlinkSync('/etc/hostname', path.join(root, 'leak.txt'));
    fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(2048));
    const r = collectWorkspaceArtifacts(root, { maxFiles: 10, maxFileBytes: 1024, maxTotalBytes: 1 << 20 });
    assert.deepEqual(r.artifacts.map((a) => a.fileName).sort(), ['out/data.csv', 'report.md']);
    assert.deepEqual(r.skipped, ['big.bin']);
    const stored = getStoredArtifact(r.artifacts[0].artifactId)!;
    assert.ok(stored.buffer.length > 0);
    assert.ok(r.artifacts.every((a) => a.format === 'file'));
  });
  it('html 产物按 text/plain 提供，避免在本站源下执行', async () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'x.html'), '<script>alert(1)</script>');
    const { artifacts } = collectWorkspaceArtifacts(root);
    assert.match(getStoredArtifact(artifacts[0].artifactId)!.mimeType, /^text\/plain/);
  });
});

/** 假 docker：记录调用；`run` 成功；`exec` 在本机用 bash 执行（模拟容器内执行）；`rm` 记录 */
function makeFakeDocker(dir: string) {
  const log = path.join(dir, 'docker.log');
  const bin = path.join(dir, 'docker');
  fs.writeFileSync(
    bin,
    `#!/bin/bash
echo "$@" >> "${log}"
case "$1" in
  run) echo fakecontainerid; exit 0;;
  exec) # exec -i -w /workspace NAME bash -c CMD  → 在 $FAKE_WORKDIR 内执行
    cd "$FAKE_WORKDIR" && shift 5 && exec "$@";;
  rm) exit 0;;
esac
`,
    { mode: 0o755 }
  );
  return { bin, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}

describe('DockerSandbox（假 docker）', () => {
  it('run 参数包含全部加固项，且不暴露宿主其他路径', () => {
    const args = new DockerSandbox({ dockerBin: 'docker', image: 'img:1' }).buildRunArgs('n1', '/host/dir');
    const joined = args.join(' ');
    for (const must of ['--network none', '--cap-drop ALL', 'no-new-privileges', '--pids-limit', '--memory', '-v /host/dir:/workspace', 'img:1']) {
      assert.ok(joined.includes(must), `缺少 ${must}`);
    }
    assert.equal(args.filter((a) => a === '-v').length, 1);
  });

  it('acquire → exec → dispose 生命周期，命令经 docker exec，销毁时 rm -f', async () => {
    const dir = tmp();
    const fake = makeFakeDocker(dir);
    const sb = await new DockerSandbox({ dockerBin: fake.bin }).acquire('task_abcdef123456');
    process.env.FAKE_WORKDIR = sb.cwd;
    let out = '';
    const r = await sb.bashOperations!.exec('echo hi > o.txt && cat o.txt', sb.cwd, { onData: (d) => (out += d) });
    assert.equal(r.exitCode, 0);
    assert.equal(out.trim(), 'hi');
    assert.ok(fs.existsSync(path.join(sb.cwd, 'o.txt')));
    const cwd = sb.cwd;
    await sb.dispose();
    assert.equal(fs.existsSync(cwd), false, '宿主工作目录应被清理');
    const calls = fake.calls();
    assert.ok(calls[0].startsWith('run -d --rm'));
    assert.ok(calls.some((c) => c.startsWith('exec -i -w /workspace')));
    assert.ok(calls.some((c) => c.startsWith('rm -f')));
  });

  it('命令超时 → 退出码 124；abort → 130', async () => {
    const dir = tmp();
    const fake = makeFakeDocker(dir);
    const sb = await new DockerSandbox({ dockerBin: fake.bin }).acquire('task_timeout0001');
    process.env.FAKE_WORKDIR = sb.cwd;
    const t = await sb.bashOperations!.exec('sleep 5', sb.cwd, { onData: () => {}, timeout: 0.2 });
    assert.equal(t.exitCode, 124);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const a = await sb.bashOperations!.exec('sleep 5', sb.cwd, { onData: () => {}, signal: ac.signal });
    assert.equal(a.exitCode, 130);
    await sb.dispose();
  });

  it('docker 启动失败 → 抛出可读错误并清理临时目录', async () => {
    await assert.rejects(new DockerSandbox({ dockerBin: '/nonexistent/docker' }).acquire('task_x'), /无法启动 Docker 沙箱/);
  });
});

// ───────── PiRunner 端到端：约束、沙箱 bash、产物回收 ─────────
describe('PiRunner + 约束/沙箱/产物（真实 SDK + 假模型端点）', () => {
  let server: http.Server;
  let baseUrl = '';
  let script: ((n: number, body: any) => { text?: string; tool?: { name: string; args: object } })[] = [];
  let toolResults: string[] = [];
  let n = 0;

  before(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        // 记录上一轮工具结果，供断言
        for (const m of body.messages || []) if (m.role === 'tool') toolResults.push(String(m.content));
        const step = script[Math.min(n++, script.length - 1)](n, body);
        const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const w = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        if (step.tool) {
          w({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `c${n}`, type: 'function', function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] } }] });
          w({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage });
        } else {
          w({ choices: [{ index: 0, delta: { role: 'assistant', content: step.text } }] });
          w({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  });
  after(() => server.close());

  const run = async (runner: PiRunner) => {
    n = 0;
    toolResults = [];
    const m = new TaskManager({ file: null, getRunner: () => runner });
    const events: StreamEvent[] = [];
    const { task } = m.create({
      conversationId: 's', messageId: `m${Math.random()}`, prompt: 'go', tier: 'pi',
      input: {
        docIds: [], prompt: 'go', history: [],
        settings: { ...DEFAULT_GATEWAY_SETTINGS, escalation: { provider: 'local', modelId: 'fake', baseUrl } },
      },
    });
    await m.follow(task.taskId, { emit: (e) => events.push(e.event) });
    return { task: m.get(task.taskId)!, events };
  };

  it('越界读取被拒绝；工作目录内写入的文件被回收为 Artifact', async () => {
    script = [
      () => ({ tool: { name: 'read', args: { path: '/etc/hostname' } } }),
      () => ({ tool: { name: 'write', args: { path: 'result.txt', content: '结果内容' } } }),
      () => ({ text: '完成' }),
    ];
    const { task, events } = await run(new PiRunner());
    assert.equal(task.state, 'completed', task.error);
    assert.ok(toolResults.some((t) => t.includes('超出任务工作目录')), `应拒绝越界读取: ${toolResults}`);
    const art = events.find((e) => e.type === 'artifact') as any;
    assert.ok(art, '应回收产物');
    assert.equal(art.artifact.fileName, 'result.txt');
    assert.equal(getStoredArtifact(art.artifact.artifactId)!.buffer.toString(), '结果内容');
  });

  it('沙箱提供 bash 时自动启用并经沙箱执行', async () => {
    const executed: string[] = [];
    const sandboxRunner = new PiRunner({
      sandbox: {
        async acquire() {
          const cwd = tmp();
          return {
            cwd,
            bashOperations: {
              exec: async (command, _c, o) => {
                executed.push(command);
                o.onData(Buffer.from('sandbox-ok'));
                return { exitCode: 0 };
              },
            },
            dispose: () => fs.rmSync(cwd, { recursive: true, force: true }),
          };
        },
      },
    });
    script = [() => ({ tool: { name: 'bash', args: { command: 'python -c "print(1)"' } } }), () => ({ text: '好' })];
    const a = await run(sandboxRunner);
    assert.equal(a.task.state, 'completed', a.task.error);
    assert.deepEqual(executed, ['python -c "print(1)"']);
    assert.ok(toolResults.some((t) => t.includes('sandbox-ok')));
  });
});
