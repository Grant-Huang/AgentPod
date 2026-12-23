import type { QueryRecord } from './queryReuse.ts';
import { chapterBudget, estimateWriting, writingPlan } from './documentPlan.ts';
import { desktopDeviceList } from '../desktopDeviceList.ts';
import { runsDurationMs } from '../../src/shared/stepRuntime.ts';
import { sumUsage } from '../../src/shared/tokenUsage.ts';
import { emptyRouteMetrics, ROUTING_RULE_VERSION, type RoutingRuleId } from '../../src/shared/routingReport.ts';
import { randomUUID } from 'node:crypto';
import { collectRouteMetrics, currentTraceId, withTrace } from '../observability.ts';
/**
 * Direct-first 编排入口：所有用户消息先进入这里。
 *
 *   用户消息 → fastRoute(0 次模型调用) ─┬─ complete → Direct 单次调用直接回答，结束
 *                                       ├─ native   → 确认语 + 后台 Native Task
 *                                       ├─ pi       → 确认语 + 后台 Pi Task（Pi 未接入时降级 Native）
 *                                       └─ 未命中   → Direct 单次调用「判断 + 回答」
 *
 * Conversation 持续在线；Execution 以 Task 形式异步运行，结果回流到原会话。
 */
import {
  normalizeRoutingStrategy,
  type ExecutionTier,
  type GatewaySettings,
  type RouteSource,
  type RouteTarget,
  type RoutingStrategy,
  type SessionContextConfig,
  type StreamEvent,
  type TaskRecord,
  type TokenUsage,
} from '../../src/shared/types.ts';
import { getDocumentContexts } from '../docParser.ts';
import { matchDagForPrompt } from '../dagEngine.ts';
import { matchSourceWriting } from './sourceDag.ts';
import { expandStorylineRequest } from './storyline.ts';
import { getWorkbookSession } from '../excelToSql.ts';
import { historyForEnterpriseScope } from '../../src/shared/analysisCatalog.ts';
import { getEnabledSkills } from '../skills.ts';
import { hasConfiguredWorlds } from '../world/config.ts';
import { ConversationRegistry } from './conversations.ts';
import { runDirect } from './direct.ts';
import { assessRisk } from './guard.ts';
import { startDeliveryShadow } from './deliveryIntent.ts';
import { attachDeliveryShadow, getRouteLog, logRoute, patchRoute, ROUTE_LOG_LIMIT } from './routelog.ts';
import { missingQuestion, planBudget, type Classification } from "./decision.ts";
import { collectSignals, buildAck, buildHandoffSummary, checkDirectEscalation, fastRoute } from './router.ts';
import { compactConversationHistory } from './contextCompaction.ts';
import type { AgentRunner, ChatInput } from './runner.ts';
import { getPiRunner, NativeRunner } from './runners.ts';
import { defaultBudget, taskFailureCode, TaskManager } from './tasks.ts';

const nativeRunner = new NativeRunner();

// AGENTPOD_TASKS_FILE：任务持久化文件路径；设为空字符串则不落盘（测试用）
const tasksFileEnv = process.env.AGENTPOD_TASKS_FILE;
export const taskManager = new TaskManager({
  file: tasksFileEnv === undefined ? undefined : tasksFileEnv === '' ? null : tasksFileEnv,
  getRunner: (tier: ExecutionTier): AgentRunner => (tier === 'pi' ? getPiRunner() : nativeRunner),
});
export const conversations = new ConversationRegistry(taskManager);

/** Direct 判定 Pi 但 Pi 未接入：用强模型 + 满额步数的 Native 兜底，并如实告知用户 */
function degradeSettingsForNative(settings: GatewaySettings): GatewaySettings {
  // native 也要覆盖，否则用户单独配置的 Native 模型会顶掉这里的强模型兜底
  return { ...settings, lightweight: settings.escalation, native: settings.escalation, maxSteps: 8 };
}

