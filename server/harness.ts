import { videoPrompt } from './exec/youtube.ts';
import { requestedOutputs } from '../src/shared/a2uiPresentation.ts';
import { historyForEnterpriseScope } from '../src/shared/analysisCatalog.ts';
import { buildCognitivePromptBlocks } from './cognition.ts';
import { executeDagWorkflow, matchDagForPrompt } from './dagEngine.ts';
import { desktopDeviceList } from './desktopDeviceList.ts';
import { getDocumentContexts } from './docParser.ts';
import { getWorkbookSession } from './excelToSql.ts';
import { ONLY_PROMISES_NUDGE, ONLY_PROMISES_REPLY, onlyPromises } from './exec/workClaims.ts';
import { throwIfAborted } from './exec/abort.ts';
import { checkPages } from './harness/pageCheck.ts';
import { looksSourced, NEWS_NUDGE, planNews } from './harness/newsEvidence.ts';
import { prepareReading } from './harness/reading.ts';
import { readingGaps, wantsFullReview } from './exec/readingPlan.ts';
import { documentOutput, documentOutputs } from './exec/documentPlan.ts';
import { prepareReuse, recordQuery, reuseSummary } from './exec/queryReuse.ts';
import { runSplitAnalysis } from './harness/analysis.ts';
import { exportFinalDraft, runChapterDelivery } from './harness/chapters.ts';
import type { HarnessContext, HarnessParams } from './harness/context.ts';
import { finishRun, givenToModel, inventsPlantFigures, newsUnavailable } from './harness/finalAnswer.ts';
import { callStepModel } from './harness/modelCall.ts';
import {
  routeWithSmallModel,
  shouldBypassSmallModelRouter,
  wantsDeviceList,
  type SmallModelRoutingResult,
} from './harness/route.ts';
import { HarnessRun } from './harness/runState.ts';
import { describeModelAction, needsBoardStep, planStep } from './harness/step.ts';
import { runWebSearchCall } from './harness/contentTools.ts';
import { runToolCall } from './harness/toolDispatch.ts';
import { prefetchPlant } from './harness/plantPrefetch.ts';
import { selectToolsForWorkflow } from './harness/toolSelection.ts';
import { fixedBrandBodyCount, preparePptxRequest, type PptxRequest } from './pptxRequest.ts';
import { getEnabledSkills } from './skills.ts';
import { nativeRuntime } from './thinking.ts';
import { isProcessRouteDrawing } from './exec/router.ts';
import type { ModelReasoning } from './gateway.ts';
import { parseQueryArguments } from './world/tools.ts';
import { routeSources, routeArtifact } from './world/approvedRoute.ts';
import { hasConfiguredWorlds } from './world/index.ts';
import {
  claimsNoPlantData,
  MISSING_READ_NUDGE,
  PLAN_ANSWER_NOTICE,
  PLAN_ANSWER_NUDGE,
  asksAboutWorld,
  asksDatedOutput,
  looksLikeSkippedWorldTools,
  asksForParameters,
  asksNewsAndPlant,
  newsPart,
  asksSiteFact,
  findParametersNudge,
  NO_LOOKUP,
  noShiftNudge, partialReadNudge,
  UNREAD_FIGURES_NUDGE,
} from './world/planAnswer.ts';

/** 历史消息压缩：去掉已展示的可视化代码块，近两条保留更长 */
function compressHistoryTurn(text: string, idx: number, total: number): string {
  const isRecent = idx >= total - 2;
  const stripped = text.replace(
    /```(?:chart|chart-json|kpi|metrics|a2ui|table|insight|mermaid|composite|dashboard|json)\b[\s\S]*?```/gi,
    '\n[已展示内嵌可视化组件]\n'
  );
  const limit = isRecent ? 1200 : 480;
  if (stripped.length <= limit) return stripped;
  return `${stripped.slice(0, limit)}…（历史内容已精简）`;
}

