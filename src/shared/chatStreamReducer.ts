import type { ChatMessage, ChatTraceItem, IntentKind, StreamEvent } from './types';

export const INTENT_LABELS: Record<IntentKind, string> = {
  excel_sql_analysis: 'Excel SQL 数据分析',
  document_qa: '多文档上下文精读',
  news_search: '实时新闻检索',
  artifact_creation: '文档与网页产物生成',
  session_summary: '历史会话总结',
  general_qa: '通用智能问答',
  custom_skill: '自定义技能工作流',
};

/** 步骤未成功时附在名称末尾的结果，用于识别已附加过的情况（重复帧不会叠加） */
const FAILURE_SUFFIX_RE = / · (?:失败|超时|预算耗尽|已取消)$/;

/**
 * 步骤结束后的显示名称。
 * 成功：只去掉“正在”，保留原名称；是否完成由图标和耗时表示，不拼“已完成”。
 * 未成功：在末尾用“ · ”隔开写明结果，不插进名称中间（名称里可能带章节标题和冒号）。
 */
export function finishedTraceLabel(label: string, ok = true, detail = ''): string {
  const name = label.trim().replace(/^正在/, '').replace(FAILURE_SUFFIX_RE, '') || '执行';
  if (ok) return name;
  const reason = /超时/.test(detail) ? '超时' : /预算耗尽/.test(detail) ? '预算耗尽' : /已取消/.test(detail) ? '已取消' : '失败';
  return `${name} · ${reason}`;
}

/** 将仍停留在 running 状态的轨迹收口为已完成或失败，防止任务结束或中断后计时器继续空转 */
export function closeRunningTraces(
  traces: ChatTraceItem[] | undefined,
  ok: boolean,
  failureDetail?: string,
  freezeDuration = true
): ChatTraceItem[] | undefined {
  if (!traces?.some((t) => t.status === 'running')) return traces;
  const now = Date.now();
  return traces.map((t) =>
    t.status === 'running'
      ? {
          ...t,
          label: finishedTraceLabel(t.label, ok, failureDetail),
          status: ok ? ('done' as const) : ('error' as const),
          ok,
          detail: !ok && failureDetail ? t.detail || failureDetail : t.detail,
          ...(freezeDuration && t.durationMs === undefined && t.startedAt !== undefined
            ? { durationMs: Math.max(0, now - t.startedAt) }
            : {}),
        }
      : t
  );
}

/** 后台任务的总耗时 = Direct 分派用时 + 任务执行用时 */
export function taskDurationMs(m: Pick<ChatMessage, 'traces'>, executionMs: number): number {
  return executionMs + (m.traces?.find((t) => t.id === 'trace_direct_route')?.durationMs ?? 0);
}

const PROVISIONAL_ACK_RE =
  /^(?:我来处理：「[^」\n]*」。后台执行中，你可以继续提问，完成后结果会回到本会话。|收到，这是一个需要多步骤自主执行的任务，我在后台处理：「[^」\n]*」。你可以继续提问，完成后结果会回到本会话。|[^\n]*（后台执行中，你可以继续提问）)(?:\r?\n)*/;

/** 移除 Direct 阶段临时输出的「后台执行中…」占位提示语，保留后续真实输出正文 */
export function stripProvisionalTaskAck(content: string): string {
  if (!content) return '';
  return content.replace(PROVISIONAL_ACK_RE, '');
}

type DirectRouteEvent = Extract<StreamEvent, { type: 'direct_route' }>;

/** 任务类型、预算档位、交付格式的中文说明（键与 server/exec/decision.ts 的取值一致） */
const DECISION_KIND_LABELS: Record<string, string> = {
  clarify: '先向你确认信息',
  answer: '直接回答',
  fixed: '固定任务（按既定步骤完成）',
  workflow: '工作流（分多个步骤完成）',
  explore: '自主探索（边执行边决定下一步）',
};
const BUDGET_BAND_LABELS: Record<string, string> = { XS: '极小', S: '小', M: '中', L: '大', XL: '特大' };
const DELIVERABLE_LABELS: Record<string, string> = {
  html: 'HTML 文件',
  markdown: 'Markdown 文件',
  word: 'Word 文档',
  presentation: 'PPTX 演示文稿',
};

