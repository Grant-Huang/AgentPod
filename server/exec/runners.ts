/**
 * Native Runner（L2）：复用现有 harness（有限轮次 Tool Calling / DAG / A2UI / 产物）。
 * Pi Runner（L3）：接口 + 占位实现，真实 Pi SDK 在第二阶段接入。
 */
import type { StreamEvent } from '../../src/shared/types.ts';
import { runHarnessSession } from '../harness.ts';
import { TaskAbortedError } from './abort.ts';
import { PiRunner } from './piRunner.ts';
import type { AgentRunner, RunnerContext, RunnerResult } from './runner.ts';

/**
 * Pi 适配器（真实实现见 piRunner.ts）。UnavailablePiRunner 仅用于测试/显式禁用：
 *  - 按任务生成 Agent Profile、Prompt 与 Toolset（不直接暴露业务系统与宿主机权限）；
 *  - 通过 Compute Fabric 申请 Dev/Python Sandbox；
 *  - 长时间运行：持续 emit 进度/日志事件，响应 ctx.signal 中断；支持从 handoff 恢复。
 * 实现类只需满足 AgentRunner，并通过 setPiRunner() 注册。
 */
export class UnavailablePiRunner implements AgentRunner {
  readonly tier = 'pi' as const;
  isAvailable(): boolean {
    return false;
  }
  async run(): Promise<RunnerResult> {
    throw new Error('Pi Agent 尚未接入（PiRunner 为占位实现）');
  }
}

// 默认注册真实 PiRunner：SDK 未安装或被禁用时 isAvailable()=false，路由自动降级 Native
let piRunner: AgentRunner = new PiRunner();

export function setPiRunner(runner: AgentRunner): void {
  piRunner = runner;
}

export function getPiRunner(): AgentRunner {
  return piRunner;
}

/** Native 判定「超出自身能力」的确定性信号：步数预算耗尽（已触发强模型兜底仍在补步） */
export function shouldUpgradeToPi(ev: StreamEvent): string | null {
  if (ev.type === 'escalation' && ev.reason === 'step_budget_exceeded') {
    return '工具步数预算耗尽，任务复杂度超出 Native 能力';
  }
  return null;
}

export class NativeRunner implements AgentRunner {
  readonly tier = 'native' as const;
  private readonly pi: () => AgentRunner;

  constructor(pi: () => AgentRunner = getPiRunner) {
    this.pi = pi;
  }

  isAvailable(): boolean {
    return true;
  }

  async run(ctx: RunnerContext): Promise<RunnerResult> {
    // 子 AbortController：既响应外部取消/超时/预算，也能由 Native 自身发起「升级交接」
    const local = new AbortController();
    const onOuterAbort = () => local.abort(ctx.signal.reason);
    if (ctx.signal.aborted) onOuterAbort();
    else ctx.signal.addEventListener('abort', onOuterAbort, { once: true });

    let upgradeReason: string | null = null;
    let handoff = ctx.handoff;

    const emit = (ev: StreamEvent) => {
      ctx.emit(ev);
      if (ev.type === 'escalation') handoff = ev.handoffSummary;
      if (!upgradeReason && this.pi().isAvailable()) {
        const why = shouldUpgradeToPi(ev);
        if (why) {
          upgradeReason = why;
          local.abort(new TaskAbortedError('upgrade', why, handoff));
        }
      }
    };

    try {
      await runHarnessSession({
        workbookId: ctx.input.workbookId,
        docIds: ctx.input.docIds,
        prompt: ctx.input.prompt,
        history: ctx.input.history,
        settings: ctx.input.settings,
        contextConfig: ctx.input.contextConfig,
        emit,
        signal: local.signal,
      });
      return { outcome: 'completed' };
    } catch (err) {
      if (err instanceof TaskAbortedError && err.reason === 'upgrade') {
        return { outcome: 'upgrade', to: 'pi', reason: err.message, handoff: err.handoff ?? handoff };
      }
      throw err;
    } finally {
      ctx.signal.removeEventListener('abort', onOuterAbort);
    }
  }
}
