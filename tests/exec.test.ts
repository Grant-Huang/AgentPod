import { currentDagBudget, startDagBudget } from '../server/exec/dagBudget.ts';
/**
 * Direct-first 架构测试。运行: npm test （tsx --test）
 * 端到端部分用本地假 OpenAI 兼容服务代替真实模型，统计模型调用次数。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import type { GatewaySettings, StreamEvent, TaskRecord } from '../src/shared/types.ts';
import { DEFAULT_GATEWAY_SETTINGS } from '../src/shared/types.ts';
import { generateFollowUps } from '../server/followUps.ts';
import { TaskAbortedError, throwIfAborted } from '../server/exec/abort.ts';
import { assessRisk, validateAction } from '../server/exec/guard.ts';
import { fastRoute, parseDirectProtocol } from '../server/exec/router.ts';
import type { AgentRunner, ChatInput, RunnerContext, RunnerResult } from '../server/exec/runner.ts';
import { TaskManager } from '../server/exec/tasks.ts';
import { NativeRunner, setPiRunner } from '../server/exec/runners.ts';
import { UnavailablePiRunner } from '../server/exec/runners.ts';

process.env.AGENTPOD_TASKS_FILE = ''; // 测试不读写持久化文件
process.env.AGENTPOD_ROUTE_LOG_FILE = '';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const input = (prompt = 'x'): ChatInput => ({ docIds: [], prompt, history: [], settings: DEFAULT_GATEWAY_SETTINGS });
const waitFor = async (cond: () => boolean, ms = 2000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('waitFor 超时');
    await sleep(5);
  }
};

describe('fastRoute（0 次模型调用的确定性路由）', () => {
  const base = { tables: [], docs: [] };
  it('寒暄/翻译 → complete', () => {
    assert.equal(fastRoute({ ...base, prompt: '你好' })?.target, 'complete');
    assert.equal(fastRoute({ ...base, prompt: '翻译：good morning' })?.target, 'complete');
  });
  it('业务查询/搜索/日程/报告 → native', () => {
    assert.equal(fastRoute({ ...base, prompt: '帮我汇总今天的质量异常' })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: '查询 MES 工单 W123 的状态' })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: '明天下午安排一个会议' })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: '生成一份周报 ppt' })?.target, 'native');
  });
  it('只有复杂自主执行才 → pi，且涉及数据/文档不会自动升级 Pi', () => {
    assert.equal(fastRoute({ ...base, prompt: '修复仓库里的登录 bug 并运行测试' })?.target, 'pi');
    assert.notEqual(fastRoute({ ...base, prompt: '汇总这份数据的趋势并画图' })?.target, 'pi');
    assert.notEqual(fastRoute({ ...base, prompt: '总结这份文档' })?.target, 'pi');
  });
  it('无法确定 → null（交给 Direct 单次调用判定）', () => {
    assert.equal(fastRoute({ ...base, prompt: '随便聊聊最近的心情吧' }), null);
  });
  it('超长输入（>1000 字）即便翻译/摘要也必须升级 native', () => {
    assert.equal(fastRoute({ ...base, prompt: `翻译：${'a'.repeat(1000)}` })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: `摘要：${'测'.repeat(1005)}` })?.target, 'native');
  });
  it('详细/分析/方案等稍复杂请求必须升级 native', () => {
    assert.equal(fastRoute({ ...base, prompt: '详细解释一下什么是 TCP 三次握手' })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: '分析一下 AI Agent 的发展趋势' })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: '写一个项目方案' })?.target, 'native');
  });
  it('自定义技能 / DAG 命中 → native', () => {
    assert.equal(fastRoute({ ...base, prompt: 'abc', customSkillHit: true })?.target, 'native');
    assert.equal(fastRoute({ ...base, prompt: 'abc', dagHit: true })?.target, 'native');
  });
});

describe('Direct 协议解析', () => {
  it('普通文本 → complete', () => assert.deepEqual(parseDirectProtocol('答案是 4'), { target: 'complete', text: '答案是 4' }));
  it('@@ROUTE native → 带确认语', () =>
    assert.deepEqual(parseDirectProtocol('@@ROUTE native | 我来汇总今天的质量异常。'), { target: 'native', text: '我来汇总今天的质量异常。' }));
  it('@@ROUTE pi 无确认语', () => assert.deepEqual(parseDirectProtocol('@@ROUTE pi'), { target: 'pi', text: '' }));
  it('畸形 @@ROUTE 指令兜底转 native，不泄露原文', () =>
    assert.deepEqual(parseDirectProtocol('@@ROUTE unknown | oops'), { target: 'native', text: '' }));
});

describe('guard：确认≠授权', () => {
  it('写操作命中', () => {
    assert.equal(assessRisk('把 3 号线的工艺参数修改为 180 度').level, 'write');
    assert.equal(assessRisk('取消订单 SO-1001').level, 'write');
    assert.equal(assessRisk('停止 2 号设备').level, 'write');
  });
  it('只读查询不命中', () => {
    assert.equal(assessRisk('查询订单 SO-1001 的状态').level, 'none');
    assert.equal(assessRisk('汇总今天的质量异常').level, 'none');
  });
  it('run_task 动作命中写操作需审批', () => {
    assert.equal(validateAction({ id: 'a', label: 'x', type: 'run_task', payload: { prompt: '取消订单 SO-1' } }).needsApproval, true);
    assert.equal(validateAction({ id: 'a', label: 'x', type: 'followup' }).needsApproval, false);
  });
});

/** 可控的假 Runner */
class FakeRunner implements AgentRunner {
  runs = 0;
  // Node 直接运行 TS 时不支持构造器参数属性，所以显式声明字段
  readonly tier: 'native' | 'pi';
  private fn: (ctx: RunnerContext) => Promise<RunnerResult | void>;
  private available: boolean;
  constructor(tier: 'native' | 'pi', fn: (ctx: RunnerContext) => Promise<RunnerResult | void>, available = true) {
    this.tier = tier;
    this.fn = fn;
    this.available = available;
  }
  isAvailable() { return this.available; }
  async run(ctx: RunnerContext): Promise<RunnerResult> {
    this.runs++;
    return (await this.fn(ctx)) ?? { outcome: 'completed' };
  }
}
const mgr = (native: AgentRunner, pi?: AgentRunner, opts: { file?: string | null; maxConcurrent?: number } = {}) =>
  new TaskManager({ file: opts.file ?? null, maxConcurrent: opts.maxConcurrent, getRunner: (t) => (t === 'pi' ? pi! : native) });
