import { boundaryNotes, changeNotes } from '../exec/semanticEvidence.ts';
import { readingReport, reportInstruction, referenceGap } from './readingReport.ts';
import { runCreateArtifactCall } from './contentTools.ts';
import { nativeBudget } from '../exec/dagBudget.ts';
import { evidenceGuide } from './seriesEvidence.ts';
import { createReviewer, reviewDelivery } from './factDelivery.ts';
import { planContext } from './contextBudget.ts';
import { writingForCall } from '../cognition.ts';
/** 主循环结束后的收尾：补最终回答、补查询明细、核对下载链接、给出追问建议。 */
import type { StreamEvent } from '../../src/shared/types.ts';
import { scrubDeadArtifactLinks } from '../artifactLinks.ts';
import { getStoredArtifact } from '../artifacts.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { correctFalseClaims } from '../exec/workClaims.ts';
import { generateFollowUps } from '../followUps.ts';
import { invokeGatewayModel, writingInstruction } from '../gateway.ts';
import { nativeRuntime } from '../thinking.ts';
import { hasInlineVisual, normalizeA2UIComponents } from './a2ui.ts';
import type { HarnessContext, HarnessParams } from './context.ts';
import { cleanCitations, dropUnsourced, looksSourced, noNewsReply, OFFLINE_NEWS_NOTICE, PARTIAL_NEWS_NOTICE } from './newsEvidence.ts';
import { buildHarnessSystemPrompt } from './prompts.ts';
import type { HarnessRun } from './runState.ts';
import { asksGeneral, asksSiteFact, countFigures, inventsDataSet, NO_LOOKUP, statesPlantRecords, noShiftReply, partialReadNotice, UNREAD_FIGURES_NOTICE, UNREAD_FIGURES_REPLY, unsupportedFigures } from '../world/planAnswer.ts';

/**
 * 问的是自己工厂的现场数据，这一轮却一次都没读成功，回答里还出现了来路不明的业务数值：判为编造。
 * 只读到一部分也算：关键查询因参数有误没读成，模型却直接写出了结果。
 * 实测 9B 会不调工具直接写出整套产量、停机和工单，并注明“数据来源于 MES”。
 * 给过模型的内容（提问、历史、记忆、工具结果）里有的数字不算；带附件、查过表或附带桌面读数时不判断。
 */
export function inventsPlantFigures(ctx: HarnessContext, run: HarnessRun, text: string): boolean {
  if ((run.worldReadOk && !run.unfinishedReads.size) || !ctx.enabledTools.includes('world_query') || run.lastSqlRows.length ||
      ctx.tables.length + ctx.docs.length > 0 || ctx.contextConfig?.desktopCanvas ||
      countFigures(ctx.prompt) > 1 || NO_LOOKUP.test(ctx.prompt)) return false;
  const given = givenFigures(ctx, run);
  if (!asksSiteFact(ctx.prompt) && (asksGeneral(ctx.prompt) || !statesPlantRecords(text, given))) return false;
  return unsupportedFigures(text, given);
}

const TABLE_ROW = /^\s*\|.+\|/m;
/**
 * 模型把表格写在带工具调用的那一步，最后只回一句“上表即为最终结果”，用户就看不到表。把那张表补回来。
 * 只取读到业务数据之后、带工具调用的那一步：没读数据就写的、被提醒退回的，都可能是编的
 */
function restoreTable(run: HarnessRun): string {
  const text = run.finalAnswerText;
  if (TABLE_ROW.test(text) || !/上表|上面(?:的|这张)?表|以上表格|如上表/.test(text)) return text;
  const read = run.conversation.findIndex((m) => m.role === 'tool' && m.toolName === 'world_query' && (m.toolResult as { ok?: boolean } | undefined)?.ok);
  const table = read < 0 ? undefined : run.conversation.slice(read)
    .filter((m) => m.role === 'assistant' && m.assistantToolCalls?.length && TABLE_ROW.test(m.text ?? '')).at(-1);
  return table?.text ? `${table.text.trim()}\n\n${text}` : text;
}

/** 给过模型、可以作为数值依据的内容。不能用整个 conversation：里面有本轮模型自己刚写的数字 */
function givenFigures(ctx: HarnessContext, run: HarnessRun): string {
  return [ctx.prompt, ...(ctx.params.history ?? []).map((h) => h.content), ctx.params.rollingSummary ?? '',
    ctx.contextConfig?.customInstructions ?? '', ctx.cognitiveBlocks.dynamicMemoryBlock,
    ...run.conversation.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.toolResult ?? '')),
  ].join('\n');
}