export interface HandleMessageParams {
  conversationId: string;
  /** 客户端生成的消息 ID，用于幂等（重复提交不会重复创建任务） */
  messageId: string;
  comparison?: boolean;
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  rollingSummary?: string;
  summarizedCount?: number;
  settings: GatewaySettings;
  workbookId?: string;
  docIds?: string[];
  contextConfig?: SessionContextConfig;
  enterpriseAssets?: 'auto' | 'none';
  /**
   * true：Direct 确认后立即结束本次 SSE，任务在后台运行（前端用 /api/tasks/:id/stream 订阅）；
   * false：本次 SSE 保持到任务结束（A/B 对比等需要完整结果的调用方）。
   */
  detach: boolean;
  /** 本条消息是追问，需取代这些仍在执行的任务并复用其产出 */
  supersedes?: string[];
  emit: (ev: StreamEvent) => void;
  /** 客户端断开信号：只停止转发，绝不取消任务 */
  clientSignal?: AbortSignal;
}

export function handleUserMessage(p: HandleMessageParams): Promise<void> {
  const traceId = currentTraceId();
  if (traceId) return executeMessage(p, traceId);
  const id = randomUUID();
  return withTrace(id, () => executeMessage(p, id));
}

async function executeMessage(p: HandleMessageParams, traceId: string): Promise<void> {
  const t0 = Date.now();
  const { conversationId, messageId, emit } = p;
  // “换主线：……”接回上一次写作提问，路由和预算才能按写作任务处理
  const prompt = expandStorylineRequest(p.prompt, p.history);
  const isolated = p.enterpriseAssets === 'none';
  const rawHistory = historyForEnterpriseScope(p.history, isolated ? 'none' : 'auto');
  const docIds = isolated ? [] : p.docIds || [];

  const sendState = (state: ReturnType<ConversationRegistry['beginTurn']>) =>
    emit({ type: 'conversation_state', conversationId, state });

  sendState(conversations.beginTurn(conversationId));

  try {
    // ── 幂等：同一条消息已创建过任务 → 直接重新接上，不重复执行 ──
    const existing = taskManager.findByMessage(conversationId, messageId);
    if (existing) {
      emit({ type: 'task_created', task: existing, detached: p.detach });
      emit(doneEvent(p.settings, undefined, 0));
      if (!p.detach) await follow(existing.taskId, p);
      return;
    }

    if (await desktopDeviceList(p)) return;

    // ── 追问合并重做：停掉旧任务（已结束的无操作），收集可复用的产出 ──
    let previous = '';
    let reuse: ChatInput['checkpoint'];
    let reusedQueries: QueryRecord[] = [];
    for (const id of p.supersedes ?? []) {
      // 只认本会话的任务
      if (taskManager.get(id)?.conversationId !== conversationId) continue;
      taskManager.cancel(id);
      const material = taskManager.reuseMaterial(id);
      // 搜索来源按任务各自编号，多个旧任务只沿用第一个有搜索的，避免 [n] 串号
      const numbered = reusedQueries.some((q) => q.kind === 'search');
      reusedQueries = [...reusedQueries, ...material.queries.filter((q) => !numbered || q.kind !== 'search')];
      previous = [previous, material.previous].filter(Boolean).join('\n\n');
      // 有多个旧任务时取章节断点最多的那个
      if ((material.checkpoint?.draft?.length ?? 0) > (reuse?.draft?.length ?? 0)) reuse = material.checkpoint;
    }
    if (isolated) { previous = ''; reuse = undefined; reusedQueries = []; }

    // ── 多轮上下文滚动摘要（仅在窗口外溢出消息达到水位时触发一次轻量压缩） ──
    const compacted = await compactConversationHistory({
      history: rawHistory,
      existingSummary: p.rollingSummary,
      existingSummarizedCount: p.summarizedCount,
      historyWindow: p.contextConfig?.historyWindow || 6,
      endpoint: p.settings.lightweight,
      isolated,
      signal: p.clientSignal,
    });
    const history = compacted.recentHistory;
    const rollingSummary = compacted.summary;
    if (compacted.compacted && rollingSummary) {
      emit({
        type: 'context_summary',
        summary: rollingSummary,
        summarizedCount: compacted.summarizedCount,
      });
    }

    const session = !isolated && p.workbookId ? getWorkbookSession(p.workbookId) : null;
    const disabled = new Set(p.contextConfig?.disabledTables || []);
    const tables = (session?.tables || []).filter((t) => !disabled.has(t.tableName));
    const docs = getDocumentContexts(docIds);
    const lower = prompt.toLowerCase();
    const customSkillHit = !isolated && getEnabledSkills().some(
      (s) => !s.builtIn && s.triggers.some((t) => lower.includes(t.toLowerCase()))
    );
    const dagHit = !isolated && !p.settings.disableDag && Boolean(matchDagForPrompt(prompt, tables, docs));

    // ── 路由 ──
    const risk = assessRisk(prompt);
    const strategy: RoutingStrategy = normalizeRoutingStrategy(p.settings.routingStrategy);
    let routed: { target: RouteTarget; reason: string; source: RouteSource; ruleId: RoutingRuleId } | null = null;
    const worldsConfigured = !isolated && hasConfiguredWorlds();
    const routeContext = { documents: docs.length > 0, tables: tables.length > 0, worlds: worldsConfigured,
      customSkill: customSkillHit, dag: dagHit, comparison: p.comparison === true };
    const ctx={prompt,tables,docs,customSkillHit,dagHit,worldsConfigured,hasHistory:!!(history.length||rollingSummary)};
    const conflict=strategy==='direct_plus'&&risk.level!=='write'&&collectSignals(ctx).conflict&&prompt.length<=1000;
    let model: Classification | undefined;
    const directMetrics = emptyRouteMetrics();
    let initialDecision: { initialRuleId?: RoutingRuleId; initialTarget?: RouteTarget } = {};

    if (strategy === 'pi') {
      routed = { target: 'pi', reason: '按配置直接交由 Pi Agent 处理（跳过 Direct 与 Native）', source: 'heuristic', ruleId: 'complex' };
      initialDecision = { initialRuleId: routed.ruleId, initialTarget: routed.target };
    } else {
      // auto 与 direct_plus 共用同一套收窄后的确定性路由：
      // 只有极简问候/普通问答/名词解释/短语翻译/短文摘要（且 ≤1000 字、无复杂词/无附件）才允许 Direct 直答。
      const fast = fastRoute(ctx);
      initialDecision = { initialRuleId: fast?.ruleId, initialTarget: fast?.target };
      if (fast && !conflict) routed = { ...fast, source: 'heuristic' };
      // 写操作风险：即便规则判为 complete，也不允许绕过审批；至少升到 native 并走审批
      if (risk.level === 'write' && (!routed || routed.target === 'complete')) {
        routed = { target: 'native', reason: risk.reason || '写操作需走执行与审批', source: 'heuristic', ruleId: 'write_guard' };
      }
    }

    let directUsage: TokenUsage | undefined = compacted.usage;
    let modelCalls = compacted.usage ? 1 : 0;
    // direct_plus 始终在路径中体现 Direct 确认前台层
    let directAttempted = strategy === 'direct_plus';
    let firstOutputMs: number | undefined;
    let ack: string | undefined;

    sendState(conversations.responding(conversationId));

    if (!routed || routed.target === 'complete') {
      // Direct 单次模型调用：规则已判 complete 只负责极简回答；未命中则「判断 + 极简回答或输出 @@ROUTE」
      directAttempted = true;
      const allowRoute = !routed;
      // 确定性安全兜底：即便绕过 fastRoute，超长或复杂请求也不允许 Direct 自行作答
      const question=routed?.ruleId==='clarify'?missingQuestion(ctx):undefined;
      const directGuard = conflict || question ? null : checkDirectEscalation(prompt);
      if (directGuard) {
        routed = { target: 'native', reason: directGuard.reason, source: 'heuristic', ruleId: directGuard.ruleId };
      } else {
        let d;
        try {
          if(question){
            emit({type:'text_delta',delta:question});
            d={target:'complete' as const,modelCalls:0,firstOutputMs:Date.now()-t0,
              text:question,decision:{task_type:'clarify' as const,reason:'缺少业务对象或必要材料',confidence:.5,needs_approval:false,budget_class:'XS' as const,text:question}};
          } else d = await collectRouteMetrics(directMetrics, () => runDirect({
            prompt,
            history,
            rollingSummary,
            settings: p.settings,
            tables,
            docs,
            allowRoute,conflict,
            capabilities:JSON.stringify({customSkillHit,dagHit,worldsConfigured,pi:getPiRunner().isAvailable(),conflict}),
            emit,
            startedAt: t0,
            signal: p.clientSignal,
          }));
        } catch {
          // 用户已点“停止”（SSE 已断开）：不降级、不创建任务，直接结束
          if (p.clientSignal?.aborted) return;
          // Direct 失败（网关异常）→ 降级交给 Native
          routed = {
            target: 'native',
            reason: 'Direct 调用失败，降级 Native',
            source: 'fallback',
            ruleId: 'direct_failure',
          };
          d = null;
        }
        if (d) {
          model=d.decision;
          modelCalls += d.modelCalls;
          if (d.usage) directUsage = sumUsage(directUsage, d.usage);
          firstOutputMs = d.firstOutputMs;
          if (d.target === 'complete') {
            const routeMs = Date.now() - t0;
            const decision=planBudget(ctx,'complete','direct_model',[],model);
            const completeRule=model?.task_type==='clarify'?'clarify':routed?.ruleId??'direct_model';
            const reason = model?.reason || routed?.reason || 'Direct 单次调用判定属于极简问题，直接回答';
            const source: RouteSource = routed ? 'heuristic' : 'direct_model';
            emit({
              type: 'direct_route',
              target: 'complete', decision,
              source,
              reason,
              routeMs,
              modelCalls,
              firstOutputMs,
              executionPath: ['direct'],
            });
            emit({ ...doneEvent(p.settings, directUsage, modelCalls), durationMs: Date.now() - t0 });
            logRoute({
              at: new Date(t0).toISOString(), traceId, conversationId, messageId, target: 'complete', source, reason,
              executionPath: ['direct'], outcome: 'completed', endedAt: new Date().toISOString(),
              ruleVersion: ROUTING_RULE_VERSION, ruleId: completeRule, decision, context: routeContext, ...initialDecision, intent: 'general_qa',
              metrics: directMetrics, executionMs: 0, queueMs: 0,
              routeMs, firstOutputMs, totalMs: Date.now() - t0, modelCalls, tokens: directUsage?.totalTokens || 0,
            });
            return; // Complete：不启动任何 Agent
          }
          routed = {
            target: d.target,
            reason: model?.reason ?? (strategy === 'direct_plus'
              ? `Direct 确认后转交 ${d.target === 'pi' ? 'Pi' : 'Native'} 执行`
              : 'Direct 单次调用判定需要升级执行'),
            source: 'direct_model',
            ruleId: 'direct_model',
          };
          ack = d.text || undefined;
        }
      }
    }

    // 用户在 Direct 判定期间点了“停止”：不创建后台任务
    if (p.clientSignal?.aborted) return;

    // ── 升级到 Native / Pi ──
    const target = routed!.target as 'native' | 'pi';
    let tier: ExecutionTier = target;
    let inputSettings = p.settings;
    let degradeNote = '';
    if (target === 'pi' && !getPiRunner().isAvailable()) {
      tier = 'native';
      inputSettings = degradeSettingsForNative(p.settings);
      degradeNote = 'Pi Agent 尚未接入或已被禁用，已降级为 Native Agent（强模型 + 满额步数）执行';
    }

    const needApproval = risk.level === 'write'||!!model?.needs_approval;
    const decision=planBudget(ctx,tier,routed!.ruleId,getRouteLog(500).reverse(),model);
    decision.approval=needApproval;
    const configured=defaultBudget(tier,inputSettings.maxSteps,inputSettings.pi,inputSettings.timeouts);
    decision.ceiling=Math.min(configured.maxTokens,strategy==='pi'?configured.maxTokens:decision.ceiling??configured.maxTokens);
    // 分章长文按章节数放宽 Token 上限；部署方显式设了环境变量时以环境变量为准
    const source = tier === 'native' ? matchSourceWriting({ prompt, docs, tables: tables.length, maxSteps: inputSettings.maxSteps,
      disabled: isolated || inputSettings.disableDag }) : undefined;
    const writing = source?.plan ?? (tier === 'native' ? writingPlan(prompt, docs, tables.length, inputSettings.maxSteps) : undefined);
    if (writing && !process.env.AGENTPOD_NATIVE_MAX_TOKENS) decision.ceiling = chapterBudget(writing).maxTokens;
    if(degradeNote||conflict)ack=undefined;
    ack = needApproval || !ack ? buildAck(tier, prompt, needApproval, risk.reason, {docs, tables: tables.length, maxSteps: inputSettings.maxSteps, sourceWriting: Boolean(source)})
      // 模型给出的确认语同样带上分章预估
      : `${ack}${writing ? '（' + estimateWriting(writing, docs.reduce((n, d) => n + d.fullText.length, 0)) + '）' : ''}（后台执行中，你可以继续提问）`;

    const routeMs = Date.now() - t0;
    const reason = degradeNote ? `${routed!.reason}；${degradeNote}` : routed!.reason;
    const plannedPath: Array<'direct' | ExecutionTier> = [...(directAttempted ? ['direct' as const] : []), tier];
    firstOutputMs ??= Date.now() - t0;
    emit({
      type: 'direct_route',
      target, decision,
      source: routed!.source,
      reason,
      routeMs,
      modelCalls,
      firstOutputMs,
      executionPath: plannedPath,
      degraded: degradeNote || undefined,
      ack,
    });

    for (let i = 0; i < ack.length; i += 18) emit({ type: 'text_delta', delta: ack.slice(i, i + 18) });
    emit({ type: 'text_delta', delta: '\n\n' });

    const handoff = buildHandoffSummary({
      strategy,
      target: tier,
      reason,
      ack,
      tables,
      docs,
      historyCount: history.length,
      isolated,
      hasRollingSummary: Boolean(rollingSummary),
    });

    const input: ChatInput = {
      directUsage,
      workbookId: isolated ? undefined : p.workbookId,
      docIds,
      prompt,
      history,
      settings: inputSettings,
      contextConfig: p.contextConfig,
      enterpriseAssets: p.enterpriseAssets === 'none' ? 'none' : 'auto',
      handoff: [handoff + "\n任务类型 "+decision.kind+"，交付格式 "+(decision.deliverable??"按用户要求")+"，Token 上限 "+decision.ceiling, previous].filter(Boolean).join('\n\n'),
      previous: previous || undefined,
      rollingSummary,
    };
    const { task } = taskManager.create({
      conversationId,
      messageId,
      traceId,
      prompt,
      tier,
      input,
      reuse,
      reusedQueries,
      budget:{maxTokens:decision.ceiling},
      approvalReason: needApproval ? risk.reason || '真实世界写操作' : undefined,
    });
    if (degradeNote) taskManager.get(task.taskId)?.audit.push({ at: new Date().toISOString(), actor: 'direct', action: 'pi_unavailable_degraded', detail: degradeNote });

    logRoute({
      at: new Date(t0).toISOString(), traceId, conversationId, messageId, taskId: task.taskId, target, source: routed!.source,
      decision, plannedTier: tier, executionPath: [...(directAttempted ? ['direct' as const] : []), ...task.runs.map((run) => run.tier)],
      outcome: task.state,
      ruleVersion: ROUTING_RULE_VERSION, ruleId: routed!.ruleId, context: routeContext, ...initialDecision,
      transitions: [...(degradeNote ? ['pi_unavailable' as const] : []), ...(routed!.source === 'fallback' ? ['direct_failure' as const] : [])],
      directMetrics, directTokens: directUsage?.totalTokens || 0, metrics: directMetrics,
      reason, routeMs, firstOutputMs, modelCalls, tokens: directUsage?.totalTokens || 0,
    });

    // 旁路填表：只记录与规则的差异，不等待、不影响本次执行
    startDeliveryShadow({ prompt, settings: p.settings, record: (shadow) => attachDeliveryShadow(traceId, messageId, shadow) });

    if (['completed', 'failed', 'cancelled'].includes(task.state)) updateTaskRoute(task);

    const detached = p.detach || needApproval;
    emit({ type: 'task_created', task, detached });
    // 待审批：本次 SSE 到此为止，需让前端立即看到审批请求（任务事件流里也有同一事件，供重连回放）
    if (task.state === 'awaiting_approval') {
      emit({ type: 'approval_required', taskId: task.taskId, reason: task.approval?.reason || '需要审批' });
    }
    emit(doneEvent(p.settings, directUsage, modelCalls));

    if (!detached) await follow(task.taskId, p);
  } finally {
    sendState(conversations.endTurn(conversationId));
  }
}

