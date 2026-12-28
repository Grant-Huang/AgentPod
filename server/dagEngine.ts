import { readingGaps } from './exec/readingPlan.ts';
import { reviewContext, stateEvidence } from './stateReview.ts';
import { startDagBudget, currentDagBudget, estimateDagInput } from './exec/dagBudget.ts';
import { recordQuery, type PreparedQueries, type QueryRecord } from './exec/queryReuse.ts';
import { nativeRuntime } from './thinking.ts';
import { sumUsage } from '../src/shared/tokenUsage.ts';
import { sessionRules } from '../src/shared/desktopReadLog.ts';
import { traceStage } from './observability.ts';
import { throwIfAborted } from './exec/abort.ts';
import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from './jsonFile.ts';
import type {
  DagParamSpec,
  DagNodeSpec,
  ThinkingSetting,
  DagWorkflowDefinition,
  GatewaySettings,
  GroundSource,
  ModelEndpointConfig,
  ModelTokenRecord,
  SessionContextConfig,
  SkillToolId,
  StreamEvent,
  TableProfile,
  TokenUsage,
  UploadedDocumentContext,
} from '../src/shared/types.ts';
import { createArtifactFile, getStoredArtifact } from './artifacts.ts';
import { scrubDeadArtifactLinks } from './artifactLinks.ts';
import { parseInlineSvgsArg } from './svgSanitize.ts';
import { pptxToolInput } from './pptxRequest.ts';
import { runPool } from './concurrency.ts';
import { getDagScript, MAX_MAP_ITEMS, type DagItem } from './dagScripts.ts';
import { runMeetingMinutes } from './meeting/pipeline.ts';
import { writingForCall, buildCognitivePromptBlocks } from './cognition.ts';
import { checkData } from './dataCheck.ts';
import { DagEvidence, DATA_TOOLS, EVIDENCE_RULES, nodeSources } from './exec/dagMaterials.ts';
import { buildManifest } from './exec/evidenceManifest.ts';
import { CONTINUE, heldMessage, withoutContinue } from './exec/heldMaterials.ts';
import { NO_ROWS } from './exec/dataMaterials.ts';
import { gatherMaterials, NoMaterialsError, type Materials } from './exec/materials.ts';
import { buildSchemaPrompt } from './harness/prompts.ts';
import { hasConfiguredWorlds } from './world/index.ts';
import { totalRowsNote } from '../src/shared/totalRows.ts';
import { invokeGatewayModel, runSharedTavilyWebSearch } from './gateway.ts';
import { MERMAID_SYNTAX_RULES } from './mermaidRules.ts';
import { inferSearchOptions, normalizeUrl } from './search.ts';
import {
  dedupeTriggers,
  findConflictMatch,
  getWorkspaceGovernancePrefs,
  normalizeEntityName,
} from './governance.ts';

const CUSTOM_DAGS_FILE = path.resolve(process.cwd(), '.agentpod_dags.json');

interface DagStorePayload {
  entries: DagWorkflowDefinition[];
  disabledBuiltInIds: string[];
}

/** 会议纪要 DAG 的 id：executeDagWorkflow 见到它就转交 meeting/pipeline.ts，不走通用节点循环 */
export const MEETING_MINUTES_DAG_ID = 'dag-meeting-minutes';

/** 长文档分段精读 DAG：脚本分段 → map 并发摘要 → 汇总。对话路径只看文档的"按需片段"，这个 DAG 才覆盖全文 */
export const LONG_DOC_DIGEST_DAG_ID = 'dag-long-doc-digest';

/** 文档总字数超过这个值才自动触发：更短的文档常规路径已经能读完 */
export const LONG_DOC_MIN_CHARS = 12_000;