/** 由代码检索一次新闻，结果按模型自己调用工具的样子写进对话 */
async function searchNews(ctx: HarnessContext, run: HarnessRun, query: string): Promise<void> {
  const call = { id: `call_news_${Date.now()}`, name: 'web_search', args: { query } };
  run.newsSearchTried = true;
  run.conversation.push({ role: 'assistant', text: '', assistantToolCalls: [call] });
  await runWebSearchCall({
    call, stepCount: run.stepCount, emit: ctx.emit, conversation: run.conversation, prompt: query,
    // 按新闻流程取原始片段，省掉一次摘要模型调用
    routeDecision: { workflow: 'news_search' },
    collectedSources: run.collectedSources, settings: ctx.settings, params: ctx.params, recordUsage: run.recordUsage,
  });
  run.newsSearched = run.collectedSources.length > 0;
}

/**
 * 模型没有任何来源就写新闻时的处理。返回 'retry' 再走一步，'stop' 已给出如实答复，undefined 不需要处理。
 * 有对话历史时原话常常不完整（“那国外的呢”），先提醒模型自己写检索词；其余直接由代码检索，不多花一次模型调用。
 */
async function correctNews(ctx: HarnessContext, run: HarnessRun, answer: string, reasoning?: ModelReasoning): Promise<'retry' | 'stop' | undefined> {
  const { news } = ctx;
  // 带附件时不催促检索：回答多半依据附件，对不上的编号和日期在收尾时处理
  if (run.collectedSources.length || (news.guard !== 'whole' && news.guard !== 'part') || ctx.tables.length + ctx.docs.length > 0) return undefined;
  if (!news.explicit && !looksSourced(answer, givenToModel(ctx, run))) return undefined;
  const canSearch = ctx.enabledTools.includes('web_search');
  const searched = run.conversation.some((m) => m.role === 'tool' && m.toolName === 'web_search');
  const followUp = ctx.params.history.length > 0 || !news.query;
  if (canSearch && !searched && followUp && !run.newsNudged && run.stepCount < ctx.maxSteps) {
    run.newsNudged = true;
    run.conversation.push({ role: 'assistant', text: answer, assistantReasoning: reasoning });
    run.conversation.push({ role: 'user', text: NEWS_NUDGE });
    return 'retry';
  }
  if (canSearch && news.query && !run.newsSearchTried) {
    // 编造的回答不写进对话，避免模型照着它再写一遍
    await searchNews(ctx, run, news.query);
    if (run.newsSearched) return 'retry';
  }
  if (news.guard !== 'whole') return undefined;
  run.finalAnswerText = newsUnavailable(run);
  return 'stop';
}

