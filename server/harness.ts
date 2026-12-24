import { desktopDeviceList } from './desktopDeviceList.ts';
import { modelObject } from './exec/modelOutput.ts';
import { writeChapters } from './exec/chapterWriter.ts';
import { announce, gatherMaterials, stillValid, type MaterialContext } from './exec/materials.ts';
import { matchSourceWriting, stagesFromDag } from './exec/sourceDag.ts';
import { sumUsage } from '../src/shared/tokenUsage.ts';
import { nativeRuntime } from './thinking.ts';
import { limitMs, type TimeoutSettings } from '../src/shared/executionLimits.ts';
import { currentTraceId, traceStage } from './observability.ts';
import type {
  A2UIComponent,
  A2UISurface,
  DagNodeSpec,
  GatewaySettings,
  GroundSource,
  IntentKind,
  MemoryCategory,
  ModelEndpointConfig,
  ModelTokenRecord,
  SessionContextConfig,
  SkillDefinition,
  SkillToolId,
  StreamEvent,
  TableProfile,
  TokenUsage,
  UploadedDocumentContext,
} from '../src/shared/types.ts';
import {
  buildChartAnalysisSnapshot,
  downsampleSpcDataForDisplay,
  isGanttTimeString,
  parseA2UIChartMeta,
  parseA2UIChartThresholds,
  resolveA2UIChartSpec,
  toFiniteNumber,
  type SpcAnalysis,
} from '../src/shared/a2uiCharts.ts';
import { parseScenarioComponent, type SnapshotResolver } from '../src/shared/scenarioShiftCapacity.ts';
import { createArtifactFile, getStoredArtifact } from './artifacts.ts';
import { scrubDeadArtifactLinks } from './artifactLinks.ts';
import { parseInlineSvgsArg } from './svgSanitize.ts';
import { columnsToRows } from '../src/shared/chartRows.ts';
import { cleanComponentKeys, findBrokenComponents } from './boardCheck.ts';
import { MEMORY_TOOL_HINT_RE, SOUL_TOOL_HINT_RE } from './cognitionIntent.ts';
import {
  buildCognitivePromptBlocks,
  proposeSoulUpdate,
  upsertMemoryEntry,
} from './cognition.ts';
import {
  compileDagWithLLM,
  executeDagWorkflow,
  listAllDags,
  matchDagForPrompt,
  saveDagWithGovernance,
  updateExistingDag,
} from './dagEngine.ts';
import { getDocumentContexts } from './docParser.ts';
import { fixedBrandBodyCount, pptxRequestHint, pptxToolInput, preparePptxRequest, type PptxRequest } from './pptxRequest.ts';
import { TaskAbortedError, throwIfAborted } from './exec/abort.ts';
import { createStreamProgress, describeStreamProgress } from './modelStream.ts';
import { deliveryPhase, chapterBudget, documentBrief, documentOutput, documentOutputs, FILE_FORMAT, type FileFormat, wantsWebSources, writingPlan } from './exec/documentPlan.ts';
import { isSvgDesignRequest } from './exec/router.ts';
import { COMPARE_BLOCK_NOTICE, isWriteBlockedInCompare, summarizeBlockedWrite } from './compareGuard.ts';
import { describeToday } from './clock.ts';
import { looksLikeSkippedWorldTools, PLAN_ANSWER_NOTICE, PLAN_ANSWER_NUDGE, WORLD_PROMPT_RE } from './world/planAnswer.ts';
import { GapEvidenceCollector, hasConfiguredWorlds, ReferenceLedger, runRecordGap, runWorldTool, worldReadDetail, WORLD_TOOL_NAMES, type WorldToolName } from './world/index.ts';
import { SnapshotLedger } from './world/snapshotLedger.ts';
import { historyForEnterpriseScope } from '../src/shared/analysisCatalog.ts';
import { TimeSliceLedger } from './world/timeSliceLedger.ts';
import { inferSearchOptions, normalizeUrl } from './search.ts';
import { prepareReuse, recordQuery, reuseSummary, worldRecord, type QueryRecord } from './exec/queryReuse.ts';
import { executeReadOnlySql, getWorkbookSession } from './excelToSql.ts';
import { MERMAID_SYNTAX_BRIEF } from './mermaidRules.ts';
import { SVG_INLINE_BRIEF } from './svgRules.ts';
import { LONE_FIGURE_REASON, onlyFigures, toFigureComponent } from '../src/shared/a2uiFigure.ts';
import {
  GatewayHttpError,
  type GatewayTurnMessage,
  invokeGatewayModel,
  PROVIDER_CATALOG,
  runSharedTavilyWebSearch,
} from './gateway.ts';
import {
  getEnabledSkills,
  getEnabledToolIds,
  importSkillFromSkillsSh,
  installCustomSkill,
  updateExistingSkill,
} from './skills.ts';

const CHART_PALETTE = ['#2563EB', '#0EA5E9', '#16A34A', '#D97706', '#6366F1', '#DC2626'];

interface SmallModelRoutingResult {
  workflow: IntentKind;
  matchedSkillIds: string[];
  reason: string;
  usage?: TokenUsage;
}

function deliveryRoute(prompt: string): SmallModelRoutingResult | undefined {
  const output = documentOutput(prompt);
  if (output) return {
    workflow: 'artifact_creation',
    matchedSkillIds: [output === 'word' || output === 'presentation' ? 'artifact-office-docs' : 'artifact-md-html'],
    reason: '明确要求交付文件 ' + output,
  };
}

function deterministicFallbackRoute(
  prompt: string,
  tables: TableProfile[],
  docs: UploadedDocumentContext[],
  skills: SkillDefinition[],
  historyCount: number,
  /** A/B 对照：跳过 DAG 匹配，让路由回到常规工作流 */
  skipDag = false
): SmallModelRoutingResult {
  const delivery = deliveryRoute(prompt);
  if (delivery) return delivery;
  const lower = prompt.toLowerCase();

  // Check custom or enabled skill trigger matches first
  const matchedCustoms = skills.filter(
    (s) => !s.builtIn && s.triggers.some((t) => lower.includes(t.toLowerCase()))
  );
  if (matchedCustoms.length > 0) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: matchedCustoms.map((s) => s.id),
      reason: `命中自定义技能「${matchedCustoms.map((s) => s.name).join('、')}」`,
    };
  }

  if (
    /(创建|新建|修改|调整|设计|更新|优化|查看).{0,16}(dag|状态机|多阶段工作流|工作流节点)/i.test(
      prompt
    )
  ) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: '识别到 DAG 工作流创建/修改意图，将调用 create_dag / update_dag 工具并持久化',
    };
  }

  const matchedDag = skipDag ? null : matchDagForPrompt(prompt, tables, docs);
  if (matchedDag) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: `命中 DAG 状态机「${matchedDag.name}」`,
    };
  }

  if (
    /(skills\.sh|导入.*skill|导入.*技能|安装.*skill|安装.*技能|新增.*技能|创建.*技能|调整.*技能|修改.*技能|优化.*skill|学会.*工作流)/i.test(
      prompt
    )
  ) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: '识别到 Skill 导入/创建/微调意图，将调用技能工程工具在会话中完成并测试',
    };
  }

  if (/(总结.*历史|历史会话|总结.*刚才|对话总结|会议纪要|复盘.*对话)/i.test(prompt) && historyCount > 0) {
    return {
      workflow: 'session_summary',
      matchedSkillIds: ['session-summarizer'],
      reason: '识别到历史会话总结意图，将梳理上下文结论与行动项',
    };
  }

  // 信息图 / 流程图 / 海报 / 图标：生成经服务端校验的 SVG 产物（要生成 md / html / ppt / word 的上面已先接走）
  if (tables.length === 0 && isSvgDesignRequest(prompt)) {
    return {
      workflow: 'artifact_creation',
      matchedSkillIds: ['artifact-svg-design'],
      reason: '识别到信息图 / 流程图设计意图，将设计 SVG 矢量图并生成可预览下载的产物',
    };
  }

  if (/(最新新闻(?!稿)|今日新闻(?!稿)|热搜|联网搜索|搜一下.*新闻(?!稿)|查一下.*新闻(?!稿))/i.test(lower) || (!docs.length && !tables.length && /(新闻(?!稿)|热搜|联网|搜索|实时动态|news)/i.test(lower))) {
    return {
      workflow: 'news_search',
      matchedSkillIds: ['news-web-search'],
      reason: '识别到实时新闻/资讯检索意图，将调用联网搜索并附带溯源链接',
    };
  }

  if (
    tables.length > 0 &&
    /(excel|sql|表格|工作簿|图表|占比|排名|汇总|平均|总计|趋势|对比|毛利|订单|客户|字段|数据|分析|报告)/i.test(
      lower
    )
  ) {
    return {
      workflow: 'excel_sql_analysis',
      matchedSkillIds: ['excel-sql-analytics'],
      reason: `识别到 Excel 多表分析意图（活跃 ${tables.length} 张 SQLite 表），将执行 SQL 核数与联动图表呈现`,
    };
  }

  if (docs.length > 0) {
    return {
      workflow: 'document_qa',
      matchedSkillIds: ['doc-context-reader'],
      reason: `结合已解析的 ${docs.length} 份文档上下文进行精读与问答`,
    };
  }

  if (tables.length > 0 && historyCount === 0) {
    return {
      workflow: 'excel_sql_analysis',
      matchedSkillIds: ['excel-sql-analytics'],
      reason: '当前工作区已载入 Excel SQLite 表，优先启用 SQL 分析技能',
    };
  }

  return {
    workflow: 'general_qa',
    matchedSkillIds: [],
    reason: '常规通用问答模式，直接快速响应',
  };
}

