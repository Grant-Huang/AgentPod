import { desktopDeviceList } from './desktopDeviceList.ts';
import { writeChapters } from './exec/chapterWriter.ts';
import { announce, gatherMaterials, stillValid, type MaterialContext } from './exec/materials.ts';
import { matchSourceWriting, stagesFromDag } from './exec/sourceDag.ts';
import { sumUsage } from '../src/shared/tokenUsage.ts';
import { nativeRuntime } from './thinking.ts';
import type {
  A2UIComponent,
  A2UISurface,
  GatewaySettings,
  GroundSource,
  IntentKind,
  ModelEndpointConfig,
  ModelTokenRecord,
  SessionContextConfig,
  SkillToolId,
  StreamEvent,
  TableProfile,
  TokenUsage,
  UploadedDocumentContext,
} from '../src/shared/types.ts';
import { getStoredArtifact } from './artifacts.ts';
import { editFinal } from './exec/finalEdit.ts';
import { resolveContextWindow } from './modelContext.ts';
import { scrubDeadArtifactLinks } from './artifactLinks.ts';
import { BOARD_IN_TEXT, findBrokenComponents } from './boardCheck.ts';
import { buildCognitivePromptBlocks } from './cognition.ts';
import { executeDagWorkflow, listAllDags, matchDagForPrompt } from './dagEngine.ts';
import { getDocumentContexts } from './docParser.ts';
import { fixedBrandBodyCount, pptxRequestHint, preparePptxRequest, type PptxRequest } from './pptxRequest.ts';
import { TaskAbortedError, throwIfAborted } from './exec/abort.ts';
import { createStreamProgress, describeStreamProgress } from './modelStream.ts';
import {
  deliveryPhase,
  chapterBudget,
  documentBrief,
  documentOutput,
  documentOutputs,
  FILE_FORMAT,
  type FileFormat,
  writingPlan,
} from './exec/documentPlan.ts';
import { COMPARE_BLOCK_NOTICE, isWriteBlockedInCompare, summarizeBlockedWrite } from './compareGuard.ts';
import { looksLikeSkippedWorldTools, PLAN_ANSWER_NOTICE, PLAN_ANSWER_NUDGE, WORLD_PROMPT_RE } from './world/planAnswer.ts';
import {
  GapEvidenceCollector,
  hasConfiguredWorlds,
  ReferenceLedger,
  runWorldTool,
  worldReadDetail,
  WORLD_TOOL_NAMES,
  type WorldToolName,
} from './world/index.ts';
import { SnapshotLedger } from './world/snapshotLedger.ts';
import { historyForEnterpriseScope } from '../src/shared/analysisCatalog.ts';
import { TimeSliceLedger } from './world/timeSliceLedger.ts';
import { prepareReuse, recordQuery, reuseSummary, worldRecord, type QueryRecord } from './exec/queryReuse.ts';
import { executeReadOnlySql, getWorkbookSession } from './excelToSql.ts';
import { GatewayHttpError, type GatewayTurnMessage, invokeGatewayModel, PROVIDER_CATALOG } from './gateway.ts';
import { getEnabledSkills } from './skills.ts';
import {
  runInstallSkillCall,
  runImportSkillCall,
  runUpdateSkillCall,
  runCreateDagCall,
  runUpdateDagCall,
  runSaveMemoryCall,
  runProposeSoulUpdateCall,
} from './harness/assetTools.ts';
import {
  runWebSearchCall,
  runCreateArtifactCall,
  runRecordGapCall,
} from './harness/contentTools.ts';
import {
  routeWithSmallModel,
  shouldBypassSmallModelRouter,
  wantsDeviceList,
  type SmallModelRoutingResult,
} from './harness/route.ts';
import { buildHarnessSystemPrompt, buildSchemaPrompt } from './harness/prompts.ts';
import { selectToolsForWorkflow } from './harness/toolSelection.ts';
import { hasInlineVisual, normalizeA2UIComponents } from './harness/a2ui.ts';

function buildFallbackSuggestions(
  tables: TableProfile[],
  docs: UploadedDocumentContext[],
  workflow: IntentKind
): string[] {
  if (workflow === 'news_search') {
    return [
      '把刚才搜到的新闻要点整理成一份可下载的 Markdown 简报',
      '针对其中最核心的行业变化，生成一份 5 页汇报 PPTX',
    ];
  }
  if (workflow === 'artifact_creation') {
    return [
      '基于当前生成的内容再衍生一份不同格式的文件（如 DOCX 或 HTML）',
      '根据本次历史会话写一段结构化工作总结',
    ];
  }
  if (workflow === 'session_summary') {
    return [
      '将这份历史会话总结导出为可下载的 Markdown 或 Word 文档',
      '把总结里的重点行动项转成一份汇报 PPTX',
    ];
  }
  if (docs.length > 0) {
    return [
      `提炼 ${docs[0].fileName} 的核心观点并生成一份可下载的 PPTX 演示文稿`,
      `把 ${docs[0].fileName} 整理为结构化 Markdown 摘要文档`,
    ];
  }
  if (tables.length >= 2) {
    return [
      `按细分维度联动对比 ${tables[0].tableName} 与 ${tables[1].tableName} 的关键差异`,
      `把当前分析结果生成一份可下载的 Word 报告或 PPTX 汇报`,
    ];
  }
  return [
    '搜索今日 AI 与科技领域重要新闻并整理成简报',
    '根据本次历史会话写一段结构化总结文字',
  ];
}

function streamTextChunks(text: string, emit: (ev: StreamEvent) => void) {
  if (!text) return;
  const chunkSize = 18;
  for (let i = 0; i < text.length; i += chunkSize) {
    emit({ type: 'text_delta', delta: text.slice(i, i + chunkSize) });
  }
}

