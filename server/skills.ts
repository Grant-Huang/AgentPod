import fs from 'fs';
import path from 'path';
import {
  DEFAULT_GATEWAY_SETTINGS,
  type IntentKind,
  type ModelEndpointConfig,
  type SkillDefinition,
  type SkillTemplate,
  type SkillTestResult,
  type SkillToolId,
  type ToolDefinition,
} from '../src/shared/types.ts';
import { invokeGatewayModel, runGroundedWebSearch } from './gateway.ts';

const CUSTOM_SKILLS_FILE = path.resolve(process.cwd(), '.sheetflow_custom_skills.json');

const BUILT_IN_SKILLS: SkillDefinition[] = [
  {
    id: 'excel-sql-analytics',
    name: 'Excel 多表 SQL 与联动图表分析',
    description:
      '将多工作表 Excel 自动转 SQLite 关系表，执行只读 SQL 查询后自主编排单图或多样化 Bento 联动分析看板。',
    workflow: 'excel_sql_analysis',
    triggers: ['excel', 'xlsx', 'sql', '表格', '工作簿', '图表', '指标', '占比', '同比', '排名', '关联'],
    instructions: [
      '1. 先调用 run_sql 对已建库的 SQLite 表执行 SELECT/WITH 核数，绝不凭空编造数字。',
      '2. 根据数据语义自主选择最丰富恰当的图表类型（支持 10 种专业可视化）：',
      '   - horizontal_bar：横向排名对比（部门/产品/人员 Top N）',
      '   - bar：分组柱状对比（同量纲多系列对比）',
      '   - stacked_bar：堆叠柱状图（各部门/各月内部构成层级堆叠，如 0次/1-5次/6-20次/21次以上人数分布）',
      '   - combo：柱折双轴组合图（当总量与均值/比率/增长率量纲差异大时使用，第1个系列画柱子、第2个系列画折线，绝不把小指标压扁）',
      '   - line / area：时间趋势走势与面积累积',
      '   - pie：结构占比（<= 7 项）',
      '   - scatter：双数值指标象限相关性分布',
      '   - radar：多维能力画像对比（3-6 个维度对比多个对象）',
      '   - funnel：阶段转化漏斗（如 注册 -> 激活 -> 留存 -> 高频转化）',
      '3. 布局与组合原则：',
      '   - 简单单维问题：直接输出**单个最恰当的 ```chart 代码块**即可，不强行套大看板。',
      '   - 复杂多维问题：使用 ```composite 组合看板（可按需搭配 metric_grid + 多样化 chart + 明细 table + 总结 insight），严格对齐 12 列网格：',
      '     * 并排双图使用 "layout": "half"（6+6）或 "wide"+"narrow"（7+5）；单图全宽用 "layout": "full"。',
      '     * 经营分析结论（kind: "insight"）必须设为 "layout": "full" 跨整行显示，避免出现半行留白，结论内可用 **加粗** 突出要点。',
      '     * 仅当多视图共享核心维度适合下钻时，才开启 "linked": true 与 "linkField"。',
      '4. X 轴分类名称精简（如超过 8 字可简写），避免冗长截断。',
    ].join('\n'),
    tools: ['run_sql', 'emit_report_ui'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'doc-context-reader',
    name: '多格式文档深度解析与交叉问答',
    description:
      '读取已上传的 TXT、Markdown、Word (.docx) 与 PowerPoint (.pptx) 文本上下文，进行结构化提炼、对比与问答。',
    workflow: 'document_qa',
    triggers: ['文档', 'docx', 'pptx', 'txt', 'md', 'ppt', 'word', '合同', '纪要', '材料', '提取'],
    instructions: [
      '1. 严格依据上下文中注入的已解析文档内容作答，明确指出出处文件名或幻灯片/章节段落。',
      '2. 如用户需要把文档内容重排为报告、思维导图或新文件，可联动 mermaid 或 create_artifact 工具导出。',
    ].join('\n'),
    tools: ['create_artifact'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'news-web-search',
    name: '实时新闻搜索与来源溯源',
    description:
      '调用实时联网检索工具查询最新新闻、行业动态与公开事实，并在回答中附带可点击参考来源。',
    workflow: 'news_search',
    triggers: ['新闻', '最新', '今天', '近期', '搜索', '联网', '动态', '热搜', '行业资讯', 'news'],
    instructions: [
      '1. 当用户询问近期新闻、实时事实、最新产品/政策动态或明确要求联网搜索时，必须先调用 web_search 工具。',
      '2. 综合检索结果提炼核心时间线、关键数据与影响，禁止编造未检索到的新闻链接或事实。',
    ].join('\n'),
    tools: ['web_search'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'artifact-md-html',
    name: 'Markdown 与交互式 HTML 生成器',
    description:
      '创建结构化 Markdown 文档（支持预览与 .md 下载）或自包含单文件交互式 HTML 应用（支持沙箱实时预览与 .html 下载）。',
    workflow: 'artifact_creation',
    triggers: ['markdown', 'md文档', '生成md', 'html', '网页', '单页', '计算器', '页面', '导出md'],
    instructions: [
      '1. 当用户要求创建/生成 Markdown 文档或 HTML 页面时，必须调用 create_artifact 工具（format 为 "markdown" 或 "html"）。',
      '2. 创建 HTML 时输出完整自包含的现代 HTML5（内联 Tailwind CDN 或精简样式 + 原生 JS 交互），确保打开即用且视觉克制清晰。',
      '3. 调用完 create_artifact 后，简明说明文件亮点并提醒用户可在卡片中直接预览与下载。',
    ].join('\n'),
    tools: ['create_artifact'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'artifact-office-docs',
    name: 'Word (DOCX) 与 PowerPoint (PPTX) 自动排版工坊',
    description:
      '根据需求或已有数据/文档上下文生成可下载的真实 Word (.docx) 报告或 PowerPoint (.pptx) 幻灯片。',
    workflow: 'artifact_creation',
    triggers: ['ppt', 'pptx', '幻灯片', '演示文稿', 'word', 'docx', '汇报材料', '方案书'],
    instructions: [
      '1. 当用户要求生成 PPT/PPTX 或 Word/DOCX 文件时，必须调用 create_artifact 工具（format 为 "pptx" 或 "docx"）。',
      '2. 生成 PPTX 时提供结构化的 slidesJson（每页含 title、subtitle、bullets、notes 等），确保每页要点精炼（3-5 条）、逻辑递进。',
      '3. 生成 DOCX 时提供结构化的 sectionsJson（含 heading、paragraphs、bullets、table），保证公文/商业报告结构严谨。',
    ].join('\n'),
    tools: ['create_artifact', 'run_sql', 'web_search'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'session-summarizer',
    name: '历史会话梳理与纪要总结',
    description:
      '回顾当前多轮对话历史、已上传文档与查询结论，提炼结构化纪要、关键决策与待办行动项，可选导出文档。',
    workflow: 'session_summary',
    triggers: ['总结', '纪要', '回顾', '历史会话', '梳理', '复盘', '行动项', 'summary'],
    instructions: [
      '1. 全面梳理历史消息中的核心问题、已验证数据结论、文档要点与生成产物。',
      '2. 输出包含「核心结论」「关键数据与事实」「待办行动建议」三段式总结；如用户要求保存/下载，可同步调用 create_artifact 生成 Markdown 或 DOCX。',
    ].join('\n'),
    tools: ['create_artifact'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
];

export const SKILL_MARKETPLACE_TEMPLATES: SkillTemplate[] = [
  {
    id: 'weekly-status-reporter',
    name: '周报与复盘自动生成',
    description: '将碎片化工作记录、文档要点或数据变化整理为「本周进展 / 风险阻塞 / 下周计划」标准周报，并支持导出 MD/DOCX。',
    workflow: 'custom_skill',
    category: '办公效率',
    triggers: ['周报', '工作总结', '进展汇报', '下周计划'],
    instructions:
      '按「1. 本周核心交付」「2. 量化指标与成果」「3. 风险与需协调事项」「4. 下周优先级计划」四段组织内容；若用户需要文件，自动调用 create_artifact 导出 Markdown 或 DOCX。',
    tools: ['create_artifact'],
  },
  {
    id: 'competitor-research-brief',
    name: '竞品调研与行业简报',
    description: '联网搜索竞品最新动态并结合用户文档，生成结构化对比矩阵、SWOT 洞察与可下载调研 PPTX/MD。',
    workflow: 'custom_skill',
    category: '市场研究',
    triggers: ['竞品', '调研', '行业分析', '对标', '市场格局'],
    instructions:
      '优先调用 web_search 检索目标产品与竞品近期动作，梳理出「定位对比表 + 核心差异 + 机会建议」；必要时使用 Markdown 表格或 create_artifact 输出报告。',
    tools: ['web_search', 'create_artifact'],
  },
  {
    id: 'meeting-notes-to-deck',
    name: '会议纪要一键转汇报 PPT',
    description: '从上传的会议纪要或历史会话中提炼议题、决议与分工，自动排版为高管可读的 PPTX 演示文稿。',
    workflow: 'custom_skill',
    category: '演示排版',
    triggers: ['会议转ppt', '纪要转ppt', '汇报幻灯片', '转成ppt'],
    instructions:
      '提取关键结论、时间节点、责任人与待办事项，拆分为 5-8 页逻辑清晰的 slidesJson 并调用 create_artifact(format="pptx") 生成可下载文件。',
    tools: ['create_artifact'],
  },
  {
    id: 'contract-risk-reviewer',
    name: '文档条款梳理与风险检查',
    description: '针对上传的 Word/Markdown 方案或合同文本，逐条核查权责边界、违约条款、交付里程碑并输出排查清单。',
    workflow: 'custom_skill',
    category: '文档审查',
    triggers: ['条款', '风险排查', '审查', '合规检查', '审阅文档'],
    instructions:
      '逐段阅读上下文中的文档原文，按「高风险 / 中关注 / 建议补充」分级列出具体条款引用、潜在影响与修改建议，禁止脱离原文臆测。',
    tools: ['create_artifact'],
  },
];

const BUILT_IN_TOOLS: Omit<ToolDefinition, 'enabled'>[] = [
  {
    id: 'run_sql',
    name: 'SQLite 只读查询沙箱',
    category: '数据与图表',
    description: '针对已载入的 Excel 多表 SQLite 内存库执行安全只读 SELECT/WITH 聚合与跨表关联查询。',
    parametersSummary: 'sql: string, purpose: string',
    builtIn: true,
    testPromptHint: '请载入电商示例数据后，使用 run_sql 查询各品类的订单总额与毛利排名。',
  },
  {
    id: 'emit_report_ui',
    name: 'A2UI 内嵌图表与组合面板',
    category: '数据与图表',
    description: '声明式下发单图（柱状/横向条形/堆叠柱状/柱折双轴/折线/面积/饼图/散点/雷达/漏斗）或 12 列联动 Bento 组合看板。',
    parametersSummary: 'components: A2UIComponent[], suggestions: string[]',
    builtIn: true,
    testPromptHint: '用 A2UI 图表展示一份近 6 个月营收与用户增长趋势分析图。',
  },
  {
    id: 'web_search',
    name: '实时联网搜索与来源溯源',
    category: '网络检索',
    description: '调用实时搜索引擎检索新闻资讯、技术动态与公开事实，返回摘要及可验证链接。',
    parametersSummary: 'query: string, purpose?: string',
    builtIn: true,
    testPromptHint: '请使用 web_search 搜索今日 AI Agent 与大模型领域的最新新闻并附上来源链接。',
  },
  {
    id: 'create_artifact',
    name: '多格式文档与网页工坊',
    category: '产物生成',
    description: '生成真实可预览、可下载的 Markdown (.md)、自包含交互 HTML (.html)、Word (.docx) 与 PowerPoint (.pptx)。',
    parametersSummary: 'format: markdown|html|docx|pptx, title, content/sectionsJson/slidesJson',
    builtIn: true,
    testPromptHint: '使用 create_artifact 生成一份结构清晰的 Markdown 格式项目上线检查清单。',
  },
  {
    id: 'install_skill',
    name: '自主创建与注册技能',
    category: '技能工程',
    description: '在会话中由模型自主设计触发词、工具集合与指令规约，并持久化注册到技能中心。',
    parametersSummary: 'name, description, triggers[], instructions, tools[]',
    builtIn: true,
    testPromptHint: '帮我创建并测试一个「API 接口文档评审」技能，并给出一条示例评审输出。',
  },
  {
    id: 'import_skills_sh',
    name: 'skills.sh 开源技能导入器',
    category: '技能工程',
    description: '根据 skills.sh 的技能名称、Slug 或 URL 抓取技能说明并自动编译注册为本地可用 Skill。',
    parametersSummary: 'queryOrUrl: string, purpose?: string',
    builtIn: true,
    testPromptHint: '请从 skills.sh 导入技能 "frontend-design"（或 https://skills.sh/anthropics/skills/frontend-design），完成后简要测试其能力。',
  },
  {
    id: 'update_skill',
    name: '已有技能微调与重构',
    category: '技能工程',
    description: '在对话或界面中动态调整现有技能的触发关键词、执行步骤与关联工具（内置技能自动保留可恢复副本）。',
    parametersSummary: 'skillId, name?, description?, triggers?, instructions?, tools?',
    builtIn: true,
    testPromptHint: '查看我当前已安装的技能，并帮我优化其中一个技能的触发词与输出结构指令。',
  },
];

const toolToggleState = new Map<SkillToolId, boolean>();

export function listAllTools(): ToolDefinition[] {
  return BUILT_IN_TOOLS.map((t) => ({
    ...t,
    enabled: toolToggleState.get(t.id) ?? true,
  }));
}

export function getEnabledToolIds(): Set<SkillToolId> {
  return new Set(listAllTools().filter((t) => t.enabled).map((t) => t.id));
}

export function toggleToolEnabled(toolId: SkillToolId, enabled: boolean): ToolDefinition | null {
  const meta = BUILT_IN_TOOLS.find((t) => t.id === toolId);
  if (!meta) return null;
  toolToggleState.set(toolId, enabled);
  return { ...meta, enabled };
}

const VALID_TOOLS: SkillToolId[] = [
  'run_sql',
  'emit_report_ui',
  'web_search',
  'create_artifact',
  'install_skill',
  'import_skills_sh',
  'update_skill',
];

let customSkillsCache: SkillDefinition[] | null = null;

function loadCustomSkills(): SkillDefinition[] {
  if (customSkillsCache) return customSkillsCache;
  try {
    if (fs.existsSync(CUSTOM_SKILLS_FILE)) {
      const raw = fs.readFileSync(CUSTOM_SKILLS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        customSkillsCache = parsed.filter(
          (s): s is SkillDefinition => Boolean(s && typeof s === 'object' && s.id && s.name)
        );
        return customSkillsCache;
      }
    }
  } catch {
    // Ignore corrupt local file
  }
  customSkillsCache = [];
  return customSkillsCache;
}

function saveCustomSkills(list: SkillDefinition[]) {
  customSkillsCache = list;
  try {
    fs.writeFileSync(CUSTOM_SKILLS_FILE, JSON.stringify(list, null, 2), 'utf8');
  } catch {
    // Best-effort persistence
  }
}

const builtInToggleState = new Map<string, boolean>();

export function listAllSkills(): SkillDefinition[] {
  const customs = loadCustomSkills();
  const customById = new Map(customs.map((c) => [c.id, c]));

  const builtIns = BUILT_IN_SKILLS.map((s) => {
    const override = customById.get(s.id);
    if (override) {
      return {
        ...override,
        builtIn: true,
        overriddenBuiltIn: true,
      };
    }
    return {
      ...s,
      enabled: builtInToggleState.get(s.id) ?? s.enabled,
    };
  });

  const builtInIds = new Set(BUILT_IN_SKILLS.map((b) => b.id));
  const pureCustoms = customs.filter((c) => !builtInIds.has(c.id));
  return [...builtIns, ...pureCustoms];
}

export function getEnabledSkills(): SkillDefinition[] {
  return listAllSkills().filter((s) => s.enabled);
}

export function installCustomSkill(input: {
  id?: string;
  name: string;
  description: string;
  workflow?: IntentKind;
  triggers?: string[];
  instructions: string;
  tools?: SkillToolId[];
  sourceLabel?: string;
}): SkillDefinition {
  const customs = loadCustomSkills();
  const safeIdBase =
    (input.id || input.name)
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `skill-${Date.now()}`;

  const existingIdx = customs.findIndex((s) => s.id === safeIdBase || s.name === input.name);
  const validTools: SkillToolId[] = (input.tools || ['create_artifact']).filter((t): t is SkillToolId =>
    VALID_TOOLS.includes(t)
  );

  const skill: SkillDefinition = {
    id: existingIdx >= 0 ? customs[existingIdx].id : safeIdBase,
    name: input.name.trim(),
    description: input.description.trim(),
    workflow: input.workflow || 'custom_skill',
    triggers: (input.triggers || []).map((t) => t.trim()).filter(Boolean),
    instructions: input.instructions.trim(),
    tools: validTools.length > 0 ? validTools : ['create_artifact'],
    builtIn: false,
    enabled: true,
    sourceLabel: input.sourceLabel || '自主安装',
    installedAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    customs[existingIdx] = skill;
  } else {
    customs.push(skill);
  }
  saveCustomSkills(customs);
  return skill;
}

export function updateExistingSkill(
  skillIdOrName: string,
  patch: {
    name?: string;
    description?: string;
    triggers?: string[];
    instructions?: string;
    tools?: SkillToolId[];
    enabled?: boolean;
  }
): SkillDefinition | null {
  const all = listAllSkills();
  const target = all.find(
    (s) => s.id === skillIdOrName || s.name.toLowerCase() === skillIdOrName.trim().toLowerCase()
  );
  if (!target) return null;

  const validTools = patch.tools
    ? patch.tools.filter((t): t is SkillToolId => VALID_TOOLS.includes(t))
    : target.tools;

  const updated: SkillDefinition = {
    ...target,
    name: patch.name !== undefined && patch.name.trim() ? patch.name.trim() : target.name,
    description:
      patch.description !== undefined && patch.description.trim()
        ? patch.description.trim()
        : target.description,
    triggers: patch.triggers
      ? patch.triggers.map((t) => t.trim()).filter(Boolean)
      : target.triggers,
    instructions:
      patch.instructions !== undefined && patch.instructions.trim()
        ? patch.instructions.trim()
        : target.instructions,
    tools: validTools.length > 0 ? validTools : target.tools,
    enabled: patch.enabled !== undefined ? patch.enabled : target.enabled,
    sourceLabel: target.builtIn ? '基于内置微调' : target.sourceLabel || '自定义调整',
    installedAt: new Date().toISOString(),
  };

  const customs = loadCustomSkills();
  const idx = customs.findIndex((c) => c.id === target.id);
  const storedEntry: SkillDefinition = {
    ...updated,
    builtIn: false,
    overriddenBuiltIn: target.builtIn ? true : undefined,
  };

  if (idx >= 0) {
    customs[idx] = storedEntry;
  } else {
    customs.push(storedEntry);
  }
  saveCustomSkills(customs);

  return target.builtIn
    ? { ...storedEntry, builtIn: true, overriddenBuiltIn: true }
    : storedEntry;
}

export function toggleSkillEnabled(skillId: string, enabled: boolean): SkillDefinition | null {
  const customs = loadCustomSkills();
  const customTarget = customs.find((s) => s.id === skillId);
  if (customTarget) {
    customTarget.enabled = enabled;
    saveCustomSkills(customs);
    const isBuiltIn = BUILT_IN_SKILLS.some((b) => b.id === skillId);
    return isBuiltIn ? { ...customTarget, builtIn: true, overriddenBuiltIn: true } : customTarget;
  }
  const builtIn = BUILT_IN_SKILLS.find((s) => s.id === skillId);
  if (builtIn) {
    builtInToggleState.set(skillId, enabled);
    return { ...builtIn, enabled };
  }
  return null;
}

export function deleteCustomSkill(skillId: string): boolean {
  const customs = loadCustomSkills();
  const next = customs.filter((s) => s.id !== skillId);
  if (next.length === customs.length) return false;
  saveCustomSkills(next);
  return true;
}

const ALLOWED_SKILL_HOSTS = new Set([
  'skills.sh',
  'www.skills.sh',
  'github.com',
  'raw.githubusercontent.com',
]);

function isSafeSkillUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的技能链接格式，请输入合法的 https://skills.sh/... URL 或技能名称。');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('仅允许通过 HTTPS 协议从 skills.sh 或 GitHub 导入技能。');
  }
  if (!ALLOWED_SKILL_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('安全校验限制：仅允许从 skills.sh 或 github.com 域名导入技能。');
  }
  return parsed;
}

function htmlToPlainText(html: string): string {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const metaDescMatch = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["']/i
  );
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const headerParts = [
    titleMatch?.[1] ? `Title: ${titleMatch[1].trim()}` : '',
    metaDescMatch?.[1] ? `Description: ${metaDescMatch[1].trim()}` : '',
  ].filter(Boolean);

  return [...headerParts, stripped].join('\n').slice(0, 12_000);
}

async function fetchAllowlistedSkillContent(url: URL): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'text/markdown, text/plain, text/html',
        'User-Agent': 'SheetFlow-SkillImporter/1.0',
      },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const raw = await res.text();
    if (!raw.trim()) return null;
    if (contentType.includes('html') || raw.trimStart().startsWith('<')) {
      return htmlToPlainText(raw);
    }
    return raw.slice(0, 12_000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function compileSkillWithLLM(params: {
  sourceText: string;
  sourceLabel?: string;
  endpoint?: ModelEndpointConfig;
}): Promise<SkillDefinition> {
  const endpoint = params.endpoint || DEFAULT_GATEWAY_SETTINGS.lightweight;
  const compilerPrompt = `你是 Agent Skill 结构化编译器。将用户描述或外部 SKILL.md / skills.sh 资料编译为本地可直接路由执行的 JSON Skill 定义：
输出严格 JSON 对象：
{
  "name": "简短中文技能名称（不超过16字）",
  "description": "1-2句清晰中文能力说明",
  "triggers": ["关键词1", "关键词2", "关键词3", "关键词4"],
  "instructions": "分步骤（1. 2. 3.）清晰的中文执行规约与输出格式要求",
  "tools": ["web_search" | "create_artifact" | "run_sql" | "emit_report_ui" 中实际需要的工具]
}`;

  const compiled = await invokeGatewayModel({
    endpoint,
    tier: 'lightweight',
    systemInstruction: compilerPrompt,
    messages: [{ role: 'user', text: params.sourceText }],
    allowTools: false,
    jsonMode: true,
  });

  const match = (compiled.text || '').match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('模型未能解析出有效 Skill JSON 结构，请提供更清晰的名称或描述。');
  }
  const parsed = JSON.parse(match[0]) as {
    name?: string;
    description?: string;
    triggers?: unknown;
    instructions?: string;
    tools?: unknown;
  };

  return installCustomSkill({
    name: String(parsed.name || '自主编排技能'),
    description: String(parsed.description || params.sourceText.slice(0, 80)),
    triggers: Array.isArray(parsed.triggers) ? parsed.triggers.map(String) : [],
    instructions: String(parsed.instructions || params.sourceText),
    tools: Array.isArray(parsed.tools)
      ? (parsed.tools.map(String) as SkillToolId[])
      : ['create_artifact'],
    sourceLabel: params.sourceLabel || '智能编译安装',
  });
}

export async function importSkillFromSkillsSh(params: {
  queryOrUrl: string;
  endpoint?: ModelEndpointConfig;
}): Promise<{ skill: SkillDefinition; originNote: string }> {
  const trimmed = params.queryOrUrl.trim();
  if (!trimmed) {
    throw new Error('请输入 skills.sh 技能名称、Slug 或完整链接。');
  }

  let fetchedText = '';
  let originNote = '';

  if (/^https?:\/\//i.test(trimmed)) {
    const safeUrl = isSafeSkillUrl(trimmed);
    const body = await fetchAllowlistedSkillContent(safeUrl);
    if (body) {
      fetchedText = body;
      originNote = `已从 ${safeUrl.toString()} 直接抓取解析`;
    }
  } else {
    // Support skills.sh slug like "anthropics/skills/frontend-design" or bare skill name like "frontend-design"
    const cleanSlug = trimmed.replace(/^skills\.sh\//i, '').replace(/^\/+/, '');
    if (cleanSlug.includes('/')) {
      const candidateUrl = isSafeSkillUrl(`https://skills.sh/${cleanSlug}`);
      const body = await fetchAllowlistedSkillContent(candidateUrl);
      if (body && body.length > 120) {
        fetchedText = body;
        originNote = `已从 ${candidateUrl.toString()} 抓取页面内容`;
      }
    }
  }

  // Fallback or enrich via grounded search if direct fetch did not yield rich skill spec
  if (fetchedText.length < 180) {
    try {
      const searchRes = await runGroundedWebSearch(
        `site:skills.sh ${trimmed} OR "${trimmed}" SKILL.md agent skill`
      );
      if (searchRes.summary) {
        fetchedText = `${fetchedText ? fetchedText + '\n\n' : ''}联网检索 skills.sh 相关说明:\n${searchRes.summary}\n参考链接:\n${searchRes.sources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}`;
        originNote = originNote || '已通过联网检索 skills.sh 目录补全规范';
      }
    } catch {
      // Proceed with best-effort synthesis from name/slug if offline or missing search key
      originNote = originNote || `已基于技能标识「${trimmed}」进行本地语义编译`;
    }
  }

  const compileInput = fetchedText
    ? `目标技能来源: ${trimmed}\n\n提取到的资料:\n${fetchedText}`
    : `请根据开源 Agent Skill 常见标准能力，为 skills.sh 技能「${trimmed}」编写一套高质量、可落地的执行指令、触发关键词与工具配置。`;

  const skill = await compileSkillWithLLM({
    sourceText: compileInput,
    sourceLabel: `skills.sh 导入`,
    endpoint: params.endpoint,
  });

  return {
    skill,
    originNote: originNote || `已从 skills.sh 编译导入「${skill.name}」`,
  };
}

export async function createAndTestSkillWithLLM(params: {
  goalPrompt: string;
  testPrompt?: string;
  endpoint?: ModelEndpointConfig;
}): Promise<SkillTestResult> {
  const t0 = Date.now();
  const endpoint = params.endpoint || DEFAULT_GATEWAY_SETTINGS.escalation;

  const skill = await compileSkillWithLLM({
    sourceText: params.goalPrompt.trim(),
    sourceLabel: '大模型共创并已测试',
    endpoint,
  });

  const resolvedTestPrompt =
    params.testPrompt && params.testPrompt.trim()
      ? params.testPrompt.trim()
      : `请作为测试输入，模拟真实业务场景演示一次「${skill.name}」技能的标准输出效果。`;

  const testResp = await invokeGatewayModel({
    endpoint,
    tier: 'escalation',
    systemInstruction: `你正在执行一个新创建技能的沙箱验收测试。
技能名称: ${skill.name}
技能描述: ${skill.description}
执行指令:
${skill.instructions}

请严格按照上述指令处理用户的测试输入，并在结尾附带一段简短的「测试自检结论」（说明指令清晰度与格式覆盖情况）。`,
    messages: [{ role: 'user', text: resolvedTestPrompt }],
    allowTools: false,
  });

  return {
    skill,
    testPrompt: resolvedTestPrompt,
    testOutput: testResp.text || '模型已完成测试响应，但返回内容为空。',
    durationMs: Date.now() - t0,
  };
}
