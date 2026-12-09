import type {
  A2UIChartType,
  A2UIComponent,
  A2UISurface,
  GatewaySettings,
  GroundSource,
  IntentKind,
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
import { createArtifactFile } from './artifacts.ts';
import { getDocumentContexts } from './docParser.ts';
import { executeReadOnlySql, getWorkbookSession } from './excelToSql.ts';
import {
  GatewayTurnMessage,
  invokeGatewayModel,
  PROVIDER_CATALOG,
  runGroundedWebSearch,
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

function deterministicFallbackRoute(
  prompt: string,
  tables: TableProfile[],
  docs: UploadedDocumentContext[],
  skills: SkillDefinition[],
  historyCount: number
): SmallModelRoutingResult {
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

  if (
    /(创建|生成|制作|导出|写一个|做一份).*(md|markdown|html|网页|单页|ppt|pptx|幻灯片|word|docx)/i.test(
      lower
    )
  ) {
    const isOffice = /(ppt|pptx|幻灯片|word|docx)/i.test(lower);
    return {
      workflow: 'artifact_creation',
      matchedSkillIds: [isOffice ? 'artifact-office-docs' : 'artifact-md-html'],
      reason: isOffice
        ? '识别到 Office 文件创建意图，将调用排版工具生成可下载 DOCX/PPTX'
        : '识别到文档/网页生成意图，将调用产物工坊生成可预览下载文件',
    };
  }

  if (/(新闻|最新|今天|近期|热搜|联网|搜索|实时动态|news)/i.test(lower)) {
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

async function routeWithSmallModel(params: {
  endpoint: ModelEndpointConfig;
  prompt: string;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  skills: SkillDefinition[];
  historyCount: number;
}): Promise<SmallModelRoutingResult> {
  const { endpoint, prompt, tables, docs, skills, historyCount } = params;
  const fallback = deterministicFallbackRoute(prompt, tables, docs, skills, historyCount);

  const skillCatalogSummary = skills
    .map(
      (s) =>
        `- id: "${s.id}" | 名称: ${s.name} | 工作流: ${s.workflow} | 触发词: [${s.triggers.join(', ')}] | 说明: ${s.description}`
    )
    .join('\n');

  const routerSystem = `你是一个极简、高确定性的「小模型前置路由器 (Decision Offloading Router)」。
你的唯一任务是根据用户输入与当前上下文，决定应该激活哪一种工作流和哪些已安装 Skill。

当前上下文状态:
- 已载入 Excel SQLite 表数量: ${tables.length} (${tables.map((t) => t.tableName).join(', ') || '无'})
- 已解析普通文档数量: ${docs.length} (${docs.map((d) => `${d.fileName}(${d.fileType})`).join(', ') || '无'})
- 历史对话消息数: ${historyCount}

可用 Skill 列表:
${skillCatalogSummary}

可选 workflow 枚举（必须严格选一）:
- "excel_sql_analysis": 需要查询或分析 Excel/SQLite 数据表
- "document_qa": 基于已上传的 TXT/MD/DOCX/PPTX 文档内容回答或提炼
- "news_search": 搜索新闻、近期事件、实时动态或联网检索
- "artifact_creation": 创建可下载的 Markdown、HTML、DOCX 或 PPTX 文件
- "session_summary": 根据历史会话写总结、纪要或行动清单
- "custom_skill": 命中了自定义 Skill 或用户要求自主安装一个新 Skill
- "general_qa": 一般知识问答、头脑风暴、日常对话（无需专用数据表或文档）

请仅输出 JSON 对象：
{
  "workflow": "...",
  "matchedSkillIds": ["..."],
  "reason": "不超过28字的一句中文路由说明"
}`;

  try {
    const resp = await invokeGatewayModel({
      endpoint,
      tier: 'lightweight',
      systemInstruction: routerSystem,
      messages: [{ role: 'user', text: prompt }],
      allowTools: false,
      jsonMode: true,
    });

    const rawText = (resp.text || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;
    const parsed = JSON.parse(jsonMatch[0]) as {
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

    const enabledIds = new Set(skills.map((s) => s.id));
    const matchedSkillIds = Array.isArray(parsed.matchedSkillIds)
      ? parsed.matchedSkillIds.map(String).filter((id) => enabledIds.has(id))
      : fallback.matchedSkillIds;

    return {
      workflow,
      matchedSkillIds: matchedSkillIds.length > 0 ? matchedSkillIds : fallback.matchedSkillIds,
      reason:
        typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim()
          : fallback.reason,
      usage: resp.usage,
    };
  } catch {
    return fallback;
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
            .map((v) => (typeof v === 'string' ? `"${v}"` : String(v)))
            .join(', ');
          const aliasNote = c.originalName !== c.name ? ` (原列名: ${c.originalName})` : '';
          return `  - ${c.name} [${c.sqlType}]${aliasNote} | 样本: ${samples || '无'}`;
        })
        .join('\n');
      const note = tableNotes?.[t.tableName]?.trim();
      return `表名: "${t.tableName}" (原工作表: ${t.sheetName}, 共 ${t.rowCount} 行)${
        note ? `\n  业务补充备注: ${note}` : ''
      }\n${cols}`;
    })
    .join('\n\n');
}

function buildDocumentsPrompt(docs: UploadedDocumentContext[]): string {
  if (docs.length === 0) return '';
  let budget = 36_000;
  return docs
    .map((d) => {
      const sliceLen = Math.max(2000, Math.floor(budget / docs.length));
      const body = d.fullText.slice(0, sliceLen);
      budget -= body.length;
      return `### 文档: ${d.fileName} (类型: ${d.fileType.toUpperCase()}, 共 ${d.charCount} 字)\n${body}`;
    })
    .join('\n\n---\n\n');
}

function buildHarnessSystemPrompt(params: {
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  workflow: IntentKind;
  matchedSkills: SkillDefinition[];
  contextConfig?: SessionContextConfig;
  allSkillsSummary?: string;
  handoffContext?: string;
}): string {
  const { tables, docs, workflow, matchedSkills, contextConfig, allSkillsSummary, handoffContext } =
    params;

  const skillSection =
    matchedSkills.length > 0
      ? matchedSkills
          .map((s) => `### 已激活 Skill: ${s.name}\n${s.instructions}`)
          .join('\n\n')
      : '当前为通用对话与自由工具协同模式，请直接、清晰、可靠地回答用户问题；如需联网查新闻可调用 `web_search`，如需生成可下载文档/HTML/PPTX/DOCX 可调用 `create_artifact`，如需导入/创建/调整技能可调用 `import_skills_sh`、`install_skill` 或 `update_skill`。';

  const excelSection =
    tables.length > 0
      ? `## 已载入 Excel SQLite 关系表\n${buildSchemaPrompt(tables, contextConfig?.tableNotes)}\n\n## 智能图表与组合布局规范（丰富且精准，按需选用）\n- 先用 \`run_sql\` 核实数字，再自主选择最契合的数据可视化方案：\n  1. **支持 10 种图表类型**：\`horizontal_bar\`（横向排名）、\`bar\`（分组对比）、\`stacked_bar\`（结构堆叠）、\`combo\`（柱折双轴组合：第1系列柱状左轴+第2系列折线右轴，最适合总量与均值/比率同图）、\`line\`/\`area\`（趋势）、\`pie\`（构成占比<=7项）、\`scatter\`（双指标相关性）、\`radar\`（多维能力画像）、\`funnel\`（阶段转化漏斗）。\n  2. **简单单维问题**：直接输出**单个最恰当的 \`\`\`chart 代码块**即可。\n  3. **复杂多维综合分析**：使用 \`\`\`composite 组合看板（如 \`metric_grid\` + 多样化 \`chart\` 组合 + 明细 \`table\` + \`insight\` 结论），严格遵循 12 列行对齐：\n     - 并排视图可用 \`half\`+\`half\`（6+6）或 \`wide\`+\`narrow\`（7+5）；主视觉或双轴图用 \`full\`。\n     - **分析结论（\`kind: "insight"\`）必须整行跨列展示（\`"layout": "full"\`）**，避免与单图并排造成留白；总结文本支持 Markdown 加粗（\`**要点**\`）。\n     - 只有多视图共享核心维度适合下钻时，才开启 \`"linked": true\` 与 \`"linkField"\`。\n  4. 如使用 \`emit_report_ui\`，同样遵循上述丰富图表与整行结论规范。`
      : '';

  const docsSection =
    docs.length > 0
      ? `## 已解析进入上下文的上传文档\n${buildDocumentsPrompt(docs)}`
      : '';

  const customInstrSection = contextConfig?.customInstructions?.trim()
    ? `\n## 用户自定义会话上下文规则（优先遵循）\n${contextConfig.customInstructions.trim()}`
    : '';

  const registryHint = allSkillsSummary
    ? `\n## 当前已注册技能清单（供调整或查阅）\n${allSkillsSummary}`
    : '';

  return `你是一个多模态全能智能工作台助手，运行在「小模型路由 + 现成 Harness + 决策卸载 (Decision Offloading)」协同架构中。
当前工作流路由: ${workflow}

## 当前激活的 Skill 指令
${skillSection}
${customInstrSection}

${excelSection}

${docsSection}
${registryHint}

## 通用输出规约
1. 如用户要求搜索新闻或实时动态，务必先调用 \`web_search\`，在正文给出精炼事实与要点总结。
2. 如用户要求生成 Markdown 文档、交互式 HTML、Word (.docx) 或 PowerPoint (.pptx)，务必调用 \`create_artifact\` 生成可下载产物，不要只把长代码或大段大纲直接丢在正文里敷衍了事。
3. 如用户要求从 \`skills.sh\` 导入技能，请调用 \`import_skills_sh\`；如要求创建新技能并测试，请先调用 \`install_skill\` 注册，随后立即在同一轮或紧接回复中给出真实测试输入与试运行结果；如要求调整/微调现有技能，请调用 \`update_skill\` 修改对应技能并给出调整对比与测试验证。
4. 如用户要求「根据历史会话写总结文字」，认真梳理历史多轮对话里的核心问题、数据事实、生成文件与行动建议，条理清晰地总结输出。
5. 回答末尾可自然附带或引导下一步可追问的方向。
${handoffContext ? `\n## 熔断升级交接上下文（由上一层级轻量模型转交）\n${handoffContext}` : ''}`;
}

function selectToolsForWorkflow(
  workflow: IntentKind,
  matchedSkills: SkillDefinition[],
  hasWorkbook: boolean,
  prompt: string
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
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'session_summary') {
    toolSet.add('create_artifact');
  } else if (workflow === 'custom_skill') {
    toolSet.add('install_skill');
    toolSet.add('import_skills_sh');
    toolSet.add('update_skill');
    toolSet.add('create_artifact');
    toolSet.add('web_search');
    if (hasWorkbook) toolSet.add('run_sql');
  } else if (workflow === 'general_qa') {
    toolSet.add('web_search');
    toolSet.add('create_artifact');
    toolSet.add('install_skill');
    toolSet.add('import_skills_sh');
    toolSet.add('update_skill');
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

  if (!hasWorkbook) {
    toolSet.delete('run_sql');
  }

  const globallyEnabled = getEnabledToolIds();
  return Array.from(toolSet).filter((t) => globallyEnabled.has(t));
}

function normalizeA2UIComponents(
  rawComponents: unknown[],
  lastSqlRows: Record<string, string | number | null>[],
  lastSqlColumns: string[],
  lastSqlQuery?: string
): A2UIComponent[] {
  const valid: A2UIComponent[] = [];

  rawComponents.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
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
      const rawChartType = String(item.chartType || 'bar').toLowerCase();
      const chartTypeAlias: Record<string, A2UIChartType> = {
        bar: 'bar',
        column: 'bar',
        line: 'line',
        area: 'area',
        pie: 'pie',
        donut: 'pie',
        doughnut: 'pie',
        horizontal_bar: 'horizontal_bar',
        hbar: 'horizontal_bar',
        scatter: 'scatter',
        bubble: 'scatter',
        combo: 'combo',
        composed: 'combo',
        dual_axis: 'combo',
        bar_line: 'combo',
        stacked_bar: 'stacked_bar',
        stacked: 'stacked_bar',
        radar: 'radar',
        funnel: 'funnel',
      };
      const chartType = chartTypeAlias[rawChartType] || 'bar';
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
        data = lastSqlRows.slice(0, 20);
      }
      if (data.length === 0) return;

      const sampleKeys = Object.keys(data[0]);
      const xKey =
        typeof item.xKey === 'string' && sampleKeys.includes(item.xKey)
          ? item.xKey
          : sampleKeys[0];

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
        const numericKeys = sampleKeys.filter((k) => k !== xKey && typeof data[0][k] === 'number');
        series = numericKeys.slice(0, 3).map((k, sIdx) => ({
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
          : sampleKeys.find(
              (k) => k !== xKey && !seriesKeySet.has(k) && typeof data[0][k] === 'string'
            );

      const normalizedData: Record<string, string | number>[] = data.slice(0, 30).map((row) => {
        const cleanRow: Record<string, string | number> = {};
        if (chartType === 'scatter') {
          const xNum = Number(row[xKey]);
          cleanRow[xKey] = Number.isFinite(xNum) ? xNum : 0;
        } else {
          cleanRow[xKey] =
            row[xKey] !== null && row[xKey] !== undefined ? String(row[xKey]) : '-';
        }
        if (labelKey && row[labelKey] !== undefined && row[labelKey] !== null) {
          cleanRow[labelKey] = String(row[labelKey]);
        }
        for (const s of series) {
          const val = Number(row[s.dataKey]);
          cleanRow[s.dataKey] = Number.isFinite(val) ? val : 0;
        }
        return cleanRow;
      });

      valid.push({
        id,
        kind: 'chart',
        title: typeof item.title === 'string' && item.title ? item.title : '数据分布与趋势图',
        subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
        chartType,
        layout,
        xKey,
        labelKey,
        series,
        data: normalizedData,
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
    } else if (kind === 'composite' && Array.isArray(item.children)) {
      const children = normalizeA2UIComponents(
        item.children,
        lastSqlRows,
        lastSqlColumns,
        lastSqlQuery
      );
      if (children.length > 0) {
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
  });

  return valid;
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
  workbookId?: string;
  docIds?: string[];
  prompt: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  emit: (ev: StreamEvent) => void;
}) {
  const { workbookId, docIds = [], prompt, history, settings, contextConfig, emit } = params;

  const session = workbookId ? getWorkbookSession(workbookId) : null;
  const disabledSet = new Set(contextConfig?.disabledTables || []);
  const tables = (session?.tables || []).filter((t) => !disabledSet.has(t.tableName));
  const docs = getDocumentContexts(docIds);
  const enabledSkills = getEnabledSkills();

  const totalUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const breakdownMap = new Map<string, ModelTokenRecord>();
  const recordUsage = (
    endpoint: ModelEndpointConfig,
    tier: 'lightweight' | 'escalation',
    usage?: TokenUsage
  ) => {
    if (!usage) return;
    totalUsage.promptTokens += usage.promptTokens || 0;
    totalUsage.completionTokens += usage.completionTokens || 0;
    totalUsage.totalTokens += usage.totalTokens || 0;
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
    existing.promptTokens += usage.promptTokens || 0;
    existing.completionTokens += usage.completionTokens || 0;
    existing.totalTokens += usage.totalTokens || 0;
    existing.calls += 1;
    breakdownMap.set(key, existing);
  };

  let activeTier: 'lightweight' | 'escalation' = 'lightweight';
  let activeEndpoint: ModelEndpointConfig = settings.lightweight;
  let escalated = false;

  // Step 0: Intent & skill routing
  const routeT0 = Date.now();
  emit({
    type: 'step',
    step: 0,
    maxSteps: Math.max(1, Math.min(8, settings.maxSteps || 4)),
    traceId: 'trace_route',
    phase: 'route',
    modelId: activeEndpoint.modelId,
    status: `正在路由（${activeEndpoint.modelId}）`,
  });

  const routeDecision = await routeWithSmallModel({
    endpoint: activeEndpoint,
    prompt,
    tables,
    docs,
    skills: enabledSkills,
    historyCount: history.length,
  });
  recordUsage(activeEndpoint, 'lightweight', routeDecision.usage);

  const matchedSkills = enabledSkills.filter((s) =>
    routeDecision.matchedSkillIds.includes(s.id)
  );
  const enabledTools = selectToolsForWorkflow(
    routeDecision.workflow,
    matchedSkills,
    tables.length > 0,
    prompt
  );

  emit({
    type: 'route',
    intent: routeDecision.workflow,
    tier: activeTier,
    provider: activeEndpoint.provider,
    modelId: activeEndpoint.modelId,
    reason: routeDecision.reason,
    matchedSkills: matchedSkills.map((s) => s.name),
    usage: routeDecision.usage,
    durationMs: Date.now() - routeT0,
  });

  const historyWindow = Math.max(2, Math.min(30, contextConfig?.historyWindow || 12));
  const conversation: GatewayTurnMessage[] = [
    ...history.slice(-historyWindow).map((h) => ({
      role: h.role,
      text: h.content,
    })),
    { role: 'user', text: prompt },
  ];

  const maxSteps = Math.max(1, Math.min(8, settings.maxSteps || 4));
  const sqlErrorThreshold = Math.max(1, Math.min(5, settings.sqlErrorThreshold || 2));

  let sqlErrorCount = 0;
  let sqlExecutions = 0;
  let stepCount = 0;
  let emittedSurface = false;
  let emittedSuggestions: string[] = [];
  let finalAnswerText = '';

  const failedSqlLog: string[] = [];
  let lastSqlRows: Record<string, string | number | null>[] = [];
  let lastSqlColumns: string[] = [];
  let lastSqlQuery: string | undefined;
  const collectedSources: GroundSource[] = [];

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

  while (stepCount < maxSteps + (escalated ? 3 : 0)) {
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
      status: `${actionText}（${activeEndpoint.modelId}）`,
    });

    const allSkillsSummary =
      routeDecision.workflow === 'custom_skill'
        ? enabledSkills
            .map((s) => `- id: "${s.id}" | 名称: ${s.name} | 工具: [${s.tools.join(', ')}]`)
            .join('\n')
        : undefined;

    const systemInstruction = buildHarnessSystemPrompt({
      tables,
      docs,
      workflow: routeDecision.workflow,
      matchedSkills,
      contextConfig,
      allSkillsSummary,
      handoffContext: escalated
        ? '已从轻量模型熔断升级，请严谨检查参数、SQLite 表名/列名与生成工具参数，准确完成任务。'
        : undefined,
    });

    const modelT0 = Date.now();
    let modelResp;
    try {
      modelResp = await invokeGatewayModel({
        endpoint: activeEndpoint,
        tier: activeTier,
        systemInstruction,
        messages: conversation,
        allowTools: enabledTools.length > 0,
        enabledTools,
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
      const msg = err instanceof Error ? err.message : String(err);
      emit({
        type: 'step_done',
        traceId: stepTraceId,
        detail: `执行异常: ${msg}`,
        durationMs: Date.now() - modelT0,
      });
      if (
        tryEscalate(
          'provider_error',
          `${PROVIDER_CATALOG[activeEndpoint.provider].label} 调用异常: ${msg}`
        )
      ) {
        continue;
      }
      emit({ type: 'error', message: msg });
      return;
    }

    if (modelResp.toolCalls.length === 0) {
      finalAnswerText = modelResp.text || '';
      break;
    }

    conversation.push({
      role: 'assistant',
      text: modelResp.text,
      assistantToolCalls: modelResp.toolCalls,
      geminiRawContent: modelResp.geminiRawContent,
    });

    for (const call of modelResp.toolCalls) {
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

        const sqlRes = executeReadOnlySql(workbookId, sql);
        if (sqlRes.ok) {
          lastSqlRows = sqlRes.rows;
          lastSqlColumns = sqlRes.columns;
          lastSqlQuery = sql;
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
                columns: sqlRes.columns,
                rows: sqlRes.rows.slice(0, 60),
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
            `轻量模型 SQL 连续/累计失败 ${sqlErrorCount} 次，触发熔断升级`
          );
        }
      } else if (call.name === 'web_search') {
        const query = String(call.args.query || prompt);
        const searchModelId = 'gemini-4-hydrogen';
        const purpose = `正在联网检索与摘要（${searchModelId}）`;
        const toolTraceId = `trace_search_${stepCount}_${Date.now()}_${Math.random()}`;
        const t0 = Date.now();

        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'web_search',
          modelId: searchModelId,
          query,
          purpose,
        });

        try {
          const searchRes = await runGroundedWebSearch(query);
          recordUsage(
            { provider: 'gemini', modelId: searchModelId },
            'escalation',
            searchRes.usage
          );
          for (const src of searchRes.sources) {
            if (!collectedSources.some((s) => s.url === src.url)) {
              collectedSources.push(src);
            }
          }
          emit({
            type: 'tool_result',
            step: stepCount,
            traceId: toolTraceId,
            tool: 'web_search',
            ok: true,
            detail: `检索词「${query.slice(0, 28)}」· 获取 ${searchRes.sources.length} 条来源`,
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
          ['markdown', 'html', 'docx', 'pptx'].includes(formatRaw)
            ? formatRaw
            : formatRaw === 'md'
              ? 'markdown'
              : formatRaw === 'word'
                ? 'docx'
                : formatRaw === 'ppt'
                  ? 'pptx'
                  : 'markdown'
        ) as 'markdown' | 'html' | 'docx' | 'pptx';
        const title = String(call.args.title || '生成文档');
        const toolTraceId = `trace_artifact_${stepCount}_${Date.now()}_${Math.random()}`;
        const t0 = Date.now();

        emit({
          type: 'tool_call',
          step: stepCount,
          traceId: toolTraceId,
          tool: 'create_artifact',
          purpose: `正在生成 ${format.toUpperCase()} 文件：${title}`,
        });

        try {
          const artifact = await createArtifactFile({
            format,
            title,
            fileName: typeof call.args.fileName === 'string' ? call.args.fileName : undefined,
            content: typeof call.args.content === 'string' ? call.args.content : undefined,
            sectionsJson:
              typeof call.args.sectionsJson === 'string' ? call.args.sectionsJson : undefined,
            slidesJson:
              typeof call.args.slidesJson === 'string' ? call.args.slidesJson : undefined,
          });

          emit({ type: 'artifact', artifact });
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
            error: msg,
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
      } else if (call.name === 'emit_report_ui') {
        emit({
          type: 'tool_call',
          step: stepCount,
          tool: 'emit_report_ui',
          purpose: '正在编排内嵌可视化图表与追问建议',
        });

        const rawComponents = Array.isArray(call.args.components) ? call.args.components : [];
        const normalized = normalizeA2UIComponents(
          rawComponents,
          lastSqlRows,
          lastSqlColumns,
          lastSqlQuery
        );

        if (normalized.length > 0) {
          const surface: A2UISurface = {
            surfaceId: `surface_${Date.now()}`,
            components: normalized,
          };
          emit({ type: 'a2ui_surface', surface });
          emittedSurface = true;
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
          toolResult: { ok: true, renderedComponents: normalized.length },
        });
      }
    }

    if (!escalated && stepCount >= maxSteps) {
      tryEscalate(
        'step_budget_exceeded',
        `推理步数达到轻量模型上限 (${maxSteps} 步)，交接强模型收口`
      );
    }
  }

  if (!finalAnswerText.trim()) {
    const synthTraceId = `trace_synth_${Date.now()}`;
    const synthT0 = Date.now();
    emit({
      type: 'step',
      step: stepCount + 1,
      maxSteps,
      traceId: synthTraceId,
      phase: 'synth',
      modelId: activeEndpoint.modelId,
      status: `正在汇总结果并生成回答（${activeEndpoint.modelId}）`,
    });
    try {
      const synthResp = await invokeGatewayModel({
        endpoint: activeEndpoint,
        tier: activeTier,
        systemInstruction: buildHarnessSystemPrompt({
          tables,
          docs,
          workflow: routeDecision.workflow,
          matchedSkills,
          contextConfig,
        }),
        messages: [
          ...conversation,
          {
            role: 'user',
            text: '请基于上述已执行的工具结果和上下文，直接用精炼的中文完成最终总结与说明。',
          },
        ],
        allowTools: false,
      });
      recordUsage(activeEndpoint, activeTier, synthResp.usage);
      emit({
        type: 'step_done',
        traceId: synthTraceId,
        detail: '已完成最终总结生成',
        usage: synthResp.usage,
        durationMs: Date.now() - synthT0,
      });
      finalAnswerText = synthResp.text || '已完成任务处理，请查看上方输出结果与生成卡片。';
    } catch {
      emit({
        type: 'step_done',
        traceId: synthTraceId,
        detail: '使用默认总结收口',
        durationMs: Date.now() - synthT0,
      });
      finalAnswerText = '已完成任务处理，请查看上方生成结果。';
    }
  }

  const hasInlineMarkdownVisual =
    /```(?:chart|kpi|metrics|a2ui|mermaid|table|insight|composite|dashboard)\b/i.test(
      finalAnswerText
    );

  if (!emittedSurface && !hasInlineMarkdownVisual && lastSqlRows.length > 0) {
    const firstRow = lastSqlRows[0];
    const textCol = lastSqlColumns.find((c) => typeof firstRow[c] === 'string');
    const numCols = lastSqlColumns.filter((c) => typeof firstRow[c] === 'number');

    const rawFallback: Record<string, unknown>[] = [];
    if (textCol && numCols.length > 0 && lastSqlRows.length >= 2 && lastSqlRows.length <= 20) {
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

  streamTextChunks(finalAnswerText, emit);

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
