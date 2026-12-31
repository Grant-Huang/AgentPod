import { reviewFields, reviewHtml } from './factDelivery.ts';
/** 联网检索、生成文件与记录缺口的工具调用。各函数自行发出事件并把结果写回对话，失败不外抛。 */
import type {
  GatewaySettings,
  GroundSource,
  IntentKind,
  ModelEndpointConfig,
  TokenUsage,
} from '../../src/shared/types.ts';
import type { StepPlan } from './step.ts';
import { createArtifactFile } from '../artifacts.ts';
import { FILE_FORMAT, documentOutput, documentOutputs } from '../exec/documentPlan.ts';
import { recordQuery, type QueryRecord } from '../exec/queryReuse.ts';
import { runSharedTavilyWebSearch } from '../gateway.ts';
import { currentTraceId, traceStage } from '../observability.ts';
import { pptxToolInput, type PptxRequest } from '../pptxRequest.ts';
import { inferSearchOptions, normalizeUrl } from '../search.ts';
import { parseInlineSvgsArg } from '../svgSanitize.ts';
import { GapEvidenceCollector, runRecordGap } from '../world/index.ts';
import type { ToolCallContext } from './toolContext.ts';

/** 联网检索：来源累加进 collectedSources，多次检索的 [n] 编号连续 */
export async function runWebSearchCall(ctx: ToolCallContext & {
  prompt: string;
  routeDecision: { workflow: IntentKind };
  collectedSources: GroundSource[];
  settings: GatewaySettings;
  params: { queryLog?: QueryRecord[] };
  recordUsage: (endpoint: ModelEndpointConfig, tier: 'lightweight' | 'escalation', usage?: TokenUsage) => void;
}): Promise<void> {
  const { call, stepCount, emit, conversation, prompt, routeDecision, collectedSources, settings, params, recordUsage } = ctx;
  const query = String(call.args.query || prompt);
  // 模型给的 topic/time_range/域名优先，缺省时按查询文本推断；knownSources 让多次检索的 [n] 编号连续唯一
  // 同时参考用户原话：检索词里常常没有"今日/本周"这类时间词，但用户问题里有
  // 新闻工作流：不单独跑摘要模型，带编号的原始片段直接交给回答步骤，一次完成筛选、摘要与引用
  const summarize = routeDecision.workflow !== 'news_search';
  const searchOptions = {
    ...inferSearchOptions(`${query} ${prompt}`, call.args),
    knownSources: collectedSources,
    summarize,
  };
  const summaryEndpoint = settings.lightweight;
  const searchModelId = summaryEndpoint.modelId;
  const purpose = summarize
    ? `正在 Tavily 联网检索并用轻量模型摘要（${searchModelId}）`
    : '正在 Tavily 联网检索（片段直接交给回答步骤）';
  const toolTraceId = `trace_search_${stepCount}_${Date.now()}_${Math.random()}`;
  const t0 = Date.now();

  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'web_search',
    modelId: summarize ? searchModelId : undefined,
    query,
    purpose,
  });

  try {
    const searchRes = await runSharedTavilyWebSearch(query, summaryEndpoint, searchOptions);
    recordQuery(params.queryLog, { kind: 'search', at: Date.now(), query, summary: searchRes.summary, sources: searchRes.sources });
    recordUsage(summaryEndpoint, 'lightweight', searchRes.usage);
    for (const src of searchRes.sources) {
      // 按规范化 URL 去重，与 rankResults 的编号逻辑保持一致
      if (!collectedSources.some((s) => normalizeUrl(s.url) === normalizeUrl(src.url))) {
        collectedSources.push(src);
      }
    }
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'web_search',
      ok: true,
      detail:
        `检索词「${query.slice(0, 28)}」· ${searchRes.meta.topic === 'news' ? '新闻' : searchRes.meta.topic === 'finance' ? '财经' : '通用'}` +
        `${searchRes.meta.timeRange ? ` · 近${{ day: '1天', week: '1周', month: '1月', year: '1年' }[searchRes.meta.timeRange]}` : ''}` +
        `${searchRes.meta.relaxed ? ' · 已放宽时间限制' : ''}` +
        ` · 获取 ${searchRes.sources.length} 条来源` +
        // 对照里另一侧已检索过同样的内容：耗时与用量不代表本侧真实成本，评测时不应据此判断效率
        `${searchRes.shared ? ' · 复用对照另一侧的检索结果（耗时/用量不计入本侧）' : ''}`,
      durationMs: Date.now() - t0,
      usage: searchRes.usage,
    });
    if (searchRes.sources.length > 0) {
      emit({ type: 'sources', items: collectedSources });
    }

    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'web_search',
      toolResult: {
        ok: true,
        query,
        summary: searchRes.summary,
        sources: searchRes.sources,
        searchMeta: searchRes.meta,
        citationHint: '回答中用 [n] 引用 sources 里对应 index 的来源；不要引用未列出的链接。',
        ...(summarize
          ? {}
          : {
              instruction:
                'summary 是带 [n] 编号、站点与发布时间的原始检索片段，不是成稿：请筛选最重要的条目，按时间/主题归纳，每个要点标注 [n] 与发布日期；片段里没有的信息不要编造；若 searchMeta.relaxed 为 true，说明时间限制已放宽，请如实告知。',
            }),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'web_search',
      ok: false,
      error: msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'web_search',
      toolResult: { ok: false, error: msg },
    });
  }
}