/** 多轮工具循环；模型调用失败且无法继续时返回 false（错误事件已发出） */
async function runToolLoop(ctx: HarnessContext, run: HarnessRun): Promise<boolean> {
  const { prompt, emit, signal, routeDecision, output, outputs, pptxRequest, fixedBrand, longDelivery, maxSteps } = ctx;
  // 最多两次成功的能力发现延后升级，仍沿用原来的总步数上界。
  const discovery = new Set<string>();
  // 同时问新闻和工厂：新闻由代码先检索一次。交给模型时，步数常被其中一半用完，另一半没查就作答
  if (!ctx.deviceList && ctx.enabledTools.includes('web_search') && ctx.enabledTools.includes('world_query') &&
      !run.collectedSources.length && !ctx.news.private && asksNewsAndPlant(prompt)) {
    await searchNews(ctx, run, newsPart(prompt));
    if (ctx.enabledTools.includes('world_list')) await prefetchPlant(ctx, run);
  } else if (!ctx.deviceList && !ctx.routeSources && routeDecision.workflow === 'general_qa' && !run.worldToolCalled &&
      ctx.tables.length + ctx.docs.length === 0 && !ctx.contextConfig?.desktopCanvas && !NO_LOOKUP.test(prompt) &&
      ctx.enabledTools.includes('world_list') && ctx.enabledTools.includes('world_query') && asksSiteFact(prompt) && asksDatedOutput(prompt)) {
    // 只问自己工厂某几天或上一班的产量：同样先读好，不让模型猜班次和日期
    await prefetchPlant(ctx, run);
  }
  while (run.stepCount < maxSteps + (run.escalated ? 3 : discovery.size) || (run.boardStep = needsBoardStep(ctx, run))) {
    throwIfAborted(signal);
    run.stepCount++;
    const stepTraceId = `trace_model_${run.stepCount}_${Date.now()}`;
    const actionText = describeModelAction(routeDecision.workflow, run.stepCount, run.lastSqlRows.length > 0);
    emit({
      type: 'step',
      step: run.stepCount,
      maxSteps,
      traceId: stepTraceId,
      phase: 'model',
      modelId: run.activeEndpoint.modelId,
      runtime: nativeRuntime(run.activeEndpoint, run.activeTier),
      status: `${actionText}（${run.activeEndpoint.modelId}）`,
    });

    const step = await planStep(ctx, run);
    const modelResp = await callStepModel(ctx, run, step, stepTraceId);
    if (modelResp === 'synthesize') break;
    if (modelResp === 'retry') continue;
    if (modelResp === 'failed') return false;

    if (modelResp.toolCalls.length === 0) {
      if (pptxRequest && !run.emittedPptx && !run.nudgedPptx && run.stepCount < maxSteps) {
        run.nudgedPptx = true;
        run.conversation.push({ role: 'assistant', text: modelResp.text, assistantReasoning: modelResp.reasoning });
        run.conversation.push({ role: 'user', text: 'PPTX 尚未生成。请直接调用 create_artifact。' });
        continue;
      }
      const corrected = await correctNews(ctx, run, modelResp.text || '', modelResp.reasoning);
      if (corrected === 'retry') continue;
      if (corrected === 'stop') break;
      // 各班产量已由代码读好，回答里却没有任何一班：工厂这一半漏了，提醒一次
      // 不看日期（新闻里也有）；太短的班次名如 A、B 会撞上普通文字，也不作数
      if (run.prefetchedShifts.length && run.newsSearchTried && !run.planNudged && run.stepCount < maxSteps &&
          !run.prefetchedShifts.some((v) => v.length > 2 && (modelResp.text || '').includes(v)) &&
          !/\d\s*件|达成率|合格|当班|上一班/.test(modelResp.text || '')) {
        run.planNudged = true;
        run.conversation.push({ role: 'assistant', text: modelResp.text, assistantReasoning: modelResp.reasoning });
        run.conversation.push({ role: 'user', text: '工厂部分还没有回答。上面 shift_role 标明的班次数据已经读到，请把新闻和工厂两部分一起完整写出。' });
        continue;
      }
      // 能力发现不等于业务读取。未查即答空和只写计划共用一次纠正机会。
      const hasFiles = ctx.tables.length + ctx.docs.length > 0;
      const answer = modelResp.text || '';
      const missingRead = !run.worldReadAttempted && !hasFiles && routeDecision.workflow === 'general_qa' &&
        step.stepTools.some(t => t === 'world_query' || t === 'world_observe') &&
        claimsNoPlantData(answer);
      // 同时问新闻和工厂、只查了新闻就作答，也算没查
      const skipped = step.stepTools.includes('world_list') && !run.worldToolCalled &&
        (looksLikeSkippedWorldTools(answer) || asksNewsAndPlant(prompt));
      const invented = inventsPlantFigures(ctx, run, answer);
      const noLookup = NO_LOOKUP.test(prompt);
      if (onlyPromises(answer, prompt) && !run.emittedArtifact && !run.emittedSurface) {
        if (run.planNudged || run.stepCount >= maxSteps + (run.escalated ? 3 : 0)) { run.finalAnswerText = ONLY_PROMISES_REPLY; break; }
        run.planNudged = true;
        run.conversation.push({ role: 'assistant', text: answer, assistantReasoning: modelResp.reasoning });
        run.conversation.push({ role: 'user', text: ONLY_PROMISES_NUDGE });
        continue;
      }
      if (invented && !run.planNudged && run.stepCount < maxSteps + (run.escalated ? 3 : 0)) {
        run.planNudged = true;
        run.conversation.push({ role: 'assistant', text: answer, assistantReasoning: modelResp.reasoning });
        run.conversation.push({ role: 'user', text: run.worldReadOk ? partialReadNudge([...run.unfinishedReads]) : run.noShiftNote ? noShiftNudge(run.noShiftNote) : UNREAD_FIGURES_NUDGE });
        continue;
      }
      // 需要的产线、班次、日期能自己查到，却停下来向用户要：提醒一次去查
      const couldRead = !run.worldReadAttempted && !hasFiles && !!run.parameterSource && step.stepTools.includes('world_query') &&
        asksForParameters(answer) && asksSiteFact(prompt);
      if (couldRead && !noLookup && !run.planNudged && run.stepCount < maxSteps + (run.escalated ? 3 : 0)) {
        run.planNudged = true;
        run.conversation.push({ role: 'assistant', text: answer, assistantReasoning: modelResp.reasoning });
        run.conversation.push({ role: 'user', text: findParametersNudge(run.parameterSource) });
        continue;
      }
      // 代码已查明没有班次可读时，“没有记录”就是正确答案，不算没查（noShiftNote）
      if ((missingRead || skipped) && !run.noShiftNote && !noLookup && asksAboutWorld(prompt, hasFiles)) {
        if (!run.planNudged && run.stepCount < maxSteps + (run.escalated ? 3 : 0)) {
          run.planNudged = true;
          run.conversation.push({ role: 'assistant', text: modelResp.text, assistantReasoning: modelResp.reasoning });
          run.conversation.push({ role: 'user', text: missingRead ? MISSING_READ_NUDGE : PLAN_ANSWER_NUDGE });
          continue;
        }
        run.finalAnswerText = missingRead
          ? '本轮未实际读取外部系统的业务记录，无法确认是否有数据。'
          : `${PLAN_ANSWER_NOTICE}\n\n${modelResp.text || ''}`;
        break;
      }
      run.finalAnswerText = modelResp.text || '';
      break;
    }

    run.conversation.push({
      role: 'assistant',
      text: modelResp.text,
      assistantToolCalls: modelResp.toolCalls,
      geminiRawContent: modelResp.geminiRawContent,
      // DeepSeek 思考模式要求把推理内容随工具调用一起回传（仅留在本循环内，不外传）
      assistantReasoning: modelResp.reasoning,
    });

    if (ctx.routeSources) {
      // 一个查询绑定一张图，拒绝并行拼接、越阶段调用和其他输出通道。
      const [call] = modelResp.toolCalls;
      if (modelResp.toolCalls.length !== 1 || call.argsError || call.name !== step.stepTools[0]) break;
      if (run.routeDiagram) {
        await runToolCall(ctx, run, step, { ...call, args: routeArtifact(run.routeDiagram, call.args.diagram) });
        break;
      }
      if (!ctx.routeSources.some(s => s.world_id === call.args.world_id && s.operation === call.args.operation)) break;
      const args = parseQueryArguments(call.args);
      const codes = prompt.split(/[^a-zA-Z0-9._/-]+/);
      if (!args.ok || ![args.value.route_id, args.value.revision].every(v => typeof v === 'string' && v && codes.includes(v))) break;
      await runToolCall(ctx, run, step, call);
      if (!run.routeDiagram) break;
      continue;
    }
    for (const call of modelResp.toolCalls) await runToolCall(ctx, run, step, call);
    // 仅单次、单文件的短简报无警告交付后停止，保留多工具和纠错流程。
    const [only] = modelResp.toolCalls;
    if (step.brief && outputs.length === 1 && modelResp.toolCalls.length === 1 &&
        only.name === 'create_artifact' && only.args.brief != null) {
      const result = run.conversation.at(-1)?.toolResult as { ok?: boolean; warnings?: unknown[] } | undefined;
      if (result?.ok && !result.warnings?.length) break;
    }

    if (fixedBrand && run.emittedPptx) break;
    if (longDelivery && run.emittedArtifact && output === 'html' && outputs.length < 2) break;

    // If emit_report_ui succeeded in this step (and no SQL failed), conclude directly without wasting another full-context LLM turn
    if (run.emittedSurface && modelResp.toolCalls.some((c) => c.name === 'emit_report_ui') && run.sqlErrorCount === 0) {
      if (modelResp.text && modelResp.text.trim()) {
        run.finalAnswerText = modelResp.text.trim();
      } else {
        run.finalAnswerText = run.emittedInsightSummary
          ? '已完成数据查询与可视化分析，核心结论及交互图表已呈现在上方。'
          : '已完成数据查询与可视化分析，请查看上方交互图表。';
      }
      break;
    }

    if (ctx.settings.autoEscalate && !run.escalated && discovery.size < 2 && maxSteps >= 4 &&
        modelResp.toolCalls.every(c => c.name === 'world_list' || c.name === 'world_describe') &&
        run.conversation.slice(-modelResp.toolCalls.length).every(m =>
          m.role === 'tool' && (m.toolResult as {ok?: boolean})?.ok === true)) {
      discovery.add(JSON.stringify(modelResp.toolCalls.map(c => [c.name, c.args])));
    }
    if (!run.escalated && run.stepCount >= maxSteps + discovery.size) {
      run.tryEscalate(
        'step_budget_exceeded',
        `推理步数达到起步模型上限 (${maxSteps} 步)，交接强模型收口`
      );
    }
  }
  return true;
}

