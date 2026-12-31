import type { QueryAudit } from '../world/queryResolution.ts';
/** 读数据与出看板的工具调用。它们会改变运行状态（查询结果、世界证据、看板），所以直接操作 HarnessRun。 */
import { issueBindings } from '../componentBinding.ts';
import type { A2UIComponent, A2UISurface } from '../../src/shared/types.ts';
import { BOARD_IN_TEXT, findBrokenComponents } from '../boardCheck.ts';
import { executeReadOnlySql } from '../excelToSql.ts';
import { recordQuery, worldRecord } from '../exec/queryReuse.ts';
import { NO_SUCH_QUERY, runWorldTool, worldReadDetail, type WorldToolName } from '../world/index.ts';
import { normalizeA2UIComponents } from './a2ui.ts';
import type { HarnessContext } from './context.ts';
import { inventsPlantFigures } from './finalAnswer.ts';
import { noShiftNudge, partialReadNudge, UNREAD_FIGURES_NUDGE } from '../world/planAnswer.ts';
import type { HarnessRun } from './runState.ts';
import type { ToolCall } from './toolContext.ts';

/** 只读 SQL 查询；失败次数到阈值时升级模型 */
export async function runSqlCall(ctx: HarnessContext, run: HarnessRun, call: ToolCall, workbookId: string): Promise<void> {
  const { emit, sqlErrorThreshold, params } = ctx;
  const sql = String(call.args.sql || '');
  const purpose = String(call.args.purpose || '正在执行 SQL 查询');
  const toolTraceId = `trace_sql_${run.stepCount}_${Date.now()}_${Math.random()}`;
  run.sqlExecutions++;

  emit({
    type: 'tool_call',
    step: run.stepCount,
    traceId: toolTraceId,
    tool: 'run_sql',
    sql,
    purpose,
  });

  const sqlRes = await executeReadOnlySql(workbookId, sql);
  if (sqlRes.ok) {
    run.lastSqlRows = sqlRes.rows;
    run.lastSqlColumns = sqlRes.columns;
    run.lastSqlQuery = sql;
    recordQuery(params.queryLog, { kind: 'sql', at: Date.now(), workbookId, sql, purpose });
  } else {
    run.sqlErrorCount++;
    run.failedSqlLog.push(`SQL: ${sql} -> Error: ${sqlRes.error}`);
  }

  emit({
    type: 'tool_result',
    step: run.stepCount,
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

  run.conversation.push({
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

  if (!sqlRes.ok && run.sqlErrorCount >= sqlErrorThreshold) {
    run.tryEscalate(
      'sql_error_threshold',
      `起步模型 SQL 连续/累计失败 ${run.sqlErrorCount} 次，触发熔断升级`
    );
  }
}

/** 外部系统（世界）只读工具 */
export async function runWorldCall(ctx: HarnessContext, run: HarnessRun, call: ToolCall): Promise<void> {
  const { emit, enterpriseAssets, deviceList, params } = ctx;
  // 外部系统（世界）只读工具：失败只回传脱敏后的错误码与说明，不回退到别的数据
  if (enterpriseAssets === 'none') {
    const blocked = { ok: false, code: 'ACCESS_DENIED', error: '本轮已选择不使用企业资产，未向外部世界发请求' };
    emit({ type: 'tool_result', step: run.stepCount, traceId: `trace_world_blocked_${run.stepCount}`, tool: call.name as WorldToolName, ok: false, error: blocked.error, durationMs: 0 });
    run.conversation.push({ role: 'tool', toolCallId: call.id, toolName: call.name, toolResult: blocked });
    return;
  }
  const toolName = call.name as WorldToolName;
  // 先去掉首尾空格再执行和登记，否则取证记录、续问复用按另一个编号存，后面对不上
  if (typeof call.args.world_id === 'string') call.args = { ...call.args, world_id: call.args.world_id.trim() };
  const t0 = Date.now();
  const toolTraceId = `trace_world_${run.stepCount}_${Date.now()}_${Math.random()}`;
  const worldId = String(call.args.world_id || '');
  emit({
    type: 'tool_call',
    step: run.stepCount,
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
  run.worldToolCalled = true;
  if (toolName === 'world_query' || toolName === 'world_observe' || toolName === 'world_poll')
    run.worldReadAttempted = true;
  const regular = !deviceList && !ctx.routeSources && ctx.routeDecision.workflow === 'general_qa';
  const draw = /图表|曲线|趋势图|控制图|折线图|绘图|画图|chart|plot/i.test(ctx.prompt) && !/(?:不要|无需|不必|不需要).{0,6}图/.test(ctx.prompt);
  const worldRes = await runWorldTool(toolName, call.args, {
    resolution: regular ? run.queryResolution : undefined,
    canRetry: () => !ctx.signal?.aborted && (params.tokenLimit ?? 80000) - run.totalUsage.totalTokens >= 4096,
    discoveryText: regular ? ctx.prompt : undefined,
    projectSeries: regular ? (raw,args,source) => run.series.project(raw,args,source,draw) : undefined,
    refs: run.worldRefs, onComponentRead: read=>run.componentReads.push(read), routeSimulation: ctx.routeSimulation, acceptRoute: spec => { run.routeDiagram = spec; }, snapshots: run.worldSnapshots, timeSlices: run.worldTimeSlices, calendarStops: run.calendarStops });
  run.gapEvidence.observe(toolName, call.args, worldRes);
  const audit = worldRes.query_audit as QueryAudit | undefined;
  const reusable = worldRes.series_summary || audit?.empty || audit?.mapped || audit?.corrections ? undefined : worldRecord(toolName, call.args, worldRes);
  if (reusable) recordQuery(params.queryLog, reusable);
  const worldOk = worldRes.ok === true;
  if (worldOk && ['world_query', 'world_observe', 'world_poll'].includes(toolName)) run.worldReadOk = true;
  run.parameterSource ||= JSON.stringify(worldRes).match(/"required_values_from":"([^"]+)"/)?.[1] ?? '';
  if (toolName === 'world_query') {
    const operation = String(call.args.operation ?? '');
    if (worldOk) run.unfinishedReads.delete(operation);
    // 模型写错了操作名（卡片里没有）不算漏读：没有可补读的对象
    else if (worldRes.code === 'INVALID_ARGUMENT' && operation && !String(worldRes.error).includes(NO_SUCH_QUERY)) run.unfinishedReads.add(operation);
  }
  if (deviceList && worldOk) {
    if (toolName === 'world_list') run.deviceStage = 'describe';
    if (toolName === 'world_describe' && run.deviceStage === 'describe') run.deviceStage = 'read';
    if (toolName === 'world_observe' && Array.isArray(worldRes.objects) && worldRes.objects.length) {
      run.deviceStage = 'present';
    }
    if (toolName === 'world_query' && worldRes.data && typeof worldRes.data === 'object' &&
        Object.keys(worldRes.data).length) run.deviceStage = 'present';
  }
  emit({
    type: 'tool_result',
    step: run.stepCount,
    traceId: toolTraceId,
    tool: toolName,
    ok: worldOk,
    queryAudit: audit,
    seriesEvidence: worldRes.series_summary ? run.series.lastRead : undefined,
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
  run.conversation.push({
    role: 'tool',
    toolCallId: call.id,
    toolName,
    toolResult: worldRes,
  });
}

/** 把看板里的数字排成表格行，供数值依据检查 */
const boardNumbers = (components: unknown[]): string =>
  (JSON.stringify(components).match(/-?\d+(?:\.\d+)?/g) ?? []).map((n) => `| ${n} |`).join('\n');

/** 编排内嵌看板与追问建议 */
export async function runReportUiCall(ctx: HarnessContext, run: HarnessRun, call: ToolCall): Promise<void> {
  const { emit } = ctx;
  emit({
    type: 'tool_call',
    step: run.stepCount,
    tool: 'emit_report_ui',
    purpose: '正在编排内嵌可视化图表与追问建议',
  });

  const rawComponents = Array.isArray(call.args.components) ? call.args.components : [];
  // 看板成功后主循环就结束，编造的数字必须在这里拦下
  if (inventsPlantFigures(ctx, run, boardNumbers(rawComponents))) {
    emit({ type: 'tool_result', step: run.stepCount, tool: 'emit_report_ui', ok: false, error: run.worldReadOk ? '有查询没有读成，看板里有读数中找不到的数值，已退回' : '还没有读到业务数据，看板里的数值没有依据，已退回', durationMs: 0 });
    run.conversation.push({ role: 'tool', toolCallId: call.id, toolName: 'emit_report_ui', toolResult: { ok: false, error: run.worldReadOk ? partialReadNudge([...run.unfinishedReads]) : run.noShiftNote ? noShiftNudge(run.noShiftNote) : UNREAD_FIGURES_NUDGE } });
    return;
  }
  const broken = findBrokenComponents(rawComponents, run.lastSqlColumns);
  if (broken.length > 0) {
    run.boardFailed = true;
    const error = `看板参数写坏了，没有显示。${broken.slice(0, 4).join('；')}。`;
    emit({ type: 'tool_result', step: run.stepCount, tool: 'emit_report_ui', ok: false, error, durationMs: 0 });
    run.conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'emit_report_ui',
      toolResult: {
        ok: false,
        error,
        next: BOARD_IN_TEXT,
      },
    });
    return;
  }
  const scenarioRejections: string[] = [];
  const normalized = normalizeA2UIComponents(rawComponents, run.lastSqlRows, run.lastSqlColumns, run.lastSqlQuery, {
    rejections: scenarioRejections,
    resolveSnapshot: (snapshotId) => {
      const entry = run.worldSnapshots.get(snapshotId);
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
    if (run.componentReads.length) {
      try {
        const windows: NonNullable<A2UISurface['dateWindows']> = {};
        const factory: NonNullable<A2UISurface['factoryWindows']> = {};
        const bindings = issueBindings(normalized, run.componentReads, windows, factory);
        if (bindings) {
          surface.bindings = bindings;
          surface.dateWindows = windows;surface.factoryWindows=factory;
        }
      } catch {
        /* 本机凭据文件不可用时仍交付原始分析 */
      }
    }
    emit({ type: 'a2ui_surface', surface });
    run.emittedSurface = true;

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
      run.emittedInsightSummary = insights.join('\n');
    }
  }

  if (Array.isArray(call.args.suggestions)) {
    run.emittedSuggestions = call.args.suggestions
      .map((s) => String(s).trim())
      .filter(Boolean)
      .slice(0, 3);
  }

  run.conversation.push({
    role: 'tool',
    toolCallId: call.id,
    toolName: 'emit_report_ui',
    // 被拒绝的试算组件要如实告诉模型原因，否则它会以为已经出了
    toolResult: { ok: true, renderedComponents: normalized.length, ...(scenarioRejections.length ? { rejected: scenarioRejections } : {}) },
  });
}