/** 生成文件；返回是否出了文件、是否出了 PPTX，由主循环决定何时收尾 */
export async function runCreateArtifactCall(ctx: ToolCallContext & {
  review?: (text: string) => Promise<string>;
  prepareReview?: (texts: string[]) => Promise<string[]>;
  afterReview?: () => void;
  brief?: StepPlan['brief'];
  factSource: import('../exec/artifactFacts.ts').ArtifactSource;
  params: { saveDraft?: (content: string) => void };
  output: ReturnType<typeof documentOutput>;
  outputs: ReturnType<typeof documentOutputs>;
  pptxRequest: PptxRequest | undefined;
}): Promise<{ emittedArtifact: boolean; emittedPptx: boolean }> {
  const { call, stepCount, emit, conversation, params, output, outputs, pptxRequest } = ctx;
  let emittedArtifact = false;
  let emittedPptx = false;
  const formatRaw = String(call.args.format || 'markdown').toLowerCase();
  const format = (
    ['markdown', 'html', 'svg', 'docx', 'pptx'].includes(formatRaw)
      ? formatRaw
      : formatRaw === 'md'
        ? 'markdown'
        : formatRaw === 'word'
          ? 'docx'
          : formatRaw === 'ppt'
            ? 'pptx'
            : 'markdown'
  ) as 'markdown' | 'html' | 'svg' | 'docx' | 'pptx';
  const title = String(call.args.title || '生成文档');
  const toolTraceId = `trace_artifact_${stepCount}_${Date.now()}_${Math.random()}`;
  const executionTraceId = currentTraceId();
  const t0 = Date.now();

  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'create_artifact',
    purpose: `正在生成 ${format.toUpperCase()} 文件：${title}`,
  });

  try {
    // 参数被截断或不是合法 JSON 时直接报错让模型重试，不能拿空参数去生成一份空白文件
    const plan = ctx.brief;
    const attempt = { format, step: stepCount, toolTraceId,
      artifactPath: call.argsError ? 'unknown' : call.args.brief != null ? 'brief' : 'full' };
    const svgs = await traceStage('artifact.arguments', () => {
      if (call.argsError) throw new Error(call.argsError);
      if (outputs.length < 2 && (output === 'html' || output === 'presentation') && format !== FILE_FORMAT[output])
        throw new Error('请按要求使用 ' + FILE_FORMAT[output] + ' 格式生成文件');
      const figures = parseInlineSvgsArg(call.args.svgs);
      if (call.args.brief != null && (!plan || ctx.factSource.external || !output || FILE_FORMAT[output] !== format ||
        call.args.content || call.args.sectionsJson || pptxToolInput(call.args) || figures?.length)) {
        throw Error('当前要求或正文与 brief 不兼容，请去掉 brief，按完整文件格式生成。');
      }
      return figures;
    }, attempt);
    let content = typeof call.args.content === 'string' ? call.args.content : undefined;
    let sectionsJson = typeof call.args.sectionsJson === 'string' ? call.args.sectionsJson : undefined;
    // 仅容忍数组后多出的一个闭括号。完整解析后仍走原有审核与事实核对。
    if (format === 'docx' && sectionsJson && /\]\s*}\s*$/.test(sectionsJson)) {
      const candidate = sectionsJson.trimEnd().slice(0, -1);
      try {
        if (Array.isArray(JSON.parse(candidate))) sectionsJson = candidate;
      } catch { /* 保留原参，由渲染器报告结构错误 */ }
    }
    let slidesJson: unknown = pptxToolInput(call.args);
    if (ctx.review) {
      // Collect only visible fields so a slide or HTML document shares the same batch budget.
      if (ctx.prepareReview) {
        const fields: string[] = [];
        const collect = async (text:string) => { fields.push(text); return text; };
        if (content && format === 'html') await reviewHtml(content, collect);
        if (format === 'docx' && sectionsJson) await reviewFields(sectionsJson, collect);
        if (format === 'pptx') await reviewFields(slidesJson, collect);
        if (fields.length) await ctx.prepareReview(fields);
      }
      if (content && format === 'html') content = await reviewHtml(content, ctx.review);
      if (content && (format === 'markdown' || format === 'docx')) content = await ctx.review(content);
      if (format === 'docx' && sectionsJson) sectionsJson = String(await reviewFields(sectionsJson, ctx.review));
      if (format === 'pptx') slidesJson = await reviewFields(slidesJson, ctx.review);
    }
    ctx.afterReview?.();
    const artifact = await traceStage('artifact.create', () => createArtifactFile({
      format,
      factSource: ctx.factSource,
      title,
      fileName: typeof call.args.fileName === 'string' ? call.args.fileName : undefined,
      content,
      svgs,
      diagram: call.args.diagram,
      sectionsJson, slidesJson,
      pptxRequest,
      ...(call.args.brief != null ? plan?.render(call.args.brief, title) : {}),
    }), attempt);

    if (content !== undefined) params.saveDraft?.(content);
    emit({ type: 'artifact', artifact });
    emittedArtifact = true;
    emittedPptx ||= artifact.format === 'pptx';
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'create_artifact',
      ok: true,
      detail: `已生成 ${artifact.fileName} (${Math.max(1, Math.round(artifact.sizeBytes / 1024))} KB)`,
      durationMs: Date.now() - t0,
    });

    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'create_artifact',
      toolResult: {
        ok: true,
        fileName: artifact.fileName,
        format: artifact.format,
        downloadUrl: artifact.downloadUrl,
        // svg：布局 / 属性问题不拒绝，但要告诉模型，由它决定是否修正后用同一标题重新生成
        ...(artifact.warnings ? { warnings: artifact.warnings } : {}),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({
      type: 'tool_result',
      step: stepCount,
      traceId: toolTraceId,
      tool: 'create_artifact',
      ok: false,
      error: executionTraceId ? `${msg}（追踪编号：${executionTraceId}）` : msg,
      durationMs: Date.now() - t0,
    });
    conversation.push({
      role: 'tool',
      toolCallId: call.id,
      toolName: 'create_artifact',
      toolResult: { ok: false, error: msg },
    });
  }
  return { emittedArtifact, emittedPptx };
}