// 设备清单是会话分析结果。明确的文件交付与技能仍沿用原有路由。
function wantsDeviceList(prompt: string): boolean {
  return /设备/.test(prompt) && /列表|清单|表格|明细/.test(prompt) &&
    /桌面|看板/.test(prompt) &&
    !/导出|下载|文件|附件|报告|网页|文档|新闻|搜索|技能|工作流|订阅|事件|历史|班次|试算|HTML|PDF|PPT|Word|Excel|CSV|Markdown|SVG|DAG/i.test(prompt) &&
    !documentOutput(prompt);
}

/** 规则直达路由（命中则不调小模型）。导出仅为单测。 */
export function shouldBypassSmallModelRouter(
  prompt: string,
  tables: TableProfile[],
  docs: UploadedDocumentContext[],
  skills: SkillDefinition[],
  historyCount: number,
  skipDag = false
): SmallModelRoutingResult | null {
  const delivery = deliveryRoute(prompt);
  if (delivery) return delivery;
  const lower = prompt.toLowerCase();

  // 1. Custom skill trigger match
  const matchedCustoms = skills.filter(
    (s) => !s.builtIn && s.triggers.some((t) => lower.includes(t.toLowerCase()))
  );
  if (matchedCustoms.length > 0) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: matchedCustoms.map((s) => s.id),
      reason: `直达自定义技能「${matchedCustoms.map((s) => s.name).join('、')}」`,
    };
  }

  // 1.5 Explicit DAG engineering (create/update DAG) or direct DAG state-machine match
  if (
    /(创建|新建|修改|调整|设计|更新|优化|查看).{0,16}(dag|状态机|多阶段工作流|工作流节点)/i.test(
      prompt
    )
  ) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: '直达 DAG 状态机创建/修改工作流',
    };
  }

  const matchedDag = skipDag ? null : matchDagForPrompt(prompt, tables, docs);
  if (matchedDag) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: `直达 DAG 状态机「${matchedDag.name}」`,
    };
  }

  // 2. Explicit skill engineering intent
  if (
    /(skills\.sh|导入.*skill|导入.*技能|安装.*skill|安装.*技能|新增.*技能|创建.*技能|调整.*技能|修改.*技能|优化.*skill)/i.test(
      prompt
    )
  ) {
    return {
      workflow: 'custom_skill',
      matchedSkillIds: [],
      reason: '直达技能工程工作流',
    };
  }

  // 4. 信息图 / 流程图 / 海报 / 图标（没有载入表格时；有表格的多半是按数据出图，交给图表组件）
  if (tables.length === 0 && isSvgDesignRequest(prompt)) {
    return {
      workflow: 'artifact_creation',
      matchedSkillIds: ['artifact-svg-design'],
      reason: '直达 SVG 矢量图设计工作流',
    };
  }

  if (docs.length && !tables.length && /(?:解释|分析|总结|整理|提取|概括|说明)/.test(prompt)
    && /(?:附件|文档|这份|不要生成|无需生成)/.test(prompt)
    && !/(?:联网|搜索|生成|导出|创建|制作|安装|历史会话|工作流|技能)/.test(prompt.replace(/(?:不要|无需)生成/g, ''))) {
    return { workflow: 'document_qa', matchedSkillIds: ['doc-context-reader'], reason: '明确询问已载入文档内容' };
  }
  // 4. Explicit live news search
  if (/(最新新闻(?!稿)|今日新闻(?!稿)|热搜|联网搜索|搜一下.*新闻(?!稿)|查一下.*新闻(?!稿))/i.test(lower)) {
    return {
      workflow: 'news_search',
      matchedSkillIds: ['news-web-search'],
      reason: '直达实时联网新闻检索',
    };
  }

  // 4.5 更宽松的新闻意图（如「搜索今日 AI 领域最新重要新闻」）：与入口层 router.ts 的规则保持一致，
  // 否则这类问题会白白多走一次小模型路由。只在没有表格/文档竞争时生效，避免"最新订单"之类被误判；
  // "新闻稿"是写作需求，不算检索。
  if (
    tables.length === 0 &&
    docs.length === 0 &&
    /(新闻(?!稿)|资讯|热搜|联网|搜索.{0,20}(最新|今[日天]|近期|动态)|(最新|今[日天]|近期).{0,12}(动态|消息|进展|发布))/i.test(lower)
  ) {
    return {
      workflow: 'news_search',
      matchedSkillIds: ['news-web-search'],
      reason: '直达实时联网新闻检索',
    };
  }

  // 5. Explicit session summary
  if (/(总结.*历史|历史会话|总结.*刚才|对话总结|复盘.*对话)/i.test(prompt) && historyCount > 0) {
    return {
      workflow: 'session_summary',
      matchedSkillIds: ['session-summarizer'],
      reason: '直达历史会话总结',
    };
  }

  // 6. Unambiguous Excel SQL analysis (Excel loaded, no docs competing)
  if (
    tables.length > 0 &&
    docs.length === 0 &&
    (historyCount === 0 ||
      /(excel|sql|表|占比|排名|汇总|平均|总计|趋势|对比|毛利|订单|客户|字段|数据|分析|报告|图|多少|top|活跃|人数|部门)/i.test(
        lower
      ))
  ) {
    return {
      workflow: 'excel_sql_analysis',
      matchedSkillIds: ['excel-sql-analytics'],
      reason: `直达 Excel SQL 分析（${tables.length} 张表）`,
    };
  }

  // 7. Plain general chat with no tables & no docs & no news/artifact keywords
  if (
    tables.length === 0 &&
    docs.length === 0 &&
    !/(新闻|最新|今天|近期|搜索|联网|创建|生成|导出|ppt|word|html|markdown|总结)/i.test(lower)
  ) {
    return {
      workflow: 'general_qa',
      matchedSkillIds: [],
      reason: '直达通用问答模式',
    };
  }

  return null;
}

async function routeWithSmallModel(params: {
  timeouts?: TimeoutSettings;
  endpoint: ModelEndpointConfig;
  prompt: string;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  skills: SkillDefinition[];
  historyCount: number;
  /** A/B 对照：跳过 DAG 匹配 */
  skipDag?: boolean;
  /** 取消信号：用户点"停止"时中止路由请求 */
  signal?: AbortSignal;
}): Promise<SmallModelRoutingResult> {
  const { endpoint, prompt, tables, docs, skills, historyCount, signal, skipDag = false } = params;

  // Explicit workflow + file request: the registered workflow must support delivery.
  if (documentOutput(prompt) && /(?:按|使用|沿用|复用|调用).{0,18}(流程|模板|工作流|技能|DAG)/i.test(prompt)) {
    const dag = skipDag ? null : matchDagForPrompt(prompt, tables, docs);
    if (dag?.nodes.some(n => n.tools?.includes('create_artifact') &&
        (n === dag.nodes.at(-1) || n.role === 'reviewer' || n.role === 'synthesizer'))) {
      return {workflow:'custom_skill', matchedSkillIds:[], reason:'使用支持文件交付的工作流 '+dag.name};
    }
    const skill = skills.find(s => !s.builtIn && s.tools.includes('create_artifact') &&
      s.triggers.some(t => t && prompt.toLowerCase().includes(t.toLowerCase())));
    if (skill) {
      const delivery = deliveryRoute(prompt)!;
      return {...delivery, matchedSkillIds:[...delivery.matchedSkillIds,skill.id], reason:delivery.reason+' · 复用 '+skill.name};
    }
  }

  const fastHit = shouldBypassSmallModelRouter(prompt, tables, docs, skills, historyCount, skipDag);
  if (fastHit) {
    return fastHit;
  }

  const fallback = deterministicFallbackRoute(prompt, tables, docs, skills, historyCount, skipDag);

  const skillCatalogSummary = skills
    .map(
      (s) =>
        `- "${s.id}" (${s.workflow}): ${s.name} | 触发词:[${s.triggers.slice(0, 6).join(',')}]`
    )
    .join('\n');

  const deadline = AbortSignal.timeout(limitMs('route', params.timeouts));
  const routerSystem = `小模型前置路由器：根据输入与上下文输出工作流和 Skill。
上下文: 表=${tables.length}(${tables.map((t) => t.tableName).join(',') || '无'}), 文档=${docs.length}(${docs.map((d) => d.fileName).join(',') || '无'}), 历史=${historyCount}
可用Skill:
${skillCatalogSummary}
workflow枚举: excel_sql_analysis | document_qa | news_search | artifact_creation | session_summary | custom_skill | general_qa
只输出JSON: {"workflow":"...","matchedSkillIds":["..."],"reason":"<=24字中文说明"}`;

  try {
    const resp = await invokeGatewayModel({
      endpoint,
      tier: 'lightweight',
      systemInstruction: routerSystem,
      messages: [{ role: 'user', text: prompt }],
      allowTools: false,
      jsonMode: true,
      // 路由只输出一小段 JSON：设上限（给推理 token 留余量），超限时由 fallback 路由兜底
      maxOutputTokens: 1024,
      timeouts: params.timeouts,
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
    });

    const rawText = (resp.text || '').trim();
    const parsed = modelObject(rawText) as {
      workflow?: string;
      matchedSkillIds?: unknown;
      reason?: string;
    };

    const validWorkflows: IntentKind[] = [
      'excel_sql_analysis',
      'document_qa',
      'news_search',
      'artifact_creation',
      'session_summary',
      'general_qa',
      'custom_skill',
    ];
    let workflow: IntentKind = validWorkflows.includes(parsed.workflow as IntentKind)
      ? (parsed.workflow as IntentKind)
      : fallback.workflow;

    if (workflow === 'excel_sql_analysis' && tables.length === 0) {
      workflow = docs.length > 0 ? 'document_qa' : fallback.workflow;
    }

    // A workflow change must not carry the previous workflow's skills or tools with it.
    const enabledIds = new Set(skills.filter(s => s.workflow === workflow).map(s => s.id));
    const matchedSkillIds = Array.isArray(parsed.matchedSkillIds)
      ? parsed.matchedSkillIds.map(String).filter((id) => enabledIds.has(id))
      : [];

    return {
      workflow,
      matchedSkillIds: matchedSkillIds.length > 0 ? matchedSkillIds
        : workflow === fallback.workflow ? fallback.matchedSkillIds : [],
      reason:
        typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim()
          : fallback.reason,
      usage: resp.usage,
    };
  } catch {
    // 取消不是路由失败：不能悄悄退回规则路由继续往下跑
    throwIfAborted(signal);
    if (deadline.aborted) return { ...fallback, reason: '小模型路由超时，采用规则。' + fallback.reason };
    return { ...fallback, reason: '小模型路由异常，采用规则。' + fallback.reason };
  }
}