export async function runHarnessSession(params: {
  tokenLimit?: number;
  feedback?: (progress?: string) => string;
  checkpoint?: import('./exec/runner.ts').ChatInput['checkpoint'];
  /** 追问合并重做时旧任务的产出摘要 */
  previous?: string;
  saveDraft?: (content: string) => void;
  /** 只用 checkpoint 里的定稿导出这些格式 */
  exportAs?: FileFormat[];
  /** 导出前先在定稿上做局部修改 */
  editFinal?: { confirmed: boolean };
  /** 旧任务留下的查询记录 / 本次成功查询的记录处（见 exec/queryReuse.ts） */
  reusedQueries?: QueryRecord[];
  queryLog?: QueryRecord[];
  workbookId?: string;
  docIds?: string[];
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  emit: (ev: StreamEvent) => void;
  /** 取消/超时/预算信号：在每轮模型调用与每次工具调用前检查，抛出 TaskAbortedError */
  signal?: AbortSignal;
  /** none：本轮不使用企业资产，服务端去掉世界工具，并丢掉历史里的助手回答 */
  enterpriseAssets?: 'auto' | 'none';
  /** 上游路由（如 Direct）传递给 Native 的交接摘要 */
  handoffContext?: string;
  /** 早期对话的滚动结构化摘要 */
  rollingSummary?: string;
}) {
  const { prompt, settings, contextConfig, emit, signal } = params;
  const workbookId = params.enterpriseAssets === 'none' ? undefined : params.workbookId;
  const docIds = params.enterpriseAssets === 'none' ? [] : params.docIds ?? [];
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
  const totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const breakdownMap = new Map<string, ModelTokenRecord>();
  const recordUsage = (
    endpoint: ModelEndpointConfig,
    tier: 'lightweight' | 'escalation',
    usage?: TokenUsage
  ) => {
    if (!usage) return;
    Object.assign(totalUsage, sumUsage(totalUsage, usage));
    const key = `${endpoint.provider}:${endpoint.modelId}:${tier}`;
    const existing = breakdownMap.get(key) || {
      provider: endpoint.provider,
      modelId: endpoint.modelId,
      tier,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      calls: 0,
    };
    Object.assign(existing, sumUsage(existing, usage));
    existing.calls += 1;
    breakdownMap.set(key, existing);
  };

  let activeTier: 'lightweight' | 'escalation' = 'lightweight';
  // Native 起步模型：单独配置了 native 就用它，否则沿用轻量档。
  // 档位仍记为 lightweight（思考默认关闭、本地地址按轻量档解析，35B 例外见 localAddressTier）。
  const baseEndpoint: ModelEndpointConfig = settings.native?.modelId?.trim() ? settings.native : settings.lightweight;
  let activeEndpoint: ModelEndpointConfig = baseEndpoint;
  let escalated = false;
  // 升级后的强模型本身不可用（如已下线 → 404）时，最多回退到轻量端点重试一次
  let fellBackToLightweight = false;

  const finish = (steps: number) => emit({type:'done', totalSteps:steps, sqlExecutions:0, escalated:false, activeProvider:activeEndpoint.provider,
    activeModel:activeEndpoint.modelId, usage:totalUsage.totalTokens ? totalUsage : undefined, usageBreakdown:Array.from(breakdownMap.values())});

  // 沿用定稿导出：不需要路由和取材，也不改正文
  if (params.exportAs?.length) {
    // 含业务系统数据的定稿不落盘，重启后重试会走到这里
    if (!checkpoint?.draft) throw new Error('上一份定稿已失效，请重新发送原来的写作要求');
    const [format, ...extras] = params.exportAs;
    const sourceDocs = [...docs, ...(checkpoint.materials?.docs ?? [])];
    let draft = checkpoint.draft;
    let editNote: string | undefined;
    if (params.editFinal) {
      const edited = await editFinal({ prompt, history, draft, docs: sourceDocs, confirmed: params.editFinal.confirmed, settings, endpoint: baseEndpoint,
        emit, signal, record: (u, endpoint, tier) => recordUsage(endpoint, tier, u) });
      if (edited.kind === 'held') {
        // 没有改动就不出文件，按普通回答结束
        emit({ type: 'route', intent: 'document_qa', tier: activeTier, provider: activeEndpoint.provider, modelId: activeEndpoint.modelId,
          reason: '核实后没有修改定稿', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
        emit({ type: 'text_delta', delta: edited.message });
        if (edited.suggestion) emit({ type: 'suggestions', items: [edited.suggestion] });
        finish(1);
        return;
      }
      ({ draft, note: editNote } = edited);
    }
    const plan = { ...JSON.parse(draft.slice(draft.indexOf('\n') + 1)).plan, format, extras };
    emit({ type: 'route', intent: 'artifact_creation', tier: activeTier, provider: activeEndpoint.provider, modelId: activeEndpoint.modelId,
      reason: editNote ? '在上一份定稿上局部修改' : '沿用上一份定稿，只换格式', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
    // 改过的定稿等文件出来之后才写回断点：中途失败重试时，仍从没改过的定稿开始
    let latest = draft;
    const steps = await writeChapters({
      plan, prompt, docs: sourceDocs, settings, endpoint: baseEndpoint, emit, signal, exportOnly: true, editNote,
      draft, save: editNote ? (s) => { latest = s; } : params.saveDraft, context: '',
      remaining: () => (params.tokenLimit ?? chapterBudget(plan).maxTokens) - totalUsage.totalTokens,
      record: (u, endpoint, tier) => recordUsage(endpoint, tier, u),
    });
    if (editNote) params.saveDraft?.(latest);
    finish(steps);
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

  const deviceList = enterpriseAssets !== 'none' && !workbookId && !docs.length && !params.checkpoint &&
    (settings.maxSteps || 4) >= 4 &&
    wantsDeviceList(prompt) && hasConfiguredWorlds() &&
    !shouldBypassSmallModelRouter(prompt, tables, docs, enabledSkills, history.length, skipDag);
  const routeDecision: SmallModelRoutingResult = deviceList
    ? { workflow: 'general_qa', matchedSkillIds: [], reason: '设备清单先只读查询，生成可加入桌面的表格' }
    : await routeWithSmallModel({
        timeouts: settings.timeouts,
        endpoint: settings.lightweight,
        prompt, tables, docs, skills: enabledSkills,
        historyCount: history.length, skipDag, signal,
      });
  recordUsage(settings.lightweight, 'lightweight', routeDecision.usage);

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
  );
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
    tier: activeTier,
    provider: activeEndpoint.provider,
    modelId: activeEndpoint.modelId,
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
    workbookName: session?.fileName,
  });

  emit({
    type: 'cognitive_context',
    memoryCount: cognitiveBlocks.stats.memoryCount,
    memoryTokensEst: cognitiveBlocks.stats.memoryTokensEst,
    soulTokensEst: cognitiveBlocks.stats.soulTokensEst,
    tasteRulesCount: cognitiveBlocks.stats.tasteRulesCount,
  });

  // 有资料 + 交付讲稿/报告：按原文写作 DAG 的节点配置分步执行；未匹配则用普通分章写作
  const source = matchSourceWriting({ prompt, docs, tables: tables.length, maxSteps: settings.maxSteps, disabled: skipDag });
  const plan = source?.plan ?? writingPlan(prompt, docs, tables.length, settings.maxSteps);
  if (plan && !matchedSkills.some(s => !s.builtIn) && routeDecision.workflow === 'artifact_creation' && enabledTools.includes('create_artifact') &&
      !isWriteBlockedInCompare('create_artifact')) {
    // 先取材、再写作：各来源的素材与附件合成同一份资料清单，写作器不区分来源
    const sourcing: MaterialContext | undefined = plan.gather && {
      kinds: plan.gather, isolated: enterpriseAssets === 'none', prompt, docs, settings, endpoint: settings.lightweight, toolEndpoint: baseEndpoint,
      workbookId, workbookName: session?.fileName, tables, disabledTables: [...disabledSet], schema: buildSchemaPrompt(tables, contextConfig?.tableNotes),
      worldIds: contextConfig?.desktopWorldIds, emit, signal, queryLog: params.queryLog,
      record: (u, endpoint, tier) => recordUsage(endpoint, tier, u),
    };
    let materials = sourcing && checkpoint?.materials;
    if (sourcing && materials?.docs.length && await stillValid(materials, sourcing)) announce(materials, sourcing);
    else if (sourcing) {
      const outdated = materials;
      materials = await gatherMaterials(sourcing);
      if (checkpoint) {
        // 素材换了，据旧素材提取的要点和章节就不能续用
        if (outdated || materials.docs.length) checkpoint.draft = undefined;
        // 存进断点：重试和追问重做不必重新取材；失败的取材不存，重试时再取
        checkpoint.materials = materials.docs.length ? materials : undefined;
      }
    }
    const steps = await writeChapters({
      plan, prompt, docs: [...docs, ...(materials?.docs ?? [])], sourceNotes: materials?.notes, settings, endpoint: baseEndpoint, emit, signal,
      stages: source && stagesFromDag(source.dag, settings, baseEndpoint), draft: checkpoint?.draft, save: params.saveDraft,
      context: [params.previous?.slice(0, 1500), cognitiveBlocks.stableHeader, cognitiveBlocks.dynamicMemoryBlock,
        enterpriseAssets === 'none' ? '' : params.rollingSummary,
        ...history.slice(-2).map(h=>h.content.slice(-500))].filter(Boolean).join('\n').slice(0,3000),
      feedback: params.feedback,
      // 用户改过的内置技能在分章路径同样生效
      rules: promptSkills.filter(s => s.overriddenBuiltIn).map(s => s.instructions).join('\n\n'),
      remaining: () => (params.tokenLimit ?? chapterBudget(plan).maxTokens) - totalUsage.totalTokens,
      record: (u, endpoint, tier) => recordUsage(endpoint, tier, u),
    });
    finish(steps);
    return;
  }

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

  const compressHistoryTurn = (text: string, idx: number, total: number): string => {
    const isRecent = idx >= total - 2;
    const stripped = text.replace(
      /```(?:chart|chart-json|kpi|metrics|a2ui|table|insight|mermaid|composite|dashboard|json)\b[\s\S]*?```/gi,
      '\n[已展示内嵌可视化组件]\n'
    );
    const limit = isRecent ? 1200 : 480;
    if (stripped.length <= limit) return stripped;
    return `${stripped.slice(0, limit)}…（历史内容已精简）`;
  };

  const historyWindow = Math.max(2, Math.min(30, contextConfig?.historyWindow || 6));
  const recentHistory = history.slice(-historyWindow);
  const conversation: GatewayTurnMessage[] = [
    ...(checkpoint?.draft || checkpoint?.notes ? [{ role: 'user' as const,
      text: '上次未完成的资料，仅供续写，请重新交付完整文件。\n' + (checkpoint.notes ?? '') + '\n' + (checkpoint.draft ?? '').slice(-6000) }] : []),
    ...(reused.block ? [{ role: 'user' as const, text: reused.block }] : []),
    ...recentHistory.map((h, idx) => ({
      role: h.role,
      text: compressHistoryTurn(h.content, idx, recentHistory.length),
    })),
    { role: 'user', text: enterpriseAssets === 'none' ? `${prompt}\n\n[本轮不使用企业资产。不得根据历史回答补入企业数据，也不得请求外部世界。]` : prompt },
  ];

  const maxSteps = Math.max(1, Math.min(8, settings.maxSteps || 4));
  const sqlErrorThreshold = Math.max(1, Math.min(5, settings.sqlErrorThreshold || 2));

  let sqlErrorCount = 0;
  let sqlExecutions = 0;
  let stepCount = 0;
  let emittedSurface = false;
  /** 看板参数写坏过：这轮不再提供看板工具，改在正文里写组合看板 */
  let boardFailed = false;
  let emittedArtifact = false;
  let emittedPptx = false;
  let nudgedPptx = false;
  const fixedBrand = tables.length === 0 ? fixedBrandBodyCount(pptxRequest) : undefined;
  let emittedInsightSummary = '';
  let emittedSuggestions: string[] = [];
  let finalAnswerText = '';

  const failedSqlLog: string[] = [];
  let lastSqlRows: Record<string, string | number | null>[] = reused.sql?.rows ?? [];
  let lastSqlColumns: string[] = reused.sql?.columns ?? [];
  let lastSqlQuery: string | undefined = reused.sql?.query;
  const collectedSources: GroundSource[] = [...reused.sources];
  // 本轮分析里的世界调用证据：record_gap 要拿它核对"是不是真的查过、真的读不到"
  const gapEvidence = new GapEvidenceCollector();
  // world_query 的引用记录：只在这一次分析内有效（不持久化）；引用型参数只认本次分析里真正返回过的值
  const worldRefs = new ReferenceLedger();
  // 试算快照账本：世界按「产出快照的命名查询」返回的快照只存这里，模型只拿引用（见 docs/SCENARIO_SNAPSHOT_CONTRACT.md）
  const worldSnapshots = new SnapshotLedger();
  const worldTimeSlices = new TimeSliceLedger();
  const calendarStops = new Set<string>();
  // 本次分析里是否真的调用过世界工具；以及是否已对"只写计划不执行"重提示过（最多一次）
  let worldToolCalled = reused.usedWorld;
  let deviceStage: 'list' | 'describe' | 'read' | 'present' = 'list';
  let planNudged = false;

  const tryEscalate = (
    triggerReason: 'sql_error_threshold' | 'step_budget_exceeded' | 'provider_error',
    detail: string
  ): boolean => {
    if (escalated || !settings.autoEscalate) return false;
    const isSameModel =
      settings.escalation.provider === activeEndpoint.provider &&
      settings.escalation.modelId === activeEndpoint.modelId;
    if (isSameModel && triggerReason !== 'provider_error') {
      if (settings.escalation.provider !== 'gemini') return false;
    }

    const fromProvider = activeEndpoint.provider;
    const fromModel = activeEndpoint.modelId;

    escalated = true;
    activeTier = 'escalation';
    activeEndpoint = settings.escalation;

    const handoffSummary = [
      `升级触发原因: ${detail}`,
      failedSqlLog.length > 0 ? `失败 SQL 记录:\n${failedSqlLog.join('\n')}` : '',
      lastSqlQuery ? `最近一次成功查询: ${lastSqlQuery} (返回 ${lastSqlRows.length} 行)` : '',
    ]
      .filter(Boolean)
      .join('\n');

    emit({
      type: 'escalation',
      fromProvider,
      fromModel,
      toProvider: activeEndpoint.provider,
      toModel: activeEndpoint.modelId,
      reason: triggerReason,
      errorCount: sqlErrorCount,
      handoffSummary,
    });

    return true;
  };

  const describeModelAction = (workflow: IntentKind, stepNum: number, hasSql: boolean): string => {
    switch (workflow) {
      case 'excel_sql_analysis':
        return !hasSql ? '正在编排并生成数据查询' : '正在研判查询结果并编排分析';
      case 'news_search':
        return stepNum === 1 ? '正在编排联网检索词' : '正在整理检索信息并回答';
      case 'document_qa':
        return '正在解析文档并提炼结论';
      case 'artifact_creation':
        return '正在编排并生成文档产物';
      case 'session_summary':
        return '正在整理历史会话并提炼总结';
      case 'custom_skill':
        return '正在按匹配技能编排执行';
      case 'general_qa':
      default:
        return '正在推理与组织回答';
    }
  };

  const longDelivery = routeDecision.workflow === 'artifact_creation'
    && docs.reduce((n, d) => n + d.fullText.length, 0) > 14000;
  /** 步数用完、数据已查到、看板还没出：多走一步只出看板。它代替最后单独写总结的那次调用，不增加调用次数 */
  let boardStep = false;
  const needsBoardStep = () =>
    !boardStep &&
    routeDecision.workflow === 'excel_sql_analysis' &&
    enabledTools.includes('emit_report_ui') &&
    lastSqlRows.length > 0 &&
    !emittedSurface &&
    !emittedArtifact &&
    !boardFailed;
  while (stepCount < maxSteps + (escalated ? 3 : 0) || (boardStep = needsBoardStep())) {
    throwIfAborted(signal);
    stepCount++;
    const stepTraceId = `trace_model_${stepCount}_${Date.now()}`;
    const actionText = describeModelAction(routeDecision.workflow, stepCount, lastSqlRows.length > 0);
    emit({
      type: 'step',
      step: stepCount,
      maxSteps,
      traceId: stepTraceId,
      phase: 'model',
      modelId: activeEndpoint.modelId,
      runtime: nativeRuntime(activeEndpoint, activeTier),
      status: `${actionText}（${activeEndpoint.modelId}）`,
    });

    const allSkillsSummary =
      routeDecision.workflow === 'custom_skill'
        ? [
            '### 技能列表',
            ...enabledSkills.map(
              (s) => `- id: "${s.id}" | 名称: ${s.name} | 工具: [${s.tools.join(', ')}]`
            ),
            '### DAG 工作流列表',
            ...listAllDags().map(
              (d) =>
                `- id: "${d.id}" | 名称: ${d.name} | 状态:${d.enabled ? '启用' : '停用'} | 节点: [${d.nodes.map((n) => n.name).join(' -> ')}]`
            ),
          ].join('\n')
        : undefined;

    const phase = longDelivery ? deliveryPhase(totalUsage.totalTokens, params.tokenLimit ?? 80000) : 'prepare';
    const stepTools = enabledTools.filter((t) => {
      // 每步只声明下一步能用的工具，避免在发现来源时重复发送文件、报表等大段 schema。
      if (deviceList) {
        if (t === 'world_list') return deviceStage === 'list';
        if (t === 'world_describe') return deviceStage !== 'list';
        if (t === 'world_observe' || t === 'world_query' || t === 'record_gap') return deviceStage === 'read' || deviceStage === 'present';
        if (t === 'emit_report_ui') return deviceStage === 'present' && !emittedSurface && !boardFailed;
        return false;
      }
      if (phase !== 'prepare' && t !== 'create_artifact') return false;
      if (boardStep) return t === 'emit_report_ui';
      if (t === 'emit_report_ui') {
        if (emittedSurface || boardFailed) return false;
        if (routeDecision.workflow === 'excel_sql_analysis' && tables.length > 0 && lastSqlRows.length === 0 && stepCount === 1) {
          return false;
        }
      }
      return true;
    });

    // 文档问答：窗口和剩余预算放得下就给更多原文。每一步都会重发，所以按剩余额度的一部分计算，步数多了自动收回到摘录
    const docWindow = routeDecision.workflow === 'document_qa' && docs.length
      ? await resolveContextWindow(activeEndpoint, activeTier) : undefined;
    // 云端模型读不到窗口时按大窗口处理；本地服务读不到时窗口可能很小，仍用默认摘录
    const known = docWindow ?? (['local', 'custom'].includes(activeEndpoint.provider) ? 0 : 128_000);
    const docBudget = routeDecision.workflow === 'document_qa'
      ? Math.floor(Math.min(known - 12_000, ((params.tokenLimit ?? 80_000) - totalUsage.totalTokens) * 0.45) / 0.7) : undefined;

    const systemInstruction = buildHarnessSystemPrompt({
      docBudget,
      tools: stepTools,
      tables,
      docs: pptxRequest?.docs ?? (phase === 'finish' ? [] : docs),
      queryText: prompt,
      workflow: routeDecision.workflow,
      matchedSkills: promptSkills,
      contextConfig,
      allSkillsSummary,
      handoffContext: [
        params.handoffContext,
        escalated
          ? '已从轻量模型熔断升级，请严谨检查参数、SQLite 表名/列名与生成工具参数，准确完成任务。'
          : undefined,
      ]
        .filter(Boolean)
        .join('\n\n') || undefined,
      cognitiveStableHeader: cognitiveBlocks.stableHeader,
      cognitiveMemoryBlock: cognitiveBlocks.dynamicMemoryBlock,
      rollingSummary: enterpriseAssets === 'none' ? undefined : params.rollingSummary,
    }) + (deviceList ? '\n当前只做设备明细。先列出来源，再确认可用操作，然后只读查询。已有结果就用 emit_report_ui 输出 table，说明来源、时间和覆盖范围。缺失字段标明未提供，无数据则说明原因，不编造。用户可选「加入工作桌面」，不要声称已创建或启用桌面。' : '') + (phase === 'prepare' ? '' : phase === 'write' ? '\n资料准备预算已用完，现在调用 create_artifact 生成文件，标明资料缺口。' : '\n立即生成精简完整文件并结束。\n' + documentBrief(docs, 2000))
      + (outputs.length > 1 ? `\n用户要多种格式：${outputs.filter((k) => k !== 'xlsx').map((k) => FILE_FORMAT[k]).join('、')}。每种各调用一次 create_artifact，内容保持一致。${outputs.includes('xlsx') ? '这个流程不能生成 Excel 文件，请在回复里如实说明。' : ''}` : '')
      + (boardStep ? '\n查询步数已用完。现在用 emit_report_ui 一次写全看板，或直接用文字回答；数字只用上面已查到的结果，没查到的写明“未查到”。' : '')
      + (pptxRequest ? `\n## 本次 PPTX 交付要求\n${pptxRequestHint(pptxRequest)}` : '')
      + (fixedBrand ? `\n本次工具使用 deck.cover、deck.body（恰好 ${fixedBrand} 个正文页）和 deck.closing，按原稿顺序填写，无需 layout。每页只使用该页的资料。每行最多三个区块，流程超过五步则分两行。用 cards 承载案例，用 flow 表达节点和关系，用 banner 写一句话。已有来源的指标与客户标志会自动放入同页。` : '');

    const modelT0 = Date.now();
    let modelResp;
    // 进度快照：调用被任务总超时中止时，用它说明当时是“没有任何数据”还是“一直有数据但太慢”
    const callProgress = createStreamProgress();
    try {
      modelResp = await invokeGatewayModel({
        timeouts: settings.timeouts,
        endpoint: activeEndpoint,
        tier: activeTier,
        systemInstruction: [systemInstruction,params.feedback?.('第 ' + stepCount + ' 步')].filter(Boolean).join('\n'),
        messages: conversation,
        allowTools: stepTools.length > 0,
        enabledTools: stepTools,
        fixedBrandBodyCount: fixedBrand,
        // 透传取消信号：用户点"停止"时立即中止进行中的请求（含 429 的 Retry-After 等待）
        signal,
        progress: callProgress,
      });
      recordUsage(activeEndpoint, activeTier, modelResp.usage);
      emit({
        type: 'step_done',
        traceId: stepTraceId,
        detail:
          modelResp.toolCalls.length > 0
            ? `调度工具: ${modelResp.toolCalls.map((c) => c.name).join(', ')}`
            : '已完成回答组织',
        usage: modelResp.usage,
        durationMs: Date.now() - modelT0,
      });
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
      if (!boardFailed && lastSqlRows.length > 0 && err instanceof GatewayHttpError && err.rejectedTool === 'emit_report_ui') {
        boardFailed = true;
        conversation.push({ role: 'user', text: `看板参数没有通过服务商校验，没有显示。${BOARD_IN_TEXT}` });
        continue;
      }
      if (
        tryEscalate(
          'provider_error',
          `${PROVIDER_CATALOG[activeEndpoint.provider]?.label ?? '未知服务商'} 调用异常: ${msg}`
        )
      ) {
        continue;
      }
      // 已处于升级模型却仍失败（典型：升级模型已下线，404 model_not_found）：回退到轻量端点再试一次，
      // 而不是让整轮对话直接报错。轻量端点若是 429 会在网关层按 Retry-After 原地等待重试。
      if (
        escalated &&
        !fellBackToLightweight &&
        err instanceof GatewayHttpError &&
        (err.isModelUnavailable || err.isRateLimited)
      ) {
        fellBackToLightweight = true;
        const failed = activeEndpoint;
        activeTier = 'lightweight';
        activeEndpoint = baseEndpoint;
        emit({
          type: 'escalation',
          fromProvider: failed.provider,
          fromModel: failed.modelId,
          toProvider: activeEndpoint.provider,
          toModel: activeEndpoint.modelId,
          reason: 'provider_error',
          errorCount: sqlErrorCount,
          handoffSummary: `升级模型 ${failed.modelId} 不可用（${err.status}），已回退到起步模型继续完成回答；请在设置中检查升级模型。`,
        });
        continue;
      }
      emit({ type: 'error', message: msg });
      return;
    }

    if (modelResp.toolCalls.length === 0) {
      if (pptxRequest && !emittedPptx && !nudgedPptx && stepCount < maxSteps) {
        nudgedPptx = true;
        conversation.push({ role: 'assistant', text: modelResp.text, assistantReasoning: modelResp.reasoning });
        conversation.push({ role: 'user', text: 'PPTX 尚未生成。请直接调用 create_artifact，使用 deck 对象，避免手写 JSON 字符串。' });
        continue;
      }
      // 世界工具在工具面上、本次分析一次都没调、回答却像"计划/否认"：这不是答案（issue #79 会话 B）。
      // 先重提示一次让模型直接执行；仍不执行就如实标注，绝不把没执行的计划当成外部系统的数据。
      const worldOnSurface = stepTools.includes('world_list');
      if (
        worldOnSurface &&
        !worldToolCalled &&
        WORLD_PROMPT_RE.test(prompt) &&
        looksLikeSkippedWorldTools(modelResp.text || '')
      ) {
        if (!planNudged && stepCount < maxSteps + (escalated ? 3 : 0)) {
          planNudged = true;
          conversation.push({ role: 'assistant', text: modelResp.text, assistantReasoning: modelResp.reasoning });
          conversation.push({ role: 'user', text: PLAN_ANSWER_NUDGE });
          continue;
        }
        finalAnswerText = `${PLAN_ANSWER_NOTICE}\n\n${modelResp.text || ''}`;
        break;
      }
      finalAnswerText = modelResp.text || '';
      break;
    }

    conversation.push({
      role: 'assistant',
      text: modelResp.text,
      assistantToolCalls: modelResp.toolCalls,
      geminiRawContent: modelResp.geminiRawContent,
      // DeepSeek 思考模式要求把推理内容随工具调用一起回传（仅留在本循环内，不外传）
      assistantReasoning: modelResp.reasoning,
    });

    for (const call of modelResp.toolCalls) {
      throwIfAborted(signal);
      if (deviceList && !stepTools.includes(call.name as SkillToolId)) {
        conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name,
          toolResult: { ok: false, error: '当前步骤不支持此工具，请按本轮可用工具读取数据。' } });
        continue;
      }
      if (phase !== 'prepare' && call.name !== 'create_artifact') {
        conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name,
          toolResult: { ok: false, error: '资料准备预算已用完，请生成文件。' } });
        continue;
      }
      // 对照实验里的写入类操作一律不执行（白名单、默认拒绝）：记下"本想做什么"，告诉模型已禁用并继续
      if (isWriteBlockedInCompare(call.name)) {
        const blockedTraceId = `trace_blocked_${stepCount}_${Date.now()}_${Math.random()}`;
        const summary = summarizeBlockedWrite(call.name, call.args);
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: blockedTraceId,
          tool: call.name as SkillToolId,
          purpose: '对照实验：写入操作已拦截',
        });
        emit({
          type: 'tool_result',
          step: stepCount,
          traceId: blockedTraceId,
          tool: call.name as SkillToolId,
          ok: true,
          blockedWrite: summary,
          detail: `对照实验中未执行，也不会保存：${summary}`,
          durationMs: 0,
        });
        conversation.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: call.name,
          toolResult: { ok: false, blockedByCompare: true, error: COMPARE_BLOCK_NOTICE },
        });
        continue;
      }
      const toolCall = { call, stepCount, emit, conversation };
      if (call.name === 'run_sql' && workbookId) {
        const sql = String(call.args.sql || '');
        const purpose = String(call.args.purpose || '正在执行 SQL 查询');
        const toolTraceId = `trace_sql_${stepCount}_${Date.now()}_${Math.random()}`;
        sqlExecutions++;

        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'run_sql',
          sql,
          purpose,
        });

        const sqlRes = await executeReadOnlySql(workbookId, sql);
        if (sqlRes.ok) {
          lastSqlRows = sqlRes.rows;
          lastSqlColumns = sqlRes.columns;
          lastSqlQuery = sql;
          recordQuery(params.queryLog, { kind: 'sql', at: Date.now(), workbookId, sql, purpose });
        } else {
          sqlErrorCount++;
          failedSqlLog.push(`SQL: ${sql} -> Error: ${sqlRes.error}`);
        }

        emit({
          type: 'tool_result',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'run_sql',
          ok: sqlRes.ok,
          sql,
          rowCount: sqlRes.rowCount,
          columns: sqlRes.columns,
          previewRows: sqlRes.rows.slice(0, 5),
          error: sqlRes.error,
          durationMs: sqlRes.durationMs,
        });

        conversation.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: 'run_sql',
          toolResult: sqlRes.ok
            ? {
                ok: true,
                rowCount: sqlRes.rowCount,
                shownRows: Math.min(30, sqlRes.rowCount),
                columns: sqlRes.columns,
                rows: sqlRes.rows.slice(0, 30),
              }
            : {
                ok: false,
                error: sqlRes.error,
                hint: '请检查 SQLite 表名与列名，修正后重试。',
              },
        });

        if (!sqlRes.ok && sqlErrorCount >= sqlErrorThreshold) {
          tryEscalate(
            'sql_error_threshold',
            `起步模型 SQL 连续/累计失败 ${sqlErrorCount} 次，触发熔断升级`
          );
        }
      } else if (call.name === 'web_search') {
        await runWebSearchCall({ ...toolCall, prompt, routeDecision, collectedSources, settings, params, recordUsage });
      } else if (call.name === 'create_artifact') {
        const made = await runCreateArtifactCall({ ...toolCall, params, output, outputs, pptxRequest });
        emittedArtifact ||= made.emittedArtifact;
        emittedPptx ||= made.emittedPptx;
      } else if (call.name === 'install_skill') {
        await runInstallSkillCall({ ...toolCall });
      } else if (call.name === 'import_skills_sh') {
        await runImportSkillCall({ ...toolCall, prompt, activeEndpoint });
      } else if (call.name === 'update_skill') {
        await runUpdateSkillCall({ ...toolCall });
      } else if (call.name === 'create_dag') {
        await runCreateDagCall({ ...toolCall, prompt, activeEndpoint });
      } else if (call.name === 'update_dag') {
        await runUpdateDagCall({ ...toolCall });
      } else if (call.name === 'save_memory') {
        await runSaveMemoryCall({ ...toolCall, session });
      } else if (call.name === 'propose_soul_update') {
        await runProposeSoulUpdateCall({ ...toolCall });
      } else if (WORLD_TOOL_NAMES.includes(call.name as WorldToolName)) {
        // 外部系统（世界）只读工具：失败只回传脱敏后的错误码与说明，不回退到别的数据
        if (enterpriseAssets === 'none') {
          const blocked = { ok: false, code: 'ACCESS_DENIED', error: '本轮已选择不使用企业资产，未向外部世界发请求' };
          emit({ type: 'tool_result', step: stepCount, traceId: `trace_world_blocked_${stepCount}`, tool: call.name as WorldToolName, ok: false, error: blocked.error, durationMs: 0 });
          conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, toolResult: blocked });
          continue;
        }
        const toolName = call.name as WorldToolName;
        const t0 = Date.now();
        const toolTraceId = `trace_world_${stepCount}_${Date.now()}_${Math.random()}`;
        const worldId = String(call.args.world_id || '');
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: toolName,
          purpose:
            toolName === 'world_list'
              ? '正在列出已连接的外部系统'
              : toolName === 'world_describe'
                ? `正在查看外部系统「${worldId}」的能力卡片`
                : toolName === 'world_query'
                  ? `正在查询外部系统「${worldId}」：${String(call.args.operation ?? '').slice(0, 60)}`
                  : `正在读取外部系统「${worldId}」${toolName === 'world_observe' ? '的对象状态' : '的事件'}`,
        });
        worldToolCalled = true;
        const worldRes = await runWorldTool(toolName, call.args, { refs: worldRefs, snapshots: worldSnapshots, timeSlices: worldTimeSlices, calendarStops });
        gapEvidence.observe(toolName, call.args, worldRes);
        const reusable = worldRecord(toolName, call.args, worldRes);
        if (reusable) recordQuery(params.queryLog, reusable);
        const worldOk = worldRes.ok === true;
        if (deviceList && worldOk) {
          if (toolName === 'world_list') deviceStage = 'describe';
          if (toolName === 'world_describe' && deviceStage === 'describe') deviceStage = 'read';
          if (toolName === 'world_observe' && Array.isArray(worldRes.objects) && worldRes.objects.length) {
            deviceStage = 'present';
          }
          if (toolName === 'world_query' && worldRes.data && typeof worldRes.data === 'object' &&
              Object.keys(worldRes.data).length) deviceStage = 'present';
        }
        emit({
          type: 'tool_result',
          step: stepCount,
          traceId: toolTraceId,
          tool: toolName,
          ok: worldOk,
          detail: worldOk
            ? toolName === 'world_list'
              ? `共 ${(worldRes.worlds as unknown[]).length} 个世界`
              : toolName === 'world_describe'
                ? `${worldRes.count} 项操作`
                : worldReadDetail(toolName, worldRes)
            : undefined,
          error: worldOk ? undefined : `${worldRes.code}：${worldRes.error}`,
          durationMs: Date.now() - t0,
        });
        conversation.push({
          role: 'tool',
          toolCallId: call.id,
          toolName,
          toolResult: worldRes,
        });
      } else if (call.name === 'record_gap') {
        await runRecordGapCall({ ...toolCall, enterpriseAssets, gapEvidence });
      } else if (call.name === 'emit_report_ui') {
        emit({
          type: 'tool_call',
          step: stepCount,
          tool: 'emit_report_ui',
          purpose: '正在编排内嵌可视化图表与追问建议',
        });

        const rawComponents = Array.isArray(call.args.components) ? call.args.components : [];
        const broken = findBrokenComponents(rawComponents, lastSqlColumns);
        if (broken.length > 0) {
          boardFailed = true;
          const error = `看板参数写坏了，没有显示。${broken.slice(0, 4).join('；')}。`;
          emit({ type: 'tool_result', step: stepCount, tool: 'emit_report_ui', ok: false, error, durationMs: 0 });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'emit_report_ui',
            toolResult: {
              ok: false,
              error,
              next: BOARD_IN_TEXT,
            },
          });
          continue;
        }
        const scenarioRejections: string[] = [];
        const normalized = normalizeA2UIComponents(rawComponents, lastSqlRows, lastSqlColumns, lastSqlQuery, {
          rejections: scenarioRejections,
          resolveSnapshot: (snapshotId) => {
            const entry = worldSnapshots.get(snapshotId);
            if (!entry) return null;
            return {
              snapshot: entry.snapshot,
              baseline: entry.baseline,
              provenance: {
                snapshotId: entry.id, worldId: entry.worldId, operation: entry.operation, source: entry.source, asOf: entry.asOf,
                sourceFingerprint: entry.sourceFingerprint, scope: entry.scope, evidenceVersion: entry.evidenceVersion,
                ...(entry.timeContext ? { timeContext: entry.timeContext } : {}),
                ...(entry.receivedAt ? { receivedAt: entry.receivedAt } : {}),
              },
            };
          },
        });

        if (normalized.length > 0) {
          const surface: A2UISurface = {
            surfaceId: `surface_${Date.now()}`,
            components: normalized,
          };
          emit({ type: 'a2ui_surface', surface });
          emittedSurface = true;

          const collectInsights = (comps: A2UIComponent[]): string[] => {
            const out: string[] = [];
            for (const c of comps) {
              if (c.kind === 'insight' && c.summary) out.push(c.summary);
              if (c.kind === 'composite' && c.children) out.push(...collectInsights(c.children));
            }
            return out;
          };
          const insights = collectInsights(normalized);
          if (insights.length > 0) {
            emittedInsightSummary = insights.join('\n');
          }
        }

        if (Array.isArray(call.args.suggestions)) {
          emittedSuggestions = call.args.suggestions
            .map((s) => String(s).trim())
            .filter(Boolean)
            .slice(0, 3);
        }

        conversation.push({
          role: 'tool',
          toolCallId: call.id,
          toolName: 'emit_report_ui',
          // 被拒绝的试算组件要如实告诉模型原因，否则它会以为已经出了
          toolResult: { ok: true, renderedComponents: normalized.length, ...(scenarioRejections.length ? { rejected: scenarioRejections } : {}) },
        });
      }
    }

    if (fixedBrand && emittedPptx) break;
    if (longDelivery && emittedArtifact && output === 'html' && outputs.length < 2) break;

    // If emit_report_ui succeeded in this step (and no SQL failed), conclude directly without wasting another full-context LLM turn
    if (emittedSurface && modelResp.toolCalls.some((c) => c.name === 'emit_report_ui') && sqlErrorCount === 0) {
      if (modelResp.text && modelResp.text.trim()) {
        finalAnswerText = modelResp.text.trim();
      } else {
        finalAnswerText = emittedInsightSummary
          ? '已完成数据查询与可视化分析，核心结论及交互图表已呈现在上方。'
          : '已完成数据查询与可视化分析，请查看上方交互图表。';
      }
      break;
    }

    if (!escalated && stepCount >= maxSteps) {
      tryEscalate(
        'step_budget_exceeded',
        `推理步数达到起步模型上限 (${maxSteps} 步)，交接强模型收口`
      );
    }
  }

  if (pptxRequest && !emittedPptx) {
    finalAnswerText = '这次没有生成通过校验的 PPTX。请查看出稿工具返回的错误。';
  }
  if (!finalAnswerText.trim()) {
    if (emittedSurface) {
      finalAnswerText = emittedInsightSummary
        ? '已完成数据查询与可视化分析，核心结论及交互图表已呈现在上方。'
        : '已完成数据查询与可视化分析，请查看上方交互图表。';
    } else if (emittedArtifact) {
      finalAnswerText = '已完成文件生成，请点击上方卡片预览或下载。';
    } else if (longDelivery) {
      finalAnswerText = '未生成可下载文件。';
    } else {
      const synthTraceId = `trace_synth_${Date.now()}`;
      const synthT0 = Date.now();
      emit({
        type: 'step',
        step: stepCount + 1,
        maxSteps,
        traceId: synthTraceId,
        phase: 'synth',
        modelId: activeEndpoint.modelId,
        runtime: nativeRuntime(activeEndpoint, activeTier),
        status: `正在汇总结果并生成回答（${activeEndpoint.modelId}）`,
      });
      try {
        const synthResp = await invokeGatewayModel({
          timeouts: settings.timeouts,
          endpoint: activeEndpoint,
          tier: activeTier,
          systemInstruction: buildHarnessSystemPrompt({
            tools: [],
            tables,
            docs,
            queryText: prompt,
            workflow: routeDecision.workflow,
            matchedSkills: promptSkills,
            contextConfig,
            cognitiveStableHeader: cognitiveBlocks.stableHeader,
            cognitiveMemoryBlock: cognitiveBlocks.dynamicMemoryBlock,
          }),
          messages: [
            ...conversation,
            {
              role: 'user',
              text: '请基于上述已执行的工具结果和上下文，直接用精炼的中文完成最终总结与说明。',
            },
          ],
          allowTools: false,
          signal,
        });
        recordUsage(activeEndpoint, activeTier, synthResp.usage);
        emit({
          type: 'step_done',
          traceId: synthTraceId,
          detail: '已完成最终总结生成',
          usage: synthResp.usage,
          durationMs: Date.now() - synthT0,
        });
        // 走到这里说明上方没有图表或文件：空总结就是没有回答，不能用“请查看上方”的句子冒充完成
        if (!synthResp.text?.trim()) throw new Error('模型没有给出最终回答');
        finalAnswerText = synthResp.text;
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
        throw new Error(`前面的步骤已完成，但最终回答生成失败：${reason}`);
      }
    }
  }

  if (!emittedSurface && !hasInlineVisual(finalAnswerText) && lastSqlRows.length > 0) {
    const firstRow = lastSqlRows[0];
    const textCol = lastSqlColumns.find((c) => typeof firstRow[c] === 'string');
    const numCols = lastSqlColumns.filter((c) => typeof firstRow[c] === 'number');

    const rawFallback: Record<string, unknown>[] = [];
    // 看板写坏后改用文字回答时，不替模型猜图该怎么画，只附查询明细
    if (!boardFailed && textCol && numCols.length > 0 && lastSqlRows.length >= 2 && lastSqlRows.length <= 20) {
      rawFallback.push({
        id: 'auto_chart_1',
        kind: 'chart',
        title: '查询指标可视化对比',
        chartType: lastSqlRows.length <= 8 ? 'horizontal_bar' : 'bar',
        xKey: textCol,
        series: numCols.slice(0, 2).map((c) => ({ dataKey: c, name: c })),
        data: lastSqlRows.slice(0, 20),
      });
    }
    rawFallback.push({
      id: 'auto_table_1',
      kind: 'table',
      title: 'SQL 查询结果明细',
      columns: lastSqlColumns,
      rows: lastSqlRows.slice(0, 50),
    });

    const fallbackComponents = normalizeA2UIComponents(
      rawFallback,
      lastSqlRows,
      lastSqlColumns,
      lastSqlQuery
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

  // 模型没调 create_artifact 却在正文里写下载链接时，链接指向的文件并不存在（点开是 404）：
  // 流出之前由代码核对，无效链接改写成明确说明，不让用户拿到一个假链接。
  const scrubbed = scrubDeadArtifactLinks(finalAnswerText, (id) => getStoredArtifact(id) !== null);
  streamTextChunks(scrubbed.text, emit);

  if (emittedSuggestions.length === 0) {
    emittedSuggestions = buildFallbackSuggestions(tables, docs, routeDecision.workflow);
  }
  emit({ type: 'suggestions', items: emittedSuggestions });

  emit({
    type: 'done',
    totalSteps: stepCount,
    sqlExecutions,
    escalated,
    activeProvider: activeEndpoint.provider,
    activeModel: activeEndpoint.modelId,
    usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
    usageBreakdown: Array.from(breakdownMap.values()),
  });
}