/** 记录数据缺口 */
export async function runRecordGapCall(ctx: ToolCallContext & {
  enterpriseAssets: 'auto' | 'none';
  gapEvidence: GapEvidenceCollector;
}): Promise<void> {
  const { call, stepCount, emit, conversation, enterpriseAssets, gapEvidence } = ctx;
  if (enterpriseAssets === 'none') {
    const blocked = { ok: false, code: 'ACCESS_DENIED', error: '本轮已选择不使用企业资产，未记录企业数据缺口' };
    emit({ type: 'tool_result', step: stepCount, tool: 'record_gap', ok: false, error: blocked.error, durationMs: 0 });
    conversation.push({ role: 'tool', toolCallId: call.id, toolName: 'record_gap', toolResult: blocked });
    return;
  }
  // 缺口记录：只写本机账本；证据（本轮真的查过 / 真的读不到）由 gapEvidence 核对，不信模型自述
  const t0 = Date.now();
  const toolTraceId = `trace_gap_${stepCount}_${Date.now()}_${Math.random()}`;
  emit({
    type: 'tool_call',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'record_gap',
    purpose: `正在记录数据缺口：${String(call.args.need ?? '').slice(0, 40)}`,
  });
  const gapRes = await runRecordGap(call.args, gapEvidence);
  const gapOk = gapRes.ok === true;
  emit({
    type: 'tool_result',
    step: stepCount,
    traceId: toolTraceId,
    tool: 'record_gap',
    ok: gapOk,
    detail: gapOk
      ? gapRes.recorded === 'new'
        ? `已记录新缺口（${String(call.args.need ?? '').slice(0, 30)}）`
        : `该缺口已存在，累计被挡住 ${gapRes.blocked_count} 次分析`
      : undefined,
    error: gapOk ? undefined : String(gapRes.error),
    // 结构化结果：聊天里的「缺口 N」标记用它，不靠解析 detail 文案
    gap: gapOk
      ? {
          id: String(gapRes.gap_id),
          kind: gapRes.kind as 'supply' | 'availability',
          need: String(gapRes.need),
          recorded: gapRes.recorded as 'new' | 'merged' | 'already_recorded_this_analysis',
          blockedCount: Number(gapRes.blocked_count),
        }
      : undefined,
    durationMs: Date.now() - t0,
  });
  conversation.push({ role: 'tool', toolCallId: call.id, toolName: 'record_gap', toolResult: gapRes });
}
