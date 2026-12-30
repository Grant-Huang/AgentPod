import { summaryRequest } from './finalAnswer.ts';
import type { ContextEstimate } from '../../src/shared/types.ts';
import { inputFactor, planContext } from './contextBudget.ts';
import { writingForCall } from '../cognition.ts';
/** 主循环里的一次模型调用：记用量、报进度，失败时决定升级、回退还是结束。 */
import { BOARD_IN_TEXT } from '../boardCheck.ts';
import { TaskAbortedError, throwIfAborted } from '../exec/abort.ts';
import type { GatewayTurnMessage } from '../gateway.ts';
import { GatewayHttpError, PROVIDER_CATALOG, gatewayDeclarations, invokeGatewayModel, writingInstruction } from '../gateway.ts';
import { createStreamProgress, describeStreamProgress } from '../modelStream.ts';
import type { HarnessContext } from './context.ts';
import type { HarnessRun } from './runState.ts';
import type { StepPlan } from './step.ts';

/** 'retry'：已换模型或改了写法，再走一步；'failed'：已发出错误事件，本次运行到此为止 */
export type ModelCallResult = Awaited<ReturnType<typeof invokeGatewayModel>> | 'retry' | 'failed' | 'synthesize';

/** 把各步的进度附到对应消息的副本上；messages 与 run.conversation 逐条对应。不改对话本身，其他读取它的代码不受影响 */
export function withStatusNotes(run: Pick<HarnessRun, 'conversation' | 'statusNotes'>, messages: GatewayTurnMessage[]): GatewayTurnMessage[] {
  return messages.map((m, i) => {
    const note = run.statusNotes.get(run.conversation[i]);
    if (!note) return m;
    if (m.role === 'user') return { ...m, text: `${m.text ?? ''}\n\n【运行状态】${note}` };
    const r = m.toolResult;
    return m.role === 'tool' && r && typeof r === 'object' && !Array.isArray(r) ? { ...m, toolResult: { ...r, run_status: note } } : m;
  });
}

