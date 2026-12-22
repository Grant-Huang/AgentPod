/**
 * 对照实验里的写入拦截：
 *  - 白名单、默认拒绝：只读工具放行，写入类与未知工具在对照运行里一律拦下；
 *  - 对照运行里模型想保存记忆：不落盘、记下"本想做什么"、模型收到"已禁用"的说明；
 *  - 普通会话（没有 compareRunId）完全不受影响，记忆照常保存。
 * 假模型端点，不访问网络；认知存储文件写在临时目录，不污染仓库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import type { StreamEvent } from '../src/shared/types.ts';

// cognition.ts 在模块加载时按 cwd 固定存储文件位置，所以必须先切到临时目录再动态导入
const origCwd = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compareguard-'));
process.chdir(dir);
const guard = await import('../server/compareGuard.ts');
const { withSharedRun } = await import('../server/sharedResults.ts');
const { runHarnessSession } = await import('../server/harness.ts');
const cognition = await import('../server/cognition.ts');

after(() => {
  process.chdir(origCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('拦截规则（白名单、默认拒绝）', () => {
  it('对照运行里：只读工具放行，写入类与未知工具一律拦下', () => {
    withSharedRun('run-1', () => {
      for (const t of ['run_sql', 'web_search', 'create_artifact', 'emit_report_ui', 'world_list', 'world_describe', 'world_observe', 'world_poll']) {
        assert.equal(guard.isWriteBlockedInCompare(t), false, `${t} 应放行`);
      }
      for (const t of ['save_memory', 'install_skill', 'import_skills_sh', 'update_skill', 'create_dag', 'update_dag', 'propose_soul_update', 'record_gap', 'some_future_tool']) {
        assert.equal(guard.isWriteBlockedInCompare(t), true, `${t} 应拦截`);
      }
    });
  });

  it('不在对照运行里：任何工具都不拦（普通会话不受影响）', () => {
    assert.equal(guard.isWriteBlockedInCompare('save_memory'), false);
    assert.equal(guard.isWriteBlockedInCompare('install_skill'), false);
  });

  it('把本想做的写入整理成一句人话；长内容截断；未知工具有兜底', () => {
    assert.equal(guard.summarizeBlockedWrite('save_memory', { key: '良率口径', content: '按首检合格率计算' }), '保存记忆「良率口径」：按首检合格率计算');
    assert.match(guard.summarizeBlockedWrite('save_memory', { key: 'k', content: 'x'.repeat(200) }), /…$/);
    assert.equal(guard.summarizeBlockedWrite('install_skill', { name: '周报助手' }), '安装技能「周报助手」');
    assert.equal(guard.summarizeBlockedWrite('update_dag', { dagId: 'dag-1' }), '修改 DAG「dag-1」');
    assert.equal(guard.summarizeBlockedWrite('propose_soul_update', { title: '更谨慎' }), '提交 Soul 宪章提案「更谨慎」');
    assert.equal(guard.summarizeBlockedWrite('some_future_tool', {}), '执行 some_future_tool');
  });
});

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void;
async function endpoint(handler: Handler) {
  let hits = 0;
  const bodies: any[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        bodies.push(JSON.parse(raw));
      } catch {
        bodies.push(null);
      }
      handler(req, res, ++hits);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    bodies,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

/** 第 1 次返回 save_memory 工具调用，之后返回最终回答 */
const memoryThenAnswer: Handler = (_req, res, n) => {
  res.setHeader('content-type', 'application/json');
  if (n === 1) {
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'save_memory', arguments: JSON.stringify({ key: '拦截测试口径', content: '这条不该被保存', category: 'fact' }) },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  } else {
    res.end(JSON.stringify({ choices: [{ message: { content: '已完成回答' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  }
};

const runOnce = (url: string, events: StreamEvent[]) =>
  runHarnessSession({
    prompt: '请把"拦截测试口径"记到长期记忆里',
    history: [],
    settings: {
      lightweight: { provider: 'local', modelId: 'light-m', baseUrl: url },
      escalation: { provider: 'local', modelId: 'heavy-m', baseUrl: url },
      maxSteps: 4,
      sqlErrorThreshold: 2,
      autoEscalate: false,
    },
    emit: (e) => events.push(e),
  });

const hasMemory = () => JSON.stringify(cognition.getCognitionSnapshot()).includes('拦截测试口径');

describe('主循环：对照运行里的写入拦截', () => {
  it('对照运行：save_memory 不落盘，记录被拦下的动作，模型收到"已禁用"说明', async () => {
    const ep = await endpoint(memoryThenAnswer);
    const events: StreamEvent[] = [];
    try {
      await withSharedRun('run-compare', () => runOnce(ep.url, events));
    } finally {
      ep.close();
    }
    assert.equal(hasMemory(), false, '对照运行里的记忆不应落盘');
    assert.equal(events.some((e) => e.type === 'memory_saved'), false, '不应发出 memory_saved');
    const blocked = events.filter((e) => e.type === 'tool_result' && (e as any).blockedWrite);
    assert.equal(blocked.length, 1);
    assert.match((blocked[0] as any).blockedWrite, /保存记忆「拦截测试口径」/);
    assert.equal((blocked[0] as any).ok, true, '拦截记录不算失败，避免被计成工具失败');
    // 模型第二次请求里能看到"已禁用"的说明，而不是成功信息
    const second = JSON.stringify(ep.bodies[1]);
    assert.match(second, /对照实验：写入类操作在对照中被禁用/);
  });

  it('普通会话（无 compareRunId）：同样的调用照常保存记忆，不受拦截影响', async () => {
    const ep = await endpoint(memoryThenAnswer);
    const events: StreamEvent[] = [];
    try {
      await runOnce(ep.url, events);
    } finally {
      ep.close();
    }
    assert.equal(hasMemory(), true, '普通会话里记忆应正常保存');
    assert.equal(events.some((e) => e.type === 'memory_saved'), true);
    assert.equal(events.some((e) => e.type === 'tool_result' && (e as any).blockedWrite), false);
  });
});

describe('后台任务的对照作用域', () => {
  it('按保存的作用域恢复拦截；作用域为空时退出外层对照，不误拦普通任务', async () => {
    const { currentSharedScope, runInSharedScope } = await import('../server/sharedResults.ts');
    const scope = withSharedRun('run-task', () => currentSharedScope(), { share: false });
    assert.deepEqual(scope, { runId: 'run-task', share: false });
    // 重试接口在对照请求之外调用：仍须按任务自己的作用域拦截写入
    assert.equal(runInSharedScope(scope, () => guard.isWriteBlockedInCompare('save_memory')), true);
    // 普通任务被对照任务收尾时拉起：不能继承对方的作用域
    withSharedRun('other', () => {
      assert.equal(runInSharedScope(undefined, () => guard.isWriteBlockedInCompare('save_memory')), false);
    });
  });
});