/** 回答里说数据缺口已经记录或登记。“缺口”也指欠产数量（“计划已登记，缺口 45 件”），那种不算 */
export const claimsGapRecorded = (text: string) =>
  /缺口[^。；，,\d\n]{0,8}已经?(?:被)?(?:记录|登记)|已经?(?:把|将)?[^。；，,\d\n]{0,6}(?:记录|登记)(?:为|了|到)?(?:这个|该|此|一个|一条|上述|以上|相关)?(?:数据)?缺口(?!\s*\d)/.test(text);

/** 给过模型的内容（提问、历史、附件、工具结果），用来判断回答里的日期有没有依据。不含模型本轮自己写的话 */
export function givenToModel(ctx: HarnessContext, run: HarnessRun): string {
  return [userText(ctx), ...run.conversation.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.toolResult ?? ''))].join('\n');
}
const userText = (ctx: HarnessContext) =>
  [ctx.prompt, ...ctx.params.history.map((h) => h.content), ctx.params.rollingSummary ?? '', ...ctx.docs.map((d) => d.fullText)].join('\n');

/** 一条来源都没有时的答复，按检索的实际情况说明原因 */
export function newsUnavailable(run: HarnessRun): string {
  const searches = run.conversation.filter((m) => m.role === 'tool' && m.toolName === 'web_search');
  const ok = searches.some((m) => (m.toolResult as { ok?: boolean } | undefined)?.ok);
  return noNewsReply(!searches.length ? 'skipped' : ok ? 'empty' : 'failed');
}

/** 交付前核对新闻：没有来源就不把带日期、带引用的内容当结果；留下的 [n] 都对得上真实来源 */
function verifyNews(ctx: HarnessContext, run: HarnessRun): void {
  const { news } = ctx;
  if (news.guard === 'none' && !run.newsSearchTried) return;
  const given = givenToModel(ctx, run);
  const sourced = run.collectedSources.length > 0;
  if (!sourced && news.guard === 'whole' && (news.explicit || looksSourced(run.finalAnswerText, given))) {
    run.finalAnswerText = newsUnavailable(run);
    return;
  }
  // 混问由小模型路由到其他流程时，guard 是 none，但代码已试着检索过，同样只去掉新闻部分
  if (!sourced && (news.guard === 'part' || news.guard === 'none')) {
    const kept = dropUnsourced(run.finalAnswerText, given, !ctx.docs.length && !ctx.tables.length);
    if (kept.removed || news.explicit || news.guard === 'none') run.finalAnswerText = `${PARTIAL_NEWS_NOTICE}\n\n${kept.text}`.trim();
  }
  if (news.declined && looksSourced(run.finalAnswerText, given)) run.finalAnswerText = `${OFFLINE_NEWS_NOTICE}\n\n${run.finalAnswerText}`;
  // 要求检索时，历史回答里的旧编号不能沿用；处理用户给出的文字时，原有编号照留
  const mark = news.guard === 'mark' || news.private;
  const cleaned = cleanCitations(run.finalAnswerText, run.collectedSources, mark ? userText(ctx) : '', !mark);
  run.finalAnswerText = cleaned.text;
  // 引用全是编的：把真实来源列出来
  if (sourced && cleaned.removed && !/\[\d+\]/.test(cleaned.text)) run.newsSearched = true;
}

function streamTextChunks(text: string, emit: (ev: StreamEvent) => void) {
  if (!text) return;
  const chunkSize = 18;
  for (let i = 0; i < text.length; i += chunkSize) {
    emit({ type: 'text_delta', delta: text.slice(i, i + chunkSize) });
  }
}

function htmlDelivery(ctx: HarnessContext) {
  return ctx.enabledTools.includes('create_artifact') && ctx.readingDelivery && ctx.output === 'html' && ctx.outputs.length === 1;
}

