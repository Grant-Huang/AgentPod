import { reviewDelivery } from './factDelivery.ts';
/** 执行模型发起的一次工具调用：先过阶段限制和对照实验的写入拦截，再交给对应工具。 */
import type { SkillToolId } from '../../src/shared/types.ts';
import { COMPARE_BLOCK_NOTICE, isWriteBlockedInCompare, summarizeBlockedWrite } from '../compareGuard.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { WORLD_TOOL_NAMES, type WorldToolName } from '../world/index.ts';
import {
  runCreateDagCall,
  runImportSkillCall,
  runInstallSkillCall,
  runProposeSoulUpdateCall,
  runSaveMemoryCall,
  runUpdateDagCall,
  runUpdateSkillCall,
} from './assetTools.ts';
import { runCreateArtifactCall, runRecordGapCall, runWebSearchCall } from './contentTools.ts';
import type { HarnessContext } from './context.ts';
import { runReportUiCall, runSqlCall, runWorldCall } from './dataTools.ts';
import type { HarnessRun } from './runState.ts';
import type { StepPlan } from './step.ts';
import type { ToolCall } from './toolContext.ts';

export async function runToolCall(
  ctx: HarnessContext,
  run: HarnessRun,
  { phase, stepTools, brief }: StepPlan,
  call: ToolCall,
): Promise<void> {
  const { prompt, settings, emit, signal, enterpriseAssets, workbookId, session, routeDecision, output, outputs, pptxRequest, deviceList, params } = ctx;
  throwIfAborted(signal);
  if (deviceList && !stepTools.includes(call.name as SkillToolId)) {
    run.conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name,
      toolResult: { ok: false, error: '当前步骤不支持此工具，请按本轮可用工具读取数据。' } });
    return;
  }
  if (phase !== 'prepare' && call.name !== 'create_artifact') {
    run.conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name,
      toolResult: { ok: false, error: '资料准备预算已用完，请生成文件。' } });
    return;
  }
  // 对照实验里的写入类操作一律不执行（白名单、默认拒绝）：记下"本想做什么"，告诉模型已禁用并继续
  if (isWriteBlockedInCompare(call.name)) {
    const blockedTraceId = `trace_blocked_${run.stepCount}_${Date.now()}_${Math.random()}`;
    const summary = summarizeBlockedWrite(call.name, call.args);
    emit({
      type: 'tool_call',
      step: run.stepCount,
      traceId: blockedTraceId,
      tool: call.name as SkillToolId,
      purpose: '对照实验：写入操作已拦截',
    });
    emit({
      type: 'tool_result',
      step: run.stepCount,
      traceId: blockedTraceId,
      tool: call.name as SkillToolId,
      ok: true,
      blockedWrite: summary,
      detail: `对照实验中未执行，也不会保存：${summary}`,
      durationMs: 0,
    });
    run.conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: call.name,
      toolResult: { ok: false, blockedByCompare: true, error: COMPARE_BLOCK_NOTICE },
    });
    return;
  }
  const toolCall = { call, stepCount: run.stepCount, emit, conversation: run.conversation };
  if (call.name === 'run_sql' && workbookId) {
    await runSqlCall(ctx, run, call, workbookId);
  } else if (call.name === 'web_search') {
    // 不只是收起工具：弱模型会调用没给它的工具。用户给出的文字不能整段当作检索词发出去
    const query = String(call.args.query ?? '').trim();
    const refused = ctx.news.offline ? '本轮不联网。请直接根据用户给出的内容回答，不要编造来源。'
      : ctx.news.private && (!query || query.length > 80) ? '检索词要简短：只写主题和时间，不要粘贴用户给出的文字。' : '';
    if (refused) {
      run.conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, toolResult: { ok: false, error: refused } });
      return;
    }
    await runWebSearchCall({ ...toolCall, prompt, routeDecision, collectedSources: run.collectedSources, settings, params, recordUsage: run.recordUsage });
  } else if (call.name === 'create_artifact') {
    const review = ctx.docs.length && !run.lastSqlRows.length ? reviewDelivery(ctx, run, true) : undefined;
    const external = run.conversation.some(m => m.role === 'tool' &&
      (m.toolName === 'run_sql' || m.toolName === 'web_search' || WORLD_TOOL_NAMES.includes(m.toolName as WorldToolName)));
    const reviewed: string[] = [];
    const made = await runCreateArtifactCall({ ...toolCall, params, output, outputs, pptxRequest, brief,
      factSource: { prompt, docs: ctx.docs, external },
      prepareReview: review?.prepare,
      afterReview: () => {
        if (reviewed.length && ctx.auditReading) emit({ type:'reading_progress', checks:ctx.auditReading(reviewed.join('\n')) });
      },
      review: review && ctx.auditReading ? async text => {
        const result = await review(text);
        reviewed.push(result);
        return result;
      } : review,
    });
    run.emittedArtifact ||= made.emittedArtifact;
    run.emittedPptx ||= made.emittedPptx;
  } else if (call.name === 'install_skill') {
    await runInstallSkillCall({ ...toolCall });
  } else if (call.name === 'import_skills_sh') {
    await runImportSkillCall({ ...toolCall, prompt, activeEndpoint: run.activeEndpoint });
  } else if (call.name === 'update_skill') {
    await runUpdateSkillCall({ ...toolCall });
  } else if (call.name === 'create_dag') {
    await runCreateDagCall({ ...toolCall, prompt, activeEndpoint: run.activeEndpoint });
  } else if (call.name === 'update_dag') {
    await runUpdateDagCall({ ...toolCall });
  } else if (call.name === 'save_memory') {
    await runSaveMemoryCall({ ...toolCall, session });
  } else if (call.name === 'propose_soul_update') {
    await runProposeSoulUpdateCall({ ...toolCall });
  } else if (WORLD_TOOL_NAMES.includes(call.name as WorldToolName)) {
    await runWorldCall(ctx, run, call);
  } else if (call.name === 'record_gap') {
    await runRecordGapCall({ ...toolCall, enterpriseAssets, gapEvidence: run.gapEvidence });
  } else if (call.name === 'emit_report_ui') {
    await runReportUiCall(ctx, run, call);
  }
}
