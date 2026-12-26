import { requestedOutputs } from '../../src/shared/a2uiPresentation.ts';
/** 主循环结束后的收尾：补最终回答、补查询明细、核对下载链接、给出追问建议。 */
import type { IntentKind, StreamEvent, TableProfile, UploadedDocumentContext } from '../../src/shared/types.ts';
import { scrubDeadArtifactLinks } from '../artifactLinks.ts';
import { getStoredArtifact } from '../artifacts.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { invokeGatewayModel } from '../gateway.ts';
import { nativeRuntime } from '../thinking.ts';
import { hasInlineVisual, normalizeA2UIComponents, queryTrend } from './a2ui.ts';
import type { HarnessContext } from './context.ts';
import { buildHarnessSystemPrompt } from './prompts.ts';
import type { HarnessRun } from './runState.ts';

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

/** 没有正文、看板和文件时，再调一次模型写最终回答；失败或空回答时抛错，让任务如实失败 */
async function synthesizeAnswer(ctx: HarnessContext, run: HarnessRun): Promise<string> {
  const { prompt, settings, contextConfig, emit, signal, tables, docs, promptSkills, routeDecision, cognitiveBlocks, maxSteps } = ctx;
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
    const synthResp = await invokeGatewayModel({
      timeouts: settings.timeouts,
      endpoint: run.activeEndpoint,
      tier: run.activeTier,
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
        ...run.conversation,
        {
          role: 'user',
          text: '请基于上述已执行的工具结果和上下文，直接用精炼的中文完成最终总结与说明。',
        },
      ],
      allowTools: false,
      signal,
    });
    run.recordUsage(run.activeEndpoint, run.activeTier, synthResp.usage);
    emit({
      type: 'step_done',
      traceId: synthTraceId,
      detail: '已完成最终总结生成',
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
    throw new Error(`前面的步骤已完成，但最终回答生成失败：${reason}`);
  }
}

type DeliveryState = Pick<HarnessRun,
  'lastSqlColumns' | 'lastSqlRows' | 'lastSqlQuery' | 'lastSqlFailed' | 'finalAnswerText' |
  'emittedSurface' | 'emittedTable' | 'emittedChart' | 'boardFailed'>;

