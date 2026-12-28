import { nativeBudget, estimateDagInput } from '../exec/dagBudget.ts';
import { evidenceGuide } from './seriesEvidence.ts';
import { reviewDelivery } from './factDelivery.ts';
import { planContext } from './contextBudget.ts';
import { writingForCall } from '../cognition.ts';
/** 主循环结束后的收尾：补最终回答、补查询明细、核对下载链接、给出追问建议。 */
import type { StreamEvent } from '../../src/shared/types.ts';
import { scrubDeadArtifactLinks } from '../artifactLinks.ts';
import { getStoredArtifact } from '../artifacts.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { generateFollowUps } from '../followUps.ts';
import { invokeGatewayModel, writingInstruction } from '../gateway.ts';
import { nativeRuntime } from '../thinking.ts';
import { hasInlineVisual, normalizeA2UIComponents } from './a2ui.ts';
import type { HarnessContext, HarnessParams } from './context.ts';
import { buildHarnessSystemPrompt } from './prompts.ts';
import type { HarnessRun } from './runState.ts';


function streamTextChunks(text: string, emit: (ev: StreamEvent) => void) {
  if (!text) return;
  const chunkSize = 18;
  for (let i = 0; i < text.length; i += chunkSize) {
    emit({ type: 'text_delta', delta: text.slice(i, i + chunkSize) });
  }
}

export function summaryRequest(ctx: HarnessContext, run: HarnessRun) {
  const {prompt, contextConfig, tables, docs, promptSkills, routeDecision, cognitiveBlocks} = ctx;
  const systemInstruction = buildHarnessSystemPrompt({
    tools: [],
    tables,
    docs,
    queryText: prompt,
    workflow: routeDecision.workflow,
    matchedSkills: promptSkills,
    contextConfig,
    cognitiveStableHeader: cognitiveBlocks.stableHeader,
    cognitiveMemoryBlock: cognitiveBlocks.dynamicMemoryBlock,
  }) + (run.series.active ? '\n' + evidenceGuide : '');
  const messages = [...run.conversation, {role: 'user' as const,
    text: '请基于上述已执行的工具结果和上下文，直接用精炼的中文完成最终总结与说明。证据不足时说明缺口，不得编造。'}];
  return {systemInstruction,messages};
}

/** 没有正文、看板和文件时，再调一次模型写最终回答；失败或空回答时抛错，让任务如实失败 */
async function synthesizeAnswer(ctx: HarnessContext, run: HarnessRun): Promise<string> {
  const { settings, emit, signal, maxSteps } = ctx;
  const synthTraceId = `trace_synth_${Date.now()}`;
  const synthT0 = Date.now();
  emit({
    type: 'step',
    step: run.stepCount + 1,
    maxSteps,
    traceId: synthTraceId,
    phase: 'synth',
    modelId: run.activeEndpoint.modelId,
    runtime: nativeRuntime(run.activeEndpoint, run.activeTier),
    status: `正在汇总结果并生成回答（${run.activeEndpoint.modelId}）`,
  });
  try {
    const {systemInstruction,messages} = summaryRequest(ctx,run);
    if (run.totalUsage.totalTokens && ctx.params.tokenLimit != null) {
      nativeBudget()?.provision(estimateDagInput(systemInstruction + JSON.stringify(messages)) + 4096);
    }
    const limit = ctx.params.tokenLimit;
    const writing = ctx.enterpriseAssets === 'none' ? undefined : writingForCall(ctx.prompt, 'native', { delivery: !!(ctx.output || ctx.pptxRequest) });
    const plan = limit == null ? undefined : planContext(messages, writingInstruction(systemInstruction, writing), [], limit - run.totalUsage.totalTokens, false,
      undefined, undefined, Math.max(1,run.inputFactors.get(run.activeEndpoint) ?? 1));
    if (limit != null && !plan) throw new Error('剩余 Token 预算无法容纳总结请求，请缩小查询范围');
    const synthResp = await invokeGatewayModel({
      writing,
      timeouts: settings.timeouts,
      endpoint: run.activeEndpoint,
      tier: run.activeTier,
      systemInstruction,
      messages: plan?.messages ?? messages,
      maxOutputTokens: plan?.maxOutputTokens,
      allowTools: false,
      signal,
    });
    run.recordUsage(run.activeEndpoint, run.activeTier, synthResp.usage);
    emit({
      type: 'step_done',
      traceId: synthTraceId,
      detail: '已完成最终总结生成', contextEstimate: plan?.estimate,
      usage: synthResp.usage,
      durationMs: Date.now() - synthT0,
    });
    // 走到这里说明上方没有图表或文件：空总结就是没有回答，不能用“请查看上方”的句子冒充完成
    if (!synthResp.text?.trim()) throw new Error('模型没有给出最终回答');
    return synthResp.text;
  } catch (error) {
    // 取消按取消处理；其他失败（限流、超时、空回答）如实让任务失败，用户可以重试
    throwIfAborted(signal);
    const reason = error instanceof Error ? error.message : String(error);
    emit({
      type: 'step_done',
      traceId: synthTraceId,
      ok: false, detail: `最终回答生成失败：${reason}`,
      durationMs: Date.now() - synthT0,
    });
    if (/预算/.test(reason)) nativeBudget()?.fail(reason);
    throw new Error(`前面的步骤已完成，但最终回答生成失败：${reason}`);
  }
}