export function summaryRequest(ctx: HarnessContext, run: HarnessRun, reading = ctx.reading) {
  if (ctx.readingDelivery && !reading) throw Error('全文证据缺失，已停止汇总。');
  const {prompt, contextConfig, tables, docs, promptSkills, routeDecision, cognitiveBlocks} = ctx;
  const systemInstruction = buildHarnessSystemPrompt({
    tools: [],
    tables,
    docs,
    reading,
    queryText: prompt,
    workflow: routeDecision.workflow,
    matchedSkills: htmlDelivery(ctx) ? promptSkills.filter(s => !s.builtIn) : promptSkills,
    contextConfig,
    cognitiveStableHeader: cognitiveBlocks.stableHeader,
    cognitiveMemoryBlock: cognitiveBlocks.dynamicMemoryBlock,
  }) + (run.series.active ? '\n' + evidenceGuide : '');
  const messages = [...run.conversation, {role: 'user' as const,
    text: htmlDelivery(ctx) ? reportInstruction(ctx.readingDelivery!.count)
      : '请基于上述已执行的工具结果和上下文，直接用精炼的中文完成最终总结与说明。证据不足时说明缺口，不得编造。'}];
  return {systemInstruction,messages};
}

/** 没有正文、看板和文件时，再调一次模型写最终回答；失败或空回答时抛错，让任务如实失败 */
async function synthesizeAnswer(ctx: HarnessContext, run: HarnessRun, retry = ''): Promise<string> {
  const { settings, emit, signal, maxSteps } = ctx;
  const synthTraceId = `trace_synth_${Date.now()}`;
  const synthT0 = Date.now();
  let charged = false;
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
    const writing = ctx.enterpriseAssets === 'none' ? undefined : writingForCall(ctx.prompt, 'native', { delivery: !!(ctx.output || ctx.pptxRequest) });
    const factor = run.inputFactors.get(run.activeEndpoint) ?? 1;
    const desired = htmlDelivery(ctx) ? 8192 : 4096;
    let {systemInstruction, messages} = summaryRequest(ctx, run);
    const guidance = retry ? '\n上轮' + retry + '。请根据完整证据重新生成报告，补充对应原文分析，不得只追加批号。' : '';
    systemInstruction += guidance;
    const fit = (remaining: number) => planContext(messages, writingInstruction(systemInstruction, writing), [], remaining, false,
      undefined, undefined, factor);
    const remaining = () => (ctx.params.tokenLimit ?? Infinity) - run.totalUsage.totalTokens;
    if (run.totalUsage.totalTokens && ctx.params.tokenLimit != null) {
      nativeBudget()?.provision((fit(Infinity)?.input ?? 0) + desired);
    }
    let plan = fit(remaining());
    if (ctx.readingDelivery && (!plan || plan.maxOutputTokens < desired)) {
      for (const room of [8000, 5400, 3600, 2200, 1200]) {
        const packed = ctx.readingDelivery.compact(room);
        if (!packed || packed.length >= (ctx.reading?.length ?? 0)) continue;
        const candidate = summaryRequest(ctx, run, packed);
        candidate.systemInstruction += guidance;
        const next = planContext(candidate.messages, writingInstruction(candidate.systemInstruction, writing), [], remaining(), false,
          undefined, undefined, factor);
        if (!next || (plan && next.maxOutputTokens <= plan.maxOutputTokens)) continue;
        ({systemInstruction, messages} = candidate);
        plan = next;
        if (plan.maxOutputTokens >= desired) break;
      }
    }
    if (!plan) throw new Error('剩余 Token 预算无法容纳总结请求，请缩小查询范围');
    const synthResp = await invokeGatewayModel({
      jsonMode: !!htmlDelivery(ctx),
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
    const truncated = ctx.readingDelivery && synthResp.finishReason === 'length';
    let gap = '';
    if (htmlDelivery(ctx) && !truncated && synthResp.text?.trim()) {
      try { gap = referenceGap(synthResp.text,ctx.readingDelivery!.count); }
      catch { gap = '结构化报告格式错误'; }
    }
    const failure = truncated ? '最终交付内容被截断，未完成成稿。' : !synthResp.text?.trim() ? '模型没有给出最终回答' : gap;
    // Charge synthesis before file review can consume any remaining budget.
    emit({ type: 'step_done', traceId: synthTraceId, usage: synthResp.usage,
      durationMs: Date.now() - synthT0, contextEstimate: plan.estimate, ok: !failure,
      detail: failure ? '最终回答生成失败：' + failure : ctx.readingDelivery ? '已汇总全部 ' + ctx.readingDelivery.count + ' 批证据' : '已完成最终总结生成' });
    charged = true;
    throwIfAborted(signal);
    if (gap && !retry) return synthesizeAnswer(ctx, run, gap);
    if (failure) throw Error(failure);
    if (htmlDelivery(ctx)) {
      const check = createReviewer(ctx, run);
      const content = await readingReport(synthResp.text, ctx.readingDelivery!.sources, check.review, async fields => {
        const reviewed = await check.reviewMany(fields);
        if (ctx.auditReading) emit({ type: 'reading_progress', checks: ctx.auditReading(reviewed.join('\n')) });
        return reviewed;
      }, changeNotes(ctx.docs,ctx.prompt), boundaryNotes(ctx.docs), check.order);
      const title = content.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '长文分析';
      const result = await runCreateArtifactCall({
        call: { id: synthTraceId, name: 'create_artifact', args: { format: 'html', title, content } },
        params: ctx.params, output: ctx.output, outputs: ctx.outputs, pptxRequest: undefined,
        emit, stepCount: run.stepCount + 1, conversation: run.conversation,
        factSource: { prompt: ctx.prompt, docs: ctx.docs, external: run.conversation.some(m => m.role === 'tool') },
      });
      if (!result.emittedArtifact) throw Error('HTML 文件生成失败。');
      run.emittedArtifact = true;
    }
    return run.emittedArtifact ? '已生成 HTML 文件，可预览或下载。' : synthResp.text;
  } catch (error) {
    // 取消按取消处理；其他失败（限流、超时、空回答）如实让任务失败，用户可以重试
    throwIfAborted(signal);
    const reason = error instanceof Error ? error.message : String(error);
    if (!charged) emit({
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
    } else if (longDelivery && !htmlDelivery(ctx)) {
      run.finalAnswerText = '未生成可下载文件。';
    } else {
      run.finalAnswerText = await synthesizeAnswer(ctx, run);
    }
  }

  // 纠正过一次仍然编造：没有任何依据就不显示这些数字；历史、提问或联网结果可能是依据时只加提醒
  run.finalAnswerText = restoreTable(run);
  if (inventsPlantFigures(ctx, run, run.finalAnswerText)) {
    const maybeGrounded = run.worldReadOk || run.collectedSources.length > 0 || ((countFigures(ctx.prompt) > 0 ||
      (ctx.params.history ?? []).some((h) => countFigures(h.content) > 0)) && !inventsDataSet(run.finalAnswerText, givenFigures(ctx, run)));
    run.finalAnswerText = maybeGrounded ? `${run.worldReadOk ? partialReadNotice([...run.unfinishedReads]) : UNREAD_FIGURES_NOTICE}\n\n${run.finalAnswerText}` : run.noShiftNote ? noShiftReply(run.noShiftNote) : UNREAD_FIGURES_REPLY;
  }

  // 代码已查明没有班次可读，回答却没提（例如只答了新闻）：把查明的结论补上
  if (run.noShiftNote && !run.emittedArtifact && !/未知|未登记|查不到|缺失|不存在|(?:没有|无)(?:任何|可读的?)?(?:登记|记录|班次|数据|产量)/.test(run.finalAnswerText)) {
    run.finalAnswerText += `\n\n${noShiftReply(run.noShiftNote)}`;
  }

  verifyNews(ctx, run);

  // 新闻检索过却一条都没引用：把来源原样列出，不让这一半悄悄漏掉
  if (run.newsSearched && !run.emittedArtifact && !/\[\d+\]/.test(run.finalAnswerText)) {
    run.finalAnswerText += '\n\n## 新闻检索结果\n模型没有整理新闻部分，下面是检索到的原始来源，未经核实：\n' +
      run.collectedSources.slice(0, 8).map((s) => `- [${s.title.replace(/[[\]]/g, '')}](${s.url})`).join('\n');
  }

  // 说记了缺口，本轮却没有记录成功：更正，免得用户以为已经有人跟进
  if (ctx.enabledTools.includes('world_query') && ctx.docs.length + ctx.tables.length === 0 && claimsGapRecorded(run.finalAnswerText) && !run.conversation.some((m) => m.role === 'tool' && m.toolName === 'record_gap' && (m.toolResult as { ok?: boolean } | undefined)?.ok)) {
    run.finalAnswerText += '\n\n> 更正：本轮没有记录数据缺口。需要跟进时，请让我记录这个缺口。';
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

  // 没有文件也没有看板，却说报告改好了、导出了：如实更正，不让用户等一份不存在的文件
  if (!run.emittedArtifact && !run.emittedSurface && !hasInlineVisual(run.finalAnswerText)) run.finalAnswerText = correctFalseClaims(run.finalAnswerText, ctx.prompt);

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