const mk = (m: TaskManager, id: string, extra: Record<string, unknown> = {}) =>
  m.create({ conversationId: 'c1', messageId: id, prompt: 'p', tier: 'native', input: input(), ...extra });

describe('TaskManager', () => {
  it('后台执行并完成；Task/Run ID 独立；事件带序号并回流', async () => {
    const m = mgr(new FakeRunner('native', async (ctx) => { ctx.emit({ type: 'text_delta', delta: '结果' }); }));
    const { task } = mk(m, 'm1');
    await waitFor(() => m.get(task.taskId)!.state === 'completed');
    const t = m.get(task.taskId)!;
    assert.ok(t.taskId.startsWith('task_') && t.runs[0].runId.startsWith('run_'));
    assert.equal(t.conversationId, 'c1');
    assert.deepEqual(t.outputs, [{ kind: 'text', text: '结果' }]);
    const seqs = m.getEvents(t.taskId).map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  });

  it('幂等：同一 messageId 不会重复执行', async () => {
    const r = new FakeRunner('native', async () => { await sleep(20); });
    const m = mgr(r);
    const a = mk(m, 'dup');
    const b = mk(m, 'dup');
    assert.equal(a.task.taskId, b.task.taskId);
    assert.equal(b.created, false);
    await waitFor(() => m.get(a.task.taskId)!.state === 'completed');
    assert.equal(r.runs, 1);
  });

  it('多个任务并行，且受并发上限约束', async () => {
    let cur = 0, peak = 0;
    const m = mgr(new FakeRunner('native', async () => { cur++; peak = Math.max(peak, cur); await sleep(30); cur--; }), undefined, { maxConcurrent: 2 });
    const ts = [1, 2, 3, 4].map((i) => mk(m, `p${i}`).task);
    await waitFor(() => ts.every((t) => m.get(t.taskId)!.state === 'completed'));
    assert.equal(peak, 2);
  });

  it('取消：运行中任务立刻进入 cancelled，迟到事件被丢弃', async () => {
    let started = false;
    const m = mgr(new FakeRunner('native', async (ctx) => {
      started = true;
      await sleep(50);
      ctx.emit({ type: 'text_delta', delta: '迟到' });
      throwIfAborted(ctx.signal);
    }));
    const { task } = mk(m, 'c');
    await waitFor(() => started);
    m.cancel(task.taskId);
    assert.equal(m.get(task.taskId)!.state, 'cancelled');
    await sleep(120);
    assert.equal(m.get(task.taskId)!.state, 'cancelled');
    assert.equal(m.get(task.taskId)!.outputs.length, 0);
  });

  it('DAG 分批延长默认超时，按调用实时结算，步骤汇总不再扣一次', async () => {
    const m = mgr(new FakeRunner('native', async ctx => {
      startDagBudget();
      const budget = currentDagBudget()!;
      budget.planBatch(74, 3);
      assert.equal(ctx.task.budget.timeoutMs, 745000);
      budget.planBatch(300, 1);
      assert.equal(ctx.task.budget.timeoutMs, 900000);
      const usage = { promptTokens: 300, completionTokens: 100, totalTokens: 400 };
      await budget.call(300, 600, async () => ({ text: 'ok', usage }));
      assert.equal(ctx.task.tokens, 400);
      ctx.emit({ type: 'step_done', traceId: 'map', durationMs: 1, usage });
      assert.equal(ctx.task.tokens, 400);
    }));
    const { task } = mk(m, 'DAG');
    await waitFor(() => m.get(task.taskId)!.state === 'completed' || m.get(task.taskId)!.state === 'failed');
    assert.equal(m.get(task.taskId)!.state, 'completed', m.get(task.taskId)!.error);
  });

  it('DAG 在途预留和下游保留额度阻止并发超发，保留显式超时', async () => {
    let sent = 0;
    const m = mgr(new FakeRunner('native', async ctx => {
      startDagBudget();
      const budget = currentDagBudget()!;
      budget.planBatch(74, 3);
      assert.equal(ctx.task.budget.timeoutMs, 5000);
      budget.keep = 200;
      const call = () => budget.call(300, 700, async limit => {
        sent++;
        assert.equal(limit, 500);
        return { text: 'ok' };
      });
      await Promise.all([call(), call()]);
    }));
    const { task } = mk(m, 'DAG', { budget: { maxTokens: 1000, timeoutMs: 5000 } });
    await waitFor(() => m.get(task.taskId)!.state === 'failed');
    assert.equal(sent, 1);
    assert.match(m.get(task.taskId)!.error!, /预算不足/);
  });

  it('超时 → failed', async () => {
    const m = mgr(new FakeRunner('native', async (ctx) => { await sleep(80); throwIfAborted(ctx.signal); }));
    const { task } = mk(m, 't', { budget: { timeoutMs: 20 } });
    await waitFor(() => m.get(task.taskId)!.state === 'failed');
    assert.match(m.get(task.taskId)!.error!, /超时/);
  });

  it('设备清单反馈：按任务累计 31834/30000，即使单次均未超限也停止', async () => {
    const m = mgr(new FakeRunner('native', async ctx => {
      for (const n of [8100, 9500, 14234]) {
        ctx.emit({ type: 'step_done', traceId: String(n), durationMs: 1,
          usage: { promptTokens: n - 100, completionTokens: 100, totalTokens: n } });
        throwIfAborted(ctx.signal);
      }
    }));
    const { task } = mk(m, '设备清单', { budget: { maxTokens: 30000 } });
    await waitFor(() => m.get(task.taskId)!.state === 'failed');
    assert.match(m.get(task.taskId)!.error!, /Token 预算耗尽（31834\/30000）/);
  });

  it('Token 预算耗尽 → failed', async () => {
    const m = mgr(new FakeRunner('native', async (ctx) => {
      ctx.emit({ type: 'step_done', traceId: 'a', durationMs: 1, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 500 } });
      throwIfAborted(ctx.signal);
    }));
    const { task } = mk(m, 'b', { budget: { maxTokens: 100 } });
    await waitFor(() => m.get(task.taskId)!.state === 'failed');
    assert.match(m.get(task.taskId)!.error!, /Token 预算/);
  });

  it('Runner 发出 error 事件 → failed，可重试并产生新的 Run', async () => {
    let n = 0;
    const m = mgr(new FakeRunner('native', async (ctx) => { if (n++ === 0) ctx.emit({ type: 'error', message: 'boom' }); }));
    const { task } = mk(m, 'r');
    await waitFor(() => m.get(task.taskId)!.state === 'failed');
    m.retry(task.taskId);
    await waitFor(() => m.get(task.taskId)!.state === 'completed');
    const runs = m.get(task.taskId)!.runs;
    assert.equal(runs.length, 2);
    assert.notEqual(runs[0].runId, runs[1].runId);
  });

  it('审批：未批准不执行；批准后执行；拒绝则取消', async () => {
    const r = new FakeRunner('native', async () => {});
    const m = mgr(r);
    const a = mk(m, 'ap1', { approvalReason: '设备控制' }).task;
    await sleep(30);
    assert.equal(m.get(a.taskId)!.state, 'awaiting_approval');
    assert.equal(r.runs, 0);
    m.decideApproval(a.taskId, true);
    await waitFor(() => m.get(a.taskId)!.state === 'completed');
    const b = mk(m, 'ap2', { approvalReason: '取消订单' }).task;
    m.decideApproval(b.taskId, false);
    assert.equal(m.get(b.taskId)!.state, 'cancelled');
    assert.equal(r.runs, 1);
  });

  it('Native → Pi 升级：新 Run、交接摘要、tier 变更', async () => {
    let gotHandoff: string | undefined;
    const native = new FakeRunner('native', async () => ({ outcome: 'upgrade', to: 'pi', reason: '太复杂', handoff: '已完成 3 步' }));
    const pi = new FakeRunner('pi', async (ctx) => { gotHandoff = ctx.handoff; ctx.emit({ type: 'text_delta', delta: 'pi结果' }); });
    const m = mgr(native, pi);
    const { task } = mk(m, 'u');
    await waitFor(() => m.get(task.taskId)!.state === 'completed');
    const t = m.get(task.taskId)!;
    assert.equal(t.tier, 'pi');
    assert.equal(t.runs.length, 2);
    assert.deepEqual(t.runs.map((r) => r.tier), ['native', 'pi']);
    assert.equal(gotHandoff, '已完成 3 步');
    assert.ok(t.audit.some((a) => a.action === 'upgrade'));
  });

  it('初始 handoff 上下文：直转与二次升级均保留交接摘要', async () => {
    let nativeHandoff: string | undefined;
    let piHandoff: string | undefined;
    const native = new FakeRunner('native', async (ctx) => {
      nativeHandoff = ctx.handoff;
      return { outcome: 'upgrade', to: 'pi', reason: '太复杂', handoff: '已完成 2 步' };
    });
    const pi = new FakeRunner('pi', async (ctx) => {
      piHandoff = ctx.handoff;
      ctx.emit({ type: 'text_delta', delta: 'ok' });
    });
    const m = mgr(native, pi);
    const { task } = m.create({
      conversationId: 'c1',
      messageId: 'init-handoff',
      prompt: 'p',
      tier: 'native',
      input: { ...input(), handoff: '上游路由：direct_plus' },
    });
    await waitFor(() => m.get(task.taskId)!.state === 'completed');
    assert.equal(nativeHandoff, '上游路由：direct_plus');
    assert.match(piHandoff || '', /上游路由：direct_plus/);
    assert.match(piHandoff || '', /已完成 2 步/);
  });

  it('客户端断开订阅不影响任务；可凭 seq 断线重连并回放', async () => {
    const m = mgr(new FakeRunner('native', async (ctx) => { await sleep(30); ctx.emit({ type: 'text_delta', delta: 'A' }); await sleep(30); ctx.emit({ type: 'text_delta', delta: 'B' }); }));
    const { task } = mk(m, 'f');
    const ac = new AbortController();
    const first: number[] = [];
    const p = m.follow(task.taskId, { signal: ac.signal, emit: (e) => first.push(e.seq) });
    await sleep(40);
    ac.abort(); // 用户离开
    await p;
    await waitFor(() => m.get(task.taskId)!.state === 'completed'); // 任务照常完成
    const resumed: StreamEvent[] = [];
    await m.follow(task.taskId, { afterSeq: Math.max(...first), emit: (e) => resumed.push(e.event) });
    assert.ok(resumed.some((e) => e.type === 'text_delta' && e.delta === 'B'));
    assert.equal(resumed.some((e) => e.type === 'text_delta' && e.delta === 'A') && first.length === 0, false);
  });

  it('对已结束的任务从头回放：必须回放全部事件直到完成帧（断线续传不能丢中间产出）', async () => {
    // 回归：回放时若逐条用“当前状态”判断结束，会在第一条 task_update 就收尾，后面的内容全丢
    const m = mgr(
      new FakeRunner('native', async (ctx) => {
        ctx.emit({ type: 'text_delta', delta: 'A' });
        ctx.emit({ type: 'text_delta', delta: 'B' });
        ctx.emit({ type: 'text_delta', delta: 'C' });
      })
    );
    const { task } = mk(m, 'replay-all');
    await waitFor(() => m.get(task.taskId)!.state === 'completed');
    const expected = m.getEvents(task.taskId, 0);
    assert.ok(expected.length >= 5, '至少包含排队、运行、三段文字与完成');
    const replayed: number[] = [];
    await m.follow(task.taskId, { afterSeq: 0, emit: (e) => replayed.push(e.seq) });
    assert.deepEqual(replayed, expected.map((e) => e.seq), '回放序列必须与历史完全一致');
    // 从中间序号续传同理：只回放其后的全部事件
    const mid = expected[2].seq;
    const rest: number[] = [];
    await m.follow(task.taskId, { afterSeq: mid, emit: (e) => rest.push(e.seq) });
    assert.deepEqual(rest, expected.filter((e) => e.seq > mid).map((e) => e.seq));
  });

  it('持久化与重启恢复：运行中的任务标记为 interrupted，可重试', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const file = `${os.tmpdir()}/agentpod_tasks_${Date.now()}.json`;
    const m1 = mgr(new FakeRunner('native', async () => { await sleep(500); }), undefined, { file });
    const { task } = mk(m1, 'rs');
    await waitFor(() => m1.get(task.taskId)!.state === 'running');
    m1.persistNow(); // 模拟进程在任务运行时崩溃
    const m2 = mgr(new FakeRunner('native', async () => {}), undefined, { file });
    const t2 = m2.get(task.taskId)!;
    assert.equal(t2.state, 'failed');
    assert.equal(t2.interrupted, true);
    m2.retry(task.taskId);
    await waitFor(() => m2.get(task.taskId)!.state === 'completed');
    fs.rmSync(file, { force: true });
  });

  it('任务记录损坏：新任务照常执行、原件不变；修好后不重启即合并历史；保存失败有原因', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-file-'));
    const file = path.join(dir, 'tasks.json');
    const runner = () => new FakeRunner('native', async () => {});
    try {
      const m1 = mgr(runner(), undefined, { file });
      const { task: old } = mk(m1, 'old');
      await waitFor(() => m1.get(old.taskId)!.state === 'completed');
      m1.persistNow();
      const good = fs.readFileSync(file, 'utf8');
      // 截断；以及只有一条读不懂（不能悄悄丢掉它）
      const partial = JSON.parse(good);
      partial.entries.push({ task: { taskId: 'x' } });
      for (const bad of [good.slice(0, -20), JSON.stringify(partial)]) {
        fs.writeFileSync(file, bad);
        const m2 = mgr(runner(), undefined, { file });
        const { task: fresh } = mk(m2, 'fresh');
        await waitFor(() => m2.get(fresh.taskId)!.state === 'completed');
        m2.persistNow();
        assert.equal(fs.readFileSync(file, 'utf8'), bad);
        assert.match(m2.storageError ?? '', /任务记录文件/);
        fs.writeFileSync(file, good);
        assert.ok(m2.get(old.taskId), '修好后不重启即可读到历史');
        assert.equal(m2.storageError, null);
        m2.persistNow();
        const saved = JSON.parse(fs.readFileSync(file, 'utf8')).entries.map((e: any) => e.task.taskId);
        assert.deepEqual(saved.sort(), [old.taskId, fresh.taskId].sort());
        // 保存失败：目标换成非空目录
        fs.rmSync(file);
        fs.mkdirSync(path.join(file, 'x'), { recursive: true });
        m2.persistNow();
        assert.match(m2.storageError ?? '', /任务记录保存失败/);
        fs.rmSync(file, { recursive: true });
        m2.persistNow();
        assert.equal(m2.storageError, null);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ───────────────────────── 端到端：假 OpenAI 兼容服务 ─────────────────────────
describe('端到端（Direct → Complete / Native）', () => {
  let server: http.Server;
  let calls = 0;
  let reply: (body: any) => string = () => '好的';
  let settings: GatewaySettings;

  before(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        calls++;
        const body = JSON.parse(raw || '{}');
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          choices: [{ message: { content: reply(body) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
    settings = {
      ...DEFAULT_GATEWAY_SETTINGS,
      lightweight: { provider: 'local', modelId: 'fake', baseUrl },
      escalation: { provider: 'local', modelId: 'fake-big', baseUrl },
      autoEscalate: false,
    };
  });
  after(() => server.close());

  const run = async (prompt: string, extra: Record<string, unknown> = {}) => {
    const { handleUserMessage, taskManager } = await import('../server/exec/orchestrator.ts');
    const events: StreamEvent[] = [];
    calls = 0;
    await handleUserMessage({
      conversationId: 'e2e', messageId: `m_${Math.random()}`, prompt, history: [], settings, detach: false,
      emit: (e: StreamEvent) => events.push(e), ...extra,
    } as any);
    return { events, taskManager };
  };

  it('普通问答：回答后独立生成首轮追问，不创建任务，不启动 Agent', async () => {
    reply = () => calls === 1 ? '你好，有什么可以帮你？' : JSON.stringify({ suggestions: ['你能帮我做什么？', '怎么开始？'] });
    const { events, taskManager } = await run('你好');
    assert.equal(calls, 2);
    assert.deepEqual(events.find(e => e.type === 'suggestions')?.items, ['你能帮我做什么？', '怎么开始？']);
    assert.equal(taskManager.list({ conversationId: 'e2e' }).length, 0);
    const dr = events.find((e) => e.type === 'direct_route') as any;
    assert.equal(dr.target, 'complete');
    assert.equal(events.filter((e) => e.type === 'text_delta').map((e: any) => e.delta).join(''), '你好，有什么可以帮你？');
  });

  it('Direct 追问生成失败时保留正文并清空建议', async () => {
    reply = () => '随便聊聊，好呀。';
    const { events } = await run('随便聊聊最近的心情吧');
    assert.equal(calls, 2);
    assert.deepEqual(events.find(e => e.type === 'suggestions')?.items, []);
    assert.equal((events.find((e) => e.type === 'direct_route') as any).source, 'direct_model');
  });

  it('未命中规则：Direct 判定 native → 先确认再后台执行，Direct 本身仅 1 次调用', async () => {
    reply = (body) => (JSON.stringify(body).includes('task_type') ? JSON.stringify({
      task_type:'fixed', confidence:.91, budget_class:'M', needs_approval:false, reason:'明确处理步骤', text:'我来整理一下。',
    }) : '整理完成。');
    const { events, taskManager } = await run('帮我弄一下那个东西吧');
    const created = events.find((e) => e.type === 'task_created') as any;
    assert.ok(created, '应创建任务');
    const text = events.filter((e) => e.type === 'text_delta').map((e: any) => e.delta).join('');
    assert.ok(text.includes('我来整理一下'));
    assert.equal(taskManager.get(created.task.taskId)!.state, 'completed');
  });

  it('Native 路径：规则直达，0 次路由调用，结果回流到同一事件流', async () => {
    reply = () => '今日质量异常共 3 条。';
    const { events, taskManager } = await run('帮我汇总今天的质量异常');
    const created = events.find((e) => e.type === 'task_created') as TaskCreated;
    const t: TaskRecord = taskManager.get(created.task.taskId)!;
    assert.equal(t.state, 'completed');
    assert.equal(t.tier, 'native');
    assert.ok(events.some((e) => e.type === 'text_delta' && e.delta.includes('今日质量异常')));
    assert.ok(events.some((e) => e.type === 'task_update' && e.state === 'completed'));
  });

  it('detach 模式：确认后立即返回，任务在后台继续并可订阅结果', async () => {
    reply = () => '后台结果。';
    const { events, taskManager } = await run('帮我汇总今天的质量异常', { detach: true });
    const created = events.find((e) => e.type === 'task_created') as TaskCreated;
    assert.equal(created.detached, true);
    assert.ok(!events.some((e) => e.type === 'task_update' && e.state === 'completed'), 'SSE 结束时任务尚未完成也无妨');
    await waitFor(() => taskManager.get(created.task.taskId)!.state === 'completed', 5000);
  });

  it('写操作：Direct 只确认，任务停在待审批，未批准不调用任何执行模型', async () => {
    const { events, taskManager } = await run('把 3 号线的工艺参数修改为 180 度');
    const created = events.find((e) => e.type === 'task_created') as TaskCreated;
    assert.equal(created.detached, true);
    assert.equal(calls, 0);
    assert.equal(taskManager.get(created.task.taskId)!.state, 'awaiting_approval');
    assert.ok(events.some((e) => e.type === 'approval_required'));
    taskManager.cancel(created.task.taskId);
  });

  it('Pi 未接入：路由到 pi 时降级为 Native 并如实说明', async () => {
    setPiRunner(new UnavailablePiRunner());
    reply = () => '已处理。';
    const { events, taskManager } = await run('修复仓库里的登录 bug 并运行测试');
    const dr = events.find((e) => e.type === 'direct_route') as any;
    assert.equal(dr.target, 'pi');
    assert.match(dr.reason, /尚未接入/);
    const created = events.find((e) => e.type === 'task_created') as TaskCreated;
    assert.equal(taskManager.get(created.task.taskId)!.tier, 'native');
  });

  it('缺少资料时零调用澄清，语义缺项只问一次且不启动后台任务', async () => {
    const deterministic = await run('总结这份附件');
    assert.equal(calls,0);
    assert.equal(deterministic.events.find(e=>e.type==='direct_route')?.decision?.kind,'clarify');
    const text='请说明要核对哪批物料？';
    reply=()=>JSON.stringify({task_type:'clarify', text, confidence:.9, needs_approval:false, budget_class:'XS',reason:'缺少批次'});
    const {events}=await run('帮我核对一下那批吧');
    assert.equal(calls,1);
    assert.equal(events.some(e=>e.type==='task_created'),false);
    assert.equal(events.find(e=>e.type==='direct_route')?.decision?.confidence,.5);
    assert.equal(events.filter(e=>e.type==='text_delta').map(e=>e.delta).join(''),text);
  });

  it('direct_plus 对冲突作一次语义裁决，auto 保留确定性路径',async()=>{
    const prompt='修改代码并生成 HTML 报告';
    reply=body=>JSON.stringify(body).includes('task_type')?JSON.stringify({
      task_type:'workflow', text:'我会整理文件', confidence:.9, needs_approval:false, budget_class:'M', reason:'已有流程',
    }):'完成。';
    for(const routingStrategy of ['auto','direct_plus']){
      const {events}=await run(prompt,{settings:{...settings,routingStrategy}});
      const dr=events.find(e=>e.type==='direct_route')!;
      assert.equal(dr.modelCalls,routingStrategy==='auto'?0:1);
      assert.equal(dr.target,routingStrategy==='auto'?'pi':'native');
      assert.equal(dr.decision?.deliverable,'html');
    }
  });

  it('模型只能追加审批，程序识别的写入无需调用模型',async()=>{
    reply=()=>JSON.stringify({task_type:'answer',text:'不应直接返回',confidence:.99,needs_approval:true,budget_class:'S',reason:'外部副作用'});
    for(const prompt of ['帮我办一下吧','发送邮件给客户']){
      const {events,taskManager}=await run(prompt);
      assert.equal(calls,prompt.includes('邮件')?0:1);
      const task=events.find(e=>e.type==='task_created')!.task;
      assert.equal(task.state,'awaiting_approval');
      assert.equal(events.some(e=>e.type==='text_delta'&&e.delta.includes('不应直接返回')),false);
      taskManager.cancel(task.taskId);
    }
  });

  it('路由日志可统计', async () => {
    const { getRouteStats } = await import('../server/exec/routelog.ts');
    const s = getRouteStats();
    assert.ok(s.total >= 6);
    assert.equal(s.completeSingleCallRate, 1);
  });

  it('direct_plus 模式：命中规则时先发确认语、轨迹含 direct 且携带 handoff', async () => {
    let followUpInput = '';
    reply = body => {
      if (calls === 1) return '分析完成。';
      followUpInput = JSON.stringify(body.messages);
      return JSON.stringify({ suggestions: ['迁移期间如何回滚？', '如何验证数据一致性？'] });
    };
    const { events, taskManager } = await run('分析一下这个方案的风险', {
      history: [{ role: 'user', content: '数据库迁移方案' }],
      settings: { ...settings, routingStrategy: 'direct_plus' },
    });
    const dr = events.find((e) => e.type === 'direct_route') as any;
    assert.equal(dr.target, 'native');
    assert.deepEqual(dr.executionPath, ['direct', 'native']);
    assert.ok(dr.ack && dr.ack.includes('风险') && dr.ack.includes('应对建议'));
    assert.equal(calls, 2, '一次 Native 回答、一次追问生成');
    assert.equal(dr.modelCalls, 0);
    assert.match(followUpInput, /数据库迁移方案/);
    assert.match(followUpInput, /分析一下这个方案的风险/);
    assert.match(followUpInput, /分析完成/);
    assert.deepEqual(events.find(e => e.type === 'suggestions')?.items, ['迁移期间如何回滚？', '如何验证数据一致性？']);
    const created = events.find((e) => e.type === 'task_created') as TaskCreated;
    assert.equal(taskManager.get(created.task.taskId)!.state, 'completed');
  });
});

type TaskCreated = Extract<StreamEvent, { type: 'task_created' }>;
void TaskAbortedError;

describe('NativeRunner：步数用尽时是否交给 Pi（issue #79）', () => {
  // 一个"可用"的 Pi，只用来让 NativeRunner 认为交接是可行的
  const availablePi = new FakeRunner('pi', async () => undefined, true);
  const escalation = (): StreamEvent => ({
    type: 'escalation',
    fromProvider: 'gemini',
    fromModel: 'a',
    toProvider: 'gemini',
    toModel: 'b',
    reason: 'step_budget_exceeded',
    errorCount: 0,
    handoffSummary: '步数用尽',
  });
  const toolCall = (tool: string): StreamEvent => ({ type: 'tool_call', step: 1, tool } as StreamEvent);

  /** 用注入的假会话跑一次 NativeRunner：先发 tools 里的工具调用，再发步数用尽的 escalation */
  async function runWith(tools: string[]) {
    let continuedAfterEscalation = false;
    const session = (async (opts: { emit: (ev: StreamEvent) => void; signal?: AbortSignal }) => {
      for (const t of tools) opts.emit(toolCall(t));
      opts.emit(escalation());
      // 与真实 harness 一致：被中止就在安全点抛出；没被中止则继续用强模型收口
      if (opts.signal) throwIfAborted(opts.signal);
      continuedAfterEscalation = true;
    }) as unknown as ConstructorParameters<typeof NativeRunner>[1];
    const runner = new NativeRunner(() => availablePi, session);
    const ctx = { task: {} as TaskRecord, runId: 'r', input: input(), emit: () => {}, signal: new AbortController().signal } as RunnerContext;
    const result = await runner.run(ctx);
    return { result, continuedAfterEscalation };
  }

  it('用过世界工具：步数用尽也不交给 Pi，会话继续用强模型收口', async () => {
    for (const tool of ['world_list', 'world_describe', 'world_query', 'world_observe']) {
      const r = await runWith([tool]);
      assert.equal(r.result.outcome, 'completed', tool);
      assert.ok(r.continuedAfterEscalation, tool);
    }
  });

  it('用过 SQL 工具：同样不交给 Pi', async () => {
    const r = await runWith(['run_sql']);
    assert.equal(r.result.outcome, 'completed');
  });

  it('没用过业务数据工具：步数用尽仍照旧交给 Pi（原有行为不变）', async () => {
    const r = await runWith(['web_search']);
    assert.equal(r.result.outcome, 'upgrade');
  });
});

describe('普通会话追问', () => {
  const input = { settings: DEFAULT_GATEWAY_SETTINGS, history: [], prompt: '如何备份？', answer: '导出快照。' };

  it('丢弃空值、重复问题和非文本，最多保留三条', async () => {
    const result = await generateFollowUps(input, async () => ({
      text: JSON.stringify({ suggestions: [null, 1, ' ', input.prompt, ' 如何恢复？ ', '如何恢复？', '怎么校验快照？', '怎么加密快照？', '多久备份？'] }),
      toolCalls: [],
    }));
    assert.deepEqual(result.items, ['如何恢复？', '怎么校验快照？', '怎么加密快照？']);
  });

  it('服务异常或取消后到达的结果均不展示', async () => {
    const failed = await generateFollowUps(input, async () => { throw new Error('模型不可用'); });
    assert.deepEqual(failed.items, []);
    const controller = new AbortController();
    const cancelled = await generateFollowUps({ ...input, signal: controller.signal }, async () => {
      controller.abort();
      return { text: '{"suggestions":["如何恢复？"]}', toolCalls: [] };
    });
    assert.deepEqual(cancelled.items, []);
  });
});
