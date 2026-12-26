import path from 'path';
import { isPlainObject, readJsonFile, writeJsonFile } from './jsonFile.ts';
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
import { invokeGatewayModel, isTavilyConfigured, runTavilyWebSearch } from './gateway.ts';
import {
  dedupeTriggers,
  findConflictMatch,
  getWorkspaceGovernancePrefs,
} from './governance.ts';
import { buildMinutesSkillInstructions } from './meeting/template.ts';
import { MERMAID_SYNTAX_RULES } from './mermaidRules.ts';
import { CONCEPT_FIGURE_RULES } from './svgRules.ts';
import { SOURCE_FIDELITY_RULES } from './exec/sourceFidelity.ts';

const CUSTOM_SKILLS_FILE = path.resolve(process.cwd(), '.sheetflow_custom_skills.json');
const CUSTOM_TOOLS_FILE = path.resolve(process.cwd(), '.agentpod_custom_tools.json');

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
      '2. 根据数据语义自主选择恰当的图表类型（支持 26 种专业可视化）：',
      '   - horizontal_bar：横向排名对比（部门/产品/人员 Top N）',
      '   - bar：分组柱状对比（同量纲多系列对比）',
      '   - stacked_bar：堆叠柱状图（各部门/各月内部构成层级堆叠，如 0次/1-5次/6-20次/21次以上人数分布）',
      '   - combo：柱折双轴组合图（不同量纲优先分图，确需叠加时标清单位与双轴，第1个系列画柱子、第2个系列画折线，绝不把小指标压扁）',
      '   - line / area：时间趋势走势与面积累积',
      '   - pie：结构占比（<= 7 项；超过 7 项或带父级分组优先用 treemap）',
      '   - scatter：双数值指标象限相关性分布',
      '   - radar：多维能力画像对比（3-6 个维度对比多个对象）',
      '   - funnel：阶段转化漏斗（如 注册 -> 激活 -> 留存 -> 高频转化）',
      '   - pareto：80/20 帕累托排列图（停机原因/不良缺陷降序柱 + 累计百分比线 + 80% 警戒线）',
      '   - waterfall：瀑布拆解图（如 OEE 理论负荷 -> 计划停机 -> 故障/速度损失 -> 净有效产出）',
      '   - spc_control：SPC 控制图（过程样本点 + CL/UCL/LCL 虚线 + 自动标红超限点与连续 7 点偏移；可传 thresholds: { target, ucl, lcl }）',
      '   - heatmap：二维热力矩阵（班次/时段 × 机台/产线，支持 xKey+labelKey 长表或宽表多列）',
      '   - gauge：目标仪表盘/子弹图（单行半圆仪表盘、多行目标线子弹对比；可传 thresholds: { target, min, max, unit }）',
      '   - yamazumi：山积图 / 产线平衡图（工位作业要素堆叠 + Takt 节拍线 + 线平衡率 LOB 与瓶颈工位；可传 thresholds: { target, unit }）',
      '   - histogram：过程能力直方图（支持原始观测值 Sturges 自动分箱与已分箱频数表，规格限请传 thresholds: { lsl, usl, target } 计算 Cp/Cpk）',
      '   - dumbbell：改善前后对比哑铃图（如 SMED 换模改善前后，series[0] 改善前 vs series[1] 改善后或 thresholds.target）',
      '   - boxplot：节拍/交期波动箱线图（支持 min/q1/median/q3/max 预聚合或按 xKey 分组的原始明细样本）',
      '   - quadrant：精益四象限诊断散点图（双数值维度 + 十字均值或 thresholds.xTarget/yTarget 分隔线并统计四象限点数）',
      '   - gantt：排程/设备状态甘特图（xKey=任务或机台，labelKey=产线或状态，series=[start, end或duration]，支持数值或 HH:mm/ISO 日期时间字符串）',
      '   - treemap：层级矩形树图（xKey=叶节点，可选 labelKey=父级分组，series[0]=占比面积值；适合多SKU库存/停机成本/缺陷层级占比）',
      '   - tornado：敏感性/正反偏差龙卷风图（围绕基准线 thresholds.target 按波动幅度降序左右展开，series=[低位或负向, 高位或正向]）',
      '   - vsm：精益价值流图（xKey=工艺顺序工序名，series=[va, nva, 可选wip]，自动计算总 LT、总 VA 与流程周期效率 PCE%）',
      '   - andon：产线/机台安灯状态墙（xKey=机台/线体，labelKey=状态文本，series=[主指标, 可选副指标]，可传 thresholds.target 自动判定绿/黄/红状态）',
      '   - sankey：物料/良率/能耗流向桑基图（xKey=源节点 source，labelKey=目标节点 target，series[0]=流量权重 value）',
      '3. 5 类制造运营分析预设（通过 preset 字段或直接作为 chartType 传入，统一口径与元数据）：',
      '   - energy_flow（基于 sankey）：能源流向分析，自动核对总输入/已分配/未平衡量及占比（缺失电表或未标注损耗原因时只记「未平衡量」）。',
      '   - production_attainment（基于 combo）：生产计划与实际达成追踪（series=[plan, actual]），cumActual 仅汇总至最近有效观测时桶（传 meta.asOf / meta.timezone）。',
      '   - resource_load（基于 stacked_bar）：设备/班组工时负荷与同轴可用产能线（series=[加工负荷..., capacity] 或传 meta.capacityKey），自动算利用率%与超载量。',
      '   - state_timeline（基于 gantt）：单设备单轨运行/故障/计划停机/未知状态时间轴，自动按窗口裁剪（meta.windowStart/windowEnd）与截断封口（meta.asOf）。',
      '   - correlation_matrix（基于 heatmap）：原始多变量指标表自动计算两两 Pearson 相关系数 r∈[-1,+1] 与有效样本数 n，不可用时明确标注。',
      '   - 口径原则：缺失/未采集值传 null（严禁填 0）；尽量补全 meta: { source, unit, asOf, coverage } 供报告溯源展示。',
      '4. 布局与组合原则：',
      '   - 单值查询用文字答清指标、数值、单位和范围。明确要求图表和明细时按要求交付。需要单图时输出**单个最恰当的 ```chart 代码块**即可，不强行套大看板。',
      '   - 复杂多维问题：使用 ```composite 组合看板（可按需搭配 metric_grid + 多样化 chart + 明细 table + 总结 insight），严格对齐 12 列网格：',
      '     * 并排双图使用 "layout": "half"（6+6）或 "wide"+"narrow"（7+5）；单图全宽用 "layout": "full"。',
      '     * 经营分析结论（kind: "insight"）必须设为 "layout": "full" 跨整行显示，避免出现半行留白，结论内可用 **加粗** 突出要点。',
      '     * 仅当多视图共享核心维度适合下钻时，才开启 "linked": true 与 "linkField"。',
      '5. X 轴分类名称精简（如超过 8 字可简写），避免冗长截断。',
    ].join('\n'),
    tools: ['run_sql', 'emit_report_ui'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'meeting-minutes',
    name: '长调研会议纪要（多视角）',
    description:
      '把长调研会/访谈转写整理成结构化调研纪要：事实带原文引文核对、客户兴奋点与痛点、As-Is 流程卡点、合作切入点、待确认问题与四要素行动项；支持售前/产品与交付/架构两种视角。',
    workflow: 'document_qa',
    triggers: ['调研纪要', '会议纪要', '访谈纪要', '调研会', '会议记录', '会议转写', '转写稿'],
    instructions: buildMinutesSkillInstructions(),
    tools: [],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'doc-context-reader',
    name: '多格式文档深度解析与交叉问答',
    description:
      '对 TXT、Markdown、Word (.docx)、PDF 与 JSON（另支持 PowerPoint、CSV、HTML）进行多文档精读、交叉比对（含文档与 Excel 核验）、结构化可视化提炼与溯源问答；按格式用页码、标题或 JSONPath 精确定位出处，不支持扫描件 OCR。',
    workflow: 'document_qa',
    triggers: ['文档', 'docx', 'pptx', 'pdf', 'json', 'txt', 'md', 'markdown', 'ppt', 'word', '合同', '纪要', '材料', '提取', '比对', '交叉'],
    instructions: [
      '1. 严格依据上下文注入的文档内容作答，每个核心结论标注出处：`（《文件名》+定位）`，定位写法见第 2 条。若文档标题行写着「按相关性提取 x/y 段」或正文出现「已截断」，说明你只看到了一部分：结论必须限定在已注入范围并说明缺失部分，严禁臆测补全；需要更多内容时请用户缩小问题或指明章节/页码。',
      '2. 按格式读取与引用（定位只能用文本里真实存在的，不得编造页码、行号或章节号）：',
      '   - PDF：文本按「### 第 N 页」分块，引用 `第N页`。只有文本层、没有 OCR；表格会被压成文字行，列与单元格的对应关系可能错位，涉及表格数值时回到原句核对并说明不确定；页眉页脚的重复行忽略。',
      '   - DOCX：标题以「## 标题」出现（不保留层级），没有页码，引用 `〈标题〉`，不要写页码；表格会按单元格拆成独立段落，行列关系可能丢失，引用表格数字时说明这一点。',
      '   - Markdown：按 `#` 标题引用 `〈标题〉`；表格与代码块按原样理解，不要改写。',
      '   - TXT：没有章节与页码，引用时摘录原文短句（不超过 30 字）作定位，不要写行号。',
      '   - JSON：已按两空格缩进格式化。先用一两句交代结构（顶层键、数组长度、关键字段），引用用 JSONPath（如 `$.orders[2].amount`）；区分字段缺失、null、0 与空字符串。计数、求和、占比这类统计，只有整份 JSON 已完整注入时才给确定数字，片段模式下必须写明「仅基于已注入部分」。',
      '   - PPTX 按「第 N 页」引用，演讲备注以 [演讲备注] 标明；CSV、HTML 按纯文本处理，用表头列名或标题定位。',
      '3. 交叉比对：多份文档、或文档与 Excel 数据互相核验时，输出 Markdown 对比矩阵，列出各方原值与出处，并标 `[一致]`、`[差异]`、`[待补充]`；比较数值前先统一单位与口径（如元/万元、含税/不含税），原文口径不明就标 `[待补充]`，不要替它选一个。不同格式的出处写法不同（页码、标题、JSONPath），照实写。',
      '4. 合同/方案/纪要类文本按「核心结论摘要 -> 关键条款与责任主体 -> 风险等级(高/中/低) -> P0/P1 行动清单（含 `- [ ]` 勾选框）」组织。',
      '5. 丰富化表现形式（按内容特征自主组合，只对文档里真实出现的数字作图）：',
      '   - 流程、组织架构、知识脉络类问题：内嵌 ```mermaid 流程图或思维导图。' + MERMAID_SYNTAX_RULES,
      '   - 文档内提取出定量指标、预算拆分、阶段占比或时间线里程碑时：直接内嵌 ```kpi、```chart（如 bar/pie/funnel/line）或 ```insight 代码块（或调用 emit_report_ui）把枯燥数字变成清晰图表，重要综合结论使用全宽 insight。',
      '6. 若用户明确希望归档、分享或沉淀这份精读/对比报告，可同步调用 create_artifact 导出高质量 .md 或 .docx。',
      SOURCE_FIDELITY_RULES,
    ].join('\n'),
    tools: ['create_artifact', 'emit_report_ui'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'news-web-search',
    name: '实时新闻搜索与来源溯源',
    description:
      '调用 Tavily 实时联网检索最新新闻、行业动态与公开事实：自动识别新闻/财经主题与时间窗口，来源去重编号，回答用 [n] 逐条引用并标注发布日期，冲突说法并列呈现。',
    workflow: 'news_search',
    triggers: ['新闻', '最新', '今天', '近期', '搜索', '联网', '动态', '热搜', '行业资讯', 'news'],
    instructions: [
      '1. 当用户询问近期新闻、实时事实、最新产品/政策动态或明确要求联网搜索时，必须先调用 web_search，不得凭记忆回答时效性问题。',
      '2. 写具体的检索词（主体 + 事件 + 时间词），不要直接照抄整句提问；用户要求“今天/本周/近一个月”时设置 time_range（day/week/month），新闻类用 topic=news，财经用 topic=finance。需要权威来源时用 include_domains 限定官网或主流媒体。',
      '3. 首次结果过少、过旧或只有单一来源时，换一个检索词（如换成英文、换同义词、拆开多个子问题）再搜一次；重要结论至少用两个独立来源交叉验证。最多检索 3 次，不要无限重试。',
      '4. 回答结构：先给一句结论，再按时间线列要点；每条要点末尾用 [n] 引用工具返回的来源编号，并写明发布日期（来源未给日期时写“日期未提供”，不要猜）。',
      '5. 来源说法冲突时并列写出各自说法和编号；只有单一来源的重要结论要注明“仅单一来源”；检索结果早于用户要求的时间范围时要明确说明。',
      '6. 禁止编造未检索到的新闻、数据或链接；不得引用工具未返回的 URL；信息不足时直说“检索结果不足以确认”，并给出下一步可以怎么查。',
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
      '生成内容充实、结构立体的专业 Markdown 文档（含目录、表格、清单，必要时配 Mermaid 流程/架构图），或自包含交互式单文件 HTML5 应用（含实时控件、动态图表与数据导出）。',
    workflow: 'artifact_creation',
    triggers: ['markdown', 'md文档', '生成md', 'html', '网页', '单页', '计算器', '页面', '导出md', '看板', '工具页'],
    instructions: [
      '1. 必须调用 create_artifact 工具（format 为 "markdown" 或 "html"），严禁只把大段源码直接贴在对话文本里。',
      '2. 生成 Markdown (.md) 文档的充实度规范：',
      '   - 采用专业排版骨架：文档标题与元信息栏（日期/版本/适用范围）-> `> 核心摘要` 引用块 -> 递进式 `##` / `###` 章节 -> 至少 1 张结构化 Markdown 对比/参数表 -> 内容涉及流程或架构时再内嵌 ```mermaid 流程图或架构图（不适合画图就不画，不要硬凑） -> 可执行 `- [ ]` 行动检查清单。',
      '   - 内容必须结合上下文事实或具体工程/业务示例展开，禁止只写空洞提纲。',
      '   - 内嵌 Mermaid 图时：' + MERMAID_SYNTAX_RULES,
      '   - 阶段路线图、逐项检查、循环、分层架构可内嵌 ```diagram 代码块（内容是第 3 条所说 diagram 的 JSON，含 type，自动排版），四象限、三方关系等用 ```svg 代码块（完整 <svg viewBox="0 0 宽 高">）；本平台预览会显示成图，其他 Markdown 阅读器可能只显示源码。',
      '3. 生成交互式 HTML (.html) 应用的高品质规范：',
      '   - 输出完整自包含单文件 HTML5（零外部失效依赖，内置精细现代 CSS 变量与响应式栅格布局 + `@media print` 打印适配），视觉遵循克制、高辨识度浅色/编辑级工作台风格，禁止卡通 Emoji。',
      '   - 必须提供真实可用、立即可点的交互功能：按主题配备参数滑块/实时输入框/多维筛选器/标签页切换或可排序明细表，驱动关键 KPI 数值与动态 SVG/Canvas 图表实时联动重绘。',
      '   - 提供实用的「一键复制结果」或「导出 CSV / JSON」辅助按钮；严禁出现 `TODO`、`示例占位` 或无效死按钮。',
      '   - 讲稿、文章、报告、说明页这类以阅读为主的页面：动笔前先挑出 2–5 个最值得画的核心关系，各配一张概念图，放在对应段落旁边并加一句图注；计算器、看板这类工具页不强求。',
      '   - 页面里需要静态的信息图、流程图、示意图时，不要在 content 里手写 <svg>：在对应位置写占位符 `<!--svg:图的id-->`，并把每张图放进 svgs 参数（最多 12 张，id 以字母开头）：diagram 支持的五种图型写 {id, diagram}，其他图写 {id, content}，content 是完整的 <svg viewBox="0 0 宽 高">…</svg>。服务端会逐张校验并内联，id 自动加前缀；每个占位符只能出现一次；出错时会指出是哪一张图。需要被页面脚本操作的交互图表仍可在 content 里直接写。手写 SVG 时画布宽取 960–1200，正文字号不小于 16；文字自行拆成多行 <tspan>；只用基本图形、path、text、渐变和 marker，不用 <style>、<image>、<foreignObject>、<filter>。',
      '   - ' + CONCEPT_FIGURE_RULES,
      '4. 基于上传文档生成时：若文档标题行写着「按相关性提取 x/y 段」，说明你只看到了部分正文。章节结构以「文档大纲」为准；只展开标注〔已载入〕或〔部分载入〕的章节，〔正文未载入〕的章节只保留标题并如实写明「正文未载入」，严禁编造其中的数据、结论或引文。',
      '5. 调用 create_artifact 完成后，正文中仅用 3-4 条精炼要点概括结构亮点与交互功能，并提示在上方产物卡片直接预览或下载。',
      SOURCE_FIDELITY_RULES,
    ].join('\n'),
    tools: ['create_artifact'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'artifact-svg-design',
    name: '信息图与流程图设计（SVG）',
    description:
      '设计信息图、流程图、示意图、架构图、泳道图、海报、图标，输出可预览、可下载、可导出 PNG 的 SVG 矢量图。服务端会校验并重建 SVG，只保留安全的基本图形与文字。',
    workflow: 'artifact_creation',
    triggers: ['svg', '信息图', '流程图', '示意图', '架构图', '海报', '图标', 'logo', '插图', '矢量图', '泳道图', '拓扑图'],
    instructions: [
      '1. 必须调用 create_artifact（format 为 "svg"，title 写图名；图的内容放 diagram 或 content，二选一）。先看内容是不是阶段推进（timeline）、对象对比（compare）、依次检查（checks）、循环（cycle）、分流或分层（relation）：是就必须填 diagram 并写明 type，用户说的是信息图、流程图或路线图也一样，不要手写坐标；都不是（四象限、海报、图标等）才在 content 放一份完整的 <svg …>…</svg>。严禁把源码贴在对话里。主题和要点已给出时直接画，细节自行合理补全；只有连主题都不清楚时，才问一个最关键的问题。',
      '2. 画布：根元素必须写 viewBox。流程图常用 1200×800（横向）或 800×1100（纵向），信息图常用 800×1200（竖版）或 1200×675（横版）。四周留白不少于 4%。不要写 width / height。',
      '3. 文字：SVG 不会自动换行，必须自己拆成多行（每行一个带 x 的 <tspan>）。中文每个字约占一个字号的宽度，英文和数字约 0.55 倍；框里的文字宽度必须小于框宽减两侧内边距；框宽也要贴合文字：取同一列（或同类）里最长一行的宽度加两侧内边距各 16–24，同一列的框等宽，不要在右侧留大片空白，画布随内容收窄。字号：标题 28–36，正文 16–20，注释不小于 12。字体写系统字体栈：font-family="PingFang SC, Microsoft YaHei, Noto Sans CJK SC, sans-serif"。居中的文字用 text-anchor="middle" 并把 x 放在框中心。',
      '4. 手写流程图（只在 diagram 表达不了时，例如需要判断菱形或泳道）：开始 / 结束用圆角胶囊，步骤用圆角矩形，判断用菱形（<polygon>）；节点按等间距网格排列，连线横平竖直、尽量不交叉，分支在线上标「是 / 否」；泳道用整行浅色背景矩形加左侧标题。箭头在 <defs> 里定义：<marker id="arrow" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 Z" fill="#475569"/></marker>，连线写 marker-end="url(#arrow)"。',
      '   ' + CONCEPT_FIGURE_RULES,
      '5. 手写的信息图：一个主标题加一句副标题；3–6 个信息块，每块一个大号数字或关键词配一句简短说明；块与块对齐到同一网格，留白均匀。图标只能用基本图形和 <path> 组合，不能引用外部图片。',
      '6. 配色：主色不超过 2 个，加中性灰；分区多的概念图可用到 4 个色相，每个色相固定代表一类含义，用浅底加同色描边；浅色底（#ffffff 或 #f8fafc），正文 #0f172a / #475569，主色 #2563eb，强调色 #f59e0b；文字与底色对比要清晰。不要卡通 Emoji。',
      '7. 数字只能用用户给的或已查到的，不得编造。需要按数据画柱状、折线、饼图等统计图时，改用 emit_report_ui 的图表组件，不要手画统计图；SVG 只负责示意和版式（标明「示意」的趋势曲线可以画）。',
      '8. 只能使用：<svg> <g> <defs> <title> <desc> <rect> <circle> <ellipse> <line> <polyline> <polygon> <path> <text> <tspan> <linearGradient> <radialGradient> <stop> <clipPath> <marker> <use>（<use> 只能指向同一张图里的 #id）。样式直接写成元素属性（fill、stroke、font-size…），不要用 <style>。禁止 <script>、<image>、<foreignObject>、<filter>、<a>、动画和任何外部地址。',
      '9. 工具返回错误时，按列出的问题逐条修改后重新调用，不要整体重写；返回 warnings 时，修正后用相同标题再生成一次。最多修正 2 次，仍有警告就如实告诉用户哪里可能还要调整。',
      '10. 生成完成后，正文只用 2–3 句说明版式思路和用户可以让你改的地方（文字、颜色、层级、布局）；提示在上方产物卡片里预览、导出 PNG 或下载 SVG。用户要修改时，在上一版基础上调整后重新生成。',
      '11. 用户要的是嵌在 Markdown 文档里、可继续编辑文字的流程图时，改用文档技能里的文本绘图方式，不要用本技能。',
      '12. 用户要的是一整个网页（图文并茂的说明页、报告页）时，format 用 "html"：正文写在 content 里，每张图写成占位符 `<!--svg:图的id-->`，图本身按本技能的规范画好放进 svgs 参数；不要手写内联 <svg>。',
    ].join('\n'),
    tools: ['create_artifact', 'emit_report_ui'],
    builtIn: true,
    enabled: true,
    sourceLabel: '系统内置',
    installedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'artifact-office-docs',
    name: 'Editorial Deck 编辑风 PPTX 与 Word 排版',
    description:
      '生成原生可编辑的咨询汇报和品牌商业计划书 PPTX，支持多区块排版、品牌封面封底及备注。也可生成 Word 报告。',
    workflow: 'artifact_creation',
    triggers: ['ppt', 'pptx', '幻灯片', '演示文稿', '编辑风', '咨询风', 'brand-deck', 'word', 'docx', '汇报材料', '方案书'],
    instructions: [
      '1. 当用户要求生成 PPT/PPTX 或 Word/DOCX 文件时，必须调用 create_artifact 工具（format 为 "pptx" 或 "docx"）。',
      '2. PPTX 调用 {format:"pptx",title,deck:{theme,slides}}，deck 直接用对象，避免手写 JSON 字符串。需要图像参数等高级字段时可用 slidesJson。content 只用于明确的 Markdown 大纲。先检查页数、布局及必填字段。整份统一主题。classic 默认，另有 epichust、navy、violet、carbon、teal。',
      '3. 每页用标题写出一个判断，highlight 数组只标 1–2 个关键词。用 subtitle 补充口径或证据。正文保留观点与事实，每页只选一个主布局。转场、阅读提示和解释放入 notes。缺资料时标注缺口，勿编造数据、来源或图像。',
      '4. 观点用 viewpoint 的 statement、tags 和 bullets。数据栏、编号网格、流程、公式、文字对比、时间线和大数字通过 data_columns、number_grid、flow、formula、compare、timeline、stats 及 items 表达。items 支持 label、value、detail、tag、group。',
      '5. 左右图对照用 compare_visual 和两个 visuals。主视觉、双图、三联图分别用 image_hero、image_two_up、image_triptych。visuals 可提供 label、detail、steps 或现成的 imageData（PNG 数据 URI）。若已有配套 PNG，可同时传入静态 svg 原文。缺图时用 detail 写明要求，或用 placeholder="picture" 留可替换图片位。分组卡片用 group_cards（最多三组，每组最多两卡）；转变栏用 transform_columns，value 写成「A → B」。',
      '6. 用户要求 Brand Deck、密集商业风或品牌 BP 时，规划结论与证据的层次，用 brand_cover 开场、brand_composite 编排多区正文、brand_closing 收束。仅在用户指定 EpicHust 品牌时传 brand:"epichust"，复用部署方配置的 Logo 和首尾标语；footer 填用户指定的页脚。封面用 eyebrow、title、subtitle、tags、statement，封底 items 最多三项（label、detail、tag）。',
      '7. brand_composite 用 eyebrow、title、subtitle、quote（底部结论）与 zoneRows: [{weight,zones:[{kind,weight,title,detail,tone,columns,items}]}]。1–5 行，每行 1–3 区。cards 的 items 用 label、value、detail、tag；flow 每个节点用独立的 label，可带 value、detail；stats 用 label 和带单位的数字 value；banner 用 title 和 detail，无 items；logo_wall 按组用 label、detail 或已提供的 PNG。若会话标出原 PDF 已提取的指标或 Logo，渲染器会在同页自动放入，zoneRows 只编排其余原稿内容。出稿失败按工具错误修正后重试。',
      '8. 表格用 table 和 { headers, rows }。常规编辑风仅在已有确切引言或来源时填 quote。生成后在产物卡片交付 PPTX。',
      '9. DOCX 继续使用 sectionsJson（含 heading、paragraphs、bullets、table）。',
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
      '提取关键结论、时间节点、责任人与待办事项。使用 Editorial Deck 的 { theme, slides } 规划 5–8 页，按需选 viewpoint、timeline、table，解释放入 notes，并调用 create_artifact(format="pptx")。',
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
    name: 'Tavily 实时联网搜索与轻量摘要',
    category: '网络检索',
    description: '调用 Tavily Search API 实时检索新闻资讯、技术动态与公开事实：自动识别新闻/财经主题与时间窗口、来源去重与相关度排序，并由系统配置的轻量模型撰写带来源编号 [n]、发布日期与冲突提示的摘要。',
    parametersSummary: 'query: string, topic?: news|finance|general, time_range?: day|week|month|year, include_domains?: string[], exclude_domains?: string[], purpose?: string',
    builtIn: true,
    testPromptHint: '请使用 web_search 搜索今日 AI Agent 与大模型领域的最新新闻并附上来源链接。',
  },
  {
    id: 'create_artifact',
    name: '多格式文档与网页工坊',
    category: '产物生成',
    description: '生成真实可预览、可下载的 Markdown (.md)、自包含交互 HTML (.html)、校验后的矢量图 SVG (.svg)、Word (.docx) 与 PowerPoint (.pptx)。',
    parametersSummary: 'format: markdown|html|svg|docx|pptx, title, content/sectionsJson/slidesJson；svg 可用 diagram（时间线、对照、逐项检查、循环、关系图，自动排版）；html 可带 svgs（占位符 <!--svg:id--> 对应的图，SVG 源码或 diagram）',
    builtIn: true,
    testPromptHint: '使用 create_artifact 生成一份结构清晰的 Markdown 格式项目上线检查清单。',
  },
  {
    id: 'world_list',
    name: '外部系统（世界）列表',
    category: '外部系统',
    description: '列出 AgentPod 已连接的外部系统及其接入程度（只读）。需先在 .agentpod_worlds.json 配置世界清单，未配置时模型看不到这组工具。',
    parametersSummary: '（无参数）',
    builtIn: true,
    testPromptHint: '请使用 world_list 列出当前已连接的外部系统。',
  },
  {
    id: 'world_describe',
    name: '外部系统能力卡片',
    category: '外部系统',
    description: '读取某个已连接外部系统的能力卡片：业务域、来源系统、有哪些操作及其状态（未接入也会列出）、字段含义、标识符和范围限制（只读）。用它判断有什么数据、字段代表什么、缺什么。',
    parametersSummary: 'world_id: string, capability?: string, operation_id?: string',
    builtIn: true,
    testPromptHint: '请先用 world_list 找到世界，再用 world_describe 查看它提供哪些数据和字段含义。',
  },
  {
    id: 'world_observe',
    name: '外部系统状态快照',
    category: '外部系统',
    description: '读取某个已连接外部系统里对象（如工单）的当前状态，只读；返回的 cursor 可交给 world_poll 续读事件。',
    parametersSummary: 'world_id: string, object_type: string, object_id?: string, limit?: number',
    builtIn: true,
    testPromptHint: '请先用 world_list 找到世界，再用 world_observe 读取其中的工单列表。',
  },
  {
    id: 'world_poll',
    name: '外部系统事件续读',
    category: '外部系统',
    description: '按游标读取外部系统在该游标之后发生的事件，只读；事件按 id 去重，返回 next_cursor 供下次使用。',
    parametersSummary: 'world_id: string, cursor: string, limit?: number',
    builtIn: true,
    testPromptHint: '请用 world_observe 取得游标，再用 world_poll 读取之后发生的事件。',
  },
  {
    id: 'world_query',
    name: '外部系统命名查询',
    category: '外部系统',
    description: '调用外部系统能力卡片里声明的命名查询（如按工单号找工单、读迟交证据），只读；参数以 JSON 字符串传入，引用型参数只能取自上一步查询的返回。结果带观测时间（as_of）和来源。',
    parametersSummary: 'world_id: string, operation: string, arguments_json?: string',
    builtIn: true,
    testPromptHint: '请先用 world_describe 看有哪些查询操作，再用 world_query 按工单号查一个工单，并说明数据的观测时间。',
  },
  {
    id: 'record_gap',
    name: '记录外部系统数据缺口',
    category: '外部系统',
    description: '分析时发现外部系统没有（供给缺口）或这次读不到（可用性缺口）所需数据时，记到本机缺口账本，之后整理交给运维团队。只写本机，不改动任何外部系统；必须在本轮真的查过之后才能记录（证据由系统核对）。对照实验里不执行。',
    parametersSummary: 'kind: supply|availability, world_id?: string, need: string, question: string, closest_operation_id?: string',
    builtIn: true,
    testPromptHint: '请先用 world_list / world_describe 确认某类数据是否存在；确实没有时用 record_gap 记录缺口。',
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
  {
    id: 'create_dag',
    name: '创建多阶段 DAG 工作流状态机',
    category: '工作流编排',
    description:
      '在会话中自主设计包含 Planner、SectionWriter、BudgetTracker、Reviewer 等节点的可执行 DAG 状态机，并持久化复用（自动遵循防重策略）。',
    parametersSummary: 'name, description, triggers[], defaultWordBudget?, nodes[] | goalDescription',
    builtIn: true,
    testPromptHint: '帮我创建一个「先规划大纲与2000字区间、再分节生成、统计字数并由强模型统稿去重」的 DAG 状态机并运行一次。',
  },
  {
    id: 'update_dag',
    name: '调整与更新已有 DAG 工作流',
    category: '工作流编排',
    description:
      '在对话或设置中修改现有 DAG 的节点提示词、模型层级（lightweight/escalation）、字数预算或触发关键词，内置 DAG 自动保留可恢复默认状态。',
    parametersSummary: 'dagId, name?, description?, triggers?, defaultWordBudget?, nodes?',
    builtIn: true,
    testPromptHint: '查看当前已有 DAG，并调整长文分步写作状态机的默认字数预算为 2200~3000 字。',
  },
  {
    id: 'save_memory',
    name: '沉淀长期结构化记忆',
    category: '认知与记忆',
    description:
      '将对话中确认的业务口径、长期事实或输出偏好写入结构化 L2 记忆库，自动执行防重合并与冲突标记（disputed）。',
    parametersSummary: 'key, content, category?, scope?',
    builtIn: true,
    testPromptHint: '请记住这条口径：我们公司的财年从每年 4 月 1 日开始计算，所有季度分析请按财年Q1-Q4划分。',
  },
  {
    id: 'propose_soul_update',
    name: '发起 Soul 宪章变更提案',
    category: '认知与记忆',
    description:
      '当需要调整 Agent 核心协作原则或硬性边界时，生成待人工审批的提案（绝不静默篡改 Soul）。',
    parametersSummary: 'title, rationale, addPrinciple?, addBoundary?, identity?',
    builtIn: true,
    testPromptHint: '请发起一条 Soul 提案：以后每次输出技术方案时，必须附带「回滚与止损预案」小节。',
  },
];

interface ToolOverrideRecord {
  id: SkillToolId;
  name?: string;
  description?: string;
  parametersSummary?: string;
  testPromptHint?: string;
  enabled?: boolean;
}

let toolOverridesCache: Record<string, ToolOverrideRecord> | null = null;

/** 读取工具开关与文案覆盖。文件损坏时抛错；只缓存成功的结果，修好文件后无需重启。 */
function loadToolOverrides(): Record<string, ToolOverrideRecord> {
  toolOverridesCache ??= readJsonFile(
    CUSTOM_TOOLS_FILE,
    '工具设置',
    (raw): raw is Record<string, ToolOverrideRecord> => isPlainObject(raw) && Object.values(raw).every(isPlainObject),
  ) ?? {};
  return toolOverridesCache;
}

function saveToolOverrides(map: Record<string, ToolOverrideRecord>) {
  writeJsonFile(CUSTOM_TOOLS_FILE, '工具设置', map);
  toolOverridesCache = map; // 落盘成功才更新内存
}

/** 文件损坏时每次读取都会失败，同一个问题只提示一次 */
const warnedFiles = new Set<string>();
function warnOnce(file: string, e: unknown, effect: string): void {
  if (warnedFiles.has(file)) return;
  warnedFiles.add(file);
  console.warn(`[skills] ${e instanceof Error ? e.message : '状态文件读取失败'}；${effect}`);
}

export function listAllTools(): ToolDefinition[] {
  let overrides: Record<string, ToolOverrideRecord> = {};
  // 损坏时无从得知管理员关过哪些工具，全部按关闭处理，不能悄悄重新放开
  let enabledByDefault = true;
  try {
    overrides = loadToolOverrides();
  } catch (e) {
    enabledByDefault = false;
    warnOnce(CUSTOM_TOOLS_FILE, e, '修复前所有工具按关闭处理');
  }
  return BUILT_IN_TOOLS.map((t) => {
    const ov = overrides[t.id];
    const hasCustomText = Boolean(
      ov && (ov.name || ov.description || ov.parametersSummary || ov.testPromptHint)
    );
    return {
      ...t,
      name: ov?.name?.trim() || t.name,
      description: ov?.description?.trim() || t.description,
      parametersSummary: ov?.parametersSummary?.trim() || t.parametersSummary,
      testPromptHint: ov?.testPromptHint?.trim() || t.testPromptHint,
      enabled: ov?.enabled ?? enabledByDefault,
      overriddenBuiltIn: hasCustomText || undefined,
    };
  });
}

export function getEnabledToolIds(): Set<SkillToolId> {
  return new Set(listAllTools().filter((t) => t.enabled).map((t) => t.id));
}

export function toggleToolEnabled(toolId: SkillToolId, enabled: boolean): ToolDefinition | null {
  const meta = BUILT_IN_TOOLS.find((t) => t.id === toolId);
  if (!meta) return null;
  const overrides = structuredClone(loadToolOverrides());
  overrides[toolId] = {
    ...(overrides[toolId] || { id: toolId }),
    enabled,
  };
  saveToolOverrides(overrides);
  return listAllTools().find((t) => t.id === toolId) || null;
}

export function updateExistingTool(
  toolId: SkillToolId,
  patch: {
    name?: string;
    description?: string;
    parametersSummary?: string;
    testPromptHint?: string;
    enabled?: boolean;
  }
): ToolDefinition | null {
  const meta = BUILT_IN_TOOLS.find((t) => t.id === toolId);
  if (!meta) return null;
  const overrides = structuredClone(loadToolOverrides());
  const prev = overrides[toolId] || { id: toolId };
  overrides[toolId] = {
    id: toolId,
    name: patch.name !== undefined ? patch.name.trim() || meta.name : prev.name,
    description:
      patch.description !== undefined ? patch.description.trim() || meta.description : prev.description,
    parametersSummary:
      patch.parametersSummary !== undefined
        ? patch.parametersSummary.trim() || meta.parametersSummary
        : prev.parametersSummary,
    testPromptHint:
      patch.testPromptHint !== undefined
        ? patch.testPromptHint.trim() || meta.testPromptHint
        : prev.testPromptHint,
    enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled,
  };
  saveToolOverrides(overrides);
  return listAllTools().find((t) => t.id === toolId) || null;
}

export function resetToolOverride(toolId: SkillToolId): ToolDefinition | null {
  const meta = BUILT_IN_TOOLS.find((t) => t.id === toolId);
  if (!meta) return null;
  const overrides = structuredClone(loadToolOverrides());
  if (overrides[toolId]) {
    delete overrides[toolId];
    saveToolOverrides(overrides);
  }
  return listAllTools().find((t) => t.id === toolId) || null;
}

const VALID_TOOLS: SkillToolId[] = [
  'run_sql',
  'emit_report_ui',
  'web_search',
  'create_artifact',
  'install_skill',
  'import_skills_sh',
  'update_skill',
  'create_dag',
  'update_dag',
  'save_memory',
  'propose_soul_update',
  'world_list',
  'world_describe',
  'world_observe',
  'world_poll',
  'world_query',
  'record_gap',
];

let customSkillsCache: SkillDefinition[] | null = null;

function readCustomSkills(): SkillDefinition[] {
  customSkillsCache ??= (readJsonFile(CUSTOM_SKILLS_FILE, '自定义技能', (raw): raw is unknown[] => Array.isArray(raw)) ?? []).filter(
    (s): s is SkillDefinition => isPlainObject(s) && Boolean(s.id && s.name),
  );
  return customSkillsCache;
}

/** 只用于读取：文件损坏时先只用内置技能，不影响对话 */
function loadCustomSkills(): readonly SkillDefinition[] {
  try {
    return readCustomSkills();
  } catch (e) {
    warnOnce(CUSTOM_SKILLS_FILE, e, '修复前只使用内置技能');
    return [];
  }
}

/** 用于修改：返回副本（保存失败时内存不变）；文件损坏时抛错，不会覆盖原件 */
function editCustomSkills(): SkillDefinition[] {
  return structuredClone(readCustomSkills());
}

function saveCustomSkills(list: SkillDefinition[]) {
  writeJsonFile(CUSTOM_SKILLS_FILE, '自定义技能', list);
  customSkillsCache = list;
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
  const customs = editCustomSkills();
  const allSkills = listAllSkills();
  const policy = getWorkspaceGovernancePrefs().conflictPolicy;

  const safeIdBase =
    (input.id || input.name)
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `skill-${Date.now()}`;

  const cleanTriggers = dedupeTriggers(input.triggers || []);
  const validTools: SkillToolId[] = (input.tools || ['create_artifact']).filter((t): t is SkillToolId =>
    VALID_TOOLS.includes(t)
  );

  const conflict = findConflictMatch(
    { id: safeIdBase, name: input.name.trim(), triggers: cleanTriggers },
    allSkills
  );

  if (conflict && policy === 'block') {
    const reasonText =
      conflict.reason === 'same_id'
        ? 'ID 相同'
        : conflict.reason === 'same_name'
          ? '名称高度相似/相同'
          : `触发词高度重叠 (${conflict.overlapTriggers.join(', ')})`;
    throw new Error(
      `防重策略（冲突拦截）已阻止重复注册：新技能与现有技能「${conflict.item.name}」(id: ${conflict.item.id}) 存在${reasonText}。请调用 update_skill 更新已有技能，或在设置中切换为「覆盖替换」。`
    );
  }

  let finalId = safeIdBase;
  let finalName = input.name.trim();
  let finalTriggers = cleanTriggers;
  let isOverriddenBuiltIn = false;

  if (conflict && policy === 'replace') {
    finalId = conflict.item.id;
    finalTriggers = dedupeTriggers([...conflict.item.triggers, ...cleanTriggers]);
    isOverriddenBuiltIn = BUILT_IN_SKILLS.some((b) => b.id === finalId);
  } else if (conflict && policy === 'create_copy') {
    const existingIds = new Set(allSkills.map((s) => s.id.toLowerCase()));
    let suffix = 2;
    while (existingIds.has(`${safeIdBase}-${suffix}`.toLowerCase())) {
      suffix++;
    }
    finalId = `${safeIdBase}-${suffix}`;
    finalName = `${finalName} (${suffix})`;
  }

  const skillEntry: SkillDefinition = {
    id: finalId,
    name: finalName,
    description: input.description.trim(),
    workflow: isOverriddenBuiltIn ? conflict!.item.workflow : input.workflow || 'custom_skill',
    triggers: finalTriggers,
    instructions: input.instructions.trim(),
    tools: validTools.length > 0 ? validTools : ['create_artifact'],
    builtIn: false,
    overriddenBuiltIn: isOverriddenBuiltIn ? true : undefined,
    enabled: true,
    sourceLabel:
      isOverriddenBuiltIn
        ? '基于内置覆盖更新'
        : conflict && policy === 'replace'
          ? `${input.sourceLabel || '自主安装'}（防重覆盖）`
          : input.sourceLabel || '自主安装',
    installedAt: new Date().toISOString(),
  };

  const existingIdx = customs.findIndex((s) => s.id === finalId);
  if (existingIdx >= 0) {
    customs[existingIdx] = skillEntry;
  } else {
    customs.push(skillEntry);
  }
  saveCustomSkills(customs);

  return isOverriddenBuiltIn
    ? { ...skillEntry, builtIn: true, overriddenBuiltIn: true }
    : skillEntry;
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
      ? dedupeTriggers(patch.triggers)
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

  const customs = editCustomSkills();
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
  const customs = editCustomSkills();
  const customTarget = customs.find((s) => s.id === skillId);
  const isBuiltIn = BUILT_IN_SKILLS.some((b) => b.id === skillId);
  if (customTarget) {
    customTarget.enabled = enabled;
    saveCustomSkills(customs);
    return isBuiltIn ? { ...customTarget, builtIn: true, overriddenBuiltIn: true } : customTarget;
  }
  const builtIn = BUILT_IN_SKILLS.find((s) => s.id === skillId);
  if (builtIn) {
    customs.push({
      ...builtIn,
      enabled,
      builtIn: false,
      overriddenBuiltIn: true,
      sourceLabel: '基于内置微调',
    });
    saveCustomSkills(customs);
    builtInToggleState.set(skillId, enabled);
    return { ...builtIn, enabled, overriddenBuiltIn: true };
  }
  return null;
}

export function deleteCustomSkill(skillId: string): boolean {
  const customs = editCustomSkills();
  const next = customs.filter((s) => s.id !== skillId);
  if (next.length === customs.length) return false;
  saveCustomSkills(next);
  builtInToggleState.delete(skillId);
  return true;
}

export function dedupeCustomSkills(): {
  removedCount: number;
  keptCount: number;
  mergedNames: string[];
} {
  const customs = editCustomSkills();
  const builtInIds = new Set(BUILT_IN_SKILLS.map((b) => b.id));
  const builtInOverrides = customs.filter((c) => builtInIds.has(c.id));
  const pureCustoms = customs
    .filter((c) => !builtInIds.has(c.id))
    .sort((a, b) => (b.installedAt || '').localeCompare(a.installedAt || ''));

  const kept: SkillDefinition[] = [];
  const mergedNames: string[] = [];
  let removedCount = 0;

  for (const item of pureCustoms) {
    const match = findConflictMatch(item, [...BUILT_IN_SKILLS, ...kept]);
    if (match && !builtInIds.has(match.item.id)) {
      removedCount++;
      mergedNames.push(`${item.name} -> 合并入 ${match.item.name}`);
      match.item.triggers = dedupeTriggers([...match.item.triggers, ...item.triggers]);
    } else {
      kept.push(item);
    }
  }

  if (removedCount > 0) {
    saveCustomSkills([...builtInOverrides, ...kept]);
  }

  return {
    removedCount,
    keptCount: kept.length + builtInOverrides.length,
    mergedNames,
  };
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

  // Fallback or enrich via Tavily search if direct fetch did not yield rich skill spec
  if (fetchedText.length < 180 && isTavilyConfigured()) {
    try {
      const searchRes = await runTavilyWebSearch(
        `site:skills.sh ${trimmed} OR "${trimmed}" SKILL.md agent skill`,
        params.endpoint || DEFAULT_GATEWAY_SETTINGS.lightweight
      );
      if (searchRes.summary) {
        fetchedText = `${fetchedText ? fetchedText + '\n\n' : ''}Tavily 检索 skills.sh 相关说明:\n${searchRes.summary}\n参考链接:\n${searchRes.sources.map((s) => `- ${s.title}: ${s.url}`).join('\n')}`;
        originNote = originNote || '已通过 Tavily 检索 skills.sh 目录补全规范';
      }
    } catch {
      // Proceed with best-effort synthesis from name/slug if search fails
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