/** 把路由决策写成一行可读的说明：每一项都带名称，避免只罗列内部代号 */
function describeDirectRoute(event: DirectRouteEvent): string {
  const d = event.decision;
  const parts: string[] = [];
  if (d && DECISION_KIND_LABELS[d.kind]) {
    parts.push('处理方式：' + DECISION_KIND_LABELS[d.kind]);
    const ceiling = d.hardTokens && d.ceiling
      ? `，弹性预算目标 ${d.ceiling.toLocaleString('zh-CN')}，Token 上限 ${d.hardTokens.toLocaleString('zh-CN')}`
      : d.ceiling ? `，Token 上限 ${d.ceiling.toLocaleString('zh-CN')}` : '';
    parts.push(`任务规模：${BUDGET_BAND_LABELS[d.band] ?? d.band}（${d.band} 档${ceiling}）`);
    if (d.deliverable) parts.push('交付物：' + (DELIVERABLE_LABELS[d.deliverable] ?? d.deliverable));
    if (d.confidence != null) parts.push(`模型判断把握：${Math.round(d.confidence * 100)}%`);
    if (d.approval) parts.push('需要你审批后才执行');
  }
  parts.push('分派依据：' + event.reason);
  const calls = event.modelCalls ? `调用模型 ${event.modelCalls} 次` : '未调用模型';
  parts.push(`分派用时 ${event.routeMs} 毫秒，${calls}`);
  return parts.join(' · ');
}

/** 给新出现的“进行中”轨迹打开始时间戳（事件到达即开始），供动态耗时使用 */
export function reduceMessageWithStreamEvent(
  m: ChatMessage,
  event: StreamEvent,
  onSkillInstalled?: () => void,
  onDagSaved?: () => void,
  onCognitionChanged?: () => void
): ChatMessage {
  const next = reduceMessageCore(m, event, onSkillInstalled, onDagSaved, onCognitionChanged);
  if (!next.traces?.some((t) => t.status === 'running' && t.startedAt === undefined)) return next;
  const now = Date.now();
  return {
    ...next,
    traces: next.traces.map((t) =>
      t.status === 'running' && t.startedAt === undefined ? { ...t, startedAt: now } : t
    ),
  };
}