/** 查到了数据却没有任何图表时，自动附上查询结果 */
function emitFallbackSurface(ctx: HarnessContext, run: HarnessRun): void {
  const { emit } = ctx;
  const firstRow = run.lastSqlRows[0];
  const textCol = run.lastSqlColumns.find((c) => typeof firstRow[c] === 'string');
  const numCols = run.lastSqlColumns.filter((c) => typeof firstRow[c] === 'number');

  const rawFallback: Record<string, unknown>[] = [];
  // 看板写坏后改用文字回答时，不替模型猜图该怎么画，只附查询明细
  if (!run.boardFailed && textCol && numCols.length > 0 && run.lastSqlRows.length >= 2 && run.lastSqlRows.length <= 20) {
    rawFallback.push({
      id: 'auto_chart_1',
      kind: 'chart',
      title: '查询指标可视化对比',
      chartType: run.lastSqlRows.length <= 8 ? 'horizontal_bar' : 'bar',
      xKey: textCol,
      series: numCols.slice(0, 2).map((c) => ({ dataKey: c, name: c })),
      data: run.lastSqlRows.slice(0, 20),
    });
  }
  rawFallback.push({
    id: 'auto_table_1',
    kind: 'table',
    title: 'SQL 查询结果明细',
    columns: run.lastSqlColumns,
    rows: run.lastSqlRows.slice(0, 50),
  });

  const fallbackComponents = normalizeA2UIComponents(
    rawFallback,
    run.lastSqlRows,
    run.lastSqlColumns,
    run.lastSqlQuery
  );
  if (fallbackComponents.length > 0) {
    emit({
      type: 'a2ui_surface',
      surface: {
        surfaceId: `surface_auto_${Date.now()}`,
        components: fallbackComponents,
      },
    });
  }
}

export async function finishRun(ctx: HarnessContext, run: HarnessRun, history: HarnessParams['history']): Promise<void> {
  const { emit, settings, signal, docs, routeDecision, pptxRequest, longDelivery } = ctx;
  if (pptxRequest && !run.emittedPptx) {
    run.finalAnswerText = '这次没有生成通过校验的 PPTX。请查看出稿工具返回的错误。';
  }
  if (!run.finalAnswerText.trim()) {
    if (run.emittedSurface) {
      run.finalAnswerText = run.emittedInsightSummary
        ? '已完成数据查询与可视化分析，核心结论及交互图表已呈现在上方。'
        : '已完成数据查询与可视化分析，请查看上方交互图表。';
    } else if (run.emittedArtifact) {
      run.finalAnswerText = '已完成文件生成，请点击上方卡片预览或下载。';
    } else if (longDelivery) {
      run.finalAnswerText = '未生成可下载文件。';
    } else {
      run.finalAnswerText = await synthesizeAnswer(ctx, run);
    }
  }

  const components = run.series.charts();
  if (components.length) emit({type:'a2ui_surface',surface:{surfaceId:'series_' + Date.now(),components}});
  if (docs.length && !run.emittedArtifact && !run.emittedSurface && !run.lastSqlRows.length &&
      !ctx.pageEvidence && !hasInlineVisual(run.finalAnswerText) &&
      ['document_qa', 'general_qa', 'artifact_creation'].includes(routeDecision.workflow)) {
    run.finalAnswerText = await reviewDelivery(ctx, run)(run.finalAnswerText);
  }

  if (!run.emittedSurface && !hasInlineVisual(run.finalAnswerText) && run.lastSqlRows.length > 0) {
    emitFallbackSurface(ctx, run);
  }

  // 模型没调 create_artifact 却在正文里写下载链接时，链接指向的文件并不存在（点开是 404）：
  // 流出之前由代码核对，无效链接改写成明确说明，不让用户拿到一个假链接。
  const scrubbed = scrubDeadArtifactLinks(run.finalAnswerText, (id) => getStoredArtifact(id) !== null);
  if (ctx.auditReading && !run.emittedArtifact) {
    emit({ type: 'reading_progress', checks: ctx.auditReading(scrubbed.text) });
  }
  streamTextChunks(scrubbed.text, emit);

  if (ctx.params.suggestFollowUps && run.emittedSuggestions.length === 0) {
    const result = await generateFollowUps({
      settings, signal, history, prompt: ctx.prompt, answer: scrubbed.text,
    });
    run.recordUsage(settings.lightweight, 'lightweight', result.usage);
    throwIfAborted(signal);
    run.emittedSuggestions = result.items;
  }
  emit({ type: 'suggestions', items: run.emittedSuggestions });

  run.emitDone();
}