/** 只认可明确的单值陈述。年份、编号、负数、百分数及小数中的局部匹配不能替代答案。 */
function answeredScalar(answer: string, column: string, value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const plain = answer.replace(/[*_`]/g, '');
  const key = column.replace(/_/g, '');
  const pos = plain.toLowerCase().indexOf(key.toLowerCase());
  if (!key || pos < 0 || /未查到|无法|不确定|未知|失败|缺失/.test(plain)) return false;
  const match = plain.slice(pos + key.length).match(/^\s*(?:为|是|共计?|合计|约为|[:：=]|is)?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\d,.eE]|\s*[%％万亿年月日])/i);
  return !!match && Number(match[1].replaceAll(',', '')) === value;
}

function fallbackChart(prompt: string, columns: string[], rows: DeliveryState['lastSqlRows']) {
  if (rows.length < 2 || rows.length > 20) return;
  if (/饼图|散点图|雷达图|堆叠|双轴|热力图|仪表盘|\b(pie|scatter|heatmap)\b/i.test(prompt)) return;
  const trend = /趋势|折线|line chart/i.test(prompt);
  const binding = trend && queryTrend(columns, rows);
  if (binding) return { id: 'auto_chart_1', kind: 'chart', title: binding.series.map(s => s.name).join('与'),
    chartType: 'line', ...binding, data: rows };
  if (columns.length !== 2) return;
  const xKey = columns.find((key) => rows.every((row) => typeof row[key] === 'string' && row[key] !== ''));
  if (!xKey || new Set(rows.map((row) => row[xKey])).size !== rows.length) return;
  const metric = columns.find((key) => rows.every((row) => Number.isFinite(row[key])));
  if (!metric) return;
  // 只补单一具名度量，避免把编号、年份等数值列当作指标。
  if (!/金额|数量|产量|销量|件数|次数|单数|人数|时长|成本|收入|率|[（(].+[）)]|^(qty|quantity|count|amount|sales|revenue|total)$/i.test(metric)) return;
  return {
    id: 'auto_chart_1', kind: 'chart', title: xKey + ' · ' + metric,
    chartType: trend ? 'line' : /柱|bar chart/i.test(prompt) ? 'bar' : 'horizontal_bar',
    xKey, series: [{ dataKey: metric, name: metric }], data: rows,
  };
}

/** 只决定收尾补什么，不改写工具或正文已经交付的内容。 */
export function planSqlFallback(prompt: string, run: DeliveryState) {
  const { lastSqlRows: rows, lastSqlColumns: columns, finalAnswerText: answer } = run;
  const components: Record<string, unknown>[] = [];
  const done = (notice = '') => ({ components, notice });
  const { chart, table, chartText, rows: wantsRows } = requestedOutputs(prompt);
  const hasTable = run.emittedTable || /```table\b|"kind"\s*:\s*"table"|^\s*\|?\s*:?-{3,}:?\s*\|/im.test(answer);
  const hasChart = run.emittedChart || /```chart\b|"kind"\s*:\s*"chart"/i.test(answer);
  const delivered = run.emittedSurface || hasInlineVisual(answer) || hasTable;
  // 普通洞察不算已交付的图或表。仅要求看板时沿用已有看板。
  const missingChart = chart && !hasChart && !(delivered && /看板/.test(chartText) && !/图/.test(chartText));
  const missingTable = table && !hasTable;
  if (delivered && ((!missingChart && !missingTable) || run.boardFailed || !rows.length || run.lastSqlFailed)) {
    const missing = [missingChart && '图表', missingTable && '明细表'].filter(Boolean);
    return done(missing.length ? '本次未单独提供' + missing.join('和') + '。' : '');
  }
  if (run.lastSqlFailed) return done('最后一次查询失败，未附上先前的查询结果。');
  if (!rows.length) return done(run.lastSqlQuery && (chart || table) ? '查询未返回记录，无法生成所请求的图表或明细。' : '');
  if (!/表结构|元数据|schema/i.test(prompt) && /\b(?:sqlite_master|sqlite_schema|pragma_\w+)\b/i.test(run.lastSqlQuery ?? '')) {
    return done(chart || table ? '仅查到库表结构，未取得业务明细。' : '');
  }

  const scalar = rows.length === 1 && columns.length === 1;
  if (!chart && !table && !run.boardFailed && scalar && answeredScalar(answer, columns[0], rows[0][columns[0]])) return done();

  const notices: string[] = [];
  if (run.boardFailed) notices.push('看板生成失败，仅提供查询结果。');
  else if (missingChart) {
    const extra = fallbackChart(chartText, columns, rows);
    if (extra) components.push(extra);
    else notices.push(table === false ? '无法可靠生成所需图表。' : '无法可靠生成所需图表，已保留查询结果。');
  }
  if (missingTable || (table !== false && !hasTable && !components.length)) {
    const summary = scalar && /\b(?:count|sum|avg|min|max)\s*\(/i.test(run.lastSqlQuery ?? '');
    if (summary && wantsRows) notices.push('查询只返回汇总值，未取得逐条明细。');
    const title = summary ? 'SQL 汇总结果' : 'SQL 查询结果';
    components.push({
      id: 'auto_table_1', kind: 'table', columns, rows,
      title: rows.length > 50 ? title + '（仅展示返回的 ' + rows.length + ' 行中的前 50 行）' : title,
    });
  }
  return done(notices.join(''));
}

function emitFallbackSurface(ctx: HarnessContext, run: HarnessRun): void {
  const { emit } = ctx;
  const { components: rawFallback, notice } = planSqlFallback(ctx.prompt, run);
  if (notice) run.finalAnswerText += '\n\n' + notice;
  if (!rawFallback.length) return;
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

export async function finishRun(ctx: HarnessContext, run: HarnessRun): Promise<void> {
  const { emit, tables, docs, routeDecision, pptxRequest, longDelivery } = ctx;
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

  if (run.lastSqlRows.length || run.lastSqlQuery || run.lastSqlFailed) {
    emitFallbackSurface(ctx, run);
  }

  // 模型没调 create_artifact 却在正文里写下载链接时，链接指向的文件并不存在（点开是 404）：
  // 流出之前由代码核对，无效链接改写成明确说明，不让用户拿到一个假链接。
  const scrubbed = scrubDeadArtifactLinks(run.finalAnswerText, (id) => getStoredArtifact(id) !== null);
  streamTextChunks(scrubbed.text, emit);

  if (run.emittedSuggestions.length === 0) {
    run.emittedSuggestions = buildFallbackSuggestions(tables, docs, routeDecision.workflow);
  }
  emit({ type: 'suggestions', items: run.emittedSuggestions });

  run.emitDone();
}