/** 转发任务事件到当前 SSE（inline 模式）。客户端断开只停止转发，不影响任务。 */
async function follow(taskId: string, p: HandleMessageParams): Promise<void> {
  await taskManager.follow(taskId, {
    stopOnApproval: true,
    signal: p.clientSignal,
    emit: ({ event }) => p.emit(event),
  });
}

function updateTaskRoute(task: TaskRecord): void {
  const entry = getRouteLog(ROUTE_LOG_LIMIT, task.traceId).find((row) => row.taskId === task.taskId);
  if (!entry) return;
  const terminal = task.state === 'completed' || task.state === 'failed' || task.state === 'cancelled';
  const resultCode = task.interrupted ? 'INTERRUPTED' : task.state === 'cancelled' ? 'CANCELLED'
    : task.state === 'failed' ? taskFailureCode(task.error) : undefined;
  const metrics = emptyRouteMetrics();
  for (const key of Object.keys(metrics) as Array<keyof typeof metrics>) {
    metrics[key] = (entry.directMetrics?.[key] ?? 0) + (task.routeMetrics?.[key] ?? 0);
  }
  const executionMs = runsDurationMs(task.runs);
  const piRuns = task.runs.filter(run => run.tier === 'pi');
  patchRoute(task.taskId, {
    piCost: piRuns.length && piRuns.every(run => run.piCost != null)
      ? piRuns.reduce((total,run)=>total + run.piCost!,0) : undefined,
    executionPath: [...(entry.executionPath?.includes('direct') ? ['direct' as const] : []), ...task.runs.map((run) => run.tier)],
    outcome: task.state,
    endedAt: terminal ? task.updatedAt : undefined,
    totalMs: terminal ? Math.max(0, Date.parse(task.updatedAt) - Date.parse(entry.at)) : undefined,
    resultCode: terminal ? resultCode : undefined,
    tokens: (entry.directTokens ?? 0) + task.tokens,
    ...(entry.ruleVersion ? {
      metrics, intent: task.routeIntent, matchedSkillCount: task.routeSkillCount, matchedBuiltinSkills: task.routeBuiltinSkills,
      transitions: [...new Set([...(entry.transitions ?? []), ...(task.routeTransitions ?? [])])],
      retries: task.routeRetries ?? 0, userCancelled: task.routeUserCancelled === true,
      queueMs: task.routeQueueMs, executionMs: task.runs.some((run) => run.endedAt) ? executionMs : undefined,
    } : {}),
  });
}

taskManager.onTaskState(updateTaskRoute);
for (const entry of getRouteLog(ROUTE_LOG_LIMIT)) {
  if (!entry.taskId || entry.endedAt) continue;
  const task = taskManager.get(entry.taskId);
  if (task) updateTaskRoute(task);
  else patchRoute(entry.taskId, { outcome: 'failed', resultCode: 'INTERRUPTED', endedAt: new Date().toISOString() });
}

function doneEvent(settings: GatewaySettings, usage: TokenUsage | undefined, calls: number): Extract<StreamEvent, { type: 'done' }> {
  return {
    type: 'done',
    totalSteps: 0,
    sqlExecutions: 0,
    escalated: false,
    activeProvider: settings.lightweight.provider,
    activeModel: settings.lightweight.modelId,
    usage,
    usageBreakdown: usage
      ? [
          {
            provider: settings.lightweight.provider,
            modelId: settings.lightweight.modelId,
            tier: 'lightweight',
            ...usage,
            calls,
          },
        ]
      : undefined,
  };
}