function reduceMessageCore(
  m: ChatMessage,
  event: StreamEvent,
  onSkillInstalled?: () => void,
  onDagSaved?: () => void,
  onCognitionChanged?: () => void
): ChatMessage {
  if (event.type === 'reading_progress') {
    const cells = event.cells ?? m.readingProgress?.cells ?? [];
    const update = event.update;
    return { ...m, readingProgress: {
      cells: update ? cells.map(c => c.id === update.id ? update : c) : cells,
      checks: event.checks ?? (event.cells ? undefined : m.readingProgress?.checks),
    } };
  }
  if (event.type === 'step') {
    const traceId = event.traceId || `tr_step_${event.step}_${Date.now()}`;
    const isDagStep = event.status.includes('DAG') || event.status.includes('字数预算');
    const kind: ChatTraceItem['kind'] =
      event.phase === 'route' ? 'route' : isDagStep ? 'dag' : 'model';
    const existing = m.traces || [];
    const idx = existing.findIndex((t) => t.id === traceId);
    const nextItem: ChatTraceItem = {
      id: traceId,
      kind,
      label: event.status,
      status: 'running',
      modelId: event.modelId,
      runtime: event.runtime,
    };
    const nextTraces =
      idx >= 0
        ? existing.map((t, i) => (i === idx ? nextItem : t))
        : [...existing, nextItem];
    return {
      ...m,
      liveStatus: event.status,
      activeModel: event.modelId || m.activeModel,
      traces: nextTraces,
    };
  }
  if (event.type === 'step_done') {
    const ok = event.ok !== false;
    return {
      ...m,
      usage: event.cumulativeUsage ?? m.usage,
      traces: (m.traces || []).map((t) =>
        t.id === event.traceId
          ? {
              ...t,
              label: event.contextEstimate?.gate ? '预算检查（未调用模型）' : finishedTraceLabel(t.label, ok, event.detail),
              status: ok ? 'done' as const : 'error' as const,
              ok,
              detail: event.detail || t.detail,
              durationMs: event.durationMs,
              tokens: event.usage?.totalTokens ?? t.tokens,
              usage: event.usage ?? t.usage,
              budget: event.budget ?? t.budget,
            }
          : t
      ),
    };
  }
  if (event.type === 'route') {
    const routeDetail = [
      `编排结果: ${INTENT_LABELS[event.intent]}`,
      event.matchedSkills?.length ? `命中技能: ${event.matchedSkills.join('、')}` : '',
      event.reason || '',
    ]
      .filter(Boolean)
      .join(' · ');

    const existing = m.traces || [];
    const idx = existing.findIndex((t) => t.id === 'trace_route');
    const routeTrace: ChatTraceItem = {
      id: 'trace_route',
      kind: 'route',
      label: `路由（${event.modelId}）`,
      status: 'done',
      ok: true,
      // 括号摘要写实际做路由的模型（开始事件里带的）；没有调用模型时不写
      modelId: event.usage ? existing[idx]?.modelId : event.modelId,
      runtime: event.usage ? existing[idx]?.runtime : undefined,
      usage: event.usage,
      detail: routeDetail,
      durationMs: event.durationMs,
      tokens: event.usage?.totalTokens,
    };
    const nextTraces =
      idx >= 0
        ? existing.map((t, i) => (i === idx ? routeTrace : t))
        : [routeTrace, ...existing];

    return {
      ...m,
      intent: event.intent,
      matchedSkills: event.matchedSkills,
      activeTier: event.tier,
      activeProvider: event.provider,
      activeModel: event.modelId,
      liveStatus: `正在编排 ${INTENT_LABELS[event.intent]}（${event.modelId}）`,
      traces: nextTraces,
    };
  }
  if (event.type === 'tool_call') {
    const isSkillTool =
      event.tool === 'install_skill' ||
      event.tool === 'import_skills_sh' ||
      event.tool === 'update_skill';
    const isDagTool = event.tool === 'create_dag' || event.tool === 'update_dag';
    const kind: ChatTraceItem['kind'] =
      event.tool === 'web_search'
        ? 'search'
        : event.tool === 'create_artifact'
          ? 'artifact'
          : isDagTool
            ? 'dag'
            : isSkillTool
              ? 'skill'
              : event.tool === 'save_memory'
                ? 'memory'
                : event.tool === 'propose_soul_update'
                  ? 'soul'
                  : event.tool === 'emit_report_ui'
                    ? 'model'
                    : event.tool === 'record_gap'
                      ? 'gap'
                      : event.tool === 'world_list' ||
                          event.tool === 'world_describe' ||
                          event.tool === 'world_observe' ||
                          event.tool === 'world_poll' ||
                          event.tool === 'world_query'
                        ? 'world'
                        : 'sql';
    const traceId = event.traceId || `tr_${kind}_${Date.now()}_${Math.random()}`;
    const rawLabel = event.purpose || `正在执行 ${event.tool}`;
    const isSyncUiEmit = event.tool === 'emit_report_ui';
    const label = isSyncUiEmit ? finishedTraceLabel(rawLabel, true) : rawLabel;

    return {
      ...m,
      liveStatus: rawLabel,
      traces: [
        ...(m.traces || []),
        {
          id: traceId,
          kind,
          label,
          status: isSyncUiEmit ? 'done' : 'running',
          ok: isSyncUiEmit ? true : undefined,
          modelId: event.modelId,
          sql: event.sql,
        },
      ],
    };
  }
  if (event.type === 'tool_result') {
    const isSkillTool =
      event.tool === 'install_skill' ||
      event.tool === 'import_skills_sh' ||
      event.tool === 'update_skill';
    const isDagTool = event.tool === 'create_dag' || event.tool === 'update_dag';
    const kind: ChatTraceItem['kind'] =
      event.tool === 'web_search'
        ? 'search'
        : event.tool === 'create_artifact'
          ? 'artifact'
          : isDagTool
            ? 'dag'
            : isSkillTool
              ? 'skill'
              : event.tool === 'save_memory'
                ? 'memory'
                : event.tool === 'propose_soul_update'
                  ? 'soul'
                  : event.tool === 'record_gap'
                    ? 'gap'
                    : event.tool === 'world_list' ||
                        event.tool === 'world_describe' ||
                        event.tool === 'world_observe' ||
                        event.tool === 'world_poll' ||
                        event.tool === 'world_query'
                      ? 'world'
                      : 'sql';
    const fallbackLabel =
      event.tool === 'web_search'
        ? event.ok
          ? '联网检索'
          : `检索失败: ${event.error || ''}`
        : event.tool === 'create_artifact'
          ? event.ok
            ? '生成可下载文件'
            : `文件生成失败: ${event.error || ''}`
          : event.tool === 'import_skills_sh'
            ? event.ok
              ? 'skills.sh 导入'
              : `导入失败: ${event.error || ''}`
            : event.tool === 'update_skill'
              ? event.ok
                ? '技能调整已保存'
                : `调整失败: ${event.error || ''}`
              : event.tool === 'install_skill'
                ? event.ok
                  ? '自主创建 Skill'
                  : `Skill 创建失败: ${event.error || ''}`
                : event.tool === 'create_dag'
                  ? event.ok
                    ? '创建 DAG 工作流'
                    : `DAG 创建失败: ${event.error || ''}`
                  : event.tool === 'update_dag'
                    ? event.ok
                      ? '更新 DAG 工作流'
                      : `DAG 更新失败: ${event.error || ''}`
                    : event.tool === 'save_memory'
                      ? event.ok
                        ? '写入长期记忆'
                        : `记忆写入失败: ${event.error || ''}`
                      : event.tool === 'propose_soul_update'
                        ? event.ok
                          ? '提交 Soul 宪章提案'
                          : `提案提交失败: ${event.error || ''}`
                        : event.ok
                          ? 'SQL 查询'
                          : `SQL 执行失败: ${event.error || ''}`;

    const existing = m.traces || [];
    const idx = event.traceId ? existing.findIndex((t) => t.id === event.traceId) : -1;
    if (idx >= 0) {
      const prev = existing[idx];
      const updated: ChatTraceItem = {
        ...prev,
        label: event.blockedWrite
          ? `对照实验已拦截：${event.blockedWrite}`
          : finishedTraceLabel(prev.label, event.ok),
        blockedWrite: event.blockedWrite ?? prev.blockedWrite,
        gap: event.gap ?? prev.gap,
        status: event.ok ? 'done' : 'error',
        ok: event.ok,
        detail: event.detail || event.error || prev.detail,
        sql: event.sql || prev.sql,
        durationMs: event.durationMs,
        rowCount: event.rowCount,
        tokens: event.usage?.totalTokens ?? prev.tokens,
      };
      return {
        ...m,
        traces: existing.map((t, i) => (i === idx ? updated : t)),
      };
    }

    const trace: ChatTraceItem = {
      id: event.traceId || `tr_${kind}_${Date.now()}_${Math.random()}`,
      kind,
      label: event.blockedWrite ? `对照实验已拦截：${event.blockedWrite}` : fallbackLabel,
      blockedWrite: event.blockedWrite,
      gap: event.gap,
      status: event.ok ? 'done' : 'error',
      detail: event.detail || event.error,
      sql: event.sql,
      ok: event.ok,
      durationMs: event.durationMs,
      rowCount: event.rowCount,
      tokens: event.usage?.totalTokens,
    };
    return {
      ...m,
      traces: [...existing, trace],
    };
  }
  if (event.type === 'escalation') {
    const liveLabel = `正在升级强模型接管（${event.toModel}）`;
    const trace: ChatTraceItem = {
      id: `tr_esc_${Date.now()}`,
      kind: 'escalation',
      label: `升级强模型接管（${event.toModel}）`,
      status: 'done',
      ok: true,
      modelId: event.toModel,
      detail: event.handoffSummary,
    };
    return {
      ...m,
      escalated: true,
      activeTier: 'escalation',
      activeProvider: event.toProvider,
      activeModel: event.toModel,
      liveStatus: liveLabel,
      traces: [...(m.traces || []), trace],
    };
  }
  if (event.type === 'text_delta') {
    return {
      ...m,
      content: m.content + event.delta,
    };
  }
  if (event.type === 'a2ui_surface') {
    return {
      ...m,
      surfaces: [...(m.surfaces || []), event.surface],
    };
  }
  if (event.type === 'artifact') {
    return {
      ...m,
      artifacts: [...(m.artifacts || []), event.artifact],
    };
  }
  if (event.type === 'sources') {
    return {
      ...m,
      sources: event.items,
    };
  }
  if (event.type === 'evidence_manifest') {
    return { ...m, evidence: event.manifest };
  }
  if (event.type === 'skill_installed') {
    onSkillInstalled?.();
    return {
      ...m,
      installedSkills: [...(m.installedSkills || []), event.skill],
    };
  }
  if (event.type === 'dag_saved') {
    onDagSaved?.();
    return {
      ...m,
      savedDags: [...(m.savedDags || []), event.dag],
    };
  }
  if (event.type === 'cognitive_context') {
    return {
      ...m,
      cognitiveSummary: {
        memoryCount: event.memoryCount,
        memoryTokensEst: event.memoryTokensEst,
        soulTokensEst: event.soulTokensEst,
        tasteRulesCount: event.tasteRulesCount,
      },
    };
  }
  if (event.type === 'memory_saved') {
    onCognitionChanged?.();
    const existing = m.savedMemories || [];
    const filtered = existing.filter((item) => item.id !== event.entry.id);
    return {
      ...m,
      savedMemories: [...filtered, event.entry],
    };
  }
  if (event.type === 'soul_proposed') {
    onCognitionChanged?.();
    const existing = m.soulProposals || [];
    const filtered = existing.filter((item) => item.id !== event.proposal.id);
    return {
      ...m,
      soulProposals: [...filtered, event.proposal],
    };
  }
  if (event.type === 'suggestions') {
    return {
      ...m,
      suggestions: event.items,
    };
  }
  if (event.type === 'direct_route') {
    const tierLabel =
      event.target === 'complete' ? 'Direct 直接回答' : event.target === 'native' ? 'Native Agent' : 'Pi Agent';
    const skippedDirect =
      Array.isArray(event.executionPath) && event.executionPath.length > 0 && !event.executionPath.includes('direct');
    const d = event.decision;
    // 轨迹详情分两行：第一行只放确认语原文，第二行说明路由决策（轨迹组件按换行显示）
    const ackLine = event.ack?.replace(/\s+/g, ' ').trim();
    const detail = [ackLine, describeDirectRoute(event)].filter(Boolean).join('\n');
    const trace: ChatTraceItem = {
      id: 'trace_direct_route',
      kind: 'route',
      label: d?.kind === 'clarify' ? 'Direct 信息澄清' : skippedDirect ? `由 ${tierLabel} 处理` : `Direct 路由 → ${tierLabel}`,
      status: 'done',
      ok: true,
      detail,
      durationMs: event.routeMs,
    };
    return {
      ...m,
      firstOutputMs: m.firstOutputMs ?? event.firstOutputMs,
      executionPath: event.executionPath?.length ? event.executionPath : m.executionPath,
      routingDegraded: event.degraded ?? m.routingDegraded,
      traces: [trace, ...(m.traces || []).filter((t) => t.id !== trace.id)],
    };
  }
  if (event.type === 'task_created') {
    const prevPath = m.executionPath || [];
    const nextPath = prevPath.includes(event.task.tier) ? prevPath : [...prevPath, event.task.tier];
    return {
      ...m,
      taskId: event.task.taskId,
      taskState: event.task.state,
      executionPath: nextPath,
      liveStatus: event.task.state === 'awaiting_approval' ? '等待审批' : '后台任务执行中',
    };
  }
  if (event.type === 'approval_required') {
    return { ...m, taskId: event.taskId, taskState: 'awaiting_approval', approvalReason: event.reason };
  }
  if (event.type === 'task_update') {
    const terminal =
      event.state === 'completed' || event.state === 'failed' || event.state === 'cancelled';
    const ok = event.state === 'completed';
    const strippedContent = stripProvisionalTaskAck(m.content);
    const hasRichOutput =
      strippedContent.trim().length > 0 ||
      (m.surfaces?.length || 0) > 0 ||
      (m.artifacts?.length || 0) > 0;
    const nextContent =
      event.state === 'failed' || event.state === 'cancelled'
        ? strippedContent
        : event.state === 'completed' && hasRichOutput
          ? strippedContent
          : m.content;
    const nextTraces = terminal
      ? closeRunningTraces(
          m.traces,
          ok,
          ok ? undefined : event.detail || (event.state === 'cancelled' ? '已取消' : undefined)
        )
      : m.traces;
    return {
      ...m,
      content: nextContent,
      taskId: event.taskId,
      taskState: event.state,
      taskDetail: event.detail,
      usage: event.usage ?? m.usage,
      durationMs: event.durationMs === undefined ? m.durationMs : taskDurationMs(m, event.durationMs),
      isStreaming: terminal || event.state === 'awaiting_approval' ? false : true,
      liveStatus: terminal ? undefined : event.state === 'queued' || event.state === 'running' ? m.liveStatus || '后台任务执行中' : m.liveStatus,
      error:
        event.state === 'failed'
          ? event.detail?.includes('重试可继续') ? event.detail : m.error || event.detail
          : event.state === 'queued' || event.state === 'running' || event.state === 'completed' || event.state === 'cancelled'
            ? undefined
            : m.error,
      stopped: event.state === 'cancelled' ? true : event.state === 'queued' || event.state === 'running' ? false : m.stopped,
      traces: nextTraces,
    };
  }
  if (event.type === 'done') {
    // 后台任务尚未结束时，Direct 的 done 不代表整条回复结束
    const taskPending =
      Boolean(m.taskId) &&
      (m.taskState === 'queued' || m.taskState === 'running' || m.taskState === undefined);
    const strippedContent = stripProvisionalTaskAck(m.content);
    const hasRichOutput =
      strippedContent.trim().length > 0 ||
      (m.surfaces?.length || 0) > 0 ||
      (m.artifacts?.length || 0) > 0;
    return {
      ...m,
      content: !taskPending && hasRichOutput ? strippedContent : m.content,
      isStreaming: taskPending ? true : false,
      liveStatus: taskPending ? m.liveStatus : undefined,
      escalated: event.escalated,
      activeProvider: event.activeProvider,
      activeModel: event.activeModel,
      usage: event.usage ?? m.usage,
      durationMs: taskPending ? m.durationMs : event.durationMs ?? m.durationMs,
      traces: taskPending ? m.traces : closeRunningTraces(m.traces, true),
    };
  }
  if (event.type === 'error') {
    return {
      ...m,
      content: stripProvisionalTaskAck(m.content),
      isStreaming: false,
      liveStatus: undefined,
      error: event.message,
      traces: closeRunningTraces(m.traces, false, event.message),
    };
  }
  return m;
}