function buildSchemaPrompt(
  tables: TableProfile[],
  tableNotes?: Record<string, string>
): string {
  return tables
    .map((t) => {
      const cols = t.columns
        .map((c) => {
          const samples = c.sampleValues
            .slice(0, 2)
            .map((v) => {
              if (typeof v === 'string') {
                const s = v.length > 24 ? `${v.slice(0, 24)}…` : v;
                return `"${s}"`;
              }
              return String(v);
            })
            .join(',');
          const aliasNote = c.originalName !== c.name ? `(${c.originalName})` : '';
          return `  - ${c.name}[${c.sqlType}]${aliasNote}${samples ? ` eg:${samples}` : ''}`;
        })
        .join('\n');
      const note = tableNotes?.[t.tableName]?.trim();
      return `表 "${t.tableName}" (${t.sheetName}, ${t.rowCount}行)${
        note ? ` | 备注:${note}` : ''
      }:\n${cols}`;
    })
    .join('\n\n');
}

function extractQueryKeywords(queryText: string): string[] {
  const tokens = new Set<string>();
  const clean = queryText.toLowerCase().trim();
  if (!clean) return [];

  const asciiWords = clean.match(/[a-z0-9_.-]{2,}/g) || [];
  for (const w of asciiWords) tokens.add(w);

  const cjkRuns = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of cjkRuns) {
    if (run.length <= 4) tokens.add(run);
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return Array.from(tokens);
}

