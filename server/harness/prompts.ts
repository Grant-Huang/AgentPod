/** Harness 的提示词拼装：表结构、文档片段与章节大纲、系统提示词。 */
import type {
  IntentKind,
  SessionContextConfig,
  SkillDefinition,
  SkillToolId,
  TableProfile,
  UploadedDocumentContext,
} from '../../src/shared/types.ts';
import { sessionRules } from '../../src/shared/desktopReadLog.ts';
import { describeToday } from '../clock.ts';
import { documentBrief } from '../exec/documentPlan.ts';
import { MERMAID_SYNTAX_BRIEF } from '../mermaidRules.ts';
import { SVG_INLINE_BRIEF } from '../svgRules.ts';
import { totalRowsNote } from '../../src/shared/totalRows.ts';

export function buildSchemaPrompt(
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
      const note = [tableNotes?.[t.tableName]?.trim(), totalRowsNote(t.totalRows)].filter(Boolean).join('；');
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
  workflow: IntentKind,
  /** 模型放得下的原文字符数；比默认摘录多时按它给，放得下全文就给全文 */
  room = 0
): string {
  if (docs.length === 0) return '';

  const totalChars = docs.reduce((acc, d) => acc + d.fullText.length, 0);
  const wantsFullOverview =
    workflow === 'session_summary' ||
    /(全文|通篇|完整|所有页|逐页|整篇|全部内容|提纲|大纲|总结.*文档)/i.test(queryText);
  // 需要覆盖全文的任务（总结类提示词，或生成文档/页面产物）：片段按位置均匀铺开，
  // 而不是按关键词相关性挑选，否则成品会只围绕少数章节，其余部分靠臆测补全。
  const wantsEvenCoverage = wantsFullOverview || workflow === 'artifact_creation';

  if (totalChars <= Math.max(4500, workflow === 'document_qa' ? room : 0)) {
    return docs
      .map(
        (d) =>
          `### 文档: ${d.fileName}${d.web ? ' 来源：' + d.web.url : ''} (${d.fileType.toUpperCase()}, ${d.charCount}字)\n${d.fullText}`
      )
      .join('\n\n---\n\n');
  }

  if (workflow === 'artifact_creation' && totalChars > 14000 && !docs.some(d => /^#{1,6}\s/m.test(d.fullText))) {
    return '按行号分区摘录，未载入部分不可推断。\n' + documentBrief(docs, 7500);
  }
  let budget = Math.max(wantsFullOverview ? 14_000 : 7_500, workflow === 'document_qa' ? room : 0);
  const keywords = extractQueryKeywords(queryText);

  return docs
    .map((d, docIdx) => {
      const perDocBudget = Math.max(1500, Math.floor(budget / (docs.length - docIdx)));
      if (d.fullText.length <= perDocBudget) {
        budget -= d.fullText.length;
        return `### 文档: ${d.fileName}${d.web ? ' 来源：' + d.web.url : ''} (${d.fileType.toUpperCase()}, ${d.charCount}字)\n${d.fullText}`;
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
          // 纯数字按整数匹配，不认时间戳（2:07:30）和更长的数里的片段，否则会议记录每段都“命中”
          if (/^\d+$/.test(kw) ? new RegExp('(?<![\\d:.])' + kw + '(?![\\d:])').test(lower) : lower.includes(kw)) {
            // 用户点名的数字最能定位段落，权重高于“什么、没有”这类常见词
            score += /^\d+$/.test(kw) ? 6 : kw.length >= 3 ? 3 : 1.5;
          }
        }
        if (/^#{1,4}\s+/m.test(text)) score += 0.6;
        return { idx, text, score };
      });

      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
      if (workflow === 'document_qa' && !wantsEvenCoverage) {
        // 最相关的两段带上前后各一段：会议记录里答复常常只有半句，离开前面的问题就会被误读
        const byIdx = new Map(scored.map((x) => [x.idx, x]));
        const order = [
          ...scored.slice(0, 2).flatMap((x) => [x, byIdx.get(x.idx - 1), byIdx.get(x.idx + 1)]).filter((x) => x !== undefined),
          ...scored,
        ];
        scored.splice(0, scored.length, ...new Set(order));
      }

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
      return `### 文档: ${d.fileName}${d.web ? ' 来源：' + d.web.url : ''} (${d.fileType.toUpperCase()}, 全文${d.charCount}字, 按相关性提取 ${picked.length}/${chunks.length} 段)${outlineBlock}${body}`;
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

/** 依据文档回答时的核实规则：放在文档旁边，没有命中文档技能时也生效 */
const DOCUMENT_ANSWER_RULES = [
  '依据文档回答时：',
  '- 问数字、口径或结论时，先找出文档里谈到它的每一处，按先后列出“提议、确认、最后说法”；简短的答复（如“就按 A、B 吧”）对照它前面的问题理解。以最后确认的为准，不要漏掉后面的改口。',
  '- 用户质疑之前的结果时，先对照文档判断谁对。原来是对的就直说，不要顺着质疑编造出错的原因。',
  '- 助手之前的回答不是依据，与文档不符时以文档为准，并说明之前哪里答错了。',
  '- 解释当时怎么生成、怎么审核的，只能依据对话或附带的审核记录；没有记录就说不清楚，不要猜。',
].join('\n');

export function buildHarnessSystemPrompt(params: {
  /** 文档问答可用的原文字符数，见 buildDocumentsPrompt */
  docBudget?: number;
  reading?: string;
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
      ? `## 上下文文档（${params.reading ? "审阅证据，范围见下文" : "按需片段"}）\n${DOCUMENT_ANSWER_RULES}\n\n${params.reading ?? buildDocumentsPrompt(docs, queryText, workflow, params.docBudget)}`
      : '';

  const rules = sessionRules(contextConfig);
  const customInstrSection = rules ? `\n## 会话规则\n${rules}` : '';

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
4. 外部系统数据（工单、设备、事件等）只能通过 \`world_list\` / \`world_describe\` / \`world_observe\` / \`world_poll\` / \`world_query\` 读取（均为只读；只读刷新不得推进仿真）：先 \`world_list\` 取世界 ID，需要了解有什么数据、字段含义、缺什么时用 \`world_describe\`（注意 capabilities.binding.time_basis），不得编造对象 ID、字段或游标；事件按 id 去重；来源不可用就如实告知，不要用记忆或猜测代替。引用外部数据时说明来源（工具结果里的 source）；卡片里标为 not_connected 的数据就是没接入，直接告诉用户缺什么，不要拿别的数据替代；不同世界的记录只有「标识符类型相同且值完全相等」才算同一个业务实体，不得按名称相近来关联；null 表示缺证据，不等于 0。\`world_query\` 用于卡片里 kind 为 query 的命名查询：参数按卡片声明传入，带 from_operation 的是「引用型参数」，值必须原样取自那个操作的返回，不得编造，也不得把用户给的工单号当引用；有 time_context 时分列业务截止（business_as_of）、采集时间（captured_at）、本机接收（received_at）和站点投影（site_time），只有证据完整的业务水位适用于业务新鲜度；仅有 as_of 时写「来源时间，口径未声明」，不得用墙钟年龄判断仿真业务过期，快照不得说成实时；按 scope 说明公开范围、时间窗和执行方式，未公开值不推断；未验证限制、缺失、截断或分页须披露，局部证据不得说成全厂。未读取业务记录时不能断言没有数据。查询前不得用当前墙钟拼出业务时间窗。未指定时间且允许默认窗口时省略可选 from、to；必填时先取同源时间依据，缺依据请追问。问「今天/上一班/最近 24 小时」时：新闻等现实问题用上方「当前时间」；世界问题以工具结果里的 relative_window 为准，站点日期取来源投影，缺锚只答已提交分钟，当前班次和上一班以 relative_window 为准，unavailable 时说明原因，不得按浏览器时区推算，最近 24 小时用 relative_window.last_24h 给出的 from、to 查询，covered_minutes 不足 1440 时说明数据不满一天，不得用服务端日期冒充仿真日。同一次分析读到两个世界后，以工具结果里的 reconcile 为准：status 不是 comparable 就说明不可精确对账，不得推断一致或超期。time_base 为 rfc3339 时，时刻都是带时区偏移的文本：查询窗口参数 from、to 也用这种写法（左闭右开），回答按来源给出的钟点说明时间，不要用本机或浏览器时区规则重算。仿真和实时来源的时刻写法相同，time_context.kind 为 run 时必须说明是仿真数据，不得说成现场实际发生。time_base 是其他值，或卡片字段的 meaning / unit 写明了别的时间基（例如「墙钟」「按运行虚拟分钟计」）时，引用这些数字的地方必须原样写出这个时间基，以分钟计的时刻不要换算成日期或钟点，不得编造日历日期；maturity 不是 verified 的查询要说明数据未经验证；错误码 NOT_VISIBLE 表示「不存在或无权查看」（服务端刻意不区分），不要猜是哪种、不要换着编号反复试，也不要当成数据缺口。
5. 班次产能 / 人员配置试算：只有当某项 \`world_query\` 的结果里带 \`snapshot_id\`（世界声明它返回试算快照）才能做。完整快照和当前实际分配由服务端保存，你看不到也不需要复述；用 \`emit_report_ui\` 的 \`scenario\` 组件，只填 \`snapshotId\` 和要试的改动（scenarioJson：各工序人数等）。没有 snapshot_id、或结果说没有当前实际分配，就不要做试算，如实告诉用户缺什么（可 \`record_gap\`）。试算结果是按名义节拍和标准工时的稳态估算，不是实际产出预测，别说成「一定能产出」。
6. 回答外部系统相关问题时，如果问题答不全是因为世界本身的原因——卡片里没有这类数据（先 \`world_describe\` 确认），或卡片里有但这次读取失败/读回为空——用 \`record_gap\` 记一条缺口（只写本机，不改外部系统），然后继续用已有数据回答并如实说缺了什么。「数据其实有、只是你没找到」不是缺口；不要为了「最好能有」而记；缺口字段里不要写世界返回的具体数值。${handoffContext ? `\n## 升级交接\n${handoffContext}` : ''}`;
}