/** Native 一次运行：路由 → 分章写作 / DAG / 工具循环 → 收尾 */
export async function runHarnessSession(params: HarnessParams): Promise<void> {
  const { prompt, settings, contextConfig, emit, signal } = params;
  const workbookId = params.enterpriseAssets === 'none' ? undefined : params.workbookId;
  const docIds = params.enterpriseAssets === 'none' ? params.publicDocIds ?? [] : params.docIds ?? [];
  const enterpriseAssets = params.enterpriseAssets === 'none' ? 'none' : 'auto';
  const history = historyForEnterpriseScope(params.history, enterpriseAssets);

  const session = workbookId ? getWorkbookSession(workbookId) : null;
  const disabledSet = new Set(contextConfig?.disabledTables || []);
  const tables = (session?.tables || []).filter((t) => !disabledSet.has(t.tableName));
  const checkpoint = enterpriseAssets === 'none' ? undefined : params.checkpoint;
  const docs = checkpoint?.docs ?? getDocumentContexts(docIds);
  const enabledSkills = enterpriseAssets === 'none' ? [] : getEnabledSkills();
  const skipDag = enterpriseAssets === 'none' || settings.disableDag === true;

  if (!checkpoint && await desktopDeviceList(params)) return;

  const run = new HarnessRun(settings, emit);
  if (params.exportAs?.length) {
    await exportFinalDraft({ params, prompt, settings, emit, signal, docs }, run, { history, checkpoint, exportAs: params.exportAs });
    return;
  }

  // Step 0: Intent & skill routing
  const routeT0 = Date.now();
  emit({
    type: 'step',
    step: 0,
    maxSteps: Math.max(1, Math.min(8, settings.maxSteps || 4)),
    traceId: 'trace_route',
    phase: 'route',
    modelId: settings.lightweight.modelId,
    runtime: nativeRuntime(settings.lightweight, 'lightweight'),
    status: `正在路由（${settings.lightweight.modelId}）`,
  });

  const routeDrawing = isProcessRouteDrawing(prompt);
  const deviceList = !routeDrawing && enterpriseAssets !== 'none' && !workbookId && !docs.length && !params.checkpoint &&
    (settings.maxSteps || 4) >= 4 &&
    wantsDeviceList(prompt) && hasConfiguredWorlds() &&
    !shouldBypassSmallModelRouter(prompt, tables, docs, enabledSkills, history.length, skipDag);
  const fullReview = !!(docs.length || docIds?.length) && (params.siteReview || wantsFullReview(prompt)) && !routeDrawing;
  const fileRequest = documentOutputs(prompt).length > 0;
  if (fullReview && !params.siteReview) {
    const gaps = readingGaps(docs, docIds);
    if (gaps.length) {
      emit({ type: 'error', message: '全文审查未完成，已停止成稿。' + gaps.join('；') });
      return;
    }
  }
  const routeDecision: SmallModelRoutingResult = fullReview && !fileRequest
    ? { workflow: 'document_qa', matchedSkillIds: ['doc-context-reader'], reason: '按顺序分批通读附件并校验覆盖率' }
    : routeDrawing
    ? { workflow: 'artifact_creation', matchedSkillIds: [], reason: '核实工艺路线后绘图' }
    : deviceList
    ? { workflow: 'general_qa', matchedSkillIds: [], reason: '设备清单先只读查询，生成可加入桌面的表格' }
    : await routeWithSmallModel({
        timeouts: settings.timeouts,
        endpoint: settings.lightweight,
        prompt, tables, docs, skills: enabledSkills,
        historyCount: history.length, skipDag, signal,
      });
  if (fullReview && fileRequest && routeDecision.workflow !== 'artifact_creation') {
    routeDecision.workflow = 'artifact_creation';
  }
  run.recordUsage(settings.lightweight, 'lightweight', routeDecision.usage);

  // 附件按用户实际带的算，解析失败的也算；这时代码不拿原话去联网
  const news = planNews(prompt, routeDecision.workflow,
    tables.length + docs.length > 0 || !!params.workbookId || !!params.docIds?.length || !!params.publicDocIds?.length, history.length > 0);
  if (news.offline && routeDecision.workflow === 'news_search') {
    // 新闻流程的指令要求“必须先检索”，不能联网时改走对应的普通流程
    routeDecision.workflow = docs.length ? 'document_qa' : tables.length ? 'excel_sql_analysis' : 'general_qa';
    routeDecision.matchedSkillIds = docs.length ? ['doc-context-reader'] : tables.length ? ['excel-sql-analytics'] : [];
    routeDecision.reason = news.declined ? '按要求不联网，直接回答' : '处理已给出的内容，不联网';
  }

  const matchedSkills = enabledSkills.filter((s) =>
    routeDecision.matchedSkillIds.includes(s.id)
  );
  // A/B 对照：工具集仍按"命中的技能"计算（保持两侧一致），只是不把技能指令文本注入系统提示
  const promptSkills = settings.disableSkillInstructions ? [] : matchedSkills;
  // 对照实验说明：写进路由原因，让过程日志（以及评测模型）看得到"原本会命中什么、这次被关掉了什么"
  const experimentNotes: string[] = [];
  if (settings.disableSkillInstructions) {
    experimentNotes.push(
      `已关闭技能指令注入${matchedSkills.length ? `，原本命中：${matchedSkills.map((s) => s.name).join('、')}` : ''}`
    );
  }
  if (skipDag && enterpriseAssets !== 'none') {
    const wouldMatch = matchDagForPrompt(prompt, tables, docs);
    experimentNotes.push(`已关闭 DAG${wouldMatch ? `，原本会命中「${wouldMatch.name}」` : ''}`);
  }
  const experimentNote = experimentNotes.length ? `（对照实验：${experimentNotes.join('；')}）` : '';
  const enabledTools = selectToolsForWorkflow(
    routeDecision.workflow,
    matchedSkills,
    tables.length > 0,
    prompt,
    enterpriseAssets,
    tables.length + docs.length > 0,
  ).filter((t) => t !== 'web_search' || !news.offline);
  const output = documentOutput(prompt);
  const outputs = documentOutputs(prompt);
  let pptxRequest: PptxRequest | undefined;
  if (routeDecision.workflow === 'artifact_creation' && enabledTools.includes('create_artifact') && (!output || output === 'presentation')) {
    try {
      pptxRequest = await preparePptxRequest(prompt, docs);
    } catch (error) {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      return;
    }
  }

  emit({
    type: 'route',
    intent: routeDecision.workflow,
    tier: run.activeTier,
    provider: run.activeEndpoint.provider,
    modelId: run.activeEndpoint.modelId,
    reason: routeDecision.reason + experimentNote,
    matchedSkills: promptSkills.map((s) => s.name),
    matchedBuiltinSkills: promptSkills.filter((s) => s.builtIn).map((s) => s.id),
    usage: routeDecision.usage,
    durationMs: Date.now() - routeT0,
  });

  const cognitiveBlocks = enterpriseAssets === 'none' ? {
    stableHeader: '', dynamicMemoryBlock: '',
    stats: { memoryCount: 0, memoryTokensEst: 0, soulTokensEst: 0, tasteRulesCount: 0 },
  } : buildCognitivePromptBlocks({
    queryText: prompt,
    workbookId: session?.workbookId,
    workbookName: session?.fileName,
  });

  emit({
    type: 'cognitive_context',
    memoryCount: cognitiveBlocks.stats.memoryCount,
    memoryTokensEst: cognitiveBlocks.stats.memoryTokensEst,
    soulTokensEst: cognitiveBlocks.stats.soulTokensEst,
    tasteRulesCount: cognitiveBlocks.stats.tasteRulesCount,
  });

  const ctx: HarnessContext = {
    params, prompt, settings, contextConfig, emit, signal, enterpriseAssets, workbookId, session, tables, docs,
    enabledSkills, promptSkills, routeDecision, enabledTools, news, output, outputs, pptxRequest, cognitiveBlocks, deviceList,
    fixedBrand: tables.length === 0 ? fixedBrandBodyCount(pptxRequest) : undefined,
    longDelivery: routeDecision.workflow === 'artifact_creation' && docs.reduce((n, d) => n + d.fullText.length, 0) > 14000,
    // 同时问新闻和工厂要查的更多，多给两步
    maxSteps: Math.max(1, Math.min(8, (settings.maxSteps || 4) + (enabledTools.includes('world_query') && asksNewsAndPlant(prompt) ? 2 : 0))),
    sqlErrorThreshold: Math.max(1, Math.min(5, settings.sqlErrorThreshold || 2)),
  };

  if (routeDrawing) {
    const simulation = /仿真|模拟/;
    ctx.routeSimulation = simulation.test(requestedOutputs(prompt, simulation).chartText) && !/正式|已批准/.test(prompt);
    ctx.routeSources = enterpriseAssets === 'none' ? [] : await routeSources(ctx.routeSimulation);
    run.conversation = [{ role: 'user', text: prompt }];
    if (ctx.routeSources.length && !await runToolLoop(ctx, run)) return;
    emit({ type: 'text_delta', delta: run.emittedArtifact
      ? `已按${run.routeDiagram!.title}（${run.routeDiagram!.subtitle}）生成工艺图。`
      : run.routeDiagram ? '已核实路线，但未能生成工艺图。'
        : ctx.routeSimulation ? '未取得对应的仿真路线，请确认仿真绑定、路线编号和版本。'
        : '未取得可核验的已批准工艺路线，未生成工艺图。请确认已接入工艺数据源，并指定路线编号和版本。' });
    run.emitDone();
    return;
  }

  if (params.siteReview && !docs.length) {
    emit({ type: 'text_delta', delta: '网站正文已不可用，未完成通读。请刷新文档。' });
    run.emitDone();
    return;
  }
  if (params.siteReview && !await prepareReading(ctx, run, true)) return;
  if (await runChapterDelivery(ctx, run, { history, checkpoint, matchedSkills, skipDag, disabledSet })) return;

  const canRead = ['document_qa', 'general_qa'].includes(routeDecision.workflow) ||
    (routeDecision.workflow === 'artifact_creation' && docs.some(d => d.web));
  if (!params.siteReview && (fullReview || (canRead && docs.reduce((n, d) => n + d.fullText.length, 0) > 14000))) {
    if (!await prepareReading(ctx, run, fullReview)) return;
  }
  if (['document_qa', 'general_qa'].includes(routeDecision.workflow)) await checkPages(ctx, run);
  if (!ctx.pageEvidence && !ctx.reading && await runSplitAnalysis(ctx, run, { history, matchedSkills, disabledSet })) return;

  // 追问合并重做：沿用旧任务查到的数据（隔离模式不带；设备清单有自己的取数步骤，不带世界数据）
  const reused = await prepareReuse(enterpriseAssets === 'none' ? undefined : params.reusedQueries, {
    prompt, workbookId, disabledTables: disabledSet, world: !deviceList && hasConfiguredWorlds(),
  });
  for (const r of reused.records) recordQuery(params.queryLog, r);
  if (reused.block) {
    const traceId = `trace_reuse_${Date.now()}`;
    emit({ type: 'step', step: 0, maxSteps: 0, phase: 'route', traceId, status: '正在沿用上一版的查询结果' });
    emit({ type: 'step_done', traceId, ok: true, durationMs: 0, detail: reuseSummary(reused.counts) });
    if (reused.sources.length) emit({ type: 'sources', items: reused.sources });
  }

  // Execute multi-stage DAG state machine directly if matched（A/B 对照关闭 DAG 时跳过）
  const matchedDag = skipDag || routeDecision.workflow !== 'custom_skill' ? null : matchDagForPrompt(prompt, tables, docs);
  if (matchedDag) {
    await executeDagWorkflow({
      dag: matchedDag,
      prompt,
      workbookId,
      workbookName: session?.fileName,
      tables,
      docs,
      history,
      settings,
      contextConfig,
      emit,
      signal,
      reused,
      queryLog: params.queryLog,
    });
    return;
  }

  run.adoptReused(reused);
  const historyWindow = Math.max(2, Math.min(30, contextConfig?.historyWindow || 6));
  const recentHistory = history.slice(-historyWindow);
  const userText = videoPrompt(prompt, docs, params.videoDocId);
  run.conversation = [
    ...(checkpoint?.draft || checkpoint?.notes ? [{ role: 'user' as const,
      text: '上次未完成的资料，仅供续写，请重新交付完整文件。\n' + (checkpoint.notes ?? '') + '\n' + (checkpoint.draft ?? '').slice(-6000) }] : []),
    ...(reused.block ? [{ role: 'user' as const, text: reused.block }] : []),
    ...recentHistory.map((h, idx) => ({
      role: h.role,
      text: compressHistoryTurn(h.content, idx, recentHistory.length),
    })),
    { role: 'user', text: enterpriseAssets === 'none' ? `${userText}\n\n[本轮不使用企业资产。不得根据历史回答补入企业数据，也不得请求外部世界。]` : userText },
  ];

  // Standalone attachment visualizations can use a single grounded HTML generation.
  const htmlOnly = /分析|精读|总结|梳理|解读|综述|review|analy[sz]e/i.test(prompt) && ctx.readingDelivery && ctx.output === 'html' && ctx.outputs.length === 1 &&
    !tables.length && !params.siteReview && !ctx.pageEvidence && !/联网|搜索|检索网站/.test(prompt) &&
    enabledTools.includes('create_artifact') && !matchedSkills.some(s => !s.builtIn);
  if (htmlOnly || await runToolLoop(ctx, run)) await finishRun(ctx, run, recentHistory);
}