function splitDocumentChunks(text: string, maxChunkChars = 850): string[] {
  const blocks = text
    .split(/\n{2,}|(?=^#{1,4}\s+)/m)
    .map((b) => b.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buf = '';

  for (const block of blocks) {
    if (block.length > maxChunkChars) {
      if (buf) {
        chunks.push(buf);
        buf = '';
      }
      for (let i = 0; i < block.length; i += maxChunkChars) {
        chunks.push(block.slice(i, i + maxChunkChars));
      }
      continue;
    }
    if (buf.length + block.length + 2 > maxChunkChars && buf) {
      chunks.push(buf);
      buf = block;
    } else {
      buf = buf ? `${buf}\n\n${block}` : block;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.length > 0 ? chunks : [text.slice(0, maxChunkChars)];
}

/** 章节大纲占用的字数上限（独立于片段预算，只放标题与载入状态，不放正文）。 */
const OUTLINE_MAX_CHARS = 3_000;
/** 大纲里单个标题最多保留的字数。 */
const OUTLINE_TITLE_MAX = 60;
/** 大纲最多列出的章节标题数；超出的部分在末尾说明数量。 */
const OUTLINE_MAX_ITEMS = 200;

/**
 * 为"按片段注入"的长文档生成完整章节大纲，并标注每个章节的正文是否已载入。
 *
 * 为什么需要：片段注入时模型只看得到部分正文；若不给全貌，生成报告时目录与章节导航
 * 要么残缺、要么靠臆测补全。大纲只含标题与载入状态，成本很小（上限 OUTLINE_MAX_CHARS）。
 *
 * 载入状态按"章节所跨的片段"判断：章节从标题所在片段开始，延续到下一个标题之前；
 * 其跨越的片段全部被选中 = 已载入，部分被选中 = 部分载入，一个都没选中 = 正文未载入。
 * 没有标题（纯文本）或标题少于 2 个的文档不生成大纲，返回空串。
 */
function buildDocumentOutline(chunks: string[], pickedIdx: Set<number>): string {
  // 1) 收集所有标题及其所在片段、是否位于片段开头
  const heads: { chunk: number; atStart: boolean; level: number; title: string }[] = [];
  chunks.forEach((text, chunk) => {
    for (const m of text.matchAll(/^(#{1,4})\s+(.+)$/gm)) {
      heads.push({
        chunk,
        atStart: (m.index ?? 0) === 0,
        level: m[1].length,
        title: m[2].trim(),
      });
    }
  });
  if (heads.length < 2) return '';

  // 2) 逐个标题判断载入状态
  const lines: string[] = [];
  let used = 0;
  let listed = 0;
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    const next = heads[i + 1];
    // 章节末片段：下一个标题若位于片段开头，则上一个片段是本章最后一段；否则本章延伸到该片段
    const last = next ? (next.atStart ? next.chunk - 1 : next.chunk) : chunks.length - 1;
    const end = Math.max(h.chunk, last);
    let loaded = 0;
    for (let c = h.chunk; c <= end; c++) if (pickedIdx.has(c)) loaded++;
    const total = end - h.chunk + 1;
    const status = loaded === 0 ? '正文未载入' : loaded === total ? '已载入' : '部分载入';
    const title =
      h.title.length > OUTLINE_TITLE_MAX ? `${h.title.slice(0, OUTLINE_TITLE_MAX)}…` : h.title;
    const line = `${'  '.repeat(Math.min(h.level - 1, 3))}- ${title} 〔${status}〕`;
    if (listed >= OUTLINE_MAX_ITEMS || used + line.length + 1 > OUTLINE_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
    listed++;
  }
  const omitted = heads.length - listed;
  if (omitted > 0) lines.push(`（另有 ${omitted} 个章节标题因篇幅略去）`);
  return lines.join('\n');
}

export function buildDocumentsPrompt(
  docs: UploadedDocumentContext[],
  queryText: string,
  workflow: IntentKind
): string {
  if (docs.length === 0) return '';

  const totalChars = docs.reduce((acc, d) => acc + d.fullText.length, 0);
  const wantsFullOverview =
    workflow === 'session_summary' ||
    /(全文|通篇|完整|所有页|逐页|整篇|全部内容|提纲|大纲|总结.*文档)/i.test(queryText);
  // 需要覆盖全文的任务（总结类提示词，或生成文档/页面产物）：片段按位置均匀铺开，
  // 而不是按关键词相关性挑选，否则成品会只围绕少数章节，其余部分靠臆测补全。
  const wantsEvenCoverage = wantsFullOverview || workflow === 'artifact_creation';

  if (totalChars <= 4500) {
    return docs
      .map(
        (d) =>
          `### 文档: ${d.fileName} (${d.fileType.toUpperCase()}, ${d.charCount}字)\n${d.fullText}`
      )
      .join('\n\n---\n\n');
  }

  if (workflow === 'artifact_creation' && totalChars > 14000 && !docs.some(d => /^#{1,6}\s/m.test(d.fullText))) {
    return '按行号分区摘录，未载入部分不可推断。\n' + documentBrief(docs, 7500);
  }
  let budget = wantsFullOverview ? 14_000 : 7_500;
  const keywords = extractQueryKeywords(queryText);

  return docs
    .map((d, docIdx) => {
      const perDocBudget = Math.max(1500, Math.floor(budget / (docs.length - docIdx)));
      if (d.fullText.length <= perDocBudget) {
        budget -= d.fullText.length;
        return `### 文档: ${d.fileName} (${d.fileType.toUpperCase()}, ${d.charCount}字)\n${d.fullText}`;
      }

      const chunks = splitDocumentChunks(d.fullText, 850);
      // 均匀铺开：按预算估算能放下几段，在全文上等距取样，并保留最后一段
      const evenSet = new Set<number>();
      if (wantsEvenCoverage) {
        const avgLen = d.fullText.length / chunks.length + 20;
        const slots = Math.max(1, Math.floor(perDocBudget / avgLen));
        const stride = chunks.length / slots;
        for (let k = 0; k < slots; k++) evenSet.add(Math.min(chunks.length - 1, Math.floor(k * stride)));
        evenSet.add(chunks.length - 1);
      }
      const scored = chunks.map((text, idx) => {
        const lower = text.toLowerCase();
        let score = idx === 0 ? 2.5 : 0; // Always bias intro chunk slightly
        // 均匀取样的加分要压过标题加分（0.6），保证覆盖不被"标题多的段"挤掉
        if (evenSet.has(idx)) score += 2;
        if (wantsEvenCoverage && (idx === 0 || idx === chunks.length - 1)) score += 1000;
        for (const kw of keywords) {
          if (lower.includes(kw)) {
            score += kw.length >= 3 ? 3 : 1.5;
          }
        }
        if (/^#{1,4}\s+/m.test(text)) score += 0.6;
        return { idx, text, score };
      });

      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

      const picked: { idx: number; text: string }[] = [];
      let used = 0;
      for (const item of scored) {
        if (used + item.text.length + 20 > perDocBudget && picked.length > 0) continue;
        picked.push({ idx: item.idx, text: item.text });
        used += item.text.length + 20;
        if (used >= perDocBudget) break;
      }
      picked.sort((a, b) => a.idx - b.idx);
      budget -= used;

      const body = picked.map((p) => p.text).join('\n\n[...片段间隔...]\n\n');
      // 片段注入时附上完整章节大纲，让模型知道全貌，以及哪些章节的正文没有看到
      const outline = buildDocumentOutline(chunks, new Set(picked.map((p) => p.idx)));
      const outlineBlock = outline
        ? `\n#### 文档大纲（全部章节；〔正文未载入〕的章节只有标题，不得编造其内容）\n${outline}\n#### 已载入的正文片段\n`
        : '\n';
      return `### 文档: ${d.fileName} (${d.fileType.toUpperCase()}, 全文${d.charCount}字, 按相关性提取 ${picked.length}/${chunks.length} 段)${outlineBlock}${body}`;
    })
    .join('\n\n---\n\n');
}

/** 各工具的使用时机。只列本次请求真正提供的工具：提到却没提供，模型会照着调用，有的服务商会因此拒绝整次请求。 */
const TOOL_HINTS: [SkillToolId[], string][] = [
  [['web_search'], '查新闻先调 `web_search`（检索词写明具体年月）'],
  [['create_artifact'], '生成 MD/HTML/DOCX/PPTX 或图片文件调 `create_artifact`'],
  [['install_skill', 'import_skills_sh', 'update_skill'], '技能导入/创建/修改调对应工具'],
  [['create_dag', 'update_dag'], '创建或修改多阶段工作流调 `create_dag` / `update_dag`'],
  [['save_memory'], '沉淀长期业务口径或偏好调 `save_memory`'],
  [['propose_soul_update'], '只有用户要求调整协作原则或边界时才调 `propose_soul_update`'],
];

function toolRule(tools: SkillToolId[]): string {
  if (!tools.length) return '这一步没有可用工具：直接作答，不要调用任何工具。';
  const hints = TOOL_HINTS.filter(([names]) => names.some((n) => tools.includes(n))).map(([, text]) => text);
  // 不罗列工具名：只剩一个不相关的工具时，写出来等于暗示模型去用它
  return `只调用本次请求提供的工具，用不上就直接作答。${hints.length ? `${hints.join('；')}。` : ''}`;
}

function buildHarnessSystemPrompt(params: {
  /** 本次请求实际提供给模型的工具 */
  tools: SkillToolId[];
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  queryText: string;
  workflow: IntentKind;
  matchedSkills: SkillDefinition[];
  contextConfig?: SessionContextConfig;
  allSkillsSummary?: string;
  handoffContext?: string;
  cognitiveStableHeader?: string;
  cognitiveMemoryBlock?: string;
  rollingSummary?: string;
}): string {
  const {
    tools,
    tables,
    docs,
    queryText,
    workflow,
    matchedSkills,
    contextConfig,
    allSkillsSummary,
    handoffContext,
    cognitiveStableHeader,
    cognitiveMemoryBlock,
    rollingSummary,
  } = params;

  const skillSection =
    matchedSkills.length > 0
      ? matchedSkills
          .map((s) => `### Skill: ${s.name}\n${s.instructions}`)
          .join('\n\n')
      : '通用协同模式：直接准确作答。';

  const excelSection =
    tables.length > 0
      ? `## Excel SQLite 表\n${buildSchemaPrompt(tables, contextConfig?.tableNotes)}\n\n## 图表与看板规范\n- 先用 \`run_sql\` 核实数字，**尽量用 1～2 条 SQL（或同轮并行多个 \`run_sql\`）一次取齐所需维度数据，避免多轮零碎查表**。\n- 26种专业图表按需选用：\n  * 通用基础(10)：\`horizontal_bar\`(横向排名)、\`bar\`(分组)、\`stacked_bar\`(堆叠构成)、\`combo\`(柱折双轴：总量+均值/比率)、\`line\`/\`area\`(趋势)、\`pie\`(占比<=7项)、\`scatter\`(相关)、\`radar\`(多维画像)、\`funnel\`(转化漏斗)。\n  * 制造运营一档(5)：\`pareto\`(80/20停机/缺陷帕累托)、\`waterfall\`(OEE损耗瀑布拆解)、\`spc_control\`(SPC控制图：CL/UCL/LCL及连续7点偏移)、\`heatmap\`(二维热力矩阵：xKey×labelKey或宽表多列)、\`gauge\`(单值仪表盘/多行子弹图，可传thresholds.target)。\n  * 精益分析一档(5)：\`yamazumi\`(山积图/产线平衡：工位堆叠作业时间+Takt线thresholds.target+LOB)、\`histogram\`(过程能力直方图：原始观测值分箱或已分箱频数，thresholds.lcl/ucl/target算Cp/Cpk)、\`dumbbell\`(改善前后哑铃图：series[0]前 vs series[1]后或thresholds.target)、\`boxplot\`(波动箱线图：min/q1/median/q3/max五数列或xKey分组原始明细)、\`quadrant\`(四象限散点：thresholds.xTarget/yTarget或均值线)。\n  * 制造&精益二档(6)：\`gantt\`(排程/设备时间轴：xKey=任务/机台,labelKey=产线/状态,series=[start,end或duration]支持数字或HH:mm/ISO时间,可选thresholds.target参考线)、\`treemap\`(层级矩形树图：xKey=叶节点,labelKey=父级分组,series[0]=面积值)、\`tornado\`(敏感性/正反偏差龙卷风图：series=[低/负,高/正]围绕thresholds.target按波动降序)、\`vsm\`(精益价值流：xKey=工序,series=[va,nva,可选wip]自动算LT与PCE%)、\`andon\`(产线/机台安灯状态墙：xKey=机台,labelKey=状态文本,series=[核心指标,可选副指标],thresholds.target)、\`sankey\`(流向桑基图：xKey=源节点,labelKey=目标节点,series[0]=流量)。\n- 简单问题输出单个 \`\`\`chart 块或单组件 \`emit_report_ui\`；复杂多维用 \`\`\`composite 或 \`emit_report_ui\` 多组件(metric_grid+chart+table+insight)。并排用 \`half\`(6+6) 或 \`wide\`+\`narrow\`(7+5)，**\`insight\` 必须 \`"layout":"full"\` 跨整行**（可用 \`childrenJson\` 传 composite 子组件或直接平铺到 \`components\`）。\n- 用户既要数据又要流程、阶段、排查步骤等机制时，在同一个 composite 里加一个 \`{"kind":"figure","figure":{…}}\`，figure 的内容与下文 \`\`\`diagram 的 JSON 相同；只要流程不要数据时直接写 \`\`\`diagram；只要数据时不加。`
      : '';

  const docsSection =
    docs.length > 0
      ? `## 上下文文档（按需片段）\n${buildDocumentsPrompt(docs, queryText, workflow)}`
      : '';

  const customInstrSection = contextConfig?.customInstructions?.trim()
    ? `\n## 会话规则\n${contextConfig.customInstructions.trim()}`
    : '';

  const rollingSummarySection = rollingSummary?.trim()
    ? `\n## 历史对话滚动摘要\n${rollingSummary.trim()}`
    : '';

  const registryHint = allSkillsSummary
    ? `\n## 已注册技能与 DAG 工作流（修改时优先复用已有 ID，避免重复）\n${allSkillsSummary}`
    : '';

  return `${cognitiveStableHeader ? `${cognitiveStableHeader}\n\n` : ''}你是多模态智能工作台助手，当前工作流: ${workflow}。
## 激活 Skill
${skillSection}${cognitiveMemoryBlock ? `\n\n${cognitiveMemoryBlock}` : ''}${customInstrSection}${rollingSummarySection}
${excelSection}
${docsSection}${registryHint}
## 当前时间
${describeToday()}
## 输出规范
1. ${toolRule(tools)}
2. 文档深度解析、外部世界(MES/APS/工单)与运营数据洞察可结合 \`\`\`mermaid、\`\`\`kpi、\`\`\`chart（支持 26 种制造/精益/通用图型：如 \`pareto\` / \`waterfall\` / \`spc_control\` / \`heatmap\` / \`gauge\` / \`yamazumi\` / \`histogram\` / \`dumbbell\` / \`boxplot\` / \`quadrant\` / \`gantt\` / \`treemap\` / \`tornado\` / \`vsm\` / \`andon\` / \`sankey\`）、\`\`\`composite、\`\`\`insight 内嵌块或 \`emit_report_ui\` 增强可读性，所有结论与数字须来自真实工具结果或原文并标注出处。内嵌 mermaid 时：${MERMAID_SYNTAX_BRIEF}${SVG_INLINE_BRIEF}
3. 调用 \`emit_report_ui\` 时把结论放入 \`insight\` 组件即可，无需再大段重复正文。
4. 外部系统数据（工单、设备、事件等）只能通过 \`world_list\` / \`world_describe\` / \`world_observe\` / \`world_poll\` / \`world_query\` 读取（均为只读；只读刷新不得推进仿真）：先 \`world_list\` 取世界 ID，需要了解有什么数据、字段含义、缺什么时用 \`world_describe\`（注意 capabilities.binding.time_basis），不得编造对象 ID、字段或游标；事件按 id 去重；来源不可用就如实告知，不要用记忆或猜测代替。引用外部数据时说明来源（工具结果里的 source）；卡片里标为 not_connected 的数据就是没接入，直接告诉用户缺什么，不要拿别的数据替代；不同世界的记录只有「标识符类型相同且值完全相等」才算同一个业务实体，不得按名称相近来关联；null 表示缺证据，不等于 0。\`world_query\` 用于卡片里 kind 为 query 的命名查询：参数按卡片声明传入，带 from_operation 的是「引用型参数」，值必须原样取自那个操作的返回，不得编造，也不得把用户给的工单号当引用；有 time_context 时分列业务截止（business_as_of）、采集时间（captured_at）、本机接收（received_at）和站点投影（site_time），只有证据完整的业务水位适用于业务新鲜度；仅有 as_of 时写「来源时间，口径未声明」，不得用墙钟年龄判断仿真业务过期，快照不得说成实时；按 scope 说明公开范围、时间窗和执行方式，未公开值不推断；未验证限制、缺失、截断或分页须披露，局部证据不得说成全厂。问「今天/上一班/最近 24 小时」时：新闻等现实问题用上方「当前时间」；世界问题以工具结果里的 relative_window 为准，站点日期取来源投影，缺锚只答分钟，当前班次和上一班以 relative_window 为准，unavailable 时说明原因，不得按浏览器时区推算，最近 24 小时按 1440 分钟，不得用服务端日期冒充仿真日。同一次分析读到两个世界后，以工具结果里的 reconcile 为准：status 不是 comparable 就说明不可精确对账，不得推断一致或超期。回包顶层或 data 里带 time_base，或卡片字段的 meaning / unit 写明了时间基（例如「按运行虚拟分钟计」「墙钟」「UTC」）时，回答在引用这些数字的地方必须原样写出这个时间基：不要把虚拟分钟换算成日期或时刻，不要用本机或浏览器时区规则重算来源给出的站点时刻，换算不了就如实给出原值和单位，用户追问实际日期时说明数据只有运行内的时间、没有日历日期，不得编造；maturity 不是 verified 的查询要说明数据未经验证；错误码 NOT_VISIBLE 表示「不存在或无权查看」（服务端刻意不区分），不要猜是哪种、不要换着编号反复试，也不要当成数据缺口。
5. 班次产能 / 人员配置试算：只有当某项 \`world_query\` 的结果里带 \`snapshot_id\`（世界声明它返回试算快照）才能做。完整快照和当前实际分配由服务端保存，你看不到也不需要复述；用 \`emit_report_ui\` 的 \`scenario\` 组件，只填 \`snapshotId\` 和要试的改动（scenarioJson：各工序人数等）。没有 snapshot_id、或结果说没有当前实际分配，就不要做试算，如实告诉用户缺什么（可 \`record_gap\`）。试算结果是按名义节拍和标准工时的稳态估算，不是实际产出预测，别说成「一定能产出」。
6. 回答外部系统相关问题时，如果问题答不全是因为世界本身的原因——卡片里没有这类数据（先 \`world_describe\` 确认），或卡片里有但这次读取失败/读回为空——用 \`record_gap\` 记一条缺口（只写本机，不改外部系统），然后继续用已有数据回答并如实说缺了什么。「数据其实有、只是你没找到」不是缺口；不要为了「最好能有」而记；缺口字段里不要写世界返回的具体数值。${handoffContext ? `\n## 升级交接\n${handoffContext}` : ''}`;
}

export function selectToolsForWorkflow(
  workflow: IntentKind,
  matchedSkills: SkillDefinition[],
  hasWorkbook: boolean,
  prompt: string,
  enterpriseAssets: 'auto' | 'none' = 'auto',
): SkillToolId[] {
  const toolSet = new Set<SkillToolId>();

  for (const s of matchedSkills) {
    for (const t of s.tools) {
      toolSet.add(t);
    }
  }

  if (workflow === 'excel_sql_analysis' && hasWorkbook) {
    toolSet.add('run_sql');
    toolSet.add('emit_report_ui');
  } else if (workflow === 'news_search') {
    toolSet.add('web_search');
  } else if (workflow === 'artifact_creation') {
    toolSet.add('create_artifact');
    // 不走分章写作的联网交付（短文、演示文稿等）也要能搜索
    if (wantsWebSources(prompt)) toolSet.add('web_search');
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'session_summary') {
    toolSet.add('create_artifact');
  } else if (workflow === 'custom_skill') {
    toolSet.add('install_skill');
    toolSet.add('import_skills_sh');
    toolSet.add('update_skill');
    toolSet.add('create_dag');
    toolSet.add('update_dag');
    toolSet.add('create_artifact');
    toolSet.add('web_search');
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'general_qa') {
    if (/(新闻|最新|今天|搜索|联网|查|news)/i.test(prompt)) toolSet.add('web_search');
    if (/(生成|创建|制作|导出|写|md|html|ppt|word|docx)/i.test(prompt)) toolSet.add('create_artifact');
  }

  // 外部系统（世界）：只有配置了世界清单才暴露；通用问答与自定义技能工作流默认带上，其余工作流按关键词触发
  if (enterpriseAssets !== 'none' && hasConfiguredWorlds()) {
    const mentionsWorld = WORLD_PROMPT_RE.test(prompt);
    if (workflow === 'general_qa' || workflow === 'custom_skill' || mentionsWorld) {
      for (const t of WORLD_TOOL_NAMES) toolSet.add(t);
      toolSet.add('record_gap');
      toolSet.add('emit_report_ui');
    }
  }

  if (/(skills\.sh|导入.*skill|导入.*技能)/i.test(prompt)) {
    toolSet.add('import_skills_sh');
  }
  if (/(安装.*skill|安装.*技能|新增.*技能|创建.*技能)/i.test(prompt)) {
    toolSet.add('install_skill');
  }
  if (/(调整.*技能|修改.*技能|优化.*skill|微调.*技能)/i.test(prompt)) {
    toolSet.add('update_skill');
  }
  if (/(创建|新建|设计).{0,14}(dag|状态机|工作流)/i.test(prompt)) {
    toolSet.add('create_dag');
  }
  if (/(修改|调整|更新|优化|查看).{0,14}(dag|状态机|工作流)/i.test(prompt)) {
    toolSet.add('update_dag');
  }
  // 认知元工具：识别规则与路由层共用（cognitionIntent.ts），避免两层各写一套而漂移。
  // save_memory 直接写入长期记忆（只有写前去重与冲突标记，没有人工审批），所以仍按措辞门控，
  // 不常驻：小模型在无关对话里乱存记忆会污染记忆库。
  if (MEMORY_TOOL_HINT_RE.test(prompt)) {
    toolSet.add('save_memory');
  }
  // propose_soul_update 也按措辞门控：常驻时它往往是普通问答里唯一的工具，
  // 实测模型会拿它凑数，提交没人要求的提案。漏掉的说法补到 SOUL_TOOL_HINT_RE。
  if (SOUL_TOOL_HINT_RE.test(prompt)) {
    toolSet.add('propose_soul_update');
  }

  if (!hasWorkbook) {
    toolSet.delete('run_sql');
  }

  if (enterpriseAssets === 'none') {
    for (const name of WORLD_TOOL_NAMES) toolSet.delete(name);
    toolSet.delete('record_gap');
  }
  const globallyEnabled = getEnabledToolIds();
  return Array.from(toolSet).filter((t) => globallyEnabled.has(t));
}

/** 模型没给标题时图表用的默认标题 */
const DEFAULT_CHART_TITLE = '数据分布与趋势图';

/** 去掉重复的图：图型、横轴、系列和数值（取 4 位有效数字，容忍模型抄数时取整）都相同，且至少一张没有自己的标题时，只留有标题（或先出现）的那张 */
function dropDuplicateCharts(components: A2UIComponent[]): A2UIComponent[] {
  const kept: A2UIComponent[] = [];
  const seen = new Map<string, number>();
  for (const c of components) {
    if (c.kind !== 'chart') {
      kept.push(c);
      continue;
    }
    const cell = (v: unknown) => (typeof v === 'number' ? v.toPrecision(4) : v);
    const keys = [c.xKey, ...c.series.map((s) => s.dataKey)];
    const key = JSON.stringify([c.chartType, keys, c.data.map((d) => keys.map((k) => cell(d[k])))]);
    const at = seen.get(key);
    const earlier = at === undefined ? undefined : kept[at];
    if (at !== undefined && c.title === DEFAULT_CHART_TITLE) continue;
    if (at !== undefined && earlier?.title === DEFAULT_CHART_TITLE) {
      kept[at] = c;
      continue;
    }
    if (at === undefined) seen.set(key, kept.length);
    kept.push(c);
  }
  return kept;
}

export function normalizeA2UIComponents(
  rawComponents: unknown[],
  lastSqlRows: Record<string, string | number | null>[],
  lastSqlColumns: string[],
  lastSqlQuery?: string,
  /**
   * scenario 组件的引用解析：snapshotId 只认本次分析里世界返回并由服务端保存的快照。
   * rejections 收集被拒绝的原因（固定短句），由调用方原样回给模型，让它知道为什么没出组件。
   */
  scenarioCtx?: { resolveSnapshot?: SnapshotResolver; rejections?: string[] },
  /** 正在处理组合面板的子组件 */
  nested = false
): A2UIComponent[] {
  const MAX_ANALYSIS_ROWS = 5000;
  const PRESERVED_META_COLS = [
    'shift',
    'plan_version',
    'basis',
    'metering_basis',
    'unit',
    'status',
    'state',
    'capacity_status',
    'planned_downtime',
  ];
  const valid: A2UIComponent[] = [];

  rawComponents.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    let item = cleanComponentKeys(raw as Record<string, unknown>);
    const id = typeof item.id === 'string' && item.id ? item.id : `comp_${idx + 1}`;
    const kind = String(item.kind || '');

    if (kind === 'metric_grid' && Array.isArray(item.items)) {
      const items = item.items
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .slice(0, 6)
        .map((m) => ({
          label: String(m.label ?? '指标'),
          value: String(m.value ?? '-'),
          delta: m.delta !== undefined ? String(m.delta) : undefined,
          tone: (['neutral', 'positive', 'warning', 'negative'].includes(String(m.tone))
            ? String(m.tone)
            : 'neutral') as 'neutral' | 'positive' | 'warning' | 'negative',
          sparkline: Array.isArray(m.sparkline)
            ? m.sparkline.map(Number).filter((n) => Number.isFinite(n))
            : undefined,
        }));
      if (items.length > 0) {
        valid.push({
          id,
          kind: 'metric_grid',
          title: typeof item.title === 'string' ? item.title : undefined,
          items,
        });
      }
    } else if (kind === 'chart') {
      item = columnsToRows(item);
      const resolved = resolveA2UIChartSpec(item);
      const chartType = resolved.chartType;
      const thresholds = parseA2UIChartThresholds(item.thresholds);
      const parsedMeta = parseA2UIChartMeta(item.meta) ?? {};
      if (resolved.preset) parsedMeta.preset = resolved.preset;
      if (resolved.presetStatus === 'unknown_preset') parsedMeta.presetStatus = 'unknown_preset';

      const rawLayout = String(item.layout || 'full');
      const layout = (
        ['full', 'half', 'wide', 'narrow'].includes(rawLayout) ? rawLayout : 'full'
      ) as 'full' | 'half' | 'wide' | 'narrow';

      let rawData: unknown = Array.isArray(item.data)
        ? item.data
        : Array.isArray(item.dataJson)
          ? item.dataJson
          : undefined;
      if (!Array.isArray(rawData) && typeof item.dataJson === 'string') {
        try {
          rawData = JSON.parse(item.dataJson);
        } catch {
          rawData = [];
        }
      }

      let data = Array.isArray(rawData)
        ? rawData.filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        : [];
      if (data.length === 0 && lastSqlRows.length > 0) {
        data = lastSqlRows.slice(0, MAX_ANALYSIS_ROWS);
      } else if (data.length > MAX_ANALYSIS_ROWS) {
        data = data.slice(0, MAX_ANALYSIS_ROWS);
      }
      if (data.length === 0) return;

      const sampleKeys = Object.keys(data[0]);
      const xKey =
        typeof item.xKey === 'string' && sampleKeys.includes(item.xKey)
          ? item.xKey
          : sampleKeys[0];

      const isTimelineChart = chartType === 'gantt' || resolved.preset === 'state_timeline';

      let series = Array.isArray(item.series)
        ? item.series
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && s.dataKey))
            .map((s, sIdx) => ({
              dataKey: String(s.dataKey),
              name: String(s.name || s.dataKey),
              color: typeof s.color === 'string' ? s.color : CHART_PALETTE[sIdx % CHART_PALETTE.length],
            }))
        : [];

      if (series.length === 0) {
        const numericKeys = sampleKeys.filter((k) => {
          if (k === xKey) return false;
          for (const sampleRow of data.slice(0, 20)) {
            const v = sampleRow[k];
            if (v === null || v === undefined || v === '') continue;
            if (typeof v === 'number' || toFiniteNumber(v) !== null) return true;
            if (isTimelineChart && isGanttTimeString(v)) return true;
            return false;
          }
          return false;
        });
        series = numericKeys.slice(0, 6).map((k, sIdx) => ({
          dataKey: k,
          name: k,
          color: CHART_PALETTE[sIdx % CHART_PALETTE.length],
        }));
      }
      if (series.length === 0) return;

      const seriesKeySet = new Set(series.map((s) => s.dataKey));
      const labelKey =
        typeof item.labelKey === 'string' && sampleKeys.includes(item.labelKey)
          ? item.labelKey
          : sampleKeys.find((k) => {
              if (k === xKey || seriesKeySet.has(k)) return false;
              const firstNonNull = data.slice(0, 20).find((r) => r[k] !== null && r[k] !== undefined)?.[k];
              return typeof firstNonNull === 'string';
            });

      // Normalize FULL sample preserving null (never coercing missing numeric data to 0)
      const fullNormalizedData: Record<string, string | number | null>[] = data.map((row) => {
        const cleanRow: Record<string, string | number | null> = {};
        if (chartType === 'scatter' || chartType === 'quadrant') {
          cleanRow[xKey] = toFiniteNumber(row[xKey]);
        } else {
          cleanRow[xKey] =
            row[xKey] !== null && row[xKey] !== undefined ? String(row[xKey]) : '-';
        }
        if (labelKey && row[labelKey] !== undefined && row[labelKey] !== null) {
          cleanRow[labelKey] = String(row[labelKey]);
        }
        for (const extraCol of PRESERVED_META_COLS) {
          if (
            row[extraCol] !== undefined &&
            (typeof row[extraCol] === 'string' ||
              typeof row[extraCol] === 'number' ||
              typeof row[extraCol] === 'boolean')
          ) {
            cleanRow[extraCol] =
              typeof row[extraCol] === 'boolean' ? String(row[extraCol]) : row[extraCol];
          }
        }
        for (const s of series) {
          if (isTimelineChart && isGanttTimeString(row[s.dataKey])) {
            cleanRow[s.dataKey] = String(row[s.dataKey]).trim();
          } else {
            cleanRow[s.dataKey] = toFiniteNumber(row[s.dataKey]);
          }
        }
        return cleanRow;
      });

      // Compute formal statistical analysis snapshot on FULL sample BEFORE display truncation
      const analysis = buildChartAnalysisSnapshot({
        chartType,
        preset: resolved.preset,
        xKey,
        labelKey,
        series,
        data: fullNormalizedData,
        thresholds,
        meta: parsedMeta,
      });

      let displayData = fullNormalizedData;
      if (chartType === 'spc_control' && fullNormalizedData.length > 200) {
        displayData = downsampleSpcDataForDisplay(
          fullNormalizedData,
          labelKey || xKey,
          series[0].dataKey,
          analysis?.spc as SpcAnalysis | undefined,
          200
        ) as Record<string, string | number | null>[];
      } else if (
        ['histogram', 'boxplot', 'quadrant', 'pareto'].includes(chartType) ||
        resolved.preset === 'correlation_matrix'
      ) {
        if (fullNormalizedData.length > 200) {
          displayData = fullNormalizedData.slice(0, 200);
        }
      } else if (fullNormalizedData.length > 120) {
        displayData = fullNormalizedData.slice(0, 120);
      }

      parsedMeta.totalRows = analysis?.totalCount ?? fullNormalizedData.length;
      parsedMeta.validRows = analysis?.validCount ?? fullNormalizedData.length;
      parsedMeta.excludedRows = analysis?.excludedCount ?? 0;
      parsedMeta.displayedRows = displayData.length;
      parsedMeta.truncatedForDisplay = displayData.length < fullNormalizedData.length;
      if (analysis?.methodVersion) parsedMeta.methodVersion = analysis.methodVersion;

      valid.push({
        id,
        kind: 'chart',
        title: typeof item.title === 'string' && item.title ? item.title : DEFAULT_CHART_TITLE,
        subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
        chartType,
        ...(resolved.preset ? { preset: resolved.preset } : {}),
        layout,
        xKey,
        labelKey,
        series,
        data: displayData,
        ...(thresholds ? { thresholds } : {}),
        ...(Object.keys(parsedMeta).length > 0 ? { meta: parsedMeta } : {}),
        ...(analysis ? { analysis } : {}),
        sqlRef: lastSqlQuery,
        linked: item.linked === true,
      });
    } else if (kind === 'table') {
      let rawRows: unknown = Array.isArray(item.rows)
        ? item.rows
        : Array.isArray(item.rowsJson)
          ? item.rowsJson
          : undefined;
      if (!Array.isArray(rawRows) && typeof item.rowsJson === 'string') {
        try {
          rawRows = JSON.parse(item.rowsJson);
        } catch {
          rawRows = [];
        }
      }
      let rows = Array.isArray(rawRows)
        ? rawRows.filter((r): r is Record<string, string | number | null> => Boolean(r && typeof r === 'object'))
        : [];
      let columns = Array.isArray(item.columns) ? item.columns.map(String) : [];

      if (rows.length === 0 && lastSqlRows.length > 0) {
        rows = lastSqlRows.slice(0, 50);
        columns = lastSqlColumns;
      } else if (columns.length === 0 && rows.length > 0) {
        columns = Object.keys(rows[0]);
      }

      if (columns.length > 0 && rows.length > 0) {
        valid.push({
          id,
          kind: 'table',
          title: typeof item.title === 'string' && item.title ? item.title : 'SQL 查询结果明细',
          columns,
          rows: rows.slice(0, 50),
          totalRows: rows.length,
          sqlRef: lastSqlQuery,
          linked: item.linked === true,
        });
      }
    } else if (kind === 'insight' && typeof item.summary === 'string') {
      const rawLayout = String(item.layout || 'full');
      const layout = (['full', 'half', 'narrow'].includes(rawLayout) ? rawLayout : 'full') as
        | 'full'
        | 'half'
        | 'narrow';
      valid.push({
        id,
        kind: 'insight',
        title: typeof item.title === 'string' && item.title ? item.title : '关键业务洞察',
        summary: item.summary,
        tone: (['info', 'positive', 'warning'].includes(String(item.tone))
          ? String(item.tone)
          : 'info') as 'info' | 'positive' | 'warning',
        layout,
      });
    } else if (kind === 'figure' || kind === 'diagram') {
      valid.push(toFigureComponent(item, id));
    } else if (kind === 'scenario') {
      // 试算组件：快照只认服务端账本里的引用，模型直接写的快照/基线一律拒绝；
      // 业务校验和计算由确定性内核在渲染端执行，输入错误会如实展示在组件里
      const parsed = parseScenarioComponent(item, id, scenarioCtx?.resolveSnapshot);
      if (parsed.ok) valid.push(parsed.component);
      else scenarioCtx?.rejections?.push(parsed.reason);
    } else if (kind === 'composite') {
      let rawChildren: unknown = Array.isArray(item.children) ? item.children : undefined;
      if (!Array.isArray(rawChildren) && typeof item.childrenJson === 'string') {
        try {
          rawChildren = JSON.parse(item.childrenJson);
        } catch {
          rawChildren = [];
        }
      }
      if (Array.isArray(rawChildren)) {
        const children = normalizeA2UIComponents(
          rawChildren,
          lastSqlRows,
          lastSqlColumns,
          lastSqlQuery,
          scenarioCtx,
          true
        );
        if (onlyFigures(children)) {
          // 面板里只有图示：提到上一层，和旁边的数据组件并列
          valid.push(...children);
        } else if (children.length > 0) {
          const rawLayout = String(item.layout || 'bento');
          const layout = (['bento', 'split_2', 'master_detail'].includes(rawLayout)
            ? rawLayout
            : 'bento') as 'bento' | 'split_2' | 'master_detail';
          valid.push({
            id,
            kind: 'composite',
            title: typeof item.title === 'string' && item.title ? item.title : '组合分析面板',
            subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
            layout,
            linkField: typeof item.linkField === 'string' ? item.linkField : undefined,
            linked: typeof item.linked === 'boolean' ? item.linked : Boolean(item.linkField),
            children,
          });
        }
      }
    }
  });

  if (!nested && onlyFigures(valid)) {
    scenarioCtx?.rejections?.push(LONE_FIGURE_REASON);
    return [];
  }
  return dropDuplicateCharts(valid);
}

/** 正文里已经有图或表的代码块：此时不再自动补查询结果的图表和明细 */
export function hasInlineVisual(text: string): boolean {
  return /```(?:chart|kpi|metrics|a2ui|mermaid|svg|diagram|table|insight|composite|dashboard)\b/i.test(text);
}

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
    const plan = { ...JSON.parse(checkpoint.draft.slice(checkpoint.draft.indexOf('\n') + 1)).plan, format, extras };
    emit({ type: 'route', intent: 'artifact_creation', tier: activeTier, provider: activeEndpoint.provider, modelId: activeEndpoint.modelId,
      reason: '沿用上一份定稿，只换格式', matchedSkills: [], matchedBuiltinSkills: [], durationMs: 0 });
    finish(await writeChapters({
      plan, prompt, docs: [...docs, ...(checkpoint.materials?.docs ?? [])], settings, endpoint: baseEndpoint, emit, signal, exportOnly: true,
      draft: checkpoint.draft, save: params.saveDraft, context: '',
      remaining: () => (params.tokenLimit ?? chapterBudget(plan).maxTokens) - totalUsage.totalTokens,
      record: (u, endpoint, tier) => recordUsage(endpoint, tier, u),
    }));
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
  /** 看板参数写坏被退回的次数：第一次让模型重写，第二次起不再提供看板，改用文字和表格 */
  let brokenBoards = 0;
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
    brokenBoards < 2;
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
        if (t === 'emit_report_ui') return deviceStage === 'present' && !emittedSurface && brokenBoards < 2;
        return false;
      }
      if (phase !== 'prepare' && t !== 'create_artifact') return false;
      if (boardStep) return t === 'emit_report_ui';
      if (t === 'emit_report_ui') {
        if (emittedSurface || brokenBoards > 1) return false;
        if (routeDecision.workflow === 'excel_sql_analysis' && tables.length > 0 && lastSqlRows.length === 0 && stepCount === 1) {
          return false;
        }
      }
      return true;
    });

    const systemInstruction = buildHarnessSystemPrompt({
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
      } else if (call.name === 'create_artifact') {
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
          if (typeof call.args.content === 'string') params.saveDraft?.(call.args.content);
          // 参数被截断或不是合法 JSON 时直接报错让模型重试，不能拿空参数去生成一份空白文件
          const svgs = await traceStage('artifact.arguments', () => {
            if (call.argsError) throw new Error(call.argsError);
            if (output === 'html' && format !== 'html' && outputs.length < 2) throw new Error('请按要求使用 html 格式生成文件');
            return parseInlineSvgsArg(call.args.svgs);
          }, { format });
          const artifact = await traceStage('artifact.create', () => createArtifactFile({
            format,
            title,
            fileName: typeof call.args.fileName === 'string' ? call.args.fileName : undefined,
            content: typeof call.args.content === 'string' ? call.args.content : undefined,
            svgs,
            diagram: call.args.diagram,
            sectionsJson:
              typeof call.args.sectionsJson === 'string' ? call.args.sectionsJson : undefined,
            slidesJson: pptxToolInput(call.args),
            pptxRequest,
          }), { format });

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
      } else if (call.name === 'install_skill') {
        const t0 = Date.now();
        const skillName = String(call.args.name || '自定义技能');
        const toolTraceId = `trace_skill_install_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'install_skill',
          purpose: `正在注册自定义技能：${skillName}`,
        });

        try {
          const newSkill = installCustomSkill({
            name: skillName,
            description: String(call.args.description || '自动安装的自定义工作流技能'),
            triggers: Array.isArray(call.args.triggers)
              ? call.args.triggers.map(String)
              : [skillName],
            instructions: String(call.args.instructions || '按用户要求执行任务并返回清晰结构化输出。'),
            tools: Array.isArray(call.args.tools)
              ? (call.args.tools.map(String) as SkillToolId[])
              : ['create_artifact'],
            sourceLabel: '会话共创安装',
          });

          emit({ type: 'skill_installed', skill: newSkill });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'install_skill',
            ok: true,
            detail: `已注册技能「${newSkill.name}」`,
            durationMs: Date.now() - t0,
          });

          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'install_skill',
            toolResult: { ok: true, skill: newSkill },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'install_skill',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'install_skill',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'import_skills_sh') {
        const t0 = Date.now();
        const queryOrUrl = String(call.args.queryOrUrl || prompt);
        const toolTraceId = `trace_skill_import_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'import_skills_sh',
          modelId: activeEndpoint.modelId,
          purpose: `正在解析并导入 skills.sh 技能（${activeEndpoint.modelId}）`,
        });

        try {
          const imported = await importSkillFromSkillsSh({
            queryOrUrl,
            endpoint: activeEndpoint,
          });
          emit({ type: 'skill_installed', skill: imported.skill });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'import_skills_sh',
            ok: true,
            detail: `${imported.originNote} -> 已安装「${imported.skill.name}」`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'import_skills_sh',
            toolResult: { ok: true, skill: imported.skill, originNote: imported.originNote },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'import_skills_sh',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'import_skills_sh',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'update_skill') {
        const t0 = Date.now();
        const skillId = String(call.args.skillId || '');
        const toolTraceId = `trace_skill_update_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'update_skill',
          purpose: `正在调整技能配置：${skillId}`,
        });

        try {
          const updated = updateExistingSkill(skillId, {
            name: typeof call.args.name === 'string' ? call.args.name : undefined,
            description:
              typeof call.args.description === 'string' ? call.args.description : undefined,
            triggers: Array.isArray(call.args.triggers)
              ? call.args.triggers.map(String)
              : undefined,
            instructions:
              typeof call.args.instructions === 'string' ? call.args.instructions : undefined,
            tools: Array.isArray(call.args.tools)
              ? (call.args.tools.map(String) as SkillToolId[])
              : undefined,
          });
          if (!updated) {
            throw new Error(`未找到 ID 或名称为「${skillId}」的技能。`);
          }
          emit({ type: 'skill_installed', skill: updated });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'update_skill',
            ok: true,
            detail: `已更新技能「${updated.name}」`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'update_skill',
            toolResult: { ok: true, skill: updated },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'update_skill',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'update_skill',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'create_dag') {
        const t0 = Date.now();
        const dagName = String(call.args.name || '自定义 DAG 工作流');
        const toolTraceId = `trace_dag_create_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'create_dag',
          purpose: `正在创建并持久化 DAG 工作流：${dagName}`,
        });

        try {
          let parsedNodes: DagNodeSpec[] | undefined;
          if (typeof call.args.nodesJson === 'string' && call.args.nodesJson.trim()) {
            const rawNodes = JSON.parse(call.args.nodesJson);
            if (Array.isArray(rawNodes)) parsedNodes = rawNodes as DagNodeSpec[];
          }

          const result =
            parsedNodes && parsedNodes.length > 0
              ? saveDagWithGovernance({
                  name: dagName,
                  description: String(call.args.description || dagName),
                  triggers: Array.isArray(call.args.triggers)
                    ? call.args.triggers.map(String)
                    : [dagName],
                  defaultWordBudget:
                    Number.isFinite(Number(call.args.minWords)) &&
                    Number.isFinite(Number(call.args.maxWords))
                      ? {
                          min: Number(call.args.minWords),
                          max: Number(call.args.maxWords),
                        }
                      : undefined,
                  nodes: parsedNodes,
                  sourceLabel: '会话共创 DAG',
                })
              : await compileDagWithLLM({
                  sourceText: String(
                    call.args.goalDescription || `${dagName}: ${call.args.description || prompt}`
                  ),
                  sourceLabel: '会话智能编译 DAG',
                  endpoint: activeEndpoint,
                });

          emit({ type: 'dag_saved', dag: result.dag });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'create_dag',
            ok: true,
            detail:
              result.governanceAction === 'replaced'
                ? `防重策略命中：已覆盖更新 DAG「${result.dag.name}」`
                : `已保存 DAG「${result.dag.name}」(${result.dag.nodes.length} 节点)`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'create_dag',
            toolResult: {
              ok: true,
              governanceAction: result.governanceAction,
              dag: result.dag,
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'create_dag',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'create_dag',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'update_dag') {
        const t0 = Date.now();
        const dagId = String(call.args.dagId || '');
        const toolTraceId = `trace_dag_update_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'update_dag',
          purpose: `正在更新 DAG 工作流：${dagId}`,
        });

        try {
          let parsedNodes: DagNodeSpec[] | undefined;
          if (typeof call.args.nodesJson === 'string' && call.args.nodesJson.trim()) {
            const rawNodes = JSON.parse(call.args.nodesJson);
            if (Array.isArray(rawNodes)) parsedNodes = rawNodes as DagNodeSpec[];
          }
          const hasBudget =
            Number.isFinite(Number(call.args.minWords)) &&
            Number.isFinite(Number(call.args.maxWords));

          const updated = updateExistingDag(dagId, {
            name: typeof call.args.name === 'string' ? call.args.name : undefined,
            description:
              typeof call.args.description === 'string' ? call.args.description : undefined,
            triggers: Array.isArray(call.args.triggers)
              ? call.args.triggers.map(String)
              : undefined,
            defaultWordBudget: hasBudget
              ? { min: Number(call.args.minWords), max: Number(call.args.maxWords) }
              : undefined,
            nodes: parsedNodes,
          });
          if (!updated) {
            throw new Error(`未找到 ID 或名称为「${dagId}」的 DAG 工作流。`);
          }

          emit({ type: 'dag_saved', dag: updated });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'update_dag',
            ok: true,
            detail: `已更新 DAG「${updated.name}」`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'update_dag',
            toolResult: { ok: true, dag: updated },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'update_dag',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'update_dag',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'save_memory') {
        const t0 = Date.now();
        const memKey = String(call.args.key || '长期记忆');
        const memContent = String(call.args.content || '');
        const toolTraceId = `trace_mem_save_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'save_memory',
          purpose: `正在沉淀长期记忆：${memKey}`,
        });
        try {
          const validCats = new Set(['fact', 'metric_def', 'preference', 'episodic']);
          const catRaw = String(call.args.category || 'fact');
          const scopeRaw = String(call.args.scope || 'global');
          const saved = upsertMemoryEntry({
            key: memKey,
            content: memContent,
            category: validCats.has(catRaw) ? (catRaw as MemoryCategory) : 'fact',
            scope: scopeRaw === 'workbook' && session?.fileName ? 'workbook' : 'global',
            scopeRef: scopeRaw === 'workbook' ? session?.fileName : undefined,
            source: 'tool',
            confidence: 0.92,
          });
          emit({ type: 'memory_saved', entry: saved.entry, action: saved.action });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'save_memory',
            ok: true,
            detail:
              saved.action === 'disputed'
                ? `发现冲突口径，已标记为「待裁决」(${saved.entry.key})`
                : saved.action === 'updated'
                  ? `已合并刷新记忆「${saved.entry.key}」`
                  : `已写入长期记忆「${saved.entry.key}」`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'save_memory',
            toolResult: {
              ok: true,
              action: saved.action,
              entry: saved.entry,
              conflictNote: saved.entry.conflictNote,
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'save_memory',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'save_memory',
            toolResult: { ok: false, error: msg },
          });
        }
      } else if (call.name === 'propose_soul_update') {
        const t0 = Date.now();
        const title = String(call.args.title || 'Soul 宪章微调建议');
        const toolTraceId = `trace_soul_prop_${stepCount}_${Date.now()}_${Math.random()}`;
        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'propose_soul_update',
          purpose: `正在生成 Soul 宪章变更提案：${title}`,
        });
        try {
          const proposal = proposeSoulUpdate({
            title,
            rationale: String(call.args.rationale || '基于用户协作偏好建议'),
            patch: {
              identity: typeof call.args.identity === 'string' ? call.args.identity : undefined,
              addPrinciple:
                typeof call.args.addPrinciple === 'string' ? call.args.addPrinciple : undefined,
              removePrinciple:
                typeof call.args.removePrinciple === 'string'
                  ? call.args.removePrinciple
                  : undefined,
              addBoundary:
                typeof call.args.addBoundary === 'string' ? call.args.addBoundary : undefined,
            },
          });
          emit({ type: 'soul_proposed', proposal });
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'propose_soul_update',
            ok: true,
            detail: `已创建 Soul 提案「${proposal.title}」（需在设置中批准后生效）`,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'propose_soul_update',
            toolResult: { ok: true, proposal },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'propose_soul_update',
            ok: false,
            error: msg,
            durationMs: Date.now() - t0,
          });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'propose_soul_update',
            toolResult: { ok: false, error: msg },
          });
        }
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
        if (enterpriseAssets === 'none') {
          const blocked = { ok: false, code: 'ACCESS_DENIED', error: '本轮已选择不使用企业资产，未记录企业数据缺口' };
          emit({ type: 'tool_result', step: stepCount, tool: 'record_gap', ok: false, error: blocked.error, durationMs: 0 });
          conversation.push({ role: 'tool', toolCallId: call.id, toolName: 'record_gap', toolResult: blocked });
          continue;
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
          brokenBoards++;
          const error = `看板参数写坏了，没有显示。${broken.slice(0, 4).join('；')}。`;
          emit({ type: 'tool_result', step: stepCount, tool: 'emit_report_ui', ok: false, error, durationMs: 0 });
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: 'emit_report_ui',
            toolResult: {
              ok: false,
              error,
              next: brokenBoards > 1
                ? '不要再调用 emit_report_ui。直接用文字和 Markdown 表格回答用户的全部问题，数字只用已查到的结果。'
                : '重新调用一次 emit_report_ui，写全所有组件；键名只写字段名本身，组件尽量少、文字尽量短。',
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
    if (brokenBoards === 0 && textCol && numCols.length > 0 && lastSqlRows.length >= 2 && lastSqlRows.length <= 20) {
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
