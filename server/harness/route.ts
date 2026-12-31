/** 意图路由：先走确定性规则，规则不命中才调小模型，小模型失败时按规则兜底。 */
import { limitMs, type TimeoutSettings } from '../../src/shared/executionLimits.ts';
import type {
  IntentKind,
  ModelEndpointConfig,
  SkillDefinition,
  TableProfile,
  TokenUsage,
  UploadedDocumentContext,
} from '../../src/shared/types.ts';
import { matchDagForPrompt } from '../dagEngine.ts';
import { throwIfAborted } from '../exec/abort.ts';
import { documentOutput } from '../exec/documentPlan.ts';
import { modelObject } from '../exec/modelOutput.ts';
import { isSvgDesignRequest } from '../exec/router.ts';
import { invokeGatewayModel } from '../gateway.ts';
import { asksDatedOutput, asksSiteFact } from '../world/planAnswer.ts';

export interface SmallModelRoutingResult {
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
export function wantsDeviceList(prompt: string): boolean {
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
    /(新闻(?!稿)|资讯|头条(?!号|文章|标题|推文)|热搜|联网|\b(?:latest|recent|today'?s?|breaking|top)\b.{0,40}\b(?:news|headlines)\b|搜索.{0,20}(最新|今[日天]|近期|动态)|(最新|今[日天]|近期).{0,12}(动态|消息|进展|发布))/i.test(lower)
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

  // 6.5 问自己工厂某几天或上一班的产量：实测小模型会分到“历史会话总结”，跳过查外部系统的预读
  if (tables.length === 0 && docs.length === 0 && asksSiteFact(prompt) && asksDatedOutput(prompt)
    && !/(创建|生成|导出|ppt|word|html|markdown|总结|历史会话)/i.test(lower)) {
    return { workflow: 'general_qa', matchedSkillIds: [], reason: '直达工厂产量问答' };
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

export async function routeWithSmallModel(params: {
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