export const BUILT_IN_DAGS: DagWorkflowDefinition[] = [
  {
    // 执行器在 server/exec/sourceDag.ts 与 chapterWriter.ts；按有无资料和交付意图匹配，不靠触发词
    id: 'dag-source-writing',
    name: '原文写作（通读·审核）',
    description: '依据附件或取得的素材写讲稿、报告：全文通读抓主线，分段提取要点，建立逻辑关系，规划大纲并审核，分章撰写并审核。',
    triggers: [],
    builtIn: true,
    enabled: true,
    updatedAt: '2026-12-22T00:00:00.000Z',
    nodes: [
      {
        id: 'gist', name: '全文通读', role: 'source_gist', tier: 'lightweight', thinking: 'off', dependsOn: [],
        description: '整体读一遍，识别整体思想、主线、背景和核心矛盾。',
        promptTemplate: '注意区分提问者与回答者的观点。',
      },
      {
        id: 'cards', name: '分段提取要点', role: 'source_cards', tier: 'lightweight', thinking: 'off', dependsOn: ['gist'],
        description: '分段提取观点、论据、限定条件和原文引文。',
        promptTemplate: '保留可能、未必、不能直接解释为等限定词。',
      },
      {
        id: 'relations', name: '建立逻辑关系', role: 'source_relations', tier: 'lightweight', thinking: 'low', dependsOn: ['cards'],
        description: '识别因果、并列、递进、矛盾、例外和后文对前文的修正。',
        promptTemplate: '没有原文依据的关系不要写。',
      },
      {
        id: 'storyline', name: '讲述主线', role: 'source_storyline', tier: 'lightweight', thinking: 'low', dependsOn: ['relations'],
        description: '按提问和通读结果推断受众、中心论点和贯穿案例，并给两个备选，交付后可换。',
        promptTemplate: '中心论点要回答听众为什么要听，不要复述资料目录。',
      },
      {
        id: 'outline', name: '规划大纲', role: 'source_outline', tier: 'lightweight', thinking: 'low', dependsOn: ['storyline'],
        description: '重新组织论证顺序，对照原文审核，资料撑不住的章节不写。',
        promptTemplate: '每章回答一个明确的问题。',
        review: { tier: 'escalation', thinking: 'low' },
      },
      {
        id: 'sections', name: '分章撰写', role: 'source_sections', tier: 'lightweight', thinking: 'off', dependsOn: ['outline'],
        description: '按大纲带着原文段落分章撰写，写完逐句核对依据，没有依据的删掉、说错的只换那一句，定稿前对照资料全文再核对一次。',
        promptTemplate: '自己归纳的建议要说明是本文建议。',
        review: { tier: 'escalation', thinking: 'low' },
      },
    ],
  },
  {
    id: LONG_DOC_DIGEST_DAG_ID,
    name: '长文档分段精读 · 分段摘要与汇总',
    description:
      '脚本把已载入文档按段落切段（0 Token）→ 对每段并发提取要点（轻量模型）→ 强模型汇总成覆盖全文的综述。解决"文档很长时只看到前几千字"的问题。',
    triggers: ['全文总结', '通读', '精读', '逐段', '整份总结'],
    params: [
      {
        id: 'style',
        label: '输出风格',
        default: 'brief',
        options: [
          { value: 'brief', label: '要点式（精炼）', keywords: ['要点', '简要', '精简', '提纲', '简短'] },
          { value: 'detailed', label: '详细式（保留关键细节与数据）', keywords: ['详细', '展开', '深入', '细致'] },
        ],
      },
    ],
    nodes: [
      {
        id: 'split',
        name: '分段 · 脚本切分文档（0 Token）',
        role: 'script',
        description: '把已载入的全部文档按段落边界切段，分段首尾相接、不丢不重；总段数超过 40 时自动放大分段。',
        tier: 'lightweight',
        promptTemplate: '确定性脚本节点，不调用模型。',
        dependsOn: [],
        script: 'split_documents',
        scriptArgs: { maxChars: 6000 },
      },
      {
        id: 'digest',
        name: '分段摘要 · 并发提取要点',
        role: 'map',
        description: '对每一段独立提取关键信息，最多 3 段并发；某段失败只记录，不影响其他段。',
        tier: 'lightweight',
        promptTemplate:
          '提取本段的关键信息：核心论点与结论、关键数据与事实、涉及的人名/系统名/术语、待办或风险。输出风格：{{style}}。只写本段里有的内容，没有就写"本段未涉及"。',
        dependsOn: ['split'],
        mapOver: 'split',
        concurrency: 3,
      },
      {
        id: 'synthesize',
        name: '汇总 · 强模型整合成全文综述',
        role: 'synthesizer',
        description: '把各段摘要整合成覆盖全文的综述，标注出处段落，并如实说明哪些段没有处理成功。',
        tier: 'escalation',
        promptTemplate:
          '把各段摘要整合成一份覆盖全文的综述，按文档自身的脉络组织，合并重复、保留关键数据与结论。输出风格：{{style}}。每个要点标注出处段落（如"（第3段）"）；某段处理失败的要明确指出"这一段没有覆盖"；不得补充摘要里没有的信息。',
        dependsOn: ['digest'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: MEETING_MINUTES_DAG_ID,
    name: '长调研会议纪要 · 分片抽取与多视角渲染',
    description:
      '脚本预处理（支持 md/txt/docx/pdf/json 转写；词典标注+切片）→ 分片事实与信号抽取（原文引文逐字核对）→ 全局归并与行动项强校验 → 按售前/架构视角渲染。纪要模板取自技能「长调研会议纪要（多视角）」。',
    triggers: ['调研纪要', '会议纪要', '访谈纪要', '调研会'],
    // 注意：下面 4 个节点只用于在 DAG 管理界面展示流程；实际执行由 meeting/pipeline.ts 完成，
    // 通用节点循环对这个 DAG 不生效（预处理是纯脚本，抽取是并发 map，通用引擎暂不支持这两种节点）。
    nodes: [
      {
        id: 'preprocess',
        name: '预处理 · 词典标注与切片（脚本，0 Token）',
        role: 'planner',
        description: '解析说话人与时间戳，按上下文预算切片；词典只做标注不做替换，且只读已确认条目。',
        tier: 'lightweight',
        promptTemplate: '确定性脚本节点，不调用模型。',
        dependsOn: [],
      },
      {
        id: 'extract',
        name: '分片事实与信号抽取（并发 3）',
        role: 'researcher',
        description: '每片用轻量档与能力表思考策略，输出预算 3500 Token；空内容且额度耗尽时可关思考重试一次，不升级。每条附原文引文，由代码核对。',
        tier: 'lightweight',
        promptTemplate: '见 meeting/extract.ts 的抽取提示词。',
        dependsOn: ['preprocess'],
      },
      {
        id: 'merge',
        name: '全局归并与行动项校验',
        role: 'verifier',
        description: '强模型默认用低思考把跨片段重复的事实归成主题簇；代码核对引用、补全遗漏、校验行动项四要素，负责人只取自说话人或原文点名。',
        tier: 'escalation',
        promptTemplate: '见 meeting/merge.ts 的归并提示词。',
        dependsOn: ['extract'],
      },
      {
        id: 'render',
        name: '视角渲染（presales / arch / both）',
        role: 'synthesizer',
        description: '按技能模板与所选视角块渲染第 1～5 节；第 6 节行动项表与证据索引由代码生成。',
        tier: 'escalation',
        promptTemplate: '模板与视角取自技能 meeting-minutes。',
        dependsOn: ['merge'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dag-longform-budget-writer',
    name: '先规划大纲与字数区间 · 分步写作状态机',
    description:
      'Planner 规划大纲与分节字数区间 → SectionWriter 分节生成 → BudgetTracker 实时核对字数并动态调整后续章节预算 → Reviewer 统稿去重与交付。',
    triggers: ['长文', '大纲', '分节', '字数区间', '白皮书', '深度报告', '深度文章', '综述'],
    defaultWordBudget: { min: 1600, max: 2400 },
    nodes: [
      {
        id: 'planner',
        name: 'Planner · 大纲与字数区间规划',
        role: 'planner',
        description: '拆解核心主题、3-5 个递进章节要点，并为每节分配 minWords~maxWords 字数区间。',
        tier: 'lightweight',
        promptTemplate:
          '围绕用户目标与上下文资料，规划 3-5 个递进章节。严格控制各节 minWords/maxWords 之和落入总字数预算区间，并明确每节避免重复的边界分工。',
        dependsOn: [],
      },
      {
        id: 'section_writer',
        name: 'SectionWriter · 分节流式生成',
        role: 'section_writer',
        description: '按大纲逐节撰写正文，参考已写章节摘要与动态预算，严禁跨节重复论述。',
        tier: 'lightweight',
        promptTemplate:
          '严格聚焦当前分配章节写深写透，直接给出扎实论据、数据或操作细节；严禁复述前文已写结论或套用空洞开场白。',
        dependsOn: ['planner'],
        loopOver: 'outline_sections',
      },
      {
        id: 'budget_tracker',
        name: 'BudgetTracker · 字数统计与动态调配',
        role: 'budget_tracker',
        description: '确定性计算中英混合有效字数，每写完一节即动态重算剩余章节的目标字数区间。',
        tier: 'lightweight',
        promptTemplate: '确定性字数状态机：校验实际字数 vs 预算区间并动态重分配后续章节配额。',
        dependsOn: ['section_writer'],
      },
      {
        id: 'reviewer',
        name: 'Reviewer · 强模型统稿去重与收口',
        role: 'reviewer',
        description: '由强推理层执行跨节去重、逻辑衔接、口径一致性校验与终稿润色，按需导出文件。',
        tier: 'escalation',
        promptTemplate:
          '通读全稿执行统稿：1）删去各节间重复铺垫与同义反复；2）统一术语、数字口径与Markdown层级；3）若总字数大幅偏离目标区间，进行精准扩充或压缩收口；4）若用户要求导出文件（MD/DOCX/HTML），调用 create_artifact。',
        dependsOn: ['budget_tracker'],
        tools: ['create_artifact'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置 DAG',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dag-deep-research-brief',
    name: '多源联网调研与交叉核验工作流',
    description:
      'Planner 拆解调研维度 → Researcher 并发/多轮 Tavily 检索 → Verifier 强模型交叉核验事实冲突 → Synthesizer 提炼带来源简报。',
    triggers: ['深度调研', '行业简报', '多源检索', '交叉核验', '竞品深度分析'],
    nodes: [
      {
        id: 'research_planner',
        name: 'Planner · 调研维度拆解',
        role: 'planner',
        description: '将宽泛调研目标拆解为 2-3 个互补的检索视角与关键事实核查问题。',
        tier: 'lightweight',
        promptTemplate: '规划 2-3 个聚焦的调研子章节与对应的 Tavily 检索切入点。',
        dependsOn: [],
      },
      {
        id: 'researcher',
        name: 'Researcher · Tavily 多维取证',
        role: 'researcher',
        description: '调用 web_search 采集一手报道、时间线、数据指标与原始参考链接。',
        tier: 'lightweight',
        promptTemplate: '围绕各子维度调用 web_search 获取可验证的事实与链接，整理带出处的证据池。',
        dependsOn: ['research_planner'],
        tools: ['web_search'],
      },
      {
        id: 'verifier',
        name: 'Verifier · 强模型事实交叉核验',
        role: 'verifier',
        description: '检查不同来源间的数据矛盾、时效性差异与逻辑断层。',
        tier: 'escalation',
        promptTemplate:
          '核对检索证据池中的数字、时间线与观点，明确标注 [已交叉确认] 与 [来源存疑/口径差异]。',
        dependsOn: ['researcher'],
      },
      {
        id: 'synthesizer',
        name: 'Synthesizer · 结构化简报成稿',
        role: 'synthesizer',
        description: '输出含对比表格与来源引用的调研报告（适合时配 Mermaid 格局图），可选导出文档。',
        tier: 'lightweight',
        promptTemplate:
          '基于核验后的证据输出精炼调研简报（含对比表与关键建议），所有数据必须标注来源序号；如用户要求导出，调用 create_artifact。需要画格局图时：' + MERMAID_SYNTAX_RULES,
        dependsOn: ['verifier'],
        tools: ['create_artifact'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置 DAG',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dag-data-story-pipeline',
    name: '多表指标诊断与数据故事流水线',
    description:
      'Planner 规划指标下钻树 → Researcher 按规划取齐表格和业务系统数据 → 数据完备性校核 → Reviewer 强模型编排结论与洞察。',
    triggers: ['数据故事', '经营复盘流水线', '多维诊断', '全盘诊断报告'],
    nodes: [
      {
        id: 'metric_planner',
        name: 'Planner · 指标诊断树规划',
        role: 'planner',
        description: '结合当前 SQLite 表结构，设计总体-结构-异常三层下钻验证清单。',
        tier: 'lightweight',
        promptTemplate: '结合表结构列出 2-3 个关键验证维度及对应分析问题。',
        dependsOn: [],
      },
      {
        id: 'sql_researcher',
        name: 'Researcher · 取齐数据',
        role: 'researcher',
        description: '由代码执行只读查询并检查结果，下游按编号引用；提到现场对象或没有表格时，也读已连接的业务系统。',
        tier: 'lightweight',
        promptTemplate: '取齐总体、结构和异常三层分析所需的数据，优先汇总和分组。',
        dependsOn: ['metric_planner'],
        tools: ['run_sql', 'world_query'],
      },
      {
        id: 'data_verifier',
        name: '数据完备性校核',
        role: 'budget_tracker',
        description: '由代码汇总取数时查出的问题：失败的查询、空结果、空值、可能没取全的结果、没查到的表和疑似合计行。',
        tier: 'lightweight',
        promptTemplate: '',
        dependsOn: ['sql_researcher'],
      },
      {
        id: 'story_reviewer',
        name: 'Reviewer · 强模型洞察与报告收口',
        role: 'reviewer',
        description: '用强模型提炼可执行业务洞察、风险点与下一步排查建议。',
        tier: 'escalation',
        promptTemplate:
          '基于取得的真实数据输出高管可读的经营诊断报告（含结构化表格/图表代码块与 P0 行动建议）。',
        dependsOn: ['data_verifier'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置 DAG',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dag-proposal-critic-loop',
    name: '方案起草 → 红蓝对抗批判 → 终审修订 DAG',
    description:
      'Planner 立项拆解 → SectionWriter 分节拟稿 → Verifier 红军逐条挑刺风险与盲区 → Reviewer 蓝军修复加固输出终版。',
    triggers: ['红蓝对抗', '方案评审', '批判修订', '立项方案'],
    defaultWordBudget: { min: 1000, max: 1800 },
    nodes: [
      {
        id: 'proposal_planner',
        name: 'Planner · 方案骨架规划',
        role: 'planner',
        description: '规划背景痛点、架构设计、成本预算、实施路线图与验收标准。',
        tier: 'lightweight',
        promptTemplate: '规划方案的 3-4 个核心章节及每节目标字数区间。',
        dependsOn: [],
      },
      {
        id: 'proposal_writer',
        name: 'SectionWriter · 初稿分节撰写',
        role: 'section_writer',
        description: '按骨架逐节撰写可执行方案内容。',
        tier: 'lightweight',
        promptTemplate: '写清楚技术/业务选型依据、关键里程碑与资源测算。',
        dependsOn: ['proposal_planner'],
        loopOver: 'outline_sections',
      },
      {
        id: 'red_critic',
        name: 'Verifier · 红军压力测试与挑刺',
        role: 'verifier',
        description: '强推理模型扮演挑剔评审官，指出单点故障、落地障碍与隐含假设漏洞。',
        tier: 'escalation',
        promptTemplate:
          '从架构可靠性、ROI 合理性、组织落地阻力三个视角提出 3-5 条尖锐可验证的质疑。',
        dependsOn: ['proposal_writer'],
      },
      {
        id: 'blue_reviewer',
        name: 'Reviewer · 吸收批评并输出加固终版',
        role: 'reviewer',
        description: '逐项回应红军质疑并重构薄弱章节，输出最终方案。',
        tier: 'escalation',
        promptTemplate:
          '将红军质疑转化为方案中的「风险对冲与兜底预案」，去重润色后输出终版；若用户需要文件则调用 create_artifact。',
        dependsOn: ['red_critic'],
        tools: ['create_artifact'],
      },
    ],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置 DAG',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

/**
 * 节点缺失时的兜底：沿用经典的"规划→分节写作→字数统计→统稿"流程。
 * 必须按 id 取，不能用 BUILT_IN_DAGS[0]——数组前面还有会议纪要、长文档精读这类专用 DAG，
 * 它们的节点是展示用的，拿来当通用兜底会生成跑不起来的工作流。
 */
export function defaultFallbackNodes(): DagNodeSpec[] {
  const base = BUILT_IN_DAGS.find((d) => d.id === 'dag-longform-budget-writer');
  return (base || BUILT_IN_DAGS[BUILT_IN_DAGS.length - 1]).nodes;
}

let storeCache: DagStorePayload | null = null;

function readDagStore(): DagStorePayload {
  if (storeCache) return storeCache;
  const isStore = (raw: unknown): raw is { entries?: unknown[]; disabledBuiltInIds?: unknown[] } =>
    isPlainObject(raw) &&
    (raw.entries === undefined || Array.isArray(raw.entries)) &&
    (raw.disabledBuiltInIds === undefined || Array.isArray(raw.disabledBuiltInIds));
  const raw = readJsonFile(CUSTOM_DAGS_FILE, 'DAG 工作流', isStore);
  storeCache = {
    entries: (raw?.entries ?? []).filter(
      (d): d is DagWorkflowDefinition => isPlainObject(d) && Boolean(d.id && d.name) && Array.isArray(d.nodes),
    ),
    disabledBuiltInIds: (raw?.disabledBuiltInIds ?? []).map(String),
  };
  return storeCache;
}

let warnedCorruptStore = false;

/** 只用于读取：文件损坏时先只用内置 DAG，不影响对话；不缓存，修好文件后无需重启 */
function loadDagStore(): Readonly<DagStorePayload> {
  try {
    return readDagStore();
  } catch (e) {
    if (!warnedCorruptStore) {
      warnedCorruptStore = true;
      console.warn(`[dag] ${e instanceof Error ? e.message : '状态文件读取失败'}；修复前只使用内置 DAG`);
    }
    return { entries: [], disabledBuiltInIds: [] };
  }
}

/** 用于修改：返回副本（保存失败时内存不变）；文件损坏时抛错，不会覆盖原件 */
function editDagStore(): DagStorePayload {
  return structuredClone(readDagStore());
}

function saveDagStore(payload: DagStorePayload) {
  writeJsonFile(CUSTOM_DAGS_FILE, 'DAG 工作流', payload);
  storeCache = payload; // 落盘成功才更新内存
}

export function listAllDags(): DagWorkflowDefinition[] {
  const store = loadDagStore();
  const entryMap = new Map(store.entries.map((e) => [e.id, e]));
  const disabledSet = new Set(store.disabledBuiltInIds);

  const builtIns = BUILT_IN_DAGS.map((b) => {
    const ov = entryMap.get(b.id);
    if (ov) {
      return {
        ...ov,
        builtIn: true,
        overriddenBuiltIn: true,
        enabled: !disabledSet.has(b.id) && ov.enabled,
      };
    }
    return {
      ...b,
      enabled: !disabledSet.has(b.id),
    };
  });

  const builtInIds = new Set(BUILT_IN_DAGS.map((b) => b.id));
  const customs = store.entries.filter((e) => !builtInIds.has(e.id));
  return [...builtIns, ...customs];
}

export function getEnabledDags(): DagWorkflowDefinition[] {
  return listAllDags().filter((d) => d.enabled);
}

function makeSlugId(raw: string, prefix = 'dag'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return cleaned || `${prefix}-${Date.now()}`;
}

const thinkingSetting = (value: unknown): ThinkingSetting | undefined =>
  ['default', 'off', 'low', 'medium', 'high', 'max'].includes(value as string) ? (value as ThinkingSetting) : undefined;

/** 原文写作类 DAG 由分章写作路径执行（server/exec/sourceDag.ts），旧的 DAG 执行器不接手 */
const isSourceWritingDag = (dag: DagWorkflowDefinition) => dag.nodes.some((n) => n.role.startsWith('source_'));

function sanitizeNodes(rawNodes: DagNodeSpec[]): DagNodeSpec[] {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    return defaultFallbackNodes();
  }
  const validRoles = new Set([
    'planner',
    'section_writer',
    'budget_tracker',
    'reviewer',
    'researcher',
    'verifier',
    'synthesizer',
    'artifact_exporter',
    'script',
    'map',
    'source_gist',
    'source_cards',
    'source_relations',
    'source_storyline',
    'source_outline',
    'source_sections',
  ]);
  const validTools = new Set<SkillToolId>(['run_sql', 'world_query', 'emit_report_ui', 'web_search', 'create_artifact']);

  const nodes = rawNodes.map((n, idx): DagNodeSpec => ({
    id: (n.id || `node_${idx + 1}`).trim(),
    name: (n.name || `节点 ${idx + 1}`).trim(),
    role: validRoles.has(n.role) ? n.role : 'section_writer',
    description: (n.description || n.name || '执行工作流节点').trim(),
    tier: n.tier === 'escalation' ? 'escalation' : 'lightweight',
    promptTemplate: (n.promptTemplate || '按上下文与前置节点结论执行本阶段任务。').trim(),
    dependsOn: Array.isArray(n.dependsOn) ? n.dependsOn.map(String) : idx > 0 ? [rawNodes[idx - 1].id || `node_${idx}`] : [],
    loopOver: n.loopOver === 'outline_sections' ? 'outline_sections' : undefined,
    tools: Array.isArray(n.tools)
      ? n.tools.filter((t): t is SkillToolId => validTools.has(t as SkillToolId))
      : undefined,
    script: typeof n.script === 'string' && n.script.trim() ? n.script.trim() : undefined,
    scriptArgs:
      n.scriptArgs && typeof n.scriptArgs === 'object'
        ? Object.fromEntries(
            Object.entries(n.scriptArgs).filter(([, v]) => typeof v === 'string' || typeof v === 'number')
          )
        : undefined,
    mapOver: typeof n.mapOver === 'string' && n.mapOver.trim() ? n.mapOver.trim() : undefined,
    concurrency: Number.isFinite(Number(n.concurrency)) ? Math.max(1, Math.min(6, Math.round(Number(n.concurrency)))) : undefined,
    thinking: thinkingSetting(n.thinking),
    review: n.review && typeof n.review === 'object' && (n.role === 'source_outline' || n.role === 'source_sections')
      ? { tier: n.review.tier === 'lightweight' ? 'lightweight' : 'escalation', thinking: thinkingSetting(n.review.thinking) }
      : undefined,
  }));
  validateScriptAndMapNodes(nodes);
  return nodes;
}

/**
 * script / map 节点的结构校验（配置错误直接报错，不静默改写成别的角色）：
 *  - script 必须指向注册表里的脚本 id（只能选白名单，不接受内联代码）；
 *  - map 的 mapOver 必须是它依赖的某个 script 节点，否则运行时拿不到条目。
 */
export function validateScriptAndMapNodes(nodes: DagNodeSpec[]): void {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n.role === 'script') {
      if (!n.script) throw new Error(`节点「${n.name}」是脚本节点，必须指定 script（注册表里的脚本 id）。`);
      if (!getDagScript(n.script)) throw new Error(`节点「${n.name}」引用了未注册的脚本「${n.script}」。脚本只能从服务端白名单选择。`);
    }
    if (n.role === 'map') {
      if (!n.mapOver) throw new Error(`节点「${n.name}」是 map 节点，必须指定 mapOver（提供条目的脚本节点 id）。`);
      const src = byId.get(n.mapOver);
      if (!src || src.role !== 'script') throw new Error(`节点「${n.name}」的 mapOver「${n.mapOver}」必须是工作流里的一个脚本节点。`);
      if (!n.dependsOn.includes(n.mapOver)) throw new Error(`节点「${n.name}」的 dependsOn 必须包含 mapOver 指向的节点「${n.mapOver}」。`);
    }
  }
}

// ───────────────────────── 运行参数 ─────────────────────────

export function sanitizeParams(raw: unknown): DagParamSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DagParamSpec[] = [];
  for (const p of raw as DagParamSpec[]) {
    const id = String(p?.id || '').trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(id)) continue;
    const options = (Array.isArray(p.options) ? p.options : [])
      .map((o) => ({
        value: String(o?.value || '').trim(),
        label: String(o?.label || o?.value || '').trim(),
        keywords: Array.isArray(o?.keywords) ? o.keywords.map(String).filter(Boolean) : undefined,
      }))
      .filter((o) => o.value);
    if (options.length === 0) continue;
    const def = options.some((o) => o.value === p.default) ? p.default : options[0].value;
    out.push({ id, label: String(p.label || id), options, default: def });
  }
  return out.length ? out : undefined;
}

export interface ResolvedDagParam {
  id: string;
  label: string;
  value: string;
  valueLabel: string;
  source: 'prompt' | 'default';
}

/**
 * 按提问里的关键词确定每个参数的值：恰好一个选项命中 → 用它；没命中 → 默认值；
 * 多个选项同时命中（有歧义）→ 也回落到默认值，不猜。
 */
export function resolveDagParams(dag: Pick<DagWorkflowDefinition, 'params'>, prompt: string): ResolvedDagParam[] {
  const lower = prompt.toLowerCase();
  return (dag.params || []).map((p) => {
    const hits = p.options.filter((o) => (o.keywords || [o.label]).some((k) => k && lower.includes(k.toLowerCase())));
    const chosen = hits.length === 1 ? hits[0] : p.options.find((o) => o.value === p.default) || p.options[0];
    return { id: p.id, label: p.label, value: chosen.value, valueLabel: chosen.label, source: hits.length === 1 ? 'prompt' : 'default' };
  });
}

/** 把文本里的 {{参数id}} 换成选中项的 label；未声明的占位符原样保留，方便发现拼写错误 */
export function applyDagParams(text: string, params: ResolvedDagParam[]): string {
  const map = new Map(params.map((p) => [p.id, p.valueLabel]));
  return text.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (m, id: string) => map.get(id) ?? m);
}

export function saveDagWithGovernance(
  input: {
    id?: string;
    name: string;
    description: string;
    triggers?: string[];
    defaultWordBudget?: { min: number; max: number };
    params?: DagParamSpec[];
    nodes: DagNodeSpec[];
    sourceLabel?: string;
  },
  overridePolicy?: 'replace' | 'block' | 'create_copy'
): {
  dag: DagWorkflowDefinition;
  governanceAction: 'created' | 'replaced' | 'copied';
  conflictMatchedName?: string;
} {
  const store = editDagStore();
  const allDags = listAllDags();
  const policy = overridePolicy || getWorkspaceGovernancePrefs().conflictPolicy;

  const cleanName = input.name.trim() || '自定义 DAG 工作流';
  const cleanTriggers = dedupeTriggers(input.triggers || [cleanName]);
  const cleanNodes = sanitizeNodes(input.nodes);
  const candidateId = input.id?.trim() || makeSlugId(cleanName, 'dag');

  const conflict = findConflictMatch(
    { id: candidateId, name: cleanName, triggers: cleanTriggers },
    allDags
  );

  if (conflict && policy === 'block') {
    const reasonText =
      conflict.reason === 'same_id'
        ? 'ID 相同'
        : conflict.reason === 'same_name'
          ? '名称高度相似/相同'
          : `触发词高度重叠 (${conflict.overlapTriggers.join(', ')})`;
    throw new Error(
      `防重策略（冲突拦截）已阻止重复创建：新工作流与现有 DAG「${conflict.item.name}」(id: ${conflict.item.id}) 存在${reasonText}。请调用 update_dag 修改已有 DAG，或在设置中将策略切换为「覆盖替换」。`
    );
  }

  let finalId = candidateId;
  let finalName = cleanName;
  let governanceAction: 'created' | 'replaced' | 'copied' = 'created';
  let conflictMatchedName: string | undefined;

  if (conflict && policy === 'replace') {
    finalId = conflict.item.id;
    governanceAction = 'replaced';
    conflictMatchedName = conflict.item.name;
  } else if (conflict && policy === 'create_copy') {
    const existingIds = new Set(allDags.map((d) => d.id.toLowerCase()));
    let suffix = 2;
    while (existingIds.has(`${candidateId}-${suffix}`.toLowerCase())) {
      suffix++;
    }
    finalId = `${candidateId}-${suffix}`;
    finalName = `${cleanName} (${suffix})`;
    governanceAction = 'copied';
    conflictMatchedName = conflict.item.name;
  }

  const isBuiltIn = BUILT_IN_DAGS.some((b) => b.id === finalId);
  const mergedTriggers =
    conflict && policy === 'replace'
      ? dedupeTriggers([...conflict.item.triggers, ...cleanTriggers])
      : cleanTriggers;

  const entry: DagWorkflowDefinition = {
    id: finalId,
    name: finalName,
    description: input.description.trim() || '结构化多阶段 DAG 工作流',
    triggers: mergedTriggers,
    defaultWordBudget: input.defaultWordBudget,
    params: sanitizeParams(input.params),
    nodes: cleanNodes,
    builtIn: false,
    overriddenBuiltIn: isBuiltIn ? true : undefined,
    enabled: true,
    sourceLabel:
      input.sourceLabel ||
      (isBuiltIn ? '基于内置 DAG 覆盖更新' : governanceAction === 'replaced' ? '防重覆盖更新' : '自主创建 DAG'),
    updatedAt: new Date().toISOString(),
  };

  const nextEntries = [...store.entries];
  const idx = nextEntries.findIndex((e) => e.id === finalId);
  if (idx >= 0) {
    nextEntries[idx] = entry;
  } else {
    nextEntries.push(entry);
  }

  const nextDisabled = store.disabledBuiltInIds.filter((id) => id !== finalId);
  saveDagStore({ entries: nextEntries, disabledBuiltInIds: nextDisabled });

  return {
    dag: isBuiltIn ? { ...entry, builtIn: true, overriddenBuiltIn: true } : entry,
    governanceAction,
    conflictMatchedName,
  };
}

export function updateExistingDag(
  dagIdOrName: string,
  patch: {
    name?: string;
    description?: string;
    triggers?: string[];
    defaultWordBudget?: { min: number; max: number } | null;
    nodes?: DagNodeSpec[];
    enabled?: boolean;
  }
): DagWorkflowDefinition | null {
  const all = listAllDags();
  const normTarget = normalizeEntityName(dagIdOrName);
  const target = all.find(
    (d) =>
      d.id.toLowerCase() === dagIdOrName.trim().toLowerCase() ||
      d.name.toLowerCase() === dagIdOrName.trim().toLowerCase() ||
      (normTarget && normalizeEntityName(d.name) === normTarget)
  );
  if (!target) return null;

  const updated: DagWorkflowDefinition = {
    ...target,
    name: patch.name !== undefined && patch.name.trim() ? patch.name.trim() : target.name,
    description:
      patch.description !== undefined && patch.description.trim()
        ? patch.description.trim()
        : target.description,
    triggers: patch.triggers ? dedupeTriggers(patch.triggers) : target.triggers,
    defaultWordBudget:
      patch.defaultWordBudget === null
        ? undefined
        : patch.defaultWordBudget !== undefined
          ? patch.defaultWordBudget
          : target.defaultWordBudget,
    nodes: patch.nodes ? sanitizeNodes(patch.nodes) : target.nodes,
    enabled: patch.enabled !== undefined ? patch.enabled : target.enabled,
    sourceLabel: target.builtIn ? '基于内置 DAG 微调' : target.sourceLabel || '自定义 DAG',
    updatedAt: new Date().toISOString(),
  };

  const store = editDagStore();
  const storedEntry: DagWorkflowDefinition = {
    ...updated,
    builtIn: false,
    overriddenBuiltIn: target.builtIn ? true : undefined,
  };
  const nextEntries = [...store.entries];
  const idx = nextEntries.findIndex((e) => e.id === target.id);
  if (idx >= 0) {
    nextEntries[idx] = storedEntry;
  } else {
    nextEntries.push(storedEntry);
  }

  let nextDisabled = [...store.disabledBuiltInIds];
  if (target.builtIn && patch.enabled !== undefined) {
    nextDisabled = patch.enabled
      ? nextDisabled.filter((id) => id !== target.id)
      : Array.from(new Set([...nextDisabled, target.id]));
  }
  saveDagStore({ entries: nextEntries, disabledBuiltInIds: nextDisabled });

  return target.builtIn ? { ...storedEntry, builtIn: true, overriddenBuiltIn: true } : storedEntry;
}

export function toggleDagEnabled(dagId: string, enabled: boolean): DagWorkflowDefinition | null {
  const all = listAllDags();
  const target = all.find((d) => d.id === dagId);
  if (!target) return null;

  const store = editDagStore();
  const nextEntries = [...store.entries];
  const idx = nextEntries.findIndex((e) => e.id === dagId);
  if (idx >= 0) {
    nextEntries[idx] = { ...nextEntries[idx], enabled, updatedAt: new Date().toISOString() };
  }

  let nextDisabled = [...store.disabledBuiltInIds];
  if (target.builtIn) {
    nextDisabled = enabled
      ? nextDisabled.filter((id) => id !== dagId)
      : Array.from(new Set([...nextDisabled, dagId]));
  }

  saveDagStore({ entries: nextEntries, disabledBuiltInIds: nextDisabled });
  return { ...target, enabled };
}

export function deleteCustomDag(dagId: string): boolean {
  const store = editDagStore();
  const nextEntries = store.entries.filter((e) => e.id !== dagId);
  const nextDisabled = store.disabledBuiltInIds.filter((id) => id !== dagId);
  if (
    nextEntries.length === store.entries.length &&
    nextDisabled.length === store.disabledBuiltInIds.length
  ) {
    return false;
  }
  saveDagStore({ entries: nextEntries, disabledBuiltInIds: nextDisabled });
  return true;
}

export function dedupeCustomDags(): {
  removedCount: number;
  keptCount: number;
  mergedNames: string[];
} {
  const store = editDagStore();
  const builtInIds = new Set(BUILT_IN_DAGS.map((b) => b.id));
  const kept: DagWorkflowDefinition[] = [];
  const mergedNames: string[] = [];
  let removedCount = 0;

  // Keep built-in overrides intact, deduplicate pure custom entries newest-first
  const builtInOverrides = store.entries.filter((e) => builtInIds.has(e.id));
  const pureCustoms = store.entries
    .filter((e) => !builtInIds.has(e.id))
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  for (const item of pureCustoms) {
    const match = findConflictMatch(item, [...BUILT_IN_DAGS, ...kept]);
    if (match && !builtInIds.has(match.item.id)) {
      removedCount++;
      mergedNames.push(`${item.name} -> 合并入 ${match.item.name}`);
      match.item.triggers = dedupeTriggers([...match.item.triggers, ...item.triggers]);
    } else {
      kept.push(item);
    }
  }

  if (removedCount > 0) {
    saveDagStore({
      entries: [...builtInOverrides, ...kept],
      disabledBuiltInIds: store.disabledBuiltInIds,
    });
  }

  return {
    removedCount,
    keptCount: kept.length + builtInOverrides.length,
    mergedNames,
  };
}

export async function compileDagWithLLM(params: {
  sourceText: string;
  sourceLabel?: string;
  endpoint: ModelEndpointConfig;
}): Promise<{
  dag: DagWorkflowDefinition;
  governanceAction: 'created' | 'replaced' | 'copied';
  conflictMatchedName?: string;
}> {
  const compilerPrompt = `你是 AgentPod DAG 工作流编译器。请根据用户需求生成一个可执行的结构化 DAG 状态机 JSON：
严格输出 JSON 对象：
{
  "name": "简短中文工作流名称（不超过20字）",
  "description": "1-2句说明各节点如何衔接",
  "triggers": ["关键词1", "关键词2", "关键词3"],
  "defaultWordBudget": {"min": 1500, "max": 2200},
  "nodes": [
    {
      "id": "planner",
      "name": "Planner · 大纲与预算规划",
      "role": "planner",
      "description": "节点职责",
      "tier": "lightweight",
      "promptTemplate": "给该节点模型的具体执行指引",
      "dependsOn": []
    },
    {
      "id": "section_writer",
      "name": "SectionWriter · 分节生成",
      "role": "section_writer",
      "description": "按大纲逐节写入",
      "tier": "lightweight",
      "promptTemplate": "分节写作提示",
      "dependsOn": ["planner"],
      "loopOver": "outline_sections"
    },
    {
      "id": "budget_tracker",
      "name": "BudgetTracker · 字数统计与动态调整",
      "role": "budget_tracker",
      "description": "统计字数并动态调整后续节预算",
      "tier": "lightweight",
      "promptTemplate": "校验字数预算",
      "dependsOn": ["section_writer"]
    },
    {
      "id": "reviewer",
      "name": "Reviewer · 统稿去重",
      "role": "reviewer",
      "description": "强模型去重校对收口",
      "tier": "escalation",
      "promptTemplate": "统稿去重与收口指引",
      "dependsOn": ["budget_tracker"],
      "tools": ["create_artifact"]
    }
  ]
}
role 可选: planner | section_writer | budget_tracker | reviewer | researcher | verifier | synthesizer
tier 仅可选: lightweight | escalation
tools 仅可选: run_sql | world_query | web_search | create_artifact（run_sql 读表格，world_query 读业务系统，只给 researcher 节点用）
如无需字数控制可省略 defaultWordBudget；若需要分节写作请设置 section_writer 的 loopOver="outline_sections"。`;

  const resp = await invokeGatewayModel({
    endpoint: params.endpoint,
    tier: 'lightweight',
    systemInstruction: compilerPrompt,
    messages: [{ role: 'user', text: params.sourceText }],
    allowTools: false,
    jsonMode: true,
  });

  const match = (resp.text || '').match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('模型未能解析出有效 DAG JSON 结构，请补充更明确的节点步骤描述。');
  }
  const parsed = JSON.parse(match[0]) as {
    name?: string;
    description?: string;
    triggers?: unknown;
    defaultWordBudget?: { min?: number; max?: number };
    nodes?: DagNodeSpec[];
  };

  return saveDagWithGovernance({
    name: String(parsed.name || '自主编排 DAG'),
    description: String(parsed.description || params.sourceText.slice(0, 90)),
    triggers: Array.isArray(parsed.triggers) ? parsed.triggers.map(String) : [],
    defaultWordBudget:
      parsed.defaultWordBudget &&
      Number.isFinite(Number(parsed.defaultWordBudget.min)) &&
      Number.isFinite(Number(parsed.defaultWordBudget.max))
        ? {
            min: Math.max(200, Number(parsed.defaultWordBudget.min)),
            max: Math.max(400, Number(parsed.defaultWordBudget.max)),
          }
        : undefined,
    nodes: Array.isArray(parsed.nodes) ? parsed.nodes : defaultFallbackNodes(),
    sourceLabel: params.sourceLabel || '智能编译 DAG',
  });
}

export function matchDagForPrompt(
  prompt: string,
  tables: TableProfile[],
  docs: UploadedDocumentContext[]
): DagWorkflowDefinition | null {
  // Never intercept DAG/Skill meta-engineering commands
  if (
    /(创建|新建|修改|调整|设计|更新|查看|删除|列出).{0,12}(dag|状态机|工作流|skill|技能)/i.test(prompt)
  ) {
    return null;
  }

  const enabled = getEnabledDags().filter((d) => !isSourceWritingDag(d));
  const lower = prompt.toLowerCase();

  // 1. Explicit DAG id or name reference
  for (const dag of enabled) {
    if (lower.includes(dag.id.toLowerCase()) || lower.includes(dag.name.toLowerCase())) {
      if (dag.id === 'dag-data-story-pipeline' && tables.length === 0 && !hasConfiguredWorlds()) continue;
      if (dag.id === MEETING_MINUTES_DAG_ID && docs.length === 0) continue;
      if (dag.id === LONG_DOC_DIGEST_DAG_ID && docs.length === 0) continue;
      return dag;
    }
  }

  // 1.5 会议纪要：必须已载入文档（转写），且提问明确是整理纪要/调研记录
  const meetingDag = enabled.find((d) => d.id === MEETING_MINUTES_DAG_ID);
  if (
    meetingDag &&
    docs.length > 0 &&
    /(调研|会议|访谈|会谈|拜访).{0,8}(纪要|记录|总结|整理|梳理)|(整理|梳理|生成|输出|写).{0,10}(纪要|会议记录)/.test(prompt)
  ) {
    return meetingDag;
  }

  // 1.6 长文档精读：必须已载入文档、文档足够长，且提问明确要"全文/整份"的总结
  //     （"总结这份文档"这类泛泛说法不触发，避免对每个长文档问答都多出十几次模型调用）
  const longDocDag = enabled.find((d) => d.id === LONG_DOC_DIGEST_DAG_ID);
  if (
    longDocDag &&
    docs.length > 0 &&
    docs.reduce((n, d) => n + d.charCount, 0) > LONG_DOC_MIN_CHARS &&
    /(通读|精读|全文|整份|整篇|逐段|完整|所有文档|全部文档).{0,10}(总结|梳理|摘要|概括|提炼|分析)|(总结|概括|梳理|提炼|摘要).{0,10}(全文|整份|整篇|所有文档|全部文档)/.test(prompt)
  ) {
    return longDocDag;
  }

  // 2. Explicit Longform / Outline + Budget Writing intent
  const longformWriter = enabled.find((d) => d.id === 'dag-longform-budget-writer');
  if (
    longformWriter &&
    (/(先.*大纲.*(再|分步|分段|逐节)|字数区间|预算.*分节|分步写作)/i.test(prompt) ||
      (/(撰写|写一篇|生成一份|编写).{0,24}(长文|白皮书|深度报告|深度文章|综述|研究报告)/i.test(prompt) &&
        !/(ppt|pptx|幻灯片)/i.test(lower)) ||
      (/\d{4}\s*字/.test(prompt) && /(写|报告|文章|总结|分析|方案)/i.test(prompt)))
  ) {
    return longformWriter;
  }

  // 3. Custom DAG trigger matches (require at least 1 strong trigger; skip data story if there is no data to read)
  const customs = enabled.filter((d) => !d.builtIn);
  for (const dag of customs) {
    if (dag.triggers.some((t) => t.length >= 2 && lower.includes(t.toLowerCase()))) {
      return dag;
    }
  }

  // 4. Other built-in DAG explicit trigger matches
  for (const dag of enabled) {
    if (!dag.builtIn) continue;
    if (dag.id === 'dag-data-story-pipeline' && tables.length === 0 && !hasConfiguredWorlds()) continue;
    if (dag.id === 'dag-longform-budget-writer') continue;
    // 会议纪要 DAG 只处理已载入的转写；没有文档时即使提到"纪要"也不命中，交给常规流程如实说明缺少材料
    if (dag.id === MEETING_MINUTES_DAG_ID && docs.length === 0) continue;
    // 长文档精读只走上面的专属规则（需要文档足够长），不按触发词无条件命中
    if (dag.id === LONG_DOC_DIGEST_DAG_ID) continue;
    if (dag.triggers.some((t) => lower.includes(t.toLowerCase()))) {
      return dag;
    }
  }

  return null;
}

export function countEffectiveWords(text: string): number {
  const clean = text.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*`\-|[\]()]/g, ' ');
  const cjkChars = (clean.match(/[\u4e00-\u9fa5]/g) || []).length;
  const nonCjkTokens = (clean.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[a-zA-Z0-9_.-]+/g) || []).length;
  return cjkChars + nonCjkTokens;
}

function parseWordBudgetFromPrompt(
  prompt: string,
  fallback?: { min: number; max: number }
): { min: number; max: number } {
  const rangeMatch = prompt.match(/(\d{3,5})\s*[-~～到至]\s*(\d{3,5})\s*字/);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && a >= 200 && b >= a) {
      return { min: a, max: Math.min(12000, b) };
    }
  }
  const singleMatch = prompt.match(/(?:大约|约|左右|总共|总计|目标|不少于|超过)?\s*(\d{3,5})\s*字/);
  if (singleMatch) {
    const target = Number(singleMatch[1]);
    if (Number.isFinite(target) && target >= 300) {
      return {
        min: Math.round(target * 0.85),
        max: Math.min(12000, Math.round(target * 1.15)),
      };
    }
  }
  return fallback || { min: 1500, max: 2300 };
}

function topoSortNodes(nodes: DagNodeSpec[]): DagNodeSpec[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: DagNodeSpec[] = [];

  const visit = (id: string) => {
    if (visited.has(id) || visiting.has(id)) return;
    const node = nodeMap.get(id);
    if (!node) return;
    visiting.add(id);
    for (const dep of node.dependsOn || []) {
      visit(dep);
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(node);
  };

  for (const n of nodes) {
    visit(n.id);
  }
  return ordered;
}

interface OutlineSectionPlan {
  id: string;
  title: string;
  keyPoints: string[];
  minWords: number;
  maxWords: number;
  actualWords?: number;
  draftText?: string;
}

function buildCompactContextBlock(
  tables: TableProfile[],
  docs: UploadedDocumentContext[],
  contextConfig?: SessionContextConfig
): string {
  const parts: string[] = [];
  const rules = sessionRules(contextConfig);
  if (rules) {
    parts.push(`## 用户规则与记忆\n${rules}`);
  }
  if (tables.length > 0) {
    parts.push(
      `## 已加载 SQLite 表\n${tables
        .map((t) => `- ${t.tableName} (${t.rowCount}行): ${t.columns.map((c) => c.name).join(', ')}${t.totalRows ? `；${totalRowsNote(t.totalRows)}` : ''}`)
        .join('\n')}`
    );
  }
  if (docs.length > 0) {
    parts.push(
      `## 参考文档摘录\n${docs
        .map((d) => `### ${d.fileName} (${d.charCount}字)\n${d.fullText.slice(0, 3200)}`)
        .join('\n\n')}`
    );
  }
  return parts.join('\n\n');
}

function streamTextChunks(text: string, emit: (ev: StreamEvent) => void) {
  if (!text) return;
  const chunkSize = 24;
  for (let i = 0; i < text.length; i += chunkSize) {
    emit({ type: 'text_delta', delta: text.slice(i, i + chunkSize) });
  }
}

export async function executeDagWorkflow(params: {
  dag: DagWorkflowDefinition;
  prompt: string;
  workbookId?: string;
  workbookName?: string;
  tables: TableProfile[];
  docs: UploadedDocumentContext[];
  history: { role: 'user' | 'assistant'; content: string }[];
  settings: GatewaySettings;
  contextConfig?: SessionContextConfig;
  emit: (ev: StreamEvent) => void;
  /** 取消/超时/预算信号：在每个节点与每个分节开始前检查 */
  signal?: AbortSignal;
  /** 追问合并重做：沿用旧任务的查询结果；本次成功的查询记到 queryLog */
  reused?: PreparedQueries;
  queryLog?: QueryRecord[];
}) {
  const { dag, workbookId, workbookName, tables, docs, history, settings, contextConfig, emit, signal } = params;
  startDagBudget();
  if (dag.id === LONG_DOC_DIGEST_DAG_ID) {
    const gaps = readingGaps(docs);
    if (!docs.length || gaps.length) throw Error('全文审查未完成。' + (gaps.join('；') || '没有可读文档'));
  }
  // 同意“按现有数据继续写”的那一行只影响取数时停不停，不是写作内容
  const prompt = withoutContinue(params.prompt);

  const cognitive = buildCognitivePromptBlocks({
    queryText: prompt,
    workbookName,
  });

  // 会议纪要：整条流水线（脚本预处理 + 并发抽取 + 归并 + 渲染）由 meeting/pipeline.ts 执行
  if (dag.id === MEETING_MINUTES_DAG_ID) {
    await runMeetingMinutes({ docs, prompt, settings, emit, signal });
    return;
  }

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

  // 运行参数：由提问里的关键词决定，替换进每个节点的 description / promptTemplate
  const resolvedParams = resolveDagParams(dag, prompt);
  const paramNote = resolvedParams.length
    ? `参数：${resolvedParams.map((p) => `${p.label}=${p.valueLabel}${p.source === 'prompt' ? '（来自提问）' : '（默认）'}`).join('，')}`
    : '';
  let paramNoteShown = false;
  const orderedNodes = topoSortNodes(
    resolvedParams.length
      ? dag.nodes.map((n) => ({
          ...n,
          description: applyDagParams(n.description, resolvedParams),
          promptTemplate: applyDagParams(n.promptTemplate, resolvedParams),
        }))
      : dag.nodes
  );
  // 脚本节点产出的条目，供下游 map 节点逐条处理（节点之间的文本输出仍走 nodeOutputs）
  const nodeItems = new Map<string, DagItem[]>();
  const totalBudget = parseWordBudgetFromPrompt(prompt, dag.defaultWordBudget);
  const sharedContext = buildCompactContextBlock(tables, docs, contextConfig);
  const recentHistoryText = history
    .slice(-4)
    .map((h) => `${h.role === 'user' ? '用户' : '助手'}: ${h.content.slice(0, 360)}`)
    .join('\n');

  let outlineSections: OutlineSectionPlan[] = [];
  const nodeOutputs = new Map<string, string>();
  const collectedSources: GroundSource[] = [...(params.reused?.sources ?? [])];
  let sqlExecutions = 0;
  const evidence = new DagEvidence(docs);
  /** 材料以外也允许出现在成稿里的文字：提问、沿用的查询和联网取证 */
  const knownText = [prompt];
  /** 写进文件的正文，和回复一起核对数字 */
  const delivered: string[] = [];
  /** 材料不够，提前结束，后面的节点不执行 */
  let stoppedForData = false;
  let held = false;
  let stepIndex = 0;
  const estMaxSteps = Math.max(orderedNodes.length + 2, 6);
  let lastTier: 'lightweight' | 'escalation' = 'lightweight';
  let lastEndpoint: ModelEndpointConfig = settings.lightweight;
  let emittedArtifact = false;
  let finalOutputText = '';

  const hasBudgetTrackerNode = orderedNodes.some((n) => n.role === 'budget_tracker');
  const hasLoopSectionWriter = orderedNodes.some(
    (n) => n.role === 'section_writer' && n.loopOver === 'outline_sections'
  );

  for (const node of orderedNodes) {
    const active = currentDagBudget();
    if (active) {
      active.keep = 0;
      if (node !== orderedNodes.at(-1)) active.keep = Math.min(16000, Math.floor(active.available() / 5));
    }
    throwIfAborted(signal);
    const endpoint = node.tier === 'escalation' ? settings.escalation : settings.lightweight;
    lastTier = node.tier;
    lastEndpoint = endpoint;

    // If budget_tracker is paired with loop section_writer, budget tracking executes per section inside section_writer loop
    if (node.role === 'budget_tracker' && hasLoopSectionWriter && outlineSections.length > 0) {
      continue;
    }

    // —— 脚本节点：注册表里的确定性代码，不调用模型（0 Token）——
    if (node.role === 'script') {
      stepIndex++;
      const traceId = `dag_script_${node.id}_${Date.now()}`;
      const t0 = Date.now();
      emit({ type: 'step', step: stepIndex, maxSteps: estMaxSteps, traceId, phase: 'model', status: `正在执行 DAG · ${node.name}（脚本，不调用模型）` });
      const script = getDagScript(node.script);
      if (!script) throw new Error(`脚本节点「${node.name}」引用了未注册的脚本「${node.script}」。`);
      const result = await script.run({ docs, prompt, args: node.scriptArgs || {}, signal });
      throwIfAborted(signal);
      nodeOutputs.set(node.id, result.text);
      if (result.items) nodeItems.set(node.id, result.items);
      const notes = result.notes?.length ? `\n注意：${result.notes.join('；')}` : '';
      if (notes) nodeOutputs.set(node.id, `${result.text}${notes}`);
      emit({
        type: 'step_done',
        traceId,
        detail: `${result.items ? `产出 ${result.items.length} 个条目 · ` : ''}0 Token${result.notes?.length ? ` · ${result.notes.join('；')}` : ''}${!paramNoteShown && paramNote ? ` · ${paramNote}` : ''}`,
        durationMs: Date.now() - t0,
      });
      paramNoteShown = true;
      continue;
    }

    // —— map 节点：对上游脚本产出的条目逐条调用模型（有限并发，结果按原顺序汇总）——
    if (node.role === 'map') {
      stepIndex++;
      const traceId = `dag_map_${node.id}_${Date.now()}`;
      const t0 = Date.now();
      const items = (node.mapOver && nodeItems.get(node.mapOver)) || [];
      if (items.length > MAX_MAP_ITEMS) {
        throw new Error(`map 节点「${node.name}」收到 ${items.length} 个条目，超过上限 ${MAX_MAP_ITEMS}。请让上游脚本放大分段，而不是只处理前 ${MAX_MAP_ITEMS} 个。`);
      }
      const concurrency = Math.max(1, Math.min(6, node.concurrency || 3));
      currentDagBudget()?.planBatch(items.length, concurrency);
      emit({
        type: 'step',
        step: stepIndex,
        maxSteps: estMaxSteps,
        traceId,
        phase: 'model',
        modelId: endpoint.modelId,
        runtime: nativeRuntime(endpoint, node.tier),
        status: `正在执行 DAG · ${node.name}（${endpoint.modelId}，${items.length} 个条目，并发 ${concurrency}）`,
      });
      if (items.length === 0) {
        nodeOutputs.set(node.id, '（上游没有产出条目，本节点未执行。）');
        emit({ type: 'step_done', traceId, detail: '没有条目，跳过', durationMs: Date.now() - t0 });
        continue;
      }
      const mapSys = `${cognitive.stableHeader ? `${cognitive.stableHeader}\n\n` : ''}你是工作流「${dag.name}」的「${node.name}」节点，逐条处理上游条目。
节点职责：${node.description}
执行规约：${node.promptTemplate}
只依据当前条目的文本作答，不要引用其他条目，也不要补充条目里没有的信息；输出尽量简短。`;
      const messagesFor = (item: DagItem, i: number) => [{ role: 'user' as const, text: `用户需求：${prompt}\n\n当前条目（第 ${i + 1}/${items.length} 个）《${item.title}》：\n${item.text}` }];
      const budget = currentDagBudget();
      let mapLimit = 1200;
      if (budget) {
        const inputs = items.reduce((sum, item, i) =>
          sum + estimateDagInput(mapSys + JSON.stringify(messagesFor(item, i))), 0);
        // Leave room for downstream synthesis and its copy of the map outputs.
        const downstream = orderedNodes.at(-1) !== node;
        if (!downstream) budget.keep = 0;
        budget.provision(inputs + items.length * (downstream ? 1200 : 600));
        mapLimit = Math.min(mapLimit, Math.floor((budget.available() - inputs) / items.length / (downstream ? 2 : 1)));
        if (mapLimit < 256) budget.fail(`DAG 节点「${node.name}」预计超出 Token 预算，请减少条目或缩短输入。`);
      }
      let mapUsage: TokenUsage | undefined;
      let finished = 0;
      const results = await runPool(
        items,
        concurrency,
        async (item, i) => {
          try {
            const resp = await invokeGatewayModel({
              endpoint,
              tier: node.tier,
              systemInstruction: mapSys,
              messages: messagesFor(item, i),
              allowTools: false,
              maxOutputTokens: mapLimit,
              signal,
            });
            recordUsage(endpoint, node.tier, resp.usage);
            if (resp.usage) mapUsage = sumUsage(mapUsage, resp.usage);
            if (dag.id === LONG_DOC_DIGEST_DAG_ID && (!resp.text?.trim() || resp.finishReason === 'length')) {
              throw Error('分段摘要为空或被截断');
            }
            if (dag.id === LONG_DOC_DIGEST_DAG_ID && resp.text) budget?.progress(resp.text, item.id);
            finished++;
            return { ok: true as const, text: (resp.text || '').trim() || '（模型返回空内容）' };
          } catch (err) {
            // 取消要如实向上抛；单条失败只记录，不让整个工作流作废
            if (signal?.aborted) throw err;
            finished++;
            return { ok: false as const, text: err instanceof Error ? err.message.slice(0, 120) : '调用失败' };
          }
        },
        signal
      );
      if (budget) budget.keep = 0;
      const failed = results.filter((r) => !r.ok).length;
      const review = dag.id === LONG_DOC_DIGEST_DAG_ID
        ? reviewContext(stateEvidence(items.map((item, i) => results[i].ok ? item : { ...item, text: '' })),
          results.map(r => r.ok ? r.text : '')) : '';
      nodeOutputs.set(
        node.id,
        items
          .map((it, i) => `### ${it.title}\n${results[i].ok ? results[i].text : `（该条处理失败：${results[i].text}。这一段的内容没有进入汇总。）`}`)
          .join('\n\n') + review
      );
      emit({
        type: 'step_done',
        traceId,
        usage: mapUsage,
        detail: `完成 ${finished}/${items.length} 个条目${failed ? ` · 失败 ${failed} 个` : ''}${!paramNoteShown && paramNote ? ` · ${paramNote}` : ''}`,
        durationMs: Date.now() - t0,
      });
      if (dag.id === LONG_DOC_DIGEST_DAG_ID && failed) {
        const missing = items.filter((_, i) => !results[i].ok).map(it => it.title);
        const message = '全文审查未完成，已读 ' + (items.length - failed) + '/' + items.length + ' 段，缺少 ' + missing.join('、');
        emit({ type: 'text_delta', delta: message + '\n\n阶段性摘要（未汇总）\n' +
          results.flatMap((r, i) => r.ok ? [items[i].title + ' ' + r.text] : []).join('\n').slice(0, 12000) });
        throw Error(message);
      }
      paramNoteShown = true;
      continue;
    }

    if (node.role === 'planner') {
      stepIndex++;
      const traceId = `dag_node_${node.id}_${Date.now()}`;
      const t0 = Date.now();
      emit({
        type: 'step',
        step: stepIndex,
        maxSteps: estMaxSteps,
        traceId,
        phase: 'model',
        modelId: endpoint.modelId,
        runtime: nativeRuntime(endpoint, node.tier),
        status: `正在执行 DAG · ${node.name}（${endpoint.modelId}）`,
      });

      const plannerSys = `${cognitive.stableHeader ? `${cognitive.stableHeader}\n\n` : ''}${cognitive.dynamicMemoryBlock ? `${cognitive.dynamicMemoryBlock}\n\n` : ''}你是工作流「${dag.name}」的规划节点（Planner）。
节点指引：${node.promptTemplate}
${dag.defaultWordBudget ? `总体字数预算区间：${totalBudget.min} ~ ${totalBudget.max} 字。` : ''}
请输出严格 JSON：
{
  "thesis": "一句话核心主旨与统领视角",
  "sections": [
    {
      "id": "sec_1",
      "title": "章节标题",
      "keyPoints": ["核心要点1", "核心要点2"],
      "minWords": 380,
      "maxWords": 550
    }
  ]
}
要求：规划 3-5 个章节；各节 minWords 之和接近 ${totalBudget.min}，maxWords 之和接近 ${totalBudget.max}；章节分工清晰，不重复。`;

      const resp = await invokeGatewayModel({
        endpoint,
        tier: node.tier,
        systemInstruction: plannerSys,
        messages: [
          {
            role: 'user',
            text: `${recentHistoryText ? `最近对话:\n${recentHistoryText}\n\n` : ''}${sharedContext ? `${sharedContext}\n\n` : ''}当前任务：${prompt}`,
          },
        ],
        allowTools: false,
        jsonMode: true,
      });
      recordUsage(endpoint, node.tier, resp.usage);

      let thesis = '';
      try {
        const match = (resp.text || '').match(/\{[\s\S]*\}/);
        const parsed = match ? JSON.parse(match[0]) : {};
        thesis = typeof parsed.thesis === 'string' ? parsed.thesis : '';
        if (Array.isArray(parsed.sections) && parsed.sections.length > 0) {
          outlineSections = parsed.sections.slice(0, 6).map((s: Record<string, unknown>, i: number) => ({
            id: String(s.id || `sec_${i + 1}`),
            title: String(s.title || `第 ${i + 1} 部分`),
            keyPoints: Array.isArray(s.keyPoints) ? s.keyPoints.map(String) : [],
            minWords: Math.max(150, Number(s.minWords) || Math.round(totalBudget.min / 4)),
            maxWords: Math.max(250, Number(s.maxWords) || Math.round(totalBudget.max / 4)),
          }));
        }
      } catch {
        // Fallback outline
      }

      if (outlineSections.length === 0) {
        const perMin = Math.round(totalBudget.min / 3);
        const perMax = Math.round(totalBudget.max / 3);
        outlineSections = [
          { id: 'sec_1', title: '核心背景与问题拆解', keyPoints: ['关键背景', '核心矛盾'], minWords: perMin, maxWords: perMax },
          { id: 'sec_2', title: '核心方案与关键论证', keyPoints: ['方法论与拆解', '典型案例或数据支撑'], minWords: perMin, maxWords: perMax },
          { id: 'sec_3', title: '实施路径与风险应对', keyPoints: ['落地步骤', '风险控制与预期收益'], minWords: perMin, maxWords: perMax },
        ];
      }

      const planMarkdown = [
        `> **DAG 状态机启动 · ${dag.name}**`,
        thesis ? `> 核心主旨：${thesis}` : '',
        `> 总预估字数区间：**${totalBudget.min} ~ ${totalBudget.max} 字** · 共 ${outlineSections.length} 节`,
        '',
        '| 章节 | 核心要点 | 预估字数区间 |',
        '| :--- | :--- | :--- |',
        ...outlineSections.map(
          (s, i) =>
            `| ${i + 1}. ${s.title} | ${s.keyPoints.slice(0, 3).join('；') || '按主旨展开'} | ${s.minWords} ~ ${s.maxWords} 字 |`
        ),
        '',
        '---',
        '',
      ]
        .filter((l) => l !== '')
        .join('\n');

      nodeOutputs.set(node.id, planMarkdown);
      streamTextChunks(`${planMarkdown}\n`, emit);

      emit({
        type: 'step_done',
        traceId,
        detail: `已规划 ${outlineSections.length} 节大纲 · 预算 ${totalBudget.min}~${totalBudget.max} 字`,
        usage: resp.usage,
        durationMs: Date.now() - t0,
      });
      continue;
    }

    if (node.role === 'section_writer' && node.loopOver === 'outline_sections' && outlineSections.length > 0) {
      let cumulativeWords = 0;

      for (let i = 0; i < outlineSections.length; i++) {
        throwIfAborted(signal);
        const sec = outlineSections[i];
        stepIndex++;
        const traceId = `dag_sec_${sec.id}_${Date.now()}`;
        const t0 = Date.now();

        emit({
          type: 'step',
          step: stepIndex,
          maxSteps: estMaxSteps + outlineSections.length,
          traceId,
          phase: 'model',
          modelId: endpoint.modelId,
          runtime: nativeRuntime(endpoint, node.tier),
          status: `正在执行 DAG · ${node.name} [${i + 1}/${outlineSections.length}: ${sec.title}]（${endpoint.modelId}）`,
        });

        const priorSummaries = outlineSections
          .slice(0, i)
          .map((prev) => `- 「${prev.title}」(${prev.actualWords || 0}字): ${(prev.draftText || '').slice(0, 220)}…`)
          .join('\n');

        const sectionSys = `${cognitive.stableHeader ? `${cognitive.stableHeader}\n\n` : ''}${cognitive.dynamicMemoryBlock ? `${cognitive.dynamicMemoryBlock}\n\n` : ''}你是工作流「${dag.name}」的 SectionWriter 节点。
当前执行第 ${i + 1}/${outlineSections.length} 节：「${sec.title}」
本节字数区间要求：**${sec.minWords} ~ ${sec.maxWords} 字**（请严格落在此区间内）。
整体大纲全貌：
${outlineSections.map((o, idx) => `${idx + 1}. ${o.title} (${o.keyPoints.join(' / ')})`).join('\n')}
节点规约：${node.promptTemplate}
${evidence.gathered.length ? EVIDENCE_RULES : ''}要求：只输出这一节的正文（含 \`## ${i + 1}. ${sec.title}\` 标题），不要写“综上所述”结尾，也不要复述前面章节已讲过的内容。`;

        const secResp = await invokeGatewayModel({
          endpoint,
          tier: node.tier,
          writing: writingForCall(prompt, 'dag'),
          systemInstruction: sectionSys,
          messages: [
            {
              role: 'user',
              text: `${sharedContext ? `${sharedContext}\n\n` : ''}${evidence.used ? `${evidence.block()}\n\n` : ''}原始任务：${prompt}\n\n${priorSummaries ? `已完成前序章节摘要（注意避免重复）：\n${priorSummaries}\n\n` : ''}请撰写第 ${i + 1} 节「${sec.title}」，核心要点：${sec.keyPoints.join('；')}。`,
            },
          ],
          allowTools: false,
        });
        recordUsage(endpoint, node.tier, secResp.usage);

        const secText = (secResp.text || `## ${i + 1}. ${sec.title}\n（本节内容为空）`).trim();
        const actualWords = countEffectiveWords(secText);
        sec.actualWords = actualWords;
        sec.draftText = secText;
        cumulativeWords += actualWords;

        emit({
          type: 'step_done',
          traceId,
          detail: `完成「${sec.title}」· 实际 ${actualWords} 字（预算 ${sec.minWords}~${sec.maxWords} 字）`,
          usage: secResp.usage,
          durationMs: Date.now() - t0,
        });

        // Deterministic BudgetTracker recalibration after each section
        if (hasBudgetTrackerNode) {
          const btTraceId = `dag_budget_${sec.id}_${Date.now()}`;
          const remainingCount = outlineSections.length - 1 - i;
          let btDetail = `累计已写 ${cumulativeWords} 字 / 总预算 [${totalBudget.min}, ${totalBudget.max}]`;

          if (remainingCount > 0) {
            const remMinTotal = Math.max(remainingCount * 150, totalBudget.min - cumulativeWords);
            const remMaxTotal = Math.max(remMinTotal + remainingCount * 100, totalBudget.max - cumulativeWords);
            const origRemMin = outlineSections.slice(i + 1).reduce((a, b) => a + b.minWords, 0) || 1;
            const origRemMax = outlineSections.slice(i + 1).reduce((a, b) => a + b.maxWords, 0) || 1;

            for (let j = i + 1; j < outlineSections.length; j++) {
              const targetSec = outlineSections[j];
              const nextMin = Math.max(150, Math.round((targetSec.minWords / origRemMin) * remMinTotal));
              const nextMax = Math.max(nextMin + 80, Math.round((targetSec.maxWords / origRemMax) * remMaxTotal));
              targetSec.minWords = nextMin;
              targetSec.maxWords = nextMax;
            }
            const nextSec = outlineSections[i + 1];
            btDetail += ` · 动态调整下节「${nextSec.title}」预算为 ${nextSec.minWords}~${nextSec.maxWords} 字`;
          } else {
            const statusTag =
              cumulativeWords < totalBudget.min
                ? '略低于下限，交由 Reviewer 适度充实'
                : cumulativeWords > totalBudget.max
                  ? '略超上限，交由 Reviewer 精简去重'
                  : '精准命中目标区间';
            btDetail += ` · ${statusTag}`;
          }

          emit({
            type: 'step',
            step: stepIndex,
            maxSteps: estMaxSteps + outlineSections.length,
            traceId: btTraceId,
            phase: 'model',
            modelId: 'BudgetTracker',
            status: `正在核对字数预算与动态调配 [${i + 1}/${outlineSections.length}]`,
          });
          emit({
            type: 'step_done',
            traceId: btTraceId,
            detail: btDetail,
            durationMs: 2,
          });
        }
      }

      const combinedDraft = outlineSections.map((s) => s.draftText || '').join('\n\n');
      nodeOutputs.set(node.id, combinedDraft);
      continue;
    }

    if (node.role === 'researcher') {
      stepIndex++;
      const traceId = `dag_res_${node.id}_${Date.now()}`;
      const t0 = Date.now();
      emit({
        type: 'step',
        step: stepIndex,
        maxSteps: estMaxSteps,
        traceId,
        phase: 'model',
        modelId: endpoint.modelId,
        runtime: nativeRuntime(endpoint, node.tier),
        status: `正在执行 DAG · ${node.name}（${endpoint.modelId}）`,
      });

      const upstreamText = Array.from(nodeOutputs.values()).join('\n\n');
      const allowedTools = (node.tools || []).filter((t) => !DATA_TOOLS.includes(t));
      const kinds = nodeSources({ tools: node.tools || [], prompt, tables: workbookId ? tables.length : 0, desktop: contextConfig?.desktopWorldIds !== undefined });
      let dataOutput = '';
      if (kinds.length) {
        const from = evidence.docs.length;
        let materials: Materials;
        /** 一条数据都没有的原因 */
        let empty: string[] = [];
        try {
          materials = await gatherMaterials({
            // 规划每次运行都会变，只作背景：放进 prompt 会让“继续写”找不到上次停下时的材料
            kinds, isolated: false, prompt: `${params.prompt}\n取数要求：${node.promptTemplate}`, background: [recentHistoryText, upstreamText].filter(Boolean).join('\n'),
            docs, settings, endpoint: settings.lightweight, toolEndpoint: endpoint, workbookId, workbookName, tables,
            disabledTables: contextConfig?.disabledTables ?? [], schema: buildSchemaPrompt(tables, contextConfig?.tableNotes),
            worldIds: contextConfig?.desktopWorldIds, emit, signal, queryLog: params.queryLog, record: (u, ep, tier) => recordUsage(ep, tier, u),
          });
        } catch (error) {
          throwIfAborted(signal);
          if (!(error instanceof NoMaterialsError)) throw error;
          empty = error.missing.length ? error.missing : [error.message];
          materials = { docs: [], notes: empty, kinds, scope: '', reads: [] };
        }
        // 查询都成功但没有一行结果，同样没有东西可写
        if (materials.docs.length && materials.docs.every((d) => d.data?.trace?.checks.includes(NO_ROWS))) {
          empty = [...materials.notes, ...materials.docs.map((d) => `${d.fileName}：${NO_ROWS}`)];
        }
        // 附件、联网结果、沿用的查询或别的节点取到的数据仍可用来写，不必停下
        if (empty.length && !materials.held && !docs.length && !allowedTools.length && !collectedSources.length && !params.reused?.block && !evidence.gathered.length) {
          emit({ type: 'step_done', traceId, ok: false, detail: '没有取到可用数据', durationMs: Date.now() - t0 });
          stoppedForData = true;
          finalOutputText = `没有取到可用数据，已停下，没有生成报告。\n\n${empty.map((x) => `- ${x}`).join('\n')}\n\n请确认要分析的数据、字段和时间范围，再重新发送。`;
          break;
        }
        if (materials.held) {
          emit({ type: 'step_done', traceId, ok: false, detail: '材料不够，先请用户决定', durationMs: Date.now() - t0 });
          stoppedForData = held = true;
          finalOutputText = heldMessage(materials.held);
          break;
        }
        evidence.add(materials.docs, materials.notes);
        sqlExecutions += materials.docs.filter((d) => d.data?.kind === 'sql').length;
        dataOutput = [`已取得并检查 ${materials.docs.length} 份材料，原文见“材料”：\n${evidence.catalog(from)}`, params.reused?.block].filter(Boolean).join('\n\n');
        emit({ type: 'evidence_manifest', manifest: buildManifest({ docs: evidence.docs, prompt, citing: true }) });
      }
      if (params.reused?.block) knownText.push(params.reused.block);
      if (kinds.length && !allowedTools.length) {
        nodeOutputs.set(node.id, dataOutput);
        emit({ type: 'step_done', traceId, detail: `已取得 ${evidence.gathered.length} 份材料，下游按编号引用`, durationMs: Date.now() - t0 });
        continue;
      }

      const convMessages = [
        {
          role: 'user' as const,
          text: `${sharedContext ? `${sharedContext}\n\n` : ''}${params.reused?.block ? `${params.reused.block}\n\n` : ''}上游规划：\n${upstreamText}\n\n用户请求：${prompt}`,
        },
      ];

      let researcherText = '';
      for (let subTurn = 0; subTurn < 3; subTurn++) {
        const resp = await invokeGatewayModel({
          endpoint,
          tier: node.tier,
          systemInstruction: `${cognitive.stableHeader ? `${cognitive.stableHeader}\n\n` : ''}${cognitive.dynamicMemoryBlock ? `${cognitive.dynamicMemoryBlock}\n\n` : ''}你是工作流「${dag.name}」的 Researcher 节点。${node.promptTemplate}`,
          messages: convMessages,
          allowTools: allowedTools.length > 0,
          enabledTools: allowedTools,
        });
        recordUsage(endpoint, node.tier, resp.usage);

        if (resp.toolCalls.length === 0) {
          researcherText = resp.text || '';
          break;
        }

        convMessages.push({
          role: 'assistant' as const,
          text: resp.text,
          assistantToolCalls: resp.toolCalls,
          geminiRawContent: resp.geminiRawContent,
          // DeepSeek 思考模式要求把推理内容随工具调用一起回传（仅留在本循环内，不外传）
          assistantReasoning: resp.reasoning,
        } as unknown as (typeof convMessages)[0]);

        for (const call of resp.toolCalls) {
          if (call.name === 'web_search') {
            const q = String(call.args.query || prompt);
            // 与对话链路（harness.ts）保持一致：
            //  - knownSources：整个 DAG 内 [n] 编号唯一且一致，否则多次检索的编号都从 1 开始，
            //    研究员/核验员/成稿看到的 [1] 会指向不同来源，引用串号；
            //  - 同时按检索词与用户原话推断 topic / time_range，模型显式参数优先。
            const searchRes = await runSharedTavilyWebSearch(q, settings.lightweight, {
              ...inferSearchOptions(`${q} ${prompt}`, call.args),
              knownSources: collectedSources,
            });
            recordUsage(settings.lightweight, 'lightweight', searchRes.usage);
            knownText.push(searchRes.summary);
            recordQuery(params.queryLog, { kind: 'search', at: Date.now(), query: q, summary: searchRes.summary, sources: searchRes.sources });
            for (const src of searchRes.sources) {
              // 按规范化 URL 去重，与 rankResults 的编号逻辑一致（避免带跟踪参数的同一篇重复入列）
              if (!collectedSources.some((s) => normalizeUrl(s.url) === normalizeUrl(src.url))) collectedSources.push(src);
            }
            if (collectedSources.length > 0) {
              emit({ type: 'sources', items: collectedSources });
            }
            (convMessages as unknown[]).push({
              role: 'tool',
              toolCallId: call.id,
              toolName: 'web_search',
              toolResult: {
                ok: true,
                query: q,
                summary: searchRes.summary,
                sources: searchRes.sources,
                searchMeta: searchRes.meta,
                citationHint: '证据里用 [n] 引用 sources 中对应 index 的来源（编号在整个调研内唯一）；不要引用未列出的链接。',
              },
            });
          }
        }
      }

      knownText.push(researcherText);
      nodeOutputs.set(node.id, [dataOutput, researcherText || '已完成检索取证。'].filter(Boolean).join('\n\n'));
      emit({
        type: 'step_done',
        traceId,
        detail: `已收集证据资料（来源 ${collectedSources.length} 条 · 数据 ${evidence.gathered.length} 份）`,
        durationMs: Date.now() - t0,
      });
      continue;
    }

    if (node.role === 'budget_tracker') {
      stepIndex++;
      const traceId = `dag_bt_${node.id}_${Date.now()}`;
      emit({
        type: 'step',
        step: stepIndex,
        maxSteps: estMaxSteps,
        traceId,
        phase: 'model',
        modelId: 'BudgetTracker',
        status: `正在执行 DAG · ${node.name}`,
      });
      // 前面取过数据时校核数据，否则只统计字数
      if (evidence.used) {
        const problems = checkData(tables, evidence.docs, evidence.notes);
        emit({ type: 'step_done', traceId, detail: problems.length ? `有 ${problems.length} 处需要说明：${problems.join('；')}` : '未发现问题', durationMs: 0 });
        nodeOutputs.set(node.id, problems.length ? `代码校核发现以下问题，成稿须写明对结论的影响，不能补造数据：\n${problems.map((p) => `- ${p}`).join('\n')}` : '代码校核未发现问题。');
        continue;
      }
      const prevCombined = Array.from(nodeOutputs.values()).join('\n\n');
      const wc = countEffectiveWords(prevCombined);
      emit({
        type: 'step_done',
        traceId,
        detail: `已校验中间状态（当前累计 ${wc} 字 · SQL 执行 ${sqlExecutions} 次）`,
        durationMs: 2,
      });
      continue;
    }

    // Verifier, Synthesizer, Reviewer, Artifact Exporter
    stepIndex++;
    const traceId = `dag_node_${node.id}_${Date.now()}`;
    const t0 = Date.now();
    const isFinalNode =
      node === orderedNodes[orderedNodes.length - 1] ||
      node.role === 'reviewer' ||
      node.role === 'synthesizer';

    emit({
      type: 'step',
      step: stepIndex,
      maxSteps: estMaxSteps + outlineSections.length,
      traceId,
      phase: isFinalNode ? 'synth' : 'model',
      modelId: endpoint.modelId,
      runtime: nativeRuntime(endpoint, node.tier),
      status: `正在执行 DAG · ${node.name}（${endpoint.modelId}）`,
    });

    const allPriorText = Array.from(nodeOutputs.entries())
      .map(([k, v]) => `### 节点输出 (${k})\n${v}`)
      .join('\n\n');

    const totalActualDraftWords = outlineSections.reduce((a, b) => a + (b.actualWords || 0), 0);
    const budgetReport =
      outlineSections.length > 0
        ? `\n\n【分节字数统计】总实际字数：${totalActualDraftWords} 字（目标区间：${totalBudget.min}~${totalBudget.max} 字）\n` +
          outlineSections
            .map((s) => `- ${s.title}: ${s.actualWords || 0} 字（区间 ${s.minWords}~${s.maxWords}）`)
            .join('\n')
        : '';

    const nodeTools = isFinalNode ? (node.tools || []).filter((t) => t === 'create_artifact') : [];

    const evidenceBlock = evidence.block();

    const needsTasteGate =
      (node.role === 'reviewer' || node.role === 'verifier' || isFinalNode) &&
      cognitive.tasteGateChecklist;

    const sysPrompt = `${cognitive.stableHeader ? `${cognitive.stableHeader}\n\n` : ''}${cognitive.dynamicMemoryBlock ? `${cognitive.dynamicMemoryBlock}\n\n` : ''}你是工作流「${dag.name}」的「${node.name}」节点。
节点职责：${node.description}
执行规约：${node.promptTemplate}${budgetReport}${needsTasteGate ? `\n\n${cognitive.tasteGateChecklist}` : ''}
${isFinalNode ? '你是终稿输出节点：请直接输出高质量、已去重且严格通过上述「Taste 品味质检闸门」的最终 Markdown 正文' + (evidence.used ? '' : '（并在结尾附带一行简短的「字数与品味核验」标注）') + '。如用户要求生成文件，调用 create_artifact。' : '请输出清晰、尖锐且可执行的中间审校/分析结论供下一节点使用。'}${evidence.gathered.length ? `\n\n${EVIDENCE_RULES}` : ''}`;

    const messagesForNode: Array<{
      role: 'user' | 'assistant' | 'tool';
      text?: string;
      toolCallId?: string;
      toolName?: string;
      toolResult?: unknown;
      assistantToolCalls?: unknown[];
      geminiRawContent?: unknown;
      assistantReasoning?: unknown;
    }> = [
      {
        role: 'user',
        text: `${sharedContext ? `${sharedContext}\n\n` : ''}${evidenceBlock ? `${evidenceBlock}\n\n` : ''}用户需求：${prompt}\n\n前面各节点执行成果：\n${allPriorText}`,
      },
    ];

    const resp = await invokeGatewayModel({
      endpoint,
      tier: node.tier,
      writing: isFinalNode ? writingForCall(prompt, node.role === 'reviewer' ? 'review' : 'dag') : undefined,
      systemInstruction: sysPrompt,
      messages: messagesForNode as never,
      signal,
      allowTools: nodeTools.length > 0,
      enabledTools: nodeTools,
    });
    recordUsage(endpoint, node.tier, resp.usage);

    let nodeText = resp.text || '';
    if (resp.toolCalls.length > 0) {
      for (const call of resp.toolCalls) {
        if (call.name === 'create_artifact') {
          const formatRaw = String(call.args.format || 'markdown').toLowerCase();
          const format = (
            ['markdown', 'html', 'svg', 'docx', 'pptx'].includes(formatRaw) ? formatRaw : 'markdown'
          ) as 'markdown' | 'html' | 'svg' | 'docx' | 'pptx';
          if (evidence.gathered.length) {
            // 引用标注不含引号，可以直接在序列化后的参数里替换。只有 Markdown 和 Word 正文能附来源列表，其余格式去掉标注
            const raw = JSON.stringify({ ...call.args, content: typeof call.args.content === 'string' ? call.args.content : allPriorText });
            delivered.push(raw);
            const listed = format === 'markdown' || format === 'docx';
            call.args = JSON.parse(listed ? evidence.number(raw, collectedSources.length > 0) : evidence.unmarked(raw));
            if (listed) call.args.content += evidence.references(collectedSources.length > 0);
          }
          const svgs = await traceStage('artifact.arguments', () => {
            if (call.argsError) throw new Error(call.argsError);
            return parseInlineSvgsArg(call.args.svgs);
          }, { format });
          const artifact = await traceStage('artifact.create', () => createArtifactFile({
            format,
            factSource: { prompt, docs: evidence.docs, external: !!collectedSources.length },
            title: String(call.args.title || dag.name),
            fileName: typeof call.args.fileName === 'string' ? call.args.fileName : undefined,
            content: typeof call.args.content === 'string' ? call.args.content : allPriorText,
            svgs,
            diagram: call.args.diagram,
            sectionsJson: typeof call.args.sectionsJson === 'string' ? call.args.sectionsJson : undefined,
            slidesJson: pptxToolInput(call.args),
          }), { format });
          emit({ type: 'artifact', artifact });
          emittedArtifact = true;
          if (!nodeText.trim()) {
            nodeText = `已完成统稿校对并生成可下载产物 **${artifact.fileName}**，请点击上方卡片预览或下载。`;
          }
        }
      }
    }

    nodeOutputs.set(node.id, nodeText);
    if (isFinalNode) {
      finalOutputText = nodeText;
    }

    const finalWordCount = countEffectiveWords(nodeText);
    emit({
      type: 'step_done',
      traceId,
      detail: isFinalNode
        ? `终稿完成 · 有效字数 ${finalWordCount} 字${emittedArtifact ? ' · 已生成下载文件' : ''}`
        : `完成 ${node.name} 审校`,
      usage: resp.usage,
      durationMs: Date.now() - t0,
    });
  }

  if (!finalOutputText.trim()) {
    finalOutputText = outlineSections.map((s) => s.draftText || '').join('\n\n') || 'DAG 工作流执行已完成。';
  }

  if (evidence.used && !stoppedForData) {
    const web = collectedSources.length > 0;
    // 先回查原文里的数字，再换编号；说明和来源列表放在最后
    const tail = await evidence.review([finalOutputText, ...delivered].join('\n'), knownText.join('\n'), signal);
    finalOutputText = evidence.number(finalOutputText, web) + tail + evidence.references(web);
    emit({ type: 'evidence_manifest', manifest: buildManifest({ docs: evidence.docs, prompt, citing: true, cited: evidence.cited }) });
  }

  // 同 harness：正文里指向不存在产物的下载链接在流出前改写成“文件并未生成”
  streamTextChunks(scrubDeadArtifactLinks(finalOutputText, (id) => getStoredArtifact(id) !== null).text, emit);

  if (held) emit({ type: 'suggestions', items: [CONTINUE] });
  else if (!stoppedForData) emit({
    type: 'suggestions',
    items: [
      `将上面生成的成果导出为可下载的 Word (.docx) 或 Markdown (.md) 文件`,
      `调整「${dag.name}」的节点字数预算或审核策略后重新生成一版`,
    ],
  });

  emit({
    type: 'done',
    totalSteps: stepIndex,
    sqlExecutions,
    escalated: lastTier === 'escalation',
    activeProvider: lastEndpoint.provider,
    activeModel: lastEndpoint.modelId,
    usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
    usageBreakdown: Array.from(breakdownMap.values()),
  });
}