/** 调用一次模型。取消时抛 TaskAbortedError，其余失败在这里处理完 */
export async function callStepModel(
  ctx: HarnessContext,
  run: HarnessRun,
  { stepTools, systemInstruction, brief }: StepPlan,
  stepTraceId: string,
): Promise<ModelCallResult> {
  const { settings, emit, signal, fixedBrand, params } = ctx;
  const modelT0 = Date.now();
  // 进度快照：调用被任务总超时中止时，用它说明当时是“没有任何数据”还是“一直有数据但太慢”
  const callProgress = createStreamProgress();
  try {
    // 进度每步都变，不能放进系统提示词：那里排在工具说明和全部对话之前，一变就让服务端的前缀缓存全部失效，
    // 本地模型每步都要从头重读（实测 9B 一步多花 20 到 60 秒）。改为记在当前最后一条消息上，之后不再改动
    const last = run.conversation.at(-1);
    const status = run.stepCount > 1 ? params.feedback?.('第 ' + run.stepCount + ' 步') : undefined;
    if (last && status && !run.statusNotes.has(last)) run.statusNotes.set(last, status);
    const instruction = systemInstruction;
    const managed = params.tokenLimit != null && !ctx.longDelivery && !ctx.routeSources && !ctx.pptxRequest;
    let contextEstimate: ContextEstimate | undefined;
    const writing = ctx.enterpriseAssets === 'none' || (stepTools.length && !stepTools.includes('create_artifact')) ? undefined : writingForCall(ctx.prompt, stepTools.length > 1 ? 'mixed' : 'native', { delivery: !!(ctx.output || ctx.pptxRequest) });
    const plan = managed ? planContext(run.conversation, writingInstruction(instruction, writing),
      gatewayDeclarations(stepTools, stepTools.includes('create_artifact') ? fixedBrand : undefined, brief?.declaration),
      params.tokenLimit! - run.totalUsage.totalTokens, stepTools.length > 0,
      stepTools.length ? summaryRequest(ctx,run) : undefined, cost => { contextEstimate = cost; }, run.inputFactors.get(run.activeEndpoint)) : undefined;
    if (managed && !plan) {
      emit({type: 'step_done', traceId: stepTraceId, contextEstimate, detail: '预算检查 · 剩余额度优先用于总结，停止继续调用工具', durationMs: Date.now() - modelT0});
      return 'synthesize';
    }
    const modelResp = await invokeGatewayModel({
      briefHint: brief?.declaration,
      writing,
      timeouts: settings.timeouts,
      endpoint: run.activeEndpoint,
      tier: run.activeTier,
      systemInstruction: instruction,
      messages: withStatusNotes(run, plan?.messages ?? run.conversation),
      maxOutputTokens: plan?.maxOutputTokens,
      allowTools: stepTools.length > 0,
      enabledTools: stepTools,
      fixedBrandBodyCount: fixedBrand,
      // 透传取消信号：用户点"停止"时立即中止进行中的请求（含 429 的 Retry-After 等待）
      signal,
      progress: callProgress,
    });
    if (plan && modelResp.usage?.promptTokens) {
      const {system, tools, messages} = plan.estimate;
      run.inputFactors.set(run.activeEndpoint, inputFactor(modelResp.usage.promptTokens, system + tools + messages));
    }
    run.recordUsage(run.activeEndpoint, run.activeTier, modelResp.usage);
    emit({
      type: 'step_done',
      traceId: stepTraceId,
      detail: (plan?.compacted ? `已精简 ${plan.compacted} 份工具结果 · ` : '') + (
        modelResp.toolCalls.length > 0
          ? `调度工具: ${modelResp.toolCalls.map((c) => c.name).join(', ')}`
          : '已完成回答组织'),
      usage: modelResp.usage, contextEstimate,
      durationMs: Date.now() - modelT0,
    });
    return modelResp;
  } catch (err) {
    // 取消不是 provider 错误：必须先于升级/回退判断抛出，否则中止会被误当成故障触发熔断升级；
    // 同时保留 signal.reason（如升级交接携带的 handoff）。
    // 任务总超时中止时，把最后一次模型调用的进度写进失败原因：这类失败原本只剩一句“执行超时”，
    // 分不出是请求卡死还是模型一直在慢速输出，而两者的处理方法完全不同。
    if (signal?.aborted && signal.reason instanceof TaskAbortedError && signal.reason.reason === 'timeout') {
      const progressText = describeStreamProgress(callProgress);
      if (progressText) {
        emit({
          type: 'step_done',
          traceId: stepTraceId,
          ok: false, detail: `模型调用被总超时中止：${progressText}`,
          durationMs: Date.now() - modelT0,
        });
        throw new TaskAbortedError('timeout', `${signal.reason.message}；${progressText}`);
      }
    }
    throwIfAborted(signal);
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'step_done',
      traceId: stepTraceId,
      ok: false, detail: `执行异常: ${msg}`,
      durationMs: Date.now() - modelT0,
    });
    // 服务商因看板参数不合格拒绝了调用：数据已经查到，改在正文里写看板，不让整轮失败
    if (!run.boardFailed && run.lastSqlRows.length > 0 && err instanceof GatewayHttpError && err.rejectedTool === 'emit_report_ui') {
      run.boardFailed = true;
      run.conversation.push({ role: 'user', text: `看板参数没有通过服务商校验，没有显示。${BOARD_IN_TEXT}` });
      return 'retry';
    }
    if (
      run.tryEscalate(
        'provider_error',
        `${PROVIDER_CATALOG[run.activeEndpoint.provider]?.label ?? '未知服务商'} 调用异常: ${msg}`
      )
    ) {
      return 'retry';
    }
    // 已处于升级模型却仍失败（典型：升级模型已下线，404 model_not_found）：回退到轻量端点再试一次，
    // 而不是让整轮对话直接报错。轻量端点若是 429 会在网关层按 Retry-After 原地等待重试。
    if (
      run.escalated &&
      !run.fellBackToLightweight &&
      err instanceof GatewayHttpError &&
      (err.isModelUnavailable || err.isRateLimited)
    ) {
      run.fellBackToLightweight = true;
      const failed = run.activeEndpoint;
      run.activeTier = 'lightweight';
      run.activeEndpoint = run.baseEndpoint;
      emit({
        type: 'escalation',
        fromProvider: failed.provider,
        fromModel: failed.modelId,
        toProvider: run.activeEndpoint.provider,
        toModel: run.activeEndpoint.modelId,
        reason: 'provider_error',
        errorCount: run.sqlErrorCount,
        handoffSummary: `升级模型 ${failed.modelId} 不可用（${err.status}），已回退到起步模型继续完成回答；请在设置中检查升级模型。`,
      });
      return 'retry';
    }
    emit({ type: 'error', message: msg });
    return 'failed';
  }
}
